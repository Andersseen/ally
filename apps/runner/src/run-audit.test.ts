import { describe, expect, test, vi } from 'vitest';
import type { RunnerClient } from '@ally/runner-core';
import { runAudit } from './run-audit.js';

const script = new URL('./__fixtures__/misbehave.ts', import.meta.url);

async function run(
  url: string,
  options: { kept?: () => Promise<boolean>; hardTimeoutMs?: number },
) {
  const fail = vi.fn(() => Promise.resolve());
  const keep = vi.fn(options.kept ?? (() => Promise.resolve(true)));
  await runAudit(
    { id: 'a', url, attempt: 1 },
    {
      client: { keep, persistence: { fail } } as unknown as RunnerClient,
      heartbeatMs: 100,
      hardTimeoutMs: options.hardTimeoutMs ?? 20_000,
      script,
    },
  );
  return { fail, keep };
}

describe('runAudit', () => {
  test('says nothing when the audit reported itself', async () => {
    expect((await run('finish', {})).fail).not.toHaveBeenCalled();
  });

  test('reports an audit whose process died', async () => {
    const { fail } = await run('crash', {});
    expect(fail).toHaveBeenCalledWith(expect.anything(), 'internal', expect.any(String));
  });

  test('ends one that hangs, even if it ignores being asked', async () => {
    const { fail, keep } = await run('ignore-everything', { hardTimeoutMs: 1_000 });
    expect(fail).toHaveBeenCalledWith(expect.anything(), 'audit-timeout', expect.any(String));
    expect(keep.mock.calls.length).toBeGreaterThan(3);
  }, 15_000);

  test('ends one that was stopped, and leaves it alone', async () => {
    const { fail } = await run('hang', { kept: () => Promise.resolve(false) });
    expect(fail).not.toHaveBeenCalled();
  });

  test('a cut connection does not end the audit', async () => {
    let calls = 0;
    const { keep } = await run('hang', {
      kept: () => {
        calls += 1;
        return calls < 4 ? Promise.reject(new Error('offline')) : Promise.resolve(false);
      },
    });
    expect(keep.mock.calls.length).toBeGreaterThanOrEqual(4);
  });
});
