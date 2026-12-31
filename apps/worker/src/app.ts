import {
  cancelAudit,
  createAudit,
  deleteAudit,
  getAudit,
  getAuditResult,
  listAudits,
  sendToCloudflare,
} from './audit-routes.ts';
import {
  completeAuthLogin,
  getAuthSession,
  logout,
  requireAuth,
  startAuthLogin,
} from './auth-routes.ts';
import type { AuthSession } from './auth.ts';
import type { Env } from './bindings.ts';
import { firstLine, json, log, withCors } from './http.ts';
import { identifyRunner } from './runner-auth.ts';
import { listRunners } from './runner-list.ts';
import {
  handleRunnerRoute,
  isRunnerAction,
  runnerHeartbeat,
  takeNextAudit,
} from './runner-routes.ts';
import { withSecurityHeaders } from './security-headers.ts';

/** What only the Cloudflare deployment can do. */
export interface PlatformRoutes {
  readonly compatibility?: (url: URL, env: Env) => Promise<Response>;
}

/**
 * The whole HTTP API, with no Cloudflare import: `index.ts` serves it from the
 * Worker and `local-dev.ts` from Node, so what is tried locally is what runs in
 * production.
 */
export async function handleRequest(
  request: Request,
  env: Env,
  platform: PlatformRoutes = {},
): Promise<Response> {
  return withSecurityHeaders(await route(request, env, platform));
}

async function route(request: Request, env: Env, platform: PlatformRoutes): Promise<Response> {
  if (request.method === 'OPTIONS') {
    return withCors(new Response(null, { status: 204 }), request, env);
  }

  const url = new URL(request.url);
  const endpoint = `${request.method} ${url.pathname}`;

  try {
    if (endpoint === 'GET /api/auth/login') return await startAuthLogin(request, env);
    if (endpoint === 'GET /api/auth/callback') return await completeAuthLogin(request, env);

    if (url.pathname.startsWith('/api/runner/'))
      return await routeForRunners(endpoint, request, env);

    return withCors(await routeForBrowsers(endpoint, url, request, env, platform), request, env);
  } catch (error) {
    log('error', 'request_failed', { error: firstLine(error) });
    return withCors(json({ error: 'Internal server error' }, 500), request, env);
  }
}

async function routeForRunners(endpoint: string, request: Request, env: Env): Promise<Response> {
  const [, id, action] = /^POST \/api\/runner\/audits\/([^/]+)\/([^/]+)$/.exec(endpoint) ?? [];
  const isGeneral =
    endpoint === 'POST /api/runner/next' || endpoint === 'POST /api/runner/heartbeat';
  if (!isGeneral && !(id !== undefined && isRunnerAction(action))) {
    return json({ error: 'Not found' }, 404);
  }

  const runner = await identifyRunner(request, env);
  if (runner instanceof Response) return runner;
  if (id !== undefined && isRunnerAction(action)) {
    return handleRunnerRoute(id, action, request, env, runner);
  }
  return endpoint === 'POST /api/runner/next'
    ? takeNextAudit(request, env, runner)
    : runnerHeartbeat(request, env, runner);
}

async function routeForBrowsers(
  endpoint: string,
  url: URL,
  request: Request,
  env: Env,
  platform: PlatformRoutes,
): Promise<Response> {
  if (endpoint === 'GET /api/auth/session') return getAuthSession(request, env);
  if (endpoint === 'POST /api/auth/logout') return logout();

  const handler = signedInHandler(endpoint, url, request, env, platform);
  if (handler === undefined) return json({ error: 'Not found' }, 404);

  const session = await requireAuth(request, env);
  return session instanceof Response ? session : handler(session);
}

function signedInHandler(
  endpoint: string,
  url: URL,
  request: Request,
  env: Env,
  platform: PlatformRoutes,
): ((session: AuthSession) => Promise<Response>) | undefined {
  if (endpoint === 'POST /api/audits') return (session) => createAudit(request, env, session);
  if (endpoint === 'GET /api/audits') return (session) => listAudits(env, session);

  if (endpoint === 'GET /api/runners') return () => listRunners(env);

  const { compatibility } = platform;
  if (endpoint === 'GET /api/compatibility' && compatibility !== undefined) {
    return () => compatibility(url, env);
  }

  const [, method, id, action] =
    /^([A-Z]+) \/api\/audits\/([^/]+)(?:\/([^/]+))?$/.exec(endpoint) ?? [];
  if (id === undefined) return undefined;

  switch (action === undefined ? method : `${method ?? ''} ${action}`) {
    case 'GET':
      return (session) => getAudit(id, env, session);
    case 'DELETE':
      return (session) => deleteAudit(id, env, session);
    case 'GET result':
      return (session) => getAuditResult(id, env, session);
    case 'POST cancel':
      return (session) => cancelAudit(id, env, session);
    case 'POST send-to-cloudflare':
      return (session) => sendToCloudflare(id, env, session);
    default:
      return undefined;
  }
}
