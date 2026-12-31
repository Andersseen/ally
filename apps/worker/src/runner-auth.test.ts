import { describe, expect, test } from 'vitest';
import { createLocalDatabase } from './local-bindings.ts';
import { identifyRunner, sha256Hex } from './runner-auth.ts';

const OWN = 'x'.repeat(40);

async function database() {
  const DB = createLocalDatabase();
  for (const id of ['mac', 'old']) {
    await DB.prepare(`INSERT INTO runners (id, secret_hash, created_at) VALUES (?, ?, '')`)
      .bind(id, await sha256Hex(OWN))
      .run();
  }
  await DB.prepare(`UPDATE runners SET revoked_at = '2026-01-01' WHERE id = 'old'`).run();
  return DB;
}

async function identify(authorization: string | undefined, secret: string | undefined) {
  const headers = authorization === undefined ? {} : { authorization };
  const answer = await identifyRunner(
    new Request('https://ally.example/api/runner/next', { method: 'POST', headers }),
    { DB: await database(), ...(secret === undefined ? {} : { ALLY_RUNNER_SECRET: secret }) },
  );
  return answer instanceof Response ? answer.status : answer;
}

describe('identifyRunner', () => {
  test('knows the Cloudflare container by the shared secret', async () => {
    expect(await identify('Bearer shared', 'shared')).toEqual({
      id: 'cloudflare',
      target: 'cloudflare',
    });
  });

  test('knows an external runner by a secret of its own', async () => {
    expect(await identify(`Bearer mac.${OWN}`, 'shared')).toEqual({
      id: 'mac',
      target: 'external',
    });
    // It works with no shared secret at all.
    expect(await identify(`Bearer mac.${OWN}`, undefined)).toMatchObject({ id: 'mac' });
  });

  test('refuses everything else', async () => {
    for (const header of [
      undefined,
      'shared',
      'Basic shared',
      'Bearer ',
      'Bearer wrong',
      `Bearer mac.${OWN}x`,
      `Bearer old.${OWN}`,
      `Bearer nobody.${OWN}`,
      `Bearer mac.${await sha256Hex(OWN)}`,
    ]) {
      expect(await identify(header, 'shared'), header).toBe(401);
    }
  });

  test('refuses everybody when nothing is configured', async () => {
    for (const secret of [undefined, '', '   ']) {
      expect(await identify('Bearer anything', secret)).toBe(503);
    }
  });
});
