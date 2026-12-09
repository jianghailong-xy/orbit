#!/bin/bash
# Runner side of the staleness walk. Run in the mounted worktree's root on the runner (not in the sandbox).
# Waits for the sandbox to write N into walk-stale/req (a mount write returns only once the runner applied it),
# then at once: creates walk-stale/list/n<N>, sets walk-stale/size to N bytes, rewrites walk-stale/read as %08d N.
set -u
D=walk-stale; mkdir -p $D/list; : > $D/req; : > $D/size; printf '%08d' 0 > $D/read
echo "runner ready $(date -u +%T.%N)"
last=""
while :; do
  v=$(cat $D/req 2>/dev/null)
  if [ -n "$v" ] && [ "$v" != "$last" ]; then
    [ "$v" = END ] && break
    : > $D/list/n$v; head -c "$v" /dev/zero > $D/size.tmp && mv $D/size.tmp $D/size; printf '%08d' "$v" > $D/read
    echo "$(date -u +%T.%N) applied $v"; last=$v
  fi
  sleep 0.005
done
echo "runner done $(date -u +%T.%N)"
