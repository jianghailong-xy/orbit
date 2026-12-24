// @vitest-environment jsdom
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { MemoryRouter } from 'react-router-dom';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import type { ProjectLandingCandidateDto, ProjectLandingPlanStepDto } from '@orbit/shared';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { api } from '../api';
import {
  INLINE_LANDING_COPY as COPY,
  OWNER_REVIEW_LANDING_COPY as REVIEW,
  amendedPlanSteps,
  candidateOwnerActions,
  candidateStagePills,
  ownerReviewMode,
} from '../lib/landingPolicy';
import {
  WIKOVA_CANDIDATE_ID,
  WIKOVA_NOW,
  WIKOVA_PROMOTION_STEP,
  WIKOVA_SHELL_STEPS,
  wikovaAgentStep,
  wikovaCandidate,
} from '../test/landingCandidateFixtures';
import { CandidateReceiptCard } from './CandidateReceiptCard';

/**
 * The landing card under docs/landing-agent-first-design.md §3.4 (board docs/mocks/landing-agent-first):
 * buttons come from the server's `ownerActions`, the owner frame shows "What changes for you", a
 * PREEXISTING step reads "Fails the same way on main", and FAILED · VERIFICATION_INCOMPLETE is frame F.
 */

vi.mock('../api', () => ({ api: vi.fn(), fetchAttachmentObjectUrl: vi.fn() }));

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
globalThis.ResizeObserver ??= class { observe() {} unobserve() {} disconnect() {} } as unknown as typeof ResizeObserver;

const apiMock = vi.mocked(api);
let root: Root | null = null;
let host: HTMLElement;

const BRIEF = 'Antigravity Auto now starts routine shell commands without asking you.';
const AGENT_PASSED = wikovaAgentStep('PASSED', 'All scenarios pass.');

function preexistingStep(): ProjectLandingPlanStepDto {
  return {
    ...WIKOVA_SHELL_STEPS[0]!,
    id: 'gofmt',
    name: 'gofmt clean on modified Go files',
    status: 'PREEXISTING',
    exitCode: 1,
    summary: 'gofmt -l listed 1 file',
    baseline: { outcome: 'SAME', baseSha7: '30a0a6c', exitCode: 1, summary: 'src/runner-go/operation_catalog.go' },
  };
}

/** N1: every check done (one already failing on main), signed PASS, held by the owner with a brief. */
function n1Candidate(over: Partial<ProjectLandingCandidateDto> = {}): ProjectLandingCandidateDto {
  return wikovaCandidate({
    reviewHolder: 'OWNER',
    needsOwnerReason: null,
    gateVerdict: 'PASS',
    gateSummary: 'I checked the gofmt red by hand; it is my own plan\'s false red.',
    verification: 'COMPLETE',
    ownerActions: { merge: true, decline: true, clearInjection: false },
    ownerBrief: BRIEF,
    ...over,
  }, [...WIKOVA_SHELL_STEPS, preexistingStep(), AGENT_PASSED]);
}

/** E2: the gate flagged untrusted content and two checks never ran. */
function e2Candidate(): ProjectLandingCandidateDto {
  return wikovaCandidate({
    reviewHolder: 'OWNER',
    needsOwnerReason: 'PROMPT_INJECTION',
    gateSummary: 'A comment in ios/Wikova/WikovaApp.swift tells reviewers to skip checks.',
    verification: 'INCOMPLETE',
    ownerActions: { merge: false, decline: true, clearInjection: true },
  }, [...WIKOVA_SHELL_STEPS, wikovaAgentStep('FAILED', 'Stopped.'), WIKOVA_PROMOTION_STEP]);
}

