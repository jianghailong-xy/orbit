# Architecture overview

Orbit separates coordination from execution. The server stores intent and history; registered runners execute
agent processes on machines that already have access to the relevant repositories, credentials, and networks.

Orbit ships in two shapes. A **self-hosted** deployment is this repository's Docker Compose file on your own host,
with runners on your own machines. The **hosted** service at `orbitd.io` is the same server with **Orbit Cloud**
switched on: the server also runs a runner for each account, sandboxes, and Drive. Everything below applies to both,
and the sections on Orbit Cloud say where the hosted shape differs.

This page was checked against the code at commit `9d75b68a92` on 2026-12-18. Where it and the code disagree, the
code is right. `test/architecture-reference.test.mjs` fails when a Compose service, a directory under `src/` or an
engine is missing from this page.

## The system at a glance

```text
 Web (React) · macOS, iPhone, iPad (SwiftUI on OrbitKit) · Android (Kotlin) · shared-link and guest pages
      │ REST · SSE (control stream, session transcripts, guest and shared-link streams)
      │ WebSocket (sandbox exec, Orbit Cloud runner browser)
      ▼
 Web gateway (nginx) ──/api──▶ API server (NestJS, one or more processes) ──▶ PostgreSQL 16
      │                             ▲                      ▲                   records, task queue, run events,
      │ /runner-link                │ runner calls,        │ hints, live       LISTEN/NOTIFY between API processes
      │ (default install)           │ link listener        │ streams
      ▼                             │                      │
 Link gateway (Go) ─────────────────┴──── NATS (core) ─────┘
      ▲ one WebSocket per runner, protobuf frames (runner link v1)
      │
 Runner `orbit` (Go: daemon, CLI, `orbit mcp`) ──HTTPS──▶ API: enrollment, attachments, release check,
      │                                                     agent tool API, git credentials, model gateways
      ├─▶ engine CLIs: Claude Code, Codex, Kimi Code, Antigravity CLI, OpenCode, DeepSeek Harness, Cursor CLI,
      │   Grok Build, Pi
      └─▶ optional git worktree per session, background jobs, SubAgents

 Beside the API: wiki-worker (the wiki's model calls), pgbackup (WAL archive and base backups), monitoring.
 Orbit Cloud, off by default: managed runners (Docker or Kubernetes), sandboxes (gVisor), the Drive mount.
```

## Components

