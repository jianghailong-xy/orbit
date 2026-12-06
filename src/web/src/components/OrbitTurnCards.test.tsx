import { renderToStaticMarkup } from 'react-dom/server';
import { MemoryRouter } from 'react-router-dom';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { describe, expect, it } from 'vitest';
import type { EvidenceReviewCard, RunQuestionCard, TaskFailureCard } from '@orbit/shared';
import {
  parseEvidenceReview,
  parseEvidenceSendBack,
  parseRunNotice,
  parseRunQuestion,
  parseSessionOpening,
  parseTaskFailure,
} from '../lib/orbitTurnCards';
import {
  ACCEPTANCE_CHECK_FAILED,
  ACCEPTANCE_CHECK_UNAVAILABLE,
  ANSWERED_BY_SESSION,
  ANSWERED_BY_YOU,
  CLOSED_WITHOUT_ANSWER,
  COORDINATOR_WAS_TOLD,
  EVIDENCE_CLOSED,
  EVIDENCE_CONFIRMED,
  EVIDENCE_DECIDES,
  EVIDENCE_SENT_BACK,
  EVIDENCE_TO_REVIEW,
  EvidenceSentBackCard,
  EvidenceToReviewCard,
  NOTICE_FROM_RUN,
  NOTICE_STATE,
  QUESTION_FROM_RUN,
  RUN_WAS_TOLD,
  RunNoticeTurnCard,
  RunQuestionTurnCard,
  SESSION_STARTED,
  SESSION_WAS_TOLD,
  SHOW_BRIEF,
  SessionOpeningLine,
  TASK_COULD_NOT_START,
  TASK_FAILURE_CANCELLED,
  TASK_FAILURE_DELETED,
  TASK_FAILURE_DONE,
  TASK_FAILURE_FILED,
  TASK_FAILURE_HANDLES_IT,
  TASK_FAILURE_RETRIED,
  TASK_FAILURE_UNAVAILABLE_STATE,
  TASK_MARKED_FAILED_LABEL,
  TASK_RUN_FAILED,
  TaskFailureTurnCard,
  evidenceState,
  openingSentence,
  runQuestionState,
  taskFailureMeta,
  taskFailureState,
} from './OrbitTurnCards';
import { OPEN_TASK_SESSION } from './ConfirmationReviewTurnCards';

const TASK = '01a0cca7-0000-7000-8000-0000000000d2';
const RUN = '01a0cca7-0000-7000-8000-0000000000d3';
const NOW = new Date('2026-11-11T05:20:00.000Z');

function html(node: JSX.Element): string {
  // The question card reads its request live; a static render never fetches.
  return renderToStaticMarkup(
    <QueryClientProvider client={new QueryClient()}>
      <MemoryRouter>{node}</MemoryRouter>
    </QueryClientProvider>,
  );
}

const review = (over: Partial<EvidenceReviewCard> = {}): EvidenceReviewCard => ({
  evidenceId: 'e1', taskId: TASK, title: 'iOS/macOS: new account welcome card', revision: '1', runSessionId: RUN,
  dueAt: '2026-11-11T05:35:30.000Z', claim: 'iOS and macOS now show the welcome card.', state: 'OPEN',
  latestRevision: '1', decision: null, ...over,
});

const question = (over: Partial<RunQuestionCard> = {}): RunQuestionCard => ({
  requestId: 'r1', approvalId: 'a1', taskId: TASK, taskTitle: 'K4, K5 baseline red', runSessionId: RUN,
  replyBy: '2026-11-11T06:10:00.000Z', state: 'OPEN', approvalStatus: 'PENDING',
  questions: [{ question: 'Keep its place?', options: [{ label: 'Keep its place' }, { label: 'Go to the back' }] }],
  answers: null, answeredBy: null, ...over,
});

