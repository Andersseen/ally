import { createServer } from 'node:http';
import type { IncomingMessage, Server, ServerResponse } from 'node:http';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import {
  PlaywrightChromiumBrowserProvider,
  chromiumSandboxEnabled,
  createRunnerClient,
  executeAuditJob,
} from '@ally/runner-core';
import type { AuditBudgets, NetworkPolicy } from '@ally/runner-core';
import { handleRequest } from './app.ts';
import type { AuditJobMessage, Env, QueueMessageBody } from './bindings.ts';
import { reviewSavedResult } from './ai-review.ts';
import { sha256Hex } from './runner-auth.ts';
import { createLocalArtifacts, createLocalDatabase } from './local-bindings.ts';

const HOST = '127.0.0.1';
const PORT = 8787;
/** Only a label: the runner's calls are answered in process. */
const IN_PROCESS_ORIGIN = 'http://runner.local';

export interface LocalDevServer {
  readonly url: string;
  close(): Promise<void>;
}

/**
 * The hosted stack on one machine, with no Cloudflare account: the same API as
 * the Worker (`app.ts`), on an in-memory SQLite database with the real
 * migrations, and the same `executeAuditJob` as the hosted runner, which reports
 * through the same `/api/runner/*` routes.
 */
export async function createLocalDevServer(
  options: { readonly port?: number; readonly host?: string } = {},
): Promise<LocalDevServer> {
  const host = options.host ?? HOST;
  const env = localEnv();
  await registerLocalRunner(env);

  const server = createServer((request, response) => {
    void answer(request, response, env).catch((error: unknown) => {
      console.error(error);
      response.writeHead(500).end();
    });
  });

  return new Promise((resolveListening) => {
    server.listen(options.port ?? PORT, host, () => {
      resolveListening({
        url: `http://${host}:${String(portOf(server, options.port ?? PORT))}`,
        close: () => new Promise((resolveClose) => server.close(() => resolveClose())),
      });
    });
  });
}

function portOf(server: Server, fallback: number): number {
  const address = server.address();
  return typeof address === 'object' && address !== null ? address.port : fallback;
}

async function answer(
  incoming: IncomingMessage,
  outgoing: ServerResponse,
  env: Env,
): Promise<void> {
  const secure = incoming.headers['x-forwarded-proto'] === 'https';
  const url = new URL(
    incoming.url ?? '/',
    `${secure ? 'https' : 'http'}://${incoming.headers.host ?? HOST}`,
  );
  const headers = new Headers();
  for (const [name, value] of Object.entries(incoming.headers)) {
    if (value !== undefined) headers.set(name, Array.isArray(value) ? value.join(', ') : value);
  }
  const hasBody = incoming.method !== 'GET' && incoming.method !== 'HEAD';

  const response = await handleRequest(
    new Request(url, {
      method: incoming.method ?? 'GET',
      headers,
      ...(hasBody ? { body: await readBody(incoming) } : {}),
    }),
    env,
  );

  for (const [name, value] of response.headers) {
    // Several cookies must stay several headers.
    if (name !== 'set-cookie') outgoing.setHeader(name, value);
  }
  const cookies = response.headers.getSetCookie();
  if (cookies.length > 0) outgoing.setHeader('set-cookie', cookies);
  outgoing.writeHead(response.status);
  outgoing.end(Buffer.from(await response.arrayBuffer()));
}

async function readBody(incoming: IncomingMessage): Promise<Uint8Array<ArrayBuffer>> {
  const chunks: Uint8Array[] = [];
  for await (const chunk of incoming) chunks.push(chunk as Uint8Array);
  return new Uint8Array(Buffer.concat(chunks));
}

function localEnv(): Env {
  const settings: Record<string, string | undefined> = { ...readDevVars(), ...process.env };
  // The production limits protect a bill. Here there is none.
  const defaults = {
    PUBLIC_WEB_ORIGIN: 'http://127.0.0.1:4321',
    ALLY_SESSION_SECRET: 'local-dev-only-insecure-ally-session-secret',
    ALLY_USER_AUDIT_WINDOW_LIMIT: '1000',
    ALLY_GLOBAL_AUDIT_WINDOW_LIMIT: '1000',
  };
  const bindings = {
    ALLY_RUNNER_SECRET: crypto.randomUUID(),
    DB: createLocalDatabase(),
    ARTIFACTS: createLocalArtifacts(),
  };
  const env = {
    ...defaults,
    ...settings,
    ...bindings,
    AUDIT_QUEUE: {
      send: (message: QueueMessageBody): Promise<void> => {
        enqueue(message);
        return Promise.resolve();
      },
    },
    // BROWSER and AUDIT_RUNNER only exist on Cloudflare, and nothing here uses them.
  } as unknown as Env;

  let last: Promise<unknown> = Promise.resolve();
  const enqueue = (message: QueueMessageBody): void => {
    last = last
      .then(() => ('kind' in message ? reviewSavedResult(message.id, env) : runAudit(message, env)))
      .catch((error: unknown) => console.error(error));
  };
  return env;
}

