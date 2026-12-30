// @vitest-environment jsdom
import { t as en, type ProjectClosedQuestion } from '@orbit/shared';
import type { ReactElement } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { acme, clear, drawIn, ME, MEI, OWN, PEOPLE, press, text, VIV } from '../test/teamAccount';
import { movedByLine, confirmationLine, doneCriterionRowState, doneProvenance } from '../lib/projectDone';
import { wikiChangeVerb, wikiConfirmedBy, wikiHandledAnswered } from '../lib/wiki';
import { wikiChatCardLook, wikiSeeChangesCause } from '../lib/wikiChat';
import { wikiViaEntryStatus } from '../lib/wikiDocs';
import { wikiPlanMeta, wikiPlanVersionRows } from '../lib/wikiPlan';
import { scheduleHistoryWho, scheduleChangeLineText } from '@orbit/shared';

/**
 * Every record that names the person who decided, as each reader meets it: the one who decided reads "you", and
 * everybody else in the team (the person responsible for the work, another member) reads that person's name. A personal
 * account has one person, so its reader always reads "you".
 */

const reader = vi.hoisted(() => ({ id: '' }));
vi.mock('../api', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../api')>()),
  api: vi.fn(),
  tokenUserId: () => reader.id,
}));
const { api } = await import('../api');
const { useDecidedBy } = await import('../lib/teamAccount');
type DecidedBy = import('../lib/teamAccount').DecidedBy;
const { OwnerRequestResolved } = await import('./OwnerRequestCard');
const { AcceptanceConfirmationReceipt, acceptanceConfirmedLine } = await import('./AcceptanceConfirmationCard');
const { CandidateReceiptCard } = await import('./CandidateReceiptCard');
const { YouConfirmedCard } = await import('./ConfirmationReviewTurnCards');
const { CriteriaDecisionReceipt } = await import('./CriteriaDecisionCard');
const { CrossingDecisionCard } = await import('./CrossingDecisionCard');
const { AnsweredQuestionCard } = await import('./CoordinatorQuestionCard');
const { EvidenceDecisionReceipt } = await import('./EvidenceDecisionCard');
const { EvidenceSentBackCard, runQuestionState } = await import('./OrbitTurnCards');
const { OwnerDecisionReceipt } = await import('./OwnerConfirmationCard');
const { OwnerAnswers, problemsFoundLine } = await import('./OwnerConfirmationReview');
const { AcceptanceCriteriaList, MovedOutLines } = await import('./ProjectAcceptanceCard');
const { resolutionLine } = await import('./ProjectBlockers');
const { ProjectDoneDeclineRow } = await import('./ProjectDoneDeclineRow');
const { landingJobLines } = await import('./ProjectPanoramaHeader');
const { ProjectPromotionCard } = await import('./ProjectPromotionCard');
const { ProjectWhyNotDoneCard } = await import('./ProjectSettlementCard');
const { projectStartedBy } = await import('./ProjectStartedCard');
const { Transcript } = await import('./Transcript');
const { evidenceDecidedLine, evidenceMeta } = await import('./TaskEvidence');
const { wikovaCandidate, WIKOVA_NOW } = await import('../test/landingCandidateFixtures');

const AT = '2026-12-12T02:23:00.000Z';
const when = () => 'today';

/** A sentence its page writes with the hook's own answer. */
function Says({ line }: { line: (decidedBy: DecidedBy) => string | null | undefined }): ReactElement {
  return <p>{line(useDecidedBy())}</p>;
}
const says = (line: (decidedBy: DecidedBy) => string | null | undefined) => <Says line={line} />;

const request = (over: object) => ({
  id: 'r1', kind: 'ACTION', state: 'DONE', title: 'Turn on the firewall?', why: 'it is off.', blocksTaskIds: [], options: null,
  steps: null, secretSpec: null, secretGrant: null, payload: null, expiresAt: null, askedBySessionId: 's1', projectId: null,
  resolvedAt: AT, resolvedByUserId: ME, resolvedBySessionId: null, resolutionNote: null, answer: null, createdAt: AT, ...over,
});
const folded = (over: object) => <OwnerRequestResolved request={request(over) as never} now={Date.parse(AT)} />;
const reopen = { projectId: 'p1', statusAtAsk: 'DONE', settledAt: AT, plannedWork: 'One more task.', askers: [] };
const settings = { changes: [{ key: 'translationEnabled', from: false, to: true, tier: 1 }] };

