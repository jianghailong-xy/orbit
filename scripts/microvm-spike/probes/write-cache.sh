#!/bin/bash
# Finding 14, in the guest as root (spike.sh guest NAME < this): how long a write takes to complete with the guest's
# disk as the storage daemon presents it (write through, so no flushes) and switched to write back, and how many
# flushes an fsync sends in each. O_DIRECT keeps the guest's page cache out of it: in write back a write completes in
# librbd's cache, in write through only once the OSDs have it.
f=/home/orbit/spike/write-cache.test
stat() { cat /sys/block/vda/stat; }
flushes() { echo "$1 $2" | awk '{ print $(16 + 17) - $16 }'; }
try() {
  echo "$1" > /sys/block/vda/cache_type
  python3 - "$f" "$(cat /sys/block/vda/queue/write_cache)" <<'PY'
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
  a=$(stat); dd if=/dev/zero of=$f.2 bs=4k count=20 oflag=dsync status=none; b=$(stat)
  echo "$(cat /sys/block/vda/queue/write_cache): 20 synchronous writes sent $(flushes "$a" "$b") flushes"
}
was=$(cat /sys/block/vda/cache_type)
try "write through"; try "write back"; try "write through"; try "write back"
echo "$was" > /sys/block/vda/cache_type
rm -f $f $f.2
echo "left as it was: $(cat /sys/block/vda/cache_type)"
