import { SsrfBlockedError, assertSyntacticallyPublicUrl } from '@ally/net-guard';
import { isTerminalStatus, nextState } from './audit-state.ts';
import {
  ACTIVE_STATUSES,
  AUDIT_COLUMNS,
  deleteArtifacts,
  expireInactiveAudits,
  findAudit,
  readOptions,
  refundUsage,
  toAuditJson,
} from './audit-store.ts';
import type { AuditRow } from './audit-store.ts';
import type { AuthSession } from './auth.ts';
import type { Env } from './bindings.ts';
import { JSON_HEADERS, firstLine, json, log, readJsonObject } from './http.ts';
import { auditsEnabled, limitsOf } from './limits.ts';
import type { Limits } from './limits.ts';

const AUDIT_LIST_LIMIT = 20;

export async function createAudit(
  request: Request,
  env: Env,
  session: AuthSession,
): Promise<Response> {
  if (!auditsEnabled(env)) {
    return json(
      { code: 'paused', error: 'New audits are paused on this deployment. Try again later.' },
      503,
    );
  }

  const body = await readJsonObject(request);
  const normalized = normalizePublicUrl(body?.url, env);
  if (normalized.status === 'invalid') return json({ error: normalized.message }, 400);

  const now = new Date();
  await expireInactiveAudits(env, now);

  const id = crypto.randomUUID();
  const timestamp = now.toISOString();
  const limits = limitsOf(env);
  const windowStart = new Date(now.getTime() - limits.windowMs).toISOString();
  const options = readOptions(body?.options);

  // One statement, so two requests at the same time cannot both take the last slot.
  const insert = env.DB.prepare(
    `INSERT INTO audits (id, url, options, status, attempt, created_at, updated_at, owner_user_id, owner_email)
     SELECT ?, ?, ?, 'queued', 0, ?, ?, ?, ?
     WHERE (SELECT COUNT(*) FROM audit_usage WHERE owner_user_id = ? AND created_at >= ?) < ?
       AND (SELECT COUNT(*) FROM audit_usage WHERE created_at >= ?) < ?
       AND (SELECT COUNT(*) FROM audits WHERE status IN ${ACTIVE_STATUSES}) < ?`,
  ).bind(
    id,
    normalized.url,
    JSON.stringify(options),
    timestamp,
    timestamp,
    session.user.id,
    session.user.email,
    session.user.id,
    windowStart,
    limits.userWindow,
    windowStart,
    limits.globalWindow,
    limits.active,
  );
  const count = env.DB.prepare(
    `INSERT INTO audit_usage (audit_id, owner_user_id, created_at)
     SELECT id, owner_user_id, created_at FROM audits WHERE id = ?`,
  ).bind(id);
  const [inserted] = await env.DB.batch([insert, count]);
  if (inserted?.meta?.changes !== 1) return explainRefusal(env, session, limits, windowStart);

  try {
    await env.AUDIT_QUEUE.send({ id, url: normalized.url, options });
  } catch (error) {
    // Nobody will ever pick it up, so it must not hold the queue until it expires.
    log('error', 'enqueue_failed', { auditId: id, error: firstLine(error) });
    await env.DB.prepare(`DELETE FROM audits WHERE id = ?`).bind(id).run();
    await refundUsage(id, env);
    return json(
      { code: 'unavailable', error: 'The audit could not be queued. Nothing was used. Try again.' },
      503,
    );
  }

  return json({ id, status: 'queued' }, 202);
}

/** Why the insert was refused. The three reasons call for three different reactions. */
async function explainRefusal(
  env: Env,
  session: AuthSession,
  limits: Limits,
  windowStart: string,
): Promise<Response> {
  // The quota first: when it is used up, waiting for the running audit is no help.
  const freesAt =
    (await quotaFreesAt(env, limits.userWindow, limits.windowMs, windowStart, session.user.id)) ??
    (await quotaFreesAt(env, limits.globalWindow, limits.windowMs, windowStart));
  if (freesAt !== undefined) {
    return json(
      {
        code: 'quota',
        error: `The audit quota is used up. The next audit frees up on ${freesAt.slice(0, 10)}.`,
        freesAt,
      },
      429,
    );
  }

  const running = await env.DB.prepare(
    `SELECT id FROM audits WHERE status IN ${ACTIVE_STATUSES}
     ORDER BY owner_user_id = ? DESC, created_at LIMIT 1`,
  )
    .bind(session.user.id)
    .first<{ readonly id: string }>();
  // Someone else's audit is not this user's to see, so only their own is named.
  const own = running === null ? null : await findAudit(running.id, env, session.user.id);

  return json(
    {
      code: 'busy',
      error:
        own === null
          ? 'Another audit is running. Try again in a few minutes.'
          : 'You already have an audit running. Wait for it or stop it.',
      ...(own === null ? {} : { auditId: own.id }),
    },
    409,
  );
}

