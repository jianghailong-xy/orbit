#!/usr/bin/env bash
# TEMPORARY evidence probe (never merged). Serve stub.py, build the iPhone probe app from the tree's own shell and
# shared sources, and let BackgroundHangTests drive it. A watcher follows the stub's marks.log: at each `host` mark
# from the test it samples the probe app's process with sample(1) (and at `flip` switches the simulator's
# appearance twice). Adapted from docs/evidence/held-cancel-native/probe-harness/run.sh.
set -uo pipefail
cd "$(dirname "$0")"
OUT="${OUT:-$PWD/shots}"
rm -rf "$OUT" results
mkdir -p "$OUT/ios" results
xcodegen generate >/dev/null || exit 1

STUB_PID=""
python3 -u stub.py 8765 "$OUT/ios/requests.log" > "$OUT/ios/stub.out" 2>&1 &
STUB_PID=$!
for i in $(seq 1 30); do
  curl -fs -o /dev/null http://127.0.0.1:8765/api/agents && break
  sleep 1
done
curl -fs -o /dev/null http://127.0.0.1:8765/api/agents || { echo "stub never answered"; cat "$OUT/ios/stub.out"; exit 1; }

IPHONE_UDID=$(xcrun simctl list devices available -j | python3 -c '
import json,sys,re
d=json.load(sys.stdin)["devices"]; best=None
for rt,ds in d.items():
    m=re.search(r"iOS-(\d+)-(\d+)",rt); v=(int(m.group(1)),int(m.group(2))) if m else (0,0)
    for x in ds:
        if x["isAvailable"] and "iPhone" in x["name"]:
            k=(v,("Pro" in x["name"])*2-("Max" in x["name"]))
            if best is None or k>best[0]: best=(k,x["udid"],x["name"])
print(best[1] if best else "")')
echo "==> iPhone $IPHONE_UDID: $(xcrun simctl list devices | grep "$IPHONE_UDID" | sed -E 's/^ +//')"
xcrun simctl boot "$IPHONE_UDID" 2>/dev/null || true
xcrun simctl bootstatus "$IPHONE_UDID" -b >/dev/null 2>&1 || true
xcrun simctl ui "$IPHONE_UDID" appearance light 2>/dev/null || true
for domain in com.apple.Preferences com.apple.keyboard.preferences; do
  xcrun simctl spawn "$IPHONE_UDID" defaults write "$domain" DidShowContinuousPathIntroduction -bool true 2>/dev/null || true
done

probe_pid() { pgrep -n -x BhProbe; }
take_sample() {  # $1 name, $2 seconds
  local pid; pid=$(probe_pid)
  if [ -z "$pid" ]; then echo "$(date +%s) no BhProbe process for $1" >> "$OUT/ios/watcher.log"; return; fi
  echo "$(date +%s) sample $1 pid $pid for $2 s" >> "$OUT/ios/watcher.log"
  sudo sample "$pid" "$2" 1 -mayDie -file "$OUT/ios/sample-$1.txt" >> "$OUT/ios/watcher.log" 2>&1 || true
}
watch_marks() {
  touch "$OUT/ios/marks.log"
  tail -n0 -F "$OUT/ios/marks.log" 2>/dev/null | while read -r _ kind _ what; do
    [ "$kind" = host ] || continue
    case "$what" in
      fg-sample) take_sample foreground 15 & ;;
      home) take_sample home 20 & ;;
      flip)
        take_sample flip 28 &
        sleep 3; xcrun simctl ui "$IPHONE_UDID" appearance dark; echo "$(date +%s) dark" >> "$OUT/ios/watcher.log"
        sleep 10; xcrun simctl ui "$IPHONE_UDID" appearance light; echo "$(date +%s) light" >> "$OUT/ios/watcher.log" ;;
      back) take_sample back 9 & ;;
    esac
  done
}
watch_marks &
WATCH_PID=$!

STATUS=0
SHOTS_DIR="$OUT/ios" TEST_RUNNER_SHOTS_DIR="$OUT/ios" xcodebuild test -project BhProbe.xcodeproj -scheme BhProbe \
  -destination "id=$IPHONE_UDID" -derivedDataPath .dd-ios -resultBundlePath results/ios.xcresult \
  CODE_SIGNING_ALLOWED=YES CODE_SIGN_IDENTITY=- > build-ios.log 2>&1 || STATUS=1
grep -E "Test Case|Executed|error:|\*\* TEST" build-ios.log | tail -80 || true
cp build-ios.log "$OUT/ios/xcodebuild-ios.log"
mkdir -p "$OUT/ios/attachments"
xcrun xcresulttool export attachments --path results/ios.xcresult --output-path "$OUT/ios/attachments" > /dev/null 2>&1 || true
sleep 5
kill "$WATCH_PID" 2>/dev/null; pkill -f "tail -n0 -F $OUT/ios/marks.log" 2>/dev/null
kill "$STUB_PID" 2>/dev/null || true

# Stalls by phase: every app stall between two host marks, longest first.
python3 - "$OUT/ios/marks.log" > "$OUT/ios/stalls.txt" <<'PY' || true
import sys
phase, rows = "launch", []
for line in open(sys.argv[1]):
    parts = line.split(None, 3)
    if len(parts) < 4: continue
    t, kind, _, what = parts[0], parts[1], parts[2], parts[3].strip()
    if kind == "host": phase = what
    elif kind == "stall": rows.append((int(what.split("=")[1]), phase, t))
    elif kind == "mark": print("mark", t, what)
for ms, ph, t in sorted(rows, reverse=True)[:60]:
    print("stall %6d ms  in %-10s at %s" % (ms, ph, t))
print("total stalls:", len(rows), " >=1 s:", sum(1 for r in rows if r[0] >= 1000))
PY
grep -E '" 404 ' "$OUT/ios/requests.log" | sed -E 's/^[0-9:.]+ //' | sort | uniq -c | sort -rn > "$OUT/ios/not-served.txt" || true
ls -la "$OUT/ios"
exit "$STATUS"
