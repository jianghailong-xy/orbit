#!/bin/bash
# Gate 7, step 2, in the guest as root after the next boot (orbit.runner=0, so nothing holds the volume): the kernel's
# XFS log recovery at mount, the fsynced file intact, and xfs_repair -n on the unmounted volume.
set -u
VOLUME=$(findmnt -no SOURCE /home/orbit)
echo "volume $VOLUME"
echo "== kernel log at mount:"
dmesg | grep -E 'XFS \(' | sed 's/^/  /'
echo "== the file fsynced before the kill:"
(cd /home/orbit/spike-kill && sha256sum -c marker.sha256)
echo "marker check exit $?"
echo "== xfs_repair -n (no modify) on the unmounted volume:"
umount /tmp && umount /home/orbit || { echo "cannot unmount: $(fuser -vm /home/orbit 2>&1)"; exit 1; }
xfs_repair -n "$VOLUME" 2>&1 | tail -6 | sed 's/^/  /'
echo "xfs_repair -n exit ${PIPESTATUS[0]}"
mount -t xfs -o noatime,discard "$VOLUME" /home/orbit && mount --bind /home/orbit/.orbit-tmp /tmp && echo "remounted"
