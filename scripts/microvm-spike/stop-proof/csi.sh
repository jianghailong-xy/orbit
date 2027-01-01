#!/usr/bin/env bash
# HPC only, with the owner's OK. One namespace, key, image and VM.
#   csi.sh setup
#   csi.sh run SUFFIX BUILD_DIR  # kernel/vmlinux, rootfs/rootfs.erofs, ch-v54.1/cloud-hypervisor-static
#   csi.sh teardown SUFFIX
#   csi.sh check SUFFIX
set -euo pipefail
here=$(cd "$(dirname "$0")/.." && pwd)
repo=$(cd "$here/../.." && pwd)
ip -4 -o addr show wg1 | grep -F ' 10.66.0.2/24 '
action=${1:?setup, run, teardown or check}
if [[ $action == setup ]]; then id=$(openssl rand -hex 4); else id=${2:?run suffix}; fi
[[ $id =~ ^[0-9a-f]{8}$ ]] || exit 2
ns=blk-csi-proof-$id
client=orbit-$ns
disk=kubernetes/$ns/disk
secret=/etc/$client
root=/var/lib/$client
work=/mnt/tmp/$client
unit=orbit-blk-3f8b2c7e-5b1e-4c1a-9d1e-000000000042.service
echo "Scratch proof $id, image $disk, client.$client"
toolbox=quay.io/ceph/ceph:v20.2.5
admin() { cephadm --image "$toolbox" shell -- "$@"; }

# Host mount sources are device paths, usually without the RBD namespace.
# Compare actual devices and XFS mount IDs with the pre-image baseline.
host_storage() {
  lsblk -brno KNAME,MAJ:MIN,SIZE | awk '$1 ~ /^(nbd|rbd)[0-9]+$/ && $3 != 0 {print "device", $0}'
  for dir in /sys/bus/rbd/devices/*; do
    [[ -d $dir ]] || continue
    [[ ! -f $dir/pool_ns || $(cat "$dir/pool_ns") != "$ns" ]]
    echo "krbd $dir"
  done
  for file in /sys/block/nbd*/pid; do
    [[ -e $file ]] || continue
    pid=$(cat "$file")
    cmd=$(tr '\0' ' ' < "/proc/$pid/cmdline")
    [[ $cmd != *"$ns"* ]]
    echo "$file pid $pid"
  done
  awk '/ - xfs / {print "XFS mount", $1, "device", $3}' /proc/1/mountinfo
}

check() {
  units=$(systemctl list-units --all --no-legend --plain "$unit")
  containers=$(docker ps -a --format '{{.Names}}')
  procs=$(ps -eo args)
  [[ -z $units && $containers != *"$client"* ]]
  if grep -F "$client" <<<"$procs" | grep -E '[q]emu-storage-daemon|[c]loud-hypervisor' >/dev/null; then exit 1; fi
  for path in "$work" "$secret" "$root" "/run/credentials/$unit" "/run/systemd/transient/$unit" "/run/systemd/system.control/$unit"; do
    [[ ! -e $path ]]
  done
  echo 'No scratch service, daemon, VM, toolbox, key, credential, socket or build files on HPC.'
  admin bash -euo pipefail -c '
    namespaces=$(rbd namespace ls kubernetes)
    if grep -Fxq "$1" <<<"$namespaces"; then exit 1; fi
    ceph auth ls -f json | python3 -c "import json,sys; sys.exit(any(e[\"entity\"] == sys.argv[1] for e in json.load(sys.stdin)[\"auth_dump\"]))" "client.$2"
    echo "RBD namespace kubernetes/$1 and its images, and client.$2, are absent."
  ' check "$ns" "$client"
}

