import type { Env } from './bindings.ts';
import { webOrigin } from './auth.ts';

export const JSON_HEADERS = { 'content-type': 'application/json; charset=utf-8' };

export function json(value: unknown, status = 200): Response {
  return new Response(JSON.stringify(value), { status, headers: JSON_HEADERS });
}

export function redirect(location: string, cookies: readonly string[] = []): Response {
  const headers = new Headers({ location });
  for (const cookie of cookies) headers.append('set-cookie', cookie);
  return new Response(null, { status: 302, headers });
}

export async function readJsonObject(
  request: Request,
): Promise<Record<string, unknown> | undefined> {
  const body: unknown = await request.json().catch(() => undefined);
  return isRecord(body) ? body : undefined;
}

export function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null;
}

export function firstLine(error: unknown): string {
  const message = error instanceof Error ? error.message : String(error);
  return message.split('\n')[0]?.trim() ?? message;
}

export function log(
  level: 'info' | 'warn' | 'error',
  message: string,
  fields: Record<string, unknown> = {},
): void {
  const line = JSON.stringify({ level, message, ...fields });
  if (level === 'error') console.error(line);
  else if (level === 'warn') console.warn(line);
  else console.log(line);
}

export function withCors(response: Response, request: Request, env: Env): Response {
  const headers = new Headers(response.headers);
  headers.set('access-control-allow-origin', allowedOrigin(request.headers.get('origin'), env));
  headers.set('access-control-allow-methods', 'GET, POST, DELETE, OPTIONS');
  headers.set('access-control-allow-headers', 'content-type');
  headers.set('access-control-allow-credentials', 'true');
  headers.set('vary', 'Origin');
  return withHeaders(response, headers);
}

/** The same answer with other headers. */
export function withHeaders(response: Response, headers: Headers): Response {
  return new Response(response.body, {
    status: response.status,
    statusText: response.statusText,
    headers,
    ...keepEncoding(headers.get('content-encoding')),
  });
}

/**
 * The Workers runtime compresses a body that has a `content-encoding`. This tells
 * it that the body already is. Node ignores it.
 */
export function keepEncoding(encoding: string | null | undefined): object {
  return encoding === null || encoding === undefined ? {} : { encodeBody: 'manual' };
}

function allowedOrigin(origin: string | null, env: Env): string {
  const configured = webOrigin(env);
  const allowed = new Set([
    configured,
    'http://127.0.0.1:4321',
    'http://localhost:4321',
    'http://127.0.0.1:4323',
    'http://localhost:4323',
    'http://127.0.0.1:4324',
    'http://localhost:4324',
    // The Pages project's default domain, live until/alongside the custom
    // domain configured via PUBLIC_WEB_ORIGIN.
    'https://ally-audit-web.pages.dev',
  ]);

  return origin !== null && allowed.has(origin) ? origin : configured;
}
