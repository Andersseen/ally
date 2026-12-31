# Running audits on a Mac

The site, the database and the reports stay in Cloudflare. A Mac with Apple silicon,
or any machine with Docker, runs the audits: it asks the Worker for work over HTTPS,
so no port has to be opened on it or on the router.

You need Docker (Docker Desktop, OrbStack or Colima) with at least 6 GB of memory, and
this repository cloned on that machine.

## Set it up

1. On the computer you deploy from, make a token for the machine:

   ```bash
   pnpm runner:create mac-mini
   ```

   It changes nothing. It prints a command that lets the machine in, which you run,
   and a line with the token, shown only once.

2. On the Mac, in the folder of this repository, write a file called `.env`:

   ```bash
   ALLY_WORKER_BASE_URL=https://your-ally.example
   ALLY_RUNNER_SECRET=mac-mini.the-token-from-step-1
   ```

3. Start it, and see that it works:

   ```bash
   chmod 600 .env
   docker compose up -d --build
   docker compose exec runner node --experimental-strip-types src/check-network.ts
   docker compose exec runner node --experimental-strip-types src/check-runtime.ts
   ```

   The first check proves that the local network is out of reach. The second one runs
   an audit of a page of its own, without spending any quota.

4. Send new audits there: set `ALLY_AUDIT_TARGET` to `external` in
   `apps/worker/wrangler.jsonc` and deploy the Worker. To go back, set it to
   `cloudflare`.

The dashboard says whether the machine is awake and how busy it is. If an audit waits
10 minutes for it, a button sends that audit to Cloudflare.

## The network

A page under audit is code from a stranger running on your machine. Three things keep
it from looking around:

- The browser only gets out through a proxy that refuses private addresses
  ([how](runner-sandbox.md)).
- The `firewall` container owns the network the runner uses, with
  [these rules](../docker/firewall.nft): only public addresses. The local network,
  `100.64.0.0/10` (Tailscale), private and link-local IPv6 and the Mac itself are
  refused. The runner has no permission to change them.
- The runner checks it each time it starts, and does not start if one of those
  answers.

The check tries the usual private addresses, the gateway of the container and the names
Docker gives to the Mac. Add your own router, or any other machine at home:

```bash
docker compose exec runner node --experimental-strip-types src/check-network.ts 192.168.50.1
```

The rules live inside Docker, so there is nothing to change in the macOS firewall. For
one more layer, put the Mac on a guest network or a VLAN of its own.

The container also runs as an unprivileged user, on a read-only disk, with no
capabilities and with limits of memory and processes.

## Day to day

| To                                  | Run                                                         |
| ----------------------------------- | ----------------------------------------------------------- |
| See what it is doing                | `docker compose logs -f runner`                             |
| Update it                           | `git pull && docker compose up -d --build`                  |
| Stop it, letting audits finish      | `docker compose stop`                                       |
| Start it again if it has no network | `docker compose up -d --force-recreate`                     |
| Shut it out for good                | the `UPDATE runners` command that `pnpm runner:create` gave |

It comes back by itself after a restart as long as Docker does: turn on "Start at
login" in Docker Desktop or OrbStack, and stop the Mac from sleeping
(`sudo pmset -a sleep 0`).

If it is switched off or loses the network in the middle of an audit, the audit goes
back to the queue after two and a half minutes, and the next runner to ask starts it
again.

## Settings

In `.env` on the Mac:

- `ALLY_CONCURRENCY` (2): audits at the same time. Count about 2 GB of memory each.
- `ALLY_MEMORY` (`5g`): the limit of the container.

In the Worker (`apps/worker/wrangler.jsonc`):

- `ALLY_EXTERNAL_ACTIVE_AUDIT_LIMIT` (5): audits waiting or running at the same time.
- `ALLY_EXTERNAL_QUEUED_TIMEOUT_MINUTES` (60): how long one may wait before it is closed.
- `ALLY_EXTERNAL_MAX_ATTEMPTS` (2): how many times one is started if its runner dies.
- `ALLY_GLOBAL_AUDIT_WINDOW_LIMIT` and `ALLY_USER_AUDIT_WINDOW_LIMIT` (30 every 30
  days): meant for the cost of Cloudflare Containers. Your own machine can take more.
