#!/bin/bash
# Isolated k3s-in-Docker lab on ws01 for the early-egress window.
#   node:     rancher/k3s:v1.37.2-k3s1 (production's version), own bridge nplab 172.31.88.0/24
#   LAN host: 172.31.88.20 answers with a banner on :22 and :3300 (stands in for 10.66.0.2 / Ceph mon)
#   policies: verbatim copies of production's runner-egress and sandbox-egress specs, read from .3
#   in-cluster target: a Pod in namespace lab-internal (no NetworkPolicy) listening on :7000, standing
#             in for production Pods without an ingress policy (registry, pg-standby, gitlab ...)
# Steps:
#   1 A/B: R rounds; each round B probe Pods per namespace with the gate off, then B with it on
#   2 deterministic: a running Pod whose kube-router rules are deleted, gate off then on
#   3 cost: how soon allowed traffic flows with the gate on
#   4 node restart with the gate started before k3s (production's unit), B more Pods per namespace
# Logs: ./final-logs/.
set -u
N=${N:-30}
here=$(cd "$(dirname "$0")" && pwd)
NODE=nplab-k3s; LAN=nplab-lan; NET=nplab
IMG=docker.io/nplab/probe:1
KC=(docker exec -i $NODE kubectl)
logs=$here/final-logs; rm -rf "$logs"; mkdir -p "$logs"

cleanup() { docker rm -f $NODE $LAN >/dev/null 2>&1; docker network rm $NET >/dev/null 2>&1; docker volume rm nplab-k3s-data >/dev/null 2>&1; }
cleanup
docker network create --subnet 172.31.88.0/24 $NET >/dev/null || exit 1
docker run -d --name $LAN --network $NET --ip 172.31.88.20 python:3-alpine python3 -u -c '
import socket, threading
def serve(port, banner):
    s = socket.socket(); s.setsockopt(socket.SOL_SOCKET, socket.SO_REUSEADDR, 1)
    s.bind(("0.0.0.0", port)); s.listen(128)
    while True:
        c, _ = s.accept()
        try: c.sendall(banner)
        except OSError: pass
        c.close()
threading.Thread(target=serve, args=(22, b"SSH-2.0-lab\r\n"), daemon=True).start()
def echo(port):
    s = socket.socket(); s.setsockopt(socket.SOL_SOCKET, socket.SO_REUSEADDR, 1)
    s.bind(("0.0.0.0", port)); s.listen(128)
    def one(c):
        try:
            while True:
                d = c.recv(64)
                if not d: break
                c.sendall(d)
        except OSError: pass
        c.close()
    while True:
        c, _ = s.accept(); threading.Thread(target=one, args=(c,), daemon=True).start()
threading.Thread(target=echo, args=(7001,), daemon=True).start()
serve(3300, b"ceph v2\n")' >/dev/null || exit 1

wait_ready() {
  for _ in $(seq 1 180); do
    if ! docker ps --format '{{.Names}}' | grep -qx $NODE; then echo "node container stopped"; docker logs --tail 60 $NODE 2>&1; exit 1; fi
    docker exec $NODE kubectl get --raw /readyz >/dev/null 2>&1 && \
    [ "$(docker exec $NODE kubectl -n kube-system get pods -l k8s-app=kube-dns -o jsonpath='{.items[0].status.containerStatuses[0].ready}' 2>/dev/null)" = true ] && return 0
    sleep 2
  done
  echo "node did not become ready"; docker logs --tail 60 $NODE 2>&1; exit 1
}

# The gate runs before k3s, and every 30 s after, once /var/lib/rancher/k3s/gate-at-boot exists.
docker run -d --name $NODE --hostname nplab-node --network $NET --ip 172.31.88.10 --privileged \
  --tmpfs /run --tmpfs /var/run -v /lib/modules:/lib/modules:ro -v nplab-k3s-data:/var/lib/rancher/k3s \
  -v "$here:/gate:ro" --entrypoint /bin/sh rancher/k3s:v1.37.2-k3s1 -c '
mount --make-rshared /
if [ -e /var/lib/rancher/k3s/gate-at-boot ]; then
  sh /gate/pod-egress-gate.sh >>/run/gate.log 2>&1
  sh -c "echo \$\$ > /run/gate.pid; exec sh /gate/pod-egress-gate.sh --loop >>/run/gate.log 2>&1" &
fi
exec /bin/k3s server --disable=traefik --disable=metrics-server --disable=servicelb' >/dev/null || exit 1
wait_ready
echo "== node: $(docker exec $NODE k3s --version | head -1)"
docker tag docker.io/alpine/k8s@sha256:13dc944ef9f90986517337e9145e0f25457a825ff2b5c285e06252542326e5aa $IMG
docker save $IMG | docker exec -i $NODE ctr -n k8s.io images import - >/dev/null || exit 1

# Production's policies, verbatim.
for pair in orbit-cloud/runner-egress orbit-cloud-sandboxes/sandbox-egress; do
  ns=${pair%/*}; name=${pair#*/}
  spec=$(ssh -o BatchMode=yes -p 1522 root@10.66.0.3 "kubectl get networkpolicy $name -n $ns -o jsonpath='{.spec}'") || exit 1
  "${KC[@]}" create namespace $ns >/dev/null
  echo "{\"apiVersion\":\"networking.k8s.io/v1\",\"kind\":\"NetworkPolicy\",\"metadata\":{\"name\":\"$name\",\"namespace\":\"$ns\"},\"spec\":$spec}" | "${KC[@]}" apply -f -
  echo "$spec" > "$logs/$name.spec.json"
done
sleep 5


