#!/bin/bash
# Finding 14, in the guest as root (spike.sh guest NAME < this), on one booted as usual and on one booted with
# virtio_blk.ignore_wce=1: what the guest takes the volume's write cache to be, how long a write takes to complete, and
# how many flushes 20 synchronous writes send. O_DIRECT keeps the guest's page cache out of it.
#   As usual, the daemon says the disk has no write cache (write through), so the guest sends no flush, and librbd,
#   which has never seen one, completes a write only once the OSDs have it.
#   With the parameter, a write completes in librbd's cache, and the flush that follows waits for the OSDs.
f=/home/orbit/spike/write-cache.test
mode=$(cat /sys/block/vda/queue/write_cache)
stat() { cat /sys/block/vda/stat; }
echo "write_cache: $mode; flushes since boot: $(stat | awk '{ print $16 }')"
python3 - "$f" "$mode" <<'PY'
import mmap, os, sys, time
fd = os.open(sys.argv[1], os.O_RDWR | os.O_CREAT | os.O_DIRECT, 0o600)
os.posix_fallocate(fd, 0, 4 << 20)
buf = mmap.mmap(-1, 4096); buf.write(b"x" * 4096)
N = 50   # in a storage storm each one that waits for the OSDs can take a second
def run(what, after):
    ms = []
    for i in range(N):
        t = time.perf_counter(); os.pwrite(fd, buf, (i * 37 % 1024) * 4096); after(); ms.append((time.perf_counter() - t) * 1e3)
    ms.sort()
    print(f"{sys.argv[2]}: {N} direct 4 KiB {what}, median {ms[N // 2]:.2f} ms, slowest {ms[-1]:.2f} ms", flush=True)
run("overwrites", lambda: None)
run("overwrites with fdatasync", lambda: os.fdatasync(fd))
PY
a=$(stat); dd if=/dev/zero of=$f.2 bs=4k count=20 oflag=dsync status=none; b=$(stat)
echo "$mode: 20 synchronous writes sent $(echo "$a $b" | awk '{ print $(16 + 17) - $16 }') flushes"
rm -f $f $f.2
