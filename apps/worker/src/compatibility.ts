import { acquire, connect } from '@cloudflare/playwright';
import type { AuditPageOptions, AuditPageOutcome, EngineSelection } from '@ally/audit-runner';
import type { AllyPage } from '@ally/browser/page';
import type { AuditEngine, EngineDescriptor } from '@ally/core';
import { normalizePublicUrl } from './audit-routes.ts';
import type { Env } from './bindings.ts';
import { firstLine, json } from './http.ts';

/**
 * Tries every engine inside a Worker with Browser Run. Unrelated to the audit
 * queue, and only available on Cloudflare.
 */
export async function runCompatibilitySpike(url: URL, env: Env): Promise<Response> {
  const normalized = normalizePublicUrl(url.searchParams.get('url'), env);
  if (normalized.status === 'invalid') return json({ error: normalized.message }, 400);

  const runtime = await loadAuditRuntime().catch((error: unknown) => ({ error }));

  if ('error' in runtime) {
    return json({
      url: normalized.url,
      runtime: 'cloudflare-workers-browser-run',
      generatedAt: new Date().toISOString(),
      loadError: firstLine(runtime.error),
      checks: staticCompatibilityFailureChecks(firstLine(runtime.error)),
    });
  }

  const checks = [];

  for (const descriptor of runtime.AVAILABLE_ENGINES) {
    const selection = runtime.selectEngines([descriptor.id]);
    const engine = selection.engines[0];
    checks.push(await checkEngine(normalized.url, engine, env));
  }

  checks.push(await checkKeyboard(normalized.url, env));

  return json({
    url: normalized.url,
    runtime: 'cloudflare-workers-browser-run',
    generatedAt: new Date().toISOString(),
    checks,
  });
}

async function checkEngine(
  url: string,
  engine: AuditEngine<AllyPage> | undefined,
  env: Env,
): Promise<Record<string, unknown>> {
  if (engine === undefined) {
    return { id: 'unknown', runsDirectlyInWorker: false, error: 'Engine is not registered.' };
  }

  const requirement = STATIC_COMPATIBILITY[engine.id] ?? {};
  const startedAt = Date.now();

  try {
    const output = await withCloudflarePage(env, url, undefined, (page) =>
      engine.run({ url, page }).then((raw) => ({ raw, normalized: engine.normalize(raw.raw) })),
    );

    return {
      id: engine.id,
      name: engine.name,
      runsDirectlyInWorker: true,
      durationMs: Date.now() - startedAt,
      rawCount: output.raw.rawCount,
      normalizedCount: output.normalized.length,
      ...requirement,
    };
  } catch (error) {
    return {
      id: engine.id,
      name: engine.name,
      runsDirectlyInWorker: false,
      durationMs: Date.now() - startedAt,
      error: firstLine(error),
      ...requirement,
    };
  }
}

async function checkKeyboard(url: string, env: Env): Promise<Record<string, unknown>> {
  const startedAt = Date.now();

  try {
    const runtime = await loadAuditRuntime();
    const outcome = await withCloudflarePage(env, url, undefined, (page) =>
      runtime.auditPage({ url, page, only: [], keyboard: true }),
    );
    return {
      id: 'keyboard',
      name: 'Keyboard analyzer',
      runsDirectlyInWorker: outcome.run.result.keyboard?.status === 'ok',
      durationMs: Date.now() - startedAt,
      requiresNodeApis: true,
      requiresFilesystem: true,
      requiresBrowserInjection: true,
      notes: ['Full audit path used so keyboard analyzer is represented in the same raw model.'],
    };
  } catch (error) {
    return {
      id: 'keyboard',
      name: 'Keyboard analyzer',
      runsDirectlyInWorker: false,
      durationMs: Date.now() - startedAt,
      error: firstLine(error),
      requiresNodeApis: true,
      requiresFilesystem: true,
      requiresBrowserInjection: true,
    };
  }
}

interface AuditRuntime {
  readonly auditPage: (options: AuditPageOptions) => Promise<AuditPageOutcome>;
  readonly AVAILABLE_ENGINES: readonly EngineDescriptor[];
  readonly selectEngines: (only?: readonly string[]) => EngineSelection;
}

async function loadAuditRuntime(): Promise<AuditRuntime> {
  return import('@ally/audit-runner');
}

async function withCloudflarePage<T>(
  env: Env,
  url: string,
  timeoutMs: number | undefined,
  use: (page: AllyPage) => Promise<T>,
): Promise<T> {
  const { sessionId } = await acquire(env.BROWSER);
  const browser = (await connect(env.BROWSER, sessionId)) as unknown as CloudflareBrowser;

  try {
    const context = await browser.newContext();
    context.setDefaultTimeout(timeoutMs ?? 30_000);
    const page = await context.newPage();
    const response = await page.goto(url, { waitUntil: 'load', timeout: timeoutMs ?? 30_000 });

    if (response !== null && !response.ok()) {
      throw new Error(`Navigation to ${url} returned HTTP ${String(response.status())}.`);
    }

    return await use(page);
  } finally {
    await browser.close();
  }
}

interface CloudflareBrowser {
  newContext(): Promise<CloudflareBrowserContext>;
  close(): Promise<void>;
}

interface CloudflareBrowserContext {
  setDefaultTimeout(timeoutMs: number): void;
  newPage(): Promise<CloudflarePage>;
}

interface CloudflarePage extends AllyPage {
  goto(
    url: string,
    options: { waitUntil: 'load'; timeout: number },
  ): Promise<{ ok(): boolean; status(): number } | null>;
}

function staticCompatibilityFailureChecks(error: string): readonly Record<string, unknown>[] {
  return Object.entries(STATIC_COMPATIBILITY).map(([id, requirement]) => ({
    id,
    runsDirectlyInWorker: false,
    error,
    ...requirement,
  }));
}

const STATIC_COMPATIBILITY: Readonly<Record<string, Record<string, unknown>>> = {
  'axe-core': {
    requiresNodeApis: false,
    requiresFilesystem: false,
    requiresBrowserInjection: true,
  },
  'ibm-equal-access': {
    requiresNodeApis: true,
    requiresFilesystem: true,
    requiresBrowserInjection: true,
    notes: ['Current adapter resolves and reads package metadata with Node APIs.'],
  },
  alfa: {
    requiresNodeApis: false,
    requiresFilesystem: false,
    requiresBrowserInjection: false,
    notes: ['Uses @siteimprove/alfa-playwright against a Playwright document handle.'],
  },
  qualweb: {
    requiresNodeApis: true,
    requiresFilesystem: true,
    requiresBrowserInjection: true,
    notes: ['Current adapter resolves script bundles and package manifests with Node APIs.'],
  },
};
