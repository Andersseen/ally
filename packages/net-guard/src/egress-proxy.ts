import { createServer, request as httpRequest } from 'node:http';
import type { IncomingMessage, ServerResponse } from 'node:http';
import { connect, isIP } from 'node:net';
import type { AddressInfo, Socket } from 'node:net';
import type { Duplex } from 'node:stream';
import { SsrfBlockedError } from './errors.js';
import { resolvePublicUrl } from './node-guard.js';
import type { AssertPublicUrlOptions } from './node-guard.js';

/** How long a target may take to accept a connection. */
const CONNECT_TIMEOUT_MS = 15_000;

export interface EgressProxyOptions extends AssertPublicUrlOptions {
  /**
   * Opens the TCP connection to an address that already passed the checks.
   * Tests map a public address to a local server here; nothing else should.
   */
  readonly dial?: (address: string, port: number) => Socket;
}

export interface EgressProxy {
  /** `http://127.0.0.1:<port>`, for the browser's proxy setting. */
  readonly url: string;
  /** Why the last connection to this URL's host and port was refused, if it was. */
  blockedReason(url: string): SsrfBlockedError | undefined;
  close(): Promise<void>;
}

interface Target {
  /** An address that passed the checks, or the literal host of an allowlisted one. */
  readonly address: string;
  readonly port: number;
}

/**
 * The browser's only way out.
 *
 * Checking a URL and then letting Chromium connect on its own leaves two holes:
 * whatever Chromium does without asking (redirects, iframes, images, `fetch`,
 * WebSockets), and a name that resolves differently the second time. Here every
 * connection resolves the name once, checks every address and connects to one
 * of the addresses it just checked.
 *
 * TLS is tunnelled, never opened: the proxy sees the host and port, nothing else.
 */
export async function startEgressProxy(options: EgressProxyOptions = {}): Promise<EgressProxy> {
  const dial = options.dial ?? ((address, port) => connect({ host: address, port }));
  const blocked = new Map<string, SsrfBlockedError>();
  const sockets = new Set<Duplex>();

  const track = (socket: Duplex): void => {
    sockets.add(socket);
    socket.once('close', () => sockets.delete(socket));
  };

  /** Resolves and checks a target, remembering a refusal so the caller can explain it. */
  const authorize = async (url: string): Promise<Target> => {
    const key = originKey(url);
    try {
      const target = await resolveTarget(url, options);
      blocked.delete(key);
      return target;
    } catch (error) {
      if (error instanceof SsrfBlockedError) blocked.set(key, error);
      throw error;
    }
  };

  const server = createServer((request, response) => {
    void forward(request, response, authorize, dial);
  });

  server.on('connection', track);
  server.on('connect', (request: IncomingMessage, client: Duplex, head: Buffer) => {
    void tunnel(request, client, head, authorize, dial, track);
  });
  // `http://` WebSockets arrive as CONNECT from Chromium. Anything asking to
  // upgrade a plain request is not Chromium, and has no business here.
  server.on('upgrade', (_request, socket: Duplex) => socket.destroy());

  await new Promise<void>((resolveListen, rejectListen) => {
    server.once('error', rejectListen);
    server.listen(0, '127.0.0.1', resolveListen);
  });
  const { port } = server.address() as AddressInfo;

  return {
    url: `http://127.0.0.1:${String(port)}`,
    blockedReason: (url) => blocked.get(originKey(url)),
    close: () =>
      new Promise((resolveClose) => {
        server.close(() => resolveClose());
        for (const socket of sockets) socket.destroy();
      }),
  };
}

function originKey(input: string): string {
  try {
    const url = new URL(input);
    return `${url.hostname}:${String(portOf(url))}`;
  } catch {
    return input;
  }
}

function portOf(url: URL): number {
  if (url.port !== '') return Number(url.port);
  return url.protocol === 'https:' || url.protocol === 'wss:' ? 443 : 80;
}

async function resolveTarget(input: string, options: EgressProxyOptions): Promise<Target> {
  const { url, addresses } = await resolvePublicUrl(input, options);
  // Prefer IPv4: container networks often resolve IPv6 names they cannot reach.
  const address = addresses.find((candidate) => isIP(candidate) === 4) ?? addresses[0];
  return { address, port: portOf(url) };
}

type Authorize = (url: string) => Promise<Target>;
type Dial = (address: string, port: number) => Socket;

/** `CONNECT host:port`, used for `https://`, `wss://` and `ws://`. */
async function tunnel(
  request: IncomingMessage,
  client: Duplex,
  head: Buffer,
  authorize: Authorize,
  dial: Dial,
  track: (socket: Duplex) => void,
): Promise<void> {
  client.on('error', () => client.destroy());

  let target: Target;
  try {
    // The scheme only decides the default port, and CONNECT always names one.
    target = await authorize(`https://${request.url ?? ''}`);
  } catch {
    client.end('HTTP/1.1 403 Forbidden\r\ncontent-length: 0\r\nconnection: close\r\n\r\n');
    return;
  }
  if (client.destroyed) return;

  const upstream = dial(target.address, target.port);
  track(upstream);
  upstream.setTimeout(CONNECT_TIMEOUT_MS, () => upstream.destroy());
  upstream.once('connect', () => {
    upstream.setTimeout(0);
    client.write('HTTP/1.1 200 Connection Established\r\n\r\n');
    if (head.length > 0) upstream.write(head);
    upstream.pipe(client);
    client.pipe(upstream);
  });
  upstream.on('error', () => client.destroy());
  upstream.once('close', () => client.destroy());
  client.once('close', () => upstream.destroy());
}

/** Headers that belong to one hop and must not travel further. */
const HOP_BY_HOP = new Set([
  'connection',
  'keep-alive',
  'proxy-authenticate',
  'proxy-authorization',
  'proxy-connection',
  'te',
  'trailer',
  'transfer-encoding',
  'upgrade',
]);

/** Plain `http://`: the browser sends the absolute URL and the proxy makes the request. */
async function forward(
  request: IncomingMessage,
  response: ServerResponse,
  authorize: Authorize,
  dial: Dial,
): Promise<void> {
  const input = request.url ?? '';

  let target: Target;
  try {
    target = await authorize(input);
  } catch {
    response.writeHead(403, { 'content-type': 'text/plain' }).end('Blocked by Ally.');
    return;
  }

  const url = new URL(input);
  const headers = Object.fromEntries(
    Object.entries(request.headers).filter(([name]) => !HOP_BY_HOP.has(name)),
  );

  const upstream = httpRequest(
    {
      method: request.method,
      path: `${url.pathname}${url.search}`,
      headers: { ...headers, host: url.host },
      // No `agent`: Node then uses this connection and never a pooled one, which
      // could have been authorized for another name. `agent: false` would not do,
      // because it ignores `createConnection`.
      createConnection: () => dial(target.address, target.port),
      timeout: CONNECT_TIMEOUT_MS,
    },
    (answer) => {
      const answerHeaders = Object.fromEntries(
        Object.entries(answer.headers).filter(([name]) => !HOP_BY_HOP.has(name)),
      );
      response.writeHead(answer.statusCode ?? 502, answerHeaders);
      answer.pipe(response);
      answer.on('error', () => response.destroy());
    },
  );
  upstream.on('timeout', () => upstream.destroy(new Error('The target took too long.')));
  upstream.on('error', () => {
    if (response.headersSent) response.destroy();
    else response.writeHead(502, { 'content-type': 'text/plain' }).end('Could not connect.');
  });
  response.once('close', () => upstream.destroy());
  request.pipe(upstream);
}
