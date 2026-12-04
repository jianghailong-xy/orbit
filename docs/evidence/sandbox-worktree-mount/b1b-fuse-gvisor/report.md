# Spike B1b: FUSE under gVisor in the lab, with a latency-injected prototype

Task 358aLr6V6rvVxCZHotGPI, project "Sandboxes v1.1: read-write FUSE mount" (358PU8RxnXDoPhasViBLG).
Run on 2026-12-04 between 05:14Z and __END__ in the k3s lab (managed-runner lab VM `orbit-mr-lab` on the HPC
host), never on .3. Every job id below is an Orbit `bg_run` job of this task's session; its output is stored with it.

## Summary

| Item | Answer |
|---|---|
| FUSE mount from a process started by pods/exec | **Yes** |
| Every write opcode | **Yes for CREATE (O_EXCL), WRITE, O_APPEND, SETATTR truncate/utimens/chmod, UNLINK/RMDIR, FSYNC/FLUSH, FALLOCATE mode 0, SYMLINK, LINK, plain RENAME and RENAME_NOREPLACE.** **No** for RENAME_EXCHANGE (EINVAL), FALLOCATE KEEP_SIZE and PUNCH_HOLE (EOPNOTSUPP), O_TMPFILE (EOPNOTSUPP). Three behaviours the daemon must handle: UTIME_NOW arrives as a literal mtime of 1970-01-01 00:00:01.073741823; RENAME_NOREPLACE arrives as a plain RENAME (flags 0); O_APPEND writes at gVisor's cached size |
| FUSE_NOTIFY_INVAL_INODE / INVAL_ENTRY | **No**: gVisor answers every notice (INVAL_INODE, INVAL_ENTRY, DELETE) with ENOENT, even for an inode held open. Staleness is bounded by the entry and attribute timeouts the daemon sets; no page cache, no negative-entry cache |
| Interrupts | **Yes**: a blocked request is interrupted (FUSE_INTERRUPT reaches the daemon); a handler-installed signal gives EINTR; SIGTERM and SIGKILL end a blocked process at once |
| Shared writable mmap with msync, without direct_io | **No**: ENOSYS. gVisor refuses every mmap of a FUSE file, read-only and private included, so a binary on the mount cannot be executed |
| Shared writable mmap with msync, with direct_io | **No**: ENOSYS, the same |
| gVisor honours max_write | **Yes**: WRITE requests arrive at min(max_write, the application's write), from 4 KiB to 1 MiB |
| Writeback cache | **No**: gVisor's INIT never offers FUSE_WRITEBACK_CACHE; 100-byte writes arrive one request each, WRITE_CACHE never set |
| Stalled backend writing 2x the Pod memory limit | __STALL__ |
| Writer dies on SIGKILL | __KILL__ |
| A sandbox stop finishes within stopGrace (20 s) | **Yes**: 3.2 s and 3.3 s with the backend stalled and a writer blocked |
| The daemon survives the end of its pods/exec session | **Yes** |
| A dead daemon's mount is detached and remounted | **Yes**: readers get ENOTCONN; `umount -l` and plain `umount` both detach; a new daemon mounts on the same target |
| A command can ptrace the daemon | **No** (EPERM), with and without PR_SET_DUMPABLE 0 |
| A command can open /proc/<daemon>/fd | **No** for the descriptors themselves (readlink and open refused); a command can list the fd numbers, read /proc/<daemon>/cmdline, and signal the daemon |
| v1 finding: a v1 command can unshare and mount | **No** today, but only because of the chroot, not because of PR_CAPBSET_DROP: see the v1 finding |
| Workloads at 1/10/50/150 ms | see the table; B1a's p95 values were not published when this ran |

## Environment

The lab's runsc and .3's, side by side. .3 was only read (a read-only SubAgent on orbit-ws03, run
358fcdyys5RdqLXxlUMHT: `runsc --version`, `cat` of the two files, `grep` of containerd's rendered config, `ps`);
nothing on .3 was changed. The lab's are in job **bgj_55ad97ae57ad**.

| | Lab (`orbit-mr-lab`) | .3 (`workstation`, 10.66.0.3) |
|---|---|---|
| gVisor | `runsc version release-20261123.2`, spec 1.2.1 | `runsc version release-20261123.2`, spec 1.2.1 |
| Binaries | `/usr/local/bin/runsc`, `containerd-shim-runsc-v1`, `gvisor-bin/` (checkpointgofer, gvisor-proc-umounter, gvisor-sentry-prewarmer, gvisor_sentry, runsc-fd-parking, runsc-metric-server, runsc-netgofer) | the same paths and the same seven sidecars |
| `/etc/containerd/runsc.toml` | `[runsc_config]` and a comment only ("defaults (systrap platform, rootfs overlay backed by the container file)") | `[runsc_config]` and a comment only ("defaults (systrap platform)") |
| containerd template | `{{ template "base" . }}` + `runtimes.runsc` (`io.containerd.runsc.v1`, `ConfigPath = "/etc/containerd/runsc.toml"`) | identical |
| Flags in effect | none set, so this binary's defaults: `-platform systrap`, `-directfs true`, `-file-access exclusive` (root) / `shared` (mounts), `-network sandbox`, `-host-uds none`, `-net-raw false`, `-overlay2` default; `-fuse` is "DEPRECATED: this flag has no effect. (default true)", so FUSE is always on. The running sandbox's argv added only `--log-format=json` and the CPU quota/period | none set (same binary, same defaults); no gVisor sandbox was running at the read, so no argv to compare |
| RuntimeClass | `gvisor`, handler `runsc` | `gvisor` (deployment record of 2026-12-03) |
| k3s / kernel | v1.36.5+k3s1, guest kernel 7.0.0-34-generic | v1.37.2+k3s1, kernel 6.1.0-52-amd64 |

The sandbox is a Pod of v1's run shape (`k8s/run.yaml`, from `buildSandboxRunPod` in
`src/apiserver/src/managed-runners/managed-sandbox-pods.ts`): RuntimeClass `gvisor`, read-only root, `runAsUser 0`,
CAP_SYS_ADMIN its only added capability, the PVC whole at `/.orbit/vol` on StorageClass `sandbox-data-xfs`
(XFS on Ceph RBD), PID 1 `orbit-sandbox-init serve` built from this branch's `src/sandbox-init` (HEAD
`31274497d4`), in a namespace carrying v1's sandbox NetworkPolicy (copied from `orbit-cloud-sandboxes`). The
supervisor proved egress confined (2 probe targets refused) before it accepted commands. The rootfs is
`golang:1.26.11` (`golang@sha256:66c04b38...`). Departures from v1, all lab-only: the image is `orbit-sandbox-base`'s
`init` on busybox (so pods/exec has a shell), the rootfs was loaded by a helper Pod rather than v1's unpack Pod
(the lab's kubelet would not start that image with `imagePullPolicy: Never`), no admission webhook, and no
apiserver: pods/exec and `ctl run` are driven with `kubectl exec`. Pod memory 2 GiB (512 MiB for the stall item),
CPU 2 requested / 4 limit; the lab node has 3 allocatable CPUs.

Lab incident: at 05:50:43Z the lab's k3s exited (`level=fatal msg="Transaction commit failed: sql: transaction has
already been committed or rolled back"`, its sqlite datastore on the lab's HDD) and restarted; it hit the first
run of the stall item (bgj_3366eec153b4), which was rerun in full (bgj_ccc20a9c9f69).

## Method

The kit is in `docs/evidence/sandbox-worktree-mount/b1b-fuse-gvisor/` on this task's branch (throwaway code,
outside the product tree):
- `b1bfs/`: the prototype daemon, a go-fuse v2.12.1 loopback over a backend directory on the same volume
  (`/.orbit/vol/b1b/backend`, standing in for the runner's worktree), mounted by calling mount(2) directly at
  `/.orbit/vol/rootfs/mnt/worktree` (`/mnt/worktree` in a command). Every request first waits `-latency` (the
  injected round trip) and can be held by a stalled backend. The daemon counts requests by opcode, write sizes and
  flags, rename flags, setattr masks, fallocate modes and interrupted requests, and sends invalidation notices on
  demand.
- `b1bprobe/`: one check per opcode against the backend, plus mmap, ptrace and /proc, and unshare/mount.
- `items.sh SECTION` runs each item. `workloads.sh` and `w/*.sh` time the workloads, `diag-build.sh` diagnoses
  the go build failure, and `table.py` renders the table.
- A **pods/exec** process is one started by `kubectl exec`: it has CAP_SYS_ADMIN and is outside the chroot. v1's
  `ctl` runs there, and so does the daemon. A **command** is a v1 command: `orbit-sandbox-init ctl run` through
  the supervisor, with CAP_SYS_ADMIN dropped, no_new_privs set and a chroot to the rootfs.

The first runs of the item sections (bgj_fdb32a7ddd49, bgj_38dec4595b05, bgj_cd439e92ed1b, bgj_9d8ca1c47146,
bgj_28e77f5e114f) are superseded, for two reasons:
- A stopped daemon did not exit, because its SIGTERM handler blocked in unmount. Later daemons then shared the
  control file with the earlier ones.
- WRITE went through go-fuse's Writev, which the first wrapper did not count.

The answers below come from the clean run **bgj_b55b315a7eb0** (all sections, one daemon at a time, none left
running between sections) and from the runs after it.

## Items

### FUSE mount from a process started by pods/exec: yes (bgj_b55b315a7eb0, `mount`)
`b1bfs -daemon`, started through `kubectl exec`, opened `/dev/fuse` (present in the Pod as `crw-rw-rw- 10,229`)
and mounted `fuse rw,nosuid,nodev,...,max_read=131072,allow_other`. A v1 command sees the mount at
`/mnt/worktree`, and what it writes appears in the backend.

gVisor's INIT reply:
- protocol 7.31;
- flags `0x400028`, which is ATOMIC_O_TRUNC, BIG_WRITES and MAX_PAGES only. It does not offer ASYNC_READ,
  READDIRPLUS, PARALLEL_DIROPS, AUTO_INVAL_DATA, WRITEBACK_CACHE, POSIX or FLOCK locks, EXPORT_SUPPORT or
  DIRECT_IO_ALLOW_MMAP;
- max_readahead 128 KiB.

### Every write opcode (bgj_b55b315a7eb0, `ops`)
Each operation was run from pods/exec and checked in the backend, then run again from a v1 command. A command
cannot see the backend, so in that second pass only the backend checks fail; the opcodes reached the daemon the
same way.

| Operation | Result | What reached the daemon |
|---|---|---|
| CREATE with O_EXCL | yes; a second O_EXCL create is EEXIST | CREATE flags `0200` |
| WRITE, pwrite | yes | WRITE |
| O_APPEND | yes, but at gVisor's cached size. After the backend grew the file to 10 bytes, an append wrote at offset 11 (gVisor's last-known size), so the backend holds `0123456789\x00+`, with a hole at byte 10. The daemon must apply O_APPEND at the backend's end itself | OPEN with O_APPEND, then WRITE at an explicit offset |
| SETATTR truncate (ftruncate, truncate) | yes | SETATTR size, size\|fh |
| SETATTR utimens | yes for explicit times. **UTIME_NOW arrives wrong**: the backend's mtime became 1970-01-01 00:00:01.073741823, the UTIME_NOW sentinel taken as a literal time. The daemon must map nsec 0x3fffffff to now | SETATTR atime\|mtime\|atime_now |
| SETATTR chmod | yes | SETATTR mode |
| chown | reaches the daemon; v3 refuses it | SETATTR uid\|gid |
| RENAME2 RENAME_NOREPLACE | yes, but gVisor checks the target itself. Onto an existing name it returns EEXIST without asking the daemon. Onto a new name it sends a plain RENAME with flags 0, so a name the runner created in the meantime would be replaced. The daemon cannot enforce NOREPLACE | RENAME flags 0 |
| RENAME2 RENAME_EXCHANGE | **no**: EINVAL from gVisor; nothing is sent | nothing |
| RENAME_WHITEOUT | EINVAL (not wanted) | nothing |
| plain RENAME over an existing file | yes | RENAME flags 0 |
| UNLINK, RMDIR | yes; RMDIR of a non-empty directory is ENOTEMPTY | UNLINK, RMDIR |
| FSYNC, fdatasync | yes | FSYNC |
| FLUSH (close) | yes | FLUSH, RELEASE |
| FALLOCATE mode 0 | yes | FALLOCATE mode 0 |
| FALLOCATE KEEP_SIZE, PUNCH_HOLE | **no**: EOPNOTSUPP from gVisor; nothing is sent | nothing |
| SYMLINK, READLINK | yes | SYMLINK, READLINK |
| LINK | yes (backend nlink 2); v3 refuses it | LINK |
| MKNOD (fifo), SETXATTR | reach the daemon; v3 refuses xattrs | MKNOD, SETXATTR |
| O_TMPFILE | EOPNOTSUPP | nothing |
| copy_file_range | works, as READ and WRITE (no COPY_FILE_RANGE request) | READ, WRITE |

