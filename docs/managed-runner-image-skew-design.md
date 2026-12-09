# Design proposal: one runner image across apiservers during a deploy

Status: implemented and lab-tested, 2026-12-02 (record: docs/managed-runner-design.md, "Implementation record: one runner image across apiservers"; lab report: S7, file 357F8FDwjhxjW8REXzgeN). The implementation plan is
[managed-runner-image-skew-plan.md](managed-runner-image-skew-plan.md). Revision 2 takes in a review by Claude Fable
5.2 (summarised under "Review" at the end).

## The incident

On 2026-11-30 a two-stage deploy moved the hosted runners' profile from one runner image to beta.115
(`sha256:9ed83058…`). Production's deploy log records it as finished at 12:31:34Z (`0e328b6e`). The image roll started
at about 12:30:19Z; the "Orbit Cloud" runner's Pod was removed at 12:30:47Z, and at 12:30:58Z the manager created its
next Pod on beta.115. The single-Pod admission guard refused it:

```
admission webhook "pods.managed-runner.orbit.dev" denied the request: orbit-cloud-runner-admission:
NOT_THE_TEMPLATE: the Pod is not the managed runner template: a container does not run the pinned runner image
```

The runner went FAILED. It is retried by itself only once work waits for it, or when the owner presses Retry. Two other
runners rolled 11 and 17 seconds later were admitted. RBAC, credentials and the cluster were fine (k3s journal on
`orbit-ws03`; the production row and logs). Commit `75ef1eac92` makes such a refusal read as an admission refusal
rather than a permissions problem. This proposal is about why the refusal happened.

Which process created the Pod and which one answered the webhook is inferred, not proven. The old apiserver's log went
with its container at the next deploy. Only the mechanism below fits the refusal and the admissions seconds later.

## Why it happened

The Pod and the decision on it came from two apiserver processes that pinned different images.

- **The pin is per process.** `runner.image` is read from `profile.json` once, when the process starts
  (`managed-runner-runtime.ts`, `createManagedRunnerRuntime`). The manager builds the Pod from it
  (`managed-runner-resources.ts`, `buildManagedPod`). The backend calls a READY runner's image "previous" when any
  container differs from the same field (`kubernetes-backend.ts`), and the manager rolls it once it is idle
  (`managed-runner-manager.ts`, `rollPreviousImage`). The guard refuses any container whose image is not the pin of the
  process that answers the webhook (`managed-runner-admission.ts`, `templateProblem`).
- **A deploy runs two processes with different pins.** `deploy-stage.sh` writes the new `runner.image` into the
  profile, then `replace_without_a_gap` starts `apiserver-next` (new pin) beside `apiserver` (old pin). It points the
  web gateway at `-next` once it is healthy, stops `apiserver`, recreates it, points the gateway back and removes
  `-next`. Every process starts its `ManagedRunnerWorker` in `onModuleInit` (`managed-runner.service.ts`), so `-next`
  manages runners before it is healthy and before the gateway points at it. The old process stops its worker only in
  `onModuleDestroy`, after the HTTP drain (`graceful-stop.ts`), so it manages runners after the gateway has left it.
- **The webhook goes to whichever process the gateway points at.** The cluster calls
  `https://orbitd.io/api/managed-runner/admission` (docs/managed-runner-k3s-xfs-deployment.md), which goes through the
  web gateway to one of the two processes. A Pod made by one process can be judged by the other.

So during the overlap these can happen:

1. The new process rolls a runner onto the new image while the gateway still points at the old process. The old guard
   refuses the Pod. This is what happened on 2026-11-30.
2. The old process wakes or restarts a runner on the old image after the gateway has moved to `-next`, until its worker
   stops. The new guard refuses it.
3. The old process sees a Pod the new one just made as being on a "previous image" (relative to its own pin) and rolls
   it back once it is idle. Each roll is a drain and a cold start for the owner. Then the new process rolls it forward
   again. The overlap is short, so this is rare, but nothing prevents it.

The window runs from `-next` starting its worker until the old process's worker stops, at the end of its graceful stop.
The recreated `apiserver` then runs beside `-next`, but both pin the new image, so that part is harmless.

## Goals

- During and after a deploy, no process makes a Pod, or starts a roll, on an image that another live process would
  refuse or roll back.
- A runner that meets the overlap waits it out. It does not fail, spends no attempt, and is not failed by its startup
  deadline.
- The first deploy that carries the change, when the old process knows nothing of it, is covered as far as it can be,
  and what is left open is stated.
- One apiserver with no deploy in flight behaves as today.

Not goals: changing the guard's trust model or how the deploy hands over.

## Proposal

Two parts. Part 1 is the rule that stops a process acting while the processes disagree. Part 2 covers what part 1
cannot: a process from before the change, which does not run the rule.

### Part 1: processes agree before they make a Pod or start a roll

**Each process says its pin.** A new nullable column, `apiserver_process.runner_image`, is written with the row's
existing report: at start and every 10 s (`runners/runner-presence.ts`, `writeReport`; `APISERVER_PROCESS_REPORT_EVERY_MS`).
Its value is one of:
- the profile's `runner.image` on the Kubernetes backend;
- `none` on the Docker backend, or with a remote-host profile (`runner.image: "channel"`), where the admission guard
  does not apply;
