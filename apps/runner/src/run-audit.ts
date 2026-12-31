import { fork } from 'node:child_process';
import type { ChildProcess } from 'node:child_process';
import { logEvent } from '@ally/runner-core';
import type { AuditJob, RunnerClient } from '@ally/runner-core';

export interface RunAuditOptions {
  readonly client: RunnerClient;
  readonly heartbeatMs: number;
  /** After this the process is ended even if it does not answer. */
  readonly hardTimeoutMs: number;
  /** Another script, for tests. */
  readonly script?: URL;
}

const SCRIPT = new URL('./audit-process.ts', import.meta.url);
const TERMINATION_GRACE_MS = 5_000;

/**
 * Runs a claimed audit in its own process and keeps it claimed meanwhile.
 *
 * The heartbeat lives here and not in that process, because an engine can keep
 * it busy for a minute. If the audit is stopped or given away, or takes too
 * long, the process ends and takes the browser with it.
 */
export async function runAudit(job: AuditJob, options: RunAuditOptions): Promise<void> {
  const { client } = options;
  const child = fork(options.script ?? SCRIPT, {
    execArgv: ['--experimental-strip-types', '--disable-warning=ExperimentalWarning'],
    // Ctrl+C reaches the whole foreground group. The audit in progress must finish.
    detached: true,
  });

  let ended: 'lost' | 'timed out' | undefined;
  const end = (reason: 'lost' | 'timed out'): void => {
    if (ended !== undefined) return;
    ended = reason;
    logEvent('warn', 'audit_process_ended', { auditId: job.id, attempt: job.attempt, reason });
    terminate(child);
  };

  const heartbeat = setInterval(() => {
    client.keep(job).then(
      (kept) => {
        if (!kept) end('lost');
      },
      (error: unknown) => {
        // A cut connection. The next one may get through, and the Worker waits for several.
        logEvent('warn', 'heartbeat_failed', { auditId: job.id, error: messageOf(error) });
      },
    );
  }, options.heartbeatMs);
  const deadline = setTimeout(() => end('timed out'), options.hardTimeoutMs);

  try {
    const code = await exitOf(child, job);
    if (code === 0 || ended === 'lost') return;
    await client.persistence.fail(
      job,
      ended === 'timed out' ? 'audit-timeout' : 'internal',
      ended === 'timed out'
        ? 'The audit took too long and was stopped.'
        : 'The audit stopped unexpectedly. The page may need more memory than the runner has.',
    );
  } catch (error) {
    // It could not be reported either. The Worker takes it back when it stops hearing of it.
    logEvent('error', 'audit_not_reported', { auditId: job.id, error: messageOf(error) });
  } finally {
    clearInterval(heartbeat);
    clearTimeout(deadline);
  }
}

function exitOf(child: ChildProcess, job: AuditJob): Promise<number | null> {
  return new Promise((resolve, reject) => {
    child.once('error', reject);
    child.once('exit', resolve);
    child.send(job, (error) => {
      // It died before listening. `exit` says the rest.
      if (error !== null) logEvent('warn', 'audit_process_unreachable', { auditId: job.id });
    });
  });
}

function terminate(child: ChildProcess): void {
  child.kill('SIGTERM');
  // Chromium ends by itself when the pipe to its parent closes.
  const force = setTimeout(() => child.kill('SIGKILL'), TERMINATION_GRACE_MS);
  child.once('exit', () => clearTimeout(force));
}

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}
