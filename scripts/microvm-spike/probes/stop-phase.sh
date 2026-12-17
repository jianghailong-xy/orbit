#!/bin/bash
# Stop one of this spike's own phases on .3 before it ends: stop-phase.sh NAME (as given to on3.sh start). Run on HPC.
# Ends the phase's process group on .3 and, in both runners, the sessions bench.sh steps run in; NAME's status is 143.
S=$(cd "$(dirname "$0")/.." && pwd)/spike.sh NAME=${1:?NAME}
ssh -p 1522 -o BatchMode=yes root@10.66.0.3 "bash -s -- '$NAME'" <<'EOS'
r=/root/orbit-microvm-spike/runs/$1
[ -e "$r.log" ] && [ ! -e "$r.rc" ] || { echo "$1 is not running"; exit 1; }
p=$(ps -eo pid,pgid,args | awk -v f="> $r.log" '$1 == $2 && $3 == "bash" && $4 == "-c" && index($0, f) { print $1 }')
[ -n "$p" ] || { echo "no process group for $1"; exit 1; }
kill -TERM -- "-$p"; sleep 1; echo 143 > "$r.rc"; echo "stopped $1 (process group $p)"
EOS
stray='p=$(pgrep -of "^bash /home/orbit/spike/bench.sh" || true)
[ -z "$p" ] || { s=$(ps -o sid= -p "$p" | tr -d " "); echo "ending its step in this runner (session $s)"; pkill -TERM -s "$s"; }'
for r in "guest spike-clh" runc; do echo "$stray" | "$S" $r 2>&1 | sed "s/^/${r%% *}: /"; done
