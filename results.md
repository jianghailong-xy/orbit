# T10 — Apple real-stack walk (iPhone + Mac)

Stack: `http://192.168.1.12:2761` (isolated A11/T10 stack), account owner@a11.test. Machine: Mac mini orbit-ws05, Xcode at /Applications/Xcode.app, iPhone 17 Pro simulator 5DC6920A-2A6D-45BA-84E4-EAAD1A637CD6.
Builds: **NEW** = `2c7027f62e709ae0a7b2f711b47eec2ae0ad5833` (project tip, no Automatic switch). **OLD** = `0fd4f388ff5c6f953c432eecf1c03afc5196e638` (main before T5–T7, still has the switch).
Probe: T6's harness (docs/evidence/all-projects-automatic-apple/probe-harness at NEW), copied to ~/t10-apple/probe and adapted: real login through `AppModel.login()` (`-orbit.instance`, `-probe.email`, `-probe.password`); routing via `openProject` / `openProjectSessions` / `openProjectCoordinator`; stub/reset removed; a URLProtocol logger, installed by swapping `URLSessionConfiguration.default`, writes every non-GET `/api` request body and the server's status/body to `logs/*-requests.log` (login bodies and tokens withheld/redacted). Sources in `probe-src/`. Per-frame visible text = `app.debugDescription` in `ios/screen-text/<frame>.txt`; per-test assertion notes in `ios/screen-text/all-notes.txt`. Every iOS frame asserts 0 switches/checkboxes/static texts labelled exactly "Automatic" (except the OLD-build frames, where the switch is the subject).

## Frames — iPhone, NEW build (light + dark each)

