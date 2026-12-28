import { Prisma } from '@prisma/client';
import { seenAmong } from '../auth/work-places';
import { viewerFrom, type WorkReader } from '../auth/work-visibility';
import { OWNER_HELD_CANDIDATE_WHERE } from './landing-owner-review';
import type {
  SessionOwnerItem,
  SessionOwnerRequest,
  SessionOwnerRequestKind,
  SessionTaskMoveGroup,
  SessionWaitingKind,
} from '@orbit/shared';

import {
  countEvidenceCardsOutsideProjects,
  countPendingEvidenceJudgments,
} from '../tasks/pending-evidence-judgments';
import { readWaitingOwnerConfirmations } from '../tasks/owner-confirmation-read';
import { CRITERIA_WEAKENING_EFFECT_CLASS } from './criteria-weakening-intent';
import { stillUnanswered } from './criteria-pending-decisions';
import { awaitingOwnerCandidateTitle } from './landing-candidate';
import { branchName, mainBranchOf } from './project-criterion-landing';
import { openItemsBeingRedone, openItemsNoLongerOwed, ownerItemKind, ownerItemNeed } from './project-open-item';
import { ownerDecisionSessionIncluded, ownerDecisionSessionScope } from './owner-decision-scope';
import { projectsToRecordAsDone } from './project-looks-finished';
import { projectsReadyToClose } from './project-done-request';
import { FILED_BY_A_SESSION, filedBySession } from '../owner-requests/owner-request-origin';
import {
  projectsAwaitingStandardSetConfirmation,
  projectsReadyToStart,
} from './standard-set-awaiting-confirmation';

/**
 * How many decisions only the ACCOUNT OWNER can take are waiting on each of their conversations,
 * and which conversation each of them is waiting on. A SIGNAL. Never a credential.
 *
 * WHY THIS EXISTS
 * ---------------
 * "Needs you" on the session list was `approval.count({ status: 'PENDING' })` and nothing else, so
 * it was wrong in both directions at once. It stayed dark while a real criteria decision sat
 * unanswered — because the decision door deliberately writes no `Approval` row (§3 of this
 * project's instructions: that table has no project, action or digest column, and its `input` is
 * whatever the agent's own call said, so it can witness "somebody clicked an option on a tool call"
 * and never "somebody approved action D") — and it stayed lit for eight hours on an `AskUserQuestion`
 * whose tool call had been abandoned.
 *
 * The rule that keeps the Approval table out of the decision door is about AUTHORITY, and this is
 * not authority. Counting is not granting: what a count can be wrong about is whether the badge
 * lights, and the door re-reads every fact it needs under the project lock regardless of what any
 * badge said. So the count learns about owner decisions, and the door does not learn about the
 * count.
 *
 * WHAT IT RETURNS, AND WHAT IT DELIBERATELY DOES NOT
 * --------------------------------------------------
 * A number and an address: how many, and the conversation to open. Nothing else — and in
 * particular NOT the proposal's one-time `commitToken`, which is the decision door's second key.
 * `readPendingCriteriaDecisions` (the shape this composes) never SELECTs that column at all;
 * `readPendingCriteriaDecisionsForOwner` is the one read that does, it is on the owner's own rail,
 * and this is not it. `sessions/needs-you-owner-decision.pg.spec.ts` case (3) walks whatever this
 * returns by FIELD NAME rather than by eye — paired with the owner read, where the same scan must
 * FIND one — so the day somebody widens the select for convenience the check that says why they
 * must not is already in front of them.
 *
 * WHERE THE COUNT LANDS
 * ---------------------
 * On the project's coordinator conversation, because that conversation's page is where the decision
 * cards are drawn (`CriteriaDecisionCard.tsx` and `EvidenceDecisionCard.tsx`, each from its own
 * pending read) and therefore the place a person who follows the badge arrives at an answerable
 * card. A project with no coordinator bound has nowhere to send them and is not counted: a lit badge
 * that opens nothing is worse than a dark one. Same reason the conversation has to be an OPEN one — a
 * badge is a "go here now", and here cannot be a conversation the owner filed away or threw out. The
 * question itself is not lost by that: it is a derived read of the ledger
 * (`criteria-pending-decisions.ts`, `pending-evidence-judgments.ts`), still returned by its own
 * read, and this only decides where the badge points.
 *
 * Three kinds land there: a held criteria proposal, a task's evidence revision waiting on a CONFIRM
 * or a SEND_BACK, and a project whose standard set nobody has confirmed. The second counts exactly
 * the rows the evidence card draws — decidable, decidable FROM the coordinator, and in the
 * coordinator's own project (`countPendingEvidenceJudgments`) — because a revision the door would
 * refuse from anyone is the submitter's to refile and puts no card here. The third is the same rule
 * once more (`projectsAwaitingStandardSetConfirmation`, which is the confirmation card's own four
 * facts): the card is drawn in this conversation and nobody has answered it, so the row lights. It
 * was the hole the criteria decision had before it was counted here — a plan written, a
 * confirmation waiting, and a session list that read it as an idle reply. The shape is a list of
 * counts per conversation rather than one number so each kind adds a source here and changes
 * nothing at either call site.
 *
 * A third kind lands somewhere else, for the same reason: an OWNER_CONFIRMED task whose run is
 * waiting for its owner to confirm it done is counted on the task's OWN session, because that is
 * where its confirmation card is drawn — in any project or none. It carries its kind, so the row
 * can say "Waiting for your confirmation" instead of the word an approval gets.
 *
 * And an evidence revision of a task in no project lands on the conversation ITS card is drawn in —
 * the dispatching session once it has stopped holding the revision, or the task's run when that
 * session is in Trash or there is none (`evidence-review.ts`, `countEvidenceCardsOutsideProjects`).
 * Same rule: the badge points where the card is.
 */
