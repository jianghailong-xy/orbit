#!/usr/bin/env bash
# Run a long command (a window.sh phase) on .3 itself, detached, and print its log when it ends.
#
#   on3.sh start NAME COMMAND...   copy scripts/microvm-spike to .3, start COMMAND there (in that directory) as NAME,
#                                  then wait as below
#   on3.sh wait NAME               wait for NAME to end, print its whole log and exit with its status. NAME need not
#                                  have started: a job queued behind another phase waits for that one first
#
# Why: on 2026-12-15 two OOMs on HPC (05:34Z and 05:58Z, another session's tsc) killed HPC's background jobs first,
# a phase's driver with them. A phase running on .3 survives that; if the job waiting for it dies, `wait` again.
# On .3 the scripts run their .3 commands locally (s3 in spike.sh, window.sh and probes/wake.sh).
set -euo pipefail
HERE=$(cd "$(dirname "$0")" && pwd)
R=/root/orbit-microvm-spike
s3() { ssh -p 1522 -o BatchMode=yes -o ConnectTimeout=15 -o ServerAliveInterval=30 root@10.66.0.3 "$@"; }
case ${1:?start or wait} in
start)
  name=${2:?NAME}; shift 2
  [ $# -gt 0 ] || { echo "no COMMAND" >&2; exit 2; }
  s3 "test ! -e $R/runs/$name.log" || { echo "$name has run before: on3.sh wait $name, or a new NAME" >&2; exit 1; }
  # One at a time: a running phase calls the other scripts by path, so replacing the directory would change them.
  running=$(s3 "for l in $R/runs/*.log; do [ -e \"\$l\" ] && [ ! -e \"\${l%.log}.rc\" ] && basename \"\$l\" .log; done; true")
  [ -z "$running" ] || { echo "still running on .3: $running" >&2; exit 1; }
  tar -C "$HERE" -cf - . | s3 "rm -rf $R/scripts && mkdir -p $R/scripts $R/runs && tar -C $R/scripts -xf -"
  s3 "cd $R/scripts && setsid -f bash -c '$* > $R/runs/$name.log 2>&1; echo \$? > $R/runs/$name.rc' < /dev/null > /dev/null 2>&1"
  echo "started $name on .3 at $(date -u +%T): $*"
  exec "$0" wait "$name" ;;
wait)
  name=${2:?NAME}
  until s3 "until [ -e $R/runs/$name.rc ]; do sleep 10; done"; do sleep 10; done   # ssh again if the connection drops
  s3 "cat $R/runs/$name.log; exit \$(cat $R/runs/$name.rc)" ;;
*)
  echo "unknown command $1" >&2; exit 2 ;;
esac
