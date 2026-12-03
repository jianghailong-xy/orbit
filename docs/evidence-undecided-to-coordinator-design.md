# Undecided evidence stays the coordinator's: retiring the owner's `EVIDENCE_UNDECIDED` card

Status: proposal, 2026-12-03. Owner's ask: remove the "Escalated to you · Now yours — the coordinator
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

| Case | Today | Proposed |
|---|---|---|
| C1. Project not Automatic (switch off) | Owner's evidence card (normal path). W1 can also open an item if a delivery was once attempted | Owner's evidence card only. W1 gone. Not an exception: in Manual mode the owner decides evidence |
| C2. Coordinator paused, retry armed / down and coming back | Waits; delivered when back (`CoordinatorEvidenceQueueService`) | Unchanged |
| C3. Coordinator down, **no retry pending** (e.g. weekly limit, runner lost) | Waits with no end; after the window W1 opens the owner card | No card. After the window, the platform **arms one retry** on the coordinator (`retry_at = now()`), as the owner's Retry would, once per revision. The existing auto-retry path revives it and the evidence queue delivers. If the revival fails again, it waits; nothing further is opened |
| C4. Coordinator over (ended by a person, trashed, completed) in an Automatic project | Owner's evidence card at once (`coordinatorHolds`), plus the W1 card after the window: two cards for one revision | No W1 card. **Decision needed (D1)**, below |
| C5. Live coordinator read it and did not decide within the window | `coordinatorHolds` drops it to the owner's evidence card | **Decision needed (D2)**, below. W1 never fired here (the coordinator could take a turn) |
| C6. Delivered turn sits unread on the coordinator's queue | Held, no deadline | Unchanged |
| C7. `UNDECIDABLE` revision | Run/coordinator told (`tellEvidenceUndecidable`); W2 opens the owner card after the window | Coordinator told, as today; W2 gone. The coordinator restarts the task so a run submits a new revision |
| C8. `UNDELIVERED` revision | Orphan notice to the coordinator (or an owner push when there is none); W2 card after the window | Orphan notice, as today; W2 gone |

## 3. Decisions for the owner

**D1. A revision whose coordinator is over (C4).**
- (a) *Recommended.* Open the project's next coordinator conversation and deliver to it, the way
  trashing a coordinator already opens the next one at once (owner decision 2026-11-14,
  `projects.service.ts`, after-trash hook) and the way `ensureCoordinator` rotates an unreachable one.
  This touches §0.3 G6 ("a platform turn never revives a conversation"): it does not revive the ended
  conversation, it opens a new one. It changes `coordinatorHolds`' "over → owner's card" arm.
- (b) Keep today's owner evidence card for C4 (only the duplicate W1 card goes). Smallest change;
  the owner still decides evidence whenever a coordinator was ended.

**D2. A live coordinator that read it and did not decide (C5).**
- (a) *Recommended.* No deadline: the revision stays HELD by the coordinator, and after the window
  the platform sends the coordinator **one** reminder turn per revision ("this revision has waited N
  hours for your decision"). Matches the owner's 2026-10-08 rule that the coordinator owns its work
  and no timer hands it to the owner.
- (b) Keep today's hold expiry to the owner's evidence card. Out of scope of "this card".

## 4. Changes (with D1 = a, D2 = a)

Server
1. Drop W1: remove `openUndecidedEvidenceItems` from the tick chain and
   `openUndecidedEvidenceStatement`.
2. Drop W2: remove `escalateEvidence` / `openEvidenceItem` from the sweep. `reportOrphans` stays.
3. C3: in the sweep, for a WAITING revision whose coordinator is down with no `retry_at`, past the
   window from submission or the last taken-up delivery, arm the retry once per revision. The "once"
   ledger is `project_orphan_notice` with a new key `EVIDENCE_WAKE:<evidenceId>`, so no new table.
4. C5 (D2 a): `coordinatorHolds` keeps a live, read delivery HELD with no clock. The sweep writes one
   reminder turn per revision past the window (ledger key `EVIDENCE_REMIND:<evidenceId>`, turn key
   derived from it, so a sweep cut off between turn and row replays rather than repeats).
5. C4 (D1 a): an Automatic project whose coordinator is over and that has an unanswered revision
   opens its next coordinator through the trash hook's path; the evidence queue then delivers.
   The pending read and "Needs you" count take the revision as WAITING for the new conversation,
   not as the owner's.
6. Existing cards: one migration resolves every OPEN `EVIDENCE_UNDECIDED` row
   (`state = 'RESOLVED'`, `resolved_by = 'PLATFORM'`, `resolution = 'RETIRED'`, `resolved_at = now()`).
   `RETIRED` is added to the resolution union in `project-open-item.ts`.
7. Kept as is: the kind, its readers, `evidenceUndecidedOwed` and the backstop, the decision and
   revision edges, `evidenceUndecidedDetailLine`. They render and close historical rows and rows a
   not-yet-upgraded replica opens during a rolling deploy (`EV:` keys are never reopened once written).
8. Clients: no change. They keep drawing a historical row; nothing new reaches them. A later cleanup
   can drop the kind from web, Apple and Android once no OPEN row can exist.

Tests and censuses
- `evidence-undecided.pg.spec.ts` and `undecidable-evidence-escalation.pg.spec.ts`: the opening cases
  become "no owner item is opened" plus the C3 retry and C5 reminder cases; the edge/backstop cases stay.
- `db-write-inventory.ts` (the tick's fourth write and the sweep's insert go; the reminder turn, the
  retry arm and the migration come in), `owner-item-push-sites.spec.ts`, `project-provenance-epoch.spec.ts`
  (SC7 allow-list for `evidence-undecided.ts` if its provenance read goes),
  `task-judgment-data-preserved.spec.ts` (migration ledger list).

Docs
- Header of `evidence-undecided.ts`, `project-orphan-sweep.service.ts` ("ONE CLOCK"),
  `coordinator-evidence-queue.ts`; `docs/evidence-always-has-an-addressee-design.md` §10 marked
  superseded by this document.

## 5. Risks

- **The 8-day silence comes back** (the incident 1110 was written for). Covered by C3's retry arm and
  C5's reminder: the coordinator is always woken; the owner is not asked. What is not covered: a
  coordinator that is woken and still never decides. The project page's evidence state and the
  coordinator's own status remain the owner's view of that.
- **Arming a retry on a weekly-limited coordinator** fails again in seconds. One arm per revision
  bounds it; it never loops.
- **D1 a opens conversations the owner did not ask for** after they ended one on purpose. Only for an
  Automatic project with an unanswered revision, the same condition the trash hook already acts on.
- Other exception kinds still escalate to the owner when their coordinator cannot take a turn
  (`6d6eeaf894`). This proposal is evidence-only; the same question for the other kinds is separate.