/**
 * Which kind of question a signal counts. `PROJECT_DECISION` is a coordinator's: a held criteria
 * proposal or an evidence revision. `OWNER_CONFIRMATION` is an OWNER_CONFIRMED task's run waiting
 * for its owner to confirm it done or send it back, counted on the task's own session.
 *
 * `OWNER_ITEM` is the third: one of the four things a project waits on its owner in person for —
 * the merge they confirm, the question their coordinator asked, the exception that became theirs,
 * the pause they lift (contract §7.6 V13). It lands on the coordinator's conversation for the same
 * reason `PROJECT_DECISION` does: that is where the card is drawn. An item still with the
 * coordinator is not counted at all — somebody is already on it, and a badge about it would be
 * telling the owner to go do work that is being done (owner decision 10).
 *
 * `EVIDENCE_DECISION` is an evidence revision of a task in no project that nobody else is deciding —
 * the session that dispatched it did not in time, or there is no such session: the owner's evidence
 * card, in the conversation it is drawn in. Its own kind because it is no project's decision; its row says what a project's evidence
 * card's row says ("Waiting for approval"), so it has no waiting kind of its own.
 *
 * `START_REQUEST` is a project that has not been started and whose coordinator has asked to start
 * it (`project_request_start`): the "Start this project?" card in the coordinator conversation. Kept
 * apart from `PROJECT_DECISION` because the row says it in words of its own — "Ready to start" — and
 * apart from the four owner items because it is none of them: nothing escalated, and nothing pushes.
 * Nor is the row one of the sessions that need you: nothing is blocked on the start, so the
 * per-workspace tally (`workspaceSessionCounts`) and the clients' bar leave out a row whose only
 * wait is this one, and the count here is what lets the row say its words.
 *
 * `DONE_REQUEST` is its counterpart at the other end: an OPEN project whose coordinator has asked its
 * owner to record it done (`project_request_done`) — the "Is this project done?" card, and a row that
 * says "Ready to close". Apart from the others for the same two reasons. `RECORD_AS_DONE` is the same
 * question when nobody asked it: a project that looks finished, past its escalation window with no
 * request, and a row that says "Record as done…".
 *
 * `OWNER_REQUEST` is an open `request_owner_action` request (PENDING and not past its deadline),
 * counted on the session that asked it, because that is where its card is drawn: one per request,
 * and the row says the request's kind in words of its own ("Decision for you", "Key needed", …).
 *
 * `MOVE_REQUEST` is a PENDING MOVE_TASK crossing, counted on the session that asked for it AND on
 * the target project's coordinator conversation (for a move out of every project, which has no
 * target, the source project's) — the move card is drawn in both, from the same rows. One session's
 * moves out of one project into another are one group: the count is the number of groups (one card
 * each), and the row says the number of moves ("Approve 8 task moves").
 *
 * `CROSSING_REQUEST` is a PENDING FILE_TASK crossing (new work filed into another project), counted
 * on the target project's coordinator conversation, where its decision card is drawn. It has no row
 * word of its own: the row keeps "Waiting for approval".
 *
 * `SCHEDULE_CARD` is a PENDING schedule change request a conversation raised (`schedule_create`, or a
 * `schedule_update` outside the envelope): the "Create scheduled task?" or envelope card, drawn in that
 * conversation, which writes nothing until the owner presses it. Counted on the asking session, one per
 * card. A scheduled run's own request is left out: it is already a `SCHEDULE_WIDEN` owner request in
 * Waiting on you, and counting it here would light the same card twice. No row word of its own either.
 */
export type OwnerDecisionKind =
  | 'PROJECT_DECISION'
  | 'EVIDENCE_DECISION'
  | 'OWNER_CONFIRMATION'
  | 'OWNER_ITEM'
  | 'START_REQUEST'
  | 'DONE_REQUEST'
  | 'RECORD_AS_DONE'
  | 'OWNER_REQUEST'
  | 'MOVE_REQUEST'
  | 'CROSSING_REQUEST'
  | 'SCHEDULE_CARD';

export interface OwnerDecisionSignal {
  /** The conversation to open: the project's bound coordinator, or the waiting task's own session.
   *  This is the whole "where". */
  sessionId: string;
  /** The project whose ruler or task is being decided; null for a task filed under no project. */
  projectId: string | null;
  /** How many owner decisions are waiting there. Always ≥ 1; a zero is simply not a row. */
  count: number;
  kind: OwnerDecisionKind;
  /** The owner items themselves, oldest first — only for `OWNER_ITEM`. The count alone can say
   *  that something is waiting; the Needs-you banner has to say WHICH of the four it is and open
   *  the card, and a client cannot re-derive either from a number (§7.6 V13). */
  items?: Array<SessionOwnerItem<Date>>;
  /** The open owner requests, oldest first — only for `OWNER_REQUEST`. */
  requests?: Array<SessionOwnerRequest<Date>>;
  /** The waiting move groups, oldest first — only for `MOVE_REQUEST`. */
  moves?: Array<SessionTaskMoveGroup<Date>>;
  /** The ids of the waiting cards — only for `SCHEDULE_CARD`. */
  scheduleCards?: string[];
}

/**
 * The owner decisions waiting on each of this owner's conversations: their coordinators' project
 * decisions, and the task sessions an owner confirmation is waiting on (`owner-confirmation-read.ts`,
 * which counts exactly the question the confirmation card in that session is drawn for).
 *
 * `sessionIds` narrows it to a page of the session list; omitting it asks about every conversation,
 * which is what the per-workspace tallies need. An empty array is a question with an empty answer,
 * and is answered without touching the database.
 *
 * In a team a conversation may be asked about work its reader does not see: a private task filed from
 * it, or a move out of a private project. The reader is told of neither.
 */
