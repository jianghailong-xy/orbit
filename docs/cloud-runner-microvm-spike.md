# Cloud runner microVM spike: Cloud Hypervisor inside the runc runner Pod

This spike tests §8 of `docs/cloud-runner-microvm-evaluation.md` (branch `orbit/cloud-runner-firecracker-kata-7aaacf`,
commit 01c1f89c87) on .3 itself, with no change to .3's runtime or k3s. Orbit task 35EqyxmPSVD0viFi3rn0e.

- **Where:** node `workstation` (.3: hostname `gateway`, wg1 10.66.0.3/24), checked before every cited fact.
- **When:** functional checks on 2026-12-15; timed runs in the window agreed with the Windows coordinator,
  2026-12-16 00:00–08:45Z.
- **Scripts:** in [`scripts/microvm-spike/`](../scripts/microvm-spike). Each number names the job that produced it
  (`bgj_…`). Orbit keeps that job's command and output with the task.
- **Clean-up:** everything the spike made on .3 and in Ceph is gone ([Clean-up](#clean-up)).

## Verdict

**The design works on .3, inside all four of the owner's rules, and it passes seven of its eight gates.** The eighth, the 32
checkouts, missed its limit in all three runs. Ceph was overloaded each time, and runc missed the limit in two of them. Side
by side, the VM was no slower than runc.

**What it costs:**
- **Memory.** An idle VM runner holds 0.5–0.6 GiB on the host, and 0.72 GiB after a build, once the guest has given its
  file cache back. An idle runc runner holds 0.06 GiB. So .3 would hold about 19 awake runners, if only two build at once.
- **CPU.** The same builds used 6–59% more CPU in the VM. They were still no slower on .3 that night, because the node takes
  a runc runner's file cache away and Ceph was slow. A build that needs no storage took a tenth longer.
- **A guest kernel of our own.** The spike's first two each had a gap that slowed every build, and neither reported an
  error.

**What must be settled before a tenant's data is in such a VM:**
1. The guest has to flush its disk. By default it never does, and only a librbd default keeps an fsync honest. With that
   default off, 3,534 of 3,553 fsynced records were lost when the daemon was killed (finding 14). The fix is at hand.
2. The manager needs a new proof that the old storage daemon is gone. Without one, two guests could write to one file
   system (finding 17).
3. .3 cannot keep two tenants' guests off the two threads of one core. Until it can, the boundary is weaker than a VM's
   should be (finding 11).
4. Where Drive's credential lives. This is the owner's decision (risk 1).

**Recommendation: build it**, with the changes under "What the design has to change", and keep runc as the way back.

## Result

| # | Gate | Measured on .3 | Pass | Where |
| --- | --- | --- | --- | --- |
| 1 | Host RSS ≤ 0.9 GiB per runner 30 min after a build | 0.72 GiB after the design's proactive reclaim; 1.10 GiB without it | pass, only with the reclaim | bgj_371aaf499885 |
| 2 | `npm ci`, vitest, `go test` ≤ 1.15× runc; fsync p99 ≤ 1.5× | `npm ci` 0.85×, a shard of the web suite 0.78×, Go compile 0.58×, a slice of the Go tests 0.99×; fsync p99 0.99× | pass | bgj_b91eb1bdbe21, bgj_371aaf499885, bgj_088d529d93ec, bgj_6acc78db84b6, bgj_71a1b09dc6b0, bgj_8f43d9667ca4 |
| 3 | 32 reflink checkouts ≤ 4m30s | 5m34s, 5m17s and 8m29s, all in storage storms; runc 4m58s, 3m54s and 8m58s | **fail** | bgj_8f43d9667ca4, bgj_b0734f08a229, bgj_278f11e428b9 |
| 4 | Wake ≤ today's + 2 s | median 13.4 s from the storage daemon's start, 7.9 s from Pod create; runc 20.5 s in the same minutes | pass | bgj_143deaddec82, bgj_5457cd0b9570 |
| 5 | No nbd/rbd device, RBD mapping or tenant XFS mount on the host while the guest runs | none of the three for the guest's volume; the nbd devices and XFS mounts on .3 were the runc runners' | pass | bgj_c0e20b142b80, bgj_8f43d9667ca4 |
| 6 | Every Ceph mon and OSD refused from the guest; no key or config in it | 38 of 38 refused; no key, config or variable | pass | bgj_edb88d45c155, bgj_9493b61a4d10, bgj_8f43d9667ca4 |
| 7 | Pod terminal ≤ 10 s after `kill -9` of the daemon; clean XFS replay on the next boot | terminal after 3.24 s, and after 6.10 s on a busier node; clean replay, three times | pass | bgj_bae89daa9e69, bgj_37dbdcd6b54d, bgj_694d9591d886 |
| 8 | Codex's bwrap sandbox runs in the guest | runs, with a system bwrap and with Codex's bundled one | pass | bgj_edb88d45c155, bgj_8f43d9667ca4 |

### The evaluation's questions, answered

§8 of the evaluation lists risks to settle cheaply, and makes two claims worth checking. The numbers are the findings
below.

| Question | Answer | See |
| --- | --- | --- |
| Do flushes reach Ceph? | Not out of the box: the guest never sends one. With a small guest-kernel patch they do, and an fsync costs what it costs runc | 14 |
| Does discard reach Ceph? | Yes, both online and by fstrim. It leaves emptied objects behind | 9 |
| Does reclaim give the file cache back? | Yes, in 0.1 s. The balloon alone does not | gate 1 |
| Does passt work with Cloud Hypervisor? | Yes: 2.0 Gbit/s into the guest and 0.55 out, on a busy node. A Pod's stop needs the right order | 5, 12 |
| Are the default seccomp profiles enough? | For Cloud Hypervisor, yes. passt needs the Localhost profiles the Windows sandbox already put on the node | 5 |
| Can Drive run in the guest? | FUSE works there once root mounts it. Who holds the credential is still open | 7 |
| What does an idle VM burn? | 0.45% of one CPU alone, and 0.69% each when eight are idle at once. An idle runc runner: 0.1% | Idle |
| Does erofs with DAX work? | Yes, if the image is built for it. All VMs on the node then share one copy of the root | 3 |
| Is owning a guest kernel a burden? | Yes. Its configuration alone cost the spike two wrong results that looked like the design's own slowness | 15, 16 |
| How many Ceph monitors are there? | Three, one of them on .3 itself (192.168.1.11) | gate 6 |
| Does a terminal Pod prove the daemon is gone too? | No. The daemon is outside the Pod and runs on until something stops it | 17 |

## What ran

### The guest

- **Kernel:** Linux 6.12.122 (LTS), built by `build-kernel.sh`.
  - The tarball is checked against kernel.org's signed `sha256sums.asc`, by the autosigner's pinned fingerprint.
  - The resolved config is pinned in `guest-6.12.config`, derived from `x86_64_defconfig` + `kvm_guest.config` +
    `guest-kernel.fragment`.
  - It has user namespaces, Landlock, seccomp, cgroup v2 with the memory controller, virtio-blk/net/console/balloon
    (free page reporting)/vsock/pmem, FS DAX, XFS, erofs and FUSE.
  - No modules.
  - It was rebuilt during the timed window, at 02:00Z and 02:27Z on 2026-12-16, after the first timings showed what it
    lacked: x2APIC support, without which the VM had one CPU (finding 15), and options .3's own kernel has, such as
    writeback throttling (finding 16). Every timing in this report is from the last build, sha256 `7c35f3e864a9…`.
    The functional checks of 2026-12-15 ran on the first, and were repeated on the last.
  - One patch of the spike's own, `guest/virtio-blk-ignore-wce.patch`, off unless the command line asks for it
    (finding 14).
- **Root:** today's runner image (`orbit-cloud-runner:0.2.2-beta.22`,
  `sha256:e8cfc001999dec7e2db46e7a9ec698a576faf75ba7f9274ca7cc4b9a42e3c10b`), flattened by `build-rootfs.sh` into a
  read-only erofs image.
  - The spike adds xfsprogs, fio, bubblewrap, socat, iproute2, fuse3 and util-linux-extra.
  - The image is 4,383,047,680 bytes, sha256 `a572fa085933828c1f5d7ff3bcaaf8d334b1fab982590a35b4b417a41539cf13`.
- **Init:** `guest/orbit-spike-init`, a POSIX sh script under tini as PID 1. In order, it:
  1. mounts proc, sys, devtmpfs, cgroup2 and /run;
  2. formats the volume with `mkfs.xfs -m reflink=1`, only when the kernel command line carries `orbit.format=1`;
  3. mounts the volume at `/home/orbit` with runner-data-xfs's options (`noatime,discard`);
  4. runs `orbit container init-volume`;
  5. bind-mounts `/tmp` from `/home/orbit/.orbit-tmp`;
  6. starts `orbit container run` as uid 10001, with no capabilities and the runner image's environment.

  The runner has a fake identity whose server (`https://spike.orbit.invalid`) never resolves, so it starts, logs
  `online`, and retries.
- **Control channel:** a vsock agent runs scripts as root in the guest (`guest/orbit-spike-agent`, `pod/guest-exec`).
  The host reaches it only through the VMM's hybrid vsock socket inside the Pod: `kubectl exec` into the `vmm` container.

### The Pod

The Pod is `k8s/clh-pod.yaml`, in the Android sandbox's security shape (`managed-sandbox-pods.ts`):
- runAsNonRoot, uid/gid 10001 and fsGroup 10001;
- the kvm group (105) as a supplemental group, and one `devices.kubevirt.io/kvm` slot;
- every capability dropped, no privilege escalation, and a read-only root filesystem;
- no service account token and no service links.

It has two containers:
- **`vmm`:** `pod/launcher.sh` starts Cloud Hypervisor **v54.1** (static binary, sha256
  `f9ffb9646783233d1f0fb09e77db1fca66499d1041e63bc011b90683c0d49933`) under **RuntimeDefault seccomp**. The VM has:
  - 2 vCPUs and `shared=on` memory: 4 GiB for the functional checks, 4.5 GiB for the timed window (finding 13);
  - the erofs root on virtio-pmem with DAX;
  - the volume as vhost-user-blk;
  - passt networking over vhost-user;
  - a balloon with `free_page_reporting=on` and `deflate_on_oom=on`;
  - vsock.

  If the storage daemon disconnects, the launcher kills Cloud Hypervisor and exits 75.
- **`net`:** passt `0.0~git20250503.587980c-2+deb13u1` (`--vhost-user --one-off`), under the Localhost seccomp and
  AppArmor profiles `orbit-win-passt` that the Windows sandbox already installs on the node.
  - passt isolates itself with namespaces and pivot_root, which RuntimeDefault refuses.
  - The VMM keeps RuntimeDefault.

The Pod's image is `orbit-microvm-spike:8a647333c448` (`build-pod-image.sh`). It holds Debian trixie-slim, passt,
Cloud Hypervisor, the kernel and the erofs root, and was imported into .3's containerd (`imagePullPolicy: Never`).

The namespace `orbit-microvm-spike` has a copy of `orbit-cloud`'s `runner-egress` NetworkPolicy with an identical
spec, so the Pod's traffic, including everything the guest sends through passt, is under the policy live runners have.

### The storage daemon

`host/qsd-start.sh` runs one `qemu-storage-daemon` (QEMU 7.2.22, Debian 12; librbd 20.2.5) per runner as a transient
systemd unit. It is the only process that talks to Ceph. The unit:
- runs as `DynamicUser`, with `NoNewPrivileges`, no capabilities and `SystemCallFilter=@system-service`;
- has `ProtectSystem=strict` and private /tmp and devices, and the Kubernetes, k3s and Ceph directories are
  inaccessible to it;
- has `MemoryMax=1G` and `TasksMax=512`;
- has `IPAddressDeny=any` with `IPAddressAllow` only for the three Ceph addresses (192.168.1.12, 192.168.1.11,
  10.66.0.4);
- gets its key as a systemd credential (`LoadCredential`).

The key is `client.orbit-microvm-spike` (`host/ceph-setup.sh`), so it reaches only the spike's RBD namespace. Its
caps:
- mon: `profile rbd`;
- osd and mgr: `profile rbd pool=kubernetes namespace=microvm-spike`.

The daemon exports the image as vhost-user-blk with 2 queues on an iothread (`discard=unmap`). The socket directory
is mode 0710, group 10001. It reaches the Pod read-only by hostPath, standing in for the design's `blk.orbit.dev` CSI
driver.

### The runc baseline

`k8s/runc-pod.yaml` is a live runner Pod's spec, with the same image digest, limits of 2 CPU / 4 GiB, the same
security context and a fresh 100 GiB `runner-data-xfs` PVC. It runs the same runner process with the same fake
identity. Both Pods run on the same node, and each timed build ran in both at the same moment.

Both Pods request CPU `10m`. .3's CPU requests already stood at 7.8 of 8 CPUs, so a Pod requesting real CPU could
not be scheduled. Their limits (2 CPUs) are the live runners'.

## Functional checks on .3, 2026-12-15

These ran on 2026-12-15 between 04:15 and 04:50Z. That was after the Windows sandbox's W9 window and before the
timed window. Each ran in one Cloud Hypervisor Pod holding one KVM slot.

The checks of gates 5, 6 and 8, Antigravity's and Drive's ran again on the final guest kernel at 05:31–05:33Z on
2026-12-16 (bgj_8f43d9667ca4), with the same results. .3 then had 19 XFS mounts, all on live runners' nbd devices or on that
of the spike's own runc runner.

### Gate 5: the host never sees tenant storage

`probes/host-exposure.sh` ran on .3 at 04:16:21Z, with the guest up and its runner online:
- **`lsblk`:** only the host's NVMe and the nbd devices of real runners. The script traced each nbd device to its
  `kubernetes/csi-vol-…` image. Two had no process left (stale devices of ceph-csi). None was the spike's image.
- **`rbd showmapped`:** empty. .3 has no krbd mapping at all.
- **rbd-nbd mappings of the `microvm-spike` namespace:** none.
- **`/proc/mounts`:** 18 XFS mounts, every one an nbd device of a real runner. None was of a spike image or from
  the daemon's socket directory.
- **The only spike mount:** the daemon's systemd credential, a read-only ramfs that holds the key on the host side.
- **The daemon unit:** MemoryCurrent 28.8 MB of a 1 GiB MemoryMax; IPAddressAllow the three Ceph addresses and
  IPAddressDeny any; DynamicUser; NoNewPrivileges.

### Gate 6: the guest cannot reach Ceph

`probes/ceph-refusal.sh` ran in the guest as root. It tried a TCP connection to each of the 38 Ceph endpoints: the
three mons on 3300 and 6789, and the OSD ports 6800–6831 on 192.168.1.12. Results:
- **Connections:** all 38 refused, none connected.
- **Ceph material:** there is no `/etc/ceph`. A search of the root and the volume found no `*.keyring`, `ceph.conf`
  or `ceph.client.*` file and no `orbit-microvm-spike` path. The environment has no Ceph variable, and the kernel
  command line carries nothing of Ceph.
- **What refuses them:** the copied `runner-egress` NetworkPolicy, which allows no private address except RGW on
  7480 and 10.66.0.4:443. The mons listen on those addresses, since the host daemon reaches them. The same probe in
  the runc baseline also refused 38 of 38 (bgj_20f6562192cc).

### Gate 7: killing the storage daemon

`probes/kill-prep.sh` wrote a 64 MiB file with fsync, then left a writer creating, rewriting and deleting small files.
`probes/kill-qsd.sh` on .3 then sent SIGKILL to the daemon's unit and polled the Pod's phase (bgj_bae89daa9e69):
- **0.11 s after the kill:** Cloud Hypervisor logged the backend's disconnect.
- **0.23 s:** the launcher had killed Cloud Hypervisor and exited 75; passt (`--one-off`) exited 0.
- **3.24 s:** the Pod's phase was Failed, with Ready=False (PodFailed) at 04:32:02Z.

The next boot ran without the runner (`orbit.runner=0`):
- the kernel logged `Starting recovery` and `Ending recovery` for the volume;
- the fsynced file's sha256 matched;
- `xfs_repair -n` on the unmounted volume exited 0.

The first run (bgj_37dbdcd6b54d) gave the same replay result. Its VMM exited 0.40 s after the kill. Its terminal time
is not counted: its `kubectl get -w` printed no update in the 60 s after the kill, so the re-run polls the phase.

**On the final guest kernel**, at 05:55Z on 2026-12-16 with .3 at a load of about 40 (bgj_694d9591d886):
- the VM was gone 0.2 s after the kill, and the Pod's phase was Failed at the next look, after 6.10 s;
- the next boot replayed the log, and the fsynced file's sha256 matched;
- `xfs_repair -n` found no fault in the free space and the inode maps. It was ended there: the volume held 775,000 files of
  the checkouts test, and at the storm's pace reading them would have taken hours.

These boots were slow to mount, which is a finding of its own (below): recovery began 16–23 s after the mount started, and
the replay took 12.8 s, 5.1 s and 2.2 s in the three runs. A clean mount of the same volume took 4.0 s.

### Gate 8 and Antigravity: sandboxes in the guest

Details are under finding 6. `codex sandbox` with the `:workspace` and `:read-only` profiles exits 0 as uid 10001.
It does so with a system bwrap (bubblewrap 0.12.0, added to the spike's root) and with Codex's bundled bubblewrap
(the system bwrap hidden). Inside the sandbox:
- the uid map is `10001 0 1`, in new user, mount and network namespaces;
- the workspace is writable, a write outside it is refused, and the network is refused.

### Drive's FUSE client in the guest

`probes/drive-fuse.sh` (bgj_9493b61a4d10) used go-fuse's loopback, built from the module Drive's client uses. Root
mounted it with `allow_other`, as the design's root guest helper would. Results:
- uid 10001 wrote and read through it, and 64 MiB through FUSE matched the backing file;
- mkdir, rename and remove worked;
- `/dev/fuse` is refused to uid 10001, so the runner cannot mount a FUSE file system itself.

The spike used no real credential. What the real client would need:
- **Credential:** the runner's own mount credential, Secret `mrf-<runnerId>`, scoped to that runner's Drive.
- **Network:** the door on the API, and RGW for presigned transfers. `runner-egress` already allows RGW on 7480 and
  10.66.0.4:443.

The open question is where that credential lives:
- **Today:** the host-side CSI plugin (`drive.orbit.dev`, `src/drive-mount/csi/driver.go`) reads the Secret and runs
  the daemon on the host. The runner Pod never holds the credential.
- **Client in the guest:** the credential moves into the VM, readable by guest root. Its scope stays that one runner's
  Drive.
- **Keeping it on the host:** run the host daemon and export its mount to the guest over virtio-fs. The spike did not
  try that.

### Discard reaching RBD

`probes/discard.sh` ran on HPC, the Ceph admin host. In the guest it wrote 2 GiB with fsync, deleted it, and then
ran fstrim. The volume is mounted with `discard`, as runner-data-xfs mounts it. Two measures were read at each step:
- `rbd du`: whole 4 MiB objects, from the object map;
- `rbd du --exact`: the objects' contents.

| Step | Run 1 (bgj_f61d375412c2): objects | Run 2 (bgj_4d9a48f6520e): objects / exact |
| --- | --- | --- |
| Before | 212 MiB | 704 MiB / 370 MiB |
| 2 GiB written | 2.2 GiB | 2.2 GiB / 2.2 GiB |
| Deleted and synced, 5 s later | 2.2 GiB | |
| Deleted and synced, 15, 30, 45 and 60 s later | | 704 MiB each time / 370 MiB at 60 s |
| After fstrim | 704 MiB | 704 MiB / 370 MiB |

- **Online discard reaches RBD.** By 15 s after the sync, run 2 was back to its starting usage on both measures.
  Run 1 had not moved 5 s after the sync.
- **fstrim reaches RBD too.** It freed run 1's file; in run 2, online discard had already freed everything.
- **Discards leave whole objects behind.**
  - The guest's disk takes discards of at most 16 MiB, at 512 B granularity (`lsblk -D`: DISC-GRAN 512B, DISC-MAX
    16M). So the guest kernel cuts a large discard into 16 MiB pieces, counted from the start of the extent.
  - The file's extent began 1.64 MiB into a 4 MiB object (sector 44320), so every piece boundary fell inside an
    object. librbd zeroes or truncates such an object but does not delete it.
  - Run 1 left about 123 of them, +492 MiB by object count. Run 2's count came back to exactly its starting
    704 MiB, so its boundary objects were most likely ones run 1 had already left.
- **Today's runc runners don't do this.** Their nbd devices take a discard of up to 2 TiB in one piece
  (`discard_max_bytes` of nbd0 on .3), so only the objects at the two ends of a freed extent stay.

## Timed runs on .3, 2026-12-16

Every phase ran in the window, one at a time. .3 is a production node and its storage is shared, so how the runs were
set against each other matters:

- **Pairs.** Each timed build ran in both runners at the same moment (`window.sh pair`).
  - All four Ceph OSDs are on HPC, which ran other sessions' test suites throughout, and .3 itself ran live runners'
    builds. One runner's runs a few minutes apart differed up to fivefold.
  - The two runs of a pair see the same storage and the same neighbours. So the ratio is taken pair by pair, and a gate
    is judged on the median of those.
- **The disks.** Both runners' volumes are in the live runners' Ceph pool (`kubernetes`, two copies), and 60 of the 64
  copies of its placement groups are on two hard disks. So storage is slow at the best of times: an fsync took 19–200 ms
  in the median. From 03:51Z at the latest, Ceph was also deep-scrubbing one or two of the pool's 32 placement groups.
- **How busy it was.** In ten-minute means, .3's load ran from 7 to 65, and some task on it was waiting for storage 26–94% of
  the time (the Windows session's sampler). HPC, where the OSDs run, was also short of memory at times, worst at
  06:50–07:20Z.
- **Sizes.** Both runners have 2 CPUs. The VM has 4.5 GiB of memory and the runc Pod a limit of 4 GiB, because a 4 GiB
  guest cannot build runner-go's tests (finding 13).
- **From a sleep.** Both runners are woken before each series. The first pair finds nothing cached in either runner, and
  the later ones are warm.
- **CPU time** stands beside the wall time. It comes from .3's cgroup counters: the Pod plus its storage process (the
  daemon or rbd-nbd), without the host kernel's own threads, which do part of runc's writeback.

### Gate 4: wake

`window.sh wake 5` (z-wake in bgj_143deaddec82) ran from 05:33 to 05:39Z. It woke each runner five times, alternating. Each
wake started from a sleep: the Pod deleted, and the volume no longer served (the daemon stopped; for runc, the RBD image
unmapped). The end is the runner's first `online` log line.

| Wake | runc: from Pod create | VM: from Pod create | VM: from the storage daemon's start |
| --- | --- | --- | --- |
| 1 | 21.92 s | 14.45 s | 19.68 s |
| 2 | 12.03 s | 7.92 s | 13.43 s |
| 3 | 20.49 s | 12.41 s | 23.25 s |
| 4 | 25.41 s | 7.57 s | 12.85 s |
| 5 | 18.37 s | 6.83 s | 10.27 s |
| **Median** | **20.49 s** | **7.92 s** | **13.43 s** |

- **What each start includes.** For runc, Pod create includes the CSI driver mapping and mounting the volume. The spike
  started the VM's daemon before creating the Pod, so the figure from Pod create leaves that out. The figure from the
  daemon's start includes it, and also the spike's own checks before the create (several `kubectl` calls) that a CSI
  driver would not make.
- **It passes either way:** the larger of the VM's two medians, 13.43 s, is under runc's 20.49 s in the same minutes.
- **The node was very busy**, as in gate 3: load 42–69, and some task was waiting for storage 72–96% of the time (the
  Windows session's sampler on .3).
- **Sixteen pairs in all.** Every other phase also began by waking both runners, runc first. With those wakes the medians are
  19.4 s for runc, and 9.0 s and 13.7 s for the VM (`probes/wake-pairs.py`, bgj_5457cd0b9570).
- **When runc wakes quickly, the margin is thin.** In the five pairs in which runc took 8.9–12.0 s, its median was 11.1 s. The
  VM's was 13.9 s from its daemon's start, which is 2.9 s more and over the limit. Part of that is the spike's own checks
  before the Pod's create. The daemon itself needs 2.4 s until its socket is ready (median of ten starts,
  `probes/qsd-start-time.sh`, same job). Added to the VM's 8.7 s from Pod create, that gives 11.1 s, the same as runc.
- **On a less busy node the answer was the same.** At 00:00–00:04Z, with load 21–29 and the spike's first guest kernel, the
  medians were 8.54 s from the daemon's start and 8.87 s for runc (bgj_939bc36fe010). The runc Pod's fastest wake was
  3.29 s, at 06:02Z the day before (bgj_b863134509db). The VM has no such quiet measurement.

### Idle: memory and CPU

`window.sh idle` (z-idle in bgj_143deaddec82): both runners had just woken and had been idle for ten minutes. Memory was
read at 05:49:34Z, and CPU over the next 300 s.

| | VM runner | runc runner |
| --- | --- | --- |
| The Pod's cgroup | 509 MiB: VMM and guest 492, passt 17 | 33 MiB |
| Its storage process | 23 MiB (the daemon's unit) | 27 MiB (rbd-nbd's RSS) |
| **On the host** | **532 MiB** | **60 MiB** |
| Sum of the processes' RSS | 530 MiB: VMM 469, daemon 45, passt 16 | 46 MiB |
| CPU, as a share of one CPU | 0.45% (Pod 0.43, daemon 0.02) | 0.08% (Pod 0.07, rbd-nbd 0.01) |

- The cgroups say what the host holds. The RSS sum counts a guest page again in every process that maps it.
- Of the VM's 509 MiB, 458 MiB is guest memory.
- With the spike's first guest kernel, at 00:14Z, the VM held 605 MiB and used the same 0.45% of a CPU (bgj_9566068a562a).
- This runner is quieter than a live one: its server never answers, so it runs no sessions. Two live runc runners that
  were awake with nothing running held 134 and 340 MiB in their Pods at 00:04Z, plus 39–48 MiB in rbd-nbd.

**Eight idle VMs at once** (`window.sh idle8`, z-idle8 in bgj_088d529d93ec): eight VMs in one Pod, each with a runner, volume,
daemon and passt of its own. They had been up for five minutes when their CPU was measured, at 06:05–06:10Z.

| | Eight VMs | Each | The runc runner, in the same minutes |
| --- | --- | --- | --- |
| CPU, as a share of one CPU | 5.55% (Pod 5.39, daemons 0.16) | **0.69%** | 0.12% |
| Memory on the host | 4,694 MiB (Pod 4,481, daemons 213) | 587 MiB | 49 MiB |

### Gate 2: builds

**`npm ci`** (z-npmci in bgj_b91eb1bdbe21, 02:29–02:42Z): from a warm npm cache, with `node_modules` removed first.

| Pair | runc | VM | VM / runc | CPU time, VM / runc |
| --- | --- | --- | --- | --- |
| 1, nothing cached | 286.6 s | 281.1 s | 0.98 | 1.54 |
| 2 | 60.1 s | 46.7 s | 0.78 | 1.39 |
| 3 | 93.9 s | 38.1 s | 0.41 | 1.15 |
| 4 | 61.9 s | 56.7 s | 0.92 | 1.37 |
| **Median** | | | **0.85** | **1.38** |

- Removing `node_modules` first, down to stable storage, took 0.98 times as long in the VM (median of the same four
  pairs).
- **The VM pays in CPU what it does not pay in time.** The same install cost .3 about 38% more CPU in the VM. The wall
  time hides it because the install mostly waits for storage. On a faster Ceph, more of it would show.
- **On quieter storage the VM may miss the limit.** runc's fastest install of the night took 31.8 s, alone on a calmer node
  at 00:29Z. The VM's fastest took 38.1 s, at 02:39Z, beside a runc run of 93.9 s. That is 1.20 times, but the two are
  not a pair.

**Web suite**: a fixed twelfth of it (`npm test -- --shard=1/12`: 69 files, 1,096 tests). All 819 files are too many:
in 20 minutes, the runc Pod finished 252 of them.

| Pair | runc | VM | VM / runc | CPU time, VM / runc |
| --- | --- | --- | --- | --- |
| 1, nothing cached | 904.8 s | 508.4 s | 0.56 | 1.14 |
| 2, not counted | 477.5 s | 159.5 s | (0.33) | (0.80) |
| 3, not counted | 65 of 69 files in 896.4 s | 336.1 s | | |
| 4, nothing cached, not counted | 66 of 69 files in 567.1 s | 67 of 69 files in 482.1 s | | |
| 5 | 517.0 s | 515.9 s | 1.00 | 1.16 |
| **Median of the two that count** | | | **0.78** | **1.15** |

- Pairs 1–3 are z-vitest in bgj_b91eb1bdbe21, and pairs 4 and 5 are z-vitest2 in bgj_088d529d93ec.
- Pair 2 did not run side by side: runc's run began 90 s late, and another session's clean-up of .3's disk
  (03:01:16–03:07Z) fell on most of it.
- In pairs 3 and 4 some files never ran. Storage was so slow that their test workers did not start within vitest's 60 s.
  It happened to both runners.
- Every other run passed all 1,096 tests.
- In pair 5 the node had no CPU to spare, and each runner waited about two minutes for one. The VM used 16% more CPU time,
  and runc read 64 MiB from Ceph against the VM's 3 MiB. They finished one second apart.

**Go**: every test binary of `src/runner-go` built from an empty build cache (`go test -count=1 -run '^$' ./...`).

| Pair | runc | VM | VM / runc | CPU time, VM / runc |
| --- | --- | --- | --- | --- |
| 1, nothing cached | 333.2 s | 310.1 s | 0.93 | 1.11 |
| 2 | 590.7 s | 222.9 s | 0.38 | 1.06 |
| 3 | 604.0 s | 255.6 s | 0.42 | 1.22 |
| 4, nothing cached | 464.3 s | 346.0 s | 0.75 | 1.06 |
| **Median** | | | **0.58** | **1.09** |

- Pairs 1–3 are z-gocompile in bgj_b91eb1bdbe21, and pair 4 is z-gocompile2 in bgj_371aaf499885.
- In pair 2 a storage storm on Ceph began as the VM finished, so it slowed only runc's run. From pair 4 on, each pair
  first waited up to five minutes for a calm moment.

**Go, the tests themselves**: the small packages' tests, and a fixed slice of the main package's. That is about 230 of
runner-go's 5,300 tests: those of merges, integrations, worktrees, clones, checkouts and landings, which run git and write to
the disk much as a session does (`goslice` in `bench.sh`).

| Pair | runc | VM | VM / runc | CPU time, VM / runc |
| --- | --- | --- | --- | --- |
| 1, nothing cached | 450.1 s | 411.0 s | 0.91 | 1.52 |
| 2, not counted | ended at 871.9 s | 188.2 s | | |
| 3, not counted | ended at 99.1 s | failed at 52.7 s | | |
| 4, nothing cached | 385.3 s | 381.8 s | 0.99 | 1.59 |
| 5 | 126.9 s | 131.4 s | 1.04 | 1.43 |
| **Median of the three that count** | | | **0.99** | **1.52** |

- Pairs 1–3 are z-goslice in bgj_6acc78db84b6, and pairs 4 and 5 are z-goslice2 in bgj_71a1b09dc6b0.
- In pair 2, runc's run was cut off by mistake after 14.5 minutes. The VM's had passed in 3.1, before storage got worse.
- Pair 3 fell in the worst of a storm, when one flush took the VM 2.4 s. A test of the mount daemon
  (`TestMountWriteBehindWindowGrown`) lost its connection after 11 s. It passed in the VM in every other pair. runc's run was
  ended, because the pair could no longer count.
- These tests start many short processes, and they cost the VM the most CPU of all: half as much again as runc.

**Why the VM is faster here.** It is not that a VM runs code faster: its CPU time is higher in every fair pair. The
difference is the file cache, and how slow Ceph was whenever a file had to be read again.
- **The host takes a runc runner's cache back**, even with memory to spare (`probes/reclaim-watch.sh`,
  bgj_bcd504c04f5a). In 30 s of the fourth Go compile, .3's background reclaim took 1.1 GiB of file cache, 355 MiB of
  it from the runc runner, with at least 8.6 GiB free and 23.5 GiB available.
  - The likely reason is fragmentation. .3 had been up for 71 days and had no free block of 2 MiB or more. In those 12
    minutes it failed to allocate a huge page 36,109 times and never succeeded.
  - Today's live runners lose their cache in the same way.
