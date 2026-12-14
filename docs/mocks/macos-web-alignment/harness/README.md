# Board harness: Mac and web shots from one real apiserver

Takes every board page (`pages.mjs`) on the web and on the native Mac app at 1100×720 and 1600×1000, from one
dataset seeded into a real apiserver. Built for the gap inventory board (`../index.html`). The parity check
(`../parity/`, workflow `macos-web-parity.yml`) runs it and compares the pictures with the signed-off baseline.

## Run it on CI (the usual way)

The Orbit Mac mini has no GUI session, so the pictures are taken on a GitHub macos-15 runner. `board.workflow.yml`
is not a workflow of the repository; push it on a probe branch:

```bash
# from a checkout at the commit to shoot
GIT_INDEX_FILE=/tmp/probe.index git read-tree HEAD
blob=$(git hash-object -w docs/mocks/macos-web-alignment/harness/board.workflow.yml)
GIT_INDEX_FILE=/tmp/probe.index git update-index --add --cacheinfo 100644,$blob,.github/workflows/macos-web-board.yml
commit=$(git commit-tree $(GIT_INDEX_FILE=/tmp/probe.index git write-tree) -p HEAD -m "probe: board shots")
git push -f origin $commit:refs/heads/probe/macos-web-board-<n>     # a new <n> for each run
gh run download <run id> -n macos-web-board-shots -D <dir>           # 44 PNGs + logs + seed.json
```

Delete the probe branch afterwards. One run takes about 25 minutes (npm ci, apiserver and web builds, the Xcode
build of the harness app, then about two minutes of shots).

## What runs (`run.sh`)

1. Builds the apiserver, the web (`vite build`) and the Mac harness app (`mac/project.yml`, XcodeGen).
2. `stack.sh`: PostgreSQL (Homebrew on the Mac, Docker on Linux), every migration, the apiserver from `dist`, then
   `seed.mjs`. `keep-online.mjs` keeps the two online machines' heartbeat fresh while the shots are taken.
3. `web-serve.mjs` serves the built web with `/api` proxied to the apiserver (what the web image's nginx does).
4. The Mac app (`mac/BoardShotsApp.swift`): the Mac app's own shared sources with this file in place of
   `OrbitApp.swift`. It signs in through the app's own login, opens each page through `AppModel`, sizes the window
   (title bar and toolbar included) and writes the window's own image to `<page>-<size>-mac.png`. AppKit's
   constraint that keeps a titled window on screen is turned off, because the runner's screen is 1024×768.
5. `web-shots.mjs`: Playwright Chromium signs in with the owner's token, opens each page's address and writes
   `<page>-<size>-web.png` at the Mac window's pixel scale (1x on the runner).

6. The Following cards (`pages.mjs` `FOLLOWING_CARD_PAGES`: `following-active`, `following-attention`,
   `following-history`), last. `seed-following-cards.mjs` adds their watches only now, so every picture above is
   of the board's dataset alone: a watch over five targets, conditions in the newer grammars (a quorum, progress
   marks, a stall, a quiet job, a session that finished all its work), one that was stopped, one that expired
   unheard, one that lost a target and one that lost them all. Then the Mac app is started again for those three
   pages (it presses the page's tabs), and the web is shot at their addresses (`?tab=`). `following-more` also
   presses the first card's "+N more", which unfolds the card's details in place.
7. The Following states (`pages.mjs` `FOLLOWING_STATE_PAGES`), last of all. `seed-following-states.mjs` adds a watch
   that resumes a session, a notification whose delivery is retrying, a wake refused because its session was moved to
   Completed (not delivered) and a wake the owner withdrew from its session's queue. Their pages show the tab each
   lands on, some with every on-screen Details pressed, and the three tabs in dark mode (`dark`: the web's browser
   prefers dark; the Mac harness draws its window dark). The Mac harness finds "+N more" and Details by their words
   on the window's own picture (Vision) and clicks them, the lowest first.
8. The task panel states (`pages.mjs` `TASK_PANEL_PAGES`), after every other page. `seed-task-panel.mjs` adds a
   running task of the Checkout v2 project with two runs (an older finished one and a live one that never
   completes), a failed task with one run and its disagreeing acceptance round, and a live watch on the running
   task. The pages: the live run's conversation with the task open beside it (shot at the 1800×1000 size the page
   adds, so the web's 1640 px dock breakpoint is covered), the panel over the Tasks list, a task's own address, and
   the failed task's panel.

## The dataset (`seed.mjs`)

Owner `alex@example.com`; machines mac-studio and build-linux (online) and travel-laptop (offline); workspaces
storefront-web, payments-api, docs-site; seven sessions whose transcripts go through the server's own claim, inbox,
`/events` and `/turn-complete` (one has a question card, a task-create card, a plan and Orbit link chips); project
"Checkout v2" with five tasks and six tasks outside it; wiki space "Storefront" with three topics and five entries;
Drive folders Designs and Reports with five files; three schedules (one paused); four watches (one already fired).
What a person could make goes through HTTP with the owner's token; what only a runner or an agent writes uses the
apiserver's own services from `src/apiserver/dist`, or (runners, schedules, wiki entries) the tables those write.

## Locally (web only)

```bash
bash scripts/worktree-overlay.sh && (cd src/apiserver && npx tsc -p tsconfig.json) && (cd src/web && npx vite build)
PORT=38939 PG_PORT=38940 OUT=/tmp/board bash docs/mocks/macos-web-alignment/harness/stack.sh      # Docker postgres
API=http://127.0.0.1:38939 WEB_PORT=38941 node docs/mocks/macos-web-alignment/harness/web-serve.mjs
WEB=http://127.0.0.1:38941 SEED=/tmp/board/seed.json SHOTS=/tmp/shots node docs/mocks/macos-web-alignment/harness/web-shots.mjs
```

The board itself: copy a run's PNGs into `../shots/`, then `node board.mjs` (writes `../index.html` and renders
`../board/*.png`).
