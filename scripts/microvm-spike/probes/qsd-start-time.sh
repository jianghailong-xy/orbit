#!/bin/bash
# Gate 4: how long a storage daemon takes from its start until its socket is ready, REPS times (default 10). On .3,
# through on3.sh. It needs no VM: the scratch image idle-2 is opened and nothing uses it. The wakes' "from the daemon's
# start" also holds the spike's own checks between the two steps, which a CSI driver would not make.
set -euo pipefail
S=$(cd "$(dirname "$0")/.." && pwd)/spike.sh
[ "$(hostname)" = gateway ] || { echo "run it on .3, through on3.sh" >&2; exit 2; }
"$S" check-host
for rep in $(seq 1 "${1:-10}"); do
  out=$("$S" qsd t1 idle-2)
  ready=$(date +%s.%N)
  awk -v a="$(date -d "$(sed -n 's/^qsd-start //p' <<<"$out")" +%s.%N)" -v b="$ready" -v r="$rep" \
    'BEGIN { printf "QSD-START\t%s\t%.2f s\n", r, b - a }'
  "$S" qsd-stop t1 >/dev/null
done
