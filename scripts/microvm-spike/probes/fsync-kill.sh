#!/bin/bash
# Finding 14: does a write the guest was told is durable survive the storage daemon's SIGKILL? On .3, through on3.sh,
# with no other KVM Pod of the spike running (it uses the scratch image idle-1, formatted before each round):
#
#   SPIKE_IMAGE=... fsync-kill.sh ROUNDS
#
# Each round boots the VM, has the guest append numbered records to a file, fsync each one and only then print its
# number, and SIGKILLs the daemon after about 5 s. The next boot counts how many of the numbers that had reached .3
# are in the file. Every daemon runs with host/qsd-librbd.conf (librbd write-back, rbd_cache_writethrough_until_flush
# true) unless the mode says otherwise, and librbd's own counters are read just before the kill. Three ways:
#   fixed     the guest booted with virtio_blk.ignore_wce=1 (guest/virtio-blk-ignore-wce.patch), so it flushes and
#             librbd caches writes in between: what survives is there because the guest flushed. The fix as shipped
#   no-flush  the guest as booted, which never flushes, under the same config: librbd never leaves write-through
#   control   a guest that does not flush, and rbd_cache_writethrough_until_flush=false, so librbd caches from the
#             start. Records should be lost here; if none were, this test could not see a loss
set -euo pipefail
S=$(cd "$(dirname "$0")/.." && pwd)/spike.sh
ROUNDS=${1:?ROUNDS} POD=spike-clh QSD=i1 IMAGE=idle-1 MEM=4608M
UNIT=orbit-microvm-spike-qsd-$QSD
export SPIKE_IMAGE=${SPIKE_IMAGE:-orbit-microvm-spike:8a647333c448} QSD_CEPH_CONF= QSD_ADMIN=1
[ "$(hostname)" = gateway ] || { echo "run it on .3, through on3.sh" >&2; exit 2; }
"$S" check-host
boot() { # [GUEST_ARGS]: from nothing to the runner's first "online ->" line
  "$S" down "$POD" >/dev/null
  "$S" qsd-stop "$QSD" >/dev/null 2>&1
  "$S" qsd "$QSD" "$IMAGE" >/dev/null
  "$S" clh-up "$POD" "$QSD" pmem "$MEM" "${1:-}" >/dev/null
  # BOOT_SECONDS: how long to wait. After the control's kill, replaying XFS's log can take minutes in a storage storm.
  for _ in $(seq 1 "${BOOT_SECONDS:-120}"); do
    "$S" k logs "$POD" -c vmm 2>/dev/null | grep -aq 'online -> ' && return
    sleep 1
  done
  echo "the runner did not come up" >&2; "$S" k logs "$POD" -c vmm --tail 20 >&2; return 1
}
out=$(mktemp)
one() { # MODE ROUND
  local t0 acked args=
  [ "$1" != control ] || QSD_CEPH_CONF='rbd_cache_writethrough_until_flush = false'
  [ "$1" != fixed ] || args=virtio_blk.ignore_wce=1
  boot $args
  "$S" guest "$POD" <<EOS
rm -f /home/orbit/fsync-kill; sync
echo "$1 $2: write_cache \$(cat /sys/block/vda/queue/write_cache), \$(awk '{ print \$16 }' /sys/block/vda/stat) flushes since boot"
EOS
  "$S" guest "$POD" > "$out" 2>/dev/null <<'EOS' &
exec python3 -u - <<'PY'
import os
fd = os.open("/home/orbit/fsync-kill", os.O_WRONLY | os.O_CREAT | os.O_TRUNC, 0o600)
n = 0
while True:
    n += 1
    os.write(fd, b"%09d\n" % n); os.fsync(fd); os.write(1, b"%d\n" % n)
PY
EOS
  sleep "5.$((RANDOM % 10))"
  "$(dirname "$0")/librbd-counters.sh" "$QSD" "$1 $2, before the kill:" || true
  t0=$(date -u +%T.%3N)
  systemctl kill -s KILL "$UNIT"
  wait || true
  acked=$(tail -n 2 "$out" | grep -aoE '^[0-9]+$' | sort -n | tail -1 || true)
  QSD_CEPH_CONF=
  boot || { printf 'FSYNC-KILL\t%s\t%s\tacknowledged=%s\tthe volume was not mounted again within %s s\n' "$1" "$2" "$acked" "${BOOT_SECONDS:-120}"; return; }
  "$S" guest "$POD" <<EOS
python3 - <<'PY'
acked = int("${acked:-0}")
try: raw = open("/home/orbit/fsync-kill", "rb").read()
except FileNotFoundError: raw = b""
have = {int(x) for x in raw.replace(b"\0", b" ").split() if len(x) == 9}
lost = [n for n in range(1, acked + 1) if n not in have]
print(f"FSYNC-KILL\t$1\t$2\tacknowledged={acked}\tlost={len(lost)}" + (f" (from {lost[0]})" if lost else "") + f"\tlast in the file={max(have, default=0)}\tkilled at $t0")
PY
dmesg | grep -aE 'XFS \(vda\)' | sed 's/^/  /'
EOS
}
for round in $(seq 1 "$ROUNDS"); do
  boot orbit.format=1
  for mode in ${FSYNC_KILL_MODES:-fixed no-flush control}; do one "$mode" "$round"; done
done
"$S" down "$POD" >/dev/null
"$S" qsd-stop "$QSD" >/dev/null 2>&1
rm -f "$out"
