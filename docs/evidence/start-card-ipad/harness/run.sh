#!/usr/bin/env bash
# The iPad start-card shots from one seeded real apiserver, on a macOS host (a GitHub macos
# runner: workflow.yml). Bash 3.2 (macOS's own) and no GNU coreutils.
#
#   bash docs/evidence/start-card-ipad/harness/run.sh            # from the repository root
#
# Steps: build the apiserver; start PostgreSQL + the apiserver and seed it (stack.sh, seed.mjs);
# generate the shots app (project.yml) and run StartCardIPadShotTests on an iPad Pro 13-inch
# simulator, which turns it to each orientation, drives the app and photographs it. Everything lands in $SHOTS with the logs beside it.
set -uo pipefail
HERE="$(cd "$(dirname "$0")" && pwd)"
ROOT="$(cd "$HERE/../../../.." && pwd)"
SHOTS="${SHOTS:-$HERE/shots}"
OUT="${OUT:-$HERE/out}"
API_PORT="${API_PORT:-3300}"
PG_PORT="${PG_PORT:-5544}"
rm -rf "$SHOTS" "$OUT"; mkdir -p "$SHOTS" "$OUT"
STATUS=0
step() { echo "==> $(date -u +%H:%M:%S) $*"; }

if [ "${SKIP_BUILD:-}" != 1 ]; then
  step "build the apiserver"
  (cd "$ROOT" && npm ci --no-audit --no-fund > "$OUT/npm-ci.log" 2>&1 \
    && npm run build -w @orbit/shared > "$OUT/build-shared.log" 2>&1 \
    && npm run prisma:generate -w @orbit/apiserver > "$OUT/prisma.log" 2>&1 \
    && npm run build -w @orbit/apiserver > "$OUT/build-apiserver.log" 2>&1) \
    || { echo "build failed"; tail -40 "$OUT"/*.log; exit 1; }
fi

step "start postgres + apiserver, seed"
PG_MODE="${PG_MODE:-native}" PORT="$API_PORT" PG_PORT="$PG_PORT" OUT="$OUT" bash "$HERE/stack.sh" > "$OUT/stack.out" 2>&1 &
STACK=$!
trap 'kill $STACK 2>/dev/null; wait 2>/dev/null' EXIT
for i in $(seq 1 600); do
  [ -f "$OUT/.ready" ] && break
  kill -0 "$STACK" 2>/dev/null || { echo "stack died"; cat "$OUT/stack.out"; exit 1; }
  sleep 1
done
[ -f "$OUT/.ready" ] || { echo "stack never got ready"; cat "$OUT/stack.out"; exit 1; }
cat "$OUT/stack.out"
cp "$OUT/seed.json" "$SHOTS/seed.json"
seed() { python3 -c "import json,sys; d=json.load(open('$OUT/seed.json')); print(eval(sys.argv[1]))" "$1"; }

step "the iPad simulator"
# The 13-inch iPad Pro: its window is 1032 x 1376 pt, so the review's sheet is 820 wide in portrait
# (regular) and 1320 wide in landscape (wide) — StartProject.reviewSheetSize.
IPAD_UDID=$(xcrun simctl list devices available -j | python3 -c '
import json,sys,re
d=json.load(sys.stdin)["devices"]; best=None
for rt,ds in d.items():
    m=re.search(r"iOS-(\d+)-(\d+)",rt); v=(int(m.group(1)),int(m.group(2))) if m else (0,0)
    for x in ds:
        if x["isAvailable"] and "iPad Pro" in x["name"] and "13" in x["name"]:
            if best is None or v>best[0]: best=(v,x["udid"],x["name"])
print(best[1] if best else "")')
[ -n "$IPAD_UDID" ] || { echo "no iPad Pro 13-inch simulator"; xcrun simctl list devices available; exit 1; }
xcrun simctl list devices available | grep "$IPAD_UDID" || true
xcrun simctl boot "$IPAD_UDID" 2>/dev/null || true
xcrun simctl bootstatus "$IPAD_UDID" -b > /dev/null 2>&1 || true
xcrun simctl status_bar "$IPAD_UDID" override --time "9:41" --batteryState charged --batteryLevel 100 2>/dev/null || true

step "build and drive the shots app"
(cd "$HERE" && xcodegen generate > "$OUT/xcodegen.log" 2>&1) || { cat "$OUT/xcodegen.log"; exit 1; }
cd "$HERE"
TEST_RUNNER_SHOTS_DIR="$SHOTS" \
TEST_RUNNER_SHOTS_SERVER="http://127.0.0.1:$API_PORT" \
TEST_RUNNER_SHOTS_EMAIL="$(seed "d['owner']['email']")" \
TEST_RUNNER_SHOTS_PASSWORD="$(seed "d['owner']['password']")" \
TEST_RUNNER_SHOTS_TOKEN="$(seed "d['owner']['token']")" \
TEST_RUNNER_SHOTS_WORKSPACE="$(seed "d['workspace']")" \
TEST_RUNNER_SHOTS_P7_SESSION="$(seed "d['p7']['session']")" \
TEST_RUNNER_SHOTS_P21_SESSION="$(seed "d['p21']['session']")" \
TEST_RUNNER_SHOTS_PW_SESSION="$(seed "d['pw']['session']")" \
  xcodebuild test -project StartShotsIPad.xcodeproj -scheme StartShots -destination "id=$IPAD_UDID" \
    -derivedDataPath "$HERE/.dd" -resultBundlePath "$OUT/shots.xcresult" \
    CODE_SIGNING_ALLOWED=YES CODE_SIGN_IDENTITY=- > "$OUT/xcodebuild.log" 2>&1 || STATUS=1
grep -E "error:|Test Case|Executed|\*\* TEST|\*\* BUILD" "$OUT/xcodebuild.log" | tail -80
mkdir -p "$SHOTS/attachments"
xcrun xcresulttool export attachments --path "$OUT/shots.xcresult" --output-path "$SHOTS/attachments" > /dev/null 2>&1 || true
# The pictures by the names the test gave them, wherever the runner could not write them itself.
python3 - "$SHOTS" <<'PY' || true
import json, os, shutil, sys
out = sys.argv[1]; base = os.path.join(out, "attachments")
for test in json.load(open(os.path.join(base, "manifest.json"))):
    for a in test["attachments"]:
        name = a["suggestedHumanReadableName"].split("_0_")[0]
        src = os.path.join(base, a["exportedFileName"])
        ext = ".png" if src.endswith(".png") else ".txt"
        dst = os.path.join(out, name if name.endswith(ext) else name + ext)
        if not os.path.exists(dst): shutil.copy(src, dst)
PY

# The simulator's framebuffer is portrait: turn the landscape pictures upright (sips turns clockwise).
for f in "$SHOTS"/L-*.png "$SHOTS"/T-01-*.png; do [ -f "$f" ] && sips -r 270 "$f" > /dev/null; done

# What the server holds for the requests once the walk is over: the open items a reader gets.
TOKEN="$(seed "d['owner']['token']")"
for key in p7 p21 pw; do
  curl -s -H "authorization: Bearer $TOKEN" "http://127.0.0.1:$API_PORT/api/projects/$(seed "d['$key']['project']")/open-items" \
    > "$SHOTS/open-items-$key.json" || true
done
cp "$OUT/apiserver.log" "$OUT/xcodebuild.log" "$OUT/stack.out" "$SHOTS/" 2>/dev/null || true
ls -la "$SHOTS"
exit "$STATUS"
