# Spike B1c: the optimized mount daemon as a prototype, at the Cloud and the registered-Mac latency profiles

Task 358hiRICMe7MLqguVoNw2, project "Sandboxes v1.1: read-write FUSE mount" (358PU8RxnXDoPhasViBLG).
Run on 2026-12-04 between 09:40Z and 13:05Z in the k3s lab (managed-runner lab VM `orbit-mr-lab` on the HPC host),
never on .3. It follows the spec in §6.9 of `docs/sandbox-worktree-mount-plan.md` (v3 part 2). Every job id below is
an Orbit `bg_run` job of this task's session; its output is stored with it. This file is rendered by `tables.py` from
`results.jsonl` (one JSON line per run, with the job that made it), so every figure in a table is a recorded run.

## Summary

**What was run.** The daemon of v3 part 2 as a prototype (§1), with a stand-in for the runner and a model of the
link, in the lab only, under gVisor `release-20261123.2` with every runsc flag at its default (§2). B1b's four
workloads, each beside the same workload on the sandbox's own volume. B1a's Mac p95 was available, so both profiles
were measured.

**Against the thresholds.** Variant D, the design: F6 exactly as designed. The full tables are §3 (Cloud) and §4
(Mac); 0 to 150 ms beside B1b is §5.

| Workload | On the volume | Cloud p95 (22.08 ms), threshold 5× | Mac p95 (36.06 ms), threshold 20× |
| --- | --- | --- | --- |
| `grep -r` over one package, cold | 0.03 s | 0.41 s, 13.3×: **miss** | 0.38 s, 12.2×: within |
| `go build`, cache and binary on the volume | 8.71 s | 11.5 s, 1.3×: within | 8.4 s, 1.0×: within |
| 5,000 small files | 0.26 s | 364 s, about 1,400×: **miss** | 570 s, about 2,200×: **miss** |
| 500 MB sequential write | 3.24 s | 25.3 s, 7.8×: **miss** | 38.6 s, 11.9×: within |

- **Reading is fixed by the architecture; writing is bound by F6.** At 1 ms, where B1b took 4.2 s for `grep -r`,
  failed `go build` and did not finish 5,000 files in 60 s, this daemon takes 0.17 s, 9.7 s and 41 s (§5).
- **Round trips** (§6): `grep -r` about 2,800 in B1b, 3 here cold and none warm; `go build` one per request in B1b,
  5 here; a created file 9 to 10 in B1b, **3** here (the plan counted 2: gVisor adds a SETATTR after CREATE, which
  the daemon could answer itself inside F6, for 2); the large write 8 per MiB in B1b, 1 here.
- **F6** (§6, §8.2): D answers a change only after the runner has applied it. With the link cut mid-run, four
  times, no request had been answered that the runner had not applied. Resending after a reattach was not built, so
  "applied at most once" after a resend is not shown.
- **Staleness** (§7): the largest measured is **1,024 ms**, a `stat` of a changed file (gVisor keeps attributes for
  t_k, 1 s). The design's bound is 2 s. `read` and `open` saw changes within 34 ms. Measured at the Cloud and Mac
  profiles; not at 1 to 150 ms (below).
- **Write-behind, which relaxes F6 and needs the owner's decision; it is not the design** (§8). W1 (writes
  answered ahead within an open file) brings the Cloud write to 15.3 s, which is 4.7× of this lab's baseline and
  6.1× of B1b's, and does nothing for small files. W2 (every change answered ahead) brings 5,000 small files to
  13 s at every profile, where the runner's 1,000 operations a second hold it, and to 2.1 to 2.2 s with that bound
  raised: about 8×, inside the Mac's 20× and outside the Cloud's 5×. At a cut link W1 had reported 7 MiB written
  that was not, and W2 779 to 950 changes.
- **For the owner, before build tasks are filed** (§10): three Cloud misses and one Mac miss under F6, and no
  variant measured brings 5,000 small files within 5× at the Cloud profile.

**What limits these figures** (§2, §11). The host was shared and short of memory: its OOM killer took the lab VM
three times, and the third ended the measuring. Not measured for that reason: staleness at 1, 10, 50 and 150 ms
(at 0 ms only single changes). Ratios stand on volume baselines that moved between 1.7 and 9.9 s for the large
write; where a verdict depends on the baseline, the text says so. The Mac profile is the Mac's link (B1a's round
trip and throughput) on a Linux stand-in, not a Mac.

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

| Workload on the sandbox's own volume | Runs beside a mount run | Median (the baseline used) | Range | The first 3 runs, before the lab VM was protected from the host's swap | B1b's median (range) |
| --- | --- | --- | --- | --- | --- |
| `grep -r` over one package | 19 | 0.03 s | 0.03 s to 0.04 s | 0.24 s (0.07 s to 0.37 s) | 0.08 s (0.04 s to 0.21 s) |
| `go build`, sources in the same directory, cache and binary on the volume | 15 | 8.71 s | 7.67 s to 12.30 s | 12.23 s (10.94 s to 26.05 s) | 8.99 s (8.66 s to 13.40 s) |
| `go build`, binary written beside the sources (cache on the volume) | 11 | 9.30 s | 7.20 s to 13.51 s | 12.39 s (11.12 s to 13.69 s) | - |
| 5,000 small files | 27 | 0.26 s | 0.19 s to 0.96 s | 0.51 s (0.50 s to 0.73 s) | 0.37 s (0.30 s to 0.40 s) |
| 500 MB sequential write | 25 | 3.24 s | 1.73 s to 9.91 s | 4.83 s (3.45 s to 5.08 s) | 2.51 s (1.50 s to 2.96 s) |

**The host was shared and short of memory**, and that shaped the method. The first design runs (10:11Z to 10:30Z)
showed stalls of up to 13 s in a single round trip at 0 ms. The cause was the lab VM itself: up to 4.5 GB of its 6 GB
sat in the host's swap while other sessions' builds and test suites ran (host load 40 to 75 on 24 CPUs, 15 GB of RAM,
24 GB in swap). Those rows are kept in `attic/results-under-swap.jsonl` and used nowhere. From 10:30Z the VM's
service could not be swapped and had a CPU weight, for the length of the spike only (`systemctl set-property --runtime
orbit-mr-lab.service MemorySwapMax=0 CPUWeight=400`; the unit is transient and went with the VM). Every run records the host's load and memory pressure before and after, and waits up to 4 minutes for the
host's memory pressure to fall below 25% before it starts. The absolute times are still those of a busy host; each
ratio is between runs minutes apart.

**The lab VM was killed three times.** At 11:49Z, at 12:31Z and at 13:04:54Z the host ran out of memory, and its
OOM killer took the lab VM, which the lab marks as the first to go; keeping the VM out of swap had made it the
largest thing the host could not move. One run was in flight each time (W1's 500 MB write at 1 ms; `go build` warm
at t_k 5 s; the staleness bursts at 0 ms); the rows written as it died are in `attic/results-vm-killed.jsonl` and
used nowhere. **The third kill ended the measuring**: the VM was not booted a fourth time, and what was still
queued is named in §11. After each of the first two kills the VM was booted again with the
lab's own `start.sh` and the Pod recreated from the same manifest on its kept volume (jobs **bgj_66bbecb59c72** and
**bgj_c5a224f7a745**, which pushed the same binaries and read the lab facts again: the same runsc release, file and
Pod shape; then **bgj_89631aedf626**, after which the binaries already on the volume and on the VM's disk were used
as they were). After the second kill the VM was allowed 2 GB of swap (`MemorySwapMax=2G`) and booted only once the host
had 6.5 GB available; it then sat with about 2 GB in swap until the third kill, 23 minutes later. Every run records how much of
the VM was in swap when it started. Everything queued behind a kill was stopped and queued again; rows before and
after are told apart by their job ids (§12).

**Which build each row ran.** From 10:55Z every row records the checksums of the daemon and the stand-in, read
where they run, and of the probe. The stand-in is one build throughout (`f17d39963534`). The daemon is
`272e50486952` from 10:56Z to the end. Before that it was `07426eb6c4c9`, the daemon of commit `1db0f62038` (rebuilt
from that commit and compared): the first four rows of **bgj_8a999d022ba0** record it, and the rows of
**bgj_7280a66566a3** (§3 and §4), which ended six minutes before recording began, ran it too. The two daemons differ
in one thing, the limit of 16 BULKREADs outstanding at once, which no workload of §3 to §5 reaches (they send 4 at
most). The probe changed twice, both times in how the staleness watcher logs (§7).

## 3. Cloud sessions: the four workloads against 5× (B1c.3)

Variant D, the design, at B1a's Cloud p95. Three fresh mounts per workload (job **bgj_7280a66566a3**); the small-file
workload again with a 900 s cap (job **bgj_9a3968018a98**). In every row F6 holds as designed: each change reached the
program only after the runner had applied it and replied.

| Workload | Volume: median (range) | Through the mount at the Cloud p95 (22.08 ms) | Ratio | Threshold | Result | Round trips to the runner |
| --- | --- | --- | --- | --- | --- | --- |
| `grep -r` over one package, cold | 0.03 s (0.03 s to 0.04 s, 19 runs) | 0.41 s (0.41 s to 0.44 s, 3 runs) | 13.3× | 5× = 0.15 s | **MISS** | 2 BULKREAD, 1 READ |
| `go build`, sources on the mount, cache and binary on the volume, cold | 8.71 s (7.67 s to 12.30 s, 15 runs) | 11.51 s (9.49 s to 15.55 s, 3 runs) | 1.3× | 5× = 43.55 s | **within** | 4 BULKREAD, 1 READ |
| 5,000 small files | 0.26 s (0.19 s to 0.96 s, 27 runs) | > 60 s, capped at 848 of 5000 files in each of 3 runs; to completion: 364 s (1385×) | > 228×; 1385× to completion | 5× = 1.31 s | **MISS** | 848 CREATE, 848 SETATTR, 847 WRITE, 1 MKDIR |
| 500 MB sequential write | 3.24 s (1.73 s to 9.91 s, 25 runs) | 25.30 s (25.13 s to 25.53 s, 3 runs) | 7.8× | 5× = 16.21 s | **MISS** | 500 WRITE, 1 CREATE, 1 FSYNC, 1 SETATTR |
| `grep -r` over one package, warm | 0.03 s (0.03 s to 0.04 s, 19 runs) | 0.12 s (0.10 s to 0.13 s, 3 runs) | 3.8× | - | reported, not judged | none |
| `go build`, sources on the mount, cache and binary on the volume, warm | 8.71 s (7.67 s to 12.30 s, 15 runs) | 11.43 s (10.77 s to 23.90 s, 3 runs) | 1.3× | - | reported, not judged | none |
| `go build`, binary written to the mount (cache on the volume) | 9.30 s (7.20 s to 13.51 s, 11 runs) | 14.99 s (14.15 s to 20.40 s, 3 runs) | 1.6× | - | reported, not judged | 160 WRITE, 4 BULKREAD, 2 CREATE, 1 MKDIR, 1 READ, 1 SETATTR, 1 UNLINK |

- **`go build` is within 5×**, at about the volume's own time: 4 BULKREADs and 1 READ bring every source the build
  reads (7.0 MB), and the other 11,800 requests are answered in the sandbox.
- **`grep -r` misses 5×.** It takes about 0.4 s. A second run on the same mount, with no round trip at all, already
  takes 0.12 s (3.8×): about 3,000 requests pass through gVisor to the daemon and back at about 30 µs each (§9.1).
  The cold run adds the wait for the package's contents: 6.8 MB at 33.8 MB/s is 0.20 s, before any round trip. So
  the cold run cannot be under about 0.3 s at this profile's throughput, whatever the daemon does; 5× of this lab's
  0.03 s baseline is 0.15 s. Against B1b's baseline for the same command (0.076 s) the same 0.41 s is 5.4×, a miss
  too, by less.
