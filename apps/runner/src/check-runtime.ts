import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import {
  PlaywrightChromiumBrowserProvider,
  chromiumSandboxEnabled,
  executeAuditJob,
} from '@ally/runner-core';
import type { AuditRun } from '@ally/core';

/**
 * Checks that this machine can really run an audit: `pnpm start:check`.
 *
 * It audits a page it serves itself, with no Worker and no Internet. What it
 * catches is everything an image can be missing and no unit test can see:
 * Chromium, its sandbox, an engine's files, Java.
 */
const PAGE = '<!doctype html><html lang="en"><title>Check</title><h1>Check</h1></html>';

const server = createServer((_request, response) => {
  response.writeHead(200, { 'content-type': 'text/html; charset=utf-8' }).end(PAGE);
});
await new Promise<void>((resolveListen) => {
  server.listen(0, '127.0.0.1', resolveListen);
});
const host = `127.0.0.1:${String((server.address() as AddressInfo).port)}`;

let run: AuditRun | undefined;
const problems: string[] = [];

await executeAuditJob(
  { id: 'check', url: `http://${host}/`, attempt: 1, options: { markupValidation: true } },
  {
    browserProvider: new PlaywrightChromiumBrowserProvider({
      sandbox: chromiumSandboxEnabled(process.env),
    }),
    budgets: { navigationTimeoutMs: 30_000, auditTimeoutMs: 120_000, maxRedirects: 0 },
    networkPolicy: { allowHostnames: new Set([host]) },
    persistence: {
      claim: () => Promise.resolve('claimed'),
      markRunning: () => Promise.resolve(),
      reportStage: () => Promise.resolve(),
      markPersisting: () => Promise.resolve(),
      complete: (_job, completed) => {
        run = completed;
        return Promise.resolve();
      },
      fail: (_job, _category, message) => {
        problems.push(message);
        return Promise.resolve();
      },
    },
  },
);
server.close();

for (const engine of run?.result.engines ?? []) {
  if (engine.status === 'failed') problems.push(`${engine.engine.name}: ${engine.error.message}`);
}
const markup = run?.result.markupValidation;
if (markup?.status === 'failed') problems.push(`HTML validation: ${markup.error.message}`);

if (problems.length > 0) {
  console.error(`This runner is not ready:\n- ${problems.join('\n- ')}`);
  process.exitCode = 1;
} else {
  const sandbox = chromiumSandboxEnabled(process.env) ? 'on' : 'OFF';
  console.log(
    `Ready: ${String(run?.result.engines.length)} engines and HTML validation. Chromium sandbox ${sandbox}.`,
  );
}
