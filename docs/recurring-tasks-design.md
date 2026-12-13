# Recurring tasks: a schedule's runs become task runs

**Status:** proposal for design review (2026-12-13). Nothing is decided or built. Board:
[`docs/mocks/recurring-tasks/`](mocks/recurring-tasks/README.md).

**The ask (owner, 2026-12-13):** make scheduling a recurring task. Each run is a task run, and its history, evidence and
session all live with the task. Scheduling keeps only cadence, limits and discovery.

This reverses one line of [scheduled-tasks-design.md](./scheduled-tasks-design.md) §1 ("A Task per run would also fill
task lists with work that is mostly 'nothing changed'. So a schedule is its own object"). The rest of that design (the
envelope, firing, start checks, access levels, the report, retries, who hears) stays. What changes is where a run is
stored and which pipeline runs it.

## 1. Why

The owner already ruled that "a schedule's run is a task run on a timer" (§6.1, 2026-12-13). The data model doesn't
match that yet: `ScheduleRun` has its own copy of what a task run already does.

| Concern | Task runs | Schedule runs today |
| --- | --- | --- |
| Run record | `Session.taskId`, `TaskAttempt` | `ScheduleRun` (10 states, `attempt`, `notBeforeAt`) |
| Landing | task landing, merge receipts | `ScheduleRun.landingStatus`, `landedSha` |
| Evidence and checks | `TaskCompletionEvidence` → verdict | none: a free-text `summary` and `links` |
| Session visibility | task run sessions | `run_source = 'SCHEDULE'`, filtered out of ~15 session reads |
| Settling | task session settle | `idleSeenAt`, `NO_REPORT`, `capacityHeldAt` |
| Waiting on you | task items | separate schedule items |

About 80 non-test source files read `ScheduleRun` (apiserver 32, macOS/iOS 20, Android 12, web 11, shared 3). Every
fix lands twice. Today's 7bb5f124d2 is an example: a schedule run was held in a workspace without a repository, where a
task run of the same work was never held.

## 2. Model

```text
Task                                   the work: title, prompt (description), workspace, agent, criterion
  scheduleId?  ── 1:1 ──▶ Schedule     only cadence, limits and discovery
  runs         ── 1:n ──▶ TaskRun      one per firing (and one per start of a one-shot task, D2)
                                          └─ Session (taskId, taskRunId)
                                          └─ TaskCompletionEvidence? (sourceRunId), only a run that leaves code

Schedule  (kept)                       rule, timezone, startAt, endAt, maxRuns, nextDueAt
                                       envelope: workspace, accessLevel, runsPerWeek, command hash, diagnostic commands
                                       state ACTIVE | PAUSED | HELD | ENDED, heldReason, endedReason, consecutiveFailures
                                       intent (the person's words), note (for the next run), readBack
                                       ScheduleRevision, ScheduleChangeRequest, ScheduleFinding, Condition
Schedule  (moves to Task)              title, prompt, workspaceId, agentId, createdFromSessionId

TaskRun   (ScheduleRun, re-parented)   taskId, trigger SCHEDULED | CATCH_UP | MANUAL | CONDITION | START
                                       plannedAt, state, attempt, notBeforeAt, startedAt, endedAt, sessionId
                                       outcome NO_CHANGE | CHANGED | FAILED, key, summary, links, failureReason
                                       accessLevel (frozen at start), scheduleRevision?
TaskRun   (dropped)                    landingStatus, landedSha: read from the task's landing for that run
```

Rules:

- A recurring task is a Task with a `scheduleId`. The schedule never runs anything itself: at a slot it writes a
  `TaskRun` and asks the task pipeline to start it, with the envelope's access level.
- Task-list auto-dispatch (`TASK_LIST_AUTO`), `runAt` and `startWhenConditionId` never start a recurring task. Only its
  schedule, a Run now or a condition does. One clock per task.
- A run that ends with no code (`CHECK_ONLY`, or `NO_CHANGE` at any level) settles from its report: no evidence, no
  verifier. A `CHANGED` run that leaves a branch (`OPEN_PR`, `LAND`) submits evidence tied to the run and goes through
  the task's check and landing. It is the only kind of run a person may be asked to review (D3).
- Findings (`ScheduleFinding`, "tell me once") are discovery and stay with the schedule.

## 3. Decisions for the review

Each one changes what a person sees or pays for. The recommendation comes first.

| | Question | A (recommended) | B |
| --- | --- | --- | --- |
| D1 | What is a run? | A **run of one recurring task**: one row in Tasks, runs listed on its page | A **new Task per run**, like calendar instances: 365 tasks a year for a daily check, 95 a week for every 30 min, 09:00–18:00, Mon–Fri |
| D2 | Do one-shot tasks get `TaskRun` rows too? | **Yes, every task**: a task's page lists its runs the same way, recurring or not | Only recurring tasks; one-shot tasks keep reading runs from their sessions |
| D3 | Which runs need evidence and a check? | **Only runs that leave code**; a report settles the rest | Every run, as for one-shot tasks: a verifier every day for "nothing changed" |
| D4 | Where does a person find them? | **Both**: one row in Tasks with a cadence line; the Scheduled page stays as the timeline of their runs | Only Tasks, with a Recurring filter; the Scheduled page goes |

A recurring task's status (no new `TaskStatus` value, so shipped clients still read it): `OPEN` while its schedule is
active, paused or held; the schedule's state shows beside it. It becomes `DONE` when the schedule ends
(`END_REACHED`, `GOAL_REACHED`) and `CANCELLED` when it is deleted. A run's outcome never changes the task's status.

## 4. What clients keep

- `GET /api/schedules`, `/api/schedules/:id/runs` and every schedule tool keep their shapes, read from `TaskRun`, so
  shipped macOS, iOS and Android builds go on working (the same rule as §9.3).
- Run sessions stay out of the session list (owner, 2026-11-14). They are reached from the task's runs, the Scheduled
  timeline and notifications. With `Session.taskId` now set on them, every raw-SQL join through `task_id` has to be
  re-read: attention, project roll-ups, the claim and capacity counts, the wiki's session facts.

## 5. Delivery, in order of cost

1. **Server, no client change.** Add `task_run`; copy `schedule_run` into it with the same ids; create one Task per
   schedule. Run schedule firings through the task pipeline. Serve the schedule API from the new rows. Drop the duplicated
   run code. Prove it with the existing schedule specs, unchanged.
2. **Task page.** A Runs section on web, then iOS (the reference), macOS and Android, plus the cadence line on a Tasks row.
3. **Scheduled page** reads task runs and opens a run in the task's run view (D4 = A).
4. **Clean up:** `schedule_run` becomes a view for one release, then it is dropped; `Session.scheduleRunId` goes too.

Risks: run sessions start counting wherever `task_id` is joined (§4); project tasks are unaffected because a recurring
task cannot join a project in v1; the migration must keep `unique(scheduleId, plannedAt)` as
`unique(taskId, plannedAt)` for timed runs.
