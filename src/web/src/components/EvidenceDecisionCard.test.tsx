// @vitest-environment jsdom
import { existsSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { act, type JSX } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { renderToStaticMarkup } from 'react-dom/server';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { pendingDecisionsQuery } from '../lib/queries';
import { CARD_ACTION_CLASS } from './CardAction';
import { ENTER_HINT } from './CardHotkey';
import { PROVENANCE_LABEL } from './CriteriaDecisionCard';
import {
  DecisionStrip,
  decisionRowKey,
  needsDecisionCount,
  type PendingDecisionQueue,
  type PendingDecisionRow,
} from './DecisionRail';
import {
  DECISION_ASK_HEADING,
  DECISION_CONFIRM_ACTION,
  DECISION_CRITERION_HEADING,
  DECISION_NO_CLAIM,
  DECISION_NO_CRITERION,
  DECISION_NO_GAPS,
  DECISION_SEND_BACK_ACTION,
  DECISION_SEND_BACK_HINT,
  EVIDENCE_DECISION_ALREADY_DECIDED,
  EVIDENCE_DECISION_RECORDED_HEADING,
  evidenceSubmittedLine,
  EVIDENCE_DECISION_STALE_HEADING,
  EVIDENCE_DECISION_SUPERSEDED,
  EVIDENCE_DECISION_UNREAD_HEADING,
  EvidenceDecisionCard,
  SessionEvidenceDecisionCard,
  decisionClaimFold,
  decisionGapsMore,
  decisionReceiptTime,
  evidenceDecidingSession,
  evidenceDecisionCardRows,
  evidenceDecisionRecordedLine,
  evidenceDecisionRefusal,
  evidenceDecisionRequest,
  evidenceDecisionStanding,
  sendEvidenceDecision,
  sentToCoordinatorLine,
  type EvidenceDecisionResult,
  type EvidenceDecisionStanding,
} from './EvidenceDecisionCard';
import { OWNER_SEND_BACK_ACTION } from './OwnerConfirmationCard';
import { hoverTooltip } from '../test/tooltipHover';

/**
 * The evidence-decision card as a system card: what it draws from the pending read, what one press
 * sends to the decision door, and — the half most of this file is about — what it refuses to offer
 * once the version it was drawn for has moved on.
 *
 * Every standing is fed as a DERIVED READ plus an address, never as a hand-built standing, because
 * "the card notices" is a claim about what it concludes from that read. Assertions are predicates
 * over the rendered output — this control is disabled, that code is named, this claim is absent —
 * and every `disabled` assertion has a lit twin in the same fixture, so a card that rendered every
 * button dead could not pass.
 *
 * Static renders carry most of it, as in `CriteriaDecisionCard.test.tsx`. The file runs under jsdom
 * for the things a static render cannot do: open a fold, and press a button all the way through to
 * the (mocked) `api()` call and the re-read it. The second answer is asserted as the handoff it is
 * — the view is called with the row, and no textarea exists anywhere on the card, because the place
 * a reason is typed is the composer this press arms. `renderToStaticMarkup` writes `&` as `&amp;`,
 * so every text assertion goes through `escaped()` — the fixture's claim carries an ampersand and
 * its title angle brackets to keep that honest.
 */

vi.mock('../api', () => ({ api: vi.fn() }));
const { api } = await import('../api');
const apiMock = vi.mocked(api);

const SESSION_ID = '34MOJw69NzKSq2X0exxf9';
const PROJECT_ID = '34MPiBgZ80YpSKt0lmTQA';
const OTHER_PROJECT_ID = '34LWcmLItBx6ytdO26XXF';
const TASK_ID = '34MQU2Y12ag8HVafcL8qL';

/** Four, because the card shows three and counts the rest. */
const GAPS = [
  '没有在真浏览器里点过按钮，只跑了静态渲染与 jsdom。',
  '服务端停投递是兄弟任务的活，本分支上 coordinator 仍会发起 AskUserQuestion。',
  '没有跑 full-api，web 只跑了点名的测试文件。',
  '合并归 coordinator，改动停在任务分支。',
];

const CLAIM = '证据卡从待决读渲染 & 按钮直连决定门，点击到落库不再经过 LLM。';

function row(over: Partial<PendingDecisionRow> = {}): PendingDecisionRow {
  return {
    taskId: TASK_ID,
    title: 'Web：证据裁决卡改为系统卡 <从待决读渲染>',
    projectId: PROJECT_ID,
    criterion: { key: '7L4At4DOupG7FwgxfXykzS', text: 'Web 会话里的证据裁决卡由待决读直接渲染' },
    evidenceRevision: '2',
    ageSeconds: 10 * 60,
    claim: CLAIM,
    gaps: GAPS,
    citations: [
      {
        kind: 'TOOL_CALL',
        ref: 'toolu_held',
        resolved: true,
        reason: null,
        label: 'Bash · npx vitest run',
      },
    ],
    decidability: { decidable: true, refusal: null, requiredAction: null },
    independence: { independent: true, disqualification: null, requiredAction: null },
    ...over,
  };
}

function queue(rows: PendingDecisionRow[]): PendingDecisionQueue {
  return {
    decidingSessionId: SESSION_ID,
    count: rows.length,
    oldestAgeSeconds: rows[0]?.ageSeconds ?? null,
    pending: rows,
    waitingOnYou: [],
  };
}

/** The door's receipt, in the shape `TaskEvidenceDecisionDto` reads back. */
function receipt(over: Partial<EvidenceDecisionResult> = {}): EvidenceDecisionResult {
  return {
    taskId: TASK_ID,
    evidenceRevision: '2',
    decision: 'CONFIRM',
    note: null,
    decidedAt: '2026-09-10T14:30:00.000Z',
    ...over,
  };
}

/** A string as it appears in the markup rather than as it is written in source. */
function escaped(text: string): string {
  return text
    .replace(/&/gu, '&amp;')
    .replace(/</gu, '&lt;')
    .replace(/>/gu, '&gt;')
    .replace(/"/gu, '&quot;')
    .replace(/'/gu, '&#x27;');
}

function card(
  standing: EvidenceDecisionStanding,
  over: { error?: Error | null; recorded?: EvidenceDecisionResult | null } = {},
): string {
  return renderToStaticMarkup(
    <EvidenceDecisionCard
      standing={standing}
      onConfirm={() => {}}
      onChatAbout={() => {}}
      {...over}
    />,
  );
}

/** Every rendered button, as its opening tag and its text. Labels are matched exactly: the
 *  card's actions are two whole sentences, and nothing here may match loosely. */
function buttons(html: string): Array<{ tag: string; text: string }> {
  return [...html.matchAll(/(<button\b[^>]*>)([\s\S]*?)<\/button>/gu)].map((match) => ({
    tag: match[1],
    text: match[2].replace(/<[^>]*>/gu, ''),
  }));
}

function isDisabled(html: string, label: string): boolean {
  const found = buttons(html).filter((button) => button.text === escaped(label));
  expect(found.length, `controls labelled ${label}`).toBe(1);
  return /\sdisabled(?:=|\s|>)/u.test(found[0].tag);
}

/** The cards' root addresses, in render order. */
function roots(html: string): string[] {
  return [...html.matchAll(/data-decision-row="([^"]*)"/gu)].map((match) => match[1]);
}

const clients: QueryClient[] = [];

function newClient(): QueryClient {
  const qc = new QueryClient({
    defaultOptions: {
      queries: { retry: false, refetchOnMount: false, retryOnMount: false, refetchOnWindowFocus: false },
    },
  });
  clients.push(qc);
  return qc;
}

/** The wired cards over a read that has already come back. The send-back arms the composer one
 *  level up, so it is a callback the view supplies and this asserts nothing about. */
function sessionCards(
  rows: PendingDecisionRow[],
  projectId: string | null = PROJECT_ID,
  onSendBack: (row: PendingDecisionRow) => void = () => {},
): string {
  const qc = newClient();
  qc.setQueryData(pendingDecisionsQuery(SESSION_ID).queryKey, queue(rows));
  return renderToStaticMarkup(
    <QueryClientProvider client={qc}>
      <SessionEvidenceDecisionCard
        sessionId={SESSION_ID}
        projectId={projectId}
        onSendBack={onSendBack}
      />
    </QueryClientProvider>,
  );
}

let root: Root | null = null;
let container: HTMLDivElement | null = null;

afterEach(async () => {
  const mounted = root;
  root = null;
  if (mounted) await act(async () => mounted.unmount());
  container?.remove();
  container = null;
  for (const qc of clients.splice(0)) qc.clear();
  apiMock.mockReset();
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = false;
});

async function mount(ui: JSX.Element): Promise<HTMLElement> {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  const node = document.createElement('div');
  document.body.appendChild(node);
  const nextRoot = createRoot(node);
  container = node;
  root = nextRoot;
  await act(async () => nextRoot.render(ui));
  return node;
}

/** React Query hands settled results over on a macrotask, and `act` alone only drains microtasks. */
async function settle(): Promise<void> {
  for (let turn = 0; turn < 10; turn += 1) {
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 0));
    });
  }
}

