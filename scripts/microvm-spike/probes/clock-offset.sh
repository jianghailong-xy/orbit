#!/bin/bash
# How far the guest's clock is from the host's: the guest has no NTP and keeps time by the TSC, without the frequency
# correction the host's NTP applies. On .3 (ssh ... 'bash -s' -- POD < clock-offset.sh), early and again hours later.
# The vmm container shares the host's clock, so the guest is asked from there: the bracket around its answer is tens
# of milliseconds instead of a kubectl exec's half second. Prints the narrowest of 20 brackets.
POD=${1:?POD}
kubectl -n orbit-microvm-spike exec -i "$POD" -c vmm -- sh -s <<'EOF' | awk '
  { w = ($3 - $1) / 2; if (NR == 1 || w < best) { best = w; off = $2 - ($1 + $3) / 2; up = $4; at = $1 } }
  END { printf "guest clock - host clock = %+.4f s (+/- %.4f), guest uptime %d s, at epoch %d\n", off, best, up, at }'
for i in $(seq 1 20); do
  a=$(date +%s.%N)
  g=$(echo 'date +%s.%N; cut -d" " -f1 /proc/uptime' | python3 /opt/spike-scripts/guest-exec | tr '\n' ' ')
  b=$(date +%s.%N)
  set -- $g
  echo "$a $1 $b $2"
done
EOF
