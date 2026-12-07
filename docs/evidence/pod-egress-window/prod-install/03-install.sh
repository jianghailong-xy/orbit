#!/bin/bash
# Install orbit-pod-egress-gate on .3 exactly as README section 7 says, then check it. Anything the
# install would overwrite is first copied to /root/orbit-pod-egress-gate-backup-<stamp>/.
# Safety net: if any running Pod-network Pod's IP is missing from the gate's RETURN list right after
# the start (its new connections would be dropped), the section 7 rollback runs at once.
set -u
here=$(cd "$(dirname "$0")/.." && pwd)
SSH=(ssh -o BatchMode=yes -p 1522 root@10.66.0.3)
stage=/root/orbit-pod-egress-gate-install
"${SSH[@]}" "rm -rf $stage && mkdir -p $stage"
scp -q -P 1522 "$here/pod-egress-gate.sh" "$here/orbit-pod-egress-gate.service" root@10.66.0.3:$stage/
echo "== sha256 of the bundle sent (local):"; (cd "$here" && sha256sum pod-egress-gate.sh orbit-pod-egress-gate.service)
"${SSH[@]}" bash -s -- "$stage" <<'REMOTE'
set -u
stage=$1; cd "$stage"
echo "== sha256 on .3:"; sha256sum pod-egress-gate.sh orbit-pod-egress-gate.service
bk=/root/orbit-pod-egress-gate-backup-$(date -u +%Y%m%dT%H%M%SZ); mkdir -p "$bk"
for f in /usr/local/sbin/orbit-pod-egress-gate.sh /etc/systemd/system/orbit-pod-egress-gate.service; do
  if [ -e "$f" ]; then cp -a "$f" "$bk/"; echo "backed up $f to $bk/"; else echo "nothing to back up: $f does not exist"; fi
done
iptables-save -t mangle > "$bk/iptables-save-mangle.before" 2>/dev/null; iptables-save -t filter > "$bk/iptables-save-filter.before" 2>/dev/null
echo "backup dir $bk: $(ls "$bk" | tr '\n' ' ')"
echo "== install (README section 7) at $(date -u +%FT%T.%3NZ)"
set -x
install -m 0755 pod-egress-gate.sh /usr/local/sbin/orbit-pod-egress-gate.sh
install -m 0644 orbit-pod-egress-gate.service /etc/systemd/system/orbit-pod-egress-gate.service
systemctl daemon-reload
systemctl enable --now orbit-pod-egress-gate.service
set +x
sleep 2
echo "== safety check: every running Pod-network Pod is on the gate's RETURN list"
chain=$(iptables -w 5 -t mangle -S ORBIT-POD-GATE 2>/dev/null)
missing=0
while read -r p ip hn; do
  [ "$hn" = true ] && continue
  echo "$chain" | grep -qx -- "-A ORBIT-POD-GATE -s $ip/32 -j RETURN" && echo "listed $p $ip" || { echo "MISSING $p $ip"; missing=$((missing+1)); }
done < <(kubectl get pods -A --field-selector=status.phase=Running -o jsonpath='{range .items[*]}{.metadata.namespace}/{.metadata.name} {.status.podIP} {.spec.hostNetwork}{"\n"}{end}')
if [ $missing -gt 0 ] || ! iptables -w 5 -t mangle -C PREROUTING -i cni0 -s 10.42.0.0/16 -j ORBIT-POD-GATE 2>/dev/null || ! systemctl is-active -q orbit-pod-egress-gate; then
  echo "!! safety check failed ($missing missing): rolling back (README section 7)"
  set -x
  systemctl disable --now orbit-pod-egress-gate.service
  iptables -t mangle -D PREROUTING -s 10.42.0.0/16 -i cni0 -j ORBIT-POD-GATE
  iptables -t mangle -F ORBIT-POD-GATE && iptables -t mangle -X ORBIT-POD-GATE
  rm /etc/systemd/system/orbit-pod-egress-gate.service /usr/local/sbin/orbit-pod-egress-gate.sh && systemctl daemon-reload
  exit 3
fi
echo "safety check passed: 0 running Pods missing"
REMOTE