- `off` when managed runners are switched off or the profile is invalid. Such a process answers the webhook 404 or
  503 (`managed-runner-admission.controller.ts`), and under `failurePolicy: Fail` that refuses every Pod while the
  gateway points at it. So `off` counts as a disagreement, not as absent.

A row with NULL is a process from before the change: its pin is unknown and it counts as a disagreement.

**Who is live.** A process is live while it holds the advisory lock every process holds while it is connected (the
`connected` read in `runner-presence.ts`, `otherProcesses`). Row age is not used, for two reasons:
- a process whose pool is too busy to write its row is still connected, still running its manager and guard, and
  must not drop out;
- Postgres releases the lock as soon as a process stops or its connection goes, so the others do not wait out
  `APISERVER_PROCESS_QUIET_AFTER_MS` (30 s) after a clean stop. A process cut off from the database cannot take a
  mapping's lease or read a reservation, so it can neither create a Pod nor admit one.

**The rule.** A process may do either of these only while every live process pins the same image as it does:
- create a Pod. The only Pod create is in `starting()` (`managed-runner-manager.ts`). The check goes immediately
  before `requireInstanceGuard` and `beginOperation('CREATE_POD')`, read fresh for that create, not once per pass. A
  pass may visit 50 mappings with Kubernetes calls between them, so a per-pass read could be stale.
- start an image roll (`rollPreviousImage`, `rollWhenIdle`), also read fresh, just before the roll is written.

**While they disagree:**
- *Creating.* The mapping stays in STARTING and waits. It is written as `volumeInUse` writes its wait: a `waitReason`
  of `RUNNER_IMAGE_SKEW`, keeping the restart reason it carries, with `startupDeadlineAt: null`, so `waitWithin` cannot
  fail it STARTUP_TIMEOUT. No attempt is spent, and `nextAttemptAt` stays empty, so the next pass looks at it again.
  When the processes agree, the wait ends as the `VOLUME_IN_USE` one does: the restart reason comes back
  (`restartReason`) and the deadline starts fresh. The owner reads "A new version of Orbit is being deployed, so this
  runner starts once it is in place." (not retryable). `waitForRoom` is not reused: it sets `nextAttemptAt` to the
  capacity retry and ends through `ROOM_WAITS`.
- *Rolling.* `rollPreviousImage` and `rollWhenIdle` return null, and nothing is written. A READY, working runner gets
  no reason; the next idle pass tries again.
- *Logging.* One warn line when a mapping enters the wait, naming the disagreeing processes and their pins. If the
  processes still disagree after 10 minutes, one error line per process per hour: a deploy that failed halfway leaves
  `-next` running on purpose (`deploy-stage.sh`), and then every wake, restart and roll would wait without bound.

### Part 2: the new guard also admits the image it replaces

Part 1 runs only in processes that have it. On the first deploy that carries it, the old process creates on its pin
after the gateway has moved to `-next`, and the new guard refuses it (case 2), until the old worker stops.

So the deploy also writes the image it replaces into the profile, as `runner.previousImage`, in the same rename as
`runner.image` (`deploy-stage.sh` already holds it as `MR_FROM`). The guard admits a Pod whose every container runs
either image. The manager still makes Pods only from `runner.image`, and the trust stays in the profile file. The next
deploy replaces `runner.previousImage`, so at most one older image is admitted at a time.

This closes case 2 for an old-code process on the first deploy. Case 1 is closed by part 1 on the new side, and case 3
by part 1 in the new process; the old process can still roll back once, on the first deploy only.

### What stays open

- **A rollback to an image that is neither pinned nor previous.** The guard admits the pinned image and
  `runner.previousImage` only. A rollback two releases back, or to any other digest, makes Pods the running guard refuses
  (the 2026-11-30 refusal). Since commit `75ef1eac92` it reads as an admission refusal and is retried while work waits,
  but nothing here makes it succeed. The earlier worry that an old process's guard judges a rollback Pod was not
  reachable in the S7 lab: on a rollback the gate kept `-next` from creating anything while the old process lived, so
  every rollback Pod was judged by the newer guard. A rollback to the release just before is covered and was admitted.
- **Docker's roll flap (F3).** Rolling back and forth also happens on Docker, with a pinned local image ID
  (`docker-backend.ts:168,284`). The Docker backend reports no peers' image to the rule, so this case is not covered.
- **The lock-blip window (F9).** Liveness is the advisory lock alone. A process whose coordination connection drops is
  invisible until its next 5 s poll reconnects, while it still serves the webhook; a new process is invisible until its
  first connect. Each actor checks its peers before acting, so the new process's own invisibility is harmless. What
  remains is a blip on the process the gateway points at during the roughly one-minute overlap: it reproduces the refusal
  once, and the retry absorbs it. The S7 lab did not provoke it.

## Options considered

### B. Treat the guard's image refusal as transient

