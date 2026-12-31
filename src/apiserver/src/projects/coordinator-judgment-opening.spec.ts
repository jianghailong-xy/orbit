import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { test } from 'node:test';

import { uuidToBase62 } from '@orbit/shared';

import {
  buildCoordinatorDeliveryMessage,
  buildJudgmentOpening,
  describeWakeFact,
  judgmentSessionTitle,
  settledAcceptanceProtocol,
} from './coordinator-judgment-opening';
import { completionEvidenceRevisedFact } from './completion-input';
import {
  COORDINATOR_WAKE_EVENTS,
  WakeFact,
  attemptBudgetSpentFact,
  attemptEndedUnsettledFact,
  criterionReadyFact,
  criterionUnlandedFact,
  dependentReadyFact,
  landingCandidateDeclinedFact,
  landingHoldSuggestedFact,
  landingWorkReadyFact,
  projectAcceptanceLandedFact,
  projectBlockerRaisedFact,
  projectMergedIntoUpstreamFact,
  projectSettledUnmergedFact,
  projectTasksSettledFact,
  taskDispatchRefusedFact,
  taskRunStoppedFact,
} from './coordinator-wake';
import {
  criterionKeyOf,
  standardSetConfirmationStanding,
  type StandardSetConfirmationStanding,
} from './project-acceptance';
import { deriveProjectDone, type DerivedProjectDoneReading } from './project-done-derived';

const PROJECT = randomUUID();
const TASK = randomUUID();
const SESSION = randomUUID();

const ENDED = attemptEndedUnsettledFact({
  projectId: PROJECT,
  taskId: TASK,
  taskStatus: 'IN_PROGRESS',
  sessionId: SESSION,
})!;

test('the opening says what happened, and says it from the fact rather than from the project', () => {
  const opening = buildJudgmentOpening(ENDED, '协调重做');

  assert.match(opening, /What happened: /);
  // The task's id, in the spelling every tool this session can call takes back.
  assert.match(opening, new RegExp(uuidToBase62(TASK)));
  assert.match(opening, /not a terminal state/);
  // The status came out of `detail`, which is the only reader that field is for.
  assert.match(opening, /IN_PROGRESS/);
  // Raw uuids are not a spelling anything here accepts, so neither id may go out as one.
  assert.doesNotMatch(opening, new RegExp(TASK));
  assert.doesNotMatch(opening, new RegExp(PROJECT));
});

test('the opening names where the full state is read, with this project’s id already in it', () => {
  const opening = buildJudgmentOpening(ENDED, '协调重做');
  const projectId = uuidToBase62(PROJECT);

  assert.match(opening, new RegExp(`project_get \\(projectId: ${projectId}\\)`));
  assert.match(opening, new RegExp(`task_list \\(projectId: ${projectId}\\)`));
  assert.match(opening, /task_get/);
});

test('the opening names the tools that are in reach, and the ones that are not', () => {
  const opening = buildJudgmentOpening(ENDED, '协调重做');
  for (const tool of ['project_get', 'task_list', 'task_get', 'session_list', 'session_get',
    'task_create', 'task_update', 'task_comment', 'task_start', 'project_update']) {
    assert.match(opening, new RegExp(tool), `the opening must name ${tool}`);
  }
  assert.match(opening, /Do not go looking for tools you were not given/);
});

/**
 * The rule the task states outright: the opening gives FACTS, not instructions.
 *
 * Asserted as the absence of the two sentences the conversational opening uses to tell its reader
 * what to do — they are the concrete thing that would be copied across if this file were ever
 * rewritten by starting from that one, and both are false here. There is nobody to talk to, and
 * something automatic is exactly what decided this session should exist.
 */
test('the opening does not instruct, and does not repeat the two sentences that are false here', () => {
  const opening = buildJudgmentOpening(ENDED, '协调重做');

  assert.doesNotMatch(opening, /No automatic loop decides for you when to act/);
  assert.doesNotMatch(opening, /Progress comes from talking with people/);
  // No imperative about the work itself. "Read first" is the conversational opening's, and "you should"
  // is the shape any later edit would most likely reach for.
  assert.doesNotMatch(opening, /Read first/);
  assert.doesNotMatch(opening, /you should|you need to|please first|next, you/i);
});

test('the opening states the two facts about the session itself: one fact, one turn', () => {
  const opening = buildJudgmentOpening(ENDED, '协调重做');

  assert.match(opening, /has only this one turn/);
  assert.match(opening, /nobody will send it further messages/);
  // And that the person's conversation is a different one over the same database.
  assert.match(opening, /shares no context/);
});

test('the opening carries no project state beyond the title and the fact', () => {
  const opening = buildJudgmentOpening(ENDED, '协调重做');
  // Everything a coordinator needs is a read, named above. Copying any of it in would freeze it at
  // the moment the fact was claimed, which is before this session runs.
  assert.doesNotMatch(opening, /acceptance criteria are|the goal is|instructions are/i);
  assert.match(opening, /apart from the fact above, this opening message carries none of the project’s state/);
});

