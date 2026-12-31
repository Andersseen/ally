import type { AuditRow } from './audit-store.ts';
import { attemptPrefix } from './audit-store.ts';
import type { Env, R2UploadedPart } from './bindings.ts';
import { isRecord, json, readJsonObject } from './http.ts';

/**
 * Results arrive as gzip in parts, because a page with thousands of problems
 * gives more JSON than a Worker accepts, or holds in memory, in one request.
 */
const ARTIFACT_NAME = /^(?:audit|raw\/[A-Za-z0-9_-][A-Za-z0-9._-]*)\.json$/;

export const ARTIFACT_METADATA = {
  contentType: 'application/json; charset=utf-8',
  contentEncoding: 'gzip',
};

export function isArtifactName(value: unknown): value is string {
  return typeof value === 'string' && ARTIFACT_NAME.test(value);
}

export async function startUpload(row: AuditRow, request: Request, env: Env): Promise<Response> {
  const name = (await readJsonObject(request))?.name;
  if (!isArtifactName(name)) return json({ error: 'Unknown artifact name' }, 400);

  const upload = await env.ARTIFACTS.createMultipartUpload(`${attemptPrefix(row)}${name}`, {
    httpMetadata: ARTIFACT_METADATA,
  });
  return json({ uploadId: upload.uploadId });
}

export async function uploadPart(row: AuditRow, request: Request, env: Env): Promise<Response> {
  const query = new URL(request.url).searchParams;
  const name = query.get('name');
  const uploadId = query.get('uploadId');
  const part = Number(query.get('part'));
  if (!isArtifactName(name) || uploadId === null || !Number.isInteger(part) || part < 1) {
    return json({ error: 'name, uploadId and part are required' }, 400);
  }

  const upload = env.ARTIFACTS.resumeMultipartUpload(`${attemptPrefix(row)}${name}`, uploadId);
  return json(await upload.uploadPart(part, await request.arrayBuffer()));
}

export async function finishUpload(row: AuditRow, request: Request, env: Env): Promise<Response> {
  const body = await readJsonObject(request);
  const parts = Array.isArray(body?.parts) ? body.parts.filter(isUploadedPart) : [];
  if (!isArtifactName(body?.name) || typeof body.uploadId !== 'string' || parts.length === 0) {
    return json({ error: 'name, uploadId and parts are required' }, 400);
  }

  const key = `${attemptPrefix(row)}${body.name}`;
  await env.ARTIFACTS.resumeMultipartUpload(key, body.uploadId).complete(parts);
  return json({ ok: true });
}

function isUploadedPart(value: unknown): value is R2UploadedPart {
  return isRecord(value) && typeof value.partNumber === 'number' && typeof value.etag === 'string';
}
