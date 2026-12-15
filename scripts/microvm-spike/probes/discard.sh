#!/bin/bash
# Does a discard in the guest reach RBD? Run on HPC (the Ceph admin host), with the VM up:
#   discard.sh NAME IMAGE        e.g. discard.sh spike-clh runner-1
# The image's used size before and after: 2 GiB written and fsynced in the guest (with the file's extents), the file
# deleted (the volume is mounted with `discard`, as runner-data-xfs mounts it) and watched for a minute, then fstrim.
# `rbd du` counts whole 4 MiB objects from the object map; `rbd du --exact` counts the bytes the OSDs hold.
set -u
NAME=${1:?NAME} IMAGE=kubernetes/microvm-spike/${2:?IMAGE}
S=$(cd "$(dirname "$0")/.." && pwd)/spike.sh
du_() { echo "$1: $(cephadm shell -- rbd du $2 "$IMAGE" 2>/dev/null | awk -v i="${IMAGE##*/}" '$1 == i { print "used", $4, $5 }')"; }
both() { du_ "$1, objects" ""; du_ "$1, exact" --exact; }
both "before"
echo 'dd if=/dev/urandom of=/home/orbit/spike-discard bs=1M count=2048 conv=fsync status=none && xfs_bmap -v /home/orbit/spike-discard | sed -n 1,10p' | "$S" guest "$NAME"
both "2 GiB written"
echo 'rm /home/orbit/spike-discard && sync && echo "deleted and synced at $(date -u +%T)"' | "$S" guest "$NAME"
for i in 1 2 3 4; do sleep 15; du_ "deleted +$((i * 15)) s (online discard), objects" ""; done
du_ "deleted +60 s, exact" --exact
echo 'fstrim -v /home/orbit' | "$S" guest "$NAME"
both "after fstrim"
