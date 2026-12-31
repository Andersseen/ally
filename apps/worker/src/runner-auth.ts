import { constantTimeEqual } from './auth.ts';
import type { Env } from './bindings.ts';
import type { AuditTarget } from './limits.ts';

/**
 * Machine-to-machine trust between the Worker and the standalone Node
 * runner. Deliberately separate from `auth.ts`'s DevAuth session logic —
 * the runner is not a user, must never go through the OIDC flow, and this
 * secret must be rotatable independently of any user session.
 */
export interface RunnerAuthEnv {
  readonly ALLY_RUNNER_SECRET?: string;
}

const JSON_HEADERS = { 'content-type': 'application/json; charset=utf-8' };

export function runnerAuthIsConfigured(env: RunnerAuthEnv): boolean {
  return runnerSecretValue(env) !== undefined;
}

/** Who is calling, and which audits it may touch. */
export interface RunnerIdentity {
  readonly id: string;
  readonly target: AuditTarget;
}

/**
 * Identifies the runner behind a `/api/runner/*` request, or gives the answer
 * to send back. Fails closed.
 *
 * The Cloudflare container uses `ALLY_RUNNER_SECRET`. An external runner has a
 * token of its own, `<id>.<secret>`, of which D1 only keeps a hash.
 */
export async function identifyRunner(
  request: Request,
  env: RunnerAuthEnv & Pick<Env, 'DB'>,
): Promise<RunnerIdentity | Response> {
  const token = bearerToken(request.headers.get('authorization'));
  const secret = runnerSecretValue(env);
  if (token !== undefined && secret !== undefined && constantTimeEqual(token, secret)) {
    return { id: 'cloudflare', target: 'cloudflare' };
  }

  const [, id, ownSecret] = /^([a-z0-9-]{1,40})\.(.{32,})$/.exec(token ?? '') ?? [];
  if (id !== undefined && ownSecret !== undefined) {
    const known = await env.DB.prepare(
      `SELECT secret_hash FROM runners WHERE id = ? AND revoked_at IS NULL`,
    )
      .bind(id)
      .first<{ readonly secret_hash: string }>();
    if (known !== null && constantTimeEqual(await sha256Hex(ownSecret), known.secret_hash)) {
      return { id, target: 'external' };
    }
  }

  return secret === undefined
    ? json({ error: 'Runner authentication is not configured' }, 503)
    : json({ error: 'Runner authentication required' }, 401);
}

export async function sha256Hex(value: string): Promise<string> {
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(value));
  return [...new Uint8Array(digest)].map((byte) => byte.toString(16).padStart(2, '0')).join('');
}

function bearerToken(header: string | null): string | undefined {
  if (header === null || !header.startsWith('Bearer ')) return undefined;
  const token = header.slice('Bearer '.length).trim();
  return token === '' ? undefined : token;
}

function runnerSecretValue(env: RunnerAuthEnv): string | undefined {
  const value = env.ALLY_RUNNER_SECRET;
  return value === undefined || value.trim() === '' ? undefined : value;
}

function json(value: unknown, status: number): Response {
  return new Response(JSON.stringify(value), { status, headers: JSON_HEADERS });
}
