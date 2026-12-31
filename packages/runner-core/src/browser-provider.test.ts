import { createSocket } from 'node:dgram';
import { createServer } from 'node:http';
import type { IncomingMessage, Server, ServerResponse } from 'node:http';
import { connect } from 'node:net';
import type { AddressInfo } from 'node:net';
import type { Page } from '@ally/browser';
import { afterAll, afterEach, beforeAll, describe, expect, test } from 'vitest';
import { PlaywrightChromiumBrowserProvider } from './browser-provider.js';

/**
 * Real Chromium against two local servers. `site` plays the public page someone
 * asked to audit; `internal` plays a machine on the private network and counts
 * every visit. A test passes when `internal` was never touched, whatever the
 * browser thought happened.
 */
let site: Server;
let internal: Server;
let siteHost: string;
let internalHost: string;
const visits: string[] = [];
let pageHtml = '';

function hostOf(server: Server): string {
  return `127.0.0.1:${String((server.address() as AddressInfo).port)}`;
}

function listen(
  handler: (request: IncomingMessage, response: ServerResponse) => void,
): Promise<Server> {
  const server = createServer(handler);
  return new Promise((resolveListen) => {
    server.listen(0, '127.0.0.1', () => {
      resolveListen(server);
    });
  });
}

beforeAll(async () => {
  internal = await listen((request, response) => {
    visits.push(request.url ?? '');
    response.writeHead(200, {
      'content-type': 'text/html',
      'access-control-allow-origin': '*',
    });
    response.end('<h1>secret</h1>');
  });
  internal.on('upgrade', (request, socket) => {
    visits.push(`upgrade ${request.url ?? ''}`);
    socket.destroy();
  });

  site = await listen((request, response) => {
    const path = request.url ?? '/';
    if (path === '/redirect') {
      response.writeHead(302, { location: `http://${internalHost}/redirected` }).end();
    } else if (path.startsWith('/loop')) {
      const step = Number(path.slice('/loop'.length)) + 1;
      response.writeHead(302, { location: `/loop${String(step)}` }).end();
    } else if (path === '/sw.js') {
      response.writeHead(200, { 'content-type': 'text/javascript' }).end('');
    } else {
      response.writeHead(200, { 'content-type': 'text/html' }).end(pageHtml);
    }
  });
  siteHost = hostOf(site);
  internalHost = hostOf(internal);
});

afterAll(() => {
  site.close();
  internal.close();
});

afterEach(() => {
  visits.length = 0;
});

/** These tests are about the network, and CI containers often run as root. */
const provider = new PlaywrightChromiumBrowserProvider({ sandbox: false });

function open<T>(path: string, use: (page: Page) => Promise<T>): Promise<T> {
  return provider.open(
    {
      url: `http://${siteHost}${path}`,
      navigationTimeoutMs: 10_000,
      maxRedirects: 3,
      allowHostnames: new Set([siteHost]),
    },
    use,
  );
}

const settle = (page: Page): Promise<void> => page.waitForTimeout(300);

describe('PlaywrightChromiumBrowserProvider', () => {
  test('opens an allowed page', async () => {
    pageHtml = '<title>Public</title>';
    expect(await open('/', (page) => page.title())).toBe('Public');
  });

  test('refuses a redirect to a private address, and says why', async () => {
    await expect(open('/redirect', () => Promise.resolve())).rejects.toMatchObject({
      name: 'SsrfBlockedError',
      reason: 'private-network-address',
    });
    expect(visits).toEqual([]);
  });

  test('refuses an endless redirect', async () => {
    await expect(open('/loop0', () => Promise.resolve())).rejects.toMatchObject({
      reason: 'too-many-redirects',
    });
  });

  test.each([
    ['an iframe', (host: string) => `<iframe src="http://${host}/iframe"></iframe>`],
    ['an image', (host: string) => `<img alt="" src="http://${host}/image">`],
    [
      'localhost by name',
      (host: string) => `<img alt="" src="http://${host.replace('127.0.0.1', 'localhost')}/">`,
    ],
    ['fetch', (host: string) => `<script>fetch('http://${host}/fetch').catch(() => {})</script>`],
    ['a WebSocket', (host: string) => `<script>new WebSocket('ws://${host}/socket')</script>`],
    [
      'fetch from a worker',
      (host: string) =>
        `<script>new Worker(URL.createObjectURL(new Blob(["fetch('http://${host}/worker')"])))</script>`,
    ],
  ])('keeps %s away from the private network', async (_name, html) => {
    pageHtml = html(internalHost);
    await open('/', settle);
    expect(visits).toEqual([]);
  });

  test('refuses a name that changes to a private address after the first visit', async () => {
    const answers = [['93.184.216.34'], ['127.0.0.1']];
    let lookups = 0;
    const dialled: string[] = [];
    const rebinding = new PlaywrightChromiumBrowserProvider({
      sandbox: false,
      dial: (address) => {
        dialled.push(address);
        return connect(Number(siteHost.split(':')[1]), '127.0.0.1');
      },
    });

    pageHtml = '<title>Rebind</title>';
    const answer = await rebinding.open(
      {
        url: 'http://rebind.example/',
        navigationTimeoutMs: 10_000,
        maxRedirects: 3,
        resolve: () => Promise.resolve(answers[Math.min(lookups++, 1)] ?? []),
      },
      (page) => page.evaluate(() => fetch('/again').then((response) => response.status)),
    );

    expect(answer).toBe(403);
    // Chromium may also ask for a favicon; none of it may reach the new address.
    expect(new Set(dialled)).toEqual(new Set(['93.184.216.34']));
  });

  test('blocks service workers', async () => {
    pageHtml = '<title>Workers</title>';
    const registrations = await open('/', (page) =>
      // A string, because this package is typed for Node and not for a page.
      page.evaluate<number>(`(async () => {
        await Promise.race([
          navigator.serviceWorker.register('/sw.js').catch(() => undefined),
          new Promise((done) => setTimeout(done, 300)),
        ]);
        return (await navigator.serviceWorker.getRegistrations()).length;
      })()`),
    );
    expect(registrations).toBe(0);
  });

  test('sends no WebRTC traffic', async () => {
    const socket = createSocket('udp4');
    let packets = 0;
    socket.on('message', () => (packets += 1));
    await new Promise<void>((resolveBind) => socket.bind(0, '127.0.0.1', resolveBind));

    pageHtml = `<iframe></iframe><script>
      for (const scope of [window, frames[0]]) {
        try {
          const peer = new scope.RTCPeerConnection({
            iceServers: [{ urls: 'stun:127.0.0.1:${String(socket.address().port)}' }],
          });
          peer.createDataChannel('x');
          peer.createOffer().then((offer) => peer.setLocalDescription(offer));
        } catch {}
      }
    </script>`;
    await open('/', settle);
    socket.close();

    expect(packets).toBe(0);
  });
});
