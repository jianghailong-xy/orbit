# All projects are Automatic: removing the switch and every Manual path

Status: draft for the owner, 2026-12-04. Written against `origin/main` at `803a042a8f`.

## 0. The decision, and what this document adds

The owner decided on 2026-12-04, and this document does not re-argue it:

- "Remove the Automatic toggle; all projects are Automatic."
- A project that is Manual today (`project.coordinator_enabled = false`), on every deployment,
  becomes Automatic **and keeps running**. Only a project that is already paused stays paused.
- One pass: the switch goes from every surface **and** every Manual code path goes with it. No
  always-true branch is left behind.

What this document adds: the inventory (§1), what each former Manual branch becomes (§2), the
schema and the rolling deploy (§3), the clients (§4), the agent contract (§5), the risks and the
SQL to run first (§6), the tasks (§7), and the decisions that are still the owner's (§8).

Three findings change the shape of the work and are worth reading first:

1. **A project that lands straight into main still asks before each merge.** That rule is not a
   Manual branch. `automaticAuthorizationRefusal` refuses on the line before it reads the switch
   (`projects/project-promotion.ts:216-224`, and the schema comment at `prisma/schema.prisma:4432`:
   "A `MAIN`-line project is unaffected: its merges into main always ask, whatever this says").
   Removing the switch does not remove that card. See §2.3 and decision D1.
2. **The column is read inside the database.** `project_completion_contract_snapshot` puts
   `coordinator_enabled` into the permission digest, and the trigger
   `zz_project_completion_contract_project` names it in `UPDATE OF`
   (`prisma/migrations/0292_drop_project_automation_policy/migration.sql:51,89,188-192`). A plain
   `DROP COLUMN` is refused with 2BP01. The drop follows 0292's recipe (§3.3).
3. **Installed clients need the field on the wire.** OrbitKit and Android refuse to read start
   settings that carry no boolean `automatic` (§4.4). The server keeps sending
   `coordinatorEnabled: true` and `automatic: true` as constants until the minimum client versions
   are past this change (§3.4).

Paths are under `src/apiserver/src` unless they start with `src/`, `docs/` or `contracts/`.

## 1. Inventory

Get the list again with
`git grep -n -E 'coordinatorEnabled|coordinator_enabled' -- src/apiserver/src ':!*.spec.ts'`
(51 files, 194 lines) and, for the second spelling,
`git grep -n -w automatic -- src/apiserver/src/projects src/apiserver/src/tasks src/apiserver/src/auth`.
Specs: 203 files and 528 lines name the column; 90 spec files set it or `automatic` to false.

### 1.1 Who decides evidence

| Where | What the Manual branch does today |
|---|---|
| `projects/completion-evidence.producer.ts:150-157` (`resendRefusal`), `:163-175` (`decidedByCoordinator`), `:247-255` (`authorize`) | Evidence is never delivered to the coordinator: refusal `COORDINATOR_DISABLED`, and `decidedByCoordinator` answers null |
| `projects/coordinator-evidence-queue.service.ts:78-80`, `:108-116` | The tick skips the project; nothing waits for the coordinator |
| `projects/coordinator-evidence-queue.ts:271`, `:285`, `:360`, `:376` | `held()` is null and `reachable` is false, so the revision's place is the owner's evidence card (case C1 of `docs/evidence-undecided-to-coordinator-design.md` §2) |
| `projects/pending-addressees.ts:169` | Selected for the same read |
| `projects/project-orphan-sweep.service.ts:266-272`, `:287-299` | No pause over an ended coordinator: the sweep only pauses an Automatic project |
| `projects/project-orphan-sweep.service.ts:429-435` | Orphan notices go to the owner, never to the coordinator |
| `tasks/undecidable-evidence.ts:311-320`, `:421-424` | An `UNDECIDABLE` revision with no live run is told to nobody but the owner |
| `tasks/owner-confirmation-review.ts:98-104` (`resolveReviewer`) | An OWNER_CONFIRMED report gets no reviewer: the owner's card opens with no coordinator review |
| `tasks/owner-confirmation-review.ts:312`, `:387` | The read-time hold is a fallback, reason `AUTOMATIC_OFF` |
| `tasks/owner-confirmation-review.service.ts:583-589` | Delivery refused `AUTOMATIC_OFF` |
| `tasks/owner-confirmation-review.service.ts:843-851` | The coordinator's send-back refused 409 `COORDINATOR_DISABLED` |

### 1.2 Exception items and escalation

| Where | What the Manual branch does today |
|---|---|
| `projects/project-open-item.ts:1150-1170` (task failure), `:1515-1529` (integration failure), `:1774-1788` (review), `:1904-1920` (line sync) | The item opens with assignee `OWNER`, reason `NO_COORDINATOR`, even when a coordinator conversation exists |
| `projects/project-open-item.ts:960-966` (`projectCoordinatorCanTake`) | SQL answers false, so nothing is handed over |
| `projects/project-open-item.service.ts:924-926` (drain) | No session to deliver to: the coordinator's items fall back to the owner |
| `projects/project-open-item.service.ts:1196`, `:1221-1231` (`deliver`) | Only the owner's own "Ask the coordinator again" reaches the coordinator; a platform hand-over does not |
| `projects/project-open-item.service.ts:2703`, `:2754`, `:3161`, `:3207`, `:3457`, `:3481` | Feed `decideIntegrationRetry` below |
| `projects/project-integration-retry.ts:50-51`, `:219`, `:235-236`, `:326`, `:387-392` | The coordinator's `integration_retry` is refused 403 `INTEGRATION_RETRY_NOT_AUTOMATIC` unless an item was handed to it |
| `projects/open-item-escalation.service.ts:240` | The "taken up by the coordinator" clause is false, so the item's clock runs to the owner |
| `projects/project-looks-finished.ts:225`, `:244` | The "looks finished" notice counts as ended at once and escalates to the owner without waiting |
| `projects/run-item-hold.ts:10`, `:30-33`, `:38`, `:60` | Fallback `AUTOMATIC_OFF`, shown as "Automatic was switched off for this project." |
| `sessions/run-question.ts:25`, `:49` | A task run's question goes to the owner, not the coordinator |

### 1.3 Coordinator wakes (facts delivered as turns)

Every producer's authorizer refuses a Manual project with `COORDINATOR_DISABLED`, so its coordinator
is told nothing by the platform:

`projects/attempt-budget-meter.service.ts:129-136`, `attempt-ended-unsettled.producer.ts:166-172`,
`coordinator-delivery.service.ts:261-270` (`deliverBlocker`), `criterion-ready.producer.ts:143-147`,
`criterion-unlanded.producer.ts:210-214`, `dependent-ready.producer.ts:166-170`,
`project-merged.producer.ts:64-68`, `project-settled-unmerged.producer.ts:215-219`,
`project-tasks-settled.producer.ts:163`, `:219-222`, `:306-312`,
`task-dispatch-refusal.producer.ts:107-111`, `task-exception-input.producer.ts:146-150`,
`task-run-stopped.producer.ts:183-187`, `coordinator-fact-queue.service.ts:42`.

The constant is declared eleven times (`attempt-budget-meter.ts:115` and one per producer) and once
more as `RETURN_COORDINATOR_DISABLED_CODE` (`tasks/owner-confirmation-review.service.ts:64`).

`projects/project-fuse.service.ts:224-226`: a Manual project's coordinator spend is not metered by
the fuse.

### 1.4 Auto-start, the start card and the ready check

