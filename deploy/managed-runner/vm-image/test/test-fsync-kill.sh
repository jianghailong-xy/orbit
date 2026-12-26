#!/usr/bin/env bash
# Does data an fsync acknowledged survive a kill of the storage daemon? The guest writes numbered
# records, each fsynced before it is reported; the daemon gets SIGKILL mid-run; the next boot, a
# new daemon on the same file, replays the XFS log and checks every reported record is there.
#
#   test-fsync-kill.sh VMLINUX [WORK]        (default WORK=/mnt/tmp/orbit-vm-image/test-fsync-kill)
#
# On any Linux host with KVM, docker, strace and qemu-storage-daemon, as root; no Ceph. VMLINUX is
# build-kernel.sh's output, booted with virtio_blk.ignore_wce=1 (the flush doc). The disk is a
# qemu-storage-daemon vhost-user-blk export of a scratch file, XFS with reflink as the production
# volume is. Exit 0 only if records were reported, the daemon counted at least as many fdatasync
# calls, and not one reported record is missing after the kill.
set -euo pipefail
HERE=$(cd "$(dirname "$0")" && pwd)
# shellcheck source=../pins.env
. "$HERE/../pins.env"
VMLINUX=$(realpath "${1:?usage: test-fsync-kill.sh VMLINUX [WORK]}")
WORK=${2:-/mnt/tmp/orbit-vm-image/test-fsync-kill}
KILL_AFTER=${KILL_AFTER:-6}
mkdir -p "$WORK"
cd "$WORK"

if ! echo "$CH_SHA256  cloud-hypervisor-static" | sha256sum -c --quiet - >/dev/null 2>&1; then
  curl -fsSL --retry 3 -o cloud-hypervisor-static \
    "https://github.com/cloud-hypervisor/cloud-hypervisor/releases/download/$CH_VERSION/cloud-hypervisor-static"
  echo "$CH_SHA256  cloud-hypervisor-static" | sha256sum -c --quiet -
  chmod 0755 cloud-hypervisor-static
fi

if [ ! -s initramfs.cpio ]; then
  rm -rf initramfs && mkdir -p initramfs/bin initramfs/proc initramfs/sys initramfs/dev initramfs/mnt initramfs/tmp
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
mode=$(grep -o 'orbit.mode=[a-z]*' /proc/cmdline | head -1 | cut -d= -f2)
f=/mnt/records
mount -t xfs /dev/vda /mnt || { echo "GUEST mount=failed"; dmesg | grep -i -E 'xfs|recovery' | sed 's/^/GUEST dmesg: /'; poweroff -f; }
dmesg | grep -i -E 'xfs|recovery' | sed 's/^/GUEST dmesg: /'
case "$mode" in
write)
  echo "GUEST write_cache=\"$(cat /sys/block/vda/queue/write_cache)\""
  i=0
  while :; do
    printf 'record-%08d\n' "$i" > /tmp/blk
    # One dd per record: conv=fsync fsyncs before dd exits, so the report follows the fsync.
    dd if=/tmp/blk of=$f bs=16 seek=$i conv=notrunc,fsync 2>/dev/null || break
    echo "REPORTED $i"
    i=$((i + 1))
  done
  ;;
verify)
  expect=$(grep -o 'orbit.expect=[0-9]*' /proc/cmdline | head -1 | cut -d= -f2)
  lost=0
  i=0
  while [ "$i" -lt "$expect" ]; do
    got=$(dd if=$f bs=16 skip=$i count=1 2>/dev/null)
    want="record-$(printf '%08d' "$i")"
    [ "$got" = "$want" ] || lost=$((lost + 1))
    i=$((i + 1))
  done
  echo "GUEST verified=$expect lost=$lost"
  ;;
*) echo "GUEST bad mode";;
esac
sync
poweroff -f
EOF
  chmod 0755 initramfs/init
  (cd initramfs && find . | cpio -o -H newc --quiet) > initramfs.cpio
fi

