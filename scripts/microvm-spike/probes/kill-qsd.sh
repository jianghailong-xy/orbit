#!/bin/bash
# Gate 7, on .3 as root: SIGKILL the storage daemon under a running Cloud Hypervisor Pod and time, on .3's clock, how
# long Kubernetes takes to report the Pod terminal (phase Failed or Succeeded).
#   ssh -p 1522 root@10.66.0.3 'bash -s' -- POD QSD < kill-qsd.sh
# The phase is polled: each kubectl get takes about 0.1 s, so a time is good to about 0.3 s. (A `kubectl get -w` tried
# first on 2026-12-15 printed no update in the 60 s after the kill, though both containers had exited within 0.4 s.)
set -u
NS=orbit-microvm-spike POD=${1:?POD} UNIT=orbit-microvm-spike-qsd-${2:?QSD}
phase() { kubectl -n $NS get pod "$POD" -o jsonpath='{.status.phase}' 2>&1; }
since() { awk -v a="$(date +%s.%N)" -v b="$1" 'BEGIN { printf "%.2f", a - b }'; }
echo "on $(hostname), wg1 $(ip -4 -o addr show wg1 | awk '{print $4}')"
echo "before: pod phase $(phase), $UNIT $(systemctl is-active "$UNIT") MainPID $(systemctl show -p MainPID --value "$UNIT")"

t0=$(date +%s.%N)
systemctl kill -s KILL "$UNIT"
echo "SIGKILL to $UNIT at $(date -u -d "@$t0" +%FT%T.%3NZ)"
last= terminal=
while :; do
  p=$(phase) s=$(since "$t0")
  [ "$p" = "$last" ] || { echo "  +$s s: phase $p"; last=$p; }
  case $p in Failed|Succeeded) terminal=$s; break ;; esac
  awk -v s="$s" 'BEGIN { exit !(s > 180) }' && break
  sleep 0.2
done
echo "TERMINAL_AFTER ${terminal:-none} s (gate 7: <= 10 s)"
echo "after: $UNIT $(systemctl is-active "$UNIT")"
kubectl -n $NS get pod "$POD" -o jsonpath='{range .status.containerStatuses[*]}{.name}: exit {.state.terminated.exitCode}, finished {.state.terminated.finishedAt}{"\n"}{end}{range .status.conditions[*]}condition {.type}={.status} {.reason} at {.lastTransitionTime}{"\n"}{end}'
echo "vmm log tail:"
kubectl -n $NS logs "$POD" -c vmm --timestamps --tail 4 | cut -c1-220
