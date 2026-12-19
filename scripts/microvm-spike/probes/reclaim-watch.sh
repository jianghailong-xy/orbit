#!/bin/bash
# Why the runc runner reads the same files from Ceph again and again: on .3, read only.
#   ssh ... 'bash -s' -- SECONDS EVERY < reclaim-watch.sh
# Every EVERY seconds: what the host's kernel reclaimed (its background thread, and tasks that had to wait for it), how
# many huge pages it could and could not allocate, what the runc runner lost and had to read again, how much page cache
# it has, the host's free memory, and its free blocks of 2 MiB and 4 MiB. Counts are 4 KiB pages since boot or Pod start.
uid=$(kubectl -n orbit-microvm-spike get pod spike-runc -o jsonpath='{.metadata.uid}' | tr - _)
cg=$(find /sys/fs/cgroup/kubepods.slice -maxdepth 2 -type d -name "kubepods*-pod$uid.slice")
[ -n "$cg" ] || { echo "no runc runner" >&2; exit 1; }
echo "on $(hostname), $(uname -r), up $(($(cut -d. -f1 /proc/uptime) / 86400)) days; transparent huge pages $(cat /sys/kernel/mm/transparent_hugepage/enabled)"
echo "time kswapd_pages direct_pages thp_ok thp_failed | runner: reclaimed read_again cache_MiB | host: free_GiB available_GiB free_2M_blocks free_4M_blocks"
for ((i = 0; i <= $1 / $2; i++)); do
  [ "$i" = 0 ] || sleep "$2"
  [ -e "$cg/memory.stat" ] || { echo "the runc runner is gone"; break; }
  echo "$(date -u +%T) $(awk '{ v[$1] = $2 } END { printf "%.0f %.0f %.0f %.0f", v["pgsteal_kswapd"], v["pgsteal_direct"], v["thp_fault_alloc"], v["thp_fault_fallback"] }' /proc/vmstat)" \
    "| $(awk '{ v[$1] = $2 } END { printf "%.0f %.0f %.0f", v["pgsteal"], v["workingset_refault_file"], v["file"] / 1048576 }' "$cg/memory.stat")" \
    "| $(awk '/^MemFree/ { f = $2 } /^MemAvailable/ { a = $2 } END { printf "%.1f %.1f", f / 1048576, a / 1048576 }' /proc/meminfo)" \
    "$(awk '/Normal/ { print $14, $15 }' /proc/buddyinfo)"
done
