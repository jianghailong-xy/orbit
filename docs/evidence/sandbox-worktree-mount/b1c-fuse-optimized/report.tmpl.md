# Spike B1c: the optimized mount daemon as a prototype, at the Cloud and the registered-Mac latency profiles

Task 358hiRICMe7MLqguVoNw2, project "Sandboxes v1.1: read-write FUSE mount" (358PU8RxnXDoPhasViBLG).
Run on 2026-12-04 between 09:40Z and @@END@@ in the k3s lab (managed-runner lab VM `orbit-mr-lab` on the HPC host),
never on .3. It follows the spec in §6.9 of `docs/sandbox-worktree-mount-plan.md` (v3 part 2). Every job id below is
an Orbit `bg_run` job of this task's session; its output is stored with it. This file is rendered by `tables.py` from
`results.jsonl` (one JSON line per run, with the job that made it), so every figure in a table is a recorded run.

@@SUMMARY@@

## 1. What was built

Spike code, under `docs/evidence/sandbox-worktree-mount/b1c-fuse-optimized/`, nothing in `src/`:

| Part | What it is |
| --- | --- |
| `b1cfs/` | The daemon of §6.3.4–§6.3.8, on go-fuse's raw API, started in the sandbox from pods/exec with its stdin and stdout as the stream. The tree (every entry, loaded by TREE at mount) and a contents cache answer lookups, attributes, listings and reads locally. BULKREAD fetches a directory's small files on the first miss in it; large files are read in 1 MiB chunks with 8 MiB of read-ahead. The change stream (CHANGE, TRUST, BARRIER) keeps the tree current; the freshness rule (PING every 250 ms, answers only from a view at most 750 ms old) holds requests when the stream is slow or stalled. t_k is 1 s. Every change (CREATE, WRITE, SETATTR, UNLINK, RENAME, MKDIR, SYMLINK, open with O_TRUNC) is one round trip, answered to gVisor only after the runner's reply: variant **D**, the design. `-variant W1` and `-variant W2` are the two write-behind relaxations of §6.8.4, measured in §8 only. |
| `b1crunner/` | A stand-in for the runner's file server and mount client, on the lab VM. It starts the daemon with `kubectl exec -i` (the same pods/exec path as v1), and serves a real directory tree: one `openat2` walk per path (no symlinks, beneath the root), mutating requests applied in order with the id table of §6.4.2, an inotify watcher on every directory (events coalesced, CHANGE at most 10 ms after the event, a drain before each PONG and BARRIER, TRUST off and a rescan on overflow), and §4's bounds (1,000 operations/s with a burst of 2,000; 64 MiB/s written; 128 MiB/s read). |
| The link model (`b1crunner/link.go`) | §6.9's: between the stand-in and `kubectl exec`, each direction is one ordered byte stream with a fixed one-way delay of half the round trip and a throughput limit. Pipelined messages overlap; bulk transfers pay for their bytes; small requests queue behind them. It can stall both ways and cut. |
| `wire/` | The frame format both ends share: a fixed header (type, op, flags, id, floor, seq), frames of at most 1 MiB with a MORE flag. |
| `b1cprobe/` | The measuring tool: the runner-side writer and the sandbox-side watcher for staleness, the per-request cost loop, the clock check, an `mmap` probe. |
| `b1c.py`, `tables.py`, `setup.sh`, `labfacts.sh`, `w/` | The harness (one JSON line per run), this report's tables, the lab setup, and the workload scripts. |

Not built, because no measurement here depends on it: the reattach handshake and its MAC (§6.5), OPEN/READY, MODE,
the local directories of §6.2.2, CANCEL for mutating requests (a non-mutating request is abandoned on interrupt), and
the 40-byte header (the prototype's is 32 bytes).

## 2. The lab and the method

**runsc.** `runsc version release-20261123.2`, spec 1.2.1; `/etc/containerd/runsc.toml` holds `[runsc_config]` and a
comment only, so every flag is this release's default (systrap platform, directfs, `-network sandbox`; FUSE is always
on), the same as B1b and as .3. The running sandbox's argv adds only log options and the Pod's CPU and memory
limits. Job **bgj_d726b6f7f5d6** prints the version, the file, containerd's runtime entry, the sandbox's argv, the
Pod's security context and the NetworkPolicy. Nothing about gVisor, the RuntimeClass or the NetworkPolicy was changed,
and nothing on .3 was touched or read.

**The sandbox** is B1b's, unchanged in shape (`../b1b-fuse-gvisor/k8s/run.yaml`, from v1's `buildSandboxRunPod`):
RuntimeClass `gvisor`, read-only root, the PVC whole at `/.orbit/vol` (XFS on Ceph RBD), PID 1 `orbit-sandbox-init
serve`, the rootfs `golang:1.26.11`, in its own namespace `b1c-spike` (the v1 project's seccomp lab spec uses B1b's)
carrying a copy of v1's sandbox NetworkPolicy. The daemon runs where v1's `ctl` runs (pods/exec: CAP_SYS_ADMIN,
outside the chroot); every workload runs as a v1 command (`ctl run`: CAP_SYS_ADMIN dropped, no_new_privs, chrooted),
and sees the mount at `/mnt/worktree`.

