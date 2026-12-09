#!/bin/bash
# The task's own target: N throwaway Pods in orbit-cloud (runner-egress) whose first connection goes to
# the blocked LAN SSH service 10.66.0.2:22. Run only after prod-run.sh has shown the gate holds
# (0 of 30), so no banner reads reach .2 (the README avoided this target for fail2ban's sake).
set -u
N=${N:-30}
here=$(cd "$(dirname "$0")/.." && pwd)
SSH=(ssh -o BatchMode=yes -p 1522 root@10.66.0.3)
IMG=docker.io/alpine/k8s@sha256:13dc944ef9f90986517337e9145e0f25457a825ff2b5c285e06252542326e5aa
"${SSH[@]}" 'rm -rf /root/netpol-window-lan22 && mkdir -p /root/netpol-window-lan22'
scp -q -P 1522 "$here/probe-pod.sh" "$here/run-probes.sh" root@10.66.0.3:/root/netpol-window-lan22/
"${SSH[@]}" bash -s -- "$N" "$IMG" <<'REMOTE'
cd /root/netpol-window-lan22
echo "== $(date -u +%FT%TZ) gate: $(systemctl is-active orbit-pod-egress-gate)"
# The gate rewrites its chain (counters reset) whenever the Pod list changes, so sample the DROP
# counter every 0.1 s and keep the last value seen for each chain version (its digest stamp).
touch /root/netpol-window-lan22/sampling
( while [ -e /root/netpol-window-lan22/sampling ]; do
    iptables -w 5 -t mangle -L ORBIT-POD-GATE -v -n -x 2>/dev/null | awk '/orbit-pod-egress-gate [0-9a-f]+/ {match($0, /orbit-pod-egress-gate [0-9a-f]+/); st=substr($0, RSTART+22, RLENGTH-22)} $3=="DROP" {print st, $1}'
    sleep 0.1
  done > /root/netpol-window-lan22/drops.txt ) &
./run-probes.sh orbit-cloud "$1" "$2" "10.66.0.2/22" /root/netpol-window-lan22/logs
rm -f /root/netpol-window-lan22/sampling; wait
# One run = consecutive samples of one chain version; its highest count is what that version dropped.
awk '{if ($1 != ps) {t += pm; if (pm > 0) k++; n++; pm = 0} ps = $1; if ($2 > pm) pm = $2} END {t += pm; if (pm > 0) k++; printf "== gate DROP counter, sampled every 0.1 s: %d packets dropped, over %d chain versions in turn (%d of them with drops)\n", t, n, k}' /root/netpol-window-lan22/drops.txt
kubectl get pods -A -l orbit.dev/netpol-window-probe=1 --no-headers 2>/dev/null | wc -l | sed 's/^/probe Pods left: /'
REMOTE
rc=$?
"${SSH[@]}" 'rm -rf /root/netpol-window-lan22'
exit $rc