test('every wake event has a sentence of its own', () => {
  const blockerId = randomUUID();
  const candidateId = randomUUID();
  const facts: Record<(typeof COORDINATOR_WAKE_EVENTS)[number], WakeFact> = {
    ATTEMPT_ENDED_UNSETTLED: ENDED,
    ATTEMPT_BUDGET_SPENT: attemptBudgetSpentFact({
      projectId: PROJECT, taskId: TASK, sessionId: SESSION, dimension: 'COORDINATOR_STEERS',
    }),
    PROJECT_TASKS_SETTLED: projectTasksSettledFact(PROJECT, [
      { taskId: TASK, status: 'DONE' },
      { taskId: randomUUID(), status: 'CANCELLED' },
    ])!,
    PROJECT_ACCEPTANCE_LANDED: projectAcceptanceLandedFact(
      PROJECT,
      [{ taskId: TASK, status: 'DONE' }],
      [{ key: 'ab12', text: 'criterion ab12', satisfied: true, landing: 'LANDED', serving: [] }],
    )!,
    CRITERION_READY: criterionReadyFact(PROJECT, 'ab12', [{ taskId: TASK, status: 'DONE' }])!,
    CRITERION_UNLANDED: criterionUnlandedFact(
      PROJECT, 'ab12', [{ taskId: TASK, status: 'DONE' }], 'ON_INTEGRATION_LINE',
    )!,
    COMPLETION_EVIDENCE_REVISED: completionEvidenceRevisedFact({
      projectId: PROJECT, taskId: TASK, revision: '2', criterionRevision: 'a'.repeat(64), evidenceDigest: 'b'.repeat(64),
    }),
    COMPLETION_ACK_STALE: {
      event: 'COMPLETION_ACK_STALE',
      projectId: PROJECT,
      subjectType: 'TASK',
      subjectId: TASK,
      subjectVersion: 'v1',
      detail: { turnId: 'turn-1', obligationId: 'ob-1', obligationRevision: '1', reason: 'ack timeout' },
    },
    CRITERIA_DECISION_PENDING: {
      event: 'CRITERIA_DECISION_PENDING',
      projectId: PROJECT,
      subjectType: 'PROJECT',
      subjectId: PROJECT,
      subjectVersion: 'intent-1',
      detail: { intentId: 'intent-1', actionDigest: 'c'.repeat(64) },
    },
    TASK_DISPATCH_REFUSED: taskDispatchRefusedFact({
      projectId: PROJECT,
      taskId: TASK,
      taskTitle: 'Pinned task',
      refusal: {
        sessionId: SESSION,
        refusedAt: '2026-12-21T00:00:00.000Z',
        code: 'BASE_MISSING_COMMIT',
        fixAction: 'REBASE',
        baseSha: 'a'.repeat(40),
        ref: 'refs/heads/main',
        missing: [],
        reason: 'missing commit',
      } as never,
    }),
    DEPENDENT_READY: dependentReadyFact({
      projectId: PROJECT, taskId: TASK, title: 'Downstream task', dispatchEpoch: 1,
    }),
    PROJECT_SETTLED_UNMERGED: projectSettledUnmergedFact(PROJECT, [
      { taskId: TASK, title: 'Leftover work', sha: 'd'.repeat(40) },
    ])!,
    PROJECT_BLOCKER_RAISED: projectBlockerRaisedFact({
      projectId: PROJECT,
      blockerId,
      taskId: TASK,
      detail: { blockerId, blockerKind: 'SCOPE', taskTitle: 'Blocked task' },
    }),
    TASK_RUN_STOPPED: taskRunStoppedFact({
      projectId: PROJECT, taskId: TASK, taskTitle: 'Stopped task', sessionId: SESSION, stopKey: 'turn-1', lastWords: null,
    }),
    PROJECT_MERGED_INTO_UPSTREAM: projectMergedIntoUpstreamFact({
      projectId: PROJECT, promotionId: randomUUID(), upstreamRef: 'refs/heads/main', mergedSha: 'e'.repeat(40),
      taskCount: 1, automatic: true,
    }),
    LANDING_WORK_READY: landingWorkReadyFact(PROJECT, [
      { taskId: TASK, title: 'Staged task', sha: 'f'.repeat(40), targetRef: 'refs/heads/project/demo' },
    ])!,
    LANDING_CANDIDATE_DECLINED: landingCandidateDeclinedFact({
      projectId: PROJECT,
      candidateId: candidateId,
      upstreamRef: 'refs/heads/main',
      gateVerdict: 'FAIL',
      gateSummary: 'checks failed',
      taskCount: 1,
      declineReason: null,
      declineReasonKind: 'NEEDS_CHANGES',
    }),
    LANDING_HOLD_SUGGESTED: landingHoldSuggestedFact({
      projectId: PROJECT, rootCandidateId: randomUUID(), candidateId, upstreamRef: 'refs/heads/main', startedOver: 2,
    }),
  };

  for (const event of COORDINATOR_WAKE_EVENTS) {
    const text = describeWakeFact(facts[event]);
    assert.doesNotMatch(
      text,
      /happened; its subject is/,
      `${event} fell through to describeWakeFact's silent default branch`,
    );
    assert.doesNotMatch(
      describeWakeFact(facts[event], { policySealed: true }),
      /happened; its subject is/,
      `${event} (sealed) fell through to describeWakeFact's silent default branch`,
    );
  }

  assert.match(describeWakeFact(ENDED), /A session of task \w+ ended/);
  assert.match(describeWakeFact(facts.ATTEMPT_BUDGET_SPENT), /COORDINATOR_STEERS/);
  assert.match(describeWakeFact(facts.PROJECT_TASKS_SETTLED), /All 2 tasks in this project have reached a terminal state/);
  assert.match(describeWakeFact(facts.CRITERION_READY), /ab12/);
  assert.match(describeWakeFact(facts.CRITERION_UNLANDED), /no merge receipt proves/);
  assert.match(describeWakeFact(facts.CRITERION_UNLANDED, { policySealed: true }), /through a landing candidate/);
  assert.doesNotMatch(describeWakeFact(facts.CRITERION_UNLANDED, { policySealed: true }), /merge receipt/);
  assert.match(describeWakeFact(facts.PROJECT_SETTLED_UNMERGED), /no promotion candidate ever named them/);
  assert.match(describeWakeFact(facts.PROJECT_SETTLED_UNMERGED, { policySealed: true }), /No landing candidate has landed them/);
  assert.doesNotMatch(describeWakeFact(facts.PROJECT_SETTLED_UNMERGED, { policySealed: true }), /promotion candidate/);

  // An unknown event added without a sentence here opens its session saying so, rather than saying
  // nothing at all about why it exists.
  const unknown = { ...ENDED, event: 'SOMETHING_NEW' } as unknown as WakeFact;
  assert.match(describeWakeFact(unknown), /SOMETHING_NEW/);
  assert.match(describeWakeFact(unknown), /happened; its subject is/);
});

