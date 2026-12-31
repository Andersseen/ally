import { createHash } from 'node:crypto';
import { describe, expect, test } from 'vitest';
import { headersFile } from './security-headers.mjs';

describe('headersFile', () => {
  test('allows each inline script by hash and nothing else inline', () => {
    const body = '\n  start();\n';
    const file = headersFile([`<script>${body}</script><script src="/a.js"></script>`], {});
    const hash = createHash('sha256').update(body).digest('base64');

    expect(file).toContain(`script-src 'self' 'sha256-${hash}';`);
    expect(file.match(/sha256-/g)).toHaveLength(1);
    expect(file).not.toMatch(/script-src[^;]*unsafe/);
  });

  test('adds only the hosts this deployment was built with', () => {
    const file = headersFile([], {
      apiBase: 'https://api.example/v1',
      analyticsUrl: 'https://stats.example/script.js',
    });

    expect(file).toContain("script-src 'self' https://stats.example;");
    expect(file).toContain("connect-src 'self' https://api.example https://stats.example;");
    expect(headersFile([], {})).toContain("connect-src 'self';");
  });

  test('sends the rest of the security headers', () => {
    const file = headersFile([], {});
    for (const header of [
      "frame-ancestors 'none'",
      'Strict-Transport-Security',
      'nosniff',
      'Referrer-Policy',
    ]) {
      expect(file).toContain(header);
    }
  });
});
