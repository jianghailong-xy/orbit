# Web-vs-Mac parity check

One run seeds a real apiserver with the board's dataset, shoots every board page on the web and on the native Mac
app at 1100×720 and 1600×1000, compares each shot with the accepted baseline, and writes a report that names each
page and what changed on it. The board's harness (`../harness/`) takes the pictures. This directory holds the
comparison and the baseline.

## Run it

On GitHub (a macos-15 runner; about 30 minutes):

```bash
gh workflow run macos-web-parity.yml --ref <branch> [-f pages=projects,tasks]   # once the workflow is on main
git push origin <commit>:refs/heads/probe/macos-web-parity-<name>               # any commit, before or after
gh run download <run id> -n macos-web-parity -D <dir>
```

The report is the run's summary. The `macos-web-parity` artifact holds `report/report.md`, `report/report.json`,
`report/diff/` (accepted | now for every shot that changed, changed pixels in red, regions outlined),
`report/pairs/` (web | Mac now for every page and size), and `shots/` (every picture, the web's layout boxes and
the logs). The run fails when the report has a new difference.

On a Mac with Xcode, Homebrew `postgresql@16` and `xcodegen`, and sudo for the clock:
`bash docs/mocks/macos-web-alignment/parity/check.sh` from the repository root. To compare pictures you already
have: `node parity/compare.mjs --shots <dir> --out <dir>`. Exit codes: 0 no new difference, 1 new differences,
2 incomplete (a shot is missing or the harness failed).

## When a web change lands

The check also runs by itself when the web UI (`src/web/src/**`), the Mac app's sources
(`src/macos/OrbitApp/Sources/**`) or `parity/baseline/` changed: at every such push to the project line, and once a
day on `main` (03:17 UTC) when the day's commits changed them. The workflow's `web-change` job decides, in seconds
on Linux, so no other push starts a Mac. A Mac or baseline change counts so that the run after an alignment lands is
the next report. To check `main` at every push instead, add `"main"` to the workflow's `push.branches` and drop its
`schedule`.

When such a run reports new differences, `file-task.mjs` files one Orbit task under the project for an agent to
align the Mac. The task carries:

- the report and the drifted pages' pictures (web | Mac now, accepted | now) as attachments;
- the push's web commits and files;
- each page's Swift files (`swift` in `../harness/pages.mjs`, beside `SHARED_SWIFT`);
- the steps to finish: align, re-run on a probe branch, accept the new shots, re-run clean.

Only drift where the web side changed is filed ("web changed, Mac did not follow" or "both changed"). A page whose
Mac alone changed is listed in the job summary and in `report.md`, and nobody is filed for it: that is what a landed
Mac alignment leaves behind, so **a Mac alignment task re-accepts the Mac shots for the pages it touched**
(`compare.mjs --accept`, then commit `parity/baseline/`), and the baseline stays current. A page an open parity
task already covers (label `parity:<page>`) is left to that task. The workflow's `env` names
the project and the workspace. The repository secret `ORBIT_PARITY_TOKEN` is a personal access token with
`tasks:read` and `tasks:write` for all workspaces. A token confined to one workspace is refused on the attachment,
task-list and project-task routes.

On a probe branch the step only prints, in order, every request it would send (`--dry-run`, token left out). On a
`probe/macos-web-parity-filer-*` branch, once the secret exists, it files the task for real, held from running and
labelled `parity-probe` (`--probe`), so the whole path can be shown without an agent picking it up. Cancel that task
afterwards. Locally: `node parity/file-task.mjs --report <report dir> --dry-run`.

## What it compares

Each page, size and client is compared with its own accepted shot. Web and Mac pictures differ by design, and the
owner accepted those differences on the signed-off board. A change against the accepted shot is new drift, and
the verdict for each page and size says which client moved:

- **web changed, Mac did not follow**: the Mac has to be aligned to the new web.
- **Mac changed, web did not**: the Mac moved away from the accepted state.
- **both changed**: someone has to compare the two, then accept the new shots.

- **Pixels.** A pixel counts as changed only when (a) no pixel within one point of it on the other picture is
  close in colour (40 of 255 per channel), in both directions, and (b) the two pictures blurred over 3×3 still
  differ there by more than 24. Font antialiasing and text drawn half a point off therefore don't count. Changed
  pixels are grouped on an 8-point grid into regions. A region is dropped when it matches once the new picture is
  shifted by up to one pixel, or by half a pixel (resampled): the same content, moved by a fraction of a point (for
  example, the Mac's centred "Drive chat is not available on this server", whose column width rounds differently
  from run to run). The report lists the regions it dropped this way. Each remaining region is reported with its box in points and its zone: sidebar,
  page head (the top 80 pt of the panel) or page body.
