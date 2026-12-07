#!/usr/bin/env bash
# Spike B1c, lab only: the sandbox (B1b's Pod shape and image, in a namespace of its own with v1's NetworkPolicy), the
# golang rootfs and B1b's workload source on its volume, and the spike's binaries.
#   bash setup.sh pod    namespace, volume, rootfs, Pod sbx (2 GiB: the lab node has 2.5 GiB allocatable)
#   bash setup.sh bins   build and push b1cfs, b1cprobe (sandbox) and b1crunner (lab VM), and the workload scripts
#   bash setup.sh down   delete the Pod and its volume
set -euo pipefail
cd "$(dirname "$0")"
. ./env.sh
KIT=../b1b-fuse-gvisor
case "${1:-}" in
pod)
  sed "s/b1b-spike/$NS/g" $KIT/k8s/base.yaml | K apply -f -
  K delete pod sbx loader --ignore-not-found --wait=true
  sed "s/b1b-spike/$NS/g" $KIT/k8s/loader.yaml | K apply -f -
  K wait --for=condition=Ready pod/loader --timeout=300s
  # The rootfs: the golang image B1b used, from the lab's containerd; then B1b's workload source (pkg/).
  vm "sudo mkdir -p /tmp/b1c-rootfs && sudo k3s ctr -n k8s.io images mount docker.io/library/golang:b1b-1.26.11 /tmp/b1c-rootfs >/dev/null && sudo tar -C /tmp/b1c-rootfs -cf - . ; sudo k3s ctr -n k8s.io images unmount /tmp/b1c-rootfs >/dev/null" |
    K exec -i loader -- sh -c 'rm -rf /.orbit/vol/rootfs && mkdir -p /.orbit/vol/rootfs && tar -xf - -C /.orbit/vol/rootfs && mkdir -p /.orbit/vol/rootfs/opt/b1c/w /.orbit/vol/rootfs/root/src /.orbit/vol/rootfs/mnt/worktree /.orbit/vol/b1c/bin'
  K exec -i loader -- tar -xf - -C /.orbit/vol/rootfs/root/src < "$L/b1b-work.tar"
  K delete pod loader --wait=true
  sed -e "s/b1b-spike/$NS/g" -e "s/MEMORY/${MEMORY:-2Gi}/g" $KIT/k8s/run.yaml | K apply -f -
  K wait --for=condition=Ready pod/sbx --timeout=300s
  for i in $(seq 60); do K exec sbx -- /.orbit/init ctl status 2>/dev/null | grep -q '"confined"' && break; sleep 2; done
  K exec sbx -- /.orbit/init ctl status
  K get pod sbx -o jsonpath='{.spec.runtimeClassName} {.spec.containers[0].resources}{"\n"}'
  ;;
bins)
  for b in b1cfs b1cprobe b1crunner; do CGO_ENABLED=0 go build -buildvcs=false -trimpath -o bin/$b ./$b; done
  for b in b1cfs b1cprobe; do
    K exec -i sbx -- sh -c "mkdir -p $FSV/bin /.orbit/vol/rootfs/opt/b1c/w && cat > $FSV/bin/$b.new && chmod 755 $FSV/bin/$b.new && mv $FSV/bin/$b.new $FSV/bin/$b && cp $FSV/bin/$b /.orbit/vol/rootfs/opt/b1c/$b" < bin/$b
  done
  for f in $KIT/w/grep.sh $KIT/w/files.sh $KIT/w/write.sh w/*.sh; do
    K exec -i sbx -- sh -c "cat > /.orbit/vol/rootfs/opt/b1c/w/$(basename $f)" < "$f"
  done
  for b in b1crunner b1cprobe; do
    vm "sudo mkdir -p $RUN/bin && sudo sh -c 'cat > $RUN/bin/$b.new && chmod 755 $RUN/bin/$b.new && mv $RUN/bin/$b.new $RUN/bin/$b'" < bin/$b
  done
  sha256sum bin/b1c*
  ;;
down)
  K delete pod sbx --ignore-not-found --wait=true
  K delete pvc sbx-data --ignore-not-found
  ;;
*) echo "usage: setup.sh pod|bins|down"; exit 2 ;;
esac