describe('Evidence to review', () => {
  it('names the task, the revision and its deadline, the claim, who decides, the way onto the run, and folds the block', () => {
    const block = '<orbit-evidence-review task="t">\nA run submitted evidence.\n</orbit-evidence-review>';
    const card = parseEvidenceReview({ text: '', evidenceReview: review() });
    expect(card).not.toBeNull();
    const out = html(<EvidenceToReviewCard card={card!} told={block} />);
    expect(out).toContain(EVIDENCE_TO_REVIEW);
    expect(out).toContain('iOS/macOS: new account welcome card');
    expect(out).toContain('/tasks/');
    expect(out).toMatch(/Revision 1 · Due \d/u);
    expect(out).toContain('iOS and macOS now show the welcome card.');
    expect(out).toContain(OPEN_TASK_SESSION);
    expect(out).toContain(SESSION_WAS_TOLD);
    expect(out).not.toContain('is-neutral');
  });

  it('says where it stands as the rows read now', () => {
    expect(evidenceState(review({ dueAt: null }), NOW).text).toBe(EVIDENCE_DECIDES);
    expect(evidenceState(review(), NOW).text).toMatch(/^This session decides it\. If it hasn't by .+, you're asked\.$/u);
    expect(evidenceState(review({ dueAt: '2026-11-11T05:00:00.000Z' }), NOW)).toMatchObject({ tone: 'warn' });
    expect(evidenceState(review({ dueAt: '2026-11-11T05:00:00.000Z' }), NOW).text).toMatch(/^You were asked at /u);
    expect(evidenceState(review({ state: 'SUPERSEDED', latestRevision: '2' }), NOW).text)
      .toBe('Revision 2 replaced it. Nothing to decide.');
    expect(evidenceState(review({ state: 'DECIDED', decision: 'CONFIRM' }), NOW)).toEqual({ text: EVIDENCE_CONFIRMED, tone: 'ok' });
    expect(evidenceState(review({ state: 'DECIDED', decision: 'SEND_BACK' }), NOW).text).toBe('Sent back.');
    expect(evidenceState(review({ state: 'CLOSED' }), NOW).text).toBe(EVIDENCE_CLOSED);
    const done = html(<EvidenceToReviewCard card={review({ state: 'DECIDED', decision: 'CONFIRM' })} told="" />);
    expect(done).toContain('is-neutral');
    expect(done).not.toContain(OPEN_TASK_SESSION);
  });

  it('parses nothing from a payload that is not one', () => {
    expect(parseEvidenceReview({ text: 'hi' })).toBeNull();
    expect(parseEvidenceReview({ evidenceReview: { ...review(), state: 'MAYBE' } })).toBeNull();
    expect(parseEvidenceReview({ evidenceReview: { taskId: TASK } })).toBeNull();
  });
});

describe('Evidence sent back', () => {
  it('says which revision, who sent it back, and their note', () => {
    const block = '<orbit-evidence-send-back task="t" revision="1">\n…\n</orbit-evidence-send-back>';
    const bySession = parseEvidenceSendBack({ text: block, evidenceSendBack: {
      decisionId: 'd1', taskId: TASK, title: 'iOS/macOS: new account welcome card', revision: '1',
      note: 'The macOS screenshot is missing.', by: 'SESSION', bySessionId: RUN, byTitle: '新用户欢迎卡片',
    } });
    const out = html(<EvidenceSentBackCard card={bySession!} told={block} />);
    expect(out).toContain(EVIDENCE_SENT_BACK);
    expect(out).toContain('Revision 1 · by ');
    expect(out).toContain('/sessions/');
    expect(out).toContain('“The macOS screenshot is missing.”');
    expect(out).toContain(RUN_WAS_TOLD);
    const byYou = html(<EvidenceSentBackCard card={{ ...bySession!, by: 'OWNER', bySessionId: null, byTitle: null }} told="" />);
    expect(byYou).toContain('Revision 1 · by you');
    expect(parseEvidenceSendBack({ evidenceSendBack: { ...bySession!, by: 'SOMEONE' } })).toBeNull();
  });
});

describe('Question from a task run', () => {
  it('lists the questions read-only, and says who answers by when', () => {
    const card = parseRunQuestion({ text: '', runQuestion: question() });
    const out = html(<RunQuestionTurnCard card={card!} told="<orbit-run-question/>" />);
    expect(out).toContain(QUESTION_FROM_RUN);
    expect(out).toContain('Keep its place?');
    expect(out).toContain('Go to the back');
    expect(out).toContain(OPEN_TASK_SESSION);
    expect(out).toContain(COORDINATOR_WAS_TOLD);
    expect(out).not.toContain('<button type="button" class="crc-answer');
    expect(runQuestionState(card!, NOW).text)
      .toMatch(/^The run is waiting\. This session answers it; if it hasn't by .+, you're asked\.$/u);
  });

  it('ticks what was answered, and by whom', () => {
    const answered = question({ answers: { 'Keep its place?': ['Keep its place', 'only on Fridays'] }, answeredBy: 'SESSION', state: 'REPLIED' });
    const out = html(<RunQuestionTurnCard card={answered} told="" />);
    expect(out).toContain('✓ Keep its place');
    expect(out).toContain('✓ “only on Fridays”');
    expect(out).not.toContain(OPEN_TASK_SESSION);
    expect(runQuestionState(answered, NOW)).toEqual({ text: ANSWERED_BY_SESSION, tone: 'ok' });
    expect(runQuestionState({ ...answered, answeredBy: 'OWNER' }, NOW).text).toBe(ANSWERED_BY_YOU);
    expect(runQuestionState(question({ replyBy: '2026-11-11T05:00:00.000Z' }), NOW).text).toMatch(/^Passed to you at /u);
    expect(runQuestionState(question({ state: 'NO_REPLY', approvalStatus: 'ABANDONED' }), NOW).text).toBe(CLOSED_WITHOUT_ANSWER);
    expect(parseRunQuestion({ runQuestion: { ...question(), questions: [] } })).toBeNull();
  });
});

