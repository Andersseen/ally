import { reviewSavedResult } from './ai-review.ts';
import { isTerminalStatus } from './audit-state.ts';
import { findAuditById } from './audit-store.ts';
import { webOrigin } from './auth.ts';
import type { AuditJobMessage, Env, QueueMessageBody } from './bindings.ts';
import { JSON_HEADERS, firstLine, log } from './http.ts';

/** `max_retries` in wrangler.jsonc, plus the first delivery. */
const MAX_DELIVERIES = 2;

export interface QueueMessage<T> {
  readonly body: T;
  /** 1 on the first delivery. */
  readonly attempts: number;
  ack(): void;
  retry(): void;
}

export async function consumeMessage(
  message: QueueMessage<QueueMessageBody>,
  env: Env,
): Promise<void> {
  const { body } = message;
  try {
    if ('kind' in body) await reviewSavedResult(body.id, env);
    else await runInContainer(body, env);
    message.ack();
  } catch (error) {
    const reason = firstLine(error);
    log('error', 'message_failed', { auditId: body.id, attempt: message.attempts, error: reason });
    if (!('kind' in body)) {
      await reportContainerStage(body.id, env, 'failed', reason);
      if (message.attempts >= MAX_DELIVERIES) await giveUp(body.id, env);
    }
    message.retry();
  }
}

async function runInContainer(job: AuditJobMessage, env: Env): Promise<void> {
  const runnerSecret = env.ALLY_RUNNER_SECRET?.trim();
  if (runnerSecret === undefined || runnerSecret === '') {
    throw new Error('ALLY_RUNNER_SECRET is not configured.');
  }

  // Stopped, expired or deleted while it waited: do not pay for a container.
  const audit = await findAuditById(job.id, env);
  if (audit === null || audit.target !== 'cloudflare' || isTerminalStatus(audit.status)) return;

  await reportContainerStage(job.id, env, 'started');
  const container = env.AUDIT_RUNNER.getByName(job.id);
  await container.startAndWaitForPorts({
    startOptions: {
      envVars: {
        ALLY_WORKER_BASE_URL: webOrigin(env),
        ALLY_RUNNER_SECRET: runnerSecret,
        ALLY_RUNNER_ID: `container-${job.id}`,
        ...(env.ALLY_CHROMIUM_SANDBOX === undefined
          ? {}
          : { ALLY_CHROMIUM_SANDBOX: env.ALLY_CHROMIUM_SANDBOX }),
      },
    },
  });
  await reportContainerStage(job.id, env, 'ok');
  const response = await container.fetch('http://container/run', {
    method: 'POST',
    headers: JSON_HEADERS,
    body: JSON.stringify(job),
  });
  if (!response.ok) {
    throw new Error(`The audit container answered HTTP ${String(response.status)}.`);
  }
}

async function reportContainerStage(
  id: string,
  env: Env,
  status: 'started' | 'ok' | 'failed',
  error?: string,
): Promise<void> {
  await env.DB.prepare(
    `UPDATE audits
     SET current_stage = ?, last_error = COALESCE(?, last_error), updated_at = ?
     WHERE id = ? AND target = 'cloudflare' AND status = 'queued'`,
  )
    .bind(`container:${status}`, error ?? null, new Date().toISOString(), id)
    .run();
}

/** The queue will not deliver it again, so nothing else would ever close it. */
async function giveUp(id: string, env: Env): Promise<void> {
  const now = new Date().toISOString();
  await env.DB.batch([
    env.DB.prepare(
      `DELETE FROM audit_usage WHERE audit_id IN
         (SELECT id FROM audits WHERE id = ? AND target = 'cloudflare' AND status = 'queued' AND attempt = 0)`,
    ).bind(id),
    env.DB.prepare(
      `UPDATE audits SET status = 'failed', current_stage = NULL, completed_at = ?, updated_at = ?
       WHERE id = ? AND target = 'cloudflare' AND status = 'queued'`,
    ).bind(now, now, id),
  ]);
}
