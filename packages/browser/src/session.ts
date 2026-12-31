import { chromium } from 'playwright';
import type { Browser, LaunchOptions, Page, Response } from 'playwright';
import { BrowserError } from './errors.js';
export { addScriptFile } from './scripts.js';

/** Default navigation and interaction budget, in milliseconds. */
const DEFAULT_TIMEOUT_MS = 30_000;

export interface OpenPageOptions {
  /** Run without a visible window. Defaults to `true`. */
  readonly headless?: boolean;
  /** Navigation and interaction timeout in milliseconds. Defaults to 30 000. */
  readonly timeoutMs?: number;
  /** Treat a non-2xx/3xx response as a failure. Defaults to `true`. */
  readonly failOnHttpError?: boolean;
  /**
   * Called after the page is created but before the first `goto()`. Lets a
   * caller install request interception (for example an SSRF navigation
   * guard) so it is active for the very first navigation, not just for
   * whatever happens afterwards. Unused by default — CLI behaviour is
   * unchanged.
   */
  readonly beforeGoto?: (page: Page) => Promise<void>;
  /**
   * Runs Chromium inside its own sandbox. Off by default, as in Playwright,
   * because the CLI audits pages its user chose. A server that audits other
   * people's pages must turn it on.
   */
  readonly sandbox?: boolean;
  /**
   * Sends everything through this proxy, `http://host:port`, and closes every
   * way around it: loopback exceptions, Chromium's own DNS, service workers,
   * QUIC and WebRTC.
   */
  readonly proxyUrl?: string;
}

/** What the server answered, before any script touched it. */
export interface PageResponse {
  /** The bytes of the document, or `undefined` when it was not HTML or was unreadable. */
  readonly body: Uint8Array | undefined;
}

/** An open page plus the ownership of everything created to serve it. */
export interface PageSession {
  readonly page: Page;
  readonly response: PageResponse;
  /** Closes the page, its context and the browser. Safe to call once. */
  close(): Promise<void>;
}

/**
 * WebRTC talks UDP straight to an address the page picks, past any HTTP proxy.
 * No audit needs a call, so the API is removed; the launch flag below covers
 * whatever this script cannot reach.
 */
const REMOVE_WEBRTC = `
  for (const name of ['RTCPeerConnection', 'webkitRTCPeerConnection', 'RTCDataChannel']) {
    delete globalThis[name];
  }
`;

function proxied(proxyUrl: string): Pick<LaunchOptions, 'proxy' | 'args'> {
  return {
    // `<-loopback>` undoes Chromium's habit of reaching localhost directly.
    proxy: { server: proxyUrl, bypass: '<-loopback>' },
    args: [
      '--host-resolver-rules=MAP * ~NOTFOUND , EXCLUDE 127.0.0.1',
      '--disable-quic',
      '--webrtc-ip-handling-policy=disable_non_proxied_udp',
      '--force-webrtc-ip-handling-policy=disable_non_proxied_udp',
    ],
  };
}

/** Chromium only says why it refused to start in the log Playwright attaches. */
export function isSandboxFailure(error: unknown): boolean {
  const message = error instanceof Error ? error.message : String(error);
  return /sandboxing failed|no usable sandbox|without --no-sandbox|sandbox_host_linux|namespace_sandbox|zygote_host_impl|credentials\.cc/i.test(
    message,
  );
}

/**
 * Launches Chromium and navigates to `url`.
 *
 * The caller owns the returned session and must call `close()`. Prefer
 * {@link withPage} unless you genuinely need manual lifecycle control.
 */
export async function openPage(url: string, options: OpenPageOptions = {}): Promise<PageSession> {
  const timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS;
  const failOnHttpError = options.failOnHttpError ?? true;

  let browser: Browser;
  try {
    browser = await chromium.launch({
      headless: options.headless ?? true,
      chromiumSandbox: options.sandbox ?? false,
      ...(options.proxyUrl === undefined ? {} : proxied(options.proxyUrl)),
    });
  } catch (cause) {
    if (options.sandbox === true && isSandboxFailure(cause)) {
      throw new BrowserError(
        'Chromium could not start its sandbox, so nothing was audited. ' +
          'The runner needs a non-root user and the seccomp profile described in docs/runner-sandbox.md.',
        { cause },
      );
    }
    throw new BrowserError('Could not launch Chromium. Install it once with `pnpm e2e:install`.', {
      cause,
    });
  }

  try {
    const context = await browser.newContext(
      options.proxyUrl === undefined ? {} : { serviceWorkers: 'block' },
    );
    if (options.proxyUrl !== undefined) await context.addInitScript(REMOVE_WEBRTC);
    context.setDefaultTimeout(timeoutMs);

    const page = await context.newPage();
    if (options.beforeGoto) await options.beforeGoto(page);
    const response = await page.goto(url, { waitUntil: 'load', timeout: timeoutMs });

    if (failOnHttpError && response !== null && !response.ok()) {
      throw new BrowserError(`Navigation to ${url} returned HTTP ${response.status()}.`);
    }

    return {
      page,
      response: { body: await htmlBodyOf(response) },
      close: () => browser.close(),
    };
  } catch (cause) {
    // Never leak a browser process because navigation failed.
    await browser.close().catch(() => undefined);
    if (cause instanceof BrowserError) {
      throw cause;
    }
    throw new BrowserError(`Could not open ${url}.`, { cause });
  }
}

/**
 * Opens `url`, hands the page to `use`, and always closes the browser again —
 * including when `use` throws.
 */
export async function withPage<T>(
  url: string,
  use: (page: Page, response: PageResponse) => Promise<T>,
  options: OpenPageOptions = {},
): Promise<T> {
  const session = await openPage(url, options);
  try {
    return await use(session.page, session.response);
  } finally {
    await session.close();
  }
}

/**
 * Reads the document while Chromium still holds it: a later navigation drops it.
 *
 * Unreadable is not fatal. Only markup validation needs the original document,
 * and it reports the gap itself.
 */
async function htmlBodyOf(response: Response | null): Promise<Uint8Array | undefined> {
  if (response === null) return undefined;
  const type = response.headers()['content-type'] ?? 'text/html';
  if (!/^(text\/html|application\/xhtml\+xml)\b/i.test(type)) return undefined;
  try {
    return (await response.body()) as Uint8Array;
  } catch {
    return undefined;
  }
}
