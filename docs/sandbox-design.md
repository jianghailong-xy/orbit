# Orbit Cloud sandboxes: design (v1)

**Status:** **decided** (owner, 2026-12-01): S1 = A; S2–S7 as recommended; S8; after review, S9–S13; then S14 and S15.
Nothing built. No board yet. Reviewed 2026-12-01 by Claude Fable 5.2 against the code at `bf86ae839c`; its 15
findings are folded in below. S14 (storage on Ceph RBD) came after the review, and it moved v1 from the Docker backend
to Kubernetes.

An agent in any session of an account, on its Orbit Cloud runner or on a machine the account registered itself, asks
for a **sandbox**: a container on Orbit Cloud's cluster, of an image it chooses, where it is root. It opens a shell there with `orbit sandbox exec`, copies its checkout in, starts the
services its tests need and runs them, and cites the result as it cites any `bg_run` job. When it is done, the
sandbox stops. Its filesystem stays on its own Ceph RBD volume for 30 days, and any session of the account can wake
it by its id, with the same files, packages and data. The owner sees the account's sandboxes on the session, can stop
them, and can delete them.

The problem it solves: on a self-hosted runner with Docker, an agent verifies its work with the machine's own Docker
(a real Postgres, another distribution, `apt install`). On Orbit Cloud it cannot: the managed runner is locked down on
purpose, and so "run the integration tests" ends at "I could not start the database". A registered machine may lack
Docker, run another OS, or be one the owner does not want an agent to install things on; the same sandbox serves it.

## Owner decisions (2026-12-01)

| # | Question | Decision |
| --- | --- | --- |
| S1 | How much power inside a sandbox | **A**: root inside a container run under **gVisor** (`runsc`). No nested Docker in v1. A microVM with nested Docker is v2. A privileged container is ruled out. |
| S2 | Lifetime | Started by a session. **Stops** with that session, at its TTL (default 2 h, extendable to 8 h per run), or when idle (S12). A running sandbox keeps the runner awake. What happens to its storage is S13. |
| S3 | Getting code in | `seed: checkout` at create, and `orbit sandbox cp` both ways. No shared mount. |
| S4 | Quota and approval | No card inside the account's quota (2 running sandboxes; per-sandbox ceilings; within the sandboxes' share, §5). Refused in Plan and Don't Ask. Over quota is a refusal, not a queue. |
| S5 | Images | Any public image up to a size ceiling, resolved and recorded by digest, plus a default `orbit-sandbox` image with common toolchains and services. |
| S6 | Network | Public internet and DNS only. No private address, not the node, not Ceph, no other sandbox, no runner. |
| S7 | Where | Sandboxes **run** only on Orbit Cloud's cluster, behind their own switch, off by default. Who may **use** them is S15. |
| S8 | CLI | Every command is under `orbit sandbox`; there is no `orbit ssh`. A shell is `orbit sandbox exec`. |
| S9 | Who can use a sandbox | **The account.** A session's calls carry its runner's token, which every session on that runner shares (on the managed runner, every Cloud session of the account), so a per-session boundary cannot be enforced. Any session of the account may exec, copy, wake, extend, stop or delete any of its sandboxes. The session id records who did it and which session a run belongs to. |
| S10 | Commands across a deploy | An **in-sandbox supervisor** runs each command and records its pid, output and exit status. A client that loses its connection reattaches. `bg_kill` kills by pid. |
| S11 | Owner surface in v1 | The session panel's **Sandboxes** row with **Stop** and **Delete**, on web, in v1. The terminal and the other clients come in v1.1. |
| S12 | Idle | A sandbox is idle only when no command runs in it, no client is attached, **and** the session it runs for has no turn and no job. After 15 idle minutes it stops. |
| S13 | Storage and wake | A stopped sandbox keeps its **whole filesystem** for **30 days** after its last stop. If no session wakes it in that time, it is deleted as it lies, without being started. **`sandbox_wake <id>`** starts it again on that filesystem. Processes do not survive a stop. `sandbox_delete` deletes at once. |
| S14 | Where storage lives | **On Ceph RBD.** Each sandbox's filesystem is one Ceph-CSI PVC. So v1 is the **Kubernetes backend** (production on .3). The Docker backend gets no sandboxes for now (§4.6). |
| S15 | Self-registered runners | Sessions on a machine the account registered itself (`orbit` on its own Mac, Linux or Windows machine) use sandboxes exactly as Cloud sessions do: same tools, CLI, `bg_run {sandbox}`, quota and account boundary. The sandbox still runs on Orbit Cloud's cluster. |

## 1. Today

