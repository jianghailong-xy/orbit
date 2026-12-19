#!/bin/bash
# CPU counters once a second, on .3, from which window.sh build takes each timed step's CPU time. Users' sandboxes keep
# the node busy, so a step's wall time says as much about them as about the runner; its CPU time says far less.
#
#   cpu-log.sh CLH_POD QSD_UNIT RUNC_POD NBD_IMAGE      (runs until it is killed or a Pod is gone)
#
# One line a second, the counters in microseconds:
#   1 epoch (s)
#   2 the Cloud Hypervisor Pod's CPU time   3 its CPU pressure ("some" total)   4 its storage daemon unit's CPU time
#   5 the runc Pod's CPU time               6 its CPU pressure                  7 its rbd-nbd process's CPU time
#   8 the node's busy CPU time, everything included
# then, from KVM's statistics of the VM, counts since it started:
#   9 exits   10 guest pages the host had to fault in (4 KiB each)   11 halts   12 halt polling (ns)   13 interrupts
# and last, 14, the node's I/O pressure ("some" total): how long any task on .3 has been waiting for storage.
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
  tr '\0' ' ' 2>/dev/null < /proc/"$p"/cmdline | grep -q -- "${4:?NBD_IMAGE}" && { nbd=$p; break; }
done
for d in "$clh" "$qsd" "$runc" "/proc/$nbd"; do
  [ -n "$d" ] && [ -d "$d" ] && [ "$d" != /proc/ ] || { echo "cannot find a cgroup or process of $*" >&2; exit 1; }
done
kvm=   # named after the thread that created the VM
for p in $(cat "$clh"/cri-containerd-*.scope/cgroup.procs); do
  for t in /proc/"$p"/task/*; do
    for d in /sys/kernel/debug/kvm/"${t##*/}"-*; do [ ! -d "$d" ] || kvm=$d; done
  done
done
[ -n "$kvm" ] || { echo "no KVM statistics for $1" >&2; exit 1; }
usage() { local k v; while read -r k v; do if [ "$k" = usage_usec ]; then REPLY=$v; return; fi; done < "$1/cpu.stat"; }
pressure() { local line; read -r line < "$1/cpu.pressure"; REPLY=${line##*total=}; }
while [ -e "$clh/cpu.stat" ] && [ -e "$runc/cpu.stat" ]; do   # until a Pod is gone
  line=$EPOCHREALTIME
  usage "$clh"; line+=" $REPLY"; pressure "$clh"; line+=" $REPLY"; usage "$qsd"; line+=" $REPLY"
  usage "$runc"; line+=" $REPLY"; pressure "$runc"; line+=" $REPLY"
  read -r -a s < "/proc/$nbd/stat"; line+=" $(( (s[13] + s[14]) * TICK_US ))"
  read -r _ user nice system _ _ irq softirq _ < /proc/stat
  line+=" $(( (user + nice + system + irq + softirq) * TICK_US ))"
  ok=0 failed=0
  for k in exits pf_fixed halt_exits; do read -r v < "$kvm/$k"; line+=" $v"; done
  read -r ok < "$kvm/halt_poll_success_ns"; read -r failed < "$kvm/halt_poll_fail_ns"; read -r v < "$kvm/irq_injections"
  read -r io < /proc/pressure/io
  echo "$line $((ok + failed)) $v ${io##*total=}"
  sleep 1
done
