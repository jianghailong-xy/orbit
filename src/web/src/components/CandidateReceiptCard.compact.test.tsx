// @vitest-environment jsdom
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { MemoryRouter } from 'react-router-dom';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import type { ProjectLandingCandidateDto, ProjectLandingPlanStepDto, ProjectOpenItemRow } from '@orbit/shared';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { api } from '../api';
import { COMPACT_LANDING_COPY as COMPACT, INLINE_LANDING_COPY as COPY, OWNER_REVIEW_LANDING_COPY as REVIEW } from '../lib/landingPolicy';
import {
  WIKOVA_NOW,
  WIKOVA_SHELL_STEPS,
  wikovaAgentStep,
  wikovaBoundQuestion,
  wikovaCandidate,
} from '../test/landingCandidateFixtures';
import { CandidateReceiptCard } from './CandidateReceiptCard';

/**
 * The conversation's landing card is one small card in every state; its details open in a popup
 * (board `docs/mocks/landing-card-compact-popup`, owner picks of 2026-12-14: owner buttons stay on the
 * card, a popup rather than the landing session, a line naming the running check, web first).
 */

vi.mock('../api', () => ({ api: vi.fn(), fetchAttachmentObjectUrl: vi.fn() }));

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
globalThis.ResizeObserver ??= class { observe() {} unobserve() {} disconnect() {} } as unknown as typeof ResizeObserver;

const apiMock = vi.mocked(api);
let root: Root | null = null;
let host: HTMLElement;

function running(s: ProjectLandingPlanStepDto): ProjectLandingPlanStepDto {
  return { ...s, status: 'RUNNING', finishedAt: null, exitCode: null };
}

/** Verifying: four shell checks passed, two running, the agent check waiting. */
function verifying(over: Partial<ProjectLandingCandidateDto> = {}): ProjectLandingCandidateDto {
  return wikovaCandidate(
    {
      state: 'VERIFYING',
      gateVerdict: null,
      gateSummary: null,
      reviewHolder: null,
      needsOwnerReason: null,
      currentJobId: 'job-s5',
      currentJobState: 'RUNNING',
      ...over,
    },
    [...WIKOVA_SHELL_STEPS.slice(0, 4), running(WIKOVA_SHELL_STEPS[4]!), running(WIKOVA_SHELL_STEPS[5]!), wikovaAgentStep('PENDING', '')],
  );
}

async function mount(candidate: ProjectLandingCandidateDto, needsYou: ProjectOpenItemRow[] = []): Promise<void> {
  const openItems = { needsYou, withCoordinator: [] };
  const project = { title: 'Wikova', coordinatorSessionId: '35WikovaCoordinator01' };
  apiMock.mockImplementation(async (path: string) => {
    if (path === '/projects/P/open-items') return openItems;
    if (path === '/projects/P') return project;
    return candidate;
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
          <CandidateReceiptCard candidate={candidate} projectId="P" variant="inline" compact now={WIKOVA_NOW} />
        </MemoryRouter>
      </QueryClientProvider>,
    );
  });
}

function popup(): HTMLElement | null {
  return document.body.querySelector<HTMLElement>('.candidate-details-dialog');
}