/** The words ON a button. The key hint the card draws inside it (`CardHotkey.ts`) is a span of its
 *  own and is not part of the action's label — a label is what the button does, not what presses it. */
function labelOf(button: HTMLButtonElement): string {
  const hint = button.querySelector<HTMLElement>('.approval-kbd');
  const text = button.textContent ?? '';
  return (hint?.textContent ? text.replace(hint.textContent, '') : text).trim();
}

/** What a control draws INSIDE itself to say which key presses it, or nothing. */
const hintOn = (button: HTMLElement): string | null =>
  button.querySelector('.approval-kbd')?.textContent ?? null;

/** One keypress, as the browser delivers it: on the window, with whatever focus is standing. */
async function key(init: KeyboardEventInit = {}): Promise<void> {
  await act(async () => {
    window.dispatchEvent(
      new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true, ...init }),
    );
  });
  await settle();
}

function action(scope: HTMLElement, label: string): HTMLButtonElement | undefined {
  return [...scope.querySelectorAll<HTMLButtonElement>('button')].find(
    (button) => labelOf(button).replace(/[▾▴]/gu, '') === label,
  );
}

function press(scope: HTMLElement, label: string): HTMLButtonElement {
  const button = action(scope, label);
  if (!button) throw new Error(`no control on the card labelled: ${label}`);
  return button;
}

async function click(button: HTMLButtonElement): Promise<void> {
  await act(async () => {
    button.dispatchEvent(new MouseEvent('click', { bubbles: true }));
  });
}

