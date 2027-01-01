#!/usr/bin/env bash
# Prepare a Debian 13 node for VM runners, as root on the node itself (../README.md, "Install"):
#
#   node-setup.sh install        packages, the Ceph client libraries, passt's two profiles, the plugin's directories
#   node-setup.sh check CONFIG   what a VM runner needs of the node; ends by opening a connection to Ceph with the
#                                node's key, exactly as a storage daemon will (CONFIG: a copy of ../config.example.env)
#   node-setup.sh remove         what install made, once no storage daemon runs. The packages stay
#
# Debian 13's librbd is 18.2.7, which refuses a key of Ceph 20's new type (aes256k) with "Invalid argument". So the
# daemons get librbd 20.2.5 in a directory of their own, from Ceph's packages for Debian 12 (it has none for 13) and
# Debian 12's libthrift, each pinned by its sha256. The node's own librbd stays as it is.
set -euo pipefail
here=$(cd -- "$(dirname -- "$0")" && pwd)
libs=/usr/local/lib/orbit-blk/ceph-20.2.5
dropin=/etc/systemd/system/orbit-blk-.service.d
profiles=$here/../../windows-sandbox-image/node/node-profiles.sh
packages=(
  "2cde8cb008a596cb278780d33a652f9580d7c7524ab0a9f6c92585ac30f37358 https://download.ceph.com/debian-20.2.5/pool/main/c/ceph/librbd1_20.2.5-1bookworm_amd64.deb"
  "0b06b60fb489e7320c793d883efa0d21b46a12e0484bfa07f6b0bac3de96b99d https://download.ceph.com/debian-20.2.5/pool/main/c/ceph/librados2_20.2.5-1bookworm_amd64.deb"
  "b7bd6abf3d0c6d29baa9ff8b49519131afa94089ee1edf75ca51da3288116640 https://snapshot.debian.org/archive/debian/20261123T000000Z/pool/main/t/thrift/libthrift-0.17.0_0.17.0-2%2Bb2_amd64.deb"
)
[[ $(id -u) == 0 ]] || { echo "Run as root on the node." >&2; exit 2; }

install_node() {
  # shellcheck disable=SC1091
  [[ $(. /etc/os-release && echo "$ID $VERSION_ID") == "debian 13" && $(uname -m) == x86_64 ]] ||
    { echo "This node is not Debian 13 on amd64, the only system this was tested on." >&2; exit 1; }
  apt-get -qq update
  DEBIAN_FRONTEND=noninteractive apt-get -qq install -y --no-install-recommends \
    apparmor curl ca-certificates qemu-utils qemu-block-extra libnbd0 libcurl4t64 >/dev/null
  # Built beside its place and moved there whole: a running daemon keeps the files it has open.
  local work sum url
  work=$(mktemp -d)
  # shellcheck disable=SC2064
  trap "rm -rf '$work'" EXIT
  for package in "${packages[@]}"; do
    read -r sum url <<<"$package"
    curl -fsSL --retry 3 -o "$work/package.deb" "$url"
    echo "$sum  $work/package.deb" | sha256sum --quiet -c -
    dpkg-deb -x "$work/package.deb" "$work/root"
  done
  install -d -m 0755 "$(dirname "$libs")"
  rm -rf "$libs.new"
  mkdir -m 0755 "$libs.new"
  find "$work/root" \( -name 'librbd.so.1*' -o -name 'librados.so.2*' -o -name 'libceph-common.so.2' -o -name 'libthrift-0.17.0.so' \) \
    -exec cp -a {} "$libs.new/" \;
  rm -rf "$libs"
  mv "$libs.new" "$libs"
  install -d -m 0755 "$dropin"
  install -m 0644 "$here/ceph-client.conf" "$dropin/"
  systemctl daemon-reload
  "$profiles" install
  install -d -m 0700 /etc/orbit-blk /var/lib/orbit-blk
  echo "Next: put the Ceph client's key in /etc/orbit-blk/ceph-key (root, 0600), then: $0 check CONFIG"
}