| Where | What the Manual branch does today |
|---|---|
| `projects/dto.ts:575` (`StartProjectDto.automatic`, required), `:614` (`RequestProjectStartDto.automatic`, optional) | The start writes the column to whatever the card sent |
| `projects/project-acceptance.service.ts:328` (older card, always true), `:581`, `:694`, `:708-710` | `automatic: false` starts the project Manual |
| `projects/projects.controller.ts:453-461`, `projects/projects.service.ts:5593-5600` (`assertStartCanOpenCoordinator`), `:5634-5646` (`coordinatorAfterStart`) | A Manual start opens no coordinator and is never refused for lacking a place to open one |
| `projects/project-start-request.ts:262-267` | No `START_NO_MERGE_CHECK` warning |
| `projects/project-start-request.ts:284`, `projects/project-started.ts:264`, `:279` | The words "Automatic off" in the request line and in the started message |
| `projects/project-open-item.service.ts:1566` | A start request stores `automatic: body.automatic ?? true` |
| `projects/project-started.ts:28`, `:71`, `:300-306` | The "switched on (Automatic)" message, sent when an older client's switch turns a project on |
| `tasks/tasks.service.ts:1381`, `:12154`, `:13521`, `tasks/project-pause-dispatch.ts:11`, `tasks/task-plan-preflight.ts:480`, `workspaces/start-anchor.ts:65`, `projects/owner-decision-signal.ts:404` | Comments only: dispatch has read `started_at` and `paused_at`, not the switch, since 0331 and 0334 |

Auto-start itself has no Manual branch left. Whether a project's tasks start is "started and not
paused" (`projectMovesSql`).

### 1.5 Promotion and the merge into main

| Where | What the Manual branch does today |
|---|---|
| `projects/project-promotion.ts:156-157`, `:216-224` | Refusal "Automatic is off for this project": the checked candidate becomes the owner's **Merge to main** card |
| `projects/project-promotion.ts:262-266` (`promotionOnPass`) | `ASK` |
| `projects/project-promotion.service.ts:1006-1034` (`readAutomaticProjectFacts`), `:1091` (`automaticLandingRefusal`) | Read for the two rules above; a landing queued as automatic goes back to the owner if the switch was turned off meanwhile |
| `tasks/owner-confirmation-if-confirmed.ts:151-158` | The confirm card says `LINE_THEN_OWNER` ("merging into main asks you again") |
| `projects/project-integration-event.ts:194`, `projects/project-task-integration.ts:208` | Copy only: "Merging into main on its own — Automatic is on", "a merge the Automatic setting approved" |

### 1.6 Owner confirmation (OWNER_CONFIRMED delegation)

| Where | What the Manual branch does today |
|---|---|
| `tasks/tasks.service.ts:6704-6734` | In a Manual project a session may declare OWNER_CONFIRMED on any task if it names an `ownerConfirmationReason`; the Automatic rule (the criterion must ask for the owner) does not bind |
| `tasks/owner-confirmed-automatic-delegation.ts:8`, `:75` | Comment and the refusal text "This project is Automatic (coordinatorEnabled), so …" |

### 1.7 Coordinator instructions

| Where | What the Manual branch does today |
|---|---|
| `projects/coordinator-opening.ts:45-58`, `:101`, `:110-121`, `:189-…` | The conversational text: "Progress comes from talking with people … No automatic loop decides for you when to act", and no paragraph on judging evidence or on landings |
| `projects/coordinator-opening.ts:244`, `:327`, `:346`, `:378`, `:432`, `:450`, `:467-480` | The flag threaded through every builder and through the delivery-context key |
| `projects/projects.service.ts:2702`, `:5091`, `:5193`, `runner-api/runner-api.controller.ts:6645`, `:6902-6923`, `:7861`, `:7947` | Callers |

### 1.8 Pushes and alerts

| Where | What the Manual branch does today |
|---|---|
| `push/settle-alert.ts:117`, `:131`, `push/push.service.ts:726` | A task run the owner started in a Manual project pushes the owner when it settles |
| `push/push.service.ts:878-890` | An agent's `notify` from a task run goes to the owner's devices, not the coordinator |

### 1.9 The user door: PATCH, create, pause

| Where | What it does today |
|---|---|
| `projects/dto.ts:289` (`CreateProjectDto.coordinatorEnabled`), `:318` (`automatic`, declared so it can be refused), `:386`, `:391` (`UpdateProjectDto`) | The four spellings a client can send |
| `projects/projects.service.ts:1038-1043` (`AUTHORIZATION_FIELDS`), `:1054`, `:4105` | Both names are authorization fields: a write bumps `configRevision`; a PAT is refused them |
| `projects/projects.service.ts:2488-2490` | Create writes the column when named, else the default (false) |
| `projects/projects.service.ts:4077-4083`, `:4121-4124`, `:4172-4182` | Update writes it from either name, and refuses both at once |
| `projects/projects.service.ts:4268-4272`, `:4315-4317`, `:4356-4360`, `projects/project-pause.ts:15-21`, `:51-64`, `:89` | The older switch: off pauses with `LEGACY_AUTOMATIC_OFF`, on lifts that pause and tells the coordinator |
| `tasks/project-pause-dispatch.ts:128` | A paused-project refusal words the legacy reason differently |
| `projects/dto.ts:81`, `:480`, `:310-311` | Comments that describe "turn the coordinator off" |

### 1.10 Runner API

| Where | What it does today |
|---|---|
| `runner-api/runner-projects.controller.ts:884-896` (`refuseGovernance`) | An agent's create or update naming `coordinatorEnabled` or `automatic` is refused 403, whatever the value |
| `runner-api/unstarted-project-create.ts:55`, `:62` | In a started Manual project every task create by the coordinator raises a card for the owner |
| `runner-api/runner-api.controller.ts:12476`, `deadlock/lock-order-fixture.ts:81` | `lockLinkCallSessions` counts a session as a coordinator only if the project is Automatic |
| `projects/dto.ts:614`, `projects/project-open-item.service.ts:1566` | `project_request_start` may suggest `automatic: false` |

### 1.11 Censuses, fixtures and inventories

`common/db-write-inventory.ts:637`, `:773-802`, `:4641` (notes), `:5023` (the trigger census pins the
`UPDATE OF` list); `deadlock/dependency-revision-fixture.ts:80`, `:104` (a raw `INSERT` that names
the column); `auth/tenant-isolation-cases.ts:465`, `:1405`; `auth/tenant-isolation-runner-cases.ts:654`,
`:1012` (all four send `automatic: false`); `projects/project-contract-test-helper.ts` and
`auth/tenant-isolation-fixtures.ts` (permission digest).

### 1.12 Reads that are not the switch and stay

`project_promotion.confirmed_automatically`, `merged.automatic`, the job flag `automatic`
(`runner-api/integration-job-relay.ts:609`, `src/runner-go/types.go:779`), the capability
`promotion-automatic-land/v1` and `AUTOMATIC_MERGE_ATTEMPTS` say *who confirmed one merge*: the
platform or the owner's press. Both still happen (§2.3), so these stay. The same goes for the task
"Ready · automatic dispatch" labels, the account picker's "Automatic", wiki review mode and the
recovery dispositions.

### 1.13 Sidebar and progress reads

No list row, sidebar row or panorama header reads the switch on any client. The only shared read is
`pausedReason`, whose type lists `LEGACY_AUTOMATIC_OFF` (`src/shared/src/project-progress.ts:2088-2090`,
`src/shared/src/project-start.ts:226-238`); no client branches on that value.

## 2. What every former Manual branch becomes

