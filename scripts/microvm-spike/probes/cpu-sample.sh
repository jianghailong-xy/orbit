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
declare -A before
for k in "${!cg[@]}"; do before[$k]=$(usage "${cg[$k]}"); done
start=$(date +%s.%N)
sleep "$SECONDS_"
end=$(date +%s.%N)
line="$(date -u +%FT%TZ) $LABEL window_s=$(awk -v a="$start" -v b="$end" 'BEGIN { printf "%.1f", b - a }')"
total_units=0
for k in $(printf '%s\n' "${!cg[@]}" | sort); do
  after=$(usage "${cg[$k]}")
  pct=$(awk -v a="${before[$k]}" -v b="$after" -v s="$start" -v e="$end" 'BEGIN { printf "%.2f", (b - a) / ((e - s) * 1e6) * 100 }')
  line+=" $k=${pct}%"
  case " $* " in *" $k "*) total_units=$(awk -v t="$total_units" -v p="$pct" 'BEGIN { print t + p }') ;; esac
done
[ $# -gt 0 ] && line+=" daemons_total=${total_units}%"
echo "$line"