const asked = (over: Partial<ProjectClosedQuestion>): ReactElement => (
  <AnsweredQuestionCard now={new Date(AT)} record={{
    itemId: 'i1', askedAt: AT, resolution: 'ANSWERED', resolvedBy: 'USER', resolvedAt: AT, resolvedByUserId: ME,
    question: { question: 'Day or night?', options: [], recommendedOption: null, blocksTaskIds: [], ifUnanswered: null },
    answer: { option: null, text: 'Night.' }, delivery: null, withdrawReason: null, ...over,
  } as ProjectClosedQuestion} />
);
const started = {
  criteriaDigest: 'd', criteriaMaterial: [{ definitionId: 'c1' }, { definitionId: 'c2' }], confirmedAt: AT, confirmedById: ME, startedWith: null,
} as never;
const evidence = (decision: string) => ({ revision: '2', submittedAt: AT, evidence: null, decision: { decision, note: null, decidedAt: AT, decidedByType: 'USER', decidedById: ME } }) as never;
const byOwner = { definitionId: 'c1', revision: 1, confirmerKind: 'OWNER', decidedById: ME, note: null, at: AT, sessionId: null };
const criterion = (state: string, over: object = {}) => ({
  id: 'c1', definitionId: 'c1', ordinal: 1, text: 'It lands', satisfied: true, unmet: [], landing: null, evidenceRule: 'OWNER', satisfiedBy: 'CONFIRMATION',
  confirmation: { state, current: byOwner, checkRunning: null, history: [byOwner] }, ...over,
}) as never;
const landJob = { jobId: 'j1', kind: 'LAND_ONTO_MAIN', state: 'QUEUED', generation: 2, queuedAt: AT, retriedBy: 'OWNER', retryRequestedByUserId: ME };
const change = (over: object) => ({
  id: 'x', scheduleId: 'x', title: 'Nightly', action: 'UPDATE', changedBy: 'USER', at: AT, changedAt: AT, before: null, after: null, ...over,
}) as never;

const settledCriteria = (decision: 'APPROVE' | 'REJECT') => ({
  intentId: 'i1', decision, decidedAt: AT, decidedById: ME, baseSeal: 'a', resultingSeal: 'b', proposal: null,
}) as never;
const crossed = (...states: string[]) => (
  <CrossingDecisionCard onDecide={() => {}} receipt={{ kind: 'BY_YOU', at: AT }} batch={{
    id: 'b1', kind: 'MOVE_TASK', fromProjectId: 'p2', sourceTitle: 'Next', out: false, moment: AT,
    rows: states.map((state, at) => ({
      id: `h${at}`, fromProjectId: 'p2', toProjectId: 'p1', kind: 'MOVE_TASK', subjectTaskId: `t${at}`, crossingKey: `k${at}`, state, title: 'Billing',
      reason: null, requestedAt: AT, decidedAt: AT, decidedByUserId: ME,
    })),
  } as never} />
);

const reply = { key: 'n1', question: 'Ship it?', choice: 'Yes', text: null, notShown: true };

