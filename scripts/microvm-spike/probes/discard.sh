#!/bin/bash
# Does a discard in the guest reach RBD? Run on HPC (the Ceph admin host), with the VM up:
#   discard.sh NAME IMAGE        e.g. discard.sh spike-clh runner-1
# `rbd du` (the image's used size, from its object map) before and after: 2 GiB written and fsynced in the guest, the
# file deleted (the volume is mounted with `discard`, as runner-data-xfs mounts it), and then fstrim.
set -u
NAME=${1:?NAME} IMAGE=kubernetes/microvm-spike/${2:?IMAGE}
S=$(cd "$(dirname "$0")/.." && pwd)/spike.sh
du_() { echo "$1: $(cephadm shell -- rbd du "$IMAGE" 2>/dev/null | awk -v i="${IMAGE##*/}" '$1 == i { print "provisioned", $2, $3, "used", $4, $5 }')"; }
du_ "before"
echo 'dd if=/dev/urandom of=/home/orbit/spike-discard bs=1M count=2048 conv=fsync status=none && ls -l /home/orbit/spike-discard' | "$S" guest "$NAME"
du_ "2 GiB written"
echo 'rm /home/orbit/spike-discard && sync && sleep 5 && echo deleted' | "$S" guest "$NAME"
du_ "deleted (online discard)"
echo 'fstrim -v /home/orbit' | "$S" guest "$NAME"
du_ "after fstrim"
