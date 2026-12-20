# Android S1 internal releases

Android ships through two channels from the same tag, on Android 10–16 (minSdk 29,
targetSdk 36):

- **GitHub Releases:** a signed APK installed directly, which then updates itself
  ([In-app updates](#in-app-updates)).
- **Google Play:** a signed bundle (AAB) without the self-updater; Play installs and
  updates it ([Google Play](#google-play)).

The existing `:app` / `:core`, pinned SDK, Java and Gradle wrapper remain the build
system. See [the event/platform matrix](release-workflows.md) for which job runs when.

## Publishing a release

Android ships with macOS and iOS: one `vX.Y.Z` (or `vX.Y.Z-beta.N`) tag on `main`, cut
with the release skill (`.claude/skills/release/release.sh`), runs `release.yml`, and
its two Android jobs put the APK on the same GitHub Release as the DMG:

- `orbit-android-<versionName>.apk`, the signed release APK;
- `orbit-android-<versionName>.apk.sha256`;
- `android-update.json`, the manifest installed apps read to update themselves.

There is nothing Android-specific to do before tagging: the version comes from the
tag and the commit (below). `android-v*` tags are retired and start no workflow.

`android-build` refuses a tag whose version is not `X.Y.Z[-suffix]` (32 characters at
most), a `versionCode` that is not above every Android release already published, and
an APK whose signer differs from `ANDROID_CERT_SHA256`. `android-publish` runs only
after both `dmg` and `android-build` succeeded, attaches to the release `dmg` created,
and never creates a release, changes its pre-release/latest state or replaces an
asset. If `dmg` failed, Android is not published; once the cause is fixed, **Re-run
failed jobs** on that run builds the DMG again and then attaches Android. A failed
`testflight` does not hold Android back.

To watch the Android jobs, open the `release.yml` run for the tag; its summary lists
`Android · signed release APK` and `Android · attach to the GitHub Release`, and the
latter's step summary has the attached files and their SHA-256:

```sh
gh run list --workflow release.yml -L 3
gh run view <run-id> --log --job <android-publish job id>
gh release view vX.Y.Z --json assets -q '.assets[].name'
```

## Google Play

`release.yml` publishes every `v*` tag to Google Play as well:

- a prerelease tag (`vX.Y.Z-beta.N`, any `-suffix`) goes to the **internal testing** track;
- a stable tag (`vX.Y.Z`) goes to **production**, rolled out to everyone.

The Play build is the same source with `-PorbitDistribution=play`
(`ORBIT_ANDROID_DISTRIBUTION=play`). Play's policy forbids an app installing its own
updates, so it has no updater (`BuildConfig.SELF_UPDATE` is false), its manifest
drops `REQUEST_INSTALL_PACKAGES` and the install receiver (`app/src/play`), and
Settings → About shows the version without the Updates card. Everything else
(package, `versionName`, `versionCode`, signer, Firebase and analytics values) is the
GitHub APK's.

`android-build` builds it in the same signing step as the APK, with
`scripts/build-play-bundle.sh`, which refuses a bundle that could update itself,
carries another signer, package or version, or was built from another commit. The
bundle and its `identity.json` go to `play-publish` as the run artifact
`android-play-<run id>`. `play-publish` waits for `publish` and `android-build`, as
`android-publish` does, and runs `scripts/google-play.py`, which talks to the Android
Publisher API with the standard library and openssl (the service account key reaches
no third-party action):

- It uploads the bundle unless Play already holds that `versionCode`. A stable tag on
  the commit its last beta was built from has no bundle of its own
  (`android-build` skips it); the job moves the bundle Play already holds to
  production. A re-run changes nothing that is already out.
- The release is named after `versionName`, and its "What's new" (en-US) is the
  Summary section of `release-notes/<version>.md`, as plain text cut to Play's 500
  characters.
- Until the app's first release has been rolled out in the Play Console, Play
  accepts only draft releases. The job then creates a draft and warns; roll it out
  in the Console, and later tags go out by themselves.

### One-time setup (account owner)

1. **Package.** The Play Console app's package name must be `ANDROID_APPLICATION_ID`
   (`io.orbitd.android`).
2. **Play App Signing with the release key.** In Play Console → the app → Test and
   release → App integrity → App signing, choose to use the existing key, and upload
   the `orbit-android` key (certificate SHA-256 above) with the PEPK tool the page
   offers. Play then signs with the same certificate as the GitHub APK, and the same
   key is the upload key, so CI needs no further signing secret. This is possible
   only before Play has signed a release of this app with a key of its own; if it
   already has, ask Play support to reset the upload key to this certificate
   (Play-installed and GitHub-installed copies will then carry different signatures
   and cannot update each other).
3. **Service account.** In Google Cloud, enable the Google Play Android Developer
   API, create a service account and a JSON key for it. In Play Console → Users and
   permissions, invite its e-mail with access to this app only, and grant "Release
   to production, exclude devices, and use Play App Signing" and "Release apps to
   testing tracks".
4. **GitHub environment `google-play`.** Deployment tags `v*` only, no required
   reviewers (pushing the tag is the release decision), secret
   `GOOGLE_PLAY_SERVICE_ACCOUNT_JSON` = the JSON key's text. Only `play-publish` uses
   it; it holds no signing key. Until it exists, `play-publish` fails with a message
   naming it, and nothing else in the release is affected.
5. **Store presence**, in the Play Console: store listing, privacy policy, Data
   safety, content rating, target audience, and **App access**: reviewers need a
   server address and an account that can sign in. Internal testing needs a tester
   list. A personal developer account created after November 2023 must also run a
   closed test with at least 12 testers for 14 days before it can apply for
   production; until then, a stable tag's production upload is refused, and the job
   says so.

## Version and artifact identity

| | Release (`release.yml`) | Local build |
| --- | --- | --- |
| `versionName` | the tag without `v` (`v0.1.2-beta.195` → `0.1.2-beta.195`) | `orbitVersionName` in `gradle.properties` |
| `versionCode` | `git rev-list --count HEAD` (full checkout), as the iOS build number | `orbitVersionCode` in `gradle.properties` |

`versionName` is reported as `X-Orbit-Client: android/<versionName>` (the backend's
32-character limit). `versionCode` must be greater than the `versionCode` in every
`android-update.json` already published on a v* release of the same package; the
commit count grows with every commit on `main`, so each release commit is higher.
Two v* tags on one commit (it happens: a beta and the stable of the same tree) are
one Android build: the second tag's Android jobs see the first one's manifest with
the same `sourceSha` and skip quietly, without failing the run. Any other
`versionCode` that does not increase fails the run before a secret is read.

`build-release.sh` refuses an uncommitted tree, records full Git HEAD and clean
state, checks APK package/version/min/target SDK, rejects debuggable APKs and APKs
the shell cannot profile ([the measurement build](#the-release-is-the-measurement-build)), verifies
the signer against an independently supplied SHA-256 fingerprint, checks the
source SHA occurs in packaged DEX and that the updater reads `api.github.com`. The
source SHA is injected at build time, so a rebuild at another commit is a different
artifact; its manifest and SHA-256, not a filename, identify it.

`android-update.json` (schema 1):

| Field | Meaning |
| --- | --- |
| `tag` | The release it is attached to, `v` + `versionName` |
| `applicationId`, `versionName`, `versionCode`, `minSdk` | Identity of the APK |
| `apkName`, `apkUrl`, `apkSize`, `sha256` | The release asset and its SHA-256 |
| `certSha256` | Signing certificate fingerprint (same as `ANDROID_CERT_SHA256`) |
| `sourceSha` | Built commit |
| `publishedAt`, `notes` | UTC time; the release's `release-notes/<version>.md`, the same human-written notes as the GitHub Release body |

## Signing configuration (no credentials in this repository)

The release key (PKCS12, alias `orbit-android`, RSA 4096) was generated by the
coordinator and is held outside the repository; the owner stored it in the
`android-internal` environment. Its certificate SHA-256 is
`1535cc478f09a4209585518569428c9a0f12bd14add7309fba3547609ca82310`. The environment
accepts only `v*` tags and only `android-build` uses it, so branches, dispatches,
pull requests and the publishing job cannot read it. Never regenerate or replace
the key to make an update pass: installed apps accept only updates signed by the
same certificate, and losing the key means users must uninstall to move on.

## Push notification client values (Firebase)

Firebase client values are public app configuration, not credentials. The release
build reads them from optional `android-internal` environment variables
`ORBIT_ANDROID_FIREBASE_APP_ID`, `ORBIT_ANDROID_FIREBASE_API_KEY`,
`ORBIT_ANDROID_FIREBASE_PROJECT_ID`, `ORBIT_ANDROID_FIREBASE_SENDER_ID` and
`ORBIT_ANDROID_FIREBASE_ANDROID_PACKAGE`, named like A10's build inputs (see
`notifications.md`). Set all five or none: `build-release.sh` refuses a partial set
or a package other than the application ID, checks the values reached `BuildConfig`,
and records `pushConfigured` in `identity.json`. With none set, push notifications
stay off. The workflow reads these names only from the source that also carries
A10's notification-channel migration. A Firebase service account belongs only to the
backend; never put it in this repository, a workflow or the app.

For a local signed build (for example a rehearsal with a disposable key), export
`ORBIT_ANDROID_APPLICATION_ID`, `ORBIT_ANDROID_VERSION_NAME`,
`ORBIT_ANDROID_VERSION_CODE`, `ORBIT_ANDROID_CERT_SHA256`,
`ORBIT_ANDROID_KEYSTORE_PATH` (absolute, outside the repository),
`ORBIT_ANDROID_STORE_PASSWORD`, `ORBIT_ANDROID_KEY_ALIAS`,
`ORBIT_ANDROID_KEY_PASSWORD` and `ORBIT_ANDROID_SIGNING_PURPOSE` (`release`, or
`test` with an isolated `*.upgradetest` application ID), then run
`bash src/android/scripts/build-release.sh /absolute/new/artifact-directory`.
Ordinary PR CI uses debug signing and needs none of these values.

## In-app updates

Release builds check GitHub themselves; debug builds (`.debug`) never do.

- **When:** when the app starts and whenever it returns to the foreground, at most
  once every 6 hours (a clock moved backwards does not postpone the next check);
  manually from Settings → About → Check for updates at any time.
- **Source:** `GET https://api.github.com/repos/jianghailong-xy/orbit/releases?per_page=30`
  (never `releases/latest`, which names one release whether or not it carries
  Android). Only published (not draft) releases whose tag starts with `v` and that
  carry `android-update.json` count; pre-releases (beta) count only when "Receive
  beta updates" is enabled in Settings → About (on by default for installed beta
  builds, off by default for stable builds). A v* release without the
  manifest — every macOS/iOS release before Android joined, or one whose Android
  jobs did not publish — is skipped. The newest ten candidates' manifests are read
  from their release downloads.
- **Eligible:** schema 1, the manifest's `tag` equal to `v<versionName>` and to the
  release it came from, the installed application ID, `certSha256` equal to the
  installed signing certificate, `minSdk` ≤ device API, `versionCode` greater than
  the installed one, and an `apkUrl` that is that release's own APK asset with the
  published size. The highest `versionCode` wins.
- **Prompt:** an automatic check offers the update once (Update / Later); Later
  hides that version until a higher one appears. Settings → About always shows it.
- **Install:** the APK downloads into app-private `noBackupFilesDir/updates`, must
  match `sha256` and the archive's package, `versionCode` and signing certificate
  must match the installed app, and only then is it written to a PackageInstaller
  session. Without "Install unknown apps" permission the app explains it and opens
  that setting; returning with it allowed continues the same verified file.
  Android shows its own confirmation; data and sign-in stay because it is an
  in-place update with the same signer.
- **Failure:** offline, HTTP errors and GitHub's unauthenticated limit (60 requests
  per hour per IP; `403/429` with `x-ratelimit-reset` or `retry-after`) never
  interrupt the app. Automatic checks stay silent and wait for the reset; a manual
  check explains what happened.

The repository is a Gradle property (`orbitUpdateRepository`, default
`jianghailong-xy/orbit`), exposed as `BuildConfig.UPDATE_REPOSITORY`. The API origin
is `BuildConfig.UPDATE_API`, always `https://api.github.com` except in an update
rehearsal: `-PorbitUpdateApi=http://127.0.0.1:<port>` is accepted only for a
`*.upgradetest` package, and only then does the build merge `src/updateRehearsal`
(a network security config allowing cleartext, as every build has since the account
owner's 2026-10-15 decision, see `authentication.md`; `adb reverse` brings a stand-in
for GitHub to 127.0.0.1). `build-release.sh` takes it as
`ORBIT_ANDROID_UPDATE_API` for test signatures only.

## Install and replace without losing state

Use only an authorized test device/account. Save the old and new APK identities
before touching the device: package ID, signer, increasing code, APK SHA-256 and
both source SHAs; capture model/API/build fingerprint, installed version, UID,
`firstInstallTime` and `lastUpdateTime`. Never uninstall or `pm clear` between the
two versions — an update must keep sign-in, account/server-scoped cache and drafts.

`scripts/upgrade-device-test.sh` is the reproducible `adb install -r` fixture test
for an isolated `*.upgradetest` package; it uses real Android credential/data
stores across two processes and leaves emulator settings and ports unchanged.
`scripts/update-device-test.py` is the in-app path: it serves a stand-in for the
GitHub releases list and downloads (`scripts/fake-github.py`) through `adb
reverse`, installs vN, shows that a newer macOS-only v* release and a draft are no
update, then attaches vN+1's Android files the way `release.yml` does and lets the
app find, verify and install it. A complete device run must own `flock
/var/lib/orbit/android/ui.lock`. Temporary test signatures prove packaging/update
mechanics only; never distribute them.

For actual deployment version observation, make an authenticated request after each
install and inspect `ClientVersion` for that user and `kind=android`. Unauthenticated
login requests intentionally do not create a row. An unchanged version is throttled
to one write per hour; a changed version is recorded immediately. Record the exact
backend SHA, request date and observed row; a local PostgreSQL fixture is not
evidence from a real deployment.

## The release is the measurement build

D09's performance measurements (P01 startup, P03 frames and the rest) need a fixed
release-equivalent build that is not debuggable and is profileable. The release
build is that build; there is no separate measurement variant.
`<profileable android:shell="true"/>` in the main manifest lets shell tools trace and
profile every release APK: Perfetto, simpleperf, `am profile` and Macrobenchmark's
trace-based metrics. A debuggable build would distort the timings. The line adds no
debugger or `run-as`, and Android designs it for release builds. `build-release.sh`
refuses a release APK the shell cannot profile and records `profileableByShell: true`
in `identity.json`.

So the measured APK and the distributed APK are the same file: same SHA-256 (in the
release's `.apk.sha256` and `android-update.json`), applicationId, signer and
`versionCode`. It installs over an existing installation, so sign-in, data and the
push registration stay. Every measurement is traced to a release by that SHA-256.

To get the build:

- **A released candidate:** download `orbit-android-<versionName>.apk` from its v*
  GitHub Release and compare its SHA-256 with `.apk.sha256`. Install it with
  `adb install -r` over the existing installation, or let the app update itself.
- **A candidate commit without a v* release:** the holder of the release key runs
  `build-release.sh` on it with `ORBIT_ANDROID_SIGNING_PURPOSE=release` and
  `ORBIT_ANDROID_VERSION_CODE=$(git rev-list --count HEAD)`, as `release.yml` does. The
  output directory's `identity.json` and the APK's SHA-256 name it. A test-signed
  `*.upgradetest` build is profileable too, but it is another package with another
  signer. It cannot replace a release installation, and it is not the distributed
  identity.

Before the first sample, check the APK:

```sh
aapt2 dump xmltree --file AndroidManifest.xml orbit-android-<versionName>.apk | grep -A1 'E: profileable'
# → A: http://schemas.android.com/apk/res/android:shell(0x01010594)=true
aapt dump badging orbit-android-<versionName>.apk | grep -c application-debuggable   # → 0
```

Profileable makes the app observable; it adds no measurement points. TTFD ends at
the app's own `reportFullyDrawn()`, and `hwuiRenderGt700Count` reads each window's
`FrameMetrics` inside the app. Both come from app code, not from this line. On a
`userdebug` or `eng` system image, such as the Google APIs emulator images, the
platform lets the shell profile every app regardless of this line. Only a
production (`user`) system, such as a phone's, shows its effect.

## Notes accompanying each release

The GitHub Release body is the one `dmg` generates; the Android files carry their
own identity (`android-update.json`, `.sha256`), and `android-publish`'s step
summary records package, version/code, certificate and APK SHA-256 and source
SHA. Testers install the APK from the release page; later releases arrive through
the in-app updater. A15 rechecks the final integrated feature combination and
cross-platform quality; that is not a prerequisite for publishing or testing a
release.
