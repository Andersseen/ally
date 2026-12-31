import type { AuditStatus } from './audit-state.ts';
import type { AuditJobOptions, Env } from './bindings.ts';
import { isRecord } from './http.ts';
import { limitsOf } from './limits.ts';

export interface AuditRow {
  readonly id: string;
  readonly url: string;
  readonly options: string | null;
  readonly status: AuditStatus;
  readonly current_stage: string | null;
  readonly attempt: number;
  readonly created_at: string;
  readonly updated_at: string;
  readonly started_at: string | null;
  readonly completed_at: string | null;
  readonly last_error: string | null;
  readonly score: number | null;
  readonly score_version: number | null;
  readonly unique_findings: number | null;
  readonly raw_findings: number | null;
  readonly keyboard_warnings: number | null;
  readonly engines_succeeded: number | null;
  readonly engines_configured: number | null;
  readonly engines_failed: number | null;
  readonly artifact_key: string | null;
  readonly owner_user_id: string | null;
  readonly owner_email: string | null;
}

export const AUDIT_COLUMNS = `id, url, options, status, current_stage, attempt, created_at,
  updated_at, started_at, completed_at, last_error, score, score_version, unique_findings,
  raw_findings, keyboard_warnings, engines_succeeded, engines_configured, engines_failed,
  artifact_key, owner_user_id, owner_email`;

export const ACTIVE_STATUSES = `('queued', 'claimed', 'running', 'persisting')`;

export async function findAudit(id: string, env: Env, ownerId: string): Promise<AuditRow | null> {
  return env.DB.prepare(`SELECT ${AUDIT_COLUMNS} FROM audits WHERE id = ? AND owner_user_id = ?`)
    .bind(id, ownerId)
    .first<AuditRow>();
}

export async function findAuditById(id: string, env: Env): Promise<AuditRow | null> {
  return env.DB.prepare(`SELECT ${AUDIT_COLUMNS} FROM audits WHERE id = ?`)
    .bind(id)
    .first<AuditRow>();
}

/**
 * Closes audits nobody is working on any more.
 *
 * A lost queue message or a runner that died leaves an audit "active" for ever,
 * and with one active audit allowed that blocks the whole deployment. This runs
 * whenever audits are read or created, so nothing has to be scheduled and the
 * next visitor always finds the queue free.
 */
export async function expireInactiveAudits(env: Env, now: Date = new Date()): Promise<void> {
  const { queuedTimeoutMs, silentRunnerMs } = limitsOf(env);
  const timestamp = now.toISOString();
  const before = (ms: number): string => new Date(now.getTime() - ms).toISOString();

  await env.DB.batch([
    // It never ran, so it does not count against the quota either.
    env.DB.prepare(
      `DELETE FROM audit_usage WHERE audit_id IN
         (SELECT id FROM audits WHERE status = 'queued' AND updated_at < ?)`,
    ).bind(before(queuedTimeoutMs)),
    env.DB.prepare(
      `UPDATE audits
       SET status = 'failed', current_stage = NULL, completed_at = ?, updated_at = ?,
           last_error = COALESCE(last_error, 'No runner picked this audit up in time. It did not use your quota.')
       WHERE status = 'queued' AND updated_at < ?`,
    ).bind(timestamp, timestamp, before(queuedTimeoutMs)),
    env.DB.prepare(
      `UPDATE audits
       SET status = 'timed_out', current_stage = NULL, completed_at = ?, updated_at = ?,
           last_error = 'The runner stopped responding.'
       WHERE status IN ('claimed', 'running', 'persisting') AND updated_at < ?`,
    ).bind(timestamp, timestamp, before(silentRunnerMs)),
  ]);
}

/** Gives the quota back for an audit that never ran. */
export async function refundUsage(id: string, env: Env): Promise<void> {
  await env.DB.prepare(`DELETE FROM audit_usage WHERE audit_id = ?`).bind(id).run();
}

/** Every object of one audit lives under this prefix: the result and the raw output. */
export function artifactPrefix(id: string): string {
  return `audits/${id}/`;
}

export function resultKey(id: string): string {
  return `${artifactPrefix(id)}audit.json`;
}

export async function deleteArtifacts(id: string, env: Env): Promise<void> {
  const prefix = artifactPrefix(id);
  // Listed again from the start after each page, because the page is gone by then.
  for (;;) {
    const page = await env.ARTIFACTS.list({ prefix });
    if (page.objects.length === 0) return;
    await env.ARTIFACTS.delete(page.objects.map((object) => object.key));
    if (!page.truncated) return;
  }
}

export function readOptions(value: unknown): Required<AuditJobOptions> {
  const record = isRecord(value) ? value : {};
  const flag = (name: string, fallback: boolean): boolean =>
    typeof record[name] === 'boolean' ? record[name] : fallback;

  return {
    keyboard: flag('keyboard', true),
    recommendations: flag('recommendations', false),
    markupValidation: flag('markupValidation', false),
    aiReview: flag('aiReview', false),
  };
}

/** The options an audit was created with. Unknown for audits older than the column. */
export function optionsOf(row: Pick<AuditRow, 'options'>): Required<AuditJobOptions> | undefined {
  if (row.options === null) return undefined;
  try {
    return readOptions(JSON.parse(row.options));
  } catch {
    return undefined;
  }
}

export function toAuditJson(row: AuditRow): Record<string, unknown> {
  return {
    id: row.id,
    url: row.url,
    options: optionsOf(row),
    status: row.status,
    currentStage: row.current_stage,
    attempt: row.attempt,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
    startedAt: row.started_at,
    completedAt: row.completed_at,
    lastError: row.last_error,
    summary:
      row.status === 'completed'
        ? {
            score: row.score,
            scoreVersion: row.score_version,
            uniqueFindings: row.unique_findings,
            rawFindings: row.raw_findings,
            keyboardWarnings: row.keyboard_warnings,
            enginesSucceeded: row.engines_succeeded,
            enginesConfigured: row.engines_configured,
            enginesFailed: row.engines_failed,
          }
        : undefined,
    resultUrl: row.status === 'completed' ? `/api/audits/${row.id}/result` : undefined,
  };
}
