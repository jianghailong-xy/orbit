# Undecided evidence stays the coordinator's: retiring the owner's `EVIDENCE_UNDECIDED` card

Status: decided, revision 5 (task breakdown, §6), 2026-12-03. D1, D2 and D3 answered by the owner (§3). Owner's ask: remove the "Escalated to you · Now yours — the coordinator
didn't get to it · Evidence waiting for a decision" card. In an Automatic project, an evidence
exception is the coordinator's to handle, not the owner's.

This reverses the 2026-11-18 rule that undecided evidence reaches the owner after the project's
window (`77247f584e`, `52d50d12e5`) and the 2026-11-24 addendum that does the same for undecidable or
undelivered revisions (`09d71cfa36`, `docs/evidence-always-has-an-addressee-design.md` §10). It also
narrows, for evidence only, the wiki decision "Bounded recovery ladder instead of always-on
coordinator" (anything owed to a coordinator is handled within a bounded time **or escalated to the
owner**): for evidence, the last rung becomes "the coordinator is woken", not "the owner is asked".

## 1. What opens the card today

Two writers, one kind (`EVIDENCE_UNDECIDED`, migration 1110, key `EV:<evidenceId>`), both
OWNER / ESCALATED from birth, both with a push:

| # | Writer | When | Payload `route` |
|---|---|---|---|
| W1 | escalation tick, `openUndecidedEvidenceStatement` (`evidence-undecided.ts`), called from `open-item-escalation.service.ts` (`openUndecidedEvidenceItems`) | Coordinator-first project; latest revision undecided; the coordinator **cannot take a turn now** (`projectCoordinatorCanTake` false: switched off, filed, completed, trashed, released and not by a failure with a retry armed, or a cancel requested); `exceptionEscalationSeconds` passed since the last taken-up delivery, else since submission | null |
| W2 | orphan sweep, `escalateEvidence` (`project-orphan-sweep.service.ts`) | Revision undecidable (`UNDECIDABLE`) or never handed to anyone (`UNDELIVERED`), still unanswered `exceptionEscalationSeconds` after its first notice | `UNDECIDABLE` / `UNDELIVERED` |

The screenshot's card is W1 (its detail line is the null-route line). Its heading reads the
coordinator's reachability **now** (`coordinatorUnreachable`), so "didn't get to it" means the
coordinator could not take a turn when the item opened and is reachable again.

Separate from both, and not this card: `coordinatorHolds` (`coordinator-evidence-queue.ts`) releases a
revision a live coordinator has read to the owner's ordinary **evidence decision card** once
`exceptionEscalationSeconds` pass after the delivery was taken up, and puts it there at once when the
coordinator is over (ended, trashed, completed) or the project is not Automatic.

## 2. The cases, and who handles each after the change

Revision 2, after review (Fable 5.2, Orbit SubAgent run 3587uqNyBJE18CgvBAMpX). Paths under `src/apiserver/src`.

| Case | Today | Proposed |
|---|---|---|
| C1. Project not Automatic (switch off) | Owner's evidence card (normal path). W1 can also open an item if a delivery was once attempted | Owner's evidence card only. Not an exception: in Manual mode the owner decides evidence |
| C2. Coordinator paused, retry armed / down and coming back | Waits; delivered when back (`CoordinatorEvidenceQueueService`) | Unchanged |
| C3. Coordinator down, **no retry pending** (ladder spent, runner lost, sign-in expired, auto-retry switched off) | Waits with no end; after the window W1 opens the owner card | No evidence card and no platform wake. The failure already reached the owner as a coordinator-level signal: the auto-retry disarm publishes a final FAILED status, which pushes (`sessions/auto-retry.service.ts` disarm). Arming `retry_at` instead does not work: a spent ladder disarms again at once (`auto-retry.service.ts:760`), a lost runner disarms, and otherwise it sends CONTINUE against the owner's auto-retry switch |
| C4. Coordinator over in an Automatic project: ended by a person, completed, filed. (Trashed is already replaced at once, `projects.service.ts` after-trash hook, and the revision then waits for the new conversation) | Owner's evidence card at once (`coordinatorHolds`), plus the W1 card after the window: two cards for one revision | The project pauses, the owner gets one push, and the revision waits for the coordinator to resume (D1, owner's answer). No evidence card |
| C5. Live coordinator read it and did not decide within the window | `coordinatorHolds` drops it to the owner's evidence card | Stays HELD by the coordinator with no deadline; the coordinator gets reminder turns (D2 a, §4 item 4) |
| C6. Delivered turn sits unread on the coordinator's queue | Held, no deadline | Unchanged |
| C7. `UNDECIDABLE` revision | `tellEvidenceUndecidable` tells the task's run, or the coordinator when no run is live (`tasks/undecidable-evidence.ts`); W2 opens the owner card after the window | Same notice; W2 gone. Whoever was told restarts the task so a run submits a new revision. The owner's Restart row in the pending read (`tasks/pending-evidence-judgments.ts`) is unchanged |
| C8. `UNDELIVERED` revision | Orphan notice to the coordinator (or an owner push when there is no live one); W2 card after the window | Orphan notice and push, as today; W2 gone |