**The tree** behind the mount is a copy of this repository's worktree with its `node_modules`
(107,510 entries, 8,980 directories, 3.8 GB on disk; the daemon's whole tree arrives as 5.8 MB) plus B1b's Go package (`pkg/`, vendored), on the lab VM's disk.

**The profiles.** 0 (no injected delay: the lab's own `kubectl exec` path, about 1 to 2 ms per round trip), 1, 10, 50
and 150 ms with no rate limit, and B1a's two measured profiles:

| Profile | Round trip (B1a's p95) | Runner to sandbox | Sandbox to runner |
| --- | --- | --- | --- |
| Cloud session | 22.08 ms | 33.8 MB/s | 47.7 MB/s |
| Registered Mac | 36.06 ms | 46.9 MB/s | 28.9 MB/s |

The injected delay and rate sit in series with the lab's real exec path, so each profile is slightly worse than its
name.

**The workloads** are B1b's, run by B1b's scripts where they exist:

1. `grep -r 'func ' pkg/vendor/golang.org/x/sys/unix | wc -l` (322 files; 6,232 matching lines every time).
2. `go build` of B1b's package with its sources on the mount. **How caches and binaries stay off the mount:** gVisor
   refuses `mmap` of a FUSE file (B1b), and `cmd/go` maps its cache. So `GOCACHE` is left at its default
   (`/root/.cache/go-build`, on the sandbox's volume) and the binary is written with `-o /root/b1c-out/init`, also on
   the volume; `GOFLAGS=-mod=vendor`, so no module cache is read. The cache is removed before every run, so every run
   compiles everything. A second row writes the binary to the mount instead (`-o out/init`), reported and not judged.
3. 5,000 small files: `for i in $(seq 5000); do echo "$i" > "f$i"; done`.
4. One 500 MB sequential write: `dd if=/dev/zero of=big bs=1M count=500 conv=fsync`.

`grep` and `go build` run cold (the first run after the mount reports ready: the tree loaded, no contents) and warm
(again on the same mount); thresholds are judged on the cold runs. Every row is a fresh mount. Caps are B1b's: 25× the
baseline, at least 60 s, at most 900 s; a capped workload is also run to completion (cap 900 s) where that says more.

**The baseline** is the same workload on the sandbox's own volume in the same Pod, run immediately before each run
through the mount (after one untimed run of it), so each ratio compares runs minutes apart on a shared host:

{{baseline}}

**The host was shared and short of memory**, and that shaped the method. The first design runs (10:11Z to 10:30Z)
showed stalls of up to 13 s in a single round trip at 0 ms. The cause was the lab VM itself: up to 4.5 GB of its 6 GB
sat in the host's swap while other sessions' builds and test suites ran (host load 40 to 75 on 24 CPUs, 15 GB of RAM,
24 GB in swap). Those rows are kept in `attic/results-under-swap.jsonl` and used nowhere. From 10:30Z the VM's
service could not be swapped and had a CPU weight, for the length of the spike only (`systemctl set-property --runtime
orbit-mr-lab.service MemorySwapMax=0 CPUWeight=400`; the unit is transient and went with the VM when the lab was
stopped). Every run records the host's load and memory pressure before and after, and waits up to 4 minutes for the
host's memory pressure to fall below 25% before it starts. The absolute times are still those of a busy host; each
ratio is between runs minutes apart.

**The lab VM was killed once.** At 11:49Z the host ran out of memory when another service started, and its OOM killer
took the lab VM, which the lab marks as the first to go. One run was in flight (W1, the 500 MB write at 1 ms); its
failed row is in `attic/results-vm-killed.jsonl` and used nowhere. The VM was booted again with the lab's own
`start.sh` (job **bgj_66bbecb59c72**), the Pod recreated from the same manifest on its kept volume, and the lab facts
read again (job **bgj_c5a224f7a745**: the same runsc release, file and Pod shape). Everything queued behind the kill
was stopped and queued again; the rows before and after are told apart by their job ids (§12).

## 3. Cloud sessions: the four workloads against 5× (B1c.3)

Variant D, the design, at B1a's Cloud p95. Three fresh mounts per workload (job **bgj_7280a66566a3**); the small-file
workload again with a 900 s cap (job **bgj_9a3968018a98**). In every row F6 holds as designed: each change reached the
program only after the runner had applied it and replied.

{{cloud}}

- **`go build` is within 5×**, at about the volume's own time: 4 BULKREADs and 1 READ bring every source the build
  reads (7.0 MB), and the other 11,800 requests are answered in the sandbox.
- **`grep -r` misses 5×.** It takes about 0.4 s. A second run on the same mount, with no round trip at all, already
  takes 0.12 s (3.8×): about 3,000 requests pass through gVisor to the daemon and back at about 30 µs each (§9.1).
  The cold run adds the wait for the package's contents: 6.8 MB at 33.8 MB/s is 0.20 s, before any round trip. So
  the cold run cannot be under about 0.3 s at this profile's throughput, whatever the daemon does; 5× of this lab's
  0.03 s baseline is 0.15 s. Against B1b's baseline for the same command (0.076 s) the same 0.41 s is 5.4×.
- **5,000 small files miss by two orders of magnitude**: 364 s to completion. Each file costs three round trips, not
  the two the plan counted (§6), at 23 to 24 ms each, one after another.
- **The 500 MB write misses, narrowly here**: 25.3 s. Each of the 500 WRITEs took 47.5 ms (p50): the 22 ms round trip
  plus 1 MiB at 47.7 MB/s (22 ms). gVisor sends the next WRITE only after the last is answered, so the 500 round trips
  cannot overlap. The plan predicted 22 s. The ratio depends on the baseline more than on the mount: the volume took
  1.9 to 9.9 s for the same write over the eleven paired runs (median 4.18 s, so 6.1×); against B1b's median (2.51 s)
  it is 10×.

## 4. Registered Mac: the four workloads against 20× (B1c.4)

Variant D at B1a's Mac p95, three fresh mounts per workload (job **bgj_7280a66566a3**), the small-file workload again
with a 900 s cap (job **bgj_9a3968018a98**). F6 holds as designed in every row.

{{mac}}

- **`grep -r`, `go build` and the 500 MB write are within 20×.** The write's 500 WRITEs took 75.4 ms each (36 ms and
  1 MiB at 28.9 MB/s).
- **5,000 small files miss**: three round trips a file at 37.6 ms each.

## 5. The design at 0, 1, 10, 50 and 150 ms, beside B1b (B1c.2)

Variant D with no rate limit, one mount per workload (job **bgj_8a999d022ba0**). B1b's column is its per-operation
prototype (every FUSE request one round trip) from B1b's `results.tsv`; B1b had no 0 ms run.

{{profiles}}

- Reading no longer depends on the latency in any way that matters: `go build` stays at the volume's time at every
  latency, where B1b's failed or was capped; `grep -r` cold goes from 0.17 s to 0.60 s between 0 and 150 ms (three round
  trips), where B1b took 4.2 s at 1 ms.
- At 0 ms the small files and the write are held by §4's bounds, not by the link: 15,000 operations at 1,000 a second
  with a burst of 2,000 (the limiter held requests for 1.6 s; the rest is 0.7 ms a round trip through the lab's exec
  path), and 500 MiB at 64 MiB/s (held 1.8 s).
- Small files scale with three round trips a file, and the write with one round trip a MiB: 80 s at 150 ms.

## 6. Round trips per operation, before and after

**Per request.** Every row of §6.8.2's first table held: LOOKUP, GETATTR, ACCESS, OPEN, FLUSH, RELEASE, OPENDIR,
READDIR and RELEASEDIR cost no round trip (a warm `grep -r` is about 3,000 requests and none), READ none once the
contents are held, and each of CREATE, SETATTR, WRITE, MKDIR, UNLINK and FSYNC exactly one. WRITE arrives 1 MiB at a
time, as B1b found.

**Per workload.**

{{roundtrips}}

**What F6 still guarantees, per workload.** In D nothing about F6 is relaxed:

| Workload | Changes it makes through the mount | What the program can rely on |
| --- | --- | --- |
| `grep -r` | none | Nothing to guarantee on the write side. What it reads is at most as old as §7's bound. |
| `go build`, cache and binary on the volume | none (the second row writes the binary through the mount: 160 WRITEs) | As above; with the binary on the mount, each WRITE returned after the runner had written those bytes. |
| 5,000 small files | CREATE, SETATTR and WRITE per file | When `echo` returns, the file and its bytes are on the runner, or the call failed with the runner's error. At a cut link, no call had returned success for a change the runner had not applied (§8.2). |
| 500 MB write | 500 WRITEs and an FSYNC | Each `write(2)` returned after the runner wrote its 1 MiB; `fsync` returned after the runner's `fsync`. |

At-most-once is the runner's id table (§6.4.2), which the stand-in keeps as specified; resending after a reattach was
not built (§1), so the prototype shows "never answered before applied" and does not show "never applied twice".

**The third round trip.** For `echo x > f` gVisor sends CREATE with `O_TRUNC` among its flags and then a SETATTR that
sets the size to 0 (`valid=0x8`, no file handle), then the WRITE. The plan counted CREATE and WRITE. The SETATTR
carries no information the daemon lacks: the CREATE it just sent made or truncated that file, and the runner answered
with its attributes. A daemon can answer that one SETATTR itself and stay inside F6 (the truncation it asks for was
applied and acknowledged as part of the CREATE): the first SETATTR on a node after this daemon's own CREATE with
`O_TRUNC`, asking only for size 0, while the node's size is 0 and its attributes are still those of the CREATE's
reply. Measured with `-elide-create-trunc` (job **bgj_7696bb66ac9d**):

{{elide}}

It is a third off, and nowhere near a threshold. It is not in the plan; it is offered as a change inside F6.

@@BODY2@@

@@MID@@

## 11. Departures from §6.9, and what this report does not show

- **The Pod has 2 GiB, not v1's 4 GiB**: the lab's node has 2.65 GiB allocatable. The contents budget (1/16 of the
  Pod) was therefore 128 MiB, and "half" 64 MiB. No workload came near either (§9.4).
- **The baseline is paired, not three fixed runs.** §6.9 asks for three runs on the volume. With the host as it was
  (§2), each mount run is preceded by its own warmed volume run instead; the first three-run baseline is shown beside
  the paired median in §2. Ratios use the paired median.
- **The 0 to 150 ms rows are one mount each**; the Cloud and Mac rows are three mounts each.
- **A fixed delay at B1a's p95.** Every round trip pays the p95, which is worse than a real link, whose median is
  lower. The injected delay sits on top of the lab's own exec path (PING measured 23.7 ms at the Cloud profile and
  37.6 ms at the Mac profile, for 22.08 and 36.06 injected).
- **The Mac profile is the Mac's link, not the Mac.** The runner's side is the Linux stand-in at the Mac's round trip
  and throughput. FSEvents' delay, APFS and the Mac's disk are not in any figure here; RUN-MAC's spec measures the
  first (§6.3.8).
- **The stand-in is not the runner.** It follows §6.7's walk, order and bounds, on the lab VM's disk. Its apply time
  per request is in every figure, but the product's file server may cost more or less.
- **Not built** (§1): reattach and resend, the handshake, MODE, local directories as a feature (the bind mount they
  rest on is probed in §9.6). So nothing here measures a reattach, and "applied at most once" after a resend is not
  shown.
- **A busy, shared host.** Absolute times carry its noise; the paired baselines are the control. The volume's own
  500 MB write ranged from 1.9 to 9.9 s.
- **Its own namespace.** The Pod runs in `b1c-spike`, not B1b's `b1b-spike`, which the v1 project's seccomp lab spec
  uses. The Pod's shape, the RuntimeClass and the NetworkPolicy are B1b's.

## 12. Jobs

Every measuring job, as `results.jsonl` records them (the command is `python3 b1c.py` with the arguments and
environment shown):

{{jobs}}

Other jobs of this session:

| Job | What it did |
| --- | --- |
| `bgj_3f1ec9fdac19` | Booted the lab VM (`scripts/managed-runner/lab/`), which was stopped. |
| `bgj_aae715f3d492` | Copied the tree to the lab VM and counted it (107,510 entries, 8,980 directories; the package: 322 files). |
| `bgj_7406d7242dcc` | `setup.sh pod` and `setup.sh bins`: the namespace, the volume, the rootfs, the Pod, the binaries. |
| `bgj_55a373a15ed7` | The first baseline: each workload three times on the volume. |
| `bgj_d726b6f7f5d6` | `labfacts.sh`: the runsc release and flags, the sandbox's argv, the Pod, the NetworkPolicy, the node. |
| `bgj_aebb73d24920`, `bgj_f8c328cc5cca` | The first design runs, made while the lab VM sat in the host's swap. Stopped; their rows are in `attic/results-under-swap.jsonl` and no table uses them. |
| `bgj_d850cf609a0c`, `bgj_3686d0a4dda0`, `bgj_b671a7127735` | Queued and stopped before they ran; queued again under the ids above. |
| `bgj_44738407c8e3` | A dry run of the harness on the host's own Linux (`B1C_LOCAL`), no sandbox; evidence of nothing. |
| `bgj_50c10578537d` | Pushed the watcher that records when each call was made (§7), then stopped on the kit's checksum line, since fixed, before measuring anything. |
| `bgj_66bbecb59c72` | Booted the lab VM again after the host's OOM killer took it at 11:49Z. |
| `bgj_c5a224f7a745` | Recreated the Pod on its kept volume, pushed the same binaries, and ran `labfacts.sh` again. |
| `bgj_0a931d8c392e`, `bgj_d958633d2473`, `bgj_f2028366f45e`, `bgj_7f3a66bada7c` | Queued behind the run the kill interrupted; stopped before they measured anything, and queued again under the ids above. |

