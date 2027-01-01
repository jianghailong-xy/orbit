#!/usr/bin/env bash
# The production successor of the spike's test-guest-flush.sh: does a synchronous write in the
# guest send a flush to the storage daemon? (docs/cloud-runner-microvm-flush.md; finding 14 of
# docs/cloud-runner-microvm-spike.md)
#
#   test-guest-flush.sh VMLINUX [WORK]       (default WORK=/mnt/tmp/orbit-vm-image/test-flush)
#
# On any Linux host with KVM, docker, strace and qemu-storage-daemon, as root; it needs no Ceph.
# VMLINUX is build-kernel.sh's output. It boots that kernel twice under the pinned Cloud
# Hypervisor (pins.env), with one disk: a qemu-storage-daemon vhost-user-blk export of a scratch
# file, which says wce=0 exactly as the RBD export does. A busybox initramfs writes 20 times
# 4 KiB to the raw disk, each with fsync, and reports what the guest's block layer counted. The
# daemon runs under strace, which counts the fdatasync calls each flush becomes. Expected, and
# checked:
#   as booted               write_cache "write through", 0 flushes in the guest and at the daemon
#                           (the bug: this run shows the test can see a missing flush)
#   virtio_blk.ignore_wce=1 write_cache "write back", at least 20 flushes in the guest and the
#                           same number at the daemon, and cache_type read-only
# Exit 0 only if both hold.
set -euo pipefail
HERE=$(cd "$(dirname "$0")" && pwd)
# shellcheck source=../pins.env
. "$HERE/../pins.env"
VMLINUX=$(realpath "${1:?usage: test-guest-flush.sh VMLINUX [WORK]}")
WORK=${2:-/mnt/tmp/orbit-vm-image/test-flush}
mkdir -p "$WORK"
cd "$WORK"

if ! echo "$CH_SHA256  cloud-hypervisor-static" | sha256sum -c --quiet - >/dev/null 2>&1; then
  curl -fsSL --retry 3 -o cloud-hypervisor-static \
    "https://github.com/cloud-hypervisor/cloud-hypervisor/releases/download/$CH_VERSION/cloud-hypervisor-static"
  echo "$CH_SHA256  cloud-hypervisor-static" | sha256sum -c --quiet -
  chmod 0755 cloud-hypervisor-static
fi

