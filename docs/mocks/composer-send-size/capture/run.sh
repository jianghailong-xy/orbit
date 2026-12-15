#!/usr/bin/env bash
# Photographs the built iPhone composer's Send disc (empty, then with a draft) on an iPhone 17 Pro Simulator,
# in the Simulator's current appearance. Run on a Mac with Xcode and XcodeGen; PNGs land in .sbb-probe/shots/.
# Reuses the composer-sending-bubble kit's stub. Never commit .sbb-probe.
set -euo pipefail
here="$(cd "$(dirname "$0")" && pwd)"
cd "$(git -C "$here" rev-parse --show-toplevel)"
if [ "$(git config --get core.sparseCheckout || true)" = true ]; then
  git sparse-checkout add docs/evidence/claude-region-check-apple
fi
rm -rf .sbb-probe && cp -R docs/evidence/claude-region-check-apple/probe-harness .sbb-probe
cp "$here/SendDiscShotTests.swift" .sbb-probe/UITests/RegionShotTests.swift
python3 docs/mocks/composer-sending-bubble/capture/ios-built/patch_stub.py .sbb-probe/stub.py
python3 - <<'PY'
p = ".sbb-probe/project.yml"
s = open(p).read().replace('          - "OrbitApp.swift"\n',
                           '          - "OrbitApp.swift"\n          - "MenuBarIcon.swift"\n')
open(p, "w").write(s)
p = ".sbb-probe/run.sh"
s = open(p).read()
a = s.index("IPHONE_UDID=$(xcrun simctl list devices available -j")
b = s.index('echo "==> iPhone $IPHONE_UDID')
s = s[:a] + """IPHONE_UDID=$(xcrun simctl list devices available | grep -m1 'iPhone 17 Pro (' | grep -oE '[0-9A-F-]{36}')
[ -n "$IPHONE_UDID" ] || { echo "no iPhone 17 Pro simulator"; exit 1; }
""" + s[b:]
open(p, "w").write(s)
PY
bash .sbb-probe/run.sh
