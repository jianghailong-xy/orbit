#!/bin/bash
# One variant of the real-app Scheduled probe: build the REAL Mac app (its own OrbitApp.swift, through XcodeGen like
# the parity harness), sign it in to a stub, click the sidebar's Scheduled row from outside, and record whether the
# app is still running 15 s later, what its window shows, and whether its accessibility tree has the Scheduled page.
set -u
VARIANT=$1; OUT=$GITHUB_WORKSPACE/out/$VARIANT; mkdir -p "$OUT"
cd "$GITHUB_WORKSPACE"
V=src/macos/OrbitApp/Sources/OrbitApp/Views
if [ "$VARIANT" = tip-page ]; then cp .probe/ScheduledMacPage.tip.swift $V/ScheduledMacPage.swift; fi
echo "toolbar Chat items in ScheduledMacPage.swift: $(grep -c 'ToolbarItem(placement: .primaryAction) { ScheduledChatButton() }' $V/ScheduledMacPage.swift)" | tee "$OUT/variant.txt"
R=docs/mocks/macos-web-alignment/harness/mac-real
(cd $R && xcodegen generate && xcodebuild build -project RealOrbit.xcodeproj -scheme RealOrbit -destination 'platform=macOS' \
   -derivedDataPath .dd CODE_SIGNING_ALLOWED=YES CODE_SIGN_IDENTITY=- > "$OUT/build.log" 2>&1); echo "build exit $?" | tee "$OUT/build.txt"
grep -E "error:" "$OUT/build.log" | head -20 >> "$OUT/build.txt"
APP=$R/.dd/Build/Products/Debug/RealOrbit.app/Contents/MacOS/RealOrbit
[ -x "$APP" ] || { echo "no app"; exit 1; }
python3 .probe/stub.py 8787 > "$OUT/stub-requests.txt" 2>&1 & STUB=$!
sleep 1
security add-generic-password -A -U -s com.orbit.client -a 127.0.0.1 -w stub-token; echo "keychain add exit $?" | tee "$OUT/keychain.txt"
"$APP" -orbit.instance http://127.0.0.1:8787 -orbit.wasSignedIn YES -ApplePersistenceIgnoreState YES > "$OUT/app.log" 2>&1 & APPPID=$!
echo "app pid $APPPID"; sleep 25
IDS="scheduled-mac-page scheduled-chat-button scheduled-filter"
if kill -0 $APPPID 2>/dev/null; then echo "alive before click" | tee "$OUT/result.txt"; else echo "DIED before click" | tee "$OUT/result.txt"; fi
swift .probe/click.swift $APPPID -1 0 $IDS 2>&1 | tee "$OUT/click.txt"
WID=$(sed -n 's/^WINDOW_ID //p' "$OUT/click.txt" | head -1)
[ -n "$WID" ] && screencapture -x -o -l "$WID" "$OUT/1-before-click.png"; screencapture -x "$OUT/1-screen.png"
echo "requests before click: $(wc -l < "$OUT/stub-requests.txt")" | tee -a "$OUT/result.txt"
# The sidebar's Scheduled row: x 80, y 142 from the window's top (the 1100x720 window's own picture).
# Up to three clicks, a few seconds apart: the first may only make the window key. Stop once the app is gone.
for i in 1 2 3; do
  kill -0 $APPPID 2>/dev/null || break
  swift .probe/click.swift $APPPID 80 142 $IDS 2>&1 | tee -a "$OUT/click.txt"
  sleep 4
  kill -0 $APPPID 2>/dev/null && [ -n "$WID" ] && screencapture -x -o -l "$WID" "$OUT/click-$i.png"
done
sleep 15
if kill -0 $APPPID 2>/dev/null; then
  echo "ALIVE 15 s after clicking Scheduled" | tee -a "$OUT/result.txt"
  swift .probe/click.swift $APPPID -1 0 $IDS 2>&1 | tee -a "$OUT/click.txt"
  [ -n "$WID" ] && screencapture -x -o -l "$WID" "$OUT/2-after-click.png"; screencapture -x "$OUT/2-screen.png"
  kill $APPPID; wait $APPPID; echo "exit after kill: $?" >> "$OUT/result.txt"
else
  wait $APPPID; code=$?
  echo "DIED after clicking Scheduled: exit $code (133 = SIGTRAP, Trace/BPT trap: 5)" | tee -a "$OUT/result.txt"
  screencapture -x "$OUT/2-screen.png"
fi
echo "requests total: $(wc -l < "$OUT/stub-requests.txt")" | tee -a "$OUT/result.txt"
sleep 5
ls -la ~/Library/Logs/DiagnosticReports/ 2>/dev/null | grep -i -E "realorbit|orbit" | tee "$OUT/crash-reports.txt"
cp ~/Library/Logs/DiagnosticReports/RealOrbit* "$OUT/" 2>/dev/null || true
kill $STUB 2>/dev/null; true
