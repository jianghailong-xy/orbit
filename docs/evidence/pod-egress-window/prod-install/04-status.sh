#!/bin/bash
# Read-only status of the gate on .3: unit text, enablement, ordering against k3s, systemctl status,
# the README section 7 checks, and the gate's journal (errors counted).
SSH=(ssh -o BatchMode=yes -p 1522 root@10.66.0.3)
"${SSH[@]}" bash -s <<'REMOTE'
date -u +%FT%TZ
echo "== systemctl cat orbit-pod-egress-gate"; systemctl cat orbit-pod-egress-gate.service
echo "== is-enabled: $(systemctl is-enabled orbit-pod-egress-gate)  is-active: $(systemctl is-active orbit-pod-egress-gate)"
echo "== ordering:"; systemctl show -p Before -p After -p WantedBy orbit-pod-egress-gate.service
echo "k3s.service After= contains orbit-pod-egress-gate: $(systemctl show -p After k3s.service | tr ' ' '\n' | grep -c '^orbit-pod-egress-gate.service$')"
systemctl list-dependencies --after --plain k3s.service | grep -E 'orbit-pod-egress-gate|k3s-host-firewall'
echo "== systemctl status"; systemctl status --no-pager -l orbit-pod-egress-gate.service | head -14
echo "== installed files:"; ls -l /usr/local/sbin/orbit-pod-egress-gate.sh /etc/systemd/system/orbit-pod-egress-gate.service; sha256sum /usr/local/sbin/orbit-pod-egress-gate.sh /etc/systemd/system/orbit-pod-egress-gate.service
echo "== iptables -t mangle -S PREROUTING | grep ORBIT-POD-GATE"; iptables -t mangle -S PREROUTING 2>/dev/null | grep ORBIT-POD-GATE
prog=$(iptables -w 5 -S KUBE-ROUTER-FORWARD 2>/dev/null | sed -n 's|^-A KUBE-ROUTER-FORWARD -s \([0-9.]*\)/32 .*-j KUBE-POD-FW-.*|\1|p' | sort -u | grep -c .)
echo "== RETURN rules in ORBIT-POD-GATE: $(iptables -t mangle -S ORBIT-POD-GATE 2>/dev/null | grep -c -- '-j RETURN') (programmed Pods now: $prog, expected programmed + 1)"
echo "== chain with counters:"; iptables -w 5 -t mangle -L ORBIT-POD-GATE -v -n -x 2>/dev/null
echo "== journalctl -u orbit-pod-egress-gate (last 15 lines)"; journalctl -u orbit-pod-egress-gate --no-pager -n 15 -o short-iso
echo "== journal lines since install: $(journalctl -u orbit-pod-egress-gate --no-pager -o cat | grep -c .); errors (sync failed / error / not found / denied): $(journalctl -u orbit-pod-egress-gate --no-pager -o cat | grep -ciE 'sync failed|error|not found|denied|fail')"
echo "== restarts: NRestarts=$(systemctl show -p NRestarts --value orbit-pod-egress-gate)"
REMOTE
