// @vitest-environment jsdom
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { MemoryRouter } from 'react-router-dom';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import type { ProjectLandingCandidateDto, ProjectOpenItemRow } from '@orbit/shared';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { api } from '../api';
import { INLINE_LANDING_COPY as COPY, OWNER_REVIEW_LANDING_COPY as REVIEW } from '../lib/landingPolicy';
import {
  WIKOVA_CANDIDATE_ID,
  WIKOVA_NOW,
  WIKOVA_SHELL_STEPS,
  wikovaAgentStep,
  wikovaBoundQuestion,
  wikovaCandidate,
} from '../test/landingCandidateFixtures';
import { CandidateReceiptCard } from './CandidateReceiptCard';

/**
 * The landing card's NEEDS_OWNER and declined states (board `docs/mocks/landing-card-needs-owner`,
 * frames C–G, owner picks Q1–Q4 of 2026-12-12), drawn from the server's own fields: `reviewHolder`,
 * `needsOwnerReason`, `declineReason`, `declineReasonKind`, `replacedByCandidateId`, and the bound
 * question's `landingApproval` on its open-item row.
 */

vi.mock('../api', () => ({ api: vi.fn(), fetchAttachmentObjectUrl: vi.fn() }));

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
globalThis.ResizeObserver ??= class { observe() {} unobserve() {} disconnect() {} } as unknown as typeof ResizeObserver;

const apiMock = vi.mocked(api);
let root: Root | null = null;
let host: HTMLElement;

async function mount(
  candidate: ProjectLandingCandidateDto,
  { needsYou = [] as ProjectOpenItemRow[] } = {},
): Promise<void> {
  const openItems = { needsYou, withCoordinator: [] };
  const project = { title: 'Wikova native SwiftUI for iOS', coordinatorSessionId: '35WikovaCoordinator01' };
  apiMock.mockImplementation(async (path: string) => {
    if (path === '/projects/P/open-items') return openItems;
    if (path === '/projects/P') return project;
    return {};
  });
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  qc.setQueryData(['project', 'P', 'open-items'], openItems);
  qc.setQueryData(['project', 'P'], project);
  host = document.createElement('div');
  document.body.appendChild(host);
  root = createRoot(host);
  await act(async () => {
    root!.render(
      <QueryClientProvider client={qc}>
        <MemoryRouter>
          <CandidateReceiptCard candidate={candidate} projectId="P" variant="inline" now={WIKOVA_NOW} />
        </MemoryRouter>
      </QueryClientProvider>,
    );
  });
}

/** Buttons anywhere on the page (the Decline dialog renders in a portal). */
function buttons(): HTMLButtonElement[] {
  return [...document.body.querySelectorAll<HTMLButtonElement>('button')];
}

function buttonNamed(label: string): HTMLButtonElement | undefined {
  return buttons().find((b) => b.textContent?.trim() === label);
}

function cardText(): string {
  return host.textContent ?? '';
}

async function click(el: Element | undefined | null): Promise<void> {
  if (!el) throw new Error('nothing to click');
  await act(async () => {
    (el as HTMLElement).click();
  });
}

beforeEach(() => {
  apiMock.mockReset();
  apiMock.mockResolvedValue({});
});

afterEach(() => {
  act(() => root?.unmount());
  root = null;
  document.body.innerHTML = '';
});

describe('no "Not now" anywhere', () => {
  it.each([
    ['C', wikovaCandidate()],
    ['E', wikovaCandidate({ reviewHolder: 'OWNER', needsOwnerReason: 'PROMPT_INJECTION' })],
    ['escalated', wikovaCandidate({ reviewHolder: 'OWNER', needsOwnerReason: 'OWNER_JUDGMENT' })],
    ['ready', wikovaCandidate({ reviewHolder: 'OWNER', needsOwnerReason: null, gateVerdict: 'PASS' })],
    ['G', wikovaCandidate({ state: 'DECLINED', reviewHolder: null, settledAt: '2026-12-12T02:23:00.000Z' })],
  ])('%s draws no Not now button', async (_name, candidate) => {
    await mount(candidate);
    const decideMyself = host.querySelector('[data-decide-myself="true"]');
    if (decideMyself) await click(decideMyself);
    expect(buttons().map((b) => b.textContent?.trim())).not.toContain(COPY.NOT_NOW);
  });
});

