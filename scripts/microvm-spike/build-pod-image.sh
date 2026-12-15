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
# v54.1, not v55: v55 needs a 6.8 host kernel (KVM_CAP_USER_MEMORY2; its release notes, #9106 #9109) and refuses to
# create a VM on .3's 6.1. Digests as GitHub publishes them for the release's assets.
CH_VERSION=v54.1
CH_SHA=f9ffb9646783233d1f0fb09e77db1fca66499d1041e63bc011b90683c0d49933
CHR_SHA=06c111b691ee085c0392e6d53f6600131e425e54669546dd0f2c40bdedc8e5ce
CH_URL=https://github.com/cloud-hypervisor/cloud-hypervisor/releases/download/$CH_VERSION

CH=$WORK/ch-$CH_VERSION
mkdir -p "$CH"
[ -s "$CH/cloud-hypervisor-static" ] || curl -fsSL --retry 3 -o "$CH/cloud-hypervisor-static" "$CH_URL/cloud-hypervisor-static"
[ -s "$CH/ch-remote-static" ] || curl -fsSL --retry 3 -o "$CH/ch-remote-static" "$CH_URL/ch-remote-static"
printf '%s  %s\n' "$CH_SHA" "$CH/cloud-hypervisor-static" "$CHR_SHA" "$CH/ch-remote-static" | sha256sum -c -

# A fixed context path: BuildKit then compares the hard-linked root by its metadata and does not resend its 4 GiB.
ctx=$WORK/pod-context
rm -rf "$ctx"
mkdir -p "$ctx/stage"
cp "$HERE/pod.Dockerfile" "$ctx/Dockerfile"
# Hard links: the root is not copied (same filesystem as WORK).
ln "$WORK/rootfs/rootfs.erofs" "$ctx/stage/rootfs.erofs"
ln "$WORK/kernel/vmlinux" "$ctx/stage/vmlinux"
cp "$CH/cloud-hypervisor-static" "$ctx/stage/cloud-hypervisor"
cp "$CH/ch-remote-static" "$ctx/stage/ch-remote"
inputs=$( (cd "$ctx" && sha256sum Dockerfile stage/vmlinux stage/cloud-hypervisor stage/ch-remote && cat "$WORK/rootfs/rootfs.erofs.sha256" 2>/dev/null || sha256sum stage/rootfs.erofs) | sha256sum | cut -c1-12)
tag=orbit-microvm-spike:$inputs
docker build -q -t "$tag" "$ctx" >/dev/null
docker image inspect "$tag" --format '{{.Id}} {{.Size}}'
echo "$tag"
