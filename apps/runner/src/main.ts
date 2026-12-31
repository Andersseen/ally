import { createRunnerClient, logEvent } from '@ally/runner-core';
import type { RunnerLoad } from '@ally/runner-core';
import { loadRunnerConfig } from './config.ts';
import { startHealthServer } from './health.ts';
import { runAudit } from './run-audit.ts';
import { workLoop } from './work-loop.ts';

/**
 * An external runner: asks the Worker for audits and runs them on this machine.
 * It opens no port to the outside and needs no Cloudflare credentials.
 */
const config = loadRunnerConfig();
const client = createRunnerClient(config.worker);
const health = startHealthServer(config.healthPort);

const stop = new AbortController();
for (const signal of ['SIGTERM', 'SIGINT'] as const) {
  process.once(signal, () => {
    logEvent('info', 'shutdown_requested', { signal });
    stop.abort();
  });
}

let load: RunnerLoad = { active: 0, capacity: config.concurrency };
const reportPresence = (): void => {
  client.reportPresence(load).catch((error: unknown) => {
    logEvent('warn', 'presence_failed', {
      error: error instanceof Error ? error.message : String(error),
    });
  });
};
const presence = setInterval(reportPresence, config.heartbeatMs);

logEvent('info', 'runner_starting', {
  runnerId: config.worker.runnerId,
  capacity: config.concurrency,
});
await workLoop({
  capacity: config.concurrency,
  minWaitMs: config.minWaitMs,
  maxWaitMs: config.maxWaitMs,
  next: client.next,
  run: (job) => runAudit(job, { client, ...config }),
  stop: stop.signal,
  onLoad: (changed) => {
    load = changed;
    reportPresence();
  },
});

clearInterval(presence);
await health.close();
logEvent('info', 'runner_stopped', { runnerId: config.worker.runnerId });
process.exit(0);