- **Layout boxes (web).** `harness/web-shots.mjs` writes `<page>-<size>-web.boxes.json` beside each picture.
  It lists every visible element that has its own words or is a control, with its box, colours, type, corner
  radius and border. An element's words are recorded up to 2,000 characters. The check matches these with the
  accepted boxes, so a region also names the element that moved, resized, changed colour or type, changed its words,
  appeared or went away. The report shortens long words: changed words are shown with the text around the change.
- **Text lines (Mac).** In-process accessibility returns nothing for SwiftUI's views on a CI Mac (run
  46779490674). Instead, `ocr.swift` reads each Mac picture's lines of text with Vision, for this run's pictures
  and for the accepted ones. A Mac region then names the line that moved, changed its words, appeared or went
  away. Colours and type come from the pixels alone.
- **Time.** `check.sh` sets the host clock to `baseline.json`'s `clock` just before seeding: 08:19 UTC on
  2026-12-02, the minute the signed-off run seeded. Seeded dates and clock times therefore read as they do on
  the board. Run-to-run time is still masked: every web element and Mac text line whose words are a time
  ("2m ago", "8:19 AM"). So are the rectangles in `baseline.json`'s `masks`: the Mac sidebar's progress spinner,
  the web sidebar's pulsing project dot, and the spinning ring of the Feishu page's first step.

## The baseline

- `baseline.json` → `accepted`: the signed-off board's 51 remaining differences (`../final.html`), less the 10 the
  second alignment pass (task 357cgCLF) fixed and plus the 9 it left; the third pass (task 357xOBtu) fixed four of
  those and added the Drive head's gear, so 47; the Following alignment task (357y9fs9) found six older Following
  differences, so 53, listed in the report under their page; later tasks added the rows they left, and the
  Following cards task (3589zuCV) added the pages `following-active`, `following-attention` and
  `following-history` with the two differences left on them; the title bar offset task (3589zy4O) marked the three
  "about 5 pt low" rows fixed, added the five other pages it moved up to the web's first line (the project page,
  Drive, Scheduled, Wiki, Machines) as fixed, and added the four differences it left (the tighter spacing under the
  first line on Projects, Wiki and Machines, and the presses the title bar band takes); the title bar leftovers task
  (358Op81Y) marked those four fixed and added the first rows it moved below the band on Projects, the project page,
  the Wiki and Drive, accepted by the owner's ruling E. The Files-style Drive task (358hsWIs) retired the Drive head's gear
  row for the status bar and the storage pill (owner's ruling of 2026-12-04, `../../drive-mac-android-files-native`),
  re-accepted `drive` and the Settings pages whose sidebar gained Storage, and added the pages `settings-storage`,
  `settings-storage-trash` and `drive-full`, shot after a late seed (`../harness/seed-storage.mjs`). The task panel task (358ZIbjt) added the pages `task-panel-run-card` (with 1800×1000, where the web docks the run card), `task-panel-over`, `task-panel-project` and `task-panel-failed`, shot after `../harness/seed-task-panel.mjs`, with rows G–J of the owner's ruling of 2026-12-04 fixed and the three differences it left awaiting a ruling. A row the owner rejects gets
  `"status": "rejected by the owner"`. It is then reported as a known difference still to fix. A row the owner
  accepted for now carries its ruling (`"accepted by the owner 2026-12-02, needs OrbitKit"`), and a row still waiting
  for one says so (`"open: awaiting the owner’s ruling"`).
  The Following pages, their pictures and their rows left on 2026-12-30: neither client has the page any more.
  Tasks: Batches and the Mac's Settings: Updates left the same way on 2027-01-01.
- Accepted pictures: `baseline/<page>-<size>-<side>.png` when present, otherwise the signed-off board's
  `../shots/final/`. The web's accepted layout boxes are in `baseline/` (from run 46850532710 at the signed-off
  code, whose web pictures matched the board's). The Mac's are read from the accepted pictures on every run.
- After an intended change (for example, the web changed and the Mac was aligned to it), accept the run's shots
  for those pages: `node parity/compare.mjs --accept --shots <run's shots dir> --pages <keys>`, then commit
  `parity/baseline/`. `--boxes-only` takes only the web's layout boxes.