describe('Notice from a task run', () => {
  it('quotes the run, and says nothing waits for a reply', () => {
    const card = parseRunNotice({ text: '', runNotice: {
      requestId: 'n1', taskId: TASK, taskTitle: 'K4, K5 baseline red', runSessionId: RUN,
      message: 'The emulator is down.', state: 'READ',
    } });
    const out = html(<RunNoticeTurnCard card={card!} told="<orbit-run-notice/>" />);
    expect(out).toContain(NOTICE_FROM_RUN);
    expect(out).toContain('“The emulator is down.”');
    expect(out).toContain(NOTICE_STATE);
    expect(out).toContain('is-neutral');
    expect(parseRunNotice({ runNotice: { requestId: 'n1' } })).toBeNull();
  });
});

describe('A session Orbit opened', () => {
  it('is one line saying why, with the brief folded and the target linked', () => {
    const card = parseSessionOpening({ text: 'You are the coordinator…', sessionOpening: {
      kind: 'COORDINATOR', target: { kind: 'PROJECT', id: TASK, title: '落地检查分两层与基线红' }, mention: null,
    } });
    const out = html(<SessionOpeningLine card={card!} brief="You are the coordinator…" />);
    expect(out).toContain('Orbit started this session as the coordinator of ');
    expect(out).toContain('/projects/');
    expect(out).toContain(SHOW_BRIEF);
    expect(out).not.toContain('You are the coordinator…');
  });

  it('says each kind its own way, and shows a mention’s comment as the owner wrote it', () => {
    const target = { kind: 'TASK' as const, id: TASK, title: 'Welcome email' };
    expect(openingSentence({ kind: 'JUDGMENT', target, mention: null })).toBe('Orbit started this session to judge ');
    expect(openingSentence({ kind: 'DISPATCH', target: { ...target, kind: 'LIST' }, mention: null }))
      .toBe('Orbit started this session to dispatch the list ');
    expect(openingSentence({ kind: 'MENTION', target, mention: 'check it' })).toBe('Orbit started this session for your mention on ');
    expect(openingSentence({ kind: 'OTHER', target: null, mention: null })).toBe(SESSION_STARTED);
    expect(openingSentence({ kind: 'COORDINATOR', target: null, mention: null })).toBe(SESSION_STARTED);
    const out = html(<SessionOpeningLine card={{ kind: 'MENTION', target, mention: '@agent check the sender domain' }} brief="…" />);
    expect(out).toContain('“@agent check the sender domain”');
    const list = html(<SessionOpeningLine card={{ kind: 'DISPATCH', target: { ...target, kind: 'LIST' }, mention: null }} brief="…" />);
    expect(list).toContain('/lists/');
    expect(parseSessionOpening({ sessionOpening: { kind: 'SOMETHING' } })).toBeNull();
  });
});

const failure = (over: Partial<TaskFailureCard> = {}): TaskFailureCard => ({
  kind: 'RUN_FAILED',
  taskId: TASK,
  title: 'Fix plan-usage sheet',
  taskStatus: 'OPEN',
  runSessionId: RUN,
  state: 'OPEN',
  runtime: 'opencode / deepseek-v4.1-flash-free',
  numTurns: 0,
  changedFiles: 0,
  branch: null,
  detail: 'opencode runtime not initialized',
  ...over,
});

