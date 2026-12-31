import { withPage } from '@ally/browser';
import type { AuditResult } from '@ally/core';
import { startFixtureServer } from '@ally/fixtures';
import type { FixtureServer } from '@ally/fixtures';
import { afterAll, beforeAll, describe, expect, test } from 'vitest';
import { auditPage } from './index.js';

/**
 * Real engines, real Chromium, local pages.
 *
 * The unit tests prove each normalizer against recorded output. These prove the
 * property a reader relies on: a page with no known problem scores clearly
 * better than a page with them.
 */

const PAGES = [
  'accessible.html',
  'contrast.html',
  'missing-label.html',
  'labelled-by.html',
] as const;

/** Smallest gap between two scores that a reader would call "clearly better". */
const CLEAR_GAP = 10;

let server: FixtureServer;
const results = new Map<string, AuditResult>();

beforeAll(async () => {
  server = await startFixtureServer();
  await Promise.all(
    PAGES.map(async (file) => {
      const url = server.url(file);
      const { run } = await withPage(url, (page, response) =>
        auditPage({ url, page, sourceHtml: response.body, markupValidation: true }),
      );
      results.set(file, run.result);
    }),
  );
}, 120_000);

afterAll(async () => {
  await server.close();
});

function resultOf(file: (typeof PAGES)[number]): AuditResult {
  const result = results.get(file);
  if (result === undefined) throw new Error(`${file} was not audited.`);
  return result;
}

describe('auditing the fixture pages', () => {
  test.each(PAGES)('runs every engine on %s', (file) => {
    const result = resultOf(file);
    const failures = result.engines.flatMap((run) =>
      run.status === 'failed' ? [`${run.engine.id}: ${run.error.message}`] : [],
    );

    expect(failures).toEqual([]);
    expect(result.engines).toHaveLength(5);
  });

  test('scores the control page clearly above the broken ones', () => {
    const control = resultOf('accessible.html').score.value;

    expect(control).toBeGreaterThanOrEqual(resultOf('contrast.html').score.value + CLEAR_GAP);
    expect(control).toBeGreaterThanOrEqual(resultOf('missing-label.html').score.value + CLEAR_GAP);
  });

  test('keeps the questions an engine asks out of the findings', () => {
    const result = resultOf('accessible.html');

    expect(result.manualReview.length).toBeGreaterThan(0);
    expect(
      result.findings.flatMap((finding) => finding.sources.map((source) => source.rawSeverity)),
    ).not.toContain('notice');
  });

  test('separates findings that only cite AAA criteria', () => {
    const result = resultOf('accessible.html');

    expect(result.aaaFindings.length).toBeGreaterThan(0);
    for (const finding of result.findings) {
      expect(finding.wcag.length === 0 || finding.wcag.some((item) => item.level !== 'AAA')).toBe(
        true,
      );
    }
  });

  test('validates the HTML the server sent, not the page the engines left behind', () => {
    const markup = resultOf('accessible.html').markupValidation;

    expect(markup).toMatchObject({ status: 'ok', errors: [] });
  });
});
