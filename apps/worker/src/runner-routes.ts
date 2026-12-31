import type { AuditStatus, AuditTransitionEvent } from './audit-state.ts';
import { isTerminalStatus, nextState } from './audit-state.ts';
import { finishUpload, startUpload, uploadPart } from './artifact-routes.ts';
import {
  attemptPrefix,
  deleteArtifacts,
  expireInactiveAudits,
  findAuditById,
  optionsOf,
} from './audit-store.ts';
import type { AuditRow } from './audit-store.ts';
import type { Env } from './bindings.ts';
import { firstLine, isRecord, json, log, readJsonObject } from './http.ts';
import { limitsOf } from './limits.ts';
import type { RunnerIdentity } from './runner-auth.ts';

const ACTIONS = {
  claim,
  heartbeat,
  running: (row: AuditRow, _request: Request, env: Env) =>
    transition(row, env, 'start', { started_at: row.started_at ?? now() }),
  stage: reportStage,
  persisting: (row: AuditRow, _request: Request, env: Env) => transition(row, env, 'persist'),
  upload: startUpload,
  part: uploadPart,
  uploaded: finishUpload,
  complete,
  fail,
};

type RunnerAction = keyof typeof ACTIONS;

export function isRunnerAction(value: string | undefined): value is RunnerAction {
  return value !== undefined && Object.hasOwn(ACTIONS, value);
}

/** Everything a runner says about an audit it holds. */
export async function handleRunnerRoute(
  id: string,
  action: RunnerAction,
  request: Request,
  env: Env,
  runner: RunnerIdentity,
): Promise<Response> {
  const row = await findAuditById(id, env);
  if (row === null) return json({ error: 'Audit not found' }, 404);
  if (!holds(runner, row, action, request)) {
    return json({ error: 'This audit belongs to another runner' }, 409);
  }
  if (action !== 'claim' && isTerminalStatus(row.status)) {
    return json({ error: 'The audit is over' }, 409);
  }
  return ACTIONS[action](row, request, env);
}

/**
 * Whether the audit is still this runner's. After a runner goes silent its audit
 * is given away, and when it wakes up it must not touch it: the attempt number
 * tells them apart even if it is the same machine.
 */
function holds(
  runner: RunnerIdentity,
  row: AuditRow,
  action: RunnerAction,
  request: Request,
): boolean {
  if (row.target !== runner.target) return false;
  // External runners get their audits from `takeNextAudit`, already claimed.
  if (action === 'claim') return runner.target === 'cloudflare';
  if (runner.target === 'external' && row.runner_id !== runner.id) return false;
  return request.headers.get('x-ally-attempt') === String(row.attempt);
}

/** Hands the oldest waiting audit to the runner that asks, or nothing. */
export async function takeNextAudit(
  request: Request,
  env: Env,
  runner: RunnerIdentity,
): Promise<Response> {
  if (runner.target !== 'external') return json({ error: 'Only for external runners' }, 403);
  await recordPresence(request, env, runner);
  await expireInactiveAudits(env);

  // One statement: two runners asking at once can never get the same audit.
  const row = await env.DB.prepare(
    `UPDATE audits
     SET status = 'claimed', attempt = attempt + 1, runner_id = ?, updated_at = ?,
         current_stage = NULL, last_error = NULL
     WHERE status = 'queued' AND id = (
       SELECT id FROM audits WHERE target = 'external' AND status = 'queued'
       ORDER BY created_at LIMIT 1)
     RETURNING id, url, options, attempt`,
  )
    .bind(runner.id, now())
    .first<Pick<AuditRow, 'id' | 'url' | 'options' | 'attempt'>>();
  if (row === null) return json({ job: null });

  log('info', 'job_claimed', { auditId: row.id, attempt: row.attempt, runnerId: runner.id });
  return json({
    job: { id: row.id, url: row.url, attempt: row.attempt, options: optionsOf(row) },
  });
}

export async function runnerHeartbeat(
  request: Request,
  env: Env,
  runner: RunnerIdentity,
): Promise<Response> {
  if (runner.target !== 'external') return json({ error: 'Only for external runners' }, 403);
  await recordPresence(request, env, runner);
  return json({ ok: true });
}

async function recordPresence(request: Request, env: Env, runner: RunnerIdentity): Promise<void> {
  const body = await readJsonObject(request);
  await env.DB.prepare(
    `UPDATE runners SET last_seen_at = ?, active_audits = ?, capacity = ? WHERE id = ?`,
  )
    .bind(now(), count(body?.active), count(body?.capacity), runner.id)
    .run();
}

function count(value: unknown): number {
  return typeof value === 'number' && Number.isInteger(value) && value >= 0 ? value : 0;
}

/** Keeps the audit this runner's. The answer tells it to stop when it no longer is. */
async function heartbeat(row: AuditRow, _request: Request, env: Env): Promise<Response> {
  return (await moveFrom(row, row.status, {}, env)) ? json({ ok: true }) : conflict();
}

const now = (): string => new Date().toISOString();

type Changes = Readonly<Record<string, string | number | null>>;

/**
 * Moves an audit to its next state only if it is still in the one that was
 * read. Two runners, or a runner and a user pressing Stop, can act at once, and
 * the second one has to lose.
 */
async function moveFrom(
  row: AuditRow,
  next: AuditStatus,
  changes: Changes,
  env: Env,
): Promise<boolean> {
  const all: Changes = { status: next, updated_at: now(), ...changes };
  const assignments = Object.keys(all)
    .map((column) => `${column} = ?`)
    .join(', ');
  const update = await env.DB.prepare(
    `UPDATE audits SET ${assignments} WHERE id = ? AND status = ? AND attempt = ?`,
  )
    .bind(...Object.values(all), row.id, row.status, row.attempt)
    .run();
  return update.meta?.changes === 1;
}