describe('the card is drawn from the row the pending read published', () => {
  it('ends the meta line on when the revision was submitted', () => {
    const submittedAt = '2026-11-25T09:31:00.000Z';
    const live = row({ submittedAt });
    const html = card(evidenceDecisionStanding(queue([live]), PROJECT_ID, live));

    expect(html).toContain(escaped(`${live.criterion!.key} · ${decisionReceiptTime(submittedAt)}`));
  });

  it('shows the row’s title, claim, version, criterion and gaps, and counts the gaps it folded', () => {
    const live = row();
    const html = card(evidenceDecisionStanding(queue([live]), PROJECT_ID, live));

    expect(html).toContain(DECISION_ASK_HEADING);
    expect(html).toContain(escaped(live.title));
    expect(html).toContain(escaped(live.claim));
    expect(html).toContain(escaped(`${live.taskId} · rev ${live.evidenceRevision} · `));
    expect(html).toContain(live.criterion!.key);
    // No submitted time on the row, no time on the line.
    expect(html).not.toContain(escaped(`${live.criterion!.key} · `));
    for (const gap of GAPS.slice(0, 3)) expect(html).toContain(escaped(gap));
    // The fourth is folded and COUNTED, not dropped.
    expect(html).not.toContain(escaped(GAPS[3]));
    expect(html).toContain(decisionGapsMore(1));
  });

  it('says when the version was submitted beside its mark, and nothing from a row without the time', () => {
    const at = new Date();
    at.setHours(19, 59, 0, 0);
    const timed = row({ submittedAt: at.toISOString() });
    const html = card(evidenceDecisionStanding(queue([timed]), PROJECT_ID, timed));
    expect(html).toContain(`<span class="evidence-decision-submitted">${escaped(evidenceSubmittedLine(timed.submittedAt!))}</span>`);
    expect(evidenceSubmittedLine(at.toISOString(), at)).toBe(`submitted ${at.toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' })}`);

    const untimed = row();
    expect(card(evidenceDecisionStanding(queue([untimed]), PROJECT_ID, untimed))).not.toContain('evidence-decision-submitted');
  });

  it('carries the criterion’s own text, not only its key, and leads the card with it', () => {
    // The judgment is whether this evidence settles THAT sentence. The key identifies it; only the
    // text lets somebody answer, and it used to be two disclosures down inside a machine check.
    const live = row();
    const html = card(evidenceDecisionStanding(queue([live]), PROJECT_ID, live));

    expect(html).toContain(DECISION_CRITERION_HEADING);
    expect(html).toContain(escaped(live.criterion!.text));
    // The order a person decides in: the standard, then what the submitter admits is missing, and
    // the account they wrote about it last.
    const standard = html.indexOf(escaped(live.criterion!.text));
    expect(standard).toBeLessThan(html.indexOf(escaped(GAPS[0])));
    expect(html.indexOf(escaped(GAPS[0]))).toBeLessThan(html.indexOf(escaped(live.claim)));
  });

  it('says what a different row says, and nothing of the first', () => {
    // The negative control for the case above: were any of those strings constants that merely
    // matched the fixture, they would still be here.
    const first = row();
    const other = row({
      taskId: '34LVWtmeCNjbcCbCF2wDd',
      title: '另一条任务',
      evidenceRevision: '7',
      claim: '另一条主张',
      gaps: [],
      criterion: null,
    });
    const html = card(evidenceDecisionStanding(queue([other]), PROJECT_ID, other));

    expect(html).toContain('另一条任务');
    expect(html).toContain('另一条主张');
    expect(html).toContain(escaped(`${other.taskId} · rev 7 · `));
    expect(html).toContain(DECISION_NO_CRITERION);
    expect(html).toContain(DECISION_NO_GAPS);
    expect(html).not.toContain(escaped(first.title));
    expect(html).not.toContain(escaped(first.claim));
    expect(html).not.toContain(first.criterion!.key);
    expect(html).not.toContain(escaped(GAPS[0]));
  });

  it('folds a long claim to a line naming its length, and gives all of it back on request', async () => {
    const tail = '这句话在折叠时看不到';
    const claim = `${CLAIM}${'补充说明。'.repeat(40)}${tail}`;
    const long = row({ claim });
    const rendered = await mount(
      <EvidenceDecisionCard
        standing={evidenceDecisionStanding(queue([long]), PROJECT_ID, long)}
        onConfirm={() => {}}
        onChatAbout={() => {}}
      />,
    );

    // Folded, none of it is on screen — not even its first line. What stands in its place says how
    // much there is to read, so a thousand-word account cannot push the actions off a phone.
    expect(rendered.querySelector('.decision-ask-claim')).toBeNull();
    expect(rendered.textContent).toContain(decisionClaimFold(claim.length));
    await click(press(rendered, decisionClaimFold(claim.length)));
    expect(rendered.querySelector('.decision-ask-claim')?.textContent).toContain(tail);
    // And what it opens onto is the whole thing once, not the fold's preview plus the rest.
    expect(rendered.querySelector('.decision-ask-claim')?.textContent).toBe(claim);
  });

  it('says so when a revision carries no claim at all, rather than rendering a blank', () => {
    const empty = row({ claim: '' });
    expect(card(evidenceDecisionStanding(queue([empty]), PROJECT_ID, empty))).toContain(DECISION_NO_CLAIM);
  });

  it('counts the machine checks off the row’s own fields, and opens onto the three it counted', async () => {
    // One citation of two resolved, so one of the three checks did not hold.
    const live = row({
      citations: [
        { kind: 'TOOL_CALL', ref: 'toolu_held', resolved: true, reason: null, label: 'Bash · npx vitest run' },
        {
          kind: 'TOOL_CALL',
          ref: 'toolu_missing',
          resolved: false,
          reason: 'no tool call with that id under this task',
          label: null,
        },
      ],
    });
    const rendered = await mount(
      <EvidenceDecisionCard
        standing={evidenceDecisionStanding(queue([live]), PROJECT_ID, live)}
        onConfirm={() => {}}
        onChatAbout={() => {}}
      />,
    );

    await click(press(rendered, '2 checked for you · 1 did not hold'));
    const checks = [...rendered.querySelectorAll('.decision-ask-check-list > li')];
    expect(checks).toHaveLength(3);
    expect(checks[0].textContent).toContain(live.criterion!.text);
    expect(checks[1].textContent).toContain('1/2 citations resolved');
    expect(checks[1].textContent).toContain('no tool call with that id under this task');
    expect(checks[2].textContent).toContain('the decider is independent of this submission');
  });
});

