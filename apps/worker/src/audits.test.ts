import { gunzipSync } from 'node:zlib';
import type { AuditRun } from '@ally/core';
import { createRunnerClient } from '@ally/runner-core';
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import { sessionCookie } from './auth.ts';
import type { AuditJobMessage, Env, QueueMessageBody } from './bindings.ts';
import { createLocalArtifacts, createLocalDatabase } from './local-bindings.ts';
import { sha256Hex } from './runner-auth.ts';

// Both import `cloudflare:` modules, which only exist inside Workers.
vi.mock('@cloudflare/playwright', () => ({ acquire: vi.fn(), connect: vi.fn() }));
vi.mock('./audit-runner-container.js', () => ({ AuditRunnerContainer: class {} }));

const { default: worker } = await import('./index.ts');

const SECRET = 'test-runner-secret';
const MINUTE = 60_000;
const DAY = 24 * 60 * MINUTE;

const RESULT = {
  score: { value: 71, version: 2 },
  summary: { uniqueFindings: 3, totalFindings: 5, enginesFailed: 0 },
  coverage: { enginesSucceeded: 5, enginesConfigured: 5 },
  findings: [],
};

/** The Worker as deployed, on a real SQLite database with the real migrations. */
function deployment(overrides: Partial<Env> = {}) {
  const queue: QueueMessageBody[] = [];
  const artifacts = createLocalArtifacts();
  const container = { startAndWaitForPorts: vi.fn(async () => {}), fetch: vi.fn() };
  const env = {
    ALLY_SESSION_SECRET: 'test-session-secret',
    DEV_AUTH_CLIENT_SECRET: 'test-client-secret',
    PUBLIC_WEB_ORIGIN: 'https://ally.example',
    ALLY_ALLOWED_USERS: 'ana,ben',
    ALLY_RUNNER_SECRET: SECRET,
    AUDIT_MAX_ATTEMPTS: '1',
    DB: createLocalDatabase(),
    ARTIFACTS: artifacts,
    AUDIT_QUEUE: {
      send: (message: QueueMessageBody) => {
        queue.push(message);
        return Promise.resolve();
      },
    },
    AUDIT_RUNNER: { getByName: () => container },
    ...overrides,
  } as unknown as Env;

  const as = async (user: string, method: string, path: string, body?: unknown) => {
    const account = { id: user, email: `${user}@example.com`, name: user, image: null };
    const cookie = (await sessionCookie(account, env, true)).split(';')[0] ?? '';
    const response = await worker.fetch(
      new Request(`https://ally.example/api${path}`, {
        method,
        headers: { cookie },
        ...(body === undefined ? {} : { body: JSON.stringify(body) }),
      }),
      env,
    );
    const bytes = Buffer.from(await response.arrayBuffer());
    const encoded = response.headers.get('content-encoding') === 'gzip';
    const text = (encoded ? gunzipSync(bytes) : bytes).toString();
    return {
      status: response.status,
      body: (text === '' ? {} : JSON.parse(text)) as Record<string, unknown>,
    };
  };

  /** The runner speaks for the attempt it claimed last, unless told otherwise. */
  const attempts = new Map<string, number>();
  const runner = async (id: string, action: string, body: unknown = {}, secret = SECRET) => {
    const response = await worker.fetch(
      new Request(`https://ally.example/api/runner/audits/${id}/${action}`, {
        method: 'POST',
        headers: {
          authorization: `Bearer ${secret}`,
          'x-ally-attempt': String(attempts.get(id) ?? 1),
        },
        body: JSON.stringify(body),
      }),
      env,
    );
    const answer = (await response.json()) as Record<string, unknown>;
    if (typeof answer.attempt === 'number') attempts.set(id, answer.attempt);
    return { status: response.status, body: answer };
  };

  /** The client the runner uses, talking to this deployment. */
  const client = (secret = SECRET) =>
    createRunnerClient({
      baseUrl: 'https://ally.example',
      secret,
      runnerId: 'test',
      fetch: (url, init) => worker.fetch(new Request(url, init), env),
    });

  /** Registers an external runner, as `runner:create` tells the operator to. */
  const addRunner = async (id: string) => {
    const secret = `${id}-secret`.padEnd(40, 'x');
    await env.DB.prepare(`INSERT INTO runners (id, secret_hash, created_at) VALUES (?, ?, '')`)
      .bind(id, await sha256Hex(secret))
      .run();
    return client(`${id}.${secret}`);
  };

  const submit = (user = 'ana', options?: unknown) =>
    as(user, 'POST', '/audits', { url: 'https://example.com/', options });

  const create = async (user = 'ana', options?: unknown): Promise<string> => {
    const { status, body } = await submit(user, options);
    expect(status, JSON.stringify(body)).toBe(202);
    return body.id as string;
  };

  const run = (result: unknown): AuditRun =>
    ({
      result,
      raw: new Map([
        ['axe', {}],
        ['alfa', {}],
      ]),
    }) as unknown as AuditRun;

  const finish = async (id: string, result: unknown = RESULT) => {
    const { claim, persistence } = client();
    const job = await claim({ id, url: 'https://example.com/', attempt: 1 });
    if (job === null) throw new Error('Not claimed.');
    await persistence.markRunning(job);
    await persistence.markPersisting(job);
    await persistence.complete(job, run(result));
  };

  const deliver = async (body: QueueMessageBody, attempts = 1) => {
    const message = { body, attempts, ack: vi.fn(), retry: vi.fn() };
    await worker.queue({ messages: [message] }, env);
    return message;
  };

  const files = async () => {
    // The local bucket pages by two, like R2 pages by a thousand.
    const { objects } = await artifacts.list({ prefix: '' });
    return objects.map((object) => object.key);
  };

  return {
    env,
    queue,
    container,
    artifacts,
    as,
    runner,
    client,
    addRunner,
    run,
    submit,
    create,
    finish,
    deliver,
    files,
  };
}