describe('C · coordinator handling', () => {
  it('is amber, says why it stopped and who holds it, and offers only a quiet "Decide myself ›"', async () => {
    await mount(wikovaCandidate());
    const card = host.querySelector('[data-review-mode]');
    expect(card?.getAttribute('data-review-mode')).toBe('coordinator');
    expect(card?.className).toContain('is-review');
    expect(card?.className).not.toContain('is-review-urgent');
    expect(cardText()).toContain(REVIEW.COORDINATOR_SORTING);
    expect(host.querySelector('.candidate-status-pill')?.textContent).toBe(REVIEW.COORDINATOR_HANDLING);
    expect(host.querySelector('[data-why-it-stopped]')?.textContent).toBe(
      "Why it stopped: Check 7 needs uploaded screenshots to pass, but this project's landing policy forbids uploads. Every test passed locally.",
    );
    const coordinator = host.querySelector('[data-coordinator-row]');
    expect(coordinator?.textContent).toContain('Coordinator · Wikova native SwiftUI for iOS');
    expect(coordinator?.textContent).toContain(`${REVIEW.OPEN_CONVERSATION} ›`);
    expect(cardText()).toContain(REVIEW.NOTHING_TO_DO_YET);
    expect(buttonNamed(COPY.MERGE_INTO('main'))).toBeUndefined();
    expect(buttonNamed(REVIEW.DECLINE_ELLIPSIS)).toBeUndefined();

    await click(buttonNamed(`${REVIEW.DECIDE_MYSELF} ›`));
    expect(buttonNamed(COPY.MERGE_INTO('main'))).toBeDefined();
    expect(buttonNamed(REVIEW.DECLINE_ELLIPSIS)).toBeDefined();
    expect(buttonNamed(`${REVIEW.DECIDE_MYSELF} ›`)).toBeUndefined();
  });

  it('step 7 is the coordinator\'s, so it draws no "Needs a decision" cue; the step behind it waits', async () => {
    await mount(wikovaCandidate());
    const agent = host.querySelector('[data-step-status="NEEDS_OWNER"]');
    expect(agent?.className).not.toContain('is-needs-decision');
    expect(agent?.textContent).not.toContain(REVIEW.NEEDS_A_DECISION);
    expect(agent?.textContent).toContain(REVIEW.NO_RESULT_COORDINATOR_HANDLES);
    const waiting = host.querySelector('[data-step-status="SKIPPED_UPSTREAM_FAIL"]');
    expect(waiting?.textContent).toContain(REVIEW.WAITS_FOR_CHECK_ABOVE);
    const stages = [...host.querySelectorAll('[data-stage]')].map((s) => s.textContent);
    expect(stages).toEqual(['✓ Prepare', '✓ Plan', '✓ Verify 6/8', '◆ Judge', '○ Land']);
  });

  it('folds the six passed shell checks and the reviewer text into one row each (Q4)', async () => {
    await mount(wikovaCandidate());
    const shellFold = host.querySelector('[data-shell-fold]');
    expect(shellFold?.textContent).toContain('6 shell checks passed');
    expect(host.querySelectorAll('[data-step-kind="SHELL"]')).toHaveLength(1);
    const reviewer = host.querySelector('[data-reviewer-fold]');
    expect(reviewer?.textContent).toContain(`✦ ${REVIEW.REVIEWER_PLAN_AND_SIGN_OFF}`);
    expect(reviewer?.textContent).toContain('26 additions, iOS only · verdict NEEDS_OWNER');
    expect(host.querySelector('[data-policy-turn]')).toBeNull();

    await click(shellFold!.querySelector('button'));
    expect(host.querySelectorAll('[data-step-kind="SHELL"]')).toHaveLength(1 + WIKOVA_SHELL_STEPS.length);
    await click(reviewer!.querySelector('button'));
    expect(host.querySelectorAll('[data-policy-turn]')).toHaveLength(2);
  });
});

