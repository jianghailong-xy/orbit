#!/bin/bash
# Usage: 05-allowed-egress.sh [window_seconds]
# After the install: do Pods keep their allowed egress? Read only apart from one throwaway Pod.
#  A. Existing Pods (not touched, no exec): over the window, the packets the gate passed on each
#     Pod's RETURN rule (NEW connections let through) and the new connections in the kernel's
#     conntrack table from runner (orbit-cloud) and sandbox (orbit-cloud-sandboxes) Pods, with their
#     state (ASSURED = the peer answered).
#  B. A new throwaway Pod in orbit-cloud with the runner image: DNS, apiserver (10.66.0.4:443, the
#     internal route runner-egress allows), RGW 10.66.0.2:7480 and 192.168.1.12:7480; and still
#     blocked: 10.66.0.2:22 must not connect.
set -u
W=${1:-90}
SSH=(ssh -o BatchMode=yes -p 1522 root@10.66.0.3)
"${SSH[@]}" bash -s -- "$W" <<'REMOTE'
set -u
W=$1
date -u +%FT%TZ
pods=$(kubectl get pods -n orbit-cloud -n orbit-cloud -o jsonpath='{range .items[*]}{.status.podIP} {.metadata.namespace}/{.metadata.name}{"\n"}{end}'; kubectl get pods -n orbit-cloud-sandboxes -o jsonpath='{range .items[*]}{.status.podIP} {.metadata.namespace}/{.metadata.name}{"\n"}{end}')
pods=$(echo "$pods" | grep -v netpol-window | grep -v startup-cost | grep .)
echo "== existing Pods watched:"; echo "$pods"
ctr() { iptables -w 5 -t mangle -L ORBIT-POD-GATE -v -n -x 2>/dev/null | awk '$3=="RETURN" && $8 ~ /\/32$|^[0-9.]+$/ {print $8, $1}' | sed 's|/32||'; }
flows() { grep -E "^ipv4 +2 (tcp|udp)" /proc/net/nf_conntrack | awk '{s=d=dp=st=""; for(i=1;i<=NF;i++){if($i~/^src=/&&!s)s=substr($i,5); else if($i~/^dst=/&&!d)d=substr($i,5); else if($i~/^dport=/&&!dp)dp=substr($i,7)} st=($0~/ASSURED/)?"ASSURED":($0~/UNREPLIED/?"UNREPLIED":"seen"); sp=""; for(i=1;i<=NF;i++) if($i~/^sport=/){sp=substr($i,7);break}; print $3, s, sp, d, dp, st}'; }
ips=$(echo "$pods" | awk '{print $1}')
c0=$(ctr); f0=$(flows | awk -v l="$(echo $ips)" 'BEGIN{n=split(l,a," "); for(i=1;i<=n;i++) w[a[i]]=1} w[$2]' | sort -u)
seen=$(mktemp)
end=$(( $(date +%s) + W ))
while [ "$(date +%s)" -lt "$end" ]; do
  flows | awk -v l="$(echo $ips)" 'BEGIN{n=split(l,a," "); for(i=1;i<=n;i++) w[a[i]]=1} w[$2]' >> "$seen"; sleep 1
done
c1=$(ctr)
echo "== A. over ${W}s: NEW connections the gate passed per existing Pod, and new conntrack flows (proto dst:port state, count)"
echo "$pods" | while read -r ip name; do
  a=$(echo "$c0" | awk -v i=$ip '$1==i{print $2}'); b=$(echo "$c1" | awk -v i=$ip '$1==i{print $2}')
  new=$(sort -u "$seen" | awk -v i=$ip '$2==i' | grep -vxF -f <(echo "$f0") | awk '{print $1, $4":"$5, $6}' | sort | uniq -c | sort -rn | awk '{printf "%s %s %s x%s; ", $2, $3, $4, $1}')
  echo "$name ($ip): gate RETURN pkts ${a:-?} -> ${b:-?} (+$(( ${b:-0} - ${a:-0} ))); new flows: ${new:-none}"
done
rm -f "$seen"
echo "== B. new throwaway Pod in orbit-cloud with the runner image"
img=$(kubectl get pods -n orbit-cloud -o jsonpath='{.items[0].spec.containers[0].image}')
probe='t0=$(cut -d" " -f1 /proc/uptime); el() { awk -v a=$t0 -v b=$(cut -d" " -f1 /proc/uptime) "BEGIN{printf \"%.2f\", b-a}"; }
if getent hosts kubernetes.default.svc.cluster.local. >/dev/null; then echo "dns kubernetes.default ok at $(el)s"; else echo "dns kubernetes.default FAIL"; fi
if a=$(getent hosts c1.link.orbitd.io); then echo "dns c1.link.orbitd.io ok ($(echo $a | cut -d" " -f1)) at $(el)s"; else echo "dns c1.link.orbitd.io FAIL"; fi
for t in 10.66.0.4/443 10.66.0.2/7480 192.168.1.12/7480; do r=FAIL; for i in 1 2 3 4 5; do if timeout 3 bash -c "exec 3<>/dev/tcp/${t%/*}/${t#*/}" 2>/dev/null; then r=ok; break; fi; done; echo "tcp $t (allowed) $r at $(el)s"; done
if timeout 3 bash -c "exec 3<>/dev/tcp/10.66.0.2/22" 2>/dev/null; then echo "tcp 10.66.0.2/22 (blocked) CONNECTED"; else echo "tcp 10.66.0.2/22 (blocked) not connected"; fi'
cat <<Y | kubectl apply -f - >/dev/null
apiVersion: v1
kind: Pod
metadata: {name: egress-check, namespace: orbit-cloud, labels: {orbit.dev/netpol-window-probe: "1"}}
spec:
  restartPolicy: Never
  automountServiceAccountToken: false
  enableServiceLinks: false
  terminationGracePeriodSeconds: 1
  securityContext: {runAsUser: 10001, runAsGroup: 10001, runAsNonRoot: true, seccompProfile: {type: RuntimeDefault}}
  containers:
  - name: probe
    image: $img
    imagePullPolicy: IfNotPresent
    command: ["/bin/bash", "-c", $(printf '%s' "$probe" | jq -Rs .)]
    resources: {requests: {cpu: 10m, memory: 16Mi}, limits: {cpu: 500m, memory: 128Mi}}
    securityContext: {allowPrivilegeEscalation: false, capabilities: {drop: [ALL]}, readOnlyRootFilesystem: true}
Y
for _ in $(seq 1 240); do ph=$(kubectl -n orbit-cloud get pod egress-check -o jsonpath='{.status.phase}'); [ "$ph" = Succeeded ] || [ "$ph" = Failed ] && break; sleep 0.25; done
kubectl -n orbit-cloud logs egress-check; echo "phase $ph"
kubectl -n orbit-cloud delete pod egress-check --wait=true >/dev/null 2>&1; echo "probe Pods left: $(kubectl get pods -A -l orbit.dev/netpol-window-probe=1 --no-headers 2>/dev/null | wc -l)"
REMOTE
