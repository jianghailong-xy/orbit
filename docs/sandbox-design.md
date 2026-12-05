# Orbit Cloud sandboxes: design (v1)

**Status:** **decided** (owner, 2026-12-01): S1 = A; S2–S7 as recommended; S8; after the first review, S9–S13; then
S14 and S15; after the second review, S16–S18; on 2026-12-03, S19–S21 (Settings → Sandboxes); on 2026-12-04, S22 (the
kept limit) and S23–S25 (a sandbox's size). **v1 is built**, and switched on on production (.3) since 2026-12-02
([deployment record](managed-runner-k3s-xfs-deployment.md#sandboxes), [operator runbook](sandbox-operations.md)). This
text was compared with the code and manifests on 2026-12-03; where v1 differs from what was decided here, §15 says so.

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

## Owner decisions (2026-12-01)

| # | Question | Decision |
| --- | --- | --- |
| S1 | How much power inside a sandbox | **A**: root inside a container run under **gVisor** (`runsc`). No nested Docker in v1. A microVM with nested Docker is v2. A privileged container is ruled out. |
| S2 | Lifetime | Started by a session (or by the owner, S17). **Stops** with that session, at its TTL (default 2 h, extendable to 8 h per run), or when idle (S12). A running sandbox keeps the runner awake. What happens to its storage is S13. |
| S3 | Getting code in | `seed: checkout` at create, and `orbit sandbox cp` both ways. No shared mount. |
| S4 | Quota and approval | No card inside the account's quota (2 running sandboxes; 1000 kept, running and stopped; no sandbox larger than the administrator's limit, S24; within the sandboxes' share, §5, which since the owner's decision of 2026-12-02 is the namespace's ResourceQuota alone). Refused in Plan and Don't Ask. Over quota is a refusal, not a queue, except the kept limit: since the owner's decision of 2026-12-04 (S22) a create at it is not refused, and recycles the account's oldest stopped sandbox. |
| S5 | Images | Any public image up to a size ceiling, resolved and recorded by digest, plus a default `orbit-sandbox` image with common toolchains and services. |
| S6 | Network | Public internet and DNS only. No private address, not the node (by any of its addresses), not Ceph, no other sandbox, no runner. |
| S7 | Where | Sandboxes **run** only on Orbit Cloud's cluster, behind their own switch, off by default. Who may **use** them is S15 and S18. |
| S8 | CLI | Every command is under `orbit sandbox`; there is no `orbit ssh`. A shell is `orbit sandbox exec`. |
| S9 | Who can use a sandbox | **The account.** A session's calls carry its runner's token, which every session on that runner shares (on the managed runner, every Cloud session of the account), so a per-session boundary cannot be enforced. Any session of the account may exec, copy, wake, extend, stop or delete any of its sandboxes. The session id records who did it and which session a run belongs to. |
| S10 | Commands across a deploy | An **in-sandbox supervisor** runs each command and records its pid, output and exit status. A client that loses its connection reattaches. `bg_kill` kills by command id. |
| S11 | Owner surface in v1 | The session panel's **Sandboxes** row with **Stop** and **Delete**, on web, in v1. The terminal and the other clients come in v1.1. |
| S12 | Idle | A sandbox is idle only when no command runs in it, no client is attached, **and** the session it runs for (if any) has no turn and no job. After 15 idle minutes it stops. |
| S13 | Storage and wake | A stopped sandbox keeps its **whole filesystem** for **30 days** after its last stop. If no session wakes it in that time, it is deleted as it lies, without being started. **`sandbox_wake <id>`** starts it again on that filesystem. Processes do not survive a stop. `sandbox_delete` deletes at once. |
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
  - single-node k3s v1.37;
  - Ceph Tentacle with two HDD OSDs, pool `kubernetes` at size 2. The OSDs run on **10.66.0.2** (LAN 192.168.1.12),
    not on .3. Since 2026-12-02 there are three monitors: on 192.168.1.12, on .3 itself (192.168.1.11:3300 and :6789)
    and on 10.66.0.4, the apiserver's host. .3's Pods reach the first over the LAN and the last over WireGuard;
  - no NetworkPolicy for the runners, although kube-router's policy chains are loaded (the sandboxes' own,
    `sandbox-egress`, is the only one). From a runner Pod the probe
    reached the Ceph monitor, the Kubernetes API, the kubelet, the registry (then at 10.66.0.1:5000), SSH on other hosts and
    the LAN router. Runner egress is outside this design (Q9), but it is why §4.4 must hold from a sandbox's first
    second;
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

The cost: exec bytes pass through the Kubernetes API server. At 2 running sandboxes per account that is small.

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
| S24 | The largest sandbox | **No ceiling is fixed in the profile or the code.** The most CPU one sandbox may ask for is **"Largest sandbox (CPU cores)" in Admin → Sandboxes**, **16** by default, which an administrator raises, lowers or clears (no limit). It holds from the next create and the next wake, with no restart (§5). Disk is as it was: 10 GiB, at most 20. |
| S25 | .3's memory total | The quota's memory on .3 is **32 GiB**, raised from 24 GiB (§5, §13 Q8). Its CPU is still 4 cores of requests. |

## Owner decision (2026-12-04): Settings → Sandboxes leads with usage

S19–S21 stand; S20's place on the page changes. The owner's words: "The core message this page needs to convey is
usage and billing; tracking history is only needed when troubleshooting." The boards are
`docs/mocks/sandboxes-page-rethink` (01: today's page and its problems; 02: the page as built).

| # | What | Decision |
| --- | --- | --- |
| S26 | Usage first | The page opens with **this month's core-hours** as its one large figure, what is adding to it now (the sandboxes running, their cores, the core-hours they add an hour), and last month beside it. Then **this month by sandbox**: each sandbox's share of this month, running ones first, then the largest; five, then "N more" with their sum, then a Total the column adds up to. **Stop** is the one action there. Earlier months follow, each opening to its shares. The switch (S19) comes after, under Access. |
| S27 | History is troubleshooting | S20's list of every sandbox, with its state and reason, disk, image and history, is folded under **All sandboxes** (renamed from "Troubleshooting" the same day: the owner found that name wrong for a list of every sandbox), its fold row "State, disk and history". It is ordered running, stopped, failed, deleted; a failure says why on its row; **Delete** is behind ⋯ and still asks first. Core-hours are not repeated there. |
| S28 | Core-hours, not money | Until there is a price, the page shows core-hours only; it names no amount. Only CPU-hours of runs are metered: a stopped sandbox's kept disk adds nothing, and the page says so. |
| S29 | Usage as charts | Board 03, the owner's choice of its recommendations (2026-12-04). The figure stays a number; three charts answer what it cannot: **when** (this month's core-hours by UTC day, a column per day of the month, today the lighter step), **which sandbox** (a bar beside each share, against the largest), and **compared with other months** (a column per month from the first with any usage, six to twelve, this month the lighter step, a press opening that month's row; the section is "By month"). The bill keeps running sandboxes first (Stop stays in reach); phones get the same charts; days are UTC days, like the months. One series in the accent, no chart library. |
| S30 | Only what is live is listed | The owner, 2026-12-04: the by-sandbox list shows only Running and pending sandboxes. Stopped ones (most of a month's rows) leave it, with its "N more" and its Total: what they used is in the figure and the charts, and the sandboxes themselves under All sandboxes. The section is "Running and pending". Its mark: filled green for a sandbox adding core-hours (running, copying its checkout), a green ring for one starting, waking or stopping (board 04). |
| S31 | Enable sandboxes first | The owner, 2026-12-04: the switch is an **Enable** toggle at the very top. It leads the page as "Enable sandboxes", in its own card under the heading, with no Access section: whether agents may use sandboxes at all comes before what they used. Search and the other clients' settings cards still call the setting Sandboxes (PERSONAL_SETTINGS), so only the page's row is renamed. Board 05. |
| S32 | The fold is History | The owner, 2026-12-05: the list of every sandbox reads as history. Its section is **History**, and its fold row "All sandboxes" with their count (it was the section "All sandboxes" with the fold row "State, disk and history"). The rows in it are as S27 says. |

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
  usual purge date, 30 days on (§6); one that had not run yet ends `FAILED` with nothing kept, as after any stop that
  early. A sandbox stopped earlier keeps its own reason and date. Other accounts are untouched.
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
  - `pods/exec`: get and create. A WebSocket exec needs both (measured on k3s v1.36.5; T19 rechecks on v1.37).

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

- **One PVC per sandbox,** `sandbox-<id>`, of `diskGiB` (default 10, ceiling 20), labelled with the sandbox and the
  deployment. Its StorageClass, `sandbox-data-xfs`, is the runners' class but for two settings:
  - same pool, Ceph-CSI build, XFS, `rbd-nbd` mounter and mount options;
  - `reclaimPolicy: Delete`, so the purge removes the RBD image with the claim;
  - `reflink` is not needed.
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
- requests exactly the size the sandbox holds: CPU, memory, and a little ephemeral storage for the base root. **Memory
  request equals limit,** as the ephemeral limit does. gVisor charges file cache to the Pod's memory, and a 2 GiB
  sandbox sat pinned at its limit during the repo's `tsc`; the sandbox with no request was the first the node's OOM
  killer took. **The CPU limit is twice the request** (`cpuLimitFactor`), which keeps the Pod **Burstable, never
  Guaranteed**.
  - **The size is the CPU, and memory follows it** (S23): memory = CPU × `memoryGiBPerCore`. A sandbox of 4 cores
    requests 4 CPU and 16 GiB, with a memory limit of 16 GiB and a CPU limit of 8.
  - The sizes are profile values (`sandbox.sizes`), not constants. Where the profile names none: CPU 1 core
    (`cpuMillis.default`); `memoryGiBPerCore` 4, so 4 GiB; disk 10 GiB, at most 20; ephemeral 1 GiB;
    `cpuLimitFactor` 2. The profile holds **no CPU or memory ceiling**: one that still names `cpuMillis.ceiling` or
    `memoryMiB` is refused with what replaced it. The largest sandbox is the administrator's setting (§5).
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
   must be refused. These are `host:port` pairs known to listen, such as the kubelet (10250) and the Kubernetes API
   (6443) on the node's private and public addresses, the Ceph monitors (on .3, 192.168.1.11:3300 and :6789,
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
  ephemeral-storage requests (and memory and ephemeral limits), the storage of all kept sandboxes' volumes, Pods and
  PVCs. The cluster operator sets its values directly (`deploy/managed-runner/sandbox/README.md`); on .3, memory is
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
- **Its own size.** Each `ManagedSandbox` records what it holds in its `reserved_*` columns, which the caps count and
  its Pods are sized from; nothing outside the row is reserved against:
  - compute (CPU, memory, one Pod, one attachment) is held from create and wake, and released in the transaction
    that marks it `STOPPED` or `FAILED`. The unpack Pod runs within it;
  - disk (`diskGiB`) is held from create, and released in the transaction that purges it, or that deletes the PVC of
    a sandbox that failed before it first ran (§6).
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
  - each sandbox's size: its CPU, the memory that follows it and its disk, with the disk's ceiling (the profile's
    `sandbox.sizes`; §4.2, §4.3);
  - **the largest sandbox** (S24), in CPU cores: `sandbox_deployment_setting` (one row, migration 2202), edited at
    **Admin → Sandboxes** as "Largest sandbox (CPU cores)". No row is the default, **16**; an administrator raises it,
    lowers it, or clears it for no limit. Admission reads it in the transaction of every create and every wake, so a
    change holds from the next one with no restart, and a `cpu` above it is refused 400 `SANDBOX_OVER_LARGEST`: "The
    largest sandbox here is 16 cores (set by an administrator)." A wake that names no new size is held to it too.
    Lowering it stops nothing that runs. With it cleared, the namespace's quota is the only bound
    (`SANDBOX_NO_CAPACITY`). Only an administrator reads or writes it (`GET` and `PUT /admin/sandboxes`, 403 for
    anyone else, no personal access token, 404 on a server without sandboxes); an ordinary account learns it only
    from that refusal. Memory has no setting: it follows the ratio;
  - the other size refusals, both 400: a `cpu` that is not a positive number of cores in steps of 0.5
    (`SANDBOX_CPU_INVALID`), and a `memoryGiB` from an older runner that is not what its `cpu` gives
    (`SANDBOX_MEMORY_FOLLOWS_CPU`, §7.1). A disk over its ceiling is still 409 `SANDBOX_SIZE_OVER_CEILING`;
  - at most **2 running** and **1000 kept** (running plus stopped; S22);
  - a create or wake beyond 2 running is refused, and the refusal lists the running ones;
  - a create at 1000 kept is **not refused**. It recycles: in the create's own transaction, under the account's
    lock, the account's **oldest stopped** sandbox (the earliest last stop; `STOPPED`, or `FAILED` after it had run)
    becomes `PURGED` with purge reason `RECYCLED` and that line in its history, and then the new sandbox's row is
    written. Once that has committed, the recycled sandbox's PVC is deleted, and its RBD image with it, with no Pod
    started, exactly as `sandbox_delete` does it (§6); if Kubernetes does not delete it at once, the create has
    still succeeded, and the manager's next pass deletes it;
  - only a stopped sandbox is recycled, never one that holds compute (running, on its way, stopping or waking). If
    every kept one holds compute, the create is refused `SANDBOX_KEPT_LIMIT`, which cannot happen while the running
    cap is 2;
  - a sandbox that failed before it first ran is not kept (§6), and neither is a purged one whose PVC is still being
    deleted: neither counts toward the 1000;
  - a wake takes no new volume, so it is not held to the kept limit and recycles nothing;
  - the session a recycled sandbox ran for is told as for any other purge: the sandbox leaves `sandbox_list` and the
    session panel, a wake of it is refused with the date it was deleted, and Settings → Sandboxes shows it with its
    history (§9). No purge sends a notice (§6);
  - creates, wakes, stops and deletes of one account are serialized under a per-account transaction advisory lock, so
    concurrent calls never pass the running cap or the kept limit, and never recycle one sandbox twice.
- **Refused, not queued.** A sandbox over the running cap or the largest size is refused at once with the reason, and one
  the quota has no room for ends as above. No runner or running sandbox is stopped to make room; the one thing given
  up for a create is the account's own oldest stopped sandbox, at the kept limit.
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
    carries it: the create, wake, extend, stop and delete receipts, both lists, and the sandboxes a cap refusal lists.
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
STOPPED ─(30 days, a delete, or recycled by a create at the kept limit)─▶ PURGED
any state before RUNNING may go to FAILED
```

**Deadlines.** No state waits forever. A state past its deadline goes to `FAILED`, with the state and the deadline in
the failure:

| State | Deadline |
| --- | --- |
| `RESOLVING` | 1 min |
| `PROVISIONING` | 5 min |
| `UNPACKING` | 5 min for the pull, plus the image's compressed size at 10 MB/s |
| `STARTING` | 5 min (the egress proof included) |
| `SEEDING` | 2 min without a byte of the seed, and never past 1 h from the run's start; the seed then fails as below |
| `WAKING` | 10 min (the old attachment's release included) |
| `STOPPING` | 5 min, after which the Pod is deleted with no grace |

Each figure is a profile value (`sandbox.deadlines`); the table gives what applies where the profile names none, as on
.3.

**Failures.**
- **A sandbox that fails before it first ran** (`RESOLVING` to `STARTING`, until its supervisor has accepted its
  first command) has its PVC deleted at once. A half-copied
  image is never kept, never counts toward the 1000 kept, and can never be woken.
- **A sandbox that fails in `WAKING`** has run before, so its PVC is kept as for `STOPPED`, and it can be woken again.
- **No room in the namespace's quota** is not a failure of the sandbox (§5): a create ends `FAILED` at once with
  `SANDBOX_NO_CAPACITY` and no PVC, and a wake goes back to `STOPPED` (`NO_CAPACITY`) with its PVC kept.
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
| The session it runs for ends or is deleted | `SESSION_ENDED` |
| Its TTL runs out: `ttlMinutes`, default 120, counted from this run's start; `sandbox_extend` adds time up to 8 h per run | `TTL` |
| Idle for 15 minutes (S12) | `IDLE` |
| The account is disabled | `ACCOUNT_DISABLED` |
| The deployment's switch is turned off (§3) | `SWITCHED_OFF` |
| The account's owner turns sandboxes off in Settings (§3, S19) | `TURNED_OFF_IN_SETTINGS` |
| Its Pod is gone or failed under it (a node restart among the causes) | `LOST` |
| Its Pod is `OOMKilled` at its memory limit (§4.3) | `OUT_OF_MEMORY` |
| Its supervisor's re-probe reaches a probe target (§4.3) | `NETWORK_UNCONFINED` |
| A wake the namespace's ResourceQuota refuses (§5) | `NO_CAPACITY` |

| Purged when | Purge reason |
| --- | --- |
| 30 days after its last stop, unless woken before. The PVC is deleted without any Pod being started | `EXPIRED` |
| A session or the owner calls `sandbox_delete`, or the owner presses Delete | `AGENT` / `OWNER` |
| The account is deleted | `ACCOUNT_DELETED` |
| A create finds the account at 1000 kept, and this is its oldest stopped sandbox (§5) | `RECYCLED` |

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
  (S9), or for none (S17). A wake past the purge is refused with "This sandbox was deleted on <date>."
- **Ending a session never deletes storage.** Its sandboxes only stop.
- **Idle (S12):**
  - a sandbox is active while the supervisor runs any command or a client is attached;
  - a daemon that detached itself, such as Postgres started with `pg_ctl`, does not count;
  - the session it runs for, if any, also counts while it has a turn running or a job;
  - a runner that failed, waits for room or went offline (a laptop closed) has no turns, so its sandboxes stop after
    15 minutes rather than holding the cluster's room for 8 hours.
- **Notices.** Five minutes before a TTL or idle stop, the session is told, in the way a `bg_run` job reports. A
  sandbox that becomes `RUNNING` or `FAILED` after `sandbox_create` or `sandbox_wake` wakes its session with the
  result, and so does one that ran out of memory, or a wake there was no room for.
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
| `sandbox_create` | `purpose` (required: one short sentence saying what it will do in the sandbox, §5), `image?` (default `orbit-sandbox`), `cpu?` (cores in steps of 0.5, default 1; memory follows at 4 GiB per core), `diskGiB?`, `ttlMinutes?`, `seed?` (`checkout` or `none`, default `none`) | a receipt at once, state `RESOLVING`, with id, purpose and link; the session is woken when it is `RUNNING` (with the digest) or `FAILED` |
| `sandbox_wake` | `id`, `ttlMinutes?`, `cpu?` (a new size for the run, and its memory with it, up to the largest sandbox; absent, as before) | a receipt at once, state `WAKING`; woken as for create |
| `sandbox_list` | none | the account's sandboxes that are not purged, this session's first, with purpose, state, disk used (as last measured while running), purge date and the session each runs for |
| `sandbox_extend` | `id`, `minutes` | the new stop time, or a refusal past 8 h for this run |
| `sandbox_stop` | `id` | a receipt; storage kept until the purge date it names |
| `sandbox_delete` | `id` | a receipt; stops it if running, then deletes its storage |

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
  - at most 2 GiB.

  The tool's description warns that whatever the checkout holds (a `.env` included) goes into the sandbox and stays
  there up to 30 days after it stops. It also warns that a wake does not reseed: `/work` is as the sandbox left it, so
  copy newer changes in with `cp`.

**As built (T16).** `src/runner-go/sandbox_seed.go`, and two runner routes in `sandbox.controller.ts`:
- **Who seeds.** `sandbox_create` (or `orbit sandbox create --seed checkout`) with `seed: checkout` asks the runner's
  job service, over its socket, to seed. The service watches the sandbox (every 5 s, for at most 2 h) and seeds
  once it reads `SEEDING`. Without a session there is no checkout, so the create is refused and says to use `cp`.
- **The bundle is one commit.** The bundle holds `HEAD`'s tree as a single commit on the checkout's branch, not its
  history. This repository's full history is a 2.44 GB bundle, over the 2 GiB cap on its own. The commit's message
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
| `orbit sandbox cp <path> <id>:<path>` / `orbit sandbox cp <id>:<path> <path>` | Copy files or a directory in or out (a tar), at most 2 GiB. |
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
  (cores; memory follows it, and there is no `--memory`, S23) and `--disk` (GiB), with `--ttl-minutes` and `--seed`.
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
  - Its caps are 2 GiB and 1,000,000 entries.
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

> When a check needs root, another OS, or a service such as Postgres, create a sandbox and run the check there with
> `bg_run {sandbox}`. Stop it when you are done; it is kept for 30 days and `sandbox_wake` brings it back as it was,
> but you must start its services again. On your own machine, its Docker is usually faster when it has one.
> Run services as root or on high ports: file capabilities are not kept.

The `sandbox` topic's rules, and one sentence of `sandbox_create`'s description, say the two limits of §5: at most 2
running, a third refused `SANDBOX_RUNNING_LIMIT`; and at most 1000 kept, where a create is not refused and deletes the
account's oldest stopped sandbox to make room, never a running one, and a wake deletes nothing.

The `sandbox_create` and `sandbox_wake` descriptions add what a size costs: that the size is `cpu` and memory follows
it at 4 GiB per core (the default 1 core has 4 GiB, 2 have 8 GiB, 4 have 16 GiB), that the largest sandbox is set by
the server's administrator in Admin (16 cores unless they changed it), that a full TypeScript build of a large
repository can pass 8 GiB, this repository's apiserver pg specs at `cpu: 2` with the specs-only compile
(`RUN_PG_SPEC_COMPILE=specs scripts/run-pg-spec.sh`, peaking at about 6 GiB), and that a sandbox over its memory limit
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
<path>` and stream the tar as stdin or stdout, at most 2 GiB. There is no archive route. A request body would meet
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
  - under it, its image, said short and once: the reference's last name with its tag, and the first twelve digits of
    its digest (`orbit-sandbox @5653ad480628`, `postgres:17 @e711be2c7ff6`), never the registry or the full
    `…@sha256:…` reference; then its disk used of its size;
  - the time left (running) or the purge date (stopped);
  - **Stop** (running);
  - **Delete**, with a confirmation that names what is deleted.

  A sandbox made before create asked for a purpose has none: its row is headed by that image line instead, and the
  line under it starts at the disk.

  A purged sandbox leaves this list. Its row is kept with the session it ran for and its reasons, and Settings →
  Sandboxes, below, shows it with its history.
- **Settings → Sandboxes** (S19–S21, S26–S32, web; `/settings/sandboxes`, a page only where the deployment has
  sandboxes: `GET /users/me` answers `sandboxesAvailable`). It reads as a statement of what the account uses, history
  last (boards `docs/mocks/sandboxes-page-rethink/02` to `05`):
  - **Enable sandboxes** (S31), first, in a card of its own under the page's heading: the switch (§3), with the line a
    setting changed from a conversation gets. Turning it off asks first and names how many running sandboxes will stop;
    turning it on saves at once.
  - **This month's figure**, in **core-hours**: the CPU cores a sandbox asked for, times the hours it ran, for the
    calendar month (UTC) so far. Under it, what is adding to it now: "2 running now · 3 cores · adds 3 core-hours an
    hour" (the sandboxes in `RUNNING` or `SEEDING`, and their `cpuMillis`), or "Nothing running now"; last month's
    total beside it. Then **by day**: a column for each UTC day of the month, the days to come empty, today the lighter
    step; only the busiest day and today print a value, and every day names its core-hours and how many sandboxes ran
    on hover, on focus and to a screen reader (the answer's `days`, this month only). A footnote says what a core-hour
    is, that a stopped sandbox adds nothing, and that days and months are UTC's. `GET /sandboxes/usage`.
    - It is **metered from recorded runs, not sampled**: a run is recorded when the sandbox becomes `RUNNING` (or
      `SEEDING`), with the cores of that run, and ended when its stop is recorded (or it is deleted while running).
      A stop and a wake are two runs; the time stopped counts for nothing; a wake at another size counts at that size.
    - A run still going counts up to the moment of the read. A run across a month's end is split there, and this
      month's runs at each midnight (UTC) for `days`.
    - The figure is what was asked for, not what was used, and is a usage figure, not a bill (S28).
  - **Running and pending** (S30): only the sandboxes running or on their way to it (starting, copying the checkout,
    waking, stopping), the running ones first, then the largest share. A row names the sandbox by its purpose (one from
    before purposes by its image and the day it was made, "orbit-sandbox, made Dec 3"), says what it is doing
    ("Running · 1h 50m left", "Starting") and the session it works for, linked by title, its share of the current month
    (the answer's `months[0].sandboxes`, 0 for one that has not run yet), with a thin bar against the largest, and
    **Stop** while it runs. A stopped, failed or deleted sandbox is not listed: it is under All sandboxes, and the
    month's total is the figure above.
  - **By month**: a column per month from the first with any usage (at least six, at most twelve), this month last and
    the lighter step, each printing its total; then one row per earlier month with any usage, its total; opened (by
    the row or its column), its sandboxes and their shares.
  - **History** (S32), folded behind "All sandboxes" with their count: every sandbox the account has had on this deployment, a purged one included
    (`GET /sandboxes/account`), ordered running (and on their way), stopped, failed, deleted, newest first within
    each. Each row has its purpose, its state with its reason (a failed one its failure, without the state or code it
    starts with; a deleted one the date and reason its storage went), the time left or the purge date, its disk and
    its image in the short form; **History**: created (and by which session), each stop with its reason, each wake
    (and for which session), a failure in the words recorded, and its delete (`GET /sandboxes/:id/history`, oldest
    first); and **Delete** behind ⋯ while it is kept, with the confirmation that names what is deleted.
  - Another account's sandbox is `404 sandbox not found` on the history route, as on every sandbox route; the list
    and the usage read only the caller's own.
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
- `state`, `stateDeadlineAt`, `stopReason`, `purgeReason` (`RECYCLED` since migration 2201, §5), `failure` (in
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
- `kind`: `CREATED`, `STOPPED`, `WOKEN`, `FAILED`, `PURGED`;
- `stopReason?` (a `STOPPED` line), `purgeReason?` (a `PURGED` line), `detail?` (a `FAILED` line: the failure's words);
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
7. **Caps.** A third running sandbox, one larger than the administrator's limit (S24) and a disk over its ceiling are
   refused with §5's reasons. A sixth kept one is
   not: the kept limit is 1000, and a create at the limit purges the account's oldest stopped sandbox (its PVC
   deleted, its row `PURGED` with `RECYCLED`, that line in its history) and succeeds. A running sandbox is never
   recycled, and a wake recycles nothing. Twenty concurrent creates for one account never pass the running cap or the
   kept limit, and never recycle one sandbox twice. A PVC or Pod the namespace's quota refuses gives
   `SANDBOX_NO_CAPACITY`: a create leaves no PVC, and a wake leaves the sandbox `STOPPED` with its PVC.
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

**v1.1:** §9's v1.1 surfaces.

**v2:** microVM sandboxes (Kata or Firecracker) with nested Docker and `docker compose`; `orbit sandbox proxy <id>`
as an SSH `ProxyCommand` for scp, rsync and VS Code Remote; private registries; a sandbox port previewed in the Cloud
browser; a clone of a prepared PVC for the default image, so its first start skips the unpack.

## 13. Open questions

- **Q3.** Whether the operator wants a narrower egress allowance for sandboxes (for example, package mirrors only).
  S6 says all public addresses until asked otherwise.
- **Q9.** Runner Pods on .3 have no NetworkPolicy in this repository (§1). That is outside this design. If the spike
  finds that their egress is not limited some other way, it is reported as its own task.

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
| **The canary counts in the quota, so a pool filled to the last MiB fails it.** With sandboxes holding all of .3's 4 CPU of requests (one of 4 cores, or two of 2), the canary Pod (0.1 CPU, 128 MiB) is refused: creates and wakes then answer `SANDBOX_NETWORK_UNPROVEN` until a canary has passed again, within about a minute of room appearing | Follows from the totals being the quota alone (§5). The 4 CPU leave no room for a canary beside sandboxes that fill them |
| **A default sandbox's `/` is the image plus the agent's changes, without file capabilities, `security.*`, `trusted.*` or ACLs** (§4.3) | gVisor cannot write them on this volume |
| **The session panel lists the open session's sandboxes,** not every one of the account | Owner decision, 2026-12-03 (§9) |
| **.3's StorageClass `sandbox-data-xfs`** has the node-publish secret parameters and no explicit `tryOtherMounters` (defaults to false), unlike `storageclass.template.json` | It follows .3's `runner-data-xfs` ([deployment record](managed-runner-k3s-xfs-deployment.md#applied-by-t19-2026-12-02-with-the-owners-approval)) |
