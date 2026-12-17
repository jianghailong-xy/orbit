#!/bin/bash
# The checks that need one running VM and no clock, in one go, run on HPC: functional.sh POD
# Gate 5 on .3 (host-exposure.sh), then in the guest gate 6 (ceph-refusal.sh), gate 8 (codex-bwrap.sh), Antigravity's
# Auto sandbox (agy-auto.sh) and Drive's FUSE mechanics (drive-fuse.sh).
P=$(cd "$(dirname "$0")" && pwd) S=$(cd "$(dirname "$0")/.." && pwd)/spike.sh POD=${1:?POD}
"$S" check-host || exit 1
echo "Pod $POD: $("$S" k get pod "$POD" -o json | jq -r '.status.phase, (.spec.containers[] | select(.name == "vmm").image)' | paste -sd' ')"
echo "#### gate 5, on .3: host-exposure.sh"
ssh -p 1522 -o BatchMode=yes root@10.66.0.3 'bash -s' < "$P/host-exposure.sh"
for probe in ceph-refusal codex-bwrap agy-auto drive-fuse; do
  echo "#### in the guest: $probe.sh"
  "$S" guest "$POD" < "$P/$probe.sh"
  echo "#### $probe.sh exit $?"
done
