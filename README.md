<h1 align="center">Orbit — Agent Mission Control</h1>

<p align="center"><strong>Self-hosted mission control for coding agents</strong></p>

<p align="center">
  Run coding agents on your own machines. Keep the plan, history, and controls in one self-hosted place.
</p>

<p align="center">
  English ·
  <a href="README.zh-CN.md">简体中文</a>
</p>

<p align="center">
  <a href="https://github.com/jianghailong-xy/orbit/releases"><img alt="GitHub release" src="https://img.shields.io/github/v/release/jianghailong-xy/orbit?include_prereleases&sort=semver"></a>
  <a href="LICENSE"><img alt="MIT license" src="https://img.shields.io/badge/license-MIT-3370ff"></a>
  <a href="https://github.com/jianghailong-xy/orbit/actions/workflows/client.yml"><img alt="Native client CI" src="https://github.com/jianghailong-xy/orbit/actions/workflows/client.yml/badge.svg"></a>
</p>

<p align="center">
  <a href="https://orbitd.io">orbitd.io</a> ·
  <a href="https://orbitd.io/download">Download</a> ·
  <a href="#quick-start">Quick Start</a> ·
  <a href="docs/90-second-demo.md">90-second demo</a> ·
  <a href="docs/README.md">Docs</a> ·
  <a href="docs/self-hosting.md">Self-hosting</a> ·
  <a href="SECURITY.md">Security</a> ·
  <a href="CHANGELOG.md">Changelog</a>
</p>

<p align="center">
  <img alt="Orbit in the browser and on iPhone: a project's sessions on the left, a live agent run in the middle" src="docs/readme/01-hero.jpg" width="900">
</p>

Orbit is for small engineering and infrastructure teams already running coding agents against private code or
internal systems; individual power users coordinating several agent sessions across machines are a good secondary
audience. It keeps work visible and resumable across sessions, machines, and context windows, while execution
stays on machines you choose.