describe('what one press sends to the door', () => {
  it('sends CONFIRM to the task’s own decision door, naming the deciding session and the version read', () => {
    const request = evidenceDecisionRequest(row(), SESSION_ID, 'CONFIRM');

    expect(request.path).toBe(`/tasks/${TASK_ID}/evidence/decision`);
    // Strict, because a `note: undefined` riding along passes `toEqual` and is still a key.
    expect(request.body).toStrictEqual({
      decidingSessionId: SESSION_ID,
      evidenceRevision: '2',
      decision: 'CONFIRM',
    });
  });

  it('puts the task id into the path encoded, not raw', () => {
    expect(evidenceDecisionRequest(row({ taskId: 'a/b?c' }), SESSION_ID, 'CONFIRM').path)
      .toBe('/tasks/a%2Fb%3Fc/evidence/decision');
  });

  it('sends SEND_BACK with its reason, trimmed', () => {
    const request = evidenceDecisionRequest(
      row(),
      SESSION_ID,
      'SEND_BACK',
      '  把 pg spec 跑一遍，贴出改前先红的输出  ',
    );

    expect(request.path).toBe(`/tasks/${TASK_ID}/evidence/decision`);
    expect(request.body).toStrictEqual({
      decidingSessionId: SESSION_ID,
      evidenceRevision: '2',
      decision: 'SEND_BACK',
      note: '把 pg spec 跑一遍，贴出改前先红的输出',
    });
  });

  it('goes out through the browser’s own authenticated call as a POST of exactly that request', async () => {
    apiMock.mockResolvedValueOnce(receipt({ decision: 'SEND_BACK', note: '补一条阴性对照' }) as never);
    await sendEvidenceDecision(row(), SESSION_ID, 'SEND_BACK', '补一条阴性对照');

    expect(apiMock.mock.calls).toEqual([
      [
        `/tasks/${TASK_ID}/evidence/decision`,
        {
          method: 'POST',
          body: {
            decidingSessionId: SESSION_ID,
            evidenceRevision: '2',
            decision: 'SEND_BACK',
            note: '补一条阴性对照',
          },
        },
      ],
    ]);
  });
});

describe('the second answer is a composer handoff', () => {
  it('is the same word the other cards use, printed under the buttons with what pressing it does not do', () => {
    const live = row();
    const html = card(evidenceDecisionStanding(queue([live]), PROJECT_ID, live));

    // One control, one name: the confirmation card, the question card, the settlement card and the
    // create/restructure cards all say this, and a card that declared its own word would be the
    // sixth name for one thing. `DECISION_SEND_BACK_ACTION` is what the RECORD says about an answer
    // already given, not what the button says.
    expect(buttons(html).map((button) => button.text)).toContain(OWNER_SEND_BACK_ACTION);
    expect(OWNER_SEND_BACK_ACTION).not.toBe(DECISION_SEND_BACK_ACTION);
    // The promise, on the card rather than in a tooltip: a touch screen never shows a hover.
    expect(html).toContain(escaped(DECISION_SEND_BACK_HINT));
    expect(html).toContain('The task stays open.');
  });

  it('grows no box — the card holds no textarea, and the reason is typed at the composer', async () => {
    const onChatAbout = vi.fn();
    const onConfirm = vi.fn();
    const live = row();
    const rendered = await mount(
      <EvidenceDecisionCard
        standing={evidenceDecisionStanding(queue([live]), PROJECT_ID, live)}
        onConfirm={onConfirm}
        onChatAbout={onChatAbout}
      />,
    );

    expect(rendered.querySelector('textarea')).toBeNull();
    await click(press(rendered, OWNER_SEND_BACK_ACTION));
    // Arming the composer is the whole of the press: the card presses no door and stays put, and
    // its own confirm is still the other way out.
    expect(onChatAbout).toHaveBeenCalledTimes(1);
    expect(onConfirm).not.toHaveBeenCalled();
    expect(action(rendered, DECISION_CONFIRM_ACTION)).not.toBeUndefined();
    expect(press(rendered, DECISION_CONFIRM_ACTION).disabled).toBe(false);
  });

  it('offers it exactly where the card can be answered, dead in every standing where nothing can', () => {
    const live = row();
    expect(isDisabled(card(evidenceDecisionStanding(queue([live]), PROJECT_ID, live)),
      OWNER_SEND_BACK_ACTION)).toBe(false);
    for (const dead of [
      evidenceDecisionStanding(queue([]), PROJECT_ID, live),
      evidenceDecisionStanding(queue([row({ evidenceRevision: '3' })]), PROJECT_ID, live),
      evidenceDecisionStanding(null, PROJECT_ID, live),
    ]) {
      expect(isDisabled(card(dead), OWNER_SEND_BACK_ACTION), dead.state).toBe(true);
    }
  });
});

