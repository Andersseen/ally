/**
 * Serves `dist` the way Cloudflare Pages does: `/reports` is `reports/index.html`,
 * what does not exist is `404.html` with a 404, and every page has its security policy.
 */
import { createServer } from 'node:http';
import { readFile } from 'node:fs/promises';
import { extname, join, resolve } from 'node:path';

const dist = resolve(import.meta.dirname, '../dist');
const headers = await readFile(join(dist, '_headers'), 'utf8');
const policy = /Content-Security-Policy: (.*)/.exec(headers)?.[1] ?? '';

const TYPES: Readonly<Record<string, string>> = {
  '.css': 'text/css',
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript',
  '.json': 'application/json',
  '.svg': 'image/svg+xml',
};

createServer((request, response) => {
  // `URL` resolves `..`, so nothing outside `dist` can be asked for.
  const { pathname } = new URL(request.url ?? '/', 'http://localhost');
  const file = extname(pathname) === '' ? join(pathname, 'index.html') : pathname;
  const send = (status: number, name: string, body: Buffer): void => {
    response
      .writeHead(status, {
        'content-type': TYPES[extname(name)] ?? 'application/octet-stream',
        'content-security-policy': policy,
      })
      .end(body);
  };

  readFile(join(dist, file))
    .then((body) => send(200, file, body))
    .catch(async () => send(404, '404.html', await readFile(join(dist, '404.html'))))
    .catch(() => response.writeHead(500).end());
}).listen(Number(process.argv[2] ?? 4323), '127.0.0.1');
