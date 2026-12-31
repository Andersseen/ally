import { isAllowedUser } from './access.ts';
import {
  AuthConfigurationError,
  OidcError,
  authIsConfigured,
  authMissingConfiguration,
  authorizationUrl,
  clearSessionCookie,
  clearTransactionCookie,
  createLoginTransaction,
  discoverOidc,
  exchangeCode,
  fetchUserInfo,
  mergeAuthUsers,
  readSession,
  readTransaction,
  resolveOidcConfig,
  safeReturnTo,
  sessionCookie,
  transactionCookie,
  validateCallbackIssuer,
  verifyIdToken,
  webOrigin,
} from './auth.ts';
import type { AuthSession } from './auth.ts';
import type { Env } from './bindings.ts';
import { JSON_HEADERS, json, redirect } from './http.ts';

export async function getAuthSession(request: Request, env: Env): Promise<Response> {
  let session = null;
  try {
    session = await readSession(request.headers.get('cookie'), env);
  } catch (error) {
    if (!(error instanceof AuthConfigurationError)) throw error;
  }

  const config = resolveOidcConfig(env);
  const denied = session !== null && !isAllowedUser(session.user, env.ALLY_ALLOWED_USERS);
  if (denied) session = null;

  return json({
    authenticated: session !== null,
    denied,
    user: session?.user,
    expiresAt: session?.expiresAt,
    configured: authIsConfigured(env),
    missingConfiguration: authMissingConfiguration(env),
    provider: {
      issuer: config.issuer,
      clientId: config.clientId,
    },
    loginUrl: `/api/auth/login?returnTo=${encodeURIComponent('/dashboard')}`,
  });
}

export async function startAuthLogin(request: Request, env: Env): Promise<Response> {
  const requestUrl = new URL(request.url);
  if (!authIsConfigured(env)) {
    return redirect(authRedirectUrl(env, '/', 'auth_not_configured'));
  }
  const config = resolveOidcConfig(env);
  const transaction = createLoginTransaction(requestUrl.searchParams.get('returnTo') ?? '/');
  return redirect(await authorizationUrl(config, transaction), [
    transactionCookie(transaction, isSecureRequest(request)),
  ]);
}

export async function completeAuthLogin(request: Request, env: Env): Promise<Response> {
  const requestUrl = new URL(request.url);
  const transaction = readTransaction(request.headers.get('cookie'));
  const clearTransaction = clearTransactionCookie();
  const providerError = requestUrl.searchParams.get('error');
  const code = requestUrl.searchParams.get('code');
  const state = requestUrl.searchParams.get('state');
  const issuer = requestUrl.searchParams.get('iss');

  if (providerError !== null) {
    return redirect(authRedirectUrl(env, '/', providerError), [clearTransaction]);
  }

  if (transaction === null || code === null || state !== transaction.state) {
    return redirect(authRedirectUrl(env, '/', 'invalid_state'), [clearTransaction]);
  }

  try {
    const config = resolveOidcConfig(env);
    if (!validateCallbackIssuer(issuer, config)) {
      return redirect(authRedirectUrl(env, '/', 'invalid_issuer'), [clearTransaction]);
    }

    const endpoints = await discoverOidc(config);
    const tokens = await exchangeCode(config, endpoints, code, transaction.verifier);
    const idTokenUser = await verifyIdToken(config, endpoints, tokens.idToken, transaction.nonce);
    const userInfo = await fetchUserInfo(endpoints, tokens.accessToken);
    const user = mergeAuthUsers(idTokenUser, userInfo);
    if (!isAllowedUser(user, env.ALLY_ALLOWED_USERS)) {
      return redirect(authRedirectUrl(env, '/', 'not_allowed'), [clearTransaction]);
    }
    return redirect(authRedirectUrl(env, safeReturnTo(transaction.returnTo)), [
      clearTransaction,
      await sessionCookie(user, env, isSecureRequest(request)),
    ]);
  } catch (error) {
    if (error instanceof AuthConfigurationError) {
      return json({ error: error.message }, 503);
    }
    if (error instanceof OidcError) {
      return redirect(authRedirectUrl(env, '/', error.message), [clearTransaction]);
    }
    throw error;
  }
}

export function logout(): Response {
  return new Response(JSON.stringify({ ok: true }), {
    headers: {
      ...JSON_HEADERS,
      'set-cookie': clearSessionCookie(),
    },
  });
}

/** The signed-in user, or the answer to send when there is none. */
export async function requireAuth(request: Request, env: Env): Promise<AuthSession | Response> {
  if (!authIsConfigured(env)) {
    return json({ error: 'Authentication is not configured' }, 503);
  }

  try {
    const session = await readSession(request.headers.get('cookie'), env);
    if (session === null) return json({ error: 'Authentication required' }, 401);
    // Checked again here, so removing someone works at once and not when their
    // session expires.
    if (!isAllowedUser(session.user, env.ALLY_ALLOWED_USERS)) {
      return json({ error: 'This account is not allowed to use this deployment.' }, 403);
    }
    return session;
  } catch (error) {
    if (error instanceof AuthConfigurationError) {
      return json({ error: 'Authentication is not configured' }, 503);
    }
    throw error;
  }
}

function authRedirectUrl(env: Env, returnTo: string, error?: string): string {
  const url = new URL(safeReturnTo(returnTo), webOrigin(env));
  if (error !== undefined) url.searchParams.set('auth_error', error);
  return url.toString();
}

function isSecureRequest(request: Request): boolean {
  return new URL(request.url).protocol === 'https:';
}
