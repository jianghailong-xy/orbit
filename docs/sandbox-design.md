# Orbit Cloud sandboxes: design (v1)

**Status:** **decided** (owner, 2026-12-01): S1 = A; S2–S7 as recommended; S8; and, after review, S9–S13. Nothing
built. No board yet. Reviewed 2026-12-01 by Claude Fable 5.2 against the code at `bf86ae839c`; its 15 findings are
folded in below.

An agent on an Orbit Cloud runner (the account's managed runner) asks for a **sandbox**: a container of an image it
chooses, where it is root. It opens a shell there with `orbit sandbox exec`, copies its checkout in, starts the
services its tests need and runs them, and cites the result as it cites any `bg_run` job. When it is done, the
sandbox stops and its storage is kept for 30 days. Any session of the account can wake it again by its id, with the
same files, packages and data. The owner sees the account's sandboxes on the session, can stop them, and can delete
them.

The problem it solves: on a self-hosted runner an agent verifies its work with the machine's own Docker (a real
Postgres, another distribution, `apt install`). On Orbit Cloud it cannot. The managed runner is locked down on
purpose, and so "run the integration tests" ends at "I could not start the database".

## Owner decisions (2026-12-01)

| # | Question | Decision |
| --- | --- | --- |
| S1 | How much power inside a sandbox | **A**: root inside a container run under **gVisor** (`runsc`). No nested Docker in v1. A microVM with nested Docker is v2. A privileged container is ruled out. |
| S2 | Lifetime | Started by a session. **Stops** with that session, at its TTL (default 2 h, extendable to 8 h per run), or when idle (S12). A running sandbox keeps the runner awake. What happens to its storage is S13. |
| S3 | Getting code in | `seed: checkout` at create, and `orbit sandbox cp` both ways. No shared mount. |
| S4 | Quota and approval | No card inside the account's quota (2 running sandboxes; per-sandbox ceilings; within the sandboxes' share of the pool, §5). Refused in Plan and Don't Ask. Over quota is a refusal, not a queue. |
| S5 | Images | Any public image up to a size ceiling, resolved and recorded by digest, plus a default `orbit-sandbox` image with common toolchains and services. |
| S6 | Network | Public internet and DNS only, like a runner, and not Orbit's internal gateway port. No sandbox reaches another sandbox or any runner. |
| S7 | Where | Orbit Cloud only, behind its own switch, off by default. On a self-hosted runner the tools refuse and point at that machine's Docker. |
| S8 | CLI | Every command is under `orbit sandbox`; there is no `orbit ssh`. A shell is `orbit sandbox exec`. |
| S9 | Who can use a sandbox | **The account.** Every Cloud session of an account runs on the one managed runner under one runner token, so a per-session boundary cannot be enforced. Any session of the account may exec, copy, wake, extend, stop or delete any of its sandboxes. The session id records who did it and which session a run belongs to. |
| S10 | Commands across a deploy | An **in-sandbox supervisor** runs each command and records its pid, output and exit status. A client that loses its connection reattaches. `bg_kill` kills by pid. |
| S11 | Owner surface in v1 | The session panel's **Sandboxes** row with **Stop** and **Delete**, on web, in v1. The terminal and the other clients come in v1.1. |
| S12 | Idle | A sandbox is idle only when no command runs in it, no client is attached, **and** the session it runs for has no turn and no job. After 15 idle minutes it stops. |
| S13 | Storage and wake | A stopped sandbox keeps its **whole filesystem** (root filesystem and image volumes) for **30 days** after its last stop. If no session wakes it in that time, it is deleted as it lies, without being started. **`sandbox_wake <id>`** starts it again on that filesystem. Processes do not survive a stop. `sandbox_delete` deletes at once. |

## 1. Today