export async function readOwnerDecisionSignals(
  tx: Prisma.TransactionClient,
  reader: WorkReader,
  scope?: { sessionIds?: readonly string[] },
): Promise<OwnerDecisionSignal[]> {
  const { ownerId } = viewerFrom(reader);
  const sessionIds = scope?.sessionIds;
  if (sessionIds && sessionIds.length === 0) return [];
  const confirmations = await readWaitingOwnerConfirmations(tx, ownerId, scope);
  return [
    ...(await readProjectDecisionSignals(tx, ownerId, sessionIds)),
    ...(await readDispatchedEvidenceSignals(tx, reader, sessionIds)),
    ...(await readOwnerItemSignals(tx, ownerId, sessionIds)),
    ...(await readRecordAsDoneSignals(tx, ownerId, sessionIds)),
    ...(await readOwnerRequestSignals(tx, ownerId, sessionIds)),
    ...(await readMoveRequestSignals(tx, reader, sessionIds)),
    ...(await readCrossingRequestSignals(tx, reader, sessionIds)),
    ...(await readScheduleCardSignals(tx, ownerId, sessionIds)),
    ...confirmations.map((waiting) => ({
      sessionId: waiting.sessionId,
      projectId: waiting.projectId,
      count: 1,
      kind: 'OWNER_CONFIRMATION' as const,
    })),
  ];
}

/**
 * The project decisions waiting on each of this owner's coordinator conversations.
 *
 * Three queries for proposals whatever the number of projects: the coordinators, their filed
 * proposals, and the one that says which of those were answered. The per-project read next door
 * additionally computes a seal per project in order to say whether each proposal can be DECIDED
 * today; a count has no use for that — an undecidable proposal is still a question waiting on the
 * owner — so it is not paid for here. Evidence is the opposite case, as the header says, so its
 * count does ask the door's two checks of each unanswered revision; those are a handful at most.
 */
async function readProjectDecisionSignals(
  tx: Prisma.TransactionClient,
  ownerId: string,
  sessionIds: readonly string[] | undefined,
): Promise<OwnerDecisionSignal[]> {
  const scope = ownerDecisionSessionScope(sessionIds);
  const coordinated = (await tx.project.findMany({
    where: {
      ownerId,
      coordinatorSessionId: scope.sqlIds ? { in: [...scope.sqlIds] } : { not: null },
      // The Open scope, spelled the way `workspaceSessionCounts` spells it, because that is the
      // scope both counting reads live in. `archivedAt` is the legacy mirror of `completedAt` and
      // is named beside it for the same reason it is named there.
      coordinatorSession: { completedAt: null, archivedAt: null, deletedAt: null },
    },
    select: { id: true, coordinatorSessionId: true, coordinatorSession: { select: { taskId: true } } },
  })).filter((project) => project.coordinatorSessionId != null
    && ownerDecisionSessionIncluded(scope, project.coordinatorSessionId));
  if (coordinated.length === 0) return [];

  const filed = await tx.projectRatifiedActionIntent.findMany({
    where: {
      ownerId,
      projectId: { in: coordinated.map((project) => project.id) },
      effectClass: CRITERIA_WEAKENING_EFFECT_CLASS,
    },
    select: { id: true, projectId: true, action: true },
  });
  const waiting = await stillUnanswered(tx, filed);

  const byProject = new Map<string, number>();
  for (const row of waiting) {
    if (row.projectId == null) continue;
    byProject.set(row.projectId, (byProject.get(row.projectId) ?? 0) + 1);
  }
  const evidence = await countPendingEvidenceJudgments(
    tx,
    ownerId,
    coordinated.flatMap((project) => (project.coordinatorSessionId == null ? [] : [{
      projectId: project.id,
      session: { id: project.coordinatorSessionId, taskId: project.coordinatorSession?.taskId ?? null },
    }])),
  );
  for (const [projectId, count] of evidence) {
    byProject.set(projectId, (byProject.get(projectId) ?? 0) + count);
  }
  // And the confirmation card's own question, which is open for exactly one reason and closes for
  // exactly one — the set standing now is the one somebody signed.
  const awaitingConfirmation = await projectsAwaitingStandardSetConfirmation(
    tx,
    ownerId,
    coordinated.map((project) => project.id),
  );
  for (const projectId of awaitingConfirmation) {
    byProject.set(projectId, (byProject.get(projectId) ?? 0) + 1);
  }

  // And the start card's question, for a project nobody has started yet: one per project, on its
  // own kind, because the row names it in words of its own.
  const readyToStart = await projectsReadyToStart(
    tx,
    ownerId,
    coordinated.map((project) => project.id),
  );
  // And the done card's, for an OPEN project whose coordinator asked to record it done.
  const readyToClose = await projectsReadyToClose(
    tx,
    ownerId,
    coordinated.map((project) => project.id),
  );

  const signals: OwnerDecisionSignal[] = [];
  for (const project of coordinated) {
    const count = byProject.get(project.id) ?? 0;
    // The `!` the filter above already proved: a project reached by `coordinatorSessionId: in/not
    // null` has one. Spelled as a guard so the claim is checked rather than asserted.
    if (project.coordinatorSessionId == null) continue;
    if (count > 0) {
      signals.push({
        sessionId: project.coordinatorSessionId,
        projectId: project.id,
        count,
        kind: 'PROJECT_DECISION',
      });
    }
    if (readyToStart.has(project.id)) {
      signals.push({
        sessionId: project.coordinatorSessionId,
        projectId: project.id,
        count: 1,
        kind: 'START_REQUEST',
      });
    }
    if (readyToClose.has(project.id)) {
      signals.push({
        sessionId: project.coordinatorSessionId,
        projectId: project.id,
        count: 1,
        kind: 'DONE_REQUEST',
      });
    }
  }
  return signals;
}

/**
/**
 * The new work filed into another project (FILE_TASK crossings) still PENDING, on the conversation
 * that draws each one as a decision card (`CrossingDecisionCard`): the target project's coordinator.
 * Task moves are `MOVE_REQUEST` (`readMoveRequestSignals`), which also lights the session that asked.
 * The project pages leave a row with such a conversation off their list, so this is the only place
 * the owner is sent to. Open conversations only, as everywhere here.
 */
