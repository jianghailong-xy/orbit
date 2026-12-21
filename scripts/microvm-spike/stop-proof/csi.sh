#!/usr/bin/env bash
# HPC, only with the owner's OK for this run on .3 and scratch Ceph.
#   csi.sh run orbit-microvm-spike:TAG    (the flush probe's prebuilt Pod image)
#   csi.sh check 0123abcd                 (the run's printed suffix, read-only)
# Keep the existing runner-egress policy and KVM-yield guard. Never invoke
# the baseline PVC setup or teardown against this scratch namespace.
set -euo pipefail
here=$(cd "$(dirname "$0")/.." && pwd)
repo=$(cd "$here/../.." && pwd)
case ${1:-} in
  run) image=${2:?prebuilt spike image tag}; id=$(openssl rand -hex 4)
       [[ $image =~ ^orbit-microvm-[a-z0-9-]+:[0-9a-f]{12}$ ]] || exit 2 ;;
  check) id=${2:?run suffix} ;;
  *) echo "usage: csi.sh run IMAGE | csi.sh check SUFFIX" >&2; exit 2 ;;
esac
[[ $id =~ ^[0-9a-f]{8}$ ]] || exit 2
ns=blk-csi-proof-$id
client=orbit-$ns
rig=microvm-blk-$id
podns=orbit-$rig
tag=$podns:proof
remote=/root/$podns
unit=orbit-blk-3f8b2c7e-5b1e-4c1a-9d1e-000000000042.service
s3() { ssh -o BatchMode=yes -o ConnectTimeout=15 -o ServerAliveInterval=30 -p 1522 root@10.66.0.3 "$@"; }
admin() { cephadm shell -- "$@"; }
s3 'set -eo pipefail; ip -4 -o addr show wg1 | grep -F " 10.66.0.3/24 "'
echo "Scratch proof $id, namespace kubernetes/$ns, client.$client"

check() {
  s3 "bash -seuo pipefail -s -- $client $podns $unit" <<'HOST'
client=$1 podns=$2 unit=$3
pods=$(kubectl get ns -o name)
units=$(systemctl list-units --all --no-legend --plain "$unit")
images=$(k3s ctr -n k8s.io images ls -q)
procs=$(ps -eo args)
[[ $pods != *"$podns"* && -z $units && $images != *"$podns:proof"* ]]
[[ $procs != *"/root/$podns/kvm-yield.sh"* ]]
if grep -F "$client" <<<"$procs" | grep '[q]emu-storage-daemon' >/dev/null; then exit 1; fi
for path in "/root/$podns" "/etc/$client" "/var/lib/$client" "/run/credentials/$unit" "/run/systemd/transient/$unit"; do
  [[ ! -e $path ]]
done
echo 'No scratch namespace, unit, daemon, image tag, key, credentials or socket files on the node.'
HOST
  admin bash -euo pipefail -c '
    namespaces=$(rbd namespace ls kubernetes)
    if grep -Fxq "$1" <<<"$namespaces"; then exit 1; fi
    ceph auth ls -f json | python3 -c "import json,sys; sys.exit(any(e[\"entity\"] == sys.argv[1] for e in json.load(sys.stdin)[\"auth_dump\"]))" "client.$2"
    echo "RBD namespace kubernetes/$1 and its images, and client.$2, are absent."
  ' check "$ns" "$client"
}
if [[ $1 == check ]]; then check; exit; fi

# Mount sources are device paths, usually without the RBD namespace. Compare
# the host's actual devices and XFS mount IDs with the pre-image baseline.
host_storage() {
  s3 "bash -seuo pipefail -s -- $ns" <<'HOST'
krbd=$(rbd showmapped --format json)
[[ $krbd != *"$1"* ]]
lsblk -brno KNAME,MAJ:MIN,SIZE | awk '$1 ~ /^(nbd|rbd)[0-9]+$/ && $3 != 0 {print "device", $0}'
for file in /sys/block/nbd*/pid; do
  [[ -e $file ]] || continue
  pid=$(cat "$file")
  cmd=$(tr '\0' ' ' < "/proc/$pid/cmdline")
  [[ $cmd != *"$1"* ]]
  echo "$file pid $pid"
done
awk '/ - xfs / {print "XFS mount", $1, "device", $3}' /proc/1/mountinfo
HOST
}

