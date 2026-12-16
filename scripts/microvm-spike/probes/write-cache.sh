#!/bin/bash
# Finding 14, in the guest as root (spike.sh guest NAME < this), on a VM whose disk nothing has switched since it
# booted: how long a write takes to complete, and how many flushes 20 synchronous writes send,
#   1. as the disk boots: the storage daemon says it has no write cache (write through), so the guest sends no flush;
#   2. switched to write back, as the design's init would do.
# O_DIRECT keeps the guest's page cache out of it. In (1) librbd has never seen a flush, so it completes a write only
# once the OSDs have it; in (2) a write completes in librbd's cache and the flush waits for the OSDs.
# Writing "write through" to cache_type is not (1): it makes the daemon flush after every write.
f=/home/orbit/spike/write-cache.test
stat() { cat /sys/block/vda/stat; }
try() {
  python3 - "$f" "$1" <<'PY'
import mmap, os, sys, time
fd = os.open(sys.argv[1], os.O_RDWR | os.O_CREAT | os.O_DIRECT, 0o600)
os.posix_fallocate(fd, 0, 4 << 20)
buf = mmap.mmap(-1, 4096); buf.write(b"x" * 4096)
ms = []
for i in range(200):
    t = time.perf_counter(); os.pwrite(fd, buf, (i * 37 % 1024) * 4096); ms.append((time.perf_counter() - t) * 1e3)
ms.sort()
print(f"{sys.argv[2]}: 200 direct 4 KiB writes, median {ms[100]:.2f} ms, p99 {ms[198]:.2f} ms")
PY
  local a b
  a=$(stat); dd if=/dev/zero of=$f.2 bs=4k count=20 oflag=dsync status=none; b=$(stat)
  echo "$1: 20 synchronous writes sent $(echo "$a $b" | awk '{ print $(16 + 17) - $16 }') flushes"
}
echo "flushes since boot: $(stat | awk '{ print $16 }'); write_cache: $(cat /sys/block/vda/queue/write_cache)"
try "as booted ($(cat /sys/block/vda/queue/write_cache))"
echo "write back" > /sys/block/vda/cache_type
try "switched to $(cat /sys/block/vda/queue/write_cache)"
rm -f $f $f.2