/** The account's crossings of one kind still waiting for an answer, as `seenAmong` names the row. */
const pendingCrossingSql = (ownerId: string, kind: 'FILE_TASK' | 'MOVE_TASK'): Prisma.Sql =>
  Prisma.sql`c.owner_id = ${ownerId}::uuid AND c.kind = ${kind} AND c.state = 'PENDING'`;

async function readCrossingRequestSignals(
  tx: Prisma.TransactionClient,
  reader: WorkReader,
  sessionIds: readonly string[] | undefined,
): Promise<OwnerDecisionSignal[]> {
  const { ownerId } = viewerFrom(reader);
  const scope = ownerDecisionSessionScope(sessionIds);
  const open = { completedAt: null, archivedAt: null, deletedAt: null };
  const pending = await tx.projectHandoffApproval.findMany({
    where: {
      ownerId,
      kind: 'FILE_TASK',
      state: 'PENDING',
      toProjectId: { not: null },
      toProject: { coordinatorSession: open },
      ...await seenAmong(tx, reader, 'project_handoff_approval', pendingCrossingSql(ownerId, 'FILE_TASK')),
    },
    select: {
      toProjectId: true,
      fromProjectId: true,
      toProject: { select: { coordinatorSessionId: true } },
    },
  });
  const bySession = new Map<string, { projectId: string; count: number }>();
  for (const row of pending) {
    const sessionId = row.toProject?.coordinatorSessionId;
    if (!sessionId || !ownerDecisionSessionIncluded(scope, sessionId)) continue;
    const projectId = row.toProjectId ?? row.fromProjectId;
    const entry = bySession.get(sessionId);
    if (entry) entry.count += 1;
    else bySession.set(sessionId, { projectId, count: 1 });
  }
  return [...bySession].map(([sessionId, { projectId, count }]) => ({
    sessionId,
    projectId,
    count,
    kind: 'CROSSING_REQUEST' as const,
  }));
}

/**
 * The evidence cards of tasks in no project, on the conversation each is drawn in
 * (`countEvidenceCardsOutsideProjects`), in the Open scope only — for the reason every signal
 * here is: a badge points somewhere, and here cannot be a conversation the owner filed away.
 */
async function readDispatchedEvidenceSignals(
  tx: Prisma.TransactionClient,
  reader: WorkReader,
  sessionIds: readonly string[] | undefined,
): Promise<OwnerDecisionSignal[]> {
  const { ownerId } = viewerFrom(reader);
  const scope = ownerDecisionSessionScope(sessionIds);
  const counts = await countEvidenceCardsOutsideProjects(tx, reader, new Date(), sessionIds);
  const wanted = [...counts.keys()].filter((id) => ownerDecisionSessionIncluded(scope, id));
  if (wanted.length === 0) return [];
  const open = await tx.session.findMany({
    where: { ownerId, id: { in: wanted }, completedAt: null, archivedAt: null, deletedAt: null },
    select: { id: true },
  });
  return open.map((session) => ({
    sessionId: session.id,
    projectId: null,
    count: counts.get(session.id)!,
    kind: 'EVIDENCE_DECISION' as const,
  }));
}

/**
 * The four owner items open on each of this owner's coordinator conversations (§7.6 V13).
 *
 * One query. The scope is the coordinated projects' — an item is drawn on the project's own page
 * whatever happens, and this decides only whether a badge points at a conversation, so a project
 * with no coordinator bound, or one whose conversation the owner filed away, is not counted here
 * for the same reason a held proposal is not: a lit badge that opens nothing is worse than a dark
 * one. What is counted is decided by `ownerItemKind` and nothing else, so the count, the push and
 * the chip on the project list cannot come to disagree about which items are the owner's — among
 * the items still owed (`openItemOwed`): one about a candidate or a task that has moved on waits on
 * nobody, whether or not anything has closed it yet.
 *
 * THE CONVERSATION, NOT THE SWITCH. The project's Automatic switch was deliberately NOT part of
 * this predicate, and it used to be. That switch was the authority: whether the coordinator might
 * ACT — `deliver()` read it to decide whether an item could be handed to the conversation at all,
 * and handed it to the owner when it could not; the wake producers read it the same way. Where the
 * CARD is drawn is a different fact, and it is the binding: the client's read is
 * `session.projectId` (`sessions.service.ts`, from `Project.coordinatorSessionId`) and it never
 * looked at the switch, so a project whose coordinator was switched off still drew its owner items
 * in that conversation. Gating the count on the switch therefore broke the very rule this file
 * works under — the badge and the card disagreeing — and it broke it in the worst direction: a
 * dark row over a conversation that does hold an unanswered card, on a project where nothing else
 * will ever pick the item up (the account owner's report, 2026-09-22: a project confirmed but
 * never started, three escalations drawn in its coordinator conversation, nothing pointing at
 * them). Since every project is Automatic there is no switch to read at all.
 */
