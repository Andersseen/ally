// @ts-check
import { createHash } from 'node:crypto';
import { readdir, readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { URL, fileURLToPath } from 'node:url';

/**
 * Writes the `_headers` file Cloudflare Pages reads.
 *
 * Generated after the build, because the policy depends on it: inline scripts
 * are allowed by hash and never by `unsafe-inline`, and the API and analytics
 * hosts are whatever this deployment was built with.
 *
 * @param {{ apiBase?: string | undefined, analyticsUrl?: string | undefined }} [config]
 * @returns {import('astro').AstroIntegration}
 */
export function securityHeaders(config = {}) {
  return {
    name: 'ally-security-headers',
    hooks: {
      'astro:build:done': async ({ dir }) => {
        const root = fileURLToPath(dir);
        const pages = (await readdir(root, { recursive: true })).filter((file) =>
          file.endsWith('.html'),
        );
        const html = await Promise.all(pages.map((file) => readFile(join(root, file), 'utf8')));
        await writeFile(join(root, '_headers'), headersFile(html, config));
      },
    },
  };
}

/**
 * @param {readonly string[]} pages
 * @param {{ apiBase?: string | undefined, analyticsUrl?: string | undefined }} config
 */
export function headersFile(pages, config) {
  const analytics = originOf(config.analyticsUrl);
  const policy = [
    ['default-src', "'none'"],
    ['script-src', "'self'", ...inlineScriptHashes(pages), analytics],
    // The web components insert their own <style> elements.
    ['style-src', "'self'", "'unsafe-inline'"],
    ['img-src', "'self'", 'data:'],
    ['font-src', "'self'", 'data:'],
    ['connect-src', "'self'", originOf(config.apiBase), analytics],
    ['manifest-src', "'self'"],
    ['form-action', "'self'"],
    ['base-uri', "'none'"],
    ['frame-ancestors', "'none'"],
  ]
    .map((directive) => directive.filter((part) => part !== undefined).join(' '))
    .join('; ');

  return [
    '/*',
    `  Content-Security-Policy: ${policy}`,
    '  Strict-Transport-Security: max-age=31536000',
    '  X-Content-Type-Options: nosniff',
    '  Referrer-Policy: strict-origin-when-cross-origin',
    '  Permissions-Policy: camera=(), geolocation=(), microphone=()',
    '',
  ].join('\n');
}

/** @param {readonly string[]} pages */
function inlineScriptHashes(pages) {
  const hashes = new Set();
  for (const page of pages) {
    for (const [, attributes = '', body = ''] of page.matchAll(
      /<script\b([^>]*)>([\s\S]*?)<\/script>/g,
    )) {
      if (/\ssrc=/.test(attributes) || body === '') continue;
      hashes.add(`'sha256-${createHash('sha256').update(body).digest('base64')}'`);
    }
  }
  return [...hashes].sort();
}

/** @param {string | undefined} url */
function originOf(url) {
  return url === undefined || url === '' ? undefined : new URL(url).origin;
}
