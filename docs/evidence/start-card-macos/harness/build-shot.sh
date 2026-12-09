#!/bin/bash
# The StartShot app: OrbitApp's own sources (minus its @main, with an in-memory token store so no test credential
# reaches the Keychain) plus StartShot.swift, built against this checkout's OrbitKit. Two lines of the copy are
# changed so a launch can open a start sheet the way its button does: the project page's sheet and the project
# sessions page's start sheet take their first value from StartShot's environment (ShotHook). Nothing else is.
set -euo pipefail
HERE=$(cd "$(dirname "$0")" && pwd)
REPO=$(cd "$HERE/../../../.." && pwd)
P=${PKG:-/tmp/startshot-pkg}
rm -rf "$P/Sources"; mkdir -p "$P/Sources/StartShot"
cp -R "$REPO/src/macos/OrbitApp/Sources/OrbitApp/." "$P/Sources/StartShot/"
rm -f "$P/Sources/StartShot/OrbitApp.swift"
rm -rf "$P/Sources/StartShot/Resources"
S="$P/Sources/StartShot"
sed -i '' 's/tokenStore = KeychainTokenStore()/tokenStore = InMemoryTokenStore()/' "$S/AppModel.swift"
grep -q 'tokenStore = InMemoryTokenStore()' "$S/AppModel.swift"
sed -i '' 's/@State private var pageSheet: ProjectPageSheet?$/@State private var pageSheet: ProjectPageSheet? = ShotHook.pageSheet.flatMap { ProjectPageSheet(rawValue: $0) }/' "$S/Views/ProjectsView.swift"
grep -q 'ShotHook.pageSheet' "$S/Views/ProjectsView.swift"
sed -i '' 's/@State private var startSheet: StartSheet?$/@State private var startSheet: StartSheet? = ShotHook.sessionStart.flatMap { StartSheet(rawValue: $0) }/' "$S/Views/SessionProjectPage.swift"
grep -q 'ShotHook.sessionStart' "$S/Views/SessionProjectPage.swift"
cp "$HERE/StartShot.swift" "$S/StartShot.swift"
cat > "$P/Package.swift" <<PKG
// swift-tools-version: 5.9
import PackageDescription
let package = Package(
    name: "StartShot",
    platforms: [.macOS(.v14)],
    dependencies: [
        .package(path: "$REPO/src/macos/OrbitKit"),
        .package(url: "https://github.com/sparkle-project/Sparkle", from: "2.6.0"),
    ],
    targets: [
        .executableTarget(name: "StartShot", dependencies: [
            .product(name: "OrbitKit", package: "OrbitKit"),
            .product(name: "Sparkle", package: "Sparkle"),
        ]),
    ]
)
PKG
cd "$P"
swift build 2>&1 | tail -60
test -x "$P/.build/debug/StartShot"