- **5,000 small files miss by two orders of magnitude**: 364 s to completion. Each file costs three round trips, not
  the two the plan counted (§6), at 23 to 24 ms each, one after another.
- **The 500 MB write misses, narrowly here**: 25.3 s. Each of the 500 WRITEs took 47.5 ms (p50): the 22 ms round trip
  plus 1 MiB at 47.7 MB/s (22 ms). gVisor sends the next WRITE only after the last is answered, so the 500 round trips
  cannot overlap. The plan predicted 22 s. The ratio depends on the baseline more than on the mount, and it is a
  miss against each: the volume took 1.7 to 9.9 s for the same write over its 25 paired runs (median 3.24 s, so
  7.8×); against the three volume runs made just before these three mounts (4.0 to 4.3 s) it is 5.8× to 6.4×;
  against B1b's median (2.51 s) it is 10×.

## 4. Registered Mac: the four workloads against 20× (B1c.4)

Variant D at B1a's Mac p95, three fresh mounts per workload (job **bgj_7280a66566a3**), the small-file workload again
with a 900 s cap (job **bgj_9a3968018a98**). F6 holds as designed in every row.

| Workload | Volume: median (range) | Through the mount at the Mac p95 (36.06 ms) | Ratio | Threshold | Result | Round trips to the runner |
| --- | --- | --- | --- | --- | --- | --- |
| `grep -r` over one package, cold | 0.03 s (0.03 s to 0.04 s, 19 runs) | 0.38 s (0.36 s to 0.38 s, 3 runs) | 12.2× | 20× = 0.62 s | **within** | 2 BULKREAD, 1 READ |
| `go build`, sources on the mount, cache and binary on the volume, cold | 8.71 s (7.67 s to 12.30 s, 15 runs) | 8.44 s (7.62 s to 8.71 s, 3 runs) | 1.0× | 20× = 174 s | **within** | 4 BULKREAD, 1 READ |
| 5,000 small files | 0.26 s (0.19 s to 0.96 s, 27 runs) | > 60 s, capped at 509 of 5000 files in each of 3 runs; to completion: 570 s (2168×) | > 228×; 2168× to completion | 20× = 5.26 s | **MISS** | 509 CREATE, 509 SETATTR, 508 WRITE, 1 MKDIR |
| 500 MB sequential write | 3.24 s (1.73 s to 9.91 s, 25 runs) | 38.62 s (38.55 s to 40.40 s, 3 runs) | 11.9× | 20× = 64.84 s | **within** | 500 WRITE, 1 CREATE, 1 FSYNC, 1 SETATTR |
| `grep -r` over one package, warm | 0.03 s (0.03 s to 0.04 s, 19 runs) | 0.10 s (0.09 s to 0.10 s, 3 runs) | 3.2× | - | reported, not judged | none |
| `go build`, sources on the mount, cache and binary on the volume, warm | 8.71 s (7.67 s to 12.30 s, 15 runs) | 9.00 s (8.42 s to 9.48 s, 3 runs) | 1.0× | - | reported, not judged | none |
| `go build`, binary written to the mount (cache on the volume) | 9.30 s (7.20 s to 13.51 s, 11 runs) | 15.15 s (14.85 s to 15.58 s, 3 runs) | 1.6× | - | reported, not judged | 160 WRITE, 4 BULKREAD, 2 CREATE, 1 MKDIR, 1 READ, 1 SETATTR, 1 UNLINK |

- **`grep -r`, `go build` and the 500 MB write are within 20×.** The write's 500 WRITEs took 75.4 ms each (36 ms and
  1 MiB at 28.9 MB/s). Its 38.6 s is 11.9× of the volume's median, 15× of B1b's, and 4.1× to 9.0× of the volume
  runs made just before each mount (the volume itself took 4.3 to 9.9 s then).
- **5,000 small files miss**: 570 s to completion, three round trips a file at 37.6 ms each.

## 5. The design at 0, 1, 10, 50 and 150 ms, beside B1b (B1c.2)

Variant D with no rate limit, one mount per workload (job **bgj_8a999d022ba0**). B1b's column is its per-operation
prototype (every FUSE request one round trip) from B1b's `results.tsv`; B1b had no 0 ms run.

| Workload | Injected round trip | B1c, the design (ratio to the volume) | Round trips to the runner | B1b, per-operation prototype |
| --- | --- | --- | --- | --- |
| `grep -r` over one package, cold | 0 ms | 0.17 s (5.6×) | 2 BULKREAD, 1 READ | not run |
| `grep -r` over one package, cold | 1 ms | 0.17 s (5.3×) | 2 BULKREAD, 1 READ | 4.21 s (55×) |
| `grep -r` over one package, cold | 10 ms | 0.17 s (5.6×) | 2 BULKREAD, 1 READ | 29.3 s (385×) |
| `grep -r` over one package, cold | 50 ms | 0.32 s (10.4×) | 2 BULKREAD, 1 READ | > 60 s, capped |
| `grep -r` over one package, cold | 150 ms | 0.60 s (19.4×) | 2 BULKREAD, 1 READ | > 60 s, capped |
| `grep -r` over one package, warm | 0 ms | 0.08 s (2.6×) | none | not run |
| `grep -r` over one package, warm | 1 ms | 0.09 s (2.9×) | none | - |
| `grep -r` over one package, warm | 10 ms | 0.08 s (2.6×) | none | - |
| `grep -r` over one package, warm | 50 ms | 0.09 s (3.0×) | none | - |
| `grep -r` over one package, warm | 150 ms | 0.08 s (2.6×) | none | - |
| `go build`, sources on the mount, cache and binary on the volume, cold | 0 ms | 8.53 s (1.0×) | 4 BULKREAD, 1 READ | not run |
| `go build`, sources on the mount, cache and binary on the volume, cold | 1 ms | 9.66 s (1.1×) | 4 BULKREAD, 1 READ | failed; 37.5 s (4.5×) with goindex=0 |
| `go build`, sources on the mount, cache and binary on the volume, cold | 10 ms | 11.89 s (1.4×) | 4 BULKREAD, 1 READ | failed; capped at 209 s with goindex=0 |
| `go build`, sources on the mount, cache and binary on the volume, cold | 50 ms | 9.39 s (1.1×) | 4 BULKREAD, 1 READ | capped at 225 s |
| `go build`, sources on the mount, cache and binary on the volume, cold | 150 ms | 9.40 s (1.1×) | 4 BULKREAD, 1 READ | capped at 225 s |
| `go build`, sources on the mount, cache and binary on the volume, warm | 0 ms | 9.91 s (1.1×) | none | not run |
| `go build`, sources on the mount, cache and binary on the volume, warm | 1 ms | 10.64 s (1.2×) | none | - |
| `go build`, sources on the mount, cache and binary on the volume, warm | 10 ms | 9.81 s (1.1×) | none | - |
| `go build`, sources on the mount, cache and binary on the volume, warm | 50 ms | 9.34 s (1.1×) | none | - |
| `go build`, sources on the mount, cache and binary on the volume, warm | 150 ms | 10.36 s (1.2×) | none | - |
| `go build`, binary written to the mount (cache on the volume) | 0 ms | 9.34 s (1.0×) | 160 WRITE, 4 BULKREAD, 2 CREATE, 2 READ, 1 MKDIR, 1 SETATTR, 1 UNLINK | not run |
| `go build`, binary written to the mount (cache on the volume) | 1 ms | 13.28 s (1.4×) | 160 WRITE, 4 BULKREAD, 2 CREATE, 1 MKDIR, 1 READ, 1 SETATTR, 1 UNLINK | - |
| `go build`, binary written to the mount (cache on the volume) | 10 ms | 10.09 s (1.1×) | 160 WRITE, 4 BULKREAD, 2 CREATE, 1 MKDIR, 1 READ, 1 SETATTR, 1 UNLINK | - |
| `go build`, binary written to the mount (cache on the volume) | 50 ms | 17.05 s (1.8×) | 160 WRITE, 4 BULKREAD, 2 CREATE, 1 MKDIR, 1 READ, 1 SETATTR, 1 UNLINK | - |
| `go build`, binary written to the mount (cache on the volume) | 150 ms | 35.78 s (3.8×) | 160 WRITE, 4 BULKREAD, 2 CREATE, 1 MKDIR, 1 READ, 1 SETATTR, 1 UNLINK | - |
| 5,000 small files | 0 ms | 13.03 s (49.5×) | 5,000 CREATE, 5,000 SETATTR, 5,000 WRITE, 1 MKDIR | not run |
| 5,000 small files | 1 ms | 41.22 s (157×) | 5,000 CREATE, 5,000 SETATTR, 5,000 WRITE, 1 MKDIR | > 60 s, capped at 4,021 of 5,000 (> 164×) |
| 5,000 small files | 10 ms | > 60 s, capped at 1779 of 5000 files (> 228×) | 1,779 CREATE, 1,778 SETATTR, 1,778 WRITE, 1 MKDIR | > 60 s, capped at 614 of 5,000 |
| 5,000 small files | 50 ms | > 60 s, capped at 382 of 5000 files (> 228×) | 382 CREATE, 382 SETATTR, 381 WRITE, 1 MKDIR | > 60 s, capped at 130 of 5,000 |
| 5,000 small files | 150 ms | > 60 s, capped at 131 of 5000 files (> 228×) | 131 CREATE, 130 SETATTR, 130 WRITE, 1 MKDIR | > 60 s, capped at 41 of 5,000 |
| 500 MB sequential write | 0 ms | 6.96 s (2.1×) | 500 WRITE, 1 CREATE, 1 FSYNC, 1 SETATTR | not run |
| 500 MB sequential write | 1 ms | 6.85 s (2.1×) | 500 WRITE, 1 CREATE, 1 FSYNC, 1 SETATTR | 8.21 s (3.3×) |
| 500 MB sequential write | 10 ms | 8.33 s (2.6×) | 500 WRITE, 1 CREATE, 1 FSYNC, 1 SETATTR | 44.9 s (17.9×) |
| 500 MB sequential write | 50 ms | 29.06 s (9.0×) | 500 WRITE, 1 CREATE, 1 FSYNC, 1 SETATTR | > 63 s, capped at 161 MB |
| 500 MB sequential write | 150 ms | 80.27 s (24.8×) | 500 WRITE, 1 CREATE, 1 FSYNC, 1 SETATTR | > 63 s, capped at 53 MB |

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

| Workload | Before: B1b | The plan's prediction (§6.8.2) | After: B1c, measured |
| --- | --- | --- | --- |
| `grep -r` (322 files, 6.8 MB) | about 2,800: one per FUSE request | 1 to 2 cold, 0 warm | cold: 3 (2 BULKREAD, 1 READ) for 2,949 FUSE requests; warm: 0 |
| `go build` (cache and binary on the volume) | one per FUSE request (failed at 1 ms; 37.5 s with goindex=0) | a few per package directory | cold: 5 (4 BULKREAD, 1 READ) for 11,807 FUSE requests; warm: 0 |
| 5,000 small files, per file created | 9 to 10 (about 47,500 in all) | 2: CREATE, WRITE (10,000 in all) | 3.00 per file (5,000 CREATE, 5,000 SETATTR, 5,000 WRITE, 1 MKDIR for 5,000 files); 10.0 FUSE requests per file |
| 500 MB write, per MiB written | 8 (128 KiB WRITEs: 4,000 in all) and FSYNC | 1 (1 MiB WRITEs: 500 in all) and FSYNC | 1.00 per MiB (500 WRITE, 1 CREATE, 1 FSYNC, 1 SETATTR) |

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