- **A VM's cache is guest memory**, which the host cannot take. The time it saves here is paid for in memory, which is
  what gate 1 measures.
- **The Go compile also has a limit of its own.** It filled runc's 4 GiB, which pushed out runc's cache, while the
  guest had 4.5 GiB (finding 13). In pair 2, runc read 754 MiB from Ceph and the VM 147 MiB.
- **With no storage in the way, the VM is the slower one.** `probes/page-size.sh` built Go's standard library in memory, four
  times in each, in turn (bgj_c10427d83d05, 07:02–07:10Z).

  | | runc | VM | VM / runc |
  | --- | --- | --- | --- |
  | Quickest of four | 39.0 s | 42.8 s | **1.10** |
  | Median of four | 50.7 s | 56.9 s | 1.12 |
  | Least CPU time | 72.2 s | 80.5 s | 1.11 |

  So on a quiet cluster, expect a build that mostly computes to be about a tenth slower in the VM. That is inside the gate's
  limit of 1.15.

**fsync** (z-fsync in bgj_371aaf499885, 04:41–05:04Z): for 60 s, 4 KiB writes at random places in a 256 MiB file, each
followed by an fsync whose time is taken. The fourth column is the share of the run in which some task on .3 was waiting
for storage.

| Pair | fsyncs, runc / VM | p50, runc / VM | Waiting | p99, runc / VM | p99, VM / runc |
| --- | --- | --- | --- | --- | --- |
| 1 | 230 / 224 | 102 / 100 ms | 48% | 1,423 / 1,907 ms | 1.34 |
| 2 | 784 / 1,001 | 36 / 19 ms | 28% | 500 / 462 ms | 0.92 |
| 3 | 243 / 256 | 109 / 92 ms | 63% | 1,071 / 1,197 ms | 1.12 |
| 4 | 245 / 264 | 189 / 162 ms | 69% | 1,172 / 1,172 ms | 1.00 |
| 5 | 158 / 244 | 204 / 113 ms | 91% | 3,195 / 3,303 ms | 1.03 |
| **Median** | | | | | **1.03** |
| **All five together** | 1,660 / 1,989 | 85 / 54 ms | | 1,395 / 1,379 ms | **0.99** |

