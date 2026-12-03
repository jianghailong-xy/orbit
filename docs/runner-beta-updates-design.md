# Design proposal: Beta updates, an account setting for runner releases

Status: proposed 2026-12-03, for the owner's review before any code. Board: `docs/mocks/runner-beta-updates/`.

## The ask

A new update policy in Settings. By default an account does not accept beta updates. Only an account that turns
Beta updates on gets beta releases of the runner. Orbit Cloud runners follow the same setting (owner, 2026-12-03:
"Cloud Runner 也遵守"). The owner accepted that, with the setting off, runners stay on the release they run until a
stable release ships (owner, 2026-12-03: "可以，停在当前版本").

## Today

- **Every release is a beta.** Tags run `v0.1.261-beta.127` … `v0.1.261-beta.141`. No stable `X.Y.Z` has shipped
  (docs/release-process.md, "Version and channels"). A stable tag is `X.Y.Z` with no suffix.
- **Self-managed runners.** `/dl` publishes two releases: the latest (`/dl/version.json`) and the one it replaced
  (`/dl/previous/version.json`). A runner names both to `GET /api/runner/release`. The server picks one with
  `assignRunnerRelease` (runner-release.ts), from the runner id and the pointer `runner-release.json` (staged rollout,
  rollback). Over the runner link, Welcome and HeartbeatAck carry the same answer (`RunnerReleaseFeed.assignedTo`).
  The runner installs the assigned release only when it is newer than its own, or when it is a rollback
  (`wantsRelease`, selfupdate.go). Nothing in this reads the account.
- **Orbit Cloud runners.** Self-update is off in the image (`ORBIT_NO_SELFUPDATE=1`). Each deploy pins one runner image
  in the profile (`runner.image`) and the image it replaced (`runner.previousImage`). The admission guard admits only
  those two (managed-runner-image-skew-design.md, part 2). The manager rolls an idle runner onto the pinned image
  (`rollPreviousImage`). A sleep and wake, a crash restart or Update Now also makes the next Pod from `runner.image`.
- **The Mac app** has its own "Receive beta updates" switch for the app itself (Sparkle beta channel, stored on the
  Mac). It does not touch runners.

So with the setting off and no stable release published, there is no release a non-beta runner may move to. "Stays on
its release" is the only behaviour that meets the ask.

## Proposal

### 1. The setting