| Component | Location | Compose service | Responsibility |
| --- | --- | --- | --- |
| API server | `src/apiserver` | `apiserver` | Authentication, accounts, workspaces, sessions, projects, tasks and the task queue, approvals, runners, attachments, Drive, the wiki, integrations, model gateways, and usage |
| Wiki worker | `src/apiserver/src/wiki-worker` | `wiki-worker` | The wiki's model calls, run on the server from the API's image; the only service given the wiki's System model address and key |
| Shared contracts | `src/shared` | — | DTOs, enums, normalized events, provider presets, and the engine table |
| Web client | `src/web` | `web` | The React app; the same container serves runner releases under `/dl` |
| Native core | `src/macos/OrbitKit` | — | Shared Swift protocol, models, realtime transport, and transcript logic |
| Apple clients | `src/macos/OrbitApp`, `src/ios` | — | macOS and iPhone/iPad interfaces, notifications, and local runner control |
| Android client | `src/android` | — | The Android app (`:app`) and its core (`:core`) |
| Web gateway | `gateway` | `gateway` | One origin for the web app, `/api` (REST, SSE, client WebSockets) and, on a default install, `/runner-link` |
| Link gateway | `src/link-gateway` | `link-gateway` | The WebSocket endpoint runners connect to: checks connection tokens, forwards runner calls to the API, relays hints and live streams through NATS |
| Message bus | NATS | `nats` | Core publish and subscribe for hints and live streams; it stores nothing (no JetStream) |
| Runner and CLI | `src/runner-go` | — | One binary, `orbit`: the daemon (enrollment, claims, engine adapters, worktrees, recovery), the CLI, and `orbit mcp` |
| Database | PostgreSQL 16 | `postgres`, `pgbackup` | Durable state, the task queue and event history; WAL archive and base backups |
| Managed runners | `src/apiserver/src/managed-runners`, `deploy/managed-runner` | `docker-channel`, `managed-runner-firewall` | Orbit Cloud: one runner per account, made through a restricted Docker channel or on Kubernetes, behind a host firewall or NetworkPolicy |
| Sandboxes | `src/sandbox-init`, `src/vm-init`, `src/emu-init`, `src/mac-netfilter` | — | Orbit Cloud: the supervisor of a sandbox Pod, and of a Windows or Android sandbox with the programs inside its guest. For macOS sandboxes, not offered yet: the guest agent and VM driver, and the filter that keeps a VM off private networks |
| Preview edge | `src/preview-edge` | — | Orbit Cloud: the relay in the cluster that carries an HTTPS preview's requests to its sandbox's supervisor |
| Drive mount | `src/drive-mount` | — | Orbit Cloud: the account's Drive as a FUSE file system, `~/Drive` on a managed runner |
| VM runner | `src/blk-csi`, `src/vm-runner-init`, `src/vm-launcher` | — | Orbit Cloud, off by default (see `docs/cloud-runner-microvm-contract.md`): `blk-csi` is the `blk.orbit.dev` CSI node plugin, which runs a qemu-storage-daemon per VM runner generation and writes its daemon record; `vm-runner-init` is PID 1 of the VM runner's guest; `vm-launcher` starts Cloud Hypervisor in the VM runner's Pod |
| Monitoring | `deploy/monitoring` | `prometheus`, `grafana`, `loki`, `alloy`, `node-exporter`, `nginx-exporter`, `nats-exporter`, `postgres-exporter`, `pg-monitor-role` | Metrics, dashboards, logs and alerts for the deployment |

The engines are not Orbit's code. The runner drives each engine's own CLI, installed on the runner machine: Claude
Code, Codex, Kimi Code, Antigravity CLI, OpenCode, DeepSeek Harness, Cursor CLI, Grok Build and Pi
(`src/shared/src/providerEngines.ts`). An engine calls its model provider directly from the runner, except where it
goes through one of the server's model gateways ([below](#credentials-and-who-holds-them)).

## What a default install runs

