import { setTimeout as sleep } from 'node:timers/promises';
import { logEvent } from '@ally/runner-core';
import type { AuditJob, RunnerLoad } from '@ally/runner-core';

export interface WorkLoopOptions {
  readonly capacity: number;
  readonly minWaitMs: number;
  readonly maxWaitMs: number;
  readonly next: (load: RunnerLoad) => Promise<AuditJob | null>;
  readonly run: (job: AuditJob) => Promise<void>;
  /** Stops taking work. What is running finishes. */
  readonly stop: AbortSignal;
  /** Told whenever the number of audits in progress changes. */
  readonly onLoad?: (load: RunnerLoad) => void;
}

const BACKOFF = 1.6;

/**
 * Asks for work while there is room for it. With nothing to do it asks less and
 * less often, and as soon as there is work it is quick again.
 */
export async function workLoop(options: WorkLoopOptions): Promise<void> {
  const { capacity, stop } = options;
  const running = new Set<Promise<void>>();
  const load = (): RunnerLoad => ({ active: running.size, capacity });
  let wait = options.minWaitMs;

  while (!stop.aborted) {
    if (running.size >= capacity) {
      await Promise.race([...running, aborted(stop)]);
      continue;
    }

    const job = await options.next(load()).catch((error: unknown) => {
      logEvent('error', 'asking_for_work_failed', {
        error: error instanceof Error ? error.message : String(error),
      });
      return null;
    });
    if (job === null) {
      // Spread out, so several runners do not ask all at once.
      await sleep(wait * (0.8 + Math.random() * 0.4), undefined, { signal: stop }).catch(() => {});
      wait = Math.min(wait * BACKOFF, options.maxWaitMs);
      continue;
    }

    wait = options.minWaitMs;
    const work = options.run(job).finally(() => {
      running.delete(work);
      options.onLoad?.(load());
    });
    running.add(work);
    options.onLoad?.(load());
  }

  await Promise.allSettled(running);
}

function aborted(signal: AbortSignal): Promise<void> {
  return new Promise((resolve) => {
    if (signal.aborted) resolve();
    else signal.addEventListener('abort', () => resolve(), { once: true });
  });
}
