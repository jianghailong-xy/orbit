#!/bin/bash
# Drive in the guest, mechanics only (the owner's choice for the spike): a FUSE file system mounted by root in the
# guest, as a guest-side helper would mount Drive, and used by the runner's uid 10001. The file system is go-fuse's
# loopback example, built by build-payload.sh from the go-fuse module src/drive-mount uses. In the guest as root:
#   spike.sh guest NAME < drive-fuse.sh
set -u
LOOPBACK=/home/orbit/spike/loopback MNT=/run/orbit-drive/drive BACK=/home/orbit/.drive-backing
echo "kernel: $(uname -r); fuse: $(grep -w fuse /proc/filesystems | tr -s '\t ' ' '); /dev/fuse: $(stat -c '%A %U:%G' /dev/fuse)"
mkdir -p "$MNT" "$BACK" && chown 10001:10001 "$BACK"
setsid -f "$LOOPBACK" -q -allow-other -directmountstrict "$MNT" "$BACK" </dev/null >/tmp/loopback.log 2>&1
for _ in $(seq 1 50); do findmnt -n "$MNT" >/dev/null && break; sleep 0.1; done
echo "mounted: $(findmnt -no SOURCE,FSTYPE,OPTIONS "$MNT")"
mountpoint -q /sys/fs/fuse/connections || mount -t fusectl fusectl /sys/fs/fuse/connections
echo "fuse connections: $(ls /sys/fs/fuse/connections 2>/dev/null | tr '\n' ' ')"
setpriv --reuid=10001 --regid=10001 --clear-groups bash -c '
  cd '"$MNT"' || exit 1
  echo hello > a.txt && echo "uid $(id -u): write and read back: $(cat a.txt)"
  head -c 64M /dev/urandom > big && sync big
  [ "$(sha256sum < big)" = "$(sha256sum < '"$BACK"'/big)" ] && echo "uid $(id -u): 64 MiB through FUSE matches the backing file"
  mkdir -p d/e && mv a.txt d/e/b.txt && ls -l d/e | tail -1
  rm -rf d big && echo "uid $(id -u): remove ok"
  (exec 3<>/dev/fuse) 2>/dev/null && echo "uid $(id -u): /dev/fuse opens" || echo "uid $(id -u): /dev/fuse refused (it mounts nothing itself)"'
umount "$MNT" && echo "unmounted"