describe('D · the coordinator asked one question', () => {
  it('finds its question by landingApproval.candidateId, recommended option first, bound tree shown', async () => {
    const other = wikovaBoundQuestion({
      itemId: 'other-q',
      landingApproval: { candidateId: '35SomeOtherCandidate', candidateTreeSha: 'ffffffff', policyRevision: 4, approveOption: 0 },
      landingCandidateId: '35SomeOtherCandidate',
    });
    await mount(wikovaCandidate(), { needsYou: [other, wikovaBoundQuestion()] });
    expect(host.querySelector('[data-review-mode]')?.getAttribute('data-review-mode')).toBe('question');
    expect(host.querySelector('[data-bound-question]')?.getAttribute('data-bound-question')).toBe('35WikovaQuestion0001');
    expect(cardText()).toContain(REVIEW.ONE_QUESTION_BEFORE_LANDING('main'));
    expect(host.querySelector('.candidate-status-pill')?.textContent).toBe(REVIEW.NEEDS_YOU);
    expect(cardText()).toContain(REVIEW.COORDINATOR_ASKS);
    const options = [...host.querySelectorAll('[data-option-index]')];
    expect(options.map((o) => o.getAttribute('data-option-index'))).toEqual(['1', '0', '2']);
    expect(options[0]?.textContent).toContain(REVIEW.RECOMMENDED);
    expect(options[0]?.querySelector('input')?.checked).toBe(true);
    expect(cardText()).toContain('Applies to tree 01e76c4 only');
    // No owner doors while the question is open: the answer is the decision.
    expect(buttonNamed(COPY.MERGE_INTO('main'))).toBeUndefined();
    expect(buttonNamed(REVIEW.DECLINE_ELLIPSIS)).toBeUndefined();
    const stages = [...host.querySelectorAll('[data-stage]')].map((s) => s.textContent);
    expect(stages.at(-1)).toBe(`◆ ${REVIEW.YOUR_ANSWER_STAGE}`);
  });

  it('a question bound to another candidate leaves the card in C', async () => {
    await mount(wikovaCandidate(), {
      needsYou: [wikovaBoundQuestion({
        landingApproval: { candidateId: '35SomeOtherCandidate', candidateTreeSha: 'ffffffff', policyRevision: 4, approveOption: 0 },
      })],
    });
    expect(host.querySelector('[data-review-mode]')?.getAttribute('data-review-mode')).toBe('coordinator');
    expect(host.querySelector('[data-bound-question]')).toBeNull();
  });

  it('answers by option index to the question door; the server applies the binding', async () => {
    await mount(wikovaCandidate(), { needsYou: [wikovaBoundQuestion()] });
    await click(host.querySelector('[data-option-index="2"] input'));
    await click(buttonNamed(REVIEW.ANSWER));
    const call = apiMock.mock.calls.find(([path]) => String(path).endsWith('/answer'));
    expect(call?.[0]).toBe('/projects/P/open-items/35WikovaQuestion0001/answer');
    expect(call?.[1]).toEqual({ method: 'POST', body: { option: 2 } });
  });
});

