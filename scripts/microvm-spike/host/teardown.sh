#!/usr/bin/env bash
# On HPC (the Ceph admin host), as root: remove everything the spike made on .3 and in Ceph, then prove it is gone.
#
#   teardown.sh remove    the Pods, the runc volume, the namespace, the storage daemons, the yield watcher, the spike's
#                         image and files on .3; then ceph-teardown.sh (the scratch images, their RBD namespace, the key)
#   teardown.sh check     one line for each of those, "gone" or what is left; exits 1 if anything is left
#
# The runc volume is a runner-data-xfs one, whose reclaim policy is Retain. Its PV is switched to Delete before the PVC
# goes, so ceph-csi removes the image and its own records of it, as deleting the image by hand would not.
set -euo pipefail
HERE=$(cd "$(dirname "$0")" && pwd)
PV=pvc-80ef2cf3-5e72-47d8-affe-481942a05b62
IMG=csi-vol-e5123f9c-ebf6-49f7-bddb-3d6fbc174837
s3() { ssh -p 1522 -o BatchMode=yes -o ConnectTimeout=15 root@10.66.0.3 "$@"; }
[ "$(s3 hostname)" = gateway ] || { echo "that is not .3" >&2; exit 1; }
case ${1:?remove or check} in
remove)
  s3 'bash -euo pipefail -s' <<EOF
ns=orbit-microvm-spike
# A run that never made the runc volume or started the watcher (probes/flush-count.sh, an instance.sh copy) has
# nothing of those to remove.
if kubectl get namespace \$ns >/dev/null 2>&1; then kubectl -n \$ns delete pod --all --wait=true --timeout=300s; fi
if kubectl get pv $PV >/dev/null 2>&1; then
  kubectl patch pv $PV -p '{"spec":{"persistentVolumeReclaimPolicy":"Delete"}}'
  kubectl -n \$ns delete pvc spike-runc-home --wait=true --timeout=120s
  kubectl wait --for=delete pv/$PV --timeout=300s
fi
kubectl delete namespace \$ns --ignore-not-found --wait=true --timeout=300s
systemctl stop 'orbit-microvm-spike-qsd-*'
pid=\$(cat /root/orbit-microvm-spike/kvm-yield.pid 2>/dev/null || true)
if [ -n "\$pid" ] && tr '\\0' ' ' < /proc/\$pid/cmdline 2>/dev/null | grep -q kvm-yield.sh; then
  kill "\$pid"; echo "yield watcher \$pid ended"
fi
k3s ctr -n k8s.io images ls -q | { grep '^docker.io/library/orbit-microvm-spike:' || true; } | xargs -r k3s ctr -n k8s.io images rm
rm -rf /root/orbit-microvm-spike /var/lib/orbit-microvm-spike
rmdir /run/orbit-microvm-spike 2>/dev/null || true
EOF
  "$HERE/ceph-teardown.sh" ;;
check)
  # Each side runs under set -e and ends with "asked": a question that failed leaves no "asked", never a false "gone".
  host=$(s3 'bash -euo pipefail -s' <<EOF || true
wg1=\$(ip -4 -o addr show wg1 | awk '{ print \$4 }'); echo "on .3 (\$(hostname), \$wg1), \$(date -u +%FT%TZ)"
ns=\$(kubectl get namespaces -o name); echo "ns \$(grep -x namespace/orbit-microvm-spike <<<"\$ns" || true)"
pv=\$(kubectl get pv -o json | jq -r '.items[] | select(.spec.claimRef.namespace == "orbit-microvm-spike" or .metadata.name == "$PV") | .metadata.name')
echo "pv "\$pv
units=\$(systemctl list-units --all --no-legend --plain 'orbit-microvm-spike*' | awk '{ print \$1 }'); echo "units "\$units
procs=\$(ps -eo pid,args); echo "procs "\$(grep -E '[q]emu-storage-daemon|/[c]loud-hypervisor |[k]vm-yield.sh|orbit-microvm-spike' <<<"\$procs" | cut -c1-60 || true)
images=\$(k3s ctr -n k8s.io images ls -q); echo "image "\$(grep orbit-microvm-spike <<<"\$images" || true)
files=; for d in /etc /run /var/lib /root; do if [ -e \$d/orbit-microvm-spike ]; then files+=" \$d/orbit-microvm-spike"; fi; done; echo "files\$files "
echo asked
EOF
)
  ceph=$(cephadm shell -- bash -euo pipefail -c "
    n=\$(rbd namespace ls kubernetes); echo \"rbdns \$(grep -x microvm-spike <<<\"\$n\" || true)\"
    k=\$(ceph auth ls -f json); echo \"key \"\$(grep -o 'client[.]orbit-microvm-spike' <<<\"\$k\" || true)
    i=\$(rbd ls kubernetes); echo \"img \"\$(grep -x $IMG <<<\"\$i\" || true)
    t=\$(rbd trash ls kubernetes); echo \"trash \"\$(grep -- $IMG <<<\"\$t\" || true)
    o=\$(rados -p kubernetes ls); echo \"omap \"\$(grep -- ${IMG#csi-vol-} <<<\"\$o\" || true)
    echo asked" 2>/dev/null || true)
  grep -qx asked <<<"$host" || { echo ".3 did not answer every question: $host" >&2; exit 1; }
  grep -qx asked <<<"$ceph" || { echo "Ceph did not answer every question: $ceph" >&2; exit 1; }
  left=0
  say() { # WHAT KEY: the rest of the line KEY starts in the answers
    local rest
    rest=$(sed -n "s/^$2 *//p" <<<"$host"$'\n'"$ceph")
    if [ -z "$rest" ]; then echo "gone: $1"; else echo "LEFT: $1: $rest"; left=1; fi
  }
  head -1 <<<"$host"
  say "the namespace orbit-microvm-spike, with every Pod, PVC, ConfigMap and policy in it" ns
  say "its PersistentVolumes" pv
  say "the storage daemons' units" units
  say "qemu-storage-daemon, cloud-hypervisor and yield watcher processes, and any other that names the spike" procs
  say "the spike's container image" image
  say "its files on .3, the key's included" files
  say "the RBD namespace kubernetes/microvm-spike and its images" rbdns
  say "the CephX key client.orbit-microvm-spike" key
  say "the runc volume's image $IMG" img
  say "the same image in the RBD trash" trash
  say "ceph-csi's record of that volume" omap
  exit $left ;;
*) echo "unknown command $1" >&2; exit 2 ;;
esac