test('a blocker notification gives the coordinator the human handoff and the existing decision door', () => {
  const blockerId = randomUUID();
  const blocker = projectBlockerRaisedFact({
    projectId: PROJECT,
    blockerId,
    taskId: TASK,
    detail: {
      blockerId,
      blockerKind: 'HUMAN_DECISION_REQUIRED',
      taskTitle: '只读分析 failed 根因',
      requiredAction: '请账号所有者裁决。',
      agentArgument: '这条判据不适用于只读分析。',
      criterionText: '给出可验证的补数方案。',
      paths: ['src/apiserver/src/tasks/example.ts'],
    },
  });

  assert.match(describeWakeFact(blocker), /needs the account owner’s ruling/);
  const message = buildCoordinatorDeliveryMessage(blocker, 'tea-cli app-build');
  assert.match(message, /The agent’s own words:/);
  assert.match(message, /The current criterion:/);
  assert.match(message, /project_blocker_resolve/);
  assert.match(message, /the blocker closes only once the account owner agrees/);
  assert.match(message, new RegExp(uuidToBase62(blockerId)));
  assert.match(message, /do not merge, and do not release the next task/);
});

test('PROJECT_TASKS_SETTLED drops dead project_merge_evidence hard-constraint wording and stops where the judgment did', () => {
  const settled = projectTasksSettledFact(PROJECT, [
    { taskId: TASK, status: 'DONE' },
  ])!;
  const opening = buildJudgmentOpening(settled, '验收闭环');
  const protocol = settledAcceptanceProtocol(uuidToBase62(PROJECT));

  for (const tool of ['project_get', 'task_comment']) {
    assert.match(opening, new RegExp(tool), `settlement judgment must be handed ${tool}`);
  }
  assert.equal(protocol.includes('project_merge_evidence'), false,
    'settledAcceptanceProtocol must not instruct the dead project_merge_evidence order');
  assert.equal(protocol.includes('hard constraint'), false,
    'settledAcceptanceProtocol must not carry the dead hard-constraint wording');

  // Migration 0229 removed the judgment these three tools were: a prompt that still named them
  // would send a one-shot session looking for a door that is not there, and the session has no
  // second turn in which to discover that.
  for (const gone of ['project_acceptance_run', 'project_acceptance_verdict', 'acceptance run']) {
    assert.equal(opening.includes(gone), false,
      `the settlement opening still names ${gone}, which 0229 removed`);
  }
  assert.match(opening, /task_comment on the tasks concerned to escalate it to a person/);
  // It used to tell the session to file a "merge and record main evidence" task against a
  // criterion, and on 2026-10-01 one did — in the gap between the work landing on the project branch
  // and that branch reaching main, against a criterion that was already met (D5). It now says to
  // look for the landing first, and that such a task is not a judgment's to open.
  assert.equal(opening.includes('merge and record main evidence'), false, 'the merge-task instruction is back');
  assert.match(opening, /LAND_TASK, CHECK_PROMOTION or LAND_PROMOTION queued or running — then open nothing and end this turn/);
  assert.match(opening, /TASK_LANDING_IN_FLIGHT/);
  assert.match(opening, /Open no “merge into main” task/);
  assert.match(opening, /serves no acceptance criterion and may not carry a criterionKey/);
  // And it says what the work that IS still missing is filed with: the criterion it serves.
  assert.match(opening, /open an ordinary task with task_create, carrying the criterionKey it serves/);
  // And it says the removal out loud rather than leaving the session to infer it from an absence.
  assert.match(opening, /Nothing in Orbit judges these acceptance criteria/);
  assert.match(opening, /cannot write status with project_update either/);
  assert.match(opening, /PROJECT_STATUS_NOT_SESSION_WRITABLE/);
  assert.match(opening, /not a cryptographic proof of human presence/);
});