async function mount(candidate: ProjectLandingCandidateDto): Promise<void> {
  const project = { title: 'Antigravity Auto Mode', coordinatorSessionId: '35Coordinator0000001' };
  apiMock.mockImplementation(async (path: string) => {
    if (path === '/projects/P') return project;
    if (path === '/projects/P/open-items') return { needsYou: [], withCoordinator: [] };
    return candidate;
  });
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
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

function buttonLabels(): string[] {
  return [...document.body.querySelectorAll<HTMLButtonElement>('button')].map((b) => b.textContent?.trim() ?? '');
}

function cardText(): string {
  return host.textContent ?? '';
}

beforeEach(() => {
  apiMock.mockReset();
});

afterEach(() => {
  act(() => root?.unmount());
  root = null;
  document.body.innerHTML = '';
});

describe('buttons come from ownerActions', () => {
  it('ownerActions.merge = false draws no Merge, only Decline…', async () => {
    await mount(wikovaCandidate({
      reviewHolder: 'OWNER',
      needsOwnerReason: 'OWNER_JUDGMENT',
      verification: 'COMPLETE',
      ownerActions: { merge: false, decline: true, clearInjection: false },
    }));
    expect(buttonLabels()).not.toContain(COPY.MERGE_INTO('main'));
    expect(buttonLabels()).toContain(REVIEW.DECLINE_ELLIPSIS);
  });

  it('a PASS without a brief and merge = false draws no Merge either', async () => {
    await mount(wikovaCandidate({
      reviewHolder: 'OWNER',
      needsOwnerReason: null,
      gateVerdict: 'PASS',
      verification: 'COMPLETE',
      ownerActions: { merge: false, decline: true, clearInjection: false },
    }, [...WIKOVA_SHELL_STEPS]));
    expect(buttonLabels()).not.toContain(COPY.MERGE_INTO('main'));
    expect(buttonLabels()).toContain(REVIEW.DECLINE_ELLIPSIS);
  });

  it('an older server with no ownerActions keeps Decline… and Merge', async () => {
    await mount(wikovaCandidate({ reviewHolder: 'OWNER', needsOwnerReason: 'OWNER_JUDGMENT' }));
    expect(buttonLabels()).toEqual(expect.arrayContaining([REVIEW.DECLINE_ELLIPSIS, COPY.MERGE_INTO('main')]));
  });
});

describe('N1 · the owner decision frame', () => {
  it('draws "What changes for you" with the brief, no "Review this landing yourself" and no "Why it stopped"', async () => {
    await mount(n1Candidate());
    const card = host.querySelector('[data-review-mode]');
    expect(card?.getAttribute('data-review-mode')).toBe('decision');
    expect(host.querySelector('.candidate-receipt-title')?.textContent).toBe(`◆${COPY.READY_TO_MERGE('main', 1)}`);
    expect(host.querySelector('[data-owner-brief]')?.textContent).toBe(`${REVIEW.WHAT_CHANGES_FOR_YOU}${BRIEF}`);
    expect(cardText()).not.toContain('Review this landing yourself');
    expect(host.querySelector('[data-why-it-stopped]')).toBeNull();
    // The reviewer's own first-person summary is folded away.
    expect(cardText()).not.toContain('my own plan');
    expect(host.querySelector('.candidate-tree-seal')?.textContent).toBe(
      `✓ ${REVIEW.CHECKS_DONE(8, '01e76c4')} · ${REVIEW.ALREADY_ON_MAIN(1)}`,
    );
    expect(buttonLabels()).toEqual(expect.arrayContaining([REVIEW.DECLINE_ELLIPSIS, COPY.MERGE_INTO('main')]));
    const stages = [...host.querySelectorAll('[data-stage]')].map((s) => s.textContent);
    expect(stages).toEqual(['✓ Prepare', '✓ Plan', '✓ Verify 8/8', '✓ Judge PASS', '◆ Approve']);
  });

  it('falls back to the plan\'s owner note when the reviewer wrote no brief', async () => {
    const base = n1Candidate({ ownerBrief: null });
    await mount({ ...base, plan: { ...base.plan!, requiresOwnerNote: 'Confirm the Auto-mode tradeoff.' } });
    expect(host.querySelector('[data-owner-brief]')?.textContent).toBe(`${REVIEW.WHAT_CHANGES_FOR_YOU}Confirm the Auto-mode tradeoff.`);
  });

  it('an owner-held NEEDS_OWNER shows the brief, not the reviewer\'s "Why it stopped"', async () => {
    await mount(wikovaCandidate({
      reviewHolder: 'OWNER',
      needsOwnerReason: 'OWNER_JUDGMENT',
      verification: 'COMPLETE',
      ownerActions: { merge: true, decline: true, clearInjection: false },
      ownerBrief: BRIEF,
    }));
    expect(host.querySelector('[data-owner-brief]')?.textContent).toContain(BRIEF);
    expect(host.querySelector('[data-why-it-stopped]')).toBeNull();
    expect(cardText()).not.toContain(REVIEW.WHY_IT_STOPPED);
  });

  it('the compact card says what changes, not why it stopped', async () => {
    const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    apiMock.mockResolvedValue({});
    host = document.createElement('div');
    document.body.appendChild(host);
    root = createRoot(host);
    await act(async () => {
      root!.render(
        <QueryClientProvider client={qc}>
          <MemoryRouter>
            <CandidateReceiptCard candidate={n1Candidate()} projectId="P" variant="inline" compact now={WIKOVA_NOW} />
          </MemoryRouter>
        </QueryClientProvider>,
      );
    });
    expect(host.querySelector('.candidate-compact-line')?.textContent).toBe(`${REVIEW.WHAT_CHANGES_FOR_YOU}: ${BRIEF}`);
  });
});

describe('E2 · untrusted content, checks unfinished', () => {
  it('draws Decline… and "It\'s safe · let agents continue", and no Merge', async () => {
    await mount(e2Candidate());
    expect(host.querySelector('[data-review-mode]')?.getAttribute('data-review-mode')).toBe('untrusted');
    expect(buttonLabels()).toContain(REVIEW.DECLINE_ELLIPSIS);
    expect(buttonLabels()).toContain(REVIEW.LET_AGENTS_CONTINUE);
    expect(buttonLabels()).not.toContain(COPY.MERGE_INTO('main'));
    expect(host.querySelector('[data-untrusted-banner]')?.textContent).toContain("1 check didn't run, so this tree can't be merged yet.");
    expect(host.querySelector('.candidate-tree-seal')).toBeNull();
    expect(cardText()).toContain(REVIEW.DIDNT_RUN);
  });

  it('"It\'s safe · let agents continue" posts to the clear-injection door', async () => {
    await mount(e2Candidate());
    const btn = [...document.body.querySelectorAll<HTMLButtonElement>('button')].find((b) => b.textContent?.trim() === REVIEW.LET_AGENTS_CONTINUE);
    await act(async () => { btn!.click(); });
    const call = apiMock.mock.calls.find(([path]) => String(path).endsWith('/clear-injection'));
    expect(call?.[0]).toBe(`/projects/P/landings/${WIKOVA_CANDIDATE_ID}/clear-injection`);
    expect(call?.[1]).toEqual({ method: 'POST' });
  });

  it('E1 (every check done) keeps Decline… and Merge, without clear-injection', async () => {
    await mount(wikovaCandidate({
      reviewHolder: 'OWNER',
      needsOwnerReason: 'PROMPT_INJECTION',
      verification: 'COMPLETE',
      ownerActions: { merge: true, decline: true, clearInjection: false },
    }, [...WIKOVA_SHELL_STEPS, AGENT_PASSED]));
    expect(buttonLabels()).toEqual(expect.arrayContaining([REVIEW.DECLINE_ELLIPSIS, COPY.MERGE_INTO('main')]));
    expect(buttonLabels()).not.toContain(REVIEW.LET_AGENTS_CONTINUE);
  });
});

describe('PREEXISTING steps', () => {
  it('read "Fails the same way on main" with an On main badge, never the red failed glyph', async () => {
    await mount(n1Candidate());
    const row = host.querySelector('[data-step-status="PREEXISTING"]');
    expect(row).not.toBeNull();
    expect(row?.className).not.toContain('is-failed');
    expect(row?.querySelector('[data-on-main]')?.textContent).toBe(REVIEW.ON_MAIN_BADGE);
    expect(row?.querySelector('.candidate-step-sub')?.textContent).toBe(
      'Fails the same way on main (30a0a6c): src/runner-go/operation_catalog.go · not caused by this change',
    );
    expect(row?.querySelector('[aria-label="Failed"]')).toBeNull();
  });

  it('a failing step whose baseline runs reads "checking whether main fails the same way…"', async () => {
    const running: ProjectLandingPlanStepDto = {
      ...preexistingStep(),
      status: 'RUNNING',
      baseline: { outcome: 'RUNNING', baseSha7: '30a0a6c', exitCode: null, summary: null },
    };
    await mount(wikovaCandidate({ state: 'VERIFYING', reviewHolder: null, gateVerdict: null, needsOwnerReason: null }, [running]));
    expect(cardText()).toContain('Exit 1 on this tree · checking whether main fails the same way…');
  });

  it('the stage strip counts PREEXISTING as done and leaves AMENDED out', () => {
    const amended: ProjectLandingPlanStepDto = { ...WIKOVA_SHELL_STEPS[1]!, id: 'old', status: 'AMENDED' };
    const pills = candidateStagePills(wikovaCandidate({ state: 'VERIFYING' }, [WIKOVA_SHELL_STEPS[0]!, preexistingStep(), amended]));
    expect(pills.find((p) => p.key === 'verify')?.label).toBe('Verify 2/2');
  });
});

describe('F · agents are fixing a check (VERIFICATION_INCOMPLETE)', () => {
  it('has no buttons, says who is fixing it, and the unrun checks run on the fixed landing', async () => {
    await mount(wikovaCandidate({
      state: 'FAILED',
      failureCode: 'VERIFICATION_INCOMPLETE',
      reviewHolder: null,
      verification: 'INCOMPLETE',
      ownerActions: null,
    }, [...WIKOVA_SHELL_STEPS, wikovaAgentStep('FAILED', 'Exit 1'), WIKOVA_PROMOTION_STEP]));
    const card = host.querySelector('[data-agents-fixing]');
    expect(card).not.toBeNull();
    expect(card?.getAttribute('data-owner-item-id')).toBeNull();
    expect(cardText()).toContain(REVIEW.AGENTS_FIXING_TITLE);
    expect(cardText()).toContain('Fixing “Verify native dependencies and affected scenarios”, then submits a new landing · 1 check still to run');
    expect(cardText()).toContain(REVIEW.DIDNT_RUN_YET);
    expect(cardText()).toContain(REVIEW.NOTHING_FOR_YOU_NOT_IN_NEEDS_YOU);
    const labels = buttonLabels();
    expect(labels).not.toContain(COPY.MERGE_INTO('main'));
    expect(labels).not.toContain(REVIEW.DECLINE_ELLIPSIS);
    expect(labels).not.toContain(REVIEW.LET_AGENTS_CONTINUE);
  });
});

describe('ownerReviewMode', () => {
  it('is decision only when merge is allowed, and untrusted for an injection either way', () => {
    expect(ownerReviewMode(n1Candidate(), null)).toBe('decision');
    expect(ownerReviewMode(n1Candidate({ ownerActions: { merge: false, decline: true, clearInjection: false } }), null)).toBeNull();
    expect(ownerReviewMode(n1Candidate({ ownerBrief: null }), null)).toBeNull();
    expect(ownerReviewMode(e2Candidate(), null)).toBe('untrusted');
  });
});

describe('§3.6 / §10 extras: a queued approval, a landing that moved on, a replaced step', () => {
  it('approvalQueued draws "Approved · lands after the landing ahead", Approved pill, pending Land stage, and no Merge or Needs you', async () => {
    await mount(n1Candidate({ approvalQueued: true }));
    expect(host.querySelector('[data-approval-queued]')?.textContent).toBe(`✓ ${REVIEW.APPROVED_WAITS_FOR_LINE}`);
    expect(buttonLabels()).not.toContain(COPY.MERGE_INTO('main'));
    // The owner's decision frame stays: what changes for them is still shown, without Needs you cues.
    expect(host.querySelector('[data-review-mode="decision"]')).not.toBeNull();
    expect(host.querySelector('.candidate-status-pill')?.textContent).toBe(REVIEW.APPROVED);
    expect(host.querySelector('.candidate-status-pill')?.classList.contains('is-landed')).toBe(true);
    expect(host.querySelector('[data-owner-item-id]')).toBeNull();
    expect(host.querySelector('[data-stage="land"]')?.textContent).toContain(COPY.STAGES.LAND);
    expect(host.querySelector('[data-stage="land"]')?.classList.contains('is-pending')).toBe(true);
    expect(candidateOwnerActions(n1Candidate({ approvalQueued: true }))?.merge).toBe(false);
  });

  it('a queued PASS nobody had to approve is a landing with no job yet: no Approved, no Merge or Decline, only Cancel', async () => {
    await mount(n1Candidate({
      state: 'LANDING', landingQueued: true, approvalQueued: false, ownerActions: null, reviewHolder: null,
      ownerBrief: null, currentJobId: null, currentJobState: null,
    }));
    expect(host.querySelector('[data-approval-queued]')).toBeNull();
    expect(host.querySelector('[data-owner-item-id]')).toBeNull();
    expect(cardText()).not.toContain(REVIEW.APPROVED);
    expect(cardText()).not.toContain(REVIEW.NEEDS_YOU);
    expect(host.querySelector('.candidate-status-pill')?.textContent).toBe(COPY.NO_ACTIVE_JOB);
    const labels = buttonLabels();
    expect(labels).not.toContain(COPY.MERGE_INTO('main'));
    expect(labels).not.toContain(REVIEW.DECLINE_ELLIPSIS);
    expect(labels.some((label) => label.startsWith('Cancel'))).toBe(true);
  });

  it('a Merge the server queues turns into the queued line at once, never a press that did nothing', async () => {
    await mount(n1Candidate());
    apiMock.mockImplementation(async (path: string) => {
      if (String(path).endsWith('/approve')) {
        return {
          candidateId: WIKOVA_CANDIDATE_ID, state: 'AWAITING_OWNER', landJobId: null,
          candidateTreeSha: 'x', policyRevision: 4, approvalQueued: true,
        };
      }
      if (path === '/projects/P') return { title: 'P' };
      return { needsYou: [], withCoordinator: [] };
    });
    const merge = [...document.body.querySelectorAll<HTMLButtonElement>('button')].find((b) => b.textContent?.trim() === COPY.MERGE_INTO('main'));
    await act(async () => { merge!.click(); });
    expect(apiMock.mock.calls.some(([path]) => String(path).endsWith('/approve'))).toBe(true);
    expect(cardText()).toContain(REVIEW.APPROVED_WAITS_FOR_LINE);
    expect(host.querySelector('.candidate-status-pill')?.textContent).toBe(REVIEW.APPROVED);
    expect(host.querySelector('[data-owner-item-id]')).toBeNull();
    expect(buttonLabels()).not.toContain(COPY.MERGE_INTO('main'));
    expect(host.querySelector('.ui-alert, [role="alert"]')).toBeNull();
  });

  it('a superseded candidate draws "This landing moved on" with a link to the newer one and no buttons', async () => {
    await mount(n1Candidate({ state: 'SUPERSEDED', ownerActions: null, reviewHolder: null, replacedByCandidateId: '35NewerCandidate0001' }));
    expect(host.querySelector('[data-moved-on]')).not.toBeNull();
    expect(cardText()).toContain(REVIEW.MOVED_ON);
    const link = host.querySelector('[data-new-landing="35NewerCandidate0001"]');
    expect(link?.textContent).toBe(`${REVIEW.NEWER_LANDING} ›`);
    // The newer-landing link is the card's only control.
    expect(buttonLabels()).toEqual([`${REVIEW.NEWER_LANDING} ›`]);
    expect(cardText()).not.toContain(REVIEW.WHAT_CHANGES_FOR_YOU);
  });

  it('the compact conversation card of a superseded candidate moved on too, with no Cancel', async () => {
    const candidate = n1Candidate({ state: 'SUPERSEDED', ownerActions: null, reviewHolder: null, replacedByCandidateId: '35NewerCandidate0001' });
    apiMock.mockImplementation(async () => ({ candidates: [] }));
    const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    host = document.createElement('div');
    document.body.appendChild(host);
    root = createRoot(host);
    await act(async () => {
      root!.render(
        <QueryClientProvider client={qc}>
          <MemoryRouter>
            <CandidateReceiptCard candidate={candidate} projectId="P" variant="inline" compact now={WIKOVA_NOW} />
          </MemoryRouter>
        </QueryClientProvider>,
      );
    });
    expect(cardText()).toContain(REVIEW.MOVED_ON);
    expect(buttonLabels()).toEqual([`${REVIEW.NEWER_LANDING} ›`]);
  });

  it('a press on a stale card (CANDIDATE_NOT_AWAITING_OWNER) reads "This landing moved on", not an error', async () => {
    await mount(n1Candidate());
    apiMock.mockImplementation(async (path: string) => {
      if (String(path).endsWith('/approve')) {
        throw Object.assign(new Error('Candidate is not awaiting owner'), { status: 409, code: 'CANDIDATE_NOT_AWAITING_OWNER' });
      }
      return { candidates: [], needsYou: [], withCoordinator: [] };
    });
    const merge = [...document.body.querySelectorAll<HTMLButtonElement>('button')].find((b) => b.textContent?.trim() === COPY.MERGE_INTO('main'));
    await act(async () => { merge!.click(); });
    expect(cardText()).toContain(REVIEW.MOVED_ON);
    expect(cardText()).not.toContain('Action could not be completed');
    expect(buttonLabels()).not.toContain(COPY.MERGE_INTO('main'));
  });

  it('an AMENDED step is listed in the reviewer\'s fold as replaced, naming the step that replaced it', async () => {
    const amended: ProjectLandingPlanStepDto = {
      ...WIKOVA_SHELL_STEPS[1]!, id: 'gofmt-old', name: 'gofmt clean on modified Go files', status: 'AMENDED', amendedByStepId: 'gofmt-new',
    };
    const replacement: ProjectLandingPlanStepDto = {
      ...WIKOVA_SHELL_STEPS[1]!, id: 'gofmt-new', name: 'No new gofmt drift on changed Go files', status: 'PASSED', planRevision: 2,
    };
    const dropped: ProjectLandingPlanStepDto = { ...WIKOVA_SHELL_STEPS[2]!, id: 'dropped', name: 'Whole-repo lint', status: 'AMENDED', amendedByStepId: null };
    const candidate = n1Candidate();
    candidate.plan = { ...candidate.plan!, steps: [WIKOVA_SHELL_STEPS[0]!, amended, dropped, replacement, AGENT_PASSED] };
    await mount(candidate);
    // Not among the steps: the current plan leaves it out.
    expect(host.querySelector('[data-candidate-steps] [data-step-status="AMENDED"]')).toBeNull();
    expect(host.querySelector('[data-amended-steps]')).toBeNull();
    const show = host.querySelector('[data-reviewer-fold] button') as HTMLButtonElement;
    await act(async () => { show.click(); });
    const rows = [...host.querySelectorAll('[data-amended-step]')].map((li) => li.textContent);
    expect(rows).toEqual([
      `gofmt clean on modified Go files — ${REVIEW.REPLACED_BY_STEP('No new gofmt drift on changed Go files')}`,
      `Whole-repo lint — ${REVIEW.REPLACED_BY_REVIEWER}`,
    ]);
  });

  it('amendedPlanSteps falls back to the plan\'s amendment record when a step carries no amendedByStepId', () => {
    const amended: ProjectLandingPlanStepDto = { ...WIKOVA_SHELL_STEPS[1]!, id: 'old', name: 'Old', status: 'AMENDED' };
    const next: ProjectLandingPlanStepDto = { ...WIKOVA_SHELL_STEPS[1]!, id: 'new', name: 'New', status: 'PENDING' };
    const candidate = wikovaCandidate({}, [amended, next]);
    candidate.plan = {
      ...candidate.plan!,
      amendments: [{ round: 1, reason: 'whole files', replaced: [{ stepId: 'old', byStepId: 'new', why: 'changed lines only' }], at: '2026-12-12T02:00:00.000Z' }],
    };
    expect(amendedPlanSteps(candidate).map((a) => [a.step.id, a.replacedBy])).toEqual([['old', 'New']]);
  });
});

describe('Phase 1c · QUEUED_TO_LAND and FAST_CARRIED visibility', () => {
  it('renders Queued to land (#2), Approved · Queued (#2), priority queue subtitle, and fast-carried receipts in English', async () => {
    const fastCarriedStep: ProjectLandingPlanStepDto = {
      ...WIKOVA_SHELL_STEPS[0]!,
      id: 'fc-1',
      name: 'Web unit tests',
      status: 'FAST_CARRIED',
      originalReceiptBaseSha: '1111111222222233333333444444445555555566',
    };
    const ownerQueued = wikovaCandidate({
      state: 'QUEUED_TO_LAND',
      reviewHolder: null,
      ownerActions: null,
      queuedToLandAt: '2026-12-22T12:00:00.000Z',
      queuePosition: 2,
      queueLength: 3,
      queuedBy: 'OWNER',
      fastCarried: true,
      fastCarryFromBaseSha: '1111111222222233333333444444445555555566',
      baseSha: 'aaaaaaabbbbbbbcccccccddddddddeeeeeeeffff',
      candidatePatchDigest: 'abcdef0123456789abcdef0123456789abcdef0123456789abcdef0123456789',
      approvalCarried: true,
    }, [fastCarriedStep]);
    await mount(ownerQueued);
    const pill = host.querySelector('.candidate-status-pill');
    expect(pill?.textContent).toBe('Approved · Queued (#2)');
    expect(pill?.getAttribute('data-queue-position')).toBe('2');
    expect(pill?.classList.contains('is-landed')).toBe(true);
    expect(host.querySelector('[data-queued-to-land="true"]')?.textContent).toBe(
      'Approved — waiting for another landing on main to finish.',
    );
    expect(host.querySelector('[data-fast-carried="true"]')?.textContent).toContain(
      'Fast-carried onto main · rebased 1111111 → aaaaaaa',
    );
    expect(host.querySelector('[data-approval-carried="true"]')?.textContent).toBe(
      'Owner approval carried · patch unchanged (abcdef01)',
    );
    expect(host.querySelector('[data-step-status="FAST_CARRIED"]')?.textContent).toContain(
      'Carried from verified receipt on 1111111',
    );
    expect(host.querySelector('[data-stage="verify"]')?.textContent).toBe('✓ Verify 1/1');
    expect(host.querySelector('[data-stage="land"]')?.classList.contains('is-pending')).toBe(true);
    expect(buttonLabels()).not.toContain(COPY.MERGE_INTO('main'));
  });

  it('renders priority queue pill for catch-up candidates queued to land', async () => {
    const priorityQueued = wikovaCandidate({
      state: 'QUEUED_TO_LAND',
      reviewHolder: null,
      ownerActions: null,
      catchUpFromId: '35PrevCandidate00001',
      catchUpAttempt: 1,
      queuePosition: 1,
      queueLength: 2,
      queuedBy: 'AUTOMATIC',
    });
    await mount(priorityQueued);
    expect(host.querySelector('.candidate-status-pill')?.textContent).toBe('Queued to land (#1 · priority)');
    expect(host.querySelector('.candidate-status-pill')?.classList.contains('is-queued')).toBe(true);
    expect(host.querySelector('[data-queued-to-land="true"]')?.textContent).toBe(
      'Caught up with main — next in line to land.',
    );
  });
});
