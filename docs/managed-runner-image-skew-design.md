# Design proposal: one runner image across apiservers during a deploy

Status: proposal, 2026-12-01. Nothing here is implemented yet.

## The incident

On 2026-11-30 a two-stage deploy (12:31:34Z, `0e328b6e`) moved the hosted runners' profile from one runner image to
beta.115 (`sha256:9ed83058…`). At 12:30:58Z the manager drained the "Orbit Cloud" runner for an image roll and created
its next Pod on beta.115. The single-Pod admission guard refused it:

```
admission webhook "pods.managed-runner.orbit.dev" denied the request: orbit-cloud-runner-admission:
NOT_THE_TEMPLATE: the Pod is not the managed runner template: a container does not run the pinned runner image
```

The runner went FAILED. It is retried by itself only once work waits for it, or when the owner presses Retry. Two other
runners rolled 11 and 17 seconds later were admitted. RBAC, credentials and the cluster were fine (k3s journal on
`orbit-ws03`; the production row and logs). Commit `96d9e266fb` makes such a refusal read as an admission refusal
rather than a permissions problem. This proposal is about why the refusal happened.

## Why it happened

The Pod and the decision on it came from two apiserver processes that pinned different images.

- **The pin is per process.** `runner.image` is read from `profile.json` once, when the process starts
  (`createManagedRunnerRuntime`). The manager builds the Pod from it (`buildManagedPod`). The manager also decides a
  READY runner is on a previous image, and rolls it, by comparing the Pod's image with the same field
  (`rollPreviousImage`, `backend.rollImage`). The guard refuses any container whose image is not the pin of the process
  that answers the webhook (`managed-runner-admission.ts`, `templateProblem`).
- **A deploy runs two processes with different pins.** `deploy-stage.sh` writes the new `runner.image` into the
  profile, then `replace_without_a_gap` starts `apiserver-next` (new pin) beside `apiserver` (old pin). It points the
  web gateway at `-next` once it is healthy, stops `apiserver`, recreates it, points the gateway back and removes
  `-next`. While both run, each runs its own `ManagedRunnerWorker`, which works any mapping whose lease it takes.
- **The webhook goes to whichever process the gateway points at.** The cluster calls
  `https://orbitd.io/api/managed-runner/admission`, which goes through the web gateway to one of the two processes. A
  Pod made by one process can be judged by the other.

So during the overlap these can happen:

1. The new process rolls a runner onto the new image while the gateway still points at the old process. The old guard
   refuses the Pod. This is what happened on 2026-11-30.
2. The old process wakes or restarts a runner on the old image after the gateway has moved to `-next`. The new guard
   refuses it.
3. The old process sees a Pod the new one just made as being on a "previous image" (relative to its own pin) and rolls
   it back once it is idle. Each roll is a drain and a cold start for the owner. Then the new process rolls it forward
   again. The overlap is short, so this is rare, but nothing prevents it.

The window is the overlap: from `-next` starting its worker until the old `apiserver` stops, then again while the
recreated `apiserver` runs beside `-next`. On 2026-11-30 the roll began about 75 s before the deploy finished.

## Goals

- During and after a deploy, no process makes a Pod, or starts a roll, on an image that another live process would
  refuse or roll back.
- A runner that meets the overlap waits it out. It does not fail, and it spends no attempt.
- It holds on the first deploy that carries the change, when the old process knows nothing of it.
- Nothing changes for a deployment with one apiserver and no deploy in flight.

Not goals: changing the guard's trust model, changing how the deploy hands over, or the Docker channel's own image check
(see Open questions).

## Options

### A. Processes agree before they make a Pod (recommended)

Each apiserver process records the runner image it pins in its own `apiserver_process` row (a new nullable column,
`runner_image`). The row is written when the process starts and with every report, every 10 s
(`APISERVER_PROCESS_REPORT_EVERY_MS`, `runners/runner-presence.ts`), which already writes `seen_at`. A process whose managed runners are off, or which runs the Docker backend, writes
`none`, and is ignored by the rule below.