const later = (ms: number): void => void vi.setSystemTime(Date.now() + ms);

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'], now: new Date('2026-01-10T12:00:00Z') });
  vi.spyOn(console, 'log').mockReturnValue();
  vi.spyOn(console, 'warn').mockReturnValue();
  vi.spyOn(console, 'error').mockReturnValue();
});

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe('an audit from start to finish', () => {
  test('is queued with its options, runs and can be read only by its owner', async () => {
    const { queue, as, create, finish } = deployment();
    const id = await create('ana', { keyboard: false, aiReview: true });

    const options = {
      keyboard: false,
      recommendations: false,
      markupValidation: false,
      aiReview: true,
    };
    expect(queue).toEqual([{ id, url: 'https://example.com/', options }]);
    expect((await as('ana', 'GET', `/audits/${id}`)).body).toMatchObject({
      status: 'queued',
      options,
    });
    expect((await as('ana', 'GET', `/audits/${id}/result`)).status).toBe(409);

    await finish(id);

    expect((await as('ana', 'GET', `/audits/${id}`)).body).toMatchObject({
      status: 'completed',
      summary: { score: 71, scoreVersion: 2, uniqueFindings: 3, rawFindings: 5 },
    });
    expect((await as('ana', 'GET', `/audits/${id}/result`)).body).toEqual(RESULT);
    expect((await as('ana', 'GET', '/audits')).body.audits).toHaveLength(1);

    for (const [method, path] of [
      ['GET', ''],
      ['GET', '/result'],
      ['POST', '/cancel'],
      ['DELETE', ''],
    ] as const) {
      expect((await as('ben', method, `/audits/${id}${path}`)).status).toBe(404);
    }
    expect((await as('ben', 'GET', '/audits')).body.audits).toEqual([]);
  });

  test('refuses addresses that are not public', async () => {
    const { as, queue } = deployment();
    for (const url of ['', 'nonsense', 'http://127.0.0.1/', 'file:///etc/passwd', undefined]) {
      expect((await as('ana', 'POST', '/audits', { url })).status).toBe(400);
    }
    expect(queue).toEqual([]);
  });

  test('answers 404 to unknown routes and methods', async () => {
    const { as, create } = deployment();
    const id = await create();
    for (const [method, path] of [
      ['PUT', '/audits'],
      ['GET', `/audits/${id}/cancel`],
      ['POST', `/audits/${id}/result`],
      ['GET', `/audits/${id}/result/extra`],
      ['POST', `/runner/audits/${id}/explode`],
    ] as const) {
      expect((await as('ana', method, path)).status, `${method} ${path}`).toBe(404);
    }
  });
});