describe('where a card stands, and what it lets a reader press', () => {
  const live = row();

  it('DECIDABLE: both verdicts can be pressed, and there is nothing to explain', () => {
    const standing = evidenceDecisionStanding(queue([live]), PROJECT_ID, live);
    expect(standing.state).toBe('DECIDABLE');

    const html = card(standing);
    expect(isDisabled(html, DECISION_CONFIRM_ACTION)).toBe(false);
    expect(isDisabled(html, OWNER_SEND_BACK_ACTION)).toBe(false);
    expect(html).toContain(DECISION_ASK_HEADING);
    expect(html).not.toContain('evidence-decision-stale');
  });

  it('ALREADY_DECIDED: the version has left the read, so nothing can be pressed and the refusal is named', () => {
    const standing = evidenceDecisionStanding(queue([]), PROJECT_ID, live);
    expect(standing.state).toBe('ALREADY_DECIDED');

    const html = card(standing);
    expect(isDisabled(html, DECISION_CONFIRM_ACTION)).toBe(true);
    expect(isDisabled(html, OWNER_SEND_BACK_ACTION)).toBe(true);
    expect(html).toContain(EVIDENCE_DECISION_STALE_HEADING);
    expect(html).toContain('Already answered');
    expect(html).toContain(EVIDENCE_DECISION_ALREADY_DECIDED);
    // The address, and no frozen copy of what the version said.
    expect(html).toContain(escaped(`${live.taskId} · rev ${live.evidenceRevision}`));
    expect(html).not.toContain(escaped(live.claim));
  });

  it('SUPERSEDED: a later revision of the same task is in the read, and this version can no longer be answered', () => {
    const later = row({ evidenceRevision: '3', claim: '第三版的主张' });
    const standing = evidenceDecisionStanding(queue([later]), PROJECT_ID, live);
    expect(standing.state).toBe('SUPERSEDED');

    const html = card(standing);
    expect(isDisabled(html, DECISION_CONFIRM_ACTION)).toBe(true);
    expect(isDisabled(html, OWNER_SEND_BACK_ACTION)).toBe(true);
    expect(html).toContain(EVIDENCE_DECISION_STALE_HEADING);
    expect(html).toContain('Superseded');
    expect(html).toContain('version 3');
    expect(html).toContain(EVIDENCE_DECISION_SUPERSEDED);
    // Neither version's content: this one is not published any more, and the later one has its
    // own card.
    expect(html).not.toContain(escaped(live.claim));
    expect(html).not.toContain('第三版的主张');
  });

  it('compares revisions as numbers written in digits, so rev 10 displaces rev 9 and rev 1 displaces nothing', () => {
    expect(
      evidenceDecisionStanding(queue([row({ evidenceRevision: '10' })]), PROJECT_ID,
        row({ evidenceRevision: '9' })).state,
    ).toBe('SUPERSEDED');
    expect(
      evidenceDecisionStanding(queue([row({ evidenceRevision: '1' })]), PROJECT_ID,
        row({ evidenceRevision: '2' })).state,
    ).toBe('ALREADY_DECIDED');
  });

  it('UNREAD: the read has not come back, so nothing is offered and nothing is claimed about the evidence', () => {
    const standing = evidenceDecisionStanding(null, PROJECT_ID, live);
    expect(standing.state).toBe('UNREAD');

    const html = card(standing);
    expect(isDisabled(html, DECISION_CONFIRM_ACTION)).toBe(true);
    expect(isDisabled(html, OWNER_SEND_BACK_ACTION)).toBe(true);
    expect(html).toContain(EVIDENCE_DECISION_UNREAD_HEADING);
    expect(html).toContain('The pending read did not come back just now');
    // A failed read is not an answer: the card must not tell the reader somebody decided.
    expect(html).not.toContain(EVIDENCE_DECISION_STALE_HEADING);
    expect(html).not.toContain(EVIDENCE_DECISION_ALREADY_DECIDED);
    expect(html).not.toContain(escaped(live.claim));
  });

  it('once answered from this card, says what was recorded instead of offering the verdicts again', () => {
    const recorded = receipt({ decision: 'SEND_BACK', note: '补一条阴性对照' });
    const html = card(evidenceDecisionStanding(queue([]), PROJECT_ID, live), { recorded });

    expect(html).toContain(EVIDENCE_DECISION_RECORDED_HEADING);
    expect(html).toContain(escaped(evidenceDecisionRecordedLine(recorded)));
    expect(buttons(html).filter((button) => button.tag.includes(CARD_ACTION_CLASS))).toHaveLength(0);
    // Its own answer is not "answered at another end".
    expect(html).not.toContain(EVIDENCE_DECISION_ALREADY_DECIDED);
  });
});

describe('a press the door refused', () => {
  const live = row();
  const standing = evidenceDecisionStanding(queue([live]), PROJECT_ID, live);
  const refused = (code: string | undefined, message: string): Error =>
    Object.assign(new Error(message), { code });

  it('explains ALREADY_DECIDED and EVIDENCE_SUPERSEDED as a card gone stale, with the door’s own words', () => {
    for (const code of [EVIDENCE_DECISION_ALREADY_DECIDED, EVIDENCE_DECISION_SUPERSEDED]) {
      const message = `revision 2 of this task's evidence was refused: ${code} & nothing was written`;
      const html = card(standing, { error: refused(code, message) });

      expect(evidenceDecisionRefusal(refused(code, message)).stale, code).toBe(true);
      expect(html, code).toContain('out of date');
      expect(html, code).toContain(escaped(evidenceDecisionRefusal(refused(code, message)).title));
      expect(html, code).toContain(escaped(message));
    }
  });

  it('says only that it was not recorded for any other refusal', () => {
    const html = card(standing, { error: refused(undefined, 'decidingSessionId is invalid') });

    expect(html).toContain('Not recorded');
    expect(html).toContain('decidingSessionId is invalid');
    expect(html).not.toContain('out of date');
  });

  it('says a missing follow-up task in the reader’s words, not the door’s, which are for an agent', () => {
    const html = card(standing, {
      error: refused('EVIDENCE_JUDGMENT_GAP_WITHOUT_FOLLOW_UP', 'SEND_BACK asking the run to name it in gapClauses'),
    });

    expect(html).toContain('Not recorded');
    expect(html).toContain('names no follow-up task that still exists here');
    expect(html).not.toContain('SEND_BACK');
    expect(html).not.toContain('gapClauses');
  });
});

describe('which rows get a card in this conversation', () => {
  const mine = row();
  const elsewhere = row({
    taskId: '34LVWtmeCNjbcCbCF2wDd',
    projectId: OTHER_PROJECT_ID,
    claim: '别的项目的主张',
  });
  const unfiled = row({ taskId: '34LMiluvx0jK63cj8arWl', projectId: null, claim: '不在任何项目里的主张' });
  const notIndependent = row({
    taskId: '34KzKd0m1xU0FJ1xWkMFz',
    claim: '本会话自己做的活',
    independence: {
      independent: false,
      disqualification: 'EVIDENCE_JUDGMENT_REQUIRES_INDEPENDENT_SESSION',
      requiredAction: 'DECIDE_FROM_A_SESSION_THAT_DID_NOT_DO_THIS_WORK',
    },
  });

  it('draws one card per row of this project the session may answer, rooted on that row’s address', () => {
    const html = sessionCards([mine, elsewhere, unfiled, notIndependent]);

    expect(roots(html)).toEqual([decisionRowKey(mine)]);
    // On the card's ROOT, which is what the rail's pointer scrolls into view.
    expect(html.startsWith(
      `<div class="approval-card decision-ask evidence-decision" data-decision-row="${decisionRowKey(mine)}">`,
    )).toBe(true);
    expect(html).toContain(escaped(mine.claim));
    for (const other of [elsewhere, unfiled, notIndependent]) {
      expect(html).not.toContain(escaped(other.claim));
    }
  });

  it('draws nothing for a row of another project, of no project, or one this session may not answer — each on its own', () => {
    expect(sessionCards([elsewhere])).toBe('');
    expect(sessionCards([unfiled])).toBe('');
    expect(sessionCards([notIndependent])).toBe('');
    expect(sessionCards([
      row({ decidability: { decidable: false, refusal: 'EVIDENCE_JUDGMENT_CRITERION_MOVED', requiredAction: null } }),
    ])).toBe('');
    // The same task filed under this project does get its card, so the empty renders above are the
    // filter and not a render that draws nothing at all.
    expect(roots(sessionCards([row({ taskId: elsewhere.taskId })]))).toEqual([`${elsewhere.taskId}@2`]);
  });

  it('draws nothing in a session that coordinates no project', () => {
    expect(sessionCards([mine], null)).toBe('');
    expect(roots(sessionCards([mine], PROJECT_ID))).toEqual([decisionRowKey(mine)]);
  });
});