function hostButton(label: string): HTMLButtonElement | undefined {
  return [...host.querySelectorAll<HTMLButtonElement>('button')].find((b) => b.textContent?.trim() === label);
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

describe('the compact card in the conversation', () => {
  it('while verifying: title, stage chips, the running check and how many more, Cancel and Details; no check list', async () => {
    await mount(verifying());
    const card = host.querySelector('[data-candidate-id]')!;
    expect(card.getAttribute('data-collapsed')).toBe('true');
    expect(card.textContent).toContain('Landing into main');
    // The title counts the tasks; the gray row under it does not repeat them.
    expect(card.querySelector('.candidate-receipt-meta')?.textContent).toMatch(/^candidate tree \w+ · base \w+$/);
    expect(card.querySelector('[data-stage-strip="true"]')).not.toBeNull();
    expect(card.querySelector('[data-running-step="s5"]')?.textContent).toContain('Run native unit and UI tests on iPhone');
    expect(card.textContent).toContain(COPY.MORE_RUNNING(1));
    expect(hostButton(COPY.CANCEL)).toBeDefined();
    expect(hostButton(`${COPY.DETAILS} ›`)).toBeDefined();
    expect(host.querySelector('[data-candidate-steps="true"]')).toBeNull();
    expect(host.querySelector('[data-policy-turn]')).toBeNull();
    expect(popup()).toBeNull();
  });

  it('Details opens the full card in a popup: every check, the policy box, Cancel landing', async () => {
    await mount(verifying());
    await click(hostButton(`${COPY.DETAILS} ›`));
    const dialog = popup();
    expect(dialog).not.toBeNull();
    expect(dialog!.querySelector('[data-candidate-steps="true"]')?.querySelectorAll('[data-step-kind]').length).toBe(7);
    expect(dialog!.querySelector('[data-policy-turn="1"]')).not.toBeNull();
    expect(dialog!.querySelector('[data-stage-strip="true"]')).not.toBeNull();
    expect(dialog!.textContent).toContain(COPY.CANCEL_LANDING);
  });

  it('a click on the card body opens the popup; its own Cancel does not', async () => {
    await mount(verifying());
    await click(hostButton(COPY.CANCEL));
    expect(popup()).toBeNull();
    expect(apiMock.mock.calls.some(([path]) => String(path).endsWith('/cancel'))).toBe(true);

    await click(host.querySelector('.candidate-receipt-title'));
    expect(popup()).not.toBeNull();
  });

  it('quiet: the quiet badge stays on the card in place of the running check', async () => {
    await mount(verifying({ quiet: true, quietSeconds: 360 }));
    expect(host.querySelector('[data-quiet="true"]')?.textContent).toBe('Quiet · no output for 6m');
    expect(host.querySelector('[data-running-step]')).toBeNull();
  });

  it('ready to merge: Decline… and Merge into main stay on the card', async () => {
    await mount(wikovaCandidate({ gateVerdict: 'PASS', gateSummary: null, reviewHolder: null, needsOwnerReason: null }, [...WIKOVA_SHELL_STEPS]));
    const card = host.querySelector('[data-candidate-id]')!;
    expect(card.getAttribute('data-owner-item-id')).not.toBeNull();
    expect(hostButton(REVIEW.DECLINE_ELLIPSIS)).toBeDefined();
    expect(hostButton(COPY.MERGE_INTO('main'))).toBeDefined();
    expect(host.querySelector('[data-candidate-steps="true"]')).toBeNull();
  });

  it.each([
    ['CONFLICT', 'landing.conflict'],
    ['FAILED', 'landing.error'],
  ] as const)('renders the %s receipt with %s', async (state, slug) => {
    await mount(wikovaCandidate({
      state, gateVerdict: null, gateSummary: null, reviewHolder: null, needsOwnerReason: null,
    }, []));
    const receipt = host.querySelector('.candidate-receipt-card')!;
    expect(receipt.getAttribute('data-help-error')).toBe(slug);
    expect(receipt.querySelector('[data-help-article="when-a-merge-fails"]')).not.toBeNull();
  });

  it('renders landing.checks-failed and names the check that failed', async () => {
    const failed = { ...WIKOVA_SHELL_STEPS[4]!, status: 'FAILED' as const, exitCode: 1 };
    await mount(wikovaCandidate(
      { state: 'FAILED', failureCode: 'SHELL_FAILED', gateVerdict: null, gateSummary: null, reviewHolder: null, needsOwnerReason: null },
      [...WIKOVA_SHELL_STEPS.slice(0, 4), failed],
    ));
    expect(host.querySelector('.candidate-receipt-card')?.getAttribute('data-help-error')).toBe('landing.checks-failed');
    expect(host.querySelector('.candidate-compact-line')?.textContent).toContain('✕ Run native unit and UI tests on iPhone');
    expect(hostButton(COPY.CANCEL)).toBeUndefined();
  });

  it('coordinator handling: why it stopped and Open conversation, no owner buttons', async () => {
    await mount(wikovaCandidate());
    const card = host.querySelector('[data-candidate-id]')!;
    expect(card.getAttribute('data-review-mode')).toBe('coordinator');
    expect(card.textContent).toContain(REVIEW.WHY_IT_STOPPED);
    expect(card.textContent).toContain(`${REVIEW.OPEN_CONVERSATION} ›`);
    expect(hostButton(COPY.MERGE_INTO('main'))).toBeUndefined();
  });

  it('one question: the question line on the card, and Answer › opens the popup at the question', async () => {
    const row = wikovaBoundQuestion();
    await mount(wikovaCandidate(), [row]);
    expect(host.querySelector('[data-review-mode="question"]')).not.toBeNull();
    expect(host.textContent).toContain(row.question!.question);
    expect(host.querySelector('[data-bound-question]')).toBeNull();
    await click(hostButton(`${COMPACT.ANSWER} ›`));
    expect(popup()?.querySelector(`[data-bound-question="${row.itemId}"]`)).not.toBeNull();
  });

  it('landed: the settled summary on one card, and Details opens the full receipt', async () => {
    await mount(wikovaCandidate(
      { state: 'LANDED', gateVerdict: 'PASS', gateSummary: null, reviewHolder: null, needsOwnerReason: null, landedSha: '5be21a0ccccccccc', settledAt: '2026-12-12T02:20:00.000Z' },
      [...WIKOVA_SHELL_STEPS],
    ));
    expect(host.textContent).toContain('6 Shell ✓');
    expect(host.querySelector('[data-stage-strip="true"]')).toBeNull();
    await click(hostButton(`${COPY.DETAILS} ›`));
    expect(popup()?.querySelectorAll('[data-step-kind="SHELL"]').length).toBe(6);
  });
});
