# Cloud runner: should it run in microVMs (Kata / Firecracker)?

An evaluation, 2026-12-15. No code changed. Measurements cited are from the existing design records; nothing new was
measured on .3.

## 1. What runs where today

| Pod | Runtime | Boundary against the node |
|---|---|---|
| **Runner** (one per account, `orbit-cloud`) | **runc** (no `runtimeClassName`, `managed-runner-resources.ts`) | uid 10001, all capabilities dropped, no privilege escalation, read-only root, RuntimeDefault seccomp, NetworkPolicy. **Shares the host kernel.** |
| **Sandbox** (on demand, `orbit-cloud-sandboxes`) | **gVisor** (`runsc`, RuntimeClass `gvisor`, `sandbox.runtimeClass` in the profile) | gVisor's own kernel; root and `CAP_SYS_ADMIN` inside it (sandbox-design S1, S16, §11) |
| Android / Windows sandbox | runc + QEMU/KVM inside, two KVM slots on .3 | the guest VM |

The node is one machine, `workstation` (.3): 8 CPU / 62 GiB, Debian 12, kernel 6.1, k3s, `/dev/kvm` present. It
also runs a Ceph monitor, with the OSDs holding every account's data one hop away. Up to 32 runners run there
overcommitted: 250m / 1 GiB requests, 2 CPU / 4 GiB limits (managed-runner-k3s-xfs-deployment.md).

## 2. Where the risk actually is

The runner, not the sandbox, is the weaker boundary.

- A runner executes whatever the agent runs: builds, tests, scripts fetched from the web, prompt-injected commands.
  It does this on the **host kernel**, beside every other account's runner, the Ceph monitor and the kubelet.
- The runner also holds the account's most valuable things: model credentials, git credentials, the Drive mount.
- managed-runner-design.md already says this profile is fit for **invited testers only**, and that "public
  untrusted tenancy is blocked until the owner specifies and tests a stronger supported sandbox/VM runtime and its
  Ceph attach path". Open sign-up now gives every account a runner (`EVERY_ACCOUNT`). That gap is the real argument
  for a microVM.
- The sandbox already sits behind gVisor, a much smaller surface than the host kernel. A microVM improves it, but
  the gain there is mostly capability (§3), not safety.

## 3. What a microVM would buy

**Runner pods**
1. **A real tenant boundary.** A guest kernel per account; an escape needs a KVM or VMM flaw, not one of the
   host kernel's ~400 syscalls.
2. **Engines' own sandboxes would work.** Inside a guest kernel, user namespaces and mounts can be allowed without
   exposing the host. That unblocks Codex's bwrap sandbox and Antigravity Auto mode. Antigravity's Default fallback
   produced 204 approval cards for one user in one day (2026-12-13). The cheaper alternative (`hostUsers: false` plus
   a widened seccomp/AppArmor profile) needs kernel ≥ 6.3 on .3 and still widens the host kernel's surface.

**Sandbox pods** (sandbox-design v2 already names "Kata or Firecracker" for nested Docker)
1. Nested Docker and `docker compose`.
2. It removes gVisor's measured costs and quirks:
   - `pods/exec` seed throughput of 15.3 MB/s, against 49.1 MB/s with runc;
   - FUSE files cannot be `mmap`ed;
   - only `user.*` extended attributes; no file capabilities, `security.*`, `trusted.*` or ACLs;
   - `st_dev` cannot tell filesystems apart;
   - the FUSE root-lock deadlock that stops Go programs starting (wiki pitfall);
   - out of memory kills the whole sandbox (`gvisor_sentry`), not one process.

## 4. What it would cost here

1. **Memory and overcommit. This is the deciding cost.** A runc runner uses only what it touches, and the page cache
   is shared and reclaimable by the host. A VM is sized to its limit, so the guest fills its RAM with page cache that
   the host does not get back without balloon or free-page reporting. kata-deploy's RuntimeClasses also declare about
   130–160 MiB and 250m of fixed overhead per pod. With 32 runners overcommitted 4:1 on a 62 GiB node that also runs
   Ceph, the number of awake runners .3 can hold would likely fall, possibly a lot. This must be measured before
   anything else.
2. **Storage path: attached directly to the VM** (requirement, 2026-12-15). The volume does not pass through the
   host's kernel or filesystem. See §4a.
