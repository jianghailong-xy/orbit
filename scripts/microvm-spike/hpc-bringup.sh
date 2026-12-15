#!/usr/bin/env bash
# Bring the spike VM up on HPC (not .3) with Docker standing in for the Pod: passt in a `net` container, the launcher
# in a `vmm` container sharing its network namespace (uid 10001, no capabilities, Docker's default seccomp), and a
# host qemu-storage-daemon serving a sparse file over vhost-user-blk. Functional checks only; nothing here is timed.
#
#   hpc-bringup.sh up TAG [GUEST_ARGS]    start (GUEST_ARGS e.g. "orbit.format=1" on the first boot)
#   hpc-bringup.sh exec < script          run a script in the guest as root
#   hpc-bringup.sh down                   stop the VM, the containers and the daemon
set -euo pipefail
HERE=$(cd "$(dirname "$0")" && pwd)
BASE=/run/spike-hpc
VOL=/mnt/tmp/microvm-spike/hpc-vol.raw
cmd=${1:?usage: hpc-bringup.sh up TAG [GUEST_ARGS] | exec | down}

case "$cmd" in
up)
  TAG=${2:?image tag}
  GUEST_ARGS=${3:-}
  mkdir -p "$BASE/vm" "$BASE/blk"
  chown 10001:10001 "$BASE/vm"
  [ -e "$VOL" ] || truncate -s 20G "$VOL"
  if ! systemctl is-active --quiet spike-hpc-qsd; then
    rm -f "$BASE/blk/blk.sock"   # a killed daemon leaves its socket behind
    systemd-run --unit=spike-hpc-qsd --collect --quiet -p MemoryMax=1G \
      /usr/bin/qemu-storage-daemon \
        --object iothread,id=iot0 \
        --blockdev "driver=file,node-name=file0,filename=$VOL,cache.direct=off,discard=unmap" \
        --blockdev "driver=raw,node-name=vol0,file=file0,discard=unmap" \
        --export "type=vhost-user-blk,id=exp0,node-name=vol0,addr.type=unix,addr.path=$BASE/blk/blk.sock,writable=on,num-queues=2,iothread=iot0"
    for _ in $(seq 1 50); do [ -S "$BASE/blk/blk.sock" ] && break; sleep 0.1; done
    chown 10001:10001 "$BASE/blk/blk.sock"
  fi
  docker rm -f spike-net spike-vmm >/dev/null 2>&1 || true
  docker run -d --name spike-net --user 10001:10001 --cap-drop ALL \
    --security-opt seccomp=unconfined --security-opt apparmor=unconfined \
    -v "$BASE/vm:/run/vm" "$TAG" \
    passt --vhost-user -f -q -4 --socket /run/vm/passt.sock -a 10.0.2.15 -n 24 -g 10.0.2.2 --no-map-gw \
      -t none -u none --no-dhcp --no-dhcpv6 --no-ndp --no-ra --dns-forward 10.0.2.3 -1 >/dev/null
  kvm_gid=$(getent group kvm | cut -d: -f3)
  docker run -d --name spike-vmm --network container:spike-net --user 10001:10001 --group-add "$kvm_gid" \
    --read-only --cap-drop ALL --security-opt no-new-privileges --device /dev/kvm \
    -v "$BASE/vm:/run/vm" -v "$BASE/blk:/run/orbit-blk:ro" -v "$HERE/pod:/opt/spike-scripts:ro" \
    -e VCPUS=2 -e MEM="${MEM:-1G}" -e ROOT="${ROOT:-blk}" -e GUEST_ARGS="$GUEST_ARGS" -e SCRIPTS=/opt/spike-scripts \
    "$TAG" /opt/spike-scripts/launcher.sh >/dev/null
  echo "started; console: docker logs -f spike-vmm"
  ;;
exec)
  docker exec -i spike-vmm python3 /opt/spike-scripts/guest-exec
  ;;
down)
  docker stop -t 60 spike-vmm >/dev/null 2>&1 || true
  docker logs spike-vmm 2>&1 | tail -5 || true
  docker rm -f spike-vmm spike-net >/dev/null 2>&1 || true
  systemctl stop spike-hpc-qsd 2>/dev/null || true
  rm -rf "$BASE"
  ;;
*)
  echo "usage: hpc-bringup.sh up TAG [GUEST_ARGS] | exec | down" >&2
  exit 2
  ;;
esac