/** When one more audit fits, or `undefined` if one fits already. */
async function quotaFreesAt(
  env: Env,
  limit: number,
  windowMs: number,
  windowStart: string,
  ownerId?: string,
): Promise<string | undefined> {
  // Newest first, the limit-th audit is the one that has to leave the window.
  const statement =
    ownerId === undefined
      ? env.DB.prepare(
          `SELECT created_at FROM audit_usage WHERE created_at >= ?
           ORDER BY created_at DESC LIMIT 1 OFFSET ?`,
        ).bind(windowStart, limit - 1)
      : env.DB.prepare(
          `SELECT created_at FROM audit_usage WHERE owner_user_id = ? AND created_at >= ?
           ORDER BY created_at DESC LIMIT 1 OFFSET ?`,
        ).bind(ownerId, windowStart, limit - 1);

  const row = await statement.first<{ readonly created_at: string }>();
  return row === null ? undefined : new Date(Date.parse(row.created_at) + windowMs).toISOString();
}

export async function listAudits(env: Env, session: AuthSession): Promise<Response> {
  await expireInactiveAudits(env);
  const { results } = await env.DB.prepare(
    `SELECT ${AUDIT_COLUMNS} FROM audits WHERE owner_user_id = ? ORDER BY created_at DESC LIMIT ?`,
  )
    .bind(session.user.id, AUDIT_LIST_LIMIT)
    .all<AuditRow>();

  return json({ audits: results.map(toAuditJson) });
}

export async function getAudit(id: string, env: Env, session: AuthSession): Promise<Response> {
  await expireInactiveAudits(env);
  const row = await findAudit(id, env, session.user.id);
  return row === null ? json({ error: 'Audit not found' }, 404) : json(toAuditJson(row));
}

export async function getAuditResult(
  id: string,
  env: Env,
  session: AuthSession,
): Promise<Response> {
  const row = await findAudit(id, env, session.user.id);
  if (row === null) return json({ error: 'Audit not found' }, 404);
  if (row.status !== 'completed' || row.artifact_key === null) {
    return json({ error: 'Audit result is not available yet' }, 409);
  }

  const object = await env.ARTIFACTS.get(row.artifact_key);
  if (object === null) return json({ error: 'Audit artifact is missing' }, 404);

  return new Response(object.body, {
    headers: { 'content-type': object.httpMetadata?.contentType ?? JSON_HEADERS['content-type'] },
  });
}

export async function cancelAudit(id: string, env: Env, session: AuthSession): Promise<Response> {
  const row = await findAudit(id, env, session.user.id);
  if (row === null) return json({ error: 'Audit not found' }, 404);

  const next = nextState(row.status, 'cancel');
  const now = new Date().toISOString();
  const update =
    next === null
      ? undefined
      : await env.DB.prepare(
          `UPDATE audits SET status = ?, current_stage = NULL, last_error = 'Cancelled by user.',
             completed_at = ?, updated_at = ? WHERE id = ? AND status = ?`,
        )
          .bind(next, now, now, id, row.status)
          .run();
  if (update?.meta?.changes !== 1) {
    return json({ error: 'Audit cannot be cancelled from its current state' }, 409);
  }

  if (row.attempt === 0) await refundUsage(id, env);
  return json({ status: next });
}

export async function deleteAudit(id: string, env: Env, session: AuthSession): Promise<Response> {
  const row = await findAudit(id, env, session.user.id);
  if (row === null) return json({ error: 'Audit not found' }, 404);
  if (!isTerminalStatus(row.status)) {
    return json({ error: 'Cancel the audit before deleting it.' }, 409);
  }

  // The files first: if this fails halfway the audit is still listed and can be
  // deleted again. Its row in `audit_usage` stays, so the quota does not move.
  await deleteArtifacts(id, env);
  await env.DB.prepare(`DELETE FROM audits WHERE id = ?`).bind(id).run();

  return new Response(null, { status: 204 });
}

export function normalizePublicUrl(
  value: unknown,
  env: Env,
):
  | { readonly status: 'ok'; readonly url: string }
  | { readonly status: 'invalid'; readonly message: string } {
  if (typeof value !== 'string' || value.trim() === '') {
    return { status: 'invalid', message: 'Provide a URL.' };
  }

  try {
    const allowed = (env.ALLY_SSRF_ALLOW_HOSTS ?? '')
      .split(',')
      .map((host) => host.trim())
      .filter((host) => host !== '');
    const url = assertSyntacticallyPublicUrl(value, { allowHostnames: new Set(allowed) });
    return { status: 'ok', url: url.toString() };
  } catch (error) {
    if (error instanceof SsrfBlockedError) return { status: 'invalid', message: error.message };
    return { status: 'invalid', message: 'Provide a valid absolute URL.' };
  }
}
