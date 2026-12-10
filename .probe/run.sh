#!/bin/bash
# One variant of the real-app Scheduled probe: build the real OrbitApp executable, sign it in to the stub, click the
# sidebar's Scheduled row from outside, and record whether the app is still running 15 s later.
set -u
VARIANT=$1; OUT=$GITHUB_WORKSPACE/out/$VARIANT; mkdir -p "$OUT"
cd "$GITHUB_WORKSPACE"
if [ "$VARIANT" = tip-page ]; then cp .probe/ScheduledMacPage.tip.swift src/macos/OrbitApp/Sources/OrbitApp/Views/ScheduledMacPage.swift; fi
grep -c "ToolbarItem(placement: .primaryAction) { ScheduledChatButton() }" src/macos/OrbitApp/Sources/OrbitApp/Views/ScheduledMacPage.swift | sed 's/^/toolbar Chat items in ScheduledMacPage.swift: /' | tee "$OUT/variant.txt"
(cd src/macos/OrbitApp && swift build --product OrbitApp 2>&1 | tail -5) | tee "$OUT/build.txt"
BIN=src/macos/OrbitApp/.build/debug/OrbitApp; [ -x "$BIN" ] || { echo "no binary"; exit 1; }
python3 .probe/stub.py 8787 > "$OUT/stub-requests.txt" 2>&1 & STUB=$!
sleep 1
security add-generic-password -A -U -s com.orbit.client -a 127.0.0.1 -w stub-token 2>&1 | tee "$OUT/keychain.txt"
"$BIN" -orbit.instance http://127.0.0.1:8787 -orbit.wasSignedIn YES > "$OUT/app.log" 2>&1 & APPPID=$!
echo "app pid $APPPID"; sleep 20
kill -0 $APPPID 2>/dev/null && echo "alive before click" | tee "$OUT/result.txt" || echo "DIED before click" | tee "$OUT/result.txt"
swift .probe/click.swift $APPPID -1 0 "$OUT/1-before-click.png" 2>&1 | tee "$OUT/click.txt"
# The sidebar's Scheduled row (the window's own 1100x720 picture: x 80, y 142 from the top).
swift .probe/click.swift $APPPID 80 142 "$OUT/2-just-after-click.png" 2>&1 | tee -a "$OUT/click.txt"
sleep 15
if kill -0 $APPPID 2>/dev/null; then
  echo "ALIVE 15 s after clicking Scheduled" | tee -a "$OUT/result.txt"
  swift .probe/click.swift $APPPID -1 0 "$OUT/3-scheduled.png" 2>&1 | tee -a "$OUT/click.txt"
  kill $APPPID; wait $APPPID; echo "exit after kill: $?" >> "$OUT/result.txt"
else
  wait $APPPID; code=$?
  echo "DIED after clicking Scheduled: exit $code (133 = SIGTRAP, Trace/BPT trap: 5)" | tee -a "$OUT/result.txt"
fi
sleep 3
ls -la ~/Library/Logs/DiagnosticReports/ 2>/dev/null | grep -i orbit | tee "$OUT/crash-reports.txt"
cp ~/Library/Logs/DiagnosticReports/OrbitApp* "$OUT/" 2>/dev/null || true
kill $STUB 2>/dev/null; true
