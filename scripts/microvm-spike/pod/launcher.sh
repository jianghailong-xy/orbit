#!/bin/sh
# PID 1 of the spike Pod's `vmm` container (uid 10001, no capabilities): boot one Cloud Hypervisor VM and live exactly
# as long as it does, so the Pod goes terminal when the VM ends.
#
# - The volume is a vhost-user-blk socket served by a host-side qemu-storage-daemon (BLK_SOCKET); the network is passt
#   in vhost-user mode in the Pod's `net` container (NET_SOCKET). Both must exist before the VM starts.
# - Losing either backend kills the VM at once: Cloud Hypervisor itself would retry the socket for 60 s while the
#   guest's I/O hangs. The launcher reads CH's log for its "disconnected" line, SIGKILLs CH and exits 75.
# - SIGTERM (Pod deletion) asks the guest to stop its runner, unmount the volume and power off, through the control
#   agent on vsock; CH is killed if the guest is not down within STOP_SECONDS.
set -eu
RUN=${RUN:-/run/vm}
SPIKE=${SPIKE:-/opt/spike}
SCRIPTS=${SCRIPTS:-/opt/spike-scripts}
VCPUS=${VCPUS:-2}
MEM=${MEM:-4G}
BLK_SOCKET=${BLK_SOCKET:-/run/orbit-blk/blk.sock}
NET_SOCKET=${NET_SOCKET:-$RUN/passt.sock}
STOP_SECONDS=${STOP_SECONDS:-40}
NAME=${VM_NAME:-vm}
GUEST_ARGS=${GUEST_ARGS:-}
EXTRA_CH_ARGS=${EXTRA_CH_ARGS:-}

log() { echo "launcher[$(date +%s.%N)] $NAME: $*"; }

log "start (vcpus=$VCPUS mem=$MEM blk=$BLK_SOCKET net=$NET_SOCKET guest_args='$GUEST_ARGS')"
mkdir -p "$RUN"
for s in "$BLK_SOCKET" "$NET_SOCKET"; do
  i=0
  while [ ! -S "$s" ]; do
    i=$((i + 1))
    if [ "$i" -gt 600 ]; then log "no socket at $s after 60 s"; exit 70; fi
    sleep 0.1
  done
done
log "backend sockets present"

CMDLINE="console=hvc0 quiet root=/dev/vda ro rootfstype=erofs ip=10.0.2.15::10.0.2.2:255.255.255.0:orbit-spike:eth0:off init=/usr/bin/tini $GUEST_ARGS -- -- /sbin/orbit-spike-init"
FIFO="$RUN/$NAME.ch-log"
rm -f "$FIFO" "$RUN/$NAME.ch.sock" "$RUN/$NAME.vsock.sock"
mkfifo "$FIFO"

# shellcheck disable=SC2086 # EXTRA_CH_ARGS is a list of arguments on purpose
"$SPIKE/cloud-hypervisor" -v \
  --api-socket "path=$RUN/$NAME.ch.sock" \
  --kernel "$SPIKE/vmlinux" --cmdline "$CMDLINE" \
  --cpus "boot=$VCPUS" --memory "size=$MEM,shared=on" \
  --disk "path=$SPIKE/rootfs.erofs,readonly=on,id=root" \
         "vhost_user=on,socket=$BLK_SOCKET,num_queues=$VCPUS,queue_size=256,id=volume" \
  --net "vhost_user=on,socket=$NET_SOCKET,num_queues=2,id=net0" \
  --balloon "size=0,deflate_on_oom=on,free_page_reporting=on" \
  --vsock "cid=3,socket=$RUN/$NAME.vsock.sock" \
  --console tty --serial off $EXTRA_CH_ARGS 2>"$FIFO" &
CH=$!
log "cloud-hypervisor pid $CH"

stopping=0
on_term() {
  stopping=1
  log "SIGTERM: stopping the guest"
  printf '/usr/local/sbin/orbit-spike-shutdown\n' | timeout 5 python3 "$SCRIPTS/guest-exec" -s "$RUN/$NAME.vsock.sock" >/dev/null 2>&1 || true
  i=0
  while kill -0 "$CH" 2>/dev/null && [ "$i" -lt $((STOP_SECONDS * 10)) ]; do sleep 0.1; i=$((i + 1)); done
  if kill -0 "$CH" 2>/dev/null; then log "guest still up after ${STOP_SECONDS}s: SIGKILL"; kill -KILL "$CH" 2>/dev/null || true; fi
}
trap on_term TERM INT

# CH's log: echoed to stderr; a backend disconnect is fatal.
(
  while IFS= read -r line; do
    printf '%s\n' "$line" >&2
    case "$line" in
      *"disconnected, attempting reconnection"*)
        echo "launcher[$(date +%s.%N)] $NAME: BACKEND_LOST: $line" >&2
        kill -KILL "$CH" 2>/dev/null || true
        echo lost > "$RUN/$NAME.backend-lost"
        ;;
    esac
  done < "$FIFO"
) &

status=0
while :; do
  if wait "$CH"; then status=0; else status=$?; fi
  kill -0 "$CH" 2>/dev/null || break   # wait returns early when a trapped signal arrives
done
if [ -e "$RUN/$NAME.backend-lost" ]; then
  log "VM killed: a vhost-user backend disconnected (cloud-hypervisor status $status)"
  exit 75
fi
log "cloud-hypervisor exited with status $status (stopping=$stopping)"
exit "$status"
