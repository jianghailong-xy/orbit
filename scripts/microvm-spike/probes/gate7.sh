#!/bin/bash
# Gate 7 in one go, run on HPC: gate7.sh POD QSD IMAGE MEM
# With the VM up: leave its file system busy (kill-prep.sh), SIGKILL its storage daemon and time the Pod's end
# (kill-qsd.sh), then boot the same volume without the runner and look at the replay (xfs-replay.sh).
# SPIKE_IMAGE as for spike.sh clh-up; GUEST_ARGS go on the second boot's kernel command line.
set -uo pipefail
P=$(cd "$(dirname "$0")" && pwd) S=$(cd "$(dirname "$0")/.." && pwd)/spike.sh
POD=${1:?POD} QSD=${2:?QSD} IMAGE=${3:?IMAGE} MEM=${4:?MEM}
"$S" check-host
"$S" guest "$POD" < "$P/kill-prep.sh" || exit 1
ssh -p 1522 -o BatchMode=yes root@10.66.0.3 "bash -s -- $POD $QSD" < "$P/kill-qsd.sh"
"$S" down "$POD"
"$S" qsd-stop "$QSD" >/dev/null 2>&1
"$S" qsd "$QSD" "$IMAGE"
"$S" clh-up "$POD" "$QSD" pmem "$MEM" "orbit.runner=0 ${GUEST_ARGS:-}"
for _ in $(seq 1 60); do
  "$S" k logs "$POD" -c vmm 2>/dev/null | grep -aq 'runner not started' && break
  sleep 2
done
"$S" k logs --timestamps "$POD" -c vmm | grep -aE 'orbit-spike-init' | cut -c1-260
"$S" guest "$POD" < "$P/xfs-replay.sh"