describe('Task failure', () => {
  it('draws active failures in the amber .crc.is-returned card with task link, facts, error, session button, and folded raw block', () => {
    const block = '<orbit-task-failure kind="RUN_FAILED" task="t" run-session="r" task-status="OPEN">\n…\n</orbit-task-failure>';
    const card = parseTaskFailure({ text: block, taskFailure: failure() });
    expect(card).not.toBeNull();
    const out = html(<TaskFailureTurnCard card={card!} told={block} />);
    expect(out).toContain('crc-task-failure is-returned');
    expect(out).toContain(TASK_RUN_FAILED);
    expect(out).toContain('Fix plan-usage sheet');
    expect(out).toContain('/tasks/');
    expect(out).toContain('Task OPEN · opencode / deepseek-v4.1-flash-free · 0 turns · 0 files changed');
    expect(out).toContain('opencode runtime not initialized');
    expect(out).toContain(TASK_FAILURE_HANDLES_IT);
    expect(out).toContain(OPEN_TASK_SESSION);
    expect(out).toContain(SESSION_WAS_TOLD);
  });

  it('draws all other failure kinds consistently and omits Open task session when there is no run session', () => {
    const acc = html(<TaskFailureTurnCard card={failure({
      kind: 'ACCEPTANCE_FAILED', taskStatus: 'FAILED', command: 'go test ./...', exitCode: 42, expectedExitCode: 0,
      branch: 'f35136a075', detail: 'go: command not found',
    })} told="" />);
    expect(acc).toContain(ACCEPTANCE_CHECK_FAILED);
    expect(acc).toContain('Task FAILED · Exited 42, expected 0 · branch f35136a075');
    expect(acc).toContain('$ go test ./...');
    expect(acc).toContain('go: command not found');

    const unavail = html(<TaskFailureTurnCard card={failure({
      kind: 'ACCEPTANCE_UNAVAILABLE', command: 'npm test', expectedExitCode: 0, detail: 'Runner disconnected',
    })} told="" />);
    expect(unavail).toContain(ACCEPTANCE_CHECK_UNAVAILABLE);
    expect(unavail).toContain(TASK_FAILURE_UNAVAILABLE_STATE);

    const refused = html(<TaskFailureTurnCard card={failure({
      kind: 'DISPATCH_REFUSED', runSessionId: null, code: 'BASE_REF_NOT_FOUND',
      nextStep: 'Fix the source ref before retrying.', detail: 'refs/heads/missing does not exist',
    })} told="" />);
    expect(refused).toContain(TASK_COULD_NOT_START);
    expect(refused).toContain('Task OPEN · Refused before engine started (BASE_REF_NOT_FOUND)');
    expect(refused).toContain('Fix the source ref before retrying.');
    expect(refused).not.toContain(OPEN_TASK_SESSION);

    const marked = html(<TaskFailureTurnCard card={failure({
      kind: 'TASK_MARKED_FAILED', taskStatus: 'FAILED', detail: 'Staging credentials missing.',
    })} told="" />);
    expect(marked).toContain(TASK_MARKED_FAILED_LABEL);
    expect(marked).toContain('“Staging credentials missing.”');
  });

  it('recedes to neutral grey and drops Open task session once resolved, and validates payloads strictly', () => {
    expect(taskFailureState(failure({ state: 'RETRIED' }))).toEqual({ text: TASK_FAILURE_RETRIED, tone: 'ok' });
    expect(taskFailureState(failure({ state: 'DONE' }))).toEqual({ text: TASK_FAILURE_DONE, tone: 'ok' });
    expect(taskFailureState(failure({ state: 'CANCELLED' }))).toEqual({ text: TASK_FAILURE_CANCELLED });
    expect(taskFailureState(failure({ state: 'DELETED' }))).toEqual({ text: TASK_FAILURE_DELETED });
    expect(taskFailureState(failure({ state: 'FILED' }))).toEqual({ text: TASK_FAILURE_FILED });
    expect(taskFailureMeta(failure({ numTurns: 1, changedFiles: 1 }))).toContain('1 turn · 1 file changed');

    const resolved = html(<TaskFailureTurnCard card={failure({ state: 'RETRIED' })} told="" />);
    expect(resolved).toContain('crc-task-failure is-neutral');
    expect(resolved).not.toContain('is-returned');
    expect(resolved).not.toContain(OPEN_TASK_SESSION);

    const deleted = html(<TaskFailureTurnCard card={failure({ state: 'DELETED' })} told="" />);
    expect(deleted).not.toContain('/tasks/');

    expect(parseTaskFailure({ text: 'hi' })).toBeNull();
    expect(parseTaskFailure({ taskFailure: { ...failure(), kind: 'UNKNOWN' } })).toBeNull();
    expect(parseTaskFailure({ taskFailure: { ...failure(), state: 'MAYBE' } })).toBeNull();
    expect(parseTaskFailure({ taskFailure: { kind: 'RUN_FAILED', taskId: '' } })).toBeNull();
  });
});
