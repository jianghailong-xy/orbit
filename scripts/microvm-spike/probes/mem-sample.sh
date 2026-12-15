#!/bin/bash
# Gate 1's numbers, sampled on .3 (ssh ... 'bash -s' -- ARGS < mem-sample.sh):
#
#   mem-sample.sh LABEL POD [QSD_UNIT] [INTERVAL_S] [COUNT]
#
# One line per sample, MiB: the Pod's cgroup (memory.current and its anon/file/shmem), each container's cgroup, the
# storage daemon's unit cgroup, and the RSS and PSS of each container's processes and of the daemon. The cgroups are
# what the host really holds for the runner: a guest page is charged once, to whoever touched it first (with
# init_on_alloc=1, the VMM), while RSS counts a page in every process that maps it (the VMM, the daemon and passt all
# map guest memory), so RSS sums overstate and PSS splits shared pages.
LABEL=${1:?LABEL} POD=${2:?POD} UNIT=${3:-} INTERVAL=${4:-10} COUNT=${5:-1}
NS=orbit-microvm-spike
mib() { awk -v b="${1:-0}" 'BEGIN { printf "%.0f", b / 1048576 }'; }
stat_of() { awk -v k="$2" '$1 == k { print $2 }' "$1/memory.stat"; }
procs_rss_pss() { # CGROUP -> "rss pss" in MiB, summed over its processes
  local rss=0 pss=0 p r s
  for p in $(cat "$1"/cgroup.procs 2>/dev/null); do
    read -r r s < <(awk '/^Rss:/ { r = $2 } /^Pss:/ { s = $2 } END { print r + 0, s + 0 }' /proc/"$p"/smaps_rollup 2>/dev/null)
    rss=$((rss + ${r:-0})); pss=$((pss + ${s:-0}))
  done
  echo "$((rss / 1024)) $((pss / 1024))"
}
json=$(kubectl -n "$NS" get pod "$POD" -o json) || exit 1
uid=$(jq -r .metadata.uid <<<"$json")
qos=$(jq -r '.status.qosClass | ascii_downcase' <<<"$json")
podcg=$(find /sys/fs/cgroup/kubepods.slice -maxdepth 2 -type d -name "kubepods-$qos-pod${uid//-/_}.slice" | head -1)
[ -n "$podcg" ] || { echo "no cgroup for pod $POD ($uid, $qos)" >&2; exit 1; }
mapfile -t containers < <(jq -r '.status.containerStatuses[] | "\(.name) \(.containerID | sub("^containerd://"; ""))"' <<<"$json")
unitcg=
[ -n "$UNIT" ] && unitcg=/sys/fs/cgroup/system.slice/$UNIT.service
for ((i = 0; i < COUNT; i++)); do
  line="$(date -u +%FT%TZ) $LABEL pod=$(mib "$(cat "$podcg/memory.current")")"
  line+=" pod_anon=$(mib "$(stat_of "$podcg" anon)") pod_file=$(mib "$(stat_of "$podcg" file)") pod_shmem=$(mib "$(stat_of "$podcg" shmem)")"
  for c in "${containers[@]}"; do
    name=${c%% *} id=${c#* }
    cg=$podcg/cri-containerd-$id.scope
    [ -d "$cg" ] || continue
    read -r rss pss < <(procs_rss_pss "$cg")
    line+=" $name=$(mib "$(cat "$cg/memory.current")") ${name}_rss=$rss ${name}_pss=$pss"
  done
  if [ -n "$unitcg" ] && [ -d "$unitcg" ]; then
    read -r rss pss < <(procs_rss_pss "$unitcg")
    line+=" qsd=$(mib "$(cat "$unitcg/memory.current")") qsd_shmem=$(mib "$(stat_of "$unitcg" shmem)") qsd_rss=$rss qsd_pss=$pss"
  fi
  echo "$line"
  [ $((i + 1)) -lt "$COUNT" ] && sleep "$INTERVAL"
done