3. **The Drive mount.** The runner sees the Drive through the `drive.orbit.dev` CSI FUSE mount with
   `mountPropagation: HostToContainer`, which is also how a remount after a plugin restart reaches it. Kata does not
   carry host mount propagation into the guest the way runc does. This is the most likely functional blocker for
   runners; it needs a test, or the Drive moves to a FUSE mount inside the guest.
4. **Operations.**
   - A second runtime and a guest kernel and image to keep patched.
   - kata-deploy on k3s, to repeat on every k3s upgrade, like the gVisor shim and the local Ceph-CSI patch.
   - VM boot adds about a second to each start.
   - CPU contention with the two KVM slots Android and Windows share.

## 4a. Storage attached directly to the VM

**Today**, Ceph-CSI on .3 maps each RBD image with `rbd-nbd`, and the host kernel mounts its XFS filesystem. The
kubelet then binds that filesystem into the Pod. So the host kernel parses a filesystem whose contents the tenant
writes. That is host attack surface a microVM boundary would otherwise leave open.

**Target**: the RBD image becomes the guest's own virtio block device. The guest kernel mounts XFS. The host never
maps or mounts it.

Ways to do it:

| Option | How | Ceph credential and network | Verdict |
|---|---|---|---|
| **A. Userspace storage daemon to vhost-user-blk** | Per VM, a trusted `qemu-storage-daemon` (or SPDK) opens the image with **librbd** and serves it to the VMM over a vhost-user-blk socket. Cloud Hypervisor supports vhost-user-blk; Firecracker's support is newer (to verify). | Stay on the host side, in the daemon; the guest sees only a block device | **Recommended** |
| B. VMM's built-in RBD driver | QEMU's `rbd:` block driver, same idea in one process | Same as A, but only with QEMU, the largest VMM | Acceptable fallback |
| C. The guest maps RBD itself | Kernel RBD inside the guest | **The CephX key and a route to the OSDs inside the tenant's VM.** That breaks §11 of sandbox-design ("no Orbit credential enters", Ceph addresses refused). | **Forbidden** (owner, 2026-12-15) |

"Not through the host" therefore means not through the host's **kernel block layer or filesystem**. With A, the
bytes still pass through a host userspace process and the host's NIC. Only C avoids that, and C hands the tenant
the storage cluster.

**Owner ruling, 2026-12-15: a VM must never connect to Ceph on its own.** No CephX key, Ceph config or route to a
monitor or OSD may reach a guest. Only a trusted process outside the VM talks to Ceph (option A, or B), and the
NetworkPolicy and egress probe keep refusing every Ceph address from inside the VM.

What this changes:

- **Security.** The host kernel no longer parses tenant XFS and holds no `nbd` device per tenant. The CephX key
  stays out of the guest.
- **The `rbd-nbd` workaround goes.** librbd handles the `aes256k` CephX keys that .3's 6.1 kernel cannot map.
- **The reflink CSI patch may go.** `mkfs.xfs -m reflink=1` runs at first attach inside the guest, or in a trusted
  provisioning step, instead of in Ceph-CSI's host-side NodeStage.
- **Memory.** There is one cache layer, the guest's, and no host page cache for the volume (librbd's cache is
  small and bounded). This softens, but does not remove, §4.1's overcommit problem.
- **Performance.** librbd over vhost-user-blk avoids nbd's kernel-to-userspace round trip. It should match or beat
  today's path; the spike measures it.
- **Fencing improves.** A generation's writer is one librbd client. Stopping it can be proven by blocklisting that
  client (`ceph osd blocklist add`) and taking the image's exclusive lock. That is a mechanical receipt, where today
  it rests on the Pod disappearing or on the operator's receipt (managed-runner-design "FENCING").
- **Snapshots and backup.** A consistent snapshot needs the filesystem frozen inside the guest (`fsfreeze` through
  the guest agent), no longer on the host.
- **Kubernetes does not do this out of the box.** CSI hands the runtime a host path or a host block device.
  Option A needs one of:
  1. Kata's direct-assigned volumes. runtime-rs has a vhost-user/SPDK volume type; its maturity is to verify. Plus a
     small CSI node plugin that starts the daemon in NodePublish and registers the socket with Kata.
  2. Our own per-node VM manager outside Kubernetes Pods (see §5).