/**
 * The confirmation card's `status` line, checked against what the server does with that column.
 *
 * It used to say `project_update` 的 status「没有守卫」, and that stopped being true twice over.
 * r2 gave the field a guard whose condition is an acting session — which is precisely what this
 * card is delivered to — so the write it described as merely unauthorized is refused outright.
 * And DONE stopped being anybody's write at all: `project-done-derived.ts` projects it from the
 * criteria and the owner's confirmation. A card still describing the old world would send its
 * reader first at a 403 and then looking for a writer that does not exist.
 *
 * Asserted over the paragraph that talks about `status` rather than over the whole card: the
 * roster above it already prints `LANDED` for every criterion, so a predicate over the card would
 * be answered by the snapshot instead of by the sentence under test.
 */
test('the confirmation card refuses status from a session, and derives DONE rather than writing it', () => {
  const landed = projectAcceptanceLandedFact(
    PROJECT,
    [{ taskId: TASK, status: 'DONE' }],
    [{ key: 'ab12', text: '条件 ab12', satisfied: true, landing: 'LANDED', serving: [] }],
  )!;
  const card = buildCoordinatorDeliveryMessage(landed, '验收闭环');
  const [status] = card.split('\n\n').filter((para) => para.includes('status with project_update'));

  assert.ok(status, 'the card says nothing about status with project_update');
  assert.doesNotMatch(card, /no guard/);
  // The refusal, spelled with the code the reader would meet as an HTTP 403.
  assert.match(status, /cannot write|refused/);
  assert.match(status, /PROJECT_STATUS_NOT_SESSION_WRITABLE/);
  // And DONE as the projection of its three inputs, named so the reader stops looking for a writer.
  assert.match(status, /projects it/);
  assert.match(status, /satisfied/);
  assert.match(status, /LANDED/);
  assert.match(status, /account owner[^.]*this version of the standard set|this version of the standard set[^.]*account owner/);
  // None of which this conversation performs: the card may not read as an invitation to write it.
  assert.doesNotMatch(status, /you write it|you go and write|up to you|by you/i);
  assert.doesNotMatch(status, /whether it is written is the account owner’s decision/);
});

/**
 * Where the account owner answers the confirmation: on the card drawn into this conversation.
 *
 * Until 2026-09-11 the card sent the owner 「在网页上确认」 — to the confirmation region on the
 * project page — while iOS and macOS already drew the question into the coordinator conversation,
 * and the project's goal puts the confirmation surface there and nowhere else. The browser draws
 * the same card in the conversation now (`AcceptanceConfirmationCard.tsx`), so the paragraph that
 * says who confirms points at it.
 *
 * Asserted over that paragraph rather than the whole card, for the reason the status test above
 * gives: a predicate over the card could be answered by another paragraph.
 */
test('the confirmation card sends the owner to the card in this conversation, not to a web page', () => {
  const landed = projectAcceptanceLandedFact(
    PROJECT,
    [{ taskId: TASK, status: 'DONE' }],
    [{ key: 'ab12', text: '条件 ab12', satisfied: true, landing: 'LANDED', serving: [] }],
  )!;
  const card = buildCoordinatorDeliveryMessage(landed, '验收闭环');
  const [who] = card.split('\n\n').filter((para) => para.includes('HUMAN_ONLY'));

  assert.ok(who, 'the card says nothing about who may confirm');
  assert.doesNotMatch(card, /web page/);
  assert.doesNotMatch(card, /project page/);
  assert.match(who, /confirm on the confirmation card in this conversation/);
  assert.match(who, /the web, iOS and macOS/);
  // Still the owner's act on the owner's credential: the card is where it is pressed, not a
  // reason for this conversation to press anything.
  assert.match(who, /the account owner’s own credential/);
  assert.doesNotMatch(who, /you confirm|confirmed by you|you go and confirm/i);
});