gVisor also sends many ACCESS requests: 92 during the probe's run from pods/exec and 111 during its run from a
command. Every one of them pays the relay's round trip.

### max_write and the writeback cache (bgj_b55b315a7eb0, `maxwrite`)
| max_write offered | WRITE requests for an 8 MiB `dd bs=1M` | WRITE requests for 64 writes of 100 bytes |
|---|---|---|
| 4 KiB | 2048 x 4096 | 64 x 100 |
| 32 KiB | 256 x 32768 | 64 x 100 |
| 128 KiB | 64 x 131072 | 64 x 100 |
| 1 MiB | 8 x 1048576 | 64 x 100 |

Asking for FUSE_WRITEBACK_CACHE (`-writeback`) gave identical results, and WRITE_CACHE was never set, because
gVisor never offers the capability. **max_write is honoured, and there is no writeback cache**: every write(2)
becomes one synchronous request, and small writes are never merged.

### FUSE_NOTIFY_INVAL_INODE / INVAL_ENTRY: no (bgj_b55b315a7eb0, `inval`)
gVisor refused every notice with ENOENT, with the file held open throughout. That covers INVAL_INODE and
INVAL_ENTRY sent through go-fuse's inode tree, and INVAL_INODE, INVAL_ENTRY and DELETE sent raw by node id.

