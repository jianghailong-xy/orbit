# VM runner: the guest kernel, root and VM image pipeline

The production pipeline that builds the three artifacts a VM runner boots from, every input
pinned in [pins.env](pins.env):

1. **The guest kernel** ([kernel/](kernel)): a pinned 6.12 LTS `vmlinux` for Cloud Hypervisor's
   direct kernel boot (PVH), checked against kernel.org's signed `sha256sums.asc`, built on the
   pinned resolved config `kernel/guest-6.12.config`, carrying the flush patch
   (`kernel/patches/virtio-blk-ignore-wce.patch`, [docs/cloud-runner-microvm-flush.md](../../docs/cloud-runner-microvm-flush.md))
   and the root patch (`kernel/patches/nvdimm-wait-for-pmem-root.patch`), which has the kernel wait for the pmem disk
   before it mounts the root from it.
2. **The read-only erofs root** ([rootfs/](rootfs)): the released runner image flattened by
   [rootfs/build-rootfs.sh](rootfs/build-rootfs.sh) into an uncompressed erofs image built with
   `-E noinline_data`, so erofs maps every file directly and DAX works over virtio-pmem
   (finding 3 of [docs/cloud-runner-microvm-spike.md](../../docs/cloud-runner-microvm-spike.md)):
   every VM on the node shares the host's one page-cache copy of the root. It carries the guest's
   PID 1, `/usr/sbin/orbit-vm-init`, built from [src/vm-runner-init](../../../src/vm-runner-init) with the runner
   image's own Go, and the Drive client `/usr/local/bin/orbit-drive-mount`, built from
   [src/drive-mount](../../../src/drive-mount) with the same Go, which init runs as root (the
   contract §8).
3. **The VM image** ([image/](image)): one image holding the kernel, the root, Cloud Hypervisor,
   passt and the launcher, with pinned digests, built by
   [image/build-vm-image.sh](image/build-vm-image.sh). Its entrypoint is the launcher,
   `orbit-vm-launcher`, built from [src/vm-launcher](../../../src/vm-launcher) with the runner
   image's own Go: PID 1 of the Pod's `vmm` container. The `net` container names `passt` (the
   contract, [docs/cloud-runner-microvm-contract.md](../../docs/cloud-runner-microvm-contract.md) §1).

Everything builds from a clean checkout with docker, curl and gnupg on the build host:

```sh
deploy/managed-runner/vm-image/kernel/build-kernel.sh            # → /mnt/tmp/orbit-vm-image/kernel/vmlinux
deploy/managed-runner/vm-image/rootfs/build-rootfs.sh            # → /mnt/tmp/orbit-vm-image/rootfs/rootfs.erofs
deploy/managed-runner/vm-image/image/build-vm-image.sh           # → orbit-vm-runner:<inputs-digest>, and the manifest
```

The tests need a KVM host with qemu-storage-daemon and strace, run as root:

```sh
deploy/managed-runner/vm-image/test/test-guest-flush.sh /mnt/tmp/orbit-vm-image/kernel/vmlinux
deploy/managed-runner/vm-image/test/test-boot.sh        /mnt/tmp/orbit-vm-image/kernel/vmlinux \
                                                        /mnt/tmp/orbit-vm-image/rootfs/rootfs.erofs
deploy/managed-runner/vm-image/test/test-fsync-kill.sh  /mnt/tmp/orbit-vm-image/kernel/vmlinux
deploy/managed-runner/vm-image/test/test-init.py        /mnt/tmp/orbit-vm-image/kernel/vmlinux \
                                                        /mnt/tmp/orbit-vm-image/rootfs/rootfs.erofs
deploy/managed-runner/vm-image/test/test-launcher.py    /mnt/tmp/orbit-vm-image/vm-image-manifest.json  # or orbit-vm-runner:<inputs-digest>
```

`build-vm-image.sh` leaves the image on the build host and writes
`/mnt/tmp/orbit-vm-image/vm-image-manifest.json` with every pin and output digest. **The image is
never published to the production registry without the owner's OK.**

