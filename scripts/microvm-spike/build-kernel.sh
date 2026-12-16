#!/usr/bin/env bash
# Build the spike's guest kernel: a pinned 6.12 LTS vmlinux for Cloud Hypervisor's direct kernel boot (PVH).
#
#   scripts/microvm-spike/build-kernel.sh [OUT]        (default OUT=/mnt/tmp/microvm-spike/kernel)
#
# The tarball is checked against kernel.org's signed sha256sums.asc. With guest-6.12.config present, the build uses
# it as is (olddefconfig must not change it); without it, the config is derived from x86_64_defconfig +
# kvm_guest.config + guest-kernel.fragment and written back here so the next build is pinned. One patch is applied,
# guest/virtio-blk-ignore-wce.patch, which changes nothing unless the kernel command line asks for it. The compile runs
# in a pinned Debian trixie container; the result is OUT/vmlinux.
set -euo pipefail

KVER=6.12.122
KSHA=9996dbb27157f37ead16b49d64fef540a5a49e87165aeb129dd088d1dfc18f3a
BUILDER=debian:trixie@sha256:3cda3ca472ce45507a5109c6a3907093e24d9ae67d55954c9a07a45665dafba2
HERE=$(cd "$(dirname "$0")" && pwd)
OUT=${1:-/mnt/tmp/microvm-spike/kernel}
JOBS=${JOBS:-8}
PINNED="$HERE/guest-6.12.config"
mkdir -p "$OUT/src"

tarball="$OUT/src/linux-$KVER.tar.xz"
if [ ! -s "$tarball" ]; then
  curl -fsSL --retry 3 -o "$tarball.part" "https://cdn.kernel.org/pub/linux/kernel/v6.x/linux-$KVER.tar.xz"
  mv "$tarball.part" "$tarball"
fi
curl -fsSL --retry 3 -o "$OUT/src/sha256sums.asc" https://cdn.kernel.org/pub/linux/kernel/v6.x/sha256sums.asc

# The checksum list is signed by kernel.org's checksum autosigner. Its key comes from kernel.org's pgpkeys repository
# into a throwaway keyring (WKD refuses it as too large), and the signature must be by this pinned fingerprint.
AUTOSIGNER=B8868C80BA62A1FFFAF5FDA9632D3A06589DA6B1
gnupg=$(mktemp -d)
trap 'rm -rf "$gnupg"' EXIT
curl -fsSL --retry 3 -o "$gnupg/autosigner.asc" \
  "https://git.kernel.org/pub/scm/docs/kernel/pgpkeys.git/plain/keys/${AUTOSIGNER: -16}.asc"
GNUPGHOME=$gnupg gpg -q --import "$gnupg/autosigner.asc" 2>/dev/null
GNUPGHOME=$gnupg gpg --status-fd 1 --verify "$OUT/src/sha256sums.asc" 2>/dev/null | grep -q "^\[GNUPG:\] VALIDSIG $AUTOSIGNER " \
  || { echo "sha256sums.asc: no valid signature by $AUTOSIGNER" >&2; exit 1; }
echo "sha256sums.asc: valid signature by $AUTOSIGNER"
grep -q "^$KSHA  linux-$KVER.tar.xz\$" "$OUT/src/sha256sums.asc" || { echo "pinned sha256 not in the signed list" >&2; exit 1; }
echo "$KSHA  $tarball" | sha256sum -c -

mode=derive
[ -s "$PINNED" ] && mode=pinned
docker run --rm --memory 6g \
  -v "$tarball:/in/linux.tar.xz:ro" -v "$HERE/guest-kernel.fragment:/in/fragment:ro" \
  -v "$HERE/guest/virtio-blk-ignore-wce.patch:/in/patch:ro" \
  -v "$HERE:/pin" -v "$OUT:/out" -e KVER="$KVER" -e JOBS="$JOBS" -e MODE="$mode" \
  "$BUILDER" bash -euo pipefail -c '
    export DEBIAN_FRONTEND=noninteractive
    apt-get -qq update && apt-get -qq install -y --no-install-recommends \
      build-essential bc bison flex libelf-dev libssl-dev xz-utils cpio python3 ca-certificates patch >/dev/null
    mkdir -p /build && tar -xJf /in/linux.tar.xz -C /build && cd /build/linux-$KVER
    patch -p1 < /in/patch
    if [ "$MODE" = pinned ]; then
      cp /pin/guest-6.12.config .config
      make -s olddefconfig
      if ! diff -q /pin/guest-6.12.config .config >/dev/null; then
        echo "olddefconfig changed the pinned config:" >&2; diff /pin/guest-6.12.config .config >&2 || true; exit 1
      fi
    else
      make -s x86_64_defconfig
      make -s kvm_guest.config
      scripts/kconfig/merge_config.sh -m .config /in/fragment >/dev/null
      make -s olddefconfig
    fi
    # Every option the fragment asks for must have survived olddefconfig.
    fail=0
    while IFS= read -r line; do
      case "$line" in
        CONFIG_*=*) grep -qxF "$line" .config || { echo "missing: $line" >&2; fail=1; } ;;
        "# CONFIG_"*" is not set") sym=${line#\# }; sym=${sym%% *}; ! grep -q "^$sym=" .config || { echo "still set: $sym" >&2; fail=1; } ;;
      esac
    done < /in/fragment
    [ "$fail" = 0 ]
    [ "$MODE" = pinned ] || cp .config /pin/guest-6.12.config
    make -s -j"$JOBS" vmlinux
    cp vmlinux /out/vmlinux
    echo "built $(make -s kernelrelease)"
  '
sha256sum "$OUT/vmlinux"
ls -l "$OUT/vmlinux"
