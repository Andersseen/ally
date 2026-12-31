/**
 * Makes the public sample report, `apps/web/public/sample-report.json`, by really
 * auditing a fixture page. Run it when what a report contains changes:
 *
 *   pnpm sample:create
 *
 * No real site appears in it: the address is changed for a reserved one.
 */
import { writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { auditPage } from '@ally/audit-runner';
import { withPage } from '@ally/browser';
import type { Page } from '@ally/browser';
import { startFixtureServer } from '@ally/fixtures';

const output = join(resolve(import.meta.dirname, '..'), 'apps/web/public/sample-report.json');

const server = await startFixtureServer();
try {
  const url = server.url('sample.html');
  const sourceHtml = await (await fetch(url)).text();
  const { run } = await withPage(url, (page: Page) =>
    auditPage({ url, page, sourceHtml, recommendations: true, markupValidation: true }),
  );
  const json = JSON.stringify(run.result, null, 1).replaceAll(
    new URL(url).origin,
    'https://plants.example',
  );
  await writeFile(output, `${json}\n`);
  const { score, summary } = run.result;
  console.log(
    `Score ${String(score.value)}, ${String(summary.uniqueFindings)} findings: ${output}`,
  );
} finally {
  await server.close();
}
