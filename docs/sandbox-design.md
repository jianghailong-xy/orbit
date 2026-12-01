# Orbit Cloud sandboxes: design (v1)

**Status:** **decided** (owner, 2026-12-01): S1 = A; S2–S7 as recommended; S8 as stated. Nothing built. No board yet.

An agent on an Orbit Cloud runner (the account's managed runner) asks for a **sandbox**: a short-lived container of
an image it chooses, where it is root. It opens a shell there with `orbit sandbox exec`, copies its checkout in, starts the
services its tests need and runs them, and cites the result as it cites any `bg_run` job. The owner sees every live
sandbox on the session, can open a terminal into it, and can stop it.

The problem it solves: on a self-hosted runner an agent verifies its work with the machine's own Docker (a real
Postgres, another distribution, `apt install`). On Orbit Cloud it cannot. The managed runner is locked down on
purpose, and so "run the integration tests" ends at "I could not start the database".

## Owner decisions (2026-12-01)

| # | Question | Decision |
| --- | --- | --- |
| S1 | How much power inside a sandbox | **A**: root inside a container run under **gVisor** (`runsc`). No nested Docker in v1. A microVM with nested Docker is v2. A privileged container is ruled out. |
| S2 | Lifetime | Belongs to the session that created it. Ends with the session, at its TTL (default 2 h, extendable to 8 h), or after 15 min idle. No volume, nothing kept. A live sandbox keeps the runner awake. |
| S3 | Getting code in | `seed: checkout` at create (a tar of the session's worktree), and `orbit sandbox cp` both ways. No shared mount. |
| S4 | Quota and approval | No card inside the account's quota (2 live sandboxes; per-sandbox ceilings; counted in the runners' pool). Refused in Plan and Don't Ask. Over quota is a refusal, not a queue. |
| S5 | Images | Any public image up to a size ceiling, resolved and recorded by digest, plus a default `orbit-sandbox` image with common toolchains and services. |
| S6 | Network | Public internet and DNS only, like a runner, and not even Orbit's gateway. No sandbox reaches another sandbox or any runner. |
| S7 | Where | Orbit Cloud only, behind its own switch, off by default. On a self-hosted runner the tools refuse and point at that machine's Docker. |
| S8 | CLI | Every command is under `orbit sandbox`; there is no `orbit ssh`. A shell is `orbit sandbox exec`. |

## 1. Today