| Profile | D as gVisor sends it: 3 round trips a file | Round trips | D with the repeated truncate answered from the CREATE's reply: 2 a file | Round trips |
| --- | --- | --- | --- | --- |
| 1 ms | 41.22 s (157×) | 5,000 CREATE, 5,000 SETATTR, 5,000 WRITE, 1 MKDIR | 28.52 s (108×) | 5,000 CREATE, 5,000 WRITE, 1 MKDIR; 5,000 SETATTR answered from the CREATE's reply |
| Cloud p95 (22.08 ms) | 364 s (1385×) | 5,000 CREATE, 5,000 SETATTR, 5,000 WRITE, 1 MKDIR | 238 s (904×) | 5,000 CREATE, 5,000 WRITE, 1 MKDIR; 5,000 SETATTR answered from the CREATE's reply |
| Mac p95 (36.06 ms) | 570 s (2168×) | 5,000 CREATE, 5,000 SETATTR, 5,000 WRITE, 1 MKDIR | 383 s (1455×) | 5,000 CREATE, 5,000 WRITE, 1 MKDIR; 5,000 SETATTR answered from the CREATE's reply |

It is a third off, and nowhere near a threshold. It is not in the plan; it is offered as a change inside F6.

## 7. Staleness: the measured bound (B1c.7)

**How it was measured.** A writer on the runner's side (the lab VM, writing straight into the served directory)
changes files and logs when each change finished. In the sandbox, as v1 commands, one watcher per way of looking
polls every millisecond and logs every change of what it sees: `stat` (lstat by name), the directory's listing,
`read` (pread on descriptors opened beforehand) and `open` (open, read, close). Each watcher has files of its own,
because an open refreshes what a later stat of the same file sees. The two clocks are compared in §9.1.

Two times are kept for each change. **Staleness** is the last call *made after* the change had finished on the
runner that still got the state before it. The second is the last old answer to *come back*, whenever its call was
made: a call made before the change and held by the daemon may return the old state later, which is an answer to a
question asked before the change, not a stale one.

**The result, at the Cloud and Mac profiles (every part except the stalled link) and for single changes at 0 ms**
(the full table is §13). Staleness at 1, 10, 50 and 150 ms was queued last and was not measured: the third kill
came during the run at 0 ms (§2).

| The sandbox looks by | Largest staleness measured | Latest an old answer came back | Latest first new answer (bursts and single changes) | The design's bound |
| --- | --- | --- | --- | --- |
| stat | 1,024 ms (Mac p95 (36.06 ms), once, modify, seen by stat) | 1,024 ms (Mac p95 (36.06 ms), once, modify, seen by stat) | 1,026 ms (Mac p95 (36.06 ms), once, modify, seen by stat) | 2 s: the view's 750 ms, t_k and the stream |
| list | 572 ms (Cloud p95 (22.08 ms), overflow, create, seen by list) | 572 ms (Cloud p95 (22.08 ms), overflow, create, seen by list) | 146 ms (Mac p95 (36.06 ms), burst, create, seen by list) | 2 s |
| read | 30 ms (Mac p95 (36.06 ms), once, modify, seen by read) | 1,193 ms (Cloud p95 (22.08 ms), burst, last of 50 modify, seen by read) | 5,567 ms (Cloud p95 (22.08 ms), burst, last of 50 modify, seen by read) | 2 s (no t_k: gVisor caches no data) |
| open | 34 ms (Cloud p95 (22.08 ms), burst, create, seen by open) | 66 ms (Mac p95 (36.06 ms), once, delete, seen by open) | 2,072 ms (Mac p95 (36.06 ms), burst, create, seen by open) | 2 s |

- **The measured bound is 1,024 ms**, set by `stat`: gVisor keeps attributes for t_k (1 s) and no notice can
  shorten that (B1b.3). A changed file's size is seen at most t_k plus one delivery of the change stream after the
  change. The design's bound of 2 s was never exceeded.
- **`read` and `open` see a change within tens of milliseconds** (gVisor caches no data), once the stream's CHANGE
  has arrived: one link delay and the watcher's 10 ms.
- **The barrier works**: in 12 of 12 rounds at each profile, a command started after the barrier saw the change made
  just before it, and the barrier cost 0.41 s at the median at the Cloud profile and 0.63 s at the Mac profile, 0.68 s at most.
- **A forced inotify overflow** (the watcher held for 3 s while 20,000 files were created) was answered as designed:
  TRUST off, a rescan of the tree (1.5 s at the Cloud profile, 0.4 s at the Mac profile), TRUST on. While the stream said nothing, the daemon went on
  answering only until its view was 750 ms old, and then held requests (one request waited up to 3.8 s). The listing
  was stale by at most 572 ms.
- **A link stalled for 5 s** gave no stale answer at all: with no PONG, the daemon held every request once its view
  was 750 ms old (the oldest view it answered from was 749.99 ms) and answered when the link came back, with the new
  state. The cost is the wait: up to 4.4 s for a `stat`.
- **What the worst case would need.** The bound's two terms can add up: a file changed just after the daemon's last
  confirmed view, and just after gVisor cached its attributes, could be stale for 750 ms plus t_k, 1.75 s. No run
  here produced that; the figures above are what was observed.

**One observation is not explained.** In the first staleness job (**bgj_2d460558f11e**), whose watcher recorded only
when an answer came back, one read in the Mac burst returned old contents 1,838 ms after the file's last change.
That watcher could not tell whether the call had been made before the change. It was changed to record both times,
and the bursts were run again, twice at the Mac profile and once at the Cloud profile (**bgj_c648af36e1e3**,
**bgj_56134187245a**). In the Cloud run old contents again came back late, up to 1,193 ms after a change, each time
to a call made before the change and held behind the runner's rate bound; in none of the three runs did a `read`
made after a change get the old contents. The first run's logs were not kept, so its case is not proven to be the
same. Either way it is under 2 s.

**A finding beside the bound: reads held for seconds behind prefetch.** After 10,000 small files appeared in one
directory, the first read there started BULKREADs for the whole directory, and §4 charges BULKREAD one operation
per file. The runner's 1,000 operations a second were spent for the next several seconds (the limiter held requests
for 29 to 65 s in sum over the four burst runs), and every request that needed the runner waited behind them: the
first new contents of a changed file reached a reader up to 5.6 s after the change in the runs tabled here, and up
to 7.0 s in the two earlier ones; an `open` up to 2.1 s. None of these answers was stale; they were late. §10
proposes a change.


## 8. Write-behind: two variants that relax F6. They need the owner's decision and are not the design (B1c.10)