The last row pools every fsync of a runner's five runs (`probes/fsync-pool.sh`, bgj_8f43d9667ca4).

- **Both really flush.** Each fsync sent about two flushes to the disk in either runner. The guest does so only because
  of the spike's kernel patch (finding 14).
- **These are Ceph's times, not the runner's.** An fsync waits for the OSDs on HPC, and the five runs differ sevenfold
  in p99 in both runners alike. With so few fsyncs a run, its p99 is its second- or third-slowest fsync.
- The slowest single fsync was the VM's, 10.6 s in pair 5. runc's slowest was 3.3 s, in the same pair.
- The VM used more CPU for it, 1.5–3.0 s a minute against runc's 0.5–1.1 s.

### Gate 3: 32 reflink checkouts

`window.sh pair checkouts` makes 32 session checkouts with the runner's own code (`setupWorktree`), as the 3m44s baseline
did. It ran three times, and Ceph was overloaded each time.

| Run | runc | VM | VM / runc |
| --- | --- | --- | --- |
| 1, not at the same minutes (05:18–05:28Z) | 298.4 s (4m58s) | **333.5 s (5m34s)** | |
| 2, not at the same minutes (07:28–07:40Z) | 234.1 s (3m54s) | **317.1 s (5m17s)** | |
| 3, side by side (07:53–08:03Z) | 538.0 s (8m58s) | **508.9 s (8m29s)** | 0.95 |