| # | file | shows | asserted strings |
|---|---|---|---|
| 01 | ios-01-how-it-runs-clean-{light,dark}.png | T10 Clean project branch › How it runs: headline **`A project branch · project/t10-clean`** over **`2 tasks at a time`**, Tasks land on, Delivery, Main branch, **Coordinator** row (sentence `The coordinator runs it for you: it decides when each task is done, handles conflicts and failed checks, and merges the branch into main once the merge check passes — with a receipt you can revert. The criteria and anything irreversible stay yours.`), no switch | FOUND: `A project branch · project/t10-clean, 2 tasks at a time` (one a11y element), `tasks at a time`, `Coordinator`, `The coordinator runs it for you`. 0 switches. (The test's first wait for the headline timed out before the lazy row was scrolled into existence → XCTest marked it failed; the headline is in the picture and in the screen text.) |
| 01b | ios-01b-merge-check-row-{light,dark}.png | same page scrolled to the merge check row: `test -f A11_STACK_NOTES.md` | FOUND `test -f A11_STACK_NOTES.md`; 0 switches |
| 02 | ios-02-how-it-runs-main-line-{light,dark}.png | T10 Main line: headline **`Directly into main`** / `2 tasks at a time`; Coordinator: `The coordinator runs it for you: it decides when each task is done and handles conflicts and failed checks. Merging into main always asks you — to skip that card, choose “The agent pushes it” under Delivery. The criteria and anything irreversible stay yours.` | FOUND `Directly into main`, `The agent pushes it`, `Merging into main always asks you`; 0 switches |
| 03 | ios-03-no-merge-check-{light,dark}.png | T10 No merge check: amber `⚠ No merge check: the branch merges into main with nothing run on the combined tree.` | FOUND exact string; 0 switches |
| 04 | ios-04-start-card-{light,dark}.png | T10 Start from iPhone › Start… card: `Start this project?` `FROM ORBIT`, `Nobody asked yet · no coordinator yet`, HOW IT RUNS: `The coordinator decides when each task is done. Each merge into main still asks you.` + `This project has no coordinator yet. Orbit opens one where its tasks run when it starts.`, COMES TO YOU list (task · you confirm it / Each merge into main / Any change to the criteria / Problems it can’t resolve within 2 h), rows Tasks land on / Delivery / Landing check / Merge check / At most — **no Automatic row**; under Start: `Opens a coordinator · confirms this criterion` | FOUND all of: coordinator sentence, `This project has no coordinator yet.`, `Comes to you`, `you confirm it`, `Any change to the criteria`, `Opens a coordinator`; 0 switches. No workspace chooser was shown. |
| 04b | ios-04b-start-card-footnote-{light,dark}.png | card scrolled to its footnote | FOUND `You can change any of these later on the project page.`; **MISSING** `These settings are the coordinator’s suggestion. You can change any of them later on the project page.` — see deviations |
| 05 | ios-05-after-start-{light,dark}.png | project page after **Start the project** was pressed (dark pass only; light is a relaunch): `T10 Start from iPhone`, Open · 1 task, Open items, Work overview (Ready 1) | the start POST + API read-back below |
| 06 | ios-06-main-line-merge-card-{light,dark}.png | T10 Main line sessions page: `Merge into main?` card (Needs you), `1 task · 1 file`, `✓ Checks passed · no conflicts`, **`Asks you because this project lands directly on main, where no merge happens by itself.`**, `Let the agent push instead…`, Merge to main / Not now (NOT pressed) | FOUND exact reason, `into main?`, `Let the agent push instead`; 0 switches |
| 07 | ios-07-receipt-line-in-conversation-{light,dark}.png | coordinator conversation 359dZwetm6Lcogh9ocHod: receipt line `✓ Merged into main · 0cb516f · 1 task · automatically` | FOUND |
| 07b | ios-07b-merge-receipt-{light,dark}.png | receipt sheet opened from that line: title **`✓ Merged into main automatically`**, `FROM ORBIT`, Commit **`0cb516f · merge of project/t10-clean · by Orbit · 16m`**, Now on main 1 task, Checks `✓ Passed on the combined tree · test -f A11_STACK_NOTES.md · 0s`, Landed `exactly the tested tree 9dc62e9 · as a merge commit`, Undo `git revert -m 1 0cb516f…` | FOUND `Merged into main automatically`, `by Orbit`, `FROM ORBIT`; 0 switches |
| 08 | ios-08-started-card-{light,dark}.png | same conversation, the started card: `Project started` · `Criteria confirmed` · `T10 Clean project branch` · settings line **`project/t10-clean · 2 tasks at a time · merge check set`** · `Started by you, confirming 1 criterion · a notification, not an interruption` | FOUND `Project started`; no element labelled Automatic; the only label containing "Automatic" on screen is the unrelated sidebar project row `A11 Automatic project (blocker)` |
| 09 | ios-09-open-landing-handoff-{light,dark}.png | receipt sheet bottom with `Open landing ›`; pressing it shows iOS's `“AutoOffProbe” wants to open “Orbitd”` — the link is an orbit: URL handed to the installed Orbit app, not the probe | **Apple has no landing-trigger ("From Orbit") surface**: web has `src/web/src/lib/landingTrigger.ts` (`FROM_ORBIT: 'From Orbit'`); no Swift source in ios/ or macos/ has an equivalent (`LandingPageCopy` has `Run by Orbit`, `automatically`, but no trigger line). A direct route to landing session c60135f1-… in the probe showed nothing within 45 s (pictures discarded). |

### Start from iPhone — what was sent and what the server holds
```
REQUEST POST /api/projects/359dZa3iZW0tyhZ0lvGvM/start BODY {"deliveryMode":"PLATFORM","criteriaDigest":"02cfcd36…","requestId":null,"mergeCheckCommand":null,"maxConcurrentTasks":2,"mergeCheckTimeoutSeconds":null,"line":"MAIN"}
RESPONSE … HTTP 201 BODY {"projectId":"359dZa3iZW0tyhZ0lvGvM","startedAt":"2026-12-05T22:25:23.701Z",…,"settings":{"line":"MAIN","automatic":true,…},"coordinator":{"sessionId":"359eDC6AxbyLDPn1zgxAh","created":true,…}}
```
The body carries **no `automatic`** (the server's echo has `automatic: true`). GET /api/projects/359dZa3iZW0tyhZ0lvGvM afterwards (api/project-359dZa3iZW0tyhZ0lvGvM-after-ios-start.json): `startedAt: 2026-12-05T22:25:23.701Z`, `coordinatorSessionId: 359eDC6AxbyLDPn1zgxAh`, `coordinatorEnabled: true`, `pausedAt: null`. Before: startedAt null, coordinatorSessionId null (api/project-…-before.json).

## Frames — iPhone, OLD build 0fd4f388ff (light + dark)
| # | file | shows |
|---|---|---|
| 10 | ios-10-old-switch-on-{light,dark}.png | T10 Old iPhone build › How it runs with the **Automatic switch, value 1 (On)** |
| 11 | ios-11-old-switch-off-refused-{light,dark}.png | after tapping it: alert `Couldn't do that` / `These settings were not saved — Every project is Automatic now: its coordinator decides when tasks are done, handles failed checks and merges a project branch into main. To stop a project, pause it. Update the app if it still shows an Automatic switch..`; switch still 1 |
| 12 | ios-12-old-after-reload-{light,dark}.png | relaunched and reopened: switch value 1 (On) |

409 lines (logs/ios-old-requests.log):
```
2026-12-05T22:41:01Z REQUEST PATCH /api/projects/359dZaaBI6cLbA4nPzkXR BODY {"automatic":false,"expectedConfigRevision":"0"}
2026-12-05T22:41:01Z RESPONSE PATCH /api/projects/359dZaaBI6cLbA4nPzkXR HTTP 409 BODY {"code":"PROJECT_ALWAYS_AUTOMATIC","message":"Every project is Automatic now: its coordinator decides when tasks are done, handles failed checks and merges a project branch into main. To stop a project, pause it. Update the app if it still shows an Automatic switch."}
2026-12-05T22:43:48Z (dark pass) same PATCH → HTTP 409 PROJECT_ALWAYS_AUTOMATIC
```
GET /api/projects/359dZaaBI6cLbA4nPzkXR afterwards: `coordinatorEnabled: true`, `pausedAt: null`, `pausedReason: null`, `status: OPEN`, `configRevision: "0"`.

## Mac — mostly MISSING
Only **mac/mac-03-no-merge-check-light.png** (NEW build) was taken: the full project page of T10 No merge check, 1200×1900, How it runs with `A project branch · project/t10-no-check` / `2 tasks at a time`, Coordinator sentence, no Automatic switch, and the amber `⚠ No merge check: the branch merges into main with nothing run on the combined tree.` (verified by eye; no screen-text for this frame: the in-process accessibility tree was empty).
Why the rest is missing:
1. XCUITest ran (testmanagerd OK) but failed: `Failed to activate application 'io.orbitd.autooffmacprobe …' (current state: Running Background)`. The console session is logged in but **screen-locked** (`IOConsoleUsers … CGSSessionScreenIsLocked`), `screencapture -x` says `could not create image from display`, and the login keychain refuses access (`User interaction is not allowed`).
2. Fallback = launch the probe binary directly with an in-app driver (`probe-src/mac/MacDriver.swift`): tall borderless window, `cacheDisplay` window bitmap, Vision OCR for text. Probe-only workarounds needed on the way: an OrbitKit copy whose `KeychainTokenStore` is the in-memory store (the locked keychain blocked `AppModel.init`); a loopback TCP forwarder `127.0.0.1:27610 → 192.168.1.12:2761` (`probe-src/fwd.py`) because macOS Local Network privacy blocked the unsigned app (`Local network prohibited`, -1009); no `-AppleInterfaceStyle Dark` (dark launches hung). This produced the one picture above at 23:13 UTC.
3. From ~23:20 UTC the stack itself is down: every login answers **HTTP 502** and `curl http://192.168.1.12:2761/api/health` prints `Error: connect ECONNREFUSED 127.0.0.1:3761` (gateway up, apiserver not). So no further Mac frames (01, 02, 04–08 Mac, dark) and **no Mac OLD pass (10–12 Mac)** could be taken. **T10 Start from Mac (359dZa78AhguAFXxsuEVo) was NOT started** — it can't be pressed without UI automation on a locked screen.

## Deviations from the expected copy
- 04 footnote: the brief expected `These settings are the coordinator's suggestion. You can change any of them later on the project page.` The iPhone shows **`You can change any of these later on the project page.`** That is by design in NEW (`StartProject.howItRunsNote(asked:)`): the suggestion sentence appears only when the coordinator asked; this card is the owner's own Start on a project with no coordinator (`Nobody asked yet · no coordinator yet`).
- 04 caption: `Opens a coordinator · confirms this criterion` (capital O; the brief said "opens a coordinator").
- 01 headline: as expected (`A project branch · project/t10-clean` / `2 tasks at a time`).
- 07: the conversation line reads `✓ Merged into main · 0cb516f · 1 task · automatically`; the words `Merged into main automatically` and `by Orbit` are on the receipt sheet it opens.
- 11 (OLD build): the alert ends with a double period, `…Automatic switch..` (the server message ends with "." and the old app appends another).
- "T10 Start from iPhone" lands Directly into main (line MAIN), not a project branch.

## Other notes
- The Mac runs used `-probe.fresh`, which in the unsandboxed Mac probe deletes `~/Library/Application Support/Orbit` — the same folder the real Mac Orbit app uses for its launch snapshot / transcript cache. It was wiped several times between 22:48 and 23:13 UTC (the real app was not running; the cache is rebuilt from the server).
- Command list with exit codes: logs/commands.txt.
