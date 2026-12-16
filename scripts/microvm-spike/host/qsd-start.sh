#!/usr/bin/env bash
# On .3, as root: serve one scratch RBD image to the spike VM as a confined qemu-storage-daemon transient unit.
#
#   qsd-start.sh NAME IMAGE        e.g. qsd-start.sh r1 runner-1    (image in kubernetes/microvm-spike)
#
# The daemon is the only thing that talks to Ceph. It runs as a systemd DynamicUser with no capabilities,
# NoNewPrivileges, a syscall filter and MemoryMax; its IP traffic is limited to the Ceph mons and the OSD host; it can
# write only its socket directory, and its CephX key reaches it only as a systemd credential. Once the socket exists,
# this script (root) gives the directory and the socket to group 10001 (directory 0710, socket 0770), so only the Pod's
# uid/gid 10001 and root can reach it. systemd re-applies RuntimeDirectoryMode when it spawns ExecStart, so an
# ExecStartPre cannot do this.
set -euo pipefail
NAME=${1:?usage: qsd-start.sh NAME IMAGE}
IMAGE=${2:?usage: qsd-start.sh NAME IMAGE}
UNIT=orbit-microvm-spike-qsd-$NAME
DIR=/run/orbit-microvm-spike/$NAME
KEY=/etc/orbit-microvm-spike/ceph-key
CEPH_IPS="192.168.1.12 192.168.1.11 10.66.0.4"   # mons on .12 (HPC), .11 (.3) and 10.66.0.4; all OSDs on .12
MEMORY_MAX=${QSD_MEMORY_MAX:-1G}
[ -s "$KEY" ] || { echo "no key at $KEY" >&2; exit 1; }
# QSD_CEPH_CONF: "option = value" lines (joined with \n) for the daemon's librbd, for probes/fsync-kill.sh only.
conf=() conf_opt=
if [ -n "${QSD_CEPH_CONF:-}" ]; then
  conf=(-p "SetCredential=ceph-conf:[client]\n$QSD_CEPH_CONF\n")
  conf_opt=",conf=/run/credentials/$UNIT.service/ceph-conf"
fi

systemd-run --unit="$UNIT" --collect --quiet \
  -p Description="Orbit microVM spike: vhost-user-blk for kubernetes/microvm-spike/$IMAGE" \
  -p DynamicUser=yes -p NoNewPrivileges=yes -p UMask=0007 \
  -p RuntimeDirectory="orbit-microvm-spike/$NAME" -p RuntimeDirectoryMode=0700 \
  -p LoadCredential="ceph-key:$KEY" "${conf[@]}" \
  -p InaccessiblePaths="-/etc/orbit-microvm-spike -/etc/ceph -/etc/rancher -/var/lib/rancher -/var/lib/kubelet -/var/log -/root" \
  -p ProtectSystem=strict -p ProtectHome=yes -p PrivateTmp=yes -p PrivateDevices=yes \
  -p ProtectProc=invisible -p ProcSubset=pid \
  -p ProtectKernelTunables=yes -p ProtectKernelModules=yes -p ProtectKernelLogs=yes -p ProtectControlGroups=yes \
  -p ProtectClock=yes -p ProtectHostname=yes -p RestrictNamespaces=yes -p LockPersonality=yes \
  -p MemoryDenyWriteExecute=yes -p RestrictRealtime=yes -p RestrictSUIDSGID=yes \
  -p SystemCallArchitectures=native -p SystemCallFilter=@system-service \
  -p CapabilityBoundingSet= -p AmbientCapabilities= \
  -p RestrictAddressFamilies="AF_UNIX AF_INET AF_INET6" \
  -p IPAddressDeny=any -p IPAddressAllow="$CEPH_IPS" \
  -p MemoryMax="$MEMORY_MAX" -p TasksMax=512 \
  /usr/bin/qemu-storage-daemon \
    --object "secret,id=key0,file=/run/credentials/$UNIT.service/ceph-key,format=base64" \
    --object iothread,id=iot0 \
    --blockdev "driver=rbd,node-name=vol0,pool=kubernetes,namespace=microvm-spike,image=$IMAGE,user=orbit-microvm-spike,key-secret=key0,auth-client-required.0=cephx,server.0.host=192.168.1.12,server.0.port=3300,server.1.host=192.168.1.11,server.1.port=3300,server.2.host=10.66.0.4,server.2.port=3300,discard=unmap,cache.direct=off$conf_opt" \
    --export "type=vhost-user-blk,id=exp0,node-name=vol0,addr.type=unix,addr.path=$DIR/blk.sock,writable=on,num-queues=2,iothread=iot0"

for _ in $(seq 1 100); do
  [ -S "$DIR/blk.sock" ] && break
  systemctl is-active --quiet "$UNIT" || { journalctl -u "$UNIT" --no-pager -n 30 >&2; exit 1; }
  sleep 0.1
done
[ -S "$DIR/blk.sock" ] || { echo "no socket after 10 s" >&2; journalctl -u "$UNIT" --no-pager -n 30 >&2; exit 1; }
chgrp 10001 "$DIR" "$DIR/blk.sock"
chmod 0710 "$DIR"
echo "$UNIT active: MainPID=$(systemctl show -p MainPID --value "$UNIT") socket=$DIR/blk.sock"
stat -c '%A %U:%G %n' "$DIR" "$DIR/blk.sock"