## What is pinned, and how it is checked

| Input | Pin | Check |
| --- | --- | --- |
| kernel tarball | `KERNEL_VERSION`, `KERNEL_SHA256` | the sha256 must appear in kernel.org's `sha256sums.asc`, whose signature must be by the pinned autosigner `KERNEL_AUTOSIGNER` |
| resolved config | `kernel/guest-6.12.config` | its generated header names the version; `olddefconfig` must not change it; `check-config.sh` must find every option of `kernel/guest-kernel.fragment` in it |
| flush patch | `kernel/patches/virtio-blk-ignore-wce.patch` | `patch -p1` must apply; the built vmlinux must carry the parameter name; the flush test proves the behavior |
| root patch | `kernel/patches/nvdimm-wait-for-pmem-root.patch` | `patch -p1` must apply; without it a boot on a busy host can panic with no root |
| build container | `BUILDER_IMAGE` digest | apt is pinned to `DEBIAN_SNAPSHOT`, the date the image's own sources file names |
| Cloud Hypervisor | `CH_VERSION`, `CH_SHA256`, `CHR_SHA256` | sha256 of both release binaries, as GitHub publishes them |
| runner image | `RUNNER_IMAGE` digest (`RUNNER_IMAGE_TAG` for reference) | docker resolves the digest; the root build verifies its contents (see below) |
| erofs | `-b4096 -E noinline_data` | `test-boot.sh` mounts the root with `dax=always` and statx must report DAX |
| VM image base, passt | `VM_IMAGE_BASE` digest, `PASST_VERSION` | apt from the pinned snapshot; the version must resolve exactly |
| dosfstools, mtools (the launcher makes the config disk with them) | `DEBIAN_SNAPSHOT` | apt from the pinned snapshot |

The root build also refuses a runner image whose `Env` has an entry with white space (the guest's
init reads the file line by line), and checks the root carries what the guest needs:
`/usr/sbin/orbit-vm-init`, `/usr/local/bin/orbit`, `/usr/local/bin/orbit-drive-mount`, `tini`, `setpriv`, `mkfs.xfs` and `xfs_growfs`, `bwrap`, `ip`, `fusermount3`.

## The kernel options the design requires

`kernel/guest-kernel.fragment` lists every required option with its reason, and `check-config.sh`
fails the build when one is missing from the resolved config. The ones a missing symbol turns into
a silent wrong result, from the spike:

- `CONFIG_X86_X2APIC=y` (finding 15): Cloud Hypervisor lists its CPUs in the MADT as x2APIC
  entries only; without this the kernel boots with **one CPU** and says nothing.
- `CONFIG_BLK_WBT=y`, `CONFIG_BLK_WBT_MQ=y` (finding 16): without writeback throttling a build's
  reads and log writes queue behind hundreds of background writes.
- `CONFIG_PTP_1588_CLOCK=y`, `CONFIG_PTP_1588_CLOCK_KVM=y` (risk 10): KVM gives the guest the
  host's clock as `/dev/ptp0`; without it nothing corrects the guest's clock and it drifts
  seconds a day.
- `CONFIG_VFAT_FS=y`: the read-only config disk is a FAT12 image (the contract §4).
- The flush patch: with `virtio_blk.ignore_wce=1` on the guest command line, `fsync()` and XFS's
  journal commits reach the storage daemon as flushes (finding 14, the flush doc); without the
  parameter the kernel behaves as before.

## Cloud Hypervisor: why v54.1

**The choice is v54.1, the newest v54.** v55 exists and the dedicated node's kernel could run it —
that is exactly why the decision is worth writing down.

- **What the host kernel allows.** v55 and later need Linux ≥ 6.8 on the host
  (`KVM_CAP_USER_MEMORY2`; the v55 release notes, #9106 #9109), and refuse to create a VM on .3's
  6.1 (spike finding 1). The dedicated node runs Debian 13's stock 6.12 (the SMT doc,
  [docs/cloud-runner-microvm-smt.md](../../docs/cloud-runner-microvm-smt.md)), so it satisfies
  v55's requirement — the host kernel is **not** what decides this.
