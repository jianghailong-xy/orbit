#!/bin/bash
# The idle-CPU numbers, on .3 (ssh ... 'bash -s' -- ARGS < cpu-sample.sh):
#
#   cpu-sample.sh LABEL SECONDS POD [UNIT...]
#
# CPU time over SECONDS from cgroup v2 cpu.stat usage_usec: the Pod's cgroup, each of its containers, and each named
# storage-daemon unit, as the average share of one CPU (100% = one CPU busy for the whole window).
LABEL=${1:?LABEL} SECONDS_=${2:?SECONDS} POD=${3:?POD}
shift 3
NS=${NS:-orbit-microvm-spike}   # NS=orbit-cloud reads a live runner Pod the same way
json=$(kubectl -n "$NS" get pod "$POD" -o json) || exit 1
uid=$(jq -r .metadata.uid <<<"$json")
qos=$(jq -r '.status.qosClass | ascii_downcase' <<<"$json")
podcg=$(find /sys/fs/cgroup/kubepods.slice -maxdepth 2 -type d -name "kubepods-$qos-pod${uid//-/_}.slice" | head -1)
[ -n "$podcg" ] || { echo "no cgroup for pod $POD" >&2; exit 1; }
declare -A cg
cg[pod]=$podcg
while read -r name id; do
  [ -d "$podcg/cri-containerd-$id.scope" ] && cg[$name]=$podcg/cri-containerd-$id.scope
done < <(jq -r '.status.containerStatuses[] | "\(.name) \(.containerID | sub("^containerd://"; ""))"' <<<"$json")
for u in "$@"; do cg[$u]=/sys/fs/cgroup/system.slice/$u.service; done
usage() { awk '$1 == "usage_usec" { print $2 }' "$1/cpu.stat"; }
# NBD_IMAGE=<rbd image name>: also the CPU of the rbd-nbd process serving it (a runc runner's storage process), from
# its utime + stime, since it has no cgroup of its own.
nbd_pid=
if [ -n "${NBD_IMAGE:-}" ]; then
  for f in /sys/block/nbd*/pid; do
    p=$(cat "$f" 2>/dev/null) || continue
    tr '\0' ' ' 2>/dev/null < /proc/"$p"/cmdline | grep -q -- "$NBD_IMAGE" && { nbd_pid=$p; break; }
  done
fi
nbd_ticks() { awk '{ print $14 + $15 }' /proc/"$nbd_pid"/stat; }
declare -A before
for k in "${!cg[@]}"; do before[$k]=$(usage "${cg[$k]}"); done
[ -z "$nbd_pid" ] || nbd_before=$(nbd_ticks)
start=$(date +%s.%N)
sleep "$SECONDS_"
end=$(date +%s.%N)
line="$(date -u +%FT%TZ) $LABEL window_s=$(awk -v a="$start" -v b="$end" 'BEGIN { printf "%.1f", b - a }')"
[ -z "$nbd_pid" ] || line+=" rbd-nbd=$(awk -v a="$nbd_before" -v b="$(nbd_ticks)" -v hz="$(getconf CLK_TCK)" -v s="$start" -v e="$end" \
  'BEGIN { printf "%.2f", (b - a) / hz / (e - s) * 100 }')%"
total_units=0
for k in $(printf '%s\n' "${!cg[@]}" | sort); do
  after=$(usage "${cg[$k]}")
  pct=$(awk -v a="${before[$k]}" -v b="$after" -v s="$start" -v e="$end" 'BEGIN { printf "%.2f", (b - a) / ((e - s) * 1e6) * 100 }')
  line+=" $k=${pct}%"
  case " $* " in *" $k "*) total_units=$(awk -v t="$total_units" -v p="$pct" 'BEGIN { print t + p }') ;; esac
done
[ $# -gt 0 ] && line+=" daemons_total=${total_units}%"
echo "$line"