case $action in
check) check; exit ;;
setup)
  check
  umask 077
  mkdir "$secret"
  host_storage | sort >"$secret/baseline"
  admin rbd namespace create "kubernetes/$ns"
  admin ceph auth get-or-create "client.$client" mon 'profile rbd' osd "profile rbd pool=kubernetes namespace=$ns" >/dev/null
  admin ceph auth get-key "client.$client" | tr -d '\n' >"$secret/ceph-key"
  test -s "$secret/ceph-key"
  admin ceph auth get "client.$client" -f json | jq -e --arg cap "profile rbd pool=kubernetes namespace=$ns" \
    '(if type == "array" then .[0] else . end).caps | select(. == {mon:"profile rbd",osd:$cap})'
  admin rbd create "$disk" --size 1G --image-feature layering,exclusive-lock
  echo "Created $disk at 1 GiB. Use suffix $id for run, teardown and check."
  exit ;;
teardown)
  test -s "$secret/ceph-key"
  desc=$(systemctl show --value -p Description "$unit")
  if [[ $desc == "Orbit storage $ns-record-"* ]]; then
    systemctl thaw "$unit" || true
    systemctl stop "$unit"
  fi
  if mountpoint -q "$root/target"; then umount "$root/target"; fi
  admin rbd rm --no-progress "$disk"
  admin rbd namespace rm "kubernetes/$ns"
  admin ceph auth del "client.$client"
  rm -rf -- "$work" "$root" "$secret"
  exit ;;
run) ;;
*) exit 2 ;;
esac

build=${3:?spike build directory}
test -s "$secret/ceph-key"
test -c /dev/kvm
grep -aFq 'virtio_blk.ignore_wce' "$build/kernel/vmlinux"
(cd "$build/rootfs" && sha256sum -c rootfs.erofs.sha256)
echo "f9ffb9646783233d1f0fb09e77db1fca66499d1041e63bc011b90683c0d49933  $build/ch-v54.1/cloud-hypervisor-static" | sha256sum -c -
mkdir -m 0710 "$work"
chgrp 10001 "$work"
install -m 0555 "$build/ch-v54.1/cloud-hypervisor-static" "$work/cloud-hypervisor"
install -m 0444 "$build/kernel/vmlinux" "$build/rootfs/rootfs.erofs" "$work"
install -d -o 10001 -g 10001 -m 0700 "$work/vm"
(cd "$repo/src/blk-csi" && CGO_ENABLED=0 go test -c -o "$work/proof" .)

# The local toolbox has only the scratch key. HPC's installed librados 18
# rejects this cluster's key format, so give QSD the same v20 client as the CLI.
docker run --pull=never --rm -d --name "$client" --network host --cap-drop ALL --security-opt no-new-privileges \
  -v "$secret:$secret:ro" --entrypoint sleep "$toolbox" 1800 >/dev/null
cleanup() {
  local rc=$?
  trap - EXIT
  set +e
  if [[ -n ${vm:-} ]]; then kill -KILL "$vm" 2>/dev/null; wait "$vm" 2>/dev/null; fi
  if [[ -n ${proof_pid:-} ]]; then exec 4>&-; wait "$proof_pid"; fi
  if [[ -n ${holder:-} ]]; then wait "$holder"; fi
  docker stop -t 1 "$client" >/dev/null || rc=1
  exit "$rc"
}
trap cleanup EXIT
export client
mkdir -m 0700 "$work/bin"
cat >"$work/bin/rbd" <<'CLI'
#!/bin/bash
exec docker exec "$client" "${0##*/}" "$@"
CLI
chmod 0700 "$work/bin/rbd"
ln "$work/bin/rbd" "$work/bin/ceph"
mkdir -m 0755 "$work/rbd20"
for so in librbd.so.1 librados.so.2 ceph/libceph-common.so.2 libthrift-0.15.0.so; do
  docker cp -L "$client:/usr/lib64/$so" "$work/rbd20/"
done
cat >"$work/bin/systemd-run" <<'UNIT'
#!/bin/bash
exec /usr/bin/systemd-run -p "BindReadOnlyPaths=/mnt/tmp/$client/rbd20:/run/orbit-rbd" \
  --setenv=LD_LIBRARY_PATH=/run/orbit-rbd "$@"
UNIT
chmod 0700 "$work/bin/systemd-run"

