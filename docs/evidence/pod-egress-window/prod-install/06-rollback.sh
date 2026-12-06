#!/bin/bash
# Roll the gate back on .3: README section 7's rollback, verbatim. Not run during the install (nothing
# broke); kept so the rollback is one command. Stopping the service alone is not enough: the frozen
# chain would keep holding new Pods.
set -u
ssh -o BatchMode=yes -p 1522 root@10.66.0.3 bash -s <<'REMOTE'
set -x
systemctl disable --now orbit-pod-egress-gate.service
iptables -t mangle -D PREROUTING -s 10.42.0.0/16 -i cni0 -j ORBIT-POD-GATE
iptables -t mangle -F ORBIT-POD-GATE && iptables -t mangle -X ORBIT-POD-GATE
rm /etc/systemd/system/orbit-pod-egress-gate.service /usr/local/sbin/orbit-pod-egress-gate.sh && systemctl daemon-reload
iptables -t mangle -S | grep -c ORBIT-POD-GATE
REMOTE
