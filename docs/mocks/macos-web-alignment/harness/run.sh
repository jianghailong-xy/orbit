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
PAGES="${PAGES:-projects,project,tasks,wiki,drive,scheduled,settings,settings-storage-trash}"        # probe: the press probe's pages
SIZES="${SIZES:-1100x720,1600x1000,1800x1000}"
# The Following card pages (pages.mjs FOLLOWING_CARD_PAGES) are shot after their own seed, the Following state
# pages (FOLLOWING_STATE_PAGES) after theirs, and the task panel pages (TASK_PANEL_PAGES) last of all: with no
# PAGES all of them, otherwise the ones PAGES names. BOARD is what is left of PAGES for the first pass (empty =
# every board page).
late_pages() { node --input-type=module -e "import * as P from '$HERE/pages.mjs'; const named = process.argv[1].split(',').filter(Boolean); console.log(P[process.argv[2]].map((p) => p.key).filter((k) => !named.length || named.includes(k)).join(','))" "$PAGES" "$1"; }
CARDS=$(late_pages FOLLOWING_CARD_PAGES)
STATES=$(late_pages FOLLOWING_STATE_PAGES)
# Settings → Storage, its Trash and the nearly full Drive (STORAGE_PAGES), after theirs.
STORAGE=$(late_pages STORAGE_PAGES)
TASKPANEL=$(late_pages TASK_PANEL_PAGES)
BOARD=$(node --input-type=module -e "import { FOLLOWING_CARD_PAGES, FOLLOWING_STATE_PAGES, STORAGE_PAGES, TASK_PANEL_PAGES } from '$HERE/pages.mjs'; const late = [...FOLLOWING_CARD_PAGES, ...FOLLOWING_STATE_PAGES, ...STORAGE_PAGES, ...TASK_PANEL_PAGES].map((p) => p.key); console.log(process.argv[1].split(',').filter((k) => k && !late.includes(k)).join(','))" "$PAGES")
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

APP="$HERE/mac/.dd/Build/Products/Debug/BoardShots.app/Contents/MacOS/BoardShots"
MAC_ARGS=(-board.server "http://127.0.0.1:$API_PORT" -board.seed "$OUT/seed.json" -board.out "$SHOTS"
          -board.sizes "$SIZES" -board.press on -ApplePersistenceIgnoreState YES -AppleLanguages "(en)" -AppleLocale en_US)
# Settings' own pages: key → the Mac sidebar row the harness presses (pages.mjs SETTINGS_PAGES).
node --input-type=module -e "import { SETTINGS_PAGES, STORAGE_PAGES } from '$HERE/pages.mjs'; console.log(JSON.stringify(Object.fromEntries([...SETTINGS_PAGES, ...STORAGE_PAGES].filter((p) => p.mac).map((p) => [p.key, p.mac]))))" > "$OUT/settings-pages.json" \
  && MAC_ARGS+=(-board.settingsPages "$OUT/settings-pages.json")
# The Following pages: key → the tab the harness presses, what it presses in the cards, and whether it is dark.
node --input-type=module -e "import { FOLLOWING_CARD_PAGES, FOLLOWING_STATE_PAGES } from '$HERE/pages.mjs'; console.log(JSON.stringify(Object.fromEntries([...FOLLOWING_CARD_PAGES, ...FOLLOWING_STATE_PAGES].map((p) => [p.key, { tab: p.tab, press: p.press ?? '', dark: p.dark === true }]))))" > "$OUT/following-pages.json" \
  && MAC_ARGS+=(-board.followingPages "$OUT/following-pages.json")
# Every page's sizes: key → the size keys it is shot at (pages.mjs `sizes`, else the board's two).
node --input-type=module -e "import * as P from '$HERE/pages.mjs'; const all = [...P.PAGES, ...P.SETTINGS_PAGES, ...P.FOLLOWING_CARD_PAGES, ...P.FOLLOWING_STATE_PAGES, ...P.TASK_PANEL_PAGES]; console.log(JSON.stringify(Object.fromEntries(all.map((p) => [p.key, p.sizes ?? P.DEFAULT_SIZE_KEYS]))))" > "$OUT/page-sizes.json" \
  && MAC_ARGS+=(-board.pageSizes "$OUT/page-sizes.json")

