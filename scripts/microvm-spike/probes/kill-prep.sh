#!/bin/bash
# Gate 7, step 1, in the guest as root (spike.sh guest NAME < this): leave the volume's XFS log busy for the daemon's
# kill. A 64 MiB file is written and fsynced (it must survive); then a writer creates, rewrites and removes small files
# without syncing until the VM dies.
set -eu
VOLUME=$(findmnt -no SOURCE /home/orbit)
mkdir -p /home/orbit/spike-kill && cd /home/orbit/spike-kill
dd if=/dev/urandom of=marker bs=1M count=64 conv=fsync status=none
sha256sum marker > marker.sha256 && sync -f marker.sha256
echo "volume $VOLUME; marker written and fsynced: $(cut -c1-16 marker.sha256)"
setsid -f sh -c 'cd /home/orbit/spike-kill; i=0; while :; do i=$((i+1)); echo "$i" > "f.$((i % 2000))";
  [ $((i % 50)) -eq 0 ] && rm -f "f.$(((i + 1000) % 2000))"; [ $((i % 500)) -eq 0 ] && head -c 4M /dev/zero > big; done' \
  </dev/null >/dev/null 2>&1
sleep 2
echo "writer running: $(ls | wc -l) files; xfs log: $(grep -E '^log ' /proc/fs/xfs/stat 2>/dev/null || echo n/a)"
