#!/usr/bin/env bash
# TEMPORARY evidence probe (never merged). Serve stub.py, build the iPhone probe app from the tree's own shell and
# shared sources, and let BackgroundHangTests drive it. The app samples its own main thread during stalls
# (MainStallWatch → stacks.log); a watcher follows the stub's marks.log and at the test's `flip` switches the
# simulator's appearance twice. Adapted from docs/evidence/held-cancel-native/probe-harness/run.sh.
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
watch_marks() {
  touch "$OUT/ios/marks.log"
  tail -n0 -F "$OUT/ios/marks.log" 2>/dev/null | while read -r _ kind _ what; do
    [ "$kind" = host ] || continue
    case "$what" in
      flip)
        sleep 3; xcrun simctl ui "$IPHONE_UDID" appearance dark; echo "$(date +%s) dark" >> "$OUT/ios/watcher.log"
        sleep 10; xcrun simctl ui "$IPHONE_UDID" appearance light; echo "$(date +%s) light" >> "$OUT/ios/watcher.log" ;;
    esac
  done
}
watch_marks &
WATCH_PID=$!

STATUS=0
# OrbitiOSApp holds transcript publishes in the background on a tree whose registry can (setInBackground).
FLAGS='$(inherited)'
if grep -q "func setInBackground" ../src/macos/OrbitApp/Sources/OrbitApp/ConsoleRegistry.swift; then
  FLAGS='$(inherited) -DHOLDS_PUBLISHES'
fi
echo "==> OTHER_SWIFT_FLAGS=$FLAGS" | tee "$OUT/ios/flags.txt"
SHOTS_DIR="$OUT/ios" TEST_RUNNER_SHOTS_DIR="$OUT/ios" xcodebuild test -project BhProbe.xcodeproj -scheme BhProbe \
  -destination "id=$IPHONE_UDID" -derivedDataPath .dd-ios -resultBundlePath results/ios.xcresult \
  CODE_SIGNING_ALLOWED=YES CODE_SIGN_IDENTITY=- OTHER_SWIFT_FLAGS="$FLAGS" > build-ios.log 2>&1 || STATUS=1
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
# Per phase: how many main-thread samples taken during stalls had each frame (the app's own frames demangled).
python3 - "$OUT/ios/marks.log" "$OUT/ios/stacks.log" > "$OUT/ios/stacks-summary.txt" <<'PY' || true
import collections, subprocess, sys
marks = []
for line in open(sys.argv[1]):
    p = line.split(None, 3)
    if len(p) == 4 and p[1] == "host": marks.append((float(p[2]), p[3].strip()))
def phase(t):
    name = "launch"
    for at, what in marks:
        if at <= t: name = what
    return name
by = collections.defaultdict(lambda: [0, 0, collections.Counter()])
cur = None
try:
    for line in open(sys.argv[2]):
        if line.startswith("=== "):
            f = line.split()
            cur = by[phase(float(f[1]))]
            cur[0] += int(f[2].split("=")[1]); cur[1] += int(f[3].split("=")[1])
        elif cur is not None and "\t" in line:
            c, frame = line.rstrip("\n").split("\t", 1)
            cur[2][frame] += int(c)
except FileNotFoundError:
    print("no stacks.log"); sys.exit(0)
names = sorted({f for v in by.values() for f in v[2]})
mangled = [n.split("`", 1)[1] for n in names]
try:
    out = subprocess.run(["xcrun", "swift-demangle", "--simplified"], input="\n".join(mangled), text=True,
                         capture_output=True).stdout.split("\n")
except Exception:
    out = mangled
pretty = {n: (n.split("`", 1)[0] + "`" + (out[i] if i < len(out) and out[i] else mangled[i])) for i, n in enumerate(names)}
for ph, (ms, samples, counts) in by.items():
    print("=== %s: stalled %d ms, %d samples" % (ph, ms, samples))
    print("-- app frames --")
    for f, c in counts.most_common():
        if f.startswith("BhProbe"): print("%5d %5.1f%%  %s" % (c, 100.0 * c / max(samples, 1), pretty[f][:220]))
    print("-- all frames, top 60 --")
    for f, c in counts.most_common(60): print("%5d %5.1f%%  %s" % (c, 100.0 * c / max(samples, 1), pretty[f][:220]))
    print()
PY
grep -E '" 404 ' "$OUT/ios/requests.log" | sed -E 's/^[0-9:.]+ //' | sort | uniq -c | sort -rn > "$OUT/ios/not-served.txt" || true
ls -la "$OUT/ios"
exit "$STATUS"
