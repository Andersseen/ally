import { randomUUID } from 'node:crypto';
import type { AuditBudgets, NetworkPolicy, WorkerClientConfig } from '@ally/runner-core';

/** What running an audit needs, wherever the audit comes from. */
export interface ExecutionConfig {
  /** How to talk to the Ally Worker. */
  readonly worker: WorkerClientConfig;
  readonly budgets: AuditBudgets;
  readonly networkPolicy: NetworkPolicy;
  readonly healthPort: number;
  /** How often the Worker hears that an audit is still being worked on. */
  readonly heartbeatMs: number;
  readonly hardTimeoutMs: number;
}

/** What a runner that asks for its own work needs on top. */
export interface RunnerConfig extends ExecutionConfig {
  /** Audits at the same time. Each one is a browser: count about 2 GB of memory. */
  readonly concurrency: number;
  /** Shortest and longest wait between two questions when there is no work. */
  readonly minWaitMs: number;
  readonly maxWaitMs: number;
}

const REQUIRED_VARS = ['ALLY_WORKER_BASE_URL', 'ALLY_RUNNER_SECRET'] as const;

/** On top of the time an audit has: ending it properly and uploading the result. */
const UPLOAD_ALLOWANCE_MS = 5 * 60_000;

/**
 * Reads the environment and fails with one error listing everything missing: a
 * process with half its configuration should refuse to start, not limp along.
 */
export function loadExecutionConfig(env: NodeJS.ProcessEnv = process.env): ExecutionConfig {
  const missing = REQUIRED_VARS.filter((name) => isBlank(env[name]));
  if (missing.length > 0) {
    throw new Error(`Missing required runner environment variables: ${missing.join(', ')}`);
  }

  const budgets: AuditBudgets = {
    navigationTimeoutMs: readIntEnv(env, 'ALLY_NAVIGATION_TIMEOUT_MS', 30_000),
    auditTimeoutMs: readIntEnv(env, 'ALLY_AUDIT_TIMEOUT_MS', 120_000),
    maxRedirects: readIntEnv(env, 'ALLY_MAX_REDIRECTS', 5),
  };
  const secret = requireVar(env, 'ALLY_RUNNER_SECRET');
  const runnerId = env.ALLY_RUNNER_ID;
  // Empty in production. See `NetworkPolicy`.
  const allowed = (env.ALLY_SSRF_ALLOW_HOSTS ?? '').split(',').map((host) => host.trim());

  return {
    worker: {
      baseUrl: requireVar(env, 'ALLY_WORKER_BASE_URL').replace(/\/$/, ''),
      secret,
      runnerId: isBlank(runnerId) ? defaultRunnerId(secret) : runnerId.trim(),
    },
    budgets,
    networkPolicy: { allowHostnames: new Set(allowed.filter((host) => host !== '')) },
    healthPort: readIntEnv(env, 'ALLY_HEALTH_PORT', 8080),
    heartbeatMs: readIntEnv(env, 'ALLY_HEARTBEAT_MS', 30_000),
    hardTimeoutMs: budgets.auditTimeoutMs + UPLOAD_ALLOWANCE_MS,
  };
}

export function loadRunnerConfig(env: NodeJS.ProcessEnv = process.env): RunnerConfig {
  const minWaitMs = readIntEnv(env, 'ALLY_POLL_MIN_MS', 2_000);
  return {
    ...loadExecutionConfig(env),
    concurrency: readIntEnv(env, 'ALLY_CONCURRENCY', 2),
    minWaitMs,
    maxWaitMs: Math.max(minWaitMs, readIntEnv(env, 'ALLY_POLL_MAX_MS', 30_000)),
  };
}

function requireVar(env: NodeJS.ProcessEnv, name: string): string {
  const value = env[name];
  if (isBlank(value)) throw new Error(`Missing required environment variable: ${name}`);
  return value.trim();
}

function isBlank(value: string | undefined): value is undefined {
  return value === undefined || value.trim() === '';
}

function readIntEnv(env: NodeJS.ProcessEnv, name: string, fallback: number): number {
  const value = Number(env[name]);
  return Number.isInteger(value) && value > 0 ? value : fallback;
}

/** The token of an external runner starts with its name: `<id>.<secret>`. */
function defaultRunnerId(secret: string): string {
  const [name, rest] = secret.split('.');
  return rest === undefined || name === undefined || name === ''
    ? `runner-${randomUUID().slice(0, 8)}`
    : name;
}
