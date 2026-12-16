#!/bin/bash
# The capacity estimate's inputs, on .3 (ssh -p 1522 root@10.66.0.3 'bash -s' < node-memory.sh), best with the spike's
# own Pods down: what .3's memory holds now, split into the host's own services and the Pods of each namespace
# (orbit-cloud holds the runners); what would be available if no runner and no sandbox were up; and what each namespace
# requests of the scheduler.
set -u
echo "on $(hostname), wg1 $(ip -4 -o addr show wg1 | awk '{print $4}'), $(date -u +%FT%TZ), load $(cut -d' ' -f1-3 /proc/loadavg)"
awk '/^(MemTotal|MemAvailable|AnonPages|Cached|Shmem|SUnreclaim|SwapTotal):/ { printf "%s %.1f GiB  ", $1, $2 / 1048576 } END { print "" }' /proc/meminfo
# ZFS's own read cache is outside "available", although ZFS gives part of it back when memory runs short.
[ ! -r /proc/spl/kstat/zfs/arcstats ] || awk '{ v[$1] = $3 / 2^30 } END {
  printf "ZFS read cache: %.1f GiB; its limits: %.1f to %.1f GiB\n", v["size"], v["c_min"], v["c_max"] }' /proc/spl/kstat/zfs/arcstats
cg=/sys/fs/cgroup
gib() { awk -v b="$1" 'BEGIN { printf "%.2f", b / 1073741824 }'; }
held() { awk '$1 == "anon" || $1 == "shmem" { s += $2 } END { printf "%.0f", s }' "$1/memory.stat"; }
for s in system.slice kubepods.slice user.slice; do
  [ -f "$cg/$s/memory.current" ] && echo "cgroup $s: $(gib "$(cat "$cg/$s/memory.current")") GiB, $(gib "$(held "$cg/$s")") GiB of it anonymous or shared memory"
done
pods=$(kubectl get pods -A --field-selector spec.nodeName=workstation,status.phase=Running -o json)
echo "Running Pods on the node, by namespace: what they hold, the part of it the host cannot drop (anonymous and shared memory), and what they request:"
jq -r '.items[] | "\(.metadata.namespace) \(.metadata.uid) \([.spec.containers[].resources.requests.cpu // "0" | if endswith("m") then (rtrimstr("m") | tonumber) else (tonumber * 1000) end] | add)"' <<<"$pods" \
  | while read -r ns uid cpu; do
      d=$(find $cg/kubepods.slice -maxdepth 2 -type d -name "kubepods*-pod${uid//-/_}.slice" | head -1)
      [ -n "$d" ] && echo "$ns $(cat "$d/memory.current") $(held "$d") $cpu"
    done \
  | awk -v avail="$(awk '/^MemAvailable/ { print $2 * 1024 }' /proc/meminfo)" '
      { cur[$1] += $2; h[$1] += $3; cpu[$1] += $4; n[$1]++ }
      END { for (k in cur) { printf "  %-30s %3d pods %7.2f GiB, %6.2f GiB kept, %5d millicores\n", k, n[k], cur[k] / 2^30, h[k] / 2^30, cpu[k]
              if (k ~ /^orbit-(cloud|cloud-sandboxes|microvm-spike)$/) mine += h[k]; else rest += cpu[k] }
            printf "available with no runner, no sandbox and no spike Pod: %.1f GiB; requested by all other Pods: %d millicores\n", (avail + mine) / 2^30, rest }' \
  | sort -k4 -rn
echo "allocatable: $(kubectl get node workstation -o json | jq -r '.status.allocatable | "cpu \(.cpu), memory \(.memory), KVM slots \(."devices.kubevirt.io/kvm")"')"