Rule, in the manager, before any Pod create (`requested` → `provisioning`, a wake, a restart, an image roll's wake) and
before starting an image roll (`rollPreviousImage`, `rollWhenIdle`):

> Every live apiserver process pins the same image as this one.

A process is live when its row was written within `APISERVER_PROCESS_QUIET_AFTER_MS` (30 s, three reports), the line
that already calls a process quiet. A live row with `runner_image` NULL is a process from a
release before this change. Its pin is unknown, so it counts as a disagreement. This is what makes the first deploy
safe.

When the processes disagree, the manager neither creates nor rolls. The mapping waits in its current state with a new
reason, `RUNNER_IMAGE_SKEW` ("A new version of Orbit is being deployed, so this runner starts once it is in place.",
not retryable). No attempt is spent and no startup deadline runs. The mapping is looked at again on the next pass, and
the warning is logged once, as `waitForRoom` does. The guard is unchanged.

Why it covers all three cases: in (1) the new process sees the old one's row and waits. In (2) the old process sees
`-next`'s row (or a NULL from itself if it predates the change; then the new process's row disagrees with it) and
waits. In (3) neither process rolls while the other is live. Once the old process stops, its row stops being written
and leaves the live set within 30 s. The new process then goes on and the roll proceeds as today.

Costs: one column and migration, and one small query per pass (one per pass, not per mapping). A wake during a deploy
waits for the overlap plus up to 30 s. A process that hangs but still writes its row holds rolls and creates for as long
as it does; one that stops writing is out after 30 s.

### B. Treat the guard's image refusal as transient

Read a `NOT_THE_TEMPLATE` refusal that names the image as a short backoff (`backoff`, attempt spent), not a failure.
It is cheap, and the guard would admit a retry once the gateway points at the process with the matching pin. But it
works by retrying until the timing lines up. It does not prevent (3), and it spends attempts, so a long overlap can
still exhaust them into FAILED. It also blurs a guard refusal that should stop the manager, such as a Pod someone
altered by hand.

### C. The guard admits the image the manager reserved

The manager already reserves a generation before it creates a Pod, and the guard checks the reservation. The manager
could also write the image into the reservation, and the guard could admit that image when it is one of a set of
accepted images (the live processes' pins). This removes the guard's dependence on which process answers, but it moves
part of the guard's trust from the profile file to a database row. That is a change to the guard's trust model
(docs/managed-runner-design.md) that this incident does not need. It also does not prevent (3).

### D. The deploy pauses the managers

`deploy-stage.sh` could set a "deploy in progress" flag that every manager reads, and clear it after the handover. That
couples the deploy script to the manager's state, it needs a stale-flag rule for a deploy that dies halfway, and it
does nothing for a manual `docker compose up`.

## Recommendation

Option A. It removes the cause (two pins acting at once) rather than retrying past it. It also covers the rollback
ping-pong and the first deploy, and it reuses the liveness that `apiserver_process` already provides. B could be added
later as a safety net, but A alone meets the goals.

## Plan

1. Migration: `apiserver_process.runner_image text NULL`. The process writes it on start and with each heartbeat
   (`runner-presence.ts`): `profile.runner.image`, or `none` when managed runners are off or the backend is Docker.
   → verify: a pg spec reads the row of a started process with and without a profile.
2. A `runnerImageAgreement(prisma, image, now)` read in `managed-runner-manager.ts`, called once per pass, returning
   agreed or the disagreeing processes. → verify: unit cases for agreed, a NULL row, a stale row, a `none` row.
3. Gate every Pod create and the start of every image roll on it. On disagreement, wait with `RUNNER_IMAGE_SKEW`, with
   no attempt spent and no deadline started, logged once. Add the reason to the table and the shared state fixture as a
   waking state. → verify: pg specs with two managers on one database, each with its own profile:
   - neither creates while the other is live with another pin, and both go on once the other's row is stale;
   - the old one does not roll the new one's Pod back;
   - a live row with NULL holds creates;
   - one process alone behaves exactly as today (existing image-roll specs unchanged).
4. Lab: a gapless two-stage deploy that changes `runner.image` while a runner is idle, on the k3s lab. → verify: no
   admission refusal in the k3s journal, and the runner rolls once, after the old process stops.
5. Implementation record in docs/managed-runner-design.md.

## Open questions

- **Docker.** The Docker channel checks its own image from `channel.json`, and the upgrade skill switches both files
  together. Does a gapless upgrade on Docker have the same overlap? The rule in A would hold there too if the Docker
  backend wrote its pin rather than `none`. This needs checking before step 1 settles what Docker writes.
- **Remote-host profiles.** `runner.image: "channel"` adopts each channel's image. Such a process has no pin of its
  own to compare, so this proposal treats it as `none`. Is that right?