/** One criterion, and the fact saying it is satisfied and landed, keyed as the producer keys it. */
const DEFINITION = randomUUID();
const LANDED_ONE = projectAcceptanceLandedFact(
  PROJECT,
  [{ taskId: TASK, status: 'DONE' }],
  [{ key: criterionKeyOf(DEFINITION), text: '条件 ab12', satisfied: true, landing: 'LANDED', serving: [] }],
)!;
const VERSION = { digest: 'a'.repeat(64), material: [] };
const CONFIRMATION = {
  criteriaDigest: VERSION.digest,
  criteriaMaterial: [],
  confirmedAt: new Date('2026-09-25T04:37:25.000Z'),
  confirmedById: randomUUID(),
};

/**
 * A clause the satisfaction lane can report, spelled through the reading the message is handed
 * rather than imported from `project-criterion-satisfaction.ts`: this file builds that reading by
 * hand and reads nothing from the derivation, so it is not one of the readers
 * `project-criterion-satisfaction.pg.spec.ts` counts.
 */
type UnmetClause = DerivedProjectDoneReading['satisfaction'][number]['unmet'][number]['clause'];

/** What the delivery reads, by hand: a standing, and the projection folded over it with the one
 *  criterion answering as the satisfaction lane says. */
function readingOf(
  standing: StandardSetConfirmationStanding,
  unmet: UnmetClause[] = [],
): DerivedProjectDoneReading {
  const satisfied = unmet.length === 0;
  return {
    standing,
    derived: deriveProjectDone([{
      definitionId: DEFINITION,
      satisfied,
      landing: 'LANDED',
      independence: 'INDEPENDENT',
      conflicts: [],
      remedy: null,
      landingReason: null,
    }], standing.state),
    satisfaction: [{
      definitionId: DEFINITION,
      ordinal: 1,
      revision: 1,
      satisfied,
      unmet: unmet.map((clause) => ({ clause, heldUpBy: [] })),
      satisfiedBy: 'TASKS',
      confirmation: null,
    }],
    inFlight: [],
  };
}

/**
 * The same fact once the owner has ALREADY confirmed the version that stands and the projection
 * settles it. No client draws a card then — `settlementHeldOnConfirmation` holds one only while
 * the standing can be answered — so the message may not send anybody to one: it says when the set
 * was confirmed and that nothing is left to do. A standing that is not CONFIRMED, never confirmed
 * or confirmed about criteria edited since, reads exactly as the card does with no reading at all.
 *
 * The end-to-end half, over the receipt door and the stored column, is
 * `project-acceptance-landed-confirmed.pg.spec.ts`; this one runs where that one skips.
 */
test('a confirmed standard set the projection settles leaves the landed card nothing to ask', () => {
  const notice = buildCoordinatorDeliveryMessage(
    LANDED_ONE, '验收闭环', readingOf(standardSetConfirmationStanding(VERSION, CONFIRMATION)),
  );

  assert.doesNotMatch(notice, /confirm on the confirmation card/);
  assert.doesNotMatch(notice, /ask the account owner/);
  assert.ok(notice.includes('2026-09-25T04:37:25.000Z'), 'the notice does not say when it was confirmed');
  assert.match(notice, /recorded as DONE/);
  assert.match(notice, /no action is needed/);
  assert.match(notice, /PROJECT_STATUS_NOT_SESSION_WRITABLE/);
  assert.doesNotMatch(notice, /you should|you need to|please first|next, you/i);
  assert.equal(notice.includes('PASS'), false);

  const card = buildCoordinatorDeliveryMessage(LANDED_ONE, '验收闭环');
  const stale = standardSetConfirmationStanding({ digest: 'b'.repeat(64), material: [] }, CONFIRMATION);
  for (const reading of [
    readingOf(standardSetConfirmationStanding(VERSION, null)),
    readingOf(stale),
    readingOf(stale, ['DECLARATION_STALE']),
  ]) {
    assert.equal(
      buildCoordinatorDeliveryMessage(LANDED_ONE, '验收闭环', reading), card,
      `a ${reading.standing.state} standing changed the card`,
    );
  }
});

/**
 * Confirmed, and the projection still holds DONE back — here because the work declared a revision
 * of its criterion that no longer stands, which the fact (derived from task statuses) cannot see.
 * The confirmation is not what is missing, so the message asks for none; the project is not DONE,
 * so it does not say so; it names what the projection is holding back and where to read the rest.
 */
test('a confirmed standard set the projection still holds back is not reported DONE', () => {
  const notice = buildCoordinatorDeliveryMessage(
    LANDED_ONE,
    '验收闭环',
    readingOf(standardSetConfirmationStanding(VERSION, CONFIRMATION), ['DECLARATION_STALE']),
  );

  assert.doesNotMatch(notice, /recorded as DONE/);
  assert.doesNotMatch(notice, /no action is needed/);
  assert.doesNotMatch(notice, /confirm on the confirmation card/);
  assert.doesNotMatch(notice, /ask the account owner/);
  assert.ok(notice.includes('2026-09-25T04:37:25.000Z'), 'the notice does not say when it was confirmed');
  // What is missing, clause by clause, on the criterion it is missing from.
  assert.match(notice, /what holds it back is CRITERION_UNSATISFIED/);
  assert.match(notice, /“条件 ab12”[^\n]*CRITERION_UNSATISFIED[^\n]*unmet: DECLARATION_STALE/);
  // And where the rest of it is read.
  assert.match(notice, /project_get[^\n]*derivedDone/);
  assert.match(notice, /PROJECT_STATUS_NOT_SESSION_WRITABLE/);
  assert.doesNotMatch(notice, /you should|you need to|please first|next, you/i);
  assert.equal(notice.includes('PASS'), false);
});