/** [the record, what draws it, what the one who decided reads, what everybody else in the team reads]. */
const RECORDS: Array<[string, () => ReactElement, string, string]> = [
  ['an owner request', () => folded({}), 'by you', 'by Hailong'],
  ['a reopen card, reopened', () => folded({ kind: 'PROJECT_REOPEN', payload: reopen, title: 'Reopen project “Share”?' }), 'by you', 'by Hailong'],
  ['a reopen card, declined', () => folded({ kind: 'PROJECT_REOPEN', state: 'DECLINED', payload: reopen, title: 'Reopen project “Share”?' }), 'by you', 'by Hailong'],
  ['a settings card, saved', () => folded({ kind: 'SETTINGS_CHANGE', payload: settings }), 'by you', 'by Hailong'],
  ['a settings card, declined', () => folded({ kind: 'SETTINGS_CHANGE', state: 'DECLINED', payload: settings }), 'by you', 'by Hailong'],
  ['a coordinator’s question, answered', () => asked({}), 'Answered by you', 'Answered by Hailong'],
  ['a coordinator’s question, withdrawn', () => asked({ resolution: 'WITHDRAWN', answer: null, withdrawReason: 'No need.' }), 'Withdrawn by you', 'Withdrawn by Hailong'],
  ['a project started', () => says((by) => acceptanceConfirmedLine(started, en, by)), 'You started', 'Project started by Hailong'],
  ['new criteria confirmed', () => <AcceptanceConfirmationReceipt confirmation={started} />, 'You confirmed', 'criteria confirmed by Hailong'],
  ['a start, in the coordinator’s chat', () => says((by) => projectStartedBy({ by: 'CONFIRMATION', criteriaCount: 3 }, en, by(ME))), 'you', 'Started by Hailong'],
  ['the automatic switch', () => says((by) => projectStartedBy({ by: 'SWITCH', criteriaCount: null }, en, by(ME))), 'you', 'Switched on by Hailong'],
  ['a criterion confirmed', () => <AcceptanceCriteriaList criteria={[criterion('CONFIRMED')]} />, 'confirmed by you', 'confirmed by Hailong'],
  ['a criterion’s row on the done card', () => says((by) => doneCriterionRowState(criterion('CONFIRMED'), { main: 'main' }, en, by).text), 'by you', 'by Hailong'],
  ['a criterion’s confirmation on the done card', () => says((by) => confirmationLine(byOwner as never, en, 'en', by)), 'you', 'Confirmed by Hailong'],
  ['a criterion moved', () => says((by) => movedByLine('Dec 12', en, by(ME))), 'by you', 'by Hailong'],
  ['a criterion moved out', () => <MovedOutLines movedOut={[{ definitionId: 'c1', ordinal: 1, toProjectId: 'p2', toProjectTitle: 'Next', movedAt: AT, movedByUserId: ME }] as never} />, 'by you', 'by Hailong'],
  ['a project recorded done', () => says((by) => doneProvenance({ doneBy: 'OWNER', doneById: ME, acceptedGaps: [] } as never, en, by)), 'by you', 'recorded by Hailong'],
  ['a done project on the sessions page', () => <ProjectWhyNotDoneCard project={{ id: 'p1', title: 'Share', status: 'DONE', doneBy: 'OWNER', doneById: ME, doneAt: AT } as never} onReview={() => {}} onAskCoordinator={() => {}} />, 'by you', 'recorded by Hailong'],
  ['a done request declined', () => <ProjectDoneDeclineRow items={{ needsYou: [], withCoordinator: [], latestDoneRequestDecline: { declinedAt: AT, note: 'One is open.', decidedByUserId: ME } } as never} />, 'You ', 'Answered “not yet” by Hailong'],
  ['a change of criteria approved', () => <CriteriaDecisionReceipt settled={settledCriteria('APPROVE')} />, 'Approved by you at', 'Approved by Hailong at'],
  ['a change of criteria refused', () => <CriteriaDecisionReceipt settled={settledCriteria('REJECT')} />, 'Refused by you at', 'Refused by Hailong at'],
  ['a request between projects approved', () => crossed('APPLIED'), 'Approved by you at', 'Approved by Hailong at'],
  ['a request between projects refused', () => crossed('DENIED'), 'Refused by you at', 'Refused by Hailong at'],
  ['requests between projects answered both ways', () => crossed('APPLIED', 'DENIED'), 'Answered by you at', 'Answered by Hailong at'],
  ['a blocker resolved', () => says((by) => resolutionLine({ resolvedBy: 'USER', resolvedByUserId: ME, resolutionNote: 'Key added', resolvedAt: AT } as never, en, by)), 'by you', 'Resolved by Hailong'],
  ['a landing declined', () => <CandidateReceiptCard projectId="P" variant="inline" now={WIKOVA_NOW} candidate={wikovaCandidate({ state: 'DECLINED', reviewHolder: null, settledAt: AT, declineReason: 'No', declineReasonKind: 'DO_NOT_LAND', decidedById: ME } as never)} />, 'You declined', 'Landing declined by Hailong'],
  ['a merge into main', () => <ProjectPromotionCard projectId="p1" item={null} project={null} now={new Date(AT)} promotion={{
    promotionId: 'm1', state: 'MERGED', sourceKind: 'PROJECT_BRANCH', sourceRef: 'project/share', sourceSha: 'a'.repeat(40), upstreamRef: 'main', commitsAhead: 1,
    filesChanged: 1, taskIds: ['t1'], tasks: [], checks: [], conflicts: [], upstreamShaChecked: 'b'.repeat(40), upstream: null, landsTreeSha: null, landsAs: 'MERGE_COMMIT',
    askedAt: AT, recheckedAt: null, recheck: null, decidedAt: AT, merged: { sha: 'c'.repeat(40), at: AT, automatic: false, byUserId: ME },
  } as never} />, 'by you', 'by Hailong'],
  ['a landing retried', () => says((by) => landingJobLines({ inFlightJobs: [landJob] } as never, Date.parse(AT), {}, en, by).map((line) => line.detail).join()), 'retried by you', 'retried by Hailong'],
  ['evidence accepted, in the chat', () => <EvidenceDecisionReceipt decided={{ taskId: 't1', title: 'Billing', projectId: 'p1', evidenceRevision: '2', decision: 'CONFIRM', note: null, decidedAt: AT, decidedByType: 'USER', decidedById: ME }} />, 'by you', 'by Hailong'],
  ['evidence sent back, in the run’s chat', () => <EvidenceSentBackCard told="" card={{ decisionId: 'd', taskId: 't1', title: 'Billing', revision: '2', note: 'More.', by: 'OWNER', decidedById: ME, bySessionId: null, byTitle: null }} />, 'you', 'Hailong'],
  ['evidence decided, on the task', () => says((by) => evidenceDecidedLine(evidence('CONFIRM'), when, en, by)), 'by you', 'by Hailong'],
  ['evidence accepted, in the task’s record', () => says((by) => evidenceMeta(evidence('CONFIRM'), when, en, by)), 'by you', 'accepted by Hailong'],
  ['evidence sent back, in the task’s record', () => says((by) => evidenceMeta(evidence('SEND_BACK'), when, en, by)), 'by you', 'sent back by Hailong'],
  ['a run’s question answered', () => says((by) => runQuestionState({ answeredBy: 'OWNER', decidedById: ME, state: 'OWNER_ANSWERED' } as never, undefined, by).text), 'by you', 'Answered by Hailong.'],
  ['a task confirmed done', () => <OwnerDecisionReceipt view={{ title: 'Billing', acceptanceCriteria: null }} decided={{ decision: 'CONFIRM', decidedAt: AT, decidedById: ME, note: null } as never} />, 'Confirmed done by you', 'Confirmed done by Hailong'],
  ['a task sent back', () => <OwnerDecisionReceipt view={{ title: 'Billing', acceptanceCriteria: null }} decided={{ decision: 'SEND_BACK', decidedAt: AT, decidedById: ME, note: null } as never} />, 'Asked for more by you', 'Asked for more by Hailong'],
  ['a confirmation told to the reviewer', () => <YouConfirmedCard text="" card={{ decisionId: 'd', taskId: 't1', title: 'Billing', decidedAt: AT, decidedById: ME, answers: [] }} />, 'You confirmed', 'Confirmed by Hailong'],
  ['the answers told to the reviewer', () => <YouConfirmedCard text="" card={{ decisionId: 'd', taskId: 't1', title: 'Billing', decidedAt: AT, decidedById: ME, answers: [reply] }} />, 'Your answers, sent to this reviewer', 'Answers from Hailong, sent to this reviewer'],
  ['the answers on a task’s receipt', () => <OwnerAnswers decided={{ decidedAt: AT, decidedById: ME, answers: [{ key: 'n1', option: null, text: 'Yes', source: 'NOT_SHOWN' }] } as never} />, 'Your answers', 'Not shown to Hailong — the recommended answer was recorded.'],
  ['problems found after a confirmation', () => says((by) => problemsFoundLine(2, en, by(ME))), 'you confirmed', 'after Hailong confirmed'],
  ['a schedule card allowed', () => says((by) => scheduleHistoryWho(change({ changedBy: 'SESSION', allowedByUserId: ME, before: { envelope: { runsPerWeek: 1 } }, after: { envelope: { runsPerWeek: 7 } } }), en, by).text), 'You allowed', 'Allowed by Hailong'],
  ['a wiki entry confirmed', () => says((by) => wikiConfirmedBy(by(ME), en)), 'by you', 'Confirmed by Hailong'],
  ['a wiki change', () => says((by) => wikiChangeVerb({ op: 'amend', decision: 'edited', origin: 'owner', appliedByMode: null, authorUserId: ME } as never, en, by)), 'by you', 'Edited by Hailong'],
  ['a wiki draft applied', () => says((by) => wikiChatCardLook({ kind: 'changeset', state: 'applied', undoable: false, rewrite: null, label: null, ops: [], decidedById: ME } as never, en, by).title), 'by you', 'Confirmed by Hailong'],
  ['a wiki plan in force', () => says((by) => wikiPlanMeta({ status: 'confirmed', origin: 'owner', categories: [], docs: [], version: 2, confirmedAt: AT, confirmedByUserId: ME, baseVersion: null, proposalId: null } as never, { job: null, docs: null }, en, 'en', by).join()), 'by you', 'by Hailong'],
  ['a wiki plan’s version', () => says((by) => wikiPlanVersionRows([{ id: 'v', version: 2, status: 'confirmed', confirmedAt: AT, confirmedByUserId: ME, createdAt: AT }] as never, en, 'en', by).map((row) => JSON.stringify(row)).join()), 'by you', 'confirmed by Hailong'],
];