The misses that remain in D are round trips F6 requires: one per change, each waiting for the runner. §6.8.4 of the plan
names two relaxations, and §6.9 asks for them to be measured apart from the design. Nothing in §3 to §7 uses them.
Both keep "at most once" (the runner's id table is unchanged); what they give up is "the program is told only after
the runner applied it". Job **bgj_b617bc9bedc5**; the first row of the kind, before the lab VM was killed, is from
**bgj_07091609069b**.

- **W1**: a WRITE is answered once the daemon has queued it (up to 8 MiB ahead); `close`, `fsync` and any other
  request on that file wait for the runner. CREATE, RENAME, UNLINK and SETATTR stay as in D.
- **W2**: every change is answered once queued; `fsync` and the end of the command wait for the runner.

### 8.1 Times

Each time includes the drain: the run ends when the runner has applied everything.

| Profile | Workload | Variant | Time, drained (ratio to the volume) | Of which the runner's rate bounds held requests | What F6 still guarantees |
| --- | --- | --- | --- | --- | --- |
| 1 ms | 5,000 small files | D, the design (F6 as designed) | 41.22 s (157×) | - | a reply only after the runner applied the change |
| 1 ms | 5,000 small files | **W1: relaxes F6, needs the owner's decision** | 42.51 s (162×) | 0.0 s | a write is answered before the runner applied it; close and fsync wait, so a file closed without error is applied. An error can surface at a later write or at close. |
| 1 ms | 5,000 small files | **W2: relaxes F6, needs the owner's decision** | 13.02 s (49.5×) | 7.0 s | create, write and close are answered before the runner applied them; only fsync and the end of the command wait. A failure surfaces after the program moved on, or to no one. |
| 1 ms | 5,000 small files | **W2 with the runner's 1,000 operations/s bound raised to 10,000: relaxes F6, needs the owner's decision** | 2.21 s (8.4×) | 0.0 s | create, write and close are answered before the runner applied them; only fsync and the end of the command wait. A failure surfaces after the program moved on, or to no one. |
| 1 ms | 500 MB sequential write | D, the design (F6 as designed) | 6.85 s (2.1×) | - | a reply only after the runner applied the change |
| 1 ms | 500 MB sequential write | **W1: relaxes F6, needs the owner's decision** | 6.85 s (2.1×) | 5.4 s | a write is answered before the runner applied it; close and fsync wait, so a file closed without error is applied. An error can surface at a later write or at close. |
| 1 ms | 500 MB sequential write | **W2: relaxes F6, needs the owner's decision** | 6.85 s (2.1×) | 5.2 s | create, write and close are answered before the runner applied them; only fsync and the end of the command wait. A failure surfaces after the program moved on, or to no one. |
| 1 ms | 500 MB sequential write | **W2 with the runner's 1,000 operations/s bound raised to 10,000: relaxes F6, needs the owner's decision** | 7.47 s (2.3×) | 3.2 s | create, write and close are answered before the runner applied them; only fsync and the end of the command wait. A failure surfaces after the program moved on, or to no one. |
| Cloud p95 (22.08 ms) | 5,000 small files | D, the design (F6 as designed) | 364 s (1385×) | - | a reply only after the runner applied the change |
| Cloud p95 (22.08 ms) | 5,000 small files | **W1: relaxes F6, needs the owner's decision** | 355 s (1349×) | 0.0 s | a write is answered before the runner applied it; close and fsync wait, so a file closed without error is applied. An error can surface at a later write or at close. |
| Cloud p95 (22.08 ms) | 5,000 small files | **W2: relaxes F6, needs the owner's decision** | 13.04 s (49.6×) | 6.7 s | create, write and close are answered before the runner applied them; only fsync and the end of the command wait. A failure surfaces after the program moved on, or to no one. |
| Cloud p95 (22.08 ms) | 5,000 small files | **W2 with the runner's 1,000 operations/s bound raised to 10,000: relaxes F6, needs the owner's decision** | 2.19 s (8.3×) | 0.0 s | create, write and close are answered before the runner applied them; only fsync and the end of the command wait. A failure surfaces after the program moved on, or to no one. |
| Cloud p95 (22.08 ms) | 500 MB sequential write | D, the design (F6 as designed) | 25.13 s (7.8×) | - | a reply only after the runner applied the change |
| Cloud p95 (22.08 ms) | 500 MB sequential write | **W1: relaxes F6, needs the owner's decision** | 15.30 s (4.7×) | 0.0 s | a write is answered before the runner applied it; close and fsync wait, so a file closed without error is applied. An error can surface at a later write or at close. |
| Cloud p95 (22.08 ms) | 500 MB sequential write | **W2: relaxes F6, needs the owner's decision** | 11.50 s (3.5×) | 0.0 s | create, write and close are answered before the runner applied them; only fsync and the end of the command wait. A failure surfaces after the program moved on, or to no one. |
| Cloud p95 (22.08 ms) | 500 MB sequential write | **W2 with the runner's 1,000 operations/s bound raised to 10,000: relaxes F6, needs the owner's decision** | 11.24 s (3.5×) | 0.0 s | create, write and close are answered before the runner applied them; only fsync and the end of the command wait. A failure surfaces after the program moved on, or to no one. |
| Mac p95 (36.06 ms) | 5,000 small files | D, the design (F6 as designed) | 570 s (2168×) | - | a reply only after the runner applied the change |
| Mac p95 (36.06 ms) | 5,000 small files | **W1: relaxes F6, needs the owner's decision** | 571 s (2169×) | 0.0 s | a write is answered before the runner applied it; close and fsync wait, so a file closed without error is applied. An error can surface at a later write or at close. |
| Mac p95 (36.06 ms) | 5,000 small files | **W2: relaxes F6, needs the owner's decision** | 13.06 s (49.7×) | 6.7 s | create, write and close are answered before the runner applied them; only fsync and the end of the command wait. A failure surfaces after the program moved on, or to no one. |
| Mac p95 (36.06 ms) | 5,000 small files | **W2 with the runner's 1,000 operations/s bound raised to 10,000: relaxes F6, needs the owner's decision** | 2.11 s (8.0×) | 0.0 s | create, write and close are answered before the runner applied them; only fsync and the end of the command wait. A failure surfaces after the program moved on, or to no one. |
| Mac p95 (36.06 ms) | 500 MB sequential write | D, the design (F6 as designed) | 38.55 s (11.9×) | - | a reply only after the runner applied the change |
| Mac p95 (36.06 ms) | 500 MB sequential write | **W1: relaxes F6, needs the owner's decision** | 18.34 s (5.7×) | 0.0 s | a write is answered before the runner applied it; close and fsync wait, so a file closed without error is applied. An error can surface at a later write or at close. |
| Mac p95 (36.06 ms) | 500 MB sequential write | **W2: relaxes F6, needs the owner's decision** | 19.52 s (6.0×) | 0.0 s | create, write and close are answered before the runner applied them; only fsync and the end of the command wait. A failure surfaces after the program moved on, or to no one. |
| Mac p95 (36.06 ms) | 500 MB sequential write | **W2 with the runner's 1,000 operations/s bound raised to 10,000: relaxes F6, needs the owner's decision** | 22.58 s (7.0×) | 0.0 s | create, write and close are answered before the runner applied them; only fsync and the end of the command wait. A failure surfaces after the program moved on, or to no one. |

- **W1 brings the 500 MB write to the Cloud line and does nothing for small files.** The Cloud write falls from
  25 s to 15.3 s, near the cost of the bytes alone (500 MiB at 47.7 MB/s is 11 s). That is 4.7× of this lab's
  median baseline (3.24 s; the line is at 16.2 s) and 6.1× of B1b's (2.51 s; 12.6 s): within or outside 5×
  according to the baseline, one run. The Mac write falls from 38.6 s to 18.3 s (500 MiB at 28.9 MB/s is 18.1 s). Small files are unchanged, because each file's CREATE still waits for the
  runner and its `close` waits for its WRITE.
- **W2 takes the link out of the small files, and the runner's rate bound takes its place.** 13.0 s at 1 ms, at the
  Cloud profile and at the Mac profile alike: 15,000 operations against §4's 1,000 a second with a burst of 2,000
  (the bound held requests for 6.7 to 7.0 s of it).
- **With that bound raised to 10,000 a second, W2 creates the 5,000 files in 2.1 to 2.2 s: about 8×.** That is
  inside the Mac's 20× and still outside the Cloud's 5× (1.3 s). What is left is not the link: 50,000 FUSE requests
  pass through gVisor to the daemon (§9.1) in those 2.1 s. Raising §4's bound is a second decision of its own.
- **No variant measured here brings 5,000 small files within 5× at the Cloud profile.**

### 8.2 What the program had been told when the link was cut

The link was cut once, mid-run (1.5 s into the small files, 3.0 s into the write), and the daemon's count of changes
it had answered with success was compared with the runner's count of changes applied:

| Profile | Workload | Variant | Link | Mutating requests at the cut | On the runner afterwards |
| --- | --- | --- | --- | --- | --- |
| Cloud p95 (22.08 ms) | 5,000 small files | D, the design | cut after 1.5 s | answered to the sandbox 56; applied on the runner 56; answered but not applied 0; applied but not yet answered 0 | 19 of 5000 files on the runner |
| Cloud p95 (22.08 ms) | 500 MB sequential write | D, the design | cut after 3.0 s | answered to the sandbox 62; applied on the runner 62; answered but not applied 0; applied but not yet answered 0 | 62914560 bytes on the runner |
| Cloud p95 (22.08 ms) | 5,000 small files | **W1: relaxes F6, needs the owner's decision** | cut after 1.5 s | answered to the sandbox 73; applied on the runner 73; answered but not applied 0; applied but not yet answered 0 | 24 of 5000 files on the runner |
| Cloud p95 (22.08 ms) | 500 MB sequential write | **W1: relaxes F6, needs the owner's decision** | cut after 3.0 s | answered to the sandbox 150; applied on the runner 143; answered but not applied 7; applied but not yet answered 0 | 147849216 bytes on the runner |
| Cloud p95 (22.08 ms) | 5,000 small files | **W2: relaxes F6, needs the owner's decision** | cut after 1.5 s | answered to the sandbox 11718; applied on the runner 10768; answered but not applied 950; applied but not yet answered 0 | 3589 of 5000 files on the runner |
| Cloud p95 (22.08 ms) | 500 MB sequential write | **W2: relaxes F6, needs the owner's decision** | cut after 3.0 s | answered to the sandbox 121; applied on the runner 114; answered but not applied 7; applied but not yet answered 0 | 117440512 bytes on the runner |
| Mac p95 (36.06 ms) | 5,000 small files | D, the design | cut after 1.5 s | answered to the sandbox 44; applied on the runner 45; answered but not applied 0; applied but not yet answered 1 | 15 of 5000 files on the runner |
| Mac p95 (36.06 ms) | 500 MB sequential write | D, the design | cut after 3.0 s | answered to the sandbox 41; applied on the runner 41; answered but not applied 0; applied but not yet answered 0 | 40894464 bytes on the runner |
| Mac p95 (36.06 ms) | 5,000 small files | **W1: relaxes F6, needs the owner's decision** | cut after 1.5 s | answered to the sandbox 41; applied on the runner 41; answered but not applied 0; applied but not yet answered 0 | 14 of 5000 files on the runner |
| Mac p95 (36.06 ms) | 500 MB sequential write | **W1: relaxes F6, needs the owner's decision** | cut after 3.0 s | answered to the sandbox 92; applied on the runner 85; answered but not applied 7; applied but not yet answered 0 | 87031808 bytes on the runner |
| Mac p95 (36.06 ms) | 5,000 small files | **W2: relaxes F6, needs the owner's decision** | cut after 1.5 s | answered to the sandbox 13655; applied on the runner 12876; answered but not applied 779; applied but not yet answered 0 | 4292 of 5000 files on the runner |
| Mac p95 (36.06 ms) | 500 MB sequential write | **W2: relaxes F6, needs the owner's decision** | cut after 3.0 s | answered to the sandbox 97; applied on the runner 89; answered but not applied 8; applied but not yet answered 0 | 91226112 bytes on the runner |

- **D: nothing answered that was not applied**, in all four runs. In one run the runner had applied one request
  whose reply the cut destroyed; the program had not been told, and the resend after a reattach is what the id table
  is for (§6.4.2).
- **W1: 7 WRITEs** (7 MiB) of the large file had been reported written and were not on the runner. For small files
  nothing was lost, since each `close` waited.
- **W2: 779 to 950 creates, truncates and writes** had been reported done and were not on the runner, and 7 to
  8 MiB of the large file. (The W2 runs here had the runner's operation bound at 10,000 a second; at 1,000 the queue
  behind the bound, and so the loss, would be larger.)

What a program can no longer rely on is §6.8.4's list: under W1 an error arrives at `close` or `fsync`, or never
for a program that ignores `close`; under W2 a refused create or rename cannot reach the call that made it, and
after a lost runner the session is told how many changes it was promised and did not get.

## 9. The other items of §6.9

### 9.1 What a request the daemon answers itself costs, and t_k (B1c.1)

At profile 0, a v1 command walks 2,000 files whose contents the daemon already holds (jobs **bgj_b5b8bc0acdaf**,
whose later parts the second kill cut off, and **bgj_278a71564fce**):

| Probe at 0 ms | Result |
| --- | --- |
| 2,000 files on the mount, contents already held | pass 0: 2000 files; lstat 81.3 us each (again at once: 50.1 us); open+read+close 137.5 us each |
| 2,000 files on the mount, contents already held | pass 0: 2000 files; lstat 76.2 us each (again at once: 47.1 us); open+read+close 131.0 us each |
| 2,000 files on the mount, contents already held | pass 0: 2000 files; lstat 88.4 us each (again at once: 65.6 us); open+read+close 135.3 us each |
| 2,000 files on the volume | pass 0: 2000 files; lstat 42.4 us each (again at once: 13.9 us); open+read+close 368.6 us each | pass 1: 2000 files; lstat 15.7 us each (again at once: 16.8 us); open+read+close 51.4 us each | pass 2: 2000 files; lstat 11.3 us each (again at once: 11.8 us); open+read+close 43.4 us each |
| runner clock against the sandbox's | runner clock minus sandbox clock: between -1.388 ms and -1.152 ms (30 creates) |

- **c is about 30 µs a request, and almost none of it is the daemon.** An `lstat` that reaches the daemon costs 76 to
  88 µs; the same `lstat` repeated at once, which gVisor answers from its own t_k cache without asking, 47 to 66 µs;
  on the volume 11 to 16 µs. The daemon's own handler takes under a microsecond a request (its counters); the rest
  is gVisor carrying the request to another process and back. An open, read and close of a held file costs 131 to
  137 µs through the mount and 43 to 51 µs on the volume.
- **c does not decide `grep -r` at the plan's baseline, and does at this lab's.** §6.8.3 allowed c up to 40 µs for a
  cold `grep -r` within 5× of B1b's 0.076 s. The warm run, which is nothing but c, takes 0.08 to 0.12 s for about
  2,600 to 3,300 requests. But the volume's own `grep -r` took 0.03 s in these runs, so the warm run alone is 3× to
  4× before the first byte crosses the link (§3).
- **The clocks agree to about a millisecond**: the runner's side ran 1.2 to 1.4 ms behind the sandbox's, so the
  staleness figures of §7 carry an error of that size.

The requests of each workload by opcode, with t_k at 1 s and at 5 s (5 s: job **bgj_278a71564fce**):

| Workload at 0 ms | FUSE requests with t_k = 1 s | Time | FUSE requests with t_k = 5 s | Time |
| --- | --- | --- | --- | --- |
| `grep -r` over one package, cold | 2,949: ACCESS 673, GETATTR 645, LOOKUP 328, READ 327, FLUSH 322, RELEASE 322, OPEN 322 | 0.17 s | 2,949: ACCESS 673, GETATTR 645, LOOKUP 328, READ 327, FLUSH 322, RELEASE 322, OPEN 322 | 0.16 s |
| `grep -r` over one package, warm | 2,629: ACCESS 673, GETATTR 646, READ 327, FLUSH 322, RELEASE 322, OPEN 322, READDIR 5 | 0.08 s | 2,620: ACCESS 673, GETATTR 644, READ 327, FLUSH 322, RELEASE 322, OPEN 322, READDIR 5 | 0.08 s |
| `go build`, cold | 11,790: ACCESS 8,083, READ 803, LOOKUP 707, RELEASE 577, OPEN 577, FLUSH 575, GETATTR 425 | 8.53 s | 11,780: ACCESS 8,083, READ 803, LOOKUP 702, RELEASE 577, OPEN 577, FLUSH 575, GETATTR 420 | 8.02 s |
| `go build`, warm | 12,134: ACCESS 8,083, READ 803, GETATTR 769, LOOKUP 707, RELEASE 577, OPEN 577, FLUSH 575 | 9.91 s | 12,011: ACCESS 8,083, READ 803, GETATTR 712, LOOKUP 641, RELEASE 577, OPEN 577, FLUSH 575 | 8.21 s |
| 5,000 small files | 50,057: ACCESS 15,011, FLUSH 10,000, RELEASE 5,000, LOOKUP 5,000, SETATTR 5,000, CREATE 5,000, WRITE 5,000 | 13.03 s | 50,057: ACCESS 15,011, FLUSH 10,000, RELEASE 5,000, LOOKUP 5,000, SETATTR 5,000, CREATE 5,000, WRITE 5,000 | 13.04 s |
| 500 MB sequential write | 510: WRITE 500, ACCESS 3, FLUSH 2, RELEASE 1, LOOKUP 1, SETATTR 1, FSYNC 1 | 6.96 s | 510: WRITE 500, ACCESS 3, FLUSH 2, RELEASE 1, LOOKUP 1, SETATTR 1, FSYNC 1 | 7.87 s |

- **t_k at 5 s changes nothing**: the same requests arrive, to within the noise of a few GETATTRs and LOOKUPs. What
  gVisor keeps for t_k (attributes and entries) is asked for once per file in these workloads, and what dominates is
  not cached at any t_k: ACCESS (a quarter of `grep -r`'s requests and two thirds of `go build`'s), OPEN, READ, FLUSH
  and RELEASE. **t_k stays 1 s**; raising it would raise the staleness bound (§7) and buy nothing here.

### 9.2 Without BULKREAD (B1c.5)

The same daemon with `-no-bulkread`: each file's contents come by their own READ, one after another, as gVisor asks
(job **bgj_08495ff678b0**).

| Profile | Workload | With BULKREAD | Round trips | Without (one READ per file) | Round trips |
| --- | --- | --- | --- | --- | --- |
| Cloud p95 (22.08 ms) | `grep -r` over one package, cold | 0.41 s (0.41 s to 0.44 s, 3 runs) (13.3×) | 2 BULKREAD, 1 READ | 8.89 s (287×) | 322 READ |
| Cloud p95 (22.08 ms) | `grep -r` over one package, warm | 0.12 s (0.10 s to 0.13 s, 3 runs) (3.8×) | none | 0.11 s (3.6×) | none |
| Cloud p95 (22.08 ms) | `go build`, cold | 11.51 s (9.49 s to 15.55 s, 3 runs) (1.3×) | 4 BULKREAD, 1 READ | 17.36 s (2.0×) | 339 READ |
| Cloud p95 (22.08 ms) | `go build`, warm | 11.43 s (10.77 s to 23.90 s, 3 runs) (1.3×) | none | 7.64 s (0.9×) | none |
| Mac p95 (36.06 ms) | `grep -r` over one package, cold | 0.38 s (0.36 s to 0.38 s, 3 runs) (12.2×) | 2 BULKREAD, 1 READ | 12.63 s (408×) | 322 READ |
| Mac p95 (36.06 ms) | `grep -r` over one package, warm | 0.10 s (0.09 s to 0.10 s, 3 runs) (3.2×) | none | 0.12 s (4.0×) | none |
| Mac p95 (36.06 ms) | `go build`, cold | 8.44 s (7.62 s to 8.71 s, 3 runs) (1.0×) | 4 BULKREAD, 1 READ | 21.77 s (2.5×) | 340 READ |
| Mac p95 (36.06 ms) | `go build`, warm | 9.00 s (8.42 s to 9.48 s, 3 runs) (1.0×) | none | 8.62 s (1.0×) | none |

BULKREAD is what makes the cold `grep -r` possible at all: 0.4 s against 9 to 13 s. `go build` reads 340 files and
spends most of its time compiling, so it loses 6 to 13 s rather than a multiple. Warm runs are the same either way,
as they must be. The directory read-ahead of §6.3.7 stands as designed; the fallback (a background prefetch of small
files after the tree) is not needed for these workloads, and §7 shows what an unbounded prefetch does to the
runner's operation budget.

### 9.3 max_write (B1c.6)

The 500 MB write with the daemon offering gVisor a max_write of 128 KiB, 512 KiB and 1 MiB (job
**bgj_08495ff678b0**; the 1 MiB rows are §3's and §4's):

| Profile | max_write | 500 MB write (ratio) | WRITE round trips | WRITE sizes gVisor sent | One WRITE: p50 / p95 / max ms | So 1 MiB costs, at the p50 |
| --- | --- | --- | --- | --- | --- | --- |
| Cloud p95 (22.08 ms) | 128 KiB | 121 s (37.3×) | 4000 | 128 KiB × 4,000 | 27.1 / 29.4 / 709 | 217 ms |
| Cloud p95 (22.08 ms) | 512 KiB | 56.95 s (17.6×) | 1000 | 512 KiB × 1,000 | 36.5 / 101.9 / 1,846 | 73 ms |
| Cloud p95 (22.08 ms) | 1024 KiB | 25.13 s (7.8×) | 500 | 1024 KiB × 500 | 47.3 / 53.4 / 187 | 47 ms |
| Mac p95 (36.06 ms) | 128 KiB | 174 s (53.8×) | 4000 | 128 KiB × 4,000 | 42.7 / 43.7 / 382 | 342 ms |
| Mac p95 (36.06 ms) | 512 KiB | 59.17 s (18.3×) | 1000 | 512 KiB × 1,000 | 57.3 / 62.0 / 139 | 115 ms |
| Mac p95 (36.06 ms) | 1024 KiB | 38.55 s (11.9×) | 500 | 1024 KiB × 500 | 75.4 / 77.0 / 115 | 75 ms |

- **gVisor honours each value and sends exactly that size**, so a smaller max_write only multiplies the round trips:
  1 MiB costs one round trip at 1 MiB, two at 512 KiB and eight at 128 KiB, and gVisor sends them one after another.
  At the Cloud profile a MiB costs 47 ms, 73 ms and 217 ms; at the Mac profile 75 ms, 115 ms and 342 ms.
- **1 MiB stands.** The fallback of §6.10 (512 KiB in one frame) would make the large write half as slow again.
- The 512 KiB run at the Cloud profile met a stalling host (WRITEs of up to 1.8 s against a median of 36.5 ms), so
  its total (57 s, where 1,000 WRITEs at the median are 36.5 s) says less than its median. It was queued again
  (job **bgj_6efe1c4bf0ca**) and the third kill came first.

### 9.4 The tree's load, memory and the contents budget (B1c.8)

| Profile | Tree load: median (range) over the mounts | After grep: RSS / heap, MiB | After go build | After 5,000 files | After the 500 MB write | Pod peak, MiB |
| --- | --- | --- | --- | --- | --- | --- |
| 0 ms | 1.4 s (0.3 to 1.8) | 99.91 / 72.89 | 100.57 / 74.71 | 129.6 / 63.17 | 106.71 / 52.43 | 1102 |
| 1 ms | 1.4 s (0.2 to 2.0) | 96.18 / 66.51 | 103.13 / 76.09 | 133.77 / 91.64 | 113.28 / 77.69 | 1102 |
| 10 ms | 1.3 s (0.3 to 2.4) | 98.64 / 72.31 | 108.41 / 83.14 | 126.73 / 55.01 | 106.8 / 56.4 | 1102 |
| 50 ms | 0.3 s (0.3 to 1.6) | 99.02 / 63.34 | 102.05 / 76.77 | 114.64 / 52.6 | 116.04 / 57.83 | 1102 |
| 150 ms | 0.4 s (0.4 to 1.5) | 98.9 / 73.73 | 103.75 / 70.49 | 118.08 / 70.51 | 115.08 / 81.99 | 1102 |
| Cloud p95 (22.08 ms) | 0.4 s (0.3 to 1.8) | 99.79 / 72.89 | 108.31 / 81.33 | 129.06 / 65.16 | 108.34 / 75.16 | 1102 |
| Mac p95 (36.06 ms) | 1.3 s (0.3 to 3.6) | 101.83 / 75.33 | 102.28 / 74.51 | 117.91 / 77.95 | 113.89 / 68.67 | 1102 |

- **The tree** (107,510 entries) arrives as 5.8 MB and loads in 0.2 to 3.6 s; the spread is the host, not the
  profile (the 150 ms rows are among the fastest). The mount is not ready before it, so this is the mount's start-up
  cost on a tree of this size.
- **The daemon** holds about 100 MiB after reading workloads and up to 134 MiB after 5,000 creates, with the tree and
  the contents the workloads touched (at most 7 MB): 50 to 90 MiB of heap, so between 0.5 and 0.9 KiB an entry.
- **The Pod's peak** was 1,102 MiB of its 2 GiB, set by `go build` and its cache on the volume, not by the daemon.

The contents budget at the default (1/16 of this Pod: 128 MiB), at half, and at 8 MiB, which is small enough to
evict: `grep -rc import` over `src/apiserver/src`, cold and again, at the Cloud profile (job **bgj_08495ff678b0**):

| Contents budget | Run | Time | Round trips | Reads answered from the cache | Contents held | Evictions | Daemon RSS, MiB |
| --- | --- | --- | --- | --- | --- | --- | --- |
| 128 MiB | cold | 4.36 s | 60 BULKREAD, 8 READ | 2,876 of 2,940 (98%) | 53.3 MiB | 0 | 175.39 |
| 128 MiB | warm | 0.58 s | none | 2,932 of 2,932 (100%) | 53.3 MiB | 0 | 175.73 |
| 64 MiB | cold | 3.90 s | 60 BULKREAD, 8 READ | 2,876 of 2,940 (98%) | 53.3 MiB | 0 | 162.27 |
| 64 MiB | warm | 0.63 s | none | 2,932 of 2,932 (100%) | 53.3 MiB | 0 | 172.61 |
| 8 MiB | cold | 3.86 s | 60 BULKREAD, 8 READ | 2,876 of 2,940 (98%) | 7.6 MiB | 2539 | 144.8 |
| 8 MiB | warm | 3.89 s | 60 BULKREAD, 8 READ | 2,876 of 2,940 (98%) | 7.6 MiB | 2853 | 146.84 |

- **At the default and at half, nothing is evicted**: the cold run fetches 53 MiB in 60 BULKREADs and 8 READs, and
  the second run makes no round trip (0.6 s against 3.9 to 4.4 s). On the cold run 98% of gVisor's READs were
  already answered from contents a BULKREAD had brought ahead of them.
- **At 8 MiB the cache is too small for the workload and the second run is the first again**: 60 BULKREADs, 3.9 s,
  thousands of evictions. The budget decides nothing until the files a command reads twice no longer fit.
- So half the default budget is enough for these workloads, and the default is not shown to be needed. This Pod's
  1/16 is 128 MiB; v1's 4 GiB Pod would have 256 MiB.
- **The tree at its cap is the open point.** This prototype's tree costs about 0.5 to 0.9 KiB of heap an entry
  (first table). At §6.3.7's cap of 500,000 entries that is 250 to 450 MiB, at or over 1/16 of a 4 GiB Pod. The
  product's tree needs a tighter representation than the prototype's, or the cap follows the budget.

### 9.5 One stream for bulk and small requests (B1c.9)

`grep -r` cold beside a running 500 MB write, and a loop of `touch` beside a cold `grep -r` over a larger tree, at
both profiles, with prefetch's cap at 8 MiB and at 4 MiB (job **bgj_08495ff678b0**):

| Profile | What ran | Prefetch cap | Result | Round trips beside each other: p50 / p95 / max ms | PING: p50 / p95 / max ms | Requests held by freshness |
| --- | --- | --- | --- | --- | --- | --- |
| Cloud p95 (22.08 ms) | grep cold beside a running 500 MB write | 8 MiB | grep 0.54 s | WRITE 48 / 67 / 122; CREATE 24 / 24 / 24; BULKREAD 99 / 99 / 223 | 24 / 46 / 114 | 0 waits; oldest view answered from 275 ms |
| Cloud p95 (22.08 ms) | 40 touches beside a cold grep over src/web/src | 8 MiB | ms per touch alone 54.0, beside the grep 58.6; grep 1.91 s | CREATE 24 / 38 / 45; BULKREAD 46 / 273 / 285 | 24 / 25 / 155 | 0 waits; oldest view answered from 274 ms |
| Cloud p95 (22.08 ms) | grep cold beside a running 500 MB write | 4 MiB | grep 0.68 s | WRITE 48 / 117 / 139; CREATE 24 / 24 / 24; BULKREAD 181 / 181 / 276 | 28 / 69 / 79 | 0 waits; oldest view answered from 282 ms |
| Cloud p95 (22.08 ms) | 40 touches beside a cold grep over src/web/src | 4 MiB | ms per touch alone 52.3, beside the grep 58.3; grep 1.80 s | CREATE 24 / 69 / 128; BULKREAD 35 / 149 / 152 | 24 / 72 / 117 | 0 waits; oldest view answered from 274 ms |
| Mac p95 (36.06 ms) | grep cold beside a running 500 MB write | 8 MiB | grep 0.37 s | WRITE 76 / 78 / 168; CREATE 38 / 38 / 38; BULKREAD 108 / 108 / 178 | 40 / 74 / 79 | 0 waits; oldest view answered from 196 ms |
| Mac p95 (36.06 ms) | 40 touches beside a cold grep over src/web/src | 8 MiB | ms per touch alone 81.0, beside the grep 86.4; grep 2.67 s | CREATE 38 / 49 / 63; BULKREAD 63 / 226 / 234 | 38 / 41 / 53 | 0 waits; oldest view answered from 291 ms |
| Mac p95 (36.06 ms) | grep cold beside a running 500 MB write | 4 MiB | grep 0.48 s | WRITE 76 / 80 / 118; CREATE 38 / 38 / 38; BULKREAD 97 / 97 / 162 | 39 / 68 / 75 | 0 waits; oldest view answered from 288 ms |
| Mac p95 (36.06 ms) | 40 touches beside a cold grep over src/web/src | 4 MiB | ms per touch alone 80.3, beside the grep 91.1; grep 2.34 s | CREATE 38 / 82 / 151; BULKREAD 46 / 162 / 178 | 38 / 91 / 117 | 0 waits; oldest view answered from 286 ms |

- **A cold `grep -r` beside a running write** takes 0.54 to 0.68 s at the Cloud profile, against 0.41 s alone, and
  0.37 to 0.48 s at the Mac profile, against 0.38 s: its BULKREADs wait behind at most one 1 MiB WRITE, and the
  WRITEs' p95 rises from 54 ms to 67–117 ms (Cloud) while the package crosses.
- **A `touch` beside a cold `grep -r` over 1,502 files** costs 58 ms instead of 52 to 54 ms (Cloud) and 86 to 91 ms
  instead of 80 to 81 ms (Mac): two round trips, each occasionally behind one part of a BULKREAD's reply. The slowest
  CREATE took 45 to 151 ms.
- **Freshness held nothing.** PING's p95 was 25 to 91 ms beside the bulk transfers and no PING took more than 155 ms; the
  oldest view any answer came from was 291 ms, against the rule's 750 ms.
- **Prefetch's cap at 4 MiB buys nothing over 8 MiB** in either pair; the differences are within the noise.
- **One stream is enough at these throughputs**, and the second exec attachment of §6.10 is not needed. What does
  hold small requests for seconds is not the stream but the runner's operation bound (§7, §10).

### 9.6 What gVisor does that the plan assumes (B1c.11)

Job **bgj_278a71564fce**, at profile 0 except the first row (150 ms, so that an overlap shows):

| Probe | Run | What happened |
| --- | --- | --- |
| do requests from two processes overlap at the daemon | overlap | one create 416 ms; two processes at once 475 ms; eight at once 1381 ms; most requests in the daemon's hands at once: 3 |
| a bind mount over a directory inside the FUSE mount | bind | bind rc 0; 1; total 1; drwxr-xr-x 2 root root    6 Dec  4 12:46 .; drwxr-xr-x 2 root root 4096 Dec  4 12:46 ..; mmap ./p: ok, first bytes "\x7fELF\x02\x01\x01\x00"; run rc 0; mmap f: ok, first bytes "data\n\x00\x00\x00"; run-on-mount rc 126; mmap /mnt/worktree/package.json: function not implemented; bash: line 1: /mnt/worktree/probe/onmount: Function not implemented; command terminated with exit code 1; runner side of probe/local: marker; unbind rc 0; lazy-unmount-with-bind-attached rc 0; 0; command terminated with exit code 1 |
| a #!/bin/sh script on the mount | script | script-ran /mnt/worktree/probe/s.sh; rc 0; script-ran ./s.sh; rc 0 |
| grep with FOPEN_KEEP_CACHE on every open | cold | 0.24 s; FUSE requests 2,949 (ACCESS 673, OPEN 322, READ 327); matches 6232 |
| grep with FOPEN_KEEP_CACHE on every open | warm | 0.07 s; FUSE requests 2,620 (ACCESS 673, OPEN 322, READ 327); matches 6232 |
| grep with FOPEN_KEEP_CACHE on every open | warm again | 0.08 s; FUSE requests 2,950 (ACCESS 673, OPEN 322, READ 327); matches 6232 |
| grep with ACCESS answered ENOSYS | cold | 0.14 s; FUSE requests 2,276 (ACCESS 0, OPEN 322, READ 327); matches 6232 |
| grep with ACCESS answered ENOSYS | warm | 0.07 s; FUSE requests 1,947 (ACCESS 0, OPEN 322, READ 327); matches 6232 |
| grep with ACCESS answered ENOSYS | warm again | 0.07 s; FUSE requests 2,277 (ACCESS 0, OPEN 322, READ 327); matches 6232 |
| grep with OPEN answered ENOSYS | cold | 0.11 s; FUSE requests 1,983 (ACCESS 673, OPEN 1, READ 327); matches 6232 |
| grep with OPEN answered ENOSYS | warm | 0.07 s; FUSE requests 1,652 (ACCESS 673, OPEN 0, READ 327); matches 6232 |
| grep with OPEN answered ENOSYS | warm again | 0.08 s; FUSE requests 1,982 (ACCESS 673, OPEN 0, READ 327); matches 6232 |
| grep with all three and t_k 5 s | cold | 0.16 s; FUSE requests 1,310 (ACCESS 0, OPEN 1, READ 327); matches 6232 |
| grep with all three and t_k 5 s | warm | 0.06 s; FUSE requests 979 (ACCESS 0, OPEN 0, READ 327); matches 6232 |
| grep with all three and t_k 5 s | warm again | 0.06 s; FUSE requests 979 (ACCESS 0, OPEN 0, READ 327); matches 6232 |

- **Requests from separate processes do overlap, up to three at a time.** One create took 416 ms (three round trips
  at 150 ms), two at once 475 ms, and eight at once 1,381 ms: the daemon never held more than 3 requests. B1b saw
  requests one at a time; this is the same release with more than one process asking. So a pipelined stream helps
  parallel commands a little, and a single process not at all.
- **A bind mount over a directory inside the FUSE mount works**, set up from pods/exec as the daemon is. Inside it a
  binary runs and a file maps; on the mount itself the same binary fails with "Function not implemented" and `mmap`
  returns `ENOSYS`, as B1b found. What is written there stays on the sandbox's volume: the runner's side saw only
  the marker written before the bind. It unbinds, and a lazy unmount of the FUSE mount with the bind still attached
  succeeds and leaves nothing mounted. **The local directories of §6.8.5 can be offered.**
- **A `#!/bin/sh` script on the mount runs** (the kernel reads it; nothing is mapped). So the limit is binaries and
  `mmap`, not "nothing on the mount can be executed".
- **`FOPEN_KEEP_CACHE` does nothing**: gVisor sent the same 327 READs on every run. It keeps no file data for FUSE,
  so every read reaches the daemon and the daemon's contents cache is the only one.
- **ACCESS answered `ENOSYS` stops ACCESS**: 673 to 0, after the first. **OPEN answered `ENOSYS` stops OPEN** the same
  way (322 to 1), which the plan did not ask; RELEASE goes with it. Together with t_k at 5 s a warm `grep -r` falls
  from 2,620 requests to 979.

What that buys `grep -r` at the two profiles, with ACCESS answered `ENOSYS` (inside F6: ACCESS changes nothing, and
gVisor then checks permissions against the attributes the daemon gave it):

| Profile | grep | The design as specified | FUSE requests | ACCESS answered ENOSYS | FUSE requests | ACCESS answered ENOSYS and t_k 5 s | FUSE requests |
| --- | --- | --- | --- | --- | --- | --- | --- |
| Cloud p95 (22.08 ms) | cold | 0.41 s (0.41 s to 0.44 s, 3 runs) (13.3×) | 2,949 | 0.35 s (11.4×) | 2,276 | 0.36 s (11.5×) | 2,276 |
| Cloud p95 (22.08 ms) | warm | 0.12 s (0.10 s to 0.13 s, 3 runs) (3.8×) | 3,272 | 0.08 s (2.7×) | 2,599 | 0.07 s (2.3×) | 1,947 |
| Mac p95 (36.06 ms) | cold | 0.38 s (0.36 s to 0.38 s, 3 runs) (12.2×) | 2,949 | 0.35 s (11.2×) | 2,276 | 0.38 s (12.4×) | 2,276 |
| Mac p95 (36.06 ms) | warm | 0.10 s (0.09 s to 0.10 s, 3 runs) (3.2×) | 3,272 | 0.10 s (3.1×) | 2,599 | 0.07 s (2.2×) | 1,947 |

Warm runs gain a third. The cold runs gain 0.03 to 0.06 s and stay at about 11×: what is left is the package's bytes
at the link's rate (§3). What `access(2)` itself returns once gVisor stops asking was not examined beyond these
workloads running correctly; it needs a test before the daemon relies on it.

## 10. What this changes in the plan

Each open fork of §6.10, with what was measured:

| Fork (§6.10) | The plan's default | B1c |
| --- | --- | --- |
| The local cost per request, and t_k | t_k = 1 s | c is about 30 µs, nearly all gVisor's (§9.1). t_k at 5 s removes no requests: **t_k stays 1 s**. ACCESS answered `ENOSYS` does stop ACCESS and takes a quarter of `grep -r`'s requests and two thirds of `go build`'s; it is worth having and does not bring the cold `grep -r` within 5× (§9.6). |
| Directory read-ahead for cold reads | BULKREAD per directory | **As designed** (§9.2). No background prefetch. |
| The tree's cap and the cache budgets | 500,000 entries; 1/16 and 1/16 of the Pod | Contents: half the default evicts nothing in these workloads (§9.4), so **the default stands with room**. Tree: 107,510 entries load in 0.2 to 3.6 s and cost 0.5 to 0.9 KiB each in this prototype, so 500,000 would be 250 to 450 MiB, at or over 1/16 of a 4 GiB Pod: **the cap or the representation needs a second look**. |
| max_write | 1 MiB, in two fragments | **1 MiB stands** (§9.3): 512 KiB costs 1.5× as much per MiB and 128 KiB 4.5×. |
| The staleness bound and the freshness rule | 2 s; PING every 250 ms, a view at most 750 ms old | **Holds.** The largest staleness measured is 1,024 ms (§7); FSEvents' delay is not in it. |
| One stream for bulk and small requests; prefetch's cap | one; 8 MiB | **One stream, 8 MiB, as designed** (§9.5): beside bulk transfers a small request waits tens of milliseconds, and freshness held nothing. The second attachment is not needed. |
| Local directories | offered | **Offered**: the bind mount works and detaches with the mount (§9.6). |
| The Cloud threshold: 5× at 22.08 ms | the design under F6 | `go build` within. **Three misses**: `grep -r` cold (0.41 s, where the plan's arithmetic gives 0.37 s: 13× of this lab's baseline, 5.4× of B1b's), 5,000 small files (364 s), the 500 MB write (25.3 s). §3. |
| The Mac threshold: 20× at 36.06 ms | the design under F6 | `grep -r`, `go build` and the write within. **One miss**: 5,000 small files (570 s). §4. |
| Write-behind | not adopted: F6 holds | The owner's figures are §8. W1 brings the Cloud write to the line (15.3 s: 4.7× of this lab's baseline, 6.1× of B1b's) and does nothing for small files; W2 brings small files to the runner's own bound (13 s), and with that bound raised to 2.2 s, which is within 20× and still outside 5×. |

Findings the plan does not have:

1. **A created file costs three round trips, not two** (§6): gVisor follows a CREATE that carries `O_TRUNC` with a
   SETATTR to size 0. Answering that SETATTR from the CREATE's reply is inside F6 and takes a third off the
   small-file workload. The predictions of §6.8.3 for small files (221 s and 361 s) become 364 s and 570 s as gVisor
   sends them, and 238 s and 383 s with the SETATTR answered locally.
2. **The cold `grep -r` has a floor the daemon cannot move at the Cloud profile**: 6.8 MB at 33.8 MB/s is 0.20 s, and
   about 3,000 requests at gVisor's 30 µs are another 0.08 s. The plan's prediction (0.29 s + 2,800 c) was right in
   seconds. It misses 5× against either baseline, by very different margins: 5.4× of B1b's 0.076 s and 13× of the
   0.03 s the same command took on the volume here.
3. **BULKREAD's charge of one operation per file lets prefetch spend the session's operation budget** (§7): after
   10,000 files appeared in a directory, one read there put the runner's 1,000 operations a second in debt for
   seconds, and reads that had nothing to do with it waited up to 7.0 s for a first answer. Nothing was stale.
   Options inside the design: charge prefetch to a budget of its own, cap what one directory's first miss may ask
   for by operations and not only by bytes (10,000 small files are a few kilobytes and 10,000 operations), or let
   a request a program is waiting on go ahead of prefetch at the runner's limiter.
4. **Requests overlap only across processes, three at most** (§9.6), so the stream's pipelining cannot shorten a
   single program's sequence of changes: 5,000 creates are 15,000 round trips one after another whatever the daemon
   does. Under F6 the only ways down are fewer round trips per file (finding 1) or a shorter round trip.
5. **gVisor stops sending OPEN as well as ACCESS once each is answered `ENOSYS`** (§9.6). The daemon needs OPEN for
   `O_TRUNC` and for knowing a file is open, so this is noted and not proposed.
6. **The compound worst case of the bound** (750 ms of view plus t_k, 1.75 s) was not produced by any run; the
   largest staleness seen is 1,024 ms. The bound of 2 s stands on the arithmetic and was not approached.

What goes to the owner before build tasks are filed (project instructions; §7 C6 of the plan): the three Cloud
misses and the one Mac miss above, with §8 beside them. The figures say that F6 as it stands cannot meet 5× from a
Cloud session for many small files or for a large write, by more than two orders of magnitude for the first and by
about half for the second, and that no variant measured here brings 5,000 small files within 5× at the Cloud profile.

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
  500 MB write ranged from 1.7 to 9.9 s.
- **Not measured, because the third kill ended the measuring** (§2): staleness (B1c.7) at 1, 10, 50 and 150 ms,
  and at 0 ms everything but the single changes (bursts, the barrier, the overflow and the stalled link). The
  bound in §7 rests on the Cloud and Mac profiles. By the design's arithmetic the `stat` staleness at 150 ms is
  t_k plus one delivery, about 1.1 s; that is arithmetic, not a measurement. A second 512 KiB write at the Cloud
  profile was also not run (§9.3).
- **Not constructed**: the compound worst case of the staleness bound (§7), and any staleness under FSEvents.
- **Its own namespace.** The Pod runs in `b1c-spike`, not B1b's `b1b-spike`, which the v1 project's seccomp lab spec
  uses. The Pod's shape, the RuntimeClass and the NetworkPolicy are B1b's.

## 12. Jobs

Every measuring job, as `results.jsonl` records them (the command is `python3 b1c.py` with the arguments and
environment shown):

| Job | Run | Result rows | First row | Last row |
| --- | --- | --- | --- | --- |
| `bgj_55a373a15ed7` | baseline | 15 | 2026-12-04T10:06:40Z | 2026-12-04T10:08:25Z |
| `bgj_7280a66566a3` | `python3 b1c.py REPEAT='3' d cloud mac` | 42 | 2026-12-04T10:31:11Z | 2026-12-04T10:55:22Z |
| `bgj_8a999d022ba0` | `python3 b1c.py d 0 1ms 10ms 50ms 150ms` | 35 | 2026-12-04T10:55:29Z | 2026-12-04T11:11:13Z |
| `bgj_2d460558f11e` | `python3 b1c.py stale cloud mac` | 12 | 2026-12-04T11:11:49Z | 2026-12-04T11:18:20Z |
| `bgj_9a3968018a98` | `python3 b1c.py WORKLOADS='files' uncapped cloud mac` | 2 | 2026-12-04T11:24:38Z | 2026-12-04T11:34:15Z |
| `bgj_7696bb66ac9d` | `python3 b1c.py elide 1ms cloud mac` | 3 | 2026-12-04T11:34:51Z | 2026-12-04T11:46:25Z |
| `bgj_c648af36e1e3` | `python3 b1c.py PARTS='burst' stale mac` | 1 | 2026-12-04T11:47:28Z | 2026-12-04T11:47:28Z |
| `bgj_07091609069b` | `python3 b1c.py wb 1ms cloud mac` | 1 | 2026-12-04T11:48:53Z | 2026-12-04T11:48:53Z |
| `bgj_b617bc9bedc5` | `python3 b1c.py wb 1ms cloud mac`; `python3 b1c.py cut cloud mac` | 30 | 2026-12-04T11:59:25Z | 2026-12-04T12:23:11Z |
| `bgj_56134187245a` | `python3 b1c.py stale cloud mac` | 12 | 2026-12-04T12:23:51Z | 2026-12-04T12:30:11Z |
| `bgj_b5b8bc0acdaf` | `python3 b1c.py c`; `python3 b1c.py tk 0` | 8 | 2026-12-04T12:30:26Z | 2026-12-04T12:31:25Z |
| `bgj_278a71564fce` | `python3 b1c.py probes`; `python3 b1c.py lean cloud mac`; `python3 b1c.py tk 0` | 29 | 2026-12-04T12:46:06Z | 2026-12-04T12:48:23Z |
| `bgj_08495ff678b0` | `python3 b1c.py bulk cloud mac`; `python3 b1c.py maxwrite cloud mac`; `python3 b1c.py budget`; `python3 b1c.py interfere cloud mac` | 26 | 2026-12-04T12:48:40Z | 2026-12-04T13:03:18Z |
| `bgj_bf556cdd112c` | `python3 b1c.py stale 0 1ms 10ms 50ms 150ms` | 2 | 2026-12-04T13:03:59Z | 2026-12-04T13:04:31Z |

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
| `bgj_0a931d8c392e`, `bgj_d958633d2473`, `bgj_f2028366f45e`, `bgj_7f3a66bada7c` | Queued behind the run the first kill interrupted; stopped before they measured anything, and queued again under the ids above. |
| `bgj_89631aedf626` | Booted the lab VM a third time after the second kill at 12:31Z, with 2 GB of swap allowed, and recreated the Pod. It ended (exit 141, a closed pipe in its own status line) once the Pod reported `confined`, before pushing binaries again; those on the volume and on the VM's disk were the ones pushed before, and every row records their checksums. |
| `bgj_ba9a39228ce5`, `bgj_d080c1d1c7e4` | Queued behind the run the second kill interrupted; stopped before they measured anything, and queued again under the ids above. |
| `bgj_bf556cdd112c` | Staleness at 0, 1, 10, 50 and 150 ms. The third kill (13:04:54Z) came during its bursts at 0 ms: its two rows of single changes at 0 ms are kept (table above), the four written as the VM died are in `attic/results-vm-killed.jsonl`, and it was stopped. |
| `bgj_6efe1c4bf0ca` | A second run of the smaller max_write sizes at the Cloud profile, queued behind the staleness job; stopped before it ran. |

## 13. Appendix: every staleness measurement

One row per kind of change and way of looking, from the latest job that measured that profile and part
(**bgj_56134187245a** for Cloud and Mac, **bgj_bf556cdd112c** for the single changes at 0 ms, which is all that
job measured before the third kill). "Changes seen" counts the changes a
watcher observed; a burst's intermediate states can be skipped by a watcher that polls every millisecond, and are
then not counted. Times are in milliseconds from the moment the change finished on the runner's side.

| Profile | What the runner's side did | Change / how the sandbox looked | Changes seen | Staleness: the last call made after the change that still got the old answer, p50 / p95 / max ms | Last old answer to come back, whenever its call was made: max ms | First new answer after the change: p50 / p95 / max ms | Note |
| --- | --- | --- | --- | --- | --- | --- | --- |
| 0 ms | 300 modifies, one every 67 ms | modify, seen by open | 100 | 6.3 / 10.2 / 10.6 | 11.1 | 16.7 / 20.8 / 27.4 |  |
| 0 ms | 300 modifies, one every 67 ms | modify, seen by read | 100 | 9.1 / 10.6 / 11.4 | 11.5 | 13.6 / 16.5 / 17.5 |  |
| 0 ms | 300 modifies, one every 67 ms | modify, seen by stat | 100 | 479.9 / 935.7 / 1003.5 | 1003.5 | 487.2 / 941.4 / 1006.3 |  |
| 0 ms | 150 creates, then 150 deletes, one every 67 ms | create, seen by list | 49 | 9.4 / 10.5 / 14.0 | 14.5 | 12.3 / 15.2 / 110.7 | 1 never seen |
| 0 ms | 150 creates, then 150 deletes, one every 67 ms | create, seen by open | 50 | 4.9 / 9.8 / 10.6 | 10.7 | 17.3 / 23.8 / 123.2 |  |
| 0 ms | 150 creates, then 150 deletes, one every 67 ms | create, seen by stat | 50 | 8.1 / 10.6 / 11.5 | 11.5 | 13.4 / 16.6 / 44.5 |  |
| 0 ms | 150 creates, then 150 deletes, one every 67 ms | delete, seen by list | 50 | 9.5 / 10.5 / 17.0 | 18.4 | 12.3 / 13.9 / 20.4 |  |
| 0 ms | 150 creates, then 150 deletes, one every 67 ms | delete, seen by open | 50 | 5.9 / 10.1 / 10.4 | 10.7 | 15.7 / 20.8 / 26.5 |  |
| 0 ms | 150 creates, then 150 deletes, one every 67 ms | delete, seen by stat | 50 | 436.9 / 799.5 / 837.1 | 837.2 | 443.1 / 804.6 / 842.3 |  |
| Cloud p95 (22.08 ms) | 300 modifies, one every 67 ms | modify, seen by open | 100 | 18.3 / 21.2 / 24.2 | 24.3 | 48.4 / 53.5 / 57.8 |  |
| Cloud p95 (22.08 ms) | 300 modifies, one every 67 ms | modify, seen by read | 100 | 20.7 / 21.8 / 23.0 | 23.0 | 47.2 / 49.5 / 53.1 |  |
| Cloud p95 (22.08 ms) | 300 modifies, one every 67 ms | modify, seen by stat | 100 | 524.1 / 971.3 / 1018.9 | 1019.0 | 526.3 / 973.7 / 1021.9 |  |
| Cloud p95 (22.08 ms) | 150 creates, then 150 deletes, one every 67 ms | create, seen by list | 50 | 21.0 / 21.6 / 22.8 | 25.4 | 23.5 / 24.8 / 27.1 |  |
| Cloud p95 (22.08 ms) | 150 creates, then 150 deletes, one every 67 ms | create, seen by open | 50 | 17.5 / 21.3 / 21.8 | 21.8 | 50.7 / 57.4 / 63.7 |  |
| Cloud p95 (22.08 ms) | 150 creates, then 150 deletes, one every 67 ms | create, seen by stat | 50 | 19.3 / 21.4 / 22.1 | 22.2 | 24.0 / 27.0 / 28.3 |  |
| Cloud p95 (22.08 ms) | 150 creates, then 150 deletes, one every 67 ms | delete, seen by list | 50 | 20.9 / 21.7 / 24.1 | 24.7 | 23.5 / 25.5 / 27.3 |  |
| Cloud p95 (22.08 ms) | 150 creates, then 150 deletes, one every 67 ms | delete, seen by open | 50 | 16.7 / 20.6 / 22.1 | 23.2 | 26.4 / 33.8 / 49.5 |  |
| Cloud p95 (22.08 ms) | 150 creates, then 150 deletes, one every 67 ms | delete, seen by stat | 50 | 55.4 / 66.2 / 73.0 | 73.0 | 59.4 / 72.0 / 80.7 |  |
| Cloud p95 (22.08 ms) | bursts: 10,000 creates, 10,000 modifies of 200 files, 10,000 deletes | create, seen by list | 5000 | 17.7 / 29.8 / 35.5 | 39.9 | 38.7 / 54.6 / 61.1 |  |
| Cloud p95 (22.08 ms) | bursts: 10,000 creates, 10,000 modifies of 200 files, 10,000 deletes | create, seen by open | 200 | 6.4 / 31.6 / 33.5 | 34.2 | 172.7 / 231.2 / 237.6 |  |
| Cloud p95 (22.08 ms) | bursts: 10,000 creates, 10,000 modifies of 200 files, 10,000 deletes | create, seen by stat | 200 | 10.9 / 34.0 / 36.7 | 36.9 | 62.4 / 89.1 / 95.7 |  |
| Cloud p95 (22.08 ms) | bursts: 10,000 creates, 10,000 modifies of 200 files, 10,000 deletes | delete, seen by list | 5000 | 9.9 / 22.0 / 25.7 | 69.6 | 45.3 / 76.0 / 79.9 |  |
| Cloud p95 (22.08 ms) | bursts: 10,000 creates, 10,000 modifies of 200 files, 10,000 deletes | delete, seen by open | 200 | 0.0 / 8.8 / 20.8 | 23.7 | 94.6 / 127.4 / 129.0 |  |
| Cloud p95 (22.08 ms) | bursts: 10,000 creates, 10,000 modifies of 200 files, 10,000 deletes | delete, seen by stat | 200 | 204.4 / 285.1 / 286.2 | 286.3 | 257.3 / 325.5 / 331.9 |  |
| Cloud p95 (22.08 ms) | bursts: 10,000 creates, 10,000 modifies of 200 files, 10,000 deletes | last of 50 modify, seen by read | 100 | 0.0 / 0.0 / 0.0 | 1193.1 | 2236.6 / 5566.8 / 5566.9 |  |
| Cloud p95 (22.08 ms) | bursts: 10,000 creates, 10,000 modifies of 200 files, 10,000 deletes | last of 50 modify, seen by stat | 99 | 895.5 / 920.7 / 922.7 | 922.8 | 912.1 / 939.4 / 939.9 | 1 never seen |
| Cloud p95 (22.08 ms) | barrier before a command, 12 rounds: stat in the sandbox, change on the runner, barrier, stat | - | - | - | - | - | OK: the barrier took p50 413.9 ms, max 655.1 ms, of which the daemon waited 3972.16 ms in all for gVisor's t_k; 0 of 12 commands saw the old size after it |
| Cloud p95 (22.08 ms) | forced inotify overflow: the watcher paused 3 s, 20,000 creates and 40 modifies meanwhile | create, seen by list | 20000 | 431.9 / 556.8 / 572.2 | 572.5 | 4273.1 / 4398.0 / 4413.4 |  |
| Cloud p95 (22.08 ms) | forced inotify overflow: the watcher paused 3 s, 20,000 creates and 40 modifies meanwhile | modify, seen by open | 20 | 21.1 / 22.0 / 22.0 | 22.1 | 3884.9 / 3887.2 / 3887.2 |  |
| Cloud p95 (22.08 ms) | forced inotify overflow: the watcher paused 3 s, 20,000 creates and 40 modifies meanwhile | modify, seen by stat | 20 | 21.5 / 21.6 / 21.6 | 21.6 | 3850.2 / 3850.7 / 3850.7 |  |
| Cloud p95 (22.08 ms) | the link stalled 5 s both ways; 60 files changed on the runner 1 s into it | modify, seen by open | 20 | 0.0 / 0.0 / 0.0 | 0.0 | 3882.5 / 3883.7 / 3883.8 |  |
| Cloud p95 (22.08 ms) | the link stalled 5 s both ways; 60 files changed on the runner 1 s into it | modify, seen by read | 20 | 0.0 / 0.0 / 0.0 | 0.0 | 3878.9 / 3879.0 / 3879.0 |  |
| Cloud p95 (22.08 ms) | the link stalled 5 s both ways; 60 files changed on the runner 1 s into it | modify, seen by stat | 20 | 0.0 / 0.0 / 0.0 | 0.0 | 3853.6 / 3853.7 / 3853.7 |  |
| Mac p95 (36.06 ms) | 300 modifies, one every 67 ms | modify, seen by open | 100 | 26.1 / 28.4 / 29.2 | 29.5 | 69.4 / 73.9 / 80.1 |  |
| Mac p95 (36.06 ms) | 300 modifies, one every 67 ms | modify, seen by read | 100 | 27.8 / 29.1 / 29.9 | 29.9 | 68.3 / 70.3 / 73.6 |  |
| Mac p95 (36.06 ms) | 300 modifies, one every 67 ms | modify, seen by stat | 100 | 530.9 / 974.0 / 1024.0 | 1024.0 | 533.6 / 979.1 / 1026.3 |  |
| Mac p95 (36.06 ms) | 150 creates, then 150 deletes, one every 67 ms | create, seen by list | 50 | 28.4 / 30.5 / 31.3 | 35.7 | 32.1 / 37.8 / 41.0 |  |
| Mac p95 (36.06 ms) | 150 creates, then 150 deletes, one every 67 ms | create, seen by open | 50 | 17.7 / 26.5 / 28.3 | 28.9 | 77.6 / 93.4 / 129.7 |  |
| Mac p95 (36.06 ms) | 150 creates, then 150 deletes, one every 67 ms | create, seen by stat | 50 | 24.8 / 28.8 / 30.4 | 30.6 | 33.7 / 45.6 / 53.3 |  |
| Mac p95 (36.06 ms) | 150 creates, then 150 deletes, one every 67 ms | delete, seen by list | 50 | 28.0 / 30.6 / 32.2 | 36.3 | 31.7 / 37.8 / 40.1 |  |
| Mac p95 (36.06 ms) | 150 creates, then 150 deletes, one every 67 ms | delete, seen by open | 50 | 21.8 / 28.3 / 28.9 | 66.4 | 40.7 / 57.6 / 80.1 |  |
| Mac p95 (36.06 ms) | 150 creates, then 150 deletes, one every 67 ms | delete, seen by stat | 50 | 266.3 / 292.3 / 299.6 | 299.9 | 278.2 / 302.4 / 310.3 |  |
| Mac p95 (36.06 ms) | bursts: 10,000 creates, 10,000 modifies of 200 files, 10,000 deletes | create, seen by list | 5000 | 25.2 / 68.5 / 76.2 | 135.3 | 51.8 / 138.5 / 146.2 |  |
| Mac p95 (36.06 ms) | bursts: 10,000 creates, 10,000 modifies of 200 files, 10,000 deletes | create, seen by open | 200 | 0.0 / 0.7 / 1.6 | 1.7 | 344.9 / 2066.5 / 2072.5 |  |
| Mac p95 (36.06 ms) | bursts: 10,000 creates, 10,000 modifies of 200 files, 10,000 deletes | create, seen by stat | 200 | 0.0 / 0.0 / 0.6 | 0.8 | 50.1 / 55.8 / 58.0 |  |
| Mac p95 (36.06 ms) | bursts: 10,000 creates, 10,000 modifies of 200 files, 10,000 deletes | delete, seen by list | 5000 | 20.9 / 32.6 / 35.3 | 45.5 | 48.3 / 57.4 / 59.7 |  |
| Mac p95 (36.06 ms) | bursts: 10,000 creates, 10,000 modifies of 200 files, 10,000 deletes | delete, seen by open | 200 | 0.0 / 13.7 / 30.8 | 33.6 | 76.6 / 106.5 / 109.3 |  |
| Mac p95 (36.06 ms) | bursts: 10,000 creates, 10,000 modifies of 200 files, 10,000 deletes | delete, seen by stat | 200 | 856.2 / 870.1 / 871.6 | 871.7 | 901.8 / 938.7 / 940.2 |  |
| Mac p95 (36.06 ms) | bursts: 10,000 creates, 10,000 modifies of 200 files, 10,000 deletes | last of 50 modify, seen by read | 100 | 0.0 / 0.0 / 0.0 | 0.0 | 4175.5 / 4176.6 / 4176.7 |  |
| Mac p95 (36.06 ms) | bursts: 10,000 creates, 10,000 modifies of 200 files, 10,000 deletes | last of 50 modify, seen by stat | 100 | 883.6 / 884.1 / 911.0 | 911.1 | 896.9 / 910.2 / 931.1 |  |
| Mac p95 (36.06 ms) | barrier before a command, 12 rounds: stat in the sandbox, change on the runner, barrier, stat | - | - | - | - | - | OK: the barrier took p50 631.6 ms, max 684.3 ms, of which the daemon waited 7137.36 ms in all for gVisor's t_k; 0 of 12 commands saw the old size after it |
| Mac p95 (36.06 ms) | forced inotify overflow: the watcher paused 3 s, 20,000 creates and 40 modifies meanwhile | create, seen by list | 20000 | 166.4 / 321.8 / 336.9 | 337.2 | 3111.9 / 3267.3 / 3282.4 |  |
| Mac p95 (36.06 ms) | forced inotify overflow: the watcher paused 3 s, 20,000 creates and 40 modifies meanwhile | modify, seen by open | 20 | 0.0 / 0.0 / 0.0 | 0.0 | 2726.9 / 2734.3 / 2736.0 |  |
| Mac p95 (36.06 ms) | forced inotify overflow: the watcher paused 3 s, 20,000 creates and 40 modifies meanwhile | modify, seen by stat | 20 | 0.0 / 0.0 / 0.0 | 0.0 | 2666.4 / 2666.7 / 2666.7 |  |
| Mac p95 (36.06 ms) | the link stalled 5 s both ways; 60 files changed on the runner 1 s into it | modify, seen by open | 20 | 0.0 / 0.0 / 0.0 | 0.0 | 3885.3 / 3886.6 / 3886.7 |  |
| Mac p95 (36.06 ms) | the link stalled 5 s both ways; 60 files changed on the runner 1 s into it | modify, seen by read | 20 | 0.0 / 0.0 / 0.0 | 0.0 | 3883.5 / 3883.6 / 3883.6 |  |
| Mac p95 (36.06 ms) | the link stalled 5 s both ways; 60 files changed on the runner 1 s into it | modify, seen by stat | 20 | 0.0 / 0.0 / 0.0 | 0.0 | 3845.4 / 3845.5 / 3845.9 |  |