test('a judgment session is filed under a different title from the conversation', () => {
  assert.equal(judgmentSessionTitle('协调重做'), 'Judgment: 协调重做');
  assert.ok(judgmentSessionTitle('x'.repeat(200)).length <= 80);
});

/** The reducer owns no clock; a separately supervised courier may re-deliver its durable fact. */
test('a stopped run is told as a task nobody is working on, in the run\'s own words, with what to do about it', () => {
  const fact = taskRunStoppedFact({
    projectId: PROJECT,
    taskId: TASK,
    taskTitle: 'P4-T7 new content blocks',
    sessionId: SESSION,
    stopKey: 'turn',
    lastWords: 'The work is finished.\nSomeone needs to submit the evidence.',
  });
  const message = buildCoordinatorDeliveryMessage(fact, 'Layout library');
  assert.match(message, /^From Orbit · project “Layout library” has a task nobody is working on/);
  assert.ok(message.includes(`P4-T7 new content blocks” (${uuidToBase62(TASK)})`), 'the task is named');
  assert.ok(message.includes(`session_send (sessionId: ${uuidToBase62(SESSION)})`), 'the way to reach the run is named');
  assert.match(message, /> The work is finished\.\n> Someone needs to submit the evidence\./);
  assert.match(message, /EVIDENCE_NO_RESOLVABLE_CITATION/);
  assert.match(message, /bg_run/);

  const silent = buildCoordinatorDeliveryMessage({ ...fact, detail: { title: 'Quiet', sessionId: SESSION } }, 'Layout library');
  assert.ok(!silent.includes('What the run said last'), 'a run that said nothing is not quoted as if it had');
});

