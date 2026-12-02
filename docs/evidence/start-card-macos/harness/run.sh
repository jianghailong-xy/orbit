#!/usr/bin/env bash
# The macOS start-card shots from one seeded real apiserver, on a GitHub macOS runner (workflow.yml).
#
#   bash docs/evidence/start-card-macos/harness/run.sh            # from the repository root
#
# Builds the apiserver, starts it with the iPhone harness's stack and seed (stack.sh, seed.mjs), builds StartShot
# (build-shot.sh) and runs it once per sheet: `owner` (the project page's own Start… on a project nobody asked to
# start) and `requested` (the coordinator's request, opened from the project's sessions page).
set -uo pipefail
HERE="$(cd "$(dirname "$0")" && pwd)"
ROOT="$(cd "$HERE/../../../.." && pwd)"
STACK="$ROOT/docs/evidence/start-card-iphone/harness"
SHOTS="${SHOTS:-$HERE/shots}"
OUT="${OUT:-$HERE/out}"
API_PORT="${API_PORT:-3300}"
PG_PORT="${PG_PORT:-5544}"
rm -rf "$SHOTS" "$OUT"; mkdir -p "$SHOTS" "$OUT"
STATUS=0
step() { echo "==> $(date -u +%H:%M:%S) $*"; }

step "build the apiserver"
(cd "$ROOT" && npm ci --no-audit --no-fund > "$OUT/npm-ci.log" 2>&1 \
  && npm run build -w @orbit/shared > "$OUT/build-shared.log" 2>&1 \
  && npm run prisma:generate -w @orbit/apiserver > "$OUT/prisma.log" 2>&1 \
  && npm run build -w @orbit/apiserver > "$OUT/build-apiserver.log" 2>&1) \
  || { echo "build failed"; tail -40 "$OUT"/*.log; exit 1; }

step "build StartShot"
bash "$HERE/build-shot.sh" > "$OUT/startshot-build.log" 2>&1 || { echo "StartShot build failed"; tail -80 "$OUT/startshot-build.log"; exit 1; }

step "start postgres + apiserver, seed"
PG_MODE="${PG_MODE:-native}" PORT="$API_PORT" PG_PORT="$PG_PORT" OUT="$OUT" bash "$STACK/stack.sh" > "$OUT/stack.out" 2>&1 &
STACKPID=$!
trap 'kill $STACKPID 2>/dev/null; wait 2>/dev/null' EXIT
for i in $(seq 1 600); do
  [ -f "$OUT/.ready" ] && break
  kill -0 "$STACKPID" 2>/dev/null || { echo "stack died"; cat "$OUT/stack.out"; exit 1; }
  sleep 1
done
[ -f "$OUT/.ready" ] || { echo "stack never got ready"; cat "$OUT/stack.out"; exit 1; }
cat "$OUT/stack.out"
cp "$OUT/seed.json" "$SHOTS/seed.json"
seed() { python3 -c "import json,sys; d=json.load(open('$OUT/seed.json')); print(eval(sys.argv[1]))" "$1"; }

BIN=${PKG:-/tmp/startshot-pkg}/.build/debug/StartShot
for run in owner:1440x900 requested:1440x900 owner:900x800 requested:900x800; do
  mode=${run%%:*}; win=${run##*:}
  step "StartShot $mode $win"
  SHOT_SERVER="http://127.0.0.1:$API_PORT" SHOT_EMAIL="$(seed "d['owner']['email']")" \
  SHOT_PASSWORD="$(seed "d['owner']['password']")" SHOT_MODE=$mode SHOT_WINDOW=$win SHOT_OUT="$SHOTS" \
  SHOT_PROJECT="$(seed "d['own']['project']" )" SHOT_ASKED_PROJECT="$(seed "d['p7']['project']")" \
  SHOT_PAGE_SHEET=$([ $mode = owner ] && echo start) SHOT_SESSION_START=$([ $mode = requested ] && echo asked) \
    "$BIN" > "$SHOTS/startshot-$mode-$win.log" 2>&1 &
  PID=$!
  ( sleep 300; kill $PID 2>/dev/null ) &
  wait $PID; rc=$?
  echo "StartShot $mode $win exit $rc"; [ $rc = 0 ] || STATUS=1
  tail -30 "$SHOTS/startshot-$mode-$win.log"
done
cp "$OUT/apiserver.log" "$OUT/stack.out" "$SHOTS/" 2>/dev/null || true
cat "$SHOTS"/results-*.txt 2>/dev/null
ls -la "$SHOTS"
exit "$STATUS"
