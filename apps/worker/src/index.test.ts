import { describe, expect, test, vi } from 'vitest';
import { isAllowedUser } from './access.js';
import { sessionCookie } from './auth.js';
import type { Env } from './bindings.js';

// Both import `cloudflare:` modules, which only exist inside Workers. Nothing here
// starts a container or a browser.
vi.mock('@cloudflare/playwright', () => ({ acquire: vi.fn(), connect: vi.fn() }));
vi.mock('./audit-runner-container.js', () => ({ AuditRunnerContainer: class {} }));

const { default: worker } = await import('./index.js');

const USER = { id: 'user-1', email: 'user@example.com', name: 'Example', image: null };

function env(overrides: Partial<Env> = {}): Env {
  return {
    ALLY_SESSION_SECRET: 'test-session-secret',
    DEV_AUTH_CLIENT_SECRET: 'test-client-secret',
    PUBLIC_WEB_ORIGIN: 'https://ally.example',
    DB: {
      prepare: () => ({ bind: () => ({ all: () => Promise.resolve({ results: [] }) }) }),
    },
    ...overrides,
  } as unknown as Env;
}

async function get(path: string, target: Env): Promise<Response> {
  const cookie = (await sessionCookie(USER, target, true)).split(';')[0] ?? '';
  return worker.fetch(new Request(`https://ally.example${path}`, { headers: { cookie } }), target);
}

describe('isAllowedUser', () => {
  test('matches an id exactly and an email in any case', () => {
    expect(isAllowedUser(USER, 'other, user-1')).toBe(true);
    expect(isAllowedUser(USER, 'User@Example.com')).toBe(true);
    expect(isAllowedUser(USER, 'USER-1, other@example.com')).toBe(false);
  });

  test('lets nobody in when the list is empty', () => {
    for (const list of [undefined, '', ' , ']) expect(isAllowedUser(USER, list)).toBe(false);
    expect(isAllowedUser({ id: '', email: '' }, '@')).toBe(false);
  });
});

describe('access to the API', () => {
  test('serves an allowed account', async () => {
    const response = await get('/api/audits', env({ ALLY_ALLOWED_USERS: 'user-1' }));
    expect(response.status).toBe(200);
  });

  test.each([undefined, '', 'someone-else'])(
    'refuses a valid session when the list is %j',
    async (list) => {
      const target = env(list === undefined ? {} : { ALLY_ALLOWED_USERS: list });

      expect((await get('/api/audits', target)).status).toBe(403);

      const session = (await (await get('/api/auth/session', target)).json()) as object;
      expect(session).toMatchObject({ authenticated: false, denied: true });
      expect(JSON.stringify(session)).not.toContain(USER.email);
    },
  );
});

describe('security headers', () => {
  test('go out on every kind of answer', async () => {
    const target = env({ ALLY_ALLOWED_USERS: 'user-1' });
    const answers = [
      await get('/api/audits', target),
      await get('/api/nowhere', target),
      await get('/api/auth/callback?error=access_denied', target),
    ];

    for (const answer of answers) {
      expect(answer.headers.get('content-security-policy')).toContain("frame-ancestors 'none'");
      expect(answer.headers.get('strict-transport-security')).toContain('max-age=');
      expect(answer.headers.get('x-content-type-options')).toBe('nosniff');
      expect(answer.headers.get('referrer-policy')).toBe('no-referrer');
    }
  });
});
