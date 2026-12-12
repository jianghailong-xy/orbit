#!/bin/bash
# run.sh <before-tree> — build the server and both Shot apps, seed, then walk before and after. Output: /tmp/shot-out.
set -uo pipefail
H=$(cd "$(dirname "$0")" && pwd)
REPO=$(cd "$H/.." && pwd)
BEFORE=$1
OUT=/tmp/shot-out
rm -rf "$OUT" /tmp/docshot-run; mkdir -p "$OUT"
"$H/server.sh" build > "$OUT/server-build.log" 2>&1 || { echo "server build failed"; tail -60 "$OUT/server-build.log"; exit 1; }
for v in after before; do
  tree=$REPO; [ $v = before ] && tree=$BEFORE
  "$H/build-shot.sh" "$tree" $v > "$OUT/shot-build-$v.log" 2>&1 || { echo "Shot build ($v) failed"; tail -60 "$OUT/shot-build-$v.log"; exit 1; }
done
"$H/server.sh" start > "$OUT/server-start.log" 2>&1 || { echo "server start failed"; cat "$OUT/server-start.log"; exit 1; }
set -a; . /tmp/docshot-run/account; set +a
rc=0
for v in before after; do
  SHOT_SERVER=http://127.0.0.1:38080 SHOT_VARIANT=$v SHOT_OUT="$OUT" /tmp/shot-pkg-$v/.build/release/Shot > "$OUT/shot-$v.log" 2>&1
  r=$?; echo "Shot $v exit $r"; [ $r = 0 ] || rc=1
done
"$H/server.sh" down
cp /tmp/docshot-run/api.log "$OUT/" 2>/dev/null
cat "$OUT"/results-*.txt 2>/dev/null
ls -la "$OUT"
exit $rc
