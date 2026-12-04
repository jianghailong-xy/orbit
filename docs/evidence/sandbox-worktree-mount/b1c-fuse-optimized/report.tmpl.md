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
(107,510 entries, 8,980 directories, 1.4 GB) plus B1b's Go package (`pkg/`, vendored), on the lab VM's disk.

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

@@BODY@@
