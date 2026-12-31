import { describe, expect, test } from 'vitest';
import { loadExecutionConfig, loadRunnerConfig } from './config.js';

const VALID_ENV: NodeJS.ProcessEnv = {
  ALLY_WORKER_BASE_URL: 'https://ally.example/',
  ALLY_RUNNER_SECRET: 'mac-mini.secret',
};

describe('runner configuration', () => {
  test('throws listing every missing required variable', () => {
    expect(() => loadRunnerConfig({})).toThrowError(/ALLY_WORKER_BASE_URL.*ALLY_RUNNER_SECRET/s);
    expect(() => loadRunnerConfig({ ...VALID_ENV, ALLY_RUNNER_SECRET: '   ' })).toThrow(
      'ALLY_RUNNER_SECRET',
    );
  });

  test('has sane defaults', () => {
    expect(loadRunnerConfig(VALID_ENV)).toMatchObject({
      worker: { baseUrl: 'https://ally.example', secret: 'mac-mini.secret' },
      budgets: { navigationTimeoutMs: 30_000, auditTimeoutMs: 120_000, maxRedirects: 5 },
      concurrency: 2,
      heartbeatMs: 30_000,
      minWaitMs: 2_000,
      maxWaitMs: 30_000,
      healthPort: 8080,
    });
  });

  test('allows no internal host unless told to', () => {
    const hosts = (list?: string) =>
      loadExecutionConfig({ ...VALID_ENV, ...(list && { ALLY_SSRF_ALLOW_HOSTS: list }) })
        .networkPolicy.allowHostnames;
    expect(hosts()?.size).toBe(0);
    expect([...(hosts('a.local, b.local:80,') ?? [])]).toEqual(['a.local', 'b.local:80']);
  });

  test('takes the name from the token, and an explicit one wins', () => {
    const name = (env: NodeJS.ProcessEnv) =>
      loadExecutionConfig({ ...VALID_ENV, ...env }).worker.runnerId;
    expect(name({})).toBe('mac-mini');
    expect(name({ ALLY_RUNNER_ID: ' mine ' })).toBe('mine');
    expect(name({ ALLY_RUNNER_SECRET: 'shared' })).toMatch(/^runner-/);
  });
});
