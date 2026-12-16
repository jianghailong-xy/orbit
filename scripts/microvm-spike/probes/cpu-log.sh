#!/bin/bash
# CPU counters once a second, on .3, from which window.sh build takes each timed step's CPU time. Users' sandboxes keep
# the node busy, so a step's wall time says as much about them as about the runner; its CPU time says far less.
#
#   cpu-log.sh CLH_POD QSD_UNIT RUNC_POD NBD_IMAGE      (runs until it is killed)
#
# One line a second, the counters in microseconds:
#   1 epoch (s)
#   2 the Cloud Hypervisor Pod's CPU time   3 its CPU pressure ("some" total)   4 its storage daemon unit's CPU time
#   5 the runc Pod's CPU time               6 its CPU pressure                  7 its rbd-nbd process's CPU time
#   8 the node's busy CPU time, everything included
# The guest's kernel runs inside its vCPU threads, so 2 holds its file system and block work. The same work for runc
# is partly done by the host's kernel threads (nbd, XFS write-back), which no Pod is charged for: only 8 has it.
NS=orbit-microvm-spike
TICK_US=$((1000000 / $(getconf CLK_TCK)))
podcg() { # POD -> its cgroup directory
  local json uid qos
  json=$(kubectl -n "$NS" get pod "$1" -o json) || return 1
  uid=$(jq -r .metadata.uid <<<"$json")
  qos=$(jq -r '.status.qosClass | ascii_downcase' <<<"$json")
  find /sys/fs/cgroup/kubepods.slice -maxdepth 2 -type d -name "kubepods-$qos-pod${uid//-/_}.slice" | head -1
}
clh=$(podcg "${1:?CLH_POD}") qsd=/sys/fs/cgroup/system.slice/${2:?QSD_UNIT}.service runc=$(podcg "${3:?RUNC_POD}")
nbd=
for f in /sys/block/nbd*/pid; do
  p=$(cat "$f" 2>/dev/null) || continue
  tr '\0' ' ' < /proc/"$p"/cmdline 2>/dev/null | grep -q -- "${4:?NBD_IMAGE}" && { nbd=$p; break; }
done
for d in "$clh" "$qsd" "$runc" "/proc/$nbd"; do
  [ -n "$d" ] && [ -d "$d" ] && [ "$d" != /proc/ ] || { echo "cannot find a cgroup or process of $*" >&2; exit 1; }
done
usage() { local k v; while read -r k v; do if [ "$k" = usage_usec ]; then REPLY=$v; return; fi; done < "$1/cpu.stat"; }
pressure() { local line; read -r line < "$1/cpu.pressure"; REPLY=${line##*total=}; }
while :; do
  line=$EPOCHREALTIME
  usage "$clh"; line+=" $REPLY"; pressure "$clh"; line+=" $REPLY"; usage "$qsd"; line+=" $REPLY"
  usage "$runc"; line+=" $REPLY"; pressure "$runc"; line+=" $REPLY"
  read -r -a s < "/proc/$nbd/stat"; line+=" $(( (s[13] + s[14]) * TICK_US ))"
  read -r _ user nice system _ _ irq softirq _ < /proc/stat
  echo "$line $(( (user + nice + system + irq + softirq) * TICK_US ))"
  sleep 1
done
