import {
  buildAiReviewPrompt,
  createWcagReviewSummary,
  runAiReviewTasks,
  validateAiReviewResult,
} from '@ally/analyzer-ai';
import type { AiReviewProvider, AiReviewReport } from '@ally/analyzer-ai';
import { serializeJson } from '@ally/reporter-json';
import { deleteArtifacts, findAuditById } from './audit-store.ts';
import type { AiBinding, Env } from './bindings.ts';
import { JSON_HEADERS, isRecord } from './http.ts';

export const DEFAULT_WORKERS_AI_MODEL = '@cf/google/gemma-4-26b-a4b-it';

export interface AiReviewEnv {
  readonly AI?: AiBinding;
  readonly ALLY_AI_MODEL?: string;
  readonly ALLY_AI_TIMEOUT_MS?: string;
}

/**
 * Adds the AI review to a result that is already saved. It runs on its own queue
 * message, so the report never waits for it and a failure here loses nothing.
 */
export async function reviewSavedResult(id: string, env: Env): Promise<void> {
  const audit = await findAuditById(id, env);
  if (audit === null || audit.artifact_key === null) return;
  const object = await env.ARTIFACTS.get(audit.artifact_key);
  if (object === null) return;

  const saved: unknown = JSON.parse(await object.text());
  if (!isRecord(saved)) return;
  const reviewed = await enrichResultWithWorkersAi(saved, env);
  if (reviewed === saved) return;

  await env.ARTIFACTS.put(audit.artifact_key, serializeJson(reviewed), {
    httpMetadata: { contentType: JSON_HEADERS['content-type'] },
  });
  // Deleted while the model was thinking: do not leave the file behind.
  if ((await findAuditById(id, env)) === null) await deleteArtifacts(id, env);
}

export async function enrichResultWithWorkersAi(
  result: Record<string, unknown>,
  env: AiReviewEnv,
): Promise<Record<string, unknown>> {
  const report = readPendingReport(result.aiReview);
  if (report === undefined) return result;

  const model = env.ALLY_AI_MODEL?.trim() || DEFAULT_WORKERS_AI_MODEL;
  if (env.AI === undefined) {
    return {
      ...result,
      aiReview: {
        ...report,
        model,
        status: 'unavailable',
        reviews: report.reviews.map((review) => ({
          ...review,
          status: 'skipped',
          error: 'Workers AI binding is not configured.',
        })),
        error: 'Workers AI binding is not configured.',
      },
    };
  }

  const provider = createCloudflareAiReviewProvider(env.AI);
  const timeoutMs = positiveInteger(env.ALLY_AI_TIMEOUT_MS, 30_000);
  const aiReview = await runAiReviewTasks(report.tasks, provider, {
    model,
    timeoutMs,
    providerName: 'cloudflare-workers-ai',
  });
  return {
    ...result,
    aiReview,
    // It counts the criteria the AI looked at, so it has to be worked out again.
    ...(Array.isArray(result.findings)
      ? {
          wcagReview: createWcagReviewSummary({
            findings: result.findings as Parameters<typeof createWcagReviewSummary>[0]['findings'],
            aiReview,
          }),
        }
      : {}),
  };
}

export function createCloudflareAiReviewProvider(ai: AiBinding): AiReviewProvider {
  return {
    async review(task, options) {
      const model = options?.model ?? DEFAULT_WORKERS_AI_MODEL;
      const response = await withTimeout(
        ai.run(model, {
          messages: buildAiReviewPrompt(task),
          temperature: 0,
          max_tokens: 400,
          response_format: { type: 'json_object' },
        }),
        options?.timeoutMs ?? 30_000,
      );
      return validateAiReviewResult(task, parseWorkersAiResponse(response));
    },
  };
}

function readPendingReport(value: unknown): AiReviewReport | undefined {
  if (!isRecord(value)) return undefined;
  if (value.enabled !== true || value.status !== 'pending') return undefined;
  if (!Array.isArray(value.tasks)) return undefined;
  return value as unknown as AiReviewReport;
}

function parseWorkersAiResponse(value: unknown): unknown {
  const text =
    typeof value === 'string'
      ? value
      : isRecord(value) && typeof value.response === 'string'
        ? value.response
        : isRecord(value) && typeof value.result === 'string'
          ? value.result
          : undefined;
  if (text === undefined) return value;
  const jsonStart = text.indexOf('{');
  const jsonEnd = text.lastIndexOf('}');
  if (jsonStart < 0 || jsonEnd < jsonStart) return value;
  try {
    return JSON.parse(text.slice(jsonStart, jsonEnd + 1));
  } catch {
    return value;
  }
}

function withTimeout<T>(promise: Promise<T>, timeoutMs: number): Promise<T> {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error('Workers AI review timed out.')), timeoutMs);
    promise.then(
      (value) => {
        clearTimeout(timer);
        resolve(value);
      },
      (error: unknown) => {
        clearTimeout(timer);
        reject(error instanceof Error ? error : new Error(String(error)));
      },
    );
  });
}

function positiveInteger(value: string | undefined, fallback: number): number {
  const parsed = Number(value);
  return Number.isInteger(parsed) && parsed > 0 ? parsed : fallback;
}
