import { expect, test } from '@playwright/test';
import type { AuditResult } from '@ally/core';
import { fakeApi, readSample, RERUN_OPTIONS } from './api.ts';

test.beforeEach(({ page }) => {
  // A page that breaks its own security policy, or its own script, is not working.
  page.on('pageerror', (error) => {
    throw error;
  });
});

test('the start page signs in, or shows a sample without signing in', async ({ page }) => {
  await fakeApi(page, { signedIn: false });
  await page.goto('/');
  await expect(page.getByRole('link', { name: 'Sign in' })).toBeEnabled();
  await page.getByRole('link', { name: 'See a sample report' }).click();
  await expect(page.getByRole('heading', { level: 1 })).toHaveText(/plants\.example/);
  await expect(page.getByRole('heading', { name: 'Where to start' })).toBeVisible();
});

test('the sample report asks nothing to the API', async ({ page }) => {
  const asked: string[] = [];
  page.on('request', (request) => {
    if (request.url().includes('/api/')) asked.push(request.url());
  });
  await page.goto('/sample');
  await expect(page.getByRole('heading', { name: 'Findings' })).toBeVisible();
  expect(asked).toEqual([]);
});

test('an address with nothing in it is a 404', async ({ page }) => {
  const response = await page.goto('/nothing-here');
  expect(response?.status()).toBe(404);
  await expect(page.getByRole('heading', { level: 1 })).toHaveText('Page not found');
});

test('the most severe group goes first and the summary leads to it', async ({ page }) => {
  await page.goto('/sample');
  const first = page.getByTestId('summary').getByRole('link').first();
  await expect(first).toHaveAttribute('href', '#group-1');
  await expect(page.locator('#group-1 h3')).toContainText((await first.textContent()) ?? '-');
  await expect(page.locator('#group-1 .tag').first()).toHaveText(/Critical|Serious/);
});

test('contrast is one group with its number of elements', async ({ page }) => {
  await page.goto('/sample');
  const heading = page.getByRole('heading', { name: /^Insufficient contrast · \d+ elements$/ });
  await expect(heading).toHaveCount(1);
});

test('the filters hide what does not match, and the groups left empty', async ({ page }) => {
  await page.goto('/sample');
  const groups = page.locator('[data-finding-group]:visible');
  const all = await groups.count();
  expect(all).toBeGreaterThan(1);

  await page.getByLabel('WCAG criterion').selectOption('1.4.3');
  await expect(groups).toHaveCount(1);
  await expect(groups).toContainText('Insufficient contrast');
  await expect(page.locator('[data-filter-status]')).toHaveText(/^Showing \d+ of \d+ findings$/);

  await page.getByRole('group', { name: 'Severity' }).getByLabel('Serious').uncheck();
  await expect(page.getByText('No findings match these filters.')).toBeVisible();

  await page.getByRole('button', { name: 'Show all' }).click();
  await expect(groups).toHaveCount(all);
});

test('a failed engine is said at the top, with its trace apart', async ({ page }) => {
  const sample = await readSample();
  const [failed, ...others] = sample.engines;
  if (failed === undefined) throw new Error('The sample has no engines.');
  const now = {
    ...sample,
    engines: [
      {
        ...failed,
        status: 'failed',
        error: { message: 'It broke', stack: 'Error: It broke\n    at secret-place.js:1' },
      },
      ...others,
    ],
  } as AuditResult;
  await fakeApi(page, { now });
  await page.goto('/reports?id=now');

  await expect(page.getByTestId('missing-engines')).toContainText(failed.engine.name);
  const trace = page.getByText('secret-place.js');
  await expect(trace).toBeHidden();
  await page.getByText('Technical details').click();
  await expect(trace).toBeVisible();
});

test('running it again keeps its options', async ({ page }) => {
  const api = await fakeApi(page);
  await page.goto('/dashboard');
  await page.getByRole('button', { name: 'Re-run' }).first().click();
  await expect(page.getByRole('button', { name: 'Run it on Cloudflare' })).toBeVisible();
  expect(api.created).toEqual([
    { url: 'https://plants.example/sample.html', options: RERUN_OPTIONS },
  ]);
});

test('the report of the second audit says what changed', async ({ page }) => {
  const sample = await readSample();
  const [fixed, ...left] = sample.findings;
  if (fixed === undefined) throw new Error('The sample has no findings.');
  await fakeApi(page, { now: { ...sample, findings: left }, before: sample });
  await page.goto('/reports?id=now');

  const comparison = page.locator('#comparison');
  await expect(comparison).toContainText('1 resolved');
  await expect(comparison).toContainText('0 new');
  await expect(comparison).toContainText(`${String(left.length)} pending`);
});

test('nothing sticks out of a narrow screen', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await fakeApi(page);
  for (const path of ['/dashboard', '/reports?id=now', '/sample', '/nothing-here']) {
    await page.goto(path);
    await expect(page.getByRole('heading', { level: 1 })).toBeVisible();
    await page.waitForLoadState('networkidle');
    const extra = await page.evaluate(
      () => document.documentElement.scrollWidth - document.documentElement.clientWidth,
    );
    expect(extra, path).toBeLessThanOrEqual(0);
  }
});
