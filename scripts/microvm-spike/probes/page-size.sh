#!/bin/bash
# What the VM itself costs a build when storage does not matter, and how much of that is the guest's memory being mapped
# in 4 KiB pages (not a gate). On .3, through on3.sh, with no other KVM Pod of the spike running:
#
#   SPIKE_IMAGE=... [VARIANTS="runc vm-4k"] page-size.sh ROUNDS [REPS]
#
# guest/go-std.sh builds Go's standard library in memory, with no volume and no network, in four places in turn:
#   runc      natively, in the runner image
#   vm-4k     a VM with the design's memory: shared, as vhost-user needs, so in 4 KiB pages on .3 (shmem_enabled=never)
#   vm-4k-n   the same with init_on_alloc=0 (the design sets 1, finding 2)
#   vm-2m     a VM with private memory, which .3 backs with 2 MiB pages (transparent_hugepage=always), if it has any free
# Each Pod builds REPS times (default 2). One line per build: wall time, and the CPU time the Pod cost the host.
set -euo pipefail
S=$(cd "$(dirname "$0")/.." && pwd)/spike.sh
ROUNDS=${1:?ROUNDS} REPS=${2:-2} NAME=spike-pages
export SPIKE_IMAGE=${SPIKE_IMAGE:-orbit-microvm-spike:8a647333c448}
[ "$(hostname)" = gateway ] || { echo "run it on .3, through on3.sh" >&2; exit 2; }
"$S" check-host
grep -H . /sys/kernel/mm/transparent_hugepage/{enabled,shmem_enabled}
out=$(mktemp)
one() { # ROUND VARIANT
  local json uid cg samples=$out.s log sampler vmm huge=0 h
  "$S" down $NAME >/dev/null
  case $2 in
  runc) "$S" pages-up $NAME runc "$REPS" >/dev/null ;;
  vm-4k) "$S" pages-up $NAME vm on 1 "$REPS" >/dev/null ;;
  vm-4k-n) "$S" pages-up $NAME vm on 0 "$REPS" >/dev/null ;;
  vm-2m) "$S" pages-up $NAME vm off 1 "$REPS" >/dev/null ;;
  esac
  "$S" k wait --for=jsonpath='{.status.phase}'=Running pod/$NAME --timeout=60s >/dev/null
  json=$("$S" k get pod $NAME -o json)
  uid=$(jq -r .metadata.uid <<<"$json")
  cg=$(find /sys/fs/cgroup/kubepods.slice -maxdepth 2 -type d -name "kubepods-*-pod${uid//-/_}.slice" | head -1)
  (while u=$(awk '$1 == "usage_usec" { print $2 }' "$cg/cpu.stat" 2>/dev/null) && [ -n "$u" ]; do
     echo "$EPOCHREALTIME $u"
     sleep 0.5
   done >"$samples") & sampler=$!
  for _ in $(seq 1 600); do
    log=$("$S" k logs $NAME 2>/dev/null | tr -d '\r' || true)
    grep -q '^BENCH done' <<<"$log" && break
    vmm=$(pgrep -f '/[c]loud-hypervisor --kernel' | head -1 || true)
    h=$(awk '/^(AnonHugePages|ShmemPmdMapped):/ { s += $2 } END { print int(s / 1024) }' "/proc/${vmm:-none}/smaps_rollup" 2>/dev/null || true)
    [ "${h:-0}" -le "$huge" ] || huge=$h
    [ "$("$S" k get pod $NAME -o "jsonpath={.status.phase}")" = Failed ] && break
    sleep 3
  done
  kill $sampler 2>/dev/null; wait $sampler 2>/dev/null || true
  [ "$1" != 1 ] || echo "$2: $(grep -a '^kernel' <<<"$log"); at most $huge MiB of the VMM's memory in 2 MiB pages"
  grep -aE '^BENCH [0-9]' <<<"$log" | while read -r _ rep s e status; do
    awk -v s="${s#start=}" -v e="${e#end=}" -v v="$2" -v r="$1.$rep" -v st="$status" '
      { t[NR] = $1; u[NR] = $2 }
      function at(x,  i) { for (i = 2; i < NR && t[i] < x; i++); return u[i-1] + (u[i] - u[i-1]) * (x - t[i-1]) / (t[i] - t[i-1]) }
      END { printf "PAGES\t%s\t%s\twall=%.1f\tcpu=%.1f\t%s\n", v, r, e - s, (at(e) - at(s)) / 1e6, st }' "$samples"
  done | tee -a "$out"
  grep -q '^BENCH done' <<<"$log" || { echo "$2 round $1 did not finish; its last output:"; tail -5 <<<"$log"; }
  "$S" down $NAME >/dev/null
}
read -ra variants <<<"${VARIANTS:-runc vm-4k vm-4k-n vm-2m}"
for round in $(seq 1 "$ROUNDS"); do
  for i in "${!variants[@]}"; do one "$round" "${variants[$(( (i + round - 1) % ${#variants[@]} ))]}"; done
done
awk -F'\t' '/^PAGES/ { split($4, w, "="); split($5, c, "="); n[$2]++; W[$2, n[$2]] = w[2]; C[$2, n[$2]] = c[2] }
  function least(a, v,  i, m) { m = a[v, 1]; for (i = 2; i <= n[v]; i++) if (a[v, i] < m) m = a[v, i]; return m }
  END { for (v in n) printf "LEAST\t%s\truns=%d wall=%.1f (x%.3f of runc) cpu=%.1f (x%.3f of runc)\n", v, n[v], least(W, v), least(W, v) / least(W, "runc"), least(C, v), least(C, v) / least(C, "runc") }' "$out" | sort
rm -f "$out" "$out.s"