# One launch of the Mac app: mac_shots <log> <a picture it must leave> [more arguments…].
VIA_OPEN=""
mac_shots() {
  local log="$1" proof="$2"; shift 2
  if [ -z "$VIA_OPEN" ]; then
    perl -e 'alarm shift; exec @ARGV' "${MAC_TIMEOUT:-2400}" "$APP" "${MAC_ARGS[@]}" "$@" > "$log" 2>&1 || { echo "mac app exit $?"; STATUS=1; }
    tail -40 "$log"
  fi
  # A SwiftUI WindowGroup started as a bare executable can come up with no window on a CI Mac (wiki
  # pitfall "SwiftUI WindowGroup fails for bare binaries on CI Mac"): if no picture came back, start
  # the bundle through Launch Services instead.
  if ! ls "$SHOTS"/$proof > /dev/null 2>&1; then
    step "no Mac shots from the executable; through open(1)"
    VIA_OPEN=1
    STATUS=0
    open -W -n --stdout "$log.open" --stderr "$log.open" \
      "$HERE/mac/.dd/Build/Products/Debug/BoardShots.app" --args "${MAC_ARGS[@]}" "$@" &
    OPEN=$!
    ( sleep "${MAC_TIMEOUT:-2400}"; kill $OPEN 2>/dev/null; pkill -f BoardShots.app ) &
    wait $OPEN || STATUS=1
    tail -40 "$log.open"
    cp "$log.open" "$log"
  fi
}
web_shots() {
  # The web at the Mac window's pixel scale, so a point on one side is a point on the other.
  SCALE=$(grep -oE "scale [0-9.]+" "$SHOTS/mac-app.log" "$SHOTS/mac-app-cards.log" "$SHOTS/mac-app-states.log" "$SHOTS/mac-app-storage.log" "$SHOTS/mac-app-task-panel.log" 2>/dev/null | head -1 | awk '{print $NF}')
  step "web shots (device scale ${SCALE:-1}): ${1:-every board page}"
  WEB="http://127.0.0.1:$WEB_PORT" SEED="$OUT/seed.json" SHOTS="$SHOTS" SIZES="$SIZES" DSF="${SCALE:-1}" \
    node "$HERE/web-shots.mjs" $(echo "$1" | tr ',' ' ') >> "$SHOTS/web-shots.log" 2>&1 || { echo "web shots failed"; STATUS=1; }
  tail -30 "$SHOTS/web-shots.log"
}

if [ -z "$PAGES" ] || [ -n "$BOARD" ]; then
  step "Mac shots"
  if [ -n "$BOARD" ]; then mac_shots "$SHOTS/mac-app.log" "*-mac.png" -board.pages "$BOARD"; else mac_shots "$SHOTS/mac-app.log" "*-mac.png"; fi
  web_shots "$BOARD"
fi

# The Following cards (task 3589zuCVAUraeO1Kouzm8): their watches are seeded only now, so every picture above is of
# the board's own dataset.
# The state pages are pictures of the cards' dataset and their own, so the cards' seed runs for them too.
DB_URL="postgresql://orbit:orbit@127.0.0.1:$PG_PORT/orbit?schema=public"
if [ -n "$CARDS$STATES" ]; then
  step "seed the Following cards"
  DATABASE_URL="$DB_URL" API="http://127.0.0.1:$API_PORT" OUT="$OUT" \
    node "$HERE/seed-following-cards.mjs" > "$OUT/seed-following-cards.log" 2>&1 || { echo "the Following cards seed failed"; STATUS=1; }
  tail -12 "$OUT/seed-following-cards.log"
fi
if [ -n "$CARDS" ]; then
  step "Mac shots: the Following cards"
  mac_shots "$SHOTS/mac-app-cards.log" "${CARDS%%,*}-*-mac.png" -board.pages "$CARDS" -board.keys off
  web_shots "$CARDS"
fi

# The Following states (task 358Gy5QkQbp8vRKbtyqSK): seeded only now, so every picture above stays as it was.
if [ -n "$STATES" ]; then
  step "seed the Following states"
  DATABASE_URL="$DB_URL" API="http://127.0.0.1:$API_PORT" OUT="$OUT" \
    node "$HERE/seed-following-states.mjs" > "$OUT/seed-following-states.log" 2>&1 || { echo "the Following states seed failed"; STATUS=1; }
  tail -12 "$OUT/seed-following-states.log"
  step "Mac shots: the Following states"
  mac_shots "$SHOTS/mac-app-states.log" "${STATES%%,*}-*-mac.png" -board.pages "$STATES" -board.keys off
  web_shots "$STATES"
fi

# Settings → Storage, Trash and the nearly full Drive (task 358hsWIsWo3Rz4qc4yEs2): Trash and the quota are seeded only
# now, so every picture above stays as it was.
if [ -n "$STORAGE" ]; then
  step "seed Trash and the Drive's quota"
  DATABASE_URL="$DB_URL" API="http://127.0.0.1:$API_PORT" OUT="$OUT" \
    node "$HERE/seed-storage.mjs" > "$OUT/seed-storage.log" 2>&1 || { echo "the storage seed failed"; STATUS=1; }
  tail -12 "$OUT/seed-storage.log"
  step "Mac shots: Storage, Trash and the nearly full Drive"
  mac_shots "$SHOTS/mac-app-storage.log" "${STORAGE%%,*}-*-mac.png" -board.pages "$STORAGE" -board.keys off
  web_shots "$STORAGE"
fi

# The task panel pages (task 358ZIbjt7KJ6egGjeboqt): a running task with two runs and a failed task with one, seeded
# only now, so every picture above stays of the board's dataset and the Following seeds alone.
if [ -n "$TASKPANEL" ]; then
  step "seed the task panel states"
  DATABASE_URL="$DB_URL" API="http://127.0.0.1:$API_PORT" OUT="$OUT" \
    node "$HERE/seed-task-panel.mjs" > "$OUT/seed-task-panel.log" 2>&1 || { echo "the task panel seed failed"; STATUS=1; }
  tail -12 "$OUT/seed-task-panel.log"
  step "Mac shots: the task panel pages"
  mac_shots "$SHOTS/mac-app-task-panel.log" "${TASKPANEL%%,*}-*-mac.png" -board.pages "$TASKPANEL" -board.keys off
  web_shots "$TASKPANEL"
fi

cp "$OUT/apiserver.log" "$SHOTS/apiserver.log" 2>/dev/null || true
ls -la "$SHOTS"
exit "$STATUS"