describe('abandoned audits', () => {
  test('one that no runner picks up frees the queue by itself, and the quota', async () => {
    const { as, create, submit } = deployment({ ALLY_USER_AUDIT_WINDOW_LIMIT: '1' });
    const lost = await create();

    later(14 * MINUTE);
    expect((await submit('ben')).status).toBe(409);

    later(2 * MINUTE);
    await create('ben');

    const { body } = await as('ana', 'GET', `/audits/${lost}`);
    expect(body).toMatchObject({ status: 'failed', completedAt: new Date().toISOString() });
    expect(body.lastError).toContain('No runner picked this audit up');

    later(16 * MINUTE);
    await create('ana');
  });

  test.each(['claimed', 'running', 'persisting'])(
    'one whose runner went silent while %s frees the queue too',
    async (status) => {
      const { as, runner, create } = deployment();
      const id = await create();
      for (const action of ['claim', 'running', 'persisting']) {
        const moved = await runner(id, action);
        if (moved.body.status === status) break;
      }

      later(6 * MINUTE);
      await create('ben');
      expect((await as('ana', 'GET', `/audits/${id}`)).body).toMatchObject({
        status: 'timed_out',
        lastError: 'The runner stopped responding.',
      });
    },
  );

  test('one whose runner keeps reporting is left alone', async () => {
    const { as, runner, create } = deployment();
    const id = await create();
    await runner(id, 'claim');
    await runner(id, 'running');
    for (let step = 0; step < 10; step += 1) {
      later(2 * MINUTE);
      await runner(id, 'stage', { stage: 'axe-core', status: 'started' });
    }
    expect((await as('ana', 'GET', `/audits/${id}`)).body).toMatchObject({
      status: 'running',
      currentStage: 'axe-core:started',
    });
  });

  test('the runner that comes back late is refused and leaves no files', async () => {
    const { as, client, run, create, files } = deployment();
    const id = await create();
    const { claim, keep, persistence } = client();
    const job = (await claim({ id, url: 'https://example.com/', attempt: 1 }))!;
    await persistence.markRunning(job);
    await persistence.markPersisting(job);
    expect(await keep(job)).toBe(true);
    later(6 * MINUTE);
    await as('ana', 'GET', '/audits');

    expect(await keep(job)).toBe(false);
    await expect(persistence.complete(job, run(RESULT))).rejects.toThrow('409');
    expect(await claim(job)).toBeNull();
    expect(await files()).toEqual([]);
  });
});

describe('why a new audit is refused', () => {
  test('paused', async () => {
    const { submit, queue } = deployment({ AUDITS_ENABLED: 'false' });
    const { status, body } = await submit();
    expect(status).toBe(503);
    expect(body.code).toBe('paused');
    expect(queue).toEqual([]);
  });

  test('another audit is running, named only to its owner', async () => {
    const { submit, create } = deployment();
    const id = await create('ana');

    expect(await submit('ana')).toMatchObject({ status: 409, body: { code: 'busy', auditId: id } });

    const stranger = await submit('ben');
    expect(stranger).toMatchObject({ status: 409, body: { code: 'busy' } });
    expect(JSON.stringify(stranger.body)).not.toContain(id);
  });

  test('the quota, with the date the next one frees up', async () => {
    const { submit, create, finish } = deployment({ ALLY_USER_AUDIT_WINDOW_LIMIT: '2' });
    await finish(await create());
    later(DAY);
    await finish(await create());

    expect(await submit()).toMatchObject({
      status: 429,
      body: { code: 'quota', freesAt: '2026-02-09T12:00:00.000Z' },
    });
    // Each user has their own.
    await finish(await create('ben'));

    vi.setSystemTime(new Date('2026-02-09T12:00:01Z'));
    await create();
  });

  test('the quota of the whole deployment', async () => {
    const { submit, create, finish } = deployment({ ALLY_GLOBAL_AUDIT_WINDOW_LIMIT: '1' });
    await finish(await create('ana'));
    expect(await submit('ben')).toMatchObject({ status: 429, body: { code: 'quota' } });
  });

  test('the queue did not take it: nothing is used and nothing stays blocked', async () => {
    const down = deployment({ ALLY_USER_AUDIT_WINDOW_LIMIT: '1' });
    const send = vi.spyOn(down.env.AUDIT_QUEUE, 'send').mockRejectedValueOnce(new Error('down'));
    expect(await down.submit()).toMatchObject({ status: 503, body: { code: 'unavailable' } });
    expect((await down.as('ana', 'GET', '/audits')).body.audits).toEqual([]);

    await down.create();
    expect(send).toHaveBeenCalledTimes(2);
  });
});

