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
import { LandingPanelHost } from '../test/LandingPanelHost';
import { closeLandingPanel } from '../lib/landingPanel';
import { copyText } from '../lib/clipboard';
import { CandidateReceiptCard } from './CandidateReceiptCard';

/**
 * The conversation's landing card is one small card in every state; its details open in the side panel
 * (boards `docs/mocks/landing-card-compact-popup`, owner picks of 2026-12-14: owner buttons stay on the
 * card, a line naming the running check; and `docs/mocks/landing-details-side-panel`).
 */

vi.mock('../api', () => ({ api: vi.fn(), fetchAttachmentObjectUrl: vi.fn() }));
vi.mock('../lib/clipboard', () => ({ copyText: vi.fn(async () => true) }));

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

let redraw: (candidate: ProjectLandingCandidateDto) => Promise<void>;

async function mount(candidate: ProjectLandingCandidateDto, needsYou: ProjectOpenItemRow[] = []): Promise<void> {
  const openItems = { needsYou, withCoordinator: [] };
  const project = { title: 'Wikova', coordinatorSessionId: '35WikovaCoordinator01' };
  apiMock.mockImplementation(async (path: string) => {
    if (path === '/projects/P/open-items') return openItems;
    if (path === '/projects/P') return project;
    if (path.includes('/landing/log')) return { jobId: null, entries: [], nextCursor: null };
    if (path.startsWith('/projects/P/landings?')) return { projectId: 'P', candidates: [candidate] };
    return candidate;
  });
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  qc.setQueryData(['project', 'P', 'open-items'], openItems);
  qc.setQueryData(['project', 'P'], project);
  host = document.createElement('div');
  document.body.appendChild(host);
  root = createRoot(host);
  redraw = async (candidate) => {
    await act(async () => {
      // The card and the panel each read the landing: what the card is handed, the panel's read says too.
      qc.setQueryData(['project-landings', 'P', candidate.id], { projectId: 'P', candidates: [candidate] });
      root!.render(
        <QueryClientProvider client={qc}>
          <MemoryRouter>
            <CandidateReceiptCard candidate={candidate} projectId="P" variant="inline" compact now={WIKOVA_NOW} />
            <LandingPanelHost />
          </MemoryRouter>
        </QueryClientProvider>,
      );
    });
  };
  await redraw(candidate);
}

function panel(): HTMLElement | null {
  return document.body.querySelector<HTMLElement>('.landing-details-panel');
}

function hostButton(label: string): HTMLButtonElement | undefined {
  return [...host.querySelectorAll<HTMLButtonElement>('button')].find((b) => b.textContent?.trim() === label);
}

/** The check rows the panel draws, in order: the fixture's id by name, and the status. */
function rows(within: Element): string[] {
  const id = new Map([...WIKOVA_SHELL_STEPS, wikovaAgentStep()].map((s) => [s.name, s.id]));
  return [...within.querySelectorAll('[data-step-kind]')].map(
    (row) => `${id.get(row.querySelector('.candidate-step-toggle')?.textContent ?? '')} ${row.getAttribute('data-step-status')}`,
  );
}

function toggleIn(within: Element, text: string): HTMLButtonElement | undefined {
  return [...within.querySelectorAll<HTMLButtonElement>('button[aria-expanded]')].find((b) => b.textContent?.trim() === text);
}

function confirmButton(label: string): HTMLButtonElement | undefined {
  return [...document.querySelectorAll<HTMLButtonElement>('.orbit-confirm button')].find((b) => b.textContent?.trim() === label);
}

