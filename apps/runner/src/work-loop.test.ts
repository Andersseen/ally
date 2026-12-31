import { describe, expect, test } from 'vitest';
import type { AuditJob, RunnerLoad } from '@ally/runner-core';
import { workLoop } from './work-loop.js';

const job = (id: string): AuditJob => ({ id, url: 'https://example.com/', attempt: 1 });
const settle = () => new Promise((resolve) => setTimeout(resolve, 15));

function start(jobs: AuditJob[], capacity = 2) {
  const stop = new AbortController();
  const asked: { at: number; load: RunnerLoad }[] = [];
  const finish = new Map<string, () => void>();
  const done = workLoop({
    capacity,
    minWaitMs: 1,
    maxWaitMs: 40,
    next: (load) => {
      asked.push({ at: Date.now(), load });
      return Promise.resolve(jobs.shift() ?? null);
    },
    run: ({ id }) => new Promise((resolve) => finish.set(id, resolve)),
    stop: stop.signal,
  });
  return { stop, asked, finish, done };
}

describe('workLoop', () => {
  test('never runs more than its capacity, and takes the next when one ends', async () => {
    const { stop, finish, done } = start([job('a'), job('b'), job('c')]);
    await settle();
    expect([...finish.keys()]).toEqual(['a', 'b']);

    finish.get('a')?.();
    await settle();
    expect([...finish.keys()]).toEqual(['a', 'b', 'c']);

    stop.abort();
    for (const end of finish.values()) end();
    await done;
  });

  test('asks less and less often while there is no work', async () => {
    const { stop, asked, done } = start([]);
    await new Promise((resolve) => setTimeout(resolve, 200));
    stop.abort();
    await done;
    // At the shortest wait it would have asked about 200 times.
    expect(asked.length).toBeGreaterThan(3);
    expect(asked.length).toBeLessThan(25);
  });

  test('on shutdown takes nothing new and waits for what is running', async () => {
    const jobs = [job('a'), job('b')];
    const { stop, finish, done } = start(jobs, 1);
    await settle();
    let over = false;
    void done.then(() => (over = true));

    stop.abort();
    await settle();
    expect(over).toBe(false);
    finish.get('a')?.();
    await done;
    expect(jobs).toEqual([job('b')]);
  });

  test('survives a Worker that does not answer', async () => {
    const stop = new AbortController();
    let calls = 0;
    await workLoop({
      capacity: 1,
      minWaitMs: 1,
      maxWaitMs: 2,
      next: () => {
        calls += 1;
        if (calls === 3) stop.abort();
        return Promise.reject(new Error('offline'));
      },
      run: () => Promise.resolve(),
      stop: stop.signal,
    });
    expect(calls).toBe(3);
  });
});