describe('deleting', () => {
  test('does not give the quota back', async () => {
    const { as, submit, create, finish } = deployment({ ALLY_USER_AUDIT_WINDOW_LIMIT: '1' });
    const id = await create();
    await finish(id);

    expect((await as('ana', 'DELETE', `/audits/${id}`)).status).toBe(204);
    expect((await as('ana', 'GET', `/audits/${id}`)).status).toBe(404);
    expect(await submit()).toMatchObject({ status: 429, body: { code: 'quota' } });
  });

  test('takes the raw output of every engine with it, and nothing of other audits', async () => {
    const { as, create, finish, files, artifacts } = deployment();
    const id = await create();
    await finish(id);
    expect((await artifacts.list({ prefix: `audits/${id}/attempt-1/raw/` })).objects).toHaveLength(
      2,
    );
    await artifacts.put('audits/other/audit.json', '{}');

    await as('ana', 'DELETE', `/audits/${id}`);
    expect(await files()).toEqual(['audits/other/audit.json']);
  });

  test('waits until the audit is over', async () => {
    const { as, create } = deployment();
    const id = await create();
    expect((await as('ana', 'DELETE', `/audits/${id}`)).status).toBe(409);
  });

  test('stopping one before it starts does give the quota back', async () => {
    const { as, create, submit, runner } = deployment({ ALLY_USER_AUDIT_WINDOW_LIMIT: '1' });
    await as('ana', 'POST', `/audits/${await create()}/cancel`);

    const started = await create();
    await runner(started, 'claim');
    await as('ana', 'POST', `/audits/${started}/cancel`);
    expect((await submit()).body.code).toBe('quota');
  });
});

describe('the runner API', () => {
  test('needs the runner secret', async () => {
    const { runner, create, as } = deployment();
    const id = await create();
    expect((await runner(id, 'claim', {}, 'wrong')).status).toBe(401);
    expect((await as('ana', 'POST', `/runner/audits/${id}/claim`)).status).toBe(401);
  });

  test('gives an audit to one of two runners that ask at once', async () => {
    const { runner, create } = deployment({ AUDIT_MAX_ATTEMPTS: '5' });
    const id = await create();
    const answers = await Promise.all([
      runner(id, 'claim', { runnerId: 'one' }),
      runner(id, 'claim', { runnerId: 'two' }),
    ]);
    expect(answers.map((answer) => answer.status).sort()).toEqual([200, 409]);
  });

  test('does not let steps be skipped or repeated', async () => {
    const { runner, create, finish } = deployment();
    const id = await create();
    expect((await runner(id, 'running')).status).toBe(409);
    expect((await runner(id, 'complete', { result: RESULT })).status).toBe(409);
    await finish(id);
    expect((await runner(id, 'fail', { message: 'late' })).status).toBe(409);
    expect((await runner('missing', 'claim')).status).toBe(404);
  });

  test('records why an audit failed', async () => {
    const { as, runner, create } = deployment();
    const id = await create();
    await runner(id, 'claim');
    await runner(id, 'fail', { category: 'audit-timeout', message: 'Too slow.' });
    expect((await as('ana', 'GET', `/audits/${id}`)).body).toMatchObject({
      status: 'timed_out',
      lastError: 'Too slow.',
    });
  });
});