/** The records that keep nobody: no reader in a team can be told it was them, the one who decided included. */
const NOBODY_KEPT: Array<[string, (by: DecidedBy) => string | null | undefined, string, string]> = [
  ['a schedule changed by hand', (by) => scheduleHistoryWho(change({}), en, by).text, 'You', 'A member'],
  ['a schedule ended by hand, in the chat', (by) => scheduleChangeLineText(change({ after: { state: 'ENDED', endedReason: 'USER' } }), {}, en, by), 'by you', 'by a member'],
  ['a wiki question answered', (by) => wikiHandledAnswered('Yes', en, by(null)), 'You answered', '“Yes” was the answer'],
  ['a wiki section restored', (by) => wikiSeeChangesCause({ reason: { kind: 'restore' }, changed: 1 }, en, by(null)), 'Restored by you', 'Restored by a member'],
  ['a wiki entry rejected', (by) => wikiViaEntryStatus({ status: 'rejected' } as never, en, by), 'you', 'Rejected by a member'],
];

const read = async (id: string, team: boolean, node: ReactElement): Promise<string> => {
  await clear();
  reader.id = id;
  await drawIn(team ? acme() : { ...OWN, id }, team ? [OWN, acme()] : [OWN], node);
  return text();
};

beforeEach(() => {
  localStorage.clear();
  globalThis.ResizeObserver ??= class { observe() {} unobserve() {} disconnect() {} } as never;
  vi.mocked(api).mockReset().mockImplementation((async (path: string) =>
    path === '/account/members' ? { members: PEOPLE, invites: [] } : new Promise(() => {})) as never);
});
afterEach(clear);

