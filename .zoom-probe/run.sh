#!/usr/bin/env bash
# TEMPORARY evidence probe: build the Mac app's MainView with the View menu's text-size commands, land on S1 and step
# the text size with real key presses, saving the window at each size.
set -uo pipefail
cd "$(dirname "$0")"
OUT="${OUT:-$PWD/shots}"
rm -rf "$OUT"; mkdir -p "$OUT"
xcodegen generate >/dev/null || exit 1
python3 -u stub.py 8765 "$OUT/requests.log" > "$OUT/stub.out" 2>&1 &
STUB=$!
trap 'kill $STUB 2>/dev/null; pkill -x ZoomMacProbe 2>/dev/null' EXIT
sleep 2
if ! xcodebuild build -project ZoomProbe.xcodeproj -scheme ZoomMacProbe -destination platform=macOS \
    -derivedDataPath .dd CODE_SIGNING_ALLOWED=YES CODE_SIGN_IDENTITY=- > "$OUT/build.log" 2>&1; then
  echo "build failed"; grep -E "error:" "$OUT/build.log" | head -30; exit 1
fi
APP=$(find .dd -name 'ZoomMacProbe.app' -type d | head -1)
"$APP/Contents/MacOS/ZoomMacProbe" -orbit.instance http://127.0.0.1:8765 -ApplePersistenceIgnoreState YES \
  -probe.out "$OUT" -probe.width 1460 > "$OUT/app.log" 2>&1 &
app=$!
for _ in $(seq 1 180); do kill -0 $app 2>/dev/null || break; sleep 1; done
kill $app 2>/dev/null; wait $app 2>/dev/null
cat "$OUT/notes.txt" 2>/dev/null || { echo "no notes"; exit 1; }
grep "NOT SERVED" "$OUT/requests.log" | sort | uniq -c | sort -rn > "$OUT/not-served.txt" || true