- **The runner cannot start a container.** uid 10001, read-only root, every capability dropped, `no-new-privileges`,
  no Docker socket, no device, no host directory
  ([self-hosting: Isolation and its limits](self-hosting.md#isolation-and-its-limits), `runner-pod.yaml.example`).
  Nothing in that profile changes; this design adds a Pod beside it.
- **Production, on .3** ([deployment record](managed-runner-k3s-xfs-deployment.md)):
  - single-node k3s v1.37;
  - Ceph Tentacle with two HDD OSDs on that same host, pool `kubernetes` at size 2 / min_size 1;
  - Ceph-CSI v3.18.2 with Orbit's XFS reflink patch, mounted with `rbd-nbd`;
  - StorageClass `runner-data-xfs`, with `reclaimPolicy: Retain`;
  - runners in namespace `orbit-cloud`, under the admission webhook `orbit-cloud-runner-pods`, with 10 TiB usable and
    1 TiB headroom budgeted for runner volumes.
- **What exists to build on:**
  - The Kubernetes backend (`kubernetes-backend.ts`) makes PVCs and Pods in one namespace and checks
    VolumeAttachments before a volume is used again. Its client allows "no exec" (`kube-client.ts:1-8`).
  - Capacity and admission (`managed-runner-capacity.ts`, `managed-runner-admission.ts`) reserve CPU, memory and
    disk per runner mapping, per cluster key and namespace, with conditional UPDATEs (`:157-175`).
  - The sleep rule asks what work a runner holds before it sleeps (`ManagedRunnerWork`, `managed-runner-work.ts`).
  - The browser's switch (`managed-runner-browser-gate.ts`) and its WebSocket viewer (`browser-viewer.ts`) are the
    pattern for a Cloud-only feature with a live owner view.
  - The `bg_run` gate (`src/runner-go/background_gate.go:79-99`) refuses jobs in Plan and Don't Ask, shows a card in
    Default and Accept Edits, and starts them in Auto and Bypass.
  - Sessions record their permission mode (`Session.permissionMode`).
- **What does not exist:**
  - No gVisor runtime on .3 or in the lab.
  - No NetworkPolicy in this repository for managed-runner Pods. The host firewall (`deploy/managed-runner/firewall/`)
    guards the Docker backend's bridge, not Pods.
  - No way into a container except a runner's link, whose streams go only from the gateway into a runner
    (`StreamOpen`, `contracts/runner-link/v1/runner_link.proto`).
  - The gateway's `/api/` location caps bodies at 30 MB and clears `Connection`, so it passes neither a WebSocket
    nor a large upload (`gateway/nginx.conf:236`, `:265`).
  - The runner's CLI authenticates with the runner's token. The session it names is a header, not a proof
    (`src/runner-go/transport.go:510-514`, `background_job.go:461-470`).

## 2. Shape

```
agent on any runner of the account (managed, or registered by the account)
  ├─ sandbox_create / _wake / _stop / _delete / _extend / _list  ── MCP ──▶ apiserver
  │                                                                          │ admission (sandbox share, quota)
  │                                                                          ▼
  │                       Kubernetes, namespace orbit-cloud-sandboxes ──▶ PVC (Ceph RBD) + Pod (gVisor, supervisor)
  ├─ orbit sandbox exec <id> [-- cmd] ── WebSocket, gateway ──▶ apiserver ──▶ pods/exec ──▶ supervisor
  ├─ orbit sandbox cp …               ── the same WebSocket ──▶ apiserver ──▶ pods/exec (tar) ──▶ supervisor
  └─ bg_run {sandbox: <id>, …}        = a runner job whose process is `orbit sandbox exec <id> -- …`

owner (web) ── session panel: Sandboxes ── Stop · Delete   (terminal: v1.1)
```

**Exec goes through Kubernetes, not through a link.** The apiserver opens `pods/exec` and relays its bytes. A daemon
in the sandbox that dials Orbit was rejected:

- with `pods/exec`, a sandbox needs no route to Orbit, so its egress is narrower than a runner's (S6);
- no Orbit credential ever sits in a container where unknown code runs as root;
- the link gains no new kind of peer.

The cost: exec bytes pass through the Kubernetes API server. At 2 running sandboxes per account that is small.

**Every command runs under the supervisor (S10).** `orbit-sandbox-init` is a small static binary and the sandbox's
PID 1. An exec never runs the agent's command directly. It runs `/.orbit/init ctl run|attach|kill|status|tar|df`,
which asks PID 1 over a unix socket to act. So:
- a command outlives the connection that started it;
- its output is in a file a later attach replays from an offset;
- its exit status can be read after a deploy;
- a kill is a kill of its process group.

**The filesystem is the PVC, not the container.** Kubernetes cannot stop a container and keep its writable layer. So
the image is unpacked onto the sandbox's PVC once, and every run mounts that PVC over the image's directories (§4.2).
A stop deletes the Pod; the PVC, and with it everything the agent installed or wrote, stays.

## 3. The switch

| Variable | Read as | Effect |
| --- | --- | --- |
| `ORBIT_MANAGED_RUNNERS_ENABLED` | existing gate (`managed-runner-gate.ts`) | no managed runners, no sandboxes |
| `ORBIT_MANAGED_RUNNER_SANDBOX_ENABLED` | new, the browser switch's strict table: absent, empty or `false` = off; `true` = on; anything else = off and one warning in the apiserver's log | on only if the first is also on, **and** the managed-runner profile's backend is Kubernetes |

- **Read once, like the browser gate.** Neither the install nor an upgrade writes it. With the switch off, or under
  the Docker backend, no session is offered the sandbox tools and every sandbox route answers 404. Under the Docker
  backend with the switch on, the apiserver logs one warning that sandboxes need the Kubernetes backend (S14).
- **The sweep (§6) runs whenever managed runners are on,** switch on or off. With the switch off it stops every
  running sandbox (`SWITCHED_OFF`), refuses wakes, and keeps purging stopped ones on their 30-day clock.
- **Runtime readiness** is a live fact, checked every minute. It needs:
  - the profile's `RuntimeClass` to exist;
  - the sandbox StorageClass to exist;
  - the sandbox namespace's NetworkPolicy to be in place.

  While any is missing, `sandbox_create` and `sandbox_wake` are refused with `SANDBOX_RUNTIME_MISSING`,
  `SANDBOX_STORAGE_MISSING` or `SANDBOX_NETWORK_POLICY_MISSING`. The switch itself is unchanged.

## 4. The sandbox

### 4.1 Namespace, identity and admission

- **Namespace `orbit-cloud-sandboxes`,** separate from the runners' `orbit-cloud`.
- **Its own ServiceAccount and Role** for the manager. The Role allows, in that namespace only:
  - Pods: get, list, watch, create, delete;
  - PVCs: get, list, create, delete;
  - `pods/exec`: the verb a WebSocket exec needs on this Kubernetes version (Q7).

  The runners' Role is unchanged and has no exec, so the apiserver can never exec into a runner Pod.
- **The admission webhook** (the existing `/api/managed-runner/admission`) gains a configuration for the sandbox
  namespace. It refuses a Pod there that:
  - lacks the gVisor runtime class;
  - has a host path or a host namespace;
  - adds capabilities or is privileged;
  - mounts a claim not labelled with the same sandbox id.

  It also refuses `pods/exec` CONNECT anywhere but this namespace for the manager's identity.

### 4.2 Storage on Ceph RBD (S14)

- **One PVC per sandbox,** `sandbox-<id>`, of `diskGiB` (default 10, ceiling 20). Its StorageClass, `sandbox-data-xfs`,
  is the runners' class but for two settings:
  - same pool, Ceph-CSI build, XFS, `rbd-nbd` mounter and mount options;
  - `reclaimPolicy: Delete`, so the purge removes the RBD image with the claim;
  - `reflink` is not needed.
- **The size is a hard limit.** A full sandbox gets "No space left on device", as a full disk does. It is not
  stopped. `ctl df` reports the usage that `sandbox_list` and the panel show.
- **What it holds:**

  | Path on the PVC | Mounted at | Holds |
  | --- | --- | --- |
  | `root/<dir>` for each top-level directory of the image, except `proc`, `sys`, `dev`, `run`, `tmp` | `/<dir>` (`subPath`) | the image's files, then everything the agent installs or changes there |
  | `tmp` | `/tmp` | kept across a stop, like the rest |
  | `work` | `/work` | the seeded checkout |
  | `orbit` | `/.orbit/state` | the image manifest, the supervisor's command records and output |

- **Not kept:** a new top-level directory the agent makes (`/newdir`) lives in the run Pod's own small root and is lost
  at a stop. The guidance says to keep work under `/work` or an existing directory.
- **Durability is the runners' durability.** On .3, Ceph keeps two copies on two disks of the one host. A disk can fail
  without loss; the host cannot. A sandbox's storage is no safer than a runner's, and nothing backs it up.
- **On a stop,** the Pod is deleted and the PVC kept. Before a wake creates the next Pod, the manager waits until the
  volume's previous VolumeAttachment is gone, as it does for a runner's volume.

### 4.3 Pods

**First start: the unpack Pod.** A run of the requested image that copies the image onto the PVC and exits:
- runtime class gVisor, `restartPolicy: Never`;
- an init container from `orbit-sandbox-base` copies `orbit-sandbox-init` into an `emptyDir`;
- the main container is the requested image, by digest, with its command replaced by
  `/orbit-bin/init unpack --to /target`. The PVC is mounted at `/target`;
- it copies every top-level directory except `proc`, `sys`, `dev`, `run` and `tmp`, keeping owners, modes, links and
  extended attributes;
- it writes the manifest (the directory list, and the image's environment and working directory as the container saw
  them) to `/target/orbit/manifest.json`, and also as its termination message, where the manager reads it into the
  row.

A static copier runs in any image, with or without a shell or `tar`. An image that does not fit in `diskGiB` fails here
with `IMAGE_TOO_LARGE`.

**Every run: the run Pod.**
- runtime class gVisor, `restartPolicy: Never`;
- `automountServiceAccountToken: false`;
- image `orbit-sandbox-base`: `scratch` plus `orbit-sandbox-init` at `/.orbit/init`, shipped with each release and
  never pulled from a user's registry;
- user 0, the runtime's default capabilities, `allowPrivilegeEscalation: false`;
- the PVC's `subPath` mounts from the stored manifest (§4.2). The base image is tiny, so each mount puts the image's
  directories back over it;
- the supervisor applies the manifest's environment to every command;
- requests and limits from the profile: CPU, memory, and ephemeral storage for the small root.

The run Pod never needs the requested image again, so a wake works even if the image left its registry.

### 4.4 Network

- **A NetworkPolicy in `orbit-cloud-sandboxes`,** for every Pod there:
  - no ingress;
  - egress only to the cluster DNS service and to `0.0.0.0/0` except private (10/8, 172.16/12, 192.168/16), shared
    (100.64/10), link-local (169.254/16), loopback and reserved ranges;
  - no IPv6.

  That refuses the node (10.66.0.3), the Ceph monitors and OSDs, the Kubernetes API, every runner Pod and every other
  sandbox.
- **k3s's embedded network policy controller** (kube-router) enforces it. The spike proves that on .3's configuration
  before anything else (§12).
- **A deployment's public hostname** is a public address, so a sandbox can reach it as anyone on the internet can. It
  still holds no credential to use there (§11).

### 4.5 Images

- **Any public image** by reference (`postgres:17`, `ubuntu:24.04`, `ghcr.io/org/img:tag`). The manager resolves it to
  a digest from the registry before the unpack Pod. The digest is what runs and what the receipt and the panel show.
- **Ceilings:**
  - at most 4 GiB of compressed layers, read from the registry's manifest before any pull;
  - a 5-minute pull, measured on the unpack Pod;
  - and the PVC itself (`IMAGE_TOO_LARGE`, §4.3).

  Private registries are not in v1.
- **The default image, `orbit-sandbox`,** is built from `deploy/managed-runner/sandbox-image/Dockerfile` and shipped
  with each release. It holds:
  - Debian stable, `build-essential`, git, curl, `ca-certificates`;
  - Python 3, Node LTS, Go;
  - the PostgreSQL and Redis servers, so the usual test services run without nested Docker.
- **Node image cache:** a requested image is needed only by its unpack Pod. The kubelet's image garbage collection
  removes it in time. The operator sets the kubelet's image GC thresholds so that user images cannot fill the node's
  disk (§12).

### 4.6 The Docker backend

It gets no sandboxes for now (S14). A Docker deployment has no Ceph, and S13's 30-day storage would sit on one unreplicated
local disk. If Docker deployments want sandboxes later, the review's Docker findings are where to start:
- a separate sandbox channel process, so the runner channel keeps its "no Docker parameters through" invariant;
- the firewall's move to a list of bridges;
- named volumes for image `VOLUME`s;
- refusing `orbit.*` image labels.

## 5. Resources and admission

- **The sandboxes' share.** The profile gains a sandbox budget, carved out of what the runners use:
  - the CPU and memory requests all running sandboxes may hold together;
  - the Ceph bytes all kept sandboxes (running and stopped) may hold together. On .3 this comes out of the 10 TiB
    usable, and the runners' budget shrinks by the same amount, so a sandbox can never take room a sleeping runner
    needs to wake.

  The numbers are Q8. The namespace's ResourceQuota (CPU, memory, storage requests, PVC count) repeats them as
  Kubernetes' own lock.
- **Its own reservation.** Each `ManagedSandbox` carries its reservation, with the pool's conditional-UPDATE pattern:
  - CPU and memory are reserved on create and on wake, and released in the transaction that marks it stopped;
  - Ceph bytes (`diskGiB`) are reserved on create and released in the transaction that purges it.
- **The node.** Each running sandbox adds a gVisor sandbox process and an `rbd-nbd` daemon on the node. Their memory
  counts against the node, beside Ceph's own. The spike measures both (§12), and the profile's per-sandbox memory
  request includes them.
- **Per account:**
  - at most **2 running** and **5 kept** (running plus stopped);
  - a create or wake beyond 2 running is refused, and the refusal lists the running ones;
  - a create beyond 5 kept is refused, and the refusal lists the stopped ones with their purge dates;
  - creates, wakes, stops and deletes of one account are serialized under a per-account transaction advisory lock, so
    concurrent calls never pass either cap.
- **Refused, not queued.** A sandbox that does not fit is refused at once with the reason. No runner or other sandbox
  is stopped to make room.
- **No runner needed.** A sandbox runs on the cluster whatever runner the calling session is on (S15). It needs no
  managed runner awake, and a self-registered machine going offline does not touch it beyond S12's idle rule.

## 6. Lifetime

```
create: RESOLVING → PROVISIONING (PVC) → UNPACKING → STARTING → SEEDING? → RUNNING ⇄ STOPPING → STOPPED
wake:                                                STOPPED → WAKING → RUNNING
STOPPED ─(30 days, or delete)─▶ PURGED
any state before RUNNING may go to FAILED; a FAILED sandbox's PVC, if any, is kept as for STOPPED
```

A sandbox runs **for** a session: the one that created it, or the last one that woke it.

| Stops when | Stop reason |
| --- | --- |
| A session calls `sandbox_stop` | `AGENT` |
| The owner presses Stop, or an administrator stops it | `OWNER` / `ADMIN` |
| The session it runs for ends or is deleted | `SESSION_ENDED` |
| Its TTL runs out: `ttlMinutes`, default 120, counted from this run's start; `sandbox_extend` adds time up to 8 h per run | `TTL` |
| Idle for 15 minutes (S12) | `IDLE` |
| The account is disabled | `ACCOUNT_DISABLED` |
| The switch is turned off | `SWITCHED_OFF` |
| Its Pod is gone or failed under it (a node restart among the causes) | `LOST` |

| Purged when | Purge reason |
| --- | --- |
| 30 days after its last stop, unless woken before. The PVC is deleted without any Pod being started | `EXPIRED` |
| A session calls `sandbox_delete`, or the owner presses Delete | `AGENT` / `OWNER` |
| The account is deleted | `ACCOUNT_DELETED` |

- **A stop keeps everything on the PVC (S13):** the image's directories as the agent left them, `/tmp`, `/work`, and
  the supervisor's records. Processes end. A wake starts a new run Pod, and the agent starts its services again.
- **A wake** (`sandbox_wake <id>`) reserves CPU and memory again, waits for the volume's old attachment to go, starts
  a run Pod on the same PVC, and starts a fresh TTL. It runs for the waking session, which may be any session of the
  account (S9). A wake past the purge is refused with "This sandbox was deleted on <date>."
- **Ending a session never deletes storage.** Its sandboxes only stop.
- **Idle (S12):**
  - a sandbox is active while the supervisor runs any command or a client is attached;
  - a daemon that detached itself, such as Postgres started with `pg_ctl`, does not count;
  - its session also counts while it has a turn running or a job;
  - a runner that failed, waits for room or went offline (a laptop closed) has no turns, so its sandboxes stop after
    15 minutes rather than holding the pool for 8 hours.
- **Notices.** Five minutes before a TTL or idle stop, the session is told, in the way a `bg_run` job reports. A
  sandbox that becomes `RUNNING` or `FAILED` after `sandbox_create` or `sandbox_wake` wakes its session with the
  result.
- **A managed runner stays awake while a sandbox runs for one of its sessions.** `SANDBOX` is a new
  `ManagedRunnerWork` reason for the sleep decision only, not `WAKING_WORK` (`managed-runner-work.ts:124`). A stopped
  sandbox holds nothing awake, and a sandbox running for a session on a self-registered machine holds no managed
  runner awake.
- **A runner restart** leaves the sandbox running; it is a separate Pod. A `bg_run` job in it lives or dies with the
  runner as every job does: jobs are handed across a runner self-update (`background_job_handoff.go`).
  If the job's client dies, §8's reattach window applies.
- **A node restart** ends every run Pod (`LOST`). Every PVC stays; the sandboxes can be woken.
- **The sweep,** every minute while managed runners are on:
  - it writes the row before it makes the PVC or a Pod, and compares the namespace's PVCs and Pods with the table;
  - it deletes a PVC or Pod that no row knows after a 10-minute grace;
  - it marks `LOST` a running row whose Pod is gone;
  - it enforces idle, TTL and purge, and stops everything when the switch is off.

## 7. What the agent gets

### 7.1 Tools

| Tool | Input | Returns |
| --- | --- | --- |
| `sandbox_create` | `image?` (default `orbit-sandbox`), `cpu?`, `memoryGiB?`, `diskGiB?`, `ttlMinutes?`, `seed?` (`checkout` or `none`, default `none`) | a receipt at once, state `RESOLVING`, with id and link; the session is woken when it is `RUNNING` (with the digest) or `FAILED` |
| `sandbox_wake` | `id`, `ttlMinutes?` | a receipt at once, state `WAKING`; woken as for create |
| `sandbox_list` | none | the account's sandboxes, running and stopped, this session's first, with state, disk used, purge date and the session each runs for |
| `sandbox_extend` | `id`, `minutes` | the new stop time, or a refusal past 8 h for this run |
| `sandbox_stop` | `id` | a receipt; storage kept until the purge date it names |
| `sandbox_delete` | `id` | a receipt; stops it if running, then deletes its storage |

- **Where they are offered:** to every session of the account while the switch is on, on its managed runner and on
  any machine it registered (S15), once that runner runs a release that has them. An older runner simply lacks them.
  Against a deployment whose switch is off, a current runner refuses with "This Orbit server has no sandboxes."
- **Gate:** `sandbox_create` and `sandbox_wake` are refused in Plan and Don't Ask, with what to do instead. The
  **apiserver** enforces this from the calling session's recorded `permissionMode`, so `orbit sandbox create` and a
  direct call meet the same rule; the tool's refusal is only the friendly front. They need no card in any other mode
  (S4): making or waking a sandbox runs nothing. What runs in it is gated where it runs: `orbit sandbox exec` under
  the engine's shell permission rules, and `bg_run {sandbox}` under its gate (§7.3).
- **Who can use a sandbox:** any session of the account (S9). Another account gets 404 on every route.
- **`seed: checkout`** is done by the runner once the sandbox is running, as the `SEEDING` step. From a registered machine the bundle
  and tar go over that machine's own connection. It may fail on its own with `SEED_FAILED`, with the sandbox kept running for a retry by `cp`. It writes into `/work`:
  - a `git bundle` of the worktree's `HEAD`, cloned there, because a worktree's `.git` is a pointer file that would
    dangle;
  - then a tar of tracked changes and untracked files that are not ignored, and the deletions;
  - at most 2 GiB.

  The tool's description warns that whatever the checkout holds (a `.env` included) goes into the sandbox and stays
  there up to 30 days after it stops. It also warns that a wake does not reseed: `/work` is as the sandbox left it, so
  copy newer changes in with `cp`.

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
  byte and entry caps while it reads the stream, not after. On Windows it also refuses drive letters, `\`, reserved
  names (`CON`, `NUL`…) and names that differ only in case; on macOS, names that differ only in case.

### 7.3 `bg_run` in a sandbox

`bg_run` gains `sandbox: <id>`. The job is an ordinary runner job whose process is `orbit sandbox exec <id> -- …`:

- **No shell re-parse.** The runner builds that argv itself from the agent's command, which runs as `bash -lc
  <command>` inside the sandbox (`sh -c` when the image has no bash). It never goes through a second shell string on
  the runner.
- **Card and rules.** The card shows the inner command, and where it runs is "sandbox `<id>`", not the runner.
  "Always allow" rules are matched on the inner command, scoped to sandboxes. A rule for `orbit sandbox exec` itself
  is never offered, because it would allow everything.
- **Environment.** No runner environment variable is forwarded. The working directory is `/work`.
- **Unchanged:** the output file, the exit status, `bg_output`, wakes and the TOOL_CALL citation.
- **`bg_kill`** sends the CLI SIGTERM, and it calls `ctl kill` before it exits. A connection lost mid-job is §8's
  reattach.

This is the verification path: the test run an agent cites happened in the sandbox and is recorded as every job is.

### 7.4 Guidance

A `guide` topic, `sandbox`, and one line in the agent instructions, for every session while the switch is on:

> When a check needs root, another OS, or a service such as Postgres, create a sandbox and run the check there with
> `bg_run {sandbox}`. Keep your work under `/work`. Stop it when you are done; it is kept for 30 days and
> `sandbox_wake` brings it back as it was, but you must start its services again. On your own machine, its Docker is usually faster when it has one.

## 8. The exec and archive paths

**Exec:** `GET /api/sandboxes/:id/exec` is a WebSocket. Its query holds the command (absent: a login shell), `tty`,
the starting size and, to reattach, a command id and an output offset.
- **Frames are Orbit's own.** The first byte says which: stdin, stdout, stderr, or a JSON control message (resize,
  started with its command id, exit with its code, error). The apiserver translates to and from `pods/exec`.
- **A command outlives its connection.** The supervisor keeps the command running and its output in
  `/.orbit/state/exec/<id>/`, at most 256 MiB, deleted 24 hours after exit.
  - The CLI reattaches with the command id and the last offset it wrote. It retries for up to 10 minutes, which
    covers an apiserver handover in a deploy.
  - If no client reattaches within 10 minutes, the supervisor kills the command.
  - A CLI that cannot reattach exits **255** and prints "connection to the sandbox lost; the command's state is
    unknown", so `bg_run` shows a lost transport, not a test failure.
- **Shared state.** Open execs, their attached clients and `lastExecAt` are rows (`ManagedSandboxExec`) with a
  heartbeat, so every apiserver sees the same counts. At most 8 execs are attached per sandbox.

**Copies** use the same WebSocket: `orbit sandbox cp` and the seed run `/.orbit/init ctl tar-in <path>` or `tar-out
<path>` and stream the tar as stdin or stdout, at most 2 GiB. There is no archive route. A request body would meet
every proxy's body limit between a registered machine and Orbit (Q5); a WebSocket stream does not.

**Gateway:** `gateway/nginx.conf`, `gateway/several-apiservers/server/routes.conf` and the production ingress each
gain one location, `/api/sandboxes/*/exec`: upgrade passed through, long read and send timeouts, with the apiserver
pinging every 30 s so a quiet test is not cut at `proxy_read_timeout`. Whether a CDN or proxy on production's public
path limits WebSocket duration or idle time is Q5.

**Auth on these routes:**
- the calling runner's credential, as every runner call carries it (`transport.go:510-514`; a managed runner adds
  its managed-instance headers), naming a session of the same account on that runner;
- or the owner's web login, as the browser viewer takes it (`?access_token=` on the upgrade).

Personal access tokens and terminal credentials are refused, as the viewer refuses them. Another account, and a
purged sandbox, get 404.

**Records:** no byte of an exec is logged or stored outside the sandbox. Each command's start and end is recorded:
which session, which sandbox, when, exit code. The command line is not recorded, since it may hold a secret.

## 9. Owner surfaces

- **The session panel** has a **Sandboxes** row per sandbox of the account (running first, then stopped). Each shows:
  - its image and digest, its disk used of its size, its state, and the session it runs for;
  - the time left (running) or the purge date (stopped);
  - **Stop** (running);
  - **Delete**, with a confirmation that names what is deleted.

  Purged sandboxes stay in the history of the sessions they ran for, with their reasons.
- **v1:** web, the row with Stop and Delete (S11).
- **v1.1:** **Open terminal** (the exec WebSocket with xterm.js) on web; the row, Stop and Delete on iOS, Android and
  macOS; an administrator's list per account with Stop and Delete.
- All copy is English (CLAUDE.md §5).

## 10. Data

`ManagedSandbox`:

- `id`, the public id;
- `accountId`, `createdBySessionId`, `runsForSessionId`, `createdByRunnerId` (attribution only), `deploymentId`;
- `imageRef`, `imageDigest`, `manifest` (the unpack Pod's directory list, environment and working directory);
- `pvcName`, `podName`;
- `cpu`, `memoryMiB`, `diskGiB`, and the reservation it holds: `reservedCpu`, `reservedMemoryMiB`,
  `reservedDiskGiB`;
- `state`, `stopReason`, `purgeReason`, `failure` (in English, as Kubernetes or the supervisor reported it);
- `diskUsedBytes`, `diskMeasuredAt`;
- `createdAt`, `runStartedAt`, `stopsAt`, `stoppedAt`, `purgeAt`, `purgedAt`.

`ManagedSandboxExec`: `id`, `sandboxId`, `sessionId`, `tty`, `state` (`RUNNING`, `EXITED`, `KILLED`, `LOST`),
`attachedCount`, `heartbeatAt`, `exitCode`, `startedAt`, `endedAt`.

The per-account caps are enforced under a transaction advisory lock on the account (§5). PostgreSQL has no count
constraint. Purged rows are kept 30 days, then deleted.

## 11. Security

- **The boundary is gVisor.** Root in a sandbox talks to gVisor's own kernel, not the host's. What remains is a flaw
  in gVisor itself, far smaller than the host kernel's surface but not zero. That is why S1 rules out a privileged
  Pod, and why nested Docker waits for a microVM (v2).
- **The node runs Ceph.** On .3, a sandbox shares its host with the Ceph daemons that hold every account's data. That
  makes gVisor and the NetworkPolicy (§4.4) the two locks between a hostile image and all of it. Both are proven
  first in the spike, and neither may be turned off for a sandbox.
- **The account is the boundary between people (S9).** Any session of an account can use any of its sandboxes. No
  session of another account can.
- **No Orbit credential enters a sandbox,** and no private route leaves one (§4.4). A sandbox that is broken into holds
  only what the agent put in it, kept up to 30 days after it stops (S13).
- **What comes back is untrusted.** A command's output enters the agent's context, and a copied-out tar lands on the
  runner. The extraction rules (§7.2) apply, and the guidance tells the agent to treat sandbox output as it treats
  any web page.
- **The manager's new power is limited to one namespace.** It can exec only in `orbit-cloud-sandboxes`, and the
  webhook refuses exec elsewhere (§4.1).
- **Load** is bounded by the ceilings, §5's share and caps, and the namespace quota. **Egress abuse** (scanning,
  mining, spam) leaves from the node's public address, as a runner's can today. The operator's existing policy for
  runners applies.
- **Untrusted images** run only inside gVisor: once to unpack, never again. The digest is recorded, so what ran is
  known afterwards.

## 12. Phases and acceptance

**Spike, in the k3s lab with Ceph-CSI, before v1 is built.**
- Install `runsc` and its containerd shim under k3s, with a `gvisor` RuntimeClass.
- Prove the NetworkPolicy of §4.4 is enforced under k3s's kube-router with a gVisor Pod: the node, a Ceph monitor's
  address, the Kubernetes API, a runner Pod and a private address are refused, while DNS and a public address work.
- Unpack `orbit-sandbox`, `postgres:17`, `ubuntu:24.04` and `alpine` onto an XFS PVC on `rbd-nbd`, and run them by
  `subPath`. This includes Debian's `/bin → usr/bin` links, which the kubelet must accept as `subPath`s.
- Run the repo's own suites in the default image: apiserver pg specs against Postgres in the same sandbox, `go test`
  for runner-go, web vitest. Compare their time with the same suites on a runner, since file I/O under gVisor goes
  through its gofer to `rbd-nbd`.
- Measure the memory of the gVisor sandbox process and of `rbd-nbd` per running sandbox.
- Stop, wake, and check that the files and Postgres data are there.

**v1 (Kubernetes backend, lab then .3):** §3–§8, §10, and §9's v1 row. Before .3: Q2 settled, the kubelet's image GC
thresholds set, and Q8's numbers in the profile. Accepted when:

1. A Cloud session creates a sandbox with the default image and `seed: checkout`. It starts Postgres, runs the
   apiserver's pg specs with `bg_run {sandbox}`, and the job is cited as a TOOL_CALL. A session on a registered
   machine on another network (a Mac, and a Windows machine) does the same, including `cp` of 1 GiB both ways.
2. `orbit sandbox exec <id> -- false` exits 1, and `orbit sandbox exec <id>` gives an interactive shell.
3. **Wake:** after a stop, `sandbox_wake` from a **different** session of the account finds the same `/work`, the
   packages installed with `apt`, and the Postgres data. That holds for a `postgres:17` sandbox and for the default
   image, and also after a node restart. A wake after the purge is refused.
4. **Purge:** with the clock moved 30 days, the PVC and its RBD image are gone (`rbd ls` on the pool), and no Pod was
   started to do it. `sandbox_delete` does the same at once.
5. Each stop reason in §6's table is produced and recorded, Stop on the web panel among them, and none of them
   deletes storage. A full disk gives ENOSPC and does not stop the sandbox.
6. A third running sandbox, a sixth kept one, and one over a ceiling are refused with §5's reasons. Twenty
   concurrent creates for one account never pass the caps.
7. **A deploy mid-job:** an apiserver handover while a `bg_run {sandbox}` job runs, and the job ends with the test's
   own exit code. With the client killed outright, the command is killed within 10 minutes. `bg_kill` leaves no
   process in the sandbox.
8. **Isolation:**
   - another account gets 404 on every route;
   - the manager cannot exec into a Pod in `orbit-cloud`;
   - the webhook refuses a sandbox Pod without the runtime class, or with a host path or added capability;
   - create and wake are refused while the RuntimeClass, StorageClass or NetworkPolicy is missing;
   - §4.4's egress results hold on .3.
9. A hostile tar on copy-out (`..`, an absolute path, a link pointing out, a device) is refused, on Linux, macOS
   and Windows.
10. Plan-mode create is refused through the tool, through `orbit sandbox create`, and through a direct call.
11. A run Pod deleted by hand marks its sandbox `LOST`. A PVC made by hand in the namespace is deleted after the grace.
12. With the switch off, and under the Docker backend, the tools are refused or absent as §3 and §7.1 say, on a
    managed runner and on a registered machine alike.
13. A managed runner does not sleep under a sandbox running for one of its sessions, and sleeps under a stopped one,
    or under one running for a registered machine's session.

**v1.1:** §9's v1.1 surfaces.

**v2:** microVM sandboxes (Kata or Firecracker) with nested Docker and `docker compose`; `orbit sandbox proxy <id>`
as an SSH `ProxyCommand` for scp, rsync and VS Code Remote; private registries; a sandbox port previewed in the Cloud
browser; a clone of a prepared PVC for the default image, so its first start skips the unpack.

## 13. Open questions

- **Q2.** Whether .3 can run the gVisor containerd shim under its k3s, and what the operator needs to install. Before
  v1 goes to .3.
- **Q3.** Whether the operator wants a narrower egress allowance for sandboxes (for example, package mirrors only).
  S6 says all public addresses until asked otherwise.
- **Q5.** Whether production's public path (which registered machines use) has a CDN or proxy that limits
  WebSocket upgrades, duration or idle time.
- **Q7.** Which RBAC verb a WebSocket `pods/exec` needs on k3s v1.37.
- **Q8.** The sandbox budget on .3: how much of the 10 TiB usable goes to sandboxes, and the CPU and memory requests
  all running sandboxes may hold. The node has 8 CPU and 62 GiB and also runs Ceph. A starting point for the owner and
  operator to correct: 1 TiB of Ceph, 4 CPU and 16 GiB of requests.
- **Q9.** Runner Pods on .3 have no NetworkPolicy in this repository (§1). That is outside this design. If the spike
  finds that their egress is not limited some other way, it is reported as its own task.

Q1, Q4 and Q6 of earlier drafts are closed by S14: storage is the PVC, Kubernetes is the backend, and the Docker
channel topology no longer applies.
