#!/bin/bash
# Record .3's state before the gate is installed (read only). Writes full dumps to ./pre-state/
# and prints a summary: units, Pods, and whether every running Pod-network Pod is already
# programmed by kube-router (a running Pod that is not would lose NEW connections under the gate).
set -u
here=$(cd "$(dirname "$0")" && pwd); out=$here/pre-state; mkdir -p "$out"
SSH=(ssh -o BatchMode=yes -p 1522 root@10.66.0.3)
"${SSH[@]}" 'date -u +%FT%TZ; hostname; uptime' 
"${SSH[@]}" 'iptables-save -t mangle' > "$out/iptables-save-mangle.txt"
"${SSH[@]}" 'iptables-save -t filter' > "$out/iptables-save-filter.txt"
echo "== iptables-save: mangle $(wc -l < "$out/iptables-save-mangle.txt") lines, filter $(wc -l < "$out/iptables-save-filter.txt") lines"
echo "== mangle (full):"; cat "$out/iptables-save-mangle.txt"
echo "== systemctl list-units 'k3s*' 'orbit-*':"
"${SSH[@]}" "systemctl list-units --all --no-pager 'k3s*' 'orbit-*'; systemctl list-unit-files --no-pager 'k3s*' 'orbit-*'; k3s --version | head -1; ls -l /usr/local/sbin/orbit-pod-egress-gate.sh /etc/systemd/system/orbit-pod-egress-gate.service 2>&1"
echo "== pods:"
"${SSH[@]}" 'kubectl get pods -A -o wide' | tee "$out/pods.txt"
echo "== running Pod-network Pods vs IPs kube-router has programmed:"
"${SSH[@]}" 'bash -s' <<'R'
prog=$(iptables -w 5 -S KUBE-ROUTER-FORWARD | sed -n 's|^-A KUBE-ROUTER-FORWARD -s \([0-9.]*\)/32 .*-j KUBE-POD-FW-.*|\1|p' | sort -u)
echo "programmed: $(echo "$prog" | grep -c .) IPs"
kubectl get pods -A --field-selector=status.phase=Running -o jsonpath='{range .items[*]}{.metadata.namespace}/{.metadata.name} {.status.podIP} {.spec.hostNetwork}{"\n"}{end}' |
while read -r p ip hn; do
  [ "$hn" = true ] && { echo "hostNetwork $p $ip (not on cni0)"; continue; }
  if echo "$prog" | grep -qx "$ip"; then echo "programmed $p $ip"; else echo "NOT-PROGRAMMED $p $ip"; fi
done
echo "programmed IPs with no running Pod: $(for ip in $prog; do kubectl get pods -A --field-selector=status.phase=Running -o jsonpath='{range .items[*]}{.status.podIP}{"\n"}{end}' | grep -qx "$ip" || printf '%s ' "$ip"; done)"
lsmod | grep -E '^br_netfilter' || echo "br_netfilter not loaded"; sysctl net.bridge.bridge-nf-call-iptables 2>&1
ip -br addr show cni0
R
