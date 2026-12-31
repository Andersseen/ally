import { withPage } from '@ally/browser';
import type { Page, PageResponse } from '@ally/browser';
import { startEgressProxy, watchNavigation } from '@ally/net-guard/node';
import type {
  AssertPublicUrlOptions,
  EgressProxyOptions,
  NavigationWatch,
} from '@ally/net-guard/node';

export interface BrowserProviderOptions {
  readonly url: string;
  readonly navigationTimeoutMs: number;
  readonly maxRedirects: number;
  /** Test-only DNS override, forwarded to the egress proxy. */
  readonly resolve?: AssertPublicUrlOptions['resolve'];
  /** Forwarded to the egress proxy. See its own doc comment. */
  readonly allowHostnames?: AssertPublicUrlOptions['allowHostnames'];
}

/**
 * Owns opening a page for one job and guarantees it's released afterwards.
 * Behind an interface so hosted execution is not permanently pinned to local
 * Chromium — a future Cloudflare Browser Run provider can implement the same
 * contract without touching `executeAuditJob`.
 */
export interface BrowserProvider {
  open<T>(
    options: BrowserProviderOptions,
    use: (page: Page, response: PageResponse) => Promise<T>,
  ): Promise<T>;
}

export interface PlaywrightChromiumOptions {
  /**
   * Chromium's own sandbox. On unless switched off explicitly: the pages come
   * from strangers, and a runner that cannot sandbox them should say so rather
   * than audit them anyway.
   */
  readonly sandbox?: boolean;
  /** Test-only, see `EgressProxyOptions.dial`. */
  readonly dial?: EgressProxyOptions['dial'];
}

/**
 * Reads `ALLY_CHROMIUM_SANDBOX`. Only an explicit `off` disables it, for a host
 * that cannot offer what the sandbox needs and isolates the runner another way.
 */
export function chromiumSandboxEnabled(env: Readonly<Record<string, string | undefined>>): boolean {
  return env['ALLY_CHROMIUM_SANDBOX']?.trim().toLowerCase() !== 'off';
}

/**
 * The provider both the hosted runner and local dev use today: real Playwright
 * Chromium, sandboxed, with an egress proxy of its own as its only network.
 * The browser and the proxy live exactly as long as the job.
 */
export class PlaywrightChromiumBrowserProvider implements BrowserProvider {
  readonly #options: PlaywrightChromiumOptions;

  constructor(options: PlaywrightChromiumOptions = {}) {
    this.#options = options;
  }

  async open<T>(
    options: BrowserProviderOptions,
    use: (page: Page, response: PageResponse) => Promise<T>,
  ): Promise<T> {
    const proxy = await startEgressProxy({
      ...(options.resolve === undefined ? {} : { resolve: options.resolve }),
      ...(options.allowHostnames === undefined ? {} : { allowHostnames: options.allowHostnames }),
      ...(this.#options.dial === undefined ? {} : { dial: this.#options.dial }),
    });
    let navigation: NavigationWatch | undefined;
    let loaded = false;

    try {
      return await withPage(
        options.url,
        (page, response) => {
          loaded = true;
          return use(page, response);
        },
        {
          headless: true,
          sandbox: this.#options.sandbox ?? true,
          proxyUrl: proxy.url,
          timeoutMs: options.navigationTimeoutMs,
          beforeGoto: (page) => {
            navigation = watchNavigation(page, options.maxRedirects);
            return Promise.resolve();
          },
        },
      );
    } catch (error) {
      if (loaded) throw error;
      // To the browser a refused connection is one more network error. The
      // reason is what the user needs to read.
      throw (
        navigation?.tooManyRedirects() ??
        proxy.blockedReason(navigation?.lastUrl() ?? options.url) ??
        error
      );
    } finally {
      await proxy.close();
    }
  }
}
