#!/bin/bash
# Finding 14, run on HPC: the guest's own switch to a write-back disk (/sys/block/vda/cache_type) ends the VM.
#   wce-switch.sh POD QSD
S=$(cd "$(dirname "$0")/.." && pwd)/spike.sh POD=${1:?POD} UNIT=orbit-microvm-spike-qsd-${2:?QSD}
"$S" check-host
"$S" guest "$POD" <<'EOS'
echo "before: $(cat /sys/block/vda/queue/write_cache); device features (bit 9 FLUSH, bit 11 CONFIG_WCE): $(cut -c10,12 /sys/block/vda/device/features)"
echo "write back" > /sys/block/vda/cache_type
echo "after: $(cat /sys/block/vda/queue/write_cache)"
EOS
echo "the guest's shell ended with $?"
sleep 5
ssh -p 1522 -o BatchMode=yes root@10.66.0.3 "
  echo 'daemon:'; journalctl -u $UNIT --no-pager -n 1 -o short-precise
  echo 'launcher:'; kubectl -n orbit-microvm-spike logs $POD -c vmm --timestamps --tail 4 | grep -aE 'disconnected|VM killed' | cut -c1-230
  kubectl -n orbit-microvm-spike get pod $POD -o jsonpath='{.status.phase}{range .status.containerStatuses[*]}, {.name} exit {.state.terminated.exitCode}{end}{\"\\n\"}'"
