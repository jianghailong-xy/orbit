# RELAY-SLOW: findings and follow-up

Task 359uHmaoUfHEkcWT74oXB. Measured on .3 on 2026-12-06, 09:30-09:43Z, from a Cloud session (deepseek, engine claude) against its own sandbox.

## Throughput now (no slowdown reproduced)

| Hop | Measured |
| --- | --- |
| Exec relay, runner -> apiserver -> pods/exec -> sandbox, 32 MiB each way | 0.66-0.92 s (36-50 MB/s); setup 0.12-0.6 s |
| Mount setup including TREE | 0.41-0.60 s (1.57 s with `--local`) |
| 64 MiB read through the mount, idle | 2.2-2.5 s (27-30 MB/s) |
| The same with a tight `orbit sandbox list` poller and runner-pod CPU throttling | up to 3.7 s |
| `ctl` / `__mountd` ingress (per-burst) | 32-37.5 MB/s |
| FUSE out to the reader | 17-26.5 MB/s |
| Runner process during reads | 14-22% of one core, RSS 60 MB |
| wg1 prod <-> ws03 | 3.5 ms RTT, 18-39 MB/s |

The slowdown did not reproduce with the runner idle, with the poller running, after unmounting, or across REMOUNT-LIVE's whole sequence (`remount-seq.sh`: mount `--local`, SIGKILL `__mountd`, the remake, unmount, then mount twice more).

## Where the incident's time went (07:47-07:53Z)

- **Failed relays queued bytes in the apiserver.** The 3 failed relays logged 4.33, 4.61 and 5.49 MB "to the sandbox" and only 6-8 messages back. A working mount logs 241 messages back.
- **4.33 MB is the stdin pause threshold.** It is just over 4 MiB, where `ExecRelay` pauses the runner. With `pods/exec` stdin held, the relay spec reproduces exactly 4,194,304 bytes counted, then a stop.
- **The runner sent its bytes.** 5.49 MB is about the whole 5.52 MB that a working 115 s mount moves.
- **So the stall was downstream of the apiserver:** the k3s API at .3, the kubelet/containerd exec stream, runsc's stdin, `ctl`, or `__mountd`.
- **Every hop measured at 07:48 was quiet:**
  - The sandbox pod used 0.005-0.007 cores.
  - The runner pod used 0.14-0.45 of its 2 cores, with a 1.1 GiB working set.
  - wg1 was quiet, and prod's load was 0.3.
  - Only the Ceph host .2 was busy (load 17-26).
  - Later, at 07:50:30-07:52:30, ws03 sent about 60 MB/s over wg1 to .2.
- **The poller did not cause it.** It started at 07:50:56, after the first failure.
- **Low memory came from turns, not the mount.** The runner memory gate's low readings (462 MiB available) match runner working sets of 3.0-3.76 GiB from concurrent turns. The mount client itself holds ~60 MB.
- **The record write is ruled out.** `ctl mount` writes its record, and does all its other volume I/O, in `start()`, before the daemon's READY. The runner sends nothing after OPEN until READY arrives (`mountfs.Server.Open`). A slow volume there shows as slow setup, not as megabytes queued.
- **The 11 s TREE is suspiciously close to a 10 s limit.** A 4.4 MB TREE taking ~11 s is 0.4 MB/s, which matches the reported rate. That is close to the 10 s liveness limit (`mountfs/bounds.go`). The stream may have sat stalled until a timeout ended it, rather than flowing slowly.

## Cause

Not proven. The bytes were stuck between the apiserver's `pods/exec` write and `__mountd`, with every process on that path idle. That points to a blocked stream (the exec channel, or a daemon read blocked on something other than CPU), not a slow one.

## What settles it

1. **The new relay log fields (commit 43f6e0a07b).** The end line of each mount relay now gives:
   - the kind-4 bytes the `pods/exec` stream actually took;
   - how long each side waited on the other.

   On the next occurrence:
   - "the sandbox took" well below "to the sandbox", with a long client wait, puts the stall at or below `pods/exec`;
   - equal counts put it in `ctl` or `__mountd`.

   This needs the next scheduled deploy. Nothing was restarted for it.
2. **Daemon-side timing (proposed, not done).** `relayMount`'s input goroutine (`mount_ctl.go`) would log to stderr, which reaches the apiserver's `stderrTail`, when a `writeMountWire` to the daemon blocks longer than 1 s. That splits `ctl` from `__mountd`.
3. **Node metrics.** k3s API server and kubelet latency on ws03 for the incident window. The apiserver exports no event-loop or CPU metrics today.

## Minor notes

- **Slow close of a paused socket.** `ws` waits its 30 s close timeout before closing a paused client socket. This is harmless for the runner, which acts on the close frame.
- **A stalled stream can look slow.** The 10 s per-message liveness limit can turn one stall into what looks like a slow stream. When a mount is reported slow, check for a liveness end in the runner log.