The figures are in bgj_8f43d9667ca4, bgj_b0734f08a229 and bgj_278f11e428b9.

- **The VM missed the 4m30s limit in all three runs**, and runc in two. runc's 3m54s came in the calmest minutes of them
  all, when the VM had already finished.
- **Only run 3 compares the two.** In runs 1 and 2 each runner first cloned the workspace, which took the VM 7 and 9
  minutes and runc 11 and 18, so their timed parts ran minutes apart. For run 3 the workspace was made beforehand, and both started at
  07:53:44Z. Some task on .3 was then waiting for storage 97% of the time.
- **Would it pass on a quiet cluster?** Probably. Side by side the VM was no slower than runc, and runc took 3m44s on the day
  of the baseline. The spike could not show it. Two more runs, of the VM alone, were slower still and were ended: one
  after 14 checkouts in 4.6 minutes, while a live runner's own git work filled Ceph's queue, and one at 08:30Z, still in its
  first checkout after 2.5 minutes.
- runc's clones took longer because it read the repository twice. In run 1 it read about 7.4 GiB from the disk and the VM 3 GiB.
  That is the lost file cache again (see "Why the VM is faster here").

### Gate 1: host memory

**After a build** (z-after2 in bgj_371aaf499885). The fourth Go compile ended at 04:07Z, and both runners were then left
alone for 30 minutes, sampled every minute. Then the guest was told to drop its file cache (`memory.reclaim` on its root
cgroup), as the design's guest agent would do for an idle runner.