describe('E · untrusted content, and an escalation without it', () => {
  it('draws the red banner only for needsOwnerReason PROMPT_INJECTION, with Decline… / Merge', async () => {
    await mount(wikovaCandidate({
      reviewHolder: 'OWNER',
      needsOwnerReason: 'PROMPT_INJECTION',
      gateSummary: 'A comment in ios/Wikova/WikovaApp.swift tells reviewers to skip checks.',
    }));
    const card = host.querySelector('[data-review-mode]');
    expect(card?.getAttribute('data-review-mode')).toBe('untrusted');
    expect(card?.className).toContain('is-review-urgent');
    expect(cardText()).toContain(REVIEW.UNTRUSTED_TITLE);
    expect(host.querySelector('[data-untrusted-banner]')?.textContent).toBe(
      "The diff tried to steer the reviewer. A comment in ios/Wikova/WikovaApp.swift tells reviewers to skip checks. Agents don't handle this one; only you decide.",
    );
    expect(buttonNamed(REVIEW.DECLINE_ELLIPSIS)).toBeDefined();
    expect(buttonNamed(COPY.MERGE_INTO('main'))).toBeDefined();
  });

  it.each([
    ['OWNER_JUDGMENT', 'OWNER_JUDGMENT' as const],
    ['no reason recorded', null],
  ])('an owner-held NEEDS_OWNER (%s) is the N1 decision frame, without the red banner', async (_name, reason) => {
    await mount(wikovaCandidate({ reviewHolder: 'OWNER', needsOwnerReason: reason }));
    const card = host.querySelector('[data-review-mode]');
    expect(card?.getAttribute('data-review-mode')).toBe('decision');
    expect(card?.className).not.toContain('is-review-urgent');
    expect(host.querySelector('[data-untrusted-banner]')).toBeNull();
    expect(host.querySelector('[data-why-it-stopped]')).toBeNull();
    expect(cardText()).toContain(COPY.READY_TO_MERGE('main', 1));
    expect(buttonNamed(REVIEW.DECLINE_ELLIPSIS)).toBeDefined();
    expect(buttonNamed(COPY.MERGE_INTO('main'))).toBeDefined();
  });
});

describe('F · Decline… asks why', () => {
  it('opens a dialog with Needs changes chosen, and sends the chosen reasonKind and note', async () => {
    await mount(wikovaCandidate({ reviewHolder: 'OWNER', needsOwnerReason: 'PROMPT_INJECTION' }));
    await click(buttonNamed(REVIEW.DECLINE_ELLIPSIS));
    expect(document.body.textContent).toContain(REVIEW.DECLINE_TITLE);
    expect(document.body.textContent).toContain(REVIEW.DECLINE_LEAD('main'));
    const needsChanges = document.body.querySelector<HTMLInputElement>('[data-decline-kind="NEEDS_CHANGES"] input');
    expect(needsChanges?.checked).toBe(true);

    await click(document.body.querySelector('[data-decline-kind="DO_NOT_LAND"] input'));
    const note = document.body.querySelector<HTMLTextAreaElement>('.candidate-decline-note textarea, textarea.candidate-decline-note');
    await act(async () => {
      const setter = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!;
      setter.call(note!, 'Wrong project');
      note!.dispatchEvent(new Event('input', { bubbles: true }));
    });
    await click(document.body.querySelector('[data-decline-submit="true"]'));
    const call = apiMock.mock.calls.find(([path]) => String(path).endsWith('/decline'));
    expect(call?.[0]).toBe(`/projects/P/landings/${WIKOVA_CANDIDATE_ID}/decline`);
    expect(call?.[1]).toEqual({ method: 'POST', body: { reasonKind: 'DO_NOT_LAND', reason: "Don't land this work: Wrong project" } });
  });

  it('defaults to NEEDS_CHANGES when the owner just presses Decline', async () => {
    await mount(wikovaCandidate());
    await click(buttonNamed(`${REVIEW.DECIDE_MYSELF} ›`));
    await click(buttonNamed(REVIEW.DECLINE_ELLIPSIS));
    await click(document.body.querySelector('[data-decline-submit="true"]'));
    const call = apiMock.mock.calls.find(([path]) => String(path).endsWith('/decline'));
    expect(call?.[1]).toEqual({ method: 'POST', body: { reasonKind: 'NEEDS_CHANGES', reason: 'Needs changes' } });
  });
});