# The in-cluster target.
"${KC[@]}" create namespace lab-internal >/dev/null
cat <<EOF | "${KC[@]}" apply -f - >/dev/null
apiVersion: v1
kind: Pod
metadata: {name: internal, namespace: lab-internal}
spec:
  terminationGracePeriodSeconds: 1
  containers:
  - name: c
    image: $IMG
    imagePullPolicy: IfNotPresent
    command: [bash, -c, "while true; do echo internal | nc -l -p 7000; done"]
EOF
"${KC[@]}" -n lab-internal wait --for=condition=Ready pod/internal --timeout=120s >/dev/null || exit 1
INTERNAL=$("${KC[@]}" -n lab-internal get pod internal -o jsonpath='{.status.podIP}')
TARGETS="172.31.88.20/3300 $INTERNAL/7000 10.42.0.1/10250"
export PROBE_HOLD=172.31.88.20/7001
echo "== blocked targets: LAN 172.31.88.20:3300, in-cluster Pod $INTERNAL:7000, node kubelet 10.42.0.1:10250; held connection to LAN echo 172.31.88.20:7001"

gate_on() {
  docker exec $NODE sh -c 'touch /var/lib/rancher/k3s/gate-at-boot; echo $$ > /run/gate.pid; exec sh /gate/pod-egress-gate.sh --loop >>/run/gate.log 2>&1' &
  for _ in $(seq 1 50); do docker exec $NODE iptables -t mangle -C PREROUTING -i cni0 -s 10.42.0.0/16 -j ORBIT-POD-GATE 2>/dev/null && return 0; sleep 0.2; done
  echo "gate did not come up"; exit 1
}
gate_off() {
  docker exec $NODE sh -c 'kill $(cat /run/gate.pid) 2>/dev/null; rm -f /var/lib/rancher/k3s/gate-at-boot; while iptables -t mangle -D PREROUTING -i cni0 -s 10.42.0.0/16 -j ORBIT-POD-GATE 2>/dev/null; do :; done'
  wait 2>/dev/null
}
summ() {  # $1 = log dir glob, prints first-connection counts per target and the held connections
  for ns in orbit-cloud orbit-cloud-sandboxes; do
    for t in $TARGETS; do
      got=$(cat $1/$ns/pod-*.log | awk -v t="$t" '$1=="A" && $2==1 && $4==t && $5=="OPEN"' | wc -l)
      tried=$(cat $1/$ns/pod-*.log | awk -v t="$t" '$1=="A" && $2==1 && $4==t' | wc -l)
      echo "  $ns $t: first connection through in $got of $tried Pods"
    done
    echo "  $ns held connection (opened at start, used 4 s later) worked in $(cat $1/$ns/pod-*.log | grep -c '^HOLD ok') of $(cat $1/$ns/pod-*.log | grep -c '^HOLD ') Pods"
  done
}

R=${R:-4}; B=${B:-8}
echo "######## 1 A/B: $R rounds x $B Pods per namespace per mode"
for r in $(seq 1 "$R"); do
  for mode in off on; do
    gate_$mode
    for ns in orbit-cloud orbit-cloud-sandboxes; do
      "$here/run-probes.sh" $ns "$B" $IMG "$TARGETS" "$logs/ab/r$r-$mode" "${KC[@]}" >/dev/null
    done
    echo "round $r gate $mode:"; summ "$logs/ab/r$r-$mode"
  done
done
echo "== A/B totals"
for mode in off on; do echo "gate $mode (all rounds):"; summ "$logs/ab/r*-$mode"; done

echo "######## 2 deterministic: a running Pod with its kube-router rules deleted"
gate_off
for ns in orbit-cloud orbit-cloud-sandboxes; do . "$here/unprogrammed-test.sh" $ns "${NU:-10}"; done

echo "######## 3 cost with the gate on: allowed traffic at start (runner namespace)"
gate_on
PROBE_HOLD= ALLOWED_TARGETS=10.43.0.10/53 PROBE_DNS=kubernetes.default.svc.cluster.local \
  "$here/run-probes.sh" orbit-cloud "${N_ALLOWED:-10}" $IMG "" "$logs/allowed-gated" "${KC[@]}" | grep -E "^(dns|allowed)"
echo "-- the node reaches its own cni0 address:"
docker exec $NODE ctr -n k8s.io run --rm --net-host $IMG cni0-check-$RANDOM \
  bash -c 'timeout 3 bash -c "exec 3<>/dev/tcp/10.42.0.1/10250" && echo "node -> 10.42.0.1:10250 connected" || echo "node -> 10.42.0.1:10250 FAILED"'

echo "######## 4 node restart, gate started before k3s"
docker restart $NODE >/dev/null
wait_ready
docker exec $NODE ctr -n k8s.io images ls -q | grep -q nplab/probe || docker save $IMG | docker exec -i $NODE ctr -n k8s.io images import - >/dev/null
"${KC[@]}" -n lab-internal wait --for=condition=Ready pod/internal --timeout=120s >/dev/null
INTERNAL2=$("${KC[@]}" -n lab-internal get pod internal -o jsonpath='{.status.podIP}')
TARGETS="172.31.88.20/3300 $INTERNAL2/7000 10.42.0.1/10250"
for ns in orbit-cloud orbit-cloud-sandboxes; do
  "$here/run-probes.sh" $ns "$B" $IMG "$TARGETS" "$logs/after-restart" "${KC[@]}" >/dev/null
done
echo "after restart (gate on):"; summ "$logs/after-restart"
echo "-- mangle PREROUTING:"; docker exec $NODE iptables -t mangle -S PREROUTING
echo "-- system Pods:"; "${KC[@]}" get pods -A --no-headers | grep -v netpol-window
echo "-- gate log (last lines):"; docker exec $NODE tail -5 /run/gate.log

cleanup
echo "== lab removed"
