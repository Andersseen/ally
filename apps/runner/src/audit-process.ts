import {
  PlaywrightChromiumBrowserProvider,
  chromiumSandboxEnabled,
  createRunnerClient,
  executeAuditJob,
  logEvent,
} from '@ally/runner-core';
import type { AuditJob } from '@ally/runner-core';
import { loadExecutionConfig } from './config.ts';

/**
 * One audit in a process of its own, started by `run-audit.ts`. Whatever an
 * engine or the browser leaves behind goes away with the process.
 */
process.on('SIGTERM', () => process.exit(143));
// The runner is gone, and with it the heartbeat: the audit will be someone else's.
process.on('disconnect', () => process.exit(1));

process.once('message', (job: AuditJob) => {
  void run(job).then(
    () => process.exit(0),
    (error: unknown) => {
      logEvent('error', 'job_execution_threw', {
        auditId: job.id,
        error: error instanceof Error ? error.message : String(error),
      });
      process.exit(1);
    },
  );
});

async function run(job: AuditJob): Promise<void> {
  const config = loadExecutionConfig();
  await executeAuditJob(job, {
    browserProvider: new PlaywrightChromiumBrowserProvider({
      sandbox: chromiumSandboxEnabled(process.env),
    }),
    persistence: createRunnerClient(config.worker).persistence,
    budgets: config.budgets,
    networkPolicy: config.networkPolicy,
  });
}
