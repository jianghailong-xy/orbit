#!/usr/bin/env bash
# TEMPORARY evidence probe (see README.md): build the FolderCardProbe iPhone app from the tree's own
# shared sources and let FolderCardShotTests photograph the folder card in light and dark.
# Pictures and the xcodebuild log land in shots/.
set -uo pipefail
cd "$(dirname "$0")"
OUT="${OUT:-$PWD/shots}"
rm -rf "$OUT" results
mkdir -p "$OUT" results
xcodegen generate >/dev/null || { echo "xcodegen failed"; exit 1; }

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
[ -n "$IPHONE_UDID" ] || { echo "no iPhone simulator available"; exit 1; }
echo "==> iPhone $IPHONE_UDID: $(xcrun simctl list devices | grep "$IPHONE_UDID" | sed -E 's/^ +//')"
xcrun simctl boot "$IPHONE_UDID" 2>/dev/null || true
xcrun simctl bootstatus "$IPHONE_UDID" -b >/dev/null 2>&1 || true
xcrun simctl status_bar "$IPHONE_UDID" override --time "9:41" --batteryState charged --batteryLevel 100 2>/dev/null || true

SHOTS_DIR="$OUT" TEST_RUNNER_SHOTS_DIR="$OUT" xcodebuild test \
  -project FolderCardProbe.xcodeproj -scheme FolderCardProbe \
  -destination "id=$IPHONE_UDID" -derivedDataPath .dd \
  -resultBundlePath results/iphone.xcresult \
  CODE_SIGNING_ALLOWED=YES CODE_SIGN_IDENTITY=- > "$OUT/xcodebuild-iphone.log" 2>&1
STATUS=$?
grep -E "Test Case|Executed|error:|\*\* TEST" "$OUT/xcodebuild-iphone.log" | tail -40 || true

# The files this probe's own sources and the card's file compiled into the app, and what the compiler said.
grep -E "SwiftCompile .*(FolderCardProbe|MarkdownView|AttachmentImageStore)\.swift" "$OUT/xcodebuild-iphone.log" \
  | sort -u > "$OUT/compiled.txt" || true
grep -E "(FolderCardProbe|MarkdownView|AttachmentImageStore|AttachmentFolder)\.swift:[0-9]+:[0-9]+: (warning|error)" \
  "$OUT/xcodebuild-iphone.log" | sort -u > "$OUT/diagnostics.txt" || true

# A runner whose test process could not write the pictures still keeps them as attachments.
mkdir -p "$OUT/attachments"
xcrun xcresulttool export attachments --path results/iphone.xcresult --output-path "$OUT/attachments" >/dev/null 2>&1 || true
python3 - "$OUT" <<'PY' || true
import json, os, shutil, sys
out = sys.argv[1]; base = os.path.join(out, "attachments")
try:
    manifest = json.load(open(os.path.join(base, "manifest.json")))
except Exception:
    manifest = []
for test in manifest:
    for a in test["attachments"]:
        name = a["suggestedHumanReadableName"].split("_0_")[0]
        ext = os.path.splitext(a["exportedFileName"])[1]
        if ext == ".png" and not os.path.exists(os.path.join(out, name + ext)):
            shutil.copy(os.path.join(base, a["exportedFileName"]), os.path.join(out, name + ext))
PY
ls -la "$OUT"
exit $STATUS
