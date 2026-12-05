# The probe that took the Automatic-off pictures — kept as a record

Task 358ua2IThCzByU1Gy3xOx (iOS and macOS: remove the project Automatic switch,
docs/mocks/all-projects-automatic). It ran from the push-triggered branch `probe/t6-auto-off-apple`,
deleted afterwards; `client.probe.yml` is the workflow that branch carried as
`.github/workflows/client.yml`, and the rest sat under `.ao-probe/`. Nothing here is built by this
repository. It is the Main branch probe (docs/evidence/project-main-branch-native/probe-harness) with a
new stub and new shot tests, and the iOS target's excludes brought up to src/ios/project.yml's.

`stub.py` answers as a server that sends no `coordinatorEnabled` on a project read and no `automatic`
on a start request or a started record. `AutoOffShotTests` launches the iPhone app's `CompactShell` and
the Mac app's `MainView`, light (`-probe.dark` absent) and dark, and photographs:

| Project | State | Board frame |
|---|---|---|
| P1 Payments gateway rollout | started, project branch, merge check | How it runs: summary headline `A project branch · …` over `3 tasks at a time`, the Coordinator row (① ②) |
| P6 Billing emails | started, directly into master | headline `Directly into master`, the main line's Coordinator sentence (① ②) |
| P3 Checkout redesign | started, project branch, no merge check | the amber `No merge check: …` warning (④) |
| P4 Docs site | started, no repository | headline `Not code` (②) |
| P2 Refund service | not started, no coordinator, nobody asked | the owner's Start…: the coordinator's sentence, `This project has no coordinator yet…`, Comes to you, the not-asked footnote; Start's body carries no `automatic`, and the started record draws How it runs (③) |
| P5 Ledger export, conversation C5 | its coordinator asked to start | the request's card: the asked footnote; Start's body answers I5 and carries no `automatic` (③) |

Each frame asserts there is no switch, checkbox or text named `Automatic` on screen.
