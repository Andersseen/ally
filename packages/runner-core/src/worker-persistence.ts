import { gzip } from 'node:zlib';
import { promisify } from 'node:util';
import type { AuditRun, AuditStageEvent } from '@ally/core';
import { AUDIT_FILE_NAME, RAW_DIR_NAME, rawFileName, serializeJson } from '@ally/reporter-json';
import type { FailureCategory } from './errors.js';
import { logEvent } from './logging.js';
import type { AuditJob, ClaimResult, RunnerPersistencePort } from './ports.js';

export interface WorkerClientConfig {
  readonly baseUrl: string;
  readonly secret: string;
  readonly runnerId: string;
  /** How to reach the API. The local server answers in process instead of over the network. */
  readonly fetch?: (url: string, init: RequestInit) => Promise<Response>;
}

/** The Worker answered, and said no. */
export class RunnerApiError extends Error {
  override readonly name = 'RunnerApiError';
  readonly status: number;

  constructor(path: string, status: number) {
    super(`Runner API "${path}" failed with HTTP ${String(status)}.`);
    this.status = status;
  }
}

/** R2 wants every part but the last to have the same size, of at least 5 MiB. */
const PART_BYTES = 8 * 1024 * 1024;
const UPLOAD_TRIES = 3;
const REQUEST_TIMEOUT_MS = 60_000;

/** How busy a runner is, shown in the dashboard. */
export interface RunnerLoad {
  readonly active: number;
  readonly capacity: number;
}

export interface RunnerClient {
  /** The next audit for this runner, already claimed, or `null` when there is none. */
  readonly next: (load: RunnerLoad) => Promise<AuditJob | null>;
  /** Says the runner is alive even when it has nothing to do. */
  readonly reportPresence: (load: RunnerLoad) => Promise<void>;
  /** Claims a job the queue handed over. `null` when it is already over. */
  readonly claim: (job: AuditJob) => Promise<AuditJob | null>;
  /** Keeps a claimed audit. `false` when it was stopped or given to another runner. */
  readonly keep: (job: AuditJob) => Promise<boolean>;
  /** Everything that happens to an audit after it is claimed. */
  readonly persistence: RunnerPersistencePort;
}

/**
 * The runner's only way to change hosted audit state: authenticated calls
 * to the Worker's `/api/runner/*` surface. The runner holds no D1/R2
 * bindings itself — the Worker remains the sole owner of persistence, which
 * is what keeps this an execution plane rather than a second control plane.
 */
export function createRunnerClient(config: WorkerClientConfig): RunnerClient {
  const send = async (
    path: string,
    body: string | Uint8Array<ArrayBuffer>,
    attempt?: number,
  ): Promise<Record<string, unknown>> => {
    const response = await (config.fetch ?? fetch)(`${config.baseUrl}/api/runner/${path}`, {
      method: 'POST',
      headers: {
        authorization: `Bearer ${config.secret}`,
        'content-type': typeof body === 'string' ? 'application/json' : 'application/octet-stream',
        ...(attempt === undefined ? {} : { 'x-ally-attempt': String(attempt) }),
      },
      body,
      signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
    });
    if (!response.ok) throw new RunnerApiError(path.split('?')[0] ?? path, response.status);

    const parsed: unknown = await response.json().catch(() => ({}));
    return typeof parsed === 'object' && parsed !== null ? (parsed as Record<string, unknown>) : {};
  };

  const call = (job: AuditJob, action: string, body: unknown = {}) =>
    send(`audits/${job.id}/${action}`, JSON.stringify(body), job.attempt);

  const upload = async (job: AuditJob, name: string, content: Uint8Array): Promise<void> => {
    const { uploadId } = await retrying(() => call(job, 'upload', { name }));
    if (typeof uploadId !== 'string') throw new Error('The Worker did not open the upload.');

    const parts: unknown[] = [];
    for (let start = 0; start < content.length; start += PART_BYTES) {
      const query = new URLSearchParams({ name, uploadId, part: String(parts.length + 1) });
      const part = new Uint8Array(content.subarray(start, start + PART_BYTES));
      parts.push(
        await retrying(() => send(`audits/${job.id}/part?${query.toString()}`, part, job.attempt)),
      );
    }
    await call(job, 'uploaded', { name, uploadId, parts });
  };

  return {
    async next(load) {
      const { job } = await send('next', JSON.stringify(load));
      return isJob(job) ? job : null;
    },

    async reportPresence(load) {
      await send('heartbeat', JSON.stringify(load));
    },

    async claim(job) {
      const { terminal, attempt } = await send(
        `audits/${job.id}/claim`,
        JSON.stringify({ runnerId: config.runnerId }),
      );
      return terminal === true
        ? null
        : { ...job, attempt: typeof attempt === 'number' ? attempt : job.attempt };
    },

    async keep(job) {
      try {
        await call(job, 'heartbeat');
        return true;
      } catch (error) {
        const refused =
          error instanceof RunnerApiError && (error.status === 409 || error.status === 404);
        if (refused) return false;
        throw error;
      }
    },

    persistence: {
      claim: (): Promise<ClaimResult> => Promise.resolve('claimed'),

      async markRunning(job): Promise<void> {
        await call(job, 'running');
      },

      async reportStage(job, event: AuditStageEvent): Promise<void> {
        await call(job, 'stage', {
          stage: event.stage,
          status: event.status,
          ...(event.durationMs === undefined ? {} : { durationMs: event.durationMs }),
        });
      },

      async markPersisting(job): Promise<void> {
        await call(job, 'persisting');
      },

      async complete(job, run: AuditRun): Promise<void> {
        for (const [engineId, output] of run.raw) {
          const name = `${RAW_DIR_NAME}/${rawFileName(engineId)}`;
          // Kept to diagnose the engines. Losing one must not lose the audit.
          const content = await compress(output).catch(() => undefined);
          if (content === undefined) {
            logEvent('warn', 'raw_output_too_large', { auditId: job.id, engineId });
          } else {
            await upload(job, name, content);
          }
        }
        await upload(job, AUDIT_FILE_NAME, await compress(run.result));

        const { score, summary, coverage, aiReview } = run.result;
        await call(job, 'complete', {
          result: {
            score,
            summary,
            coverage,
            ...(aiReview === undefined ? {} : { aiReview: { status: aiReview.status } }),
          },
        });
      },

      async fail(job, category: FailureCategory, message: string): Promise<void> {
        await call(job, 'fail', { category, message });
      },
    },
  };
}

const compressBytes = promisify(gzip);

async function compress(value: unknown): Promise<Uint8Array> {
  return compressBytes(serializeJson(value));
}

/** A dropped connection in the middle of a large upload should not cost the whole audit. */
async function retrying<T>(use: () => Promise<T>): Promise<T> {
  for (let attempt = 1; ; attempt += 1) {
    try {
      return await use();
    } catch (error) {
      const refused = error instanceof RunnerApiError && error.status < 500;
      if (refused || attempt >= UPLOAD_TRIES) throw error;
      await new Promise((resolve) => setTimeout(resolve, 500 * 2 ** attempt));
    }
  }
}

function isJob(value: unknown): value is AuditJob {
  if (typeof value !== 'object' || value === null) return false;
  const job = value as Partial<AuditJob>;
  return (
    typeof job.id === 'string' && typeof job.url === 'string' && typeof job.attempt === 'number'
  );
}
