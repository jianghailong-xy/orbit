#!/usr/bin/env bash
# Build the VM runner Pod image from the launcher's source, the built kernel and root and the pinned
# Cloud Hypervisor release (all pins in pins.env).
#
#   build-vm-image.sh [WORK]     (default WORK=/mnt/tmp/orbit-vm-image, holding kernel/ and
#                                 rootfs/ from build-kernel.sh and build-rootfs.sh)
#
# Prints the image's tag, orbit-vm-runner:<short digest of its inputs>, and writes
# WORK/vm-image-manifest.json recording every pin and output digest. The image stays on the build
# host; publishing it to the production registry needs the owner's OK (the task's own rule).
set -euo pipefail
HERE=$(cd "$(dirname "$0")" && pwd)
# shellcheck source=../pins.env
. "$HERE/../pins.env"
WORK=${1:-/mnt/tmp/orbit-vm-image}

CH_URL=https://github.com/cloud-hypervisor/cloud-hypervisor/releases/download/$CH_VERSION
CH=$WORK/ch-$CH_VERSION
LAUNCHER=$HERE/../../../../src/vm-launcher
mkdir -p "$CH"
[ -s "$CH/cloud-hypervisor-static" ] || curl -fsSL --retry 3 -o "$CH/cloud-hypervisor-static" "$CH_URL/cloud-hypervisor-static"
[ -s "$CH/ch-remote-static" ] || curl -fsSL --retry 3 -o "$CH/ch-remote-static" "$CH_URL/ch-remote-static"
printf '%s  %s\n' "$CH_SHA256" "$CH/cloud-hypervisor-static" "$CHR_SHA256" "$CH/ch-remote-static" | sha256sum -c -

# The kernel and root must be the pipeline's own outputs, checked against their recorded digests.
(cd "$WORK/kernel" && sha256sum -c vmlinux.sha256)
(cd "$WORK/rootfs" && sha256sum -c rootfs.erofs.sha256)

# A fixed context path: BuildKit then compares the hard-linked root by its metadata and does not
# resend its 8 GiB.
ctx=$WORK/image-context
rm -rf "$ctx"
mkdir -p "$ctx/stage"
cp "$HERE/Dockerfile" "$ctx/Dockerfile"
ln "$WORK/rootfs/rootfs.erofs" "$ctx/stage/rootfs.erofs"
ln "$WORK/kernel/vmlinux" "$ctx/stage/vmlinux"
cp "$CH/cloud-hypervisor-static" "$ctx/stage/cloud-hypervisor"
cp "$CH/ch-remote-static" "$ctx/stage/ch-remote"
inputs=$( (cd "$ctx" && sha256sum Dockerfile stage/vmlinux stage/cloud-hypervisor stage/ch-remote \
           && cat "$WORK/rootfs/rootfs.erofs.sha256" && sha256sum "$HERE/../pins.env" \
           && cat "$LAUNCHER"/go.mod "$LAUNCHER"/*.go) | sha256sum | cut -c1-12)
tag=orbit-vm-runner:$inputs
docker build -q --build-context vm-launcher-source="$LAUNCHER" --build-arg RUNNER_IMAGE="$RUNNER_IMAGE" \
  --build-arg DEBIAN_SNAPSHOT="$DEBIAN_SNAPSHOT" --build-arg PASST_VERSION="$PASST_VERSION" \
  -t "$tag" "$ctx" >/dev/null
docker image inspect "$tag" --format '{{.Id}} {{.Size}}'

vmlinux_sha=$(cut -d' ' -f1 "$WORK/kernel/vmlinux.sha256")
rootfs_sha=$(cut -d' ' -f1 "$WORK/rootfs/rootfs.erofs.sha256")
image_id=$(docker image inspect "$tag" --format '{{.Id}}')
cat > "$WORK/vm-image-manifest.json" <<EOF
{
  "image": "$tag",
  "imageId": "$image_id",
  "builtAt": "$(date -u +%Y-%m-%dT%H:%M:%SZ)",
  "kernel": { "version": "$KERNEL_VERSION", "sha256": "$KERNEL_SHA256", "autosigner": "$KERNEL_AUTOSIGNER", "vmlinuxSha256": "$vmlinux_sha" },
  "rootfs": { "runnerImage": "$RUNNER_IMAGE", "runnerImageTag": "$RUNNER_IMAGE_TAG", "erofsSha256": "$rootfs_sha", "erofsOptions": "-b4096 -E noinline_data" },
  "cloudHypervisor": { "version": "$CH_VERSION", "sha256": "$CH_SHA256", "chRemoteSha256": "$CHR_SHA256" },
  "builderImage": "$BUILDER_IMAGE",
  "debianSnapshot": "$DEBIAN_SNAPSHOT",
  "vmImageBase": "$VM_IMAGE_BASE",
  "passtVersion": "$PASST_VERSION"
}
EOF
echo "$tag"
