# Undecided evidence stays the coordinator's: retiring the owner's `EVIDENCE_UNDECIDED` card

Status: decided, revision 4, 2026-12-03. D1, D2 and D3 answered by the owner (§3). Owner's ask: remove the "Escalated to you · Now yours — the coordinator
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
  coordinator conversation: the ledger is `project_orphan_notice` key `COORDINATOR_ENDED:<sessionId>`.
- While so paused, the revision is WAITING for the project's coordinator, not the owner's card.
- The pause lifts by itself when the project's coordinator is reachable again: the owner revived the
  ended conversation by writing to it, or a new coordinator was opened (trash, Replace, an agent's
  `ensureCoordinator`). Only a `COORDINATOR_ENDED` pause lifts this way, never the owner's own. The
  evidence queue then delivers as it does for a coordinator back from a pause.
- The owner may press Resume without bringing a coordinator back. Then the revision is the owner's
  ordinary evidence card (the owner chose to go on without one), and the same coordinator conversation
  does not pause the project again (the ledger key above).

**D2. A live coordinator that read it and did not decide (C5). Owner's answer (2026-12-03): (a).** no deadline,
and reminder turns to the coordinator. One reminder and then silence would recreate the 8-day case,
so they repeat with a doubling gap (window, 2× window, 4× window, …), and none is written to a paused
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
6. Kept: the kind, the decision and revision edges, `evidenceUndecidedDetailLine` (historical rows).
7. Clients: no change. Only web and shared name the kind; no client decodes `resolution`.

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
- Reminders cost tokens on the coordinator; the doubling gap bounds them to a handful per revision.
- Other exception kinds still escalate to the owner when their coordinator cannot take a turn
  (`6d6eeaf894`). This proposal is evidence-only.
