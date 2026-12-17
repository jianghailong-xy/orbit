#!/bin/bash
# Gate 1's numbers, sampled on .3 (ssh ... 'bash -s' -- ARGS < mem-sample.sh):
#
#   mem-sample.sh LABEL POD [QSD_UNIT[,QSD_UNIT...]] [INTERVAL_S] [COUNT]
#
# With several units (the idle Pod's eight daemons), the daemon figures are their sums.
# One line per sample, MiB: the Pod's cgroup (memory.current and its anon/file/shmem; memory.peak since the Pod
# started, and its OOM kills), each container's cgroup, the storage daemon's unit cgroup, and the RSS and PSS of each
# container's processes and of the daemon. The cgroups are what the host really holds for the runner: a guest page is
# charged once, to whoever touched it first (with init_on_alloc=1, the VMM), while RSS counts a page in every process
# that maps it (the VMM, the daemon and passt all map guest memory), so RSS sums overstate and PSS splits shared pages.
#
# NBD_IMAGE=<rbd image name> adds the RSS and PSS of the rbd-nbd process serving that image: a runc runner's host-side
# storage process, the counterpart of the daemon unit. It lives in ceph-csi's plugin container, so no cgroup of its own.
LABEL=${1:?LABEL} POD=${2:?POD} UNIT=${3:-} INTERVAL=${4:-10} COUNT=${5:-1}
NS=${NS:-orbit-microvm-spike}   # NS=orbit-cloud reads a live runner Pod the same way
nbd_pid() { # the rbd-nbd process whose command line names $NBD_IMAGE
  local f p
  for f in /sys/block/nbd*/pid; do
    p=$(cat "$f" 2>/dev/null) || continue
    tr '\0' ' ' 2>/dev/null < /proc/"$p"/cmdline | grep -q -- "$NBD_IMAGE" && { echo "$p"; return; }
  done
}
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
units=()
for u in ${UNIT//,/ }; do units+=("/sys/fs/cgroup/system.slice/$u.service"); done
for ((i = 0; i < COUNT; i++)); do
  line="$(date -u +%FT%TZ) $LABEL pod=$(mib "$(cat "$podcg/memory.current")")"
  line+=" pod_anon=$(mib "$(stat_of "$podcg" anon)") pod_file=$(mib "$(stat_of "$podcg" file)") pod_shmem=$(mib "$(stat_of "$podcg" shmem)")"
  line+=" pod_peak=$(mib "$(cat "$podcg/memory.peak")") pod_oom_kills=$(awk '$1 == "oom_kill" { print $2 }' "$podcg/memory.events")"
  for c in "${containers[@]}"; do
    name=${c%% *} id=${c#* }
    cg=$podcg/cri-containerd-$id.scope
    [ -d "$cg" ] || continue
    read -r rss pss < <(procs_rss_pss "$cg")
    line+=" $name=$(mib "$(cat "$cg/memory.current")") ${name}_rss=$rss ${name}_pss=$pss"
  done
  if [ ${#units[@]} -gt 0 ]; then
    cur=0 shm=0 rss=0 pss=0 n=0
    for ucg in "${units[@]}"; do
      [ -d "$ucg" ] || continue
      read -r r s < <(procs_rss_pss "$ucg")
      cur=$((cur + $(cat "$ucg/memory.current"))) shm=$((shm + $(stat_of "$ucg" shmem))) rss=$((rss + r)) pss=$((pss + s)) n=$((n + 1))
    done
    line+=" qsd_units=$n qsd=$(mib "$cur") qsd_shmem=$(mib "$shm") qsd_rss=$rss qsd_pss=$pss"
  fi
  if [ -n "${NBD_IMAGE:-}" ]; then
    p=$(nbd_pid)
    if [ -n "$p" ]; then
      read -r r s < <(awk '/^Rss:/ { r = $2 } /^Pss:/ { s = $2 } END { print r + 0, s + 0 }' /proc/"$p"/smaps_rollup)
      line+=" nbd_rss=$((r / 1024)) nbd_pss=$((s / 1024))"
    else
      line+=" nbd=none"
    fi
  fi
  echo "$line"
  if [ $((i + 1)) -lt "$COUNT" ]; then sleep "$INTERVAL"; fi
done
