# Cloud runner microVM: the guest flushes its disk

Finding 14 of [`docs/cloud-runner-microvm-spike.md`](cloud-runner-microvm-spike.md): the guest never sent a flush, and
an fsync was honest only because of a librbd default. This is the fix, and its proof on .3. Orbit task
35FbizmH6VPL3aKpGjTHh, project "Cloud runner microVM: pre-build fixes".

## The fix

1. **The guest kernel carries one patch, and the launcher passes `virtio_blk.ignore_wce=1`.**
   [`guest/virtio-blk-ignore-wce.patch`](../scripts/microvm-spike/guest/virtio-blk-ignore-wce.patch), applied by
   `build-kernel.sh` to the pinned 6.12 LTS. With the parameter, virtio_blk gives the disk a write cache whenever the
   device offers flushes, and never reads the `wce` field qemu-storage-daemon leaves at 0. So `fsync()`, `O_DSYNC` and
   XFS's journal commits reach the daemon as flushes. `cache_type` becomes read-only, so nothing in the guest can send
   the config write that Cloud Hypervisor v54 forwards wrongly and that kills the VM. Without the parameter the kernel
   behaves as before.
2. **The daemon's librbd configuration is committed and explicit.**
   [`host/qsd-librbd.conf`](../scripts/microvm-spike/host/qsd-librbd.conf), which `host/qsd-start.sh` always passes as
   the daemon's only `ceph.conf`, through a systemd credential:

   ```
   [client]
   rbd_cache_policy = writeback
   rbd_cache_writethrough_until_flush = true
   ```

   QEMU turns `rbd_cache` on itself (`cache.direct=off`). Write-back makes a write complete in the daemon's memory, and
   the guest's flush waits for the OSDs. `rbd_cache_writethrough_until_flush=true` is librbd's default, set here so that
   no change of default and no cluster-wide setting can turn it off: until the guest's first flush, every write waits
   for the OSDs. A guest booted without the parameter is then slow, but it loses nothing it fsynced. A value in the
   daemon's own file also takes precedence over the cluster's central config for this client.

## Why the guest patch, not Cloud Hypervisor's fix backported

Cloud Hypervisor's fix (7d40055aa6b4, 2026-12-01) changes one flag: a guest's config write goes to the daemon with
flags 0 instead of `WRITABLE`, which QEMU refuses as a migration's write. Backported to v54.x, it would let the guest
switch its own cache with `echo "write back" > /sys/block/vda/cache_type`. The patch was chosen because:

- **The backport alone does not make the guest flush.** qemu-storage-daemon starts every connection at `wce=0`
  (7.2.22 on .3, 10.0.13 on HPC, QEMU's master), so the guest's init would still have to switch the cache at every
  boot, before the volume is mounted. That is a guest-side change too, and it relies on a config-space round trip that
  the patch never uses.
- **The VMM stays an upstream release.** The patch changes the guest kernel, which is already ours: pinned, built
  reproducibly and checked against kernel.org's signed sums (`build-kernel.sh`). A backport would make the
  host-facing VMM, the isolation boundary, a binary we build and patch ourselves, and every v54.x security release
  would have to be backported and rebuilt with a pinned Rust toolchain. The patch keeps the release binary with the
  digests GitHub publishes (`build-pod-image.sh`).
- **It cannot be undone from inside the guest.** With the parameter, `cache_type` is read-only. With the backport, root
  in the guest could switch the cache back to write-through. That is harmless to data, but it is one more thing to
  keep right.
- **There is no switch without a patch on 6.12.** Since Linux 6.11, writing "write back" to
  `/sys/block/vda/queue/write_cache` only undoes a user's own "write through". It cannot declare a cache the driver
  did not.

**When to drop the patch:** once a Cloud Hypervisor release that .3's host kernel can run carries 7d40055aa6b4 (v55
needs Linux 6.8, and .3 runs 6.1), or qemu-storage-daemon reports `wce=1` for a writable export. Then the launcher
stops passing the parameter, and the guest's init writes "write back" to `cache_type` before it mounts the volume. The
daemon's configuration stays as it is either way.

## Tests

### On any KVM host: `test-guest-flush.sh`

[`scripts/microvm-spike/test-guest-flush.sh`](../scripts/microvm-spike/test-guest-flush.sh) boots the built kernel
twice under Cloud Hypervisor v54.1 (the pinned release binary). Its only disk is a qemu-storage-daemon vhost-user-blk
export of a scratch file, which reports `wce=0` just as the RBD export on .3 does. A busybox initramfs makes 20 4 KiB
writes, each with fsync, to the raw disk. The daemon runs under strace, which counts the `fdatasync` calls the
flushes become. No Ceph and nothing on .3. On HPC (bgj_084378c32c90):

| Guest | `write_cache` | `cache_type` | Flushes the guest counted | `fdatasync` at the daemon |
| --- | --- | --- | --- | --- |
| as booted | write through | 644 | 0 | 0 |
| `virtio_blk.ignore_wce=1` | write back | 444 (read-only) | 20 | 20 |

### On .3