> [!NOTE]
> **Hosted or self-hosted:** try Orbit immediately at [orbitd.io](https://orbitd.io) — registration is open to
> anyone, with **Orbit Cloud** hosted runners ready out of the box and the option to connect your own machines
> (pre-1.0, best-effort, no SLA). To run the control plane on your own infrastructure instead, follow the
> [Quick Start](#quick-start): you operate the server, register runners, install and authenticate an agent runtime,
> and choose the access controls, TLS, backups, and host hardening. Either way, Orbit coordinates and supervises
> coding agents — it is not a no-setup autonomous coding service, and your own runner host is not a security
> sandbox.

## Three launch scenarios

The names and order follow the [launch messaging brief](docs/messaging-brief.md).

**1. Work that outlives a chat.** Turn a multi-day migration, refactor, or test rescue into a durable task graph.
Dependencies, comments, and session history survive context limits, restarts, and a closed browser, so the next
session continues without reconstructing the plan.

**2. Parallel agents without checkout collisions.** Split a backlog across runners with a separate git worktree
per session. Agents work concurrently; you review the diffs and choose what to merge. A worktree prevents file
collisions, but it is not a security boundary.

**3. Access to private infrastructure.** Put a runner on a machine that already has the repository, internal CLI,
VPN, or cluster access. Runners connect outward, and a risky command can appear as an approval card before it
proceeds. The runner account still has the OS access you grant it.

## A tour

Everything below is the same server seen from the web app and the iPhone app. The macOS and Android clients
show the same pages. The narrated walkthrough is the [90-second demo](docs/90-second-demo.md).

<table>
  <tr>
    <td width="50%"><img alt="A project page with its goal, acceptance criteria and task counts" src="docs/readme/02-projects.jpg"></td>
    <td width="50%"><img alt="A project's task graph with dependencies between tasks" src="docs/readme/03-task-graph.jpg"></td>
  </tr>
  <tr>
    <td><b>Plan work as projects.</b> A goal, its acceptance criteria and the tasks agents carry through to done.</td>
    <td><b>See how the work connects.</b> Dependencies decide what runs next; nothing starts before its prerequisites.</td>
  </tr>
  <tr>
    <td><img alt="A machine's live CPU, memory and disk, with the machine list on iPhone" src="docs/readme/04-machines.jpg"></td>
    <td><img alt="The model picker in a session, on the web and on iPhone" src="docs/readme/05-models.jpg"></td>
  </tr>
  <tr>
    <td><b>Every machine in one console.</b> Laptops, build servers and, if you turn on
      <a href="docs/self-hosting.md#managed-runners">managed runners</a> (Orbit Cloud), sandboxed cloud runners.</td>
    <td><b>The right model for each job.</b> Claude Code, Codex, OpenCode, Kimi, DeepSeek and more, chosen per session.</td>
  </tr>
  <tr>
    <td><img alt="A live session transcript with commands, file changes and test results" src="docs/readme/06-live.jpg"></td>
    <td><img alt="A task waiting for confirmation, with its acceptance criteria and runs" src="docs/readme/07-approve.jpg"></td>
  </tr>
  <tr>
    <td><b>Watch every run, live.</b> Commands, file changes, tests and answers as they happen.</td>
    <td><b>Approve in a tap.</b> Agents wait for you where it matters; you decide from wherever you are.</td>
  </tr>
  <tr>
    <td><img alt="A wiki page written by agents, with its table of contents" src="docs/readme/08-wiki.jpg"></td>
    <td><img alt="Drive folders on the web and on iPhone" src="docs/readme/09-drive.jpg"></td>
  </tr>
  <tr>
    <td><b>A wiki your agents keep.</b> Conventions, design notes and how-tos, written from the code and kept current.</td>
    <td><b>Files, everywhere.</b> Specs, reports and assets your agents read and write, on every device.</td>
  </tr>
</table>

## How Orbit works

<p align="center">
  <img alt="Clients talk to the Orbit server over REST and SSE; runners on your machines and in Orbit Cloud dial out to its runner link and drive a harness such as Claude Code or Codex, which calls Orbit's tools through orbit mcp and calls the model APIs; a managed runner also sees the account's Drive as a local folder, and a session on one runner can call a subagent on the other, relayed by the server" src="docs/readme/10-architecture.jpg" width="900">
</p>

1. **You describe the work** from the web app, the Mac, your phone or Android: a session to chat with an agent, a
   task, or a project with acceptance criteria and a task graph. The server stores it before anything runs.
2. **A runner picks it up.** Runners keep one WebSocket open to the server, so the server needs no way in to them.
   A runner on your own machine sees what that machine sees: its repositories, CLIs, VPN and credentials. With
   Orbit Cloud switched on, a managed runner can take the work instead. A session on one runner can also call a
   subagent on another, from your machine to Orbit Cloud or back, with the server relaying the request and the
   result ([more below](#many-machines-on-one-piece-of-work)).
3. **The runner starts a harness** (Claude Code, Codex, OpenCode, Kimi and others), optionally in a git worktree of
   its own. The harness calls its model directly (or, on some account pools, through the server's model gateway),
   and uses Orbit's tools through `orbit mcp` to file tasks, update the wiki, read and write Drive, and ask you for a
   decision. On an Orbit Cloud runner, with Drive turned on, the Drive is also mounted as a local folder, `~/Drive`:
   the agent reads and writes your files there as it would any other file, with no upload or download step.
4. **You watch and decide.** The transcript streams to every screen as it happens. A command the permission mode
   holds back waits as an approval card until you allow or deny it, and you can interrupt or redirect a run.
5. **The record stays.** Sessions, task results and comments stay on the server, so the next session, on any
   runner, carries on from the plan instead of from a lost context window. You review the changes and choose what
   to merge.

### Many machines on one piece of work

<p align="center">
  <img alt="A project's coordinator files tasks through the Orbit server to a Linux build server and an Orbit Cloud runner; the iOS task's session on the Linux server calls a subagent on a Mac to build and test, and gets the result back, relayed by the server" src="docs/readme/11-many-machines.jpg" width="900">
</p>

Agents on different machines work together through the server, never directly:

- **Projects.** A project's coordinator conversation splits the goal into tasks with dependencies. Each task runs
  on the agent it is given, so the iOS app can be written on a Linux server while the docs are written on Orbit
  Cloud, and a task waits until the ones it depends on are done. Each finished task reports what it proved against the project's
  acceptance criteria, and the coordinator reviews it.
- **Subagents.** Any session can call on another machine for one piece of its work. The iOS task's session on the
  Linux server has no Xcode, so it delegates the build and tests to a subagent with `needs: ["os:darwin"]`, which
  picks a Mac; it can also name the agent to use. The session carries on, and is woken with the subagent's result
  when it finishes.
- **Messages.** A session can ask another session, or a project's coordinator, a question and wait for the reply.

## Try it on orbitd.io

If you want to try Orbit without setting up a server first, [**orbitd.io**](https://orbitd.io) is the hosted Orbit
instance we operate. Registration is open to anyone.

- **Start right away with Orbit Cloud:** every account gets a hosted **Orbit Cloud** runner — a sandboxed cloud
  runner that sleeps when idle and wakes when you send a message — so you can run sessions without provisioning a
  machine first.
- **Connect your own machines alongside it:** install the runner on any laptop, workstation, or private server and
  enroll it with your `orbitd.io` account when work needs your local repositories, CLIs, VPN, or credentials.
  Runners dial out over WebSocket, and your local engine logins stay on your machine.
- **Web and native apps:** use `orbitd.io` in the browser or download the macOS, iPhone/iPad, and Android apps at
  [orbitd.io/download](https://orbitd.io/download). Native clients connect to `orbitd.io` by default and can be
  pointed at any self-hosted server.

`orbitd.io` is a pre-1.0, best-effort hosted service with no SLA. For private control-plane hosting and full
ownership of your data, self-host Orbit below.

## Quick Start

From a fresh Linux host to an online runner and a first task. Keep the server and runner on a private network
until HTTPS and host controls are in place — see the [hardening guide](docs/self-hosting.md) and
[security policy](SECURITY.md).

### 1. Start the control plane

Requires Docker Engine with the Compose plugin, Git, and OpenSSL (no Node or Go).

```bash
git clone https://github.com/jianghailong-xy/orbit.git
cd orbit
# Recommended: pin a reviewed release tag (the package version with a v prefix)
# git checkout vX.Y.Z
scripts/install-server.sh
docker compose ps
```

Open <http://localhost:2086>. The first visitor is redirected to `/setup` and becomes the administrator.

<details>
<summary>What the install script does, and options</summary>

- Writes `.env` with independently generated secrets (never commit it), sets up the
  [runner link](docs/self-hosting.md#runner-link), builds the images, and starts the stack. The link needs no port
  or certificate of its own: runners reach it through the same port as the web, encrypted where that is.
- **Public origin:** for a network deployment, give the external HTTPS origin before the web image is built:
  `scripts/install-server.sh --public-origin https://orbit.example.com` (or `PUBLIC_ORIGIN` in `.env`).
- **Managed runners** ([Orbit Cloud](docs/self-hosting.md#managed-runners)) are off unless you pass
  `--managed-runners`. With them on, every account gets its own runner, a container on this host's Docker, when it
  signs in. Read who gets one and how far a container isolates it before you open sign-up.
- **Source archives:** the build stamps the downloadable runner with the checkout's commit. Without Git metadata,
  name it explicitly: `ORBIT_SOURCE_SHA=<40-character commit> docker compose up -d --build`. Do not put it in
  `.env`, where it would go stale after an upgrade.
- **By hand:** write `.env` as [self-hosting](docs/self-hosting.md#1-configure-the-deployment) describes, then
  run `docker compose up -d --build`.

</details>

### 2. Add a runner

In the web UI, open **Infrastructure → Add → Register a machine**, choose Linux or macOS, and run the command it
shows **on the machine that has the repository, internal tools, VPN, and agent credentials**:

```bash
curl -fsSL http://localhost:2086/install.sh | bash
```

It downloads the static runner, runs `orbit register`, and opens (or prints) a browser approval URL. Approve the
machine; the UI shows **Runner online** after the first heartbeat. Then check the runner:

```bash
orbit status
orbit doctor   # which engines are installed and signed in?
```

Install and authenticate at least one supported runtime on the runner; Orbit does not move engine credentials to
the control plane. With managed runners on, each account already has a runner, which takes sessions once a runtime
is signed in on it — register your own machine when the work needs its repositories, network, or credentials.

<details>
<summary>Non-interactive registration</summary>

While signed in, create a one-time enrollment token with `POST /api/runners/enrollment-tokens` (the web UI has no
button for it, and a personal access token is refused) and pass it to `orbit register --token`. Never put a
long-lived runner token in source control.

</details>

### 3. Run a first task

Choose **Create a workspace**, select the runner, and point it at a Git checkout — or copy the tiny
[demo repo](examples/demo-repo/) into a standalone repository if you'd rather not use a private project. Create a
task such as “run the tests and explain the result”, assign it to the workspace, and start it. The task graph,
transcript, approvals, and result stay in Orbit even if you close the browser.

Next: upgrades, backups, TLS, and troubleshooting are in [Self-hosting](docs/self-hosting.md). The
[clean-host install record](docs/evidence/clean-install-2026-09-29.md) shows a dated, sanitized run of this path —
exact commit, tool versions, elapsed time, and where provider availability blocked the first real task.

## What Orbit provides

| Need | Orbit's answer |
| --- | --- |
| Work that outlives a chat | Durable projects, task lists, dependencies, comments, resumable sessions, and searchable history |
| Parallel work | Optional per-session git worktrees, diff review, and an explicit human merge decision |
| Private infrastructure | Runners that connect outward, beside the repositories, CLIs, credentials, VPNs, and internal networks you choose to expose |
| Human control | Permission modes, live approval cards, status, usage, and the ability to interrupt or redirect a run |
| Several runtimes | Claude Code, Codex, Kimi Code, Antigravity CLI, OpenCode, DeepSeek Harness, Cursor CLI, Grok Build, and Pi, plus configured compatible providers |
| Several screens | Responsive web UI plus native macOS, iPhone/iPad, and Android clients ([orbitd.io/download](https://orbitd.io/download)) |

Orbit coordinates and supervises agents; it does not guarantee that an agent finishes correctly without review,
approval, or a human merge decision.

## Architecture and security

The diagram is under [How Orbit works](#how-orbit-works).

- **Control plane:** NestJS, Prisma, and PostgreSQL own users, workspaces, sessions, projects, tasks, approvals,
  runners, attachments, and usage.
- **Runner:** a small static Go CLI registers a machine, claims work, drives the selected local runtime, and
  reports heartbeats, transcripts, approvals, and outcomes.
- **Harness:** the coding agent a runner starts for each session (Claude Code, Codex, OpenCode, Kimi and others).
  It calls its model from the runner, directly or, on some account pools, through the server's model gateway, and
  reaches Orbit's tools (tasks, wiki, Drive, approvals) through `orbit mcp`, which the runner gives it over stdio.
- **Orbit Cloud:** optional [managed runners](docs/self-hosting.md#managed-runners), off by default: a container
  per account (Docker on the server's host, or Kubernetes) that sleeps when idle and reaches the server like any
  other runner.
- **Clients and gateway:** Vite/React web, shared SwiftUI clients for macOS and iPhone/iPad, and an Android client;
  nginx serves the web, `/api` and the runner link from one origin in the Compose deployment.

Runners connect outward; the control plane needs no inbound access to a runner. That is a network topology, not a
sandbox: agent processes inherit the runner OS account's permissions. Use least-privilege accounts, unique
secrets, HTTPS before network exposure, off-host backups, and a tested restore. Read
[Architecture](docs/architecture.md), [Security](SECURITY.md), [Self-hosting hardening](docs/self-hosting.md), and
[HUMAN_ONLY authority](docs/human-only-authority.md) before attaching sensitive infrastructure.

## FAQ

<details>
<summary><strong>Is Orbit hosted for me?</strong></summary>

You can choose either:

- **Hosted (`orbitd.io`):** sign up at [orbitd.io](https://orbitd.io) — registration is open to anyone. It includes
  **Orbit Cloud** hosted runners so you can start immediately, and you can also register your own machines against
  it. The native macOS, iPhone/iPad, and Android apps connect to `orbitd.io` by default. `orbitd.io` is pre-1.0
  and best effort, with no SLA.
- **Self-hosted:** run the control plane and PostgreSQL yourself (see [Quick Start](#quick-start)) and decide
  where they are reachable. The included Compose gateway is HTTP-only and a starting point; put TLS and access
  controls in front of it before exposing it to a network.

</details>

<details>
<summary><strong>Do my model or engine credentials leave the runner?</strong></summary>

The supported coding-agent CLIs use the runner's local configuration and credentials. The control plane stores the
metadata and transcripts needed for coordination; provider behavior and billing remain the provider's
responsibility. A self-hosted Codex pool is a separate control-plane feature documented in
[Self-hosting](docs/self-hosting.md).

</details>

<details>
<summary><strong>Is a worktree a security sandbox?</strong></summary>

No. It reduces checkout collisions between concurrent sessions. Processes still run as the runner OS account and
can reach whatever that account can. Use a separate least-privilege host or account when the trust boundary
requires it.

</details>

<details>
<summary><strong>What happens if the runner or browser goes away?</strong></summary>

The task graph and session history live in the control plane. A runner that stops sending heartbeats is treated as
offline, and other eligible runners can continue queued work. Resume behavior, model features, and usage data vary
by engine and provider, so verify the behavior you need before relying on it.

</details>

<details>
<summary><strong>Which agent runtimes are supported?</strong></summary>

Claude Code, Codex, Kimi Code, Antigravity CLI, OpenCode, DeepSeek Harness, Cursor CLI, Grok Build, and Pi. The
runtime must be installed and authenticated on the runner; `orbit doctor` is the first diagnostic. Feature parity
across engines is not promised.

</details>

<details>
<summary><strong>Can I run the server without Docker?</strong></summary>

For development, yes — see [Develop locally](#develop-locally). The documented operator path is Docker Compose
because it keeps the gateway, API, PostgreSQL, and backup sidecar together.

</details>

## Project status and releases

Orbit is a **pre-1.0 open-source project under active development**. Pin deployments to a tagged release and
review upgrade notes before changing versions. The latest published release receives best-effort security fixes;
`main` is a development branch and older releases are not supported.

Core functionality is in place: distributed runners, interactive sessions, project coordination, task graphs,
approvals, worktree isolation, multi-runtime support, web and native clients, runner recovery, backups, and usage
reporting. Recurring schedules and inbound task sources (ticket/chat ingestion) are designed for but not yet built.

- **One version:** the root `package.json` version is the version of record, and a release tag is that version
  with a `v` prefix. The GitHub Release, macOS DMG, TestFlight build, Android APK, runner binaries, and update feeds
  all derive from it ([Release process](docs/release-process.md); check a tag with
  `node scripts/release-identity.mjs check-tag <tag>`). Tags published before this rule do not share the package
  version; treat them as history, not as a pattern.
- **Verifiable artifacts:** every release publishes `SHA256SUMS`, a CycloneDX SBOM, an in-toto/SLSA provenance
  statement, and a GitHub artifact attestation — see [Verifiable release supply chain](docs/supply-chain.md).
- **What changed:** the [curated changelog](CHANGELOG.md) and each tag's notes on the
  [Releases page](https://github.com/jianghailong-xy/orbit/releases).
- **Where it's going:** the [public roadmap](ROADMAP.md) (adoption gates, not dates) and the
  [maturity roadmap](docs/project-maturity.md) list the evidence required before calling a release
  production-ready.

## Develop locally

Contributors need Node.js 26+, Docker or PostgreSQL 16, and Go 1.27+ when changing the runner:

```bash
npm install
cp .env.example .env
npm run db:up
npm run prisma:generate
npm run prisma:migrate -w @orbit/apiserver
npm run dev:apiserver
```

In another terminal, run `npm run dev:web`. The API is on <http://localhost:3000> and Vite on
<http://localhost:5173>. The [development guide](docs/development.md) covers tests, repository layout, and the
native clients.

## Community and support

- **Questions:** start with the [documentation index](docs/README.md) and the [support guide](SUPPORT.md), then
  [GitHub Discussions](https://github.com/jianghailong-xy/orbit/discussions). Give feedback on a release you
  upgraded to in the [release feedback discussion](https://github.com/jianghailong-xy/orbit/discussions/159).
- **Bugs and proposals:** use the [GitHub issue forms](https://github.com/jianghailong-xy/orbit/issues).
- **Security vulnerabilities:** follow [SECURITY.md](SECURITY.md); never in a public issue.
- **Contributing:** read [CONTRIBUTING.md](CONTRIBUTING.md), the [Code of Conduct](CODE_OF_CONDUCT.md), and
  [GOVERNANCE.md](GOVERNANCE.md), then pick a
  [good first issue](https://github.com/jianghailong-xy/orbit/issues?q=is%3Aissue+is%3Aopen+label%3A%22good+first+issue%22).
  The [community guide](COMMUNITY.md) has more.
- **Further reading:** [durable agent work](docs/article-durable-agent-work.md) and
  [a private multi-runtime control plane](docs/article-private-multi-runtime-control-plane.md).

Support is community-maintained and best effort — not an emergency channel, SLA, or enterprise support contract.
Sanitize logs and never post tokens, cookies, API keys, private hostnames, repository contents, or runner
configuration.

## License

[MIT](LICENSE).
