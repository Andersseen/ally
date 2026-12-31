import type { Env } from './bindings.ts';

const MINUTE_MS = 60_000;
const DAY_MS = 24 * 60 * MINUTE_MS;

export interface Limits {
  readonly windowMs: number;
  readonly userWindow: number;
  readonly globalWindow: number;
  readonly active: number;
  readonly externalActive: number;
  readonly maxAttempts: number;
  readonly externalMaxAttempts: number;
  /** How long an audit may wait for a runner. */
  readonly queuedTimeoutMs: Readonly<Record<AuditTarget, number>>;
  /** How long a runner may go without reporting before it is taken for dead. */
  readonly silentRunnerMs: number;
}

export function limitsOf(env: Env): Limits {
  return {
    windowMs: positiveInteger(env.ALLY_AUDIT_WINDOW_DAYS, 30) * DAY_MS,
    userWindow: positiveInteger(env.ALLY_USER_AUDIT_WINDOW_LIMIT, 30),
    globalWindow: positiveInteger(env.ALLY_GLOBAL_AUDIT_WINDOW_LIMIT, 30),
    active: positiveInteger(env.ALLY_GLOBAL_ACTIVE_AUDIT_LIMIT, 1),
    externalActive: positiveInteger(env.ALLY_EXTERNAL_ACTIVE_AUDIT_LIMIT, 5),
    maxAttempts: positiveInteger(env.AUDIT_MAX_ATTEMPTS, 3),
    externalMaxAttempts: positiveInteger(env.ALLY_EXTERNAL_MAX_ATTEMPTS, 2),
    queuedTimeoutMs: {
      cloudflare: positiveInteger(env.ALLY_QUEUED_TIMEOUT_MINUTES, 15) * MINUTE_MS,
      // Longer: the machine may be asleep, and the user can send it to Cloudflare.
      external: positiveInteger(env.ALLY_EXTERNAL_QUEUED_TIMEOUT_MINUTES, 60) * MINUTE_MS,
    },
    // Runners report every 30 seconds, so this is several reports lost in a row.
    silentRunnerMs: positiveInteger(env.ALLY_SILENT_RUNNER_SECONDS, 150) * 1000,
  };
}

/** Where new audits go. One place each, never both. */
export type AuditTarget = 'cloudflare' | 'external';

export function auditTarget(env: Env): AuditTarget {
  return env.ALLY_AUDIT_TARGET?.trim().toLowerCase() === 'external' ? 'external' : 'cloudflare';
}

export function activeLimit(limits: Limits, target: AuditTarget): number {
  return target === 'external' ? limits.externalActive : limits.active;
}

export function auditsEnabled(env: Env): boolean {
  return env.AUDITS_ENABLED?.trim().toLowerCase() !== 'false';
}

function positiveInteger(value: string | undefined, fallback: number): number {
  const parsed = Number(value);
  return Number.isInteger(parsed) && parsed > 0 ? parsed : fallback;
}
