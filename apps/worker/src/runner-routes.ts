import { rawFileName, serializeJson } from '@ally/reporter-json';
import type { AuditStatus, AuditTransitionEvent } from './audit-state.ts';
import { isTerminalStatus, nextState } from './audit-state.ts';
import { artifactPrefix, deleteArtifacts, findAuditById, resultKey } from './audit-store.ts';
import type { AuditRow } from './audit-store.ts';
import type { Env } from './bindings.ts';
import { JSON_HEADERS, firstLine, isRecord, json, log, readJsonObject } from './http.ts';
import { limitsOf } from './limits.ts';

type RunnerAction = 'claim' | 'running' | 'stage' | 'persisting' | 'complete' | 'fail';

const RUNNER_ACTIONS: ReadonlySet<string> = new Set<RunnerAction>([
  'claim',
  'running',
  'stage',
  'persisting',
  'complete',
  'fail',
]);

export function isRunnerAction(value: string | undefined): value is RunnerAction {
  return value !== undefined && RUNNER_ACTIONS.has(value);
}

export async function handleRunnerRoute(
  id: string,
  action: RunnerAction,
  request: Request,
  env: Env,
): Promise<Response> {
  const row = await findAuditById(id, env);
  if (row === null) return json({ error: 'Audit not found' }, 404);

  switch (action) {
    case 'claim':
      return claim(row, request, env);
    case 'running':
      return transition(row, env, 'start', { started_at: row.started_at ?? now() });
    case 'stage':
      return reportStage(row, request, env);
    case 'persisting':
      return transition(row, env, 'persist');
    case 'complete':
      return complete(row, request, env);
    case 'fail':
      return fail(row, request, env);
  }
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
  if (attempt > limitsOf(env).maxAttempts) {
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
  if (isTerminalStatus(row.status)) return json({ status: row.status });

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
  const raw = isRecord(body.raw) ? body.raw : {};

  const artifactKey = resultKey(row.id);
  await putJson(artifactKey, result, env);
  for (const [engineId, output] of Object.entries(raw)) {
    await putJson(`${artifactPrefix(row.id)}raw/${rawFileName(engineId)}`, output, env);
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
    // Expired or taken over while the files were uploading. If the audit is
    // over, nothing will ever point at them.
    const current = await findAuditById(row.id, env);
    if (current === null || (isTerminalStatus(current.status) && current.artifact_key === null)) {
      await deleteArtifacts(row.id, env);
    }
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

async function putJson(key: string, value: unknown, env: Env): Promise<void> {
  await env.ARTIFACTS.put(key, serializeJson(value), {
    httpMetadata: { contentType: JSON_HEADERS['content-type'] },
  });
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