| | VM runner, on the host | runc runner, on the host |
| --- | --- | --- |
| Highest while building | 5,005 MiB | 4,140 MiB |
| 1 min after | 1,322 MiB | 279 MiB |
| 10 min after | 1,247 MiB | 148 MiB |
| **30 min after** | **1,124 MiB (1.10 GiB)** | 85 MiB |
| 20 s after the reclaim | 748 MiB | 83 MiB |
| **5 min after the reclaim** | **741 MiB (0.72 GiB)** | 82 MiB |

- Each figure is what the host holds: the Pod's cgroup (VMM, guest and passt) plus the storage daemon's unit. For runc it
  is the Pod's cgroup plus rbd-nbd's RSS. Adding up the processes' RSS instead counts shared guest pages several times
  over. It gives 1,614 MiB at 30 minutes and 898 MiB (0.88 GiB) after the reclaim, so the verdict is the same.
- **The balloon alone is not enough.** Within a minute of the build's end, free page reporting had brought the VM from
  4.9 GiB down to 1.3 GiB. Then the figure hardly moved: a guest keeps its file cache for as long as it has memory.
- **The reclaim is cheap.** It took 0.1 s and gave 376 MiB back. What it costs is a cold cache for the next build.
- **What stays.** Of the last 741 MiB, 546 MiB is guest memory, although the guest counted only about 260 MiB in use. The
  balloon reports free memory in 2 MiB blocks only, so smaller free pieces stay with the host.
- The highest figure during `npm ci` was 3,607 MiB for the VM and 2,880 MiB for runc. During the web suite's shard it was
  2,466 and 1,495 MiB (bgj_b91eb1bdbe21).

## How many awake runners .3 could hold

**About 19**, with two of them building at once, no sandbox running, and idle runners giving their file cache back. Memory
sets the number. The evaluation had estimated 20–24.

| What sandboxes hold | Runners building at once | Awake runners | If idle runners kept their cache |
| --- | --- | --- | --- |
| nothing | 2 | **18–19** | 13–14 |
| nothing | 4 | 8–9 | 7–8 |
| 6 GiB | 2 | 11–12 | 8–9 |
| nothing, and ZFS's cache on .3 held to 4 GiB | 2 | 33–34 | 23–24 |

These are whole runners, at the lower and the higher of two readings of .3's memory that night. One GiB more or less
moves them by about one.

**How it is worked out.** Awake = building + (available − 6 − sandboxes − 5.0 × building) ÷ idle, in GiB:
- **Available: 29.8 and 30.8 GiB** on .3, if no runner, sandbox or spike Pod were up (`probes/node-memory.sh` at 05:42Z and
  08:34Z, bgj_b6512ccbffd5, bgj_92755a4286c1). The node has 62.5 GiB and no swap. GitLab, Ceph's monitor, the database
  standby, k3s and the kernel hold part of the rest, and ZFS's read cache holds 16 GiB.
- **6 GiB stays free.** Below that line the spike's own watcher gave its memory back.
- **A VM that builds: 5.0 GiB.** The highest figure in the Go compile was 4.9 GiB, with a 4.5 GiB guest.
- **An idle VM: 0.83 GiB.** That is the 0.72 GiB measured after the reclaim, plus 0.1 GiB for what a live runner's own
  processes hold. The spike's runner has no server to talk to, so it runs almost nothing. Without the reclaim, 1.2 GiB.

**What would raise it:**
- **ZFS's cache.** It sits at its configured maximum of 16 GiB (`zfs_arc_max`), for the five-disk pool .3 also serves. A limit
  of 4 GiB would make room for about 14 more idle VMs, at the price of slower reads from that pool.
- **More RAM.** Every GiB is one more idle VM.

**What else limits it:**
- **CPU requests already stop runc short of 32.** The platform budgets 32 awake runners (250m of CPU and 1 GiB each, against
  8 CPUs and 32 GiB). But .3's other Pods request 2.3 CPUs, so its scheduler fits 22 such runners when no sandbox runs.
  During the window the sandboxes requested up to 4 CPUs more, which left room for 6.
- **The CPUs themselves.** Two building runners take 4 of .3's 8 hardware threads, and everything else on the node used 1–8
  during the runs. More than two or three builds at once would slow each other down in either design.
- **KVM slots.** Every awake runner holds one, and .3 offers 2 (risk 9).

**What it assumes:**
- Something limits how many runners build at once. If all of them did, .3 would hold 4 or 5 VMs, or 5 or 6 runc Pods at
  their 4 GiB limit. The designs differ in what an idle runner costs, not in what a busy one does: a live runc runner with
  nothing running held 0.17–0.38 GiB.
- Idle runners stay idle after the reclaim. One that reads a large repository takes the memory again.
- All are 4 GiB runners. An 8 GiB one that builds counts about twice.

## What the design has to change

The shape holds. These are the changes the spike showed it needs, the ones that can lose data or a tenant's isolation
first. The numbers in brackets are the findings below.

1. **Make the guest flush its disk** (14). Out of the box it never does, and an fsync is honest only because of a librbd
   default. Use the spike's guest-kernel patch, or Cloud Hypervisor's own fix backported to v54. Set
   `rbd_cache_writethrough_until_flush=true` in the daemon's configuration either way.
2. **End the VM when its disk's daemon dies** (4). Cloud Hypervisor does not, so the launcher must.
3. **Give the manager a new proof that the old daemon is gone** (17). Its present one relies on Kubernetes attaching the
   volume, which no longer happens. Without it, two guests could write to one file system.
