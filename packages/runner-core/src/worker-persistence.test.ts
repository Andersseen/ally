import { randomBytes } from 'node:crypto';
import { gunzipSync } from 'node:zlib';
import { describe, expect, test } from 'vitest';
import type { AuditRun } from '@ally/core';
import type { AuditJob } from './ports.js';
import { createRunnerClient } from './worker-persistence.js';

const JOB: AuditJob = { id: 'audit-1', url: 'https://example.com/', attempt: 2 };

interface Call {
  readonly path: string;
  readonly headers: Record<string, string>;
  readonly body: string | Uint8Array;
}

function client(answer: (path: string) => { status?: number; body?: unknown } = () => ({})) {
  const calls: Call[] = [];
  const runner = createRunnerClient({
    baseUrl: 'https://ally.example',
    secret: 'runner-secret',
    runnerId: 'runner-42',
    fetch: (url, init) => {
      const path = url.replace('https://ally.example/api/runner/', '');
      calls.push({
        path,
        headers: init.headers as Record<string, string>,
        body: init.body as string | Uint8Array,
      });
      const { status = 200, body = {} } = answer(path);
      return Promise.resolve(Response.json(body, { status }));
    },
  });
  const sent = (index = 0): unknown => JSON.parse(calls[index]?.body as string);
  return { ...runner, calls, sent };
}

describe('createRunnerClient', () => {
  test('signs every call and says which attempt it speaks for', async () => {
    const { persistence, calls } = client();
    await persistence.markRunning(JOB);
    expect(calls[0]).toMatchObject({
      path: 'audits/audit-1/running',
      headers: { authorization: 'Bearer runner-secret', 'x-ally-attempt': '2' },
    });
  });

  test('takes the attempt number the Worker gives when it claims', async () => {
    const { claim, sent } = client(() => ({ body: { terminal: false, attempt: 7 } }));
    expect(await claim(JOB)).toEqual({ ...JOB, attempt: 7 });
    expect(sent()).toEqual({ runnerId: 'runner-42' });
    expect(await client(() => ({ body: { terminal: true } })).claim(JOB)).toBeNull();
  });

  test('asks for work and accepts that there is none', async () => {
    const load = { active: 1, capacity: 2 };
    const busy = client(() => ({ body: { job: JOB } }));
    expect(await busy.next(load)).toEqual(JOB);
    expect(busy.sent()).toEqual(load);
    expect(await client(() => ({ body: { job: null } })).next(load)).toBeNull();
  });

  test('knows a lost audit from a failed connection', async () => {
    expect(await client().keep(JOB)).toBe(true);
    expect(await client(() => ({ status: 409 })).keep(JOB)).toBe(false);
    await expect(client(() => ({ status: 503 })).keep(JOB)).rejects.toThrow('HTTP 503');
  });

  test('reports stages and failures', async () => {
    const { persistence, sent } = client();
    await persistence.reportStage(JOB, { stage: 'axe-core', status: 'ok', durationMs: 120 });
    await persistence.fail(JOB, 'ssrf-blocked', 'Blocked.');
    expect(sent(0)).toEqual({ stage: 'axe-core', status: 'ok', durationMs: 120 });
    expect(sent(1)).toEqual({ category: 'ssrf-blocked', message: 'Blocked.' });
  });

  test('uploads each file compressed and in parts, and then completes', async () => {
    // Random bytes do not compress, so this needs more than one part of 8 MiB.
    const noise = randomBytes(9 * 1024 * 1024).toString('base64');
    const run = {
      result: { score: { value: 9 }, summary: {}, coverage: {}, findings: ['only in the file'] },
      raw: new Map<string, unknown>([['axe-core', noise]]),
    } as unknown as AuditRun;

    let failed = false;
    const { persistence, calls, sent } = client((path) => {
      if (path.includes('/part') && !failed) {
        failed = true;
        return { status: 502 };
      }
      const part = new URLSearchParams(path.split('?')[1]).get('part');
      return { body: { uploadId: 'u1', partNumber: Number(part), etag: `e${part ?? ''}` } };
    });
    await persistence.complete(JOB, run);

    const partsOf = (name: string) =>
      calls.filter((call) => call.path.includes(`/part?name=${encodeURIComponent(name)}`));
    const raw = partsOf('raw/axe-core.json').slice(1); // The first one failed and was sent again.
    expect(raw.length).toBeGreaterThan(1);
    const joined = Buffer.concat(raw.map((call) => call.body as Uint8Array));
    // Not `toBe(noise)`: a difference would print 12 MB.
    expect(JSON.parse(gunzipSync(joined).toString()) === noise).toBe(true);

    const [audit] = partsOf('audit.json');
    expect(JSON.parse(gunzipSync(audit?.body as Uint8Array).toString())).toEqual(run.result);

    // The files travel apart, so this stays small whatever the page.
    expect(calls.at(-1)?.path).toBe('audits/audit-1/complete');
    expect(sent(calls.length - 1)).toEqual({
      result: { score: { value: 9 }, summary: {}, coverage: {} },
    });
  });
});