const conflict = (): Response => json({ error: 'Invalid state transition' }, 409);

async function transition(
  row: AuditRow,
  env: Env,
  event: AuditTransitionEvent,
  changes: Changes = {},
): Promise<Response> {
  const next = nextState(row.status, event);
  if (next === null || !(await moveFrom(row, next, changes, env))) return conflict();
  return json({ status: next });
}

async function claim(row: AuditRow, request: Request, env: Env): Promise<Response> {
  const body = await readJsonObject(request);
  const runnerId =
    typeof body?.runnerId === 'string' && body.runnerId !== '' ? body.runnerId : 'unknown-runner';

  if (isTerminalStatus(row.status)) {
    return json({ terminal: true, status: row.status, attempt: row.attempt });
  }

  const attempt = row.attempt + 1;
  // Only a delivery repeated by the queue is limited. From `queued` it never ran here.
  if (row.status !== 'queued' && attempt > limitsOf(env).maxAttempts) {
    const failed = await moveFrom(
      row,
      'failed',
      {
        attempt,
        current_stage: null,
        last_error: 'Exceeded the maximum number of retry attempts.',
        completed_at: now(),
      },
      env,
    );
    return failed ? json({ terminal: true, status: 'failed', attempt }) : conflict();
  }

  const next = nextState(row.status, 'claim');
  if (
    next === null ||
    !(await moveFrom(
      row,
      next,
      { attempt, runner_id: runnerId, current_stage: null, last_error: null },
      env,
    ))
  ) {
    return conflict();
  }

  log('info', 'job_claimed', { auditId: row.id, attempt, runnerId });
  return json({ terminal: false, status: next, attempt });
}

async function reportStage(row: AuditRow, request: Request, env: Env): Promise<Response> {
  const body = await readJsonObject(request);
  if (typeof body?.stage !== 'string' || typeof body.status !== 'string') {
    return json({ error: 'stage and status are required' }, 400);
  }

  await env.DB.prepare(
    `UPDATE audits SET current_stage = ?, updated_at = ? WHERE id = ? AND status = ?`,
  )
    .bind(`${body.stage}:${body.status}`, now(), row.id, row.status)
    .run();
  return json({ ok: true });
}

async function complete(row: AuditRow, request: Request, env: Env): Promise<Response> {
  const next = nextState(row.status, 'complete');
  if (next === null) return conflict();

  const body = await readJsonObject(request);
  if (!isRecord(body?.result)) return json({ error: 'result is required' }, 400);
  const result = body.result;

  const artifactKey = `${attemptPrefix(row)}audit.json`;
  if ((await env.ARTIFACTS.head(artifactKey)) === null) {
    return json({ error: 'Upload audit.json first' }, 409);
  }

  const finishedAt = now();
  const saved = await moveFrom(
    row,
    next,
    {
      current_stage: null,
      completed_at: finishedAt,
      ...summaryColumns(result),
      artifact_key: artifactKey,
    },
    env,
  );
  if (!saved) {
    // Expired, stopped or taken over at the last moment: nothing will point at these.
    await deleteArtifacts(attemptPrefix(row), env);
    return conflict();
  }
  log('info', 'artifact_persisted', { auditId: row.id, attempt: row.attempt });

  // The report is saved and readable. The AI review adds to it later, in its own
  // queue message, so the runner does not have to stay up for it.
  if (isRecord(result.aiReview) && result.aiReview.status === 'pending') {
    try {
      await env.AUDIT_QUEUE.send({ id: row.id, kind: 'ai-review' });
    } catch (error) {
      log('error', 'ai_review_enqueue_failed', { auditId: row.id, error: firstLine(error) });
    }
  }

  return json({ status: next });
}

async function fail(row: AuditRow, request: Request, env: Env): Promise<Response> {
  const body = await readJsonObject(request);
  const category = typeof body?.category === 'string' ? body.category : 'internal';
  const message =
    typeof body?.message === 'string' && body.message !== '' ? body.message : 'The audit failed.';

  const response = await transition(row, env, category === 'audit-timeout' ? 'timeout' : 'fail', {
    current_stage: null,
    last_error: message,
    completed_at: now(),
  });
  if (response.ok) {
    log('warn', 'audit_failed', { auditId: row.id, attempt: row.attempt, category });
  }
  return response;
}

function summaryColumns(result: Record<string, unknown>): Changes {
  const score = isRecord(result.score) ? result.score : undefined;
  const summary = isRecord(result.summary) ? result.summary : undefined;
  const coverage = isRecord(result.coverage) ? result.coverage : undefined;
  const keyboard = isRecord(summary?.keyboard) ? summary.keyboard : undefined;

  return {
    score: numberOrNull(score?.value),
    score_version: numberOrNull(score?.version),
    unique_findings: numberOrNull(summary?.uniqueFindings),
    raw_findings: numberOrNull(summary?.totalFindings),
    keyboard_warnings: numberOrNull(keyboard?.anomalies),
    engines_succeeded: numberOrNull(coverage?.enginesSucceeded),
    engines_configured: numberOrNull(coverage?.enginesConfigured),
    engines_failed: numberOrNull(summary?.enginesFailed),
  };
}

function numberOrNull(value: unknown): number | null {
  return typeof value === 'number' && Number.isFinite(value) ? value : null;
}
