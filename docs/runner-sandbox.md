# Chromium's sandbox in the runner

The runner opens pages chosen by other people. If one of them breaks out of the
page through a browser bug, Chromium's sandbox is what stops it from reaching
the runner's secrets. It is on by default, and the runner refuses to audit when
it cannot start. It never switches it off on its own.

## What it needs

- A non-root user. `Dockerfile.runner` already runs as `ally`.
- Permission to create user namespaces. Docker's default seccomp profile blocks
  it, so pass the one in this repository:

```bash
docker run --security-opt seccomp=docker/seccomp-chromium.json ally-runner
```

[`docker/seccomp-chromium.json`](../docker/seccomp-chromium.json) is Playwright's
profile plus `chroot`: Docker's default with `clone`, `setns`, `unshare` and
`chroot` allowed. Chromium calls `chroot` inside its own user namespace, and
Docker only allows it to containers that keep the `SYS_CHROOT` capability, which
`compose.yaml` drops. The kernel still asks for that capability. Do not use
`--privileged`, `--cap-add=SYS_ADMIN` or `seccomp=unconfined` instead: they give
away far more than the sandbox protects.

On an Ubuntu 23.10 or newer host, AppArmor blocks user namespaces too:

```bash
sudo sysctl -w kernel.apparmor_restrict_unprivileged_userns=0
```

## Check it

```bash
docker run --rm --security-opt seccomp=docker/seccomp-chromium.json ally-runner \
  node --experimental-strip-types src/check-runtime.ts
```

It audits a page of its own, without Internet, and says what is missing. CI runs
the same check on every pull request.

## Where it cannot start

Some hosts do not let you choose a seccomp profile. If the audit fails with
“Chromium could not start its sandbox” there, set `ALLY_CHROMIUM_SANDBOX=off`:
in the runner's environment or, for Cloudflare Containers, as a variable of the
Worker. Do it only where the host isolates each container in its own virtual
machine, and keep one container per audit.

## Network

Chromium has no direct access to the network. Every connection goes through a
proxy inside the runner (`packages/net-guard/src/egress-proxy.ts`), which
resolves the name, refuses private and reserved addresses, and connects to the
address it checked. That covers redirects, iframes, images, `fetch` and
WebSockets. Service workers, QUIC and WebRTC are disabled.

On a machine of yours, a firewall around the whole container backs it up. See
[running audits on a Mac](mac-runner.md#the-network).