failed=0
expect() { # what, command...
  if "${@:2}" >/dev/null 2>&1; then echo "ok    $1"; else echo "FAIL  $1"; failed=1; fi
}

check_node() {
  # shellcheck disable=SC1090
  . "${1:?usage: node-setup.sh check CONFIG}"
  expect "one thread per core: no two tenants share one (docs/cloud-runner-microvm-smt.md)" \
    bash -c '[[ $(lscpu | sed -n "s/^Thread(s) per core: *//p") == 1 ]]'
  expect "/dev/kvm" test -c /dev/kvm
  expect "cgroup v2" test -e /sys/fs/cgroup/cgroup.controllers
  expect "passt's seccomp profile is this revision's" \
    cmp "$here/../../windows-sandbox-image/node/orbit-win-passt.json" /var/lib/kubelet/seccomp/profiles/orbit-win-passt.json
  expect "passt's AppArmor profile is this revision's" cmp <("$profiles" print) /etc/apparmor.d/orbit-win-passt
  expect "and is loaded" grep -q '^orbit-win-passt (enforce)' /sys/kernel/security/apparmor/profiles
  expect "the storage daemons' Ceph client" \
    bash -c "LD_LIBRARY_PATH=$libs ldd /usr/lib/x86_64-linux-gnu/qemu/block-rbd.so | grep -q 'librbd.so.1 => $libs/'"
  expect "/etc/orbit-blk/ceph-key is root's alone" \
    bash -c '[[ -s /etc/orbit-blk/ceph-key && $(stat -c "%a %u" /etc/orbit-blk/ceph-key) =~ ^[46]00\ 0$ && $(stat -c %a /etc/orbit-blk) == 700 ]]'

  # As linux.go starts a daemon, on an image that does not exist: "No such file" is Ceph's answer to a client it let in.
  local opts said i=0 host
  opts="driver=rbd,node-name=vol0,pool=$RBD_POOL${RADOS_NAMESPACE:+,namespace=$RADOS_NAMESPACE},image=orbit-node-check"
  opts+=",user=$CEPH_CLIENT,key-secret=key0,auth-client-required.0=cephx"
  for host in ${CEPH_MONITORS//,/ }; do
    opts+=",server.$i.host=$host,server.$i.port=3300"
    i=$((i + 1))
  done
  said=$(systemd-run --quiet --wait --pipe --collect --unit="orbit-blk-check-$$.service" -p DynamicUser=yes \
    -p LoadCredential=ceph-key:/etc/orbit-blk/ceph-key -p RuntimeMaxSec=30 -p IPAddressDeny=any \
    -p "IPAddressAllow=${CEPH_MONITORS//,/ } ${CEPH_OSDS//,/ }" \
    /usr/bin/qemu-storage-daemon \
    --object "secret,id=key0,file=/run/credentials/orbit-blk-check-$$.service/ceph-key,format=base64" --blockdev "$opts" 2>&1) || true
  expect "a storage daemon reaches pool $RBD_POOL as client.$CEPH_CLIENT" \
    grep -q 'error reading header from orbit-node-check: No such file or directory' <<<"$said"
  [[ $failed == 0 ]] || { echo "qemu-storage-daemon said: ${said:-nothing within 30 s}" >&2; exit 1; }
}

remove_node() {
  if systemctl list-units --all --plain --no-legend 'orbit-blk-*.service' | grep .; then
    echo "Storage daemons are still there. Put their runners to sleep first." >&2
    exit 1
  fi
  "$profiles" remove
  rm -rf "$dropin" "$(dirname "$libs")" /etc/orbit-blk /var/lib/orbit-blk /var/lib/kubelet/plugins/blk.orbit.dev
  systemctl daemon-reload
}

case "${1:-}" in
  install) install_node ;;
  check) check_node "${2:-}" ;;
  remove) remove_node ;;
  *) sed -n '2,8s/^# \{0,1\}//p' "$0" >&2; exit 2 ;;
esac