4. **Decide what keeps two tenants off one core's sibling threads** (11). SMT off halves .3's threads, and core
   scheduling needs a host kernel of our own. Separately, Cloud Hypervisor v55 and later need Linux 6.8 (1): until .3 has
   it, stay on v54.
5. **Decide where Drive's credential lives** (7, and risk 1). This one is the owner's.
6. **Treat the guest kernel as a product** (15, 16). Pin its configuration, x2APIC and writeback throttling included.
   Check the CPU count and memory at every boot. Time a fixed build whenever the kernel changes.
7. **Set the guest disk's queue settings at every boot** (16). The host's defaults do not reach the guest.
8. **Give the guest about 5 GiB where the runc Pod has 4** (13), or swap inside the guest. Keep `init_on_alloc=1` (2).
9. **Reclaim the guest's file cache when the runner is idle** (gate 1).
10. **Raise the node's KVM slots** (risk 9). There are 2, shared with the Android and Windows sandboxes.
11. **Stop passt after the VM, not with it** (12): a native sidecar, or a child of the launcher.
12. **Keep the VM image on the node** (10). The kubelet removes an image no Pod is using.
13. **Tell the guest the real discard granularity** (9), so that a freed file frees its RBD objects.

## How each gate was measured

The window's phases run on .3 itself, detached: `on3.sh start NAME ./window.sh PHASE …` copies the scripts there and
starts the phase, and a job on HPC waits and prints its log. On 2026-12-15 two OOMs on HPC (05:34Z and 05:58Z) killed
HPC's background jobs first, and a phase's driver would have died with them.

