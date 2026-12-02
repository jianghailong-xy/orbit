#!/usr/bin/env bash
# TEMPORARY evidence probe (never merged). Copies the real share sheet sources (src/ios/OrbitShare/ShareView.swift and
# ShareModel.swift) beside a seeded snapshot, opens each page — the sheet (board panel A) and All sessions (panel D) —
# on the Mac and on an iPhone Simulator, and photographs it. The one change to the copies: the page the view starts
# on, `ProbePage.initial`, in place of none, so no tap is needed to reach panel D.
# Run from a copy of this directory at the repository root.
set -uo pipefail
cd "$(dirname "$0")"
OUT="$PWD/shots"; rm -rf "$OUT"; mkdir -p "$OUT"
STATUS=0
for dir in mac ios; do
  cp common/ProbeSeed.swift "$dir/"
  cp ../src/ios/OrbitShare/ShareModel.swift "$dir/"
  sed -e 's/@State private var macPage: SharePage?$/@State private var macPage: SharePage? = ProbePage.initial/' \
      -e 's/@State private var path: \[SharePage\] = \[\]$/@State private var path: [SharePage] = ProbePage.initial.map { [$0] } ?? []/' \
      ../src/ios/OrbitShare/ShareView.swift > "$dir/ShareView.swift"
  grep -c "ProbePage.initial" "$dir/ShareView.swift" | grep -qx 2 || { echo "page patch did not apply in $dir"; STATUS=1; }
done
diff <(sed 's/ = ProbePage.initial.*//' mac/ShareView.swift) <(sed 's/ = \[\]$//' ../src/ios/OrbitShare/ShareView.swift) \
  > "$OUT/shareview-copy.diff"; echo "==> the copy differs from the source only in:"; cat "$OUT/shareview-copy.diff"

echo "==> Mac"
swift build -c debug > "$OUT/build-mac.log" 2>&1 || { STATUS=1; tail -40 "$OUT/build-mac.log"; }
BIN=$(swift build -c debug --show-bin-path)/ShareShotMac
for page in sheet sessions; do
  "$BIN" -probe.page "$page" -probe.shot "$OUT/mac-$page.png" > "$OUT/mac-$page.log" 2>&1 &
  PID=$!
  for i in $(seq 1 60); do kill -0 $PID 2>/dev/null || break; sleep 1; done
  kill $PID 2>/dev/null; cat "$OUT/mac-$page.log"
done

if [ "${ONLY:-}" = mac ]; then ls -la "$OUT"; for f in mac-sheet mac-sessions; do [ -s "$OUT/$f.png" ] || { echo "missing $f.png"; STATUS=1; }; done; echo "exit=$STATUS" > "$OUT/status.txt"; exit "$STATUS"; fi
echo "==> iPhone"
xcodegen generate > /dev/null || STATUS=1
UDID=$(xcrun simctl list devices available -j | python3 -c '
import json,sys,re
d=json.load(sys.stdin)["devices"]; best=None
for rt,ds in d.items():
    m=re.search(r"iOS-(\d+)-(\d+)",rt); v=(int(m.group(1)),int(m.group(2))) if m else (0,0)
    for x in ds:
        if x["isAvailable"] and "iPhone" in x["name"]:
            k=(v,("Pro" in x["name"])*2-("Max" in x["name"]))
            if best is None or k>best[0]: best=(k,x["udid"],x["name"])
print(best[1] if best else "")')
echo "iPhone $UDID"
xcrun simctl boot "$UDID" 2>/dev/null || true
xcrun simctl bootstatus "$UDID" -b > /dev/null 2>&1 || true
xcrun simctl status_bar "$UDID" override --time "11:12" --batteryState charged --batteryLevel 100 2>/dev/null || true
xcodebuild build -project ShareShot.xcodeproj -scheme ShareShot -destination "id=$UDID" -derivedDataPath .dd \
  CODE_SIGNING_ALLOWED=YES CODE_SIGN_IDENTITY=- > "$OUT/build-ios.log" 2>&1 || { STATUS=1; grep -E "error:" "$OUT/build-ios.log" | head -40; }
APP=.dd/Build/Products/Debug-iphonesimulator/ShareShot.app
xcrun simctl install "$UDID" "$APP" || STATUS=1
for page in sheet sessions; do
  xcrun simctl terminate "$UDID" io.orbitd.shareshot 2>/dev/null
  xcrun simctl launch "$UDID" io.orbitd.shareshot -probe.page "$page" > /dev/null || STATUS=1
  sleep 10
  xcrun simctl io "$UDID" screenshot "$OUT/iphone-$page.png" || STATUS=1
done
ls -la "$OUT"
for f in mac-sheet mac-sessions iphone-sheet iphone-sessions; do [ -s "$OUT/$f.png" ] || { echo "missing $f.png"; STATUS=1; }; done
echo "exit=$STATUS" > "$OUT/status.txt"
exit "$STATUS"
