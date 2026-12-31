import { execFileSync, spawn } from 'node:child_process';
import type { ChildProcess } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { startFixtureServer } from '@ally/fixtures';
import type { FixtureServer } from '@ally/fixtures';
import { afterAll, afterEach, beforeAll, expect, test, vi } from 'vitest';
import { sessionCookie } from './auth.ts';
import type { AuthEnv } from './auth.ts';
import { createLocalDevServer } from './local-dev.ts';
import type { LocalDevServer } from './local-dev.ts';

/**
 * The external runner for real: its own processes, asking the API over HTTP and
 * auditing a page in Chromium. The only thing changed is how long it takes to
 * give a silent runner up for dead.
 */
const RUNNER = fileURLToPath(new URL('../../runner/src/main.ts', import.meta.url));
const TOKEN = `test-machine.${'s'.repeat(40)}`;
const AUTH: AuthEnv = {
  ALLY_SESSION_SECRET: 'external-runner-test-session-secret',
  DEV_AUTH_CLIENT_SECRET: 'external-runner-test-client-secret',
  PUBLIC_WEB_ORIGIN: 'http://127.0.0.1:4321',
  ALLY_ALLOWED_USERS: 'ana',
};

let fixtures: FixtureServer;
let api: LocalDevServer;
let cookie: string;
const runners: ChildProcess[] = [];

beforeAll(async () => {
  fixtures = await startFixtureServer();
  const settings = {
    ...AUTH,
    ALLY_AUDIT_TARGET: 'external',
    ALLY_LOCAL_RUNNER: TOKEN,
    ALLY_SILENT_RUNNER_SECONDS: '3',
    ALLY_SSRF_ALLOW_HOSTS: new URL(fixtures.origin).host,
    // The sandbox needs a non-root user, which a test container may not have.
    ...(process.getuid?.() === 0 ? { ALLY_CHROMIUM_SANDBOX: 'off' } : {}),
  };
  for (const [name, value] of Object.entries(settings)) vi.stubEnv(name, value);
  api = await createLocalDevServer({ port: 0 });

  const user = { id: 'ana', email: 'ana@example.com', name: 'Ana', image: null };
  cookie = (await sessionCookie(user, AUTH, false)).split(';')[0] ?? '';
}, 30_000);

afterEach(() => {
  for (const runner of runners.splice(0)) runner.kill('SIGKILL');
});

afterAll(async () => {
  await api.close();
  await fixtures.close();
  vi.unstubAllEnvs();
});

function startRunner(port: number) {
  const child = spawn(process.execPath, ['--experimental-strip-types', RUNNER], {
    env: {
      ...process.env,
      ALLY_WORKER_BASE_URL: api.url,
      ALLY_RUNNER_SECRET: TOKEN,
      ALLY_HEALTH_PORT: String(port),
      ALLY_HEARTBEAT_MS: '500',
      ALLY_POLL_MIN_MS: '100',
      ALLY_POLL_MAX_MS: '300',
    },
  });
  runners.push(child);
  const log: Record<string, unknown>[] = [];
  child.stdout.on('data', (chunk: Buffer) => {
    for (const line of chunk.toString().split('\n')) {
      if (line.startsWith('{')) log.push(JSON.parse(line) as Record<string, unknown>);
    }
  });
  const seen = (message: string) =>
    vi.waitFor(() => expect(log.map((entry) => entry.message)).toContain(message), {
      timeout: 20_000,
      interval: 20,
    });
  return { child, log, seen };
}

async function call(method: string, path: string, body?: unknown) {
  const response = await fetch(`${api.url}/api/audits${path}`, {
    method,
    headers: { cookie },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
  return (await response.json()) as Record<string, unknown>;
}

const create = async () =>
  (await call('POST', '', { url: fixtures.url('missing-label.html') })).id as string;

const reaches = (id: string, status: string) =>
  vi.waitFor(async () => expect(await call('GET', `/${id}`)).toMatchObject({ status }), {
    timeout: 40_000,
    interval: 200,
  });

/** Chromium processes started by the runner or by the audits it left behind. */
function browsers(): string[] {
  const ps = execFileSync('ps', ['-eo', 'pid=,stat=,args=']).toString().split('\n');
  return ps.filter((line) => /playwright_chromium/.test(line) && !/^\s*\d+\s+Z/.test(line));
}

test('takes an audit, finishes it and publishes the report', async () => {
  const id = await create();
  const { child, seen } = startRunner(18_081);
  await reaches(id, 'completed');

  const result = await call('GET', `/${id}/result`);
  expect((result.findings as unknown[]).length).toBeGreaterThan(0);

  child.kill('SIGTERM');
  await seen('runner_stopped');
}, 60_000);

test('killed halfway, another one takes the audit exactly once and finishes it', async () => {
  const id = await create();
  const first = startRunner(18_082);
  await first.seen('stage_started');
  first.child.kill('SIGKILL');

  const others = [startRunner(18_083), startRunner(18_084)];
  await reaches(id, 'completed');

  expect((await call('GET', `/${id}`)).attempt).toBe(2);
  const claims = others.flatMap(({ log }) =>
    log.filter((entry) => entry.message === 'job_claimed' && entry.auditId === id),
  );
  expect(claims).toHaveLength(1);
}, 90_000);

test('stopping the audit closes its browser', async () => {
  const before = browsers().length;
  const id = await create();
  const { seen } = startRunner(18_085);
  await seen('stage_started');
  expect(browsers().length).toBeGreaterThan(before);

  await call('POST', `/${id}/cancel`);
  await vi.waitFor(() => expect(browsers().length).toBe(before), {
    timeout: 10_000,
    interval: 200,
  });
}, 60_000);
