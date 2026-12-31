// @vitest-environment jsdom
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { renderToStaticMarkup } from 'react-dom/server';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { describe, expect, it } from 'vitest';
import { pendingDecisionsQuery, taskEvidenceQuery } from '../lib/queries';
import type { PendingDecisionQueue, PendingDecisionRow, RecordedDecisionRow } from './DecisionRail';
import {
  DECISION_ASK_HEADING,
  DECISION_CONFIRM_ACTION,
  DECISION_RECEIPT_CONFIRMED,
  DECISION_RECEIPT_HIDE,
  DECISION_RECEIPT_NOTE,
  DECISION_RECEIPT_OPEN,
  DECISION_RECEIPT_PROVENANCE,
  DECISION_RECEIPT_REASON,
  DECISION_RECEIPT_SENT_BACK,
  DECISION_SEND_BACK_ACTION,
  EvidenceDecisionReceipt,
  SessionEvidenceDecisionCard,
  decisionReceiptLine,
  decisionReceiptTime,
} from './EvidenceDecisionCard';

/**
 * What a decision leaves in the conversation once its card's question is gone.
 *
 * The card remembered a decision only for as long as the page did, so a reload took it out of the
 * conversation. The receipt is drawn from the decision rows the pending read now carries, which is
 * what these pin: what one says, and that the card for a version with a receipt is not drawn beside
 * it. Where it goes in the flow is the two halves' shared arithmetic, in `lib/decisionReceipt`.
 */

const SESSION_ID = '34MOJw69NzKSq2X0exxf9';
const PROJECT_ID = '34MPiBgZ80YpSKt0lmTQA';
const TASK_ID = '34MQU2Y12ag8HVafcL8qL';
const DECIDED_AT = '2026-09-13T13:09:34.230Z';

function decided(over: Partial<RecordedDecisionRow> = {}): RecordedDecisionRow {
  return {
    taskId: TASK_ID,
    title: '改写项目硬约束 1、3 与判据 2',
    projectId: PROJECT_ID,
    evidenceRevision: '2',
    decision: 'CONFIRM',
    note: null,
    decidedAt: DECIDED_AT,
    decidedByType: 'USER',
    ...over,
  };
}

function row(over: Partial<PendingDecisionRow> = {}): PendingDecisionRow {
  return {
    taskId: TASK_ID,
    title: '改写项目硬约束 1、3 与判据 2',
    projectId: PROJECT_ID,
    criterion: { key: '7L4At4DOupG7FwgxfXykzS', text: '后台进程不阻塞 merge/commit' },
    evidenceRevision: '2',
    ageSeconds: 600,
    claim: '判据 2 已按 owner 定调改写',
    gaps: [],
    citations: [],
    decidability: { decidable: true, refusal: null, requiredAction: null },
    independence: { independent: true, disqualification: null, requiredAction: null },
    ...over,
  };
}

function queue(pending: PendingDecisionRow[], recorded?: RecordedDecisionRow[]): PendingDecisionQueue {
  return {
    decidingSessionId: SESSION_ID,
    count: pending.length,
    oldestAgeSeconds: pending[0]?.ageSeconds ?? null,
    pending,
    waitingOnYou: [],
    ...(recorded ? { decided: recorded } : {}),
  };
}

function newClient(): QueryClient {
  return new QueryClient({
    defaultOptions: {
      queries: { retry: false, refetchOnMount: false, retryOnMount: false, refetchOnWindowFocus: false },
    },
  });
}

function receipt(value: RecordedDecisionRow): string {
  return renderToStaticMarkup(
    <QueryClientProvider client={newClient()}>
      <EvidenceDecisionReceipt decided={value} />
    </QueryClientProvider>,
  );
}

function sessionCards(read: PendingDecisionQueue): string {
  const qc = newClient();
  qc.setQueryData(pendingDecisionsQuery(SESSION_ID).queryKey, read);
  return renderToStaticMarkup(
    <QueryClientProvider client={qc}>
      <SessionEvidenceDecisionCard sessionId={SESSION_ID} projectId={PROJECT_ID} />
    </QueryClientProvider>,
  );
}

/** Every rendered button's text, tags stripped. */
function buttonTexts(html: string): string[] {
  return [...html.matchAll(/<button\b[^>]*>([\s\S]*?)<\/button>/gu)].map((match) =>
    match[1].replace(/<[^>]*>/gu, '').replace(/&amp;/gu, '&'),
  );
}