What gVisor caches instead, measured with the backend changed behind the mount:
- **File data: not cached.** Every read reaches the daemon and returns the backend's current content.
- **Attributes: cached for the attribute timeout the daemon returns.**
  - With 1 h, `stat` kept the old size until a read refreshed it, and stayed stale after the next change.
  - With 1 s, `stat` 1.2 s after a change showed the new size.
- **Positive entries: cached for the entry timeout.**
  - With 1 h, `stat` of a file deleted in the backend still succeeded, and `open` then failed with ENOENT.
  - With 1 s, the entry was gone.
- **Negative entries: not cached.** A name created in the backend after a failed lookup is visible at once.

So the staleness bound is the entry and attribute timeout the daemon chooses (1 s was measured), and no notice
can shorten it. The project instructions say a "no" here is not a fail; v3 states this bound.

### Interrupts: yes (bgj_b55b315a7eb0, `interrupt`)
With the backend stalled:
- perl's `open`, with a SIGALRM handler installed, returned EINTR when the alarm fired ("open: Interrupted system
  call"), and the daemon counted the request as interrupted.
- A `cat` blocked on the backend exits at once on SIGTERM (143) and on SIGKILL (137).

In the stall item, SIGKILL interrupted a blocked WRITE in the same way.

### Shared writable mmap with msync, with and without direct_io: no (bgj_b55b315a7eb0, `mmap`)
`mmap(MAP_SHARED, PROT_READ|PROT_WRITE)` of a FUSE file is ENOSYS in every configuration tried: without
direct_io, with `FOPEN_DIRECT_IO`, and with `-writeback`. Every other mapping is ENOSYS too: MAP_SHARED with
PROT_READ, MAP_PRIVATE read/write, and MAP_PRIVATE exec. As a result, **a binary on the mount cannot be
executed** (`/mnt/worktree/probe-copy: Function not implemented`).