describe('a task a session dispatched outside any project: its card is where the read says', () => {
  // The B line (apiserver tasks/evidence-review.ts): the read names the one conversation the owner's
  // card for such a row is drawn in (`ownerCard`), and the session its decision is recorded as —
  // the dispatching session, which did none of the work, even when the card has moved to the run.
  const DISPATCHER_ID = '34N1DispatchingSessAa';
  const dispatched = row({
    taskId: '34N2TaskOutsideProjectX',
    projectId: null,
    claim: '项目外由派活会话审的活',
    ownerCard: { sessionId: SESSION_ID, decidingSessionId: SESSION_ID },
  });
  const inTheRun = row({
    ...dispatched,
    ownerCard: { sessionId: SESSION_ID, decidingSessionId: DISPATCHER_ID },
  });

  it('draws its card in the conversation its ownerCard names, whether or not that one coordinates a project', () => {
    expect(roots(sessionCards([dispatched], null))).toEqual([decisionRowKey(dispatched)]);
    expect(roots(sessionCards([dispatched], PROJECT_ID))).toEqual([decisionRowKey(dispatched)]);
    expect(roots(sessionCards([inTheRun], null))).toEqual([decisionRowKey(inTheRun)]);
  });

  it('draws none in any other conversation, nor for one this session may not answer', () => {
    expect(sessionCards([row({ ...dispatched, ownerCard: { sessionId: DISPATCHER_ID, decidingSessionId: DISPATCHER_ID } })], null))
      .toBe('');
    expect(sessionCards([row({
      ...dispatched,
      independence: {
        independent: false,
        disqualification: 'EVIDENCE_JUDGMENT_REQUIRES_INDEPENDENT_SESSION',
        requiredAction: 'DECIDE_FROM_A_SESSION_THAT_DID_NOT_DO_THIS_WORK',
      },
    })], null)).toBe('');
    // A row in no project with no ownerCard is the population nobody dispatched: no card anywhere.
    expect(sessionCards([row({ ...dispatched, ownerCard: null })], null)).toBe('');
  });

  it('re-derives its standing through the same filter', () => {
    const read = queue([dispatched]);
    expect(evidenceDecisionStanding(read, null, dispatched, SESSION_ID).state).toBe('DECIDABLE');
    expect(evidenceDecisionStanding(read, null, dispatched, DISPATCHER_ID).state).toBe('ALREADY_DECIDED');
  });

  it('a press decides as the session the card names, which is not the run it is drawn in', async () => {
    expect(evidenceDecidingSession(inTheRun, SESSION_ID)).toBe(DISPATCHER_ID);
    expect(evidenceDecidingSession(dispatched, SESSION_ID)).toBe(SESSION_ID);
    expect(evidenceDecidingSession(row(), SESSION_ID)).toBe(SESSION_ID);

    const qc = newClient();
    qc.setQueryData(pendingDecisionsQuery(SESSION_ID).queryKey, queue([inTheRun]));
    apiMock.mockImplementation((async (_path: string, options?: { method?: string }) =>
      options?.method === 'POST' ? receipt({ taskId: inTheRun.taskId }) : queue([])) as never);
    const rendered = await mount(
      <QueryClientProvider client={qc}>
        <SessionEvidenceDecisionCard sessionId={SESSION_ID} projectId={null} onSendBack={() => {}} />
      </QueryClientProvider>,
    );
    await click(press(rendered, DECISION_CONFIRM_ACTION));
    await settle();
    const posts = apiMock.mock.calls.filter(
      ([, options]) => (options as { method?: string } | undefined)?.method === 'POST',
    );
    expect(posts).toEqual([
      [
        `/tasks/${inTheRun.taskId}/evidence/decision`,
        {
          method: 'POST',
          body: { decidingSessionId: DISPATCHER_ID, evidenceRevision: '2', decision: 'CONFIRM' },
        },
      ],
    ]);
    // And the read it re-derives from is still this conversation's.
    expect(
      apiMock.mock.calls.filter(([path]) =>
        String(path) === `/tasks/evidence-decisions/pending?decidingSessionId=${SESSION_ID}`),
    ).toHaveLength(1);
  });
});