- **What the evidence covers.** Every gate, flush and kill measurement in the spike and the flush
  doc ran on v54.1: image types, pmem `discard_writes`, balloon free page reporting, vhost-user
  reconnect, and the backend-disconnect behavior the launcher relies on. The design uses nothing
  added after v54.
- **What a newer VMM would not change.** The fix for the wce config write (7d40055aa6b4,
  2026-12-01) is in **no** release: not v54.2, not v55.0. So durability comes from the guest
  kernel's `ignore_wce` patch either way — and the flush doc keeps the patch even once a release
  carries the fix (it cannot be undone from inside the guest, and qemu-storage-daemon still starts
  at `wce=0`).
- **What v54 keeps open.** v54.1 still runs on any ≥ 6.1 host, so the lab check and every
  fallback host keep working while .3 is on 6.1. v55 would hard-require ≥ 6.8 everywhere for no
  gain the design can use.

v54.2 exists (2026-12-15) and changes only qcow and the build, neither of which the design uses;
the pin stays on the exact binary the evidence comes from. Re-evaluate when a release carries
7d40055aa6b4 **and** every host that can run a VM Pod has ≥ 6.8 — until then a CH bump follows the
same procedure as a kernel bump: change the pins, rebuild, and run all five tests before the
image ships.

## Taking a new 6.12.y kernel

Risk 8 of the spike: every 6.12.y fix that matters is built, pinned and rolled out by Orbit. A
runner takes the new kernel at its next wake; a runner that never sleeps needs a forced restart.
The procedure for a new point release:

1. **Pin it.** Set `KERNEL_VERSION` and `KERNEL_SHA256` in [pins.env](pins.env). The sha256 comes
   from kernel.org's `sha256sums.asc` for the release — copy the tarball's line, never compute it
   yourself:
   `curl -fsSL https://cdn.kernel.org/pub/linux/kernel/v6.x/sha256sums.asc | grep linux-6.12.y.tar.xz`.
2. **Re-resolve the config** on the new version:
   `kernel/build-kernel.sh --resolve /mnt/tmp/orbit-vm-image/kernel`.
   This derives from `x86_64_defconfig` + `kvm_guest.config` + `guest-kernel.fragment`, runs
   `check-config.sh` (a symbol the new version dropped or renamed fails here, with the option
   named), writes the new `kernel/guest-6.12.config`, and builds. Review the config diff before
   committing it — `olddefconfig` answers new symbols with their defaults, and the diff is where
   you see them.
3. **If `check-config.sh` fails**, the new kernel dropped or changed a required option. Do not
   patch the fragment to make it pass without understanding why the option is required (each line
   names its finding); either restore the behavior in the fragment or record why the design no
   longer needs it, in the commit that changes it.
4. **Prove it.** Run all five tests (above): the flush test (guest flushes and the daemon's
   fdatasync calls match), the boot test (the guest reports the requested CPU count and DAX on
   the root), the kill test (every fsync-reported record survives SIGKILL of the daemon), the init
   test (among the rest, the clock and the CPU and memory check depend on the kernel), and the
   launcher test.
   Then time a fixed build on it — findings 15 and 16 were both silent kernel gaps that only a
   timed build showed (the capacity-check task owns the comparison).
5. **Ship it.** Commit the pins, the fragment and the resolved config; rebuild the VM image;
   publish only with the owner's OK. Runners pick the kernel up at their next wake.

When `BUILDER_IMAGE` is bumped, set `DEBIAN_SNAPSHOT` to the date the new image's
`/etc/apt/sources.list.d/debian.sources` comment names, so apt installs exactly what the image
was made against.

## The tests

