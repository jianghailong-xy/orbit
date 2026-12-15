#!/bin/bash
# Gate 5, run on .3 as root while the spike guest runs: the host has no block device, RBD mapping or mount of the
# spike's volumes. Real runners' rbd-nbd devices are listed with the image each one maps, so that none of them is a
# kubernetes/microvm-spike image is visible rather than assumed.
echo "host: $(hostname) $(ip -4 -o addr show wg1 | awk '{print $4}') at $(date -u +%FT%TZ)"
echo "--- lsblk (every block device; nbd devices are real runners' ceph-csi volumes, listed below by image):"
lsblk -o NAME,TYPE,SIZE,FSTYPE,MOUNTPOINTS | grep -v '^loop'
echo "--- krbd mappings (rbd showmapped):"
rbd showmapped 2>&1 || true
echo "--- rbd-nbd devices and the image each maps:"
for pidf in /sys/block/nbd*/pid; do
  [ -e "$pidf" ] || continue
  dev=$(basename "$(dirname "$pidf")"); pid=$(cat "$pidf")
  img=$(tr '\0' ' ' < /proc/"$pid"/cmdline 2>/dev/null | grep -oE '[a-z0-9_-]+(/[a-z0-9_-]+)?/csi-vol-[0-9a-f-]+|[a-z0-9_-]+/microvm-spike/[a-z0-9_-]+' | head -1)
  echo "$dev pid=$pid image=${img:-?}"
done | sort -V
echo "--- any mapping of the spike's namespace (must be empty):"
grep -l 'microvm-spike' /proc/[0-9]*/cmdline 2>/dev/null | while read -r f; do p=${f#/proc/}; p=${p%/cmdline}; c=$(tr '\0' ' ' < "$f"); case "$c" in *qemu-storage-daemon*) ;; *rbd*|*nbd*) echo "MAPPED: $p $c";; esac; done
echo "(end)"
echo "--- XFS mounts on the host: $(findmnt -rn -t xfs | wc -l), every one an nbd device of a real runner:"
findmnt -rn -t xfs -o SOURCE | sort | uniq -c | sed 's/^/  /' | head -40
echo "--- mounts from the spike daemon's socket directory or of a spike image (must be empty):"
grep -E 'microvm-spike' /proc/mounts || echo "(none)"
echo "--- the spike's storage daemons (the only processes with the spike's images open, through librbd):"
for u in $(systemctl list-units --plain --no-legend 'orbit-microvm-spike-qsd-*' | awk '{print $1}'); do
  echo "$u: $(systemctl show -p MainPID -p ActiveState --value "$u" | tr '\n' ' ')"
done