describe('a press, end to end inside the browser', () => {
  it('posts straight to the door, re-reads the queue, and leaves the card saying what it recorded', async () => {
    const live = row();
    const qc = newClient();
    qc.setQueryData(pendingDecisionsQuery(SESSION_ID).queryKey, queue([live]));
    // The door records it; the re-read that follows no longer lists it.
    apiMock.mockImplementation((async (_path: string, options?: { method?: string }) =>
      options?.method === 'POST' ? receipt() : queue([])) as never);

    const rendered = await mount(
      <QueryClientProvider client={qc}>
        <SessionEvidenceDecisionCard
          sessionId={SESSION_ID}
          projectId={PROJECT_ID}
          onSendBack={() => {}}
        />
      </QueryClientProvider>,
    );
    expect(apiMock).not.toHaveBeenCalled();
    await click(press(rendered, DECISION_CONFIRM_ACTION));
    await settle();

    const posts = apiMock.mock.calls.filter(
      ([, options]) => (options as { method?: string } | undefined)?.method === 'POST',
    );
    expect(posts).toEqual([
      [
        `/tasks/${TASK_ID}/evidence/decision`,
        {
          method: 'POST',
          body: { decidingSessionId: SESSION_ID, evidenceRevision: '2', decision: 'CONFIRM' },
        },
      ],
    ]);
    expect(
      apiMock.mock.calls.filter(([path]) => String(path).startsWith('/tasks/evidence-decisions/pending')),
    ).toHaveLength(1);

    expect(rendered.textContent).toContain(EVIDENCE_DECISION_RECORDED_HEADING);
    expect(rendered.textContent).toContain(evidenceDecisionRecordedLine(receipt()));
    expect(rendered.querySelectorAll(`button.${CARD_ACTION_CLASS}`)).toHaveLength(0);
    expect(rendered.querySelectorAll('[data-decision-row]')).toHaveLength(1);
  });

  it('hands the send-back to the view with the row it is about, and asks the door for nothing itself', async () => {
    const live = row();
    const onSendBack = vi.fn();
    const qc = newClient();
    qc.setQueryData(pendingDecisionsQuery(SESSION_ID).queryKey, queue([live]));

    const rendered = await mount(
      <QueryClientProvider client={qc}>
        <SessionEvidenceDecisionCard
          sessionId={SESSION_ID}
          projectId={PROJECT_ID}
          onSendBack={onSendBack}
        />
      </QueryClientProvider>,
    );
    await click(press(rendered, OWNER_SEND_BACK_ACTION));
    await settle();

    // The row, whole: the composer needs its address, and the bar it draws needs the title.
    expect(onSendBack.mock.calls).toEqual([[live]]);
    // Arming is not answering: nothing has gone to the door, and the card is still there to press.
    expect(apiMock).not.toHaveBeenCalled();
    expect(rendered.querySelectorAll('[data-decision-row]')).toHaveLength(1);
    expect(press(rendered, DECISION_CONFIRM_ACTION).disabled).toBe(false);
  });

  it('confirms on Enter and leaves Chat about this without a shortcut', async () => {
    const live = row();
    const onSendBack = vi.fn();
    const qc = newClient();
    qc.setQueryData(pendingDecisionsQuery(SESSION_ID).queryKey, queue([live]));
    apiMock.mockImplementation((async (_path: string, options?: { method?: string }) =>
      options?.method === 'POST' ? receipt() : queue([])) as never);

    const rendered = await mount(
      <QueryClientProvider client={qc}>
        <SessionEvidenceDecisionCard
          sessionId={SESSION_ID}
          projectId={PROJECT_ID}
          onSendBack={onSendBack}
        />
      </QueryClientProvider>,
    );

    // One card asking, so it holds the keys — and each control says which key presses it, on the
    // control itself: a shortcut nobody can see is a shortcut nobody has.
    expect(hintOn(press(rendered, DECISION_CONFIRM_ACTION))).toBe(ENTER_HINT);
    expect(hintOn(press(rendered, OWNER_SEND_BACK_ACTION))).toBeNull();

    await key({ metaKey: true });
    await key({ ctrlKey: true });
    expect(onSendBack).not.toHaveBeenCalled();
    expect(apiMock, 'the chord reached the door').not.toHaveBeenCalled();
    expect(press(rendered, DECISION_CONFIRM_ACTION).disabled).toBe(false);

    // And the bare key is the press itself: the same request the button sends, about the version
    // the card was drawn for.
    await key();
    const posts = apiMock.mock.calls.filter(
      ([, options]) => (options as { method?: string } | undefined)?.method === 'POST',
    );
    expect(posts).toEqual([
      [
        `/tasks/${TASK_ID}/evidence/decision`,
        {
          method: 'POST',
          body: { decidingSessionId: SESSION_ID, evidenceRevision: '2', decision: 'CONFIRM' },
        },
      ],
    ]);
  });

  it('does not offer a confirm the door would refuse for an unproven clause, and sends a knowing acceptance as one', async () => {
    const live = row({ gapClauses: [{ gap: 0, criterionClause: 'no secret appears in the output' }] });
    const qc = newClient();
    qc.setQueryData(pendingDecisionsQuery(SESSION_ID).queryKey, queue([live]));
    apiMock.mockImplementation((async (_path: string, options?: { method?: string }) =>
      options?.method === 'POST' ? receipt() : queue([])) as never);
    const rendered = await mount(
      <QueryClientProvider client={qc}>
        <SessionEvidenceDecisionCard sessionId={SESSION_ID} projectId={PROJECT_ID} onSendBack={() => {}} />
      </QueryClientProvider>,
    );

    expect(press(rendered, DECISION_CONFIRM_ACTION).disabled).toBe(true);
    expect(rendered.textContent).toContain('it does not prove “no secret appears in the output”');
    expect(press(rendered, OWNER_SEND_BACK_ACTION).disabled).toBe(false);
    // Enter is Confirm done's key; it never accepts an unproven clause.
    await key();
    expect(apiMock).not.toHaveBeenCalled();

    await click(press(rendered, 'Accept anyway'));
    await settle();
    expect(apiMock.mock.calls[0]).toEqual([
      `/tasks/${TASK_ID}/evidence/decision`,
      {
        method: 'POST',
        body: { decidingSessionId: SESSION_ID, evidenceRevision: '2', decision: 'CONFIRM', acceptUnproven: true },
      },
    ]);
  });

  it('confirms as usual once a follow-up task is named for the clause', () => {
    const live = row({
      gapClauses: [{ gap: 0, criterionClause: 'no secret appears in the output', followUpTaskId: TASK_ID }],
    });
    const html = card(evidenceDecisionStanding(queue([live]), PROJECT_ID, live));
    expect(html).not.toContain('Accept anyway');
    expect(buttons(html).filter((button) => button.tag.includes('disabled'))).toHaveLength(0);
  });

  it('gives the keys to the higher of two versions asking at once, and decides only that one', async () => {
    // This is the one card of the four that can be on screen more than once — one per version of
    // the evidence — and one press answers one question: the keys are held by the highest card
    // asking, and its hint is the only one on screen (`CardHotkey.ts`).
    const first = row();
    const second = row({ evidenceRevision: '3', claim: 'A newer version of the same evidence.' });
    const qc = newClient();
    qc.setQueryData(pendingDecisionsQuery(SESSION_ID).queryKey, queue([first, second]));
    apiMock.mockImplementation((async (_path: string, options?: { method?: string }) =>
      options?.method === 'POST' ? receipt() : queue([second])) as never);

    const rendered = await mount(
      <QueryClientProvider client={qc}>
        <SessionEvidenceDecisionCard
          sessionId={SESSION_ID}
          projectId={PROJECT_ID}
          onSendBack={() => {}}
        />
      </QueryClientProvider>,
    );
    const cards = [...rendered.querySelectorAll<HTMLElement>('[data-decision-row]')];
    expect(cards, 'both versions were asking').toHaveLength(2);
    expect(
      cards.map((card) =>
        [...card.querySelectorAll<HTMLElement>('button.card-action')].map(hintOn).filter(Boolean)),
      'only the higher card shows a key',
    ).toEqual([[ENTER_HINT], []]);

    await key();
    const decided = apiMock.mock.calls
      .filter(([, options]) => (options as { method?: string } | undefined)?.method === 'POST')
      .map(([, options]) => (options as { body: { evidenceRevision: string } }).body.evidenceRevision);
    expect(decided, 'one press decided one version, the one drawn higher').toEqual([first.evidenceRevision]);
  });
});

