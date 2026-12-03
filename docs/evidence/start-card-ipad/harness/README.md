# iPad start-card shots from a real apiserver

Pictures of the real iPadOS views of "Start this project?" (docs/design/start-card-system.md, regular and wide
layouts), read from a real apiserver the seed fills through the server's own doors and services. Built for the
task "iPadOS: regular and wide layouts by sheet width", from the iPhone harness
([`docs/evidence/start-card-iphone/harness`](../../start-card-iphone/harness/README.md)): `stack.sh`,
`keep-online.mjs` and `Info.plist` are copies, `seed.mjs` adds one project.

## Run it on CI

```bash
# from a checkout at the commit to shoot
GIT_INDEX_FILE=/tmp/probe.index git read-tree HEAD
blob=$(git hash-object -w docs/evidence/start-card-ipad/harness/workflow.yml)
GIT_INDEX_FILE=/tmp/probe.index git update-index --add --cacheinfo 100644,$blob,.github/workflows/start-card-ipad.yml
commit=$(git commit-tree $(GIT_INDEX_FILE=/tmp/probe.index git write-tree) -p HEAD -m "probe: iPad start card shots")
git push -f origin $commit:refs/heads/probe/start-card-ipad-shots-<n>     # a new <n> for each run
gh run download <run id> -n start-card-ipad-shots -D <dir>
```

Delete the probe branch afterwards.

## What runs (`run.sh`)

1. Builds the apiserver, starts PostgreSQL and the apiserver, seeds it (`stack.sh`, `seed.mjs`).
2. The shots app (`project.yml`, XcodeGen, iPad only): the iOS app's shared sources and shells with
   `ios/StartShotsApp.swift` in place of `OrbitiOSApp.swift`, which draws the split (`MainView`) on a
   regular-width window as the app's `RootView` does.
3. `UITests/StartCardIPadShotTests.swift` on the 13-inch iPad Pro simulator (window 1032 × 1376 pt), turned
   before each launch:
   - portrait (sheet 820 wide, regular): `P-01-conversation-preview`, `P-02-review-top`, `P-03-plan-7-fitted`,
     `P-04-plan-21-fitted` (and `P-04b-…-foot`), `P-05-plan-wide-preview` (and `P-05b-…-full-screen`);
   - landscape (sheet 1320 wide, wide): `L-01-conversation-preview`, `L-02-review-7-fitted`,
     `L-03-review-21-fitted`, `L-04-review-wide-pannable`, `L-04b-pannable-panned`, `L-04c-pannable-fit`,
     `L-04d-full-screen`;
   - turned with the review open: `T-01-turned-to-landscape`, `T-02-turned-back-to-portrait`.

   Each walk's notes (`*-notes.txt`) give the frames the layout drew: the sheet's badge and Close, and the plan's
   head against the decision's (under it in one column, beside it in two), which the test asserts.

## The dataset (`seed.mjs`)

As the iPhone harness's p7, p21 and stale, and:

- **pw** "Runner fleet health checks": 4 criteria, 9 tasks — W0, then W1–W7 side by side, then W8. Seven side by
  side (1276 pt) are wider than either iPad plan column draws at the fit scale 0.7, so it is the pannable graph in
  the wide layout and the fixed-height preview in the regular one. The board's 21-task plan (four side by side,
  736 pt) fits both iPad columns at 0.7 or better and is drawn whole: the width decides, not the count (section 4).
