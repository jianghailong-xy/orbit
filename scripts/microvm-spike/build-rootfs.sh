#!/usr/bin/env bash
# Build the spike guest's read-only root (rootfs.Dockerfile over today's runner image), flattened into an uncompressed
# erofs image: OUT/rootfs.erofs. Uncompressed, so the guest spends no CPU decompressing and the image can be tried
# with DAX over virtio-pmem.
#
#   scripts/microvm-spike/build-rootfs.sh RUNNER_IMAGE [OUT]      (default OUT=/mnt/tmp/microvm-spike/rootfs)
set -euo pipefail
RUNNER_IMAGE=${1:?usage: build-rootfs.sh RUNNER_IMAGE [OUT]}
OUT=${2:-/mnt/tmp/microvm-spike/rootfs}
HERE=$(cd "$(dirname "$0")" && pwd)
TAG=orbit-microvm-spike-rootfs:local
BUILDER=debian:trixie@sha256:3cda3ca472ce45507a5109c6a3907093e24d9ae67d55954c9a07a45665dafba2
mkdir -p "$OUT"

docker build -q -f "$HERE/rootfs.Dockerfile" --build-arg RUNNER_IMAGE="$RUNNER_IMAGE" -t "$TAG" "$HERE"
# The container runtime gives a runner its image's Env; in the guest, init reads it from this file.
docker image inspect "$TAG" --format '{{range .Config.Env}}{{println .}}{{end}}' | grep -v '^$' > "$OUT/runner.env"
if grep -q '[[:space:]]' "$OUT/runner.env"; then echo "an Env entry has white space; init splits on it" >&2; exit 1; fi

cid=$(docker create "$TAG")
trap 'docker rm -f "$cid" >/dev/null 2>&1 || true' EXIT
rm -rf "$OUT/tree" && mkdir -p "$OUT/tree"
docker export "$cid" | tar -x -p --numeric-owner --xattrs --xattrs-include='*' -C "$OUT/tree"
# What a container runtime supplies at run time, supplied by the guest instead.
rm -f "$OUT/tree/etc/resolv.conf" && ln -s /run/resolv.conf "$OUT/tree/etc/resolv.conf"
printf '127.0.0.1\tlocalhost orbit-spike\n::1\tlocalhost\n' > "$OUT/tree/etc/hosts"
echo orbit-spike > "$OUT/tree/etc/hostname"
install -d -m 0755 "$OUT/tree/etc/orbit-spike" && install -m 0644 "$OUT/runner.env" "$OUT/tree/etc/orbit-spike/runner.env"
for need in sbin/orbit-spike-init usr/bin/tini usr/local/bin/orbit usr/sbin/mkfs.xfs usr/bin/fio usr/bin/bwrap usr/bin/socat usr/bin/setpriv; do
  [ -e "$OUT/tree/$need" ] || { echo "missing in the root: /$need" >&2; exit 1; }
done

rm -f "$OUT/rootfs.erofs"
docker run --rm -v "$OUT:/out" "$BUILDER" bash -euo pipefail -c '
  export DEBIAN_FRONTEND=noninteractive
  apt-get -qq update && apt-get -qq install -y --no-install-recommends erofs-utils >/dev/null
  mkfs.erofs --version | head -1
  # noinline_data: every file in whole blocks (no tail packed into its inode), which DAX needs; erofs maps only those.
  mkfs.erofs -b4096 -E noinline_data /out/rootfs.erofs /out/tree >/dev/null
'
# Cloud Hypervisor maps a virtio-pmem file only in whole 2 MiB pages; erofs ignores what follows its last block.
size=$(stat -c %s "$OUT/rootfs.erofs")
truncate -s $(( (size + 2097151) / 2097152 * 2097152 )) "$OUT/rootfs.erofs"
rm -rf "$OUT/tree"
ls -l "$OUT/rootfs.erofs"
# build-pod-image.sh names the image by this, so it need not hash 4 GiB again.
(cd "$OUT" && sha256sum rootfs.erofs | tee rootfs.erofs.sha256)