# The initramfs: a static busybox from the pinned Debian snapshot and the guest's script as /init.
if [ ! -s initramfs.cpio ]; then
  rm -rf initramfs && mkdir -p initramfs/bin initramfs/proc initramfs/sys initramfs/dev
  docker run --rm -v "$WORK/initramfs/bin:/out" -e DEBIAN_SNAPSHOT="$DEBIAN_SNAPSHOT" "$BUILDER_IMAGE" bash -euo pipefail -c '
    export DEBIAN_FRONTEND=noninteractive
    rm -f /etc/apt/sources.list /etc/apt/sources.list.d/*
    printf "%s\n" \
      "deb [check-valid-until=no] http://snapshot.debian.org/archive/debian/$DEBIAN_SNAPSHOT/ trixie main" \
      "deb [check-valid-until=no] http://snapshot.debian.org/archive/debian/$DEBIAN_SNAPSHOT/ trixie-updates main" \
      "deb [check-valid-until=no] http://snapshot.debian.org/archive/debian-security/$DEBIAN_SNAPSHOT/ trixie-security main" \
      > /etc/apt/sources.list
    apt-get -qq update && apt-get -qq install -y --no-install-recommends busybox-static >/dev/null
    cp /bin/busybox /out/busybox'
  cat > initramfs/init <<'EOF'
#!/bin/busybox sh
/bin/busybox --install -s /bin
mount -t proc proc /proc
mount -t sysfs sysfs /sys
mount -t devtmpfs dev /dev 2>/dev/null
flushes() { awk '{ print $16 }' /sys/block/vda/stat; }
echo "GUEST cmdline_ignore_wce=$(grep -o 'virtio_blk.ignore_wce=[^ ]*' /proc/cmdline || echo none)" \
  "write_cache=\"$(cat /sys/block/vda/queue/write_cache)\" cache_type_mode=$(stat -c %a /sys/block/vda/cache_type)"
before=$(flushes)
i=0
while [ $i -lt 20 ]; do
  dd if=/dev/zero of=/dev/vda bs=4096 count=1 seek=$i conv=notrunc,fsync 2>/dev/null
  i=$((i + 1))
done
echo "GUEST flushes=$(( $(flushes) - before ))"
poweroff -f
EOF
  chmod 0755 initramfs/init
  (cd initramfs && find . | cpio -o -H newc --quiet) > initramfs.cpio
fi

run() { # NAME GUEST_ARGS: one boot; prints the guest's lines and the daemon's flush count
  local name=$1 args=$2
  rm -f disk.raw blk.sock "strace-$name.log"
  truncate -s 64M disk.raw
  strace -f -qq -e trace=fdatasync,fsync -o "strace-$name.log" \
    qemu-storage-daemon \
      --blockdev "driver=file,node-name=f0,filename=$WORK/disk.raw,cache.direct=off" \
      --export "type=vhost-user-blk,id=e0,node-name=f0,addr.type=unix,addr.path=$WORK/blk.sock,writable=on" &
  local qsd=$!
  for _ in $(seq 1 100); do [ -S blk.sock ] && break; sleep 0.1; done
  [ -S blk.sock ] || { echo "the daemon made no socket" >&2; pkill -TERM -P "$qsd" qemu-storage-d; return 1; }
  timeout 60 ./cloud-hypervisor-static --kernel "$VMLINUX" --initramfs initramfs.cpio \
    --cmdline "console=hvc0 quiet $args" --cpus boot=1 --memory size=512M,shared=on \
    --disk "vhost_user=on,socket=$WORK/blk.sock,num_queues=1" --console tty --serial off \
    > "guest-$name.log" 2>&1 || true
  # Counted before the daemon is stopped: on its way out it flushes once more, guest or no guest.
  local calls; calls=$(grep -c -E '^[0-9]+ +(fdatasync|fsync)\(' "strace-$name.log" || true)  # call starts, not "resumed" lines
  # strace blocks SIGTERM while it runs its own tracee (-I3): stop the daemon, and strace ends with it.
  pkill -TERM -P "$qsd" qemu-storage-d || true
  wait "$qsd" 2>/dev/null || true
  grep -a '^GUEST' "guest-$name.log" | sed "s/^GUEST/$name:/"
  echo "$name: daemon fdatasync/fsync calls=$calls"
}

echo "kernel $(sha256sum < "$VMLINUX" | cut -c1-16)…, cloud-hypervisor $CH_VERSION, $(qemu-storage-daemon --version | head -1)"
plain=$(run as-booted "")
echo "$plain"
fixed=$(run ignore-wce "virtio_blk.ignore_wce=1")
echo "$fixed"

fail=0
check() { if eval "$2"; then echo "PASS: $1"; else echo "FAIL: $1"; fail=1; fi; }
num() { local n; n=$(grep -o "$1=[0-9]*" <<<"$2" | head -1 | cut -d= -f2); echo "${n:--1}"; }
check "as booted, the guest thinks the disk has no cache" 'grep -q "write_cache=\"write through\"" <<<"$plain"'
check "as booted, 20 synchronous writes send no flush (guest $(num flushes "$plain"), daemon $(num calls "$plain"))" \
  '[ "$(num flushes "$plain")" = 0 ] && [ "$(num calls "$plain")" = 0 ]'
check "with ignore_wce=1, the guest thinks the disk has a write cache" 'grep -q "write_cache=\"write back\"" <<<"$fixed"'
check "with ignore_wce=1, cache_type is read-only" 'grep -q "cache_type_mode=444" <<<"$fixed"'
check "with ignore_wce=1, 20 synchronous writes send at least 20 flushes (guest $(num flushes "$fixed"), daemon $(num calls "$fixed"))" \
  '[ "$(num flushes "$fixed")" -ge 20 ] && [ "$(num calls "$fixed")" -ge 20 ]'
exit $fail
