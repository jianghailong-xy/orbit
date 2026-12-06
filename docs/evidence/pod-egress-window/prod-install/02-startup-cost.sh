#!/bin/bash
# Usage: 02-startup-cost.sh <label> [N]
# Startup cost on .3 for the runner namespace (orbit-cloud), read only apart from throwaway Pods:
#  1. Every orbit-cloud runner Pod (mr-*) that exists now: seconds from creation to Ready, and to the
#     runner's first "runner link: connection" log line (the runner connected to Orbit).
#  2. N throwaway Pods with the runner image (glibc) whose first act is a timed DNS lookup of the
#     cluster's API name, then a TCP connect to RGW 10.66.0.2:7480 (allowed by runner-egress); and
#     creation -> container start, creation -> Ready.
#  3. N throwaway Pods with the musl probe image (as the lab): the same DNS lookup.
set -u
label=$1; N=${2:-10}
SSH=(ssh -o BatchMode=yes -p 1522 root@10.66.0.3)
"${SSH[@]}" bash -s -- "$label" "$N" <<'REMOTE'
set -u
label=$1; N=$2; ns=orbit-cloud
echo "== $label $(date -u +%FT%TZ) gate unit: $(systemctl is-active orbit-pod-egress-gate 2>&1)"
secs() { echo $(( $(date -d "$2" +%s) - $(date -d "$1" +%s) )); }
echo "== 1. runner Pods now in $ns (created -> Ready, created -> first runner link connection)"
for p in $(kubectl get pods -n $ns -o name | grep '/mr-'); do
  j=$(kubectl get -n $ns "$p" -o json)
  c=$(echo "$j" | jq -r .metadata.creationTimestamp)
  r=$(echo "$j" | jq -r '.status.conditions[]? | select(.type=="Ready" and .status=="True") | .lastTransitionTime')
  l=$(kubectl logs -n $ns "$p" -c runner 2>/dev/null | grep -m1 'runner link: connection' | sed -n 's/^\[orbit-runner \([^]]*\)\].*/\1/p')
  [ -z "$l" ] && l=$(kubectl logs -n $ns "$p" 2>/dev/null | grep -m1 'runner link: connection' | sed -n 's/^\[orbit-runner \([^]]*\)\].*/\1/p')
  printf '%s created %s ready_s %s link_connected_s %s\n' "${p#pod/}" "$c" "$( [ -n "$r" ] && secs "$c" "$r" || echo -)" "$( [ -n "$l" ] && secs "$c" "$l" || echo -)"
done
IMG_RUNNER=$(kubectl get pods -n $ns -o jsonpath='{.items[0].spec.containers[0].image}')
IMG_MUSL=docker.io/alpine/k8s@sha256:13dc944ef9f90986517337e9145e0f25457a825ff2b5c285e06252542326e5aa
NAME=kubernetes.default.svc.cluster.local.
probe='t0=$(cut -d" " -f1 /proc/uptime); if getent hosts '$NAME' >/dev/null 2>&1; then r=ok; else r=fail; fi; t1=$(cut -d" " -f1 /proc/uptime);
r2=fail; for i in $(seq 1 30); do if timeout 3 bash -c "exec 3<>/dev/tcp/10.66.0.2/7480" 2>/dev/null; then r2=ok; break; fi; done; t2=$(cut -d" " -f1 /proc/uptime);
echo "DNS $(awk -v a=$t0 -v b=$t1 "BEGIN{printf \"%.2f\", b-a}") $r RGW $(awk -v a=$t0 -v b=$t2 "BEGIN{printf \"%.2f\", b-a}") $r2"'
run() { # kind image i
  name=startup-cost-$1-$3
  cat <<Y | kubectl apply -f - >/dev/null
apiVersion: v1
kind: Pod
metadata: {name: $name, namespace: $ns, labels: {orbit.dev/netpol-window-probe: "1"}}
spec:
  restartPolicy: Never
  automountServiceAccountToken: false
  enableServiceLinks: false
  terminationGracePeriodSeconds: 1
  securityContext: {runAsUser: 10001, runAsGroup: 10001, runAsNonRoot: true, seccompProfile: {type: RuntimeDefault}}
  containers:
  - name: probe
    image: $2
    imagePullPolicy: IfNotPresent
    command: ["/bin/bash", "-c", $(printf '%s' "$probe" | jq -Rs .)]
    resources: {requests: {cpu: 10m, memory: 16Mi}, limits: {cpu: 500m, memory: 128Mi}}
    securityContext: {allowPrivilegeEscalation: false, capabilities: {drop: [ALL]}, readOnlyRootFilesystem: true}
Y
  for _ in $(seq 1 240); do
    ph=$(kubectl -n $ns get pod $name -o jsonpath='{.status.phase}' 2>/dev/null)
    [ "$ph" = Succeeded ] || [ "$ph" = Failed ] && break; sleep 0.25
  done
  j=$(kubectl -n $ns get pod $name -o json)
  c=$(echo "$j" | jq -r .metadata.creationTimestamp)
  s=$(echo "$j" | jq -r '.status.containerStatuses[0].state.terminated.startedAt // empty')
  echo "$1 $3 phase=$ph created->started_s=$( [ -n "$s" ] && secs "$c" "$s" || echo -) $(kubectl -n $ns logs $name 2>&1 | tail -1)"
  kubectl -n $ns delete pod $name --wait=false >/dev/null 2>&1
}
stat() { sort -n | awk '{a[NR]=$1} END {if (NR) printf "min %s median %s max %s", a[1], a[int((NR+1)/2)], a[NR]}'; }
summ() { # kind; reads the per-Pod lines
  l=$(grep "^$1 ")
  printf '%s: N=%d, DNS ok %d; first DNS lookup s: %s; first RGW :7480 connect s: %s\n' "$1" "$(echo "$l" | grep -c .)" \
    "$(echo "$l" | grep -c 'DNS [0-9.]* ok')" "$(echo "$l" | sed -n 's/.* DNS \([0-9.]*\) .*/\1/p' | stat)" "$(echo "$l" | sed -n 's/.* RGW \([0-9.]*\) ok.*/\1/p' | stat)"
}
echo "== 2. runner image ($IMG_RUNNER), glibc resolver, N=$N"
out=$(for i in $(seq 1 $N); do run glibc "$IMG_RUNNER" $i; done); echo "$out"; echo "$out" | summ glibc
echo "== 3. musl probe image, N=$N"
out=$(for i in $(seq 1 $N); do run musl "$IMG_MUSL" $i; done); echo "$out"; echo "$out" | summ musl
sleep 5; echo "probe Pods left: $(kubectl get pods -n $ns -l orbit.dev/netpol-window-probe=1 --no-headers 2>/dev/null | wc -l)"
REMOTE
