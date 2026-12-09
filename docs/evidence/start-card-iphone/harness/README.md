# iPhone start-card shots from a real apiserver

Pictures of the real iPhone views of "Start this project?" (docs/design/start-card-system.md, compact layout),
read from a real apiserver the seed fills through the server's own doors and services. Built for the task
"iOS (iPhone): the start card follows the system".

## Run it on CI

The Orbit Mac mini has no GUI session, so the simulator runs on a GitHub macOS runner. `workflow.yml` is not a
workflow of the repository; push it on a probe branch:

```bash
# from a checkout at the commit to shoot
GIT_INDEX_FILE=/tmp/probe.index git read-tree HEAD
blob=$(git hash-object -w docs/evidence/start-card-iphone/harness/workflow.yml)
GIT_INDEX_FILE=/tmp/probe.index git update-index --add --cacheinfo 100644,$blob,.github/workflows/start-card-iphone.yml
commit=$(git commit-tree $(GIT_INDEX_FILE=/tmp/probe.index git write-tree) -p HEAD -m "probe: iPhone start card shots")
git push -f origin $commit:refs/heads/probe/start-card-iphone-shots-<n>     # a new <n> for each run
gh run download <run id> -n start-card-iphone-shots -D <dir>
```

Delete the probe branch afterwards.

## What runs (`run.sh`)

1. Builds the apiserver (`npm ci`, shared, Prisma, `dist`).
2. `stack.sh`: PostgreSQL, every migration, the apiserver from `dist`, then `seed.mjs`; `keep-online.mjs` keeps the
   machine online while the shots are taken.
3. The shots app (`project.yml`, XcodeGen): the iOS app's own shell and shared sources with `ios/StartShotsApp.swift`
   in place of `OrbitiOSApp.swift`. It signs in through the app's own login and opens one coordinator conversation.
4. `UITests/StartCardShotTests.swift` drives it on an iPhone Pro simulator and photographs:
   `01-conversation-preview`, `02-review-top`, `03-plan-7-fitted` (and `03b-plan-7-fitted-foot`), `04-plan-21-preview` (and
   `04b-plan-21-full-screen`), `05-setting-open` (Merge check, with its Times out after field), `05c-automatic-sentence`,
   `06-stale-preview`, `07-stale-review`, and the request opened from the project's own page (`-shots.project`):
   `08a-project-page-start-row`, `08-project-page-requested-review` (no Chat about this).
   The stale pair is made the way it happens: the test adds a task to the project at the owner's door while the
   card is on screen, and the review re-reads as it opens.
5. After the walk, each project's `GET /projects/:id/open-items` is saved beside the shots.

## The dataset (`seed.mjs`)

Owner `alex@example.com`; one online machine and one agent `orbit` with a repository. Three unstarted projects,
each opened with a coordinator conversation (`POST /projects` with `workspaceId`), given one coordinator turn,
its plan filed as tasks with dependencies at the owner's doors, and its start request filed by
`ProjectOpenItemService.requestStart` — the service `project_request_start` calls, ready check included:

- **p7** "Runner disconnects keep their work": 7 criteria, the board's 7-task plan, a merge check suggested.
- **p21** "Orbit Cloud sandboxes v1": 10 criteria, the board's 21-task plan (eleven levels, up to four wide).
- **stale** "Spool retention follow-up": 3 criteria, 3 tasks in a row.
- **own** "Machine page uptime line": 2 criteria, 2 tasks, no start request (the owner's own Start…; the macOS
  harness opens it).