## 5. Kata or Firecracker

- **Kata with Cloud Hypervisor (or QEMU)** is the fit. It is a RuntimeClass, the same mechanism the sandboxes already
  use, so the manager's code barely changes:
  - Sandboxes: `sandbox.runtimeClass` is already a profile value, and admission compares a Pod's class against the
    profile's (`managed-runner-admission.ts:691`). The code comments and sandbox-design §11 that name gVisor would
    need rewording.
  - Runners: they need a new profile field, set into `runtimeClassName` and checked by the pod admission webhook.
- **Kata with Firecracker** is a poor fit. Firecracker has no virtio-fs and no hot-plug, so Kata needs the devmapper
  snapshotter and can hand the guest only block devices. That breaks Secret volumes, the CSI Drive mount and
  filesystem PVCs as they are used here.
- **Firecracker on its own**, the E2B or Fly pattern with snapshot and restore in about 100 ms, means replacing the
  Kubernetes backend: scheduling, PVC attach, fencing, NetworkPolicy, `pods/exec` and the admission webhooks. Its
  advantage is fast cold start and dense, short-lived VMs at scale. Neither is Orbit's problem today: one node,
  tens of long-lived runners. Not worth it.
- **The direct-attach requirement (§4a) narrows the gap.**
  - Firecracker's "block devices only" limit no longer matters for the data volume, since it is a block device
    either way.
  - Kata loses some of its "just a RuntimeClass" advantage, since it needs the direct-volume plugin.
  - The other Pod volumes still decide it: the bootstrap Secret and the Drive. Kata keeps them working with no new
    code; Firecracker needs a replacement for each, which is still a new backend.

## 6. Recommendation

1. **Yes in direction, for the runner first, as Kata + Cloud Hypervisor, but only after a spike settles memory and
   the Drive mount.**
   - The runner is the open-sign-up exposure the design itself names as blocked.
   - Engine sandboxes (Codex, Antigravity Auto) are a concrete product payoff.
2. **Sandboxes: keep gVisor for v1.** Move them to the same Kata class when v2's nested Docker is taken up. It is a
   profile value plus wording, once the runner spike has proven Kata on this cluster.
3. **Do not adopt Firecracker** directly or as Kata's hypervisor.
4. **If the spike shows .3 cannot hold enough Kata runners,** the honest alternatives are:
   - keep runc and restrict sign-up, as self-hosting.md already advises;
   - or run runners under the gVisor class already installed. That costs build speed, and engine sandboxes stay
     blocked.

### Spike, before any decision

Run this on a lab k3s with nested KVM, **not .3**: the wiki convention says .3's runtime configuration is not changed
without the owner.

1. Install kata-deploy with Cloud Hypervisor.
2. Run one runner Pod under runc, Kata and gVisor, and measure:
   - idle and post-build host RSS, and whether guest page cache is returned;
   - `npm ci`, web vitest, and runner-go `go test ./...` wall time on the volume attached directly (librbd to
     vhost-user-blk to guest XFS, §4a), against today's host `rbd-nbd` mount;
   - whether Kata's direct-assigned volume carries a vhost-user-blk device through Pod start, stop and a new
     generation, and whether blocklisting the old librbd client fences it;
   - whether the Drive CSI FUSE mount is visible, and whether it survives a plugin restart (remount);
   - whether Codex bwrap and Antigravity `set_mode auto` work with userns allowed in the guest;
   - time to start a Pod, and whether `pods/exec`, the NetworkPolicy and the egress probe still hold.
3. From the memory figures, compute how many awake runners .3 could hold under Kata.

## 7. Plan (superseded by §8, 2026-12-15)

Kept for the record; Fable's review found its Kata runtime, fencing phase and memory plan unsound.

Goal: every Cloud runner runs in its own Kata + Cloud Hypervisor VM. Its volume is attached to the VM directly
(§4a), and no VM ever reaches Ceph. Each phase has a gate, and nothing on .3 changes before the owner signs off on
phase 0's numbers.

### Phase 0. Spike in a lab (no .3 change)

