#!/usr/bin/env bash
# TEMPORARY evidence probe (never merged): the session-list task badge as a progress ring, photographed
# on a booted iPhone simulator by launching the probe app at stub.py (which serves the list rows) and
# taking the screen in light and dark, plus a few frames of the running ring so the flow reads. Nothing
# is pressed: the probe app lands on the list itself.
set -uo pipefail
cd "$(dirname "$0")"
OUT="${OUT:-$PWD/shots}"
export DEVELOPER_DIR=/Applications/Xcode.app/Contents/Developer
APP=".dd-ios/Build/Products/Debug-iphonesimulator/RunStartProbe.app"
BUNDLE=io.orbitd.crossingsprobe
PORT=8767

rm -rf "$OUT"
mkdir -p "$OUT"

# The probe project is generated once; xcodegen is the same one run.sh uses.
if [ ! -d "RunStartProbe.xcodeproj" ]; then
  xcodegen generate >/dev/null || { echo "xcodegen failed"; exit 1; }
fi

UDID=$(xcrun simctl list devices available -j | python3 -c '
import json,sys
d=json.load(sys.stdin)["devices"]; best=None
for rt,ds in d.items():
    m=__import__("re").search(r"iOS-(\d+)-(\d+)", rt); v=(int(m.group(1)),int(m.group(2))) if m else (0,0)
    for x in ds:
        if x["isAvailable"] and "iPhone" in x["name"]:
            k=(v, ("Pro" in x["name"])*2 - ("Max" in x["name"]))
            if best is None or k>best[0]: best=(k,x["udid"],x["name"])
print(best[1] if best else "")')
[ -n "$UDID" ] || { echo "no iPhone simulator"; exit 1; }
echo "==> simulator $UDID"
xcrun simctl boot "$UDID" 2>/dev/null || true
xcrun simctl bootstatus "$UDID" -b >/dev/null 2>&1 || true

if [ ! -d "$APP" ]; then
  xcodebuild build -project RunStartProbe.xcodeproj -scheme RunStartProbe \
    -destination "id=$UDID" -derivedDataPath .dd-ios CODE_SIGNING_ALLOWED=YES CODE_SIGN_IDENTITY=- \
    > build-ios-app.log 2>&1 || { echo "build failed:"; tail -40 build-ios-app.log; exit 1; }
fi

python3 -u stub.py "$PORT" "$OUT/requests.log" > "$OUT/stub.out" 2>&1 &
STUB=$!
trap 'kill $STUB 2>/dev/null' EXIT
for i in $(seq 1 30); do curl -fs -o /dev/null "http://127.0.0.1:$PORT/api/sessions" && break; sleep 1; done

xcrun simctl terminate "$UDID" "$BUNDLE" 2>/dev/null || true
xcrun simctl uninstall "$UDID" "$BUNDLE" 2>/dev/null || true
xcrun simctl install "$UDID" "$APP"

launch() { # launch fresh on the list, then wait for it to settle
  xcrun simctl terminate "$UDID" "$BUNDLE" 2>/dev/null || true
  xcrun simctl launch "$UDID" "$BUNDLE" -orbit.instance "http://127.0.0.1:$PORT" -probe.fresh \
    -probe.list -ApplePersistenceIgnoreState YES > /dev/null
  sleep 14
}

shoot() { # $1 = appearance, $2 = out name
  xcrun simctl ui "$UDID" appearance "$1"
  launch
  xcrun simctl io "$UDID" screenshot "$OUT/$2.png"
  echo "wrote $OUT/$2.png ($(stat -f%z "$OUT/$2.png" 2>/dev/null) bytes)"
}

# The flow runs once every 2.4 s; four screenshots ~0.7 s apart put it at four different places.
shootMotion() { # $1 = appearance, $2 = out name prefix
  xcrun simctl ui "$UDID" appearance "$1"
  launch
  for i in 1 2 3 4; do
    xcrun simctl io "$UDID" screenshot "$OUT/$2-$i.png"
    sleep 0.7
  done
  echo "wrote $OUT/$2-1..4.png"
}

shoot light iphone-light
shoot dark iphone-dark
shootMotion light iphone-motion-light
shootMotion dark iphone-motion-dark
ls -la "$OUT"
