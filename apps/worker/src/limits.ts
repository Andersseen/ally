import type { Env } from './bindings.ts';

const MINUTE_MS = 60_000;
const DAY_MS = 24 * 60 * MINUTE_MS;

export interface Limits {
  readonly windowMs: number;
  readonly userWindow: number;
  readonly globalWindow: number;
  readonly active: number;
  readonly maxAttempts: number;
  /** How long an audit may wait for a runner. */
  readonly queuedTimeoutMs: number;
  /** How long a runner may go without reporting before it is taken for dead. */
  readonly silentRunnerMs: number;
}

export function limitsOf(env: Env): Limits {
  return {
    windowMs: positiveInteger(env.ALLY_AUDIT_WINDOW_DAYS, 30) * DAY_MS,
    userWindow: positiveInteger(env.ALLY_USER_AUDIT_WINDOW_LIMIT, 30),
    globalWindow: positiveInteger(env.ALLY_GLOBAL_AUDIT_WINDOW_LIMIT, 30),
    active: positiveInteger(env.ALLY_GLOBAL_ACTIVE_AUDIT_LIMIT, 1),
    maxAttempts: positiveInteger(env.AUDIT_MAX_ATTEMPTS, 3),
    queuedTimeoutMs: positiveInteger(env.ALLY_QUEUED_TIMEOUT_MINUTES, 15) * MINUTE_MS,
    silentRunnerMs: positiveInteger(env.ALLY_SILENT_RUNNER_MINUTES, 5) * MINUTE_MS,
  };
}

export function auditsEnabled(env: Env): boolean {
  return env.AUDITS_ENABLED?.trim().toLowerCase() !== 'false';
}

function positiveInteger(value: string | undefined, fallback: number): number {
  const parsed = Number(value);
  return Number.isInteger(parsed) && parsed > 0 ? parsed : fallback;
}