Owner evidence cards in an Automatic project that this proposal does **not** change (`coordinatorHolds`):
a fuse or no coordinator conversation, a stale standard, a coordinator that did the work itself, and
a last delivery attempt refused for a reason other than a pause, only recorded, or still in flight.
These are the ordinary evidence decision card, not the "Escalated to you" card.

## 3. Decisions for the owner

**D1. A revision whose coordinator is over (C4). Owner's answer (2026-12-03): pause the project,
notify the owner, and wait for the coordinator to resume.** Neither alternative put to them (the owner's
ordinary evidence card; a platform-opened new coordinator) was taken. So:
- The sweep, finding an unanswered revision in an Automatic, started, unpaused project whose
  coordinator conversation is over, pauses the project with a new reason `COORDINATOR_ENDED` and sends
  one push ("<project>: paused — its coordinator has ended and evidence is waiting for it"). Once per
  coordinator conversation: the ledger is `project_orphan_notice` key `COORDINATOR_ENDED:<sessionId>`,
  written with the triggering revision's task, kind `EVIDENCE`, recipient `OWNER` (0585 requires a
  task and holds `kind` to a closed set, so no migration is needed for it).
- Only a started project pauses (0334's CHECK holds a pause to a started one). In an Automatic project
  that has not started, the revision stays the owner's ordinary evidence card.
- Where the revision is, for an over coordinator (`coordinatorHolds`), read from the ledger so the
  5-minute gap before the sweep pauses does not flash the owner's card: no ledger row yet → WAITING;
  ledger row and the project paused `COORDINATOR_ENDED` → WAITING; ledger row and not so paused (the
  owner resumed) → the owner's card.
- The pause lifts by itself, on the sweep's next pass (up to 5 minutes), when the project's
  coordinator is no longer over (`!conversationIsOver`): the owner revived the
  ended conversation by writing to it, or a new coordinator was opened (trash, Replace, an agent's
  `ensureCoordinator`). Only a `COORDINATOR_ENDED` pause lifts this way, never the owner's own. The
  evidence queue then delivers as it does for a coordinator back from a pause.
- The owner may press Resume without bringing a coordinator back. Then the revision is the owner's
  ordinary evidence card (the owner chose to go on without one), and the same coordinator conversation
  does not pause the project again (the ledger key above). Any owner pause write turns the reason into
  `OWNER` (`ownerPauseWrite`), so an owner's pause is never lifted by the coordinator coming back.
- `projectPauseState` (`project-pause.ts`) and the dispatch refusal (`tasks/project-pause-dispatch.ts`)
  fold an unknown reason into `OWNER`; both learn `COORDINATOR_ENDED`, so an agent refused a start is
  told the coordinator ended, not that the owner paused.

**D2. A live coordinator that read it and did not decide (C5). Owner's answer (2026-12-03): (a).** no deadline,
and reminder turns to the coordinator. One reminder and then silence would recreate the 8-day case,
so they repeat with a doubling gap (window, 2× window, 4× window, …: with the 2 h default, seven in
the first week, then rarer), they stop once the revision is decided or replaced, they are plain text
turns (no client change), and none is written to a paused
conversation (a turn written there disarms its retry, `coordinator-evidence-queue.ts` header).
Alternative (b): keep today's hold expiry to the owner's evidence card.

**D3. A coordinator that stays down (C3). Owner's answer (2026-12-03): it must be visible in the
session list.** No platform wake (below), but the project's coordinator conversation, down with no
retry pending, is marked as such in the session list on every client, so the owner sees it without
opening the project.

**C3, wake (no decision needed unless the owner disagrees):** no platform wake for a coordinator that is
down with no retry. Waking it would break G6 and the auto-retry opt-out; the owner already has the
failure push.

## 4. Changes (D1 = pause, D2 = a)

Server
1. Drop W1: remove `openUndecidedEvidenceItems` and its push from the tick chain
   (`open-item-escalation.service.ts`), and `openUndecidedEvidenceStatement`.
2. Drop W2: remove `escalateEvidence` / `openEvidenceItem` and its push from the sweep. `reportOrphans` stays.
3. Retire existing and straggler cards through the backstop, not a one-shot UPDATE: a migration widens
   `project_open_item_resolution_chk` (migration 1110) with `RETIRED`; `RETIRED` joins
   `OPEN_ITEM_RESOLUTIONS`; `evidenceUndecidedOwed` returns false and `evidenceUndecidedEnding`
   returns `RETIRED`. Every reader then drops the item (`openItemOwed`), and `reconcile` closes OPEN
   rows each tick with its badge recount, including any a not-yet-upgraded replica opens during a
   rolling deploy.
4. C5 reminder: `coordinatorHolds` keeps a live, read delivery HELD with no clock. The sweep writes a
   reminder turn to the coordinator when the revision has been held past window × 2^n since the
   delivery was taken up, skipping a paused conversation. Ledger: `project_orphan_notice` key
   `EVIDENCE_REMIND:<evidenceId>:<n>` (check 0585's `kind`/`recipient` constraints), turn key derived
   from it so a sweep cut off between turn and row replays rather than repeats. Note: the sweep skips
   paused projects; so did nothing in C5 before (the hold expiry is a read), so that is acceptable.
5. D1 pause: a migration widens 0334's `paused_reason` CHECK with `COORDINATOR_ENDED`. The sweep
   writes the pause and its push (its paused-project skip must not hide the lift: the lift check runs
   for projects paused with this reason). `coordinatorHolds` returns WAITING, not the owner's card, for
   a revision whose project is paused `COORDINATOR_ENDED` and whose coordinator is over, and the owner's
   card again after the owner's Resume with that coordinator still over. Clients need no change: they
   draw any pause as Paused, and the owner's Resume already clears `paused_at` and `paused_reason`.
   Copy for the pause reason on the project page is a later, board-first change if the owner wants it.
   As built (T4): in a started project, a delivery to a coordinator that is over is refused before the
   conversation is asked, with a refusal of its own (`DELIVERY_COORDINATOR_ENDED`,
   `completion-evidence.producer.ts`). `coordinatorHolds` reads it like the pause refusal, so the
   revision waits and the queue delivers it once the coordinator is back. A refusal by the conversation
   itself (`DELIVERY_COORDINATOR_SESSION_UNAVAILABLE`: an unstarted project, a replica from before this
   change) stays the owner's card and pauses nothing. What the sweep pauses over is a revision that
   waits this way, so an undecidable one, or one the coordinator took part in, pauses nothing either.
   The push opens the ended conversation (`sessionID`), where writing to it brings the coordinator back.
6. Kept: the kind, the decision and revision edges, `evidenceUndecidedDetailLine` (historical rows).
7. Clients: no change for items 1-6 (only web and shared name the kind; no client decodes
   `resolution`). D3 does change clients: see §6, T5-T8.

Tests and censuses
- `evidence-undecided.pg.spec.ts`, `undecidable-evidence-escalation.pg.spec.ts`: opening cases become
  "no owner item is opened"; an OPEN row is retired by `reconcile`; C5 reminder cases (repeat gaps,
  paused skip, replay after a cut-off); the hold no longer expires to the owner.
- `coordinator-evidence-queue` specs that assert the hold expiry.
- `db-write-inventory.ts`, `owner-item-push-sites.spec.ts`, `project-provenance-epoch.spec.ts` (SC7
  allow-list if `evidence-undecided.ts`' provenance read goes), `task-judgment-data-preserved.spec.ts`
  (migration ledger list).

Docs
- Headers of `evidence-undecided.ts`, `project-orphan-sweep.service.ts` ("ONE CLOCK"),
  `coordinator-evidence-queue.ts` (HELD rule); `docs/evidence-always-has-an-addressee-design.md` §10
  marked superseded by this document.

## 5. Risks

- **What is left uncovered:** a coordinator that stays down (C3), and C7/C8 after their one notice,
  get no evidence-level prompt; the owner sees the coordinator's failure push and its state, and the
  pending read. A coordinator that keeps getting reminders and never decides is visible only in its
  own conversation.
- Reminders cost tokens on the coordinator; the doubling gap keeps them logarithmic in the wait (seven in the first week at the 2 h default).
- Other exception kinds still escalate to the owner when their coordinator cannot take a turn
  (`6d6eeaf894`). This proposal is evidence-only.

## 6. Task breakdown

Broken down by Fable 5.2 (Orbit SubAgent run 3588BeTIUYInnM1Po8190); its doc fixes are folded into §3
and §4 above.

**D3, what is missing.** The server already sends what the marker needs on every session row:
`released`, `lastTurnOutcome`, `endReason`, `waitingOn`, `retryAt` and
`projectMembership.role = 'COORDINATOR'` (`src/shared/src/realtime.ts`). A plain session row already
draws Failed (no retry) or Retrying on all three clients (`src/web/src/lib/sessionDisplay.ts`,
OrbitKit `App/SessionDisplay.swift`, Android `directory/SessionDisplay.kt`). But in the session list a
project's coordinator row is folded into the project row, and that row draws none of it: its
indicator is only needs-you or running (`src/web/src/lib/sessionProjects.ts`, `indicator:`), and the
coordinator's own line is the last branch, behind waiting members, the pause, items and landing. So
D3 is a client-only marker on the project row, derived from `row.coordinator`'s existing facts, on
three clients, board first. It keys on `retryAt`, not `waitingOn`: a failed coordinator with a
scheduled wake-up reads `waitingOn = WAKE` and would otherwise draw Retrying.

| # | Task | Depends on | Size | Acceptance (short) |
|---|---|---|---|---|
| T1 | One migration widens `project_open_item_resolution_chk` with `RETIRED` and 0334's `paused_reason` CHECK with `COORDINATOR_ENDED`; `OPEN_ITEM_RESOLUTIONS` and shared `ProjectPauseReason` learn them. No writer | none | S | PG spec inserts both new values and the old ones; migration runs twice; ledger list in `task-judgment-data-preserved.spec.ts` |
| T2 | Stop opening the owner card (W1, W2) and their pushes; `evidenceUndecidedOwed` false, ending `RETIRED`; headers; addendum §10 marked superseded | T1 | L | `evidence-undecided.pg.spec.ts`, `undecidable-evidence-escalation.pg.spec.ts`: no item opens, a seeded OPEN row is retired by `reconcile` and the badge recounts; doors, inventory, push-site and SC7 censuses green; web historical-row test still green |
| T3 | Read evidence stays HELD with no deadline; reminder turns at window × 2^n, paused skip, ledger `EVIDENCE_REMIND:<evidenceId>:<n>` (kind `EVIDENCE`, recipient `COORDINATOR`) | after T2 | L | queue specs: hold no longer expires; PG: 1×/2×/4× gaps, paused skip, replay after a cut-off, none after a decision or newer revision; inventory |
| T4 | Pause on an ended coordinator (§3 D1): sweep pause + push + lift query, `coordinatorHolds` three-way read, pause-reason handling | T1, after T3 | XL | new `coordinator-ended-pause.pg.spec.ts`: once per conversation with one push; WAITING before and during; lift on revive, replace and `ensureCoordinator`, then delivery; owner Resume → owner's card, no re-pause; owner pause never lifted; unstarted project untouched; pause unit specs, push-site census, inventory |
| T5 | Board: project row whose coordinator is down (no retry), retrying, or ended and paused; web, iOS/macOS, Android, light and dark (`docs/mocks/`, sparse: `git sparse-checkout add docs/mocks`) | none | S | owner approves the board |
| T6 | Web project-row marker (`sessionProjects.ts`, project row content, `SESSION_PROJECT_COPY`) | T5 | M | `sessionProjects` tests and a row render test |
| T7 | Apple project-row marker (`SessionProjectGrouping.swift`, `SessionProjectPage.swift`) | T5, T6 | M | OrbitKit tests, copy parity |
| T8 | Android project-row marker (`SessionProjects.kt`, `SessionProjectPage.kt`) | T5, T6 | M | unit + Robolectric row tests, copy parity |

Order and conflicts:
- T1 and T5 start at once. T2 → T3 → T4 run in series: all three edit `project-orphan-sweep.service.ts`,
  `db-write-inventory.ts` and `evidence-undecided.pg.spec.ts`, and T3/T4 both edit
  `coordinator-evidence-queue.ts`. T6-T8 use only existing server fields, so they run alongside
  T2-T4; T7 and T8 in parallel after T6 (copy parity reads the web constants).
- One migration (T1) on purpose: one ledger-list edit, one number. Rescan main for the next free
  number when building it.
- Deploy: T1 ships in the same or an earlier release than T2 and T4 (migrations apply at boot).
  Old replicas mid-roll are harmless: their W1 may open a card and push, which the new `reconcile`
  retires; they fold `COORDINATOR_ENDED` into `OWNER` and skip paused projects. Each step is safe on
  its own in this order: after T2 alone, C4 and C5 fall to the ordinary evidence card as today,
  without the duplicate.