async function readOwnerItemSignals(
  tx: Prisma.TransactionClient,
  ownerId: string,
  sessionIds: readonly string[] | undefined,
): Promise<OwnerDecisionSignal[]> {
  const scope = ownerDecisionSessionScope(sessionIds);
  const rows = (await tx.projectOpenItem.findMany({
    where: {
      ownerId,
      state: 'OPEN',
      assignee: 'OWNER',
      project: {
        coordinatorSessionId: scope.sqlIds ? { in: [...scope.sqlIds] } : { not: null },
        coordinatorSession: { completedAt: null, archivedAt: null, deletedAt: null },
      },
    },
    // Oldest first: the banner shows the one that has waited longest, and a stable order is what
    // keeps two reads of the same set from pointing at different cards.
    orderBy: { waitingSince: 'asc' },
    select: {
      id: true,
      kind: true,
      assignee: true,
      assigneeReason: true,
      title: true,
      payload: true,
      waitingSince: true,
      projectId: true,
      project: {
        select: {
          coordinatorSessionId: true,
          // The main branch a merge approval names (`mainBranch`).
          codebases: { where: { slot: 'primary' }, select: { upstreamRef: true } },
        },
      },
    },
  })).filter((row) => row.project.coordinatorSessionId != null
    && ownerDecisionSessionIncluded(scope, row.project.coordinatorSessionId));
  const settled = await openItemsNoLongerOwed(tx, rows.map((row) => row.id));
  for (const id of (await openItemsBeingRedone(tx, rows.map((row) => row.id))).keys()) settled.add(id);

  // Agent-First Landing §7.2, §12 Phase 1: landing candidates in `AWAITING_OWNER` surface in
  // `Needs you` (and `PushService.needsYouSessions`) on the project's open coordinator session,
  // superseding any stale legacy `PROMOTION_APPROVAL` open item on the same project.
  const awaitingCandidates = tx.projectLandingCandidate
    ? await tx.projectLandingCandidate.findMany({
        where: {
          ownerId,
          state: 'AWAITING_OWNER',
          // A candidate its coordinator holds (NEEDS_OWNER, coordinator first) is not the owner's yet.
          ...OWNER_HELD_CANDIDATE_WHERE,
        },
        orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
        select: {
          id: true,
          projectId: true,
          upstreamRef: true,
          sourceTaskIds: true,
          gateVerdict: true,
          createdAt: true,
        },
      })
    : [];
  const projectsWithAwaitingCandidate = new Set(awaitingCandidates.map((c) => c.projectId));

  const bySession = new Map<string, OwnerDecisionSignal>();
  for (const row of rows) {
    const kind = ownerItemKind(row);
    const sessionId = row.project.coordinatorSessionId;
    if (kind === null || sessionId == null || settled.has(row.id)) continue;
    if (kind === 'PROMOTION_APPROVAL' && projectsWithAwaitingCandidate.has(row.projectId)) continue;
    const signal = bySession.get(sessionId) ?? {
      sessionId,
      projectId: row.projectId,
      count: 0,
      kind: 'OWNER_ITEM' as const,
      items: [],
    };
    signal.count += 1;
    signal.items?.push({
      itemId: row.id,
      kind,
      title: row.title,
      since: row.waitingSince,
      // `row.kind` is already in this read; do not issue a second item/facts query just to name
      // the short reason beside an escalated item in the session list.
      need: ownerItemNeed(row.kind),
      mainBranch: mainBranchOf(row.project.codebases[0]),
    });
    bySession.set(sessionId, signal);
  }

  if (awaitingCandidates.length > 0) {
    const candidateProjectIds = [...new Set(awaitingCandidates.map((c) => c.projectId))];
    const candidateProjects = (await tx.project.findMany({
      where: {
        id: { in: candidateProjectIds },
        ownerId,
        coordinatorSessionId: scope.sqlIds ? { in: [...scope.sqlIds] } : { not: null },
        coordinatorSession: { completedAt: null, archivedAt: null, deletedAt: null },
      },
      select: { id: true, title: true, coordinatorSessionId: true },
    })).filter((project) => project.coordinatorSessionId != null
      && ownerDecisionSessionIncluded(scope, project.coordinatorSessionId));
    const projectById = new Map(candidateProjects.map((p) => [p.id, p]));
    for (const candidate of awaitingCandidates) {
      const project = projectById.get(candidate.projectId);
      const sessionId = project?.coordinatorSessionId;
      if (!project || !sessionId) continue;
      const targetBranch = branchName(candidate.upstreamRef);
      const title = awaitingOwnerCandidateTitle(candidate);
      const signal = bySession.get(sessionId) ?? {
        sessionId,
        projectId: candidate.projectId,
        count: 0,
        kind: 'OWNER_ITEM' as const,
        items: [],
      };
      signal.count += 1;
      signal.items?.push({
        itemId: candidate.id,
        kind: 'PROMOTION_APPROVAL',
        title,
        since: candidate.createdAt,
        need: ownerItemNeed('PROMOTION_APPROVAL'),
        mainBranch: targetBranch,
      });
      bySession.set(sessionId, signal);
    }
  }

  return [...bySession.values()];
}

/**
 * The coordinator conversations carrying one of the four owner items, for the caller that needs the
 * conversations and not the items: `PushService.needsYouSessions` counts them on the APNs badge, so
 * the number a locked phone shows is the same one the session list, the menu bar and the banner
 * derive (§7.6 V13). Same query, same predicate as the signals above — `ownerItemKind` is the one
 * spelling of "this item is the owner's", so the badge cannot come to disagree with the card.
 */
export async function readOwnerItemSessionIds(
  tx: Prisma.TransactionClient,
  ownerId: string,
): Promise<string[]> {
  const signals = await readOwnerItemSignals(tx, ownerId, undefined);
  return signals.map((signal) => signal.sessionId);
}

/**
 * The open owner requests, waiting task moves and waiting schedule cards of the account, each on the
 * conversation it is counted on, for `PushService.needsYouSessions`: like the four owner items, a
 * question only one person can answer, drawn as a card in that conversation, and the same reads the
 * rows are given. Each says who that is for: `cards` by their ids, a move by the project it moves into.
 */
export async function readOwnerRequestWaits(
  tx: Prisma.TransactionClient,
  ownerId: string,
): Promise<Array<{ sessionId: string; cards?: string[]; projectId?: string }>> {
  const [requests, moves, scheduleCards] = [
    await readOwnerRequestSignals(tx, ownerId, undefined),
    await readMoveRequestSignals(tx, ownerId, undefined),
    await readScheduleCardSignals(tx, ownerId, undefined),
  ];
  return [
    ...requests.map((signal) => ({ sessionId: signal.sessionId, cards: signal.requests!.map((request) => request.ownerRequestId) })),
    ...moves.flatMap((signal) => signal.moves!.map((move) => ({ sessionId: signal.sessionId, projectId: move.toProjectId ?? move.fromProjectId }))),
    ...scheduleCards.map((signal) => ({ sessionId: signal.sessionId, cards: signal.scheduleCards })),
  ];
}