guest() {
  chgrp 10001 "$root"
  chmod 0710 "$root"
  unshare --net setpriv --reuid=10001 --regid=10001 --groups="$(stat -c %g /dev/kvm)" \
    --inh-caps=-all --bounding-set=-all --no-new-privs env -i "$work/cloud-hypervisor" \
    --kernel "$work/vmlinux" --cpus boot=2 --memory size=2G,shared=on \
    --pmem "file=$work/rootfs.erofs,discard_writes=on,id=root" \
    --disk "vhost_user=on,socket=$root/target/blk.sock,num_queues=2,queue_size=256,id=volume" \
    --cmdline 'console=hvc0 quiet init_on_alloc=1 root=/dev/pmem0 ro rootfstype=erofs rootflags=dax=always orbit.volume=/dev/vda init=/usr/bin/tini virtio_blk.ignore_wce=1 orbit.format=1 -- /sbin/orbit-spike-init' \
    --vsock "cid=3,socket=$work/vm/vsock.sock" --console tty --serial off >"$work/console" 2>&1 </dev/null 4>&- &
  vm=$!
  for _ in $(seq 1 120); do
    grep -aqF 'orbit-stub: online' "$work/console" && break
    kill -0 "$vm" 2>/dev/null || break
    sleep 1
  done
  tail -30 "$work/console"
  grep -aqF 'orbit-stub: online' "$work/console"
  python3 "$here/pod/guest-exec" -s "$work/vm/vsock.sock" <<'GUEST'
set -eu
findmnt -n -t xfs /home/orbit
test "$(blockdev --getsize64 /dev/vda)" = 10737418240
echo 'Guest mounts the grown 10 GiB disk.'
test ! -e /etc/ceph
found=$(find / /home/orbit -xdev \( -name '*.keyring' -o -name ceph.conf -o -name 'ceph.client.*' -o -name ceph-key -o -name ceph-conf \) -print -quit)
test -z "$found"
if env | grep -qi ceph || grep -qi ceph /proc/cmdline; then exit 1; fi
ip -brief link
test -z "$(ip route)"
echo 'No route or Ceph material on guest root, data disk, kernel command line or in the environment.'
GUEST
  echo 'Host devices, active nbd clients and XFS mounts while the guest runs'
  host_storage | sort | tee "$work/running"
  diff -u "$secret/baseline" "$work/running"
  echo "Unchanged from before image creation. No krbd or nbd mapping for $ns."
  refusal=$(python3 "$here/pod/guest-exec" -s "$work/vm/vsock.sock" <"$here/probes/ceph-refusal.sh")
  echo "$refusal"
  grep -Fxq 'addresses tried: 38, connected: 0' <<<"$refusal"
}

coproc PROBE { PATH="$work/bin:$PATH" exec "$work/proof" -test.v -test.timeout=20m -test.run '^TestStopProof28$' -scratch-namespace="$ns"; }
proof_pid=$PROBE_PID
exec 3<&"${PROBE[0]}" 4>&"${PROBE[1]}"
write_fd=${PROBE[1]}
exec {write_fd}>&-
while IFS= read -r line <&3; do
  echo "$line"
  case $line in
    'PROOF open')
      # This independent client is visible only through its watch, just
      # like a remote client. It uses the same restricted key.
      docker exec "$client" python3 -c '
import rados, rbd, sys, time
name = "orbit-" + sys.argv[1]
conf = {"mon_host":"192.168.1.12,192.168.1.11,10.66.0.4", "key":open("/etc/"+name+"/ceph-key").read()}
with rados.Rados(name="client."+name, conffile="/dev/null", conf=conf) as c:
    with c.open_ioctx("kubernetes") as io:
        io.set_namespace(sys.argv[1])
        with rbd.Image(io, "disk"):
            time.sleep(30)
' "$ns" </dev/null 4>&- &
      holder=$!
      echo open >&4 ;;
    'PROOF close')
      wait "$holder"
      holder=
      admin rbd resize "$disk" --size 10G
      echo close >&4 ;;
    'PROOF guest')
      guest
      echo guest >&4 ;;
  esac
done
wait "$proof_pid"
proof_pid=
