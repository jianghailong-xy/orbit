# Orbit — iOS client

A native SwiftUI client for iPhone + iPad. It is a **remote console**: view and drive sessions,
answer approvals, manage tasks/agents/skills/runners over the same REST + SSE API as the web and
macOS clients. The iOS sandbox forbids controlling a local runner (no process/launchd access), so —
unlike macOS — there is no local-runner surface here. You still need a Mac/Linux runner elsewhere.

## Structure (why this looks the way it does)

The app reuses the macOS shell's shared SwiftUI in place — **Structure B**. There is no copy of the
views: this target compiles the same `.swift` files out of `../macos/OrbitApp/Sources/OrbitApp`,
minus the macOS-only ones, plus the iOS-only files in `Sources/`.

```
src/ios/
  project.yml                 # XcodeGen spec — the checked-in source of truth for the .xcodeproj
  Sources/OrbitiOSApp.swift   # iOS @main entry (no menu-bar/Settings/Window scenes, no Sparkle)
  Sources/Push.swift          # APNs: registration → device token → server, + silent-push handling
  Support/Info.plist          # bundle keys, orbit:// URL scheme, orientations, remote-notification
  Support/Orbit.entitlements  # aps-environment = production (Release/TestFlight)
  Support/Orbit.Debug.entitlements  # aps-environment = development (local on-device debug builds)
  Support/Assets.xcassets     # AppIcon + AccentColor
  ExportOptions.plist         # used by the release workflow's TestFlight upload
  .github/workflows/client.yml       # (repo root) Linux static audits (macOS/iOS builds run on orbit-ws05)

../macos/OrbitKit             # shared cross-platform core (models, SSE, transcript reducer) — SPM dep
../macos/OrbitApp/Sources     # shared SwiftUI views + @Observable models, referenced in place
```

Cross-platform seams live in `../macos/OrbitApp/Sources/OrbitApp/Platform.swift`
(`PlatformImage`, `PlatformPasteboard`, `Color(light:dark:)`, `borderlessMenuStyle()`); the few
macOS-only touch-points in shared files are behind `#if os(macOS)`.

### Typography
All view text uses the semantic `Font.orbit*` tokens in
`../macos/OrbitApp/Sources/OrbitApp/Views/Typography.swift` — the one file allowed to hold fixed
sizes (CI `font-tokens` fails on bare `system(size:)` elsewhere). The tokens fork per platform:
iOS maps to Dynamic-Type-tracking text styles (prose = 17pt body per the HIG), macOS pins the
denser desktop ramp. Pick by role, not size — the table and rule of thumb are in that file's
header. The iOS root caps Dynamic Type at `accessibility2` (`OrbitiOSApp.swift`).

### Files excluded from the iOS target
Kept in sync in `project.yml`'s `excludes:` — `OrbitApp.swift` (macOS app entry), `HotKeyManager`,
`UpdaterModel` (Sparkle), `RunnerControl` + `RunnerControlPane` (launchctl), `MenuBarContent`.

## Build (requires a Mac — iOS apps can't build on Linux)

```sh
brew install xcodegen          # once
cd src/ios
xcodegen generate              # regenerate Orbit.xcodeproj after any project.yml / file change
open Orbit.xcodeproj           # ⌘R to run on a simulator
# or headless. Keep signing on: a simulator build signs ad hoc without a team, but an unsigned one
# (CODE_SIGNING_ALLOWED=NO, fine for CI's compile check) can't use the Keychain, so sign-in
# succeeds and then drops straight back to the login screen.
# Pick the simulator by UDID: since Xcode 27, `name=iPhone 17 Pro` alone no longer matches (exit 70,
# "platform doesn't match"). If `xcode-select -p` points at CommandLineTools, first
# `export DEVELOPER_DIR=/Applications/Xcode.app/Contents/Developer`.
UDID=$(xcrun simctl list devices available | grep -m1 'iPhone 17 Pro (' | grep -oE '[0-9A-F-]{36}')
xcodebuild -project Orbit.xcodeproj -scheme Orbit \
  -destination "platform=iOS Simulator,id=$UDID" build
```

`Orbit.xcodeproj` is generated and git-ignored — edit `project.yml`, not the project. On Linux only
OrbitKit (`cd ../macos/OrbitKit && swift test`) is verifiable; the SwiftUI layer compiles on the Mac
CI job.

## Release (TestFlight)