async function runAudit(message: AuditJobMessage, env: Env): Promise<void> {
  const client = createRunnerClient({
    baseUrl: IN_PROCESS_ORIGIN,
    secret: env.ALLY_RUNNER_SECRET ?? '',
    runnerId: 'local',
    fetch: (url, init) => handleRequest(new Request(url, init), env),
  });
  const job = await client.claim({ ...message, attempt: 1 });
  if (job === null) return;

  await executeAuditJob(job, {
    browserProvider: new PlaywrightChromiumBrowserProvider({
      sandbox: chromiumSandboxEnabled(process.env),
    }),
    persistence: client.persistence,
    budgets: budgetsFromEnv(),
    networkPolicy: networkPolicyFromEnv(),
  });
}

/** `ALLY_LOCAL_RUNNER=<id>.<secret>` lets in an external runner, to try one on this machine. */
async function registerLocalRunner(env: Env): Promise<void> {
  const [id, ...secret] = (process.env.ALLY_LOCAL_RUNNER ?? '').split('.');
  if (id === undefined || id === '') return;
  await env.DB.prepare(`INSERT INTO runners (id, secret_hash, created_at) VALUES (?, ?, ?)`)
    .bind(id, await sha256Hex(secret.join('.')), new Date().toISOString())
    .run();
}

function budgetsFromEnv(): AuditBudgets {
  return {
    navigationTimeoutMs: readIntEnv('ALLY_NAVIGATION_TIMEOUT_MS', 30_000),
    auditTimeoutMs: readIntEnv('ALLY_AUDIT_TIMEOUT_MS', 120_000),
    maxRedirects: readIntEnv('ALLY_MAX_REDIRECTS', 5),
  };
}

/**
 * Unset by default — every target goes through the full SSRF guard.
 * `ALLY_SSRF_ALLOW_HOSTS` (comma-separated `host` or `host:port` values) is
 * a deliberate, narrow exception, not a general bypass: it exists so an
 * operator can audit one specific internal target, and so the hosted-flow
 * integration test can point the real guarded pipeline at its local fixture
 * server. Production deployments should leave it unset.
 */
function networkPolicyFromEnv(): NetworkPolicy {
  const raw = process.env.ALLY_SSRF_ALLOW_HOSTS;
  if (raw === undefined || raw.trim() === '') return {};

  const hosts = raw
    .split(',')
    .map((host) => host.trim())
    .filter((host) => host !== '');
  return hosts.length === 0 ? {} : { allowHostnames: new Set(hosts) };
}

function readIntEnv(name: string, fallback: number): number {
  const value = Number(process.env[name]);
  return Number.isInteger(value) && value > 0 ? value : fallback;
}

function readDevVars(): Record<string, string> {
  try {
    return parseDevVars(readFileSync('.dev.vars', 'utf8'));
  } catch {
    return {};
  }
}

function parseDevVars(contents: string): Record<string, string> {
  const values: Record<string, string> = {};
  for (const line of contents.split(/\r?\n/)) {
    const trimmed = line.trim();
    if (trimmed === '' || trimmed.startsWith('#')) continue;
    const equalsIndex = trimmed.indexOf('=');
    if (equalsIndex <= 0) continue;

    const key = trimmed.slice(0, equalsIndex).trim();
    const rawValue = trimmed.slice(equalsIndex + 1).trim();
    values[key] = stripQuotes(rawValue);
  }
  return values;
}

function stripQuotes(value: string): string {
  if (
    (value.startsWith('"') && value.endsWith('"')) ||
    (value.startsWith("'") && value.endsWith("'"))
  ) {
    return value.slice(1, -1);
  }
  return value;
}

function isMainModule(): boolean {
  return process.argv[1] !== undefined && fileURLToPath(import.meta.url) === process.argv[1];
}

if (isMainModule()) {
  void createLocalDevServer().then((instance) => {
    console.log(`Ally local audit API listening on ${instance.url}`);
    process.once('SIGINT', () => void instance.close().then(() => process.exit(130)));
    process.once('SIGTERM', () => void instance.close().then(() => process.exit(143)));
  });
}
