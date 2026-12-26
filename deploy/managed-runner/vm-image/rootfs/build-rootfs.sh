#!/usr/bin/env bash
# Build the production guest's read-only root (rootfs.Dockerfile over the released runner image
# pinned in pins.env), flattened into an uncompressed erofs image: OUT/rootfs.erofs.
# Uncompressed, so the guest spends no CPU decompressing, and built with -E noinline_data so that
# erofs can map every file directly: DAX over virtio-pmem, one host page-cache copy of the root
# for every VM on the node (finding 3 of docs/cloud-runner-microvm-spike.md).
#
#   build-rootfs.sh [RUNNER_IMAGE] [OUT]     (default RUNNER_IMAGE from pins.env,
#                                             default OUT=/mnt/tmp/orbit-vm-image/rootfs)
#   build-rootfs.sh --inputs                 (print the digest of what a root built now is made from)
set -euo pipefail
HERE=$(cd "$(dirname "$0")" && pwd)
# shellcheck source=../pins.env
. "$HERE/../pins.env"

# One digest of everything here that goes into the root. The build leaves it beside the root and test-init.py compares
# the two: a root left by an older checkout would have the test boot another init than the one in the tree, or none.
inputs() {
  { (cd "$HERE/../../../../src" && find vm-runner-init drive-mount -type f ! -name '*_test.go' ! -name '*.md' -print0 \
       | LC_ALL=C sort -z | xargs -0 sha256sum)
    (cd "$HERE" && sha256sum rootfs.Dockerfile build-rootfs.sh)
    echo "$RUNNER_IMAGE $DEBIAN_SNAPSHOT $BUILDER_IMAGE"; } | sha256sum | cut -d' ' -f1
}
if [ "${1:-}" = --inputs ]; then inputs; exit; fi

RUNNER_IMAGE=${1:-$RUNNER_IMAGE}
OUT=${2:-/mnt/tmp/orbit-vm-image/rootfs}
TAG=orbit-vm-rootfs:local
mkdir -p "$OUT"
rm -f "$OUT/rootfs.erofs.inputs"
built_from=$(inputs)

docker build -q -f "$HERE/rootfs.Dockerfile" \
  --build-context vm-runner-init-source="$HERE/../../../../src/vm-runner-init" \
  --build-context drive-mount-source="$HERE/../../../../src/drive-mount" \
  --build-arg RUNNER_IMAGE="$RUNNER_IMAGE" --build-arg DEBIAN_SNAPSHOT="$DEBIAN_SNAPSHOT" \
  -t "$TAG" "$HERE"
# The container runtime gives a runner its image's Env; in the guest, init reads it from this file.
docker image inspect "$TAG" --format '{{range .Config.Env}}{{println .}}{{end}}' | grep -v '^$' > "$OUT/runner.env"
if grep -q '[[:space:]]' "$OUT/runner.env"; then echo "an Env entry has white space; init splits on it" >&2; exit 1; fi

cid=$(docker create "$TAG")
trap 'docker rm -f "$cid" >/dev/null 2>&1 || true' EXIT
rm -rf "$OUT/tree" && mkdir -p "$OUT/tree"
docker export "$cid" | tar -x -p --numeric-owner --xattrs --xattrs-include='*' -C "$OUT/tree"
# What a container runtime supplies at run time, supplied by the guest instead.
rm -f "$OUT/tree/etc/resolv.conf" && ln -s /run/resolv.conf "$OUT/tree/etc/resolv.conf"
printf '127.0.0.1\tlocalhost orbit-vm\n::1\tlocalhost\n' > "$OUT/tree/etc/hosts"
echo orbit-vm > "$OUT/tree/etc/hostname"
install -d -m 0755 "$OUT/tree/etc/orbit-vm" && install -m 0644 "$OUT/runner.env" "$OUT/tree/etc/orbit-vm/runner.env"
for need in usr/sbin/orbit-vm-init usr/local/bin/orbit usr/local/bin/orbit-drive-mount var/lib/orbit-drive usr/bin/tini usr/bin/setpriv usr/sbin/mkfs.xfs sbin/xfs_growfs usr/bin/bwrap usr/bin/ip usr/bin/fusermount3; do
  [ -e "$OUT/tree/$need" ] || { echo "missing in the root: /$need" >&2; exit 1; }
done

rm -f "$OUT/rootfs.erofs"
docker run --rm -v "$OUT:/out" -e DEBIAN_SNAPSHOT="$DEBIAN_SNAPSHOT" "$BUILDER_IMAGE" bash -euo pipefail -c '
  export DEBIAN_FRONTEND=noninteractive
  rm -f /etc/apt/sources.list /etc/apt/sources.list.d/*
  printf "%s\n" \
    "deb [check-valid-until=no] http://snapshot.debian.org/archive/debian/$DEBIAN_SNAPSHOT/ trixie main" \
    "deb [check-valid-until=no] http://snapshot.debian.org/archive/debian/$DEBIAN_SNAPSHOT/ trixie-updates main" \
    "deb [check-valid-until=no] http://snapshot.debian.org/archive/debian-security/$DEBIAN_SNAPSHOT/ trixie-security main" \
    > /etc/apt/sources.list
  apt-get -qq update && apt-get -qq install -y --no-install-recommends erofs-utils >/dev/null
  mkfs.erofs --version | head -1
  # noinline_data: every file in whole blocks (no tail packed into its inode), which DAX needs;
  # erofs maps only those (finding 3).
  mkfs.erofs -b4096 -E noinline_data /out/rootfs.erofs /out/tree >/dev/null
'
# Cloud Hypervisor maps a virtio-pmem file only in whole 2 MiB pages; erofs ignores what follows
# its last block.
size=$(stat -c %s "$OUT/rootfs.erofs")
truncate -s $(( (size + 2097151) / 2097152 * 2097152 )) "$OUT/rootfs.erofs"
rm -rf "$OUT/tree"
ls -l "$OUT/rootfs.erofs"
# build-vm-image.sh names the image by this, so it need not hash 8 GiB again.
(cd "$OUT" && sha256sum rootfs.erofs | tee rootfs.erofs.sha256)
echo "$built_from" > "$OUT/rootfs.erofs.inputs"
