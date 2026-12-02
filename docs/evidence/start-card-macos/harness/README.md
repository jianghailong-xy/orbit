# macOS start-card shots from a real apiserver

Pictures of the real Mac start sheets over the project page (docs/design/start-card-system.md, sections 6 and 8),
read from a real apiserver seeded by the iPhone harness's `stack.sh` and `seed.mjs`
([`docs/evidence/start-card-iphone/harness`](../../start-card-iphone/harness/README.md)). Built for the task
"Apple start card: apply the settled rules on iPhone, iPad and Mac".

## Run it on CI

The Orbit Mac mini has no GUI session, so the app runs on a GitHub macOS runner:

```bash
# from a checkout at the commit to shoot
GIT_INDEX_FILE=/tmp/probe.index git read-tree HEAD
blob=$(git hash-object -w docs/evidence/start-card-macos/harness/workflow.yml)
GIT_INDEX_FILE=/tmp/probe.index git update-index --add --cacheinfo 100644,$blob,.github/workflows/start-card-macos.yml
commit=$(git commit-tree $(GIT_INDEX_FILE=/tmp/probe.index git write-tree) -p HEAD -m "probe: macOS start card shots")
git push -f origin $commit:refs/heads/probe/start-card-macos-shots-<n>     # a new <n> for each run
gh run download <run id> -n start-card-macos-shots -D <dir>
```

Delete the probe branch afterwards.

## What runs (`run.sh`)

1. Builds the apiserver and `StartShot` (`build-shot.sh`): OrbitApp's own sources minus its `@main`, with an
   in-memory token store, and `StartShot.swift`. Two lines of the copy change: the project page's sheet and the
   project sessions page's start sheet take their first value from `SHOT_PAGE_SHEET` / `SHOT_SESSION_START`, so a
   launch opens the sheet its button opens. The sheets themselves are the app's.
2. Starts PostgreSQL and the apiserver and seeds it (the iPhone harness's `stack.sh`).
3. Sets the runner's display to 1920 × 1080 (it starts at 1024 × 768, and AppKit keeps a resizable sheet on its
   screen), then runs `StartShot` four times — each sheet over a 1440 × 900 window and over a 900 × 800 one
   (`SHOT_WINDOW`) — each signed in through `AppModel.login()`, pictures drawn by the windows themselves
   (`cacheDisplay`, the sheet composited over its window):
   - `owner`: the project page of **own** (no start request), its Start… sheet: `M-01-owner-start-sheet-<window>`;
   - `requested`: the sessions page of **p7** (the coordinator asked), its Review and start sheet:
     `M-02-project-page-requested-review-<window>`.

   Each run writes `results-<mode>-<window>.txt`: the sheet opened at the width `StartProject.reviewSheetSize`
   gives over its window (1320 over 1440 × 900, 820 over 900 × 800), in the layout that width takes (wide, two
   columns; regular, one column), no taller than 820 nor than its window leaves, and resizable. It also tries to read the sheet's
   accessibility tree in process (`*-tree.txt`) and, where that is readable, asserts one title, one Close on the
   header's row, no window toolbar on the sheet, no Chat about this and Start the project there. On the GitHub Mac
   the tree comes back without labels (no accessibility client attached), so the pictures are the record.