- The measurements of §6 "Spike", on a lab k3s with nested KVM and a small Ceph (or a lab pool on the home cluster,
  with the owner's OK).
- Build the minimum of phase 1 by hand: `qemu-storage-daemon --blockdev rbd,...` → vhost-user-blk socket → Kata
  direct-assigned volume.
- **Gate**, reported to the owner:
  - awake runners .3 could hold, against today's 32;
  - build-time ratios against runc;
  - Drive and remount result;
  - whether engine sandboxes work;
  - whether the direct volume survives stop and a new generation.
  - The owner decides go, gVisor fallback, or stop (§6.4).

### Phase 1. `blk.orbit.dev`: a CSI driver that never mounts on the host

- **Controller.** Creates and deletes RBD images in pool `kubernetes` through librbd, with the `exclusive-lock`
  feature. It holds the CephX key in `orbit-storage-system`, never in a tenant namespace.
- **Node: NodePublish.**
  1. Starts one `qemu-storage-daemon` per volume under a systemd scope. It holds the key, has its own Ceph client
     id, and has a memory cap.
  2. Exposes a vhost-user-blk socket.
  3. Writes Kata's direct-volume mount info. No host block device and no host mount are ever made.
- **Node: NodeUnpublish.** Stops the daemon. A daemon that does not stop is blocklisted (below).
- **First attach of an empty image.** The runner's `init-volume` step, now inside the guest, runs
  `mkfs.xfs -m reflink=1`. The local Ceph-CSI reflink patch is not needed for this class.
- **Existing volumes keep their bytes.** They are already XFS on RBD images. A new static PV that names the same
  image moves a runner to the new driver with no copy, and rollback is the old PV.
- **Tests:**
  - attach and detach, repeated;
  - daemon crash leads to Pod failure, not silent I/O errors;
  - two generations never both open the image for writing;
  - no `nbd` device and no XFS mount appear on the host (`lsblk`, `/proc/mounts`) while a runner runs.

### Phase 2. Fencing by blocklist

- At stop, the manager records the old generation's librbd client address. If the daemon is not proven gone, it
  runs `ceph osd blocklist add <addr>` for the Pod's grace period plus a margin, and records the result as the
  fencing receipt.
- That replaces the operator's receipt in the managed-runner `FENCING` state for this storage class. The operator
  path stays for runc runners until they are gone.
- **pg spec:** a new generation starts only after the blocklist receipt or a clean NodeUnpublish.

### Phase 3. Runner under Kata

- **Profile:** new `runner.runtimeClass` (default none, which means runc) and `runner.storageClass`. The manager
  sets `runtimeClassName`, and `managed-runner-admission.ts` checks it as it already does for sandboxes. The
  RuntimeClass carries `overhead.podFixed` from phase 0's measurement.
- **Guest kernel config** allows user namespaces and mounts. The Pod seccomp/AppArmor shape is widened only inside
  the VM class, so the Codex bwrap and Antigravity Auto fallback paths can be retried.
- **Drive:**
  - If phase 0 shows the CSI FUSE mount and its remount reach the guest, keep it.
  - Otherwise, run the Drive's FUSE client inside the guest with the runner's own Drive credential: no new key,
    same scope.
- **Memory:** enable free-page reporting or virtio-balloon in the Kata config. Size the VM to the runner's limit.
  Set requests to phase 0's measured steady state, not 1 GiB, and lower `maxActiveUsers` to what the gate measured.

### Phase 4. Rollout on .3 (owner sign-off needed: it changes .3's runtime)

1. Install kata-deploy (Cloud Hypervisor) and `blk.orbit.dev` on .3. runc stays the default.
2. The owner's own runner moves first, for 3 days of normal use.
3. Then invited testers.
4. Then every account, one runner per wake.
5. Then turn off runc for runners.

- **Rollback at any step:** set the runner's class back to runc and its PV back to the Ceph-CSI one (same image),
  then wake it.
- **Watch:** node memory, runner OOMs, wake time, and Drive errors.
- Update the docs: self-hosting "Isolation and its limits" and managed-runner-design's "invited testers only"
  paragraph.

### Phase 5. Sandboxes (later, with v2's nested Docker)

- Same class and driver; `sandbox.runtimeClass` switches.
- Rewrite sandbox-design §11, which names gVisor as the boundary.
- The supervisor's `CAP_SYS_ADMIN` and chroot reasoning holds inside a guest.

### Open questions for the owner

1. How many awake runners .3 must still hold under Kata, to make go/no-go concrete.
2. Whether the spike may use a lab pool on the home Ceph cluster, or must bring its own Ceph.
3. Whether a host-side `qemu-storage-daemon` per runner (holding the CephX key, outside the VM) is acceptable as
   "not through the host". It is the only design that satisfies the 2026-12-15 ruling.

## 8. Adopted design (owner, 2026-12-15): Cloud Hypervisor inside the runc runner Pod

The owner adopted this on 2026-12-15. A review by `claude-fable-5-2` (Orbit run 35EqX0PDjzOcePGWaFoUH) designed this from the scenario up. Its repo
citations were spot-checked and hold.

**Shape.** Keep Kubernetes, the manager and a hardened **runc** runner Pod, and run **Cloud Hypervisor inside it**.
This is the shape the Android and Windows sandboxes already use:
- KVM reaches the Pod through the device plugin and a group id, as uid 10001 (`managed-sandbox-pods.ts:390-406`);
- networking is passt under a Localhost seccomp profile (`managed-sandbox-pods.ts:445-447`);
- no Kata, no containerd change, no k3s restart;
- a VMM escape lands as uid 10001 in a container with no capabilities, not as root on the node.

**Volume.**
- A `blk.orbit.dev` inline CSI driver, built like the Drive plugin. It verifies the Pod's runner, generation and
  PVC UID, then starts one `qemu-storage-daemon` per runner as a transient systemd unit: an rbd blockdev exported as
  vhost-user-blk.
- The Pod gets only the socket, and the kubelet never stages the PVC.
- Ceph-CSI keeps provisioning images.
- The daemon holds a pool-scoped key and runs confined: unprivileged, `NoNewPrivileges`, a syscall filter,
  `MemoryMax`, and IP access to the Ceph addresses only.

**Guest.**
- A pinned kernel (6.12 LTS) with user namespaces, so bwrap and Antigravity Auto work.
- Trusted init runs `mkfs.xfs -m reflink=1` only on the pool-init Pod's format flag.
- `/tmp` is a bind mount inside the guest.
- The rootfs is a read-only erofs image.
- The bootstrap credential reaches the guest on a read-only config disk.
- **The Drive FUSE runs inside the guest.** This needs the owner's decision: it moves the mount credential to the
  runner's side, which today's design forbids (`managed-runner-resources.ts:97`).

**Memory.**
- Balloon with free-page reporting, plus proactive `memory.reclaim` in the guest when idle.
- Estimate: **20–24 awake runners on .3**, or about 8 if reclaim fails. Today the figure is 32, overcommitted.

**Fencing.**
- Unchanged in kind. The kubelet's terminal report now also proves the VMM and the daemon are gone.
- A daemon crash kills the VM, so the Pod goes terminal.
- An unreachable node keeps the operator's non-expiring blocklist receipt.
- The manager gains no Ceph authority.

**Manager.**
- One profile switch.
- A second runner Pod shape, with its admission shape.
- The format flag.
- Reservation overhead.
- Rollback is a wake under the old shape, on the same PVC.

**Rejected families.**
- Kata fights rule 1: subPath, mkfs and propagation all assume a host mount, and vhost-user-blk is QEMU-only in
  its Go runtime.
- An own Firecracker orchestrator discards the stop report, admission and NetworkPolicy.
- KubeVirt and gVisor need a host-mapped disk or host mount.
- Userns containers share the kernel.

**Topology.**
- Move the Ceph monitor off .3, so a node compromise yields only the pool-scoped key.
- *Check first:* Fable assumed two monitors; a note in this repo's agent memory says the home cluster has three
  (.12, .4, .11).
- More RAM is the cheapest density gain.
- A second worker comes later, for blast radius.

**Sandboxes.** Keep gVisor for v1, and converge on the same launcher with v2.

**First two weeks: a spike on .3 itself.** It needs no runtime change: one Pod in a scratch namespace and a
hand-run daemon. The gate requires all of:
- host RSS ≤ 0.9 GiB per runner 30 minutes after a build;
- builds ≤ 1.15× runc and fsync p99 ≤ 1.5×;
- 32 reflink checkouts ≤ 4m30s;
- wake ≤ today + 2 s;
- no nbd device or XFS mount on the host;
- after `kill -9` of the daemon, the Pod is terminal in ≤ 10 s;
- bwrap works.

**Risks to settle cheaply:**
- CLH and the daemon on vhost-user-blk flush and discard;
- whether reclaim returns cache;
- passt with CLH;
- seccomp defaults;
- Drive in the guest;
- idle CPU burn;
- erofs DAX;
- the burden of owning a guest kernel.

### 8.1 Where the Drive mount credential lives (decision brief)

The spike settled the mechanics: FUSE works in the guest when guest root mounts it with `allow_other`, uid 10001 uses
it, and `/dev/fuse` is refused to uid 10001 (`cloud-runner-microvm-spike.md` at be7a7b389d, finding 7, risk 1). What is
open is who holds the mount credential. Today the CSI plugin `drive.orbit.dev` reads Secret `mrf-<runnerId>` in
`orbit-drive-system` and runs the daemon on the host (`src/drive-mount/csi/driver.go`), and the runner Pod never holds
it (`managed-runner-resources.ts`, `driveMountSecretName`).

- **(A) Client in the guest.** Trusted guest init (root) runs `orbit-documents-mount` and its parent, mounts
  `/run/orbit-drive/drive` with `allow_other`, and reads the credential from the read-only config disk.
- **(B) Host daemon stays, exported over virtio-fs.** The CSI path is unchanged. A `virtiofsd` per runner shares the
  Pod's `/run/orbit-drive` with the guest through a Cloud Hypervisor `--fs` device. The spike did not try this.

**What the credential is (from the Drive design, not assumed).**
- Table `drive_mount_credential`: `owner_id`, `runner_id`, `generation`, `token_hash`, `revoked_at`. It is issued per
  managed-runner generation and revoked when that generation is retired. Every request also carries the generation and
  the instance (Pod) UID, held to the runner guard's rules (`drive-technical-design.md` §4.3;
  `src/apiserver/src/drive/drive-mount-credential.ts`).