/** The asking sessions among `candidates` in the Open scope: a badge points somewhere, and here
 *  cannot be a conversation the owner filed away or threw out. */
async function openSessionsAmong(
  tx: Prisma.TransactionClient,
  ownerId: string,
  candidates: Iterable<string>,
  sessionIds: readonly string[] | undefined,
): Promise<Set<string>> {
  const scope = ownerDecisionSessionScope(sessionIds);
  const wanted = [...new Set(candidates)].filter((id) => ownerDecisionSessionIncluded(scope, id));
  if (wanted.length === 0) return new Set();
  const open = await tx.session.findMany({
    where: { ownerId, id: { in: wanted }, completedAt: null, archivedAt: null, deletedAt: null },
    select: { id: true },
  });
  return new Set(open.map((session) => session.id));
}

/**
 * The open owner requests (`request_owner_action`) on each session that asked one: PENDING and not
 * past its deadline — the sweep that writes EXPIRED may not have run yet, and a request past its
 * deadline can no longer be answered. A withdrawn, declined or answered one is no longer PENDING.
 */
async function readOwnerRequestSignals(
  tx: Prisma.TransactionClient,
  ownerId: string,
  sessionIds: readonly string[] | undefined,
): Promise<OwnerDecisionSignal[]> {
  const now = new Date();
  const scope = ownerDecisionSessionScope(sessionIds);
  const rows = (await tx.ownerRequest.findMany({
    where: {
      ownerId,
      state: 'PENDING',
      // A card the guide filed waits in its Ask, on no session's row (owner-requests/owner-request-origin.ts).
      ...FILED_BY_A_SESSION,
      // A scheduled run's card is counted once, as the pending approval it is on the run's session; its Waiting on you
      // item (SCHEDULE_APPROVAL, schedules/schedule-attention.ts) points at that same card and adds nothing.
      kind: { not: 'SCHEDULE_APPROVAL' },
      OR: [{ expiresAt: null }, { expiresAt: { gt: now } }],
      ...(scope.sqlIds ? { askedBySessionId: { in: [...scope.sqlIds] } } : {}),
    },
    orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
    select: { id: true, kind: true, title: true, createdAt: true, askedBySessionId: true, projectId: true },
  })).filter(filedBySession).filter((row) => ownerDecisionSessionIncluded(scope, row.askedBySessionId));
  if (rows.length === 0) return [];
  const open = await openSessionsAmong(tx, ownerId, rows.map((row) => row.askedBySessionId), sessionIds);

  const bySession = new Map<string, OwnerDecisionSignal>();
  for (const row of rows) {
    if (!open.has(row.askedBySessionId)) continue;
    const signal = bySession.get(row.askedBySessionId) ?? {
      sessionId: row.askedBySessionId,
      projectId: row.projectId,
      count: 0,
      kind: 'OWNER_REQUEST' as const,
      requests: [],
    };
    signal.count += 1;
    signal.requests?.push({
      ownerRequestId: row.id,
      kind: row.kind as SessionOwnerRequestKind,
      title: row.title,
      since: row.createdAt,
    });
    bySession.set(row.askedBySessionId, signal);
  }
  return [...bySession.values()];
}

/**
 * The schedule cards a conversation raised and the owner has not pressed: PENDING change requests asked
 * by a session (not by a scheduled run, whose request is its `SCHEDULE_WIDEN` owner request), on the
 * session that asked, which is where `GET /sessions/:id/schedule-cards` draws them. Open conversations
 * only. A card is closed by its press (ALLOWED or DECLINED) or SUPERSEDED by a newer one or by the
 * schedule ending, so PENDING is the whole question.
 */
async function readScheduleCardSignals(
  tx: Prisma.TransactionClient,
  ownerId: string,
  sessionIds: readonly string[] | undefined,
): Promise<OwnerDecisionSignal[]> {
  const scope = ownerDecisionSessionScope(sessionIds);
  const rows = (await tx.scheduleChangeRequest.findMany({
    where: {
      ownerId,
      state: 'PENDING',
      askedBy: { not: 'RUN' },
      askedBySessionId: scope.sqlIds ? { in: [...scope.sqlIds] } : { not: null },
    },
    select: { id: true, askedBySessionId: true },
  })).filter((row) => row.askedBySessionId != null
    && ownerDecisionSessionIncluded(scope, row.askedBySessionId));
  if (rows.length === 0) return [];
  const open = await openSessionsAmong(tx, ownerId, rows.map((row) => row.askedBySessionId!), sessionIds);
  const bySession = new Map<string, string[]>();
  for (const row of rows) {
    if (!open.has(row.askedBySessionId!)) continue;
    bySession.set(row.askedBySessionId!, [...bySession.get(row.askedBySessionId!) ?? [], row.id]);
  }
  return [...bySession].map(([sessionId, scheduleCards]) => ({
    sessionId,
    projectId: null,
    count: scheduleCards.length,
    kind: 'SCHEDULE_CARD' as const,
    scheduleCards,
  }));
}

/**
 * The PENDING MOVE_TASK crossings on the session that asked for each and on the target project's
 * coordinator conversation (one signal per session, never two when they are the same one). Grouped
 * per session by (asker, from, to): one card per group, counted once, its moves said on the row.
 */
