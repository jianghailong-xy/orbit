#!/usr/bin/env bash
# Build the production guest kernel: a pinned 6.12 LTS vmlinux for Cloud Hypervisor's direct
# kernel boot (PVH).
#
#   build-kernel.sh [--resolve] [OUT]        (default OUT=/mnt/tmp/orbit-vm-image/kernel)
#   build-kernel.sh --inputs                 (print the digest of what a kernel built now is made from)
#
# The tarball is checked against kernel.org's signed sha256sums.asc (pinned autosigner
# fingerprint, and the pinned sha256 of the tarball must be in the signed list). The build uses
# the pinned resolved config in guest-6.12.config: olddefconfig must not change it, and
# check-config.sh must find every option of guest-kernel.fragment in it. Every patch
# in patches/ is applied; each says at its top why it is there. The compile runs in the pinned
# Debian container from pins.env, with apt pinned to the snapshot date there. The result is OUT/vmlinux with
# OUT/vmlinux.sha256 beside it, and in OUT/vmlinux.inputs the digest of what it was made from.
#
# --resolve is the deliberate way to re-derive the pinned config, used only when taking a new
# 6.12.y kernel (README.md, "Taking a new 6.12.y kernel"): the config is resolved from
# x86_64_defconfig + kvm_guest.config + guest-kernel.fragment, checked, and written back to
# guest-6.12.config for review and commit.
set -euo pipefail
HERE=$(cd "$(dirname "$0")" && pwd)
# shellcheck source=../pins.env
. "$HERE/../pins.env"

# As build-rootfs.sh's: one digest of everything here that goes into the kernel.
inputs() {
  { (cd "$HERE" && sha256sum build-kernel.sh check-config.sh guest-kernel.fragment guest-6.12.config patches/*.patch)
    echo "$KERNEL_VERSION $KERNEL_SHA256 $KERNEL_AUTOSIGNER $DEBIAN_SNAPSHOT $BUILDER_IMAGE"; } | sha256sum | cut -d' ' -f1
}
if [ "${1:-}" = --inputs ]; then inputs; exit; fi

RESOLVE=0
if [ "${1:-}" = --resolve ]; then RESOLVE=1; shift; fi
OUT=${1:-/mnt/tmp/orbit-vm-image/kernel}
JOBS=${JOBS:-16}
KVER=$KERNEL_VERSION
KSHA=$KERNEL_SHA256
AUTOSIGNER=$KERNEL_AUTOSIGNER
PINNED="$HERE/guest-6.12.config"
mkdir -p "$OUT/src"
rm -f "$OUT/vmlinux.inputs"
built_from=$(inputs)

if [ "$RESOLVE" = 0 ] && [ ! -s "$PINNED" ]; then
  echo "guest-6.12.config is missing or empty; resolve and commit it first (build-kernel.sh --resolve)" >&2
  exit 64
fi

tarball="$OUT/src/linux-$KVER.tar.xz"
if [ ! -s "$tarball" ]; then
  curl -fsSL --retry 3 -o "$tarball.part" "https://cdn.kernel.org/pub/linux/kernel/v6.x/linux-$KVER.tar.xz"
  mv "$tarball.part" "$tarball"
fi
curl -fsSL --retry 3 -o "$OUT/src/sha256sums.asc" https://cdn.kernel.org/pub/linux/kernel/v6.x/sha256sums.asc

# The checksum list is signed by kernel.org's checksum autosigner. Its key comes from kernel.org's
# pgpkeys repository into a throwaway keyring (WKD refuses it as too large), and the signature
# must be by this pinned fingerprint.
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

# The pinned config is for exactly this kernel: its generated header names the version.
[ "$RESOLVE" = 1 ] || grep -qx "# Linux/x86 $KVER Kernel Configuration" "$PINNED" \
  || { echo "$PINNED is not a resolved $KVER config (see its header)" >&2; exit 1; }

mode=pinned
[ "$RESOLVE" = 1 ] && mode=resolve
# In resolve mode the kernel directory is written (the new pinned config); otherwise it is read-only.
pinmount="$HERE:/pin:ro"
[ "$RESOLVE" = 1 ] && pinmount="$HERE:/pin"
docker run --rm --memory "${KERNEL_BUILD_MEMORY:-16g}" \
  -v "$tarball:/in/linux.tar.xz:ro" \
  -v "$HERE/guest-kernel.fragment:/in/fragment:ro" \
  -v "$HERE/check-config.sh:/in/check-config.sh:ro" \
  -v "$HERE/patches:/in/patches:ro" \
  -v "$pinmount" -v "$OUT:/out" \
  -e KVER="$KVER" -e JOBS="$JOBS" -e MODE="$mode" -e DEBIAN_SNAPSHOT="$DEBIAN_SNAPSHOT" \
  "$BUILDER_IMAGE" bash -euo pipefail -c '
    export DEBIAN_FRONTEND=noninteractive
    # apt pinned to the snapshot the builder image was made from (see pins.env).
    rm -f /etc/apt/sources.list /etc/apt/sources.list.d/*
    printf "%s\n" \
      "deb [check-valid-until=no] http://snapshot.debian.org/archive/debian/$DEBIAN_SNAPSHOT/ trixie main" \
      "deb [check-valid-until=no] http://snapshot.debian.org/archive/debian/$DEBIAN_SNAPSHOT/ trixie-updates main" \
      "deb [check-valid-until=no] http://snapshot.debian.org/archive/debian-security/$DEBIAN_SNAPSHOT/ trixie-security main" \
      > /etc/apt/sources.list
    apt-get -qq update && apt-get -qq install -y --no-install-recommends \
      build-essential bc bison flex libelf-dev libssl-dev xz-utils cpio python3 patch binutils >/dev/null
    mkdir -p /build && tar -xJf /in/linux.tar.xz -C /build && cd /build/linux-$KVER
    for p in /in/patches/*.patch; do patch -p1 < "$p"; done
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
    # Every option the fragment requires must be in the resolved config, exactly.
    bash /in/check-config.sh /in/fragment .config
    [ "$MODE" = pinned ] || cp .config /pin/guest-6.12.config
    make -s -j"$JOBS" vmlinux
    # The flush patch must be in the binary: the parameter name is what the launcher passes.
    # grep reads vmlinux itself: piping strings into grep -q closes the pipe on the first match,
    # and under pipefail the resulting SIGPIPE would call a found parameter a failure.
    grep -aq "ignore_wce" vmlinux \
      || { echo "the built vmlinux does not carry ignore_wce; the patch did not land" >&2; exit 1; }
    cp vmlinux /out/vmlinux
    echo "built $(make -s kernelrelease)"
  '
sha256sum "$OUT/vmlinux" | tee "$OUT/vmlinux.sha256"
ls -l "$OUT/vmlinux"
# --resolve has just rewritten the pinned config, so what it was made from is read again.
[ "$RESOLVE" = 0 ] || built_from=$(inputs)
echo "$built_from" > "$OUT/vmlinux.inputs"