Every row of §1.1 to §1.10 takes its Automatic branch and loses the test. The table lists what
that changes for a project that is Manual today.

| Area | After the change |
|---|---|
| Evidence | Delivered to the coordinator, which decides with `task_evidence_decide`. The owner's evidence card remains only in the cases the evidence design already lists: no coordinator conversation, a fuse, a stale standard, a coordinator that did the work itself, a refused delivery. Case C1 of `docs/evidence-undecided-to-coordinator-design.md` §2 disappears |
| Exception items | Open with assignee `COORDINATOR` when a live coordinator conversation exists. `NO_COORDINATOR` then means exactly that |
| Escalation | An item the coordinator took stays with it until its clock; "looks finished" waits for the coordinator |
| Wakes | Every fact in §1.3 is delivered. `COORDINATOR_DISABLED` is deleted, all twelve declarations |
| Start | Every start opens a coordinator when there is none |
| Promotion | A clean candidate from a project branch is merged by the platform, with a receipt |
| OWNER_CONFIRMED | A session may declare it only where the served criterion asks for the owner |
| Instructions | One text: today's Automatic text, without "This project has Automatic on" as a condition |
| Pushes | Task-run settles in a project are not pushed; `notify` and run questions go to the coordinator first |
| Task create cards | The coordinator's creates in its own project are answered without a card when it may start work in Auto |

### 2.1 A project with no coordinator session

Nothing new is needed: the Automatic paths already fall back to the owner when
`coordinator_session_id` is null. Items open `OWNER` / `NO_COORDINATOR`
(`projects/project-open-item.ts:1166`), evidence is the owner's card (`reachable` needs a
conversation, `projects/coordinator-evidence-queue.ts:376`), a run item falls back `NO_COORDINATOR`
(`projects/run-item-hold.ts:34`), and the project page offers to open one. The one thing that does
not wait for a coordinator is the merge: a clean project-branch candidate merges with nobody
reading it (§2.3).

Recommended (D3): the migration opens no coordinator. Opening one per formerly Manual project on
every deployment would spend tokens nobody asked for. The count is in §6.2.

A formerly Manual project whose coordinator conversation has **ended** is different: the sweep
would pause it (`COORDINATOR_ENDED`) as soon as evidence waits for that conversation. That is a
pause on the way in, which the owner ruled out. Recommended (D2): the phase 1 migration writes the
sweep's own ledger row for each such project (`project_orphan_notice`, key
`COORDINATOR_ENDED:<sessionId>`, kind `EVIDENCE`, recipient `OWNER`, as
`projects/project-orphan-sweep.service.ts:308` writes it). The read then treats the project as
"paused once and resumed" (`projects/coordinator-evidence-queue.ts:288-296`, `:380-383`): it is
not paused, and its evidence stays the owner's card until a coordinator is opened.

### 2.2 A project nobody started

The start card has no switch (§4). `StartProjectDto.automatic` stops being required and is
accepted only as `true` or absent (§3.4). The start always calls `assertStartCanOpenCoordinator`
and `coordinatorAfterStart`, with no parameter. One behaviour changes: a start that could not open
a coordinator (no workspace to open it in, or the two refusals `sessions.create` gives) used to be
possible as a Manual start and is now refused. That is the existing Automatic rule (the owner,
2026-10-07) and the refusal names what is missing.

An unstarted project's column value never mattered (nothing runs before the start), so those rows
need no handling beyond the backfill.

### 2.3 The merge into main

| Project | Today, Manual | Today, Automatic | After |
|---|---|---|---|
| Lands on a project branch | Owner's **Merge to main** card | The platform merges a clean candidate; the card opens only when the check is not clean, an integration item is open, the runner is too old, the project is paused, or three landings found main moved | The Automatic column, for every project |
| Lands straight into main, Delivery "Orbit merges it" (`PLATFORM`) | Each task's merge asks the owner | Each task's merge asks the owner | **Unchanged: still asks** (D1) |
| Lands straight into main, Delivery "The agent pushes it" (`AGENT_PUSH`) | No candidate, no card; the observation records the push | Same | Unchanged |

So "merges without the owner's card everywhere" is true for project-branch projects only. The
main-line card is the line's rule, not the switch's (`projects/project-promotion.ts:219-221`), and
the owner already has a way out of it per project: Delivery. Removing it too is a second rule
change with its own risk (every task merges into main unread), and this document does not make it
without the owner saying so. D1's recommended default is to leave it.

With the switch gone the hint "to skip that card, choose 'The agent pushes it' under Delivery" is
the only place the main-line card is explained, so it stays on every client (§4).

`START_NO_MERGE_CHECK` (`projects/project-start-request.ts:262`) now warns for every
project-branch start with no merge check, and the clients' amber "No merge check" warning shows
for every such project.

### 2.4 Cards and items open at migration time on formerly Manual projects

| What is open | Who has it after | How |
|---|---|---|
| Owner evidence cards (undecided `EVIDENCE_JUDGMENT` revisions) | The coordinator, if its conversation is live. Otherwise still the owner | Nothing is moved by the migration: the place is computed at read time. The next tick of `deliverToIdleCoordinators` delivers each waiting revision; the owner's card for it disappears from the pending read. The owner can still decide a revision first |
| Owner exception items (`project_open_item`, state `OPEN`, assignee `OWNER`, reason `NO_COORDINATOR`) | The owner | Not moved. Each card keeps its "Ask the coordinator again" press (`returnToCoordinator`, `projects/project-open-item.service.ts:2076`), which needs only a conversation. Items opened after the deploy go to the coordinator |
| **Merge to main** cards (`project_promotion.state = 'READY'`) | The owner | Not re-decided. The rule is read once, when the check comes back (`projects/project-promotion.service.ts:1556-1565`). The next candidate merges by itself |
| OWNER_CONFIRMED reports waiting for **Confirm done** | The owner | Unchanged. The reviewer is resolved when the report is filed; a report filed after the deploy gets the coordinator's review first |
| Run questions and `notify` already sent to the owner | The owner | Unchanged; stored rows |
| OWNER_CONFIRMED tasks an agent declared with a reason | The owner | Rows are not rewritten. The rule judges a write (`tasks/owner-confirmed-automatic-delegation.ts`, WHAT IT JUDGES); an update that moves the criterion is judged by the new rule |

Why exception items are not moved: a boot pass that reassigns N items wakes N coordinators at
once about failures some of which the owner is already handling, and it re-decides an assignment
nobody asked it to (the argument at `projects/project-open-item.service.ts:1233-1240`). The server
task proves that no periodic pass moves them by itself (§7, T2).

### 2.5 Manual-only behaviour that vanishes

Each of these has no Automatic equivalent. All are covered by a default below; D4 asks the owner to
confirm the group.

1. **Card-by-card evidence.** No project has the owner as the normal evidence decider. An owner who
   wants to judge a result writes a criterion whose `verificationMethod` starts with
   `OWNER_CONFIRMED`.
2. **OWNER_CONFIRMED with a reason, in a project.** `DEPLOY`, `IRREVERSIBLE`,
   `OWNER_DEVICE_OR_ACCOUNT` and `OWNER_TRADE_OFF` remain for tasks in no project. In a project the
   refusal `OWNER_CONFIRMATION_NOT_DELEGATED` already says what to do instead (`ask_owner`, or
   propose the criterion change).
3. **A started project with a silent coordinator.** There is no way left to keep a coordinator
   conversation and have the platform tell it nothing. Pause project is the stop.
4. **Settle banners for task runs the owner started** in a project. `notifyProjectDone` tells once.
5. **A card per task create** by the coordinator of a started project.
6. **The older switch as an on/off.** `PATCH {coordinatorEnabled}` no longer pauses or resumes
   (§3.4).
