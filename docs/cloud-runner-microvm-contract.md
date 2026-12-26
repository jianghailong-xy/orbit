# Cloud runner microVM contract: manager, storage driver, launcher and guest

The one place that fixes the interfaces the VM runner is built against: the Pod the manager creates, the
`blk.orbit.dev` inline volume and its daemon record, the read-only config disk, the format flag and the
launcher's exit codes, the profile fields that select the shape, volume growth, and the Drive client's
guest-side storage. Written 2026-12-21 for the project "Cloud runner microVMs: build the VM runner and pilot
it". It decides; it does not implement. Every section names the design section or spike finding it follows.

Sources, in the order the project instructions name them:

- `docs/cloud-runner-microvm-evaluation.md` §8 (the adopted design) and §8.1 (the Drive credential decision),
  cited as "§8" and "§8.1".
- `docs/cloud-runner-microvm-spike.md`, cited as "finding N", "gate N" or "risk N".
- `docs/cloud-runner-microvm-flush.md` ("the flush doc"), the settled fix for finding 14.
- `docs/cloud-runner-microvm-smt.md` ("the SMT doc"), the dedicated-node decision.
- `docs/managed-runner-design.md`, "Single Pod and single writer protection" (the replacement gate) and
  "Direct-attached volumes: proof that the old storage daemon is gone" (the daemon record), cited as
  "the gate" and "the record section".
- The rig in `scripts/microvm-spike/`, the working prototype of every mechanism here.