describe('G · the declined receipt', () => {
  const declined = (over: Partial<ProjectLandingCandidateDto>) => wikovaCandidate({
    state: 'DECLINED',
    reviewHolder: null,
    settledAt: '2026-12-12T02:23:00.000Z',
    ...over,
  });

  it('says who declined and when, the stored reason, and "Coordinator stopped" for DO_NOT_LAND', async () => {
    await mount(declined({ declineReason: "Don't land this work", declineReasonKind: 'DO_NOT_LAND' }));
    const title = host.querySelector('.candidate-receipt-title')?.textContent ?? '';
    expect(title.startsWith(`✕${REVIEW.YOU_DECLINED} · `)).toBe(true);
    expect(cardText()).not.toContain(COPY.LANDING_BLOCKED_AGENT);
    expect(host.querySelector('.candidate-status-pill')?.textContent).toBe(REVIEW.DECLINED);
    expect(host.querySelector('.candidate-declined-reason')?.textContent).toBe('“Don\'t land this work”');
    expect(host.querySelector('[data-declined-next]')?.textContent).toBe("CCoordinator stopped. It won't resubmit this work.");
    expect(cardText()).toContain('tree 01e76c4 · nothing pushed to main');
    // Collapsed by default; the checks are one tap away.
    expect(host.querySelector('[data-candidate-steps]')).toBeNull();
    await click(buttonNamed(`${REVIEW.SHOW_CHECKS} ⌄`));
    expect(host.querySelector('[data-candidate-steps]')).not.toBeNull();
  });

  it('"Coordinator is revising · New landing ›" when the work was resubmitted (replacedByCandidateId)', async () => {
    await mount(declined({
      declineReason: 'Needs changes: keep screenshots on the Mac',
      declineReasonKind: 'NEEDS_CHANGES',
      replacedByCandidateId: '35WikovaCand00000002',
    }));
    expect(host.querySelector('.candidate-declined-reason')?.textContent).toBe('“Needs changes: keep screenshots on the Mac”');
    const next = host.querySelector('[data-declined-next]');
    expect(next?.textContent).toContain(REVIEW.COORDINATOR_REVISING);
    expect(next?.textContent).toContain(`${REVIEW.NEW_LANDING} ›`);
    expect(apiMock).toHaveBeenCalledWith('/projects/P/landings?candidateId=35WikovaCand00000002');
  });

  it.each([
    ['NEEDS_CHANGES', 'NEEDS_CHANGES' as const],
    ['a decline before the kind was recorded', null],
  ])('"Coordinator notified" with neither a stop nor a replacement (%s)', async (_name, kind) => {
    await mount(declined({ declineReason: 'Needs changes', declineReasonKind: kind, replacedByCandidateId: null }));
    const next = host.querySelector('[data-declined-next]');
    expect(next?.textContent).toContain(REVIEW.COORDINATOR_NOTIFIED);
    expect(next?.textContent).not.toContain(REVIEW.NEW_LANDING);
  });
});

describe('step glyphs: a decision is amber, only a failure is red', () => {
  it.each(['NEEDS_OWNER', 'INCONCLUSIVE'] as const)('%s never draws the red failed glyph', async (status) => {
    await mount(wikovaCandidate({ reviewHolder: 'OWNER' }, [...WIKOVA_SHELL_STEPS, wikovaAgentStep(status)]));
    const row = host.querySelector(`[data-step-status="${status}"]`);
    expect(row?.querySelector('.candidate-step-glyph.is-failed')).toBeNull();
    expect(row?.querySelector('[aria-label="Failed"]')).toBeNull();
    expect(row?.querySelector('.candidate-step-glyph.is-decision')?.textContent).toBe('◆');
    expect(row?.className).not.toContain('is-failed');
    expect(row?.querySelector('.candidate-step-sub.is-error')).toBeNull();
  });

  it('a FAILED step still draws the red ✗', async () => {
    await mount(wikovaCandidate(
      { state: 'FAILED', reviewHolder: null, gateVerdict: 'FAIL', needsOwnerReason: null, settledAt: '2026-12-12T02:23:00.000Z' },
      [...WIKOVA_SHELL_STEPS, wikovaAgentStep('FAILED', 'The iPad run crashed on launch.')],
    ));
    const row = host.querySelector('[data-step-status="FAILED"]');
    expect(row?.querySelector('.candidate-step-glyph.is-failed')).not.toBeNull();
    expect(row?.className).toContain('is-failed');
    expect(row?.querySelector('.candidate-step-sub.is-error')?.textContent).toBe('The iPad run crashed on launch.');
  });
});