- **Always:** `postgres`, `pgbackup`, `apiserver`, `wiki-worker`, `web` and `gateway`.
- **The runner link:** `link-gateway` and `nats`, under the `runner-link` profile, which a fresh install and an upgrade
  switch on. This build serves runners only over the link, so Compose refuses to start without
  `RUNNER_LINK_SIGNING_KEY`. Runners reach the link through the web gateway's `/runner-link`; a larger deployment can
  give the link gateway a host name and certificate of its own ([Runner link](self-hosting.md#runner-link)).
- **Monitoring:** on for a fresh install and, once, for an upgrade; remove it from `COMPOSE_PROFILES` to turn it off
  ([Monitoring](self-hosting.md#monitoring)).
- **Off until the operator turns it on:** managed runners, sandboxes, the Orbit Cloud runner browser, Drive, and the
  gateway that lets Claude Code run on an OpenAI-compatible key. Each setting is in the
  [configuration reference](configuration.md).
- **More than one API process** is optional ([Several apiservers](self-hosting.md#several-apiservers)).

## Execution model

A **session** is a resumable, multi-turn conversation with one engine on one runner. User turns are stored before
delivery. The runner learns of new turns over the runner link, sends them to the engine, and uploads normalized
events. Clients receive transcript events over a per-session SSE stream.

A **task** is a durable unit of queued work. Tasks can belong to a task list and depend on other tasks; a **project**
gathers tasks under a goal with acceptance criteria and a coordinator session. An eligible runner claims work
atomically, starts a session, and reports the result. The task graph—not any one runtime context window—is the
durable project plan.

When worktree isolation is enabled for an agent whose directory is a git repository, every session uses a
separate git worktree. Concurrent sessions can then work on the same repository without writing into the same
checkout. Isolation is off by default for newly created agents. Without it, sessions use the configured
directory directly and concurrent edits can collide. Worktree isolation prevents accidental file collisions;
it is not a security sandbox.

### How a turn flows

1. A client posts a message. The API stores the turn in PostgreSQL.
2. After that commit, the API publishes a hint for the runner on NATS, and the link gateway holding that runner's
   connection relays it. A hint lost while NATS is down costs the runner one heartbeat: it learns of the work then.
3. The runner claims the turn over the link. The gateway forwards the call to the API's link listener, which serves
   the runner routes.
4. The runner starts or resumes the engine, in the session's worktree when isolation is on, and uploads normalized
   events in batches over the link.
5. The API stores the events and sends them to SSE subscribers. Other API processes receive them through PostgreSQL
   `LISTEN`/`NOTIFY`. While a client watches, live output travels from the gateway to the API on NATS.
6. A command the permission mode holds back waits as an approval card until someone allows or denies it.

### How an agent calls Orbit

The engine starts `orbit mcp` as an MCP server over stdio. `orbit mcp` asks the API for an orchestration credential
for its session: a 15-minute token in a signing domain of its own, re-authorized against the live session,
workspace and runner assignment. With it the agent calls the agent tool API over HTTPS. A write answers
with a receipt, and a write that needs the owner becomes a card for them
([permission matrix](permission-matrix.md), [Orbit Agent Contract](orbit-agent-contract.md)).

### Background work and several API processes

Timers inside the API dispatch tasks, retry runs, evaluate watches, start schedules and drive managed runners. Most
of that work coordinates through row claims and locks in PostgreSQL, so any number of API processes can run it.
Work written for one process at a time—the reaper that detects lost runners, the task scheduler's sweep, automatic
retries, and periodic purges and retention sweeps—runs only in the process that holds a PostgreSQL advisory lock
(`src/apiserver/src/realtime/control-plane-leader.ts`). When that process goes, another takes the lock within
seconds.

## Realtime and recovery

Clients use server-sent events and, for two features, WebSockets:

- A user-level control stream publishes lifecycle, status, approval, and attention changes.
- A per-session transcript stream replays ordered run events from a sequence number.
- Guests of a session and shared-link viewers get their own read streams.
- A sandbox command's input and output, and the Orbit Cloud runner browser, travel over WebSockets.

Runners connect out and keep one WebSocket to the link gateway, so no runner needs an inbound port. Heartbeats on
the link let the control plane detect a lost runner. Graceful drain stops new claims while active work completes,
and supported engines can resume a conversation after a process or machine restart.

### The runner link

Each runner trades its runner token for a connection token and keeps one WebSocket to the link gateway, carrying
protobuf frames (`contracts/runner-link`). The link is the only path for the runner daemon's work: its routes
answer `426 Upgrade Required` over HTTPS. HTTPS remains for enrollment, attachment uploads and downloads, the release
check, the agent tool API that `orbit mcp` and the CLI use, git credentials, and Drive.

There is no fallback. A fault in the link gateway or NATS stops every runner's work until it is back, a trade-off
recorded in [the runner link design](runner-link-design.md#14-风险). The Compose file runs one of each.

## Trust boundaries

Read [SECURITY.md](../SECURITY.md) before exposing Orbit or a runner to untrusted users, and the
[production checklist](self-hosting.md#production-checklist) before going live.

### Where agent code runs

- **A runner you install:** Agent processes inherit the operating-system account's access. Orbit does not isolate
  sibling processes owned by that account. Use dedicated accounts or machines when stronger isolation is required.
  On a [multi-user Linux machine](self-hosting.md#multi-user-linux-machines) each person's runner runs as their own
  account.
- **A managed runner (Orbit Cloud):** each account gets one container (Docker) or Pod (Kubernetes) with its own
  data volume, made from one template: an unprivileged user, no capabilities, no privilege escalation, a read-only
  root, resource limits, no host path and no Docker socket. Managed runners cannot reach one another, and a host
  firewall (Docker) or NetworkPolicy (Kubernetes) refuses the host and private networks. They share the host's
  kernel, which is not a strong boundary against a malicious user; on the Docker backend every enabled account gets
  one by default, so opening sign-up is a decision about that risk
  ([Isolation and its limits](self-hosting.md#isolation-and-its-limits)).
- **A sandbox (Orbit Cloud):** a Pod under gVisor whose NetworkPolicy refuses private addresses, the node and the
  cluster. No Orbit credential enters it. Any session of the account may use the account's sandboxes, and nobody
  else may; what comes back from one is treated as untrusted ([sandbox security](sandbox-design.md#11-security)).

### Credentials and who holds them

- **Runners:** enrollment gives a runner a long-lived runner token. It trades that for a one-hour connection token,
  signed with the API's Ed25519 key; the link gateway holds only the public half. The gateway presents its own
  secret to the API's link listener. NATS admits two users, the API and the gateway; no runner holds a NATS
  credential. The link listener, NATS and the metrics listeners publish no port on the host.
- **Engine sign-ins:** a subscription signed in on a runner stays on that machine.
- **Model keys** you add in Orbit are stored by the server and injected only when a matching engine starts.
- **The server on the model path:** OpenAI keys and ChatGPT sign-ins added to a Codex account pool are kept on the
  server, and sessions on that pool reach the model through the server's gateway (`/api/gw/codex`) with a
  per-session token, so the key never reaches the runner. When the operator switches it on, Claude Code on an
  OpenAI-compatible key goes through `/api/gw/anthropic` the same way.
- **Secrets the server keeps** are encrypted with AES-256-GCM under `PROVIDER_SECRET_KEY`: model keys and pool keys,
  Codex pool sign-ins, sign-in provider secrets (Google, Apple), the outgoing-email key, Feishu and DingTalk app secrets, GitHub
  App credentials and members' GitHub connections, and secrets an owner enters for an agent. Changing the key makes
  them unreadable until they are entered again.
- **Tokens the server signs** from `JWT_SECRET`: sign-in sessions, and in signing domains of their own, orchestration
  credentials and administrator impersonation, so neither can pass as a sign-in.
- **Git:** a runner asks for a short-lived GitHub App token scoped to its workspace's one repository.
- **The wiki's System model** address and key are given to `wiki-worker` alone.

### Who can read and act

- **Accounts** are kept apart by owner. A census test requires every signed-in route that names an object by id to
  have a case that tries it across accounts on a real PostgreSQL (`src/apiserver/src/auth/tenant-isolation-cases.ts`).
- **Members of a team** see the work that is shared with the team and their own. One rule decides it for every read
  (`src/apiserver/src/auth/work-visibility.ts`), and the same census requires each route to be tried on another
  member's private work ([team design](team-design.md), §7).
- **Personal access tokens** act as their user, limited to chosen scopes and workspaces, and can never make the
  owner's decisions: confirmations, approvals, settings, administration, or managing tokens
  ([Personal access tokens](runner-cli.md#personal-access-tokens)).
- **Service tokens** have explicit scopes, an expiry and a workspace pin, cannot mint tokens, and are checked for
  revocation on every request ([Service tokens](runner-cli.md#service-tokens)).
- **Agents** act through orchestration credentials, within the session's permission mode. Permission modes and
  allowlists decide which actions run immediately and which require a human decision, and the runner holds
  background jobs to the same modes
  ([table](runner-cli.md#permission-modes-shell-commands-and-background-jobs)). Some project decisions are
  [HUMAN_ONLY](human-only-authority.md).
- **People who can reply** to a session, whom its owner invites, drive an agent on the owner's runner with the
  owner's accounts. No access token reaches the routes that invite them.
- **Shared links** are read-only and need no sign-in: the token in the link is the credential. The owner chooses
  what a link includes and when it expires, and turning it off ends access at once
  ([share-links design](share-links-design.md)).
- **Administrators** can read the data of the instance they operate. Viewing Orbit as another account is read-only,
  lasts 30 minutes, records who looked and why, and shows neither administration nor stored keys.
- **Account pools** shared with other people let them run sessions on the pool's accounts.

### The network

- Runners connect out; no runner needs an inbound port. A public deployment still needs HTTPS and normal perimeter
  controls.
- The Compose gateway serves plain HTTP. On a plain-HTTP deployment the runner link is plain too, so session
  content, runner tokens and connection tokens cross the network in the clear; install and upgrade warn about it.
  [Put HTTPS in front](self-hosting.md#3-put-https-in-front).
- The server calls out to the integrations an operator configures: model providers, Resend for email, Feishu, DingTalk, GitHub,
  Apple, Google and web push. GitHub calls back with webhooks signed with the App's secret.

### What is not a boundary

Worktrees, permission modes, processes under the same operating-system account, and the shared kernel under managed
runners reduce accidents; none of them stops a determined process. An administrator of an instance can read its
data.

## Storage and backups

PostgreSQL is the system of record. The Compose deployment archives WAL continuously and takes periodic base
backups into `./data/pg-archive`. Because this directory is on the same host by default, operators must copy it
off-host. See the [backup and restore runbook](postgres-backup-restore.md).

Attachment and Drive bytes are kept once per content, named by their SHA-256, in `./data/files` or in an
S3-compatible bucket; PostgreSQL keeps what describes them. Each managed runner keeps its account's files on a data
volume of its own ([Managed runners on Docker](managed-runner-docker-operations.md),
[on Kubernetes](managed-runner-kubernetes-operations.md)). Session checkouts live on the runners' own disks.

## Where the detail lives

| Topic | Read |
| --- | --- |
| Deploying, upgrading and operating | [Self-hosting](self-hosting.md), [configuration reference](configuration.md) |
| The runner link | [Runner link](self-hosting.md#runner-link), [runner link design](runner-link-design.md) |
| Sessions and realtime | [Session lifecycle](session-lifecycle-design.md), [realtime stream](realtime-control-plane-stream.md) |
| Engines, keys and providers | [Providers](runner-cli.md#providers), [provider and engine contract](provider-engine-contract.md), [model gateway](claude-engine-openai-gateway-design.md) |
| Agents using Orbit | [How agents use Orbit](agent-tools-guide.md), [operation catalogue](operation-catalog.md), [Orbit Agent Contract](orbit-agent-contract.md) |
| Approvals and authority | [Permission matrix](permission-matrix.md), [HUMAN_ONLY authority](human-only-authority.md) |
| Tokens | [Runner CLI](runner-cli.md#service-tokens), [personal access token design](personal-access-token-design.md) |
| Sharing | [Share-links design](share-links-design.md) |
| Managed runners | [Managed runners](self-hosting.md#managed-runners), [managed runner design](managed-runner-design.md) |
| Sandboxes | [Sandboxes](self-hosting.md#sandboxes), [sandbox design](sandbox-design.md) |
| Drive and the wiki | [Drive](self-hosting.md#drive), [Drive design](drive-design.md), [wiki design](wiki-design.md) |
| GitHub and Feishu | [GitHub workspaces](github-workspace-design.md), [Feishu bot](feishu-bot-design.md) |
| The HTTP API | [External HTTP API reference](api-reference.md) |
| Backups | [Postgres backup and restore](postgres-backup-restore.md) |

Design notes record the reasoning and the state of the code when they were written; where one disagrees with the
code or a current guide, the code and the guide are right ([documentation index](README.md#architecture)). Some are
in Chinese, the maintainers' working language, and are kept as written.