# A fresh XFS volume in the scratch file, made the production way: reflink on, nrext64 off (the
# contract §5). mkfs.xfs writes a file; nothing is mapped or mounted on the host (owner rule 1).
if [ ! -s disk.raw ]; then
  truncate -s 512M disk.raw
  docker run --rm -v "$WORK:/work" -e DEBIAN_SNAPSHOT="$DEBIAN_SNAPSHOT" "$BUILDER_IMAGE" bash -euo pipefail -c '
    export DEBIAN_FRONTEND=noninteractive
    rm -f /etc/apt/sources.list /etc/apt/sources.list.d/*
    printf "%s\n" \
      "deb [check-valid-until=no] http://snapshot.debian.org/archive/debian/$DEBIAN_SNAPSHOT/ trixie main" \
      "deb [check-valid-until=no] http://snapshot.debian.org/archive/debian/$DEBIAN_SNAPSHOT/ trixie-updates main" \
      "deb [check-valid-until=no] http://snapshot.debian.org/archive/debian-security/$DEBIAN_SNAPSHOT/ trixie-security main" \
      > /etc/apt/sources.list
    apt-get -qq update && apt-get -qq install -y --no-install-recommends xfsprogs >/dev/null
    mkfs.xfs -q -m reflink=1 -i nrext64=0 /work/disk.raw'
fi

daemon() { # TRACE_PREFIX: start the daemon on disk.raw, print the daemon's own pid
  # The redirect matters: this runs inside $( ), and a child holding the capture pipe would
  # keep the caller waiting on it forever.
  rm -f blk.sock
  if [ -n "$1" ]; then
    strace -f -qq -e trace=fdatasync,fsync -o "$1" \
      qemu-storage-daemon \
        --blockdev "driver=file,node-name=f0,filename=$WORK/disk.raw,cache.direct=off" \
        --export "type=vhost-user-blk,id=e0,node-name=f0,addr.type=unix,addr.path=$WORK/blk.sock,writable=on" \
        >/dev/null 2>&1 &
    local wrapper=$!
    for _ in $(seq 1 100); do [ -S blk.sock ] && break; sleep 0.1; done
    [ -S blk.sock ] || { echo "the daemon made no socket" >&2; kill "$wrapper" 2>/dev/null; return 1; }
    pgrep -P "$wrapper" | head -1   # the daemon is strace's child
  else
    qemu-storage-daemon \
      --blockdev "driver=file,node-name=f0,filename=$WORK/disk.raw,cache.direct=off" \
      --export "type=vhost-user-blk,id=e0,node-name=f0,addr.type=unix,addr.path=$WORK/blk.sock,writable=on" \
      >/dev/null 2>&1 &
    local qsd=$!
    for _ in $(seq 1 100); do [ -S blk.sock ] && break; sleep 0.1; done
    [ -S blk.sock ] || { echo "the daemon made no socket" >&2; kill "$qsd" 2>/dev/null; return 1; }
    echo "$qsd"
  fi
}

boot() { # CMDLINE_EXTRA LOG: one boot of the guest in the background; CH's own pid on stdout
  ./cloud-hypervisor-static --kernel "$VMLINUX" --initramfs initramfs.cpio \
    --cmdline "console=hvc0 quiet virtio_blk.ignore_wce=1 $1" --cpus boot=1 --memory size=512M,shared=on \
    --disk "vhost_user=on,socket=$WORK/blk.sock,num_queues=1" --console tty --serial off \
    > "$2" 2>&1 &
  echo "$!"
}

waitpid() { # PID SECONDS: wait for the pid to exit, then SIGKILL it if it is still there
  local pid=$1 deadline=$((SECONDS + $2)) state
  while kill -0 "$pid" 2>/dev/null; do
    [ "$SECONDS" -ge "$deadline" ] && { kill -9 "$pid" 2>/dev/null; break; }
    state=$(awk '{print $3}' "/proc/$pid/stat" 2>/dev/null)   # a zombie is done, kill -0 still answers
    [ "$state" = Z ] && break
    sleep 0.5
  done
  wait "$pid" 2>/dev/null || true
}

echo "kernel $(sha256sum < "$VMLINUX" | cut -c1-16)…, cloud-hypervisor $CH_VERSION, $(qemu-storage-daemon --version | head -1)"

# Round 1: the writer runs, and the daemon is SIGKILLed with writes in flight.
rm -f strace-write.log
qsd=$(daemon strace-write.log)
ch=$(boot "orbit.mode=write" guest-write.log)
sleep "$KILL_AFTER"
kill -9 "$qsd" 2>/dev/null || true     # the kill the criterion names
sleep 1
kill -9 "$ch" 2>/dev/null || true     # the launcher's role: the VM must not outlive its disk
waitpid "$ch" 30
reported=$(grep -c '^REPORTED ' guest-write.log || true)
calls=$(grep -c -E '^[0-9]+ +(fdatasync|fsync)\(' strace-write.log || true)
grep -a '^GUEST' guest-write.log
echo "write: reported=$reported daemon fdatasync/fsync calls=$calls"

# Round 2: a new daemon on the same file; the mount replays the XFS log; every reported record
# must be there.
qsd=$(daemon "")
ch=$(boot "orbit.mode=verify orbit.expect=$reported" guest-verify.log)
waitpid "$ch" 300
kill "$qsd" 2>/dev/null || true
wait "$qsd" 2>/dev/null || true
grep -a '^GUEST' guest-verify.log
lost=$(grep -ao 'lost=[0-9]*' guest-verify.log | head -1 | cut -d= -f2)

fail=0
check() { if eval "$2"; then echo "PASS: $1"; else echo "FAIL: $1"; fail=1; fi; }
check "the writer reported records before the kill (got $reported)" '[ "$reported" -gt 0 ]'
check "the daemon counted at least as many fdatasync/fsync calls as reported records ($calls >= $reported)" \
  '[ "$calls" -ge "$reported" ] && [ "$reported" -gt 0 ]'
check "every reported record survived the daemon's kill (lost ${lost:-unknown})" '[ "$lost" = 0 ]'
exit $fail