7. **`INTEGRATION_RETRY_NOT_AUTOMATIC`.** The coordinator may retry a failed landing with a reason
   when no owner item or blocker stands on it.
8. **The fuse exemption.** Every coordinator's spend is metered.

## 3. Schema and migration

### 3.1 Two migrations, one release apart

Recommended (D5). The code change is one pass. The column leaves the database one release later,
because an apiserver replica that still runs the old build selects the column in every project
read, and the deploy hands over without a gap (old and new replicas overlap). Dropping it in the
same release makes every project read on an old replica fail with 42703 until it is replaced.

Numbers: the newest on main is `2209_managed_runner_max_concurrent_four`. Take the next free
numbers when the tasks are filed; they are written here as 2210 and 2211.

### 3.2 Phase 1: `2210_all_projects_automatic` (ships with the code)

Statements, each re-runnable, no `DO` block (so Prisma sends them one by one):

1. **Ended coordinators (D2).** One `INSERT … SELECT … ON CONFLICT DO NOTHING` into
   `project_orphan_notice` for each project that was Manual, is started and not paused, and whose
   coordinator conversation is over, on the unique key `(project_id, orphan_key)`. It comes first
   because it selects on `coordinator_enabled = false`. The task
   confirms the SQL spelling of "over" against `conversationIsOver`.
2. **Backfill.** `UPDATE "project" SET "coordinator_enabled" = true, "config_revision" =
   "config_revision" + 1 WHERE "coordinator_enabled" = false;`
   It does not touch `started_at`, `paused_at` or `paused_reason`: a running project keeps running
   and a paused one stays paused. The revision bump is what every write of an authorization field
   owes; a client holding the old revision gets one 409 and reloads. The trigger
   `zz_project_completion_contract_project` fires per row and refreshes the completion contract
   with reason `PROJECT_FIELDS_CHANGED`, which is true: the field changed.
3. **Default.** `ALTER TABLE "project" ALTER COLUMN "coordinator_enabled" SET DEFAULT true;`
   Catalog only. A project an old replica creates during the rollout lands Automatic.
4. **Legacy pauses.** `UPDATE "project" SET "paused_reason" = 'OWNER' WHERE "paused_reason" =
   'LEGACY_AUTOMATIC_OFF';` Same `paused_at`. The project stays paused, and Resume project is what
   lifts it, on every client that has the button. `project_paused_shape` is **not** narrowed yet: an
   old replica may still write the legacy reason during the rollout.

In the same commit `prisma/schema.prisma` keeps the field as `coordinatorEnabled Boolean
@default(true)`, with a comment that it awaits 2211 and has no reader, so the schema still matches
the database. A census test fails on any other mention of `coordinatorEnabled` or
`coordinator_enabled` under `src/apiserver/src` (specs included) outside the compatibility surface
of §3.4.

Locks: row locks on the Manual projects (23 of 77 on production on 2026-09-29, §6.1), each with one
contract refresh. No table rewrite.

### 3.3 Phase 2: `2211_drop_project_coordinator_enabled` (next release)

Ships only after every deployment's replicas run the phase 1 build. It follows 0292, in one
transaction (the file has a `DO` gate, so Prisma runs it whole; nothing in it commits):

1. Mop-up: statements 2 and 4 of phase 1 again, for rows an old replica wrote during the rollout.
2. `CREATE OR REPLACE FUNCTION project_completion_contract_snapshot`, the current body with the key
   `'coordinatorEnabled'` removed from the permission material in both places it is built (0292
   lines 51 and 89). Take the body from `pg_get_functiondef` on a database migrated to 2210, not
   from 0292's text, in case a later migration replaced it.
3. `DROP TRIGGER zz_project_completion_contract_project` and create it again with the same list
   minus `"coordinator_enabled"`: `"goal", "instructions", "max_concurrent_tasks",
   "session_budget_per_day", "config_revision", "convergence_thresholds", "attempt_budget",
   "unbounded_authorized_by"`.
4. `project_paused_shape`: drop and add with `"paused_reason" IN ('OWNER', 'COORDINATOR_ENDED')`,
   the rest of 2195's shape unchanged.
5. `ALTER TABLE "project" DROP COLUMN "coordinator_enabled";` No `CASCADE`.
6. `SELECT project_refresh_completion_contract(c."project_id", 'AUTOMATIC_SWITCH_REMOVED') FROM
   "project_completion_contract" c ORDER BY c."project_id";` The permission digest changes for every
   project, and the migration owns that reason, as 0292 owned `AUTOMATION_POLICY_REMOVED`.
7. The gate, 0292's five catalog queries for `coordinator_enabled` (function bodies, constraint
   definitions, index definitions, views, trigger definitions), plus "the column is gone" and "the
   trigger still exists".

The same commit removes the field from `schema.prisma`, regenerates the trigger census
(`common/db-write-inventory.ts:5023`) and updates the digest helpers of §1.11.

Proof required for both files: a real `npx prisma migrate deploy` against a database that was
populated before the migration (Manual projects started, unstarted, paused by the owner, paused
with the legacy reason, with and without a contract row), run twice.

### 3.4 What the server does with old senders

One rule for every door: **`true` or absent is accepted and writes nothing; `false` is refused and
writes nothing.** Refused rather than ignored, because a silently dropped field reads as a write
that happened (the reason `refuseGovernance` gives), and a start that goes ahead as Automatic after
the owner switched it off would begin merging into main against what the card said.

The refusal is 409, code `PROJECT_ALWAYS_AUTOMATIC`, message: "Every project is Automatic now: its
coordinator decides when tasks are done, handles failed checks and merges a project branch into
main. To stop a project, pause it. Update the app if it still shows an Automatic switch."

| Sender | Request | Server |
|---|---|---|
| Old client, project page | `PATCH /projects/:id {automatic: false}` or `{coordinatorEnabled: false}` | 409 `PROJECT_ALWAYS_AUTOMATIC`. Nothing is paused. Old web and Android show their "not saved, reload" line; the switch reads On after the reload |
| Old client, project page | `PATCH … {automatic: true}` or `{coordinatorEnabled: true}` | 200, no write, no `configRevision` bump, no "switched on" message. It lifts no pause: no row carries the legacy reason after 2210 |
| Old client | Both names in one request | 400, as today (`projects/projects.service.ts:4077`) |
| Old client, start card | `POST /projects/:id/start {automatic: false}` | 409 `PROJECT_ALWAYS_AUTOMATIC`; the project is not started |
| Old client, start card | `{automatic: true}` or no `automatic` | Starts. The DTO field becomes optional |
| Old client or script | `POST /projects {coordinatorEnabled: false}` or `{automatic: false}` | 409 `PROJECT_ALWAYS_AUTOMATIC`. `true` is accepted and ignored |
| Personal access token | Either name on create or update | Refused by name as today (`docs/personal-access-token-design.md` §5.1): both names stay in the PAT refusal list |
| Old runner or agent | `project_create` / `project_update` naming either field | 403 from `refuseGovernance`, unchanged text, any value. The two names move from `AUTHORIZATION_FIELDS` to a list of retired fields that the runner door and the PAT door still refuse |
| Old runner or agent | `project_request_start {automatic: false}` | 409 `PROJECT_ALWAYS_AUTOMATIC`, with "leave `automatic` out" in the message. An old runner always sends the field, `true` unless the agent asked for off (`src/runner-go/project_start_request.go:53-76`), so only an explicit off is refused |
| Old apiserver replica | Reads the column | Reads `true` everywhere after 2210 |
| Old apiserver replica | Writes `false`, or a `LEGACY_AUTOMATIC_OFF` pause | Possible for the minutes of the rollout. New code never reads the column, and `projectPauseReasonOf` reads an unknown reason as the owner's (`projects/project-pause.ts:88-90`). 2211's mop-up clears both |