describe('the receipt a decision leaves', () => {
  it('leads with the verdict, links the task, uses a quiet provenance badge, and folds the details', () => {
    const html = receipt(decided());

    expect(html).toContain(DECISION_RECEIPT_CONFIRMED);
    expect(html).toContain('✓');
    expect(html).toContain('rev 2 · by you');
    expect(html).toContain(decisionReceiptTime(DECIDED_AT));
    expect(html).toMatch(new RegExp(`class="criteria-provenance is-quiet"[^>]*>${DECISION_RECEIPT_PROVENANCE}</span>`));
    expect(html).toContain('改写项目硬约束 1、3 与判据 2');
    expect(html).toContain(`/tasks/${TASK_ID}`);
    expect(html).not.toContain(DECISION_ASK_HEADING);
    expect(buttonTexts(html)).toEqual([`${DECISION_RECEIPT_OPEN}▾`]);
  });

  it('distinguishes who recorded it and uses a return mark for Send back', () => {
    const agentConfirm = receipt(decided({ decidedByType: 'AGENT' }));
    expect(agentConfirm).toContain('by agent');
    expect(agentConfirm).not.toContain('by you');

    const sentBack = receipt(decided({ decision: 'SEND_BACK', decidedByType: 'AGENT' }));
    expect(sentBack).toContain(DECISION_RECEIPT_SENT_BACK);
    expect(sentBack).toContain('is-send-back');
    expect(sentBack).toContain('↩');
    expect(sentBack).not.toContain('✓');
  });

  it('folds the reason a send-back gave until it is opened, and toggles cleanly between open and hide', async () => {
    const note = '把 pg spec 跑一遍，并给出改前先红的原始输出';
    const reason = `${DECISION_RECEIPT_REASON}: ${note}`;

    expect(receipt(decided({ decision: 'SEND_BACK', note }))).not.toContain(reason);

    const host = document.createElement('div');
    document.body.append(host);
    const root = createRoot(host);
    await act(async () => root.render(
      <QueryClientProvider client={newClient()}>
        <EvidenceDecisionReceipt decided={decided({ decision: 'SEND_BACK', note })} />
      </QueryClientProvider>,
    ));
    const toggle = host.querySelector<HTMLButtonElement>('.decision-ask-toggle')!;
    expect(toggle.textContent).toBe(`${DECISION_RECEIPT_OPEN}▾`);
    await act(async () => toggle.click());
    expect(toggle.textContent).toBe(`${DECISION_RECEIPT_HIDE}▴`);
    expect(host.textContent).toContain(reason);
    await act(async () => root.unmount());
    host.remove();

    expect(receipt(decided())).not.toContain('the reason it was sent back');
  });

  it('says, opened, which clause was accepted knowing it was not proven', async () => {
    const qc = newClient();
    qc.setQueryData(taskEvidenceQuery(TASK_ID).queryKey, [{
      revision: '2',
      evidence: { claim: 'Done.', gaps: ['A key was printed.'], gapClauses: [{ gap: 0, criterionClause: 'no secret in the output' }] },
    }] as never);
    const host = document.createElement('div');
    document.body.append(host);
    const root = createRoot(host);
    await act(async () => root.render(
      <QueryClientProvider client={qc}><EvidenceDecisionReceipt decided={decided()} /></QueryClientProvider>,
    ));
    await act(async () => host.querySelector<HTMLButtonElement>('.decision-ask-toggle')!.click());
    expect(host.textContent).toContain('Accepted knowing this was not proven: no secret in the output');
    await act(async () => root.unmount());
    host.remove();
  });

  it("labels a confirm's note as a note, not as a reason it was sent back", async () => {
    const host = document.createElement('div');
    document.body.append(host);
    const root = createRoot(host);
    await act(async () => root.render(
      <QueryClientProvider client={newClient()}>
        <EvidenceDecisionReceipt decided={decided({ note: 'all criteria hold' })} />
      </QueryClientProvider>,
    ));
    await act(async () => host.querySelector<HTMLButtonElement>('.decision-ask-toggle')!.click());
    expect(host.textContent).toContain(`${DECISION_RECEIPT_NOTE}: all criteria hold`);
    expect(host.textContent).not.toContain(DECISION_RECEIPT_REASON);
    await act(async () => root.unmount());
    host.remove();
  });

  it('reads which answer, which version, and when', () => {
    const sameDay = new Date(DECIDED_AT);
    const twoDaysLater = new Date(Date.parse(DECIDED_AT) + 2 * 24 * 3600 * 1000);

    expect(decisionReceiptLine(decided(), sameDay)).toBe(
      `${DECISION_CONFIRM_ACTION} · rev 2 · ${decisionReceiptTime(DECIDED_AT, sameDay)}`,
    );
    expect(decisionReceiptLine(decided({ decision: 'SEND_BACK', note: 'x' }), sameDay)).toBe(
      `${DECISION_SEND_BACK_ACTION} · rev 2 · ${decisionReceiptTime(DECIDED_AT, sameDay)}`,
    );
    // On a later day the clock alone would read as today's, so the date comes with it.
    const clock = decisionReceiptTime(DECIDED_AT, sameDay);
    const dated = decisionReceiptTime(DECIDED_AT, twoDaysLater);
    expect(dated.endsWith(clock)).toBe(true);
    expect(dated.length).toBeGreaterThan(clock.length);
  });
});

describe('a decided version keeps its receipt, not its card', () => {
  it('draws no card for a version this conversation has decided', () => {
    // The paired positive first: the same pending row with no decision on the read is a card.
    expect(sessionCards(queue([row()]))).toContain(DECISION_ASK_HEADING);
    expect(sessionCards(queue([row()], []))).toContain(DECISION_ASK_HEADING);

    // The read that lands while the press is still in flight: the decision row is there and the
    // pending row may not have left yet. The receipt answers for it, so the card does not.
    expect(sessionCards(queue([row()], [decided()]))).toBe('');
  });

  it('keeps the card for a later version of the same task', () => {
    const html = sessionCards(queue([row({ evidenceRevision: '3' })], [decided({ evidenceRevision: '2' })]));

    expect(html).toContain(DECISION_ASK_HEADING);
    expect(html).toContain(`data-decision-row="${TASK_ID}@3"`);
  });
});