async function readMoveRequestSignals(
  tx: Prisma.TransactionClient,
  reader: WorkReader,
  sessionIds: readonly string[] | undefined,
): Promise<OwnerDecisionSignal[]> {
  const { ownerId } = viewerFrom(reader);
  // Every pending move of the owner — a handful — narrowed to `sessionIds` by `openSessionsAmong`
  // below, not in the query: naming the page's ids three times there exceeded Postgres's 32,767
  // bind parameters on a Completed list of ~11k sessions, and the whole list read failed (P2029).
  const rows = await tx.projectHandoffApproval.findMany({
    where: {
      ownerId, kind: 'MOVE_TASK', state: 'PENDING',
      ...await seenAmong(tx, reader, 'project_handoff_approval', pendingCrossingSql(ownerId, 'MOVE_TASK')),
    },
    orderBy: [{ requestedAt: 'asc' }, { id: 'asc' }],
    select: {
      id: true,
      title: true,
      requestedAt: true,
      requestedBySessionId: true,
      fromProjectId: true,
      toProjectId: true,
      toProject: { select: { coordinatorSessionId: true } },
      fromProject: { select: { coordinatorSessionId: true } },
    },
  });
  if (rows.length === 0) return [];
  // The conversation that draws the move's card: the target's coordinator, or for a move out of
  // every project (no target) the source's (main's 57a2943fa).
  const cardSession = (row: (typeof rows)[number]) =>
    row.toProjectId ? row.toProject?.coordinatorSessionId ?? null : row.fromProject.coordinatorSessionId;
  const open = await openSessionsAmong(
    tx,
    ownerId,
    rows.flatMap((row) => [row.requestedBySessionId, ...(cardSession(row) ? [cardSession(row)!] : [])]),
    sessionIds,
  );

  const bySession = new Map<string, { signal: OwnerDecisionSignal; groups: Map<string, SessionTaskMoveGroup<Date>> }>();
  for (const row of rows) {
    const on = new Set([row.requestedBySessionId, cardSession(row)]);
    for (const sessionId of on) {
      if (sessionId == null || !open.has(sessionId)) continue;
      const entry = bySession.get(sessionId) ?? {
        signal: { sessionId, projectId: row.toProjectId ?? row.fromProjectId, count: 0, kind: 'MOVE_REQUEST' as const, moves: [] },
        groups: new Map<string, SessionTaskMoveGroup<Date>>(),
      };
      const key = `${row.requestedBySessionId}|${row.fromProjectId}|${row.toProjectId}`;
      let group = entry.groups.get(key);
      if (!group) {
        group = {
          requestedBySessionId: row.requestedBySessionId,
          fromProjectId: row.fromProjectId,
          toProjectId: row.toProjectId,
          count: 0,
          since: row.requestedAt,
          title: row.title,
          handoffIds: [],
        };
        entry.groups.set(key, group);
        entry.signal.moves?.push(group);
        entry.signal.count += 1;
      }
      group.count += 1;
      group.handoffIds.push(row.id);
      bySession.set(sessionId, entry);
    }
  }
  return [...bySession.values()].map((entry) => entry.signal);
}

/** What is waiting on the owner on one conversation: how many, of which kinds, and — for the four
 *  owner items — which ones, so the banner above a session list can name and open them. */
export interface OwnerDecisionsOnSession {
  count: number;
  kinds: ReadonlySet<OwnerDecisionKind>;
  ownerItems: Array<SessionOwnerItem<Date>>;
  ownerRequests: Array<SessionOwnerRequest<Date>>;
  taskMoves: Array<SessionTaskMoveGroup<Date>>;
}

/** The same answer folded per conversation, which is what a session row wants. */
export async function readOwnerDecisionsBySession(
  tx: Prisma.TransactionClient,
  reader: WorkReader,
  scope?: { sessionIds?: readonly string[] },
): Promise<Map<string, OwnerDecisionsOnSession>> {
  return ownerDecisionsBySession(await readOwnerDecisionSignals(tx, reader, scope));
}

/**
 * That fold, over signals already read. A signal is about its own conversation alone, so one read of every
 * conversation answers for any of them: looked up by session it says what a read scoped to that session would
 * (`sessions/session-listing-shared.pg.spec.ts`).
 */
export function ownerDecisionsBySession(signals: readonly OwnerDecisionSignal[]): Map<string, OwnerDecisionsOnSession> {
  const folded = new Map<string, OwnerDecisionsOnSession & { kinds: Set<OwnerDecisionKind> }>();
  for (const signal of signals) {
    const entry = folded.get(signal.sessionId)
      ?? { count: 0, kinds: new Set<OwnerDecisionKind>(), ownerItems: [], ownerRequests: [], taskMoves: [] };
    entry.count += signal.count;
    entry.kinds.add(signal.kind);
    entry.ownerItems.push(...(signal.items ?? []));
    entry.ownerRequests.push(...(signal.requests ?? []));
    entry.taskMoves.push(...(signal.moves ?? []));
    folded.set(signal.sessionId, entry);
  }
  return folded;
}

/** The same answer folded to `sessionId → count`, which is what the counting reads want. */
export async function countOwnerDecisionsBySession(
  tx: Prisma.TransactionClient,
  ownerId: string,
  scope?: { sessionIds?: readonly string[] },
): Promise<Map<string, number>> {
  const folded = await readOwnerDecisionsBySession(tx, ownerId, scope);
  return new Map([...folded].map(([sessionId, entry]) => [sessionId, entry.count]));
}

/**
 * The owner items on a row, with their instants in the wire's own format (§7.6 V13).
 *
 * Always an array, never absent: the clients fold a session summary into a row they already hold,
 * where an absent key means "unchanged" — so an item the owner just answered has to arrive as an
 * empty list, or the banner above their session list would keep pointing at a card that is gone.
 */
export function ownerItemsForRow(
  decisions: OwnerDecisionsOnSession | undefined,
): Array<SessionOwnerItem> {
  return (decisions?.ownerItems ?? []).map((item) => ({
    itemId: item.itemId,
    kind: item.kind,
    title: item.title,
    since: item.since.toISOString(),
    ...(item.need == null ? {} : { need: item.need }),
    mainBranch: item.mainBranch ?? null,
  }));
}

/** The open owner requests on a row, with their instants in the wire's own format. Always an
 *  array, for the reason `ownerItemsForRow` is: an answered request has to clear the row. */