describe('the provenance mark', () => {
  const live = row();
  it.each([
    ['live', () => evidenceDecisionStanding(queue([live]), PROJECT_ID, live)],
    ['moved on', () => evidenceDecisionStanding(queue([row({ evidenceRevision: '3' })]), PROJECT_ID, live)],
    ['gone', () => evidenceDecisionStanding(queue([]), PROJECT_ID, live)],
    ['unread', () => evidenceDecisionStanding(null, PROJECT_ID, live)],
  ])('is on the card in every standing (%s), and says no agent wrote the card or relays its press', async (_name, standing) => {
    const node = await mount(<EvidenceDecisionCard standing={standing()} onConfirm={() => {}} onChatAbout={() => {}} />);
    const mark = node.querySelector('span.criteria-provenance');
    expect(mark).not.toBeNull();
    expect(mark!.textContent).toBe(PROVENANCE_LABEL);
    const tip = await hoverTooltip(mark!);
    expect(tip).toContain('agent');
    expect(tip).toContain('decision door');
  });
});

describe('where the card is mounted', () => {
  /** Both spellings, because the web suite runs from `src/web` and a runner may start at the root. */
  const workspaceView = (): string => {
    const found = ['src/components/WorkspaceView.tsx', 'src/web/src/components/WorkspaceView.tsx']
      .map((each) => resolve(process.cwd(), each))
      .find(existsSync);
    if (!found) throw new Error(`WorkspaceView.tsx is not under ${process.cwd()}`);
    return readFileSync(found, 'utf8');
  };

  it('is mounted once, in the conversation beside the criteria card, keyed by the session whose addresses it keeps', () => {
    // Read as text, as `WorkspaceView.decisionStrip.test.tsx` reads the strip's mount: the view
    // needs a router, a live session and a runner before it renders at all.
    const source = workspaceView();
    const at = source.indexOf('<SessionEvidenceDecisionCard');
    expect(at, 'the card is not mounted at all').toBeGreaterThan(-1);
    expect(source.split('<SessionEvidenceDecisionCard').length - 1).toBe(1);
    // In the scrolling conversation, after the criteria card it sits beside.
    expect(at).toBeGreaterThan(source.indexOf('<div className="workspace-scroll-wrap">'));
    expect(at).toBeGreaterThan(source.indexOf('<SessionCriteriaDecisionCard'));
    // The view outlives navigation between sessions, so without the key one conversation's
    // remembered addresses would be drawn as stale cards in the next one opened. Not the bare
    // session id, which is the criteria card's key: see WorkspaceView.criteriaDecisionCard.test.tsx.
    const element = source.slice(at, source.indexOf('/>', at));
    expect(element).toContain('key={`evidence:${selectedId}`}');
    expect(element).toContain('sessionId={selectedId}');
  });
});

// Old payloads may still carry waiting rows; only questions and delivery receipts are drawn.
describe('coordinator delivery receipts', () => {
  it('ignores waiting rows and retains the sent receipt without actions', () => {
    const asked = row();
    const sent = { taskId: 'sent-task', title: asked.title, projectId: PROJECT_ID,
      evidenceRevision: '1', deliveredAt: '2026-10-09T12:05:00.000Z' };
    const qc = newClient();
    qc.setQueryData(pendingDecisionsQuery(SESSION_ID).queryKey, {
      ...queue([asked]), waitingOnCoordinator: [row({ taskId: 'waiting-task' })], sentToCoordinator: [sent],
    });
    const html = renderToStaticMarkup(<QueryClientProvider client={qc}>
      <SessionEvidenceDecisionCard sessionId={SESSION_ID} projectId={PROJECT_ID} onSendBack={() => {}} />
    </QueryClientProvider>);
    expect(roots(html)).toEqual([decisionRowKey(asked)]);
    expect(html).not.toContain('waiting-task');
    expect(html).toContain(escaped(sentToCoordinatorLine(sent.deliveredAt)));
    expect(html).toContain('data-sent-row="sent-task@1"');
  });
});
