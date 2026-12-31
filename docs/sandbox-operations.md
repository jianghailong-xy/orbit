# Orbit Cloud sandboxes: enable, check, turn off

This runbook is for the operator of a deployment whose managed runners run on Kubernetes
([managed-runner-kubernetes-operations.md](managed-runner-kubernetes-operations.md)) and which offers agents
[Orbit Cloud sandboxes](sandbox-design.md). It says how to switch sandboxes on, how to check that they are safe to
use, and how to switch them off. The cluster objects and their placeholders are in
[deploy/managed-runner/sandbox/README.md](../deploy/managed-runner/sandbox/README.md). What `.3` runs is in
[the deployment record](managed-runner-k3s-xfs-deployment.md#sandboxes).

Conventions. Name the context and the namespace on every command:

```bash
K="kubectl --kubeconfig $ADMIN_KUBECONFIG --context $ADMIN_CONTEXT"
S="$K --namespace orbit-cloud-sandboxes"
```

The apiserver's profile is `data/managed-runners/profile.json` in the deployment's directory, unless
`ORBIT_MANAGED_RUNNERS_PROFILE` names another file. Every change to it, and to `.env`, applies when the apiserver is
recreated (on a two-stage deployment, on its target host). A change to `.env` changes the Compose configuration, so
`docker compose up -d apiserver` recreates it. The profile is a mounted file, so a profile change leaves the
configuration as it was, and `up -d` keeps the running container: recreate it with
`docker compose up -d --no-deps --force-recreate apiserver`. This means about 15 seconds of 502 (production,
2026-12-15).

## Before switching on

Each of these must hold on every node that may run a sandbox. None is written by the install or by an upgrade.

1. **gVisor.** `runsc` and `containerd-shim-runsc-v1` in the node's path (`.3`: `/usr/local/bin`), gVisor's
   `gvisor-bin/` sidecars beside them (all from one release tarball; `.3` runs `release-20261123.2`), and a `runsc`
   runtime in k3s's containerd template (`/var/lib/rancher/k3s/agent/etc/containerd/config-v3.toml.tmpl`). `.3`'s
   template, read on 2026-12-03; if a template exists already, add the two tables to it:

   ```toml
   {{ template "base" . }}

   [plugins.'io.containerd.cri.v1.runtime'.containerd.runtimes.runsc]
     runtime_type = "io.containerd.runsc.v1"
   [plugins.'io.containerd.cri.v1.runtime'.containerd.runtimes.runsc.options]
     TypeUrl = "io.containerd.runsc.v1.options"
     ConfigPath = "/etc/containerd/runsc.toml"
   ```

   and `/etc/containerd/runsc.toml`, which sets no flag, so runsc takes its defaults (the systrap platform):

   ```toml
   [runsc_config]
   ```

   Restart k3s (read step 2 first).
   Check: `runsc --version`, and `grep -n runsc /var/lib/rancher/k3s/agent/etc/containerd/config.toml`.
2. **The network policy controller.** k3s runs kube-router's unless `--disable-network-policy` is set.
   Check: `iptables-save | grep -c '^:KUBE-NWPLCY'` prints a number above zero.
   Installing gVisor means a k3s restart. Before it, check that the node comes back under its own name: `hostname`
   must equal the node's name, or `node-name` must be set in k3s's configuration. Otherwise a renamed host registers
   a second node, whose kubelet stops every runner on the first
   ([the .3 incident](managed-runner-k3s-xfs-deployment.md#incident-2026-12-02-a-k3s-restart-under-a-new-host-name)).
3. **The cluster objects**, applied in this order. Fill in each template's placeholders first (the README above):
   `namespace.json`, `runtimeclass.json`, `storageclass.json`, `network-policy.json`, `resource-quota.json`,
   `manager-rbac.json`, then both sandbox webhook configurations from `deploy/managed-runner/admission`. Before
   applying, run `$K apply --dry-run=server -f <file>` on each, and `$K diff -f <file>` on any that exists already:
   an object that is already there is adopted, never deleted and made again.
4. **The manager's kubeconfig.** A long-lived token for ServiceAccount `orbit-sandbox-manager`
   (a `kubernetes.io/service-account-token` Secret in `orbit-cloud-sandboxes`), written as a kubeconfig file of
   mode 0600 that the apiserver container can read. It must never be the runners' manager's kubeconfig: the
   apiserver refuses a profile that names the same identity for both.
5. **The images.** The release's `orbit-sandbox-base` and `orbit-sandbox` images, pushed by digest
   (`deploy/two-stage/publish-sandbox-images.sh <tag>`). The script prints the profile's `sandbox.baseImage` and
   `sandbox.defaultImage`; copy them as printed. A two-stage deploy refuses a profile that names a sandbox digest
   its registry does not have.
6. **The profile's `sandbox` section**: `context` (the kubeconfig above, its context, the API server, namespace
   `orbit-cloud-sandboxes`, the manager's username), `runtimeClass` `gvisor`, `storageClass` `sandbox-data-xfs`,
   `baseImage`, `defaultImage`, `sandboxBlockedCidrs`, `sandboxProbeTargets`, `sandboxResolvers`, and
   `clusterDns` only where the cluster DNS service is not `10.43.0.10:53`
   (`$K -n kube-system get svc kube-dns -o jsonpath='{.spec.clusterIP}'`). `sizes` and `deadlines` are optional, and
   `.3` names neither: a sandbox then gets 1 core unless it asks for more, 4 GiB of memory per core
   (`sizes.memoryGiBPerCore`) and 8 GiB of disk per core (`sizes.diskGiBPerCore`), with the deadlines of
   [the design §6](sandbox-design.md). `sizes` holds no CPU, memory or disk ceiling: the largest sandbox is set in Admin
   ([the largest sandbox](#the-largest-sandbox)), and a profile that still names `sizes.cpuMillis.ceiling`,
   `sizes.memoryMiB` or `sizes.diskGiB` is refused ([upgrading](#upgrading-to-memory-follows-cpu)). The section has **no budget**: the totals are the
   ResourceQuota's, and a profile with `sandbox.budget` is refused. `manager-profile-sandbox.example.json` in
   `deploy/managed-runner` shows the section's shape.
   - `sandboxBlockedCidrs` are the public addresses the policy must refuse beyond the private ranges it always
     refuses: every node's public egress address, the public address of every other host of the cluster and of
     Ceph, and the deployment's own when it shares a host. The same list is in the NetworkPolicy's `except`.
   - `sandboxProbeTargets` are `host:port` pairs that **listen** and that an unconfined Pod reaches: the Kubernetes
     API on each address of the server node, the kubelet on each node address, each Ceph monitor, the registry, the
     cluster's API service. Check each from a node before writing it (`timeout 3 bash -c '</dev/tcp/<host>/<port>' && echo open`): a target
     nothing listens on proves nothing.

Check the profile with the apiserver's own parser before it is used:

```bash
docker exec -i orbit-apiserver node -e '
  const m = require("/app/src/apiserver/dist/managed-runners/managed-runner-profile.js");
  const r = m.parseManagedRunnerProfile(JSON.parse(require("fs").readFileSync(0, "utf8")));
  console.log(r.ok ? "ok" : r.problems);' < data/managed-runners/profile.json
```

## Choosing the totals

A running or idle Linux sandbox requests half its CPU and half its memory (`cpuRequestFactor` and
`memoryRequestFactor`, [the largest sandbox](#the-largest-sandbox)); Android and Windows Pods request what their sections
below say. The quota counts those requests, so its `requests.cpu` and `requests.memory` are
what all running sandboxes, of every account, may hold at once. A sandbox's memory follows its CPU at 4 GiB per core
(owner, 2026-12-04), so the two totals fill together when they are in that ratio, and otherwise the smaller one binds.

The object is the only place the totals exist: `$S get resourcequota sandbox-budget -o jsonpath='{.status}'` prints them
and what is used. Before raising CPU or memory, count what the nodes have free beside their other work, and the
45–75 MiB per running sandbox that its `rbd-nbd` and shim take outside the request.

**A sandbox with no room waits; it is not refused.** When the quota refuses its Pod, or no node can place it, the create
or wake is `QUEUED` until room frees, with no time limit, and its session is told when it starts
([design §16](sandbox-design.md#164-limit-and-cancelling)). Only one that the quota refuses twice, at least 30 s apart,
while no other sandbox or canary Pod is in the namespace ends as `SANDBOX_NO_CAPACITY`: it is larger than the whole
quota. The administrator's limit ([the largest sandbox](#the-largest-sandbox)) should refuse such a size first.
One the quota admits but no node can hold waits until it is stopped.

The readiness canary counts in the same quota (0.1 CPU, 128 MiB, 64 MiB ephemeral, one Pod). When there is no room for it,
it waits, which is not a failure: a network already proven stays proven, and requests queue
([design §16.6](sandbox-design.md#166-the-canary)). Running sandboxes are not affected.

## Enable

1. Add `ORBIT_MANAGED_RUNNER_SANDBOX_ENABLED=true` to `.env` (managed runners must be on too, with the Kubernetes
   backend). The release's `docker-compose.yml` must pass it to the apiserver:
   `docker compose config apiserver | grep SANDBOX_ENABLED` prints `"true"`.
2. `docker compose up -d apiserver`. On a deployment with more apiservers, recreate each.
3. Within a minute of the start, the apiserver runs its first canary. Read its log:

   ```bash
   docker logs --since 10m orbit-apiserver 2>&1 | grep 'sandbox readiness'
   ```

   It prints `sandbox readiness: … is ready` for the runtime, the storage and the network, in some order. Until all
   three are, `sandbox_create` and `sandbox_wake` are refused with the first failing one's code (the table under
   [Check](#check)).

   The sandbox worker starts once the apiserver listens, so on a deployment with a single apiserver the first
   canary's webhook call, which the cluster sends back to that same apiserver, finds it answering. A build from
   before that fix (commit `fix(sandboxes): start the sandbox worker once the server listens`) starts the canary a
   moment earlier, and its first canary after a restart can fail with `SANDBOX_NETWORK_UNPROVEN: the canary Pod
   could not be run (HTTP 500) … failed calling webhook "pods.sandboxes.orbit.dev" … context deadline exceeded`.
   The next sweep's canary then passes about a minute later, and creates are refused until it does. This happened on
   `.3` when sandboxes were switched on (2026-12-02: the first canary failed at 23:16:34Z, the second passed at
   23:17:36Z). On 2026-12-03 the fix was not yet on main, from which `.3` deploys; a restart during a two-stage
   handover that day passed its first canary. A canary that still fails after the apiserver is up is a real failure:
   read its reason.

## Check

After switching on, and after any change to the node, the policy or the profile:

- **Readiness.** The `sandbox readiness` lines above; a `warn` line names the failing check and why. A line is written
  only when a check changes, so read the log from the apiserver's start
  (`docker logs orbit-apiserver 2>&1 | grep 'sandbox readiness'`): the last line about each check is its state. The
  classes are read every minute. The canary runs at each apiserver start and every 10 minutes, and again at the next
  sweep (within a minute) after a failure or a breach; its Pods are `sandbox-canary-<uuid>` and are deleted after each
  run.
- **What a refusal means.**

  | Code | Meaning | What to do |
  | --- | --- | --- |
  | `SANDBOX_RUNTIME_MISSING` | The profile's RuntimeClass is not in the cluster, or could not be read | Apply `runtimeclass.json`; check the manager's kubeconfig |
  | `SANDBOX_STORAGE_MISSING` | The same for the StorageClass | Apply `storageclass.json` |
  | `SANDBOX_NETWORK_UNPROVEN` | No canary has passed since this apiserver started, the last one failed, or a running sandbox reached a probe target since the last pass | "Orbit has just restarted": wait for the first canary, usually under a minute. Otherwise read the reason in the refusal or the log. Check the NetworkPolicy, the policy controller, the webhook and the quota's room |
  | `SANDBOX_NO_CAPACITY` | The sandbox is larger than the whole ResourceQuota (the refusal names no figure). One that only has to wait is `QUEUED` instead | Ask for less `cpu`, or compare `$S describe resourcequota sandbox-budget` with its size and raise the total |
  | `SANDBOX_OVER_LARGEST` (400): "The largest sandbox here is 16 cores (set by an administrator)." | The `cpu` asked for is above Admin → Sandboxes' "Largest sandbox (CPU cores)" | An administrator raises or clears it ([the largest sandbox](#the-largest-sandbox)), or the agent asks for less |
  | `SANDBOX_CPU_INVALID` (400) | `cpu` is not a positive number of cores in steps of 0.5 | Nothing for the operator |
  | `SANDBOX_MEMORY_FOLLOWS_CPU` (400): "Memory follows CPU at 4 GiB per core; set cpu instead." | A runner from before 2026-12-04 sent a `memoryGiB` that is not what its `cpu` gives | The agent sets `cpu`; upgrading the runner removes the input |
  | `SANDBOX_KEPT_LIMIT` (409) | The account keeps 1000 sandboxes and none of them is stopped, so none can be recycled | Stop or delete a running or queued sandbox ([an account's limits](#an-accounts-limits-and-recycling)) |
  | `SANDBOXES_UNAVAILABLE` or `SANDBOXES_OFF`: "This Orbit server has no sandboxes." (404) | The switch is off, or there is no usable `sandbox` section | [Enable](#enable); the apiserver's log names a profile problem |

- **A breach** logs an `error` line starting `NETWORK_UNCONFINED`, with the sandbox and the addresses it reached. The
  sandbox is stopped, its volume kept, and nothing is created or woken until the canary passes again. Treat it as a
  fault of the NetworkPolicy or the policy controller, and find it before waking that sandbox. The session it runs for
  is told, with the addresses ([when a sandbox stops on its own](#when-a-sandbox-stops-on-its-own)).
- **One sandbox end to end**, from a shell on one of your runners, outside any session (the call is then yours):

  ```bash
  orbit sandbox create --purpose "Check the sandbox network"   # prints the id; RUNNING shows in `orbit sandbox list`
  orbit sandbox exec <id> -- bash -c "timeout 5 bash -c '</dev/tcp/10.43.0.1/443' && echo OPEN || echo refused"
  orbit sandbox exec <id> -- bash -c "timeout 10 bash -c '</dev/tcp/one.one.one.one/443' && echo reached || echo FAILED"
  orbit sandbox delete <id>
  ```

  `--purpose` is required: it came with a release whose apiserver refuses a create without it, so update the runner
  too, since an older one has no such flag ([design §5](sandbox-design.md)).

  The first address must be `refused` (use your cluster's API service) and the second `reached`. Try each public
  address of `sandboxBlockedCidrs` the same way, on a port that listens: the canary's targets need not include them.
- **Objects.** `$S get networkpolicy,resourcequota,role,rolebinding,sa` and
  `$K get runtimeclass gvisor; $K get storageclass sandbox-data-xfs; $K get validatingwebhookconfiguration`
  (`orbit-cloud-runner-pods`, `orbit-cloud-sandbox-pods`, `orbit-cloud-sandbox-exec`).
- **Usage against the totals.** `$S describe resourcequota sandbox-budget`. The totals exist only there: Orbit holds
  and shows none. Change one with `$S edit resourcequota sandbox-budget` (memory is both `requests.memory` and
  `limits.memory`); it applies to the next Pod or volume, with no apiserver restart.
- **Sandboxes.** `$S get pods,pvc -o wide`: a running sandbox is `sandbox-<id>-run` and its volume
  `sandbox-<id>`; a sandbox being created has `sandbox-<id>-unpack` first. Pods there that are neither a sandbox's nor a canary are refused by the webhook; finding one
  means the webhook is not in force.
- **An operator's exec** (`$S exec -it sandbox-<id>-run -- sh`) is never sent to Orbit, so it works while the
  apiserver is down. The manager's own exec goes through the webhook, which lets it into sandbox run Pods only.
- **The public egress addresses.** `sandboxBlockedCidrs` and the NetworkPolicy hold the public address of each node,
  and of every other host of the cluster, of Ceph and of the deployment that has one. An ISP can change any of them.
  From each such host:

  ```bash
  curl -4 -s https://api.ipify.org; echo
  $S get networkpolicy sandbox-egress -o jsonpath='{.spec.egress[0].to[0].ipBlock.except}' | tr , '\n' | grep '/32'
  ```

  If the address printed first is not among the `/32`s, it has changed. Add the new `/32` (and remove the old one)
  in both places, the NetworkPolicy first:
  1. edit `network-policy.json`'s `except` and `$S apply -f network-policy.json` (or, without that file,
     `$S edit networkpolicy sandbox-egress`). It applies to running sandboxes too;
  2. edit the profile's `sandbox.sandboxBlockedCidrs` the same way, check it with the parser, and recreate the
     apiserver.

  Until step 1, a sandbox can reach a service the host exposes on its new public address.

## Worktree mounts

An opt-in mount exposes the mounting session's worktree at `/mnt/worktree` over the exec relay. Commands in
the sandbox can change or delete the runner's files on a read-write mount. Ignored files are visible unless
excluded. By the owner's decision, mounts from a Mac are not supported for now. The runner refuses with
“Mounts from a Mac are not supported yet.” See [S36](sandbox-design.md#s36-worktree-mount) for hidden paths, write protections and data exposure.
Use the mount for source reads and modest edits. Bulk work belongs on the sandbox volume, and binaries and
shared libraries need to be there because gVisor cannot memory-map FUSE files.

- Start with `orbit sandbox list --json` and inspect the sandbox's `mount` for the mounting session, mode,
  start time, attachment, unwatched count, daemon memory and any unexpected end reason. The apiserver tracks
  a mount as a `managed_sandbox_exec` row with `mount_mode` set, the mount ID in `command_id`, and the
  mounting session in `session_id`. The runner keeps its mount intent in the session scratch directory at
  `sandbox-mounts/<sandbox-id>.json`. Inside the run Pod, the supervisor's record is
  `/.orbit/vol/orbit/mounts/<mount-id>.json`. It holds the ID, daemon PID, mode, start time and memory figures
  and is cleared at the next run's startup. Use these records for diagnosis.
- To inspect the supervisor, run `$S exec sandbox-<sandbox-id>-run -- /.orbit/init ctl status` from the operator
  context above. Read `status.mounts`, the `mounts` array in the result, for `id`, `mode`, `since`, `state`
  and `memory.budgetBytes` and `memory.heldBytes`. `live` means the FUSE target and its daemon are both present.
  `dead` means FUSE is still mounted and the daemon is gone. The apiserver's settle pass detaches a dead mount
  and marks it `LOST`. It also marks a mount missing from the supervisor's status `LOST`.
- To unmount by hand, run `orbit sandbox unmount <sandbox-id>` as the owner or from any session of the account.
  If the apiserver is unavailable, use the mount ID from `ctl status` with
  `$S exec sandbox-<sandbox-id>-run -- /.orbit/init ctl unmount <mount-id>`. The supervisor checks the daemon
  identity, signals it if it is alive, detaches the local binds and FUSE mount, and removes the record.
  A direct Pod unmount leaves the apiserver to reconcile its row on the next settle.
- A mount ends on explicit unmount, when its last per-call holder exits, when the run stops (including idle
  or TTL), when the mounting session ends, when the runner restarts or updates, when the daemon dies, or when
  relay reattach fails for 60 s. An attached mount alone does not keep a sandbox from idling. Programs with
  open files can get `EIO` or `ENOTCONN` and must reopen those files. While the run and mounting session are
  still active, the runner can recreate a standing mount after an unexpected loss, up to three attempts in
  ten minutes. Per-call mounts do not recover this way. Request the mount again when waking a stopped sandbox.
- On Linux, a nonzero `mount.unwatched` in `sandbox_list` counts directories that the runner could not watch.
  Requests under those directories go to the runner each time and can be slow. The mount result includes the
  unwatched count and, when nonzero, the total directories and the inotify limit. Exclude directories you do not
  need or mark generated directories as local. To raise the limit, check `sysctl fs.inotify.max_user_watches`
  on the Linux runner host and tune it there. Each mount can use up to 65,536 watches and at most one quarter of
  the limit, and the runner's mounts together can use at most half. Remount to apply the new watch budget.

### Live edits in a preview

An agent shows a finished result by copying only the build output into the sandbox. When the person wants to see changes as
they edit, it mounts the worktree read-only and runs the app's dev server on the mount. The recipe agents follow is
`liveEditRecipe` in `src/runner-go/agent_guide.go`. What to check when live edits do not work:

- **No update after a save:** no file events reach a mount, so the dev server must poll:
  `CHOKIDAR_USEPOLLING=1 CHOKIDAR_INTERVAL=300`, or `1000` for a large app.
- **The dev server refuses the host:** Vite needs `__VITE_ADDITIONAL_SERVER_ALLOWED_HOSTS=.orbitd.app`. Another dev server
  needs its own polling and allowed-host settings.
- **The install fails or the app cannot load a binary:** `node_modules` must be a `local` directory of the mount, installed
  inside the sandbox.
- **Secrets:** the mount must exclude `.env`, `.env.*`, `*.pem`, `*.key` and any other secret file, by name. Never run
  `python3 -m http.server` on a mount: it serves every file.
- **While the sandbox runs on an Orbit Cloud runner:** a failed session turn does not unmount the files; the preview stops
  when the sandbox stops or the session is ended, completed or trashed. **Start again** and **Try again** reconnect the
  session read-only before the app restarts when the start command uses `/mnt/worktree`. The web UI shows each step and,
  on failure, the files reason before the app's own error; **Try again** calls `expose` with the port only so the server
  starts or joins a files wait.
- **Self-hosted runners and older previews:** files are connected only while the agent keeps a mount up. Previews created
  before the kept-mount release, or any preview without saved mount settings, may start without files until the agent
  mounts again. The preview also stops when the agent's run fails for good; ask the agent to start it again. Nothing is
  reinstalled and the URL stays the same.

`sandbox_expose` takes a `command` from runner `0.2.5-beta.7` on.

## The Go runner job in a sandbox

The job runs in two steps, and both must pass:

1. `scripts/local-ci.sh go-runner-sandbox` in a Linux sandbox: the whole suite but for ten tests gVisor cannot pass.
2. `scripts/local-ci.sh go-runner-kernel` as root on a Linux machine with its own kernel and `/dev/fuse`, such as a
   self-hosted runner's: those ten. It fails if one of them is skipped.

The first runs as an ordinary user, as the job does on GitHub's machines. Its
temporary directory must be on the sandbox's tmpfs (`/run`): the sandbox's own disk answers `statfs` as 9p, which a
mount refuses to serve, so on it every test that starts the mount's file server fails. As root in the sandbox, with the
checkout in `/work`:

```sh
useradd -m ci
install -d -o ci -g ci /run/ci
chown -R ci:ci /work
setpriv --reuid ci --regid ci --clear-groups env HOME=/home/ci \
  GO_TEST_TMPDIR=/run/ci bash scripts/local-ci.sh go-runner-sandbox
```

Give it 4 cores on a node with CPU to spare: it took 29 minutes on 2026-12-31, and later that day, with the node at
145% of its CPU, one half passed its 45-minute limit and eight tests failed on their own time limits. Run again at
lower parallelism, those eight passed. An image older than the one that links `go` and `gofmt` into `/usr/local/bin` also
needs `ln -s /usr/local/go/bin/go /usr/local/go/bin/gofmt /usr/local/bin/`.

**What gVisor really lacks.** gVisor reports Linux 4.19, but its version number says nothing about what it does:
`release-20261123.2` has `openat2` with every `RESOLVE_*` flag and statx mount IDs, and the escape table passes on it.
Checked in its source and by probe, and still so in `release-20261231.0`:

| Missing | Tests that fail for it |
| --- | --- |
| A zombie's exit status in `/proc/<pid>/stat` (always 0) | `TestManagedToolKernelOOMNotice`, `TestReportKernelOOMReturnsTheWatchdogNotice`, `TestClaudeShellLauncherReportsOnlyAKernelKill` |
| `SIOCOUTQ` on a TCP socket (`ENOPROTOOPT`) | `TestAPongGoesAtOnceWhileTheUploadFillsTheSendBuffer` |
| A new modification time after a write through a shared mapping of a tmpfs file | `TestMountSweep` |

The tests that make a real FUSE mount (`TestMountW3LinkCut`, `TestLandingStepMountSlowTree`,
`TestLandingStepMountSlowTreeReattach`, `TestLandingStepMountStoppedDaemonIsLost`, `TestLandingStepMountLostSaysWhy`)
need root and `mount(2)`, which the supervisor's filter refuses to every command. They skip for an ordinary user, on
GitHub's machines too.

These ten are `kernel_tests` in `scripts/local-ci.sh`. A KVM guest with its own kernel passes them too (all but
`TestAPongGoesAtOnceWhileTheUploadFillsTheSendBuffer` were tried in one).

## When a sandbox stops on its own

These are the stop reasons nobody asked for. For each one, the session the sandbox runs for gets a message with the
sandbox's id, the reason code, the failure sentence recorded on the row (`failure`), and what to do next. The reason
also stays readable afterwards.

| Stop reason | What stops it | What the session is told to do |
| --- | --- | --- |
| `LOST` | The run Pod ended under a running sandbox, or is gone. A Windows watchdog reason is also `LOST`: `DISK_FULL`, `AGENT_OFFLINE` and the rest. A failed Android or Windows reset is `LOST` too | Linux: its files are kept, and `sandbox_wake` starts it again. Android/Windows: it was discarded, so create a new one. For `DISK_FULL`, the message names the 15 GiB scratch volume and says that a fresh sandbox starts with it empty |
| `NETWORK_UNCONFINED` | A re-probe reached a blocked address, or the Windows supervisor proved a breach | New sandboxes and wakes are refused until the network check passes again |
| `SWITCHED_OFF` | The deployment's switch was turned off ([turn off](#turn-off)) | None can start until the switch is on again |
| `OUT_OF_MEMORY` | The kubelet killed the Pod at its memory limit | Its own message: wake with more CPU (Linux), or create a new one (Android/Windows) |

A Linux `LOST` stop records what the Pod said, for example `The sandbox supervisor ended (exit 1, Error): …`. If the
Pod is gone, the failure is `Its run Pod is gone: it was deleted, or its node was lost.` TTL and IDLE stops are
announced five minutes before they happen. `SESSION_ENDED` and `ACCOUNT_DISABLED` have no session left to tell.

**A sandbox with a preview outlives a failed turn.** Any end of its session stops a sandbox with no preview route, or
with only revoked ones, as `SESSION_ENDED`. One with a preview route that is not revoked, running or queued, stops for
its session only when the session is in Completed or Trash, or its end reason is `ended`, `completed`, `deleted`,
`task_done` or `task_cancelled`. After a failed turn, an engine exit, a lost runner, a stopped run (`cancelled`) or a
move to another workspace (`moved`) it runs on until it is idle for 15 minutes or reaches its TTL. No notice is given
before that stop, because the released session takes no message.

**Reading the reason afterwards.** `sandbox_list` and `orbit sandbox list` show each row's `stopReason` and `failure`.
A Linux sandbox stays `STOPPED`. An Android or Windows sandbox is `PURGED` as soon as it stops. One that stopped for
one of the reasons above is still listed, `PURGED` with its `purgedAt`, for 24 hours after the stop. A deleted one is
never listed. A command running under `bg_run {sandbox}` or `orbit sandbox exec` when its sandbox stopped ends with
the reason and the failure when they are known. For example: `the sandbox stopped while the command ran (LOST: The
Windows supervisor ended: DISK_FULL: The machine's disk reached 14.0 GiB of its 15 GiB scratch volume)`. The
operator's log line is `sandbox <id> stopped, <reason>: its run Pod is …`.

## Turn off

1. Set `ORBIT_MANAGED_RUNNER_SANDBOX_ENABLED=false` in `.env` (or delete the line), and `docker compose up -d
   apiserver`. From then on no session is offered the sandbox tools and every sandbox route answers 404.
2. The sweep, which runs while managed runners are on, stops every sandbox that is running or on its way (stop reason
   `SWITCHED_OFF`, which the sandbox's session is told) within a sweep, refuses wakes, and goes on purging stopped sandboxes on their 30-day clock. Their
   volumes are kept until then; switching on again lets their accounts wake them. A session already running keeps its
   tool list, and its sandbox calls answer "This Orbit server has no sandboxes."
   **Keep the profile's `sandbox` section, the manager's kubeconfig and the cluster objects while any sandbox is
   kept:** without them nothing is stopped or purged.
   Check: `$S get pods` shows none, and the apiserver's start log says `sandboxes are off`.
3. To stop sandboxes at once, without the apiserver, delete their run Pods: `$S delete pod -l orbit.dev/sandbox-pod=run`.
   The volumes stay. Never delete the NetworkPolicy or the RuntimeClass while any sandbox Pod exists: they are the
   two locks between a sandbox and the cluster's data.

The cluster objects can stay in place while sandboxes are off; nothing in them runs.

Deleting or purging an account deletes its sandboxes first, with the switch on or off
([design §6](sandbox-design.md#6-lifetime)). While one still holds a Pod or a volume that the apiserver cannot
delete, the account stays: the administrator is refused 409 `ACCOUNT_SANDBOXES_LEFT`, and the purge of a closed account
logs `could not purge a closed account` and tries again every hour. With managed runners off, or the profile's
`sandbox` section gone, put them back until the account is deleted.

## An account's limits, and recycling

Orbit holds one limit per account, which one namespace's quota cannot say
([design §5](sandbox-design.md#5-resources-and-admission)). It is not configured: it is the same on every
deployment.

- **No running limit, for any kind** (owner, 2026-12-06 for Linux, 2026-12-22 for every kind). Creates and wakes are
  accepted however many sandboxes the account runs, and queued while there is no room: the namespace's ResourceQuota is
  full, or, for Android and Windows, no KVM slot is free. Android devices and Windows machines are ephemeral (discarded
  on stop, no PVC, never counted against the 1000 kept limit).
- **1000 kept,** running and stopped together (owner, 2026-12-04; it was 5, and a sixth create was refused). A create
  at the limit is not refused while any stopped sandbox can be recycled. It **recycles**: the account's oldest stopped
  sandbox, by its last stop, is purged in the create's own transaction with the purge reason `RECYCLED`, its PVC and
  RBD image are deleted as after `sandbox_delete`, with no Pod started, and the new sandbox is created. A running or
  queued sandbox is never recycled (if all 1000 kept sandboxes are running or queued, the create is refused
  `409 SANDBOX_KEPT_LIMIT`), and a wake recycles nothing.
- **What a recycle leaves.** The apiserver logs `sandbox <id> was recycled: …`. The sandbox's row stays, `PURGED`, and
  Settings → Sandboxes shows it as deleted, with the reason and the date, in its history. Its session is sent no
  notice, as after any purge: the sandbox leaves its list, and a wake of it is refused with the date. To list them:

  ```sql
  SELECT id, account_id, purpose, stopped_at, purged_at FROM managed_sandbox
   WHERE purge_reason = 'RECYCLED' ORDER BY purged_at DESC LIMIT 50;
  ```

- **A volume Kubernetes did not delete at once** is logged as an error (`its volume was not deleted after it was
  recycled and is tried again`). The create has succeeded all the same, and the manager's next pass deletes the
  volume; until then the row is `PURGED` and still holds its disk (`reserved_disk_gib > 0`).
- **The quota is reached first, and makes its own room for a volume.** The kept limit bounds one account; the namespace's
  ResourceQuota bounds every account together, and usually fills long before one account keeps 1000. When it
  refuses a new sandbox's volume on `requests.storage` alone (or `persistentvolumeclaims`, which .3 no longer sets), the deployment's oldest stopped Linux sandboxes, of any
  account, are deleted until the volume fits (owner, 2026-12-15; [design §16.13](sandbox-design.md#1613-a-full-storage-budget-deletes-the-oldest-stopped-sandboxes-2026-12-15)).
  Each is `PURGED` with the reason `RECYCLED` and logged as a warning; the new sandbox waits `QUEUED` for a few seconds
  meanwhile. Running, queued and waking sandboxes are never deleted. If deleting every stopped one would not be enough,
  none is, and the new one waits.
- **So a stopped sandbox is kept for 30 days at most,** not always. Storage at its total is normal and needs no
  action. For how long they are really kept, look at the age of the oldest claim (`$S get pvc
  --sort-by=.metadata.creationTimestamp`). To keep them longer, raise `requests.storage`.
  Do not add the storage class's own `requests.storage` key: a refusal that names it deletes nothing. A refused Pod (CPU, memory, ephemeral
  storage) deletes nothing.
- **Metrics.** `orbit_sandbox_account_limit{kind="kept"}` is 1000, and `orbit_sandbox_accounts_at_limit{kind="kept"}`
  counts the accounts at it: for each of those, every create recycles one sandbox.
  `orbit_sandbox_recycled_youngest_age_seconds` is the shortest stop among the sandboxes recycled in the last 24 hours, for either reason; the alerts
  warn when it is under 7 days and page under 3.

## The largest sandbox

A sandbox's size is its CPU, a positive number of cores in steps of 0.5 (1 by default), and its memory follows at
`sizes.memoryGiBPerCore`, 4 GiB per core unless the profile says otherwise: 1 core has 4 GiB, 4 cores have 16 GiB.
Its Pod requests `cpuRequestFactor` (0.5) times its CPU and `memoryRequestFactor` (0.5) times its memory, with a memory
limit equal to its full memory and a CPU limit of `cpuLimitFactor` (2) times its CPU. Neither the profile nor the code holds a CPU or memory
ceiling (owner, 2026-12-04;
[design S23, S24](sandbox-design.md#owner-decisions-2026-12-04-a-sandboxs-size)).

- **The limit is an administrator's setting,** not the operator's file: **Admin → Sandboxes, "Largest sandbox (CPU
  cores)"**, on the web, **16** by default. An administrator raises it, lowers it, or empties the field for no limit.
  The page is there only where sandboxes are available.
- **It holds from the next create and the next wake,** with no restart: admission reads it each time. A `cpu` above it
  is refused `400 SANDBOX_OVER_LARGEST`, saying the limit, and so is a wake of a sandbox that is already larger than a
  lowered limit. Lowering it stops nothing that runs.
- **With no limit, the quota is the only bound:** a sandbox larger than the whole quota ends
  `SANDBOX_NO_CAPACITY`, and any other waits for room ([choosing the totals](#choosing-the-totals)).
- **Where it is kept.** `sandbox_deployment_setting`, one row (migration 2202); no row is the default.
  `largest_cpu_millis` is NULL for no limit:

  ```sql
  SELECT largest_cpu_millis, updated_at, updated_by_id FROM sandbox_deployment_setting;
  ```

  Each change is logged: `largest sandbox set to 8 cores by administrator <id>`. Only an administrator reads or
  writes it (`GET` and `PUT /admin/sandboxes`); other accounts see it only in the refusal.
- **Disk** follows CPU too (2026-12-05; 8 GiB per core since 2026-12-18): 8 GiB per core (`sizes.diskGiBPerCore`), so the largest sandbox's disk is
  its cores × 8, 128 GiB at the default 16. A wake never resizes it. Size the quota's `__QUOTA_STORAGE__` for that.

### Upgrading to memory-follows-CPU

- **The profile.** `sandbox.sizes` now takes `cpuMillis.default`, `memoryGiBPerCore`, `diskGiBPerCore`, `ephemeralMiB`,
  `cpuRequestFactor`, `cpuLimitFactor` and `memoryRequestFactor`. A profile that names `sizes.memoryMiB`, `sizes.diskGiB` or `sizes.cpuMillis.ceiling` is **refused** by the
  parser, with what replaced each, as one that names `sandbox.budget` is. Remove them before deploying the release,
  and check the file with the parser command under [Before switching on](#before-switching-on). `.3`'s profile names
  no `sizes`, so it needs no change.
- **Sandboxes made before it** keep the CPU and memory their rows hold, and wake with them when the wake names no
  size. A wake with a `cpu` gives the memory that CPU has. Every sandbox keeps the disk it was made with.
- **Runners.** A current runner offers `cpu` alone: `sandbox_create` and `sandbox_wake` have no `memoryGiB`, and
  `orbit sandbox create` and `wake` have no `--memory`, and since disk followed CPU, no `diskGiB` or `--disk`. An
  older runner's `memoryGiB` or `diskGiB` is accepted only when it is what its `cpu` gives, and refused
  `400 SANDBOX_MEMORY_FOLLOWS_CPU` or `400 SANDBOX_DISK_FOLLOWS_CPU` otherwise.

## An account's own switch, and its usage

`ORBIT_MANAGED_RUNNER_SANDBOX_ENABLED` is the deployment's switch and the operator's. Each account also has its own,
which only its owner turns: **Settings → Sandboxes** on the web, on unless the owner turned it off
([design §3](sandbox-design.md#3-the-switch)). Nothing in `.env` or the profile sets it, and the operator does not
need to.

- **Turned off by an owner:** that account's running sandboxes stop with the stop reason `TURNED_OFF_IN_SETTINGS`,
  their volumes kept on the usual 30-day clock, and its creates and wakes are refused `403 SANDBOXES_TURNED_OFF`
  until the owner turns it on. Other accounts are not affected. In the apiserver's log a stop the sweep made reads as
  every sweep stop does; one the owner's own write made is not logged unless it failed.
- **A report of "my agent cannot create a sandbox":** read the refusal's code first. `SANDBOXES_TURNED_OFF` is the
  account's own switch, and the owner turns it on in Settings. A 404 ("This Orbit server has no sandboxes") is the
  deployment's switch. `SANDBOX_RUNTIME_MISSING`, `SANDBOX_STORAGE_MISSING` and `SANDBOX_NETWORK_UNPROVEN` are the
  readiness checks above. `SANDBOX_NO_CAPACITY` means it is larger than the namespace's
  whole ResourceQuota; one that waits for room is `QUEUED`, not refused. `SANDBOX_KEPT_LIMIT` means all
  1000 kept sandboxes are running or queued so none can be recycled
  ([an account's limits](#an-accounts-limits-and-recycling)).
- **Which accounts have it off:**

  ```sql
  SELECT id, email FROM "user" WHERE preferences->>'sandboxesEnabled' = 'false';
  ```

**Usage.** The same page shows the account its **core-hours**: CPU cores requested × hours running, per sandbox and
per calendar month (UTC). It is summed from `managed_sandbox_run` (one row per run: the millicores asked for, when it
started running, when its stop was recorded), not sampled, so it survives an apiserver restart; a run with no end is
still going and counts up to now. It is a usage figure for the owner, not a bill, and it is what was asked for, not
what the Pod consumed. The whole deployment's figure for a month, should the operator want it:

```sql
SELECT s.account_id,
       round(sum(r.cpu * extract(epoch FROM (least(coalesce(r.ended_at, now()), '2027-01-01') - greatest(r.started_at, '2026-12-01')))) / 3600000.0, 3) AS core_hours
  FROM managed_sandbox_run r JOIN managed_sandbox s ON s.id = r.sandbox_id
 WHERE r.started_at < '2027-01-01' AND coalesce(r.ended_at, now()) > '2026-12-01'
 GROUP BY s.account_id ORDER BY core_hours DESC;
```

`managed_sandbox_event` holds each sandbox's history (created, each stop with its reason, each wake, a failure, its
delete), which the page shows per sandbox and which is the place to read why a sandbox stopped more than once. Both
tables came with migration 2200. A sandbox made before it has only what its row still said: its creation, its last
stop, and its last run. A run started by the previous apiserver while 2200 was being deployed is not metered.

## Android sandboxes

Android sandboxes run headless Android Virtual Devices (profiles `api36-phone` and `api36-tablet`) inside the same
`orbit-cloud-sandboxes` namespace, under the same `sandbox-egress` NetworkPolicy, `sandbox-budget` ResourceQuota, and
validating admission webhooks, using KVM (`/dev/kvm`) instead of gVisor and an ephemeral `emptyDir` instead of a Ceph
PVC. They are enabled independently of Linux gVisor sandboxes through the profile's `sandbox.android` section.

### Prerequisites on the KVM node

1. **KVM and disk headroom.** The approved Linux amd64 node must expose `/dev/kvm` (mode `0660`, e.g. group `kvm` GID
   `105` on `.3`). Because each pre-baked Android emulator image is ~10–14 GiB uncompressed, keep root filesystem usage
   safely below kubelet's `imageGCHighThresholdPercent` (85% on `.3`) before pre-pulling images so kubelet GC does not
   evict them between boots.
2. **KVM device plugin.** Deploy a non-privileged DaemonSet (`kube-system/orbit-kvm-device-plugin`) running
   `generic-device-plugin` pinned by digest (mirrored into the private registry) on the approved node:
   - Arguments: `--domain=devices.kubevirt.io` and
     `--device={"name":"kvm","groups":[{"count":2,"paths":[{"path":"/dev/kvm"}]}]}` (match `count` to the node's
     concurrent Android device budget; `.3` uses `2`).
   - Hardening: `priorityClassName: system-node-critical`, `privileged: false`, `allowPrivilegeEscalation: false`,
     `readOnlyRootFilesystem: true`, `capabilities.drop: ["ALL"]`, `hostPath` mounts limited to `/var/lib/kubelet/device-plugins`
     and `/dev/kvm` (`CharDevice`).
   - A node with VM runners has [a plugin of its own](../deploy/managed-runner/blk-csi/kvm-device-plugin.yaml) that offers
     the slots of both. This DaemonSet must not select that node.
   - Check: `$K get node <node> -o jsonpath='{.status.allocatable}'` reports `"devices.kubevirt.io/kvm":"2"`.
3. **Node-read RBAC for readiness.** Grant `system:serviceaccount:orbit-cloud-sandboxes:orbit-sandbox-manager`
   least-privilege read-only `get` on the approved Node object alone (ClusterRole + ClusterRoleBinding
   `orbit-sandbox-manager-android-node`, `resources: ["nodes"]`, `resourceNames: ["<node>"]`, `verbs: ["get"]`). The
   readiness checker reads `.status.allocatable[kvmResourceName]` there without cluster-wide node listing.
   Check: `$K auth can-i get nodes/<node> --as=system:serviceaccount:orbit-cloud-sandboxes:orbit-sandbox-manager` prints
   `yes`, while `list nodes` and `get secrets` print `no`.
4. **ResourceQuota headroom.** Each Android Pod has a fixed size of `2000m` CPU request (`4000m` limit), `8192 MiB`
   memory (request = limit), `2048 MiB` ephemeral storage (request = limit), `1` KVM device, and `0` PVCs. Verify
   `$S describe resourcequota sandbox-budget` fits the target concurrency and that the KVM node has as
   much free ([choosing the totals](#choosing-the-totals)).

### Publishing images, provisioning ADB Secrets, and pre-pulling

1. **Build and push digest-pinned images** from a Linux amd64 Docker host with `/dev/kvm`:

   ```bash
   ORBIT_REGISTRY=10.66.0.3:30500 \
   ORBIT_ANDROID_KEY_DIR=/var/lib/orbit/android-image-keys \
     deploy/two-stage/publish-android-sandbox-images.sh <tag-or-commit>
   ```

   `ORBIT_ANDROID_KEY_DIR` must be outside the repository checkout and mode `0700`. The script generates one fresh ADB
   keypair per profile (`<key-dir>/<commit>/<profile>/adbkey` and `adbkey.pub`), bakes clean Quick Boot snapshots
   offline (`--network none`), stamps `dev.orbit.android.adb-key-sha256` on each image, pushes uncompressed OCI images
   by digest, and prints the JSON `profiles` block (`image` and `adbKeySecret`).
2. **Create immutable ADB Secrets** in `orbit-cloud-sandboxes` — one per published profile, named exactly as printed
   (`orbit-<profile>-<digest-prefix-20>`), with `immutable: true`, label `app.kubernetes.io/name: orbit-sandbox`, and a
   single data key `adbkey` holding the matching private key. Verify that the DER public-key SHA-256 of each `adbkey`
   matches the image's `dev.orbit.android.adb-key-sha256` label, and never store or log the private key bytes in the
   repository or shell history.
3. **Pre-pull both images onto the KVM node** before enabling so neither the first readiness canary nor user creates
   wait on a multi-GB pull:

   ```bash
   k3s crictl pull <registry>/orbit-android-api36-phone@sha256:<digest>
   k3s crictl pull <registry>/orbit-android-api36-tablet@sha256:<digest>
   ```

### Profile configuration (`sandbox.android`)

Add `sandbox.android` inside `data/managed-runners/profile.json` (while `ORBIT_MANAGED_RUNNER_SANDBOX_ENABLED=true`):

```json
"android": {
  "enabled": true,
  "kvmGid": 105,
  "kvmResourceName": "devices.kubevirt.io/kvm",
  "nodeSelector": {
    "kubernetes.io/hostname": "workstation",
    "kubernetes.io/os": "linux",
    "kubernetes.io/arch": "amd64"
  },
  "profiles": {
    "api36-phone": {
      "image": "10.66.0.3:30500/orbit-android-api36-phone@sha256:<digest>",
      "adbKeySecret": "orbit-api36-phone-<digest-prefix-20>",
      "cpuMillis": 2000,
      "cpuLimitMillis": 4000,
      "memoryMiB": 8192,
      "ephemeralMiB": 2048
    },
    "api36-tablet": {
      "image": "10.66.0.3:30500/orbit-android-api36-tablet@sha256:<digest>",
      "adbKeySecret": "orbit-api36-tablet-<digest-prefix-20>",
      "cpuMillis": 2000,
      "cpuLimitMillis": 4000,
      "memoryMiB": 8192,
      "ephemeralMiB": 2048
    }
  },
  "canary": {
    "intervalSeconds": 600,
    "deadlineSeconds": 180,
    "bootTimeoutSeconds": 120
  }
}
```

Validate with the `parseManagedRunnerProfile` command under [Before switching on](#before-switching-on), then recreate
`apiserver` (`docker compose up -d --no-deps --force-recreate apiserver`). An invalid `sandbox.android` section
disables Android alone (`ANDROID_PROFILE_INVALID`) and does not stop Linux gVisor sandboxes from starting.

### Android readiness checks and live verification

- **Independent canaries.** On startup and every `canary.intervalSeconds` (default `600`), the apiserver checks KVM
  allocatable on the approved node and runs one canary Pod (`sandbox-android-canary-<uuid>`) per profile (`api36-phone`
  and `api36-tablet`). Each canary boots from Quick Boot, authenticates over ADB against the mounted profile Secret,
  verifies `user` build and `ro.adb.secure=1`, probes private/Ceph/node/cluster-DNS egress refusal, and verifies guest
  `10.0.2.2` loopback isolation (console auth required, gRPC unauthenticated rejected, ADB server port 5037 closed,
  `adbd` rejects unauthenticated/wrong-key handshakes).
- **Check readiness logs:**

  ```bash
  docker logs orbit-apiserver 2>&1 | grep 'sandbox readiness'
  ```

  Expect `api36-phone Android canary is ready` and `api36-tablet Android canary is ready` alongside the three Linux
  checks. When the namespace quota is temporarily full, the apiserver logs `is waiting for room in the namespace` and
  retries on the next sweep without disrupting running devices.
- **An Android or Windows canary gives way** to any other sandbox that is starting, or is queued and has not been tried
  against the room there is now; only queued sandboxes of its own profile wait for it (`docs/sandbox-design.md` §16.6).
  On a busy pool its checks can therefore be more than `intervalSeconds` apart. That is waiting, not a failure.
- **One Android device end to end** (from any Linux, macOS, or Windows runner with `adb` on `PATH`):

  ```bash
  orbit sandbox create --kind android --profile api36-phone --purpose "Verify Android sandbox"
  orbit sandbox adb <id>                     # prints local serial 127.0.0.1:<port> and registers with adb
  adb -s 127.0.0.1:<port> shell getprop ro.build.type
  orbit sandbox screenshot <id> -o screen.png
  orbit sandbox reset <id>                   # restores clean Quick Boot state in place
  orbit sandbox stop <id>                    # stops and transitions directly to PURGED (zero Pod/PVC left)
  ```

### Android failure codes and watchdog reasons

| Code | Meaning | What to do |
| --- | --- | --- |
| `ANDROID_SANDBOX_DISABLED` (403) | `sandbox.android` is absent or `enabled: false` | Set `sandbox.android.enabled: true` in the profile and recreate `apiserver` |
| `ANDROID_PROFILE_INVALID` (503) | `sandbox.android` failed profile parsing | Run `parseManagedRunnerProfile` on `profile.json`, fix the reported field, and recreate `apiserver` |
| `ANDROID_PROFILE_UNKNOWN` (400) | Caller asked for a profile other than `api36-phone` or `api36-tablet` | Nothing for the operator |
| `ANDROID_PROFILE_FIXED` (400) | Caller passed a custom image or size (`cpu`) for an Android device | Nothing for the operator; Android size and image are fixed by profile |
| `ANDROID_KVM_UNAVAILABLE` (503) | Approved node could not be read or reports `0` allocatable KVM devices | Check `orbit-kvm-device-plugin` DaemonSet, `/dev/kvm`, and `orbit-sandbox-manager-android-node` RBAC |
| `ANDROID_READINESS_UNPROVEN` (503) | The profile's Android canary has not passed since startup or its last run failed | Read the canary reason in `docker logs orbit-apiserver`; check pre-pulled image, ADB Secret, NetworkPolicy, webhook, and quota headroom |
| `SANDBOX_ANDROID_ACTION_UNSUPPORTED` (400) | Caller tried a Linux-only operation (`wake`, `seed`, `mount`, `cp`, `exec`/`bg_run`) on an Android sandbox | Nothing for the operator; Android devices are ephemeral and accessed via `orbit sandbox adb` / `screenshot` / `reset` |
| `SANDBOX_ANDROID_REQUIRED` (400) | Caller tried an Android-only operation (`adb`, `screenshot`, `reset`) on a Linux sandbox | Nothing for the operator |
| `ANDROID_RESET_IN_PROGRESS` (409) | A reset is already running for this Android device | Wait for the active reset to complete |
| `ANDROID_ADB_TRANSPORT_LOST` (404 / relay error) | Local ADB bridge or in-Pod relay lost transport to `adbd` | `orbit sandbox adb` reconnects across apiserver handovers; if the device stopped (`LOST`), create a new Android sandbox |
| `ANDROID_DEVICE_RESET` (relay error) | In-flight ADB stream ended because the device was reset | Re-run ADB commands once the reset finishes |
| `ANDROID_EXEC_REFUSED` (admission webhook) | Admission rejected an unauthorized `pods/exec` command against an Android run Pod | Only the sandbox manager's fixed `emu-init` relay/screenshot commands are admitted |

Inside an Android Pod, `emu-init` reports structured watchdog/boot failure reasons on the sandbox row (`failure`):
- `BOOT_TIMEOUT`: Quick Boot did not reach `sys.boot_completed=1` and authenticated ADB before `bootTimeoutSeconds` (120 s).
- `ADB_AUTH_FAILED`: mounted `adbkey` Secret does not match the image's baked `adbkey.pub`, `adbd` skipped auth, or build is not secure `user`.
- `SNAPSHOT_LOAD_FAILED`: thin AVD scratch preparation or Quick Boot snapshot restore failed.
- `ADB_OFFLINE`: three consecutive authenticated ADB health checks failed while running (sandbox transitions to `LOST` -> `PURGED`).

A device that stopped `LOST` or `NETWORK_UNCONFINED` is told to its session and stays on `sandbox_list` for 24 hours
with its `failure` ([when a sandbox stops on its own](#when-a-sandbox-stops-on-its-own)).

### Turning off Android sandboxes

1. Set `sandbox.android.enabled` to `false` in `data/managed-runners/profile.json`, check the file with
   `parseManagedRunnerProfile`, and recreate `apiserver` (`docker compose up -d --no-deps --force-recreate
   apiserver`). Linux gVisor sandboxes continue running uninterrupted.
2. Every new Android create immediately answers `403 ANDROID_SANDBOX_DISABLED`, and Android canaries stop running.
3. Because Android devices keep no PVCs, stopping any remaining device transitions it straight to `PURGED`. To end all
   running Android Pods immediately without waiting for TTLs or user stops:
   `$S delete pod -l orbit.dev/sandbox-kind=android` (keep `sandbox-egress` and the admission webhooks in place).
   To remove the KVM device plugin afterwards, delete DaemonSet `kube-system/orbit-kvm-device-plugin`.

## Windows sandboxes

Windows sandboxes run one curated profile, `win11-dev` (Windows 11 Enterprise Evaluation, with swtpm TPM 2.0 and
OVMF Secure Boot), as a QEMU/KVM machine in a hardened runc Pod on the KVM node. They share the namespace, the
`sandbox-egress` NetworkPolicy, the `sandbox-budget` ResourceQuota, both admission webhooks and the KVM device plugin
with Android. Like Android, they are ephemeral: an `emptyDir` instead of a Ceph PVC, no wake, and a stop discards
the machine. The profile's `sandbox.windows` section turns them on independently of Linux and Android. The design is
[windows-sandbox-design.md](windows-sandbox-design.md), and the image is built as its
[README](../deploy/managed-runner/windows-sandbox-image/README.md) says.

**Licensing.** The image runs a Microsoft evaluation edition. Windows serves only the owner's own account until the
owner settles production licensing ([design §9](windows-sandbox-design.md#9-operator-prerequisites-licensing-and-rollout-checks)).

### Prerequisites for Windows on the KVM node

1. **KVM, the device plugin and node-read RBAC,** as for Android ([above](#prerequisites-on-the-kvm-node)). Windows
   and Android share the plugin's slots (`count: 2` on `.3`), so two KVM sandboxes of either kind run at once
   and the next ones wait `QUEUED` for a slot, with no Pod.
2. **The passt security profiles.** Every Windows Pod names the seccomp profile
   `/var/lib/kubelet/seccomp/profiles/orbit-win-passt.json` and the AppArmor profile `orbit-win-passt`. Without them
   the Pod stays in `CreateContainerError`. Install them with
   `deploy/managed-runner/windows-sandbox-image/node/node-profiles.sh install`, and again after any passt,
   containerd or kernel upgrade.
   Check: `ls /var/lib/kubelet/seccomp/profiles/orbit-win-passt.json` and
   `grep -c orbit-win-passt /sys/kernel/security/apparmor/profiles` (at least 1).
3. **Ephemeral-storage quota.** A Windows Pod requests 16 GiB of ephemeral storage, so the quota's 8Gi refuses every
   one. `.3` runs `requests.ephemeral-storage` and `limits.ephemeral-storage` at **40Gi** (owner, 2026-12-13). CPU
   and memory stay as they are. Keep the annotation in step with the values:

   ```bash
   $S get resourcequota sandbox-budget -o json > sandbox-budget-before.json   # the backup
   $S patch resourcequota sandbox-budget --type merge -p '{"spec":{"hard":{
     "requests.ephemeral-storage":"40Gi","limits.ephemeral-storage":"40Gi"}}}'
   $S get resourcequota sandbox-budget -o jsonpath='{.status.hard}'           # read back
   ```

   A Windows Pod of 4 cores, the default, holds 2 CPU (limit 8) and 16 GiB of memory; one of 2 cores 2 CPU (limit 4)
   and 8 GiB. Either holds 16 GiB of ephemeral storage, with request equal to limit for memory and storage. KVM Pods run only on `workstation`, which has 8 allocatable CPU. The quota's
   `requests.cpu` was raised to 16 and `requests.memory` to 64Gi (owner, 2026-12-21), so the node is now the tighter
   limit. Runners and Linux sandboxes on `workstation` count against it too, and with `hpc` cordoned on 2026-12-21
   the Android canaries could not be placed beside one Windows machine ("Insufficient cpu").
4. **Disk on `/`.** One image revision takes about 29 GiB of containerd's store on `/` (compressed blobs plus the
   unpacked snapshot). Keep `/` under kubelet's image-GC high mark (85% on `.3`) with room for one more revision
   during a rollover. Kubelet GC removes any image no Pod is using, a pinned Windows image included. A create after
   that pulls about 14 GB first (about 7 minutes on `.3`), which does not fit the 5-minute `STARTING` deadline.

### Images, pre-pull and the registry's prune

1. Publish the image on the KVM node itself, as the [image README](../deploy/managed-runner/windows-sandbox-image/README.md#publishing)
   says. It prints the `sandbox.windows.profiles` entry with the image pinned by digest.
2. Pre-pull that digest on the node before any profile names it:
   `k3s crictl pull 10.66.0.3:30500/orbit-windows-win11-dev@sha256:<digest>`.
3. **Keep the pin among the 3 newest tags.** The registry's hourly prune
   (`deploy/registry/prune.yaml`) keeps the 3 newest tags of each repository and what production (`10.66.0.4`)
   pulled. Production never pulls a sandbox image: the k3s node does, by digest, so nothing else protects the pin.
   A third newer push to `orbit-windows-win11-dev` deletes the pinned manifest while the profile still names it.
   The next create on a node without the image then fails. So move the profile's pin to a new image before the third
   newer tag is pushed, and check after each push:

   ```bash
   R=http://10.66.0.3:30500/v2/orbit-windows-win11-dev
   curl -s -o /dev/null -w '%{http_code}\n' -I \
     -H 'Accept: application/vnd.oci.image.manifest.v1+json, application/vnd.docker.distribution.manifest.v2+json' \
     "$R/manifests/sha256:<the profile's digest>"    # 200; a 404 means the pin is gone
   curl -s "$R/tags/list"                             # at most 3 tags
   ```

### Profile configuration (`sandbox.windows`)

Back up `data/managed-runners/profile.json` first (`cp -p profile.json profile.json.bak-<UTC time>-before-windows`).
Then add `sandbox.windows` inside it (while `ORBIT_MANAGED_RUNNER_SANDBOX_ENABLED=true`):

```json
"windows": {
  "enabled": true,
  "kvmGid": 105,
  "kvmResourceName": "devices.kubevirt.io/kvm",
  "nodeSelector": {
    "kubernetes.io/hostname": "workstation",
    "kubernetes.io/os": "linux",
    "kubernetes.io/arch": "amd64"
  },
  "profiles": {
    "win11-dev": {
      "image": "10.66.0.3:30500/orbit-windows-win11-dev@sha256:<digest>",
      "cpuMillis": 2000,
      "cpuLimitMillis": 4000,
      "memoryMiB": 8192,
      "ephemeralMiB": 16384,
      "guestCpus": 4,
      "guestMemoryMiB": 6144,
      "tpm": true,
      "secureBoot": true
    }
  },
  "canary": {
    "intervalSeconds": 600,
    "deadlineSeconds": 180,
    "bootTimeoutSeconds": 60
  }
}
```

The sizes are fixed: the parser refuses any other value, and a create may choose only the profile. `win11-dev` is the
only profile and the default; any other name a caller gives is `400 WINDOWS_PROFILE_UNKNOWN`. Check the file with
`parseManagedRunnerProfile` ([before switching on](#before-switching-on)); its result's `sandbox.windows` must not
carry an `error`. Then recreate the apiserver (`docker compose up -d --no-deps --force-recreate apiserver`). An
invalid `sandbox.windows` turns off Windows alone (`WINDOWS_PROFILE_INVALID`). Linux and Android carry on.

### Readiness and a live check

At startup and every `canary.intervalSeconds`, the apiserver reads KVM on the node and runs one canary Pod,
`sandbox-windows-canary-<uuid>`. The canary restores the image and proves, from the outer Pod and from inside the
guest, that every private target, cluster DNS and `10.0.2.2` gets no connection and that public DNS and HTTPS work.
It also proves that the Pod has no listener, that Secure Boot and the TPM are present, the clock is set, `C:` has
its baked free space, and the evaluation has 14 days or more left. Running machines repeat the network and listener
checks every five minutes. A breach kills the machine (`NETWORK_UNCONFINED`) and refuses Windows creates until a
later canary passes.

```bash
docker logs orbit-apiserver 2>&1 | grep 'sandbox readiness'
```

Expect `win11-dev Windows canary is ready` beside the three Linux checks and the Android canaries. A canary that
finds no room in the quota waits for the next sweep, as Android's does.

One machine end to end, from a runner on a release with Windows support (Linux, macOS or Windows):

```bash
orbit sandbox create --kind windows --seed checkout --purpose "Check Windows sandboxes"
orbit sandbox exec <id> -- pwsh -NoProfile -Command 'cd C:\work; go version'
orbit sandbox cp <id>:C:/work/go.mod .
orbit sandbox screenshot <id> --out screen.png
orbit sandbox reset <id>                  # back to the clean image in the same Pod; the TTL is kept
orbit sandbox stop <id>                   # PURGED, with nothing left behind
```

An agent runs the same with `bg_run {sandbox: <id>}`. On Windows the command runs in PowerShell 7 in `C:\work`.

`--seed checkout` needs the session's runner-hosted background job socket. A create run by a script inside a
`bg_run` job has none: the sandbox starts, and its seed fails after 2 minutes with "no byte of it arrived". Create
with `--seed none` there and copy the files in with `orbit sandbox cp <dir> <id>:C:/work`.

### Windows failure codes and watchdog reasons

| Code | Meaning | What to do |
| --- | --- | --- |
| `WINDOWS_SANDBOX_DISABLED` (403) | `sandbox.windows` is absent or `enabled: false` | Add the section, or set `enabled: true`, and recreate the apiserver |
| `WINDOWS_PROFILE_INVALID` (503) | `sandbox.windows` failed parsing | Run `parseManagedRunnerProfile`, fix the named field, recreate the apiserver |
| `WINDOWS_PROFILE_UNKNOWN` (400) | The caller named a profile other than `win11-dev` | Nothing for the operator |
| `WINDOWS_PROFILE_FIXED` (400) | The caller passed an image or a size | Nothing for the operator |
| `WINDOWS_KVM_UNAVAILABLE` (503) | The node could not be read, is not Ready, or has no allocatable KVM | Check the device plugin, `/dev/kvm` and the node-read RBAC |
| `WINDOWS_READINESS_UNPROVEN` (503) | No canary has passed since startup, the last failed, a breach came later, or the evaluation ends within 14 days | Read the canary's reason in the apiserver's log. Check the pre-pull, the security profiles, the policy, the webhooks and the quota. For an expiring evaluation, roll out a rebuilt image |
| `WINDOWS_RESET_IN_PROGRESS` (409) | Another reset of the machine is running | Wait for it |
| `SANDBOX_WINDOWS_ACTION_UNSUPPORTED` (400) | `wake`, a worktree mount or `adb` on a Windows sandbox | Nothing for the operator |

PID 1 (`orbit-win-init`) records one of these reasons when a machine ends: `BOOT_TIMEOUT`, `RESTORE_FAILED`,
`AGENT_OFFLINE`, `AGENT_PROTOCOL`, `GUEST_PANIC`, `QEMU_EXIT`, `HELPER_EXIT`, `RESET_FAILED`, `GUEST_CHECK_FAILED`,
`DISK_FULL`, `IMAGE_EXPIRED` and `NETWORK_UNCONFINED` ([design §6](windows-sandbox-design.md#6-the-supervisor)).
Before the machine was first ready the row fails with the reason; afterwards it is `LOST` with the reason as its
detail. `RESTORE_FAILED` on every create after a node change (QEMU, kernel or CPU) means the image has to be baked
again on the node.

What to do about the ones an operator meets:

- `DISK_FULL`: the writable overlay reached 14 GiB of the 15 GiB emptyDir. On the first production image this fired
  on ordinary work. About 1.5 min after a restore, the storage optimizer's overdue `ScheduledDefrag` task
  defragmented `C:` for five minutes and put ~11 GiB into the overlay. Each moved cluster is new overlay space, and
  the old ones never came back because the guest's bulk retrim failed with the Windows defragsvc regression against
  virtio's default discard granularity (guest error 40004 / Defrag event 264). NTFS makes the moves for defragsvc,
  so no process is charged for the writes. The fix is in the image and supervisor source from 2026-12-16 and in the
  `win11-dev` image built from it on 2026-12-19: `ScheduledDefrag` and the other burst writers are off at bake and
  the virtio-blk device reports `discard_granularity=64K`, so `Optimize-Volume -ReTrim` completes and the overlay
  can shrink. On that image the 129 root runner-go tests peak at about 4.7 GiB of overlay; in production on
  2026-12-21 (`sha256:695c1117…`) the list passed in one command, 32 minutes, with no `DISK_FULL`. A guest on it
  that still grows into the guard is a regression: capture its overlay series and its Defrag events (258 = a pass
  ran) and report it.
- `AGENT_OFFLINE`: three consecutive 5 s heartbeats went unanswered. A guest under extreme CPU pressure can stop
  answering; so can a guest that hangs. Restarting Windows from inside the guest ends in that shape too. The agent
  stops with Windows, and the supervisor ends the sandbox before Windows is back: on the production image,
  `shutdown /r /t 5` gave `AGENT_OFFLINE` 28 s later (2026-12-16). So **restarting Windows inside a sandbox ends the
  sandbox: use `orbit sandbox reset <id>`, which is the supported way to a clean machine.** The `AGENT_OFFLINE` seen
  during a seed on the first image (2026-12-15) did not recur in four seeded runs on the 2026-12-19 image at the same
  2 CPU request; its cause was not found.
- `BOOT_TIMEOUT`, `RESTORE_FAILED`, `GUEST_PANIC`, `QEMU_EXIT`, `HELPER_EXIT`, `RESET_FAILED`,
  `GUEST_CHECK_FAILED`, `IMAGE_EXPIRED`, `NETWORK_UNCONFINED`: read the message; for a recurring one, the node's
  KVM, the image's machine/CPU pins and the canary's log are the first places to look.

### What limits a Windows sandbox in v1

- **Two KVM slots, shared with Android.** There is no limit per account: a create past the two slots, or past the
  quota, waits in the queue with its position, and its session is told when it starts. Linux sandboxes that fit start
  meanwhile. `orbit_sandbox_queue_length{cause="scheduler"}` counts the ones that wait for a slot.
- **The disk fills before Windows says so.** The supervisor ends a machine with `DISK_FULL` when its overlay, the file
  on the node that holds everything the guest has written since its restore, reaches 14 GiB. Space that Windows has
  freed still counts until a retrim gives it back, so `C:` can show free space when it happens. The first image on
  `.3` (`sha256:24c57c4c…`) reached it on ordinary Go work; the cause and the fix are under `DISK_FULL` above.
- **A lost machine takes its files with it.** `LOST` (`DISK_FULL`, `AGENT_OFFLINE` and the rest) discards the disk.
  Copy results out as they are made.
- **A Windows machine can make other sandboxes wait.** It holds 2 of `workstation`'s 8 CPUs, and 16 GiB of its
  memory at 4 cores, for as long as it runs,
  beside the runners and any Linux sandbox placed there.

### Operator checks for Windows

- **The canary.** `sandbox-windows-canary-<uuid>` runs on start, every ten minutes, and after a breach or a pin
  change; it holds a KVM slot and 2 CPU for about a minute and gives way to any other sandbox that fits.
- **Disk.** A run Pod's overlay is at `/var/lib/kubelet/pods/<uid>/volumes/kubernetes.io~empty-dir/scratch/disk.qcow2`
  on the node; `du` of that directory is what the watchdog counts. From inside the guest, `Optimize-Volume
  -DriveLetter C -ReTrim` must complete without error on the fixed image; the Defrag event log shows each pass.
- **The guest's clock.** Every restore's `set-time` jumps the clock by the image's age; the task scheduler stamps
  overdue tasks at the jump without running them, so `LastRunTime` alone does not mean a task ran. The disable list
  that keeps the burst down is in the image README; the monthly rebuild rechecks it against times clearly later
  than `set-time` only.

### The monthly rebuild and the evaluation clock

The evaluation runs 90 days from the image's install, not from each restore. The canary refuses Windows creates once
fewer than 14 days are left, so a missed rebuild ends in `WINDOWS_READINESS_UNPROVEN`, never in an expired guest. A
machine whose evaluation runs out while it runs ends with `IMAGE_EXPIRED`. Rebuild every month, after Patch Tuesday:

1. Check the room on `/` (prerequisite 4) and that no Windows sandbox or Android device needs the KVM slot the bake
   takes. Bake and publish a new commit, as the image README says. Recheck its restore-time task list.
2. Pre-pull the new digest on the node.
3. Back up the profile, point `sandbox.windows.profiles["win11-dev"].image` at the new digest, check it with the
   parser and recreate the apiserver. The next canary proves the new image. Running machines keep the image they
   started with.
4. Keep the previous image as the rollback until the new one has run for a while, then retire it (below).

To roll back, change only the `image` line back to the previous digest, under the upgrade lock, and recreate the
apiserver. Restore the whole backup only if `diff` shows that line as the sole change since it was taken: other
releases rewrite the profile too (the Cloud Runner image, twice on 2026-12-21), and a whole restore would undo them.

To see how long the running image has left, read `evaluationDaysLeft` in a machine's `ctl status`, or the canary's
ready line in the apiserver's log.

### Disk pruning on the node

Keep at most two revisions of `win11-dev` on the node: the one the profile pins and its rollback. Retire an older
one only when no Pod uses it (`$S get pods -l orbit.dev/sandbox-kind=windows -o jsonpath='{..image}'`):

1. On the node: `k3s crictl rmi 10.66.0.3:30500/orbit-windows-win11-dev@sha256:<old digest>`.
2. Its tag in the registry, by the manifest's digest, then the registry's garbage collection, as
   `deploy/registry/prune.yaml` describes. Never delete the digest the profile names.
3. A bake's working directory, `/var/lib/orbit-windows-bake/<commit>` (about 20 GiB), once no rewrap of it is
   planned.

On `.3`, deleting anything needs the owner's approval of the exact list first.

### Turning off Windows sandboxes

1. Set `sandbox.windows.enabled` to `false` in the profile (or restore the backup made before it was added). Check it
   with `parseManagedRunnerProfile` and recreate the apiserver. Linux and Android sandboxes carry on.
2. New Windows creates answer `403 WINDOWS_SANDBOX_DISABLED`, the Windows queue is cancelled and the canary stops.
   Running machines are stopped and purged.
3. To end any Windows Pod at once: `$S delete pod -l orbit.dev/sandbox-kind=windows`. Keep `sandbox-egress`, the
   webhooks and the quota in place.
4. Then retire the image pins and free their disk (above). The migrations and the kind-aware sweeps stay.

## macOS sandboxes

macOS sandboxes run one curated profile, `macos26-dev`, as Tart VMs on a Mac. They have no Pod: the apiserver reaches each
Mac through its host channel, installed as its [README](../deploy/managed-runner/mac-channel/README.md) says. They
are ephemeral, with no wake, and take nothing of the namespace's quota. The profile's `sandbox.macos` section turns
them on independently of Linux, Android and Windows. The design is [macos-sandbox-plan.md](macos-sandbox-plan.md).

**Licensing.** Only the account that `ownerAccountId` names can create one ([plan §1](macos-sandbox-plan.md)). Every other account,
an administrator's too, is answered `403 MACOS_OWNER_ONLY`.

### Profile configuration (`sandbox.macos`)

```json
"macos": {
  "enabled": true,
  "ownerAccountId": "<the owner's account id>",
  "hosts": [
    { "name": "mac-mini-1", "url": "http://10.66.0.5:7400", "tokenSecret": "/run/secrets/orbit-mac-mini-1.token" }
  ],
  "profiles": {
    "macos26-dev": { "image": "10.66.0.3:30500/orbit/macos26-dev@sha256:<digest>", "guestCpus": 4, "guestMemoryMiB": 4096 }
  },
  "canary": { "intervalSeconds": 600, "deadlineSeconds": 180 }
}
```

- `hosts[].name` is the `instanceId` of the Mac's channel. A sandbox's row keeps it, so never give one Mac's name to another.
- `hosts[].url` may be plain HTTP only to a private IPv4 address.
- `hosts[].tokenSecret` is the path, in the apiserver's container, of a file with the channel's `tokenFile` value. Only its
  owner may read it (mode 0600), and it is read again for every request.
- `guestCpus` and `guestMemoryMiB` say what the Mac's channel gives a guest. The channel decides; these are what Orbit shows and meters.
- One channel serves one deployment: a machine has only its name, so another deployment's sweep would delete it as an orphan.

How many machines run at once is the channel's `maxMachines`. With no free slot, a sandbox waits in the queue. Check the file
with `parseManagedRunnerProfile` ([before switching on](#before-switching-on)), then recreate the apiserver. An invalid
section turns off macOS alone.

### Readiness, refusals and reasons

Every minute the apiserver asks each Mac how it is. At startup and every `canary.intervalSeconds` it makes a canary machine there:
the channel waits up to 20 s for the guest's network and proves it before it calls it ready, and the apiserver then checks the guest agent and its clock.
The canary needs a free slot. On a Mac that is already proven, it gives way to waiting sandboxes.
`docker logs orbit-apiserver 2>&1 | grep 'sandbox readiness'` shows both.

| Code | Meaning | What to do |
| --- | --- | --- |
| `MACOS_SANDBOX_DISABLED` (403) | `sandbox.macos` is absent or `enabled: false` | Add the section, or set `enabled: true`, and recreate the apiserver |
| `MACOS_OWNER_ONLY` (403) | The account is not `ownerAccountId` | Nothing for the operator |
| `MACOS_PROFILE_INVALID` (503) | `sandbox.macos` failed parsing | Fix the field the message names, and recreate the apiserver |
| `MACOS_PROFILE_UNKNOWN`, `MACOS_PROFILE_FIXED` (400) | Another profile, or an image or a size, was asked for | Nothing for the operator |
| `CONSOLE_LOCKED` (503) | Every Mac's console is locked | Unlock the Mac, then create the sandbox again |
| `MACOS_HOST_UNAVAILABLE` (503) | Every Mac is out of reach or has not baked the image | The message says which. Bake the image if that is what it names |
| `MACOS_READINESS_UNPROVEN` (503) | No canary has passed since startup, the last failed, or a breach came later | Read the canary's reason in the log |
| `MACOS_RESET_IN_PROGRESS` (409) | Another reset of the machine is running | Wait for it |
| `SANDBOX_MACOS_ACTION_UNSUPPORTED` (400) | `wake`, a worktree mount or `adb` on a macOS sandbox | Nothing for the operator |

A sandbox already accepted fails when every Mac is locked at its turn; one accepted while a Mac still has a slot waits in the
queue when that Mac is full. A Mac that does not answer for five minutes has lost
its machines: their sandboxes are `LOST`, and the sweep deletes what is still there ten minutes after the Mac is back.

### Production's Mac and its limits

Since 2026-12-26 production's one Mac is `mac-mini-1` (10.66.0.5, M4, 16 GiB), which is also the owner's desktop. The channel is
in `~/orbit-macvm/prod` of the user `long`, and answers 10.66.0.4 alone. What that means:

- **One sandbox at a time, with 4 GiB.** A second one, and the canary, wait in the queue until the first ends.
- **No sandboxes while the Mac is locked.** macOS restores a saved VM only in an unlocked console session. A new create is
  refused with `CONSOLE_LOCKED`, and a queued one fails at its turn.
- **None while the Mac is off or restarting.** FileVault is on, so after a restart nothing runs until the owner logs in;
  launchd then starts the channel. Creates are answered `MACOS_HOST_UNAVAILABLE`, then `MACOS_READINESS_UNPROVEN` until a canary passes.
- **None below 15 GiB free on its disk** (`minFreeBytes`). A full disk counts as no room: a sandbox waits in the queue, with no word
  of the disk, and a running one ends with `DISK_FULL`. A loaded run needs a few GiB for its clone and for swap, so keep 18 GiB free.
- **A busy Mac is slow, and its creates may fail.** Other sessions build on it. The creates that failed on 2026-12-26 failed because
  the channel's network check gave up too early ([research](macos-sandbox-research.md#m10-results-production-on-the-owners-mac-2026-12-26-one-vm)), not because of the load, but a create under a load average of several hundred has not been proven since.
- **Some sandboxes have no main display, and their first screenshot can take longer.** Until 2026-12-26 a screenshot failed for good in such a guest. The channel (`c5cf0478ec` or later) now
  captures its active display: 100 of 100 creates in a row gave a whole desktop, the 2 without a main display after 3.4 and 6.7 s ([research](macos-sandbox-research.md#a-screenshot-without-a-main-display-fixed-in-the-channel-2026-12-26)).
  As in any new sandbox, the first screenshot waits for the desktop until 20 s after the restore at most, and says so if it may be incomplete. Programs in the guest that ask macOS for its main display still find none;
  `orbit sandbox reset` cleared that in the one sandbox where it was tried, and discards the checkout and what was installed. Running `screencapture` as a sandbox command does not work in any guest, since macOS allows it
  only to what Tart's agent starts.
- **Two changes wait for the next guest image** and are unproven until it is baked: the guest agent captures the active display itself, and Tart's guest agent runs as `Interactive`, so that a heavy build does not starve the heartbeats.
- **A guest that has really hung holds the slot for up to 65 s,** and its teardown comes on top. The channel asks the guest agent for its status one call at a time, each
  with 20 s to answer, and gives the guest up at the first 5 s beat after 60 s without an answer. The sandbox is then `LOST` with `AGENT_OFFLINE`. The limit is that long because a
  heavy build can keep a healthy guest from answering for 10 s and more. A VM that ends is noticed at once, and a disk at its floor within 5 s. The channel's log names every silence of more than
  15 s that ended with an answer (`of silence`).
- **`--seed checkout` needs runner 0.2.4-beta.32 or later** on the session's own machine (the fix is `6a53f91a6d`). With an older one the sandbox runs without the checkout and says `/Users/orbit/work is not empty`,
  because of a file that the image has there. There, remove `/Users/orbit/work/.metadata_never_index` and copy the files in with `orbit sandbox cp`.
  From 0.2.4-beta.32 it is proven ([run](macos-sandbox-research.md#m10-results-production-on-the-owners-mac-2026-12-26-one-vm)). The seed is the session's own checkout, so one made from an old commit brings
  that commit's code, and its `.orbit/checkout-exclude` too: files that a newer list keeps are missing in it. Start from a current commit before you seed.

The Mac's state is in its channel's log, `~/orbit-macvm/prod/channel.log`. Each `ready` line there says how long a create took and how long
it waited for the guest's network (`networkTries`, `networkMs`). In `~/orbit-macvm/prod/bin` each channel binary is kept under its commit beside `orbit-mac-channel`, the one that
runs. To go back, copy the older one over it while no sandbox runs, and restart the LaunchAgent: `launchctl kickstart -k gui/$(id -u)/org.orbit.mac-channel`.

**Moving to a dedicated Mac.** Set it up as [plan §9 M2](macos-sandbox-plan.md#9-decisions-for-the-owner) says and install a channel with an
`instanceId` of its own ([README](../deploy/managed-runner/mac-channel/README.md)). Bake the image there. Then add it to `hosts` and recreate the
apiserver. Once its canary passes, take `mac-mini-1` out of `hosts`, but only when it has no machine left, since Orbit no longer reaches a
Mac that is not listed. Recreate the apiserver again, and take the channel off the old Mac as the README says.

### Turning off macOS sandboxes

On 10.66.0.4 the profile from before macOS is `data/managed-runners/profile.json.bak-20261226T070702Z-before-macos`. Putting it back with
`cp -p` and a rename, and recreating the apiserver, was tried on 2026-12-26: creates were then refused with `MACOS_SANDBOX_DISABLED`. The apiserver
answered 502 for 15 to 19 s each time it was recreated. **Do not put that copy back any more:** it undoes every later change of the profile, and the
deploy of v0.2.4-beta.32 the same day has since changed the hosted runners' image in it. Set `enabled` instead, as below.

Stop the running macOS sandboxes first. Then set `sandbox.macos.enabled` to `false` and recreate the apiserver. Once it is off
the apiserver no longer reaches the Macs, so a machine still running stays until its channel is restarted, which deletes it.

## Sandbox previews

Linux sandboxes can expose a high TCP port (`1024–65535`, excluding `7420` and `7421`) on an HTTPS preview URL under
a dedicated registrable domain (`*.PREVIEW_DOMAIN`, never `orbitd.io`; [cloud-services-design.md](cloud-services-design.md)).
Traffic flows from Cloudflare to the gateway (`gateway/preview-listener/`), which calls `apiserver` `GET /api/preview/authorize`
via `auth_request`, strips `__Host-orbit_preview`, and proxies to `orbit-preview-edge` over a WireGuard-only NodePort
(`10.66.0.3:30742`). `orbit-preview-edge` verifies the short-lived HMAC-signed `X-Orbit-Preview-Target` header and opens
a key-pinned Ed25519 TLS 1.3 (`ALPN: orbit-ingress/1`) tunnel to `<podIP>:7421` inside `orbit-sandbox-init`, which
forwards to `127.0.0.1:<port>`. `sandbox-egress` is never edited.

The cluster manifests live in [deploy/managed-runner/preview/README.md](../deploy/managed-runner/preview/README.md) and
the gateway templates in [gateway/preview-listener/README.md](../gateway/preview-listener/README.md).

### Prerequisites and turning on

1. **Dedicated preview domain (`PREVIEW_DOMAIN`).** Provision a separate registrable domain (`.3` uses `orbitd.app`) as
   a Cloudflare-proxied wildcard (`A *.<PREVIEW_DOMAIN>`) in `Full (strict)` SSL mode, and install an origin TLS
   certificate for `*.<PREVIEW_DOMAIN>` on the gateway host.
2. **Confirm NetworkPolicy RBAC and admission webhook.** Previews reuse the mount-direct kit's Role, RoleBinding, and
   validating webhook ([deploy/managed-runner/mount-direct/README.md](../deploy/managed-runner/mount-direct/README.md)).
   Confirm both exist before enabling previews:

   ```bash
   $S get role,rolebinding orbit-sandbox-manager-mount-peer
   $K get validatingwebhookconfiguration orbit-cloud-sandbox-network-policy
   ```

   If either is missing, apply `policy-admission-webhook.template.json` first (so the manager's NetworkPolicy rights are
   bounded before they are granted) and then `manager-rbac.json`.
3. **Publish digest-pinned images** on the build host (with WireGuard access to `ORBIT_REGISTRY`):

   ```bash
   ORBIT_REGISTRY=10.66.0.3:30500 deploy/two-stage/publish-preview-edge.sh v<version>
   ORBIT_REGISTRY=10.66.0.3:30500 deploy/two-stage/publish-sandbox-images.sh v<version>
   ```

   Record the printed `orbit-preview-edge@sha256:...` digest for the Deployment and the new `orbit-sandbox-base@sha256:...`
   digest for `sandbox.baseImage` in `profile.json`. Older `orbit-sandbox-base` images without `ctl expose` answer
   `PREVIEW_BASE_IMAGE_TOO_OLD` until the sandbox is stopped and woken on the new base image.
4. **Apply `deploy/managed-runner/preview/`** in order (`--dry-run=server` first on every manifest):
   - `namespace.json` (`orbit-cloud-ingress`, Pod Security `restricted`).
   - Create Secret `orbit-cloud-ingress/orbit-preview-edge-keys` from a temporary `0700` directory with `hmac.key`
     (64 lowercase hex digits = 256-bit key; both `apiserver` and `orbit-preview-edge` hex-decode it to the same 32 raw
     bytes) and `ed25519.key` (PKCS#8 PEM). Extract `edgePublicKey` as 64 lowercase hex digits and confirm it matches
     `edgePubKeyHex=...` in the Deployment's startup log. Never commit or log either private key.
   - Render and apply `network-policy.template.json` (`orbit-preview-edge-lockdown`: ingress TCP `8080` from the gateway
     host `10.66.0.4/32` only; egress TCP `7421` to `orbit-cloud-sandboxes` Pods labelled `orbit.dev/sandbox-pod=run` only).
   - Render and apply `deployment.template.json` pinned by `nodeSelector["kubernetes.io/hostname"]` to the NodePort host
     (`workstation` on `.3`, required by `externalTrafficPolicy: Local`), with `--pod-cidr=10.42.0.0/16` and
     `--allowed-namespaces=orbit-cloud-sandboxes`, and `service.template.json` (`NodePort` `30742`).
5. **Configure the apiserver profile, switch, and gateway:**
   - Back up `data/managed-runners/profile.json`, update `sandbox.baseImage` to the new `orbit-sandbox-base@sha256:...`,
     and add `sandbox.preview`:

     ```json
     "preview": {
       "domain": "orbitd.app",
       "edgeNamespace": "orbit-cloud-ingress",
       "hmacKey": "<64 lowercase hex digits matching orbit-preview-edge-keys/hmac.key>",
       "edgePublicKey": "<64 lowercase hex digits matching orbit-preview-edge-keys/ed25519.key>"
     }
     ```

   - Check the profile with `parseManagedRunnerProfile` ([Before switching on](#before-switching-on)).
   - Render `gateway/preview-listener/http/preview.conf` (and `server/listen.conf` for origin TLS) pointing at
     `10.66.0.3:30742`, mount `./gateway/preview-listener:/etc/nginx/preview-listener:ro`, check `nginx -t`, and
     recreate `gateway`.
   - Set `ORBIT_MANAGED_RUNNER_PREVIEW_ENABLED=true` in `.env` (requires `ORBIT_MANAGED_RUNNER_SANDBOX_ENABLED=true`) and
     recreate `apiserver` (`docker compose up -d --no-deps --force-recreate apiserver`).
   - Leave **Admin → Sandboxes → Public previews** **off** until owner-only previews and isolation checks pass.

### Verify

Run after enabling previews and after any change to `orbit-preview-edge`, `orbit-sandbox-base`, or network policies:

- **Edge deployment and lockdown:**
  ```bash
  $K -n orbit-cloud-ingress get deploy,pod,svc,networkpolicy -o wide
  $K -n orbit-cloud-ingress get pod -l app.kubernetes.io/name=orbit-preview-edge \
    -o jsonpath='{.items[0].spec.automountServiceAccountToken}{"\n"}'   # must print false
  $K -n orbit-cloud-ingress logs deployment/orbit-preview-edge --tail=5 # check version & edgePubKeyHex
  ```
  From `orbit-prod` (`10.66.0.4`), `curl -sS -o /dev/null -w '%{http_code}\n' http://10.66.0.3:30742/` must print `403`
  (missing `X-Orbit-Preview-Target`). From any other WireGuard peer (such as `hpc` `10.66.0.2`), connecting to
  `10.66.0.3:30742` must fail (refused/timed out by `orbit-preview-edge-lockdown`).
- **Readiness canary with `:7421` mTLS probes:**
  Check `docker logs orbit-apiserver 2>&1 | grep 'sandbox readiness'` for `the sandbox network is ready`. Each Linux
  readiness canary (`/.orbit/init canary`) proves egress confinement first, then starts `ingressForwarder` on `:7421`
  and proves both `validMtlsReached: true` (pinned-key Ed25519 mTLS reaches `:7421` and proxies to `127.0.0.1`) and
  `wrongKeyRefused: true` (a wrong-key peer is refused with a TLS alert).
- **`sandbox-egress` byte-identical:**
  Compare the canonical spec hash before and after any rollout:
  ```bash
  $S get networkpolicy sandbox-egress -o json | jq -S .spec | sha256sum
  ```
  It must remain unchanged (`4b744ac09a2eb9bc22bb5547127ddd2509f82458dea00c58325637711140d17a` on `.3`).
- **Admission refuses forged policies and `sandbox-egress` edits:**
  Every command below (run as `orbit-sandbox-manager` with `--dry-run=server`) must be denied by
  `networkpolicies.sandboxes.orbit.dev`:
  ```bash
  M=system:serviceaccount:orbit-cloud-sandboxes:orbit-sandbox-manager
  $S --as="$M" delete networkpolicy sandbox-egress --dry-run=server
  printf '%s\n' '{"apiVersion":"networking.k8s.io/v1","kind":"NetworkPolicy","metadata":{"name":"expose-00000000-0000-0000-0000-000000000001"},"spec":{"podSelector":{},"policyTypes":["Ingress"],"ingress":[{}]}}' \
    | $S --as="$M" create -f - --dry-run=server
  ```
- **Isolation with a route open:**
  While a sandbox exposes a port (`orbit sandbox expose <id> <port>`), confirm from inside the sandbox that every
  `sandboxProbeTargets` entry, cluster DNS (`10.43.0.10:53` TCP and UDP), and `orbit-preview-edge` `:8080` are refused
  while `1.1.1.1:443` succeeds; confirm a non-edge Pod (missing edge labels or outside `orbit-cloud-ingress`) is refused
  at TCP `7421` and a wrong-key peer is refused at TLS `7421`; and confirm `curl -sI https://<preview-host>/` without a
  cookie is refused (`401` for non-HTML / `302` challenge for HTML navigation) and never forwards `__Host-orbit_preview`
  to the sandbox app.

### Turn off

- **Turn off public previews only** (keeps owner-only previews working): toggle **Admin → Sandboxes → Public previews**
  off in the web UI. Takes effect on the next request with no apiserver restart; public routes immediately require owner
  authentication.
- **Turn off previews for one account:** the owner turns off **Previews** in **Settings → Sandboxes** (agents cannot turn
  it on). The apiserver's sweep closes the account's open ports via `ctl unexpose` and deletes its `expose-<id>` policies.
- **Turn off previews deployment-wide:**
  1. Set `ORBIT_MANAGED_RUNNER_PREVIEW_ENABLED=false` (or remove it) in `.env` and recreate `apiserver`
     (`docker compose up -d --no-deps --force-recreate apiserver`). Running sandboxes keep running, preview routes return
     `404`, and the next sweep (within a minute) calls `ctl unexpose` on every open port and deletes every `expose-<id>`
     NetworkPolicy.
  2. Unmount `gateway/preview-listener/` from `gateway` and recreate `gateway`.
  3. To stop all edge forwarding immediately without waiting for the sweep or apiserver:
     ```bash
     $K -n orbit-cloud-ingress scale deployment/orbit-preview-edge --replicas=0
     ```
  4. Keep `orbit-cloud-sandbox-network-policy` and `orbit-sandbox-manager-mount-peer` in place if `sandbox.mountDirect`
     is still enabled; never delete `sandbox-egress`.

### Revoke

- **Normal admin revoke (preferred):** Open **Admin → Sandboxes**, find the route in the active previews table, and click
  **Revoke**. Orbit records `revokedAt` on the route (preventing the account from re-exposing that port on the same
  sandbox), runs `ctl unexpose` inside the run Pod (actively closing all open HTTP/SSE/WebSocket connections on that
  port), and deletes `expose-<id>` once no live route remains on that sandbox. Revocation takes effect within seconds.
- **Revoke an entire account:** Disabling the account in **Admin → Users** revokes all its preview routes and stops its
  running sandboxes (`ACCOUNT_DISABLED`).
- **Emergency cluster-side revoke (if the apiserver is unreachable):**
  Deleting `expose-<id>` alone blocks **new** TCP dials within ~0.2 s but does **not** terminate already-established
  conntrack streams. Always run `ctl unexpose` first (or delete the run Pod):

  ```bash
  $S exec sandbox-<sandbox-id>-run -- /.orbit/init ctl unexpose <port>
  $S delete networkpolicy expose-<sandbox-id> --ignore-not-found
  ```

  To cut off every preview on the cluster immediately while investigating an incident:

  ```bash
  $K -n orbit-cloud-ingress scale deployment/orbit-preview-edge --replicas=0
  ```

### Updating to server-started preview apps (`preview-app-v1`)

An `expose` call may optionally carry `command` (and `cwd`, `/work` by default). The apiserver stores `start_command`,
`start_cwd`, `start_failure`, `start_claim_id`, and `start_claim_until` on `managed_sandbox_route` (migration
`2474_preview_start_command`), starts and supervises the command via `ctl configure-service` over `pods/exec` stdin (never in
argv or server logs), and restarts it on each wake or seed completion through the same `SandboxPreviews.open` path. Every
`pods/exec` runs outside database transactions and advisory locks so a slow `configure-service` (for example, waiting out the
`5 s` `SIGTERM` grace when replacing a running app) never hits Prisma's transaction timeout or blocks other sandbox calls of
the same account. Only one start attempt may run per sandbox run across apiserver processes (`start_claim_id` /
`start_claim_until`, carrying a monotonic generation passed to `configure-service` alongside `release = start_claim_id`), only
the caller holding that claim may mark the route `FAILED` or run `ctl unexpose <port> --release <claim>`, and an infrastructure
error immediately releases that caller's own claim so a retry starts fresh instead of waiting on a stale lease; `SandboxSweep`
claims unstarted routes synchronously and polls readiness in the background so a slow preview start never holds up sweeping
other sandboxes. One supervised command runs per sandbox: re-exposing the same port with a new `command` replaces and restarts
it; re-exposing the same port without `command` keeps the saved command; exposing a second port with `command` while another
unrevoked route already has one is refused `409 PREVIEW_COMMAND_CONFLICT` until the first port is unexposed. A command that
exits before it listens fails at once, and one that stays up without binding its port fails after `180 s`
(`DEFAULT_START_TIMEOUT_MS`): both leave the route in `state: FAILED` with `failure` populated and write no `expose-<id>`
NetworkPolicy, and a caller still waiting gets `409 PREVIEW_START_FAILED`. An `expose` with no `command` continues to use
`ctl expose` unchanged, including from older runners.

**How long each party waits for a start.** Only the start itself has the `180 s`:

| Wait | How long | Then |
| --- | --- | --- |
| The start (`DEFAULT_START_TIMEOUT_MS`), from when the supervisor has taken the command | `180 s` while its process is up | `FAILED`: `did not listen on port N within 180s` |
| An `expose` call: an agent's, or the owner's **Start again** (`EXPOSE_ANSWER_MS`) | `60 s` from the call | `200` with `state: STARTING`; the start goes on, and `sandbox_list` or the row shows `LIVE`, or `FAILED` and why |
| A second `expose` during the start | the same `60 s`; it joins the start and makes none | the same `STARTING` |
| A wake or the end of a seed, before the sandbox's `RUNNING` notice | `60 s` | the notice goes out; the start goes on |
| The claim (`start_claim_until`) | `75 s`, renewed every `15 s` while its apiserver polls | only when that apiserver died: the next sweep claims the start and starts the app afresh |
| The wait for a live edit's files (`PREVIEW_MOUNT_WAIT_MS`) | `3 min`, before the start, which has its own `180 s` | the app is started without them |
| The runner's `sandboxExposeTimeout` | `90 s` | not reached: the server answers at `60 s`. The link gateway's `proxy_read_timeout` is `120 s` |

`failure` quotes only what this start wrote. The supervisor's log goes on across starts, stops and wakes, so a start's first
line on stdout and on stderr is `orbit-preview-start <claim>`, and nothing before it is quoted. A command that names
`/mnt/worktree` and fails with no mount up says only that its files are not connected, and `failure` is `null` in every view
that carries `filesReason` or `filesStep`.

1. **Publish and pre-pull `orbit-sandbox-base` (`preview-app-v1`).** Publish a new `orbit-sandbox-base` image via
   `deploy/two-stage/publish-sandbox-images.sh v<version>`, confirm its `org.orbit.sandbox-init.features` label contains
   `preview-app-v1` (which excludes supervised preview processes from `ctl status` `commandsRunning` so 15-minute `IDLE`
   stops still fire, echoes `service.release` in `ctl status`, refuses out-of-order stale `generation` calls in
   `ctl configure-service`, scopes `ctl unexpose <port> --release <release>` to the active release, and falls back to
   `[::1]:<port>` when probing TCP readiness), pre-pull the digest on the k3s nodes (`k3s crictl pull`), and set
   `sandbox.baseImage` in `profile.json` to that digest in the same rollout as the apiserver upgrade.
2. **Existing running sandboxes.** A sandbox started on an older base image keeps working for `expose` without `command`. If
   `expose` with `command` runs on a pre-`service-v3` base image, it returns `409 PREVIEW_BASE_IMAGE_TOO_OLD` asking to stop
   and wake. On a `service-v3` base image predating `preview-app-v1` (whose `ctl status` has no `service.release` field, ignores
   `generation`, and exits `2` on `ctl unexpose --release`), single-start PostgreSQL leasing, transaction-free `pods/exec`,
   infrastructure-error claim release, and CAS completion/failure checks still hold (with `ctl unexpose` falling back after a
   PostgreSQL check that no newer start took over); stopping and waking moves the sandbox onto `preview-app-v1` for supervisor
   `generation` ordering, `service.release` reporting, and `commandsRunning` exclusion. No cluster manifest, RBAC, or admission
   webhook template changes.

**Recorded single-machine lab run (2026-12-28 UTC, `orbit-mr-lab`):**
- **Environment:** k3s `v1.36.5+k3s1`, gVisor (`runsc`), Ceph `20.2.4` RBD `sandbox-data-xfs`, `orbit-sandbox-base`
  `sha256:751ead7bdc597f45fa733a484cdcad682588eb71226eb0461f9f1ec32b0beb9e` (`preview-app-v1`), `orbit-preview-edge` in
  `orbit-cloud-ingress`, and the three sandbox admission webhooks (`orbit-cloud-sandbox-pods`, `orbit-cloud-sandbox-exec`,
  `orbit-cloud-sandbox-network-policy`) backed by `ManagedRunnerAdmissionController`.
- **Supervisor Step 1 check (`sandbox-019b6500-0000-7000-8000-000000000001-run`):** Verified `ctl configure-service` with no
  secrets runs in an ordinary gVisor sandbox run Pod past the 10-minute `defaultUnattachedLimit` without detaching, and
  identified that `ctl status` previously counted the supervised process in `commandsRunning: 1` (resolved in
  `preview-app-v1`).
- **End-to-end server run (`sandbox cf9b33e7-4251-4b64-9dfb-0a23440f6ebb`):**
  - Linux readiness canary passed egress confinement and `:7421` Ed25519 mTLS checks at `16:34:14Z`; sandbox reached
    `RUNNING` on Pod `112f919c-a5b4-4a68-a2a4-20330dc627f5` (`10.42.0.15`) at `16:34:37Z`.
  - `expose` on port `3000` with a failing command (`exit 42`) returned `409 PREVIEW_START_FAILED`, left the preview in
    `state: FAILED`, and created no `expose-<id>` NetworkPolicy (`16:34:42Z`).
  - `expose` on port `3000` with `httpd -f -p 127.0.0.1:3000 -h /work` returned `state: LIVE` at
    `https://p-3000-cf9b33e742514b649dfb0a23440f6ebb.orbitd.app` (`pid: 59`, `startedAt: 16:34:42.87Z`) and answered
    `HTTP/1.1 200 OK` through `orbit-preview-edge` at `16:34:44Z` with `commandsRunning: 0` and `commands: []`.
  - After `920 s` (`15.33` minutes, `16:34:44Z`–`16:50:16Z`) with zero runner command, `pods/exec`, or client attached,
    `GET /` through `orbit-preview-edge` answered `HTTP/1.1 200 OK` (`pid: 59`, `restarts: 0`, `commandsRunning: 0`).
  - `stop` (`16:50:29Z`, `state: STOPPED`) followed by `wake` (`16:50:48Z`) booted a new run Pod
    (`5070f947-a1da-4d28-8b43-a526a425bb79`, `10.42.0.16`), rotated the Ed25519 peer key and `expose-<id>` owner reference,
    automatically restarted the supervised command via `previews.restore`, and answered `HTTP/1.1 200 OK` through
    `orbit-preview-edge` at the same URL.
  - Zero log lines contained the preview command, `sandbox-egress` `.spec` SHA-256 stayed
    `860a321ee6982de3d8154fd80a056fe0672bf39615272453594c2913fba36e59`, and `scripts/managed-runner/lab/stop.sh` shut the
    lab VM down cleanly at `16:52:55Z`.
- **Node 24 + React 19 + Vite 8 startup timings under gVisor (`orbit-vite-bench` `sha256:1cb536ba77a0836a9007e3147554242ebd75f5cfb646c3bebca04ba77289120e`, guest OS page cache dropped before every first start and wake):**
  - `0.5` CPU, `vite preview` (pre-built `dist/`): first start `1.08 s` `expose` wall (`1.00 s` supervisor spawn-to-healthy,
    `0.30 s` first HTTP `/` through `orbit-preview-edge`); after wake `1.01 s` supervisor spawn-to-healthy (`21.52 s` total
    wake including RBD PVC attach and gVisor Pod boot, `0.43 s` HTTP `/`).
  - `0.5` CPU, `npx vite` dev (cold `.vite` dependency pre-bundle on first start, cached on PVC after wake): first start
    `7.29 s` `expose` wall (`7.00 s` supervisor spawn-to-healthy, `0.57 s` HTTP `/`, `0.17 s` `/src/main.jsx`); after wake
    `3.01 s` supervisor spawn-to-healthy (`16.92 s` total wake, `0.46 s` HTTP `/`, `0.17 s` `/src/main.jsx`).
  - `1.0` CPU, `vite preview`: first start `5.49 s` `expose` wall (`5.01 s` supervisor spawn-to-healthy, `1.28 s` HTTP `/`);
    after wake `2.01 s` supervisor spawn-to-healthy (`23.02 s` total wake, `1.90 s` HTTP `/`).
  - `1.0` CPU, `npx vite` dev: first start `4.15 s` `expose` wall (`4.01 s` supervisor spawn-to-healthy, `0.43 s` HTTP `/`,
    `0.17 s` `/src/main.jsx`); after wake `4.01 s` supervisor spawn-to-healthy (`24.82 s` total wake, `0.68 s` HTTP `/`,
    `0.21 s` `/src/main.jsx`).
  - These starts are from the sandbox's own disk on an idle host. The first start limit, `45 s`, was chosen from them and was
    too short for a live edit on a busy one; see the run of 2026-12-31 below.
- **`SIGTERM`-ignoring replacement and wake check on rebuilt `orbit-sandbox-base` (`sha256:c9d1a972dfd7d94f9b7e46471a31bf67d8f7143747cc822377b18b42aa5355c7`, `sandbox 57be1102-73a4-4bdd-95d9-add03c6c9217`):**
  - Started an app ignoring `SIGTERM` (`22:39:32Z`), verified `ctl status` reported `service.release` matching
    `start_claim_id` with `commandsRunning: 0`, and answered `HTTP/1.1 200 OK` through `orbit-preview-edge`.
  - Replaced it via `expose` with a new command (`22:39:38Z`): `ctl configure-service` waited out the `5 s` `SIGTERM` grace
    (`6.10 s` wall time) and ended `LIVE` answering `HTTP/1.1 200 OK` with the new response while a concurrent
    `SandboxLifecycle.create` on the same account completed in `16 ms` without waiting on any transaction or advisory lock.
  - `stop` (`22:39:51Z`) followed by `wake` (`22:40:12Z`) booted a new run Pod (`276018b2-10f6-41f5-bd31-db72e07d7b60`,
    `10.42.0.12`), minted a new release, and answered `HTTP/1.1 200 OK` at the same URL; `sandbox-egress` `.spec` SHA-256
    stayed `860a321ee6982de3d8154fd80a056fe0672bf39615272453594c2913fba36e59` and the lab VM stopped cleanly.

**Live-edit start times (2026-12-31 UTC), from which the `180 s` start limit was chosen.** Vite `8.4.6` and React with 301
source files, started as the guide's live-edit recipe does: source on a read-only mount through the relay from a self-hosted
runner whose load average was about 90 to 130 on 24 cores, `node_modules` on the sandbox's disk, `1.0` CPU. The CPU was shared
with that many busy loops in the sandbox. One run each, but for the warm ones.

| Start | Until the port accepts | Until the page's entry is served |
| --- | --- | --- |
| Warm, CPU free (3 runs) | `0.4` to `0.6 s` | `0.6` to `1.0 s` |
| Warm, 4 busy loops (2 runs) | `3.2`, `5.1 s` | `6.8`, `9.4 s` |
| Warm, 9 busy loops | `6.0 s` | `8.9 s` |
| Warm, 19 busy loops | `78.2 s` | `100.5 s` |
| First after a wake, CPU free | `18.5 s` | `19.7 s` |
| First after a wake, 4 busy loops | `16.2 s` | `20.3 s` |

On a real Cloud runner's busy machine one start in four had not ended at the earlier limit of `45 s`. `180 s` is about twice
the slowest warm start and the first start after a wake together (`97 s`). It costs little: an app that exits still fails at
once, so only an app that stays up without listening on its port, such as one on another port, is reported later than before.

**Recorded production run (2026-12-29 UTC, Orbit Cloud runner `0.2.5-beta.7`):** the original failure, repeated end to end.
The run Pod used `orbit-sandbox-base` `sha256:8fbb9d219f33518196bfdd98c5508ec98d5155335792d814b24b13dbe64467ee`, and the
agent ran OpenCode on `opencode/deepseek-v4.1-flash-free`. Every status below came from the server, not the browser's cache.

| Step | Time | Answer at the same `orbitd.app` URL |
| --- | --- | --- |
| The agent built a static app and gave its link; opened signed in, at 1280 and 390 pixels wide | `12:29:56Z`, `12:30:09Z` | `200` |
| Opened signed out | `12:29:36Z` | `302` to Orbit's sign-in for a page, `401` for a fetch |
| A turn failed: `Free usage limit reached` | `12:46:26Z` | `200` at `12:59:24Z`, 12 min 58 s later |
| **Stop** pressed on the session page | `12:59:52Z` | `503`, "This preview is stopped", at `13:00:14Z` |
| **Start again** pressed, the free model still refusing | `13:00:27Z` | `200` at `13:00:34Z` |

On the same base image, a preview whose app listens on `[::1]` alone answered `200` at `13:03:13Z`, and again at `13:03:55Z`
after a stop and a wake, its saved command starting it. A hosted service created at `13:27:21Z` was live and healthy at
`13:28:09Z`; it has since been deleted.

**A stopped app could still show from the browser's cache.** After Stop, opening the link normally showed the app again, twice,
until the page was reloaded past the cache. `python3 -m http.server` sends `Last-Modified` and no `Cache-Control`, and the
gateway of that day added none, so the browser could reuse the page without asking. The gateway now tells it to ask again
([below](#updating-the-gateways-caching-headers)). An app that sets its own `max-age` can still show for that long: to check
a stop, reload past the cache or use `curl`.

### Updating the gateway's caching headers

The rules, and what Cloudflare does with them, are in
[gateway/preview-listener/README.md](../gateway/preview-listener/README.md#caching). They cover previews and hosted services.
A deploy brings the new template, not the live file: `gateway/preview-listener/http/preview.conf` is rendered by hand.

1. **Deploy the apiserver first.** It then sends `X-Orbit-Preview-Public: 1` for a public app. With the new listener and an
   older apiserver, a public app is treated as owner-only: it works, but no shared cache may keep its files.
2. **Render, compare, test and reload.** On the gateway's host, in the deployment's directory:

   ```bash
   live=gateway/preview-listener/http/preview.conf
   cp -p "$live" "/root/backups/preview.conf.before-caching"   # outside the *.conf glob
   sed -e 's/__PREVIEW_DOMAIN__/orbitd.app/g' \
       -e 's/__PREVIEW_EDGE_UPSTREAM__/10.66.0.3:30742/g' \
       gateway/preview-listener/http/preview.conf.example > /tmp/preview.conf
   diff "$live" /tmp/preview.conf                              # only the caching lines; anything else is a local change to keep
   cat /tmp/preview.conf > "$live"
   docker exec orbit-gateway nginx -t && docker exec orbit-gateway nginx -s reload
   ```

   If `nginx -t` fails, put the backup back at once: a gateway recreated with a file nginx refuses does not start. The reload
   does not interrupt requests, and open WebSockets stay on the old workers until they close.
3. **Look at the answers.** Signed out, a made-up host must answer `404` with `no-store`:

   ```bash
   curl -sS -o /dev/null -D - "https://p-5173-$(printf '0%.0s' {1..32}).orbitd.app/check.js" | grep -iE '^HTTP|^cache-control|^cf-cache'
   ```

   Then, signed in, open an owner-only preview whose app sends no `Cache-Control`: its files must say `private, no-cache`,
   and the same link signed out must answer `401`.
4. **To undo it,** copy the backup over the live file, then test and reload. The apiserver's header does no harm.

Cloudflare's own settings for the domain are separate. Since 2026-12-31 a cache rule bypasses its cache for `*.orbitd.app` and
Browser Cache TTL respects the origin. The listener does not rely on the first. It does rely on the second: at a fixed time,
browsers keep old files again. Files a browser kept before the change stay until their time is up, at most 4 hours.

## Hosted services

Orbit Cloud persistent hosted services ([docs/cloud-services-design.md](cloud-services-design.md), Phase 2) run long-lived
apps in a dedicated `orbit-cloud-services` namespace with their own manager identity (`orbit-service-manager`), their own
`ResourceQuota` (`service-budget`), single chrooted Ceph RBD PVCs (`svc-<serviceId>`, or `svc-<serviceId>-r<n>` after a failed
deploy returned the App to its clone), in-memory write-only secrets, and
redacted ring-buffer logs (`service_logs`). They reuse gVisor (`runtimeClassName: gvisor`), `sandbox-data-xfs`,
`orbit-sandbox-base`, and the `orbit-preview-edge` ingress plane (`*.PREVIEW_DOMAIN` → `orbit-preview-edge` → TCP `7421`
Ed25519 mTLS), while forbidding agent `exec` and `cp`.

The cluster manifests live in [deploy/managed-runner/services/README.md](../deploy/managed-runner/services/README.md).
Conventions below add `V="$K --namespace orbit-cloud-services"`.

### Prerequisites and turning on

1. **Phase 1 previews enabled first.** Hosted services require `ORBIT_MANAGED_RUNNER_SANDBOX_ENABLED=true`,
   `sandbox.preview` in `profile.json`, and `orbit-preview-edge` running in `orbit-cloud-ingress`.
2. **Service-capable `orbit-sandbox-base`.** Confirm the `orbit-sandbox-base` image named by `sandbox.baseImage` in
   `profile.json` carries label `org.orbit.sandbox-init.features` containing `service-v3` (published via `deploy/two-stage/publish-sandbox-images.sh`), and pre-pull that digest on the k3s nodes (`k3s crictl pull`).
3. **Apply `deploy/managed-runner/services/`** in order (`--dry-run=server` first on every manifest; never edit
   `orbit-cloud` or `orbit-cloud-sandboxes/sandbox-egress`):
   - `namespace.json` (`orbit-cloud-services`).
   - `network-policy.template.json` (`orbit-cloud-services/sandbox-egress`), rendered with the exact same
     `sandboxBlockedCidrs` as `orbit-cloud-sandboxes/sandbox-egress` so both namespaces have byte-identical `.spec`.
   - `resource-quota.template.json` (`service-budget`), rendered with the owner's totals (raised on 2026-12-29 from the O3 values:
     `requests.cpu` `6`, `requests.memory` `24Gi`, `limits.memory` `40Gi`, `requests.ephemeral-storage` `24Gi`,
     `limits.ephemeral-storage` `24Gi`, `requests.storage` `512Gi`,
     `sandbox-data-xfs.storageclass.storage.k8s.io/requests.storage` `512Gi`, `pods` `24`, `persistentvolumeclaims` `48`).
     The Orbit capacity dashboard in Grafana shows its use, and the alert **ResourceQuota over 90%** covers it.
   - `manager-rbac.json` (ServiceAccount, Role, RoleBinding, ClusterRole, ClusterRoleBinding `orbit-service-manager` — no
     `secrets` or `resourcequotas` access) plus a long-lived `kubernetes.io/service-account-token` Secret
     (`orbit-service-manager-token`).
   - Write a dedicated mode-`0600` kubeconfig for `orbit-service-manager` on the apiserver host (for example
     `data/managed-runners/kubeconfig-orbit-ws03-services.json`, pointing at the cluster API server such as
     `https://10.66.0.2:6443` and context `orbit-ws03-service-manager`). Never reuse the runner or sandbox kubeconfig.
   - Render and apply all three validating webhooks (`pod-admission-webhook.template.json`,
     `exec-admission-webhook.template.json`, `policy-admission-webhook.template.json`) pointing at
     `https://<ORBIT_HOST>/api/managed-runner/admission` (`failurePolicy: Fail`, `matchConditions` matching
     `system:serviceaccount:orbit-cloud-services:orbit-service-manager`; omit `caBundle` when `<ORBIT_HOST>` uses a
     publicly trusted certificate).
4. **Extend `orbit-cloud-ingress` to `orbit-cloud-services`:**
   - Re-apply `deploy/managed-runner/preview/network-policy.template.json` (`orbit-preview-edge-lockdown`) so TCP `7421`
     egress permits `orbit.dev/sandbox-pod=run` Pods in both `orbit-cloud-sandboxes` and `orbit-cloud-services`.
   - Update Deployment `orbit-preview-edge`'s argument to `--allowed-namespaces=orbit-cloud-sandboxes,orbit-cloud-services`
     and wait for rollout completion.
5. **Update gateway `preview.conf`, `profile.json`, and `.env` on the apiserver host:**
   - Ensure `gateway/preview-listener/http/preview.conf` matches `preview.conf.example` (passes `?authRequest=1` to
     `/api/preview/authorize` and sets `Retry-After` on `503` for `not-ready` deploy/recovery cutovers), run `nginx -t`,
     and reload `gateway`.
   - Back up `data/managed-runners/profile.json`, update `sandbox.baseImage` to the `service-v3` digest, and add top-level
     `services`:

     ```json
     "services": {
       "context": {
         "kubeconfig": "/var/lib/orbit-cloud-runners/kubeconfig-orbit-ws03-services.json",
         "context": "orbit-ws03-service-manager",
         "apiServer": "https://10.66.0.2:6443",
         "namespace": "orbit-cloud-services",
         "username": "system:serviceaccount:orbit-cloud-services:orbit-service-manager"
       }
     }
     ```

   - Check the profile with `parseManagedRunnerProfile` ([Before switching on](#before-switching-on)).
   - Back up `.env` and set `ORBIT_MANAGED_RUNNER_SERVICES_ENABLED=true`. Every account can then create services,
     within the per-account cap and the namespace's `service-budget`, which all accounts share. An
     `ORBIT_MANAGED_RUNNER_SERVICES_ALLOWLIST` line left from an earlier release is ignored and can be removed.
   - Recreate `apiserver` (`docker compose up -d --wait --no-deps --no-build --force-recreate apiserver`) and confirm
     `https://<ORBIT_HOST>/api/health` and the Linux `sandbox readiness` log lines pass.

### Verify

Run after enabling hosted services and after any change to `orbit-cloud-services`, `orbit-preview-edge`, or `profile.json`:

- **Quota and objects:**
  ```bash
  $V describe resourcequota service-budget
  $V get networkpolicy,role,rolebinding,sa
  $K get validatingwebhookconfiguration \
    orbit-cloud-service-pods orbit-cloud-service-exec orbit-cloud-service-network-policy
  ```
- **`sandbox-egress` parity and immutability:**
  Both `orbit-cloud-sandboxes/sandbox-egress` and `orbit-cloud-services/sandbox-egress` must produce the exact same
  canonical `.spec` digest (`jq -S .spec | sha256sum`, `4b744ac09a2eb9bc22bb5547127ddd2509f82458dea00c58325637711140d17a`
  on `.3`).
- **Admission webhook refusals as `orbit-service-manager`:**
  Every command below must be denied (`rc != 0`) by `exec.services.orbit.dev` or `networkpolicies.services.orbit.dev`:
  ```bash
  SM=system:serviceaccount:orbit-cloud-services:orbit-service-manager
  $V --as="$SM" exec svc-<service-id>-run -- sh -c id
  $V --as="$SM" delete networkpolicy sandbox-egress --dry-run=server
  printf '%s\n' '{"apiVersion":"networking.k8s.io/v1","kind":"NetworkPolicy","metadata":{"name":"allow-all"},"spec":{"podSelector":{},"policyTypes":["Ingress"],"ingress":[{}]}}' \
    | $V --as="$SM" create -f - --dry-run=server
  ```
- **Secrets, isolation, and lifecycle smoke:**
  - Create a service from a running sandbox with one required secret (`service_create` + `service_secret_request`), verify
    the secret reaches the process in RAM while `service_logs` redacts raw/base64/hex occurrences to `[REDACTED]`,
    `kubectl -n orbit-cloud-services get pod svc-<id>-run -o yaml` contains only `ORBIT_SANDBOX_PROBE_TARGETS` (no `envFrom`,
    no `Secret` volume, zero secret values), and the PVC (`orbit/service-logs/*.log` and `rootfs/`) contains no plaintext.
  - End the creating session and confirm the service keeps running. Delete its run Pod (`$V delete pod svc-<id>-run`) and
    confirm `ServiceSweep` recreates a new Pod UID automatically, updates `expose-<id>`'s `ownerReferences`, and re-delivers
    secrets in RAM with no manual action.
  - Run `service_deploy` under a `curl` loop and confirm `503` with `Retry-After: 5` during single-PVC recreate cutover.
  - Deploy a release that changes a listed folder and then fails its health check. Confirm the App is healthy on the previous
    release, every listed folder has the checksum it had before the deploy, and `$V get pvc` shows one PVC for the App.
  - From inside the service Pod (operator `exec`), verify every `sandboxProbeTargets` entry, cluster DNS (`10.43.0.10:53`),
    and `orbit-preview-edge:8080` are refused while `1.1.1.1:443` succeeds.

### Updating to safe deploys (`service-v2`)

The apiserver now asks the supervisor for `unpack-release` and `import-release`, which a `service-v1` image does not have.

1. Publish the new `orbit-sandbox-base`, pull it on the nodes, and confirm its label contains `service-v2`.
2. Set `sandbox.baseImage` to that digest in the same change that deploys the new apiserver. With the new apiserver on an old
   image, every create and deploy fails; a failed deploy returns to the release that ran.
3. No cluster manifest changes. The webhooks call the apiserver, and that is where their rules changed. A service that already
   exists keeps its `rootfs/` until its next deploy.

A deploy needs room for a second PVC of the App's size in `service-budget`. Without it the deploy is refused and the App keeps
running. `$V get pvc -l orbit.dev/service=<serviceId>` shows more than one PVC only during a deploy or just after one.

### Updating to components (`service-v3`)

The apiserver now describes an App to the supervisor as a list of components, which a `service-v2` image does not understand
([cloud-services-design.md §9.9](cloud-services-design.md#99-components-and-the-postgres-preset-as-built-step-4)).

1. Publish the new `orbit-sandbox-base`, pull it on the nodes, and confirm its label contains `service-v3`. Pull the image of
   the Postgres preset too (`POSTGRES_IMAGE` in `src/apiserver/src/managed-runners/service-postgres.ts`).
2. Set `sandbox.baseImage` to that digest in the same change that deploys the new apiserver. With the new apiserver on an old
   image, no App starts again after a restart, a deploy or a lost Pod.
3. No cluster manifest changes. Migration `2471` only adds columns, and one index gets the component in its key.
4. An App that runs goes on in the Pod it has. It is healthy, and its log can be read, through the old supervisor until its next
   start. Its secrets and folders are those of its one component, `web`.

Going back to the old apiserver after an App with several components was made is not possible for that App: delete it first.

### Updating to an image's own folders and disk sizes (`service-v4`)

The apiserver now tells the supervisor which folders only the image declares, with an option a `service-v3` image does not have
([cloud-services-design.md §9.11](cloud-services-design.md#911-an-images-own-folders-and-the-size-of-the-disk-as-built)).

1. Publish the new `orbit-sandbox-base`, pull it on the nodes, and confirm its label contains `service-v4`.
2. Set `sandbox.baseImage` to that digest in the same change that deploys the new apiserver. With the new apiserver on an old
   image, a deploy of an image that declares a `VOLUME` fails and returns to the release that ran.
3. No cluster manifest changes. Migration `2480` only adds columns. The service manager's role may already grow a PVC, and
   `sandbox-data-xfs` has `allowVolumeExpansion`.
4. An App that runs keeps its folders and its disk. The folders its image declares are kept from its next deploy on, with what
   it wrote there until then. Its free space is shown from its next start on.

`service-budget` limits the sum of all disks and their copies: 512 GiB of storage has room for 15 Apps of 32 GiB, since a new App
needs free room for twice its disk.

### Updating permanent public request limits

A deploy of the permanent public request limits must render or set all of these again; updating only the apiserver leaves the
old gateway limits in front of the App:

1. **Render `preview.conf` from this release.** Replace `gateway/preview-listener/http/preview.conf` using the domain and
   edge NodePort, then validate it before reload:

   ```bash
   sed -e 's/__PREVIEW_DOMAIN__/orbitd.app/g' \
       -e 's/__PREVIEW_EDGE_UPSTREAM__/10.66.0.3:30742/g' \
       gateway/preview-listener/http/preview.conf.example > gateway/preview-listener/http/preview.conf
   docker exec orbit-gateway nginx -t
   ```

   The rendered file contains the loopback-only second listener on port 18081, the request budgets, and the
   64-open-stream cap for each App at the edge. Port 8081 remains the gateway's `stub_status` listener. Before
   authorization, every host has a 200-request-a-second ceiling with a burst of 400 and every visitor has 50 with a
   burst of 200. The visitor zone is checked first, so an over-limit visitor spends none of the host budget; many
   addresses together can still fill it, as intended. Timed Apps and previews
   keep 30 a second per host with a burst of 60 and 20 per visitor with a burst of 40. Permanent public Apps get 200 a
   second per host with a burst of 400 and 50 per visitor with a burst of 200. A timed request refused at the second hop
   has already cost one apiserver authorization and one timed counter hit. Both preview hops allow request bodies up to
   100 MB; the original listener's 1 MiB default returned 413 for a tested 2 MiB upload.
2. **Set the same Cloudflare ranges at both hops.** Run `scripts/update-cloudflare-ranges.sh`; it fetches and validates
   <https://www.cloudflare.com/ips-v4/> and <https://www.cloudflare.com/ips-v6/>, rewrites the single source file
   `gateway/preview-listener/trusted-proxies/cloudflare.conf.example`, and prints the matching `TRUSTED_PROXIES` value.
   Copy the example to `trusted-proxies/cloudflare.conf` and put the printed value in `.env`. Re-run those steps for a
   Cloudflare range change. Where the preview domain arrives through a Cloudflare tunnel, `cloudflare.conf` is a copy of
   `tunnel.conf.example` instead, and a range change only changes `.env`
   ([Behind a Cloudflare tunnel](../gateway/preview-listener/README.md#behind-a-cloudflare-tunnel)). With no `cloudflare.conf` and an empty `TRUSTED_PROXIES`, visitor headers are ignored and
   addresses are counted from the connecting proxy, as before.
3. **Recreate both services** so the apiserver reads `TRUSTED_PROXIES` and the gateway reads the two rendered files:

   ```bash
   docker compose up -d --wait --no-deps --no-build --force-recreate apiserver gateway
   ```

An old gateway ignores the new permanent-App authorization header and keeps its own limits. A new gateway with an old
apiserver receives no such header and selects the old limits, so either order keeps serving during a rolling deploy.
`scripts/runner-link/gateway-preview-check.sh` checks both directions, loads the configuration with and without trusted
ranges, checks a forged header from an untrusted peer, and measures 160 permanent-App requests in about 12 seconds.
The full lab check is `scripts/managed-runner/lab/services.sh drill public,delete` after `up` and `edge`.

The lab uses a stand-in for the Cloudflare hop. The real Cloudflare-to-gateway address restoration and request rates
still need a production-side check during rollout; no production setting was changed by this work.

### Off-cluster backups

What is copied, how often, and what limits a delete: [cloud-services-design.md §9.8](cloud-services-design.md#98-off-cluster-backups-step-3).

**Before turning them on**, the owner confirms that two things are kept off the apiserver's host: the value of `PROVIDER_SECRET_KEY`,
and the archive of Orbit's database ([postgres-backup-restore.md](postgres-backup-restore.md)). Without either, every copy is
unreadable once that host is lost.

**Losing two places at once.** In production, Ceph holds both the Apps' disks and the archive of Orbit's database. If Ceph and
the apiserver's host are lost together, the disks, the database, its archive and so the sets' keys are all gone, and every App
backup in the bucket is unreadable, even with `PROVIDER_SECRET_KEY` kept elsewhere. Only a copy of the database archive in a
third place prevents this, and none is set up today.

1. Publish an `orbit-sandbox-base` whose label `org.orbit.sandbox-init.features` contains `service-backup-v1` and `service-wal-v1`,
   pull it on the nodes, and set `sandbox.baseImage` to its digest.
2. Check the bucket: private, used for nothing else, with a lock of 15 days on every object, and a key that can read and write the
   objects of that bucket only. With that key, deleting and overwriting an object must be refused.
3. Set the five `ORBIT_SERVICE_BACKUP_S3_*` values ([configuration.md](configuration.md#managed-runners)) in `.env` and recreate
   `apiserver`. If some are missing, its log names them and backups stay off. No cluster manifest changes.
4. Within a few minutes `backup.state` of each App that keeps a folder is `OK`, and its first `backup.restoreTest` is `DONE`.

`service-budget` needs room for one more Pod and one more PVC of the largest App's size, or two of each when Apps are copied at the
same time. A copy that found no room says so in `backup.lastFailure`. Turning backups off is removing the five values: nothing is
copied, tested or deleted from the bucket from then on. First check that no restore is running: if the apiserver is recreated
without the values during one, that App stays down until its owner stops it and starts it again (it then has the data from
before), or until the values are put back and the restore is tried again.

**Databases of the Postgres preset** also send their log every half minute ([§9.10](cloud-services-design.md#910-the-database-within-5-minutes-and-a-restore-to-a-chosen-minute-as-built-step-5)).
`backup.database` of an App says how far it is complete. One deployed before `service-wal-v1` has no log until a deploy that names
the preset. Segments that cannot be sent wait in `archive/` of the database's folder, on the App's own disk, and the owner is told.
A day after the last collection, with backups turned off for example, the database drops them instead.

**Reading a set without Orbit's restore**, for example for a deleted App within its 30 days. The set of each copy is in
`managed_service_backup.set_id`. Print the set's key into a file only root can read, and use restic 0.20 with the bucket's own key:

```bash
umask 077
docker compose exec -T -w /app/src/apiserver apiserver node -e '
  const { openServiceSecret, serviceSecretAad } = require("./dist/managed-runners/service-secret-crypto.js");
  const { Client } = require("pg");
  (async () => {
    const db = new Client(process.env.DATABASE_URL);
    await db.connect();
    const { rows: [set] } = await db.query("SELECT * FROM managed_service_backup_set WHERE id = $1", [process.argv[1]]);
    process.stdout.write(openServiceSecret(set.password_enc, serviceSecretAad(set.id, set.service_id, set.owner_id)));
    await db.end();
  })();' <setId> > set.key
AWS_ACCESS_KEY_ID=... AWS_SECRET_ACCESS_KEY=... restic --no-lock --password-file set.key \
  -r s3:<endpoint>/<bucket>/apps/<setId> snapshots
shred -u set.key
```

### Turn off

- **Per-account:** the owner turns off **Enable hosted apps** in **Settings → Apps** (or an administrator disables the
  account in **Admin → Users**). Active services stop (`TURNED_OFF_IN_SETTINGS` / `ACCOUNT_DISABLED`) and their
  `expose-<id>` policies are removed.
- **Public service links:** toggle **Admin → Sandboxes → Public previews** off (demotes all public previews and services
  to owner-only immediately) or click **Revoke** on a single service in **Admin → Apps** (demotes that service's
  route back to owner-only without revoking its host permanently).
- **Deployment-wide:** set `ORBIT_MANAGED_RUNNER_SERVICES_ENABLED=false` (or remove it) in `.env` and recreate
  `apiserver`. Service routes answer `404`, tools are omitted from new sessions, and the sweep stops running services
  (`SWITCHED_OFF`) while retaining their PVCs until deleted. Keep `services.context` in `profile.json`, the kubeconfig,
  `sandbox-egress`, and the three admission webhooks in place while any service PVC remains.
- **Emergency stop without the apiserver:**
  ```bash
  $V delete pod -l orbit.dev/service-pod=run
  ```
  Never delete `sandbox-egress` or the validating webhooks while any service Pod exists.

## Not verified here

Under [macOS sandboxes](#macos-sandboxes), these were not tried on the production Mac, so as not to disturb its owner: a restart of the Mac, a
full disk, and a console that locks while a sandbox runs. Their words are from the code and its tests against a fake channel
(`macos-sandbox-lifecycle.pg.spec.ts`). A create that the real channel refused while the console was locked was seen. Two Macs, and moving from one to the other, were not tried either.


The gVisor install of step 1 under [Before switching on](#before-switching-on) was not repeated from these words: the
files are `.3`'s as read. That a sandbox larger than the whole quota ends
`SANDBOX_NO_CAPACITY` is from the code and its tests, not a run on `.3`.

What `.3` proved, and how, is in T19's evidence report on Orbit task "T19 Roll sandboxes out on .3".