- **test-guest-flush.sh** — the production successor of the spike's test. Boots the kernel twice
  under the pinned Cloud Hypervisor with one disk, a qemu-storage-daemon vhost-user-blk export of
  a scratch file (`wce=0`, exactly as the RBD export). Twenty 4 KiB writes, each with fsync. The
  as-booted run must count **0** flushes in the guest and at the daemon (proving the test can see
  a missing flush); the `virtio_blk.ignore_wce=1` run must count **at least 20** in both, with
  `cache_type` read-only.
- **test-boot.sh** — boots the kernel with 2 vCPUs and the erofs root on virtio-pmem mounted
  `dax=always`, the production shape. The guest must report 2 CPUs (the finding-15 regression:
  x2APIC) and statx on a root file must report DAX (finding 3).
- **test-fsync-kill.sh** — the durability half of the project's standard on a local backend. The
  guest appends numbered records, each fsynced before it is reported; the daemon gets SIGKILL
  mid-run; a new daemon on the same file serves the next boot, whose mount replays the XFS log.
  Every reported record must be present, and the daemon's strace must count at least as many
  fdatasync calls as reported records. (The Ceph-side proof, three kills with zero lost, is in
  the flush doc; the end-to-end one against the production rig is the check task's.)
- **test-init.py** — the guest init, unchanged, in the VM the launcher builds: the format table,
  the CPU and memory check, the config disk, what the runner may do and see, Codex's sandbox, a
  stop, a grown volume, the idle reclaim and the clock over 30 minutes. The image has no way in to
  look around, so the checks inside the guest run in the runner's place, as uid 10001. Name cases
  after the work directory to run only those; its docstring says how long they take. It refuses a
  root that was not built from the checkout it runs in (`rootfs.erofs.inputs`, written beside the
  root): run `build-rootfs.sh` again after a change to the init, the Drive client or the pins.
- **test-launcher.py** — the VM image in the manager's Pod, under a real kubelet: k3s in a throwaway
  Debian VM, so it needs nested KVM and changes nothing of the host's. Three kills of the storage
  daemon under a runner that syncs records (exit 75, the Pod terminal within 10 s, and every synced
  record there at the next boot, which gets the volume without anything the daemon had not been told
  to flush), a SIGTERM just after an unsynced write, a killed passt, the image's own runner through
  passt to a server, where a credential may not be, and one boot for each way of failing. Run it
  after a change to the launcher, Cloud Hypervisor or passt: the launcher reads a line of Cloud
  Hypervisor's log and one of its events, and the passt rule rests on how the two reconnect.

## Layout

```
vm-image/
├── pins.env                     every pin, one file
├── kernel/
│   ├── build-kernel.sh          the pinned, verified kernel build (--resolve for a new 6.12.y)
│   ├── check-config.sh          fails when a required option is missing from a config
│   ├── guest-kernel.fragment    the required options, each with its reason
│   ├── guest-6.12.config        the pinned resolved config
│   └── patches/
│       ├── nvdimm-wait-for-pmem-root.patch   the root patch: the pmem disk before the root
│       └── virtio-blk-ignore-wce.patch   the flush patch (the flush doc)
├── rootfs/
│   ├── build-rootfs.sh          runner image → uncompressed erofs with -E noinline_data
│   └── rootfs.Dockerfile        the runner image plus the guest's packages
├── image/
│   ├── build-vm-image.sh        kernel + root + Cloud Hypervisor + launcher → the VM image
│   └── Dockerfile               the VM Pod image
└── test/
    ├── test-guest-flush.sh      flushes reach the daemon, counted both sides
    ├── test-boot.sh             CPU count and DAX on the root, on a KVM host
    ├── test-fsync-kill.sh       fsync-acknowledged data survives SIGKILL of the daemon
    ├── test-init.py             the guest init: volume, config disk, stop, idle reclaim, clock
    ├── test-launcher.py         the launcher in its Pod: daemon and passt killed, stop, secrets
    ├── daxcheck.c               statx DAX probe for the guest
    └── tscclock.c               the clock beside the TSC, for the guest and the host
```