The four owner rules hold in every section, and [§10](#10-the-owner-rules-where-each-holds) says where:

1. The host kernel never maps or mounts a VM runner's file system.
2. A VM never connects to Ceph, and no Ceph key, config or route enters a guest.
3. No change to .3's container runtime or k3s configuration, and no k3s restart, without the owner.
4. Never weaken the gVisor RuntimeClass or a NetworkPolicy.

Decisions already made and not reopened (project instructions): Cloud Hypervisor inside the hardened runc
Pod, not Kata and not Firecracker; the Drive client runs in the guest with its credential on the config disk
(§8.1 option A, owner 2026-12-16); VM runners run on a dedicated node whose CPU has no SMT; runc stays the
default and the way back. The VM shape is off by default, and with it off, runc runners behave exactly as
they do now.

## 1. The VM runner Pod

The second Pod shape of the managed-runner namespace, beside today's runc shape
(`managed-runner-resources.ts` `buildManagedPod`). One shape or the other per runner, chosen by §6.

**Identity and lifecycle are the runc shape's, unchanged.** The Pod is `mr-<runner uuid>` in the runner
namespace, `restartPolicy: Never`, with the manager's `orbit.dev/managed-runner-stop-report` finalizer, the
same labels (`orbit.dev/runner-id` included), the same annotations (owner, runner, generation,
`orbit.dev/pvc-uid`) and `terminationGracePeriodSeconds: 240`. The manager's fixed-name reservation,
generation, admission probe and stop-proof machinery apply as they are; the gate's kubelet-report half is
untouched, and with a native sidecar the report covers it (sidecar states are reported in
`initContainerStatuses`, which `podStopConfirmed` already reads).

**Security context** (the Android/Windows sandbox shape, `managed-sandbox-pods.ts`, as §8 fixes it):
`runAsNonRoot`, uid/gid 10001, fsGroup 10001, the kvm group (the profile's `runner.vm.kvmGid`) as a
supplemental group, `seccompProfile: RuntimeDefault` at Pod level. Every container drops all capabilities,
sets `allowPrivilegeEscalation: false` and mounts a read-only root filesystem. A VMM escape lands as uid
10001 in a container with no capabilities (§8). One `devices.kubevirt.io/kvm` slot in requests and limits
(the Android shape's mechanism: the device plugin hands the Pod `/dev/kvm` to the kvm group). No service
account token, no service links, `dnsPolicy: ClusterFirst` as the runc Pod's.

**Containers and their stop order** (finding 12):

- `net` — **a native sidecar**: `initContainers[0]` with `restartPolicy: Always`, so the kubelet starts it
  before the main container and stops it only after every main container has exited. passt runs
  `--vhost-user --one-off` with the spike's fixed addressing (guest 10.0.2.15/24, gateway 10.0.2.2, DNS
  forwarder 10.0.2.3 to the Pod's resolver), under the node-installed Localhost profiles
  `profiles/orbit-win-passt.json` (seccomp) and `orbit-win-passt` (AppArmor) that the Windows sandbox deploy
  already puts on the node; passt isolates itself with namespaces and pivot_root, which RuntimeDefault
  refuses, and the VMM needs no such profile (finding 5). .3's Linux 6.1 does not mediate user namespaces;
  a node whose AppArmor does (Debian 13's 6.12, measured 2026-12-21) denies passt's without a `userns,` rule
  in the `orbit-win-passt` profile, so `node-profiles.sh` adds that one rule there. The sidecar form
  is what makes passt outlive the VM by construction: on a Pod stop the SIGTERM reaches the main container first, the guest shuts down
  while its network still works, and only then does the kubelet stop passt. The spike measured the wrong
  order losing a just-written file to an XFS log replay, and names this fix (finding 12).
  **A passt crash while the VM runs** (finding 12's open rule) ends the generation, cleanly: the launcher
  sees Cloud Hypervisor lose the socket, presses the power button as on a SIGTERM, waits for the guest
  within the same stop budget, and exits 1 `network-lost` (§5). Files are kept, as on any stop; the
  manager starts the next generation by its ordinary budgets. The VM cannot go on with a new passt,
  although the kubelet starts one and Cloud Hypervisor connects to it (this section said so until it was
  measured, 2026-12-21): with a backend that offers neither in-order use nor in-flight tracking, as passt
  does not, v54.1 starts each ring at the guest's *available* index (`setup_vhost_user` in
  `vu_common_ctrl.rs`), so every receive buffer the guest had posted is skipped. The guest can send and
  never receives again. After 60 s without a passt it stops trying at all.
- `vmm` — the only main container. The launcher (PID 1, `src/vm-launcher`) waits for the two sockets, builds
  the config disk (§4), and starts Cloud Hypervisor from the VM Pod image (§6 pins it by digest: Cloud Hypervisor v54.1 or
  newer, the guest kernel, the erofs root, passt — one image, as the spike's `build-pod-image.sh`). It runs
  under RuntimeDefault seccomp (finding 5). On SIGTERM it presses the VM's ACPI power button (`PUT
  /api/v1/vm.power-button` on Cloud Hypervisor's API socket), again every 5 s until the VMM has exited: a
  press before the guest listens is lost, and one too many is ignored. Guest init then stops the runner,
  unmounts the volume and powers off. The button can ask for nothing else, so the production VM has **no
  vsock device and no agent**, and nothing in the guest listens for the host. The launcher SIGKILLs the VMM
  if the guest is not down within its stop budget: 210 s, because init gives the runner 180 s (the runner
  itself needs up to 175), inside the Pod's 240 s grace. It exits with the guest's verdict (§5), which the
  kubelet's report carries and the manager reads.

**The VM**: vCPUs equal to the runner size's cores; memory equal to the size's memory **plus 1 GiB** — a
guest keeps its kernel, slab and page tables out of its RAM, so the same build needs about 5 GiB where the
runc Pod has 4 (finding 13). `shared=on` memory with `init_on_alloc=1` on the guest command line, so a guest
page is charged to the guest, never to the storage daemon's or passt's cgroup (finding 2). The root is the
read-only erofs image on virtio-pmem with `dax=always`, built with `-E noinline_data`, so every VM on the
node maps the host's one page-cache copy of the root (finding 3). The data volume is vhost-user-blk from
the socket of §2; the config disk and the scratch disk are plain virtio-blk (§4, §8). A balloon with
`free_page_reporting=on` and `deflate_on_oom=on`, plus the guest's proactive `memory.reclaim` when idle —
the reclaim, not the balloon alone, is what returns the guest's file cache (gate 1: 0.72 GiB held 30
minutes after a build with it, 1.10 GiB without). The guest command line also always carries
`virtio_blk.ignore_wce=1` so the guest flushes its disk (finding 14, the flush doc: the guest-kernel patch
is production and the daemon's librbd configuration is committed; §2's daemon unit passes it). The volume
has **two queues** whatever the number of vCPUs: that is what §2's daemon serves, and Cloud Hypervisor
refuses to start when it asks for more.

**Volumes the Pod carries** — and the one it never carries:

- `bootstrap`: the Secret `mr-boot-<runner uuid>-<generation>`, read-only, defaultMode 0444, at
  `/run/orbit-bootstrap` — the launcher's source for the config disk (§4), with the keys §4 lists.
- `vm`: an `emptyDir` of medium `Memory`, sizeLimit 16Mi, at `/run/vm` in both containers: the passt
  socket, the Cloud Hypervisor API socket, the file the guest's verdict comes in (§5), and the config disk
  image of §4 — credentials on tmpfs, never on node disk.
- `scratch`: an `emptyDir` on node disk, sizeLimit 8Gi, at `/scratch` in `vmm`: the raw file that becomes
  the guest's Drive scratch disk (§8).
- `blk`: the inline `blk.orbit.dev` CSI volume of §2, mounted read-only at `/run/orbit-blk` in `vmm`: the
  vhost-user-blk socket, and nothing else. The Pod has **no `persistentVolumeClaim` volume**: the kubelet
  never stages or mounts the PVC, which is rule 1's enforcement point (§8: "The Pod gets only the socket,
  and the kubelet never stages the PVC"). It has **no `drive.orbit.dev` volume** — the Drive runs in the
  guest (§8.1), and admission refuses one on this shape (§6, §8.1 "Rules out").

**Node selection**: `nodeSelector` from `runner.vm.nodeSelector`, pointing only at the dedicated no-SMT
node (the SMT doc's decision), and `tolerations` for that node's taint so runc runners stay off it and VM
Pods off .3. `runtimeClassName` stays unset — the Pod is a runc Pod (§8); rule 3 is untouched, no
RuntimeClass is added or changed.

**Resources**: CPU requests and limits are the runc shape's for the runner's size (the guest's vCPUs are
the VMM's threads). Memory: request the runc shape's request; **limit = the guest's RAM (size + 1 GiB)
plus a 512 MiB Pod overhead** for the VMM, passt, the launcher and the tmpfs volumes — finding 13 measured
the host holding 4.9 GiB for a 4.5 GiB guest, and the limit must never let the cgroup OOM killer reach the
VMM because the guest filled its own memory. The KVM slot is requested and limited 1.
The manager reserves the entire VM Pod memory limit, including overhead, against
`capacity.compute.memory`, 8 GiB against ephemeral storage, and one slot against
`capacity.compute.kvmSlots` (zero by default). The sidecar's CPU and memory requests and limits come
out of the Pod's total. The image's entrypoint runs the launcher; the manager supplies `VCPUS`
(rounded up from the size's CPU limit), `MEM` (guest RAM in bytes) and `ORBIT_RUNNER=1` alongside the
bootstrap environment and `ORBIT_FORMAT`.

**NetworkPolicy**: none new. The guest's traffic exits through passt as the Pod's IP, so the namespace's
`runner-egress` policy covers the VM Pod exactly as it covers the runc Pod — gate 6 proved every Ceph
endpoint refused from inside the guest under that policy (rule 2), and the policy's spec is unchanged
(rule 4). On the dedicated node the same `runner-egress` template is applied with that node's blocked
CIDRs; that is the deployment task's, and it changes nothing in the template.

## 2. The inline CSI volume `blk.orbit.dev`

A node-only inline (ephemeral) CSI driver, built like the Drive plugin (`src/drive-mount/csi/driver.go`),
that never mounts anything on the host (§8 "Volume"; the record section). Its `CSIDriver` object mirrors
the Drive driver's (`deploy/managed-runner/drive-csi/csidriver.yaml`): `attachRequired: false`,
`podInfoOnMount: true`, `volumeLifecycleModes: [Ephemeral]`, `fsGroupPolicy: None`,
`requiresRepublish: false`, `storageCapacity: false`. It runs as a DaemonSet in its own namespace
`orbit-blk-system`, on every node that can run a VM runner Pod.

**The Pod's volume**: `volumes[].csi` with `driver: blk.orbit.dev` and `volumeAttributes` of exactly four
keys, no other key:

| Attribute | Value | Checked by the plugin against |
| --- | --- | --- |
| `runner` | the runner UUID (canonical lower case) | the Pod's `orbit.dev/runner-id` annotation; the claim |
| `generation` | the Pod's generation, `[1-9][0-9]*` | the Pod's `orbit.dev/generation` annotation |
| `pvcUid` | the PVC's UID | the claim's `metadata.uid`; the Pod's `orbit.dev/pvc-uid` annotation |
| `claim` | `mr-data-<runner uuid>` for a runner Pod, `mr-pool-<pool uuid>` for a pool-init Pod (§5) | the claim the plugin reads |

`runner`, `generation` and `pvcUid` are the three the design names (§8: "verifies the Pod's runner,
generation and PVC UID"); `claim` is the fourth because a pool volume is filled through the same driver
(§5) and the plugin must not have to guess the claim's name. Admission pins all four to the mapping (or
the pool row) before any Pod carrying them is created (§6), so the attributes arrive pre-bound; the
plugin's own reads are the second, independent check.

**What NodePublishVolume verifies, in order**, refusing on the first failure:

1. The kubelet's pod info (`podInfoOnMount`): the Pod's namespace is the managed-runner namespace, and its
   UID is present (the Drive driver's `checkPublish` pattern, including the ephemeral marker).
2. The attribute set is exactly the four keys; `runner` is a canonical UUID; `generation` matches
   `[1-9][0-9]*`.
3. The Pod (read by the UID the kubelet sent): its annotations equal the `runner`, `generation` and
   `pvcUid` attributes, and `spec.nodeName` is this plugin's node.
4. The claim named by `claim`: it exists, its `metadata.uid` equals `pvcUid`, and it is Bound. Its PV's
   CSI driver is the deployment's Ceph-CSI RBD driver; the plugin takes the PV's volume handle and RBD
   pool, namespace and image. No other claim, and no direct image naming, is ever accepted — the plugin
   resolves the image from the bound PV, so a forged attribute cannot point the daemon at another volume.
5. No holder (`the record section`, "NodePublish"): under a per-image lock on the node — no active unit
   for the image and no process serving it on this node; `rbd status` lists no watcher on the image; and no
   daemon record exists for this generation (a generation's daemon starts at most once; the record create
   in step 6 is the atomic check, so two nodes cannot both start one).
6. The plugin creates the record's start part (§3) through the API with its own ServiceAccount, and only
   then starts the daemon. QSD starts with a QMP control socket but no block device or export. The plugin
   records the unit's invocation ID, PID and start time with `rbdOpen:false`, then records `rbdOpen:true`
   before sending `blockdev-add`. Only a successful add is followed by `block-export-add`. If the add is
   rejected and `query-named-block-nodes` proves `vol0` absent, the plugin restores `rbdOpen:false`; any
   uncertain reply or later failure leaves it true. After the open, Ceph must list exactly one watcher and
   the unit identity must be unchanged before that watcher is recorded and the socket is published.
   Anything else: it stops the daemon and fails the publish.

**The daemon** (one per runner, per boot): a `qemu-storage-daemon` as a transient systemd unit on the
node, named `orbit-blk-<runner uuid>.service` — one unit name per image, so systemd itself refuses a
second daemon for one image (the record section). The plugin starts and stops it through the host's
systemd (its container mounts the D-Bus socket; the daemon is no child of the plugin's container and
survives its restarts). The unit is the spike's `host/qsd-start.sh` made production: `DynamicUser`,
`NoNewPrivileges`, no capabilities, `SystemCallFilter=@system-service`, `ProtectSystem=strict`, private
tmp and devices, `MemoryMax=1G`, `TasksMax=512`, `IPAddressDeny=any` with `IPAddressAllow` of exactly the
deployment's Ceph endpoints, and the pool-scoped CephX key as a `LoadCredential` systemd credential. Its
librbd configuration is the flush doc's committed one — `rbd_cache_policy = writeback`,
`rbd_cache_writethrough_until_flush = true` — passed as a second credential, the daemon's only
`ceph.conf`. The daemon holds the key and talks to Ceph; nothing of that reaches the Pod (rule 2). Its
QMP listener is in `/var/lib/orbit-blk/<runner uuid>/<generation>.control/`, root-only after startup and
separate from the export directory, so neither the Pod nor the guest can reach it. Its export has two
queues, and the launcher asks for exactly two (§1): change both together.

**The socket the Pod receives**: the plugin creates the host directory
`/var/lib/orbit-blk/<runner uuid>/<generation>/`, mode 0710, owner root, group 10001; the daemon's
vhost-user-blk socket `blk.sock` in it is mode 0660, owner root, group 10001 (connecting to a unix socket
needs write on the socket; read-only on the directory keeps the Pod from renaming or unlinking it). The
plugin bind-mounts that directory **read-only** onto the kubelet's target path. The Pod mounts the volume
read-only at `/run/orbit-blk`, and uid 10001 in the `vmm` container (gid 10001, the socket's group)
connects to `/run/orbit-blk/blk.sock`. That is the whole of what the Pod receives: no host block device,
no host path of the volume, no key (§8: "The Pod gets only the socket").

**Errors** (the gRPC codes, on the Drive driver's precedent):

- `InvalidArgument`: a missing volume id or target path, the attribute set not exactly the four keys, a
  malformed UUID or generation, missing pod info.
- `PermissionDenied`: another namespace, a Pod whose annotations do not match the attributes, a claim UID
  that is not `pvcUid`, a PV that is not the deployment's Ceph-CSI RBD volume. Permanent: the kubelet's
  retries never succeed, and the Pod waits for a person.
- `Unavailable`: a holder exists (step 5), the record create conflicts, the Pod/claim/PV cannot be read
  yet, the daemon did not produce exactly one watcher, a systemd or daemon start failure that may be
  transient. The kubelet retries with its backoff. The manager shows the latest failure in the runner's
  `lastError` (`VOLUME_NOT_MOUNTED`), and its startup deadline bounds the wait: past it the runner is FAILED
  `STARTUP_TIMEOUT` with that failure, and its Pod stays. A retry for a generation whose record a failed
  publish left `NOT_STOPPED` does not reach the create: the plugin judges that record again first (§3,
  "A failed start"), and answers `Unavailable` with its holders until it can seal it.
- `FailedPrecondition`, "generation N's record is sealed; a new generation is needed": this generation's
  record is final (`STOPPED`), because its daemon was started once and stopped. Permanent for this generation:
  the plugin starts nothing and leaves the record as it is. The manager reads the same record and retires the
  generation (§3, "A failed start").
- `Internal`: the record could not be written after the daemon started (the daemon is stopped first), or
  another step failed after side effects began.

**NodeUnpublishVolume** (`the record section`): stop the unit (SIGTERM to its whole cgroup, SIGKILL after
the stop timeout), judge the stop, write the record's stop part, and return `Unavailable` — so the kubelet
calls again — until one judgement writes `STOPPED` and returns OK. Every stop requires the recorded unit
invocation, PID and start time; the unit inactive, that PID/start-time pair gone, no process serving the
image, and an empty unit cgroup. The two proof forms are:
- `BEFORE_RBD_OPEN`, with `rbdOpen:false` and no watcher. QSD rejected `blockdev-add` and showed no `vol0`,
  or the open was never requested. Since `block-export-add` follows only a successful add, no client could
  connect or have I/O in flight. The node observation alone seals the record; no Ceph query or blocklist is
  needed. An unreachable monitor or wrong key therefore releases automatically when this proof holds.
- `NODE_AND_CEPH`, with `rbdOpen:true`: Ceph must also list no watcher on the image. Every successful or
  uncertain open uses this form. Once the node is clean, the plugin blocklists a recorded watcher's exact
  address and nonce itself so Ceph drops a dead daemon's watch at once instead of after
  `osd_client_watch_timeout` — finding 8's 16–23 s mount stall before XFS recovery. A blocklist entry alone
  never proves the stop. If no watcher was recorded there is no client identity to blocklist, so the plugin
  waits for Ceph's own timeout and the fresh no-watcher observation.

No unit/PID identity means `incomplete daemon identity`, remains `NOT_STOPPED`, and still needs the
operator's power-off receipt. The plugin also stops, and records the same way, a daemon whose Pod has left
its node while no unpublish came, and deletes a runner's earlier records once the next generation's daemon
has started (the record section).

## 3. The daemon record `blk-<runner-uuid>-<generation>`

Exactly as the record section defines it. One ConfigMap per generation's daemon, named
`blk-<runner-uuid>-<generation>`, in the plugin's own namespace `orbit-blk-system`, with one key
`daemon.json`. Only the node plugin writes it (its ServiceAccount may create, update and patch ConfigMaps
in its own namespace and nowhere else, so it cannot write an operator's `mr-fence-*` receipt; on a
multi-node cluster admission also ties each record to the node of the plugin that writes it). The manager
reads it and writes none of it. A `STOPPED` record is final: the plugin never writes it again and marks
the ConfigMap `immutable: true`.

The JSON value has a `start` part written before the daemon starts (extended first with the QSD identity,
then its open intent and watcher) and a `stop` part written at each judgement, `null` while the daemon
runs. `rbdOpen` is a required boolean in every staged daemon identity: false only while no RBD block node
and no export can exist, true before the open request and thereafter. `watcher` is absent until Ceph
identifies the client. `stop.proof` is `BEFORE_RBD_OPEN` or `NODE_AND_CEPH` on every staged final record,
with five checks: unit, PID, process scan, cgroup, and the proof-specific no-open or no-watcher observation.
A legacy full-watcher record without these fields remains valid with its original four checks. One encoding
rule: a Ceph watcher nonce is an unsigned 64-bit integer, which a JSON number cannot carry exactly into
the manager's Node.js parser, so `nonce` is always a **string** of its decimal digits — the manager's
field-by-field comparison (below) must never round one. Every other number is a JSON number.

**A daemon that is running** (start part only):

```json
{
  "version": 1,
  "start": {
    "runner": "3f8b2c7e-5b1e-4c1a-9d1e-000000000042",
    "generation": 4,
    "pod": { "name": "mr-3f8b2c7e-5b1e-4c1a-9d1e-000000000042", "uid": "9c31f2d4-0a4b-4c63-8a25-7d2f0b1a3c55" },
    "node": { "name": "vm-node-1", "uid": "5ad2c1e0-77d9-4c7e-9b1a-2f3e4d5c6b77" },
    "pvcUid": "0195c0de-0000-7000-8000-0000000000d1",
    "volumeHandle": "0001-0009-orbit-0000000000000001-7f3a9b2c-4d5e-4f6a-8b9c-0d1e2f3a4b5c",
    "image": { "pool": "kubernetes", "namespace": "", "name": "csi-vol-7f3a9b2c-4d5e-4f6a-8b9c-0d1e2f3a4b5c" },
    "daemon": {
      "unit": "orbit-blk-3f8b2c7e-5b1e-4c1a-9d1e-000000000042.service",
      "invocationId": "a1b2c3d4e5f6478899aabbccddeeff00",
      "pid": 23177,
      "startedAt": "2026-12-22T02:03:04.118Z",
      "rbdOpen": true,
      "watcher": { "address": "192.168.1.14:0/3812477220", "nonce": "18446744069414584321" }
    }
  },
  "stop": null
}
```

**A stop judged `NOT_STOPPED`** (the holders are named; the plugin returns `Unavailable` to the kubelet
and judges again):

```json
{
  "version": 1,
  "start": { "runner": "3f8b2c7e-5b1e-4c1a-9d1e-000000000042", "generation": 4, "pod": { "name": "mr-3f8b2c7e-5b1e-4c1a-9d1e-000000000042", "uid": "9c31f2d4-0a4b-4c63-8a25-7d2f0b1a3c55" }, "node": { "name": "vm-node-1", "uid": "5ad2c1e0-77d9-4c7e-9b1a-2f3e4d5c6b77" }, "pvcUid": "0195c0de-0000-7000-8000-0000000000d1", "volumeHandle": "0001-0009-orbit-0000000000000001-7f3a9b2c-4d5e-4f6a-8b9c-0d1e2f3a4b5c", "image": { "pool": "kubernetes", "namespace": "", "name": "csi-vol-7f3a9b2c-4d5e-4f6a-8b9c-0d1e2f3a4b5c" }, "daemon": { "unit": "orbit-blk-3f8b2c7e-5b1e-4c1a-9d1e-000000000042.service", "invocationId": "a1b2c3d4e5f6478899aabbccddeeff00", "pid": 23177, "startedAt": "2026-12-22T02:03:04.118Z", "rbdOpen": true, "watcher": { "address": "192.168.1.14:0/3812477220", "nonce": "18446744069414584321" } } },
  "stop": {
    "verdict": "NOT_STOPPED",
    "judgedAt": "2026-12-22T03:14:55.902Z",
    "daemon": { "unit": "orbit-blk-3f8b2c7e-5b1e-4c1a-9d1e-000000000042.service", "invocationId": "a1b2c3d4e5f6478899aabbccddeeff00", "pid": 23177, "startedAt": "2026-12-22T02:03:04.118Z", "rbdOpen": true, "watcher": { "address": "192.168.1.14:0/3812477220", "nonce": "18446744069414584321" } },
    "holders": [
      "unit orbit-blk-3f8b2c7e-5b1e-4c1a-9d1e-000000000042.service is active",
      "pid 23177 (started 2026-12-22T02:03:04.118Z) is alive",
      "ceph watcher 192.168.1.14:0/3812477220 nonce 18446744069414584321 on kubernetes/csi-vol-7f3a9b2c-4d5e-4f6a-8b9c-0d1e2f3a4b5c"
    ]
  }
}
```

**A stop judged `STOPPED`** (final; the ConfigMap is now `immutable: true`):

```json
{
  "version": 1,
  "start": { "runner": "3f8b2c7e-5b1e-4c1a-9d1e-000000000042", "generation": 4, "pod": { "name": "mr-3f8b2c7e-5b1e-4c1a-9d1e-000000000042", "uid": "9c31f2d4-0a4b-4c63-8a25-7d2f0b1a3c55" }, "node": { "name": "vm-node-1", "uid": "5ad2c1e0-77d9-4c7e-9b1a-2f3e4d5c6b77" }, "pvcUid": "0195c0de-0000-7000-8000-0000000000d1", "volumeHandle": "0001-0009-orbit-0000000000000001-7f3a9b2c-4d5e-4f6a-8b9c-0d1e2f3a4b5c", "image": { "pool": "kubernetes", "namespace": "", "name": "csi-vol-7f3a9b2c-4d5e-4f6a-8b9c-0d1e2f3a4b5c" }, "daemon": { "unit": "orbit-blk-3f8b2c7e-5b1e-4c1a-9d1e-000000000042.service", "invocationId": "a1b2c3d4e5f6478899aabbccddeeff00", "pid": 23177, "startedAt": "2026-12-22T02:03:04.118Z", "rbdOpen": true, "watcher": { "address": "192.168.1.14:0/3812477220", "nonce": "18446744069414584321" } } },
  "stop": {
    "verdict": "STOPPED",
    "judgedAt": "2026-12-22T03:15:21.440Z",
    "daemon": { "unit": "orbit-blk-3f8b2c7e-5b1e-4c1a-9d1e-000000000042.service", "invocationId": "a1b2c3d4e5f6478899aabbccddeeff00", "pid": 23177, "startedAt": "2026-12-22T02:03:04.118Z", "rbdOpen": true, "watcher": { "address": "192.168.1.14:0/3812477220", "nonce": "18446744069414584321" } },
    "proof": "NODE_AND_CEPH",
    "checks": [
      "unit orbit-blk-3f8b2c7e-5b1e-4c1a-9d1e-000000000042.service is not active",
      "pid 23177 (started 2026-12-22T02:03:04.118Z) is gone",
      "no process on vm-node-1 serves kubernetes/csi-vol-7f3a9b2c-4d5e-4f6a-8b9c-0d1e2f3a4b5c",
      "unit orbit-blk-3f8b2c7e-5b1e-4c1a-9d1e-000000000042.service cgroup is empty",
      "ceph lists no watcher on kubernetes/csi-vol-7f3a9b2c-4d5e-4f6a-8b9c-0d1e2f3a4b5c"
    ]
  }
}
```

**What the manager reads** (the record section, "What the manager reads"): for a VM-shaped runner, the
Kubernetes backend's `storageDaemonHolders` is this record, read by name for the generation being retired, in
place of the VolumeAttachment check. The record meets the storage condition only when all of these hold:
its stop part says `STOPPED`; it is bound field by field to the predecessor the mapping recorded (runner,
generation, Pod name and UID, node, PVC UID, volume handle and the PV's RBD image); and the stop part
judged the daemon the start part names (unit, invocation ID, PID, start time, `rbdOpen`, and watcher address and nonce
when present).
A staged record also needs `stop.proof`: `BEFORE_RBD_OPEN` exactly with `rbdOpen:false` and no watcher, or
`NODE_AND_CEPH` exactly with `rbdOpen:true`. A legacy full-watcher record with neither new field is accepted
only as the original four-check node-and-Ceph proof. Every staged record's five check strings must match its daemon and
selected proof exactly. Every missing proof or observation, contradictory open state, absent unit identity,
`NOT_STOPPED`, unbound or malformed record is a holder: the gate waits and reports the
record's problems. The rest of the gate is unchanged — the kubelet's terminal report recorded when observed,
the Pod object gone, FENCING for a Pod that ends unobserved, and the operator's receipt for an unreachable
node, on the record section's terms (`NODE_POWER_OFF` of the start part's node; `STORAGE_FENCE` listing the
start part's client address and nonce among `blocklistedClients`, persistent, `expiresAt: null`). A generation
whose record is missing, malformed, unbound or has no unit/PID identity still needs `NODE_POWER_OFF` of the
node the mapping recorded for its Pod (the record section, "A generation with no usable record or daemon
identity"). A staged identity without a watcher instead follows its `rbdOpen` proof above.

**A failed start.** When a publish fails after the record's start part was written, the plugin stops the daemon
and judges the stop. If that seals the record `STOPPED`, the generation can never start, however long the kubelet
tries. The manager therefore looks at the record while the Pod is Pending on its node with the volume not mounted.
Once the record meets the condition above for this Pod, it deletes the Pod by UID, waits for the kubelet's terminal
report, and retires the generation through the same gate as any stop. The next generation starts with an attempt
spent and the profile's backoff (`POD_RESTARTING_VOLUME_FAILED`). After `maxAttempts` in a row the runner is FAILED
`POD_VOLUME_FAILED` with the mount failure as its reason, and only the slow retry or its owner starts it again. A
record that is absent, `NOT_STOPPED`, unbound or malformed ends no wait: that Pod is left to the kubelet's retries.

A rollback that cannot prove the stop leaves the record `NOT_STOPPED`, for example when Ceph cannot be read to
observe that no watcher is left. The plugin does not leave it there while the Pod lives. It judges the record again
on its 30-second sweep and on the kubelet's next publish for it, with the same proofs: `BEFORE_RBD_OPEN` from the
unit, PID and cgroup, or `NODE_AND_CEPH` from a fresh no-watcher observation after blocklisting a recorded client.
Once one holds it seals the record, the retried publish answers `FailedPrecondition`, and the manager retires the
generation as above. Until then the record stays `NOT_STOPPED` with its holders brought up to date. If Ceph is back
within the startup deadline, the next generation starts with an attempt spent and the backoff. If it is back later,
the runner is already FAILED `STARTUP_TIMEOUT` with its Pod kept. Its first slow retry while work waits stops that
Pod and ends FAILED `POD_VOLUME_FAILED`, and the next slow retry starts the next generation. No operator step is
needed either way. A record with no unit/PID identity is the exception: no proof covers it (§2).

## 4. The read-only config disk

How the VM runner's secrets and instance identity reach the guest (§8: "The bootstrap credential reaches
the guest on a read-only config disk"; §8.1 scope: "its mount credential (token, generation, Pod UID)
reaches the guest on the read-only config disk, readable by guest root").

**What it carries**, up to seven files in a FAT12 filesystem image (no partition table; the guest kernel has
`CONFIG_VFAT_FS`):

| File | Content | Source in the Pod |
| --- | --- | --- |
| `/bootstrap/token` | the runner credential of this generation | Secret `mr-boot-<runner uuid>-<generation>`, key `token` |
| `/bootstrap/generation` | the generation that credential was issued for | the same Secret, key `generation` |
| `/drive/token` | the Drive mount credential of this generation; no file where the profile has no Drive | the same Secret, key `drive-token` (VM shape only) |
| `/instance/generation` | this Pod's generation | the Downward API (`metadata.annotations['orbit.dev/generation']`) |
| `/instance/pod-uid` | this Pod's UID | the Downward API (`metadata.uid`) |
| `/env` | `KEY=VALUE` lines: `ORBIT_RUNNER_SERVER_URL`, `ORBIT_RUNNER_NAME`, `ORBIT_RUNNER_MAX_CONCURRENT`, `ORBIT_RUNNER_EXPECTED_ID` | the `vmm` container's environment, which the manager sets from the profile and the mapping |
| `/hosts` | the profile's `runner.hostAliases`, as lines of a hosts file; no file where the profile has none | the Pod's `/etc/hosts`, below the kubelet's `# Entries added by HostAliases.` |

**How the values get from the Secrets to the disk without reaching a log or the kernel command line.** The
manager writes both credentials into the one bootstrap Secret `mr-boot-<runner uuid>-<generation>` — immutable,
and removed by UID before the next generation's is created. Its name carries the generation, and admission
refuses a VM Pod that names another's: a kubelet serves an immutable Secret from its first read for as long as
any Pod on the node refers to the name, so under one name a Pod that lingered on a node gave its credentials to
every generation after it. The runc shape's Secret keeps its one name, `mr-boot-<runner uuid>`. For
a VM-shaped runner the mount credential is the Secret's third key `drive-token`; no Secret `mrf-<runner
uuid>` is written for it (§8.1: the token goes "on the config disk for the VM shape instead of Secret
`mrf-<id>`"). The Pod mounts the Secret read-only at `/run/orbit-bootstrap` as the runc Pod does. At boot,
the launcher (uid 10001, the only process that runs before the VMM, in a container that runs no other
code) reads the Secret's files, the Downward API and its environment, builds the FAT image fresh in the
`Memory`-medium `emptyDir` (`/run/vm/config.img`, mode 0600 — credentials on tmpfs, never on node disk),
and attaches it to the VM as a read-only virtio-blk disk (`--disk path=…,readonly=on,image_type=raw`,
`/dev/vdb`). The values cross only as file contents of that image: the launcher logs file names and sizes,
never contents; the guest kernel command line carries only the flags and numbers below, never a secret —
`/proc/cmdline` is world-readable in the guest, and gate 6's probe checks it for Ceph material. The image
dies with the Pod's tmpfs.

**The kernel command line** guest init reads. Any other `orbit.` argument, or a value it cannot use, ends
the boot (`bad-cmdline`, §5):

| Argument | Meaning |
| --- | --- |
| `orbit.cpus=N`, `orbit.memory_mib=N` | required: what Cloud Hypervisor was given as `--cpus boot=` and `--memory size=`. Init compares them with what the kernel has and stops the boot when they differ (findings 13 and 15) |
| `orbit.format=1` | §5's format flag; absent or `0`: never format |
| `orbit.runner=0` | a pool fill (§5): no config disk, no runner; prepare the volume and power off |

Beside them the launcher passes `init=/usr/sbin/orbit-vm-init`, the root and `ip=` arguments,
`init_on_alloc=1` and `virtio_blk.ignore_wce=1` (§1). The devices are fixed: `/dev/vda` the volume,
`/dev/vdb` the config disk, `/dev/vdc` the scratch disk (§8).

**How the guest receives it.** Trusted guest init mounts `/dev/vdb` read-only
(`-t vfat -o ro,nodev,noexec,nosuid,uid=0,gid=0,fmask=0077,dmask=0077` — every file root:root 0400,
readable by guest root alone), before it touches the volume, checks `/bootstrap/generation` equals `/instance/generation` (the check
today's entrypoint makes between the Secret and the Downward API, moved onto the disk's two sources) and
that the Pod UID and environment are complete and well-formed, then copies the values into the guest's
tmpfs `/run` and unmounts the disk:

- `/run/orbit-bootstrap/token` and `/run/orbit-bootstrap/generation`, owner 10001:10001, mode 0400 — the
  exact layout the runner image's entrypoint reads today (`ORBIT_RUNNER_CREDENTIAL_FILE` and its sibling
  `generation`), so the entrypoint and the runner are unchanged;
- `/run/orbit-drive/token`, root:root 0400 — read by the Drive's parent and daemon, which guest root runs
  (§8.1); the runner's uid 10001 cannot read it, and `/dev/fuse` stays root-only in the guest (finding 7);
- the instance pair and `/env`, applied by guest init when it starts the runner as uid 10001:
  `ORBIT_MANAGED_RUNNER_GENERATION` and `ORBIT_MANAGED_RUNNER_POD_UID` from `/instance/*`, the
  `ORBIT_RUNNER_*` values from `/env`.

`/hosts` is no secret. Init takes only lines of an address and names, and puts them after the guest's own in
`/etc/hosts`, so a runner on an internal route resolves the server's name as a runc runner does.

The credential's scope and revocation are unchanged (§8.1): the owner's Drive through `/runner/drive/*`
only, for one generation and one Pod UID, revoked when the manager advances or retires the generation; the
config disk dies with the Pod. The manager never logs a Secret's contents (unchanged), and the disk is
built at every boot — a stale disk from an earlier generation cannot exist.

## 5. The format flag for an empty volume, and the launcher's exit codes

**The format flag** (§8 Guest: "Trusted init runs `mkfs.xfs -m reflink=1` only on the pool-init Pod's
format flag"; the spike's `orbit.format=1` mechanism). The manager puts `ORBIT_FORMAT=1` in the `vmm`
container's environment exactly when the mapping's `volumeInitializedAt` is null — a first boot of a
runner's volume, and every pool fill — and `ORBIT_FORMAT=0` otherwise. It is a flag, not a secret, so it
travels on the guest kernel command line as `orbit.format=1`. The launcher passes it; guest init decides:

| The volume's signature | `orbit.format=1` | `orbit.format=0` |
| --- | --- | --- |
| none | `mkfs.xfs -m reflink=1 -i nrext64=0`, then mount | refuse: exit 71 |
| XFS | skip the mkfs (the retry of a half-done first boot; init-volume is idempotent), mount | mount |
| anything else | refuse: exit 71 — never overwrite a foreign signature | the mount fails as any bad mount does: exit 70 |

`nrext64=0` stays while rollback to runc matters: the guest's newer mkfs turns on large extent counts by
default, which .3's 6.1 kernel mounts only as experimental (risk 11), and rollback is a wake under the
runc shape on the same volume (§8 Manager; the round-trip criterion). After the mount, trusted init runs
`xfs_growfs` (§7) and the image's `init-volume` as it does on every boot, then starts the runner — or, on
a pool-init Pod (`ORBIT_RUNNER=0`, no Secret, no config disk, no Drive), syncs and powers off, which is
the fill's success. The launcher gives such a VM the volume alone: no scratch disk and no network device, and
it does not wait for passt's socket.

**How the guest's verdict reaches the launcher.** Cloud Hypervisor exits 0 however the guest ended, so
init's last act is one line on the first serial port, `orbit-exit CODE NAME DETAIL`, for example
`orbit-exit 70 cpu-mismatch asked for 4 CPUs, the kernel has 2`. The launcher gives the VM `--serial
file=/run/vm/exit`, and once the VMM has exited it exits with that CODE; NAME and DETAIL are for the log and
`lastError`, and never hold a secret. `/dev/ttyS0` is root's in the guest, so the runner cannot forge a
verdict there as it could on the console. **No line means the guest died** (the last row of the table).
A kernel panic does not end the VMM: without a `panic=` argument the VM hangs, and with `panic=1` it reboots
in place, again and again. The launcher passes `panic=1` and reads Cloud Hypervisor's event stream
(`--event-monitor`): a `vm` `rebooting` event is a panic, since init only ever powers off, and the launcher
SIGKILLs the VMM. It never judges by the console's text, which the runner can write too.

**What the manager can show.** The launcher's last act is one line, `NAME: DETAIL`, in the container's
termination message (`/dev/termination-log`), so the kubelet's report carries it beside the exit code as
`state.terminated.message`: `cpu-mismatch: asked for 4 CPUs, the kernel has 2`. It is printable, at most 500
characters, and holds no secret. NAME is the guest's (below) or, where the guest gave no verdict, one of the
launcher's own: `pod-spec` and `image-file` with 64; `volume-backend`, `network-backend`, `config-disk` and
`scratch-disk` with 70; `volume-lost` with 75; `network-lost`, `guest-panic` (the detail is the kernel's own
panic line), `guest-died`, `stop-timeout` and `vmm-start` with 1; `stopped` with 0 for a SIGTERM that came
before the VM was started.

The guest's names: `cpu-mismatch`, `memory-mismatch`, `bad-cmdline`, `system-mount`, `no-power-button`,
`config-disk`, `volume-missing`, `volume-read`, `volume-format`, `volume-mount`, `volume-grow`,
`volume-prepare` and `runner-start` come with 70; `volume-empty` and `volume-foreign` with 71;
`runner-failed`, `unmount-failed` and `init-panic` with 1; `stopped`, `runner-ended` and `volume-ready` with 0.
A runner's own non-zero status is in the detail of `runner-failed`, never the code, so it cannot pass for a 71.

"Empty" in the format table means that the volume's first and last 4 MiB are all zero, as a new RBD image's
are. Anything else that is not XFS counts as a foreign signature, a half-written mkfs included.

**The exit codes** the launcher's process exits with, and what the manager does with each. The kubelet's
terminal report carries the code on the `vmm` container; the Pod is terminal (the sidecar stops after the
main container), and the stop proof, the finalizer and the record wait of §3 all proceed exactly as for
the runc shape. Exit 75 is the spike's own (finding 4, gate 7); 70 and 64 are the spike launcher's; 71 is
added for the format table:

| Code | Meaning | What the manager does |
| --- | --- | --- |
| 0 | The guest powered off cleanly: the runner asked to stop (drain, sleep, Update Now), it exited, or a pool fill or init-only boot finished | The ordinary stop path, unchanged: record the kubelet's report, retire the instance, advance or sleep as the mapping asks. |
| 64 | The Pod was built wrong: missing launcher arguments, a missing image file, a bad socket path | Counts an attempt; the wake is **not retried**: the identical spec would fail again. The mapping's `lastError` names it for the operator. |
| 70 | A backend socket never appeared (the plugin or its daemon never served), or trusted init failed before the runner started: other CPUs or memory than asked for, the config disk missing or mismatched, the mount or the mkfs failed | Counts an attempt and retries with the profile's backoff, within `maxAttempts` — the plugin may have been down or the daemon slow; then FAILED as today. |
| 71 | The format table refused: `orbit.format=0` on a volume with no filesystem, or a foreign signature under `orbit.format=1` | Counts an attempt and does **not** retry; the mapping is FAILED with a reason that names the volume's state. Formatting is never retried blindly, and a volume in this state waits for a person. |
| 75 | The volume's vhost-user backend disconnected, or refuses connections (the storage daemon died or was killed): the launcher SIGKILLed the VMM. A clean verdict the guest had already written stands: it had unmounted the volume | Counts an attempt and retries with backoff within `maxAttempts`. The next generation waits for the old daemon's `STOPPED` record like every stop (§3); its mount replays the XFS log (finding 8), and fsynced data is safe (the flush doc: three kills, zero lost). |
| any other non-zero | The runner ended by itself with an error (1), passt ended under a running VM (1, after a clean guest stop: §1), or the VMM or the guest died on their own (panic, OOM in the Pod) | As 75, without the daemon-lost semantics: an ordinary crashed attempt inside the same budgets. |

## 6. The profile fields that select the VM shape

Off by default, at two independent layers (§8 Manager: "One profile switch"; the pilot moves the owner's
runner first while every other runner stays runc; the round-trip criterion needs one runner going back and
forth). A runner boots in the VM shape only when **both** are set.

**The environment layer**, a new optional section of the manager profile (`managed-runner-profile.ts`,
documented in `deploy/managed-runner/manager-profile.example.json`). Absent, or `enabled: false`: no VM
shape exists in the environment and every runner is bit-for-bit runc — the landing policy's proof.

```json
{
  "runner": { "vm": {
    "enabled": true,
    "image": "registry.example/orbit-vm-runner@sha256:REPLACE_ME",
    "nodeSelector": { "orbit.dev/vm-runner": "true" },
    "tolerations": [{ "key": "orbit.dev/vm-runner", "operator": "Equal", "value": "true", "effect": "NoSchedule" }],
    "kvmResourceName": "devices.kubevirt.io/kvm",
    "kvmGid": 105,
    "guestMemoryExtra": "1Gi",
    "podMemoryExtra": "512Mi"
  } },
  "capacity": { "compute": { "kvmSlots": 1 } }
}
```

- `image`: the VM Pod image (Cloud Hypervisor, the guest kernel, the erofs root, the launcher, passt),
  pinned by digest under the same rule as `runner.image`.
- `nodeSelector` / `tolerations`: the dedicated no-SMT node (the SMT doc). `nodeSelector` is required when
  `enabled` is true — a VM runner Pod must never land on a node that is not the dedicated one — and the
  parse refuses an empty one; until the node task labels the node, such Pods stay Pending, as any unmet
  selector does.
- `kvmResourceName`, `kvmGid`: the device plugin's resource and the kvm group, as the sandbox profiles
  carry them.
- `guestMemoryExtra` (default `1Gi`): added to the runner size's memory for the guest (finding 13).
- `podMemoryExtra` (default `512Mi`): added to the guest's RAM for the Pod's memory limit (§1).

**The runner layer**, a per-runner switch beside its size: a `vmShape` flag on the runner's mapping row,
default `false`, set or cleared by an administrator via
`PUT /api/admin/users/:id/cloud-runner-vm-shape` with `{"enabled": true}` or `{"enabled": false}`, in
the same kind of transaction-with-re-reservation as a resize (`managed-runner-size-admin.controller.ts`): the memory the
runner reserves changes by §1, so the switch is refused with a 409 when the pool has no room, exactly as a
resize is. It takes effect at the next generation: a running runner is recreated into the new shape the
way a resized one is (`resizeWhenIdle` — after its sessions drain, never mid-session), and the way back to
runc is clearing the flag and letting it wake. A live generation's reservation holds the larger of
the old and new amounts until it stops; a sleeping runner checks capacity and reserves again on
wake. Cancelling a pending change releases its extra capacity. A change during Pod or credential
provisioning is refused (§8 Manager: "Rollback is a wake under the old shape, on the same PVC").
For an account that has no mapping yet, `{"enabled": true}` makes one, as a sign-in would (the same eligibility rule),
with `vmShape` already set, and wakes the manager: its first start is a VM start. An administrator does this between
creating the account and its first sign-in, which would otherwise make a runc mapping at once.

**Admission** (`managed-runner-admission.ts`): the guard learns the VM template as a second allowed shape
— it resolves `blk.orbit.dev` inline volumes to their mapping by the `runner` attribute and applies the
same fixed-name, annotation, reservation and generation checks, plus the VM template: exactly §1's Pod —
the `net` sidecar with its two Localhost profiles and the `vmm` container, the KVM slot, no
`persistentVolumeClaim` volume, **no `drive.orbit.dev` (or legacy driver) volume, which it refuses on this
shape** (§8.1 "Rules out"), the Secret and the three volume sources of §1 and nothing else. The runc
template is unchanged, and a Pod mixing the shapes (a managed claim and a `blk.orbit.dev` volume) is
refused as `MULTIPLE_MANAGED_CLAIMS` is today. Nothing the guard accepts today is weakened (rule 4).

## 7. A grown volume in the guest

Volumes grow when a runner is resized (commit 0cecccf88e): the manager patches the claim (a JSON Patch
testing its UID), the Ceph-CSI resizer grows the RBD image and the PV, and the manager's `volumeGrown`
waits for the PV's capacity before any instance mounts it. On the runc shape the kubelet grows the XFS at
the next mount. None of that attaches the volume here, so the VM shape changes only the last step
(`managed-runner-manager.ts` `volumeGrown` is unchanged; the growth is still between generations only — a
resize recreates the runner after its sessions drain, never mid-run):

1. The manager waits for the PV to reach the new size, as today.
2. The next generation's daemon opens the already-grown image, so the guest's `/dev/vda` is the new size
   at boot — no online block resize, no daemon restart, no guest-visible change event to handle.
3. Trusted guest init runs `xfs_growfs /home/orbit` right after mounting, on every boot. It is idempotent:
   a same-size volume is a no-op, a grown one gains the space. The runner sees the grown filesystem on its
   first wake after the resize, as the runc shape's does.

A smaller size never shrinks anything (0cecccf88e), so the guest never meets a shrunk device.

## 8. Where the Drive client's spool and chunk cache live in the guest

The point §8.1 left open ("They need a place in the guest: a scratch disk, or a directory on the data
volume, which §5.3 now forbids"). **Decision: a scratch disk — not the data volume.** §5.3's rule survives
the move into the guest: the spool and cache are derived bytes that must stay off the runner's durable,
backed-up volume (they would spend the owner's disk share, ride Ceph's replication for nothing, and look
like user data), and the dirty spool's readers — the daemon and whoever restarts it — live in the guest.

- The launcher creates a sparse raw file, 8 GiB, in the Pod's `scratch` `emptyDir` (node disk, sizeLimit
  8Gi; §1) and attaches it read-write as the guest's third disk, `/dev/vdc`. The host writes a plain file
  and never formats, maps or mounts it (rule 1), exactly as the sandboxes' scratch `emptyDir`s work today.
- Trusted guest init formats it XFS at **every** boot and mounts it at `/var/lib/orbit-drive`. The
  `emptyDir` dies with the Pod, so every generation starts it empty.
- On it, mirroring the host layout the daemon's flags already take (`src/drive-mount/main.go`): the spool
  and the chunk cache at `/var/lib/orbit-drive/spool` (limits 4 GiB and 1 GiB, unchanged), and `unsent/`
  at `/var/lib/orbit-drive/unsent` (limit 1 GiB), bound at `/run/orbit-drive/unsent`. Six GiB of limits
  on an 8 GiB disk, under the `emptyDir`'s limit, charged as the Pod's ephemeral storage.
- The parent directory stays `/run/orbit-drive` on the guest's tmpfs, as the runner and its sandboxes
  know it: the credential (§4), `drive/`, and `errors.log` and `status.json`, which are bounded small
  (1,000 lines; one object). The parent mounts the drive there directly, so a remount reaches the runner
  with no propagation to arrange, and the credential never leaves the tmpfs for the node's disk.
- `orbit-drive-mount guest --server … --generation … --pod-uid …` is the parent with these paths fixed
  (`src/drive-mount/guest.go`). Init starts it after the volume and before the runner, waits up to 20 s
  for the mount (the runner starts either way), starts it again 2 s after it dies, and stops it after the
  runner: SIGTERM, 20 s for the daemon to commit what is open, then the `drive` cgroup is killed — inside
  the launcher's 210 s, after the runner's 180.
- Durability is unchanged in kind: the spool holds writes until they are committed or reported failed
  (§5.3), never more. A daemon crash inside a live guest is salvaged into `unsent/` by the guest's parent
  from the same disk, as today's host parent does. A dead guest takes its writers — the guest's own
  processes — with it, so no committed byte is lost and no reader is left for the dirty ones; the next
  generation starts an empty spool, which is the same loss the host path accepts when a node dies.
- The rest of §8.1's option A lands beside it: trusted guest init (root) runs the Drive's parent and
  `orbit-documents-mount` with the token from the config disk (§4), mounts `/run/orbit-drive/drive` with
  `allow_other` for uid 10001 (finding 7), takes the parent's remount and watchdog role (`/dev/fuse` stays
  root-only), and the parent's Pod-UID cgroup check (`src/drive-mount/parent/parent.go`) gives way to
  "every guest process is this runner's". The runner's mount check (`driveFSTypes`,
  `src/runner-go/local_file.go`) sees `fuse.orbit-drive` as today.

## 9. Where today's code must change

Marked by the task; no product code is written here. New components are named for orientation.

**`src/apiserver/src/managed-runners/`**

- `managed-runner-profile.ts`: parse the `runner.vm` section of §6 (image digest, nodeSelector,
  tolerations, kvmResourceName, kvmGid, the two memory extras); its absence must change nothing.
- `managed-runner-resources.ts`: `buildManagedVmPod` (§1's shape: sidecar, KVM slot, the four volumes, no
  PVC volume), the VM constants (`blk.orbit.dev`, `/run/orbit-blk`, the scratch size, `ORBIT_FORMAT` and
  the config-disk file names), and `buildManagedSecret` gaining the `drive-token` key for a VM-shaped
  generation. The runc builders are untouched.
- `managed-runner-admission.ts`: the VM template of §6 — resolve `blk.orbit.dev` volumes to their mapping,
  the same reservation checks, the VM Pod template, refusing a drive volume or a managed claim on the VM
  shape.
- `managed-runner-manager.ts`: pick the Pod shape from the mapping's `vmShape`; set `ORBIT_FORMAT` from
  `volumeInitializedAt`; read the launcher's exit code out of the kubelet's report and act by §5's table;
  `volumeGrown` is unchanged (§7).
- `managed-runner-backend.ts`: the backend interface carries the runner's shape and `storageDaemonHolders`, the
  direct-attached counterpart of `volumeHolders`.
- `kubernetes-backend.ts`: for a VM-shaped generation, `storageDaemonHolders` reads the ConfigMap
  `blk-<runner>-<generation>` in `orbit-blk-system` and judges it by §3 (new client verb: get
  ConfigMaps there); `driveMount` delivery branches — VM shape: the `drive-token` key in `mr-boot-<uuid>-<generation>`;
  runc: Secret `mrf-<uuid>` as today; Pod creation calls `buildManagedVmPod`.
- `kube-client.ts`, `kube-http-client.ts`: the ConfigMap reads.
- `managed-runner-size-admin.controller.ts`, `managed-runner-size.ts`, `managed-runner-capacity.ts`: the
  `vmShape` switch with its re-reservation (§6), and the compute share's accounting of §1's memory limit
  and the scratch disk's 8 GiB of ephemeral storage.
- `managed-volume-pool.ts` (and `managed-runner-resources.ts`'s pool-init Pod): the pool fill's generation
  and the VM pool-init Pod of §5.
- `managed-sandbox-pods.ts`: no change — the `orbit-win-passt` profile constants it names are shared, and
  the sandbox shapes stay as they are.

**`src/drive-mount/`**

- `parent/parent.go`: the attribution check gives way to "every guest process is this runner's" in the
  guest (§8; §8.1's pid-attribution row).
- `csi/driver.go`, the DaemonSet: unchanged — a VM Pod never references `drive.orbit.dev`, and the runc
  path is untouched. The `blk.orbit.dev` driver is new code modeled on `csi/driver.go` (its own task),
  with §2's checks, the systemd daemon, the record writer of §3 and the RBAC of §9's deploy list.
- `main.go`, `guest.go`, `README.md`: the guest boot wiring (the parent and daemon started by trusted
  init with §8's paths and limits, the `guest` subcommand) and its documentation.

**`deploy/managed-runner/`**

- `blk-csi/` (new): namespace `orbit-blk-system`, the `CSIDriver` object of §2, the DaemonSet (the plugin
  container with the D-Bus, kubelet and socket-directory host mounts; `node-driver-registrar`), the RBAC —
  its ServiceAccount reads Pods, claims and PVs of the runner namespace and Nodes, writes ConfigMaps only
  in `orbit-blk-system`, and reads no Secret: its key is a file of the node, where systemd loads it — an
  admission policy that ties a record to its plugin's node, the plugin's NetworkPolicy, the KVM slots, the
  VM image's pin, the node setup, and its README with the runbook.
- `manager-profile.example.json`: the `runner.vm` section of §6. `README.md` "Manager permissions": the
  manager's new ConfigMap read in `orbit-blk-system` and the `drive-token` key it writes.
- `README.md`: the second Pod shape, the profile switch, the format flag, the rollback.
- `runner-pod.yaml.example`: unchanged; a new `vm-runner-pod.yaml.example` shows §1's shape.
- `storage/README.md`: the VM attach path (the kubelet never stages a VM runner's PVC) and that the
  reflink patch is not needed for VM-attached volumes (mkfs runs in the guest; §8). `network/`: unchanged
  (§1).
- `admission/pod-admission-webhook.template.json`: the same webhook on the same
  namespace now also judges the VM template (§6), including `pods/resize` updates.

## 10. The owner rules, where each holds

1. **The host kernel never maps or mounts a VM runner's file system.** The VM Pod has no PVC volume (§1);
   the kubelet never stages the claim (§2's inline volume); the plugin bind-mounts only a socket directory
   (§2); the scratch disk is a plain file the host writes and never parses (§8). The one host-side cache
   is the read-only erofs root's, built by us (§1). Gate 5 measured this shape clean.
2. **No Ceph in the guest.** The guest sees only the vhost-user socket (§2); the key stays on the host in
   a systemd credential (§2); the config disk and the kernel command line carry no Ceph material and §4's
   transport is auditable; `runner-egress` refuses every Ceph endpoint from the guest (§1, gate 6).
3. **No .3 runtime or k3s change.** The Pod is a runc Pod; `runtimeClassName` is unset; no RuntimeClass,
   k3s or containerd configuration changes (§1). The dedicated node's setup is its own task with the
   owner.
4. **No weakened gVisor RuntimeClass or NetworkPolicy.** Sandboxes keep their class; `runner-egress` is
   applied unchanged and now also covers the guest (§1); admission only adds a second allowed shape and
   refuses more on it, never less (§6).