Read a `NOT_THE_TEMPLATE` refusal that names the image as a backoff that spends no attempt, as an unreachable cluster
does. It is cheap, and a retry is admitted once the gateway points at a process with the matching pin. But it works by
retrying until the timing lines up, it does not prevent case 3, and it blurs a refusal that should stop the manager,
such as a Pod someone altered by hand. Not chosen. It could later be added as a safety net.

### C. The guard admits the image the manager reserved

The manager already reserves a generation before it creates a Pod, and the guard admits only the reserved one, read
from the database (`managed-runner-admission.ts`). The manager could also write the image into the reservation, and the
guard could admit it. The guard's authority is already the database for identity. What C adds is that any database
writer could choose the image a runner's volume is mounted into, where today only the profile file can. That widens
what a database compromise reaches. C also does not prevent case 3. Not chosen.

### D. The deploy pauses the managers

`deploy-stage.sh` could set a "deploy in progress" flag that every manager reads, and clear it after the handover. That
couples the deploy script to the manager's state, it needs a stale-flag rule for a deploy that dies halfway, and it
does nothing for a manual `docker compose up`. Not chosen.

## Plan

1. Migration: `apiserver_process.runner_image text NULL`, written by `writeReport` with the value above.
   → verify: a pg spec reads the row of a process with a Kubernetes profile, a Docker profile, a remote-host profile,
   the feature off and an invalid profile.
2. `runnerImageAgreement(prisma, image)`: the processes holding their lock, their pins, and whether they agree.
   → verify: pg cases for agreed, NULL, `off`, `none`, a quiet row whose process holds its lock, and a fresh row whose
   process has let its lock go.
3. Gate the create in `starting()` and the roll start, with the wait and logging above; add `RUNNER_IMAGE_SKEW` to the
   reason table and the shared state fixture as a waking state. → verify, in pg specs with two managers on one
   database, each with its own profile:
   - a mapping already in STARTING when a peer with another pin appears does not create; its deadline is nulled and it
     is not failed STARTUP_TIMEOUT; once the peer is gone, the reason is cleared, the restart reason comes back and a
     fresh deadline starts;
   - the attempt count and restart reason are unchanged across the wait;
   - a READY runner on a previous image is not rolled while a peer disagrees, and gets no reason written;
   - the old one does not roll the new one's Pod back;
   - a peer that is quiet but still holds its lock still holds creates; one that stops is out at once;
   - a peer whose row is NULL holds the new side's creates; the spec also shows the NULL peer itself creating, as an
     old binary would, to state what part 1 alone leaves open;
   - one process alone behaves as today (the existing image-roll specs pass unchanged).
4. `runner.previousImage`: profile field, written by `deploy-stage.sh` in the same rename, admitted by the guard.
   → verify: guard unit cases (the current image, the previous one, a third refused, a Pod mixing two refused); a
   deploy-stage test that the field is written with `runner.image` and replaced by the next deploy.
5. Lab, on the k3s lab with a gapless two-stage deploy that changes `runner.image`:
   - an idle runner rolls once, after the old process's worker stops, with no admission refusal in the k3s journal;
   - a wake timed between the handover and the old process's stop (case 2) is admitted;
   - a rollback deploy, to observe and record what it does.
6. Implementation record in docs/managed-runner-design.md.

## Review

Claude Fable 5.2 reviewed revision 1 (verdict: sound with changes). Its findings and what revision 2 did with them:

| # | Finding | Revision 2 |
| --- | --- | --- |
| 1 | The first deploy and a rollback are not closed: an old-code process does not run the rule. | Part 2 (`runner.previousImage`) closes the first deploy's case 2. The rollback is stated as open. |
| 2 | The gate's places were wrong: the only Pod create is in `starting()`. | The gate is in `starting()`, before the guard probe and `CREATE_POD`. |
| 3 | The startup deadline is already running at the gate and would fail the wait; `waitForRoom` does not fit. | The wait follows `volumeInUse`: the deadline is nulled, then restored with the restart reason. |
| 4 | A roll gate that writes a reason would mark a READY runner. | The roll gate returns null and writes nothing. |
| 5 | Liveness by row age alone fails open when a process cannot write its row. | A process is live while it holds its advisory lock; row age is not used, so a clean stop is also noticed at once. |
| 6 | One read per pass can be stale. | Read fresh before each create and each roll start. |
| 7 | A deploy that fails halfway turns into an unbounded, silent hold. | An error line after 10 minutes, once per process per hour; named under the wait. |
| 8 | `none` for a feature-off process hides a guard that refuses everything. | `off` is a disagreement; `none` only for Docker and remote-host profiles. |
| 9 | C's objection was overstated; the profile-carried previous image was missed. | C's objection restated; the previous image is part 2. |
| 10 | The test list missed the STARTING wait, deadline, READY, lock and lab cases. | Added to steps 3 to 5. |
| 11 | The timeline and the window were off; the single-apiserver claim was too strong. | The timeline and the window (to the old worker's stop) are corrected. With liveness by lock, a single apiserver's restart holds nothing, so that claim stands. |

The review also asked whether the wiki worker writes an `apiserver_process` row, which would hold creates forever if
left unreplaced. It does not: `WikiWorkerModule` imports only `PrismaModule`, and `RunnerPresenceService` is the only
writer.
