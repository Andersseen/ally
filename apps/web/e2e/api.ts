import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import type { Page } from '@playwright/test';
import type { AuditResult } from '@ally/core';

/** A real report, so the screens show what engines really say. */
export async function readSample(): Promise<AuditResult> {
  const path = join(import.meta.dirname, '../public/sample-report.json');
  return JSON.parse(await readFile(path, 'utf8')) as AuditResult;
}

const URL_AUDITED = 'https://plants.example/sample.html';
const audit = (id: string, status: string, more: object = {}) => ({
  id,
  url: URL_AUDITED,
  status,
  currentStage: null,
  createdAt: '2026-01-10T12:00:00Z',
  updatedAt: '2026-01-10T12:00:00Z',
  completedAt: status === 'running' ? null : '2026-01-10T12:03:00Z',
  ...more,
});

/** Not the default ones, to see that running it again keeps them. */
export const RERUN_OPTIONS = {
  keyboard: false,
  recommendations: true,
  markupValidation: true,
  aiReview: false,
};

export interface FakeApi {
  readonly created: unknown[];
}

export interface FakeApiOptions {
  readonly signedIn?: boolean;
  /** What `now` found, and what `before`, the previous audit of the page, did. */
  readonly now?: AuditResult;
  readonly before?: AuditResult;
}

/** Answers as the Worker would, for somebody with audits in every state. */
export async function fakeApi(
  page: Page,
  { signedIn = true, now, before }: FakeApiOptions = {},
): Promise<FakeApi> {
  const sample = await readSample();
  const created: unknown[] = [];
  const done = (id: string) =>
    audit(id, 'completed', { options: RERUN_OPTIONS, summary: { score: 41, scoreVersion: 2 } });
  const audits = [
    done('now'),
    audit('broken', 'failed'),
    audit('late', 'timed_out'),
    audit('stopped', 'cancelled'),
    done('before'),
  ];

  await page.route('**/api/**', async (route) => {
    const request = route.request();
    const headers = {
      'access-control-allow-origin': new URL(page.url()).origin,
      'access-control-allow-credentials': 'true',
      'access-control-allow-headers': 'content-type',
      'access-control-allow-methods': 'GET, POST, DELETE',
    };
    const send = (json: unknown, status = 200) => route.fulfill({ status, headers, json });
    const { pathname } = new URL(request.url());

    if (request.method() === 'OPTIONS') return send({});
    if (pathname === '/api/auth/session')
      return send({ authenticated: signedIn, configured: true });
    if (pathname === '/api/runners') {
      return send({ target: 'external', runners: [] });
    }
    if (pathname === '/api/audits' && request.method() === 'POST') {
      created.push(request.postDataJSON());
      return send({ id: 'new', status: 'queued' }, 202);
    }
    if (pathname === '/api/audits') return send({ audits });
    if (pathname === '/api/audits/now/result') return send(now ?? sample);
    if (pathname === '/api/audits/before/result') return send(before ?? sample);
    if (pathname === '/api/audits/new') {
      return send(audit('new', 'queued', { canSendToCloudflare: true }));
    }
    const known = audits.find(({ id }) => pathname === `/api/audits/${id}`);
    return known === undefined ? send({ error: 'Not found' }, 404) : send(known);
  });

  return { created };
}