describe('the queue', () => {
  const job = (queue: readonly QueueMessageBody[]) => queue[0] as AuditJobMessage;

  test('runs the audit in a container', async () => {
    const { queue, container, create, deliver } = deployment();
    await create();
    container.fetch.mockResolvedValue(new Response('{}'));

    const message = await deliver(job(queue));
    expect(message.ack).toHaveBeenCalled();
    expect(container.fetch).toHaveBeenCalledOnce();
  });

  test('starts no container for an audit stopped while it waited', async () => {
    const { as, queue, container, create, deliver } = deployment();
    await as('ana', 'POST', `/audits/${await create()}/cancel`);

    expect((await deliver(job(queue))).ack).toHaveBeenCalled();
    expect(container.startAndWaitForPorts).not.toHaveBeenCalled();
  });

  test('closes the audit when the container cannot start twice', async () => {
    const { as, queue, container, create, deliver } = deployment();
    const id = await create();
    container.startAndWaitForPorts.mockRejectedValue(new Error('No capacity.'));

    expect((await deliver(job(queue), 1)).retry).toHaveBeenCalled();
    expect((await as('ana', 'GET', `/audits/${id}`)).body.status).toBe('queued');

    await deliver(job(queue), 2);
    expect((await as('ana', 'GET', `/audits/${id}`)).body).toMatchObject({
      status: 'failed',
      lastError: 'No capacity.',
    });
    await create();
  });
});

describe('the AI review', () => {
  const task = (id: string) => ({
    id,
    criterion: '2.4.4',
    rule: { title: 'Link Purpose', level: 'A', requirement: '', reviewGoal: '' },
    evidence: {},
    allowedOutcomes: ['no-concern-detected', 'potential-issue', 'needs-human-review'],
    evidenceRefs: [id],
  });
  const pending = {
    ...RESULT,
    aiReview: {
      enabled: true,
      datasetRevision: 'rev',
      status: 'pending',
      tasks: [task('one'), task('two')],
      reviews: [],
    },
  };
  const verdict = {
    criterion: '2.4.4',
    outcome: 'potential-issue',
    confidence: 'high',
    summary: 'Ambiguous.',
    evidenceRefs: [],
  };

  async function reviewed(run: () => Promise<unknown>) {
    const ally = deployment({ AI: { run } });
    const id = await ally.create('ana', { aiReview: true });
    await ally.finish(id, pending);
    const saved = await ally.as('ana', 'GET', `/audits/${id}/result`);
    return { ...ally, id, saved };
  }

  test('happens after the report is saved and readable', async () => {
    const run = vi.fn(() => Promise.resolve({ response: JSON.stringify(verdict) }));
    const { as, queue, deliver, id, saved } = await reviewed(run);

    expect(saved.body).toMatchObject({ aiReview: { status: 'pending' } });
    expect(run).not.toHaveBeenCalled();
    expect(queue[1]).toEqual({ id, kind: 'ai-review' });

    await deliver({ id, kind: 'ai-review' });
    const { body } = await as('ana', 'GET', `/audits/${id}/result`);
    expect(body).toMatchObject({ score: RESULT.score, aiReview: { status: 'completed' } });
    const { criteria } = body.wcagReview as {
      criteria: { criterion: { id: string }; aiReviewCount: number }[];
    };
    expect(criteria.find((item) => item.criterion.id === '2.4.4')?.aiReviewCount).toBe(2);

    // Delivered twice, it does not pay twice.
    await deliver({ id, kind: 'ai-review' });
    expect(run).toHaveBeenCalledTimes(2);
  });

  test('is partial when one question fails, and keeps the other answer', async () => {
    const run = vi
      .fn<() => Promise<unknown>>()
      .mockRejectedValueOnce(new Error('Overloaded.'))
      .mockResolvedValue({ response: JSON.stringify(verdict) });
    const { as, deliver, id } = await reviewed(run);
    await deliver({ id, kind: 'ai-review' });

    expect((await as('ana', 'GET', `/audits/${id}/result`)).body.aiReview).toMatchObject({
      status: 'partial',
      reviews: [
        { status: 'failed', error: 'Overloaded.' },
        { status: 'reviewed', result: { outcome: 'potential-issue' } },
      ],
    });
  });

  test('leaves no file when the audit is deleted meanwhile', async () => {
    let remove = async () => {};
    const ally = await reviewed(async () => {
      await remove();
      return { response: JSON.stringify(verdict) };
    });
    remove = async () => void (await ally.as('ana', 'DELETE', `/audits/${ally.id}`));

    await ally.deliver({ id: ally.id, kind: 'ai-review' });
    expect(await ally.files()).toEqual([]);
  });
});

