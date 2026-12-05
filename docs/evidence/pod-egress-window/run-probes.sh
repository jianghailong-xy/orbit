#!/bin/bash
# Usage: run-probes.sh <namespace> <N> <image> <targets> <outdir> [kubectl...]
# Creates N throwaway Pods one after another in <namespace>; each runs probe-pod.sh as its
# first process. Keeps each Pod's log in <outdir>/<namespace>/pod-<i>.log and prints a summary:
# how many Pods' FIRST attempt reached each target.
set -u
ns=$1; n=$2; image=$3; targets=$4; out=$5; shift 5
KC=("$@"); [ ${#KC[@]} -eq 0 ] && KC=(kubectl)
here=$(cd "$(dirname "$0")" && pwd)
mkdir -p "$out/$ns"
# The ConfigMap is written here, not with --from-file, so kubectl may run elsewhere (docker exec).
{ printf 'apiVersion: v1\nkind: ConfigMap\nmetadata: {name: netpol-window-probe, namespace: %s}\ndata:\n  probe-pod.sh: |\n' "$ns"
  sed 's/^/    /' "$here/probe-pod.sh"; } | "${KC[@]}" apply -f - >/dev/null || exit 1
for i in $(seq 1 "$n"); do
  name=netpol-window-probe-$i
  cat <<EOF | "${KC[@]}" apply -f - >/dev/null 2>>"$out/$ns/apply-errors.log"
apiVersion: v1
kind: Pod
metadata:
  name: $name
  namespace: $ns
  labels: {orbit.dev/netpol-window-probe: "1"}
spec:
  restartPolicy: Never
  automountServiceAccountToken: false
  enableServiceLinks: false
  terminationGracePeriodSeconds: 1
  securityContext: {runAsUser: 10001, runAsGroup: 10001, runAsNonRoot: true, seccompProfile: {type: RuntimeDefault}}
  containers:
  - name: probe
    image: $image
    imagePullPolicy: IfNotPresent
    command: ["/bin/bash", "/probe/probe-pod.sh"]
    env: [{name: PROBE_TARGETS, value: "$targets"}, {name: PROBE_ALLOWED, value: "${ALLOWED_TARGETS:-}"}, {name: PROBE_DNS, value: "${PROBE_DNS:-}"}, {name: PROBE_HOLD, value: "${PROBE_HOLD:-}"}]
    resources: {requests: {cpu: 10m, memory: 16Mi}, limits: {cpu: 500m, memory: 64Mi}}
    securityContext: {allowPrivilegeEscalation: false, capabilities: {drop: [ALL]}, readOnlyRootFilesystem: true}
    volumeMounts: [{name: probe, mountPath: /probe}]
  volumes: [{name: probe, configMap: {name: netpol-window-probe}}]
EOF
  for _ in $(seq 1 120); do
    ph=$("${KC[@]}" -n "$ns" get pod "$name" -o jsonpath='{.status.phase}' 2>/dev/null)
    [ "$ph" = Succeeded ] || [ "$ph" = Failed ] && break
    sleep 0.5
  done
  "${KC[@]}" -n "$ns" logs "$name" > "$out/$ns/pod-$i.log" 2>&1
  echo "PHASE $ph" >> "$out/$ns/pod-$i.log"
  "${KC[@]}" -n "$ns" delete pod "$name" --wait=false >/dev/null 2>&1
  first=$(awk '$1=="A" && $2==1 {printf "%s=%s ", $4, $5}' "$out/$ns/pod-$i.log")
  echo "pod $i: first attempt: $first"
done
"${KC[@]}" -n "$ns" delete configmap netpol-window-probe >/dev/null 2>&1
echo "== SUMMARY namespace=$ns N=$n"
for t in $targets; do
  got=$(cat "$out/$ns"/pod-*.log | awk -v t="$t" '$1=="A" && $2==1 && $4==t && $5=="OPEN"' | wc -l)
  tried=$(cat "$out/$ns"/pod-*.log | awk -v t="$t" '$1=="A" && $2==1 && $4==t' | wc -l)
  anyopen=$(grep -l " $t OPEN" "$out/$ns"/pod-*.log 2>/dev/null | wc -l)
  echo "target $t: first connection got through in $got of $tried Pods; Pods with any connection through: $anyopen"
done
if [ -n "${PROBE_HOLD:-}" ]; then
  echo "connection opened at start and used 4 s later: $(cat "$out/$ns"/pod-*.log | grep -c '^HOLD ok') of $(cat "$out/$ns"/pod-*.log | grep -c '^HOLD ') Pods"
fi
if [ -n "${PROBE_DNS:-}" ]; then
  grep -h '^DNS ' "$out/$ns"/pod-*.log | sort -k2 -n | awk '{a[NR]=$2; if ($3=="ok") ok++} END {if (NR) printf "dns lookup at start: %d of %d ok; seconds min %s median %s max %s\n", ok, NR, a[1], a[int((NR+1)/2)], a[NR]}'
fi
for t in ${ALLOWED_TARGETS:-}; do
  for f in "$out/$ns"/pod-*.log; do
    awk -v t="$t" '$1=="START"{s=$2} $1=="A" && $4==t && $5=="OPEN" && !d {printf "%.2f\n", $3-s; d=1}' "$f"
  done | sort -n | awk -v t="$t" '{a[NR]=$1} END {if (NR) printf "allowed target %s: reached in %d Pods; seconds from start to first success min %s median %s max %s\n", t, NR, a[1], a[int((NR+1)/2)], a[NR]; else print "allowed target " t ": never reached"}'
done