- `User.preferences.acceptBetaUpdates: boolean`. Absent means off. Only `true` turns it on. It is a preferences key,
  so it needs no migration; every existing account reads as off from the deploy that ships it (owner's choice above).
- One row in Settings → General, in a new **Updates** section, on web, iOS/macOS and Android, from the shared
  `PERSONAL_SETTINGS` table (`acceptBetaUpdates`, `/settings/general`):
  - Title: **Beta updates**
  - Description: "Your runners, Orbit Cloud included, install beta releases as they ship. Off: each stays on its
    release until a stable release is out."
- The account owner can be offered the change from a conversation (`settings_propose`), as other personal rows are.
  Turning it on gives agents nothing, so it is a tier 1 key.

### 2. Self-managed runners: the server holds the release back

The decision stays on the server, in `assignRunnerRelease`. It gains the owner's setting and the version the runner
last reported (`Runner.version`). The runner does not change.

1. Assign as today: rollout, then rollback.
2. If the account accepts betas, or the assigned release is stable, or it is a rollback, answer it. A rollback is the
   operator pulling a broken release back, so it is honoured for every account.
3. Otherwise the account is held. Answer, in this order:
   1. the newest **stable** release `/dl` publishes, if there is one. A held runner on a beta stays where it is, since
      an older release is installed only on a rollback;
   2. else the newest published release that is **not newer** than the runner's own version. The runner does not move
      and reports nothing wrong;
   3. else (the runner is older than both published releases) `409 RUNNER_RELEASE_BETA_DECLINED`: "This account does
      not take beta updates, so this runner stays on <version> until a stable release ships. Turn on Beta updates in
      Settings → General to update it now." The runner keeps its release and asks again at its next check, as it does
      for every 409 here. Its Update card shows the message. Over the link, the feed states no release and the runner
      asks the HTTPS route.
4. The answer gains `betaDeclined: true` with the release held back (`heldFrom: <latest>`). Old runners ignore unknown
   fields.

**A floor the operator owns.** A runner held for months would meet a server that has dropped what it relies on (the
removed long poll answers `426 UPGRADE_REQUIRED` today). `runner-release.json` gains `minimumVersion` (default null).
A runner below it is assigned as in step 1 whatever the account says, and its card says why: "This runner is too old
for this server, so it updates to <version>, a beta." Moving the floor is a commit and a deploy, like the rest of the
pointer.

**New installs.** The install script downloads `/dl/version.json`, which is a beta. The runner then registers, asks,
and is held there. That is one beta for a new machine, not an update. See 待定 C.

**What the owner sees.** The runner status carries `betaHeld: { latest }` computed by the server from the same
assignment, so it needs no runner change. The runner card shows "Beta <latest> available · Beta updates are off" with
a link to the Settings row, in place of the Update card's Update Now. The "update available" dot is not lit for a held
beta.

### 3. Orbit Cloud runners: a second pinned image

Holding a Cloud runner is harder: the guard admits only the pinned image and the one before it, and every new Pod is
made from `runner.image`. Freezing an account on "the image it runs" would mean admitting any old image, which is the
widened trust the image-skew design rejected (its option C). So the proposal pins one more image, chosen by the
deploy, not by the database:

- **Profile:** `runner.stableImage` (with `runner.stableImageVersion`), the image of the newest stable release.
  `deploy-stage.sh` writes it in the same rename as `runner.image`, from the newest `vX.Y.Z` tag behind the deployed
  commit; it stays absent until a stable release exists.
- **Guard:** admits `runner.image`, `runner.previousImage` and `runner.stableImage`. The trust stays in the profile
  file.
- **Manager:** for an account without Beta updates, the target image is `runner.stableImage`. Rolls, wakes, crash
  restarts and Update Now make Pods from it. The image-agreement rule compares both pins.
- **Until a stable release exists** (`runner.stableImage` absent) there is no image to hold a non-beta account on. Two
  ways to meet that, see 待定 A.
- **Status:** `ManagedRunnerStatus.update` compares against the account's target image, so a held account sees no
  "new version available" for a beta. It sees "Beta <version> available · Beta updates are off" instead.
- **Turning it on or off:** the next idle roll moves the runner to the account's new target; nothing is cut.
  Turning Beta updates off while on a beta does not downgrade it to the stable image until the runner is recreated
  (see 待定 B).

### 4. What does not change

- The rollout percentage and the rollback of `runner-release.json` work as today, before the setting is read.
- Engine CLI updates (`ORBIT_NO_ENGINE_UPDATE`) are not part of this.
- The Mac app's own "Receive beta updates" switch stays the Mac's, unless 待定 D chooses otherwise.

## 待定 · 要你拍板

- **A. Cloud runner before the first stable release.**
  - A1 (recommended): stop idle rolls and Update Now for a non-beta account. A wake or crash restart still makes the
    Pod from `runner.image` (a beta), because no other image is admitted. Cheap, honest, and it says so on the card.
  - A2: cut a stable release first (`v0.1.261`), so `runner.stableImage` exists from day one. No gap, but it needs a
    release decision.
- **B. Turning Beta updates off on a runner already on a newer beta.**
  - B1 (recommended): stay on it until the next stable release overtakes it. No downgrade, no data risk.
  - B2: move back to the stable release at once. Downgrades a runner, which the runner refuses outside a rollback.
- **C. New installs.**
  - C1 (recommended): leave the install script as is; the first install takes the latest release.
  - C2: the install script asks the account's release first. Needs the install token to name the account before the
    download.
- **D. The Mac app's switch.**
  - D1 (recommended): keep it separate: the app and the runners are different things to update.
  - D2: drive the app's Sparkle channel from the account setting too.

## 落地（按代价排）

1. Setting: shared preference key and `PERSONAL_SETTINGS` row, apiserver DTO, web row, iOS/macOS row, Android row.
   → verify: each client's settings test; `copyLanguage.test.ts` passes.
2. Self-managed hold: `assignRunnerRelease` with the owner's setting and the runner's version, the HTTPS route and
   the link feed, `minimumVersion` in the pointer, `betaHeld` on the runner status.
   → verify: unit cases for every row of step 3 above, the floor, a rollback to a beta for a held account; a pg spec
   reading the setting through the route; the runner-go suite passes unchanged.
3. Clients: the held card and its Settings link on web, iOS/macOS, Android. → verify: client tests and screenshots.
4. Cloud runner A1: no idle roll or Update Now offer for a non-beta account; status compares to the account's
   target. → verify: manager pg specs for roll held and roll allowed.
5. Cloud runner second pin: `runner.stableImage` in the profile, deploy-stage, guard, manager target, image agreement
   on both pins. → verify: guard unit cases (three images admitted, a fourth refused), deploy-stage test, k3s lab run
   with one beta account and one held account across a deploy.
6. Implementation record in docs/release-process.md and docs/managed-runner-design.md.
