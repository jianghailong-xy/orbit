#!/bin/bash
# Gate 7, on .3 as root: SIGKILL the storage daemon under a running Cloud Hypervisor Pod and time, on .3's clock, how
# long Kubernetes takes to report the Pod terminal (phase Failed or Succeeded).
#   ssh -p 1522 root@10.66.0.3 'bash -s' -- POD QSD < kill-qsd.sh
set -u
NS=orbit-microvm-spike POD=${1:?POD} UNIT=orbit-microvm-spike-qsd-${2:?QSD}
WATCH=$(mktemp)
echo "on $(hostname), wg1 $(ip -4 -o addr show wg1 | awk '{print $4}')"
echo "before: pod phase $(kubectl -n $NS get pod "$POD" -o jsonpath='{.status.phase}'), $UNIT $(systemctl is-active "$UNIT")" \
  "MainPID $(systemctl show -p MainPID --value "$UNIT")"

# Every update of the Pod, stamped with .3's clock as it arrives.
timeout 120 kubectl -n $NS get pod "$POD" -w -o jsonpath='{.status.phase}{range .status.containerStatuses[*]}{" "}{.name}={.state.terminated.reason}/{.state.terminated.exitCode}{end}{"\n"}' \
  | while IFS= read -r line; do echo "$(date +%s.%N) $line"; done >"$WATCH" &
watcher=$!
sleep 3

t0=$(date +%s.%N)
systemctl kill -s KILL "$UNIT"
echo "SIGKILL to $UNIT at $(date -u -d "@$t0" +%FT%T.%3NZ)"
for _ in $(seq 1 600); do
  grep -qE '^[0-9.]+ (Failed|Succeeded)' "$WATCH" && break
  sleep 0.1
done
pkill -f "kubectl -n $NS get pod $POD -w" 2>/dev/null
wait "$watcher" 2>/dev/null
echo "Pod updates, seconds after the SIGKILL:"
awk -v t0="$t0" '{ t = $1; $1 = ""; printf "  %+.2f s %s\n", t - t0, $0 }' "$WATCH"
terminal=$(awk -v t0="$t0" '$2 ~ /^(Failed|Succeeded)$/ { printf "%.2f", $1 - t0; exit }' "$WATCH")
echo "TERMINAL_AFTER ${terminal:-none} s (gate 7: <= 10 s)"
echo "after: $UNIT $(systemctl is-active "$UNIT")"
kubectl -n $NS get pod "$POD" -o jsonpath='{range .status.containerStatuses[*]}{.name}: exit {.state.terminated.exitCode}, finished {.state.terminated.finishedAt}{"\n"}{end}'
echo "vmm log tail:"
kubectl -n $NS logs "$POD" -c vmm --timestamps --tail 8 | cut -c1-220
rm -f "$WATCH"