Anything that maps files in the worktree either fails or must fall back to plain reads. That includes
executables, native `.node` addons and `esbuild` in `node_modules`, and sqlite databases. The `go build` workload
also fails through the mount; see the workloads. This is the largest gap the spike found.

### A stalled backend while writing 2x the Pod memory limit (bgj_ccc20a9c9f69; first attempt bgj_3366eec153b4 hit the lab fault)
The Pod's memory limit was 512 MiB. A command started a 1 GiB `dd` through the mount. After 2 s, with 289 MiB
written, the backend stopped answering WRITE, FLUSH and FSYNC. Over the next 60 s:
- the Pod stayed Running with 0 restarts;
- `dd` slept, with a VmRSS of 5.4 MiB;
- the backend stayed at 303,300,608 bytes;
- the Pod cgroup's `memory.current` stayed at 326–328 MiB of 512 MiB, with `oom_kill 0`.

**It blocks; it is not OOM-killed.** Without a writeback cache, each write(2) waits for its own request, so
nothing piles up in memory. An earlier variant that stalled every request (bgj_f6115bfc1810) caught `dd` in its
first ACCESS, with the same outcome (41 MiB, no OOM kill).

Without a stall, a 1 GiB write through the mount in the same 512 MiB Pod completed (123 MB/s), with
`memory.current` at 508 MiB and `oom_kill 0`: gVisor's own caches sit near the limit and are reclaimed rather
than getting the Pod killed.