On 2026-12-16, 09:44–10:11Z, with the owner's OK, in a copy of the rig named `microvm-flush` (`instance.sh`): scratch
RBD namespace `kubernetes/microvm-flush`, CephX key `client.orbit-microvm-flush` limited to it, one 10 GiB image, the
Pod image `orbit-microvm-flush:b3a5e33a8ac6` (this kernel, Cloud Hypervisor v54.1, `flush-root.Dockerfile`'s root). The
daemon ran `host/qsd-librbd.conf` as committed, its admin socket open. The cluster's central config has no `rbd_cache`
setting, and the pool and image none of their own (bgj_45bf8758400c). Ceph was in a storm the whole time: .3's I/O
pressure was 54–66% "some" and 45–54% "full".

**Flushes, and what they cost** (`probes/flush-count.sh`, bgj_c67829a4817e). The daemon's effective config, read
through its admin socket, was `rbd_cache_policy=writeback`, `rbd_cache_writethrough_until_flush=true`, `rbd_cache=true`
for both guests.

| Guest | `write_cache` | 20 synchronous writes: flushes the guest counted | …and librbd counted in the daemon | Direct 4 KiB write, median (slowest) | …with fdatasync, median | fsync test: fsyncs in 60 s, p50, **p99** |
| --- | --- | --- | --- | --- | --- | --- |
| as booted | write through | 0 | 0 | 63.69 ms (254 ms) | 81.52 ms | 395, 133 ms, **547 ms** |
| `virtio_blk.ignore_wce=1` | write back | 40 | 40 | 0.07 ms (0.30 ms) | 35.52 ms | 369, 142 ms, **720 ms** |
| *the spike's baseline* | | *0 / 40* | | *188 ms / 0.09 ms* | | *five 60 s runs pooled, also in a storm: VM 1,989, 54 ms, **1,379 ms**; runc 1,660, 85 ms, **1,395 ms*** |

- Each synchronous write sends two flushes, its data's and XFS's log's, as in the spike and as runc's kernel does.
- With the fix, a write completes in the daemon's memory, and only the flush waits for the OSDs. As booted, librbd
  never leaves write-through, so every write waits, whether or not the guest asked for it to be durable.
- An fsync costs about the same either way: it waits for the OSDs once, at the write or at the flush. One 60-second run
  in a storm is a noisy p99 (the spike's five runs differed sevenfold), and both are well inside the spike's 1,379 ms.

**Data loss on `kill -9` of the daemon** (`probes/fsync-kill.sh 3`, bgj_5be66a4fdb5f; the last control round with
`BOOT_SECONDS=900`, bgj_327cd4593ffa). A program in the guest appends numbered records, fsyncs each and only then
reports it; the daemon gets SIGKILL after about 5 s; the next boot counts the reported records that are not in the file.

| Mode | librbd | Guest | Round 1 | Round 2 | Round 3 | librbd's flushes before the kill |
| --- | --- | --- | --- | --- | --- | --- |
| **fixed** | write-back, until-flush **true** (committed) | patched, flushes | 52 reported, **0 lost** | 191, **0 lost** | 87, **0 lost** | 96, 378, 171 |
| no-flush | the same | as booted, no flushes | 77, **0 lost** | 22, **0 lost** | 36, **0 lost** | 1, 1, 1 (never left write-through) |
| control | write-back, until-flush **false** | as booted, no flushes | 15,868, not mounted in 120 s | 17,458, not mounted in 120 s | 20,233, not mounted in 120 s | 1, 1, 1 |
| control, waiting 15 min | the same | the same | 17,450 reported, **16,222 lost** | | | 1 |

- The fix holds: three kills, three times 0 lost, with librbd caching writes between the guest's flushes.
- The config alone holds too: a guest without the parameter loses nothing, because librbd stays write-through until a
  flush that never comes. That is the safety net for a kernel booted without it, at the cost in the table above.
- The control shows the probe sees a loss. After its kill, XFS spent 132 s replaying its log through a write-through
  daemon in the storm, which is why the 120 s rounds did not mount in time; once it mounted, 16,222 of 17,450 records
  were gone.

**Clean-up** (`host/teardown.sh remove` and `check`, bgj_3b352fcd35aa): every line of the check says "gone": the k8s
namespace with its Pod, policy and ConfigMap, the daemons' units, every process, the image in k3s's containerd, the
files on .3 with the key file, the RBD namespace with its image, and the CephX key. Nothing named `orbit-microvm-*` is
left in `/root`, `/etc`, `/run` or `/var/lib` on .3.

## How to run it again

On HPC, as root, from a checkout:

```sh
scripts/microvm-spike/build-kernel.sh /mnt/tmp/microvm-flush/kernel
scripts/microvm-spike/test-guest-flush.sh /mnt/tmp/microvm-flush/kernel/vmlinux
# A copy of the rig under its own names, so it shares nothing with another task's rig on .3 or in Ceph:
scripts/microvm-spike/instance.sh microvm-flush /mnt/tmp/microvm-flush/rig && cd /mnt/tmp/microvm-flush/rig
docker build -f flush-root.Dockerfile -t orbit-microvm-flush-base:local .
./build-rootfs.sh orbit-microvm-flush-base:local && ./build-pod-image.sh      # prints the image's tag
# With the owner's OK for .3 and Ceph:
CEPH_IMAGES="idle-1:10G" host/ceph-setup.sh
./spike.sh ship-image TAG && ./spike.sh setup        # then the KVM-yield watcher (probes/kvm-yield.sh)
./on3.sh start flush-count env SPIKE_IMAGE=TAG probes/flush-count.sh
./on3.sh start fsync-kill env SPIKE_IMAGE=TAG probes/fsync-kill.sh 3         # BOOT_SECONDS=900 for a control in a storm
host/teardown.sh remove && host/teardown.sh check
```

`flush-root.Dockerfile` replaces the runner image with Debian and a stand-in for the runner's binary
(`guest/orbit-stub`). Its root is 230 MB where the runner image's is 8 GB, and nothing in the guest but the probe writes
to the volume.
