import type { BrowserWorker } from '@cloudflare/playwright';
import type { AuthEnv } from './auth.ts';
import type { RunnerAuthEnv } from './runner-auth.ts';

export interface Env extends AuthEnv, RunnerAuthEnv {
  readonly BROWSER: BrowserWorker;
  readonly DB: D1Database;
  readonly ARTIFACTS: R2Bucket;
  readonly AUDIT_QUEUE: Queue<QueueMessageBody>;
  readonly AUDIT_RUNNER: ContainerNamespace;
  readonly AI?: AiBinding;
  /** Set to `off` only on a host where Chromium's sandbox cannot start. */
  readonly ALLY_CHROMIUM_SANDBOX?: string;
  /** Emergency switch for audit submission. Set to "false" to reject new work. */
  readonly AUDITS_ENABLED?: string;
  /** Rolling audit quota window in days. Defaults to 30. */
  readonly ALLY_AUDIT_WINDOW_DAYS?: string;
  /** Caps accepted audit submissions per authenticated user within the rolling window. Defaults to 30. */
  readonly ALLY_USER_AUDIT_WINDOW_LIMIT?: string;
  /** Caps accepted audit submissions across the deployment within the rolling window. Defaults to 30. */
  readonly ALLY_GLOBAL_AUDIT_WINDOW_LIMIT?: string;
  /** Caps queued/running audit work across the deployment. Defaults to 1. */
  readonly ALLY_GLOBAL_ACTIVE_AUDIT_LIMIT?: string;
  /** Caps re-claim attempts per audit. Defaults to 3 when unset. */
  readonly AUDIT_MAX_ATTEMPTS?: string;
  /** Who runs new audits: `cloudflare` (default) or `external`. */
  readonly ALLY_AUDIT_TARGET?: string;
  /** Caps queued/running audits on external runners, which have no bill. Defaults to 5. */
  readonly ALLY_EXTERNAL_ACTIVE_AUDIT_LIMIT?: string;
  /** Minutes an audit may wait for an external runner before it is closed. Defaults to 60. */
  readonly ALLY_EXTERNAL_QUEUED_TIMEOUT_MINUTES?: string;
  /** How many external runners may start one audit, counting those that died. Defaults to 2. */
  readonly ALLY_EXTERNAL_MAX_ATTEMPTS?: string;
  /** Minutes an audit may wait for the Cloudflare container before it is closed. Defaults to 15. */
  readonly ALLY_QUEUED_TIMEOUT_MINUTES?: string;
  /** Seconds a runner may stay silent before its audit is taken away. Defaults to 150. */
  readonly ALLY_SILENT_RUNNER_SECONDS?: string;
  /** Comma-separated internal hosts that may be audited anyway. Leave unset in production. */
  readonly ALLY_SSRF_ALLOW_HOSTS?: string;
  /** Workers AI model for AI-assisted review. Defaults to Gemma 4 26B A4B. */
  readonly ALLY_AI_MODEL?: string;
  /** Per-task Workers AI timeout in milliseconds. Defaults to 30000. */
  readonly ALLY_AI_TIMEOUT_MS?: string;
}

/**
 * The wire shape of a queued audit job. Deliberately smaller than
 * `@ally/runner-core`'s `AuditJob` (no `attempt`) — the Worker's D1 row is
 * the single source of truth for attempt counts, established at claim time,
 * not carried on the queue message.
 */
export interface AuditJobMessage {
  readonly id: string;
  readonly url: string;
  readonly options?: AuditJobOptions;
}

export interface AuditJobOptions {
  readonly keyboard?: boolean;
  readonly recommendations?: boolean;
  readonly markupValidation?: boolean;
  readonly aiReview?: boolean;
}

/** Asks for the AI review of an audit whose result is already saved. */
export interface AiReviewMessage {
  readonly id: string;
  readonly kind: 'ai-review';
}

export type QueueMessageBody = AuditJobMessage | AiReviewMessage;

export interface AiBinding {
  run(model: string, input: unknown): Promise<unknown>;
}

export interface D1Database {
  prepare(query: string): D1PreparedStatement;
  /** Runs the statements in one transaction. */
  batch(statements: D1PreparedStatement[]): Promise<readonly D1Result[]>;
}

export interface D1PreparedStatement {
  bind(...values: readonly unknown[]): D1PreparedStatement;
  first<T = unknown>(): Promise<T | null>;
  all<T = unknown>(): Promise<{ readonly results: readonly T[] }>;
  run(): Promise<D1Result>;
}

export interface D1Result {
  readonly meta?: {
    readonly changes?: number;
  };
}

export interface R2Bucket {
  put(
    key: string,
    value: string | ArrayBuffer | ReadableStream,
    options?: { httpMetadata?: R2HttpMetadata },
  ): Promise<unknown>;
  head(key: string): Promise<unknown>;
  createMultipartUpload(
    key: string,
    options?: { httpMetadata?: R2HttpMetadata },
  ): Promise<{ readonly uploadId: string }>;
  resumeMultipartUpload(key: string, uploadId: string): R2MultipartUpload;
  get(key: string): Promise<R2ObjectBody | null>;
  delete(keys: string | string[]): Promise<void>;
  /** At most 1,000 objects a page, which is also the most `delete` takes. */
  list(options: { readonly prefix: string }): Promise<{
    readonly objects: readonly { readonly key: string }[];
    readonly truncated: boolean;
  }>;
}

export interface R2HttpMetadata {
  readonly contentType?: string;
  readonly contentEncoding?: string;
}

/** Every part but the last must have the same size, of at least 5 MiB. */
export interface R2MultipartUpload {
  uploadPart(partNumber: number, value: ArrayBuffer): Promise<R2UploadedPart>;
  complete(parts: R2UploadedPart[]): Promise<unknown>;
}

export interface R2UploadedPart {
  readonly partNumber: number;
  readonly etag: string;
}

export interface R2ObjectBody {
  readonly body: ReadableStream;
  readonly httpMetadata?: R2HttpMetadata;
}

export interface Queue<T> {
  send(message: T): Promise<void>;
}

export interface ContainerNamespace {
  getByName(name: string): ContainerStub;
}

export interface ContainerStub {
  startAndWaitForPorts(options?: {
    readonly startOptions?: {
      readonly envVars?: Record<string, string>;
    };
  }): Promise<void>;
  fetch(input: RequestInfo | URL, init?: RequestInit): Promise<Response>;
}