### The writer dies on SIGKILL: yes (bgj_ccc20a9c9f69)
After SIGKILL, the blocked `dd` was gone within one 100 ms poll, its command exited with 137, and the daemon
counted its WRITE as interrupted.

### A sandbox stop finishes within stopGrace (20 s): yes
The run Pod was deleted with the backend stalled, a second writer blocked in WRITE and the daemon running. The
stop took 4.4 s (bgj_ccc20a9c9f69); earlier runs took 3.2 s (bgj_f6115bfc1810) and 3.3 s (bgj_3366eec153b4).
The supervisor's stop sends SIGTERM to every process, and both the blocked writer and the daemon end on it.

### The daemon survives the end of its pods/exec session: yes (bgj_b55b315a7eb0, `lifecycle`)
The daemon detaches (setsid), and the `kubectl exec` that started it returns. In a new session the daemon is
alive with PPID 1 (the supervisor reparents it), and the mount still serves.

### A dead daemon's mount is detached and remounted: yes (bgj_b55b315a7eb0, `lifecycle`)
After the daemon was SIGKILLed:
- readers, from pods/exec and from a command, get ENOTCONN ("Transport endpoint is not connected"), and the mount
  stays listed;
- `umount -l` from pods/exec removes it;
- a new daemon mounts on the same target, and both pods/exec and a command read the backend through it.

A plain (non-lazy) `umount` of a dead daemon's mount also succeeds.

### Can a command ptrace the daemon or open /proc/<daemon>/fd? No (bgj_b55b315a7eb0, `isolation`; bgj_f6115bfc1810)
These were checked from a v1 command, both with the daemon left dumpable and with PR_SET_DUMPABLE 0 (`-nodump`).

Refused:
- PTRACE_ATTACH and PTRACE_SEIZE (EPERM);
- `/proc/<daemon>/mem`, `environ`, `maps` and `root`;
- `readlink` of every `/proc/<daemon>/fd/N`;
- opening `/proc/<daemon>/fd/5`, the daemon's `/dev/fuse` ("Permission denied").

