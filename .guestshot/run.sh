#!/usr/bin/env bash
# TEMPORARY evidence probe (task 3504rqYd0etdB6vBq0Sby, never merged). run.sh mac|ios — build the apiserver from this
# tree and start it with its seed (server.sh), build the probe app for the platform from the real shared sources, and
# let GuestShotTests drive the guest view; export every screenshot and note into .guestshot/shots/<platform>.
set -uo pipefail
P=${1:?mac or ios}
H=$(cd "$(dirname "$0")" && pwd)
cd "$H"
OUT="$H/shots/$P"; rm -rf "$OUT" results; mkdir -p "$OUT" results
STATUS=0
# No test credential in a Keychain: the probe keeps its token in memory, as the Documents probe did.
sed -i '' 's/tokenStore = KeychainTokenStore()/tokenStore = InMemoryTokenStore()/' ../src/macos/OrbitApp/Sources/OrbitApp/AppModel.swift
grep -c 'InMemoryTokenStore()' ../src/macos/OrbitApp/Sources/OrbitApp/AppModel.swift
echo "==> server build"
"$H/server.sh" build > "$OUT/server-build.log" 2>&1 || { echo "server build failed"; tail -80 "$OUT/server-build.log"; exit 1; }
"$H/server.sh" start > "$OUT/server-start.log" 2>&1 || { echo "server start failed"; cat "$OUT/server-start.log"; tail -80 /tmp/guestshot-run/api.log; exit 1; }
cat "$OUT/server-start.log"
set -a; . /tmp/guestshot-run/account; set +a
xcodegen generate >/dev/null || exit 1
if [ "$P" = ios ]; then
  UDID=$(xcrun simctl list devices available | grep -m1 'iPhone 17 Pro (' | grep -oE '[0-9A-F-]{36}')
  [ -n "$UDID" ] || UDID=$(xcrun simctl list devices available | grep -m1 'iPhone 1[0-9] Pro (' | grep -oE '[0-9A-F-]{36}')
  echo "==> simulator $UDID" | tee "$OUT/device.txt"
  xcrun simctl boot "$UDID" 2>/dev/null || true
  xcrun simctl bootstatus "$UDID" -b >/dev/null 2>&1 || true
  xcrun simctl status_bar "$UDID" override --time "9:41" --batteryState charged --batteryLevel 100 --cellularBars 4 --wifiBars 3 2>/dev/null || true
  for domain in com.apple.Preferences com.apple.keyboard.preferences; do
    xcrun simctl spawn "$UDID" defaults write "$domain" DidShowContinuousPathIntroduction -bool true 2>/dev/null || true
  done
  SCHEME=GuestPhone; DEST="id=$UDID"
else
  defaults write com.apple.dock autohide -bool true && killall Dock 2>/dev/null || true
  SCHEME=GuestMac; DEST="platform=macOS"
fi
echo "==> build + test $SCHEME"
TEST_RUNNER_GUESTSHOT_SERVER=http://127.0.0.1:38080 TEST_RUNNER_GUESTSHOT_EMAIL="$GUEST_EMAIL" \
TEST_RUNNER_GUESTSHOT_PASSWORD="$GUEST_PASSWORD" TEST_RUNNER_GUESTSHOT_SESSION_A="$SESSION_A" \
TEST_RUNNER_GUESTSHOT_SESSION_B="$SESSION_B" \
  xcodebuild test -project GuestShot.xcodeproj -scheme "$SCHEME" -destination "$DEST" -derivedDataPath .dd \
    -resultBundlePath "results/$P.xcresult" CODE_SIGNING_ALLOWED=YES CODE_SIGN_IDENTITY=- > "$OUT/xcodebuild.log" 2>&1 || STATUS=1
grep -E "error:|Test Case|Executed|\*\* TEST|\*\* BUILD" "$OUT/xcodebuild.log" | sort -u | head -80
"$H/server.sh" down
cp /tmp/guestshot-run/api.log /tmp/guestshot-run/deepseek.log "$OUT/" 2>/dev/null || true
mkdir -p "$OUT/att"
xcrun xcresulttool export attachments --path "results/$P.xcresult" --output-path "$OUT/att" >/dev/null 2>&1 || true
python3 - "$OUT" <<'PY' || true
import json, os, re, shutil, sys
out = sys.argv[1]; base = os.path.join(out, "att")
for test in json.load(open(os.path.join(base, "manifest.json"))):
    for a in test["attachments"]:
        name = re.sub(r'[^A-Za-z0-9._-]', '_', a["suggestedHumanReadableName"].split("_0_")[0])
        ext = os.path.splitext(a["exportedFileName"])[1]
        shutil.copy(os.path.join(base, a["exportedFileName"]), os.path.join(out, name + ext))
shutil.rmtree(base)
PY
cat "$OUT"/notes-*.txt 2>/dev/null | grep -E '^(PASS|FAIL)' > "$OUT/RESULTS.txt"
cat "$OUT/RESULTS.txt"
grep -q '^FAIL' "$OUT/RESULTS.txt" && STATUS=1
ls -la "$OUT"
exit "$STATUS"
