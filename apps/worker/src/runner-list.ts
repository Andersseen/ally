import type { Env } from './bindings.ts';
import { json } from './http.ts';
import { auditTarget } from './limits.ts';

/** Three reports of 30 seconds missed. */
const ONLINE_WITHIN_MS = 95_000;

interface RunnerRow {
  readonly id: string;
  readonly last_seen_at: string | null;
  readonly active_audits: number;
  readonly capacity: number;
}

/** Who runs new audits and whether it is awake, for the dashboard. */
export async function listRunners(env: Env): Promise<Response> {
  const { results } = await env.DB.prepare(
    `SELECT id, last_seen_at, active_audits, capacity FROM runners
     WHERE revoked_at IS NULL ORDER BY id`,
  ).all<RunnerRow>();

  return json({
    target: auditTarget(env),
    runners: results.map((row) => {
      const online =
        row.last_seen_at !== null && Date.now() - Date.parse(row.last_seen_at) < ONLINE_WITHIN_MS;
      return {
        id: row.id,
        online,
        lastSeenAt: row.last_seen_at,
        activeAudits: online ? row.active_audits : 0,
        capacity: row.capacity,
      };
    }),
  });
}