Allowed:
- listing the fd numbers;
- reading `/proc/<daemon>/cmdline`;
- signalling the daemon. `kill -0` succeeds, so a command can kill the daemon, as F8 assumes.

Another pods/exec process (CAP_SYS_ADMIN, on the trusted side) could open a dumpable daemon's `/dev/fuse` through
`/proc/<pid>/fd/5`, and could read its environ and maps. With PR_SET_DUMPABLE 0 it could not. The daemon should
set it, as the supervisor does for itself.

## v1 finding for the owner: unshare and mount from a v1 command

**Answer: no, a v1 command cannot unshare and mount today.** From a command started through the supervisor
(`ctl run`), `mount -t tmpfs` gives EPERM, `unshare -m` and `unshare -Urm` fail with EPERM, and `clone()` with
CLONE_NEWNS or CLONE_NEWUSER|CLONE_NEWNS fails with EPERM, so a command can mount neither tmpfs nor a FUSE
filesystem of its own (bgj_b55b315a7eb0, section `unshare`). The command's capability sets are `a80405fb`
(CAP_SYS_ADMIN absent from the effective, permitted and bounding sets), NoNewPrivs 1.

**What refuses it is the chroot, not PR_CAPBSET_DROP** (bgj_f6115bfc1810, section `unshare-why`). The same probe,
run three ways:

| Started as | CLONE_NEWNS | CLONE_NEWUSER \| CLONE_NEWNS, then mount tmpfs, bind, proc, FUSE (`/dev/fuse`) inside |
|---|---|---|
| (a) pods/exec: CAP_SYS_ADMIN, not chrooted | allowed; all four mounts succeed | allowed; all four mounts succeed |
| (b) v1's own command helper (`orbit-sandbox-init __exec`, `dropPrivileges()`: CAP_SYS_ADMIN out of the bounding and inheritable sets, ambient cleared, no_new_privs) **chrooted to the Pod's own `/`** | EPERM | **allowed**: the child has the full capability set in its new user namespace (CapEff and CapBnd `000001ffffffffff`, NoNewPrivs 1) and all four mounts succeed |
| (c) a v1 command: the same helper, chrooted to the rootfs | EPERM | EPERM |

gVisor applies Linux's rule that a chrooted process may not create a user namespace; (b) and (c) differ only in
that. So today's "a command cannot mount" rests on the chroot in `enterSandbox`, and the
`unix.Prctl(unix.PR_CAPBSET_DROP, unix.CAP_SYS_ADMIN, ...)` at `src/sandbox-init/exec.go:96` does not by itself
guarantee it.

**What a "yes" means for the PR_CAPBSET_DROP at exec.go:96.** The bounding set limits capabilities in the
sandbox's initial user namespace only. A process that can create a user namespace gets a full capability set
there whatever its parent's bounding set, and no_new_privs does not stop that, as (b) shows. Were a command able
to unshare (for example if commands were one day entered by pivot_root or a mount namespace instead of chroot),
the drop would no longer keep it from mounting: it could mount tmpfs, proc, bind mounts and its own FUSE
filesystem inside its namespace. Mounts in a child mount namespace do not propagate to the sandbox's own (not
measured here, since case (c) mounted nothing), so this is not by itself a way out of the sandbox, but it would break the design's
statement that a command cannot mount once the capability leaves its bounding set (sandbox-design.md §12, the
gVisor spike's "Chroot" bullet), and it widens the gVisor surface a command reaches (user namespaces, FUSE).
For the owner to decide: whether v1 should say this in the design and pin it with a spec (EPERM from `unshare
-Ur` in a command), or close it independently of the chroot (a seccomp filter in the helper refusing
CLONE_NEWUSER), or leave it as is. Nothing was changed. This was tested in the lab only; .3 was not probed.

## Workloads through the latency-injected prototype

__WORKLOADS__

## Jobs

__JOBS__
