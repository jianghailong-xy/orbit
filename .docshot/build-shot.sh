#!/bin/bash
# build-shot.sh <tree> <before|after> — the Shot app: OrbitApp's own sources from <tree> (minus its @main, with an
# in-memory token store) plus Shot.swift, and one hook into the worktree bar so the walk can open the review the way a
# click on the bar would. The after build is compiled with AFTER, which adds the review windows to Shot's scenes.
set -euo pipefail
H=$(cd "$(dirname "$0")" && pwd)
TREE=$1; VARIANT=$2
P=/tmp/shot-pkg-$VARIANT
rm -rf "$P/Sources"; mkdir -p "$P/Sources/Shot"
cp -R "$TREE/src/macos/OrbitApp/Sources/OrbitApp/." "$P/Sources/Shot/"
rm -f "$P/Sources/Shot/OrbitApp.swift"; rm -rf "$P/Sources/Shot/Resources"
sed -i '' 's/tokenStore = KeychainTokenStore()/tokenStore = InMemoryTokenStore()/' "$P/Sources/Shot/AppModel.swift"
grep -q 'tokenStore = InMemoryTokenStore()' "$P/Sources/Shot/AppModel.swift"
python3 - "$P/Sources/Shot/Views/WorktreeBar.swift" "$VARIANT" <<'PY'
import sys
p, variant = sys.argv[1], sys.argv[2]
s = open(p).read()
hook = '        .onChange(of: console.sessionID) { _, _ in\n            commitsOpen = false\n'
assert s.count(hook) == 1
open_all = 'openDiff(commitSha: nil, allChanges: (n.object as? Bool) ?? false)' if variant == 'after' \
    else ('sheet = nil; let all = (n.object as? Bool) ?? false; '
          'DispatchQueue.main.asyncAfter(deadline: .now() + 1) { sheet = .diff(commitSha: nil, startOnAllChanges: all) }')
add = ('        .onReceive(NotificationCenter.default.publisher(for: Notification.Name("shot.diff"))) { n in '
       + open_all + ' }\n')
if variant == 'before':
    add += '        .onReceive(NotificationCenter.default.publisher(for: Notification.Name("shot.close"))) { _ in sheet = nil }\n'
s = s.replace(hook, add + hook)
open(p, 'w').write(s)
PY
cp "$H/Shot.swift" "$P/Sources/Shot/Shot.swift"
cp "$TREE/src/macos/OrbitApp/Package.resolved" "$P/Package.resolved" 2>/dev/null || true
# The runner's Xcode gives up type-checking one long settings body in its time limit; Shot raises the limit.
SLOW='.unsafeFlags(["-Xfrontend", "-solver-expression-time-threshold=600"])'
DEFINE=", swiftSettings: [$SLOW]"; [ "$VARIANT" = after ] && DEFINE=", swiftSettings: [.define(\"AFTER\"), $SLOW]"

cat > "$P/Package.swift" <<PKG
// swift-tools-version: 5.9
import PackageDescription
let package = Package(
    name: "Shot",
    platforms: [.macOS(.v14)],
    dependencies: [
        .package(path: "$TREE/src/macos/OrbitKit"),
        .package(url: "https://github.com/sparkle-project/Sparkle", from: "2.6.0"),
    ],
    targets: [
        .executableTarget(name: "Shot", dependencies: [
            .product(name: "OrbitKit", package: "OrbitKit"),
            .product(name: "Sparkle", package: "Sparkle"),
        ]$DEFINE),
    ]
)
PKG
cd "$P"
swift build -c release > build-full.log 2>&1 || { grep -n -B2 -A6 "error:" build-full.log | head -150; tail -20 build-full.log; exit 1; }
test -x .build/release/Shot