export function ownerRequestsForRow(
  decisions: OwnerDecisionsOnSession | undefined,
): Array<SessionOwnerRequest> {
  return (decisions?.ownerRequests ?? []).map((request) => ({ ...request, since: request.since.toISOString() }));
}

/** The waiting task-move groups on a row, the same way. */
export function taskMovesForRow(
  decisions: OwnerDecisionsOnSession | undefined,
): Array<SessionTaskMoveGroup> {
  return (decisions?.taskMoves ?? []).map((group) => ({
    ...group,
    handoffIds: [...group.handoffIds],
    since: group.since.toISOString(),
  }));
}

/** The waiting kinds a session row names in words of its own. Declared in `@orbit/shared` beside
 *  the owner items it describes, because it rides on the wire and both clients read it; re-exported
 *  here, where the count that produces it lives. */
export type { SessionWaitingKind };

/**
 * What a session row's `pendingApprovals` is counting, when one word says it better than
 * "approval". Every kind but `PROJECT_DECISION` does:
 *
 *   * `OWNER_CONFIRMATION` — everything counted is an OWNER_CONFIRMED task's run waiting for its
 *     owner to confirm it done, and the row says so in the confirmation card's words. Nobody is
 *     approving anything; the row was describing an act that does not happen.
 *   * `OWNER_ITEM` — everything counted is one of the four things a project waits on its owner in
 *     person for (§7.6 V13), and the row says the item's own word — `Escalated to you`, `Paused`,
 *     `Approve merge to main`, `Question from coordinator` — the same words the banner above the
 *     list and the card in the conversation use. On a switched-off coordinator this is the row that
 *     matters most: the item is the owner's precisely because nobody else will take it, so
 *     "Waiting for approval" described the one thing that was certainly not happening.
 *   * `START_REQUEST` — everything counted is a project waiting to be started on its coordinator's
 *     request, and the row says "Ready to start": the card it opens is "Start this project?", and
 *     nothing about it is an approval.
 *   * `DONE_REQUEST` — everything counted is a project its coordinator asked to record done, and
 *     the row says "Ready to close": the card it opens is "Is this project done?".
 *   * `RECORD_AS_DONE` — a project that looks finished, whose coordinator did not ask to have it
 *     recorded done within the project's escalation window: the row says "Record as done…", over the
 *     same "Is this project done?" card, filled in by Orbit rather than by a request.
 *   * `OWNER_REQUEST` — everything counted is open owner requests of ONE kind, and the row says that
 *     kind's word (`OWNER_REQUEST_ROW_WORDS`). Two kinds of request on one row are a mix: null.
 *   * `MOVE_REQUEST` — everything counted is waiting task moves: "Approve task move" /
 *     "Approve N task moves" (`taskMovesRowWord`).
 *   * `CROSSING_REQUEST` (new work filed into this conversation's project, waiting on its decision
 *     card) and `SCHEDULE_CARD` (a schedule card this conversation raised) have no word of their own:
 *     alone they are null, and the row says "Waiting for approval".
 *
 * Null otherwise — a blocked tool call on the same row, which holds a turn open and is the more
 * urgent thing to say; a kind with no words of its own (`PROJECT_DECISION` really is a proposal
 * awaiting approval); and a row counting two kinds at once, which would have to name one of them
 * and hide the other.
 */
export function sessionWaitingKind(
  approvals: number,
  decisions: OwnerDecisionsOnSession | undefined,
): SessionWaitingKind | null {
  if (approvals > 0 || !decisions || decisions.count === 0) return null;
  if (decisions.kinds.size !== 1) return null;
  const [only] = decisions.kinds;
  if (only === 'OWNER_REQUEST') {
    return new Set(decisions.ownerRequests.map((request) => request.kind)).size === 1 ? only : null;
  }
  return only === 'OWNER_CONFIRMATION' || only === 'OWNER_ITEM' || only === 'START_REQUEST'
    || only === 'DONE_REQUEST' || only === 'RECORD_AS_DONE' || only === 'MOVE_REQUEST'
    ? only
    : null;
}

/**
 * The projects whose coordinator was told they look finished and did not ask to have them recorded
 * done in time — the owner's "Record as done…" (project closing, D5) — on the conversation the card
 * is drawn in.
 *
 * `RECORD_AS_DONE` is its own kind because it is none of the others: no item escalated, nobody
 * asked, and what the owner is offered is the "Is this project done?" card filled in by Orbit rather
 * than by a request. When to show it is `projectsToRecordAsDone`'s, read at this instant: the
 * project's `exceptionEscalationSeconds` after the delivery, while there is still no valid request
 * and the project still looks finished.
 *
 * Asked only of OPEN projects with a coordinator conversation the owner has not filed away, for the
 * reason every signal here is: a badge points somewhere.
 */
async function readRecordAsDoneSignals(
  tx: Prisma.TransactionClient,
  ownerId: string,
  sessionIds: readonly string[] | undefined,
): Promise<OwnerDecisionSignal[]> {
  const scope = ownerDecisionSessionScope(sessionIds);
  const coordinated = (await tx.project.findMany({
    where: {
      ownerId,
      status: 'OPEN',
      coordinatorSessionId: scope.sqlIds ? { in: [...scope.sqlIds] } : { not: null },
      coordinatorSession: { completedAt: null, archivedAt: null, deletedAt: null },
    },
    select: { id: true, coordinatorSessionId: true },
  })).filter((project) => project.coordinatorSessionId != null
    && ownerDecisionSessionIncluded(scope, project.coordinatorSessionId));
  if (coordinated.length === 0) return [];
  const due = await projectsToRecordAsDone(
    tx,
    ownerId,
    coordinated.map((project) => project.id),
    new Date(),
  );
  return coordinated.flatMap((project) => (
    due.has(project.id) && project.coordinatorSessionId != null
      ? [{
        sessionId: project.coordinatorSessionId,
        projectId: project.id,
        count: 1,
        kind: 'RECORD_AS_DONE' as const,
      }]
      : []
  ));
}
