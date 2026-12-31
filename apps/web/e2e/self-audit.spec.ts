import { expect, test } from '@playwright/test';
import type { Page } from '@playwright/test';
import { auditPage } from '@ally/audit-runner';
import { strictestLevel } from '@ally/core';
import { fakeApi } from './api.ts';

/**
 * Ally audits its own screens, with every engine it has. A tool that finds these
 * problems cannot have them.
 */
interface Screen {
  readonly name: string;
  readonly path: string;
  readonly signedIn?: boolean;
  readonly ready: (page: Page) => Promise<void>;
}

const heading = (name: string) => async (page: Page) => {
  await expect(page.getByRole('heading', { name }).first()).toBeVisible();
};

const SCREENS: readonly Screen[] = [
  { name: 'start', path: '/', signedIn: false, ready: heading('Sign in to Ally') },
  {
    name: 'dashboard',
    path: '/dashboard?audit=broken',
    ready: async (page) => {
      await expect(page.getByRole('heading', { name: 'Audit failed' })).toBeVisible();
      await expect(page.getByText('Timed out')).toBeVisible();
    },
  },
  {
    name: 'report',
    path: '/reports?id=now',
    ready: heading('Since the audit of'),
  },
  { name: 'missing report', path: '/reports', ready: heading('Report') },
  { name: 'sample', path: '/sample', ready: heading('Where to start') },
  { name: 'not found', path: '/nothing-here', ready: heading('Page not found') },
];

// The engines put their scripts in the page, which the policy of the site forbids.
// Without animations, or the audit would see text that is still appearing.
test.use({ bypassCSP: true, contextOptions: { reducedMotion: 'reduce' } });

for (const colorScheme of ['light', 'dark'] as const) {
  for (const width of [390, 1280]) {
    for (const screen of SCREENS) {
      test(`${screen.name}, ${colorScheme}, ${String(width)} px`, async ({ page }) => {
        test.setTimeout(120_000);
        await page.emulateMedia({ colorScheme, reducedMotion: 'reduce' });
        await page.setViewportSize({ width, height: 900 });
        await fakeApi(page, { signedIn: screen.signedIn ?? true });
        await page.goto(screen.path);
        await screen.ready(page);

        const { run } = await auditPage({ url: page.url(), page, keyboard: false });
        const failed = run.result.engines.filter((engine) => engine.status === 'failed');
        expect(failed.map((run) => `${run.engine.name}: ${run.error.message}`)).toEqual([]);

        const failures = run.result.findings
          .filter((finding) => ['A', 'AA'].includes(strictestLevel(finding.wcag) ?? ''))
          .map(
            ({ title, engineIds, wcag, target }) =>
              `${engineIds.join('+')} ${wcag.map(({ id }) => id).join(',')} ${title} · ${target?.selector ?? target?.path ?? ''}`,
          );
        expect(failures, failures.join('\n')).toEqual([]);
      });
    }
  }
}