- **The runner cannot start a container.** uid 10001, read-only root, every capability dropped, `no-new-privileges`,
  no Docker socket, no device, no host directory (`deploy/managed-runner/docker-channel/channel.py`,
  [self-hosting: Isolation and its limits](self-hosting.md#isolation-and-its-limits)). The wiki's convention
  "Managed runner container forbids ZFS, overlayfs, or FUSE" is the same fact from the storage side. Nothing in that
  profile changes; this design adds a container beside it.
- **What exists to build on:**
  - The restricted Docker channel makes runner containers and volumes from a fixed template, within its own
    ceilings, and touches nothing it did not make. It writes only two tars it builds itself (`put_archive`, held in
    memory). Its requests are JSON of at most 64 KiB, and every Docker answer is read whole with a 60 s timeout
    (`channel.py:115`, `:365`, `:388`, `:455`). It has no streaming, no exec and no image pull. Its README's
    invariant is that the apiserver "cannot pass Docker parameters through".
  - The Kubernetes backend (`kubernetes-backend.ts`) makes Pods in one namespace under an admission webhook. Its
    client allows "no exec" (`kube-client.ts:1-8`).
  - Capacity and admission (`managed-runner-capacity.ts`, `managed-runner-admission.ts`) reserve CPU, memory and
    disk per runner mapping, per cluster key and namespace, with conditional UPDATEs.
  - The sleep rule asks what work a runner holds before it sleeps (`ManagedRunnerWork`, `managed-runner-work.ts`).
  - The browser's switch (`managed-runner-browser-gate.ts`) and its WebSocket viewer (`browser-viewer.ts`) are the
    pattern for a Cloud-only feature with a live owner view.
  - The `bg_run` gate (`src/runner-go/background_gate.go:79-99`) refuses jobs in Plan and Don't Ask, shows a card in
    Default and Accept Edits, and starts them in Auto and Bypass.
  - Sessions record their permission mode in the database (`Session.permissionMode`).
- **What does not exist:**
  - No gVisor runtime on any host.
  - No way into a container except a runner's link, whose streams go only from the gateway into a runner
    (`StreamOpen`, `contracts/runner-link/v1/runner_link.proto`).
  - The firewall serves exactly one bridge. Its chain names are fixed and "in force" means its jump is rule 0 of
    each hook (`deploy/managed-runner/firewall/firewall.py:73-80`, `:143-196`, `:377-421`).
  - The gateway's `/api/` location caps bodies at 30 MB and clears `Connection`, so it passes neither a WebSocket
    nor a large upload (`gateway/nginx.conf:236`, `:265`).
  - The runner's CLI authenticates with the runner's token. The session it names is a header, not a proof
    (`src/runner-go/transport.go:510-514`, `background_job.go:461-470`).

## 2. Shape

```
agent on the managed runner
  ├─ sandbox_create / _wake / _stop / _delete / _extend / _list  ── MCP ──▶ apiserver
  │                                                                          │ admission (sandbox share, quota)
  │                                                                          ▼
  │                                             sandbox channel / Kubernetes ──▶ sandbox (runsc, supervisor = PID 1)
  ├─ orbit sandbox exec <id> [-- cmd] ── WebSocket, gateway port ──▶ apiserver ──▶ backend exec ──▶ supervisor
  ├─ orbit sandbox cp …               ── HTTP, gateway port ───────▶ apiserver ──▶ backend exec (tar) ──▶ supervisor
  └─ bg_run {sandbox: <id>, …}        = a runner job whose process is `orbit sandbox exec <id> -- …`

owner (web) ── session panel: Sandboxes ── Stop · Delete   (terminal: v1.1)
```

**Exec goes through the backend, not through a link.** The apiserver asks the sandbox channel for a Docker exec, or
the Kubernetes API for `pods/exec`, and relays its bytes. A daemon in the sandbox that dials the gateway was
rejected:

- with exec through the backend, a sandbox needs no route to Orbit, so its firewall is narrower than a runner's
  (S6);
- no Orbit credential ever sits in a container where unknown code runs as root;
- the link gains no new kind of peer.

The cost: exec bytes pass through the channel or the Kubernetes API server. At 2 running sandboxes per account that
is small.

**Every command runs under the supervisor (S10).** `orbit-sandbox-init` is a small static binary and the sandbox's
PID 1. A backend exec never runs the agent's command directly. It runs `/.orbit/init ctl run|attach|kill|status|tar`,
which asks PID 1 over a unix socket to act. So:
- a command outlives the connection that started it;
- its output is in a file a later attach replays from an offset;
- its exit status can be read after a deploy;
- a kill is a kill of its process group.

## 3. The switch

| Variable | Read as | Effect |
| --- | --- | --- |
| `ORBIT_MANAGED_RUNNERS_ENABLED` | existing gate (`managed-runner-gate.ts`) | no managed runners, no sandboxes |
| `ORBIT_MANAGED_RUNNER_SANDBOX_ENABLED` | new, the browser switch's strict table: absent, empty or `false` = off; `true` = on; anything else = off and one warning in the apiserver's log | on only if the first is also on |

- **Read once, like the browser gate.** Neither the install nor an upgrade writes it. Off, no session is offered the
  sandbox tools, and every sandbox route answers 404.
- **The sweep (§6) runs whenever managed runners are on,** switch on or off. With the switch off it stops every
  running sandbox (`SWITCHED_OFF`), refuses wakes, and keeps purging stopped ones on their 30-day clock.
- **Runtime readiness** is a separate, live fact. The backend reports whether gVisor is there: `runsc` among
  `docker info`'s runtimes, or the profile's `RuntimeClass` exists. It also reports whether the sandbox bridge's
  firewall rules are in force. While either is missing, `sandbox_create` and `sandbox_wake` are refused with
  `SANDBOX_RUNTIME_MISSING` or `FIREWALL_NOT_ENFORCED`. The switch itself is unchanged.

## 4. The sandbox container

### 4.1 Docker backend (v1)

**A separate process, the sandbox channel.** Sandboxes take parameters the runner channel's invariant forbids: an
image reference, a command, a size. So they get their own channel: same code base and same deployment shape, but its
own container, token, socket, configuration and container cap. The runner channel is unchanged and never touches a
sandbox. The sandbox channel never touches a runner. It acts only on containers it made with
`orbit.sandbox.deployment=<this deployment>`, and before every exec or stop it verifies by inspect, not only by
label, that the target:
- has `HostConfig.Runtime == "runsc"`;
- is on `orbit-cloud-sandboxes`;
- carries no runner label.

It builds every Docker spec itself. Never from the caller: `Privileged`, `CapAdd`, `User`, `Env`, `WorkingDir`, mounts
or the runtime. The caller gives only: image reference, sizes, the sandbox id, the account id, and the argv of a
`ctl` call.

| Setting | Value | Why |
| --- | --- | --- |
| Runtime | `runsc`, configured so root-filesystem writes land on host disk (Q1) | S1; S13 needs them to survive a stop. |
| Entrypoint | `/.orbit/init`, always; the image's `ENTRYPOINT` and `CMD` are not run | A sandbox stays up whatever its image does (`ubuntu`'s `bash` exits at once). Services are started by exec. |
| `/.orbit/init` | the supervisor binary, a **read-only bind of one file** the sandbox channel's image ships | The only host path; the same pattern as Docker's own `--init`. Nothing is extracted into an untrusted root filesystem. |
| User | 0, always, whatever the image's `USER` | `apt install`, starting Postgres as root or as its own user: the agent's choice. |
| Capabilities | Docker's default set; never `--privileged`, no added capability | |
| `no-new-privileges` | on | |
| Root filesystem | writable; kept while stopped (S13); deleted at purge | |
| Image volumes | each `VOLUME` the image declares gets a **named volume** the channel makes, labelled with the sandbox | Kept with the sandbox (Postgres data survives a wake) and deleted with it. Nothing anonymous is ever left behind. |
| Disk | `diskGiB`, default 10, ceiling 20: root-filesystem changes (`SizeRw`) plus its volumes | Measured every minute; over it, the sandbox stops with `DISK_LIMIT` (§6). |
| CPU / memory / processes | default 2 / 4 GiB / 4096; ceilings 4 / 8 GiB / 8192 | Same shape as a runner's limits. |
| Devices, Docker socket | none | |
| Network | `orbit-cloud-sandboxes` (§4.3) | |
| Published ports | none | |
| Labels | `orbit.sandbox.id`, `.account`, `.deployment`, `.kind=sandbox` | The channel sets every `orbit.*` key. An image that carries any `orbit.*` label is refused at pull. |

Sandbox channel endpoints:
- pull, streamed, with the ceilings of §4.4;
- create;
- start;
- stop;
- remove, with its volumes;
- exec, a hijacked attach bridged to the caller's connection on its own thread, with no idle timeout. Resize is a
  separate call, and the exit code is read from `GET /exec/{id}/json` after EOF;
- usage, for `SizeRw` and volume sizes;
- list by label, for the sweep.

There is **no archive endpoint.** Copies are `tar` through the supervisor over exec (§8).

### 4.2 Kubernetes backend (v1.1)

- **A dedicated sandbox namespace,** with its own Role: Pods, PVCs, `pods/exec` (`create` and `get`; the verb a
  WebSocket exec needs is checked on the target cluster, Q7). A NetworkPolicy allows egress to DNS and public
  addresses only. A ResourceQuota is the sandboxes' share of the cluster (§5). The runners' namespace and Role do
  not change, so the apiserver can never exec into a runner Pod.
- **The admission webhook gains two rules:**
  - in the sandbox namespace, refuse a Pod that lacks the runtime class, has a host path or added capabilities, or
    mounts a claim not labelled with the same sandbox;
  - refuse `pods/exec` CONNECT anywhere but the sandbox namespace.
- **A Pod** has `automountServiceAccountToken: false`. An init container copies `orbit-sandbox-init` from the
  release image into an `emptyDir`. Requests and limits are as in §4.1.
- **Storage across a stop (S13)** cannot be a stopped container: a Pod has no such state. How the whole root
  filesystem is kept on Kubernetes is Q4, to be settled before v1.1.

### 4.3 Network

- **The sandboxes' own network,** `orbit-cloud-sandboxes`: IPv4 only, `enable_icc=false`. The sandbox channel checks
  it as the runner channel checks its network (`channel.py:944-951`).
- **The firewall takes a list of networks.** Its configuration moves to schema v2, with one entry per network:
  - each entry has its own chains (`ORBIT-MR-*`, `ORBIT-SB-*`) and its own mark rule;
  - "in force" means the first N rules of each hook are ours, in our order;
  - `status.json` reports per network, and each channel checks its own bridge by name;
  - the Kubernetes-shared-host guards (nat and raw) apply to both bridges.
- **The sandbox set** is the runners' set less the gateway's port: DNS and public addresses are allowed; every port of
  this host, and every private, shared, link-local, loopback and reserved address, and all IPv6, are refused.
- **The sandbox channel** starts or wakes no sandbox while its bridge's rules are not in force.
- **A deployment's public hostname** is a public address, so a sandbox can reach it as anyone on the internet can.
  It still holds no credential to use there (§11).

### 4.4 Images

- **Any public image** by reference (`postgres:17`, `ubuntu:24.04`, `ghcr.io/org/img:tag`). It is resolved to a
  digest at pull. The digest is what runs and what the receipt and the session panel show.
- **Ceilings:** 4 GiB unpacked, and a 5-minute pull. An image over either is removed and the create fails with that
  reason. So is an image with any `orbit.*` label. Private registries are not in v1.
- **The default image, `orbit-sandbox`,** is built from `deploy/managed-runner/sandbox-image/Dockerfile`, shipped
  with each release and pre-pulled with the runner image. It holds:
  - Debian stable, `build-essential`, git, curl, `ca-certificates`;
  - Python 3, Node LTS, Go;
  - the PostgreSQL and Redis servers, so the usual test services run without nested Docker.
- **Cache:** sandbox images are capped at a size set in the sandbox channel's configuration, and the oldest unused
  one is removed first. An image a kept sandbox still uses is never removed; Docker refuses anyway. Nor is the
  default image. The cap counts in the storage headroom (§5).

## 5. Resources and admission

- **The sandboxes' share.** The profile gains a sandbox budget: the most CPU and memory all running sandboxes may
  hold together, and the most disk all kept sandboxes (running and stopped) and the image cache may hold. It is
  carved out of the pool the runners use, so a sandbox can never take room a sleeping runner needs to wake. On
  Kubernetes it is the sandbox namespace's ResourceQuota.
- **Its own reservation.** Each `ManagedSandbox` carries its reservation, with the pool's conditional-UPDATE pattern
  (`managed-runner-capacity.ts:157-175`):
  - CPU and memory are reserved on create and on wake, and released in the transaction that marks it stopped;
  - disk is reserved on create and released in the transaction that purges it.
- **Per account:**
  - at most **2 running** and **5 kept** (running plus stopped);
  - a create or wake beyond 2 running is refused, and the refusal lists the running ones;
  - a create beyond 5 kept is refused, and the refusal lists the stopped ones with their purge dates, so the agent can
    delete one;
  - creates, wakes, stops and deletes of one account are serialized under a per-account transaction advisory lock, so
    concurrent calls never pass either cap.
- **Refused, not queued.** A sandbox that does not fit is refused at once with the reason. No runner or other
  sandbox is stopped to make room.
- **Only while the runner runs.** A sandbox is made or woken only while the account's runner is running. The calling
  session is on it, so this holds whenever the tool is called.

## 6. Lifetime

```
create: PULLING → STARTING → SEEDING? → RUNNING ⇄ STOPPING → STOPPED ─(30 days or delete)─▶ PURGED
wake:                         STOPPED → WAKING → RUNNING
any of PULLING, STARTING, SEEDING, WAKING may go to FAILED (storage, if any, is kept as for STOPPED)
```

A sandbox runs **for** a session: the one that created it, or the last one that woke it.

| Stops when | Stop reason |
| --- | --- |
| A session calls `sandbox_stop` | `AGENT` |
| The owner presses Stop, or an administrator stops it | `OWNER` / `ADMIN` |
| The session it runs for ends or is deleted | `SESSION_ENDED` |
| Its TTL runs out: `ttlMinutes`, default 120, counted from this run's start; `sandbox_extend` adds time up to 8 h per run | `TTL` |
| Idle for 15 minutes (S12) | `IDLE` |
| Its disk passes `diskGiB` | `DISK_LIMIT` |
| The account is disabled | `ACCOUNT_DISABLED` |
| The switch is turned off | `SWITCHED_OFF` |
| Its container is gone or failed under it | `LOST` |

| Purged when | Purge reason |
| --- | --- |
| 30 days after its last stop, unless woken before. The purge removes the container and its volumes without starting it | `EXPIRED` |
| A session calls `sandbox_delete`, or the owner presses Delete | `AGENT` / `OWNER` |
| The account's runner is deleted, or the account is | `RUNNER_DELETED` / `ACCOUNT_DELETED` |

- **A stop keeps everything on disk (S13):** the root filesystem, image volumes, `/work`, and the supervisor's output
  files. Processes end; a wake starts the supervisor again, and the agent starts its services again.
- **A wake** (`sandbox_wake <id>`) reserves CPU and memory again, starts the same container on the same storage, and
  starts a fresh TTL. It runs for the waking session, which may be any session of the account (S9).
  - A wake past the purge is refused with "This sandbox was deleted on <date>."
  - A sandbox stopped for `DISK_LIMIT` may be woken. It gets 15 minutes to get back under its limit before it is
    stopped again.
- **Ending a session never deletes storage.** Its sandboxes only stop.
- **Idle (S12):**
  - a sandbox is active while the supervisor runs any command or a client is attached;
  - a daemon that detached itself, such as Postgres started with `pg_ctl`, does not count;
  - its session also counts while it has a turn running or a job;
  - a runner that failed or waits for room has no turns, so its sandboxes stop after 15 minutes rather than holding
    the pool for 8 hours.
- **Five minutes before** a TTL or idle stop, and on a `DISK_LIMIT` stop, the session is told, in the way a `bg_run`
  job reports. A sandbox that becomes `RUNNING` or `FAILED` after `sandbox_create` or `sandbox_wake` wakes its
  session with the result.
- **The runner stays awake under a running sandbox.** `SANDBOX` is a new `ManagedRunnerWork` reason for the sleep
  decision only, not `WAKING_WORK` (`managed-runner-work.ts:124`). A stopped sandbox holds nothing awake.
- **A runner restart** leaves the sandbox running; it is a sibling container. A `bg_run` job in it lives or dies
  with the runner's container as every job does: jobs are handed across a runner self-update
  (`background_job_handoff.go`). If the job's client dies, the command's reattach window in §8 applies.
- **The sweep,** every minute while managed runners are on:
  - it writes the row before it makes the container, and compares the backend's containers and volumes for this
    deployment with the table;
  - it removes a container or volume that no row knows after a 10-minute grace;
  - it marks `LOST` a running row whose container is gone;
  - it measures disk, enforces idle, TTL, disk and purge, and stops everything when the switch is off.

## 7. What the agent gets

### 7.1 Tools

| Tool | Input | Returns |
| --- | --- | --- |
| `sandbox_create` | `image?` (default `orbit-sandbox`), `cpu?`, `memoryGiB?`, `diskGiB?`, `ttlMinutes?`, `seed?` (`checkout` or `none`, default `none`) | a receipt at once, state `PULLING`, with id and link; the session is woken when it is `RUNNING` (with the digest) or `FAILED` |
| `sandbox_wake` | `id`, `ttlMinutes?` | a receipt at once, state `WAKING`; woken as for create |
| `sandbox_list` | none | the account's sandboxes, running and stopped, this session's first, with state, purge date and the session each runs for |
| `sandbox_extend` | `id`, `minutes` | the new stop time, or a refusal past 8 h for this run |
| `sandbox_stop` | `id` | a receipt; storage kept until the purge date it names |
| `sandbox_delete` | `id` | a receipt; stops it if running, then deletes its storage |

- **Where they are offered:** to a session on a managed runner while the switch is on. Elsewhere they refuse with
  "Sandboxes are an Orbit Cloud feature. This runner is your own machine: use its Docker."
- **Gate:** `sandbox_create` and `sandbox_wake` are refused in Plan and Don't Ask, with what to do instead. The
  **apiserver** enforces this from the calling session's recorded `permissionMode`, so `orbit sandbox create` and a
  direct call meet the same rule; the tool's refusal is only the friendly front. They need no card in any other mode
  (S4): making or waking a sandbox runs nothing. What runs in it is gated where it runs: `orbit sandbox exec` under
  the engine's shell permission rules, and `bg_run {sandbox}` under its gate (§7.3).
- **Who can use a sandbox:** any session of the account (S9). Another account gets 404 on every route.
- **`seed: checkout`** is done by the runner once the sandbox is running, as the `SEEDING` step. It may fail on its
  own with `SEED_FAILED`, with the sandbox kept running for a retry by `cp`. It writes into `/work`:
  - a `git bundle` of the worktree's `HEAD`, cloned there, because a worktree's `.git` is a pointer file that would
    dangle;
  - then a tar of tracked changes and untracked files that are not ignored, and the deletions;
  - at most 2 GiB.

  The tool's description warns that whatever the checkout holds (a `.env` included) goes into the sandbox, and that
  a wake does not reseed. `/work` is as the sandbox left it, so copy newer changes in with `cp`.

### 7.2 CLI

| Command | What it does |
| --- | --- |
| `orbit sandbox exec <id>` | An interactive shell (a pty) in the sandbox, in `/work` when it exists. |
| `orbit sandbox exec <id> -- <cmd…>` | One command, no pty unless `-t`. stdin is forwarded; the exit code is the command's (§8 for a lost connection). `-w <dir>` sets the directory. |
| `orbit sandbox cp <path> <id>:<path>` / `orbit sandbox cp <id>:<path> <path>` | Copy files or a directory in or out (a tar), at most 2 GiB. |
| `orbit sandbox create` / `wake` / `list` / `extend` / `stop` / `delete` | As the tools in §7.1, with the same inputs as flags. |

- **Credential:** the CLI calls with the runner's credential and names its session (S9: attribution, not access).
- **Copying out:** the sandbox is untrusted, so the CLI extracts only regular files, directories and symlinks that
  stay inside the destination. It refuses absolute paths, `..`, devices and links pointing out, and enforces the
  byte and entry caps while it reads the stream, not after.

### 7.3 `bg_run` in a sandbox

`bg_run` gains `sandbox: <id>`. The job is an ordinary runner job whose process is `orbit sandbox exec <id> -- …`:

- **No shell re-parse.** The runner builds that argv itself from the agent's command, which runs as `bash -lc
  <command>` inside the sandbox. It never goes through a second shell string on the runner.
- **Card and rules.** The card shows the inner command, and where it runs is "sandbox `<id>`", not the runner.
  "Always allow" rules are matched on the inner command, scoped to sandboxes. A rule for `orbit sandbox exec` itself
  is never offered, because it would allow everything.
- **Environment.** No runner environment variable is forwarded. The working directory is `/work`.
- **Unchanged:** the output file, the exit status, `bg_output`, wakes and the TOOL_CALL citation.
- **`bg_kill`** sends the CLI SIGTERM, and it calls `ctl kill` before it exits. A connection lost mid-job is §8's
  reattach.

This is the verification path: the test run an agent cites happened in the sandbox and is recorded as every job is.

### 7.4 Guidance

A `guide` topic, `sandbox`, and one line in the agent instructions, for Cloud sessions only:

> When a check needs root, another OS, or a service such as Postgres, create a sandbox and run the check there with
> `bg_run {sandbox}`. Stop it when you are done; it is kept for 30 days and `sandbox_wake` brings it back as it was,
> but you must start its services again.

## 8. The exec and archive paths

**Exec:** `GET /api/sandboxes/:id/exec` is a WebSocket. Its query holds the command (absent: a login shell), `tty`,
the starting size and, to reattach, a command id and an output offset.
- **Frames are Orbit's own.** The first byte says which: stdin, stdout, stderr, or a JSON control message (resize,
  started with its command id, exit with its code, error). The Kubernetes backend translates when it comes (v1.1).
- **A command outlives its connection.** The supervisor keeps the command running and its output in
  `/.orbit/exec/<id>/`, at most 256 MiB, deleted 24 hours after exit.
  - The CLI reattaches with the command id and the last offset it wrote. It retries for up to 10 minutes, which
    covers an apiserver handover in a deploy.
  - If no client reattaches within 10 minutes, the supervisor kills the command.
  - A CLI that cannot reattach exits **255** and prints "connection to the sandbox lost; the command's state is
    unknown", so `bg_run` shows a lost transport, not a test failure.
- **Shared state.** Open execs, their attached clients and `lastExecAt` are rows (`ManagedSandboxExec`) with a
  heartbeat, so every apiserver sees the same counts. At most 8 execs are attached per sandbox.

**Archive:** `PUT` / `GET /api/sandboxes/:id/archive?path=` streams a tar, at most 2 GiB. In both directions it is
`/.orbit/init ctl tar` over exec, on Docker as on Kubernetes. dockerd never extracts into, or walks, an untrusted
filesystem.

**Gateway:** `gateway/nginx.conf`, `gateway/several-apiservers/server/routes.conf` and the production ingress each
gain two locations:
- `/api/sandboxes/*/exec`: upgrade passed through, long read and send timeouts, with the apiserver pinging every 30
  s so a quiet test is not cut at `proxy_read_timeout`;
- `/api/sandboxes/*/archive`: `client_max_body_size 2g`, `proxy_request_buffering off`.

Whether production's path from runners crosses a CDN with its own body limit is Q5.

**Auth on these routes:**
- the runner credential with its managed-instance headers, as every runner call carries (`transport.go:510-514`),
  naming a session of the same account;
- or the owner's web login, as the browser viewer takes it (`?access_token=` on the upgrade).

Personal access tokens and terminal credentials are refused, as the viewer refuses them. Another account, and a
purged sandbox, get 404.

**Records:** no byte of an exec is logged or stored outside the sandbox. Each command's start and end is recorded:
which session, which sandbox, when, exit code. The command line is not recorded, since it may hold a secret.

## 9. Owner surfaces

- **The session panel** has a **Sandboxes** row per sandbox of the account (running first, then stopped). Each shows:
  - its image and digest, size, state, and the session it runs for;
  - the time left (running) or the purge date (stopped);
  - **Stop** (running);
  - **Delete**, with a confirmation that names what is deleted.

  Purged sandboxes stay in the history of the sessions they ran for, with their reasons.
- **v1:** web, row with Stop and Delete (S11).
- **v1.1:** **Open terminal** (the exec WebSocket with xterm.js) on web; the row, Stop and Delete on iOS, Android and
  macOS; an administrator's list per account with Stop and Delete.
- All copy is English (CLAUDE.md §5).

## 10. Data

`ManagedSandbox`:

- `id`, the public id;
- `accountId`, `createdBySessionId`, `runsForSessionId`, `runnerId`, `backend`, `deploymentId`;
- `imageRef`, `imageDigest`;
- `cpu`, `memoryMiB`, `diskGiB`, and the reservation it holds: `reservedCpu`, `reservedMemoryMiB`,
  `reservedDiskGiB`;
- `state`, `stopReason`, `purgeReason`, `failure` (in English, as the backend reported it);
- `diskUsedBytes`, `diskMeasuredAt`;
- `createdAt`, `runStartedAt`, `stopsAt`, `stoppedAt`, `purgeAt`, `purgedAt`.

`ManagedSandboxExec`: `id`, `sandboxId`, `sessionId`, `tty`, `state` (`RUNNING`, `EXITED`, `KILLED`, `LOST`),
`attachedCount`, `heartbeatAt`, `exitCode`, `startedAt`, `endedAt`.

The per-account caps are enforced under a transaction advisory lock on the account (§5). PostgreSQL has no count
constraint. Purged rows are kept 30 days, then deleted.

## 11. Security

- **The boundary is gVisor.** Root in a sandbox talks to gVisor's own kernel, not the host's. What remains is a flaw
  in gVisor itself, far smaller than the host kernel's surface but not zero. That is why S1 rules out
  `--privileged`, and why nested Docker waits for a microVM (v2).
- **The account is the boundary between people (S9).** Any session of an account can use any of its sandboxes. No
  session of another account can.
- **No Orbit credential enters a sandbox,** and no private route to Orbit leaves one (§4.3). A sandbox that is broken
  into holds only what the agent put in it, kept up to 30 days after it stops (S13).
- **What comes back is untrusted.** A command's output enters the agent's context, and a copied-out tar lands on the
  runner. The extraction rules (§7.2) apply, and the guidance tells the agent to treat sandbox output as it treats
  any web page.
- **The sandbox channel** cannot be told to make anything but a sandbox (§4.1). The runner channel is not given any
  new power.
- **Load** is bounded by §4.1's ceilings and §5's share and caps. **Egress abuse** (scanning, mining, spam) leaves
  from the host's public address, as a runner's can today. The operator's existing policy for runners applies.
- **Untrusted images** run only inside a sandbox. The digest is recorded, so what ran is known afterwards.

## 12. Phases and acceptance

**Spike, before v1 is built.**
- Install `runsc` on a Docker host of the lab.
- Run the repo's own suites in an `orbit-sandbox` container under it: apiserver pg specs against Postgres started in
  the same sandbox, `go test` for runner-go, and web vitest. Record every difference gVisor makes.
- Answer Q1: which runsc overlay setting keeps root-filesystem writes across `docker stop` and `docker start`, and
  shows them in `SizeRw`.
- Check DNS on a user-defined bridge under runsc.
- Check how much memory the gVisor process itself takes against the container's limit.
- Check that a read-only file bind is visible as `/.orbit/init`.

**v1 (Docker backend):** §3–§8, §10, and §9's v1 row. Accepted when, on a lab deployment with the switch on:

1. A Cloud session creates a sandbox with the default image and `seed: checkout`. It starts Postgres, runs the
   apiserver's pg specs with `bg_run {sandbox}`, and the job is cited as a TOOL_CALL.
2. `orbit sandbox exec <id> -- false` exits 1, and `orbit sandbox exec <id>` gives an interactive shell.
3. **Wake:** after a stop, `sandbox_wake` from a **different** session of the account finds the same `/work`, the
   packages installed with `apt`, and the Postgres data (a `postgres:17` sandbox and the default image both). A wake
   after the purge is refused.
4. **Purge:** with the clock moved 30 days, the sandbox's container and every volume it had are gone. `sandbox_delete`
   does the same at once. No anonymous volume is ever left.
5. Each stop reason in §6's table is produced and recorded, Stop on the web panel among them, and none of them
   deletes storage.
6. A third running sandbox, a sixth kept one, and one over a ceiling are refused with §5's reasons. Twenty
   concurrent creates for one account never pass the caps.
7. **A deploy mid-job:** an apiserver handover while a `bg_run {sandbox}` job runs, and the job ends with the test's
   own exit code. With the client killed outright, the command is killed within 10 minutes. `bg_kill` leaves no
   process in the sandbox.
8. **Isolation:**
   - another account gets 404 on every route;
   - the sandbox channel refuses exec and stop on a runner container and on a non-`runsc` container;
   - create and wake are refused while the sandbox bridge's rules are not in force;
   - from a sandbox, the gateway's internal port, this host and a private address are refused, while a public
     address and DNS work;
   - no sandbox reaches another.
9. A hostile tar on copy-out (`..`, an absolute path, a link pointing out, a device) is refused.
10. Plan-mode create is refused through the tool, through `orbit sandbox create`, and through a direct call.
11. An apiserver restart with a container removed by hand marks it `LOST`. A container made by hand with the
    sandbox labels is removed after the grace.
12. On a self-hosted runner, and with the switch off, the tools are refused or absent as §7.1 says.
13. A runner does not sleep under a running sandbox, and sleeps under a stopped one.

**v1.1:** the Kubernetes backend on production (.3), once Q2 and Q4 are settled; §9's v1.1 surfaces.

**v2:** microVM sandboxes (Kata or Firecracker) with nested Docker and `docker compose`; `orbit sandbox proxy <id>`
as an SSH `ProxyCommand` for scp, rsync and VS Code Remote; private registries; a sandbox port previewed in the Cloud
browser.

## 13. Open questions

- **Q1.** Which runsc root-filesystem setting keeps writes across a stop and counts them on host disk
  (`--overlay2=none`, or a file-backed overlay). A memory-backed overlay would lose them and count them as memory.
  The spike decides; §4.1 follows.
- **Q2.** Whether the production nodes on .3 can run the gVisor containerd shim. For the cluster's operator, before
  v1.1.
- **Q3.** Whether the operator wants a narrower egress allowance for sandboxes (for example, package mirrors only).
  S6 says all public addresses until asked otherwise.
- **Q4.** How Kubernetes keeps a sandbox's whole root filesystem across a stop (S13). The candidates:
  - the root on a per-sandbox PVC, with the image unpacked into it at create;
  - a commit of the container to an image in a private registry at stop.

  Decide before v1.1.
- **Q5.** Whether production runners reach the apiserver through a CDN or proxy with its own body or upgrade limits.
- **Q6.** Whether several managers sharing one channel host (`channel.py:1781-1783`) is a supported topology. The
  sweep is scoped by `orbit.sandbox.deployment` either way.
- **Q7.** Which RBAC verb a WebSocket `pods/exec` needs on the target cluster's Kubernetes version.