function cancels(): number {
  return apiMock.mock.calls.filter(([path]) => String(path).endsWith('/cancel')).length;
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
  act(() => { closeLandingPanel(); root?.unmount(); });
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
    expect(panel()).toBeNull();
  });

  it('Details opens the full card in the panel: checks before the review, Cancel landing', async () => {
    await mount(verifying());
    await click(hostButton(`${COPY.DETAILS} ›`));
    const panelEl = panel();
    expect(panelEl).not.toBeNull();
    // Two running and the one waiting have a line each; the four passed share one.
    expect(rows(panelEl!)).toEqual(['s5 RUNNING', 's6 RUNNING', 'a7 PENDING']);
    expect(panelEl!.querySelector('.candidate-section-head')?.textContent).toBe('Checks2 running · 1 waiting · 4 passed');
    const checks = panelEl!.querySelector('[data-details-checks="true"]')!;
    const review = panelEl!.querySelector('[data-policy-turn="1"]')!;
    expect(checks.compareDocumentPosition(review) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(panelEl!.textContent).toContain('Nothing pushed to main');
    expect(panelEl!.querySelector('[data-stage-strip="true"]')).not.toBeNull();
    expect(panelEl!.textContent).toContain(COPY.CANCEL_LANDING);
  });

  it('a click on the card body opens the panel; its own Cancel does not', async () => {
    await mount(verifying());
    await click(hostButton(COPY.CANCEL));
    expect(panel()).toBeNull();
    await click(confirmButton('Keep it running'));

    await click(host.querySelector('.candidate-receipt-title'));
    expect(panel()).not.toBeNull();
  });

  it.each(['card', 'panel'] as const)('Cancel on the %s asks first: keeping it cancels nothing, confirming cancels once', async (where) => {
    await mount(verifying());
    if (where === 'panel') await click(hostButton(`${COPY.DETAILS} ›`));
    const press = () => click(where === 'card'
      ? hostButton(COPY.CANCEL)
      : [...panel()!.querySelectorAll('.candidate-receipt-foot button')].find((b) => b.textContent === COPY.CANCEL_LANDING));

    await press();
    expect(document.querySelector('.orbit-confirm')?.textContent).toContain('nothing is pushed to main');
    await click(confirmButton('Keep it running'));
    expect(document.querySelector('.orbit-confirm')).toBeNull();
    expect(cancels()).toBe(0);

    await press();
    await click(confirmButton(COPY.CANCEL_LANDING));
    expect(cancels()).toBe(1);
    expect(document.querySelector('.orbit-confirm')).toBeNull();
  });

  it('a refused cancel says why in the question, and the question goes when the landing ends', async () => {
    const candidate = verifying();
    await mount(candidate);
    apiMock.mockImplementation(async (path: string) => {
      if (path.endsWith('/cancel')) throw new Error('already pushing');
      return {};
    });
    await click(hostButton(COPY.CANCEL));
    await click(confirmButton(COPY.CANCEL_LANDING));
    expect(document.querySelector('.orbit-confirm')?.textContent).toContain('already pushing');
    await redraw({ ...candidate, state: 'LANDED', gateVerdict: 'PASS', landedSha: '5be21a0ccccccccc' });
    expect(document.querySelector('.orbit-confirm')).toBeNull();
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
    // Beside the title, as on the full card; not a line of its own above it.
    expect(receipt.querySelector('.candidate-receipt-title [data-help-article="when-a-merge-fails"]')).not.toBeNull();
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

  it('one question: the question line on the card, and Answer › opens the panel at the question', async () => {
    const row = wikovaBoundQuestion();
    await mount(wikovaCandidate(), [row]);
    expect(host.querySelector('[data-review-mode="question"]')).not.toBeNull();
    expect(host.textContent).toContain(row.question!.question);
    expect(host.querySelector('[data-bound-question]')).toBeNull();
    await click(hostButton(`${COMPACT.ANSWER} ›`));
    expect(panel()?.querySelector(`[data-bound-question="${row.itemId}"]`)).not.toBeNull();
  });

  it('landed: the settled summary on one card, and Details opens the full receipt', async () => {
    await mount(wikovaCandidate(
      { state: 'LANDED', gateVerdict: 'PASS', gateSummary: null, reviewHolder: null, needsOwnerReason: null, landedSha: '5be21a0ccccccccc', settledAt: '2026-12-12T02:20:00.000Z' },
      [...WIKOVA_SHELL_STEPS],
    ));
    expect(host.textContent).toContain('6 Shell ✓');
    expect(host.querySelector('[data-stage-strip="true"]')).toBeNull();
    await click(hostButton(`${COPY.DETAILS} ›`));
    expect(panel()?.querySelectorAll('[data-step-kind="SHELL"]').length).toBe(6);
  });
  it('details: the passed group opens, and a check opens to why it was planned and its command, line breaks kept', async () => {
    const candidate = verifying();
    const command = 'set -e\nnpm ci\nnpm test';
    candidate.plan!.steps[0] = { ...candidate.plan!.steps[0]!, why: 'Shared code changed.', spec: { kind: 'SHELL', id: 's1', name: 'n', command, why: 'w' } as never };
    await mount(candidate);
    await click(hostButton(`${COPY.DETAILS} ›`));
    const panelEl = panel()!;
    expect(panelEl.textContent).not.toContain('npm ci');
    await click(toggleIn(panelEl, '4 passed'));
    expect(rows(panelEl).length).toBe(7);
    await click(toggleIn(panelEl, WIKOVA_SHELL_STEPS[0]!.name));
    const opened = panelEl.querySelector('[data-step-opened="s1"]')!;
    expect(opened.textContent).toContain('Why: Shared code changed.');
    // Closed, the command is its first line that does work.
    expect(opened.querySelector('.landing-term-toggle')?.textContent).toBe('$npm ci3 lines▸');
    await click(opened.querySelector('.landing-term-toggle'));
    expect([...opened.querySelectorAll('code')].map((line) => line.textContent)).toEqual(command.split('\n'));
    await click(opened.querySelector('[aria-label="Copy command"]'));
    expect(vi.mocked(copyText)).toHaveBeenCalledWith(command);
    expect(opened.querySelector('[aria-label="Copied"]')).not.toBeNull();
  });

  it('details: an opened shell check shows what it printed, and one that has not started does not', async () => {
    const candidate = verifying({ landingSessionId: '35LandingSession0001' });
    candidate.plan!.steps[5] = { ...candidate.plan!.steps[5]!, status: 'PENDING', startedAt: null, integrationJobId: null };
    await mount(candidate);
    await click(hostButton(`${COPY.DETAILS} ›`));
    const panelEl = panel()!;
    await click(toggleIn(panelEl, WIKOVA_SHELL_STEPS[4]!.name));
    expect(panelEl.querySelector('[data-step-opened="s5"] [data-step-output="job-s5"]')).not.toBeNull();
    expect(apiMock.mock.calls.map(([path]) => path)).toContain('/sessions/35LandingSession0001/landing/log?jobId=job-s5');
    await click(toggleIn(panelEl, '2 waiting'));
    await click(toggleIn(panelEl, WIKOVA_SHELL_STEPS[5]!.name));
    expect(panelEl.querySelector('[data-step-opened="s6"]')).not.toBeNull();
    expect(panelEl.querySelector('[data-step-opened="s6"] [data-step-output]')).toBeNull();
  });

  it('details: a check open when it passes stays open under the folded group, and closing the group closes it', async () => {
    const candidate = verifying();
    await mount(candidate);
    await click(hostButton(`${COPY.DETAILS} ›`));
    await click(toggleIn(panel()!, WIKOVA_SHELL_STEPS[4]!.name));
    const steps = candidate.plan!.steps.map((s) => (s.id === 's5' ? WIKOVA_SHELL_STEPS[4]! : s));
    await redraw({ ...candidate, plan: { ...candidate.plan!, steps } });
    const panelEl = panel()!;
    expect(rows(panelEl)).toEqual(['s6 RUNNING', 'a7 PENDING', 's5 PASSED']);
    expect(panelEl.querySelector('[data-step-opened="s5"]')).not.toBeNull();
    await click(toggleIn(panelEl, '5 passed'));
    await click(toggleIn(panelEl, '5 passed'));
    expect(rows(panelEl)).toEqual(['s6 RUNNING', 'a7 PENDING']);
  });

  const tasks = (n: number) => Array.from({ length: n }, (_, i) => ({ id: `00000000-0000-4000-8000-00000000000${i}`, title: `Task ${i + 1}` }));
  const taskLinks = () => [...panel()!.querySelectorAll<HTMLAnchorElement>('[data-landing-task]')];

  it('details: names the tasks between the checks and the review, five and then the rest', async () => {
    await mount(verifying({ sourceTasks: tasks(7) }));
    await click(hostButton(`${COPY.DETAILS} ›`));
    expect(taskLinks().map((a) => a.textContent)).toEqual(['Task 1', 'Task 2', 'Task 3', 'Task 4', 'Task 5']);
    expect(taskLinks()[0]!.getAttribute('href')).toMatch(/^\/tasks\/\w+$/);
    const [checks, list, review] = ['details-checks', 'details-tasks', 'details-review'].map((k) => panel()!.querySelector(`[data-${k}]`)!);
    expect(checks!.compareDocumentPosition(list!) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(list!.compareDocumentPosition(review!) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    await click(toggleIn(panel()!, 'and 2 more'));
    expect(taskLinks().length).toBe(7);
  });

  it('details: a pressed task closes the panel though the page takes the press first; one for a new tab does not', async () => {
    // As lib/taskInPlace does: the press never reaches React.
    const page = (event: Event) => { event.preventDefault(); event.stopPropagation(); };
    document.addEventListener('click', page, true);
    try {
      await mount(verifying({ sourceTasks: tasks(1) }));
      document.removeEventListener('click', page, true);
      await click(hostButton(`${COPY.DETAILS} ›`));
      document.addEventListener('click', page, true);
      const press = (init: MouseEventInit) => act(async () => {
        taskLinks()[0]!.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true, ...init }));
        await new Promise((resolve) => setTimeout(resolve, 20));
      });
      await press({ ctrlKey: true });
      expect(panel()).not.toBeNull();
      await press({});
      expect(panel()).toBeNull();
    } finally {
      document.removeEventListener('click', page, true);
    }
  });

  it('details: an older server that names no tasks draws no list', async () => {
    await mount(verifying());
    await click(hostButton(`${COPY.DETAILS} ›`));
    expect(panel()!.querySelector('[data-details-tasks]')).toBeNull();
  });

  it('details: the findings stay folded behind their count, and open whole with their lead in bold', async () => {
    const candidate = verifying();
    candidate.plan!.staticDiffFindings = ['LOCK SAFETY, for the deploy: a plain CREATE INDEX.', 'Nothing else changed.'];
    await mount(candidate);
    await click(hostButton(`${COPY.DETAILS} ›`));
    const panelEl = panel()!;
    expect(panelEl.textContent).not.toContain('LOCK SAFETY');
    await click(toggleIn(panelEl, 'Show full review · 2 findings'));
    const items = [...panelEl.querySelectorAll('.candidate-review-findings > li')];
    expect(items.map((li) => li.textContent)).toEqual(candidate.plan!.staticDiffFindings);
    expect(items.map((li) => li.querySelector('strong')?.textContent ?? null)).toEqual(['LOCK SAFETY, for the deploy:', null]);
    expect(toggleIn(panelEl, 'Show less')).toBeDefined();
  });

  it('details: a failed check comes first with what it said, without a press', async () => {
    const failed = { ...WIKOVA_SHELL_STEPS[4]!, status: 'FAILED' as const, exitCode: 1, summary: 'Expected 42, received 41' };
    await mount(wikovaCandidate(
      { state: 'FAILED', failureCode: 'SHELL_FAILED', gateVerdict: null, gateSummary: null, reviewHolder: null, needsOwnerReason: null },
      [...WIKOVA_SHELL_STEPS.slice(0, 4), failed, wikovaAgentStep('SKIPPED_UPSTREAM_FAIL', '')],
    ));
    await click(hostButton(`${COPY.DETAILS} ›`));
    const panelEl = panel()!;
    expect(rows(panelEl)).toEqual(['s5 FAILED', 'a7 SKIPPED_UPSTREAM_FAIL']);
    expect(panelEl.querySelector('.candidate-section-head')?.textContent).toBe('Checks1 failed · 1 never ran · 4 passed');
    expect(panelEl.querySelector('[data-step-status="FAILED"] .is-error')?.textContent).toBe('Expected 42, received 41');
  });

  it('details: while the merge itself runs, it does not say nothing was pushed', async () => {
    await mount(wikovaCandidate(
      { state: 'LANDING', gateVerdict: 'PASS', gateSummary: null, reviewHolder: null, needsOwnerReason: null, currentJobId: 'j', currentJobState: 'RUNNING' },
      [...WIKOVA_SHELL_STEPS],
    ));
    await click(hostButton(`${COPY.DETAILS} ›`));
    expect(panel()!.textContent).not.toContain('Nothing pushed');
  });
});