- **The runner cannot start a container.** uid 10001, read-only root, every capability dropped, `no-new-privileges`,
  no Docker socket, no device, no host directory (`deploy/managed-runner/docker-channel/channel.py`,
  [self-hosting: Isolation and its limits](self-hosting.md#isolation-and-its-limits)). The wiki's convention
  "Managed runner container forbids ZFS, overlayfs, or FUSE" is the same fact from the storage side. Nothing in that
  profile should change; this design adds a container beside it.
- **What exists to build on:**
  - The restricted Docker channel already creates containers and volumes from a template within its own ceilings,
    writes archives into them (`put_archive`), and starts and stops them. It touches nothing it did not make.
  - The Kubernetes backend (`src/apiserver/src/managed-runners/kubernetes-backend.ts`, `kube-client.ts`) already
    creates pods under an admission webhook (`deploy/managed-runner/admission/`).
  - Capacity and admission (`managed-runner-capacity.ts`, `managed-runner-admission.ts`) already reserve CPU,
    memory and disk out of one pool.
  - The sleep rule already asks what work a runner holds before it sleeps (`ManagedRunnerWork` in
    `managed-runner-work.ts`).
  - The browser's switch (`managed-runner-browser-gate.ts`) and its WebSocket viewer (`browser-viewer.ts`) are the
    pattern for a second Cloud-only feature with an owner-facing live view.
  - The `bg_run` gate (`src/runner-go/background_gate.go`) already decides, per permission mode, whether a job
    may start.
- **What does not exist:**
  - No gVisor runtime on any host.
  - No way into a container except a runner's link, and a link's streams go only from the gateway into a runner
    (`StreamOpen`, `contracts/runner-link/v1/runner_link.proto`). A sandbox has no link.

## 2. Shape

```
agent on the managed runner
  ├─ sandbox_create {image, cpu, memoryGiB, diskGiB, ttlMinutes, seed}  ── MCP ──▶ apiserver
  │                                                                              │ admission (pool, quota)
  │                                                                              ▼
  │                                                        Docker channel / Kubernetes ──▶ sandbox (runsc)
  ├─ orbit sandbox exec <id> [-- cmd] ── WebSocket via the gateway port ──▶ apiserver ──▶ backend exec ──▶ sandbox
  ├─ orbit sandbox cp …             ── HTTP via the gateway port ──────▶ apiserver ──▶ backend archive ──▶ sandbox
  └─ bg_run {sandbox: <id>, …}      = a runner job whose process is `orbit sandbox exec <id> -- …`

owner (web) ── session panel: Sandboxes ── Open terminal (same WebSocket) · Stop
```

**Exec goes through the backend, not through a link.** The apiserver asks the Docker channel for a Docker exec, or
the Kubernetes API for `pods/exec`, and relays its bytes to the WebSocket. The other way was a small daemon in the
sandbox that dials the gateway, as a runner does. We rejected it because:

- a sandbox then needs no route to Orbit at all, so its firewall is narrower than a runner's (S6);
- no Orbit credential ever sits in a container where unknown code runs as root;
- the link gains no new kind of peer.

The cost: exec bytes pass through the channel or the Kubernetes API server. At 2 sandboxes per account that is small.
Revisit only if measurements say otherwise.

## 3. The switch

| Variable | Read as | Effect |
| --- | --- | --- |
| `ORBIT_MANAGED_RUNNERS_ENABLED` | existing gate (`managed-runner-gate.ts`) | no managed runners, no sandboxes |
| `ORBIT_MANAGED_RUNNER_SANDBOX_ENABLED` | new, the browser switch's strict table: absent, empty or `false` = off; `true` = on; anything else = off and one warning in the apiserver's log | on only if the first is also on |

Neither the install nor an upgrade writes it. Off, the sandbox tools are not offered to any session and every
sandbox route answers 404. Turning it off ends live sandboxes at the next sweep (end reason `SWITCHED_OFF`).

On, the backend must also report the gVisor runtime present. For Docker, `runsc` is among `docker info`'s runtimes.
For Kubernetes, a `RuntimeClass` named in the profile exists. Without it the switch reads as off, with a warning,
in the same way the Docker channel starts no runner while the firewall is not in force.

## 4. The sandbox container

### 4.1 Docker backend (v1)

Made by the Docker channel from a second template, `sandbox`, beside the runner's:

| Setting | Value | Why |
| --- | --- | --- |
| Runtime | `runsc` | S1. The channel refuses to make a sandbox with any other runtime. |
| User | root (uid 0 inside gVisor) | `apt install`, starting Postgres, writing anywhere: what the agent asked for. |
| Capabilities | Docker's default set; never `--privileged`, no added capability | Enough for root's ordinary work; nothing that reaches the host. |
| `no-new-privileges` | on | |
| Root filesystem | writable, discarded with the container | No volume (S2). |
| Disk | `diskGiB`, default 10, ceiling 20 | See open question Q1 on how runsc accounts for it. |
| CPU / memory / processes | default 2 / 4 GiB / 4096; ceilings 4 / 8 GiB / 8192 | Same shape as a runner's limits. |
| Devices, host paths, Docker socket | none | |
| Network | `orbit-cloud-sandboxes` (§4.3) | |
| Published ports | none | |
| Labels | `orbit.sandbox=<id>`, `orbit.account=<id>`, `orbit.runner=<id>` | The channel acts only on containers it labelled as sandboxes. It never execs into a runner. |
| Command | the image's, or `sleep infinity` when the image has none that stays up | A sandbox lives until it is ended, whatever its image does. |

New channel endpoints, all refusing anything not labelled `orbit.sandbox`:

- create
- start
- stop and remove
- exec, as a hijacked attach relayed over the channel's socket
- put and get an archive
- list by label, for the sweep

### 4.2 Kubernetes backend (v1.1)

A Pod with:

- `runtimeClassName` from the profile;
- `automountServiceAccountToken: false`;
- no PVC;
- an `emptyDir` with `sizeLimit` for scratch;
- the same requests and limits as §4.1.

A NetworkPolicy allows egress to DNS and public addresses only. The admission webhook refuses a sandbox Pod without
the runtime class, with a host path or volume claim, or with added capabilities. The apiserver's role may `create`
`pods/exec` only on Pods labelled `orbit.sandbox` in the sandbox namespace.

### 4.3 Network

The sandboxes get their own network, `orbit-cloud-sandboxes`: IPv4 only, containers cannot reach one another.
`managed-runner-firewall` keeps a second rule set for its bridge. It is the runners' set less the gateway's port:

- DNS and public addresses are allowed;
- every port of this host, private, shared, link-local, loopback and reserved addresses, and all IPv6 are refused.

The channel starts no sandbox while the firewall does not report that set in force.

### 4.4 Images

- **Any public image** by reference (`postgres:17`, `ubuntu:24.04`, `ghcr.io/org/img:tag`). It is resolved to a
  digest at create; the digest is what runs and what the receipt and the session panel show.
- **Ceilings:** 4 GiB unpacked, and a 5-minute pull. A pull over either fails the create with that reason.
  Private registries are not in v1.
- **The default image, `orbit-sandbox`,** is built from `deploy/managed-runner/sandbox-image/Dockerfile` and
  shipped with each release, like the runner image. It holds:
  - Debian stable, `build-essential`, git, curl, `ca-certificates`;
  - Python 3, Node LTS, Go;
  - the PostgreSQL and Redis servers, so the usual test services run without nested Docker.

  It is pre-pulled with the runner image.
- **Cache:** the channel removes a sandbox image no sandbox has used for 7 days. It removes the oldest first when
  sandbox images pass a share of Docker's disk set in `channel.json`. The default image is never removed.

## 5. Resources and admission

- A sandbox's CPU, memory and disk are reserved out of the **same pool as runners**, through the same admission. A
  sandbox that does not fit is refused at once, with the reason: no queue, and no runner is put to sleep to make
  room for it.
- **2 live sandboxes per account.** A third is refused, and the refusal lists the live ones with their sessions, so
  the agent can end one.
- The ceilings in §4.1 are the profile's, and the channel refuses anything above its own, as it does for runners.
- A sandbox is made only while the account's runner is running. Its session is on that runner, so this holds
  whenever the tool is called.

## 6. Lifetime

A sandbox belongs to the session that created it (S2). Its states:

`PULLING` → `STARTING` → `RUNNING` → `ENDING` → `ENDED`, or `FAILED` from any of the first three.

| Ends when | End reason |
| --- | --- |
| The agent calls `sandbox_end` | `AGENT` |
| The owner presses Stop, or an administrator ends it | `OWNER` / `ADMIN` |
| Its session ends or is deleted | `SESSION_ENDED` |
| Its TTL runs out: `ttlMinutes`, default 120; `sandbox_extend` adds time up to 8 h after it was made | `TTL` |
| 15 minutes with no exec open and none running | `IDLE` |
| The account is disabled, or its runner deleted | `ACCOUNT_DISABLED` / `RUNNER_DELETED` |
| The switch is turned off | `SWITCHED_OFF` |
| The container is gone or failed under it | `LOST` |

- **Ending removes the container.** Nothing is kept. Copy results out first.
- **Five minutes before the TTL or the idle limit,** a running session is told, in the same way a `bg_run` job
  reports.
- **The runner stays awake.** A live sandbox is one more `ManagedRunnerWork` reason (`SANDBOX`), so a runner does
  not sleep under it.
- **A runner restart leaves the sandbox running.** It is a sibling container, not a child. A `bg_run` job in it dies
  with the runner, as every job does today.
- **An apiserver restart:** the sweep compares the channel's labelled containers (or the Pods) with the table. It
  removes a container that no row knows, and marks `LOST` a row whose container is gone.

## 7. What the agent gets

### 7.1 Tools

| Tool | Input | Returns |
| --- | --- | --- |
| `sandbox_create` | `image?` (default `orbit-sandbox`), `cpu?`, `memoryGiB?`, `diskGiB?`, `ttlMinutes?`, `seed?` (`checkout` or `none`, default `none`) | a receipt: id, image digest, state, expiry, link |
| `sandbox_list` | none | the account's live sandboxes, this session's first |
| `sandbox_extend` | `id`, `minutes` | the new expiry, or a refusal past 8 h |
| `sandbox_end` | `id` | a receipt |

- **Where they are offered:** to a session on a managed runner while the switch is on.
- **Elsewhere they refuse** with: "Sandboxes are an Orbit Cloud feature. This runner is your own machine: use its
  Docker."
- **Gate:** `sandbox_create` is refused in Plan and Don't Ask, with what to do instead. It needs no card in any other
  mode (S4): making a sandbox runs nothing. What runs in it is gated where it runs: `orbit sandbox exec` is a shell command
  under the engine's own permission rules, and `bg_run` under its gate.
- **Who can use a sandbox:** only its session and the owner. Another session of the same account sees it in
  `sandbox_list` but cannot exec into it, end it or extend it.

`seed: checkout` writes the session's worktree into `/work`:

- tracked and untracked files that are not ignored (`git ls-files -co --exclude-standard`), plus `.git`;
- at most 2 GiB.

The tool's description warns that whatever the checkout holds (a `.env` included) goes into the sandbox.

### 7.2 CLI

| Command | What it does |
| --- | --- |
| `orbit sandbox exec <id>` | An interactive shell (a pty) in the sandbox, in `/work` when seeded. |
| `orbit sandbox exec <id> -- <cmd…>` | One command, no pty unless `-t`. stdin is forwarded; the exit code is the command's. |
| `orbit sandbox cp <path> <id>:<path>` / `orbit sandbox cp <id>:<path> <path>` | Copy files or a directory in or out (a tar), at most 2 GiB. |
| `orbit sandbox create` / `list` / `extend <id>` / `end <id>` | As the tools in §7.1, with the same inputs as flags. |

It authenticates as the session it runs in, with the runner credential and session id the runner already gives
every engine.

### 7.3 `bg_run` in a sandbox

`bg_run` gains `sandbox: <id>`. The job is an ordinary runner job whose process is `orbit sandbox exec <id> -- <command>`:

- its output file, its exit status, `bg_output`, wakes and the TOOL_CALL citation are unchanged;
- its card, when the mode asks for one, says which sandbox it runs in.

This is the verification path: the test run an agent cites happened in the sandbox and is recorded as every job is.

### 7.4 Guidance

A `guide` topic, `sandbox`, and one line in the agent instructions, for Cloud sessions only:

> When a check needs root, another OS, or a service such as Postgres, create a sandbox, run the check there with
> `bg_run {sandbox}`, and end the sandbox when you are done.

## 8. The exec and archive paths

- **Exec:** `GET /api/sandboxes/:id/exec` is a WebSocket. Its query holds the command (absent: a login shell),
  `tty`, and the starting size.
  - Its frames follow Kubernetes' `v5.channel.k8s.io` layout: one leading byte for stdin, stdout, stderr, error and
    resize, and a close frame for stdin. That way the Kubernetes backend relays without translating, and Docker's
    stream is put into it.
  - The last frame carries the exit code.
  - At most 8 execs open per sandbox.
- **Archive:** `PUT` / `GET /api/sandboxes/:id/archive?path=` carries a tar, 2 GiB at most. On Docker it maps to
  the channel's archive endpoints; on Kubernetes, to a `tar` exec.
- **Access:** the creating session's runner credential with that session's id, or the owner's login. Anyone else,
  and any sandbox already ended, gets 404.
- **Records:** no byte of an exec is logged or stored. Each exec's open and close is recorded: who, which sandbox,
  when, exit code. The command line is not recorded, since it may hold a secret.

## 9. Owner surfaces

- **The session panel** has a **Sandboxes** row per live sandbox:
  - its image and digest, its size, and the time left;
  - **Open terminal**, the exec WebSocket with xterm.js, on web in v1.1;
  - **Stop**.

  Ended sandboxes stay in the session's history with their end reason. On iOS, Android and macOS the row and Stop
  come with v1.1; their terminal comes later.
- **Admin → Managed runners** lists live sandboxes per account, with End.
- All copy is English (CLAUDE.md §5).

## 10. Data

A new table, `ManagedSandbox`:

- `id`, the public id;
- `accountId`, `sessionId`, `runnerId`, `backend`;
- `imageRef`, `imageDigest`;
- `cpu`, `memoryMiB`, `diskGiB`;
- `state`, `endReason`, `failure`, the failure in English as the backend reported it;
- `createdAt`, `expiresAt`, `lastExecAt`, `endedAt`.

Partial unique and count constraints keep the 2-per-account rule under concurrent creates. Ended rows are kept 30
days, then deleted.

## 11. Security

- **The boundary is gVisor.** Root in a sandbox talks to gVisor's own kernel, not the host's. What remains is a flaw
  in gVisor itself, which is far smaller than the host kernel's surface but not zero. That is why S1 rules out
  `--privileged`, and why nested Docker waits for a microVM (v2).
- **No Orbit credential enters a sandbox.** No route to Orbit leaves one (§4.3). A sandbox that is broken into holds
  only what the agent put in it.
- **Load** is bounded by §4.1's ceilings and §5's quota. **Egress abuse** (scanning, mining, spam) leaves from the
  host's public address, as a runner's can today. The operator's existing policy for runners applies, and the admin
  list (§9) is where a sandbox is found and ended.
- **Untrusted images** run only inside a sandbox. The digest is recorded, so what ran is known afterwards.

## 12. Phases and acceptance

**Spike, before v1 is built.**
- Install `runsc` on a Docker host of the lab.
- Run the repo's own suites in an `orbit-sandbox` container under it: apiserver specs against Postgres started in the
  same sandbox, `go test` for runner-go, and web vitest.
- Answer Q1.
- Any suite that behaves differently under gVisor is recorded with the difference.

**v1 (Docker backend):** §3–§8 and §10, without the owner terminal. Accepted when, on a lab deployment with the
switch on:

1. A Cloud session creates a sandbox with the default image and `seed: checkout`, starts Postgres in it, and runs the
   apiserver's pg specs with `bg_run {sandbox}`. The job is cited as a TOOL_CALL.
2. `orbit sandbox exec <id> -- false` exits 1, and `orbit sandbox exec <id>` gives an interactive shell.
3. Each end in §6's table removes the container and records its reason: session end, TTL, idle, `sandbox_end`, Stop
   and switch off.
4. A third sandbox, and one over a ceiling, are refused with the reasons in §5.
5. From a sandbox, the gateway's port, this host, and a private address are refused, while a public address and DNS
   work. No sandbox reaches another.
6. On a self-hosted runner, and with the switch off, the tools are refused or absent as §7.1 says.
7. A runner does not sleep under a live sandbox and sleeps after it ends.

**v1.1:** the Kubernetes backend on production (.3), and the owner's terminal and Stop on every client.

**v2:** microVM sandboxes (Kata or Firecracker) with nested Docker and `docker compose`; `orbit sandbox proxy <id>` as an
SSH `ProxyCommand` for scp, rsync and VS Code Remote; private registries; a sandbox port previewed in the Cloud
browser.

## 13. Open questions

- **Q1.** How runsc counts root-filesystem writes. With its overlay backed by memory, they count against the memory
  limit, and `diskGiB` means nothing. Backed by a host file, they need a cap. The spike decides which, and §4.1's
  disk row follows it.
- **Q2.** Whether the production nodes on .3 can run the gVisor containerd shim. This is a question for the cluster's
  operator, before v1.1.
- **Q3.** Whether the operator wants a separate egress allowance for sandboxes (for example, package mirrors only)
  rather than all public addresses. S6 says all public addresses until asked otherwise.
