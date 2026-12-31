import { lookup } from 'node:dns/promises';
import { connect } from 'node:net';
import { networkInterfaces } from 'node:os';

/**
 * Checks, from inside the container, that the runner cannot reach the local
 * network, private IPv6 or the machine it runs on, and that it can reach the
 * Internet. Ends with an error if any of it is not so.
 *
 * `EHOSTUNREACH` at once is the firewall saying no. Silence is not enough: an
 * address nobody uses is silent too, and would hide that the rules are missing.
 */
const REFUSED_BY_FIREWALL = new Set(['EHOSTUNREACH', 'EACCES', 'EPERM']);
/** No such network at all, which is as good for IPv6. */
const NO_ROUTE = new Set(['ENETUNREACH', 'EADDRNOTAVAIL', 'EAFNOSUPPORT']);

const PRIVATE_ADDRESSES = [
  '10.0.0.1',
  '172.16.0.1',
  '192.168.0.1',
  '192.168.1.1',
  '100.64.0.1',
  '169.254.169.254',
  'fd00::1',
  '::ffff:192.168.1.1',
];
/** The names Docker Desktop, OrbStack and Colima give to the machine itself. */
const HOST_NAMES = [
  'host.docker.internal',
  'gateway.docker.internal',
  'host.orb.internal',
  'host.lima.internal',
];
const PORTS = [22, 80, 443, 445, 5900];

type Outcome = 'connected' | 'silent' | (string & {});

function tryConnect(host: string, port: number): Promise<Outcome> {
  return new Promise((resolve) => {
    const socket = connect({ host, port });
    const finish = (outcome: Outcome): void => {
      clearTimeout(timer);
      socket.destroy();
      resolve(outcome);
    };
    const timer = setTimeout(() => finish('silent'), 3_000);
    socket.once('connect', () => finish('connected'));
    socket.once('error', (error: NodeJS.ErrnoException) => finish(error.code ?? error.message));
  });
}

/** Addresses of the same cable only exist with the name of a network card: `fe80::1%eth0`. */
function linkLocal(): string[] {
  return Object.entries(networkInterfaces())
    .filter(([, addresses]) => addresses?.some((address) => !address.internal))
    .map(([name]) => `fe80::1%${name}`);
}

/** The first address of each network this container is on: usually the machine or its router. */
function gateways(): string[] {
  return Object.values(networkInterfaces())
    .flatMap((addresses) => addresses ?? [])
    .filter((address) => address.family === 'IPv4' && !address.internal)
    .map((address) => address.address.replace(/\d+$/, '1'));
}

const targets = new Map(PRIVATE_ADDRESSES.map((address) => [address, address]));
for (const address of linkLocal()) targets.set(address, address);
for (const address of gateways()) targets.set(address, `${address} (gateway)`);
for (const name of HOST_NAMES) {
  const found = await lookup(name, { all: true }).catch(() => []);
  for (const { address } of found) targets.set(address, `${address} (${name})`);
}
// Any other address to try, such as the router's: `check-network.ts 192.168.50.1`.
for (const address of process.argv.slice(2)) targets.set(address, address);

const problems: string[] = [];
await Promise.all(
  [...targets].map(async ([address, label]) => {
    for (const port of PORTS) {
      const outcome = await tryConnect(address, port);
      const blocked =
        REFUSED_BY_FIREWALL.has(outcome) || (address.includes(':') && NO_ROUTE.has(outcome));
      if (!blocked) {
        problems.push(`${label} port ${String(port)} is not blocked (${outcome})`);
        return;
      }
    }
    console.log(`Blocked: ${label}`);
  }),
);

const worker = process.env.ALLY_WORKER_BASE_URL;
if (worker !== undefined && worker !== '') {
  const { hostname, port, protocol } = new URL(worker);
  const outcome = await tryConnect(hostname, Number(port) || (protocol === 'https:' ? 443 : 80));
  if (outcome === 'connected') console.log(`Reachable: ${hostname}`);
  else problems.push(`${hostname} cannot be reached (${outcome})`);
}

if (problems.length > 0) {
  console.error(`This network is not safe to audit from:\n- ${problems.join('\n- ')}`);
  process.exit(1);
}
console.log('The local network, private IPv6 and this machine are out of reach.');
process.exit(0);