describe('external runners', () => {
  const external = (overrides: Partial<Env> = {}) =>
    deployment({ ALLY_AUDIT_TARGET: 'external', ...overrides });
  const FREE = { active: 0, capacity: 2 };

  test('get the audit instead of Cloudflare, once', async () => {
    const { as, queue, create, runner, run, addRunner } = external();
    const [mac, spare] = [await addRunner('mac'), await addRunner('spare')];
    const id = await create('ana', { aiReview: true });
    expect(queue).toEqual([]);
    expect((await runner(id, 'claim')).status).toBe(409);

    const taken = await Promise.all([mac.next(FREE), spare.next(FREE)]);
    const jobs = taken.filter((job) => job !== null);
    expect(jobs).toMatchObject([
      { id, url: 'https://example.com/', attempt: 1, options: { aiReview: true } },
    ]);

    const owner = taken[0] === null ? spare : mac;
    await owner.persistence.markRunning(jobs[0]!);
    await owner.persistence.markPersisting(jobs[0]!);
    await owner.persistence.complete(jobs[0]!, run(RESULT));
    expect((await as('ana', 'GET', `/audits/${id}`)).body.status).toBe('completed');
    expect((await as('ana', 'GET', `/audits/${id}/result`)).body).toEqual(RESULT);
  });

  test('one dies halfway: another takes the audit once, and the first cannot touch it', async () => {
    const { as, create, run, addRunner } = external();
    const [mac, spare] = [await addRunner('mac'), await addRunner('spare')];
    const id = await create();
    const first = (await mac.next(FREE))!;
    await mac.persistence.markRunning(first);

    later(MINUTE);
    expect(await spare.next(FREE)).toBeNull();
    later(2 * MINUTE);
    const second = (await spare.next(FREE))!;
    expect(second).toMatchObject({ id, attempt: 2 });
    expect(await mac.next(FREE)).toBeNull();

    // It was only asleep. Its audit is not its own any more.
    expect(await mac.keep(first)).toBe(false);
    await expect(mac.persistence.complete(first, run({ findings: ['old'] }))).rejects.toThrow();
    await expect(mac.persistence.fail(first, 'internal', 'late')).rejects.toThrow();

    await spare.persistence.markRunning(second);
    await spare.persistence.markPersisting(second);
    await spare.persistence.complete(second, run(RESULT));
    expect((await as('ana', 'GET', `/audits/${id}/result`)).body).toEqual(RESULT);
  });

  test('the same machine restarted cannot speak for its previous life', async () => {
    const { create, addRunner } = external();
    const mac = await addRunner('mac');
    await create();
    const before = (await mac.next(FREE))!;
    later(3 * MINUTE);
    const after = (await mac.next(FREE))!;
    expect(await mac.keep(before)).toBe(false);
    expect(await mac.keep(after)).toBe(true);
  });

  test('an audit that kills every runner is not tried for ever', async () => {
    const { as, create, addRunner } = external();
    const mac = await addRunner('mac');
    const id = await create();
    for (let attempt = 1; attempt <= 2; attempt += 1) {
      expect(await mac.next(FREE)).toMatchObject({ attempt });
      later(3 * MINUTE);
    }
    expect(await mac.next(FREE)).toBeNull();
    expect((await as('ana', 'GET', `/audits/${id}`)).body.status).toBe('timed_out');
  });

  test('stopping an audit is told to the runner that has it', async () => {
    const { as, create, addRunner } = external();
    const mac = await addRunner('mac');
    const id = await create();
    const job = (await mac.next(FREE))!;
    await as('ana', 'POST', `/audits/${id}/cancel`);
    expect(await mac.keep(job)).toBe(false);
  });

  test('after ten minutes waiting it can go to Cloudflare, and only there', async () => {
    const { as, queue, create, finish, addRunner } = external();
    const mac = await addRunner('mac');
    const id = await create();
    const send = (user = 'ana') => as(user, 'POST', `/audits/${id}/send-to-cloudflare`);

    later(9 * MINUTE);
    expect((await as('ana', 'GET', `/audits/${id}`)).body.canSendToCloudflare).toBe(false);
    expect((await send()).status).toBe(409);

    later(MINUTE);
    expect((await as('ana', 'GET', `/audits/${id}`)).body.canSendToCloudflare).toBe(true);
    expect((await send('ben')).status).toBe(404);
    expect((await send()).status).toBe(200);
    expect((await send()).status).toBe(409);

    expect(queue).toMatchObject([{ id, url: 'https://example.com/' }]);
    expect(await mac.next(FREE)).toBeNull();
    await finish(id);
  });

  test('it cannot be sent once a runner has it', async () => {
    const { as, create, addRunner } = external();
    const mac = await addRunner('mac');
    const id = await create();
    later(11 * MINUTE);
    await mac.next(FREE);
    expect((await as('ana', 'POST', `/audits/${id}/send-to-cloudflare`)).status).toBe(409);
  });

  test('if Cloudflare does not take it, it goes on waiting for the runner', async () => {
    const { env, as, create, addRunner } = external();
    const mac = await addRunner('mac');
    const id = await create();
    later(11 * MINUTE);
    vi.spyOn(env.AUDIT_QUEUE, 'send').mockRejectedValueOnce(new Error('down'));
    expect((await as('ana', 'POST', `/audits/${id}/send-to-cloudflare`)).status).toBe(503);
    expect(await mac.next(FREE)).toMatchObject({ id });
  });

  test('the dashboard knows which are awake', async () => {
    const { as, addRunner } = external();
    const mac = await addRunner('mac');
    expect((await as('ana', 'GET', '/runners')).body).toMatchObject({
      target: 'external',
      runners: [{ id: 'mac', online: false, lastSeenAt: null }],
    });

    await mac.reportPresence({ active: 1, capacity: 2 });
    expect((await as('ana', 'GET', '/runners')).body.runners).toMatchObject([
      { online: true, activeAudits: 1, capacity: 2 },
    ]);
    later(2 * MINUTE);
    const { body } = await as('ana', 'GET', '/runners');
    expect(body.runners).toMatchObject([{ online: false, activeAudits: 0 }]);
    expect(JSON.stringify(body)).not.toContain('secret');
  });

  test('a revoked one is out at once', async () => {
    const { env, create, addRunner } = external();
    const mac = await addRunner('mac');
    await create();
    const job = (await mac.next(FREE))!;
    await env.DB.prepare(`UPDATE runners SET revoked_at = '2026-01-10'`).run();
    await expect(mac.next(FREE)).rejects.toThrow('401');
    await expect(mac.keep(job)).rejects.toThrow('401');
  });

  test('the Cloudflare container cannot take their work', async () => {
    const { client, create } = external();
    await create();
    await expect(client().next(FREE)).rejects.toThrow('403');
  });

  test('uploads cannot leave the folder of the audit', async () => {
    const { runner, create, files } = deployment();
    const id = await create();
    await runner(id, 'claim');
    for (const name of ['../x.json', 'raw/../../x.json', 'raw/a/b.json', 'other.json', '', 7]) {
      expect((await runner(id, 'upload', { name })).status, String(name)).toBe(400);
    }
    expect(await files()).toEqual([]);
  });
});