What the server keeps **sending**, as constants in the serializer and not as branches:

- `coordinatorEnabled: true` on every project read. An installed Apple or Android build draws its
  switch from it; absent, Apple draws Off and Android disables the row.
- `automatic: true` in start settings the server builds (the default settings, a start's answer).
  Installed OrbitKit and Android drop the whole start request, and web drops the started card's
  settings line, when the field is missing (§4.4).
- Stored history is served as stored: a start record or a start request that says
  `automatic: false`, a `differsFromRequest` that lists `automatic`, a "switched on" started card
  (`by: 'SWITCH'`), a not-reviewed reason `AUTOMATIC_OFF`. New clients ignore the field and keep
  the renderers for the last two.

The DTO fields and the two constants are removed when the minimum supported client and runner
versions are past this release; that is a follow-up with no behaviour in it.

`LEGACY_AUTOMATIC_OFF` leaves `ProjectPauseReason`, `ProjectPausedReason` and
`PROJECT_PAUSE_REASONS` in `src/shared/src`, `legacySwitchPauseWrite` is deleted, and the wording
branch at `tasks/project-pause-dispatch.ts:128` goes.

## 4. Clients

### 4.1 What disappears or changes

| Surface | Web | Apple | Android | Change |
|---|---|---|---|---|
| How it runs: the Automatic row (label, switch, On/Off) | `src/web/src/components/ProjectRunSettings.tsx:610-633` | `src/macos/OrbitApp/Sources/OrbitApp/Views/ProjectsView.swift:2100-2120` | `src/android/app/src/main/kotlin/io/orbitd/android/projects/ProjectSettings.kt:74-75`, `:254-268` | Removed. Its hint paragraph is the only place the page says what the coordinator does and how Delivery skips the main-line card: **it must move** |
| How it runs: summary headline "Automatic On / Off" | `ProjectRunSettings.tsx:466-483` | `ProjectsView.swift:1819-1840`, `OrbitKit/App/ProjectRunSettings.swift:148-170` | none | **Needs a new headline**, or the grey line is promoted |
| Merge check row and editor: amber "No merge check: with Automatic on, …" | `ProjectRunSettings.tsx:432`, `:713-730`; `src/web/src/lib/projectStart.ts:322-328`, `:531-535` | `ProjectsView.swift:2146-2168`, `:3363-3403`; `OrbitKit/App/StartProject.swift:1389-1395`, `:1497-1500` | `ProjectSettings.kt:294-310`, `:335-349`; `ProjectPage.kt:1507-1508`, `:1535` | Shows for every project-branch project with no check. **New wording** without "with Automatic on" |
| Start card: Automatic row | `src/web/src/components/StartProjectCard.tsx:559-592` | `Views/ApprovalCards.swift:4055-4077` | `projects/StartProjectCard.kt:269-279` | The label and switch go. The "Comes to you" box and the "opens a coordinator" line stay and **lose their row head** |
| Start card: "Comes to you" list | `projectStart.ts:468-506` | `StartProject.swift:538-561` | `ProjectPage.kt:1049-1061` | Only the On list remains. "Whether each task is done", "Problems along the way" and "Merging the branch into main" go |
| Start card: footnote | `projectStart.ts:510-522` | `StartProject.swift:458-469` | `ProjectPage.kt:1011-1018` | "Automatic is on by default[ (the coordinator suggested off)]." goes; "The rest is the coordinator's suggestion." then points at nothing and **needs rewording** |
| Start card: "opens a coordinator" and the bar caption | `StartProjectCard.tsx:419` | `ApprovalCards.swift:3682`, `:3893` | `StartProjectCard.kt:139` | Depends only on "has no coordinator" |
| Start payload | `StartProjectCard.tsx:258` | `StartProject.swift:880`, `:889`, `:324` | `ProjectPage.kt:1361`, `core/cards/CardRequests.kt:66` | `automatic` is no longer sent |
| "· Automatic on/off ·" in one-line summaries (start request row, sessions-page suggestion, start receipt, started card) | `projectStart.ts:567-577`, `:656-685`; `src/web/src/lib/sessionProjects.ts:191-195` | `ProjectRunSettings.swift:45-55`; `StartProject.swift:1534-1560`; `SessionProjectCopy.swift:93-98` | `ProjectPage.kt:1019-1027`, `:1266-1268`; `directory/SessionProjects.kt:353-355`; `cards/CoordinatorStartCardViews.kt:53-64` | The segment drops; the line is shorter |
| Merge card: "Asks you because this project lands directly on main, where Automatic never merges by itself." | `src/web/src/components/ProjectPromotionCard.tsx:127-131`, `:800-805` | `OrbitKit/App/OwnerItemCards.swift:863-871`; `OrbitApp/ProjectMergeModel.swift:25-27`, `:95` | `core/cards/PromotionCards.kt:99-107`; `directory/ProjectMerge.kt:142-143`, `:175` | Shown on every READY card of a main-line `PLATFORM` project. **New wording** without the setting's name |
| Receipt: "under your Automatic setting" | `ProjectPromotionCard.tsx:110-122` | `OwnerItemCards.swift:409`, `:577` | `PromotionCards.kt:65`, `:276` | **New wording**. "✓ Merged into main automatically", the revert row and "· by you" stay: they are per-merge facts |
| "From Automatic" landing trigger, and the server lines of §1.5 | `src/web/src/lib/landingTrigger.ts:18`, `:83-85` | parity | parity | **New wording**, decided on the board |
| Dead copy held only by tests: the `automaticSays` sentences, On and Off | `projectStart.ts:358-395` (rendered at `StartProjectCard.tsx:575-579`) | `StartProject.swift:1425-1467` (not rendered) | `ProjectPage.kt:1462-1485` (not rendered) | Web keeps the On sentence under the new head; the Off sentences and the unused native constants are deleted |
| Historical renderers: "Project switched on" / "Automatic on" chip; "Automatic was switched off for this project." | `ProjectStartedCard.tsx:32-61`; `OwnerConfirmationReview.tsx:66`, `:140` | `Transcript/ProjectStarted.swift:15-20`, `:133-162`; `OwnerConfirmation.swift:710` | `core/cards/CoordinatorStartCards.kt:181-222`; `core/cards/OwnerReview.kt:127` | Kept: old turns and old reviews still render |
| Models and writes | `ProjectRunSettings.tsx:200-220`, `:240`, `:268`, `:325`; `src/web/src/pages/ProjectsPage.tsx:194-198` | `Models/ProjectDetail.swift:210-211`, `:1450-1476`; `CriteriaDecision.swift:710-713`; `ProjectsModel.swift:271-283` | `ProjectPage.kt:1597-1604`; `ProjectsScreen.kt:538-542`, `:674` | The read and the PATCH field go; "At most" keeps `expectedConfigRevision` |

There is no "Manual" label on any client and no badge on any list row.

### 4.2 A design board is needed

This is more than losing a control. Five things need a drawn answer, on web, iOS/macOS and
Android, light and dark:

1. Where the coordinator hint lives on How it runs once its row is gone.
2. The summary strip's headline on web and Apple.
3. The start card's first panel: what heads the "Comes to you" box, and the footnote's words.
4. The amber merge-check warning's sentence, now that it shows on more projects.
5. The four sentences that name the setting: the merge card's reason, the receipt's "under your
   Automatic setting", "From Automatic", and the server's "Automatic is on".

The board goes under `docs/mocks/` (sparse here: `git sparse-checkout add docs/mocks`), drawn from
the real pages. Android follows iOS for layout.

### 4.3 Copy and parity

All copy is English. The parity tests read the web sources, so a web change that removes a pinned
constant turns OrbitKit and Android red. The web task therefore leaves both native suites at zero
failures: it re-pins the parity tests in the same commit, and it changes a native string table
only where a pinned sentence changed. Tests that pin the switch and are deleted or rewritten:

- Web: `ProjectsPage.automatic.test.tsx` (the whole file), `StartProjectCard.test.tsx` (79 lines),
  `projectStart.mainBranch.test.ts` (35), `ProjectRunSettings.test.tsx` (28, including the row
  order at `:235`), `ProjectPromotionCard.test.tsx:1178-1213`, `ProjectProgressStatus.test.tsx:435-536`.
- Shared fixtures: `src/shared/src/coordinator-start-cards.fixture.json` (`:39-186`),
  `owner-confirmation-review.fixture.json:526-556`, `owner-confirmation-if-confirmed.fixture.json`,
  `interaction-cards.fixture.json:533`, `:718`.
- Apple: `StartProjectCardCopyParityTests`, `ProjectRunSettingsCopyParityTests`,
  `ProjectPageParityFixtureTests:160-195`, `ProjectMainBranchCopyParityTests`,
  `ProjectMainBranchSitesCopyParityTests`, `SessionProjectCopyParityTests`,
  `ProjectStartedCopyParityTests`, `OwnerConfirmationCopyParityTests:310`, and the unit suites
  `StartProjectTests` (52 lines), `ProjectMainBranchTests` (40), `LandingObservationTests` (28).
- Android: `StartProjectCardCopyTest`, `MainBranchCopyTest`, `LandingObservationCopyTest`,
  `SessionProjectCopyParityTest`, `ProjectRunSettingsShellTest`, the screenshot tests
  `LandingCheckShotsTest` and `LandingObservationShotsTest`, and the device tests
  `TasksProjectsDeviceTest:278-288`, `RealStackDeviceTest:490-556`, `MainBranchDeviceTest:94-158`,
  `StartReviewDeviceTest:204-207`.

### 4.4 Parsers that must become tolerant first

New clients must read a payload with no `automatic`, so that the server can stop sending it later:

- OrbitKit: `ProjectStartSettings.automatic` is required in decode and in `parse`
  (`StartProject.swift:100`, `:116`); `ProjectStartSettingKey` must tolerate the stored key
  `automatic` (`:147-151`).
- Android: `ProjectStartSettings.automatic` is required (`core/cards/CardModels.kt:43`);
  `StartProjectCopy.request` answers null without it (`ProjectPage.kt:1319`);
  `ProjectStarted.readable` drops the settings line without it (`CoordinatorStartCards.kt:194-197`).
- Web: `settingsOf` rejects settings with no boolean `automatic`
  (`src/web/src/lib/projectStarted.ts:58`); `src/shared/src/project-start.ts:43` makes the field
  optional and deprecated, `:53-58` keeps the key readable, `:283` stops comparing it.

Android's seeds and fixtures also change: `src/android/scripts/a11-stack/seed*.mjs`,
`tasks-projects-fixture.py:84-85`, `:535`, `:602`, and `scripts/qa/stack.py:506`, `:530-532`, which
starts its project with `automatic: false` on purpose so that no coordinator turn enters the DS1
transcript. That dataset will gain coordinator turns, or the script pauses the project instead.

## 5. MCP and agent contract

| Where | Change |
|---|---|
| `src/runner-go/operation_catalog.go:1856-1920` (`project_request_start`: description, the `automatic` property, the merge check sentence) | Remove the `automatic` property and "Automatic on whatever you send"; the warning reads "a project branch with no merge check" |
| `src/runner-go/project_start_request.go:51-76`, `src/runner-go/project_cli.go:43`, `:214`, `:227-229`, `:250-251`, `:990`, `:1014` | Stop sending `automatic`; remove `--automatic`. An argument `automatic: false` from an agent is answered locally with the server's sentence |
| `src/runner-go/operation_catalog.go:2263`, `:2295`, `:2385` (`integration_retry` and its neighbours) | Remove "a project that is not Automatic" from the refusal lists |
| `src/runner-go/operation_catalog.go:2816`, `:4249` (`notify`), `:4158` | "In a task run of a project this goes to the project's coordinator"; drop "Automatic is off" |
| `src/runner-go/mcp.go:427-443` (`ownerConfirmationReasonDescription`), `src/runner-go/task_cli.go:293`, `:413-421`, `:508`, `:753`, `src/runner-go/agent_guide.go:119` | The reason is required for a task in no project; in a project the served criterion decides |
| `src/runner-go/mcp.go:1233` | "by the Automatic setting" reworded |
| `project_create`, `project_update` | Their schemas carry neither field today; the 403 for an old agent that sends one stays (§3.4) |
| `projects/coordinator-opening.ts` | One instruction text. The delivery-context key changes, so every formerly Manual coordinator is sent the instructions once on its next turn, and an opening rendered as Manual is not current |
| `tasks/owner-confirmed-automatic-delegation.ts:75` | "In a project, whether its tasks are done is settled by its coordinator …"; the file may keep its name |
| Primer and guide topics | The primer text does not mention the switch (`src/runner-go/agent_primer.go`). The guide line at `agent_guide.go:119` changes; bump the primer and Agent Contract versions as their tests require |
| `contracts/*.json` | No contract file names the switch: the `AUTOMATIC` hits in `project-task-refusals.contract.json`, `recovery.contract.json` and `outcome-reconciler-v2.protocol-registry.json` are dispositions. If `project-task-refusals.contract.json` lists refusal codes by door, `PROJECT_ALWAYS_AUTOMATIC` is added and `INTEGRATION_RETRY_NOT_AUTOMATIC` and `COORDINATOR_DISABLED` removed; the task checks |
| Docs that state the rule | `docs/project-integration-line-contract.md` (58 lines), `docs/owner-confirmation-review-contract.md` (42), `docs/completion-input-routing.md`, `docs/task-completion-criteria.md`, `docs/human-only-authority.md`, `docs/design/start-card-system.md`, `docs/onboarding.md:115`, `docs/evidence-undecided-to-coordinator-design.md` §2 (C1 marked gone) |
| Help | `docs/help/projects-and-tasks/what-a-project-is.md:22`, `merging-to-main.md:31`, `when-a-merge-fails.md:34`, and `docs/help/zh-Hans/projects-and-tasks/` `what-a-project-is.md:16`, `merging-to-main.md:25`, `when-a-merge-fails.md:28` |

## 6. Risks

### 6.1 What changes for the owner on day one

For each project that is Manual, started and not paused when 2210 runs:

- **Its project branch starts merging into main by itself** on the next clean check, if it lands on
  a project branch. A project with no merge check merges with nothing run on the combined tree.
- Its undecided evidence leaves the owner's list and is delivered to its coordinator within one
  tick, all revisions at once.
- Its coordinator conversation starts receiving facts as turns, and spends tokens it did not
  spend before. The fuse now meters it.
- New failures go to the coordinator. Items already open stay the owner's.
- Task-run settle banners stop.

How many: on production, 23 of 77 projects were Manual on 2026-09-29 (the measurement in 0334's
header). Since 0334 a started Manual project that an older client switched off is paused, and
those stay paused. So the projects that begin merging by themselves are the started, unpaused,
project-branch ones among today's Manual projects: expected to be a handful on production, and
unknown on the other deployments (zcc had at least one on 2026-12-04). Run §6.2 on each
deployment and record the numbers in the deploy task before promoting.

### 6.2 Read-only SQL to run before the deploy

```sql
-- 1. Manual projects by state. Only "running" changes behaviour on day one.
SELECT CASE WHEN p."status" <> 'OPEN'       THEN 'settled'
            WHEN p."started_at" IS NULL     THEN 'not started'
            WHEN p."paused_at" IS NOT NULL  THEN 'paused: ' || p."paused_reason"
            ELSE 'running' END                                  AS state,
       count(*)                                                 AS projects
  FROM "project" p
 WHERE p."coordinator_enabled" = false
 GROUP BY 1 ORDER BY 1;

-- 2. The ones that start merging into main by themselves, and whether a check guards the merge.
SELECT p."id", p."owner_id", p."title", pc."integration_ref", pc."upstream_ref",
       pc."merge_check_command" IS NOT NULL                     AS has_merge_check,
       p."coordinator_session_id" IS NOT NULL                   AS has_coordinator
  FROM "project" p
  JOIN "project_codebase" pc ON pc."project_id" = p."id" AND pc."slot" = 'primary'
 WHERE p."coordinator_enabled" = false AND p."status" = 'OPEN'
   AND p."started_at" IS NOT NULL AND p."paused_at" IS NULL
   AND pc."integration_ref" <> pc."upstream_ref"
   AND pc."delivery_mode" = 'PLATFORM';

-- 3. Coordinator standing of the running Manual projects (§2.1, D2, D3).
SELECT CASE WHEN p."coordinator_session_id" IS NULL THEN 'no coordinator'
            WHEN s."deleted_at" IS NOT NULL OR s."archived_at" IS NOT NULL
              OR s."completed_at" IS NOT NULL OR s."cancel_requested_at" IS NOT NULL
                                                    THEN 'coordinator over'
            ELSE 'coordinator live' END                         AS coordinator,
       count(*)                                                 AS projects
  FROM "project" p
  LEFT JOIN "session" s ON s."id" = p."coordinator_session_id"
 WHERE p."coordinator_enabled" = false AND p."status" = 'OPEN'
   AND p."started_at" IS NOT NULL AND p."paused_at" IS NULL
 GROUP BY 1;

-- 4. What is open on them now: evidence the coordinators will be handed, items and merge cards
--    that stay the owner's (§2.4).
SELECT (SELECT count(DISTINCT t."id") FROM "task" t
          JOIN "task_completion_evidence" e ON e."task_id" = t."id"
         WHERE t."project_id" = p."id" AND t."completion_criterion" = 'EVIDENCE_JUDGMENT'
           AND t."status" IN ('OPEN', 'IN_PROGRESS'))           AS tasks_with_evidence,
       (SELECT count(*) FROM "project_open_item" i
         WHERE i."project_id" = p."id" AND i."state" = 'OPEN'
           AND i."assignee" = 'OWNER')                          AS owner_items,
       (SELECT count(*) FROM "project_promotion" pr
         WHERE pr."project_id" = p."id" AND pr."state" = 'READY') AS merge_cards,
       p."id", p."title"
  FROM "project" p
 WHERE p."coordinator_enabled" = false AND p."status" = 'OPEN'
   AND p."started_at" IS NOT NULL AND p."paused_at" IS NULL;

-- 5. Legacy pauses that become the owner's pause.
SELECT count(*) FROM "project" WHERE "paused_reason" = 'LEGACY_AUTOMATIC_OFF';
```

Query 3's "over" is an approximation of `conversationIsOver`; the migration task writes the exact
predicate. Query 4 counts tasks with any evidence, not undecided revisions, so it is an upper bound.

### 6.3 Other risks

| Risk | Guard |
|---|---|
| A merge to main is a deploy, and a boot-time or periodic pass re-reads settled rows under the wider rule (orphan sweep, evidence queue tick, fact queue, escalation, looks-finished, `landing-observation-backfill`) | T2 proves with a PG spec that, across a restart and one tick of each pass, a flipped project is not paused, a DONE project stays DONE, and an owner item stays the owner's |
| A flipped project with an ended coordinator is paused by the sweep minutes after the deploy | §2.1 and D2: the ledger rows written in 2210, with a spec |
| A burst of coordinator turns and merges on a large deployment | The pre-deploy counts; the convergence budget and the fuse already bound each coordinator |
| An installed client flips its switch off | 409 with a sentence (§3.4). The client's own message is generic until it updates |
| An old client is the only way an owner resumes a legacy-paused project | Those clients predate 0334 (2026-09-29). Resume project exists on every later build. Query 5 says how many rows this concerns |
| An old replica writes `false` or a legacy pause during the rollout | Harmless to new code; 2211 mops up |
| 2211 changes every project's permission digest | Owned by the migration with its own reason, as 0292 did; the task lists the digest's readers (`projects/projects.service.ts:1770-1780`) and shows none compares across the migration |
| A start that used to succeed as Manual is refused because no coordinator can be opened | The refusal names what is missing; called out in the help article |
| Android's QA dataset gains coordinator turns | §4.4 |
| Old runners keep `--automatic` and the old tool text | The server's 409 says what to do; the runner release rolls out in buckets as usual |

## 7. Task breakdown

| # | Task | Files | Depends on | Size | Needs |
|---|---|---|---|---|---|
| T1 | Design board for the five points of §4.2, web, iOS/macOS and Android, light and dark | `docs/mocks/` | none | M: several surfaces, but drawings and copy only | none |
| T2 | Every project is Automatic by data, and the doors refuse off: migration 2210 (§3.2), the rule of §3.4 on PATCH, create, start and `project_request_start`, the wire constants, the legacy pause removed, `src/shared/src` types (`automatic` optional, the legacy reason gone) | `prisma/migrations/2210_*`, `prisma/schema.prisma`, `projects/dto.ts`, `projects/projects.service.ts`, `projects/projects.controller.ts`, `projects/project-acceptance.service.ts`, `projects/project-pause.ts`, `projects/project-open-item.service.ts:1566`, `runner-api/runner-projects.controller.ts`, `tasks/project-pause-dispatch.ts`, `auth/tenant-isolation-*cases.ts`, `src/shared/src/project-start.ts`, `project-progress.ts` | none | L: one migration with four statements and a compatibility table that must be exact at every door | none |
| T3 | Remove every Manual branch on the server (§1.1 to §1.8, §1.10), one instruction text, the retired refusal codes, and the spec fixtures (203 files) | the files of §1 not in T2, `projects/coordinator-opening.ts`, `common/db-write-inventory.ts` notes, `deadlock/*-fixture.ts` | T2 | XL: 50 source files and 203 specs across evidence, items, wakes, promotion and push, where one missed branch changes who decides | none |
| T4 | Runner and agent contract (§5, the runner-go rows) | `src/runner-go/operation_catalog.go`, `mcp.go`, `project_cli.go`, `project_start_request.go`, `task_cli.go`, `agent_guide.go`, their tests, `contracts/` if a code list changes | T2 | M: text and one argument, with catalog and guide tests to keep in step | none |
| T5 | Web: the switch, the start card, the copy, the tolerant parsers, the shared fixtures; OrbitKit and Android suites left at zero failures | `src/web/src/components/ProjectRunSettings.tsx`, `StartProjectCard.tsx`, `ProjectPromotionCard.tsx`, `lib/projectStart.ts`, `lib/projectStarted.ts`, `lib/sessionProjects.ts`, `lib/landingTrigger.ts`, `pages/ProjectsPage.tsx`, `index.css`, `src/shared/src/*.fixture.json`, the parity tests of §4.3 | T1, T2 | L: three surfaces, heavy test rewrites, and native parity to keep green | none |
| T6 | Apple: the same on iOS and macOS | `OrbitApp/Views/ProjectsView.swift`, `ApprovalCards.swift`, `SessionProjectPage.swift`, `ProjectMergeModel.swift`, `ProjectsModel.swift`, `OrbitKit/App/StartProject.swift`, `ProjectRunSettings.swift`, `OwnerItemCards.swift`, `SessionProjectCopy.swift`, `Models/ProjectDetail.swift`, `CriteriaDecision.swift` | T1, T5 | L: two views with layout changes plus a required decode field to relax | **Mac** |
| T7 | Android: the same, with the seeds and the QA dataset | `projects/ProjectSettings.kt`, `ProjectPage.kt`, `ProjectsScreen.kt`, `StartProjectCard.kt`, `directory/ProjectMerge.kt`, `SessionProjects.kt`, `core/cards/*.kt`, `scripts/a11-stack/*`, `scripts/qa/stack.py`, `tasks-projects-fixture.py`, `docs/*.md` | T1, T5 | L: the same surfaces plus screenshot and device tests and the seed scripts | **Android device or emulator** |
| T8 | Help and contract docs (§5, the last two rows), English and `zh-Hans` | `docs/help/**`, the docs listed in §5 | T1, T2 | S: prose that follows decided copy | none |
| T9 | Migration 2211 (§3.3): drop the column, the function and trigger rewrite, the CHECK, the schema field, the trigger census and digest helpers | `prisma/migrations/2211_*`, `prisma/schema.prisma`, `common/db-write-inventory.ts:5023`, `projects/project-contract-test-helper.ts`, `auth/tenant-isolation-fixtures.ts` | T3, and every deployment on the T2 release | L: a digest-bearing function and a gated drop that must be proven on a populated database | none |
| T10 | Final check: cross-client parity and a real-stack walk | evidence only | T3 to T8 | L: three clients, an old build and a real stack in one walk | **Mac and Android device** |

Acceptance, provable by each task and its dependencies alone:

- **T1.** The owner approves the board. It shows each of the five points on the three clients.
- **T2.** PG spec on a populated database, through the real `prisma migrate deploy`: every Manual
  project reads `coordinator_enabled = true` with `config_revision` one higher; `started_at` and
  `paused_at` are unchanged on every row; a legacy pause reads `OWNER` with the same `paused_at`; a
  project with an ended coordinator has its ledger row; a second run writes nothing. Door specs:
  each row of §3.4's table, including "nothing was written" after each 409 and no `configRevision`
  bump after an accepted `true`. A project read carries `coordinatorEnabled: true`. The tenant
  censuses are green with `automatic` removed from their bodies. The numbers of §6.2 from
  production are recorded in the task.
- **T3.** The census test of §3.2 is green: no mention of the column or the flag under
  `src/apiserver/src` outside T2's compatibility surface. `COORDINATOR_DISABLED`,
  `INTEGRATION_RETRY_NOT_AUTOMATIC` and `AUTOMATIC_OFF` are written nowhere (the last is still read
  from stored rows). PG specs: evidence in a project is delivered to a live coordinator; an item
  opens `COORDINATOR` with a live coordinator and `OWNER` / `NO_COORDINATOR` with none; a clean
  project-branch candidate is confirmed by the platform; a main-line candidate still opens the
  card (D1's default); a start always opens a coordinator; a session's OWNER_CONFIRMED in a project
  needs the criterion. The restart spec of §6.3. The apiserver suite and the PG matrix are green.
- **T4.** The catalog, guide and CLI tests are green; `project_request_start` has no `automatic`
  property; an old-shaped call with `automatic: false` against T2's server returns the 409
  sentence; the runner-go suite is green.
- **T5.** Web matches the approved board. The start body carries no `automatic`. The page renders a
  project read that has no `coordinatorEnabled`, and a started card whose settings have no
  `automatic`. Web tests green; OrbitKit and Android unit suites at zero failures;
  `copyLanguage.test.ts` green.
- **T6.** iOS and macOS match the board in light and dark (screenshots). A start request and a
  started record with no `automatic` decode and draw. `swift test` green, including the parity
  tests against T5's web sources.
- **T7.** Android matches the board and iOS (screenshots, light and dark). The same two payloads
  parse. Unit, Robolectric and device tests green; the a11 seeds and the QA stack run against T2's
  server.
- **T8.** No help article or contract doc describes a switch; the English and `zh-Hans` articles
  say the same thing; the docs check is green.
- **T9.** Through the real `prisma migrate deploy` on a populated database, twice: the column is
  gone, the gate passes, the trigger exists without the column, `project_paused_shape` refuses the
  legacy reason, and every contract row carries reason `AUTOMATIC_SWITCH_REMOVED`. The schema drift
  check and the trigger census are green. An apiserver on the T3 build boots and serves a project
  read against the migrated database.
- **T10.** One table, client by client, of every surface in §4.1 with a screenshot from each
  client in the same state, and no difference in copy. On a real stack: a project started from each
  client opens a coordinator; a clean project branch merges with a receipt; a main-line project
  still asks; a build of each client from before T5 to T7 shows its switch On and gets the 409 when
  it is switched off.

Order: T1 and T2 start at once. T3 and T4 follow T2 and do not share files. T5 follows T1 and T2,
then T6 and T7 in parallel. T8 any time after T1 and T2. T9 is held (`autoRunWhenReady: false`)
until the T2 release is on every deployment. T10 last; it does not wait for T9.

## 8. Decisions for the owner

| # | Question | Recommended default |
|---|---|---|
| D1 | A project that lands straight into main still asks before each merge, because that is the line's rule and not the switch's. Remove that card too? | No. Keep it; "The agent pushes it" under Delivery is the way out, per project. Removing it is a separate change |
| D2 | A formerly Manual project whose coordinator conversation has ended would be paused by the sweep once evidence waits. Prevent that at migration? | Yes: write the sweep's ledger row in 2210, so the project keeps running and its evidence stays the owner's card until a coordinator is opened |
| D3 | Open a coordinator for every formerly Manual project that has none? | No. The fallbacks to the owner already hold, and the project page offers to open one |
| D4 | The Manual-only behaviours of §2.5 vanish, among them an agent declaring OWNER_CONFIRMED with a reason inside a project, and settle banners for task runs | Accept all eight |
| D5 | Drop the column one release after the code (two migrations), or in the same release | Two migrations. A same-release drop breaks project reads on old replicas during the hand-over |
| D6 | An old client or agent that sends off: refuse, or ignore silently | Refuse with 409 `PROJECT_ALWAYS_AUTOMATIC`; accept on and absent |
| D7 | Exception items already open on formerly Manual projects: leave them with the owner, or hand them to the coordinators at migration | Leave them. Each card has "Ask the coordinator again" |
| D8 | Legacy pauses (`LEGACY_AUTOMATIC_OFF`) become the owner's pause, lifted only by Resume project | Yes |

**Decided 2026-12-04.** The owner chose the recommended default on D1, D2, D4 and D6, all asked directly. D3, D5, D7 and D8 follow the recommended default: each is technical, and no answer to the owner's questions bears on it.
