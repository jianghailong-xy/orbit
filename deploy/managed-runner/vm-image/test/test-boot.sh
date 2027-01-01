#!/usr/bin/env bash
# Boot the pipeline's kernel and root on a KVM host and check what the guest reports: the
# requested CPU count (finding 15 of docs/cloud-runner-microvm-spike.md: a kernel without x2APIC
# boots with one CPU and says nothing) and DAX on the erofs root over virtio-pmem (finding 3:
# without it every guest reads its own copy of the root; with it every VM on the node maps the
# host's one page-cache copy).
#
#   test-boot.sh VMLINUX ROOTFS_EROFS [WORK]  (default WORK=/mnt/tmp/orbit-vm-image/test-boot)
#
# On any Linux host with KVM and docker, as root. Boots the kernel under the pinned Cloud
# Hypervisor (pins.env) with 2 vCPUs and the erofs root on virtio-pmem, root mounted with
# dax=always exactly as the launcher mounts it. A busybox initramfs counts the CPUs, mounts the
# root, and runs a statx check on a file in it. Exit 0 only if every check passes.
set -euo pipefail
HERE=$(cd "$(dirname "$0")" && pwd)
# shellcheck source=../pins.env
. "$HERE/../pins.env"
VMLINUX=$(realpath "${1:?usage: test-boot.sh VMLINUX ROOTFS_EROFS [WORK]}")
ROOTFS=$(realpath "${2:?usage: test-boot.sh VMLINUX ROOTFS_EROFS [WORK]}")
WORK=${3:-/mnt/tmp/orbit-vm-image/test-boot}
CPUS=2
mkdir -p "$WORK"
cd "$WORK"

if ! echo "$CH_SHA256  cloud-hypervisor-static" | sha256sum -c --quiet - >/dev/null 2>&1; then
  curl -fsSL --retry 3 -o cloud-hypervisor-static \
    "https://github.com/cloud-hypervisor/cloud-hypervisor/releases/download/$CH_VERSION/cloud-hypervisor-static"
  echo "$CH_SHA256  cloud-hypervisor-static" | sha256sum -c --quiet -
  chmod 0755 cloud-hypervisor-static
fi

if [ ! -s initramfs.cpio ]; then
  rm -rf initramfs && mkdir -p initramfs/bin initramfs/proc initramfs/sys initramfs/dev initramfs/root
  docker run --rm -v "$HERE:/src:ro" -v "$WORK/initramfs/bin:/out" -e DEBIAN_SNAPSHOT="$DEBIAN_SNAPSHOT" "$BUILDER_IMAGE" bash -euo pipefail -c '
    export DEBIAN_FRONTEND=noninteractive
    rm -f /etc/apt/sources.list /etc/apt/sources.list.d/*
    printf "%s\n" \
      "deb [check-valid-until=no] http://snapshot.debian.org/archive/debian/$DEBIAN_SNAPSHOT/ trixie main" \
      "deb [check-valid-until=no] http://snapshot.debian.org/archive/debian/$DEBIAN_SNAPSHOT/ trixie-updates main" \
      "deb [check-valid-until=no] http://snapshot.debian.org/archive/debian-security/$DEBIAN_SNAPSHOT/ trixie-security main" \
      > /etc/apt/sources.list
    apt-get -qq update && apt-get -qq install -y --no-install-recommends busybox-static gcc libc6-dev >/dev/null
    cp /bin/busybox /out/busybox
    gcc -static -O2 -o /out/daxcheck /src/daxcheck.c'
  cat > initramfs/init <<'EOF'
#!/bin/busybox sh
/bin/busybox --install -s /bin
mount -t proc proc /proc
mount -t sysfs sysfs /sys
mount -t devtmpfs dev /dev 2>/dev/null
echo "GUEST cpus=$(nproc) online=$(cat /sys/devices/system/cpu/online) memtotal=$(awk '/MemTotal/ {print $2" kB"}' /proc/meminfo)"
# The pmem namespace is probed asynchronously; the block device lands a few seconds after boot.
for _ in $(seq 1 100); do [ -e /dev/pmem0 ] && break; sleep 0.2; done
# The production mount: read-only erofs on the pmem device, with DAX.
mount -t erofs -o ro,dax=always /dev/pmem0 /root || { echo "GUEST mount=failed"; poweroff -f; }
echo "GUEST mount=$(awk '$2 == "/root" {print $3","$4}' /proc/mounts)"
/bin/daxcheck /root/usr/local/bin/orbit && dax=yes || dax=no
echo "GUEST root_dax=$dax"
poweroff -f
EOF
  chmod 0755 initramfs/init
  (cd initramfs && find . | cpio -o -H newc --quiet) > initramfs.cpio
fi

timeout 90 ./cloud-hypervisor-static --kernel "$VMLINUX" --initramfs initramfs.cpio \
  --cmdline "console=hvc0 quiet" --cpus boot=$CPUS --memory size=1G,shared=on \
  --pmem "file=$ROOTFS,discard_writes=on,id=root" --console tty --serial off \
  > guest-boot.log 2>&1 || true
grep -a '^GUEST' guest-boot.log || { echo "the guest printed nothing; guest-boot.log follows" >&2; cat guest-boot.log >&2; exit 1; }

cpus=$(grep -ao 'cpus=[0-9]*' guest-boot.log | head -1 | cut -d= -f2)
dax=$(grep -ao 'root_dax=[a-z]*' guest-boot.log | head -1 | cut -d= -f2)
fail=0
check() { if eval "$2"; then echo "PASS: $1"; else echo "FAIL: $1"; fail=1; fi; }
check "the guest reports the requested $CPUS CPUs (got ${cpus:-none})" '[ "$cpus" = '"$CPUS"' ]'
check "the erofs root mounts with DAX (got ${dax:-none})" '[ "$dax" = yes ]'
exit $fail
