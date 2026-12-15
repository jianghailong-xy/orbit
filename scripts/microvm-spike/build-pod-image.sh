#!/usr/bin/env bash
# Build the spike Pod's image from the built kernel and root and the pinned Cloud Hypervisor release.
#
#   scripts/microvm-spike/build-pod-image.sh [WORK]     (default WORK=/mnt/tmp/microvm-spike)
#
# Prints the image's tag, orbit-microvm-spike:<short digest of its inputs>. Ship it to .3 with
#   docker save TAG | zstd -T4 | ssh -p 1522 root@10.66.0.3 'zstd -d | k3s ctr -n k8s.io images import -'
set -euo pipefail
WORK=${1:-/mnt/tmp/microvm-spike}
HERE=$(cd "$(dirname "$0")" && pwd)
CH_VERSION=v55.0
CH_SHA=ce7133bf535ed5a4e2a63ea1f26025445a5b1241f73ddfb81ff2fbcb2e803a59
CHR_SHA=2a77651c6a628a5a0edf9ec07b79a2996104577662489ec670ae65511f17ba69
CH_URL=https://github.com/cloud-hypervisor/cloud-hypervisor/releases/download/$CH_VERSION

mkdir -p "$WORK/ch"
[ -s "$WORK/ch/cloud-hypervisor-static" ] || curl -fsSL --retry 3 -o "$WORK/ch/cloud-hypervisor-static" "$CH_URL/cloud-hypervisor-static"
[ -s "$WORK/ch/ch-remote-static" ] || curl -fsSL --retry 3 -o "$WORK/ch/ch-remote-static" "$CH_URL/ch-remote-static"
printf '%s  %s\n' "$CH_SHA" "$WORK/ch/cloud-hypervisor-static" "$CHR_SHA" "$WORK/ch/ch-remote-static" | sha256sum -c -

# A fixed context path: BuildKit then compares the hard-linked root by its metadata and does not resend its 4 GiB.
ctx=$WORK/pod-context
rm -rf "$ctx"
mkdir -p "$ctx/stage"
cp "$HERE/pod.Dockerfile" "$ctx/Dockerfile"
# Hard links: the root is not copied (same filesystem as WORK).
ln "$WORK/rootfs/rootfs.erofs" "$ctx/stage/rootfs.erofs"
ln "$WORK/kernel/vmlinux" "$ctx/stage/vmlinux"
cp "$WORK/ch/cloud-hypervisor-static" "$ctx/stage/cloud-hypervisor"
cp "$WORK/ch/ch-remote-static" "$ctx/stage/ch-remote"
inputs=$( (cd "$ctx" && sha256sum Dockerfile stage/vmlinux stage/cloud-hypervisor stage/ch-remote && cat "$WORK/rootfs/rootfs.erofs.sha256" 2>/dev/null || sha256sum stage/rootfs.erofs) | sha256sum | cut -c1-12)
tag=orbit-microvm-spike:$inputs
docker build -q -t "$tag" "$ctx" >/dev/null
docker image inspect "$tag" --format '{{.Id}} {{.Size}}'
echo "$tag"