describe('who decided, as each reader meets it', () => {
  it.each(RECORDS)('%s', async (_record, draw, mine, theirs) => {
    const decider = await read(ME, true, draw());
    expect(decider).toContain(mine);
    expect(decider).not.toContain('Hailong');
    // The person responsible for the work, then another member: neither pressed it.
    for (const other of [MEI, VIV]) {
      const said = await read(other, true, draw());
      expect(said).toContain(theirs);
      expect(said).not.toContain(mine);
    }
    expect(await read(ME, false, draw())).toBe(decider);
  });

  it.each(NOBODY_KEPT)('%s names a member to everybody in a team', async (_record, line, mine, theirs) => {
    for (const id of [ME, MEI, VIV]) expect(await read(id, true, says(line))).toContain(theirs);
    expect(await read(ME, false, says(line))).toContain(mine);
  });

  it('names a member as the one who revoked a key, which its record keeps nobody for', async () => {
    const revoked = () => folded({ kind: 'SECRET', secretSpec: { runnerId: null, name: 'KEY' }, secretGrant: { state: 'REMOVED', endReason: 'REVOKED', removalNote: null } });
    for (const id of [ME, MEI, VIV]) expect(await read(id, true, revoked())).toContain('Removed: a member revoked it');
    expect(await read(ME, false, revoked())).toContain('Removed: you revoked it');
  });

  it('names a member as the one who answered a question in the transcript, which keeps nobody with an answer', async () => {
    const question = 'Day or night?';
    const events = [
      { seq: 1, type: 'tool_use', ts: AT, payload: { id: 'q', name: 'AskUserQuestion', input: { questions: [{ question, header: 'When', multiSelect: false, options: [{ label: 'Day', description: '' }] }] } } },
      { seq: 2, type: 'tool_result', ts: AT, payload: { toolUseId: 'q', content: `The user answered: "${question}"="At dusk". Read the answers carefully — they may request clarification, changes, or that you not proceed — and follow what they actually say.` } },
    ] as never;
    const label = async (id: string, team: boolean) => {
      await read(id, team, <Transcript events={events} />);
      await press(document.querySelector('.chat-tool-row')!);
      return document.querySelector('.chat-q-words-label')?.textContent;
    };
    for (const id of [ME, MEI, VIV]) expect(await label(id, true)).toBe('Answer from a member');
    expect(await label(ME, false)).toBe('Your answer');
  });

  it('names a member it cannot name yet, and one who left', async () => {
    const line = (by: DecidedBy) => by('01a2a127-0000-7000-8000-000000000009');
    expect(await read(ME, true, says(line))).toBe('a former member');
    vi.mocked(api).mockImplementation((() => new Promise(() => {})) as never);
    expect(await read(ME, true, says(line))).toBe('another member');
  });
});
