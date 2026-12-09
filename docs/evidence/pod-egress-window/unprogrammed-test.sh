# Sourced by lab-final.sh with: . unprogrammed-test.sh <namespace> <N>
# Deterministic test of the gate: make a running Pod look "not yet programmed" by deleting every
# kube-router rule that names its IP (what a new Pod looks like for its first 0.1-1.3 s), then
# connect from it to the blocked LAN target and to the in-cluster Pod, first with the gate off,
# then on. Uses NODE, KC, IMG, logs, INTERNAL, gate_on and gate_off from lab-final.sh.
ut_ns=$1; ut_n=$2
ut_name=netpol-window-unprogrammed
cat <<EOF | "${KC[@]}" apply -f - >/dev/null
apiVersion: v1
kind: Pod
metadata: {name: $ut_name, namespace: $ut_ns, labels: {orbit.dev/netpol-window-probe: "1"}}
spec:
  automountServiceAccountToken: false
  terminationGracePeriodSeconds: 1
  securityContext: {runAsUser: 10001, runAsGroup: 10001, runAsNonRoot: true}
  containers:
  - {name: c, image: $IMG, imagePullPolicy: IfNotPresent, command: [sleep, "3600"]}
EOF
"${KC[@]}" -n $ut_ns wait --for=condition=Ready pod/$ut_name --timeout=120s >/dev/null
ut_ip=$("${KC[@]}" -n $ut_ns get pod $ut_name -o jsonpath='{.status.podIP}')
ut_try() {  # $1 = host/port; prints OPEN or BLOCKED
  "${KC[@]}" -n $ut_ns exec $ut_name -- bash -c "timeout -s KILL 1 bash -c 'exec 3<>/dev/tcp/$1' 2>/dev/null && echo OPEN || echo BLOCKED"
}
ut_unprogram() {
  docker exec $NODE sh -c "for c in KUBE-ROUTER-FORWARD KUBE-ROUTER-INPUT KUBE-ROUTER-OUTPUT; do
    iptables -S \$c | grep -F -- '$ut_ip/32' | sed 's/^-A /-D /' | while read -r r; do eval iptables \$r; done; done"
}
ut_drops() { docker exec $NODE sh -c 'iptables -t mangle -L ORBIT-POD-GATE -v -n -x 2>/dev/null | awk "/DROP/ {print \$1}"'; }
echo "Pod $ut_ns/$ut_name ip=$ut_ip, programmed, gate off: LAN $(ut_try 172.31.88.20/3300), in-cluster $(ut_try $INTERNAL/7000)"
for ut_mode in off on; do
  gate_$ut_mode
  ut_lan=0; ut_pod=0; ut_dropped=0
  for i in $(seq 1 "$ut_n"); do
    ut_unprogram
    sleep 0.6   # the gate's loop notices within 0.25 s
    d0=$(ut_drops); a=$(ut_try 172.31.88.20/3300); b=$(ut_try $INTERNAL/7000); d1=$(ut_drops)
    [ "$a" = OPEN ] && ut_lan=$((ut_lan+1)); [ "$b" = OPEN ] && ut_pod=$((ut_pod+1))
    [ -n "$d0" ] && [ -n "$d1" ] && [ "$d1" -ge "$d0" ] && ut_dropped=$((ut_dropped + d1 - d0))
    echo "$ut_mode $i LAN=$a in-cluster=$b gate-drops=${d0:-none}->${d1:-none}" >> "$logs/unprogrammed-$ut_ns.log"
  done
  echo "gate $ut_mode, $ut_ns Pod with kube-router's rules deleted: LAN through $ut_lan of $ut_n, in-cluster Pod through $ut_pod of $ut_n; packets the gate dropped: $ut_dropped"
done
gate_off
"${KC[@]}" -n $ut_ns delete pod $ut_name --wait=false >/dev/null
