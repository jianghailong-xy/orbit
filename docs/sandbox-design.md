# Orbit Cloud sandboxes: design (v1)

**Status:** **decided** (owner, 2026-12-01): S1 = A; S2–S7 as recommended; S8; after the first review, S9–S13; then
S14 and S15; after the second review, S16–S18; on 2026-12-03, S19–S21 (Settings → Sandboxes); on 2026-12-04, S22 (the
kept limit), S23–S25 (a sandbox's size), S26–S28 (Settings → Sandboxes leads with usage) and S29 (no room is a
queue); on 2026-12-05, S33–S35 (an unschedulable Pod is no room, a stuck Pod says Kubernetes' reason, and the queue
has no limit); on 2026-12-14, S37 (a `CANCELLED` end state for a deliberate stop before the first run, with no separate
cancel tool). **v1 is built**, and switched on on production (.3) since 2026-12-02
([deployment record](managed-runner-k3s-xfs-deployment.md#sandboxes), [operator runbook](sandbox-operations.md)). This
text was compared with the code and manifests on 2026-12-03; where v1 differs from what was decided here, §15 says so.
**S29 is decided and not built:** §16 is its design, and until it is built §5 and §6 describe what runs.
**S33–S35 are decided and not built:** §16.11, §16.12 and the parts of §16 that name them are their design. Until
they are built, a queued request ends at 30 minutes, and an unschedulable Pod fails at its state's deadline.

**Reviews.** Claude Fable 5.2 reviewed this design three times on 2026-12-01:
- the first draft, against the code at `bf86ae839c` (findings F1–F15);
- the Ceph and Kubernetes draft, at `a98caeb7e8` (findings N1–N9);
- the result, at `0f388e0e78`: no blocking problems. Its seven notes are applied, or placed in the spike or the task
  that meets them, and its build plan is §14.

Every finding is folded in below.

An agent in any session of an account, on its Orbit Cloud runner or on a machine the account registered itself, asks
for a **sandbox**: a container on Orbit Cloud's cluster, of an image it chooses, where it is root. It opens a shell
there with `orbit sandbox exec`, copies its checkout in, starts the services its tests need and runs them, and cites
the result as it cites any `bg_run` job. When it is done, the sandbox stops. Its whole filesystem stays on its own Ceph
RBD volume for 30 days, and any session of the account can wake it by its id, with the same files, packages and data.
The owner sees the account's sandboxes on the session, can stop them, and can delete them.

The problem it solves: on a self-hosted runner with Docker, an agent verifies its work with the machine's own Docker
(a real Postgres, another distribution, `apt install`). On Orbit Cloud it cannot: the managed runner is locked down on
purpose, and so "run the integration tests" ends at "I could not start the database". A registered machine may lack
Docker, run another OS, or be one the owner does not want an agent to install things on. The same sandbox serves it.

Two more kinds build on this design: [Android sandboxes](android-sandbox-design.md) (an emulator under KVM) and
[Windows sandboxes](windows-sandbox-design.md) (a Windows VM under KVM, with the Linux exec verbs).

## Owner decisions (2026-12-01)

| # | Question | Decision |
| --- | --- | --- |
| S1 | How much power inside a sandbox | **A**: root inside a container run under **gVisor** (`runsc`). No nested Docker in v1. A microVM with nested Docker is v2. A privileged container is ruled out. |
| S2 | Lifetime | Started by a session (or by the owner, S17). **Stops** with that session (one with a preview outlives a failed turn, §6), at its TTL (default 2 h, extendable to 8 h per run), or when idle (S12). A running sandbox keeps the runner awake. What happens to its storage is S13. |
| S3 | Getting code in | `seed: checkout` at create, and `orbit sandbox cp` both ways. No shared mount in v1. [S36](#s36-worktree-mount) adds an opt-in mount in v1.1. |
| S4 | Quota and approval | No card inside the account's quota (1000 kept, running and stopped; no sandbox larger than the administrator's limit, S24; within the sandboxes' share, §5, which since the owner's decision of 2026-12-02 is the namespace's ResourceQuota alone). Refused in Plan and Don't Ask. Over quota is a refusal, not a queue, except the kept limit: since the owner's decision of 2026-12-04 (S22) a create at it is not refused, and recycles the account's oldest stopped sandbox. And except the namespace's quota having no room: since the owner's second decision of that day (S29) such a create or wake is queued, not refused (§16). The largest size and the switches still refuse at once. The 2 running sandboxes this row first allowed an account are no limit any more: removed for Linux on 2026-12-06 and for every kind on 2026-12-22. |
| S5 | Images | Any public image up to a size ceiling, resolved and recorded by digest, plus a default `orbit-sandbox` image with common toolchains and services. |
| S6 | Network | Public internet and DNS only. No private address, not the node (by any of its addresses), not Ceph, no other sandbox, no runner. |
| S7 | Where | Sandboxes **run** only on Orbit Cloud's cluster, behind their own switch, off by default. Who may **use** them is S15 and S18. |
| S8 | CLI | Every command is under `orbit sandbox`; there is no `orbit ssh`. A shell is `orbit sandbox exec`. |
| S9 | Who can use a sandbox | **The account.** A session's calls carry its runner's token, which every session on that runner shares (on the managed runner, every Cloud session of the account), so a per-session boundary cannot be enforced. Any session of the account may exec, copy, wake, extend, stop or delete any of its sandboxes. The session id records who did it and which session a run belongs to. |
| S10 | Commands across a deploy | An **in-sandbox supervisor** runs each command and records its pid, output and exit status. A client that loses its connection reattaches. `bg_kill` kills by command id. |
| S11 | Owner surface in v1 | The session panel's **Sandboxes** row with **Stop** and **Delete**, on web, in v1. The terminal and the other clients come in v1.1. |
| S12 | Idle | A sandbox is idle only when no command runs in it, no client is attached, **and** the session it runs for (if any) has no turn and no job. After 15 idle minutes it stops. |
| S13 | Storage and wake | A stopped sandbox keeps its **whole filesystem** for **30 days** after its last stop. Since the owner's decision of 2026-12-15 it may go sooner: when the namespace's storage budget is full, the oldest stopped sandboxes are deleted to make room for a new one (§16.13). If no session wakes it in that time, it is deleted as it lies, without being started. **`sandbox_wake <id>`** starts it again on that filesystem. Processes do not survive a stop. `sandbox_delete` deletes at once. |
| S14 | Where storage lives | **On Ceph RBD.** Each sandbox's filesystem is one Ceph-CSI PVC. So v1 is the **Kubernetes backend** (production on .3). The Docker backend gets no sandboxes for now (§4.6). |
| S15 | Self-registered runners | Sessions on a machine the account registered itself (`orbit` on its own Mac, Linux or Windows machine) use sandboxes exactly as Cloud sessions do: same tools, CLI, `bg_run {sandbox}`, quota and account boundary. The sandbox still runs on Orbit Cloud's cluster. |
| S16 | Filesystem layout | **The whole volume, chrooted.** The image is copied onto the PVC once. Every run mounts the PVC whole, and the supervisor chroots into it, so every file and directory the agent makes is kept. To mount `/proc`, `/sys` and `/dev` inside it, the run container gets **`CAP_SYS_ADMIN`**, inside gVisor's own kernel. The supervisor drops it from every command it runs. |
| S17 | Calls with no session | **The owner's path.** A CLI call that names no session is the owner's own terminal, as it is for every other CLI write. It may create and wake sandboxes. Such a sandbox runs for no session: idle counts only its commands and attached clients, and the TTL still applies. |
| S18 | Eligibility | **The managed runners' rule:** every enabled account, open sign-up included (`EVERY_ACCOUNT` within `enabledAccountsOnly`, `managed-runner-eligibility.ts`). The per-account caps and the sandboxes' budget bound what one account can take (the budget is the namespace's ResourceQuota, §5). |

## 1. Before v1

What the design was written against (2026-12-01, with the monitors added on 12-02). The "does not exist" list below is
what v1 then added; §2 onwards describes it.

- **The runner cannot start a container.** uid 10001, read-only root, every capability dropped, `no-new-privileges`,
  no Docker socket, no device, no host directory
  ([self-hosting: Isolation and its limits](self-hosting.md#isolation-and-its-limits), `runner-pod.yaml.example`).
  Nothing in that profile changes; this design adds Pods beside it.
- **Production, on .3** ([deployment record](managed-runner-k3s-xfs-deployment.md)):
  - k3s v1.37, single-node when this was written; since 2026-12-23 the server is `hpc` (192.168.1.12) and .3 an agent
    ([topology](managed-runner-k3s-xfs-deployment.md#cluster-topology-since-2026-12-23));
  - Ceph Tentacle with two HDD OSDs, pool `kubernetes` at size 2. The OSDs run on **10.66.0.2** (LAN 192.168.1.12),
    not on .3. Since 2026-12-02 there are three monitors: on 192.168.1.12, on .3 itself (192.168.1.11:3300 and :6789)
    and on 10.66.0.4, the apiserver's host. .3's Pods reach the first over the LAN and the last over WireGuard;
  - no NetworkPolicy for the runners on 2026-12-01, although kube-router's policy chains are loaded (the sandboxes'
    own, `sandbox-egress`, was the only one). From a runner Pod the probe
    reached the Ceph monitor, the Kubernetes API, the kubelet, the registry (then at 10.66.0.1:5000), SSH on other hosts and
    the LAN router. Runner egress is outside this design and has been limited since 2026-12-04 (Q9, closed), but that
    probe is why §4.4 must hold from a sandbox's first second;
  - Ceph-CSI v3.18.2 with Orbit's XFS reflink patch, mounted with `rbd-nbd`;
  - StorageClass `runner-data-xfs`, with `reclaimPolicy: Retain`;
  - runners in namespace `orbit-cloud`, with 10 TiB usable and 1 TiB headroom budgeted for runner volumes;
  - the admission webhook `orbit-cloud-runner-pods`: Pod CREATE and UPDATE in that namespace, `failurePolicy: Fail`,
    served by the apiserver at its public URL (`deploy/managed-runner/admission/pod-admission-webhook.template.json`).
- **What exists to build on:**
  - The Kubernetes backend (`kubernetes-backend.ts`) makes PVCs and Pods in one namespace and checks
    VolumeAttachments before a volume is used again. Its client is one kubeconfig context and namespace, and allows
    "no exec" (`kube-client.ts:1-8`, `kube-http-client.ts:26-33`).
  - Capacity and admission (`managed-runner-capacity.ts`, `managed-runner-admission.ts`) reserve CPU, memory,
    ephemeral storage, Pods, attachments and active users per mapping (`managed-runner-capacity.ts:26-33`). Rows are
    keyed per cluster and namespace and taken with conditional UPDATEs (`:157-175`).
  - The sleep rule asks what work a runner holds before it sleeps (`ManagedRunnerWork`, `managed-runner-work.ts`).
  - The browser's switch (`managed-runner-browser-gate.ts`) and its WebSocket viewer (`browser-viewer.ts`) are the
    pattern for a Cloud-only feature with a live owner view.
  - The `bg_run` gate (`src/runner-go/background_gate.go:79-99`) refuses jobs in Plan and Don't Ask, shows a card in
    Default and Accept Edits, and starts them in Auto and Bypass.
  - Sessions record the owner's chosen mode (`Session.permissionMode`) and the mode the engine reports
    (`actualPermissionMode`) (`schema.prisma:2242-2248`).
  - The runner's Go client already opens authenticated WebSockets (`link_client.go`).
- **What does not exist:**
  - No gVisor runtime on .3 or in the lab.
  - No NetworkPolicy in this repository for managed-runner Pods, and the deployment record does not say whether k3s's
    policy controller is on. The host firewall (`deploy/managed-runner/firewall/`) guards the Docker backend's
    bridge, not Pods.
  - No way into a container except a runner's link, whose streams go only from the gateway into a runner
    (`StreamOpen`, `contracts/runner-link/v1/runner_link.proto`).
  - The gateway's `/api/` location caps bodies at 30 MB and clears `Connection`, so it passes neither a WebSocket
    nor a large upload (`gateway/nginx.conf:236`, `:265`).
  - **The CLI's session is a header, not a proof.** It authenticates with the runner's token. The session it names
    comes from `ORBIT_SESSION_ID`, and a process with no session sends none, which the control plane reads as the
    owner's own terminal (`src/runner-go/transport.go:1656-1662`, `background_job.go:461-470`).

## 2. Shape

```
agent on any runner of the account (managed, or registered by the account), or the owner's own terminal
  ├─ sandbox_create / _wake / _stop / _delete / _extend / _list  ── MCP or CLI ──▶ apiserver
  │                                                                          │ admission (account caps, largest size)
  │                                                                          ▼
  │                       Kubernetes, namespace orbit-cloud-sandboxes ──▶ PVC (Ceph RBD) + Pod (gVisor, supervisor)
  ├─ orbit sandbox exec <id> [-- cmd] ── WebSocket, gateway ──▶ apiserver ──▶ pods/exec ──▶ supervisor ──▶ chroot
  ├─ orbit sandbox cp …               ── the same WebSocket ──▶ apiserver ──▶ pods/exec (tar) ──▶ supervisor
  └─ bg_run {sandbox: <id>, …}        = a runner job whose process is `orbit sandbox exec <id> -- …`

owner (web) ── session panel: Sandboxes ── Stop · Delete   (terminal: v1.1)
```

**Exec goes through Kubernetes, not through a link.** The apiserver opens `pods/exec` and relays its bytes. A daemon
in the sandbox that dials Orbit was rejected:

- with `pods/exec`, a sandbox needs no route to Orbit, so its egress is narrower than a runner's (S6);
- no Orbit credential ever sits in a container where unknown code runs as root;
- the link gains no new kind of peer.

The cost: exec bytes pass through the Kubernetes API server. At the few sandboxes the quota lets run that is small.

**Every command runs under the supervisor (S10).** `orbit-sandbox-init` is a small static binary and the sandbox's
PID 1. An exec never runs the agent's command directly. It runs `/.orbit/init ctl run|attach|kill|status|tar-in|
tar-out|df`, which asks PID 1 over a unix socket to act. So:
- a command outlives the connection that started it;
- its output is in a file a later attach replays from an offset;
- its exit status can be read after a deploy;
- a kill is a kill of its process group.

**The filesystem is the PVC, not the container (S16).** Kubernetes cannot stop a container and keep its writable
layer. So the image is copied onto the sandbox's PVC once, and every run mounts the PVC and chroots into it. A stop
deletes the Pod; the PVC, and with it every file the agent installed or wrote anywhere, stays.

## Owner decisions (2026-12-03): Settings → Sandboxes

S1–S18 stand. The owner added three things an account's owner has in Settings, on the web:

| # | What | Decision |
| --- | --- | --- |
| S19 | The account's own switch | **Settings → Sandboxes** has a switch, **on by default**. Turning it off stops every running sandbox of the account (stop reason `TURNED_OFF_IN_SETTINGS`, storage kept the usual 30 days) and refuses creates and wakes until it is on again. Turning it on wakes nothing. It is the account's, and separate from the deployment's switch (§3). |
| S20 | Every sandbox, with its history | The page lists **every sandbox the account has had**, a purged one included: purpose, image (short), state, the session it runs for (by title), disk, and its **history**: created, each stop with its reason, each wake, and its delete with the date. Stop and Delete are on each row as in the session panel. |
| S21 | Usage | **Core-hours**: CPU cores requested × hours running, per sandbox and per calendar month, with the account's total for the month. Metered from recorded run intervals, not by sampling; a run still going counts up to now. |

## Owner decision (2026-12-04): the kept limit

S1–S21 stand, but for the number of sandboxes an account keeps. The first cap was 5 kept, and a create past it was
refused. In practice the five places filled with the stopped sandboxes of finished sessions, each kept 30 days, and
new creates were refused. The owner's words: "the limit for a single user should be raised to 1000, and if it exceeds
that, automatically scroll and recycle; creation should not be restricted."

| # | What | Decision |
| --- | --- | --- |
| S22 | The kept limit | An account keeps at most **1000** sandboxes, running and stopped. A create at the limit is **not refused**: it purges the account's **oldest stopped** sandbox (the earliest last stop; purge reason `RECYCLED`) and then creates the new one (§5, §6). A running sandbox is never recycled, and a wake recycles nothing. The 2-running cap, the per-sandbox ceilings (since replaced, S23 and S24) and the namespace's quota are as they were. |

## Owner decisions (2026-12-04): a sandbox's size

S1–S22 stand, but for how a sandbox's size is chosen and bounded. CPU (1 core, at most 2) and memory (4 GiB, at most 8)
were chosen independently, each under a ceiling fixed in the profile. The owner's words: "An 8 GiB sandbox (the
maximum memory a sandbox can have) — this limit is also unreasonable. What we need to control is just the 1:4 memory
ratio; for example, if a user requests 4 cores, that corresponds to 16g of memory." And: "There is no need to limit
the maximum memory and CPU that a single sandbox can request; even if a limit is needed, it should be set higher, for
example 16 cores, and it should support configuration in Admin."

| # | What | Decision |
| --- | --- | --- |
| S23 | Memory follows CPU | **CPU is the one size an agent chooses**, a positive number of cores in steps of 0.5, 1 by default. Memory is not chosen: it is CPU × `memoryGiBPerCore`, a profile value that is **4** unless the profile says otherwise, so 1 core has 4 GiB and 4 cores have 16 GiB. `memoryGiB` and `--memory` are no longer inputs (§7.1). |
| S24 | The largest sandbox | **No ceiling is fixed in the profile or the code.** The most CPU one sandbox may ask for is **"Largest sandbox (CPU cores)" in Admin → Sandboxes**, **16** by default, which an administrator raises, lowers or clears (no limit). It holds from the next create and the next wake, with no restart (§5). |
| S25 | .3's memory total | The quota's memory on .3 is **32 GiB**, raised from 24 GiB (§5, §13 Q8). Its CPU is still 4 cores of requests. |
| S26 | Disk follows CPU | The owner's decision of 2026-12-05. **A sandbox's disk is not chosen either:** it is CPU × `diskGiBPerCore`, a profile value that is **8** unless the profile says otherwise (the owner's decision of 2026-12-18; it was 10 until 2026-12-16, then briefly 50 and 128), so 1 core has 8 GiB, 0.5 cores 4 GiB and 4 cores 32 GiB (rounded up to a whole GiB). **A wake with more `cpu` grows the volume** (the owner's decision of 2026-12-17) to what that cpu gives, when that is larger: the wake's transaction raises `diskGiB` and `reservedDiskGiB`, and the manager raises the claim's requested storage before the run Pod mounts it (§4.2). A volume never shrinks (XFS cannot), so a wake with the same or less `cpu` keeps the volume it has, and only more `cpu` grows one: a sandbox made at an earlier ratio (10, 50 or 128 GiB per core) keeps its volume, and a wake grows it only when its cpu gives more than the volume has. When the namespace's quota has room for the Pod but not for the extra disk, the wake is **queued** for room (QUOTA, §16), its volume at the size it had, and no stopped sandbox is deleted for a growth (§16.13 is for new volumes). The disk's default of 10 and ceiling of 20 are gone, and `diskGiB` and `--disk` are no longer inputs (§7.1). |

## Owner decision (2026-12-04): Settings → Sandboxes leads with usage

S19–S21 stand; S20's place on the page changes. The owner's words: "The core message this page needs to convey is
usage and billing; tracking history is only needed when troubleshooting." The boards are
`docs/mocks/sandboxes-page-rethink` (01: today's page and its problems; 02: the page as built).

| # | What | Decision |
| --- | --- | --- |
| S26 | Usage first | The page opens with **this month's core-hours** as its one large figure, what is adding to it now (the sandboxes running, their cores, the core-hours they add an hour), and last month beside it. Then **this month by sandbox**: each sandbox's share of this month, running ones first, then the largest; five, then "N more" with their sum, then a Total the column adds up to. **Stop** is the one action there. Earlier months follow, each opening to its shares. The switch (S19) comes after, under Access. |
| S27 | History is troubleshooting | S20's list of every sandbox, with its state and reason, disk, image and history, is folded under **All sandboxes** (renamed from "Troubleshooting" the same day: the owner found that name wrong for a list of every sandbox), its fold row "State, disk and history". It is ordered running, stopped and cancelled, failed, deleted; a failure says why on its row and a cancelled one its stop reason; **Delete** is behind ⋯ and still asks first. Core-hours are not repeated there. |
| S28 | Core-hours, not money | Until there is a price, the page shows core-hours only; it names no amount. Only CPU-hours of runs are metered: a stopped sandbox's kept disk adds nothing, and the page says so. |
| S29 | Usage as charts | Board 03, the owner's choice of its recommendations (2026-12-04). The figure stays a number; three charts answer what it cannot: **when** (this month's core-hours by day, a column per day of the month, today the lighter step), **which sandbox** (a bar beside each share, against the largest), and **compared with other months** (a column per month from the first with any usage, six to twelve, this month the lighter step, a press opening that month's row; the section is "By month"). The bill keeps running sandboxes first (Stop stays in reach); phones get the same charts; days are the reader's own, like the months (UTC's until 2026-12-17, when the owner asked for their own time zone's). One series in the accent, no chart library. |
| S30 | Only what is live is listed | The owner, 2026-12-04: the by-sandbox list shows only Running and pending sandboxes. Stopped ones (most of a month's rows) leave it, with its "N more" and its Total: what they used is in the figure and the charts, and the sandboxes themselves under All sandboxes. The section is "Running and pending". Its mark: filled green for a sandbox adding core-hours (running, copying its checkout), a green ring for one starting, waking or stopping (board 04). |
| S31 | Enable sandboxes first | The owner, 2026-12-04: the switch is an **Enable** toggle at the very top. It leads the page as "Enable sandboxes", in its own card under the heading, with no Access section: whether agents may use sandboxes at all comes before what they used. Search and the other clients' settings cards still call the setting Sandboxes (PERSONAL_SETTINGS), so only the page's row is renamed. Board 05. |
| S32 | The fold is History | The owner, 2026-12-05: the list of every sandbox reads as history. Its section is **History**, and its fold row "All sandboxes" with their count (it was the section "All sandboxes" with the fold row "State, disk and history"). On 2026-12-06 the owner dropped the per-row History button and the `⋯` menu, showing each sandbox's total core-hours (`GET /sandboxes/usage`'s `sandboxes`) on the right instead. |
| S38 | Ended sandboxes go by date | The owner, 2026-12-26: under All sandboxes only the running ones stay on top; stopped, cancelled, failed and deleted ones are one list, newest first by when they were made. Before, deleted ones came last (S27), so a macOS, Windows or Android sandbox, whose files go when it stops, was at the bottom the moment it ended. |
| S39 | One type at a time | The owner, 2026-12-26 (`docs/mocks/sandbox-type-filter`): the tiles under Sandbox types are buttons, below the switches and above the usage. Picking one narrows everything under them to that type; picking it again, or **Show all types**, goes back to all. The switches, and what turning them off asks, stay about the whole account. The server does the narrowing (`byKind` on `GET /sandboxes/usage`, `?kind=` on `GET /sandboxes/account/page`); on an older server, which has neither, the tiles are not buttons. |

## Owner decision (2026-12-04): no room is a queue

S1–S28 stand, but for what happens when the namespace's quota has no room, which S4 called "a refusal, not a queue".
On 2026-12-04 one 4-core sandbox held all 4 CPU of .3's quota, and every other session's create failed at once with
`SANDBOX_NO_CAPACITY`. The owner's words: "When there are no resources, requests should be queued rather than
rejected."

| # | What | Decision |
| --- | --- | --- |
| S29 | No room is a queue | A create or a wake that the namespace's ResourceQuota has no room for is **queued**, not ended: it waits in a new state, `QUEUED`, in the order it was asked for, across accounts, and starts when room frees. One still waiting after **30 minutes** ends as before S29: a create `FAILED` with `SANDBOX_NO_CAPACITY`, a wake `STOPPED` with `NO_CAPACITY`. This supersedes S4's "refusal, not a queue" **for the quota's no-room only**: the largest sandbox (S24) and both switches still refuse at once (so did a running cap of 2 per account, removed on 2026-12-06 and 2026-12-22), and nothing running is stopped to make room. The totals stay in the ResourceQuota alone; Orbit still never reads it, and learns of room by asking for the Pod or the volume. §16 is the design. Its 30-minute limit was removed on 2026-12-05 (S35). |

## Owner decisions (2026-12-05): an unschedulable Pod is no room, and the queue has no limit

S1–S29 stand, but for two things S29 did not cover and the time limit it set. On 2026-12-04 at 23:20Z sandbox
`660217e1` failed in a way S29 does not queue. The quota admitted its unpack Pod, but the scheduler never placed it on
.3: no pull and no attach, with the image already on the node. It waited out the `UNPACKING` deadline and failed with
"pulling its image", which the manager writes whenever the unpack container has no status, without looking at
`PodScheduled` (`sandbox-lifecycle.ts`, `unpack()`). Kubernetes' own reason was lost: its events last an hour, and the
Pod was deleted at 23:26Z. The investigation is session `3596ylDAwfiW482raTkJg`.

The owner's words: "Add it", and later the same morning, "The queue should not have a 30-minute limit."

| # | What | Decision |
| --- | --- | --- |
| S33 | An unschedulable Pod is no room | When Kubernetes reports a sandbox's Pod as unschedulable (`PodScheduled` is `False` with reason `Unschedulable`, for example "0/1 nodes are available: 1 Insufficient cpu.") for 30 seconds, Orbit deletes that Pod and puts the sandbox in S29's queue, in the same order, with the same notices, as if the quota had refused it. It applies to the unpack Pod (`UNPACKING`) and the run Pod (`STARTING`, `WAKING`), and to the canary. The totals stay in the ResourceQuota alone: Orbit reads no node's capacity, and learns that the node is full the way it learns the quota is, from Kubernetes' answer about one Pod. §16.11 is the design. |
| S34 | A stuck Pod says Kubernetes' reason | Any other Pod that does not start (a volume that will not attach, an image that will not pull, a scheduled Pod whose container never starts) still fails at its state's deadline, but its failure quotes Kubernetes' own reason, read from Kubernetes when it fails: the scheduler's condition, a container's waiting reason and message, or the Pod's latest event, in that order. Addresses and names inside the cluster are taken out first, and the quote is at most 300 characters. "Pulling its image" is said only when Kubernetes says the image is being pulled. §16.12 is the design. |
| S35 | The queue has no limit | A queued create or wake waits until room frees, or until it is cancelled: stopped, deleted, its session ends (one with a preview waits on after a failed turn, §6), the account is disabled, or a switch is turned off. There is no time limit and no profile value for one: `sandbox.deadlines.queuedSeconds` is removed. A request that cannot fit even with nothing else running still ends at once (§16.4). This replaces S29's 30 minutes; everything else in S29 stands. |

## Owner decision (2026-12-06): no per-account running cap

The 2-sandbox per-account running cap (`SANDBOX_RUNNING_CAP`, S4/S29) is removed. User submissions are lenient: creates
and wakes are admitted without a per-account running/queued cap and queued for cluster room when the namespace's
ResourceQuota is full (§16). The 1000-kept limit (S22) remains, recycling the oldest stopped sandbox and refusing
`SANDBOX_KEPT_LIMIT` only if all 1000 kept sandboxes hold compute.

## Owner decision (2026-12-14): `CANCELLED` end state for a deliberate stop before the first run

An agent that called `sandbox_stop` on a sandbox `QUEUED` for room saw it end as **Failed** (`"QUEUED: stopped (AGENT) before it first ran."`). Nothing had failed: it was a deliberate cancel. The owner decided on a real server-side state rather than a client-only label (so agents reading `sandbox_list` are not misled), and on **no separate `sandbox_cancel` tool**: calling `sandbox_stop` before the first run is the cancel.

| # | What | Decision |
| --- | --- | --- |
| S37 | Deliberate stop before the first run | Decided by **stop reason**, not by state or caller: a deliberate stop (`AGENT`, `OWNER`, `ADMIN`, `SESSION_ENDED`, `ACCOUNT_DISABLED`, `SWITCHED_OFF`, `TURNED_OFF_IN_SETTINGS`) of a sandbox that has not run yet — a queued create (`QUEUED` with `queuedFrom !== 'WAKING'`) or `RESOLVING`..`STARTING` — ends **`CANCELLED`** with `stopReason` and a `STOPPED` history event (plus `QUEUE_ENDED (CANCELLED)` if queued), instead of `FAILED`. Fault reasons before the first run (`LOST`, `OUT_OF_MEMORY`, `NETWORK_UNCONFINED`, `SANDBOX_NO_CAPACITY`, deadlines, provision/unpack errors) stay `FAILED`; a queued wake still ends `STOPPED` with its volume kept. `CANCELLED` deletes its PVC immediately, releases compute and disk reservations, is never kept, never counts toward the 1000 kept, and cannot be woken. Clients display it neutrally as `"Cancelled"` with its reason, grouped with stopped, settled and with no Wake action. |

## Owner decision (2026-12-22): no per-account running limit, for any sandbox kind

The decision of 2026-12-06 reached only Linux: Android and Windows creates were still refused `SANDBOX_RUNNING_LIMIT`
once the account held two compute reservations of any kind. That limit and its code are removed. **The rule, for every
sandbox kind there is and every kind added later:**

- **No per-account running limit.** A create or a wake is never refused for how many sandboxes, of whatever kind, the
  account runs, has queued or is stopping.
- **A sandbox with no room waits in the queue** (§16) and starts by itself when room frees. No room is the
  namespace's ResourceQuota, a node the scheduler finds full, or a device the kind needs: for Android and Windows, a
  KVM slot (§16.11). A kind that needs a device of its own waits for it the same way, `QUEUED` with its position and
  not as a Pending Pod, and holds back no sandbox that does not need it.

What still refuses says nothing about how many an account runs: the switches and readiness (§3), the largest sandbox
(S24), a kind's fixed size, and the 1000-kept limit (S22).

## 3. The switch

Two switches decide whether an account's sessions get a sandbox. The deployment's is the operator's; the account's is
its owner's. Both must be on.

| Variable | Read as | Effect |
| --- | --- | --- |
| `ORBIT_MANAGED_RUNNERS_ENABLED` | existing gate (`managed-runner-gate.ts`) | no managed runners, no sandboxes |
| `ORBIT_MANAGED_RUNNER_SANDBOX_ENABLED` | new, the browser switch's strict table: absent, empty or `false` = off; `true` = on; anything else = off and one warning in the apiserver's log | on only if the first is also on, **and** the managed-runner profile's backend is Kubernetes |

- **Read once, like the browser gate.** Neither the install nor an upgrade writes it. With the switch off, or under
  the Docker backend, no session is offered the sandbox tools and every sandbox route answers 404. Under the Docker
  backend with the switch on, the apiserver logs one warning that sandboxes need the Kubernetes backend (S14).
- **The sweep (§6) runs whenever managed runners are on,** switch on or off. With the switch off it stops every
  running sandbox (`SWITCHED_OFF`), refuses wakes, and keeps purging stopped ones on their 30-day clock.
- **Runtime readiness** is a live fact, and what it checks is behaviour, not only the objects being there.
  - Every minute, the manager checks that the profile's `RuntimeClass` and the sandbox StorageClass exist.
  - Every 10 minutes, and after every apiserver start once its HTTP server listens (the cluster asks that server's
    admission webhook about the Pod, §4.3), it runs a **canary Pod** in the sandbox namespace, under the
    same runtime class and NetworkPolicy. The canary must be refused at every target in the profile's
    `sandboxProbeTargets` (§4.4) and at the cluster's DNS service, and must reach a public address and the profile's
    resolvers.

  While any check fails, `sandbox_create` and `sandbox_wake` are refused with `SANDBOX_RUNTIME_MISSING`,
  `SANDBOX_STORAGE_MISSING` or `SANDBOX_NETWORK_UNPROVEN`. The switch itself is unchanged.
  - The canary asks, besides the refusals, that each resolver answers a query for `one.one.one.one` over UDP and that
    an address it answered accepts TCP on 443. At the cluster's DNS service (`sandbox.clusterDns`, default
    `10.43.0.10:53`) a UDP query must go unanswered as well as TCP being refused.
  - A failed canary is run again at the next sweep. So is one due after a running sandbox's re-probe reached a probe
    target (§4.3): from that moment `SANDBOX_NETWORK_UNPROVEN` holds on every apiserver of the deployment until its own
    canary passes again.

**The account's switch (S19).** Each account has its own, in Settings → Sandboxes (§9): the preference
`sandboxesEnabled`, **on unless it is `false`**, so an account that never wrote it has sandboxes. It is read and
written as every account setting is: the owner's `PATCH /users/me/preferences`, `settings_get`, and a
`settings_propose` card the owner saves.

- **Off stops what runs.** When the write commits, every sandbox of the account that is running or on its way to
  running is stopped with the reason `TURNED_OFF_IN_SETTINGS`. A running one keeps its whole volume and gets the
  usual purge date, 30 days on (§6); one that had not run yet ends `CANCELLED` with nothing kept, as after any deliberate
  stop that early (§6). A sandbox stopped earlier keeps its own reason and date. Other accounts are untouched.
- **While it is off, a create and a wake are refused** `403 SANDBOXES_TURNED_OFF`, at the runner's door (the tools,
  `orbit sandbox`, `bg_run {sandbox}`) and at the owner's, before anything is written. The refusal says, in English,
  that sandboxes are turned off for the account in Settings and that only its owner turns them on, and carries the
  Settings row (`orbit-settings:sandboxesEnabled`). Listing, stopping and deleting still work. The switch is read
  inside the account's admission lock (§5), so a create racing the turn-off is either refused or stopped.
- **On allows them again and wakes nothing.** Every sandbox stays as it was until a session or the owner wakes it.
- **The sweep is the backstop** (§6): each minute it stops any sandbox still running under an account whose switch is
  off, so a stop the write could not make (an apiserver that went away in between) is made within a minute.
- **Agent reach.** The key is tier 3 of the settings table (`settingsTiers.ts`): a session may propose turning it
  **off**, which the owner confirms on a card, and may never turn it **on** (`403 SETTING_OWNER_ONLY`).
- **It is not the deployment's switch.** With `ORBIT_MANAGED_RUNNER_SANDBOX_ENABLED` off there are no sandboxes for
  anyone, Settings has no Sandboxes page, and the account's preference is kept as it is.

## 4. The sandbox

### 4.1 Namespace, identity and admission

- **Namespace `orbit-cloud-sandboxes`,** separate from the runners' `orbit-cloud`.
- **Its own ServiceAccount and Role** for the manager. The Role allows, in that namespace only:
  - Pods: get, list, watch, create, delete;
  - PVCs: get, list, create, delete;
  - `pods/exec`: get and create. A WebSocket exec needs both (measured on k3s v1.36.5; T19 rechecks on v1.37);
  - events (the core group's `events`): list, and nothing else. Added by S34 (§16.12), to quote a stuck Pod's latest
    event in its failure; S33's unschedulable reading needs only the Pod's `get`, which the Role already has.

  The runners' Role is unchanged and has no exec, so the apiserver can never exec into a runner Pod. A ClusterRole of
  the same identity adds only reads: the `gvisor` RuntimeClass and the `sandbox-data-xfs` StorageClass by name,
  PersistentVolumes and VolumeAttachments (`deploy/managed-runner/sandbox/manager-rbac.json`).
- **The admission webhook** (the existing `/api/managed-runner/admission`) gains two configurations.
  - **Sandbox Pods: a whitelist driven by the `ManagedSandbox` row,** as the runner guard is driven by its mapping.
    A Pod CREATE or UPDATE in `orbit-cloud-sandboxes` is allowed only from the manager's identity, only with a name a
    row expects, and only in one of two exact shapes (§4.3).
    - **An unpack Pod** has the row's digest, the unpack command, the row's claim and one `emptyDir`, and no added
      capability.
    - **A run Pod** has the base image, a read-only root filesystem, the row's claim, `CAP_SYS_ADMIN` as its only
      added capability, and nothing else added.
    - **Both** must have:
      - the gVisor runtime class;
      - `automountServiceAccountToken: false` and `enableServiceLinks: false`;
      - `dnsPolicy: None` with the profile's resolvers;
      - requests and limits.
    - **Neither** may have a host path, a host namespace, a privileged container or ephemeral containers.

    Everything else is refused, the canary of §3 included unless it matches its own fixed shape.
  - **`pods/exec`:** CONNECT is refused outside `orbit-cloud-sandboxes`. The configuration's `matchConditions`
    restrict it to the manager's identity, so an operator's own `kubectl exec` is never sent to Orbit and keeps
    working when Orbit is down.
- **Build list for the manager:** a second profile context (cluster, namespace and identity for sandboxes) and a
  WebSocket transport in the Kubernetes client for `pods/exec`.

### 4.2 Storage on Ceph RBD (S14)

- **One PVC per sandbox,** `sandbox-<id>`, of `diskGiB` (CPU × `diskGiBPerCore`, 8 GiB per core; S26), labelled with the sandbox and the
  deployment. Its StorageClass, `sandbox-data-xfs`, is the runners' class but for two settings:
  - same pool, Ceph-CSI build, XFS, `rbd-nbd` mounter and mount options;
  - `reclaimPolicy: Delete`, so the purge removes the RBD image with the claim;
  - `reflink` is not needed.
- **A wake with more CPU grows it (S26).** `sandbox-data-xfs` has `allowVolumeExpansion: true`. Before a wake's run Pod
  is made, after the volume's previous attachment has gone, the manager patches the claim's `requests.storage` up to
  the row's `diskGiB` (the Role's `patch` on persistentvolumeclaims, a JSON Patch that tests the claim's uid). Ceph-CSI's
  `csi-resizer` grows the RBD image, and the kubelet runs `xfs_growfs` when the run Pod mounts it, so `/work` has the
  new size on that run with its files as they were. A claim is never patched down.
- **The size is a hard limit.** A full sandbox gets "No space left on device", as a full disk does. It is not
  stopped. `ctl df` reports the usage that `sandbox_list` and the panel show.
- **What it holds:**

  | Path on the PVC | Is | Holds |
  | --- | --- | --- |
  | `rootfs/` | the sandbox's `/` (S16) | the image as copied, then every change the agent makes anywhere: packages, new top-level directories, `/tmp`, `/work` |
  | `orbit/` | the supervisor's state, outside the chroot | command records and output (§8) |

- **The manager reads nothing from the PVC.** What it needs from the image (environment, working directory) comes from
  the registry and is kept on the row (§4.5). A sandbox can rewrite anything on its own volume, and no decision
  outside the sandbox ever depends on it.
- **Durability is the runners' durability.** Ceph keeps two copies on two disks of one host (192.168.1.12). A disk can
  fail without loss; that host cannot. A sandbox's storage is no safer than a runner's, and nothing backs it up.
- **On a stop,** the Pod is deleted and the PVC kept. Before a wake creates the next Pod, the manager waits until the
  volume's previous VolumeAttachment is gone, as it does for a runner's volume.

### 4.3 Pods

**First start: the unpack Pod.** A run of the requested image that copies the image onto the PVC and exits:
- runtime class gVisor, `restartPolicy: Never`, no service-account token, `enableServiceLinks: false`;
- an init container from `orbit-sandbox-base` copies `orbit-sandbox-init` into an `emptyDir`;
- the main container is the requested image, by digest, with its command replaced by
  `/orbit-bin/init unpack --to /target/rootfs`. The PVC is mounted at `/target`;
- **it runs only Orbit's static copier, never image code.** The webhook pins the Pod's exact command (§4.1);
- **what it copies:** all of `/`. Under gVisor `st_dev` cannot tell filesystems apart, so the copier reads
  `/proc/self/mountinfo` and crosses every mount except a fixed skip list:
  - `/proc`, `/sys` and `/dev`;
  - the PVC and the `emptyDir`;
  - what the kubelet writes: `/etc/hosts`, `/etc/resolv.conf`, `/etc/hostname`, `/dev/termination-log`.

  The image's `VOLUME` paths and `/tmp` are separate mounts in the unpack Pod, and their content **is** copied.
  It keeps owners, modes, hard links, symlinks and `user.*` extended attributes, and top-level files as well as
  directories;
- **extended attributes.** Under gVisor on XFS over `rbd-nbd` only `user.*` attributes can be written; `trusted.*`,
  `security.*` and `security.capability` fail with `ENOTSUP`, so file capabilities are lost. The copier drops what it
  cannot write, counts it, and never fails on it. Commands run as root with `no_new_privs`, so file capabilities
  would not apply to them anyway. What breaks is a non-root process that relies on a capability-carrying or setuid
  binary: a non-root server on port 80, non-root `sudo` or `su`, non-root `ping` without ping sockets. The default
  image must not depend on file capabilities. POSIX ACLs (`system.*`) are lost the same way: T4 measured `ENOTSUP`
  for them under gVisor (ext4 keeps them);
- its requests are within the sandbox's own reservation (§5). It has an ephemeral-storage limit, since containerd
  copies the image's `VOLUME` content onto the node's disk.

A static copier runs in any image, with or without a shell or `tar`. An image that does not fit in `diskGiB` fails here
with `IMAGE_TOO_LARGE`.

**Every run: the run Pod.**
- runtime class gVisor, `restartPolicy: Never`, no service-account token, `enableServiceLinks: false`;
- `dnsPolicy: None`, with the profile's public resolvers (§4.4);
- image `orbit-sandbox-base`: `scratch` plus `orbit-sandbox-init` at `/.orbit/init`, shipped with each release and
  never pulled from a user's registry;
- the PVC mounted whole at `/.orbit/vol`;
- `readOnlyRootFilesystem: true`, so a command that leaves the chroot cannot replace `/.orbit/init`, which the next
  `pods/exec` would run with `CAP_SYS_ADMIN`;
- user 0, the runtime's default capabilities plus `CAP_SYS_ADMIN` (S16). Kubernetes requires
  `allowPrivilegeEscalation` to be true with that capability, and it applies inside gVisor's kernel;
- `terminationGracePeriodSeconds: 30`;
- requests ephemeral storage equal to what the sandbox holds, CPU equal to `cpuRequestFactor` (0.5 by default) times its
  nominal CPU, and memory equal to `memoryRequestFactor` (0.5 by default) times its reserved memory for node
  overcommitment. **Memory limit equals reserved memory,** as the ephemeral limit does. **The CPU limit is
  `cpuLimitFactor` (2) times the nominal CPU**, which keeps the Pod **Burstable, never Guaranteed**.
  - **The size is the CPU, and memory follows it** (S23): memory = CPU × `memoryGiBPerCore`. At the defaults, a sandbox
    of 4 cores requests 2 CPU (`0.5 × 4`) and 8 GiB (`0.5 × 16 GiB`), with a memory limit of 16 GiB and a CPU limit of 8.
  - The sizes are profile values (`sandbox.sizes`), not constants. Where the profile names none: CPU 1 core
    (`cpuMillis.default`); `memoryGiBPerCore` 4, so 4 GiB; `diskGiBPerCore` 8, so 8 GiB of disk; ephemeral 1 GiB;
    `cpuRequestFactor` 0.5; `cpuLimitFactor` 2; `memoryRequestFactor` 0.5. The profile holds **no CPU, memory or disk ceiling**: one that still
    names `cpuMillis.ceiling`, `memoryMiB` or `diskGiB` is refused with what replaced it. The largest sandbox is the
    administrator's setting (§5).
  - **What goes first when the node runs short of memory** follows from the requests. A sandbox holds its whole memory
    as its request and never exceeds it. .3's runner Pods are Burstable with requests of 250m and 1 GiB and limits of
    2 CPU and 4 GiB. Kubelet eviction takes Pods over their request first, and the kernel's `oom_score_adj` is lower
    for a 4 GiB sandbox (about 936) than for a 1 GiB request (about 984). So a runner bursting past its request goes
    before a sandbox. This comes from the runners' overcommit; it is not a protection sandboxes were given.

**At the memory limit the whole sandbox ends** (T1b, measured on .3). gVisor sheds file cache, but when process memory
reaches the limit the kernel kills `gvisor_sentry`, which is the whole sandbox: the Pod ends `OOMKilled` (exit 137),
where a runc Pod would lose only the process. The manager reads that from the Pod and records the stop as
`OUT_OF_MEMORY` (§6): storage kept, the session told, and `sandbox_wake` takes a larger `cpu` for the next run, which
brings more memory with it.

**What the supervisor does at start:**
1. It mounts, under `/.orbit/vol/rootfs`: `proc`; `sysfs`, read-only; `/dev`, bound from the container; a fresh
   `tmpfs` on `/run`; and the container's `/etc/resolv.conf` and `/etc/hosts`, bound over the image's.
2. **It proves its egress before it accepts any command.** A connection to every target in `sandboxProbeTargets`
   must be refused. These are `host:port` pairs known to listen, such as the kubelet (10250) on each node's
   addresses, the Kubernetes API (6443) on the server node's (in production `hpc`: 192.168.1.12 and 10.66.0.2), the
   Ceph monitors (on .3, 192.168.1.11:3300 and :6789,
   and on 192.168.1.12; their WireGuard address 10.66.0.2 is refused even unconfined, so it proves nothing) and the
   registry (10.66.0.3:30500). A refusal at an address where nothing listens would prove
   nothing, since an unconfined Pod fails there too. Until they are, `ctl run` answers "the
   sandbox's network is not yet confined". If they are not refused within 60 s, the supervisor exits, and the sandbox
   fails with `NETWORK_UNCONFINED`. This closes the seconds before the policy controller programs a new Pod's rules. The spike measured that window: a
   new gVisor Pod reached refused targets for 0.17 to 1.7 s after it started (6 Pods, on a loaded host). T1b
   measured 66–132 ms on a quiet .3, and up to 1.7 s loaded.
   The proof covers one moment, so after start the supervisor probes `sandboxProbeTargets` again every 5 minutes and
   reports any blocked target that connects; the sweep then stops the sandbox (`NETWORK_UNCONFINED`, §6).
3. Then it serves commands. Each runs chrooted into `rootfs`, in its working directory, with the row's image
   environment (sent by the manager in the `ctl run` call) and `HOME=/root`. Each has `no_new_privs`, and
   `CAP_SYS_ADMIN` dropped from its bounding set. A `tty` command gets a pty the supervisor allocates inside the
   sandbox.

**What the supervisor does at stop:** on SIGTERM it signals every process group, waits 20 s, kills what is left, syncs
the volume, and exits.

**The chroot is not a boundary.** Root in a sandbox may leave the chroot for the container's own root. That holds only
the supervisor and its state, which belong to the same sandbox. gVisor is the boundary (§11). The supervisor makes
itself non-dumpable, so a command cannot reach it through `/proc/1`: T4 measured `EACCES` on writing or replacing
`/.orbit/init` through `/proc/1/root` and `/proc/1/exe`.

The run Pod never needs the requested image again, so a wake works even if the image left its registry.

### 4.4 Network

- **A NetworkPolicy in `orbit-cloud-sandboxes`,** for every Pod there:
  - no ingress;
  - egress only to `0.0.0.0/0`, except:
    - private (10/8, 172.16/12, 192.168/16), shared (100.64/10), link-local (169.254/16), loopback and reserved
      ranges;
    - every entry of the profile's **`sandboxBlockedCidrs`**: the node's public addresses, every other host of the
      cluster and of Ceph by its public address, and the deployment's own public addresses when it is on the same
      host;
  - no IPv6.

  That refuses the node by any address, the Ceph monitors and OSDs, the Kubernetes API, the kubelet, every runner Pod
  and every other sandbox.
- **Probe targets.** The profile's `sandboxProbeTargets` lists `host:port` pairs inside the refused ranges that are
  known to listen (§3, §4.3). The operator keeps it beside `sandboxBlockedCidrs`.
- **No cluster DNS.** Pods use `dnsPolicy: None` with the profile's public resolvers (`sandboxResolvers`), so a sandbox
  cannot resolve or reach cluster names.
- **Enforcement is proven, not assumed.** k3s's embedded policy controller (kube-router) must be on. The canary (§3)
  and each run Pod's own probe (§4.3) prove the policy holds, and the spike proves it first (§12).
- **A deployment's public hostname,** when it is not on the node, is a public address. A sandbox can reach it as anyone
  on the internet can, but holds no credential to use there (§11).

### 4.5 Images

- **Any public image** by reference (`postgres:17`, `ubuntu:24.04`, `ghcr.io/org/img:tag`).
  - The manager resolves it to a digest from the registry before the unpack Pod, and reads the image's configuration
    from the registry: its `Env` and `WorkingDir`. Sandboxes run `linux/amd64`; an image without it is refused.
  - `User`, `Entrypoint`, `Cmd` and `Volumes` are not used. Commands run as root, and a volume path's content is
    copied (§4.3).
  - The digest is what runs, and what the receipt and the panel show.
- **Ceilings:**
  - at most 4 GiB of compressed layers, read from the registry's manifest before any pull;
  - a 5-minute pull, measured on the unpack Pod;
  - and the PVC itself (`IMAGE_TOO_LARGE`, §4.3).

  Private registries are not in v1.
- **The default image is never resolved at create:** the profile names it by digest in the deployment's own registry,
  with its `Env`, `WorkingDir` and compressed size (`sandbox.defaultImage`, printed by
  `deploy/two-stage/publish-sandbox-images.sh`).
- **The default image, `orbit-sandbox`,** is built from `deploy/managed-runner/sandbox-image/Dockerfile` and shipped
  with each release. It holds:
  - Debian stable, `build-essential`, git, curl, `ca-certificates`;
  - Python 3, Node LTS, Go;
  - the PostgreSQL and Redis servers, so the usual test services run without nested Docker.
- **Node image cache:** a requested image is needed only by its unpack Pod. The kubelet's image garbage collection
  removes it in time. The operator sets the kubelet's image GC thresholds so that user images cannot fill the node's
  disk (§12).

### 4.6 The Docker backend

It gets no sandboxes for now (S14). A Docker deployment has no Ceph, and S13's 30-day storage would sit on one
unreplicated local disk. If Docker deployments want sandboxes later, the first review's Docker findings are where to
start:
- a separate sandbox channel process, so the runner channel keeps its "no Docker parameters through" invariant;
- the firewall's move to a list of bridges;
- named volumes for image `VOLUME`s;
- refusing `orbit.*` image labels.

## 5. Resources and admission

- **The sandboxes' totals are Kubernetes'.** What all sandboxes together may hold lives in one place: the
  ResourceQuota `sandbox-budget` in `orbit-cloud-sandboxes` (owner decision, 2026-12-02). It bounds CPU, memory and
  ephemeral-storage requests (and memory and ephemeral limits), and the storage of all kept sandboxes' volumes (and,
  until 2026-12-30, the number of Pods and of PVCs). The cluster operator sets its values directly (`deploy/managed-runner/sandbox/README.md`); on .3, memory is
  32 GiB. Orbit holds no copy of them: the profile has no sandbox budget, `managed_runner_capacity` has no row for
  sandboxes (migration 2111), and the manager has no RBAC on `resourcequotas`, so Orbit never reads the quota
  either. No Orbit surface shows the totals or what is left of them: not the API, a refusal, the CLI, a tool, the
  guide or the web panel. A sandbox shows only its own size. Every sandbox Pod, its init containers included, states
  requests and limits, so the quota counts it. The runners' own pool is unchanged; the operator keeps it and the
  sandboxes' quota within the node together, so a sandbox cannot take room a sleeping runner needs to wake.
- **No room is SANDBOX_NO_CAPACITY.** When the quota refuses a sandbox's PVC or one of its Pods (403 Forbidden,
  `exceeded quota`), the manager does not wait for its deadline. The sandbox says `SANDBOX_NO_CAPACITY: Orbit Cloud
  has no room for this sandbox right now. Nothing was stopped to make room.`, with no figure, and its session is told:
  - a create (the PVC in `PROVISIONING`, the unpack Pod in `UNPACKING`, the run Pod in `STARTING`) ends `FAILED`
    before its first run, so its PVC is deleted as §6 says, and nothing is kept;
  - a wake (the run Pod in `WAKING`) goes back to `STOPPED` with stop reason `NO_CAPACITY`, its PVC kept and a new
    purge date 30 days on, and can be woken again later; it is not `FAILED`.

  A quota refusal is never `LOST` and never a stall. Kubernetes' own message, which carries the quota's figures, goes
  only to the operator's log.

  **Since S29, a sandbox ends this way only after it has waited.** The same refusal first puts it in the queue
  (§16), and these two endings are what happens at the queue's limit. Until §16 is built, the endings come at once,
  as written here. Since S35 the queue has no limit, so these endings come only to a request that cannot fit even
  with nothing else running (§16.4), and since S33 a Pod the scheduler cannot place joins the queue the same way.
- **Its own size.** Each `ManagedSandbox` records what it holds in its `reserved_*` columns, which the caps count and
  its Pods are sized from; nothing outside the row is reserved against:
  - compute (CPU, memory, one Pod, one attachment) is held from create and wake, and released in the transaction
    that marks it `STOPPED`, `CANCELLED` or `FAILED`. The unpack Pod runs within it;
  - disk (`diskGiB`) is held from create, and released in the transaction that purges it, or that deletes the PVC of
    a sandbox that failed or was cancelled before it first ran (§6).
- **.3's memory pool is 32 GiB** (the owner raised it from 16 GiB to 24 GiB on 2026-12-02, and to 32 GiB on
  2026-12-04, S25; the runners keep 16 GiB). A full TypeScript build of this repository needs an 8 GiB sandbox, which
  is 2 cores (§13, Q10), and a sandbox holds its whole memory as a request, running or idle. At 16 GiB two such
  sandboxes filled the pool across all accounts. .3 has 62 GiB, and showed 37–46 GiB free beside its runners when the
  owner chose 24 GiB.
- **On .3 the CPU total binds before the memory total.** Its quota holds 4 CPU of requests, which the owner left as it
  is. At 4 GiB per core, sandboxes that fill those 4 cores hold 16 GiB, so a 4-core sandbox fits only when nothing
  else runs there: no other sandbox of any account, and no readiness canary (0.1 CPU) at that moment. A larger one is
  within the administrator's default limit and is still refused by the quota, `SANDBOX_NO_CAPACITY`. A sandbox made
  before S23 keeps the memory it had until it is woken with a new `cpu`; only such sandboxes, of 1 core and 8 GiB,
  can together hold more than 16 GiB there.
- **The node.** Each running sandbox's gVisor processes are charged to its Pod, inside its own memory, and so is the
  file cache (§4.3). Its `rbd-nbd` daemon runs outside the Pod and is in no sandbox's request: the spike measured
  24–26 MiB resident per volume (up to 55 MiB under I/O) and about 20 MiB for the containerd shim, which the operator
  leaves room for.
- **Per account and per sandbox, in Orbit,** because one namespace's quota cannot say them:
  - each sandbox's size: its CPU, and the memory and the disk that follow it (the profile's `sandbox.sizes`; §4.2,
    §4.3);
  - **the largest sandbox** (S24), in CPU cores: `sandbox_deployment_setting` (one row, migration 2202), edited at
    **Admin → Sandboxes** as "Largest sandbox (CPU cores)". No row is the default, **16**; an administrator raises it,
    lowers it, or clears it for no limit. Admission reads it in the transaction of every create and every wake, so a
    change holds from the next one with no restart, and a `cpu` above it is refused 400 `SANDBOX_OVER_LARGEST`: "The
    largest sandbox here is 16 cores (set by an administrator)." A wake that names no new size is held to it too.
    Lowering it stops nothing that runs. With it cleared, the namespace's quota is the only bound
    (`SANDBOX_NO_CAPACITY`). Only an administrator reads or writes it (`GET` and `PUT /admin/sandboxes`, 403 for
    anyone else, no personal access token, 404 on a server without sandboxes); an ordinary account learns it only
    from that refusal. Memory and disk have no setting: they follow their ratios;
  - the other size refusals, all 400: a `cpu` that is not a positive number of cores in steps of 0.5
    (`SANDBOX_CPU_INVALID`), and a `memoryGiB` or a `diskGiB` from an older runner that is not what its `cpu` gives
    (`SANDBOX_MEMORY_FOLLOWS_CPU`, `SANDBOX_DISK_FOLLOWS_CPU`, §7.1);
  - no per-account running limit, for any kind (removed for Linux on 2026-12-06, for Android and Windows on
    2026-12-22): creates and wakes are admitted, and queue when there is no room (§16);
  - at most **1000 kept** (running plus stopped; S22);
  - a create at 1000 kept is **not refused** while any stopped sandbox can be recycled. It recycles: in the create's own transaction, under the account's
    lock, the account's **oldest stopped** sandbox (the earliest last stop; `STOPPED`, or `FAILED` after it had run)
    becomes `PURGED` with purge reason `RECYCLED` and that line in its history, and then the new sandbox's row is
    written. Once that has committed, the recycled sandbox's PVC is deleted, and its RBD image with it, with no Pod
    started, exactly as `sandbox_delete` does it (§6); if Kubernetes does not delete it at once, the create has
    still succeeded, and the manager's next pass deletes it;
  - only a stopped sandbox is recycled, never one that holds compute (running, on its way, stopping, waking or queued).
    If every kept one holds compute, the create is refused `SANDBOX_KEPT_LIMIT`;
  - a sandbox that failed or was cancelled before it first ran is not kept (§6), and neither is a purged one whose PVC is still being
    deleted: neither counts toward the 1000;
  - a wake takes no new volume, so it is not held to the kept limit and recycles nothing;
  - the session a recycled sandbox ran for is told as for any other purge: the sandbox leaves `sandbox_list` and the
    session panel, a wake of it is refused with the date it was deleted, and Settings → Sandboxes shows it with its
    history (§9). No purge sends a notice (§6);
  - creates, wakes, stops and deletes of one account are serialized under a per-account transaction advisory lock, so
    concurrent calls never pass the kept limit, and never recycle one sandbox twice.
- **Queued on no room, refused on size or switches.** A sandbox over the largest size or when a switch is off is refused
  at once; one the quota has no room for is queued (§16). No runner or running sandbox is stopped to make room; what
  is given up for a create is the account's own oldest stopped sandbox, at the kept limit, and, when the storage
  budget refuses its volume, the deployment's oldest stopped sandboxes (§16.13).
- **A create says what the sandbox is for** (the owner's request, 2026-12-03). `purpose` is one short sentence from
  whoever creates it, saying what it will do there, for example "Run the apiserver pg specs for the canary fix". The
  owner reads it as the sandbox's title (§9), so they can see what each sandbox is doing.
  - It is required on every create: the tool's `purpose`, `orbit sandbox create --purpose`, and the route's body at
    both doors. One with no purpose, or a blank one, is refused 400 `SANDBOX_PURPOSE_REQUIRED`: "Say what this sandbox
    is for in `purpose`, in one short sentence, for example …". Nothing is written. The tool and the CLI refuse it
    themselves, in the same words, before anything is sent.
  - It is kept on one line, trimmed, and is at most 200 characters; a longer one is refused 400
    `SANDBOX_PURPOSE_TOO_LONG`, not cut.
  - The session rule, the mode gate and eligibility are asked first, so a Plan-mode create is refused for its mode
    whatever it sends (§12.11).
  - A sandbox keeps the purpose it was created with: a wake does not take one. Every answer that describes a sandbox
    carries it: the create, wake, extend, stop and delete receipts, and both lists.
  - **A runner from before the field** sends no `purpose`, and its tool and CLI have nowhere to put one. Its create is
    refused like any other without one, and that refusal also says "A runner whose sandbox_create takes no purpose is
    too old: update this runner to <version> to create sandboxes." (§12.13). Everything else such a runner does with
    sandboxes (list, wake, exec, stop, delete) works as before, and a newer runner's `purpose` sent to an apiserver
    from before the field is dropped, not refused.
- **No runner needed.** A sandbox runs on the cluster whatever runner the calling session is on (S15). It needs no
  managed runner awake, and a self-registered machine going offline does not touch it beyond S12's idle rule.

## 6. Lifetime

```
create: RESOLVING → PROVISIONING (PVC) → UNPACKING → STARTING → SEEDING? → RUNNING ⇄ STOPPING → STOPPED
wake:                                                STOPPED → WAKING → RUNNING
STOPPED ─(30 days, a delete, or recycled by a create at the kept limit or for room in the storage budget, §16.13)─▶ PURGED
any state before RUNNING (or QUEUED create) ─(deliberate stop reason, S37)─▶ CANCELLED
any state before RUNNING (fault, deadline or cannot-fit) ─▶ FAILED

S29 (§16, not built yet):
PROVISIONING, UNPACKING, STARTING or WAKING ─(the quota has no room)─▶ QUEUED ─(room)─▶ the state it left
a create or a wake behind an earlier queued request ─▶ QUEUED at the call
QUEUED ─(30 minutes in all)─▶ FAILED (a create) or STOPPED, NO_CAPACITY (a wake)

S33–S35 (§16.11, §16.4, not built yet):
UNPACKING, STARTING or WAKING ─(its Pod unschedulable for 30 s)─▶ QUEUED, the Pod deleted
QUEUED ─(cannot fit, §16.4)─▶ FAILED (a create) or STOPPED, NO_CAPACITY (a wake); there is no time limit
QUEUED (create) ─(deliberate stop, S37)─▶ CANCELLED; QUEUED (wake) ─(deliberate stop)─▶ STOPPED
```

**Deadlines.** No state waits forever. A state past its deadline goes to `FAILED`, with the state and the deadline in
the failure; for a Pod that did not start, the failure quotes Kubernetes' reason (S34, §16.12). Since S35, `QUEUED`
is the one exception: it has no deadline, and ends only when room frees, when it is cancelled, or when it cannot fit
(§16.4):

| State | Deadline |
| --- | --- |
| `RESOLVING` | 1 min |
| `PROVISIONING` | 5 min |
| `UNPACKING` | 5 min for the pull, plus the image's compressed size at 10 MB/s |
| `STARTING` | 5 min (the egress proof included) |
| `SEEDING` | 2 min without a byte of the seed, and never past 1 h from the run's start; the seed then fails as below |
| `WAKING` | 10 min (the old attachment's release included) |
| `STOPPING` | 5 min, after which the Pod is deleted with no grace |
| `QUEUED` (S29, §16) | none since S35 (it was 30 min in all for one create or wake); it ends as §5's no-room endings say only when it cannot fit (§16.4), which for a wake is `STOPPED`, not `FAILED` |

Each figure is a profile value (`sandbox.deadlines`); the table gives what applies where the profile names none, as on
.3.

**Failures.**
- **A sandbox stopped on purpose before it first ran** (`QUEUED` for a create, or `RESOLVING` to `STARTING`, for
  reason `AGENT`, `OWNER`, `ADMIN`, `SESSION_ENDED`, `ACCOUNT_DISABLED`, `SWITCHED_OFF`, or
  `TURNED_OFF_IN_SETTINGS`) is `CANCELLED`, with its stop reason: nothing is kept, its PVC and compute/disk
  reservations are released at once, it is not counted toward the 1000 kept, and it cannot be woken. `FAILED` is
  for what went wrong (deadlines, `SANDBOX_NO_CAPACITY` for a request that cannot fit, provision/unpack/start errors,
  `LOST`, `NETWORK_UNCONFINED`, `OUT_OF_MEMORY`). No "Sandbox … failed" notice is sent on a deliberate cancel.
- **A sandbox that fails before it first ran** (`RESOLVING` to `STARTING`, until its supervisor has accepted its
  first command) has its PVC deleted at once. A half-copied
  image is never kept, never counts toward the 1000 kept, and can never be woken.
- **A sandbox that fails in `WAKING`** has run before, so its PVC is kept as for `STOPPED`, and it can be woken again.
- **No room in the namespace's quota** is not a failure of the sandbox (§5): a create ends `FAILED` at once with
  `SANDBOX_NO_CAPACITY` and no PVC, and a wake goes back to `STOPPED` (`NO_CAPACITY`) with its PVC kept. Since S29
  both happen only at the queue's limit (§16), and since S35 only to a request that cannot fit (§16.4).
- **Throughput** (T1b, on .3 at load 3.6–6.5, single runs): the unpack copied 34.8 MB/s; through `pods/exec` a seed
  moved 15.3 MB/s into a gVisor sandbox (49.1 into a runc Pod), and 1 GiB moved 38.8 MB/s in and 110.8 MB/s out
  (73.5 and 148.1 with runc). The loaded lab host had managed about 6 MB/s unpacking and under 1 MB/s seeding. The
  deadlines above leave room below these; v2's prepared-PVC clone stayed in v2.
- **A seed that fails** does not fail the sandbox. It goes to `RUNNING` with `SEED_FAILED` recorded and the
  session told, so the agent can retry with `cp` (§7.1).

**Whom it runs for.** A sandbox runs **for** the session that created it or last woke it. One the owner made or woke
from their own terminal (S17) runs for no session.

| Stops when | Stop reason |
| --- | --- |
| A session or the owner calls `sandbox_stop` | `AGENT` / `OWNER` |
| The owner presses Stop | `OWNER` (`ADMIN` is reserved for v1.1's administrator list, §15) |
| The session it runs for ends or is deleted, except one with a preview (below) | `SESSION_ENDED` |
| Its TTL runs out: `ttlMinutes`, default 120, counted from this run's start; `sandbox_extend` adds time up to 8 h per run | `TTL` |
| Idle for 15 minutes (S12) | `IDLE` |
| The account is disabled | `ACCOUNT_DISABLED` |
| The deployment's switch is turned off (§3) | `SWITCHED_OFF` |
| The account's owner turns sandboxes off in Settings (§3, S19) | `TURNED_OFF_IN_SETTINGS` |
| Its Pod is gone or failed under it (a node restart among the causes) | `LOST` |
| Its Pod is `OOMKilled` at its memory limit (§4.3) | `OUT_OF_MEMORY` |
| Its supervisor's re-probe reaches a probe target (§4.3) | `NETWORK_UNCONFINED` |
| A wake the namespace's ResourceQuota refuses (§5); since S29, a wake still queued at the queue's limit (§16); since S35, a queued wake that cannot fit (§16.4) | `NO_CAPACITY` |

**A sandbox with a preview outlives a failed turn.** Since 2026-12-28 (`2a00148e82`), a sandbox with a preview route
that is not revoked, running or queued, does not stop when its session's turn fails, its engine exits, its runner is
lost, its run is stopped or it moves to another workspace. It runs on until idle or its TTL. The rule, and the ends of
a session that still stop it, are in [sandbox-operations.md](sandbox-operations.md#when-a-sandbox-stops-on-its-own).

| Purged when | Purge reason |
| --- | --- |
| 30 days after its last stop, unless woken before. The PVC is deleted without any Pod being started | `EXPIRED` |
| A session or the owner calls `sandbox_delete`, or the owner presses Delete | `AGENT` / `OWNER` |
| The account is deleted | `ACCOUNT_DELETED` |
| A create finds the account at 1000 kept, and this is its oldest stopped sandbox (§5); or, since 2026-12-15, the namespace's storage budget refused a new sandbox's volume and this is among the deployment's oldest stopped sandboxes deleted to make room (§16.13) | `RECYCLED` |

- **Deleting an account** (the purge of a closed account, or an administrator's delete) deletes its sandboxes first,
  whatever their state and whether the switch is on or off: each not yet purged becomes `PURGED` with
  `ACCOUNT_DELETED`, and every Pod and PVC still there is deleted.
  - Their rows, and their commands', history's and runs' rows with them, are deleted in the transaction that deletes
    the account, as its managed runner mapping is. So the recorded reason lasts as long as the account does.
  - A row goes only once it names no Pod and no PVC. While one still does (Kubernetes refuses, the apiserver has no
    sandbox runtime, or the row is another deployment's), the account stays: the purge tries again within the hour,
    and the administrator is refused 409 `ACCOUNT_SANDBOXES_LEFT`.
  - An administrator's delete that would be refused anyway, because the account still owns runners, workspaces or
    tasks, deletes no sandbox.
- **A stop keeps everything on the PVC (S13):** the whole root filesystem as the agent left it, and the supervisor's
  records. Processes end. A wake starts a new run Pod, and the agent starts its services again.
- **A wake** (`sandbox_wake <id>`) reserves compute again, waits for the volume's old attachment to go, starts a run
  Pod on the same PVC, and starts a fresh TTL. It runs for the waking session, which may be any session of the account
  (S9), or for none (S17). The owner's wake of a sandbox with a preview that is not revoked keeps the session it ran
  for, so its page still lists it, and tells that session nothing; it is refused `SANDBOX_SESSION_ENDED` when that
  session was deliberately ended, since the next sweep would stop it again. A wake past the purge is refused with "This sandbox was deleted on <date>."
- **Ending a session never deletes storage.** Its sandboxes only stop.
- **Idle (S12):**
  - a sandbox is active while the supervisor runs any command or a client is attached;
  - its idle time is counted from when its last command ended, however short that command was;
  - a daemon that detached itself, such as Postgres started with `pg_ctl`, does not count;
  - the session it runs for, if any, also counts while it has a turn running or a job;
  - a preview's owner reaching it, signed in, counts at their last byte; a public visitor does not
    ([cloud-services-design.md](cloud-services-design.md) §4.1);
  - a runner that failed, waits for room or went offline (a laptop closed) has no turns, so its sandboxes stop after
    15 minutes rather than holding the cluster's room for 8 hours;
  - each run's idle time is counted from that run's start, so a woken sandbox gets its own 15 minutes.
- **Notices.** Five minutes before a TTL or idle stop, the session is told, in the way a `bg_run` job reports. A
  sandbox that becomes `RUNNING` or `FAILED` after `sandbox_create` or `sandbox_wake` wakes its session with the
  result, and so does one that ran out of memory, or a wake there was no room for. S29 adds one notice, for a
  sandbox that joins the queue after its receipt said otherwise, and new words for the others (§16.5). A notice that
  could not be sent is tried again every minute for an hour, while what it says still holds.
- **A managed runner stays awake while a sandbox runs for one of its sessions.** `SANDBOX` is a new
  `ManagedRunnerWork` reason for the sleep decision only, not `WAKING_WORK` (`managed-runner-work.ts:124`). A stopped
  sandbox holds nothing awake. A sandbox running for a session on a self-registered machine, or for no session, holds
  no managed runner awake.
- **A runner restart** leaves the sandbox running; it is a separate Pod. A `bg_run` job in it lives or dies with the
  runner as every job does: jobs are handed across a runner self-update (`background_job_handoff.go`). If the job's
  client dies, §8's reattach window applies.
- **A node restart** ends every run Pod (`LOST`). Every PVC stays; the sandboxes can be woken.
- **The sweep,** every minute while managed runners are on, for this deployment's objects only (matched by its
  deployment label on PVCs and Pods):
  - it writes the row before it makes the PVC or a Pod;
  - it enforces deadlines, idle, TTL and purge, and stops everything when the switch is off;
  - it stops every running sandbox of an account whose own switch is off (`TURNED_OFF_IN_SETTINGS`, §3);
  - it marks `LOST` a running row whose Pod is gone;
  - **Pods no row knows** are deleted after a 10-minute grace;
  - **PVCs no row knows are never deleted by the sweep.** After a database restore, or with a second deployment on
    the cluster, such a PVC may be someone's 30-day data. The sweep reports each one in the apiserver's log and on
    the administrator's list (v1.1), with its labels and age. Deleting one is an operator's act.

## 7. What the agent gets

### 7.1 Tools

| Tool | Input | Returns |
| --- | --- | --- |
| `sandbox_create` | `purpose` (required: one short sentence saying what it will do in the sandbox, §5), `image?` (default `orbit-sandbox`), `cpu?` (cores in steps of 0.5, default 1; memory follows at 4 GiB per core and disk at 8 GiB per core), `ttlMinutes?`, `seed?` (`checkout` or `none`, default `none`) | a receipt at once, state `RESOLVING`, with id, purpose and link; the session is woken when it is `RUNNING` (with the digest) or `FAILED` |
| `sandbox_wake` | `id`, `ttlMinutes?`, `cpu?` (a new size for the run, and its memory with it, up to the largest sandbox; absent, as before) | a receipt at once, state `WAKING`; woken as for create |
| `sandbox_list` | none | the account's sandboxes that are not purged, this session's first, with purpose, state, disk used (as last measured while running), purge date and the session each runs for |
| `sandbox_extend` | `id`, `minutes` | the new stop time, or a refusal past 8 h for this run |
| `sandbox_stop` | `id` | a receipt (`STOPPED` with storage kept until the purge date it names; or `CANCELLED` if stopped before its first run, with nothing kept and a message saying it was cancelled and cannot be woken) |
| `sandbox_delete` | `id` | a receipt; stops it if running, then deletes its storage |

- **The queue (S29, §16.5).** Once it is built, either receipt may say `QUEUED` instead, with the sandbox's place in
  the queue and when it stops waiting; `sandbox_list` shows the same. Since S35 there is no time at which it stops
  waiting, so neither carries one (§16.5).
- **Size (S23).** `cpu` is the one size input; `memoryGiB` is no longer in either tool's schema, and a current runner
  refuses a call that still names it, before anything is sent: "memoryGiB is not an input: memory follows cpu at 4 GiB
  per core; set cpu instead". A runner from before S23 may still send `memoryGiB`: the apiserver accepts it only when
  it equals `cpu` × `memoryGiBPerCore` (with no `cpu` on a create, the default CPU's; on a wake, the sandbox's own),
  and otherwise refuses 400 `SANDBOX_MEMORY_FOLLOWS_CPU`: "Memory follows CPU at 4 GiB per core; set cpu instead." A
  wake with a new `cpu` changes the memory with it; a wake that names no size runs the sandbox at the CPU and memory
  it had. `sandbox_list` and Settings → Sandboxes show each sandbox's cores and memory as before, and core-hours (S21)
  count the same cores.
- **Where they are offered:** to every session of an eligible account (S18) while the switch is on, on its managed
  runner and on any machine it registered (S15), once that runner runs a release that has them. An older runner simply
  lacks them. Against a deployment whose switch is off, a current runner refuses with "This Orbit server has no
  sandboxes."
- **The session a call names.** A call that names a session must name a live session of the account that is assigned
  to the calling runner; otherwise it is refused. A call that names none is the owner's own terminal (S17).
- **Gate:** `sandbox_create` and `sandbox_wake` are refused in Plan and Don't Ask, with what to do instead.
  - The **apiserver** checks it from the named session's modes, taking the stricter of `permissionMode` and
    `actualPermissionMode`, so `orbit sandbox create` and a direct call meet the same rule as the tool.
  - **This check is best-effort.** A process can drop the session header and arrive on the owner's path (S17), as it
    can for every other CLI write today (`transport.go:1656-1662`). The engine's own shell permission rules are what
    decide whether an agent may run `orbit sandbox` at all.
  - The calls need no card in any other mode (S4): making or waking a sandbox runs nothing. What runs in it is gated
    where it runs: `orbit sandbox exec` under the engine's shell permission rules, and `bg_run {sandbox}` under its
    gate (§7.3).
- **The account's switch (§3, S19):** while the owner has sandboxes off, `sandbox_create` and `sandbox_wake` answer the
  server's refusal as the tool's error: the code `SANDBOXES_TURNED_OFF`, its sentence, and the Settings row
  (`orbit-settings:sandboxesEnabled`). The guide's sandbox topic says only the owner turns them on, and not to retry.
- **Who can use a sandbox:** any session of the account, and the owner (S9, S17). Another account gets 404 on every
  route.
- **`seed: checkout`** is done by the runner once the sandbox is running, as the `SEEDING` step. From a registered
  machine the bundle and tar go over that machine's own connection. It may fail on its own with `SEED_FAILED`, with
  the sandbox kept running for a retry by `cp`. It writes into `/work`:
  - a `git bundle` of the worktree's `HEAD`, cloned there, because a worktree's `.git` is a pointer file that would
    dangle;
  - then a tar of tracked changes and untracked files that are not ignored, and the deletions;
  - at most 4 GiB.

  The tool's description warns that whatever the checkout holds (a `.env` included) goes into the sandbox and stays
  there up to 30 days after it stops. It also warns that a wake does not reseed: `/work` is as the sandbox left it, so
  copy newer changes in with `cp`.

**As built (T16).** `src/runner-go/sandbox_seed.go`, and two runner routes in `sandbox.controller.ts`:
- **Who seeds.** `sandbox_create` (or `orbit sandbox create --seed checkout`) with `seed: checkout` asks the runner's
  job service, over its socket, to seed. The service watches the sandbox (every 5 s, for at most 2 h) and seeds
  once it reads `SEEDING`. Without a session there is no checkout, so the create is refused and says to use `cp`.
- **The bundle is one commit.** The bundle holds `HEAD`'s tree as a single commit on the checkout's branch, not its
  history. This repository's full history is a 2.44 GB bundle, over the copy cap of the time (2 GiB) on its own. The commit's message
  names the branch and `HEAD`'s sha. Paths a sparse checkout leaves out are left out of it too.
- **The copy.** The bundle and the list of deletions go to `/var/tmp/orbit-seed` by `tar-in`, a script clones
  them into `/work` (it refuses a `/work` that is not empty and an image with no `git`), and then a second `tar-in`
  writes the changed and untracked files into `/work`. Regular files and symlinks are copied; anything else is not.
- **The routes.** `POST /runner/sandboxes/:id/seed/progress` (204) restarts `SEEDING`'s stall allowance whenever
  10 s of bytes have moved. `POST /runner/sandboxes/:id/seed/end` with `{failure}` (null when the seed is in) moves the
  sandbox to `RUNNING`, with the failure in `seedFailure`, and the session is told. Only the session the sandbox runs
  for may call them, through its runner (403 `SANDBOX_SEED_REFUSED` otherwise; another account's sandbox is 404).
  The owner's door has no seed route.

### 7.2 CLI

| Command | What it does |
| --- | --- |
| `orbit sandbox exec <id>` | An interactive shell (a pty) in the sandbox, in `/work` when it exists. |
| `orbit sandbox exec <id> -- <cmd…>` | One command, no pty unless `-t`. stdin is forwarded; the exit code is the command's (§8 for a lost connection). `-w <dir>` sets the directory. |
| `orbit sandbox cp <path> <id>:<path>` / `orbit sandbox cp <id>:<path> <path>` | Copy files or a directory in or out (a tar), at most 4 GiB. |
| `orbit sandbox create` / `wake` / `list` / `extend` / `stop` / `delete` | As the tools in §7.1, with the same inputs as flags. |

- **Credential:** the CLI calls with its runner's credential and names its session when it runs in one (S9:
  attribution, not access). Run by the owner in their own shell, it names none (S17).
- **Copying out:** the sandbox is untrusted, so the CLI extracts only regular files, directories and symlinks that
  stay inside the destination. It refuses absolute paths, `..`, devices and links pointing out, and enforces the
  byte and entry caps while it reads the stream, not after.
  - On Windows it also refuses drive letters, `\`, reserved names (`CON`, `NUL`…) and names that differ only in case.
  - On macOS it refuses names that differ only in case.

**As built (T14).** `src/runner-go/sandbox_cli.go`, `sandbox_copy.go`, and the package `src/runner-go/sandboxtar`:
- **Flags.** `create` needs `--purpose` (§5) and refuses without it before anything is sent. The sizes are `--cpu`
  (cores; memory and disk follow it, and there is no `--memory` or `--disk`, S23, S26), with `--ttl-minutes` and `--seed`.
  `extend` takes `--minutes`. Every control command takes `--json`, and `list` prints each sandbox's purpose with the
  rest of it.
- **Catalogue.** The six control commands are in the catalogue beside their tools. They are listed and pre-approved
  in a session only while its sandbox switch is on, and always in the owner's own shell. Orbit's Plan gate refuses
  `orbit sandbox create` and `wake` before anything is sent. `exec` and `cp` are not catalogued, so no rule
  pre-approves them (§7.3).
- **exec.**
  - It exits 255 for its own failures as well as for the lost-connection cases of §8. Any other status is the
    command's.
  - It reattaches on any close that did not end the command, from its offset, retrying 429, 408 and 5xx answers and
    network failures with a backoff of 1 s doubling to 15 s, for 10 minutes from the loss.
  - A connection silent for 90 s, pings included, counts as lost.
  - A sandbox stopped `OUT_OF_MEMORY` is reported as "the sandbox ran out of memory and stopped; wake it with more
    memory", whether the relay says so or a reattach finds it stopped.
  - A terminal's size is polled, since Windows has no `SIGWINCH`.
- **cp.**
  - Both ways, the destination is a directory (made if missing) that the source lands in under its own name, as
    `tar -C dir -x` would.
  - A copy out is extracted into a staging directory inside the destination. Nothing moves into place until the
    whole stream, the sandbox's exit included, has passed. A copy out never replaces what is already there.
  - Its caps are 4 GiB and 1,000,000 entries.
  - It refuses a hard link unless it points at a file the same copy made, and any entry whose path goes through a
    link. Once every entry is in, each link is followed through the others to check that none leads out.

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
- **`bg_kill`** is done by the runner's job service itself, on every OS. It calls the sandbox's kill for the job's
  command id, then ends the CLI process. On Windows that end is `taskkill /F` (`session_process_tree_windows.go`),
  which gives the CLI no chance to act. A connection lost mid-job is §8's reattach.

**As built (T16).** `src/runner-go/background_job.go`, `background_gate.go` and `apiserver common/permission-rules.ts`:
- **The argv.** The job's process is `orbit sandbox exec <id> -- sh -c <script> orbit-bg-run <command>`. The script
  makes and enters `/work`, then runs `bash -lc "$1"`, or `sh -c "$1"` without bash. The command is one argv word, so
  no shell on the runner reads it. The login shell puts the image's PATH back in front of the one its profile sets,
  because Debian's `/etc/profile` resets PATH and hid `go` in golang images (found by T18 on the Mac). `cwd` and `env` are refused with `sandbox`.
- **The card.** Its input is `{command, cwd: "/work", kind, runsOn: "sandbox <id>", sandbox}`.
- **Rules.**
  - An "always allow" on such a card is stored as a `SandboxBash` rule (`npm test:*`). Only a sandbox job's card is
    answered by `SandboxBash` rules, and `Bash` rules never answer it. `SandboxBash` rules are never handed to an
    engine.
  - No client derives a rule for `orbit sandbox …`: `sandbox` is in `RUNS_GIVEN_CODE` for `orbit`, in all four ports
    and in the shared fixture. The server neither stores nor honors `orbit:*`, `orbit sandbox:*` or
    `orbit sandbox exec:*`.
- **The kill.** On `started`, the CLI writes the command's id to the file `ORBIT_SANDBOX_COMMAND_ID_FILE` names. The
  job service reads it and sends `op=kill` with the session's header before it ends the CLI, and so does a job
  adopted after a self-update, whose record keeps the sandbox.

This is the verification path: the test run an agent cites happened in the sandbox and is recorded as every job is.

### 7.4 Guidance

A `guide` topic, `sandbox`, and one line in the agent instructions, for every session while the switch is on:

> An Orbit Cloud sandbox gives you cloud computing resources on demand: an isolated machine with its own CPU, memory
> and disk, apart from this machine and production. Use one to run untrusted code, a check that needs root, another OS or a service such as
> Postgres, or a heavy check (a full test suite, a large build): create it and run the check there with `bg_run {sandbox}`. Stop it when you are done; it is kept for 30 days and `sandbox_wake` brings it back as it was, but you must start its services again. Run services as
> root or on high ports: file capabilities are not kept.

The line says what a sandbox is for, not only what it can do: a session that ran a full runner-go suite on a shared
host short on memory (2026-12-14) lost hours to out-of-memory kills, because nothing in the old line matched a heavy
but ordinary check. The Docker-is-faster remark lives in the `sandbox` guide topic.

The `sandbox` topic's rules, and one sentence of `sandbox_create`'s description, say the kept limit of §5: at
most 1000 kept, where a create is not refused and deletes the
account's oldest stopped sandbox to make room, never a running one, and a wake deletes nothing.

With S29 built they add the queue's rule (§16.5): when Orbit Cloud is full a create or a wake is queued for up to 30
minutes, and the session is told when it starts. Since S35 it is
queued until room frees, with no limit (§16.5 gives the words). Under S37, `sandbox_stop`'s description and the
`sandbox` guide topic add: "Stopping one that has not run yet cancels it: nothing is kept and it cannot be woken."

The `sandbox_create` and `sandbox_wake` descriptions add what a size costs: that the size is `cpu` and memory follows
it at 4 GiB per core (the default 1 core has 4 GiB, 2 have 8 GiB, 4 have 16 GiB), that the largest sandbox is set by
the server's administrator in Admin (16 cores unless they changed it), that a full TypeScript build of a large
repository can pass 8 GiB, this repository's apiserver pg specs at `cpu: 2` with the specs-only compile
(`RUN_PG_SPEC_COMPILE=specs scripts/run-pg-spec.sh`, peaking at about 6 GiB) after `npm ci` in `/work` and
`npx prisma generate` in `src/apiserver` (a checkout in `/work` is its own main checkout, where the script installs and
generates nothing; with no Docker there, it runs the image's own PostgreSQL), and that a sandbox over its memory limit
stops whole and can be woken with more `cpu`, which brings more memory.

## 8. The exec path

**Exec:** `GET /api/sandboxes/:id/exec` is a WebSocket. Its query holds:
- the protocol version (`v=1`);
- the command (absent: a login shell);
- `tty` and the starting size;
- to reattach, a command id and an output offset.

A version the apiserver does not speak is refused with the release that does: "Update this runner to <version> to
use sandboxes."
- **Frames are Orbit's own.** The first byte says which: stdin, stdout, stderr, or a JSON control message (resize,
  started with its command id, exit with its code, killed, error). The apiserver translates to and from `pods/exec`.
- **A command outlives its connection.** The supervisor keeps the command running and its output in
  `/.orbit/vol/orbit/exec/<id>/`, at most 256 MiB, deleted 24 hours after exit.
  - The CLI reattaches with the command id and the last offset it wrote. It retries for up to 10 minutes, which
    covers an apiserver handover in a deploy.
  - If no client reattaches within 10 minutes, the supervisor kills the command.
  - A CLI that reattaches to a command killed that way exits **255** and prints "the command was killed after 10
    minutes without a client". This happens to a laptop that slept.
  - A CLI that cannot reach the sandbox at all exits **255** and prints "connection to the sandbox lost; the
    command's state is unknown".

  Either way, `bg_run` shows a lost transport, not a test failure.
- **Shared state.** Open execs, their attached clients and `lastExecAt` are rows (`ManagedSandboxExec`) with a
  heartbeat, so every apiserver sees the same counts. At most 8 execs are attached per sandbox.

**Copies** use the same WebSocket: `orbit sandbox cp` and the seed run `/.orbit/init ctl tar-in <path>` or `tar-out
<path>` and stream the tar as stdin or stdout, at most 4 GiB (2 GiB until the owner raised it on 2026-12-13, when a landing step's
seed of this repository's 2.7 GiB tree met it). There is no archive route. A request body would meet
every proxy's body limit between a registered machine and Orbit (Q5); a WebSocket stream does not. A copy cannot
reattach as a command can — its tar would start over — so a stopping apiserver lets one in flight finish, up to 15
seconds, and only then closes its socket 1012 with "retry the copy". The seed's copies (the checkout's bundle, then
the overlay) retry a dropped connection on their own, bounded at 3 attempts with the exec backoff, and only then: a
refusal or a non-zero exit in the sandbox still ends the seed at once. A retried copy is idempotent: each attempt
sends the whole tar, which the supervisor extracts over what a cut attempt left. A copy that still fails names what
the close said, for example "the server restarted during the copy (close 1012: The apiserver is stopping: reattach)".

**Gateway:** `gateway/nginx.conf`, `gateway/several-apiservers/server/routes.conf` and the production ingress each
gain one location, `/api/sandboxes/*/exec`:
- upgrade passed through;
- long read and send timeouts;
- the apiserver pings every 30 s, so a quiet test is not cut at `proxy_read_timeout`.

Whether a CDN or proxy on production's public path limits WebSocket duration or idle time is Q5.

**Auth on these routes:**
- the calling runner's credential, as every runner call carries it (`transport.go:510-514`; a managed runner adds
  its managed-instance headers). With a session header, that session must be live, of the account, and assigned to
  the calling runner (§7.1); without one, it is the owner's terminal (S17);
- or the owner's web login, as the browser viewer takes it (`?access_token=` on the upgrade).

Personal access tokens and terminal credentials are refused, as the viewer refuses them. Another account, and a
purged sandbox, get 404.

**Records:** no byte of an exec is logged or stored outside the sandbox. Each command's start and end is recorded:
which session (or the owner), which sandbox, when, exit code. The command line is not recorded, since it may hold a
secret.

**As built (T13).** The protocol, query and frames are in `src/apiserver/src/managed-runners/sandbox-exec-protocol.ts`:
- `op` is `run` (default), `attach` (`id`, `offset`), `kill` (`id`: `ctl kill`, for `bg_kill`), `tar-in` or `tar-out`
  (`path`). Control messages are `started`, `exit`, `killed` (with the code the CLI exits with), `kill` and `error`.
- A client's offset is the `started` offset plus 5 + the payload length of every stdout and stderr message after it.
- A socket closed 1000 is the end; 1011 (the connection to the sandbox was lost) and 1012 (the apiserver is stopping)
  mean reattach. A copy's socket closed 1012 says "retry the copy" instead: a copy cannot reattach, and the stopping
  apiserver has already let it finish for up to `COPY_DRAIN_MS` (15 s, `ORBIT_SANDBOX_COPY_DRAIN_MS`).
- The command's id is the supervisor's, kept on its `ManagedSandboxExec` row (`commandId`) beside
  `ManagedSandbox.lastExecAt` (migration 2074).
- A row's live attachments are those that beat in the last 90 s.
- Each apiserver settles, every minute, the rows no relay holds against `ctl status`.

## 9. Owner surfaces

- **The session panel** has a **Sandboxes** row per sandbox that runs for the open session (running first, then
  stopped), and no Sandboxes section when it has none. The owner decided this on 2026-12-03; until then the panel
  listed every sandbox of the account. Each row shows:
  - its purpose as its headline (§5), and its state;
  - under it, its operating system, by logo and name (Linux, Windows or Android; one with no kind is Linux, and a kind
    the client does not know is not named), then its image, said short: the reference's last name with its tag
    (`orbit-sandbox`, `postgres:17`), never the registry or the digest; then its disk used of its size;
  - the time left (running) or the purge date (stopped);
  - **Stop** (running);
  - **Delete**, with a confirmation that names what is deleted.

  A sandbox made before create asked for a purpose has none: its row is headed by its image instead, and the
  line under it goes from the system to the disk.

  A purged sandbox leaves this list. Its row is kept with the session it ran for and its reasons, and Settings →
  Sandboxes, below, shows it with its history.
- **Settings → Sandboxes** (S19–S21, S26–S32, web; `/settings/sandboxes`, a page only where the deployment has
  sandboxes: `GET /users/me` answers `sandboxesAvailable`). It reads as a statement of what the account uses, history
  last (boards `docs/mocks/sandboxes-page-rethink/02` to `05`):
  - **Enable sandboxes** (S31), at the top, in a card of its own: the switch (§3), with the line a
    setting changed from a conversation gets. Turning it off asks first and names how many running sandboxes will stop;
    turning it on saves at once.
  - **Sandbox types** (S39), under the switches: a tile for each type this server has turned on, on one row, with its logo,
    name and what it is for (Linux "Any container image", Windows "Installers and apps", Android "Phone or tablet", macOS
    "Swift builds and tests"), the last left out on a phone and below 600 px. The types are the usage answer's `kinds`; from an
    older server, which sends none, the section is hidden (boards `docs/mocks/sandbox-os-label`, option B, and
    `docs/mocks/sandbox-type-filter`; web, macOS, iOS and Android).
    - Each tile is a toggle button, none pressed at first. The one picked narrows what follows: the figure ("macOS · December
      2026 so far"), what runs now, the chart by day, Running and pending ("No Android sandbox is running or starting."),
      and History ("All macOS sandboxes" with that type's count, or "No Android sandbox yet."). **Active previews** (web) is
      there for every type and for Linux, the only type that has previews.
    - **Usage**: `GET /sandboxes/usage` answers `byKind`, for each of the four types its months with their core-hours and
      days, this month always among them, no sandbox's share. A hosted service has no type: its core-hours are in the
      account's figure and in none of the types', so the types and the services add up to the account. Each figure is rounded
      to 0.001 by itself.
    - **History**: `GET /sandboxes/account/page?kind=LINUX|ANDROID|WINDOWS|MACOS` narrows the rows, their paging and `total`,
      with the same order (S38), and names the type back as `kind`; any other value is `400 invalid kind`. Without `kind` the
      answer is what it was. A client never filters its own rows for this list or its count, since it holds only the pages
      it has read. Running and pending is different: `?scope=active` (and iOS's and Android's `GET /sandboxes/account`)
      lists every active sandbox whole, and the turn-off question needs them all, so the client picks the type out of it.
    - **An older server** has no `byKind`: the filter is disabled there, its tiles informing as before. While servers of two
      versions answer side by side, a page asked for one type that does not name it back is refused by the client ("Couldn't
      load sandboxes."), so no unfiltered row or count is shown as one type's.
  - **This month's figure**, in **core-hours**: the CPU cores a sandbox asked for, times the hours it ran, for the
    calendar month so far. Under it, what is adding to it now: "2 running now · 3 cores · adds 3 core-hours an
    hour" (the sandboxes in `RUNNING` or `SEEDING`, and their `cpuMillis`), or "Nothing running now"; last month's
    total beside it. Then **by day**: a column for each day of the month, the days to come empty, today the lighter
    step; only the busiest day and today print a value, and every day names its core-hours and how many sandboxes ran
    on hover, on focus and to a screen reader (the answer's `days`, this month only). A footnote says what a core-hour
    is and that a stopped sandbox adds nothing. `GET /sandboxes/usage?tz=`: days and months are the reader's own, in
    the IANA time zone the client sends (its device's), UTC's when it sends none.
    - It is **metered from recorded runs, not sampled**: a run is recorded when the sandbox becomes `RUNNING` (or
      `SEEDING`), with the cores of that run, and ended when its stop is recorded (or it is deleted while running).
      A run whose Pod ended by itself (`LOST`, `OUT_OF_MEMORY`, `NETWORK_UNCONFINED`) ends when Kubernetes says the
      Pod ended (its containers' last `finishedAt`, or the deletion's `deletionTimestamp`), not when Orbit saw it, so
      an apiserver that was down does not bill the time in between; a time it does not give, or one outside the run,
      is the moment it was seen. A run Pod whose node stops reporting (the node controller marks it `Ready` `False`
      and leaves `ContainersReady` `True`) is `LOST` five minutes later, Kubernetes' own wait before it evicts,
      whether or not it is evicted (it is not when every node is down), and its run ends when the node was marked
      unreachable, so it is not billed on to its stop time. The earliest of these ends is taken.
      A stop and a wake are two runs; the time stopped counts for nothing; a wake at another size counts at that size.
    - A run still going counts up to the moment of the read. A run across a month's end is split there, and this
      month's runs at each midnight of that zone for `days`; a day the clocks change in is 23 or 25 hours long.
    - The figure is what was asked for, not what was used, and is a usage figure, not a bill (S28).
  - **Running and pending** (S30): only the sandboxes running or on their way to it (starting, copying the checkout,
    waking, stopping), the running ones first, then the largest share. A row names the sandbox by its purpose (one from
    before purposes by its image and the day it was made, "orbit-sandbox, made Dec 3"), shows its operating system's
    logo with the state mark on its corner and names the system first in the line under it, says what it is doing
    ("Running · 1h 50m left", "Starting") and the session it works for, linked by title, its share of the current month
    (the answer's `months[0].sandboxes`, 0 for one that has not run yet), with a thin bar against the largest, and
    **Stop** while it runs. A stopped, failed or deleted sandbox is not listed: it is under All sandboxes, and the
    month's total is the figure above.
  - **By month**: a column per month from the first with any usage (at least six, at most twelve), this month last and
    the lighter step, each printing its total; then one row per earlier month with any usage, its total; opened (by
    the row or its column), its sandboxes and their shares.
  - **History** (S32), folded behind "All sandboxes" with their count: every sandbox the account has had on this deployment, a purged one included
    (`GET /sandboxes/account/page`, cursor-paginated 50 at a time on demand when opened and loaded automatically while
    scrolling with a Show more fallback, while the page's live poll reads only `?scope=active` plus the total count;
    `GET /sandboxes/account` remains for full reads), ordered running (and on
    their way), then every ended one however it ended (S38), newest first within each. Each row has its purpose, its state with its reason
    (a failed one its failure, without the state or code it starts with; a deleted one the date and reason its storage
    went), the time left or the purge date, its disk, its operating system's logo and name, and its image in the short form; and its total core-hours over all
    its runs (from the page's per-row `coreHours` / `GET /sandboxes/usage`'s `sandboxes`, 0 for one that never ran), with
    no per-row History toggle or `⋯` menu.
    The server still exposes `GET /sandboxes/:id/history` (oldest first), though the list rows do not open it.
  - Another account's sandbox is `404 sandbox not found` on the history route, as on every sandbox route; the list
    and the usage read only the caller's own.
- **A queued sandbox (S29)** is shown on each of these as §16.8 says.
- **Admin → Sandboxes (S24), for an administrator,** on the web, where the server has sandboxes: one field, "Largest
  sandbox (CPU cores)", 16 until it is changed, saved with `PUT /admin/sandboxes`; an empty field is no limit. It
  says the memory that follows the number in the field (§5).
- **v1:** web, the row with Stop and Delete (S11), Settings → Sandboxes (S19–S21), and Admin → Sandboxes (S24).
- **v1.1:**
  - **Open terminal** (the exec WebSocket with xterm.js) on web;
  - the row, Stop and Delete on iOS, Android and macOS, and Settings → Sandboxes there (until then a settings card
    that proposes the switch names it "Sandboxes" on those clients, with no page to open);
  - an administrator's list per account with Stop and Delete, and the sweep's unknown PVCs (§6).
- All copy is English (CLAUDE.md §5).

## 10. Data

`ManagedSandbox`:

- `id`, the public id;
- `accountId`, `createdBySessionId?`, `runsForSessionId?` (null: the owner's, S17), `createdByRunnerId?`
  (attribution only), `deploymentId`;
- `purpose?` (what it is for, as its creator said: one trimmed line of at most 200 characters, `VARCHAR(200)`,
  migration 2199; null only on a sandbox made before the create route asked for one, §5);
- `imageRef`, `imageDigest`, `imageEnv`, `imageWorkingDir`, `imageSizeBytes` (from the registry, §4.5);
- `pvcName`, `podName`;
- `cpu` (millicores), `memoryMiB`, `diskGiB`, and the reservation it holds: `reservedCpu`, `reservedMemoryMiB`,
  `reservedEphemeralMiB`, `reservedPods`, `reservedAttachments`, `reservedDiskGiB`;
- `state` (includes `CANCELLED`, S37, added by migration 2305 and backfilled in 2306), `stateDeadlineAt`, `stopReason` (also set on `CANCELLED`), `purgeReason` (`RECYCLED` since migration 2201, §5), `failure` (in
  English, as Kubernetes or the supervisor reported it);
- `hasRun` (set when its supervisor first accepts a command, at the end of `STARTING`; §6's failure rule reads it);
- `seedRequested`, `seedFailure` (the reason a seed failed, if it did);
- `ttlMinutes` (this run's), `lastActiveAt` (what idle is counted from), `lastExecAt`, `networkBreachAt`;
- `diskUsedBytes`, `diskMeasuredAt`;
- `createdAt`, `runStartedAt`, `stopsAt`, `stoppedAt`, `purgeAt`, `purgedAt`.

`ManagedSandboxExec`:
- `id`, `sandboxId`, `sessionId?`, `commandId?` (the supervisor's; null for a copy), `tty`;
- `state` (`RUNNING`, `EXITED`, `KILLED`, `KILLED_UNATTACHED`, `LOST`, `OUT_OF_MEMORY`);
- `attachedCount`, `heartbeatAt`, `exitCode`, `startedAt`, `endedAt`.

`ManagedSandboxEvent` (migration 2200), a sandbox's history, append-only:
- `id`, `sandboxId`, `at`;
- `kind`: `CREATED`, `STOPPED` (also written when cancelled before first run, with `stopReason`), `WOKEN`, `FAILED`, `PURGED`;
- `stopReason?` (a `STOPPED` line, including pre-run cancels), `purgeReason?` (a `PURGED` line), `detail?` (a `FAILED` line: the failure's words);
- `sessionId?`: the session that created or woke it, null for the owner's own terminal (S17) and set null when that
  session is deleted.

`ManagedSandboxRun` (migration 2200), one run, which core-hours are summed from:
- `id`, `sandboxId`, `cpu` (the millicores this run asked for);
- `startedAt` (it became `RUNNING` or `SEEDING`), `endedAt?` (its stop was recorded, or it was deleted while running;
  null while it runs).

Both are written in the transaction that moves the sandbox's row, under the account's lock, so a line or a run is
never recorded for a change that rolled back. Both go with their sandbox (`ON DELETE CASCADE`).

- **The row's own `stopReason` and `stoppedAt` are only the last stop**; the history is the event table.
- **Sandboxes made before 2200** get, once, what their columns still say: their creation, their last stop, a failure,
  their purge, and their last run (none for one that was `WAKING`, whose last run's end the wake had cleared). Earlier
  stops, wakes and runs of such a sandbox were never recorded and are not made up.
- **A run started by an apiserver from before 2200** while the new one is being deployed has no run row, so it is not
  metered; the next run of that sandbox is.

S29 adds a state, five columns, two history kinds and one row per deployment (§16.9). None of them is in the schema
until it is built.

The account's switch is no column: it is the preference `sandboxesEnabled` in `User.preferences` (§3).

The per-account caps are enforced under a transaction advisory lock on the account (§5). PostgreSQL has no count
constraint. A purged sandbox's row is kept, with its history and its runs, until its account is deleted (§6, §15):
Settings → Sandboxes lists it, and its core-hours stay in the month they were used in.

## 11. Security

- **The boundary is gVisor.** Root in a sandbox talks to gVisor's own kernel, not the host's.
  - **What remains** is a flaw in gVisor itself, far smaller than the host kernel's surface but not zero. That is why
    S1 rules out a privileged Pod, and why nested Docker waits for a microVM (v2).
  - **`CAP_SYS_ADMIN` (S16)** is a capability of gVisor's emulated kernel, not of the host's. The supervisor uses it to
    mount inside the sandbox and drops it from every command it runs. It is still more power next to a gVisor flaw
    than a container without it, which is the cost S16 accepted for keeping the whole filesystem.
  - **The chroot** is a convenience, not a boundary (§4.3).
- **Ceph is one network hop away, or none.** The OSDs that hold every account's data run on 192.168.1.12, and a
  monitor runs on .3 itself; .3's Pods reach both over the private network (§1). A sandbox shares .3's kernel with the runners, through gVisor. That makes
  gVisor and the NetworkPolicy (§4.4) the two locks between a hostile image and that data. The NetworkPolicy refuses
  every private address, so 192.168.1.11, 192.168.1.12 and 10.66.0.4 among them, and the node by every address. It is proven by the
  canary and by each Pod's own probe before a command runs. Neither lock may be turned off for a sandbox.
- **Who may use sandboxes (S18).** Every enabled account, open sign-up included, on any machine it registers (S15).
  The per-account caps and the namespace's ResourceQuota (§5) bound what one account can take.
- **The account is the boundary between people (S9).** Any session of an account, and its owner, can use any of its
  sandboxes. No one in another account can.
- **No Orbit credential enters a sandbox,** and no private route leaves one (§4.4). A sandbox that is broken into holds
  only what the agent put in it, kept up to 30 days after it stops (S13).
- **Nothing outside the sandbox trusts its volume.** The manager reads nothing from the PVC (§4.2). The kubelet mounts
  the PVC whole, with no `subPath` a sandbox could have turned into a link.
- **What comes back is untrusted.** A command's output enters the agent's context, and a copied-out tar lands on the
  runner. The extraction rules (§7.2) apply, and the guidance tells the agent to treat sandbox output as it treats
  any web page.
- **The manager's new power is limited to one namespace.** It can exec only in `orbit-cloud-sandboxes`. The webhook
  refuses its exec anywhere else, and admits only Pods a row expects, in the two exact shapes of §4.3 (§4.1).
- **Load** is bounded by the largest sandbox the administrator allows, §5's caps, and the namespace's ResourceQuota. **Egress abuse** (scanning,
  mining, spam) leaves from the node's public address, as a runner's can today. The operator's existing policy for
  runners applies.
- **Untrusted images** run only inside gVisor, once, to be copied, and never again. The digest is recorded, so what
  ran is known afterwards.

## 12. Phases and acceptance

**Spike, in the k3s lab with Ceph-CSI, before v1 is built.**
- Install `runsc` and its containerd shim under k3s, with a `gvisor` RuntimeClass. On .3, T1b installed gVisor
  (release-20261123.2) from the release tarball, including its `gvisor-bin/` sidecars, with the k3s containerd
  template the spike's report gives; T19 adopted it as it was.
- **Network.** Prove §4.4's policy is enforced under k3s's kube-router for a gVisor Pod. These must be refused: the
  node by its private and its public address, a Ceph monitor's address, the Kubernetes API, the kubelet, a runner Pod,
  a private address, and the cluster DNS service. DNS through the public resolvers and a public address must work.
  Measure how long after a Pod starts its rules take effect.
- **Copy.** Unpack `orbit-sandbox`, `postgres:17`, `ubuntu:24.04` and `alpine` onto an XFS PVC on `rbd-nbd`, through
  gVisor's file proxy. Check that hard links, extended attributes and file capabilities survive, and whether
  containerd mounts an image's `VOLUME` paths as separate filesystems, which "one filesystem only" would skip.
- **Chroot.** Run them under the supervisor with `CAP_SYS_ADMIN` inside gVisor:
  - mounting `proc`, `sysfs`, `/dev`, `/run` and the bound files works;
  - a command cannot mount once the capability is dropped from its bounding set;
  - a new top-level directory and a top-level file survive a stop and a wake.
- **Suites.** Run the repo's own suites in the default image: apiserver pg specs against Postgres in the same sandbox,
  `go test` for runner-go, web vitest. Compare their time with the same suites on a runner, since file I/O under
  gVisor goes through its gofer to `rbd-nbd`.
- **Memory.** Measure the memory of the gVisor sandbox process and of `rbd-nbd` per running sandbox.
- **Wake.** Stop, wake, and check that the files and Postgres data are there.

**v1 (Kubernetes backend, lab then .3; built and rolled out):** §3–§8, §10, and §9's v1 row. Before .3: Q2 settled, k3s's policy controller
confirmed on, `sandboxBlockedCidrs` and `sandboxProbeTargets` written, the kubelet's image GC thresholds set, and Q8's numbers in the namespace's ResourceQuota.
Accepted when:

1. **Basic flow.** A Cloud session creates a sandbox with the default image and `seed: checkout`. It starts Postgres,
   runs the apiserver's pg specs with `bg_run {sandbox}`, and the job is cited as a TOOL_CALL. A session on a
   registered machine on another network (a Mac, and a Windows machine) does the same, including `cp` of 1 GiB both
   ways. The owner, from their own shell with no session, creates, execs into and stops one (S17).
2. **Exec.** `orbit sandbox exec <id> -- false` exits 1, and `orbit sandbox exec <id>` gives an interactive shell.
3. **Wake.** After a stop, `sandbox_wake` from a **different** session of the account finds everything as it was:
   - the same `/work`, the packages installed with `apt`, and the Postgres data;
   - a new top-level directory, and a top-level file.

   That holds for a `postgres:17` sandbox and for the default image, and also after a node restart. A wake after the
   purge is refused.
4. **Purge.** With the clock moved 30 days, the PVC and its RBD image are gone (`rbd ls` on the pool), and no Pod was
   started to do it. `sandbox_delete` does the same at once.
5. **Stops.** Each stop reason in §6's table is produced and recorded, Stop on the web panel among them, and none of
   them deletes storage. A full disk gives ENOSPC and does not stop the sandbox.
6. **Deadlines and failures.** A forced stall in each pre-running state ends in `FAILED` at its deadline, with its
   reservation released. A failure before the first run leaves no PVC; a failure in `WAKING` keeps it.
7. **Caps.** A sandbox larger than the administrator's limit (S24) is refused with §5's reason. A third running
   one, of any kind, is not: there is no running limit. Nor is a sixth kept one: the kept limit is 1000, and a create at the limit purges the account's oldest stopped sandbox (its PVC
   deleted, its row `PURGED` with `RECYCLED`, that line in its history) and succeeds. A running sandbox is never
   recycled, and a wake recycles nothing. Twenty concurrent creates for one account never pass the
   kept limit, and never recycle one sandbox twice. A PVC or Pod the namespace's quota refuses gives
   `SANDBOX_NO_CAPACITY`: a create leaves no PVC, and a wake leaves the sandbox `STOPPED` with its PVC. With S29 built,
   that is where a queued sandbox ends at the queue's limit (15, below), and everything else in this item holds
   unchanged with queued sandboxes counted among the running. Since S35, that is where a queued sandbox that cannot
   fit ends; the queue has no limit.
8. **A deploy mid-job.** An apiserver handover while a `bg_run {sandbox}` job runs, and the job ends with the test's
   own exit code. With the client killed outright, the command is killed within 10 minutes, and a later reattach
   reports so. `bg_kill` leaves no process in the sandbox, on Linux, macOS and Windows.
9. **Isolation:**
   - another account gets 404 on every route;
   - a session header naming a session not on the calling runner is refused;
   - the manager cannot exec into a Pod in `orbit-cloud`;
   - with Orbit down, an operator's `kubectl exec` into a runner Pod still works;
   - the webhook refuses a sandbox Pod that differs from §4.3's shapes in any way: another image, another claim, an
     added capability, a host path, no runtime class, cluster DNS, a service-account token;
   - create and wake are refused while the RuntimeClass or StorageClass is missing, or the canary fails;
   - §4.4's egress results hold on .3, including the node's public address;
   - a run Pod whose egress is not yet confined accepts no command.
10. **Copy-out.** A hostile tar (`..`, an absolute path, a link pointing out, a device) is refused, on Linux, macOS
    and Windows.
11. **Plan mode.** Create from a Plan-mode session is refused through the tool, through `orbit sandbox create`, and
    through a direct call that names the session.
12. **Sweep.** A run Pod deleted by hand marks its sandbox `LOST`. A Pod made by hand with the sandbox labels is
    deleted after the grace. A PVC made by hand is reported and not deleted.
13. **Switch and backend.** With the switch off, and under the Docker backend, the tools are refused or absent as §3
    and §7.1 say, on a managed runner and on a registered machine alike. An old runner is refused with the release it
    needs: for an exec protocol the apiserver does not speak (§8), and for a create that carries no purpose (§5).
14. **Runner sleep.** A managed runner does not sleep under a sandbox running for one of its sessions. It sleeps under
    a stopped one, under one running for a registered machine's session, and under one running for the owner.

15. **The queue (S29; §16, which names the spec that proves each line in §16.10).**
    - **State.** A create or a wake the quota refuses becomes `QUEUED`, not `FAILED` or `STOPPED`, with one `QUEUED`
      line in its history. It holds no Pod. A queued create holds a volume only if it had one before the refusal; one
      queued at the call holds none. Its TTL is counted from the moment it runs, not from the call.
    - **Order.** Requests of one size start in the order they were asked for, across accounts. A later, smaller
      request starts while an earlier, larger one still cannot fit; a later request that is no smaller never starts
      before an earlier one.
    - **Retries.** A queued sandbox starts within 10 s of another sandbox's stop, failure, delete or purge that frees
      enough room, and within 40 s of room that appears with no such event (the quota raised by hand). With two
      apiservers passing at once, and across a handover in the middle of a pass, every queued sandbox starts once, in
      order, and none is left behind.
    - **No limit (S35).** A request still queued after 3 hours is `QUEUED`, with no deadline, and starts when room
      frees; nothing ends it for its time in the queue. A stop, a delete, the end of its session and either switch
      take a sandbox out of the queue as they take one out of any state before `RUNNING`. A request the quota
      refuses twice, 30 s apart, while no other Pod of the deployment is in the namespace ends at once: a create `FAILED` with
      `SANDBOX_NO_CAPACITY`, its reservation released and no PVC left; a wake `STOPPED` with `NO_CAPACITY`, its PVC
      kept and a new purge date. A profile that names `sandbox.deadlines.queuedSeconds` is refused with the words of
      §16.4.
    - **No running limit** (2026-12-06, and 2026-12-22 for every kind). With any number running or queued, a create
      of any kind and a wake are admitted, and queued when there is no room. A queued sandbox is never recycled.
      Twenty concurrent creates against a full quota are all queued. An Android or Windows sandbox with quota room
      but no free KVM slot is `QUEUED` with its position and no Pod, and holds back no Linux one.
    - **What callers see.** The receipts, `sandbox_list`, `orbit sandbox create`, `wake` and `list`, and the
      notices carry §16.5's words, the position among them. No answer, notice or page carries a figure of the quota.
    - **The canary.** With the quota full, a canary that is due waits; creates and wakes are queued, not refused
      `SANDBOX_NETWORK_UNPROVEN`. When room frees the canary runs before any queued sandbox, and the queue starts
      once it has passed. A canary that ran and failed, and a breach, still refuse new requests at once and hold the
      queue.
    - **Metrics and clients.** `/metrics` carries §16.7's series, and the capacity dashboard draws them. The web's
      session panel and Settings → Sandboxes show a queued sandbox as §16.8 says, from payloads a real apiserver
      built.
    - **Unschedulable (S33).** An unpack Pod, a run Pod in `STARTING` and one in `WAKING` that the scheduler reports
      `Unschedulable` for 30 seconds is deleted, and its sandbox becomes `QUEUED` with that state as `queuedFrom`, its
      volume kept, one `QUEUED` line (cause `SCHEDULER`) and one notice; when the node has room it starts, and its
      `QUEUE_ENDED` line's wait includes the time its Pod waited unscheduled. A Pod reported `Unschedulable` and then
      scheduled within 30 seconds is not queued. An unschedulable Pod never ends its request by cannot-fit, even
      with no other Pod of the deployment in the namespace: it waits until room frees or it is cancelled. A canary Pod the scheduler cannot place is
      waiting for room, not failed. In the lab (§16.11), with the node's CPU filled outside the sandboxes' namespace
      and the quota not full, a create is `QUEUED` within a minute and `RUNNING` within a minute of the filler going.
    - **A stuck Pod's reason (S34).** At its state's deadline, a scheduled Pod stuck in `ContainerCreating` fails
      quoting its latest warning (`FailedAttachVolume` and its message), an unpack Pod in `ErrImagePull` fails quoting
      that reason and message, and a Pod with no condition, status or event fails saying Kubernetes gave no reason.
      No failure says "pulling its image" unless Kubernetes' latest event is a pull. No quoted reason carries an IP
      address, a `host:port`, a node's name or a cluster DNS name, and none is longer than 300 characters. The
      apiserver that writes the failure need not be the one that stepped the Pod before.

**v1.1:** §9's v1.1 surfaces.

**v2:** microVM sandboxes (Kata or Firecracker) with nested Docker and `docker compose`; `orbit sandbox proxy <id>`
as an SSH `ProxyCommand` for scp, rsync and VS Code Remote; private registries; a sandbox port previewed in the Cloud
browser; a clone of a prepared PVC for the default image, so its first start skips the unpack.

## 13. Open questions

- **Q3.** Whether the operator wants a narrower egress allowance for sandboxes (for example, package mirrors only).
  S6 says all public addresses until asked otherwise.

Closed questions:
- Q1, Q4 and Q6 of earlier drafts were closed by S14: storage is the PVC, Kubernetes is the backend, and the Docker
  channel topology no longer applies.
- Q7 was answered by the spike: a WebSocket `pods/exec` needs both get and create on `pods/exec` (k3s v1.36.5). T19
  found the same on .3's v1.37.2: 403 with `get` alone, 403 with `create` alone, 101 with both. §4.1's Role lists
  both.
- Q2: .3 runs gVisor's shim under its k3s (installed by T1b, adopted by T19), and k3s's network policy controller is
  on there ([deployment record](managed-runner-k3s-xfs-deployment.md#sandboxes)).
- Q5: production's public path is Cloudflare's proxy on a non-Enterprise plan, with no WebSocket limit of its own; an
  idle connection is closed after a while, so the exec relay pings (deployment record, Q5).
- Q8: on .3 the ResourceQuota `sandbox-budget` holds 4 CPU of requests, 32 GiB of memory (24 GiB until the owner's
  decision of 2026-12-04, S25), 8 GiB of ephemeral storage, 1 TiB of volumes, 8 Pods and 100 PVCs, and the runners'
  budget shrank by the same share (deployment record, Q8). The canary (§3) counts in the quota. At 4 GiB per core
  the 4 CPU are reached first (§5).
- Q10: on .3 (T19), a default 4 GiB sandbox ran `npm ci` at about 3.1 GiB, and web vitest and runner-go's
  `go test ./...` to their ends at the 4 GiB limit, where the kernel reclaims gVisor's file-backed memory: no OOM
  kill. The default holds, and 8 GiB gives those suites room. The apiserver pg specs need `cpu: 2`, which is 8 GiB
  since S23, and the specs-only compile (the `sandbox_create` guidance). Before that, T1b found the apiserver's full test compile with 11 pg specs
  dying at 4 GiB and passing at 8 GiB (peak about 7 GiB), in gVisor and runc alike; nothing between was tried.
- The `subPath` questions of the Kubernetes draft were closed by S16.
- Q9, runner Pods on .3 with no NetworkPolicy: closed on 2026-12-04. Runner egress is limited by
  [deploy/managed-runner/network](../deploy/managed-runner/network/README.md), applied to `orbit-cloud` and to the
  Drive plugin's namespace on .3 that day ([deployment record](managed-runner-k3s-xfs-deployment.md#runner-egress-2026-12-04)).
  Since 2026-12-05 the policy of both namespaces has one more rule, for the web gateway's internal listener (10.66.0.4,
  TCP 443) that runner Pods and the Drive plugin reach the server through
  ([an internal route](self-hosting.md#an-internal-route-for-managed-runners-on-kubernetes)); every other port of that
  address stays refused.

## 14. Build plan (v1)

Drafted by Claude Fable 5.2 in its third review. Sizes: S under a day, M 1–2 days, L 3–4 days, XL about a week.
**CP** marks the critical path.

| # | Task | Delivers | Depends | Acceptance | Size |
| --- | --- | --- | --- | --- | --- |
| T1 **CP** | Spike in the k3s lab | gVisor and RuntimeClass on lab k3s; every §12 spike bullet; Q7 answered; probe-target and rule-delay results | none | every spike bullet has a measured result or a recorded difference | L |
| T2 | Operator and owner inputs | Q2, Q5, Q8, `sandboxBlockedCidrs`, `sandboxProbeTargets`, resolvers, kubelet image GC, written into the deployment record | none (T1 informs Q8) | each value recorded | S |
| T3 | Schema, switch, profile | `ManagedSandbox`, `ManagedSandboxExec` and migration; the sandbox gate; profile fields; the claim field that offers the tools | none | gate and profile specs; switch half of §12.13 | M |
| T4 **CP** | Supervisor A | `orbit-sandbox-init`: unpack, PID 1, mounts, egress proof, stop sequence | T1 | unit tests; in a lab Pod a top-level file and directory survive; an unconfined Pod accepts no command | L |
| T5 **CP** | Supervisor B | `ctl run/attach/kill/status/tar-in/tar-out/df`, output offsets, unattached kill, pty, capability drop | T4 | reattach replays from offset; a kill leaves no process; a command cannot mount | L |
| T6 | Images and release | `orbit-sandbox` and `orbit-sandbox-base` built and pushed with each release | T4 | both images by digest; Postgres, Node and Go present | M |
| T7 | Kubernetes client | sandbox-namespace client; PVC and Pod calls; WebSocket `pods/exec` transport | T1, T3 | transport specs; a lab exec round trip | M |
| T8 | Cluster manifests and admission | namespace, ServiceAccount, Role, NetworkPolicy, ResourceQuota, StorageClass; row-driven Pod whitelist; `pods/exec` CONNECT rule | T1, T3 | §12.9's webhook, manager-exec and Orbit-down bullets, in the lab | L |
| T9 | Capacity and caps | per-sandbox reservation, account caps under the advisory lock (its sandbox pool row was removed on 2026-12-02: the totals are the namespace's ResourceQuota, §5) | T3 | §12.7's twenty concurrent creates | M |
| T10 **CP** | Manager lifecycle | registry digest, configuration and size; create, unpack, start, wake, stop, delete, purge; deadlines and failure rules | T3, T4, T7, T9 | §12.4, §12.6; §12.3 without a seed, in the lab | XL |
| T11 | Sweep, readiness, idle | sweep, `LOST`, orphan Pods, PVC report, canary, TTL and idle, notices, `SANDBOX` work reason, switch-off stops | T10 | §12.5, §12.12, §12.14; the canary bullet of §12.9 | L |
| T12 | Control routes and auth | create, wake, list, extend, stop and delete routes; the session rule; the mode gate; owner login; 404 for other accounts | T10 | §12.11; §12.9's first two bullets | M |
| T13 **CP** | Exec relay and gateway | the exec WebSocket, `v=1` frames, exec rows and heartbeat, cap of 8, pings; nginx locations | T5, T7, T12 | §12.2 with a test client; a handover keeps the command alive | L |
| T14 **CP** | CLI | `orbit sandbox` commands; exec client with reattach and exit 255; `cp` with the extraction rules on three OSes | T12, T13 | §12.2, §12.10 | L |
| T15 | MCP tools and guidance | six tools, the `guide` topic, the instruction line, the catalog doc | T12 | tool contract tests; absent when the claim field is off | M |
| T16 **CP** | `bg_run {sandbox}` and seed | argv build, card text and rules, kill by command id, the `SEEDING` step | T14 | §12.8; the seed half of §12.1 | L |
| T17 | Web panel row | the Sandboxes row with Stop and Delete | T12 | the Stop bullet of §12.5, with payloads from a real apiserver | M |
| T18 **CP** | Lab acceptance | all of §12.1–14 in the lab, with a registered Mac and Windows machine, and the fixes they need | T1–T17 | every criterion has evidence | L |
| T19 **CP** | .3 rollout | gVisor on .3, manifests, profile, switch on; §12.1, §12.3 and §12.9 repeated on .3; the operator runbook and the self-hosting section | T18, T2 | §12.9's egress on .3, the node's public address included; the owner's sign-off | L |

- **Critical path:** T1 → T4 → T5 → T10 → T13 → T14 → T16 → T18 → T19.
- **Waves:**
  - first: T1, T2 and T3;
  - after T1 and T3: T4, T7, T8 and T9, then T6;
  - after T10: T11 and T12, then T13, T15 and T17;
  - last: T14, T16, T18 and T19, in that order.
- **Needs the owner or the .3 operator:** all of T2; T1's answers on Q7 and on how long the policy takes to apply;
  and T19's install, policy-controller check, kubelet GC and the ResourceQuota's values.
- **Hold point:** if T1 finds that mounts or extended attributes do not work under gVisor as S16 assumes, T4 and T10
  change shape. They wait for T1's report.

## 15. Where v1 differs from this design

Compared with the code and manifests on 2026-12-03. Everything else above describes what is built.

| Difference | Why |
| --- | --- |
| **No administrator stops a sandbox.** `ADMIN` is a stop reason nothing records | The administrator's list is v1.1 (§9, S11). An operator stops sandboxes with kubectl or the switch ([runbook](sandbox-operations.md#turn-off)) |
| **The sweep's unknown PVCs are only logged** | The administrator's list that would show them is v1.1 (§9) |
| **Terminal, and the iOS, Android and macOS rows, are not built** | v1.1 (S11) |
| **A purged sandbox leaves the session panel, and its row is deleted only with its account** (§9 and §10 once said: kept in the session's history, and deleted after 30 days) | The owner chose on 2026-12-03 that the panel lists the open session's sandboxes. History and usage are the account's Settings section (§9, S19–S21), which reads these rows and shows a purged sandbox with its history. Deletion after 30 days was not built |
| **Settings → Sandboxes is on the web only** | The other clients' sandbox surfaces are v1.1 (S11). A settings card that proposes the switch names it on every client |
| **The ResourceQuota holds the totals, and Orbit shows none** (the first drafts gave sandboxes a pool in Orbit) | Owner decision, 2026-12-02 (§5) |
| **The canary counts in the quota, so a pool filled to the last MiB fails it.** With sandboxes holding all of .3's 4 CPU of requests (one of 4 cores, or two of 2), the canary Pod (0.1 CPU, 128 MiB) is refused: creates and wakes then answer `SANDBOX_NETWORK_UNPROVEN` until a canary has passed again, within about a minute of room appearing | Follows from the totals being the quota alone (§5). The 4 CPU leave no room for a canary beside sandboxes that fill them. S29 changes what it does to requests, once built: a canary the quota refuses is waiting, not failed, so creates and wakes are queued instead, and the canary runs first when room frees (§16.6) |
| **A default sandbox's `/` is the image plus the agent's changes, without file capabilities, `security.*`, `trusted.*` or ACLs** (§4.3) | gVisor cannot write them on this volume |
| **The session panel lists the open session's sandboxes,** not every one of the account | Owner decision, 2026-12-03 (§9) |
| **.3's StorageClass `sandbox-data-xfs`** has the node-publish secret parameters and no explicit `tryOtherMounters` (defaults to false), unlike `storageclass.template.json` | It follows .3's `runner-data-xfs` ([deployment record](managed-runner-k3s-xfs-deployment.md#applied-by-t19-2026-12-02-with-the-owners-approval)) |

## 16. The no-room queue (S29)

**Decided by the owner on 2026-12-04; not built.** This section is what its task builds from. Until then §5's "No
room is SANDBOX_NO_CAPACITY" is what runs. Each rule below is followed by its reason.

What does not change: the totals are the ResourceQuota's alone (§5). Orbit holds no copy of them, the manager's Role
gains no `resourcequotas` rule, and no answer, notice or page says how much room there is or is left. "No room" is
still learnt one way: Kubernetes refuses a sandbox's volume or Pod with 403 `exceeded quota` (`quotaRefused`).
Since S33 there is a second way, also an answer about one Pod and never a figure: the scheduler reports the Pod
`Unschedulable` (§16.11). Everything below that says "refused" means either, unless it names the quota.

**S35 (2026-12-05) removed the queue's 30-minute limit.** The rules below are amended where they named it; each
amendment says so.

### 16.1 State

- **One new state, `QUEUED`,** for a create and a wake alike. A sandbox enters it two ways:
  - **after a refusal:** the quota refuses its volume (in `PROVISIONING`) or a Pod (the unpack Pod in `UNPACKING`,
    the run Pod in `STARTING` or `WAKING`), or, since S33, the scheduler cannot place one of those Pods (§16.11).
    Where it ended before S29, it now becomes `QUEUED`;
  - **at the call:** the create or wake finds an earlier request already queued that it may not pass (§16.2), or this
    apiserver's canary waiting for room (§16.6). Its row is written `QUEUED`, and it has asked Kubernetes for nothing.

  The row remembers the state it goes back to (`queuedFrom`: `RESOLVING` for a create queued at the call, otherwise
  the state it left). When room is found it returns there, with that state's deadline counted afresh, and goes on as
  §6 says. A create can be queued more than once: its unpack Pod's room is given back when the unpack ends, and
  another sandbox may hold it by the time the run Pod is asked for.
  - *Why one state:* every reader already switches on `state`. "Is it waiting for room" is then one value everywhere,
    not a flag beside five states. The state it came from matters only to the manager.
  - *Why not queue everything at the call:* Orbit cannot know there is no room without asking (§5), so the usual
    receipt still says `RESOLVING` or `WAKING`, and the queue is found a few seconds later. §16.5 covers both.
- **What it holds in Kubernetes: no Pod, and a volume only if it already had one.**
  - A wake keeps its volume, as a stopped sandbox does.
  - A create queued at the call, or refused its volume, has none.
  - A create refused a Pod keeps the volume it made (empty, or holding the image once the unpack has ended). It is
    deleted if the sandbox leaves the queue without ever running (§6's rule for a failure before the first run).
  - *Why keep it:* on .3 CPU is what runs out, not storage. Deleting an RBD image and making it again on each retry
    would add minutes to the start once room appears, and a second point where the quota can refuse. The volume holds
    nothing of the agent's. Since S35 the wait has no limit, but a queued create still runs for a session or an owner,
    and ends with it or with a stop (§16.4), so the volume is held no longer than someone still wants the sandbox.
- **What it reserves in Orbit: its place and its size, nothing in the cluster.** The row keeps its `reserved_*`
  columns while it is queued. They are its place and the size its Pods will be made
  at. They are not room held in the namespace, so every reader that means "holds compute in the cluster" leaves
  `QUEUED` out: `orbit_sandbox_reserved` (§16.7), and the `SANDBOX` reason that keeps a managed runner awake (§6). A
  queued sandbox keeps no runner awake; the notice that it runs wakes its session as any notice does.
  - *Why keep the columns:* kept, "never recycle one that holds compute" (§5) holds with no new rule.
- **Deadlines.**
  - **The TTL clock starts at `RUNNING`,** as it always has: `ttlMinutes` is counted from the run's start, and a
    queued sandbox has no `stopsAt`. `sandbox_extend` refuses a queued sandbox as it refuses any that is not running.
  - **Idle (S12) does not apply:** it is not running.
  - **A queued wake is not purged:** its 30-day clock stopped at the wake call. If it leaves the queue without
    running it gets a new purge date, 30 days on. Since S35 this holds however long it waits: someone asked for it,
    and its session's end or a stop still takes it out of the queue and starts the clock again.
  - **Time in the queue counts toward no other state's deadline.** The queue's own limit is §16.4; since S35 there
    is none, and a queued row's `stateDeadlineAt` is null.
- **History.** The first time a create or a wake is queued, its history gets a `QUEUED` line. When that request's
  waiting is over it gets a `QUEUE_ENDED` line with how it ended (`STARTED`, `TIMED_OUT`, `CANCELLED`, `CANNOT_FIT`)
  and how long it waited in all. A cancel writes a `STOPPED` line with its stop reason (for both a cancelled create and a stopped wake), while a cannot-fit/timeout create writes `FAILED`.
  Going back into the queue within one request writes nothing more. Since S35 nothing writes `TIMED_OUT`; lines
  written before keep it. Since S33 the `QUEUED` line names its cause (§16.11).
  - *Why two lines:* the table is append-only, so the wait's length cannot be written onto the first line. The
    second line is also what §16.7's histogram and counter are read from.
- **Core-hours** (S21) count nothing for the wait: a run is recorded when the sandbox becomes `RUNNING` or `SEEDING`.
- **`seed: checkout`** needs nothing new: the runner watches for `SEEDING` for up to 2 hours (§7.1).
- **Commands.** `orbit sandbox exec`, `cp` and `bg_run {sandbox}` refuse a queued sandbox as they refuse any that is
  not running (409 `SANDBOX_NOT_RUNNING`), in words that say why: "The sandbox is queued for room on Orbit Cloud:
  only a running sandbox takes commands." `orbit sandbox exec` and `bg_run {sandbox}` first wait, for up to 2 hours,
  while the sandbox is queued or on its way up (§6: `QUEUED`, `RESOLVING` to `STARTING`, `SEEDING`, `WAKING`), then
  run the command.

### 16.2 Order and fairness

- **The order is the order of asking, across accounts.** Each request has a `requestedAt`: the time of the create
  call, or of the latest wake call. The queue is every `QUEUED` sandbox of the deployment by `requestedAt`, then id.
  A sandbox that goes back into the queue keeps its `requestedAt`, so it is ahead of whatever was asked for later.
  - *Why across accounts:* the room is one pool that all accounts share. S29 relied on the
    running cap, 2 places per account, to keep one account from filling the queue. Since that cap went (2026-12-06,
    2026-12-22) one account may hold any number of places; the owner chose that over refusing.
- **A later, smaller request may start while an earlier, larger one cannot fit.** A request never waits behind one
  that needs more than it does. A request that is **no smaller** than an earlier queued one (as much CPU and memory
  or more; for a volume, as many GiB or more) never passes it. "Position" (§16.5) is the count of queued requests
  asked for earlier, plus one.
  - *Why not strict first-in, first-out:* Orbit cannot tell a request that is waiting from one that can never fit,
    because it does not know the totals. Under a strict order a 4-core request on .3, which fits only when nothing
    else runs (§5), would hold every 1-core request behind it for 30 minutes while a core stood free, and a session
    that asked again each time would hold them for good. That is the 2026-12-04 failure made longer.
  - *What it costs:* a large request can be passed by smaller ones until its 30 minutes end, and then it ends as it
    did before S29. No room is held back for it: holding room idle needs a figure Orbit does not have. The operator
    sees it in §16.7 (timeouts, and the CPU waiting) and raises the quota.
  - *Since S35* there is no end: a large request can be passed for as long as smaller ones keep arriving, and the
    strict order would have been worse still, holding the smaller ones behind it for good. The operator sees it in
    §16.7's oldest wait and the CPU waiting, and raises the quota (or, where the cause is the scheduler, frees the
    node). The agent can stop it, or ask again with less `cpu`.
- **How the order is kept, without reading the quota.** Two rules, used wherever a sandbox is about to ask
  Kubernetes for a volume or a Pod:
  - **The gate.** If an earlier request is queued for the same kind of room (a volume, or compute) and is no larger
    than this one, this one joins the queue without asking. A create or a wake applies the compute gate in its own
    transaction at the call, which is how a receipt can say `QUEUED` at once.
  - **Android and Windows beside Linux** (2026-12-22). A waiting Android or Windows request holds back no Linux
    request, by the gate or the skip, whatever it waits for: a Linux request counts as smaller. Its Pod needs no KVM
    slot and less ephemeral storage, and requests a part of its nominal CPU and memory (§4.3), so it can fit where a
    KVM one of as many cores does not. Android and Windows share the KVM slots, so each waits behind the other in the
    order of asking, whatever their sizes (a 4-core Windows machine is not passed by a 2-core device), except behind one that waits for its canary (`BEHIND`, §16.6) and could not use a slot yet. In a
    pass, once one finds no free slot, the later ones of both kinds are not tried and wait for a slot too
    (`SCHEDULER`).
  - **The skip.** A queue pass (§16.3) tries the queued requests in order. Once one is refused, later ones that are
    no smaller in that kind are not tried in that pass. A request queued at the call has nothing to ask for yet: when
    the pass reaches it and does not skip it, it goes back to `RESOLVING`.
  - *Why:* a request no smaller than one just refused would be refused too, so asking is wasted, and if room
    appeared in between, asking would let it pass the earlier one.

### 16.3 Retries

Orbit retries by asking again, on two triggers, both kept in the database.

- **One row per deployment, `managed_sandbox_queue`,** holds when the next pass is due (`retryAt`) and who is making
  one (`passLeaseUntil`, `passBy`).
- **A release makes a pass due.** Every transaction that gives back a sandbox's compute or its disk (a stop reaching
  `STOPPED`, a failure, a delete, a purge, a recycle) also sets `retryAt` to 3 seconds on, unless it is sooner.
  - *Why in the same transaction:* the release may commit on one apiserver while another makes the passes. A kick in
    memory, as the worker's `onChange` is, would be lost between them and at a handover; a row is not.
  - *Why 3 seconds:* Kubernetes takes a moment to count a deleted Pod out of the quota. The build task measures it in
    the lab and keeps or changes the figure.
- **A pass is also due every 30 seconds** while anything is queued: a pass sets `retryAt` 30 seconds on when it
  begins. This is what finds room no Orbit event announced: the operator raised the quota, a canary Pod went, or a
  release was counted late.
- **A pass.** Every apiserver's worker (§6; it polls every 5 seconds) looks at the row when it has queued sandboxes.
  If a pass is due and no lease is live, it takes the lease with one conditional UPDATE, and then:
  1. asks its own readiness (§16.6): a real refusal ends the pass, and a Linux canary that is due runs first;
  2. reads the queue in order and, for each request the skip rule allows, asks Kubernetes for the object the request
     waits for, under the name its row expects;
  3. given the object (or finding it already there and its own), moves the row from `QUEUED` to `queuedFrom` by
     compare-and-set, adds this wait to its total, and goes on to the next request. Refused, it leaves the row
     queued and notes the size for the skip rule;
  4. clears the lease, and asks for the Android and Windows canaries that are due (§16.6).

  The lease is 60 seconds, renewed before each request.
- **Two apiservers.** Only the lease holder asks for queued sandboxes, so two replicas never try the queue in two
  orders at once. Nothing but the order rests on the lease. A sandbox's Pod and volume names are fixed by its row,
  so a second create answers 409 and is read back. Every move of a row is a compare-and-set, so a row moves once.
- **A handover.** An apiserver that is draining finishes its pass and clears the lease before its worker stops. One
  that is killed leaves the lease to run out, within 60 seconds. If it had made a Pod and not yet moved the row, the
  next pass asks for the same name, finds the Pod and moves the row. So the admission webhook (§4.1) and the sweep's
  orphan rule (§6) treat the Pod and volume of a `QUEUED` row's `queuedFrom` as expected. A row that ends while
  queued deletes that Pod by name if it is there.
- **A new request does not wait for a pass.** If the gate lets it by, it asks at once on whichever apiserver steps
  it, as now. Only sandboxes already queued are tried by passes.
- **The cost of a full pool** is one refused call every 30 seconds for each distinct size waiting, not one for each
  queued sandbox.

### 16.4 Limit and cancelling

- **A request waits 30 minutes in all,** then ends as it did before S29:
  - a create is `FAILED` with `SANDBOX_NO_CAPACITY`, its reservation released and its volume, if it had one, deleted;
  - a wake is `STOPPED` with stop reason `NO_CAPACITY`, its volume kept, and a purge date 30 days on.

  The 30 minutes are the time spent in `QUEUED` since the call, summed over every time it was queued. While it is
  queued its `stateDeadlineAt` is the moment they run out, and the worker ends it there as it enforces any deadline,
  on any apiserver. The figure is `sandbox.deadlines.QUEUED` in the profile, beside the others (§6).
  - *Why 30 minutes:* an agent's turn can wait that long for a test environment. Much longer, and the session has
    moved on and the sandbox would start for no one. It is also well under the 2 hours the seed watcher waits.
  - *Why in all:* the receipt and the notice name one time at which the waiting stops. A clock that started again at
    each return to the queue would make that time untrue.
- **Since S35, a request waits with no limit** (this replaces the bullet above). It leaves the queue only when it
  starts, when it is cancelled (below), or when it cannot fit (below). Nothing ends it for the time it has waited.
  - `sandbox.deadlines.queuedSeconds` is removed, not kept as an operator's cap that is off by default. A profile that
    still names it is refused, as one naming the removed size fields is (§4.3): "sandbox.deadlines.queuedSeconds was
    removed on 2026-12-05 (S35): a queued sandbox waits until room frees or it is stopped." The build task takes it
    out of `manager-profile-sandbox.example.json` and out of .3's profile in the same change, before the release.
    - *Why removed:* nothing asked for a cap, and a cap off by default is one more value an operator must know is
      there. Turned on, it would bring back the failure the owner removed. The one case a cap would really guard,
      a request that can never fit, already ends by the cannot-fit rule (larger than the quota) or is refused at the
      call by the largest-sandbox setting (larger than the node, below); for a pool that is too small the remedy is
      the quota, which §16.7's oldest wait shows.
    - *Why refused rather than ignored:* an operator who set it would believe requests end at it.
  - `queuedMs` stays. It no longer bounds anything; it is the "waited 12 min" of the running notice and the
    histogram's figure (§16.7), and it still sums every time one request was queued.
  - *What else bounds a queued request:* only what bounds any request before it runs.
    - A queued wake or create for a session that ends is stopped by the session-end sweep (`SESSION_ENDED`), as
      below, so no request waits for a session that is gone. A queued sandbox with a preview keeps waiting after a
      failed turn (§6).
    - One the owner made from their own terminal (S17) runs for no session. It waits until room frees or the owner
      stops it; the owner sees it on Settings → Sandboxes.
    - A queued wake keeps its purge clock stopped (§16.1): someone asked for it.
    - A canary that never gets room (§16.6) holds new requests in the queue, not refused; they wait with it.
    - Room does free in the end without anyone's act: every running sandbox stops at its TTL (8 hours a run at
      most) or after 15 idle minutes (§6). Where the node is full of something else (the scheduler's cause, §16.11),
      it frees only when that does, which §16.7 shows the operator; a sandbox too large for the node is bounded by
      the largest-sandbox setting, below.
  - *Why no limit:* the owner's decision. An agent that asked for a test environment would rather have it late than
    be told to ask again, and asking again only takes a place at the back of the queue.
- **A request that cannot fit ends at once.** If a queued request is refused a Pod while the namespace holds no
  other Pod of this deployment (no sandbox's, no canary's; the manager lists Pods, not the quota), and is refused
  again in the same condition at least 30 seconds later, it ends as at the limit, with words of its own (§16.5).
  - *Why:* a sandbox larger than the whole quota is allowed by the administrator's default (§5). Before S29 it failed
    in seconds. Without this rule it would wait for 30 minutes and fail in the end, and since S35 until it was
    stopped.
  - *Why twice:* the first refusal may be the quota counting a Pod that has just gone.
  - Where another deployment shares the namespace, its Pods are not seen, and a request may end this way that
    would have fitted later. That is the outcome it had before S29.
  - **Since S33, cannot-fit stays a quota-only rule.** An unschedulable Pod (§16.11) never counts toward it, alone
    in the namespace or not: a request whose refusal is the scheduler's waits like any queued request, until room
    frees, it is stopped or deleted, its session ends, the account is disabled or a switch is turned off.
    - *Why:* on .3 the node is shared with the Cloud runners, so the usual way the scheduler has no room is no other
      sandbox running and the node full of runners. Counted toward cannot-fit, that first sandbox would end within
      about a minute, which is the very failure the owner asked to queue (S33, S35). A runner that sleeps, or a
      Pod that goes, gives the node back, and Orbit cannot tell that from a node too small without reading the
      node, which it does not.
    - *The mixed case:* a request refused alone by the quota (`queueEmptyRefusedAt` set) whose next try is admitted
      by the quota and then found unschedulable does not end. The unschedulable result is an outcome other than a
      lone quota refusal, so it clears `queueEmptyRefusedAt` as §16.9 says any other outcome does, and cannot-fit
      needs two lone quota refusals again, 30 seconds apart. *Why:* the quota admitting the Pod disproves "larger
      than the whole quota", the one thing the rule exists to catch; what is left is the node's room, which waits.
  - **What bounds a sandbox too large for the node,** without reading the node's figures: the largest sandbox
    (S24), set in Admin → Sandboxes, with memory following CPU (S23). The operator keeps that setting, and the
    quota, within what the node holds beside the runners (§5), so a sandbox the administrator allows can fit once
    the runners' requests above their share are gone. *Why there:* it is the one figure about a single sandbox's
    size that Orbit has, it is the operator's, and it refuses at the call, before anything waits. If the operator
    sets it above what the node can ever hold, such a request waits until it is stopped or its session ends, and
    the operator sees it on Grafana (§16.7): `orbit_sandbox_queue_length{cause="scheduler"}` above 0 and the
    oldest wait climbing past 20 minutes while CPU reserved stays below the quota.
- **Cancelling.** Decided by stop reason, not by state or caller (S37): everything that stops or deletes a sandbox
  before it first runs does the same to a queued create or any pre-run state (`RESOLVING`..`STARTING`):
  - deliberate stops — `sandbox_stop` or Stop on a row (`AGENT` / `OWNER`), `ADMIN`, the end of the session it runs
    for (`SESSION_ENDED`), the account disabled (`ACCOUNT_DISABLED`), or either switch turned off (`SWITCHED_OFF` /
    `TURNED_OFF_IN_SETTINGS`) — send a queued create (or any pre-run state) to **`CANCELLED`** with `stopReason` and
    a `STOPPED` history event (no `FAILED` event and no session failure notice), releasing its compute and disk
    reservations and deleting any PVC at once;
  - a queued wake stopped for those reasons still goes to `STOPPED` with its volume kept and its purge clock
    restarted;
  - fault reasons before the first run (`LOST`, `OUT_OF_MEMORY`, `NETWORK_UNCONFINED`, `SANDBOX_NO_CAPACITY`,
    deadlines, provision/unpack/start failures) stay `FAILED`;
  - `sandbox_delete`, or Delete: `PURGED`, its volume deleted.

  Each queued stop/cancel releases the reservation and writes `QUEUE_ENDED` (`CANCELLED`), and `QUEUED` joins the
  states the session-end, account-disabled, and switch-off sweeps stop.
- **No per-account running limit, for any kind** (owner decisions, 2026-12-06 and 2026-12-22): creates and wakes are
  not refused for how many sandboxes an account already has running or queued; they are admitted and queued until room
  frees.
- **The kept limit** (S22) is unchanged. A queued sandbox holds a reservation, so it is never the one recycled.

### 16.5 What callers see

All of it is English. None of it carries a figure of the quota. Times are ISO 8601 in UTC, as in today's notices.

- **The receipt** of `sandbox_create` and `sandbox_wake` still comes at once.
  - Usually it says `RESOLVING` or `WAKING`, as now.
  - Queued at the call (§16.1), it says `state: "QUEUED"` with `queuePosition`, `queuedAt`, `queueEndsAt` and this
    message: "Orbit Cloud has no room for this sandbox right now, so it is queued: position 2. It starts when room
    frees, and this session is told. If there is still no room at 2026-12-05T14:32:00Z, it ends with
    SANDBOX_NO_CAPACITY. Nothing is stopped to make room." The routes' bodies carry the same fields at both doors.
- **`sandbox_list`** and both account lists give a queued sandbox's `state`, `queuePosition`, `queuedAt` and
  `queueEndsAt`. The tool's schema names `QUEUED` among the states.
- **`orbit sandbox create` and `wake`** print, when queued at the call: "Sandbox <id> is queued (position 2): Orbit
  Cloud has no room for it right now. It starts when room frees; `orbit sandbox list` shows when it is RUNNING. It
  stops waiting at 2026-12-05T14:32:00Z." `--json` prints the receipt. The help of both says: "Answers at once with
  the sandbox's id and state: RESOLVING (WAKING for a wake), or QUEUED with its position when Orbit Cloud has no
  room." `orbit sandbox list` shows `QUEUED (position 2)` as the state and the time it stops waiting where a running
  sandbox shows its stop time.
- **Notices to the session the sandbox runs for** (§6), each sent once:
  - **queued after the call,** when the receipt said `RESOLVING` or `WAKING`: "Sandbox <id> is queued: Orbit Cloud
    has no room for it right now. Position 2. It starts when room frees, and you are told. If there is still no room
    at 2026-12-05T14:32:00Z, it ends with SANDBOX_NO_CAPACITY. Nothing was stopped to make room."
  - **running:** today's sentence, and after a wait: " It waited 12 min for room."
  - **a create that reached the limit:** "Sandbox <id> failed: SANDBOX_NO_CAPACITY: Orbit Cloud had no room for this
    sandbox for 30 minutes. Nothing was stopped to make room. Create it again later, or ask for less cpu." Its
    `failure` is those words up to "room.", so the code it starts with is unchanged.
  - **a wake that reached the limit:** "Sandbox <id> was not woken: Orbit Cloud had no room for it for 30 minutes,
    and nothing was stopped to make room. It is still stopped with its files kept; wake it again later, or with less
    cpu."
  - **cannot fit** (§16.4), in the same two frames: "SANDBOX_NO_CAPACITY: Orbit Cloud has no room for a sandbox of
    this size, even with nothing else running. Ask for less cpu."
  - *Why a notice for joining the queue:* a session that was told `WAKING` is waiting for "running" or "failed".
    Told it is queued, it can do other work, or stop a sandbox of its own to make room.
- **The guide's `sandbox` topic and both tools' descriptions** add: "When Orbit Cloud is full, a create or a wake is
  queued and you are told when it starts. Do not create a duplicate while you wait; stop a queued sandbox if you no
  longer need it."
- **Position** is where the request stands in the order of asking. It falls as earlier requests leave. A smaller
  request behind may still start first (§16.2), so it is a place in line, not a promise of when.
- **A runner from before S29** needs no update for the queue to work: the server keeps it, and such a runner shows
  `QUEUED` as the word it was sent. The new help, tool descriptions and list column come with the runner's release.

**Since S35, no copy names a time at which the waiting stops.** These replace the words above where they differ;
everything else in this section stands.

- **`queueEndsAt` is dropped** from the receipts, both lists, the routes' bodies at both doors, the tool's schema and
  `--json`. `queuedAt` stays and is what a surface shows instead: since when it has waited.
  - *Why not replace it with an estimate:* an estimate needs the totals and what the others will do, which Orbit
    does not know (§5).
- **The receipt, queued at the call:** "Orbit Cloud has no room for this sandbox right now, so it is queued:
  position 2. It starts when room frees, and this session is told. It waits until then unless it is stopped.
  Nothing is stopped to make room."
- **`orbit sandbox create` and `wake`, queued at the call:** "Sandbox <id> is queued (position 2): Orbit Cloud has no
  room for it right now. It starts when room frees; `orbit sandbox list` shows when it is RUNNING, and
  `orbit sandbox stop <id>` stops waiting." `orbit sandbox list` shows `QUEUED (position 2)` and "waiting since
  14:02" where a running sandbox shows its stop time.
- **The notice, queued after the call:** "Sandbox <id> is queued: Orbit Cloud has no room for it right now. Position
  2. It starts when room frees, and you are told. It waits until then unless it is stopped. Nothing was stopped to
  make room."
- **The two notices of a request that reached the limit are removed:** nothing reaches it. The running notice keeps
  " It waited 12 min for room." (and hours where it waited hours: " It waited 2 h 10 min for room."), and the
  cannot-fit notices are unchanged.
- **The guide's `sandbox` topic and both tools' descriptions:** "When Orbit Cloud is full, a create or a wake is
  queued until room frees, and you are told when it starts. Do not create another while you wait; stop it if you no
  longer need it." §7.4's sentence follows it.
- **A runner from before S35** may print "stops waiting at" with nothing after it, or no stop time, where the field
  is absent; its tool schema still names `queueEndsAt`, which is never filled. Nothing breaks, and the new words come
  with the runner's release.
- **Stopping/cancelling before first run (S37):** calling `sandbox_stop` or `orbit sandbox stop` on a sandbox that has
  not run yet cancels it (`CANCELLED`); the stop receipt carries `"This sandbox was cancelled before its first run:
  nothing is kept and it cannot be woken."`, `sandbox_list` and `orbit sandbox list` accept and display `CANCELLED`,
  and `sandbox_stop`'s tool description and the guide say `"Stopping one that has not run yet cancels it: nothing
  is kept and it cannot be woken."`
- **Since S33, no copy says why a request was queued.** The notices and receipts are the same for a quota refusal
  and an unschedulable Pod. *Why:* to the agent both mean that Orbit Cloud has no room for this size now, and its
  choices (wait, stop one of its own, ask for less `cpu`) are the same. Naming the node would also be a hint of
  where the room is, which no Orbit surface gives (§5). The cause is the operator's, in §16.7.

### 16.6 The canary

The canary Pod (0.1 CPU, 128 MiB, §3) counts in the quota like any Pod (§15). Before S29 a full pool refused it,
readiness then said `SANDBOX_NETWORK_UNPROVEN`, and every create and wake was refused until room appeared. With a
queue that would be worse: requests refused that should have been queued, and queued sandboxes taking each bit of
freed room so the canary never ran. Four rules:

- **A canary the quota refuses is waiting, not failed.** When its Pod's create is `quotaRefused`, readiness records
  "waiting for room" and stays due. It does not record a failure, and logs nothing a failure logs.
  - *Why:* nothing was tested, so nothing was disproved. And while the pool is full no sandbox can start, so there
    is nothing an old proof could wrongly let through.
- **While a canary waits for room, creates and wakes are queued, not refused.** Admission reads "waiting for room" as
  no room and writes the request `QUEUED` at the call (§16.1). `SANDBOX_NETWORK_UNPROVEN` is kept for what it
  means: a canary that ran and failed, or a breach (§4.3). Those refuse new requests at once, as now, and so do
  `SANDBOX_RUNTIME_MISSING` and `SANDBOX_STORAGE_MISSING`.
- **The Linux canary goes first,** for every sandbox its proof gates: all the Linux ones. A queue pass (§16.3) with
  a Linux sandbox queued starts with this apiserver's readiness:
  - a canary is due (waiting for room, the 10 minutes up, a start, a breach): it is run before any queued sandbox is
    tried. Refused by the quota again, the pass ends there: the canary is smaller than any sandbox, so nothing
    queued would fit either. Given its Pod, it runs (120 seconds at most), its Pod is deleted, and the pass goes on
    to the queue if it passed;
  - readiness refuses for a real reason: the pass tries nothing and gives up the lease, so another apiserver whose
    readiness holds can pass.
  - *Why first:* §11's rule is that no sandbox starts on an unproven network. Run first, the canary takes a tenth of
    a core for two minutes and gives it back; run after, it may never find room.
- **An Android or Windows canary goes first only ahead of queued sandboxes of its own kind and profile** (since
  2026-12-15). Those wait for it. Any other queued sandbox that fits is tried before it, wherever the canary is
  started from: the sweep, a queue pass, or the end of the KVM canary before it. Just before its Pod is asked for, it
  gives way to every sandbox of another kind or profile that is
  - on its way (`RESOLVING`, `PROVISIONING`, `UNPACKING`, `STARTING`, `WAKING`): between its volume, its unpack Pod
    and its run Pod a sandbox may have no Pod, and the room it was given is still its own; or
  - queued, while a sandbox is stopping, or a pass is being made or is due within the 3 seconds of a release (§16.3):
    room is being freed and the queue has not been tried against it. (A stopping sandbox's Pod is gone a moment
    before its release is written; one being reset keeps its Pod and is not counted.) Linux sandboxes held by a real
    Linux refusal (below) are not counted, since no pass of this apiserver would try them.

  Its own queued sandboxes wait for it and not for room, so a pass that goes by one records `BEHIND` as why it waits,
  and the gate (§16.2) lets it hold back no request of another kind.

  When a pass has tried the queue and cleared its lease, the KVM canaries that are due are asked for, those that gate
  queued sandboxes first. What room is left then fits nothing the pass was allowed to try, so a large sandbox that
  cannot start does not hold them back for good.
  - *Why not first, as the Linux one is:* the two reasons above do not hold for it. Its proof gates one profile and
    no Linux sandbox, so §11 asks nothing of it here. And it takes a whole sandbox's room (2 CPU, 8 GiB) for one to
    two minutes, not a tenth of a core. On 2026-12-15 on `.3`, the room a Windows sandbox gave back went to the
    Windows canary and then to two Android ones, one after another, for five minutes, while a 2-core Linux sandbox
    that depended on none of them stayed queued: the minute sweep started them without looking at the queue.
  - **Giving way is waiting for room, not a failure.** It logs nothing a failure logs, what the profile was found to
    be stands, and the canary stays due: the next sweep and the next pass ask again, however often it loses the room.
    A profile not tested since this apiserver started queues its own creates meanwhile, as when the quota refuses its
    canary; a proven one goes on accepting them; one whose canary failed goes on refusing them. No other kind or
    profile is affected.
  - *The cost:* while other sandboxes keep taking the room, a profile's proof grows older than its 10 minutes, and a
    queued Android or Windows sandbox whose canary is due waits longer. Breaches are still found in running sandboxes
    (§4.3), and refuse at once.

So `SANDBOX_NETWORK_UNPROVEN` cannot hold the queue for want of room: a Linux canary that lacks room waits with the
queue and runs ahead of it. After a deploy onto a full pool, the new apiserver's first canary is in that position.

- **A queued sandbox's time runs while a real refusal holds the queue.** If it reaches its limit then, its `failure`
  and its notice carry the readiness refusal's own code and sentence (as read on the apiserver that ends it), not
  `SANDBOX_NO_CAPACITY`. A wake's stop reason is still `NO_CAPACITY`: no reason is added for it.
  - *Why:* "no room" would be false, and would send the agent to ask for less CPU when the size was never the cause.
  - **Since S35 there is no limit to reach,** so this rule falls away: a queued request waits through a real refusal
    as it waits for room, and new requests are refused with that refusal at once, as now. *Why not end the queued
    ones:* a refusal held by one apiserver is not the deployment's (another may pass, §16.3), a canary that fails
    once runs again within 10 minutes, and the operator is the one who clears it. The session's end and a stop still
    take a request out.
- **Since S33, a canary Pod the scheduler cannot place is waiting for room,** as one the quota refuses is: after
  30 seconds `Unschedulable` (§16.11's reading), its Pod is deleted, readiness records "waiting for room", and it
  stays due. *Why:* otherwise a node with no room for 0.1 CPU would fail the canary at its 120 seconds and turn a
  full node into `SANDBOX_NETWORK_UNPROVEN` refusals, the very thing this section removed for a full quota.
- **The cannot-fit rule** (§16.4) sees a canary's Pod as another Pod in the namespace, so a canary in flight never
  makes a request look too large.

### 16.7 Metrics

On the apiserver's `/metrics`, beside the other `orbit_sandbox_*` series (`metrics/capacity-metrics.ts`). Like
them, each is read from the database at the scrape, so every apiserver gives the same value, a restart loses
nothing, and the dashboard takes `max by`.

| Series | What it is |
| --- | --- |
| `orbit_sandbox_queue_length{kind="create"\|"wake"}` | Sandboxes in `QUEUED` now |
| `orbit_sandbox_queue_oldest_wait_seconds` | How long ago the earliest queued request was asked for; 0 with none queued |
| `orbit_sandbox_queue_requested{resource="cpu"\|"memory"}` | What the queued sandboxes ask for together: cores, and bytes |
| `orbit_sandbox_queue_wait_seconds_bucket{le}`, `_sum`, `_count` | Queued-to-running wait: a histogram over `QUEUE_ENDED` lines that ended `STARTED`. Buckets at 10 s, 30 s, 1, 2, 5, 10, 20 and 30 min, and `+Inf` |
| `orbit_sandbox_queue_ended_total{outcome="started"\|"timed_out"\|"cancelled"\|"cannot_fit"}` | Requests that left the queue, by how. Timeouts are `outcome="timed_out"` |

- `orbit_sandboxes{state="queued"}` follows from the new state.
- `orbit_sandbox_reserved` leaves out the compute of `QUEUED` rows (§16.1). It stays the figure the dashboard sets
  against the quota's, and `orbit_sandbox_queue_requested` is the demand beside it.
- The two cumulative series count history lines. They fall only when an account is deleted with its sandboxes,
  which Prometheus reads as a counter reset.
- **Grafana:** a "Sandbox queue" row on the capacity dashboard (`deploy/monitoring/grafana/dashboards/orbit/capacity.json`)
  with queue length, oldest wait, CPU waiting against CPU reserved, the wait's p50 and p95, and timeouts an hour. An
  oldest wait that stays above 20 minutes is the sign that the quota is too small.
- *Why from the database:* the existing series are, and a counter kept in one process would differ between two
  apiservers and start at 0 on each deploy.

**Since S33 and S35:**

| Series | Change |
| --- | --- |
| `orbit_sandbox_queue_length{kind, cause="quota"\|"scheduler"\|"behind"}` | Gains `cause`: the queued row's `queueCause` (§16.11). `behind` is a request queued at the call or by the gate without a refusal of its own |
| `orbit_sandbox_queue_wait_seconds_bucket{le}` | Buckets at 10 s, 30 s, 1, 2, 5, 10, 20 and 30 min, then 1, 2, 4 and 8 h, and `+Inf`: with no limit a wait can pass 30 minutes, and 8 hours is a run's longest TTL |
| `orbit_sandbox_queue_ended_total{outcome}` | Unchanged in shape. Nothing new is counted as `timed_out`; lines written before S35 still count there, so the label stays |

- **Grafana:** the "Sandbox queue" row draws queue length by cause, and its "timeouts an hour" panel is removed
  (with `timed_out`'s other panel folded into the outcomes). An oldest wait that stays above 20 minutes is still the
  sign of too little room: with cause `quota` the quota is too small; with cause `scheduler` the KVM slots are all in use, for
  Android and Windows, or the node is fuller than the quota allows for, and the operator frees the node, lowers the quota to what it holds, or lowers the largest
  sandbox (S24) when one request waits that the node can never hold (§16.4). Each unschedulable
  requeue also logs the scheduler's whole message for the operator (§16.11).
  - *Why a cause on the gauge and no new counter:* the operator's remedy differs by cause, so the dashboard must
    tell them apart. A counter of unschedulable refusals would need a history line for each attempt, and the table
    records requests, not attempts (§16.1).
- `orbit_sandbox_queue_oldest_wait_seconds` and the rest are unchanged.
- **Read at every scrape:** `orbit_sandbox_queue_length`, `_oldest_wait_seconds` and `_requested` are read at each
  scrape, by one statement over the `QUEUED` rows alone. Every other capacity series is still kept by each process
  for 30 seconds (`CAPACITY_GAUGES_TTL_MS`), including the cumulative queue series, which lose nothing by lagging.
  - *Why:* with the kept read, a queue shorter than about 30 seconds never showed in `orbit_sandbox_queue_length`,
    and a queue S33 forms when the node is full can be that short. A queue shorter than the scrape interval still
    shows only in `orbit_sandbox_queue_ended_total` and the wait histogram, as any gauge would miss it.

### 16.8 Clients

Every surface that shows a sandbox's state, and what it shows for a queued one. No surface shows how full Orbit Cloud
is.

| Surface | Today | A queued sandbox |
| --- | --- | --- |
| **Web, the session panel's Sandboxes row** (§9; `sandboxRows.ts`) | purpose, a state word, time left or the purge date, Stop while it runs, Delete | State word **Queued**. Where the time left goes: "Waiting for room · position 2 · until 14:32" (local time). **Stop waiting** in Stop's place, which calls the same stop (§16.4). Delete as now. It is listed with the running ones, and the folded header counts it apart: "1 running · 1 queued", "1 queued" with none running |
| **Web, Settings → Sandboxes, the figure** (§9) | "2 running now · 3 cores · adds 3 core-hours an hour" | A queued sandbox adds nothing and is not counted as running. With any queued, the line ends " · 1 waiting for room" |
| **Web, Settings → Sandboxes, this month by sandbox** | "Running · 1h 50m left", "Stopped", "Deleted" | "Queued · position 2", only if the sandbox already has a share this month (a wake). No Stop there; it is under All sandboxes |
| **Web, Settings → Sandboxes, All sandboxes** | state with its reason, time left or purge date, History | Ordered with the running and on-their-way. State **Queued**, reason "waiting for room since 14:02", then "until 14:32". History lines: "Queued for room", and "Started after 12 min in the queue", "Left the queue after 30 min: no room", "Left the queue: stopped" or "Left the queue: too large to fit". **Stop waiting** behind ⋯ with Delete |
| **Web, turning the account's switch off** (§3) | names how many running sandboxes will stop | Counts queued ones with those on their way |
| **Web, macOS, iOS, Android: the conversation** | the tool call's receipt, and each notice as the session's text | The receipt's and the notices' words of §16.5. Nothing new to build: they are text the server wrote |
| **macOS, iOS, Android: sandbox rows and Settings → Sandboxes** | not built (v1.1, §15) | Nothing in v1. When v1.1 builds them, they show a queued sandbox as the web's two rows above do, in the same words |
| **CLI** (`orbit sandbox create`, `wake`, `list`; §7.2) | id and state | §16.5's lines; `list` shows `QUEUED (position 2)` and when it stops waiting; `--json` carries `queuePosition`, `queuedAt`, `queueEndsAt` |
| **Agent tools** (`sandbox_create`, `sandbox_wake`, `sandbox_list`; §7.1) | receipt and list | §16.5's receipt and fields |
| **Admin → Sandboxes** (S24) | the largest sandbox | Nothing: the queue's figures are the operator's, in Grafana (§16.7) |

- **Since S35** no surface shows an end time. The session panel's row reads "Waiting for room · position 2 · since
  14:02" (local time); All sandboxes' reason is "waiting for room since 14:02" with no "until"; the CLI's `list`
  shows "waiting since" (§16.5). History writes no new "Left the queue after 30 min: no room"; a line written before
  S35 keeps those words. "Started after 12 min in the queue" counts hours where it waited hours.
- **Since S33** no surface shows the cause: "Queued for room" is the history line for both (§16.5).
- **Since S37 (`CANCELLED`):** Web, macOS/iOS, and Android show a `CANCELLED` sandbox in a neutral color as
  **"Cancelled"** with its reason (e.g. `"Cancelled: its session ended"`), grouped with `STOPPED` in All sandboxes and
  session sandbox ordering, treated as settled, and with no Wake action. Already-shipped native builds rank an unknown
  state string as running (`groupRank == 0`) and keep polling (`AccountSandboxes.swift` / `AccountSandboxes.kt`), so
  clients should ship with or before the server.
- The web's payloads for these states come from a real apiserver, not from hand-made fixtures.
- *Why "Stop waiting" and not a new action:* it is the stop the row already has, and it does what §16.4 says a stop
  does. A second verb would need a second route.

### 16.9 Data

One migration.

- `ManagedSandboxState` gains `QUEUED`.
- `ManagedSandbox` gains:
  - `requestedAt`: the create call's time, or the latest wake call's. Existing rows get `createdAt`;
  - `queuedFrom?`: the state to go back to; null unless `QUEUED`;
  - `queuedAt?`: when it last entered the queue; null unless `QUEUED`;
  - `queuedMs`: time already spent queued by this request, 0 at each create and wake call;
  - `queueEmptyRefusedAt?`: the first refusal with no other Pod in the namespace (§16.4), cleared by any other
    outcome.

  `stateDeadlineAt` holds the queue's limit while it is `QUEUED`. An index on (`deploymentId`, `state`,
  `requestedAt`) serves the order.
- `ManagedSandboxEvent.kind` gains `QUEUED` and `QUEUE_ENDED`. A `QUEUE_ENDED` line carries `queueOutcome`
  (`STARTED`, `TIMED_OUT`, `CANCELLED`, `CANNOT_FIT`) and `waitedMs`.
- `managed_sandbox_queue`, one row per deployment: `deploymentId`, `retryAt`, `passLeaseUntil?`, `passBy?`.
- The stop reason `NO_CAPACITY` and the code `SANDBOX_NO_CAPACITY` keep their names, so nothing that matches them
  changes.

**S33–S35's migration:**

- `ManagedSandbox` gains `queueCause?`: `QUOTA`, `SCHEDULER` or `BEHIND`, why it is queued now; null unless `QUEUED`,
  set at each entry and by each refused try of a pass.
- A `QUEUED` history line carries `queueCause`, the cause of that request's first entry. Lines written before carry
  none, and are read as `QUOTA`.
- `stateDeadlineAt` is null while `QUEUED` (S35). Rows already queued when the release lands have it cleared by
  the migration, so none of them ends at its old 30 minutes.
- `queueOutcome` keeps `TIMED_OUT` for the lines that carry it; nothing writes it again.
- `sandbox.deadlines.queuedSeconds` leaves the profile (§16.4).

**S37's migrations (two migrations — Postgres `ADD VALUE` cannot share a transaction with rows using it):**

- `2305_managed_sandbox_cancelled_state`: adds `'CANCELLED'` to `managed_sandbox_state`.
- `2306_managed_sandbox_cancelled_backfill`: idempotently reclassifies existing pre-run `FAILED` rows whose
  `failure` matches `<STATE>: stopped (<REASON>) before it first ran.` for a deliberate reason (`AGENT`, `OWNER`,
  `ADMIN`, `SESSION_ENDED`, `ACCOUNT_DISABLED`, `SWITCHED_OFF`, `TURNED_OFF_IN_SETTINGS`) to `CANCELLED` with
  `stop_reason`, clears `failure`, and updates their matching `FAILED` history event to `STOPPED` with `stop_reason`
  while leaving fault rows untouched.

### 16.10 Acceptance

§12.15 lists what must hold. These specs prove it; each pg spec runs against PostgreSQL with a fake Kubernetes client
whose quota refuses by size, as `sandbox-lifecycle.pg.spec.ts` refuses today.

| Spec | Proves |
| --- | --- |
| `sandbox-queue-state.pg.spec.ts` | §16.1: a quota refusal at the volume, the unpack Pod, the run Pod and a wake's Pod each gives `QUEUED` with the right `queuedFrom`; what each holds (no Pod; a volume only if it had one); the return to the state it left with a fresh deadline; `stopsAt` counted from `RUNNING`; no run row and no core-hours for the wait; the `QUEUED` and `QUEUE_ENDED` lines; `orbit_sandbox_reserved` and the runner's `SANDBOX` reason leaving it out |
| `sandbox-queue-order.pg.spec.ts` | §16.2: three accounts' requests of one size start in the order asked; a later 1-core request starts while an earlier 4-core one waits; a later request that is no smaller is queued at the call and never starts first; a sandbox queued a second time keeps its place; positions |
| `sandbox-queue-retry.pg.spec.ts` | §16.3: each kind of release makes a pass due in its own transaction; the 30-second pass finds room no event announced; two workers on one database make one pass at a time and start each sandbox once, in order; a holder killed after making a Pod and before moving the row is finished by the next pass; the lease runs out; the webhook admits, and the sweep keeps, a queued row's expected Pod |
| `sandbox-queue-limit.pg.spec.ts` | §16.4: at 30 minutes in all a create is `FAILED` `SANDBOX_NO_CAPACITY` with no PVC and its reservation released, and a wake is `STOPPED` `NO_CAPACITY` with its PVC; the clock does not start again on a second entry; deliberate stops (agent/owner stop, session end, account disabled, switches) end a queued create as `CANCELLED` with `stopReason`, a `STOPPED` history line, `QUEUE_ENDED (CANCELLED)`, and released PVC/reservations, while a queued wake ends `STOPPED` (`delete` still `PURGED`); cannot-fit ends on the second lone refusal and not on the first; creates and wakes past two are accepted and queued; twenty concurrent creates against a full quota leave at most 2 queued or running; a queued sandbox is not recycled |
| `sandbox-queue-wire.pg.spec.ts` | §16.5: the receipt at both doors when queued at the call and when not; the list fields; each notice's words, sent once; no figure of the quota in any body or notice |
| `sandbox-queue-canary.pg.spec.ts` | §16.6: a canary the quota refuses leaves readiness "waiting for room" and creates queued, not refused; when room frees the canary's Pod is asked for before any sandbox's, and the queue starts after it passes; a failed canary and a breach refuse at once and hold the queue; a new apiserver on a full pool does not refuse `SANDBOX_NETWORK_UNPROVEN`; a limit reached under a real refusal ends with that refusal's code |
| `sandbox-queue-kvm-canary.pg.spec.ts` | §16.6: freed room with a Linux sandbox queued and every canary due goes to the Linux canary, then the queued sandbox, and the Android and Windows canaries wait without a failure or a refusal and pass once there is room; a queued Windows sandbox waits for its own canary and no Android one; a new apiserver queues the creates of profiles not yet tested; a sandbox that does not fit, or Linux ones held by a real refusal, hold back no KVM canary |
| `sandbox-queue-kvm-slots.pg.spec.ts` | The decision of 2026-12-22, §16.2 and §16.11: an account with three Linux sandboxes running is given a Windows and an Android one; the next of each, with no quota room or with quota room and no KVM slot, is `QUEUED` with a position, makes no Pod while no slot is free, holds back no Linux sandbox that fits, can be cancelled, and starts by itself when room frees; the two kinds share the slots in the order of asking; a KVM canary due with no slot free waits |
| `capacity-metrics.spec.ts` and its pg spec | §16.7: every series, the histogram's buckets, and `orbit_sandbox_reserved` without queued compute |
| `sandboxRows.test.ts` and the Settings page's tests, on payloads captured from a real apiserver | §16.8's web rows |
| runner-go: `sandbox_cli_test.go` and the tool contract tests | §16.5's CLI lines, help and schema |

Existing specs change with it: the no-capacity cases of `sandbox-lifecycle.pg.spec.ts` and
`managed-sandbox-capacity.pg.spec.ts` (an ending at once becomes a queue, then the same ending), and
`managed-sandbox-admission.spec.ts` (a queued row's Pod). §12.7 holds as it reads, with queued sandboxes counted
among the running.

**S33–S35's specs.** The fake Kubernetes client (`test-support/fake-kube-client.ts`) learns to leave a Pod pending
with a `PodScheduled` condition of a given reason, message and transition time, then to place it; to leave a placed
Pod's containers waiting with a given reason; to hold events for a Pod and answer `list` with a field selector, or
refuse it 403; and to honour a delete's `uid` precondition.

| Spec | Proves |
| --- | --- |
| `sandbox-queue-unschedulable.pg.spec.ts` (new) | §16.11: the fake reports the unpack Pod `Unschedulable` ("0/1 nodes are available: 1 Insufficient cpu."); at 10 s the row is still `UNPACKING`; at 30 s the Pod is deleted with its `uid` as precondition and the row is `QUEUED` with `queuedFrom` `UNPACKING`, `queueCause` `SCHEDULER`, its volume and reservation kept, one `QUEUED` line with that cause and one notice; the fake then places the next Pod, and the sandbox goes on to `RUNNING` with a `QUEUE_ENDED` line `STARTED` whose wait includes the unscheduled 30 s. The same for the run Pod in `STARTING` and in `WAKING` (a wake keeps its volume and is not purged). A Pod `Unschedulable` and placed at 20 s is never queued; `SchedulingGated` is not queued and fails at the deadline quoting it. The requeue sets no `retryAt`. In one pass, a `SCHEDULER` request given its Pod skips later requests no smaller and not smaller ones. A pass that finds a queued row's leftover Pod unschedulable deletes it and leaves the row queued. Two workers judging one Pod delete it once and move the row once; a worker killed between the delete and the move leaves a row that makes its Pod again. A lone unschedulable Pod twice, 30 s apart, does not end the request, and it is still `QUEUED` at 10 minutes; a lone quota refusal, then a lone unschedulable Pod, then a lone quota refusal 30 s later does not end it either (the unschedulable result cleared `queueEmptyRefusedAt`), while two lone quota refusals 30 s apart still end it `CANNOT_FIT`. A canary Pod unschedulable for 30 s leaves readiness "waiting for room", and creates are queued. No notice, receipt or list names the cause |
| `sandbox-stuck-reason.pg.spec.ts` (new) | §16.12: a placed unpack Pod stuck in `ContainerCreating` with a `FailedAttachVolume` warning fails at its deadline with "Kubernetes' latest warning was FailedAttachVolume: …", the volume named "its volume"; the same for a run Pod in `WAKING`, which keeps its PVC; an unpack container in `ErrImagePull` fails at the pull ceiling quoting `ErrImagePull` and its message, with the deployment's registry address taken out and a public image's reference kept; a Pod with only a `Pulling` event quotes that event; a Pod with no condition, status or event says Kubernetes gave no reason, and so does one whose events `list` is refused 403, without delay; the failure is written the same by an apiserver that never stepped the row before; no failure says "pulling its image" otherwise; a 1,000-character message is cut to 300 with "…" |
| `sandbox-stuck-reason.spec.ts` (new) | §16.12's cleaning function on messages captured in the lab: no IP address, `host:port`, node name, cluster DNS name or volume handle survives, the agent's own `imageRef` does, and the length rule holds |
| `sandbox-queue-limit.pg.spec.ts` (changed) | §16.4 since S35 and S37: a create and a wake queued for 3 hours are still `QUEUED` with a null `stateDeadlineAt`, and start when room frees; nothing writes `TIMED_OUT`; a row queued before the migration loses its deadline; a profile naming `sandbox.deadlines.queuedSeconds` is refused in §16.4's words; deliberate stops of queued creates end `CANCELLED` with `stopReason` and `STOPPED` history (`QUEUE_ENDED (CANCELLED)`), while queued wakes end `STOPPED`. Its cannot-fit, cap and recycle cases stay |
| `sandbox-queue-wire.pg.spec.ts`, `sandbox-queue-canary.pg.spec.ts` (changed) | §16.5 since S35: no `queueEndsAt` in any body, and the new receipt, CLI and notice words; no notice for a limit; §16.6's limit-under-a-real-refusal case replaced by a request that waits through it |
| `capacity-metrics.spec.ts` and its pg spec (changed) | §16.7: `orbit_sandbox_queue_length` by `cause`, and the histogram's buckets to 8 h |
| `sandboxRows.test.ts`, the Settings page's tests, runner-go `sandbox_cli_test.go` and the tool contract tests (changed) | §16.8 and §16.5 since S35: "since", never "until"; `queueEndsAt` gone from the schema and `--json` |
| the manifest's Role (`deploy/managed-runner/sandbox/manager-rbac.json`) | §4.1: `events` with `list` only. In the lab, `kubectl auth can-i list events` as the manager's identity in `orbit-cloud-sandboxes` is yes, and `watch events`, `get events`, `create events` and `list events` in `orbit-cloud` are no |

**The lab step (S33).** In the k3s lab, single node, with the sandboxes' quota not full:
1. Fill the node's CPU from outside the sandboxes' namespace: a Deployment of `pause` Pods in a namespace of its own
   whose CPU requests take all but 0.5 of a core of the node's allocatable CPU (`kubectl describe node` gives what
   is already requested). The quota sees none of it.
2. Create a sandbox of 1 core with `sandbox_create`. Its unpack Pod is `Pending`, `PodScheduled` `False`,
   `Unschedulable`, "Insufficient cpu". Within a minute `sandbox_list` shows it `QUEUED` (position 1), the session has
   the queued notice, the unpack Pod is gone, its PVC is there, and the operator's log has the scheduler's message.
   Settings → Sandboxes shows it queued, with no cause.
3. Scale the filler to 0. Within a minute the sandbox is `UNPACKING`, then `RUNNING`; the running notice says how
   long it waited; its history has `QUEUED` (cause `SCHEDULER`) and `QUEUE_ENDED` `STARTED`.
4. Fill the node again, and wake a stopped sandbox: it is `QUEUED` from `WAKING` with its volume, and runs once the
   filler goes.
5. With no other sandbox in the namespace, fill the node so that not even 1 core is left, and create a sandbox
   of 1 core: it is `QUEUED` and stays `QUEUED` past 2 minutes (no cannot-fit ending for the scheduler's refusals,
   §16.4), with `orbit_sandbox_queue_length{cause="scheduler"}` at 1, and it runs when the filler goes.

The evidence is each step's `sandbox_list`, `kubectl get pod -o yaml` of the pending Pod, and the history lines, cited
as tool calls.

### 16.11 An unschedulable Pod (S33)

**Decided by the owner on 2026-12-05; not built.** A Pod the quota admitted may still find no node with room: the
node also holds the runners and the cluster's own Pods, and the quota is not the node's room (§5). Before S33 such a
Pod waited out its state's deadline and failed. Now it joins the queue as a quota refusal does. Each rule is followed
by its reason.

**What counts as unschedulable.** All of these, read from the Pod the step already gets:
- `spec.nodeName` is empty, and the Pod has no `deletionTimestamp`;
- `status.conditions` holds `type: PodScheduled`, `status: "False"`, `reason: "Unschedulable"`;
- that condition's `lastTransitionTime` is **30 seconds** or more before now.

Any other reason on a `False` `PodScheduled` (`SchedulingGated`, `SchedulerError`), and a Pod with no such condition
at all, is not no room: it is a stuck Pod, and fails at its deadline with that reason (§16.12).
- *Why the condition and not the message:* `Unschedulable` is the scheduler's one fixed word for "no node can take
  this Pod now". Its message ("0/1 nodes are available: 1 Insufficient cpu.") is for people, changes between
  releases, and would have to be parsed. Every cause behind that word is a wait for room: too little CPU, memory or
  Pods on the node, or a node cordoned or tainted by the operator. Queued, each starts when the node takes it again.
- *Why 30 seconds:* the scheduler marks a Pod `Unschedulable` after one failed try, then tries again whenever the
  cluster changes (a Pod deleted, a node updated), after a backoff of 1–10 s, and at the latest 5 minutes on. A Pod
  made just as another sandbox's Pod is going is often refused once and placed seconds later: a terminating Pod's
  requests count on the node until it is gone, and a run Pod has 30 seconds of grace (§4.3). 30 seconds covers that
  hand-over and several retries. Judged too early, the cost is small: the Pod is made again at the next pass. The
  figure is a constant beside the cannot-fit rule's 30 seconds (`SANDBOX_QUEUE_CANNOT_FIT_AFTER_MS`), not a profile
  value: like that one it follows from how Kubernetes behaves, not from the deployment.
- *Why `lastTransitionTime`:* the condition stays `False` from the first failed try until the Pod is placed, so its
  transition is when the Pod first had no room, whichever apiserver looks. It is Kubernetes' clock against the
  apiserver's; a skew of seconds moves the moment, not the verdict.

**Which states.** `UNPACKING` (the unpack Pod), `STARTING` and `WAKING` (the run Pod): every step of a row in one of
them that reads its Pod checks this first, on whichever apiserver steps the row (every 5 seconds, §6), and the
state's deadline (5 minutes or more) is always later. The canary's Pod is read the same way (§16.6). `PROVISIONING`
has no Pod; `SEEDING`, `RUNNING` and `STOPPING` have a Pod that was placed.
- *Why in the row's step and not only in a pass:* a new request the gate lets by makes its Pod at once (§16.3), and
  it can be unschedulable as well as one a pass made.

**What it reads, and the Role.** Only the Pod, by `get`, which the manager's Role already allows (§4.1). S33 adds no
Role rule, no ClusterRole rule and no read of a node: Orbit reads no node's capacity or allocatable but the KVM Node's
count of slots (below), which the kinds' readiness already reads, and no figure of the scheduler's message reaches
any Orbit surface. That message goes only to the operator's log. (S34 adds a Role
rule, `events: list`, for a reason of its own, §16.12.)

**A KVM slot is asked about before the Pod is made** (2026-12-22). An Android or Windows Pod needs one of the KVM
Node's slots (`devices.kubevirt.io/kvm`), a count their readiness already reads from the Node every minute. Just
before such a Pod is asked for, by a row's step, a queue pass or a canary, the manager compares that count with the
Pods in the namespace, pending ones included, that ask for a slot on the Node. With none free, no Pod is made: the row is `QUEUED` at once with cause `SCHEDULER`, or stays so, and a canary waits for
room as §16.6 says. A release makes a pass due as for any room (§16.3).
- *Why not leave it to the scheduler, as for CPU:* each pass would make a Pod for the scheduler to refuse 30 seconds
  later, and the next pass is due by then. A sandbox waiting for a slot would read `STARTING` for most of its wait,
  and its Pending Pod would hold 2 CPU and 8 GiB of the quota that a Linux sandbox could use. With two slots and no
  limit per account, that wait is ordinary.
- *What it does not see:* a slot held from outside the namespace (an image bake), or a Node that cannot be read. The
  Pod is then made, and the scheduler's `Unschedulable` queues it by the rules here. So does a Node with a free slot
  and too little CPU or memory.

**What the row does,** in this order:
1. **The Pod is deleted by name,** with no grace, and with the `uid` it was judged on as the delete's precondition.
   A 404, or a 409 for the precondition, means another step got there first: the step reads the row again and ends.
   - *Why the `uid`:* the Pod's name is fixed by the row, so a later pass or another apiserver may already have made a
     new Pod under it. Only the Pod that was judged is deleted.
   - *Why delete it rather than leave it pending:* a pending Pod holds its share of the quota, which a smaller queued
     request could use; the scheduler would place it whenever the node had room, passing whatever §16.2's order says;
     and it would still run into its state's deadline.
   - *Why no grace:* it never ran.
2. **The row moves to `QUEUED`** by compare-and-set from the state it is in, as a quota refusal of a Pod moves it
   (§16.1): `queuedFrom` is that state, `queuedAt` is now, `queueCause` is `SCHEDULER` (§16.9), its reservation and
   `podName` stay, and its volume is kept: a create's from `PROVISIONING`, a wake's own. The time its Pod waited
   unscheduled (from the Pod's `creationTimestamp`) is added to `queuedMs`, so the running notice's "waited" and the
   histogram (§16.7) count it as waiting for room, and, until S35 is built, so do the 30 minutes in all. If this is
   the request's first entry into the queue, it writes the `QUEUED` history line (cause `SCHEDULER`) and, when the
   receipt said `RESOLVING` or `WAKING`, sends §16.5's notice. A second entry writes nothing.
3. **The operator's log** gets one line: the sandbox, the Pod, the state, and the scheduler's whole message.

An apiserver killed between 1 and 2 leaves the row in its state with no Pod. Its next step asks for the Pod again,
through the gate, which is a fresh try: nothing is lost, and nothing is left behind. A row that another step has moved
in between (a stop, a delete) fails the compare-and-set, and its Pod is gone, which that step wanted anyway.

**The requeue makes no pass due.** It gives back quota room but no room on the node, so `retryAt` (§16.3) is left as
it is, and the 30-second pass tries again.
- *Why:* a pass 3 seconds on would make the same Pod for the scheduler to refuse again.

**How it fits the rest of §16.**
- **One refusal, two causes.** An unschedulable Pod is a refusal of compute of that size, as a quota refusal of a Pod
  is. Wherever §16.2–§16.4 say "refused", they mean either.
- **The gate** (§16.2) is unchanged: a request queued with cause `SCHEDULER` is an earlier queued request for compute,
  and a later one no smaller joins the queue without asking.
- **The skip** (§16.2) needs one addition, because the scheduler answers 30 seconds after a pass has moved on. In a
  pass, a request whose `queueCause` is `SCHEDULER` is presumed refused once it is given its Pod: later requests that
  are no smaller are not tried in that pass. A smaller one still is.
  - *Why:* without it each pass would make a Pod for every queued request when only the first can be judged, and the
    node's refusals would cost one Pod per request every pass instead of one per distinct size, as the quota's do
    (§16.3). If the first does fit, the others are tried at the next pass, at most 30 seconds later.
  - *The order among Pods made in one pass:* at one priority the scheduler tries pending Pods in the order they were
    made, which in a pass is the order of asking, so an earlier request is placed before a later one of its size.
- **Passes, leases and the handover** (§16.3): the requeue asks Kubernetes for nothing, so it needs no lease: like a
  deadline, it is one row's move by compare-and-set on whichever apiserver steps the row. A pass that reaches a
  queued request whose Pod is already there (the handover case of §16.3) moves the row only if that Pod is not
  unschedulable by the reading above; if it is, the pass deletes it as in step 1, leaves the row queued, and counts
  it a refusal for the skip. The webhook and the sweep already treat a queued row's Pod as expected.
- **Cannot fit** (§16.4) stays a quota-only rule: an unschedulable Pod never counts toward it, even alone in the
  namespace, and it clears a lone quota refusal noted before it. A request the scheduler refuses waits until room
  frees or it is cancelled. *Why:* on .3 the node is shared with the runners, so a lone sandbox with no room on the
  node is the common case, and ending it would be the failure S33 queues. A sandbox too large for the node is
  bounded by the largest-sandbox setting (S24), which the operator keeps within the node, and shows on Grafana as
  queue length with cause `scheduler` and a climbing oldest wait (§16.4, §16.7).
- **The canary** (§16.6): an unschedulable canary is waiting for room, as §16.6 says.
- **What callers see** (§16.5, §16.8): the same as for a quota refusal. Only the operator sees the cause (§16.7).

**The incident it answers.** Under S33, sandbox `660217e1` of 2026-12-04 would have been `QUEUED` 30 seconds after
its unpack Pod was made, with its volume kept, and would have started when .3 had room, with the scheduler's message
in the operator's log. That holds whether or not another sandbox's Pod was in the namespace: an unschedulable Pod
never ends its request by cannot-fit (§16.4), so it waits however long the runners hold the node, until it is
stopped or its session ends.

### 16.12 A stuck Pod's reason (S34)

**Decided by the owner on 2026-12-05; not built.** A Pod that is placed but does not start, or is held by something
other than room, still fails at its state's deadline (§6): an unschedulable Pod is the only one S33 queues. What
changes is the failure's words: they quote Kubernetes' own reason, not Orbit's guess.

**When.** `UNPACKING`, `STARTING` or `WAKING` reaches its deadline, or `UNPACKING` its pull ceiling (§4.5), while the
state waits on its Pod. Where it waits on a step of Orbit's own (the previous attachment to go, an earlier Pod to go,
the supervisor to prove its egress), the failure keeps today's words for that step. `PROVISIONING` is unchanged.

**Where the reason comes from.** Read from Kubernetes at that moment by the apiserver that writes the failure, in this
order; the first that applies is quoted:
1. **No Pod.** If Kubernetes refused to make it (not for the quota), its answer: "Kubernetes refused its Pod:
   <message>". Otherwise: "its Pod was not there".
2. **Not placed** (`spec.nodeName` empty): the `PodScheduled` condition's reason and message: "its Pod was not placed
   on a node: Kubernetes said <reason>: <message>". With no such condition: "its Pod was not placed on a node, and
   Kubernetes gave no reason".
3. **Placed, and a container waits for a reason of its own:** the first container, init containers first, whose
   `state.waiting.reason` is anything but `ContainerCreating` or `PodInitializing` (`ErrImagePull`,
   `ImagePullBackOff`, `CreateContainerError`, `RunContainerError`, …): "its <container> container did not start:
   Kubernetes said <reason>: <message>".
4. **Placed, and its containers are only being made** (`ContainerCreating`, `PodInitializing`, or no status yet): the
   Pod's latest event of type `Warning`, or with none its latest event of any type: "its Pod was on a node and its
   containers had not started: Kubernetes' latest warning was <reason>: <message>" (for example `FailedAttachVolume`
   or `FailedMount`), or "…: Kubernetes' latest event was <reason>: <message>" (for example `Pulling`). With no event:
   "its Pod was on a node and its containers had not started, and Kubernetes gave no reason".

The clause takes the place of "it was …" in the deadline's frame, which is otherwise unchanged: "UNPACKING did not
finish within its deadline of 5 min 12 s for 120 MB of compressed image, at 2026-12-04T23:25:41Z: its Pod was on a
node and its containers had not started: Kubernetes' latest warning was FailedAttachVolume: AttachVolume.Attach
failed for volume "its volume" : rpc error: code = DeadlineExceeded desc = context deadline exceeded." The pull
ceiling's "its image was not pulled within 5 min (…)" and the at-once "its image cannot be pulled (…)" put the
same clause in their parentheses.
- *Why this order:* each step is the earliest point the Pod stopped at, and Kubernetes says the most precise thing
  there. A container's waiting reason is about that container; an event is the only place a volume's attach or mount
  failure is told (the container says only `ContainerCreating`).
- *Why the latest event of any type when there is no warning:* a slow but healthy pull has only `Normal` events
  (`Pulling`), and that is what the 2026-12-04 failure should have said had it been a pull. "Pulling its image" is no
  longer Orbit's own words for a container with no status; it is said only when Kubernetes' event says so.
- *Why read at the failure, not kept from the steps:* today's note lives in one apiserver's memory, so the apiserver
  that ends a row may have none, or an old one, and it was a guess. Read at the failure, the events are still there
  (Kubernetes keeps them an hour), and the reason is kept in `failure` for as long as the row lives, long after the
  events and the Pod are gone. Steps do not read events, so the cost is one list per failure.

**The events read.** One `list` of the core group's events in `orbit-cloud-sandboxes`, with the field selector
`involvedObject.uid=<the Pod's uid>`; the latest is the one with the greatest `series.lastObservedTime`, else
`lastTimestamp`, else `eventTime`. The Role gains `events: list` (§4.1), and nothing else: no watch, no get, no create,
and no ClusterRole rule. If the list is refused (an older Role) or fails, the clause says Kubernetes gave no reason,
the error goes to the operator's log, and the failure is not delayed.
- *Why a rule is needed:* a volume's attach and mount failures are only in events; the Pod's status does not carry
  them. Reading them is the one new right, and it is in the sandboxes' namespace only.

**Length.** The quoted part is the reason, kept only if it is one word of letters of at most 64 characters, and the
message, trimmed with each run of white space made one space. Together they are at most **300 characters** after the
cleaning below; a longer one is cut at the last space before it, and ends with "…". The whole `failure` stays under
600 characters.
- *Why 300:* the scheduler's and the kubelet's messages run from 80 to 250 characters (an attach failure with its
  volume handle and its RPC error is the longest seen), so most are kept whole, while the failure stays one line a
  notice and a Settings row can show.

**No secret and no address inside the cluster.**
- *No secret can be in it:* a sandbox's Pods carry no Secret volume, no variable from a Secret, no service-account
  token and no pull secret, and the webhook refuses any Pod that does (§4.1). Kubernetes never writes a Secret's
  data into a status or an event.
- *What is taken out,* by one function before anything is quoted, in this order:
  - the node's name (`spec.nodeName`, and the event's `source.host`) becomes "the node";
  - the row's own `imageRef`, which the agent wrote, is kept as it is; the default image's reference, which names
    the deployment's registry, becomes `orbit-sandbox`;
  - every other URL, `host:port`, IPv4 and IPv6 address (with its port), and name ending in `.svc`, `.cluster.local`,
    `.local` or `.internal`, becomes "[address]";
  - the volume's own names (its PersistentVolume, `pvc-<uuid>`, and its CSI and RBD handles) become "its volume".
- *How it is held:* that function is unit-tested on messages captured in the lab, one of each case above (an
  `Unschedulable` condition, `FailedAttachVolume`, `FailedMount`, `FailedCreatePodSandBox` with its network
  addresses, `ErrImagePull` from the deployment's registry and from a public one), and §16.10's specs check that no
  failure and no notice carries an IP address, a `host:port`, the node's name or a cluster DNS name. Kubernetes'
  whole text goes to the operator's log, as the quota's does (§5).
- *Why take them out though the failure is the account's own:* the cluster's addresses and names are the operator's,
  and §5 already keeps the quota's figures out of every Orbit surface for the same reason.

### 16.13 A full storage budget deletes the oldest stopped sandboxes (2026-12-15)

**Decided by the owner on 2026-12-15.** On 2026-12-14, 69 stopped sandboxes held 1023 GiB of the 1 TiB
`requests.storage`, so every new sandbox's volume was refused and waited in the queue until its landing step gave up.
Since this decision a full storage budget resolves itself: older stopped sandboxes are deleted instead of new ones
waiting for room. So S13's 30 days is the most a stopped sandbox is kept, not a promise.

- **When.** Only when the quota refuses a sandbox's **volume** (its PVC in `PROVISIONING`, at its step or in a queue
  pass) and every resource the refusal names is `requests.storage` or `persistentvolumeclaims`. A refused Pod, or a
  volume refused on anything else, deletes nothing: deleting a stopped sandbox's volume gives back neither.
- **How much.** The refusal's own figures (`requested`, `used`, `limited` of each resource it names) say how far over
  the volume is. The manager reads them from that answer only; it still never reads the quota (§5), and no figure
  reaches any Orbit surface. Volumes Kubernetes may still count are taken off what is needed: those of the
  deployment's sandboxes purged in the last 30 seconds (the quota takes a moment to count a deleted claim out), and
  those of purged sandboxes whose claim deletion Orbit has not seen through. A request that is refused again while
  the room made for it is on its way therefore deletes nothing more; one refused 30 seconds later (should the quota
  still not have counted) may. The price is a wait, never a deletion: when another request has already used that
  room, a request refused within those 30 seconds gets its room from the first queue pass after them.
- **Which.** The deployment's kept sandboxes of any account that hold no compute and name no Pod (`STOPPED`, or
  `FAILED` after it had run), oldest last stop first, until what they free covers what is needed in every resource
  named. Running, waking, stopping, starting and queued sandboxes are never deleted (a queued wake keeps its volume),
  and neither is a sandbox that names a Pod. When even all of them would not be enough, none is deleted, and the
  request waits in the queue as before (§16.4). That is judged as if the volumes still going were already counted
  out, so they never make a request that cannot fit look as if it could: where Orbit cannot tell, it deletes less.
- **As a purge.** Each becomes `PURGED` with purge reason `RECYCLED`, its line of history saying "recycled to make
  room for a new sandbox", in a transaction under its account's lock (the same transition `sandbox_delete` makes);
  once that has committed its claim is deleted with no Pod started, and its RBD image with it, exactly as after a
  delete (§6). Its session and its owner see it as any other purged sandbox (§5's recycled case). Each deletion is a
  warning in the operator's log naming the sandbox, its account, its size, its last stop and the sandbox it made room
  for.
- **Concurrency.** The whole choice runs in one transaction holding a per-deployment advisory lock
  (`SANDBOX_ROOM_LOCK_NAMESPACE`), taken before any account's lock, and nothing that holds an account's lock waits
  for it. Two volumes refused at once are served one after the other: the second sees the first's deletions as room
  on its way and deletes only what it still needs. A queued request ahead of the refused one waiting for its volume
  is counted with it, when they fit together, so the room made is not taken by the request ahead.
- **Then.** The refused sandbox is queued (`QUOTA`) as before. Giving back the deleted volumes' disk makes a queue
  pass due 3 seconds on (§16.3), which gives it its volume.
- *Why the refusal's figures and not one at a time:* deleting one sandbox and asking again cannot tell a request that
  would fit after two deletions from one that never fits, and every refusal while the quota catches up would delete
  another. *Why oldest last stop of any account:* the owner chose it; it is the order S13's purge already follows.
## S36: Worktree mount

The owner confirmed this decision as S22 in the [mount plan](sandbox-worktree-mount-plan.md#11-the-text-as-the-owner-confirmed-it)
(rulings `358cUgJGlWXqhSAHfLmWE` and `358rpNTTgA9GOMle4u9f6`). S36 is its number here. Its "What it shows", "What
this exposes" and "Ruled out" follow the owner's decisions of 2026-12-09 (write-behind and read-only git; the plan's
§7 C11 and C14). Its "Opt-in (a)", "What this exposes" and "When it ends" follow the owner's decision of 2026-12-30
(ruling `35NNj32BKxqPOO2ZU6FhB`): Orbit connects the files of a session's own preview again, and a failed run does not
cut them off.

> **S36 — Getting code in, with a mount (amends S3).** As S3 (`seed: checkout` at create, `orbit sandbox cp` both
> ways), and also a **mount**: a session can mount its own worktree into a sandbox, at `/mnt/worktree`. Commands in
> the sandbox then read and write the worktree's files directly, on the session's runner, over the sandbox's exec
> connection. It is not a copy and not a sync.
>
> - **Opt-in (a).** Off by default. A session turns it on per sandbox or per call, read-write or read-only. **One
>   exception, for a session's own preview.** Once a session on an Orbit Cloud runner has turned on a standing read-only
>   mount, Orbit itself makes that mount again, read-only and with the same excludes, for a preview that only the owner
>   can open and whose saved command uses the worktree: after the sandbox was woken, and after the mount was lost, as in
>   a runner restart. It makes none for any other session, on any other runner, or read-write.
> - **What it shows (f).** Every file and directory in the worktree, ignored files included. The worktree's own `.git`
>   is a read-only, filtered view: its `HEAD`, index, refs and objects, and a configuration without credentials,
>   includes or program-running keys, with no hooks. `git status`, `git diff` and `git log` work; a git command that
>   changes the repository fails. Every other `.git`, at any depth, and any repository inside the worktree are not
>   shown at all. A per-mount exclude list can hide more. Nothing outside the worktree can be reached through it.
> - **What it cannot change (b).** Engine and agent configuration is read-only through the mount: `.claude/`,
>   `.mcp.json`, `CLAUDE.md`, `CLAUDE.local.md`, `AGENTS.md`, `AGENTS.override.md`, `GEMINI.md`, `.agents/`,
>   `.codex/`, `.cursor/`, `.cursorrules`, `.gemini/`, `.kimi/`, `.kimi-code/`, `.opencode/`, `opencode.json`,
>   `opencode.jsonc`, `.dsh/`, `.antigravity/`, `.orbit/`; git hooks and git's own files (`.husky/`, `.githooks/`,
>   the repository's hooks directory, `.gitmodules`); hook managers' files (`lefthook.yml`, `.lefthook.yml`,
>   `lefthook-local.yml`, `.pre-commit-config.yaml`, `.overcommit.yml`); what runs when a folder is opened
>   (`.envrc`, `.vscode/`, `.idea/`, `.devcontainer/`, `.mise.toml`, `mise.toml`); and CI (`.github/workflows/`,
>   `.github/actions/`, `.gitlab-ci.yml`, `.circleci/`, `.buildkite/`, `azure-pipelines.yml`). These names are
>   read-only at any depth and in any spelling the runner's file system treats as the same name. The owner cannot
>   lift this per mount.
> - **Plan and approval modes (c).** A session in Plan mode, or in a mode where edits are not approved automatically
>   (Default, Don't Ask), gets only a read-only mount, for as long as it is in that mode.
> - **Who can write (d).** Any session of the account can run commands in the sandbox (S9), and so can the owner's
>   terminal. All of them can read and write the mounted worktree, and their writes are accepted.
> - **No undo (e).** There is no guard against mass deletion. `rm -rf /mnt/worktree` deletes untracked and ignored
>   files with no undo, and the next turn-end commit records the deletion of tracked files.
> - **Disk (g).** The runner keeps a free-space floor. Below it, a write through the mount fails with "no space left".
>   Each mount also has caps on how much it can add.
> - **What this exposes.** Untrusted root code in the sandbox can change the worktree. What it writes may be run by the
>   session's engine on the runner without a human step (outside the denied paths above). It may be committed by the
>   turn-end auto-commit and land. It may run on the user's machine. Secrets in the worktree, such as `.env`, are
>   readable by it, and since the sandbox reaches the public internet, it can send them anywhere. What it writes is
>   also read by the session's agent, so it can carry instructions meant to steer the agent. The mount is slower than
>   the sandbox's own disk: a change is answered once the sandbox has queued it and reaches the runner behind it, a
>   command's exit waits until its changes are on the runner (5,000 small files take seconds; a 100 MiB write takes
>   about twice as long as on the sandbox's disk), and a first read waits for its bytes at the link's rate. Bulk file
>   generation and large writes belong in the sandbox's local directories, whose contents never reach the worktree.
>   While Orbit keeps a preview's mount, the programs in that sandbox and the account's other sessions can go on reading
>   those files through it, also with nobody at work in the session.
> - **Where.** From a Cloud session and other Linux runners. By the owner's decision, mounts from a Mac are not
>   supported for now. A registered Windows machine refuses the mount until the Windows runner is released.
> - **When it ends.** When somebody unmounts it, when the sandbox stops, or when the session ends. The read-only mount
>   Orbit keeps for a session's own preview (a) also stays after a run that failed, that was stopped or that lost its
>   runner, until the owner ends or completes the session or moves it to Trash, or its task is done or cancelled. An
>   unmount somebody asked for ends that too: Orbit makes the mount again only once the session has mounted it again.
> - **Ruled out.** A mount of any directory other than the session's own worktree; a mount with no session (the
>   owner's own shell, S17); a writable `.git`, and any git write passed on to the runner.

### The mount as built

- Linux runners, including Cloud sessions, serve the mount on this revision. A Mac refuses before serving anything
  and reports “Mounts from a Mac are not supported yet.” Windows still refuses pending the Windows runner release.
- `sandbox_create` and `sandbox_wake` can request a standing mount. `sandbox_mount` attaches to a running sandbox.
  `bg_run {sandbox, mount}` can request a mount for the call, released when the last per-call holder ends.
  The apiserver allows one mount per sandbox. Only the mounting session can reattach it.
- The runner serves FUSE over the existing sandbox exec relay, or, for an Orbit Cloud runner where the profile's
  `sandbox.mountDirect` is on, over a direct TLS connection to the sandbox's run Pod that falls back to the relay
  when it drops ([plan §6.13](sandbox-worktree-mount-plan.md#613-the-direct-path-a-cloud-runner-straight-to-the-sandbox-t1)).
  It filters and checks paths and enforces permission mode on writes. On a read-write mount the daemon writes
  behind: it answers a change once journalled (2,000 changes or 64 MiB) and the runner applies the journal in order;
  a command's exit is reported only after its changes are applied, and the command's output names those the runner
  refused or never got ([plan §6.4.7](sandbox-worktree-mount-plan.md#647-write-behind-w3-w4-adopted-2026-12-09)).
  The daemon can resend in-flight mutations only on a successful reattach to the same live runner mount, where
  request IDs prevent a second application. On a runner restart or after 60 s without reattach, requests fail
  and in-flight mutations are never replayed on a new mount.
- The worktree's own `.git` is a read-only, filtered view: `git status`, `git diff` and `git log` work in the
  sandbox, and every git write fails with "Read-only file system".
- On Linux the runner keeps at least 4 GiB or 5% of the worktree filesystem free, whichever is greater. Each mount
  has a net growth cap of 10 GiB and a net creation cap of 250,000 entries. The turn-end auto-commit disables
  Git hooks after a read-write mount was attached during that turn.
- With a healthy relay, watched changes on Linux are visible within 2 s, subject to the
  [freshness exceptions and pre-command barrier](sandbox-worktree-mount-plan.md#638-the-change-stream-and-the-staleness-bound).
  When the relay stalls, operations that require fresh runner data wait. The daemon answers `GETATTR` on the
  mount root from cached attributes even past the 750 ms freshness limit, so new sandbox processes can still start.
- FUSE files cannot be memory-mapped under gVisor. Binaries, shared libraries, caches and build outputs belong on
  the sandbox volume, including any worktree-relative local directories configured for the mount.

See the [operator runbook](sandbox-operations.md#worktree-mounts) and the
[agent guide](agent-tools-guide.md#worktree-mounts).