| Gate | Command (run from HPC unless it says .3) |
| --- | --- |
| 1 Host memory | `window.sh pair gocompile 1`, then `window.sh after`: `probes/mem-sample.sh` on .3 every minute (the Pod's cgroup and each container's, the daemon's unit, RSS and PSS; for runc, its rbd-nbd process), then `probes/guest-reclaim.sh` in the guest. `window.sh idle` for a runner that has built nothing |
| 2 Builds | `window.sh pair STEP REPS` with STEP `npmci`, `vitest`, `gocompile` or `goslice`: `bench.sh STEP` in both runners at the same moment, each runner's CPU time from `probes/cpu-log.sh` on .3 |
| 2 fsync | `window.sh pair fsync 5`, then `probes/fsync-pool.sh spike-clh` |
| 3 32 checkouts | `window.sh pair checkouts 1` (`checkouts.test`: the runner's own `setupWorktree`, 32 times). Each run was stopped once its 32 checkouts were timed: deleting them took as long again |
| 4 Wake | `window.sh wake 5`: `probes/wake.sh clh …` and `probes/wake.sh runc …`, alternating. Then `probes/wake-pairs.py` over every phase's log, and `probes/qsd-start-time.sh 10` |
| 5, 6, 8 | `probes/functional.sh spike-clh`: `host-exposure.sh` on .3 while the guest runs, then `ceph-refusal.sh`, `codex-bwrap.sh`, `agy-auto.sh` and `drive-fuse.sh` in the guest |
| 7 Daemon kill | `probes/gate7.sh spike-clh r1 runner-1 4608M`: `kill-prep.sh` in the guest, `kill-qsd.sh` on .3, then `xfs-replay.sh` in the guest after the next boot |

## What this spike did not measure as asked

- **The whole web suite.** The runc Pod finished 252 of its 819 files in 20 minutes, so a fixed twelfth of the files ran
  instead, in both runners.
- **The whole of `go test ./...`.** runner-go's suite takes over half an hour on four quiet cores, and these runners have
  two busy ones. So it was split: every package's test binary built from an empty cache, and a fixed slice of the tests
  themselves, about 230 of 5,300.
- **Gate 1 more than once.** One build was followed for its 30 minutes. The reclaim was run by hand, because the guest agent
  that would do it does not exist yet.
- **A quiet cluster.** Every run shared .3 with live runners and sandboxes, and Ceph's disks with other sessions' test
  suites. The pairs make the comparison fair, but the seconds themselves are not what a quiet node would give.
- **runc's whole CPU cost.** The host's kernel threads do part of runc's writeback, and no Pod is charged for them. So the
  CPU ratios flatter runc a little.
- **A signed-in Antigravity.** None was available. `agy`'s own check for its sandbox passes, and the run stops at the
  sign-in prompt.
- **The real Drive client.** The owner chose to test FUSE's mechanics only, with no credential.

## Findings that change the design

1. **Cloud Hypervisor v55 does not run on .3's kernel.**
   - v55.0 refuses to create a VM on Linux 6.1:
     `VmBoot(CreateVm(CheckExtensions(Capability missing: UserMemory2)))`.
     It needs `KVM_CAP_USER_MEMORY2`, which arrived in 6.8 (v55 release notes, #9106 #9109).
   - v54.1 (2026-11-11) checks only `KVM_CAP_USER_MEMORY`. It has everything the design uses: image types, pmem
     `discard_writes`, balloon free page reporting, and vhost-user reconnect. v54.2 came out during the spike
     (2026-12-15) and changes only qcow and the build.
   - Owning the VMM therefore means owning the host kernel too. Either .3 moves to a newer kernel (Debian 12
     backports has 6.12; that is a reboot, which this spike may not do), or Orbit stays on v54 until it does.
2. **Guest memory is charged to whoever touches a page first, and the storage daemon touches guest pages.**
   - With `shared=on`, the guest's memory is one memfd mapped by Cloud Hypervisor, the daemon and passt.
     cgroup v2 charges each page to the process that faults it in.
   - On HPC, before the fix, the daemon's unit was charged 188 MiB of shmem after the guest read 600 MB through it.
     Under the daemon's `MemoryMax`, and with no swap on .3, enough of that OOM-kills the daemon, and so the VM.
   - `init_on_alloc=1` on the guest's command line makes the guest kernel zero each page when it allocates it, so
     the VMM's vCPU touches it first. The daemon's unit was then charged 0 MiB of shmem.
   - The launcher always sets it. The production launcher must too, or run the daemon in the Pod's own cgroup.
3. **The erofs root needs `-E noinline_data` for DAX.**
   - erofs maps a file directly (DAX) only if its data is not packed into the inode's tail block, and `mkfs.erofs`
     packs tails by default.
   - Without DAX, each guest reads its own copy of the root into its page cache: about 800 MB after boot, most of
     it the engine binaries the runner's probe reads (`claude` 305 MB, `agy` 345 MB, `codex` 301 MB, `opencode`
     274 MB, `kimi` 195 MB, `node` 150 MB).
   - With `noinline_data` and `dax=always` on virtio-pmem, statx reports DAX and the guest's page cache after boot
     dropped from 807 MB to 4.6 MB (HPC). The host's page cache then holds the root once, for every VM on the node.
4. **A dead daemon does not stop the VM by itself.**
   - When the vhost-user-blk backend disconnects, Cloud Hypervisor v54 logs it (info) and keeps trying to reconnect.
     The guest's I/O hangs and the Pod stays Running.
   - The launcher watches the log for that line, kills the VMM and exits 75. That is what makes gate 7's
     terminal Pod. The production launcher needs the same, or a VMM option to fail instead.
5. **passt needs its own Localhost profiles; the VMM does not.**
   - passt sandboxes itself with namespaces and pivot_root, which RuntimeDefault and the default AppArmor profile
     refuse. The Windows sandbox's `orbit-win-passt` profiles, already on the node, work as they are.
   - Cloud Hypervisor runs under RuntimeDefault seccomp, with no capabilities and no privilege escalation.
6. **Codex and Antigravity get their sandboxes back.** In the guest, as uid 10001:
   - Codex 0.177.4's `codex sandbox` runs in new user, mount and network namespaces, both with a system bwrap and
     with Codex's bundled bubblewrap (the runner image has no system bwrap);
   - agy 1.5.30's Auto-mode sandbox check passes.

   In the runc baseline Pod on .3 (bgj_20f6562192cc), both fail as they do on today's Cloud runners:
   - Codex's bundled bubblewrap says `No permissions to create a new namespace`, and both profiles exit 1;
   - agy warns `--mode auto is not available: cannot create the sandbox's user namespace ... (EPERM)`.
7. **FUSE in the guest works when root mounts it.**
   - A FUSE file system mounted by root in the guest (go-fuse's loopback, from the module Drive's client uses) with
     `allow_other` is read and written by uid 10001.
   - uid 10001 cannot mount one itself: `/dev/fuse` is `crw------- root` because the guest has no udev rules. The
     design's guest-side helper is root, so this does not block it.
8. **A boot after a daemon crash spends about half a minute on the volume.**
   - In the three gate 7 runs, XFS began recovery 22.8, 22.5 and 16.4 s after the mount started. The replay then took
     12.8, 5.1 and 2.2 s. A clean mount of the same volume took 4.0 s.
   - In run 2, the guest's disk counters at the end of the mount showed 513 reads totalling 19.9 s and 67 writes
     totalling 55.9 s. Most of that time is XFS reading and checking its log through librbd on .3's Ceph.
   - The new daemon must also take the image's exclusive lock from the dead one. Ceph's audit log shows
     `client.orbit-microvm-spike` blocklisting the dead daemon's address at 04:22:45.75Z (102 s after the kill,
     run 1) and at 04:32:29.47Z (28.4 s after the kill, run 2).
   - The production launcher knows when its daemon is dead, so it can blocklist the old client itself before
     starting the new one. Then nothing waits on the lock.
   - Today's rbd-nbd path pays the same replay when a volume is remounted after an rbd-nbd crash or a node failure.
9. **qemu-storage-daemon's discard pieces don't line up with RBD objects.**
   - Its vhost-user-blk export tells the guest a 16 MiB maximum discard and 512 B granularity. So a large discard
     reaches librbd as pieces whose boundaries fall inside 4 MiB objects, and those objects are zeroed, not deleted
     (see "Discard reaching RBD").
   - The bytes come back, but objects pile up and `rbd du` overstates usage.
   - A production backend should tell the guest the object size as its discard granularity. qsd 7.2's export options
     set only the socket, the logical block size and the queue count.
10. **The kubelet's image GC removes a VM image that no Pod is using.**
    - At 03:46:06Z on 2026-12-15, .3's image file system passed its 85% high threshold. The kubelet removed 29 unused
      images to free 46.5 GB, among them the spike's image (1.6 GiB compressed).
    - The next Cloud Hypervisor Pod failed with `ErrImageNeverPull` until the image was imported again (66.2 s).
    - The spike now keeps its image in use with a pin Pod (`k8s/pin-pod.yaml`).
    - When every runner sleeps, production's VM image (kernel and erofs root) is unused too. It needs a pin of its own,
      or a wake first pulls it from the registry.
11. **.3 cannot keep two guests off one core's sibling threads.**
    - Cloud Hypervisor warns `Kernel lacks CONFIG_SCHED_CORE support - no SMT isolation`. .3's 6.1 kernel has no
      core scheduling, and SMT is on (4 cores, 8 threads).
    - .3's CPU runs without microcode updates: `gather_data_sampling` and `srbds` report `Vulnerable: No microcode`,
      and `mmio_stale_data` reports `Clear CPU buffers attempted, no microcode; SMT vulnerable`.
    - So a guest can share a core with another tenant's guest, exposed to cross-thread side channels.
    - The isolation the design claims needs current microcode, and either core scheduling or SMT off. SMT off halves
      .3's threads. Core scheduling takes a kernel of our own: Debian's 6.12 and 7.2 packages leave
      `CONFIG_SCHED_CORE` off too, so a newer Debian kernel would allow Cloud Hypervisor v55 but not this.
12. **On a Pod stop, passt goes first, and the VM must outlive it.**
    - Kubernetes sends SIGTERM to every container of a stopping Pod at once, and passt exits at once.
    - Until 2026-12-15 05:17Z the spike's launcher treated any vhost-user disconnect as a dead backend and killed
      Cloud Hypervisor. passt's socket closed 2 ms before the launcher's own SIGTERM handler could ask the guest to
      shut down (bgj_8d4495a522cb). The guest lost what it had not yet written back: a file written just before
      the stop came back with 0 bytes, and XFS replayed its log on the next boot.
    - Now only the volume's socket is fatal. With that, the same file survived and the next mount was clean
      (bgj_1c4e4f09ac17). Every gate 1–4 number comes from after the fix.
    - Production should not depend on signal timing. Either run passt as a native sidecar, which Kubernetes stops
      only after the main container has exited, or have the launcher own passt.
    - A passt crash while the VM runs leaves the guest without network while Cloud Hypervisor retries the socket.
      Production needs a rule for that too.
13. **A guest needs more memory than the runc Pod it replaces.**
    - A 4 GiB guest's kernel reports 3929 MiB (MemTotal) and keeps the rest. Its slab and page tables also come out
      of the guest's memory. A runc Pod's 4 GiB limit covers only its processes and their page cache, so the same
      4 GiB leaves less for the build in a guest.
    - In a 4 GiB guest, runner-go's `go test -count=1 -run '^$' ./...` failed. The guest's OOM killer killed the
      compiler on the root package at `anon-rss:3598908kB` (guest kernel log, 2026-12-15 05:33Z). The same build
      passes in the 4 GiB runc Pod (bgj_a6fa726381f3).
      - The job that ran it (bgj_1c4e4f09ac17) did not print that log line. An unrelated OOM on HPC killed the job
        first, and the log line was read from the guest by hand at 05:38Z.
    - With 4.5 GiB (MemTotal 4427 MiB), the build passes, but barely. In the timed window, with both CPUs working, the
      guest's lowest MemAvailable was 47, 194, 269 and 89 MiB in four runs (bgj_b91eb1bdbe21, bgj_371aaf499885).
      runc's Pod sat at its 4 GiB limit in the same build, 3.8 GiB of it the build's own memory rather than file cache.
    - So the same build needs about 5 GiB in a VM, or some swap inside the guest (zram), to have runc's margin.
    - In that build the host held up to 4.9 GiB for the VM, and 4.1 GiB for the runc runner.
14. **The guest never flushes its disk, and turning that on from inside ends the VM.**
    - qemu-storage-daemon offers the guest flushes, but says the disk has no write cache (`wce` starts at 0, in 7.2.22
      and in QEMU's master today). So the guest kernel drops every flush: 20 synchronous writes sent none. With the patch
      below they sent 40 (`probes/write-cache.sh`, bgj_c4051a76f7e2).
    - An fsync in the guest is honest today only because of a librbd default. With
      `rbd_cache_writethrough_until_flush=true`, librbd waits for the OSDs on every write until it sees a first flush,
      and none ever comes. So every write is slow, not only the synchronous ones: 188 ms in the median in a storm, against
      0.09 ms with the patch.
    - **That default is all that protects the data.** In `probes/fsync-kill.sh` (z-fsync-kill in bgj_c4051a76f7e2) a program in
      the guest appended records, fsynced each one and only then reported it, until the daemon got SIGKILL. The next boot
      looked for every record it had reported:

      | librbd's cache | The guest | Reported | Lost |
      | --- | --- | --- | --- |
      | its default: write through until a first flush | sends no flush | 37 | 0 |
      | write back | flushes, with the patch | 18 | 0 |
      | write back | sends no flush | 3,553 | **3,534** |
    - The guest's own switch, `echo "write back" > /sys/block/vda/cache_type`, ends the VM (bgj_2ad399e05b17). Cloud
      Hypervisor v54.1 passes the change on with the flag 1 (`WRITABLE` in the rust-vmm `vhost` crate), which the
      vhost-user protocol and QEMU read as "live migration". The daemon refuses it
      (`vu_panic: Set virtio configuration space failed`) and drops the connection.
    - Cloud Hypervisor fixed that on 2026-12-01 (7d40055aa6b4), but no release has the fix yet: not v54.2
      (2026-12-15), and not v55.0, which .3's kernel cannot run anyway (finding 1).
    - The spike's guest kernel carries a small patch, `guest/virtio-blk-ignore-wce.patch`: with
      `virtio_blk.ignore_wce=1` on its command line, the guest flushes as runc's kernel does. Every timing in this
      report is from such a guest unless it says otherwise.
    - Production needs that patch, or the fix backported to v54. It should also set
      `rbd_cache_writethrough_until_flush=true` for the daemon itself, not lean on a default.
    - **Settled** in [`docs/cloud-runner-microvm-flush.md`](cloud-runner-microvm-flush.md) (2026-12-16): the patch,
      made production-grade, and the daemon's librbd config committed as write-back with
      `rbd_cache_writethrough_until_flush=true`. On .3, three kills of the daemon lost 0 fsynced records.
15. **A guest kernel without x2APIC support boots with one CPU, and says nothing.**
    - Cloud Hypervisor lists its CPUs in the ACPI tables as x2APIC entries only. `x86_64_defconfig` + `kvm_guest.config`
      leave `CONFIG_X86_X2APIC` off, and such a kernel ignores the entries (`ACPI: x2apic entry ignored`).
    - The spike's first guest kernel was one of these. Every build timed in the VM before 02:00Z on 2026-12-16 ran on
      one CPU against runc's two. Those runs are void, and this report does not use them.
    - The phases now refuse to time a VM that does not have two CPUs. Production should check the guest's CPU count
      and memory at boot, and time a fixed build whenever the guest kernel changes.
16. **The guest's disk needs the block settings runc's disk gets from the host.**
    - runc's volume is an nbd device that Ceph-CSI and .3's kernel set up: the mq-deadline scheduler, writeback
      throttling at 2 ms (`CONFIG_BLK_WBT`), and 4 MiB readahead and request size. The guest's disk had none of them:
      no scheduler, no throttling in the kernel at all, 128 KiB readahead, 1.25 MiB requests.
    - Both runners wrote to Ceph at the same 13–15 MiB/s during `npm ci`. But the guest kept about 240 writes in
      flight to runc's 17, so the build's own reads and log writes queued behind its background writes. `npm ci` took
      1.34–1.94 times as long as in runc (bgj_26ea280efdce).
    - With the same settings in the guest, `npm ci` takes 0.41–0.98 times as long as in runc (bgj_b91eb1bdbe21).
    - The production init must set these at every boot, and the guest kernel needs `CONFIG_BLK_WBT` and
      `CONFIG_BLK_WBT_MQ`. The spike's phases set them from outside before each series (`tune_disk` in `window.sh`).
17. **The manager's proof that a runner has stopped loses its storage part.**
    - Today the next generation starts only after three things: the kubelet's terminal report, the Pod object gone, and no
      VolumeAttachment for the volume (`docs/managed-runner-design.md`, "Replacement gate"). In this design Kubernetes
      never attaches the volume. So the third condition is always met, and proves nothing.
    - The Pod's end does not end its daemon. A minute after the spike's Pod was deleted, its daemon still ran, and Ceph still
      listed it as having the image open (bgj_a093be6a22f6).
    - Nothing further down stops a second one. Two daemons opened the same scratch image for writing at the same time, and
      Ceph listed both (bgj_3fa0cf07d784). RBD's exclusive lock moves between clients when asked. It is not a fence, as
      the manager's design already says.
    - So a wake that comes too early could have two guests write to one file system, which destroys it. The CSI driver must
      stop the daemon when the Pod's volumes go. And the manager must wait for proof of that, such as Ceph showing no
      client on the image.

## Open risks

The first four are the ones the task names. The rest came up during the spike.

1. **Drive in the guest.**
   - *Settled:* FUSE works in the guest when root mounts it, and the runner's uid can use it (finding 7).
   - *Open:* the mount credential. Today the host-side plugin holds it and the runner Pod never does. A client in the
     guest puts that runner's own credential within reach of guest root. The owner decides this, or the host daemon
     stays and its mount is exported over virtio-fs, which the spike did not try.
   - *Not tested:* the real client with a real credential (the owner chose to test the mechanics only).
2. **passt with Cloud Hypervisor.**
   - *Settled:* it works over vhost-user under the profiles already on the node, the Pod's NetworkPolicy covers the
     guest, and the two exit together when the VM ends.
   - *Open:* the order on a Pod stop, and what happens when passt alone crashes (finding 12).
   - passt maps the guest's whole memory, because vhost-user needs it shared. A compromised passt therefore owns that
     guest. It is the same tenant, inside the same Pod.
   - *Throughput:* 2.0 Gbit/s into the guest and 0.55 Gbit/s out of it, on the busy node (bgj_694d9591d886: 2 GiB each way
     between the guest and its own Pod). Each 2 GiB cost passt 2.1–2.5 s of CPU, and the VMM and guest 4.9–6.1 s. The way
     out was not short of CPU, so it can probably be tuned.
3. **Idle CPU.**
   - *Settled:* it is small. Eight idle VMs used 5.5% of one CPU together. At 0.69% each, the 19 that fit would take about
     13% of one of .3's eight hardware threads. An idle runc runner uses 0.1%.
   - *Open:* a runner with a real server, which keeps a connection and sends heartbeats. The spike's had none.
4. **Discard.**
   - *Settled:* online discard and fstrim both reach RBD.
   - *Open:* objects that are emptied but not deleted pile up (finding 9). It costs object count and makes `rbd du`
     overstate usage, not space. It needs a backend that advertises the object size as its discard granularity.
5. **The host kernel.**
   - Cloud Hypervisor v55 and later need Linux 6.8 on the host (finding 1).
   - Keeping two tenants off one core's sibling threads needs SMT off or a host kernel of our own, and .3 runs without
     CPU microcode updates (finding 11).
   - Each of these is a reboot of .3.
6. **Taking over a volume after a daemon crash.** The next boot waited 16–23 s before recovery began (finding 8).
   The launcher or the CSI driver should blocklist the dead client itself.
7. **The daemon's Ceph key.** The spike's key reached one RBD namespace. Runner images live in the pool `kubernetes`
   with no namespace, so a production daemon's key would reach every image in the pool unless they move into namespaces.
   A daemon that escapes its sandbox on the node would then reach every tenant's volume, as rbd-nbd can today.
8. **Owning a guest kernel.** Every 6.12.y fix that matters has to be built, pinned and rolled out by Orbit. A runner
   takes it at its next wake, so a runner that never sleeps needs a forced restart.
9. **KVM slots.** The node's device plugin offers 2, shared with the Android and Windows sandboxes. Every awake runner
   would hold one. Raising the count is a change to the plugin's DaemonSet, and the sandboxes' own limit on KVM then
   needs to come from somewhere else.
10. **The guest's clock.** Nothing corrects it, so it drifts.
    - The guest sets its clock once, at boot, and then keeps time by the TSC. NTP speeds .3's own clock up by 10.9 ppm,
      and the guest gets none of that.
    - In one boot it was 87.6 ms behind after 964 s and 88.4 ms behind after 1,018 s (bgj_4945d0970bf4). That is 15 ppm,
      or about 1.3 s a day, so a runner awake for weeks would be half a minute off or worse.
    - It also starts behind, by a different amount each time. Another boot was 248 ms behind after 1,625 s
      (bgj_8f43d9667ca4), of which the drift explains 24 ms.
    - *The fix is at hand:* KVM gives the guest the host's clock as `/dev/ptp0` (`CONFIG_PTP_1588_CLOCK_KVM`, which the
      spike's kernel has), and those readings came from it, exact to 2 µs. The production guest needs a time daemon that
      follows it, such as chrony with `refclock PHC /dev/ptp0`. The spike did not run one.
11. **Rolling back to runc.** The evaluation wants a VM's volume to wake in a runc Pod again. The guest's `mkfs.xfs` (6.13)
    turns on large extent counts (`nrext64=1`), which .3's 6.1 kernel still calls experimental when it mounts them. Format
    with `-i nrext64=0` for as long as rollback matters. The spike did not mount a VM's volume on the host: rule 1 forbids it.
12. **Not tested:**
    - a node crash or reboot with VMs running, and a runner awake for days;
    - a runner volume that grows while the guest runs;
    - handing the guest its bootstrap credential on a config disk (the spike's runner has a fake identity);
    - the CSI driver, the manager's changes and admission: the daemon was started by hand.

## Clean-up

Everything the spike made on .3 and in Ceph is gone. `host/teardown.sh remove` deleted it on 2026-12-16 from 08:34Z
(bgj_71f50c25881d). At 08:49:00Z `host/teardown.sh check` asked .3 and Ceph for each item again, and found none left
(bgj_9a64d5b325cd):
- **the scratch Pods and the namespace** `orbit-microvm-spike`, with everything in it, and the runc volume's
  PersistentVolume;
- **the RBD images:** the RBD namespace `kubernetes/microvm-spike` with the guest's volume and the eight idle VMs' volumes, and
  the runc volume's image `csi-vol-e5123f9c-ebf6-49f7-bddb-3d6fbc174837`, also from Ceph's trash;
- **the Ceph key** `client.orbit-microvm-spike`, in Ceph and on .3;
- **the storage daemons** and every other process and unit of the spike's, so it holds no KVM slot;
- **the spike's container images and files** on .3.

An earlier check, at 08:41Z (bgj_aca5917f9e3f), also found nothing left, but it missed two of the spike's own shell loops on
.3, which were still waiting for its deleted log files. They were ended at 08:47Z, and the check now looks for any process
that names the spike.

Its images and build files on HPC are gone too (bgj_ae52c727b81a). What stays is this report and `scripts/microvm-spike/`.

**.3 itself is as the spike found it** (`probes/rules-3-4.sh`, bgj_6a781d029405):
- k3s has not restarted since 2026-12-02.
- k3s's and containerd's configuration files, and all 11 RuntimeClasses, were last written on 2026-12-03 or before.
- Three NetworkPolicies were written since the spike began, none by the spike: two are the platform's own, for sandbox mounts,
  and one is the Windows sandbox lab's. The runners' and sandboxes' policies are older.
