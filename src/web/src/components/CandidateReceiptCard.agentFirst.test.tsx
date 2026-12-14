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
  const project = { name: 'Antigravity Auto Mode', coordinatorSessionId: '35Coordinator0000001' };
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
