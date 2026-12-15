#!/bin/bash
# The capacity estimate's inputs, on .3 (ssh -p 1522 root@10.66.0.3 'bash -s' < node-memory.sh): what .3's memory
# holds now, split into the host's own services and the Pods of each namespace (orbit-cloud holds the runners).
set -u
echo "on $(hostname), wg1 $(ip -4 -o addr show wg1 | awk '{print $4}'), $(date -u +%FT%TZ)"
awk '/^(MemTotal|MemAvailable|AnonPages|Cached|Shmem|SwapTotal):/ { printf "%s %.1f GiB\n", $1, $2 / 1048576 }' /proc/meminfo
cg=/sys/fs/cgroup
gib() { awk -v b="$1" 'BEGIN { printf "%.2f", b / 1073741824 }'; }
anon() { awk '$1 == "anon" { print $2 }' "$1/memory.stat"; }
for s in system.slice kubepods.slice user.slice init.scope; do
  [ -f "$cg/$s/memory.current" ] && echo "cgroup $s: $(gib "$(cat "$cg/$s/memory.current")") GiB, anon $(gib "$(anon "$cg/$s")") GiB"
done
echo "Running Pods on the node, by namespace (memory.current, and the anonymous part the host cannot drop):"
kubectl get pods -A --field-selector spec.nodeName=workstation,status.phase=Running -o json \
  | jq -r '.items[] | "\(.metadata.namespace) \(.metadata.uid)"' \
  | while read -r ns uid; do
      d=$(find $cg/kubepods.slice -maxdepth 2 -type d -name "kubepods*-pod${uid//-/_}.slice" | head -1)
      [ -n "$d" ] && echo "$ns $(cat "$d/memory.current") $(anon "$d")"
    done \
  | awk '{ cur[$1] += $2; an[$1] += $3; n[$1]++ }
         END { for (k in cur) printf "  %-30s %3d pods %7.2f GiB, anon %6.2f GiB\n", k, n[k], cur[k] / 2^30, an[k] / 2^30 }' \
  | sort -k4 -rn
