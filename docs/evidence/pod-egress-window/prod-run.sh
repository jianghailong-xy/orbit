#!/bin/bash
# Reproduce the early-egress window on the production k3s (.3), read-only apart from throwaway objects:
#  - N probe Pods in orbit-cloud (the runner namespace, policy runner-egress);
#  - N probe Pods in a throwaway namespace carrying a verbatim copy of sandbox-egress's spec
#    (orbit-cloud-sandboxes' admission webhook admits only the sandbox manager's Pods).
# Everything created is deleted at the end. Logs come back to ./prod-logs.
set -u
N=${N:-30}
here=$(cd "$(dirname "$0")" && pwd)
SSH=(ssh -o BatchMode=yes -p 1522 root@10.66.0.3)
IMG=docker.io/alpine/k8s@sha256:13dc944ef9f90986517337e9145e0f25457a825ff2b5c285e06252542326e5aa
TARGETS="192.168.1.12/3300 10.42.0.1/10250"
"${SSH[@]}" 'rm -rf /root/netpol-window-probe && mkdir -p /root/netpol-window-probe'
scp -q -P 1522 "$here/probe-pod.sh" "$here/run-probes.sh" root@10.66.0.3:/root/netpol-window-probe/
# ssh joins its arguments into one command line: quote them so the target list stays one argument.
"${SSH[@]}" bash -s -- "$(printf '%q %q %q' "$N" "$IMG" "$TARGETS")" <<'REMOTE'
set -u
N=$1; IMG=$2; TARGETS=$3
echo "== targets: $TARGETS"
cd /root/netpol-window-probe
echo "== k3s: $(k3s --version | head -1)"
echo "== policies in force:"; kubectl get networkpolicy -A
spec=$(kubectl get networkpolicy sandbox-egress -n orbit-cloud-sandboxes -o jsonpath='{.spec}')
kubectl create namespace netpol-window-sandbox-copy
echo "{\"apiVersion\":\"networking.k8s.io/v1\",\"kind\":\"NetworkPolicy\",\"metadata\":{\"name\":\"sandbox-egress\",\"namespace\":\"netpol-window-sandbox-copy\"},\"spec\":$spec}" | kubectl apply -f -
diff <(kubectl get networkpolicy sandbox-egress -n orbit-cloud-sandboxes -o jsonpath='{.spec}') \
     <(kubectl get networkpolicy sandbox-egress -n netpol-window-sandbox-copy -o jsonpath='{.spec}') && echo "copy spec identical"
sleep 5
./run-probes.sh orbit-cloud "$N" "$IMG" "$TARGETS" /root/netpol-window-probe/logs
./run-probes.sh netpol-window-sandbox-copy "$N" "$IMG" "$TARGETS" /root/netpol-window-probe/logs
kubectl delete namespace netpol-window-sandbox-copy --wait=true
kubectl get pods -A -l orbit.dev/netpol-window-probe=1
echo "== cleanup done"
REMOTE
rc=$?
rm -rf "$here/prod-logs"; mkdir -p "$here/prod-logs"
scp -q -r -P 1522 root@10.66.0.3:/root/netpol-window-probe/logs/. "$here/prod-logs/"
"${SSH[@]}" 'rm -rf /root/netpol-window-probe'
exit $rc
