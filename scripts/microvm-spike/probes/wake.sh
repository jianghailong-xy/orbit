#!/bin/bash
# Gate 4, run on HPC: one wake, timed on .3's clock. The start is the Pod's create (and, for Cloud Hypervisor, also
# the storage daemon's start, which takes the place of today's rbd-nbd map); the end is the CRI timestamp of the
# runner's first "online ->" log line.
#   SPIKE_IMAGE=... [GUEST_ARGS=...] wake.sh clh NAME QSD IMAGE ROOT MEM REP   (the volume already formatted;
#                                                     GUEST_ARGS go on the guest's kernel command line)
#   wake.sh runc REP
# Each run first takes the runner down as a sleep would: the Pod deleted and, for Cloud Hypervisor, its daemon
# stopped; for runc, until the PVC's RBD image is no longer mapped on the node (the CSI unstage).
# Prints: WAKE <env> <rep> <from create s> <from daemon start s> <online timestamp>
set -euo pipefail
S=$(cd "$(dirname "$0")/.." && pwd)/spike.sh
# On .3 itself (on3.sh runs the window's phases there), commands run locally; anywhere else, over ssh.
if [ "$(hostname)" = gateway ] && ip -4 -o addr show wg1 2>/dev/null | grep -q ' 10\.66\.0\.3/'; then
  s3() { bash -c "$*"; }
else
  s3() { ssh -p 1522 -o BatchMode=yes -o ConnectTimeout=15 root@10.66.0.3 "$@"; }
fi
secs() { date -u -d "$1" +%s.%N; }
runc_image() { s3 'kubectl get pv "$(kubectl -n orbit-microvm-spike get pvc spike-runc-home -o jsonpath={.spec.volumeName})" \
  -o jsonpath={.spec.csi.volumeAttributes.imageName}'; }
mapped() { # IMAGE: how many rbd-nbd processes on .3 serve it
  s3 "for p in /sys/block/nbd*/pid; do { tr '\\0' ' ' < /proc/\$(cat \$p)/cmdline; } 2>/dev/null; echo; done | grep -c -- '$1' || true"
}
kind=${1:?clh or runc}; shift
qsd_start=
case $kind in
clh)
  name=${1:?NAME} qsd=${2:?QSD} image=${3:?IMAGE} root=${4:?ROOT} mem=${5:?MEM} rep=${6:?REP} container=vmm
  "$S" down "$name" >/dev/null
  "$S" qsd-stop "$qsd" >/dev/null
  sleep 5
  out=$("$S" qsd "$qsd" "$image"); echo "$out"
  qsd_start=$(sed -n 's/^qsd-start //p' <<<"$out")
  create=$("$S" clh-up "$name" "$qsd" "$root" "$mem" "${GUEST_ARGS:-}") ;;
runc)
  rep=${1:?REP} name=spike-runc container=runner
  "$S" down "$name" >/dev/null
  img=$(runc_image)
  for _ in $(seq 1 60); do [ "$(mapped "$img")" = 0 ] && break; sleep 2; done
  [ "$(mapped "$img")" = 0 ] || { echo "$img still mapped 2 minutes after the Pod was deleted" >&2; exit 1; }
  echo "$img unmapped; waking"
  sleep 5
  create=$("$S" runc-up) ;;
*) exit 2 ;;
esac
echo "$create"
create_start=$(sed -n 's/^create-start //p' <<<"$create")
line=
for _ in $(seq 1 240); do
  line=$("$S" k logs --timestamps "$name" -c "$container" 2>/dev/null | grep -a -m1 'online -> ' || true)
  [ -n "$line" ] && break
  sleep 0.5
done
[ -n "$line" ] || { echo "no online line within about 2 minutes" >&2; exit 1; }
echo "$line" | cut -c1-200
online=${line%% *}
from_create=$(awk -v a="$(secs "$create_start")" -v b="$(secs "$online")" 'BEGIN { printf "%.2f", b - a }')
from_daemon=-
[ -z "$qsd_start" ] || from_daemon=$(awk -v a="$(secs "$qsd_start")" -v b="$(secs "$online")" 'BEGIN { printf "%.2f", b - a }')
printf 'WAKE\t%s\t%s\t%s\t%s\t%s\n' "$kind" "$rep" "$from_create" "$from_daemon" "$online"