- It is accepted only by the runner drive door `/runner/drive/*` (§4.2). That door has no Trash and no share route; a
  delete moves the entry to the owner's Trash, where only the owner reaches it (`runner-drive.controller.ts`).
- "That runner's Drive" is the **owner's whole Drive**, as seen from that runner. The door takes the owner from the
  credential and has no per-runner folder (§4.2, §4.4).
- **The runner credential reaches the same door, with the same owner scope.** The drive tools use it (§4.3 item 1,
  §4.6; the controller takes "the runner credential … or the mount credential"). Under §8 that credential is already in
  the guest, on the config disk, used by the runner process as uid 10001.

| | (A) client in the guest | (B) host daemon + virtio-fs |
|---|---|---|
| **What guest root gains** | The mount token, generation and Pod UID. This adds almost nothing: the guest already holds the runner credential, which reads and writes the same Drive through the same door and also opens every other `/runner/*` route. The only new power is writing with `source: MOUNT` instead of `TOOL`. That changes how a write is labelled and grouped (a mount write that names no session counts as a Drive chat's when that chat is the runner's only live session), not what can be reached. | No new credential. Guest root reaches the Drive through `virtiofsd` with uid 10001's rights on `/run/orbit-drive`, the same as today's runner, and already holds the runner credential. One new surface: `virtiofsd` maps the guest's whole memory, as passt does. A compromised `virtiofsd` lands as uid 10001 in the same Pod, the same tenant. |
| **Scope and revocation** | Unchanged: the owner's Drive through `/runner/drive/*` only, for one generation and one Pod UID. It is revoked when the manager advances or retires the generation, and refused at once for a fenced mapping (§8.2 of the Drive design). A token taken out of the guest works from anywhere that reaches the door until then. The runner credential already has that property. | Unchanged from today: the token stays in `orbit-drive-system`, readable only by the plugin (its ServiceAccount may `get` Secrets there and nothing else, §6.1). Revocation is the same. |
| **Per-runner memory and CPU** | The daemon's RSS and the FUSE page cache move from the host into the guest, where balloon and reclaim already cover them; the host daemon goes. The spool (4 GiB) and chunk cache (1 GiB) are on the node's disk today (§5.3). They need a place in the guest: a scratch disk, or a directory on the data volume, which §5.3 now forbids. One FUSE hop, as today. Not measured. | Today's host daemon and spool stay, plus one `virtiofsd` process and one virtio-fs device per runner. Every operation crosses two hops: guest → `virtiofsd` → host FUSE → daemon. Guest page cache sits on top of the host's. Not measured. The spike tried none of it. |
| **pid attribution** (`drive-csi/daemonset.yaml`, `hostPID: true`; §5.8) | Kept. The daemon mounts in the guest's own pid namespace, so a request carries the guest pid. The parent reads `/proc/P/environ` there as it does on the host. Its Pod-UID cgroup check (`src/drive-mount/parent/parent.go`) gives way to "every guest process is this runner's". The session id stays a hint the door checks. | Lost. Every request reaches the host daemon from `virtiofsd`'s pid, which names no session. Writes fall back to v1's "an agent on Orbit Cloud" and the per-mount 2 s burst window, as Docker's mounter does today (§5.8). Getting it back would need a new protocol path. |
| **Remount** | Guest init takes the parent's role: it remounts from its own state when the daemon dies, and runs the watchdog. The engines' sandboxes keep binding the parent `/run/orbit-drive` (§7.2). A restart or upgrade of the host plugin no longer touches VM runners; the daemon is upgraded with the guest image, at the next wake. | Today's host remount (§6.1, "Restart and upgrade") replaces `drive/` under the parent. Whether `virtiofsd`, and then the guest kernel, follow the new submount, or keep handles and dentries of the dead one (`ENOTCONN`/`ESTALE` until the guest drops them), is untested. Row 56 would need to run again across virtio-fs. |
| **What code changes** | Guest image: add the daemon and parent to trusted init. Manager: put token, generation and Pod UID (downward API) on the config disk for the VM shape instead of Secret `mrf-<id>`, and give that Pod shape no `csi` volume (admission refuses one). Parent: the attribution check. Spool: a location in the guest. Docs: amend the "never enters the user's container" rule (§4.3, §6, `managed-runner-resources.ts:97`) for the VM shape. The door, the credential table and fencing are unchanged. The runner's mount check (`driveFSTypes`, `src/runner-go/local_file.go`) sees `fuse.orbit-documents` as today. | Pod image: add `virtiofsd`. Launcher: one `--fs` device and socket per runner. Guest: mount virtiofs at `/run/orbit-drive`. Runner: the mount check sees `virtiofs`, so `driveFSTypes` and the engine grants (§7.1) change. Attribution degrades. A spike on .3 for virtio-fs on CLH, the remount case and the cost comes first. The credential path is unchanged. |

