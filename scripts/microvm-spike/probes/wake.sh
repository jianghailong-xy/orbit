#!/bin/bash
# Gate 4, run on HPC: one wake, timed on .3's clock. The start is the Pod's create (and, for Cloud Hypervisor, also
# the storage daemon's start, which takes the place of today's rbd-nbd map); the end is the CRI timestamp of the
# runner's first "online ->" log line.
#   SPIKE_IMAGE=... wake.sh clh NAME QSD IMAGE ROOT MEM REP   the Pod and its daemon down, the volume formatted
#   wake.sh runc REP                                          spike-runc down and its volume unstaged
# Prints: WAKE <env> <rep> <from create s> <from daemon start s> <online timestamp>
set -euo pipefail
S=$(cd "$(dirname "$0")/.." && pwd)/spike.sh
secs() { date -u -d "$1" +%s.%N; }
kind=${1:?clh or runc}; shift
qsd_start=
case $kind in
clh)
  name=${1:?NAME} qsd=${2:?QSD} image=${3:?IMAGE} root=${4:?ROOT} mem=${5:?MEM} rep=${6:?REP} container=vmm
  out=$("$S" qsd "$qsd" "$image"); echo "$out"
  qsd_start=$(sed -n 's/^qsd-start //p' <<<"$out")
  create=$("$S" clh-up "$name" "$qsd" "$root" "$mem") ;;
runc)
  rep=${1:?REP} name=spike-runc container=runner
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