# Check both sides before claiming anything. Never adopt a prior key, volume or unit.
check
baseline=$(host_storage)
work=$(mktemp -d)
created=0 key=0 disk=0 node=0 tagged=0 shipped=0 cluster=0
cleanup() {
  local rc=$?
  trap - EXIT
  set +e
  if [[ -n ${proof_pid:-} ]]; then
    exec 4>&-
    wait "$proof_pid"
  fi
  if [[ -n ${holder:-} ]]; then wait "$holder"; fi
  if (( cluster )); then
    s3 "kubectl delete namespace $podns --ignore-not-found --wait=true --timeout=300s" || rc=1
  fi
  if (( shipped )); then s3 "k3s ctr -n k8s.io images rm docker.io/library/$tag" || rc=1; fi
  if (( tagged )); then docker image rm "$tag" || rc=1; fi
  if (( node )); then
    s3 "bash -seuo pipefail -s -- $client $remote $unit" <<'HOST' || rc=1
client=$1 remote=$2 unit=$3
if [[ -f $remote/kvm-yield.pid ]]; then
  pid=$(cat "$remote/kvm-yield.pid")
  if [[ -r /proc/$pid/cmdline ]] && grep -Fq "$remote/kvm-yield.sh" "/proc/$pid/cmdline"; then kill "$pid"; fi
fi
desc=$(systemctl show --value -p Description "$unit")
if [[ $desc == "Orbit storage ${client#orbit-}-record-"* ]]; then
  systemctl thaw "$unit" || true
  systemctl stop "$unit"
fi
dir=/var/lib/$client
if mountpoint -q "$dir/target"; then umount "$dir/target"; fi
rm -rf -- "$remote" "$dir" "/etc/$client"
HOST
  fi
  if (( disk )); then admin rbd rm --no-progress "kubernetes/$ns/disk" || rc=1; fi
  if (( created )); then admin rbd namespace rm "kubernetes/$ns" || rc=1; fi
  if (( key )); then admin ceph auth del "client.$client" || rc=1; fi
  rm -rf -- "$work"
  exit "$rc"
}
trap cleanup EXIT
(cd "$repo/src/blk-csi" && CGO_ENABLED=0 go test -c -o "$work/proof" .)
"$here/instance.sh" "$rig" "$work/rig"
cd "$work/rig"
# The private stand-in kubelet target is exactly the driver's read-only bind.
sed -i "s|/run/$podns/@QSD@|/var/lib/$client/target|" k8s/clh-pod.yaml
grep -Fq "/var/lib/$client/target" k8s/clh-pod.yaml
admin rbd namespace create "kubernetes/$ns"
created=1
admin ceph auth get-or-create "client.$client" mon 'profile rbd' osd "profile rbd pool=kubernetes namespace=$ns" >/dev/null
key=1
admin rbd create "kubernetes/$ns/disk" --size 1G --image-feature layering,exclusive-lock
disk=1
s3 "mkdir -m 0700 $remote && { mkdir -m 0700 /etc/$client || { rmdir $remote; exit 1; }; }"
node=1
admin ceph auth get-key "client.$client" | s3 "umask 077; tr -d '\n' > /etc/$client/ceph-key"
s3 "cat > $remote/proof && chmod 0700 $remote/proof" < "$work/proof"
docker tag "$image" "$tag"
tagged=1
shipped=1
./spike.sh ship-image "$tag"
cluster=1
./spike.sh setup
s3 "cat > $remote/kvm-yield.sh && setsid -f bash $remote/kvm-yield.sh >$remote/yield.log 2>&1 </dev/null" < probes/kvm-yield.sh

guest() {
  SPIKE_IMAGE=$tag ./spike.sh clh-up proof target pmem 5G 'virtio_blk.ignore_wce=1 orbit.format=1'
  local ready=0
  for _ in $(seq 1 120); do
    if ./spike.sh k logs proof -c vmm 2>/dev/null | grep -F 'orbit-stub: online' >/dev/null; then ready=1; break; fi
    sleep 2
  done
  (( ready )) || return 1
  ./spike.sh guest proof <<'GUEST'
set -eu
findmnt -n -t xfs /home/orbit
test "$(blockdev --getsize64 /dev/vda)" = 2147483648
echo 'Guest mounts the grown 2 GiB disk.'
test ! -e /etc/ceph
found=$(find / /home/orbit -xdev \( -name '*.keyring' -o -name ceph.conf -o -name 'ceph.client.*' -o -name ceph-key -o -name ceph-conf \) -print -quit)
test -z "$found"
if env | grep -qi ceph || grep -qi ceph /proc/cmdline; then exit 1; fi
echo 'No Ceph material on guest root, data disk, kernel command line or in the environment.'
GUEST
  local running
  running=$(host_storage)
  echo "Host devices, active nbd clients and XFS mounts while the guest runs"
  echo "$running"
  diff -u <(sort <<<"$baseline") <(sort <<<"$running")
  echo "Unchanged from before image creation. No krbd or nbd mapping for $ns."
  refusal=$(./spike.sh guest proof < probes/ceph-refusal.sh)
  echo "$refusal"
  grep -Fxq 'addresses tried: 38, connected: 0' <<<"$refusal"
}

coproc PROBE { s3 "$remote/proof -test.v -test.timeout=20m -test.run '^TestStopProof28$' -scratch-namespace=$ns"; }
proof_pid=$PROBE_PID
exec 3<&"${PROBE[0]}" 4>&"${PROBE[1]}"
write_fd=${PROBE[1]}
exec {write_fd}>&-
while IFS= read -r line <&3; do
  echo "$line"
  case $line in
    'PROOF open')
      # The other node holds only this image with the same restricted identity.
      admin python3 -c '
import rados, rbd, subprocess, sys, time
name = "client.orbit-" + sys.argv[1]
key = subprocess.check_output(["ceph", "auth", "get-key", name]).decode().strip()
with rados.Rados(name=name, conffile="/etc/ceph/ceph.conf", conf={"key":key}) as c:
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
      admin rbd resize "kubernetes/$ns/disk" --size 2G
      echo close >&4 ;;
    'PROOF guest')
      guest
      echo guest >&4 ;;
  esac
done
wait "$proof_pid"
proof_pid=
echo "Run csi.sh check $id separately to verify cleanup."