**Recommendation: (A).** The guest already holds a credential that reaches the same door with the same scope and more,
so keeping the mount credential out of the guest protects almost nothing. (A) keeps attribution, takes the host plugin
off the VM runner's path, and has one FUSE hop. (B) adds a process, a device and a second hop per runner, loses
attribution, and has an untested remount story. (B) is worth its cost only if the runner credential is later taken out
of the guest too. Nothing in §8 plans that.

**Decision (owner, 2026-12-16): (A), the Drive client runs in the guest.** The owner chose option 0, "A: client in
the guest (recommended)", on Orbit decision card 35Fcafq7jMbgtNHg7NTlB (request 01a27e49-3bd4-7641-96b4-9dd397eb7e19,
resolved DONE at 2026-12-16T09:58:21Z).

- **Scope.** This applies to the VM runner Pod shape only. Its mount credential (token, generation, Pod UID) reaches the
  guest on the read-only config disk, readable by guest root. The credential itself is unchanged: the owner's Drive
  through `/runner/drive/*` only, for one generation and one Pod UID, revoked when the generation advances or is
  retired. The runc Pod shape keeps today's rule: CSI plugin on the host, and the credential never in the Pod.
- **Rules out.** Exporting the host daemon's mount over virtio-fs (B): no `virtiofsd` or `--fs` device per runner, and
  no `drive.orbit.dev` `csi` volume on the VM Pod shape. It also ends the "never enters the user's container" rule for
  VM runners (Drive design §4.3, §6; `managed-runner-resources.ts:97`), which the build must amend.
- **Still open for the build.** Where the spool and chunk cache live in the guest, and a walk of the real client with a
  real credential, which the spike did not do.
