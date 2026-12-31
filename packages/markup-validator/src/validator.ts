import { execFile } from 'node:child_process';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createRequire } from 'node:module';
import type { MarkupValidationResult, MarkupValidationTool } from '@ally/core';
import { normalizeVnuOutput, parseVnuJson } from './normalize.js';

const require = createRequire(import.meta.url);
/** `vnu-jar` exports the path of the jar as a String object. */
const vnuJar = String(require('vnu-jar'));
const vnuPackage = require('vnu-jar/package.json') as { readonly version?: string };

export const NU_HTML_CHECKER: MarkupValidationTool = {
  id: 'nu-html-checker',
  name: 'Nu HTML Checker',
  homepage: 'https://github.com/validator/validator',
  license: 'MIT',
  ...(vnuPackage.version === undefined ? {} : { version: vnuPackage.version }),
};

const JAVA_TIMEOUT_MS = 60_000;
const MAX_OUTPUT_BYTES = 64 * 1024 * 1024;

export interface ValidateMarkupOptions {
  readonly clock?: () => number;
  /** Java executable. Defaults to the one on `PATH`. */
  readonly java?: string;
}

/** The result to report when there is no document to validate. */
export function markupUnavailable(message: string): MarkupValidationResult {
  return { status: 'failed', durationMs: 0, error: { message }, tool: NU_HTML_CHECKER };
}

export async function validateMarkup(
  html: string | Uint8Array,
  options: ValidateMarkupOptions = {},
): Promise<MarkupValidationResult> {
  const clock = options.clock ?? Date.now;
  const startedAt = clock();
  const directory = await mkdtemp(join(tmpdir(), 'ally-vnu-'));
  const file = join(directory, 'document.html');

  try {
    await writeFile(file, html);
    const output = await runVnu(file, options.java ?? 'java');
    const issues = normalizeVnuOutput(parseVnuJson(output));

    return {
      status: 'ok',
      durationMs: clock() - startedAt,
      ...issues,
      tool: NU_HTML_CHECKER,
    };
  } catch (error) {
    return {
      status: 'failed',
      durationMs: clock() - startedAt,
      error: toFailure(error),
      tool: NU_HTML_CHECKER,
    };
  } finally {
    await rm(directory, { recursive: true, force: true }).catch(() => undefined);
  }
}

/**
 * Runs the checker with the Java that is installed.
 *
 * `vnu-jar` has its own launcher, but without Java it downloads a runtime at
 * audit time. A runner should not fetch and execute a binary because an image
 * was built without one, so a missing Java is reported instead.
 */
function runVnu(file: string, java: string): Promise<string> {
  // `--exit-zero-always`: finding errors in a page is a successful run.
  const args = ['-jar', vnuJar, '--format', 'json', '--exit-zero-always', file];

  return new Promise((resolve, reject) => {
    execFile(
      java,
      args,
      { timeout: JAVA_TIMEOUT_MS, maxBuffer: MAX_OUTPUT_BYTES },
      (error, _stdout, stderr) => {
        if (error === null) resolve(stderr);
        else if ('code' in error && error.code === 'ENOENT') {
          reject(new Error('Markup validation needs Java 11 or newer, and none is installed.'));
        } else {
          reject(new Error(`The Nu HTML Checker did not finish: ${error.message}`));
        }
      },
    );
  });
}

function toFailure(error: unknown): { readonly message: string; readonly stack?: string } {
  if (error instanceof Error) {
    return {
      message: error.message,
      ...(error.stack === undefined ? {} : { stack: error.stack }),
    };
  }
  return { message: String(error) };
}