// A revision handed over late says how old it is and why nobody has it, in words that are true of it:
// one that waited while the conversation was paused, or one that was only recorded and sent to no
// conversation, as every revision of a Manual project was (`coordinator-evidence-queue.ts`).
test('a revision handed over late says whether it waited for this conversation or was only recorded', () => {
  const revision = { revision: '3', criterionRevision: 'a'.repeat(64), evidenceDigest: 'b'.repeat(64) };
  const submittedAt = '2026-12-04T10:00:00.000Z';
  const late = (fact: WakeFact): WakeFact => ({
    ...fact,
    detail: { ...fact.detail, title: 'Write the report', waited: { submittedAt } },
  });
  const paused = buildCoordinatorDeliveryMessage(
    late(completionEvidenceRevisedFact({ projectId: PROJECT, taskId: TASK, ...revision })),
    'Layout library',
  );
  assert.ok(paused.includes(`This revision was submitted at ${submittedAt} while you were unavailable. `
    + 'It waited for you; nobody has decided it yet.'), 'the paused wording changed');
  assert.ok(!paused.includes('recorded without being sent'));

  const recorded = buildCoordinatorDeliveryMessage(
    late(completionEvidenceRevisedFact({ projectId: PROJECT, taskId: TASK, recordedOnly: true, ...revision })),
    'Layout library',
  );
  assert.ok(recorded.includes(`This revision was submitted at ${submittedAt} and was recorded without being `
    + 'sent to a coordinator. It waited for you; nobody has decided it yet.'), 'the recorded-only wording is missing');
  assert.ok(!recorded.includes('while you were unavailable'), 'a recorded revision is told it waited for a pause');
  assert.match(recorded, /task_evidence_decide \(taskId: /);

  // On time, neither is said.
  const fresh = buildCoordinatorDeliveryMessage(
    { ...completionEvidenceRevisedFact({ projectId: PROJECT, taskId: TASK, ...revision }), detail: {
      evidenceRevision: '3', title: 'Write the report',
    } },
    'Layout library',
  );
  assert.ok(!fresh.includes('It waited for you'));
});

test('the judgment reducer owns no timer', () => {
  const here = path.resolve(__dirname, '..', '..', 'src', 'projects');
  for (const file of [
    'coordinator-judgment-opening.ts',
    'coordinator-judgment.service.ts',
    'project-tasks-settled.producer.ts',
  ]) {
    const source = readFileSync(path.join(here, file), 'utf8');
    for (const timer of ['setInterval', 'setTimeout', '@Interval', '@Cron', 'SchedulerRegistry']) {
      assert.ok(
        !source.includes(timer),
        `${file} must not own a timer, found ${timer} — a wake is a committed fact`,
      );
    }
  }
});

/**
 * A project that LOOKS finished (project closing, D5): the settled fact, delivered to the standing
 * conversation because every criterion is met and nothing is running, open or landing — and the
 * projection still withholds DONE. The message names every criterion Orbit cannot prove, by its
 * words, key and landing reason, counts them the way the projection counts them, asks for one of
 * two things, and says what happens when neither is done.
 *
 * The delivery itself, over the real producer and conversation, is
 * `project-looks-finished.pg.spec.ts`; this one runs where that one skips.
 */
test('a project that looks finished is told why it is not done, and the two things it can do', () => {
  const OFF = randomUUID();
  const settled = projectTasksSettledFact(PROJECT, [{ taskId: TASK, status: 'DONE' }], [
    { key: criterionKeyOf(DEFINITION), text: '条件 ab12', satisfied: true, landing: 'LANDED', serving: [] },
    {
      key: criterionKeyOf(OFF), text: '上线走查', satisfied: true, landing: 'ON_INTEGRATION_LINE',
      serving: [],
    },
  ])!;
  const standing = standardSetConfirmationStanding(VERSION, CONFIRMATION);
  const answer = { satisfied: true, independence: 'INDEPENDENT' as const, remedy: null };
  const reading: DerivedProjectDoneReading = {
    standing,
    derived: deriveProjectDone([
      { ...answer, conflicts: [], definitionId: DEFINITION, landing: 'LANDED', landingReason: null },
      {
        ...answer, conflicts: [], definitionId: OFF, landing: 'ON_INTEGRATION_LINE',
        landingReason: 'NOTHING_TO_LAND',
      },
    ], standing.state),
    satisfaction: [],
    inFlight: [],
  };

  const message = buildCoordinatorDeliveryMessage(settled, '收尾', reading, { escalationSeconds: 7200 });

  assert.match(message, /looks finished, but Orbit cannot record it Done by itself/);
  // The one criterion Orbit cannot prove, named the way the coordinator files work against it.
  assert.match(message, new RegExp(`“上线走查” \\(key ${criterionKeyOf(OFF)}\\): NOTHING_TO_LAND — `));
  assert.equal(message.includes('“条件 ab12”'), false, 'a criterion on main by its own work is no gap');
  assert.match(message, /CRITERION_UNLANDED/);
  // Counted once, by the projection: the line is its `counts`, not a second tally.
  assert.match(message, /2 acceptance criteria · 2 satisfied · 1 on main · 1 NOTHING_TO_LAND/);
  // The two things it may do, and what each means.
  assert.match(message, /Request done: [^\n]*project_request_done/);
  assert.match(message, /Go and do the work: [^\n]*do not give it a criterionKey/);
  assert.match(message, /Do not patch a receipt onto a zero-commit task with merge_receipt/);
  // Unsealed names candidate jobs alongside v1 jobs.
  assert.match(message, /LAND_TASK, STAGE_TASK, CHECK_PROMOTION, LAND_PROMOTION, PREPARE_CANDIDATE, LANDING_STEP_SHELL, LAND_CANDIDATE/);
  // And what happens when it does neither.
  assert.match(message, /exceptionEscalationSeconds \(currently 7200 seconds\) pass after this message with no request to close/);
  assert.match(message, /Record as done… appears in the account owner’s Needs you/);
  assert.match(message, /PROJECT_STATUS_NOT_SESSION_WRITABLE/);
});

const SEALED_BANNED_PATTERNS = [
  /manual merge/i,
  /merge by hand/i,
  /merge_receipt/,
  /merge receipt/i,
  /project_merge_evidence/,
  /CHECK_PROMOTION/,
  /LAND_PROMOTION/,
  /promotion/i,
  /PASS/,
  /you should|you need to|please first|next, you/i,
];

function assertNoSealedBannedCopy(text: string, label: string): void {
  for (const pattern of SEALED_BANNED_PATTERNS) {
    assert.doesNotMatch(text, pattern, `${label} must not match ${pattern}`);
  }
}

test('sealed landing wake texts name landing_submit_candidate and omit manual merge, receipts, and v1 promotion', () => {
  const secondTask = randomUUID();
  const stagedFact = landingWorkReadyFact(PROJECT, [
    { taskId: TASK, title: 'First staged task', sha: '1'.repeat(40), targetRef: 'refs/heads/project/sealed' },
    { taskId: secondTask, title: 'Second staged task', sha: '2'.repeat(40), targetRef: 'refs/heads/project/sealed' },
  ])!;
  const readyMessage = buildCoordinatorDeliveryMessage(stagedFact, 'Sealed', null, { policySealed: true });
  assert.match(readyMessage, /landing_submit_candidate is the only route to main|landing_submit_candidate \(projectId: [0-9A-Za-z]+\) is the only route to main/);
  assert.ok(readyMessage.includes(uuidToBase62(TASK)), 'lists first Base62 task id');
  assert.ok(readyMessage.includes(uuidToBase62(secondTask)), 'lists second Base62 task id');
  assert.equal(readyMessage.includes(TASK), false, 'does not emit raw UUID');
  assert.match(readyMessage, /ASK_OWNER, the account owner’s merge card appears only after the Policy Gate passes/);
  assert.match(readyMessage, /project_landing_get/);
  assertNoSealedBannedCopy(readyMessage, 'LANDING_WORK_READY');

  const unlandedFact = criterionUnlandedFact(
    PROJECT, 'crit1', [{ taskId: TASK, status: 'DONE' }], 'ON_INTEGRATION_LINE',
  )!;
  const sealedUnlanded = buildCoordinatorDeliveryMessage(unlandedFact, 'Sealed', null, { policySealed: true });
  assert.match(sealedUnlanded, /landing_submit_candidate/);
  assert.match(sealedUnlanded, /only route to main/);
  assert.match(sealedUnlanded, /ASK_OWNER, the account owner’s merge card appears only after the Policy Gate passes/);
  assert.match(sealedUnlanded, /project_landing_get/);
  assertNoSealedBannedCopy(sealedUnlanded, 'CRITERION_UNLANDED (sealed)');

  const unsealedUnlanded = buildCoordinatorDeliveryMessage(unlandedFact, 'Unsealed');
  assert.match(unsealedUnlanded, /no merge receipt proves/);
  assert.match(unsealedUnlanded, /project_merge_evidence/);

  const settledUnmerged = projectSettledUnmergedFact(PROJECT, [
    { taskId: TASK, title: 'Leftover task', sha: '3'.repeat(40) },
  ])!;
  const sealedSettledUnmerged = buildCoordinatorDeliveryMessage(settledUnmerged, 'Sealed', null, { policySealed: true });
  assert.match(sealedSettledUnmerged, /landing_submit_candidate/);
  assert.match(sealedSettledUnmerged, /only route to main/);
  assert.match(sealedSettledUnmerged, new RegExp('3'.repeat(40)));
  assert.ok(sealedSettledUnmerged.includes(uuidToBase62(TASK)));
  assert.match(sealedSettledUnmerged, /project_request_reopen/);
  assert.match(sealedSettledUnmerged, /ASK_OWNER, the account owner’s merge card appears only after the Policy Gate passes/);
  assertNoSealedBannedCopy(sealedSettledUnmerged, 'PROJECT_SETTLED_UNMERGED (sealed)');

  const unsealedSettledUnmerged = buildCoordinatorDeliveryMessage(settledUnmerged, 'Unsealed');
  assert.match(unsealedSettledUnmerged, /promotion candidate/);
  assert.match(unsealedSettledUnmerged, /merge_receipt/);
});

test('looks-finished ON_PROJECT_BRANCH and job list differ cleanly between sealed and unsealed projects', () => {
  const ON_BRANCH_DEF = randomUUID();
  const settled = projectTasksSettledFact(PROJECT, [{ taskId: TASK, status: 'DONE' }], [
    {
      key: criterionKeyOf(ON_BRANCH_DEF),
      text: 'Branch criterion',
      satisfied: true,
      landing: 'ON_INTEGRATION_LINE',
      serving: [],
    },
  ])!;
  const standing = standardSetConfirmationStanding(VERSION, CONFIRMATION);
  const reading: DerivedProjectDoneReading = {
    standing,
    derived: deriveProjectDone([{
      definitionId: ON_BRANCH_DEF,
      satisfied: true,
      landing: 'ON_INTEGRATION_LINE',
      independence: 'INDEPENDENT',
      conflicts: [],
      remedy: null,
      landingReason: 'ON_PROJECT_BRANCH',
    }], standing.state),
    satisfaction: [],
    inFlight: [],
  };

  const sealed = buildCoordinatorDeliveryMessage(settled, 'Sealed', reading, {
    escalationSeconds: 3600,
    policySealed: true,
  });
  assert.match(sealed, /ON_PROJECT_BRANCH — [^.\n]*landing_submit_candidate/);
  assert.match(sealed, /STAGE_TASK, PREPARE_CANDIDATE, LANDING_STEP_SHELL, LAND_CANDIDATE/);
  assert.match(sealed, /ASK_OWNER, the account owner’s merge card appears only after the Policy Gate passes/);
  assertNoSealedBannedCopy(sealed, 'buildLooksFinishedMessage (sealed)');

  const unsealed = buildCoordinatorDeliveryMessage(settled, 'Unsealed', reading, {
    escalationSeconds: 3600,
    policySealed: false,
  });
  assert.match(
    unsealed,
    /ON_PROJECT_BRANCH — the work is on the project branch with commits of its own, but no job is merging it into main/,
  );
  assert.match(
    unsealed,
    /LAND_TASK, STAGE_TASK, CHECK_PROMOTION, LAND_PROMOTION, PREPARE_CANDIDATE, LANDING_STEP_SHELL, LAND_CANDIDATE/,
  );
  assert.match(unsealed, /Do not patch a receipt onto a zero-commit task with merge_receipt/);
});