Signed builds go to TestFlight via the `testflight` job in `.github/workflows/release.yml` (shared
with the macOS DMG job), using an App Store Connect API key for both signing
(`-allowProvisioningUpdates` creates the cert + profile on the runner) and upload
(`ExportOptions.plist`'s `destination = upload`). No manual certificates, no fastlane.

**One-time setup**
1. In App Store Connect, create the app with bundle id **`io.orbitd.app`** (the same id in `project.yml`).
2. Generate an API key: *Users and Access → Integrations → App Store Connect API → +*, role **Admin**. (App Manager can't create the App Store *distribution* certificate cloud signing needs — you'll hit `exportArchive Cloud signing permission error`; only Admin / Account Holder have Certificates access.) Download the `AuthKey_XXXXXXXXXX.p8` (one-time download).
3. Add repo secrets (*Settings → Secrets and variables → Actions*):
   - `ASC_KEY_ID` — the key's Key ID
   - `ASC_ISSUER_ID` — the Issuer ID above the key list
   - `ASC_KEY_P8_BASE64` — `base64 -i AuthKey_XXXXXXXXXX.p8` output
   - `APPLE_TEAM_ID` — already present (shared with the macOS release)

**Share Extension (`OrbitShare`) signing** — the app embeds a Share Extension that hands items to
the app through the App Group `group.io.orbitd.app` (docs/share-to-orbit-design.md §3.1), so
TestFlight signs two targets, each with its own App Store profile:
1. *Certificates, Identifiers & Profiles → Identifiers*: register the App Group
   `group.io.orbitd.app`; enable **App Groups** on the `io.orbitd.app` App ID and tick that group;
   register a new App ID `io.orbitd.app.OrbitShare` with **App Groups** (same group).
2. Regenerate the app's App Store profile (it must now carry the group) and update
   `IOS_PROVISION_PROFILE_BASE64`; create an App Store profile for `io.orbitd.app.OrbitShare` and
   add it as `IOS_SHARE_PROVISION_PROFILE_BASE64` (`base64 -i OrbitShare.mobileprovision`).
   Sign in with Apple: enable **Sign in with Apple** on the `io.orbitd.app` App ID as well, then
   regenerate the app's profile and update `IOS_PROVISION_PROFILE_BASE64`; the server side is
   `APPLE_SIGN_IN_*` (docs/configuration.md, "Sign in with Apple").
   Universal links: enable **Associated Domains** on the `io.orbitd.app` App ID, then regenerate the
   app's profile and update `IOS_PROVISION_PROFILE_BASE64`. Until then the job warns and builds
   without `applinks:orbitd.io`, so an orbitd.io link opens Safari instead of the app.
3. The `testflight` job refuses to run when either profile is missing or lacks the group (or, for the app, Sign in with Apple), and
   passes each profile to its own target (`ORBIT_APP_PROFILE` / `ORBIT_SHARE_PROFILE` in
   `project.yml`).

**Cut a build**
```sh
.claude/skills/release/release.sh 0.1.2   # pushes v0.1.2 → macOS DMG + iOS TestFlight + Android APK
```
iOS, macOS and Android **share one `v*` tag** and one workflow (`release.yml`): pushing `vX.Y.Z` runs
its `dmg` and `testflight` jobs and the two Android jobs, which attach the signed APK to the same GitHub
Release (`src/android/docs/release.md`). The tag sets the marketing version — any `-beta.N` suffix is stripped
for iOS (`v0.1.2-beta.3` → TestFlight `0.1.2`, since `CFBundleShortVersionString` must be numeric);
the build number is the commit count. To build iOS **only**, skip the tag and dispatch with the
platform input: `gh workflow run release.yml --ref main -f platform=ios` (builds `0.1.0`).

**Local fallback** (first build, or if CI signing needs debugging): `xcodegen generate` then open
`Orbit.xcodeproj` in Xcode → *Product ▸ Archive* → *Distribute App ▸ TestFlight & App Store*. Xcode
signs with your logged-in Apple ID.

## Push (APNs)

Shipped. `Sources/Push.swift` registers for remote notifications and hands the device token to
`AppModel`, which POSTs it (with its `sandbox`/`production` environment, so the server picks the
matching APNs host) once signed in. Two kinds of push arrive:

- an **alert** when a tool approval is created — banner + sound + icon badge, actionable;
- a **silent** `content-available` push whenever the "needs you" count changes on any device —
  no banner, updates the badge, and carries `clearSessions` so already-delivered banners for
  sessions handled elsewhere are removed.

The badge number has one authoritative server-side definition shared with the in-app count; see
`docs/cross-platform-badge-sync.md` for the semantics and the known force-quit limitation. The
server side is disabled (no-op) unless `APNS_KEY` / `APNS_KEY_ID` / `APNS_TEAM_ID` are configured.

## Roadmap

- **B** — Xcode project stands up, shared sources wired, cross-platform shims. ✔
- **C** — adaptive navigation: iPhone tab shell + iPad three-column. ✔
- **D** — iOS-native polish: attachments (PhotosPicker/`.fileImporter`), pull-to-refresh, keyboard. ✔
- **F** — signing + App Store Connect + TestFlight release workflow; full-bleed app icon. ✔
- **E** — APNs push (device-token registration + server push for "needs your reply") + icon badge. ✔
- Optional — image paste (⌘V / PasteButton); on-device interaction pass.
