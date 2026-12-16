#!/bin/sh
# PID 1 of the spike Pod's `vmm` container (uid 10001, no capabilities): boot one Cloud Hypervisor VM and live exactly
# as long as it does, so the Pod goes terminal when the VM ends.
#
# - The volume is a vhost-user-blk socket served by a host-side qemu-storage-daemon (BLK_SOCKET); the network is passt
#   in vhost-user mode in the Pod's `net` container (NET_SOCKET). Both must exist before the VM starts.
# - Losing the volume's backend kills the VM at once: Cloud Hypervisor itself would retry the socket for 60 s while the
#   guest's I/O hangs. The launcher reads CH's log for the volume socket's "disconnected" line, SIGKILLs CH and exits
#   75. passt's socket is left alone: passt exits as soon as the Pod is told to stop, and killing the VM on that
#   (as this launcher did until 2026-12-15) powered it off before the guest had synced and unmounted the volume.
# - SIGTERM (Pod deletion) asks the guest to stop its runner, unmount the volume and power off, through the control
#   agent on vsock; CH is killed if the guest is not down within STOP_SECONDS.
# - ROOT=blk (default) gives the guest its read-only erofs root as a virtio-blk disk, so each guest caches what it reads
#   in its own memory. ROOT=pmem gives it the same file as virtio-pmem, mounted with DAX: every guest maps the host's
#   one page-cache copy of the file instead (the design's "erofs DAX" question).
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
ROOT=${ROOT:-blk}
GUEST_ARGS=${GUEST_ARGS:-}
EXTRA_CH_ARGS=${EXTRA_CH_ARGS:-}

log() { echo "launcher[$(date +%s.%N)] $NAME: $*"; }

log "start (vcpus=$VCPUS mem=$MEM root=$ROOT blk=$BLK_SOCKET net=$NET_SOCKET guest_args='$GUEST_ARGS')"
mkdir -p "$RUN"
rm -f "$RUN/$NAME.backend-lost"
for s in "$BLK_SOCKET" "$NET_SOCKET"; do
  i=0
  while [ ! -S "$s" ]; do
    i=$((i + 1))
    if [ "$i" -gt 600 ]; then log "no socket at $s after 60 s"; exit 70; fi
    sleep 0.1
  done
done
log "backend sockets present"

VOLUME_DISK="vhost_user=on,socket=$BLK_SOCKET,num_queues=$VCPUS,queue_size=256,id=volume"
case "$ROOT" in
  blk)
    ROOT_CMDLINE="root=/dev/vda ro rootfstype=erofs"
    set -- --disk "path=$SPIKE/rootfs.erofs,readonly=on,image_type=raw,id=root" "$VOLUME_DISK" ;;
  pmem)
    # The volume is then the first virtio-blk disk. discard_writes maps the file private and opens it read-only.
    ROOT_CMDLINE="root=/dev/pmem0 ro rootfstype=erofs rootflags=dax=always orbit.volume=/dev/vda"
    set -- --pmem "file=$SPIKE/rootfs.erofs,discard_writes=on,id=root" --disk "$VOLUME_DISK" ;;
  *) log "ROOT must be blk or pmem, not $ROOT"; exit 64 ;;
esac
# init_on_alloc=1: the guest zeroes every page it allocates, so its own vCPU touches a page before a vhost-user backend
# writes into it. Otherwise the cgroup v2 charge for a guest page that free-page reporting gave back goes to whichever
# process faults it in first: the host storage daemon for disk reads (measured on HPC: 188 MiB of guest memory charged
# to its unit after one 600 MB read), passt for received packets. .3 has no swap, so the daemon would hit its MemoryMax.
# Everything after the kernel's "--" is init's argv, up to the next "--" (the kernel drops the rest): tini gets the init
# script as its PROGRAM with no "--" of its own.
CMDLINE="console=hvc0 quiet init_on_alloc=1 $ROOT_CMDLINE ip=10.0.2.15::10.0.2.2:255.255.255.0:orbit-spike:eth0:off init=/usr/bin/tini $GUEST_ARGS -- /sbin/orbit-spike-init"
FIFO="$RUN/$NAME.ch-log"
rm -f "$FIFO" "$RUN/$NAME.ch.sock" "$RUN/$NAME.vsock.sock"
mkfifo "$FIFO"

# shellcheck disable=SC2086 # EXTRA_CH_ARGS is a list of arguments on purpose
"$SPIKE/cloud-hypervisor" -v \
  --api-socket "path=$RUN/$NAME.ch.sock" \
  --kernel "$SPIKE/vmlinux" --cmdline "$CMDLINE" \
  --cpus "boot=$VCPUS" --memory "size=$MEM,shared=on" \
  "$@" \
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
      *"socket $BLK_SOCKET disconnected, attempting reconnection"*)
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
