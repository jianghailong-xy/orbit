#!/bin/bash
# Finding 14's fix, measured on .3 (docs/cloud-runner-microvm-flush.md): on .3, through on3.sh, with no other KVM Pod
# of this rig running. Uses the scratch image idle-1, formatted at the start.
#
#   SPIKE_IMAGE=... flush-count.sh
#
# The daemon runs with host/qsd-librbd.conf as committed (librbd write-back, rbd_cache_writethrough_until_flush true)
# and its admin socket open. For a guest booted as usual and for one booted with virtio_blk.ignore_wce=1:
#   1. 20 synchronous 4 KiB writes (dd oflag=dsync, as write-cache.sh makes them), with librbd's counters read just
#      before and after: the flushes the guest counted, and the flushes that reached librbd in the daemon
#   2. probes/write-cache.sh as the spike ran it: direct 4 KiB overwrites, without and with fdatasync (the spike's
#      small-write latency: 188 ms median as booted in a storm, 0.09 ms with the patch)
#   3. bench.sh's fsync test: 4 KiB writes at random places in a 256 MiB file, each followed by a timed fsync, 60 s
#      (the spike's fsync p99: 1,379 ms for the VM over five runs in a storm, 1,395 ms for runc)
set -euo pipefail
P=$(cd "$(dirname "$0")" && pwd)
S=$P/../spike.sh
POD=spike-clh QSD=i1 IMAGE=idle-1 MEM=4608M
export SPIKE_IMAGE=${SPIKE_IMAGE:?SPIKE_IMAGE=orbit-microvm-spike:TAG} QSD_CEPH_CONF= QSD_ADMIN=1
[ "$(hostname)" = gateway ] || { echo "run it on .3, through on3.sh" >&2; exit 2; }
"$S" check-host
boot() { # [GUEST_ARGS]: from nothing to the runner's first "online ->" line (as fsync-kill.sh)
  "$S" down "$POD" >/dev/null
  "$S" qsd-stop "$QSD" >/dev/null 2>&1
  "$S" qsd "$QSD" "$IMAGE" | grep -a -A4 '^librbd config'
  "$S" clh-up "$POD" "$QSD" pmem "$MEM" "${1:-}" >/dev/null
  for _ in $(seq 1 120); do
    "$S" k logs "$POD" -c vmm 2>/dev/null | grep -aq 'online -> ' && return
    sleep 1
  done
  echo "the runner did not come up" >&2; "$S" k logs "$POD" -c vmm --tail 20 >&2; return 1
}
measure() { # MODE [GUEST_ARGS]
  local mode=$1
  boot "${2:-}"
  echo "== $mode (guest args: ${2:-none})"
  "$S" guest "$POD" <<'EOS'
mkdir -p /home/orbit/spike
echo "write_cache: $(cat /sys/block/vda/queue/write_cache), cache_type: $(cat /sys/block/vda/cache_type), $(uname -r), cmdline: $(grep -o 'virtio_blk[^ ]*' /proc/cmdline || echo no virtio_blk parameter)"
EOS
  "$P/librbd-counters.sh" "$QSD" "$mode, before the 20 synchronous writes:"
  "$S" guest "$POD" <<EOS
f=/home/orbit/spike/sync20.test
a=\$(awk '{ print \$16 }' /sys/block/vda/stat)
dd if=/dev/zero of=\$f bs=4k count=20 oflag=dsync status=none
b=\$(awk '{ print \$16 }' /sys/block/vda/stat)
echo "FLUSHES $mode: 20 synchronous writes, guest counted \$((b - a)) flushes"
rm -f \$f
EOS
  "$P/librbd-counters.sh" "$QSD" "$mode, after the 20 synchronous writes:"
  "$S" guest "$POD" < "$P/write-cache.sh" | sed "s/^/WRITE-CACHE $mode: /"
  "$S" guest "$POD" <<EOS | sed "s/^/FSYNC $mode: /"
python3 - <<'PY'
import os, random, time
path, seconds = "/home/orbit/spike/fsync.test", 60.0
size, bs = 256 << 20, 4096
fd = os.open(path, os.O_RDWR | os.O_CREAT, 0o600)
os.posix_fallocate(fd, 0, size)
os.fsync(fd)
buf, lat = os.urandom(bs), []
end = time.monotonic() + seconds
while time.monotonic() < end:
    os.pwrite(fd, buf, random.randrange(size // bs) * bs)
    t = time.perf_counter_ns()
    os.fsync(fd)
    lat.append(time.perf_counter_ns() - t)
os.close(fd)
os.unlink(path)
lat.sort()
n = len(lat)
ms = lambda q: "%.3f" % (lat[min(n - 1, int(q * n))] / 1e6)
print("fsyncs=%d p50_ms=%s p99_ms=%s p99.9_ms=%s max_ms=%.3f mean_ms=%.3f" % (
    n, ms(0.50), ms(0.99), ms(0.999), lat[-1] / 1e6, sum(lat) / n / 1e6))
PY
EOS
  "$P/librbd-counters.sh" "$QSD" "$mode, at the end:"
}
echo "on $(hostname), $(date -u +%FT%TZ); storage: $(grep -sE "^(some|full)" /proc/pressure/io | tr "\n" " " || echo "no PSI")"
boot orbit.format=1
measure as-booted
measure fixed virtio_blk.ignore_wce=1
echo "storage at the end: $(grep -sE "^(some|full)" /proc/pressure/io | tr "\n" " " || echo "no PSI")"
"$S" down "$POD" >/dev/null
"$S" qsd-stop "$QSD" >/dev/null 2>&1
