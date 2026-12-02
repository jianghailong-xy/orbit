#!/usr/bin/env bash
# Every board shot, web and Mac, from one seeded real apiserver, on a macOS host (a GitHub
# macos-15 runner: board.workflow.yml). Both clients are shot in the same run, so the data, the
# clock and the fonts are the same on both sides.
#
#   bash docs/mocks/macos-web-alignment/harness/run.sh            # from the repository root
#
# Bash 3.2 (macOS's own) and no GNU coreutils: the runner image has neither guaranteed.
#
# Steps: build the apiserver, the web and the Mac harness app; start PostgreSQL + the apiserver and
# seed it (stack.sh, seed.mjs); serve the built web (web-serve.mjs); shoot the Mac app at each size
# (mac/BoardShotsApp.swift); shoot the web at the same sizes and the Mac window's pixel scale
# (web-shots.mjs). Everything lands in $SHOTS (default harness/shots) with the logs beside it.
set -uo pipefail
HERE="$(cd "$(dirname "$0")" && pwd)"
ROOT="$(cd "$HERE/../../../.." && pwd)"
SHOTS="${SHOTS:-$HERE/shots}"
OUT="${OUT:-$HERE/out}"
API_PORT="${API_PORT:-3300}"
PG_PORT="${PG_PORT:-5544}"
WEB_PORT="${WEB_PORT:-5180}"
PAGES="${PAGES:-}"        # comma list of page keys; empty = all (pages.mjs)
SIZES="${SIZES:-1100x720,1600x1000}"
rm -rf "$SHOTS" "$OUT"; mkdir -p "$SHOTS" "$OUT"
STATUS=0
step() { echo "==> $(date -u +%H:%M:%S) $*"; }

if [ "${SKIP_BUILD:-}" != 1 ]; then
  step "build apiserver and web"
  (cd "$ROOT" && npm ci --no-audit --no-fund > "$OUT/npm-ci.log" 2>&1 \
    && npm run build -w @orbit/shared > "$OUT/build-shared.log" 2>&1 \
    && npm run prisma:generate -w @orbit/apiserver > "$OUT/prisma.log" 2>&1 \
    && npm run build -w @orbit/apiserver > "$OUT/build-apiserver.log" 2>&1 \
    && (cd src/web && npx vite build > "$OUT/build-web.log" 2>&1)) \
    || { echo "build failed"; tail -40 "$OUT"/*.log; exit 1; }
  step "build the Mac harness app"
  (cd "$HERE/mac" && xcodegen generate > "$OUT/xcodegen.log" 2>&1 \
    && xcodebuild build -project BoardShots.xcodeproj -scheme BoardShots -destination 'platform=macOS' \
       -derivedDataPath "$HERE/mac/.dd" CODE_SIGNING_ALLOWED=YES CODE_SIGN_IDENTITY=- > "$OUT/build-mac.log" 2>&1) \
    || { echo "mac build failed"; grep -E "error:" "$OUT/build-mac.log" | head -40; tail -20 "$OUT/build-mac.log"; exit 1; }
fi

step "start postgres + apiserver, seed"
PG_MODE="${PG_MODE:-native}" PORT="$API_PORT" PG_PORT="$PG_PORT" OUT="$OUT" bash "$HERE/stack.sh" > "$OUT/stack.out" 2>&1 &
STACK=$!
WEBSRV=""
restore_clock() {
  [ -n "${SEED_CLOCK:-}" ] || return 0
  sudo systemsetup -setusingnetworktime on > /dev/null 2>&1 || true
  sudo sntp -sS time.apple.com > /dev/null 2>&1 || true
  echo "==> clock back to $(date -u +%Y-%m-%dT%H:%M:%SZ)"
}
trap 'kill $STACK $WEBSRV 2>/dev/null; wait 2>/dev/null; restore_clock' EXIT
for i in $(seq 1 600); do
  [ -f "$OUT/.ready" ] && break
  kill -0 "$STACK" 2>/dev/null || { echo "stack died"; cat "$OUT/stack.out"; exit 1; }
  sleep 1
done
[ -f "$OUT/.ready" ] || { echo "stack never got ready"; cat "$OUT/stack.out"; exit 1; }
cat "$OUT/stack.out"
cp "$OUT/seed.json" "$SHOTS/seed.json"

API="http://127.0.0.1:$API_PORT" WEB_PORT="$WEB_PORT" node "$HERE/web-serve.mjs" > "$OUT/web-serve.log" 2>&1 &
WEBSRV=$!

step "Mac shots"
APP="$HERE/mac/.dd/Build/Products/Debug/BoardShots.app/Contents/MacOS/BoardShots"
MAC_ARGS=(-board.server "http://127.0.0.1:$API_PORT" -board.seed "$OUT/seed.json" -board.out "$SHOTS"
          -board.sizes "$SIZES" -ApplePersistenceIgnoreState YES -AppleLanguages "(en)" -AppleLocale en_US)
[ -n "$PAGES" ] && MAC_ARGS+=(-board.pages "$PAGES")
# Settings' own pages: key → the Mac sidebar row the harness presses (pages.mjs SETTINGS_PAGES).
node --input-type=module -e "import { SETTINGS_PAGES } from '$HERE/pages.mjs'; console.log(JSON.stringify(Object.fromEntries(SETTINGS_PAGES.map((p) => [p.key, p.mac]))))" > "$OUT/settings-pages.json" \
  && MAC_ARGS+=(-board.settingsPages "$OUT/settings-pages.json")
perl -e 'alarm shift; exec @ARGV' "${MAC_TIMEOUT:-900}" "$APP" "${MAC_ARGS[@]}" > "$SHOTS/mac-app.log" 2>&1 || { echo "mac app exit $?"; STATUS=1; }
tail -40 "$SHOTS/mac-app.log"
# A SwiftUI WindowGroup started as a bare executable can come up with no window on a CI Mac (wiki
# pitfall "SwiftUI WindowGroup fails for bare binaries on CI Mac"): if no picture came back, start
# the bundle through Launch Services instead.
if ! ls "$SHOTS"/*-mac.png > /dev/null 2>&1; then
  step "no Mac shots from the executable; again through open(1)"
  STATUS=0
  open -W -n --stdout "$SHOTS/mac-app-open.log" --stderr "$SHOTS/mac-app-open.log" \
    "$HERE/mac/.dd/Build/Products/Debug/BoardShots.app" --args "${MAC_ARGS[@]}" &
  OPEN=$!
  ( sleep "${MAC_TIMEOUT:-900}"; kill $OPEN 2>/dev/null; pkill -f BoardShots.app ) &
  wait $OPEN || STATUS=1
  tail -40 "$SHOTS/mac-app-open.log"
  cp "$SHOTS/mac-app-open.log" "$SHOTS/mac-app.log"
fi

# The web at the Mac window's pixel scale, so a point on one side is a point on the other.
SCALE=$(grep -oE "scale [0-9.]+" "$SHOTS/mac-app.log" | head -1 | awk '{print $2}')
step "web shots (device scale ${SCALE:-1})"
WEB="http://127.0.0.1:$WEB_PORT" SEED="$OUT/seed.json" SHOTS="$SHOTS" SIZES="$SIZES" DSF="${SCALE:-1}" \
  node "$HERE/web-shots.mjs" $(echo "$PAGES" | tr ',' ' ') > "$SHOTS/web-shots.log" 2>&1 || { echo "web shots failed"; STATUS=1; }
tail -30 "$SHOTS/web-shots.log"

cp "$OUT/apiserver.log" "$SHOTS/apiserver.log" 2>/dev/null || true
ls -la "$SHOTS"
exit "$STATUS"
