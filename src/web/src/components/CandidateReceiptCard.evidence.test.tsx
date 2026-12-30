// @vitest-environment jsdom
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { MemoryRouter } from 'react-router-dom';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import type { ProjectLandingCandidateDto, ProjectLandingPlanStepDto } from '@orbit/shared';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { api, fetchAttachment } from '../api';
import { OWNER_REVIEW_LANDING_COPY as REVIEW } from '../lib/landingPolicy';
import { WIKOVA_NOW, WIKOVA_SHELL_STEPS, wikovaAgentStep, wikovaCandidate } from '../test/landingCandidateFixtures';
import { CandidateReceiptCard } from './CandidateReceiptCard';

/**
 * The landing card's step evidence in the owner's views (the coordinator conversation's inline card and
 * the project side panel's window card), after the 2026-12-14 report: a check the verifier could not run
 * drew its raw note twice, as two grey tiles with made-up file names.
 *  1. A check left without a result that is not the owner's to decide draws one line, its note behind a
 *     disclosure, no "Needs a decision" cue and no evidence cards: while the candidate still verifies in a
 *     project with a coordinator ("… yet"), and once the coordinator holds it ("… is handling it"). The
 *     owner holding it, or a project with no coordinator, keeps the full note and the cue.
 *  2. Entries of one step with the same text draw as one card.
 *  3. A file that is not stored, or is not an image, draws no tile and no file-name placeholder.
 */

vi.mock('../api', () => ({ api: vi.fn(), fetchAttachment: vi.fn() }));

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
globalThis.ResizeObserver ??= class { observe() {} unobserve() {} disconnect() {} } as unknown as typeof ResizeObserver;

const apiMock = vi.mocked(api);
const fetchMock = vi.mocked(fetchAttachment);
let root: Root | null = null;
let host: HTMLElement;

const COULD_NOT_RUN =
  'This verifier could not run the step, so the step has no result for the candidate. The LANDING_VERIFIER '
  + 'session has no delegate tool (403 LANDING_SESSION_TOOL_FORBIDDEN). Run the uploaded script '
  + '35ELAIXBCx6wjF3Nadk3K (mac-verify.sh) on orbit-ws05.';

/** Stored files by id: an image, a shell script; anything else answers 404. */
const STORED: Record<string, { mime: string; fileName: string }> = {
  img1: { mime: 'image/png', fileName: 'ipad-home.png' },
  img2: { mime: 'image/png', fileName: 'ipad-settings.png' },
  script: { mime: 'text/x-sh', fileName: 'mac-verify.sh' },
};

function withEvidence(step: ProjectLandingPlanStepDto, evidenceFileIds: string[]): ProjectLandingPlanStepDto {
  return { ...step, evidenceFileIds };
}

function macCheck(status: ProjectLandingPlanStepDto['status'] = 'NEEDS_OWNER'): ProjectLandingPlanStepDto {
  return withEvidence(
    { ...wikovaAgentStep(status, COULD_NOT_RUN), name: 'OrbitKit/OrbitApp/iOS build on orbit-ws05' },
    ['script', 'gone'],
  );
}

async function mount(
  candidate: ProjectLandingCandidateDto,
  variant: 'inline' | 'window' = 'inline',
  { coordinator = true }: { coordinator?: boolean } = {},
): Promise<void> {
  const project = { title: 'Autonomous Agent-First Wiki Maintenance', coordinatorSessionId: coordinator ? 'coord' : null };
  const openItems = { needsYou: [], withCoordinator: [] };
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
          <CandidateReceiptCard candidate={candidate} projectId="P" variant={variant} now={WIKOVA_NOW} />
        </MemoryRouter>
      </QueryClientProvider>,
    );
  });
  // Let every evidence fetch settle.
  await act(async () => {
    await new Promise((resolve) => setTimeout(resolve, 0));
  });
}

beforeEach(() => {
  apiMock.mockReset();
  fetchMock.mockReset();
  fetchMock.mockImplementation(async (id: string) => {
    const stored = STORED[id];
    if (!stored) throw new Error('404 Not Found');
    return { blob: new Blob(['x'], { type: stored.mime }), mime: stored.mime, fileName: stored.fileName };
  });
  let n = 0;
  URL.createObjectURL = vi.fn(() => `blob:evidence-${(n += 1)}`);
  URL.revokeObjectURL = vi.fn();
});

afterEach(() => {
  act(() => root?.unmount());
  root = null;
  document.body.innerHTML = '';
});

function noteRow(): Element | null {
  return host.querySelector('[data-step-kind="AGENT_CHECK"][data-step-status="NEEDS_OWNER"]');
}

const VERIFYING = { state: 'VERIFYING', reviewHolder: null, gateVerdict: null, gateSummary: null } as const;

function expectNoOwnerCue(row: Element | null): void {
  expect(row?.querySelector('.candidate-decision-chip')).toBeNull();
  expect(row?.classList.contains('is-needs-decision')).toBe(false);
  expect(row?.querySelector(`[aria-label="${REVIEW.NEEDS_A_DECISION}"]`)).toBeNull();
  expect(row?.textContent).not.toContain(REVIEW.NEEDS_A_DECISION);
}

describe('1 · a check the verifier could not run', () => {
  it.each([
    ['inline card, in flight, project has a coordinator', 'inline', VERIFYING, REVIEW.NO_RESULT_YET],
    ['side panel, in flight, project has a coordinator', 'window', VERIFYING, REVIEW.NO_RESULT_YET],
    ['inline card, coordinator holds it', 'inline', { reviewHolder: 'COORDINATOR', gateSummary: null }, REVIEW.NO_RESULT_COORDINATOR_HANDLES],
    ['side panel, coordinator holds it', 'window', { reviewHolder: 'COORDINATOR', gateSummary: null }, REVIEW.NO_RESULT_COORDINATOR_HANDLES],
  ] as const)('%s: one line, no "Needs a decision" cue, the note behind a disclosure, no evidence cards', async (_name, variant, over, line) => {
    await mount(wikovaCandidate(over as Partial<ProjectLandingCandidateDto>, [...WIKOVA_SHELL_STEPS, macCheck()]), variant);
    const row = noteRow();
    expect(row?.querySelector('.candidate-step-sub')?.textContent).toBe(line);
    expectNoOwnerCue(row);
    const note = row?.querySelector<HTMLDetailsElement>('details[data-verifier-note]');
    expect(note?.open).toBe(false);
    expect(note?.querySelector('summary')?.textContent).toBe(REVIEW.VERIFIER_NOTE);
    expect(note?.textContent).toContain(COULD_NOT_RUN);
    // The note appears only inside the disclosure: no evidence card, no other copy of it.
    expect(host.querySelector('[data-evidence-strip]')).toBeNull();
    expect(host.querySelectorAll('.candidate-evidence-tile')).toHaveLength(0);
    expect(host.textContent!.split('LANDING_SESSION_TOOL_FORBIDDEN')).toHaveLength(2);
    // Its files are not even fetched for the owner's view.
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it.each([
    ['inline card, owner holds it', 'inline', { reviewHolder: 'OWNER', needsOwnerReason: 'OWNER_JUDGMENT' }, true],
    ['side panel, owner holds it', 'window', { reviewHolder: 'OWNER', needsOwnerReason: 'OWNER_JUDGMENT' }, true],
    ['inline card, no holder at AWAITING_OWNER', 'inline', { reviewHolder: null }, true],
    ['side panel, no holder at AWAITING_OWNER', 'window', { reviewHolder: null }, true],
    ['inline card, in flight, project has no coordinator', 'inline', VERIFYING, false],
    ['side panel, in flight, project has no coordinator', 'window', VERIFYING, false],
    ['inline card, owner holds it, project has no coordinator', 'inline', { reviewHolder: 'OWNER' }, false],
    ['side panel, owner holds it, project has no coordinator', 'window', { reviewHolder: 'OWNER' }, false],
  ] as const)('%s: the full note and the "Needs a decision" pill', async (_name, variant, over, coordinator) => {
    await mount(wikovaCandidate(over as Partial<ProjectLandingCandidateDto>, [...WIKOVA_SHELL_STEPS, macCheck()]), variant, { coordinator });
    const row = noteRow();
    expect(row?.querySelector('.candidate-step-sub')?.textContent).toBe(COULD_NOT_RUN);
    expect(row?.querySelector('.candidate-decision-chip')?.textContent).toBe(REVIEW.NEEDS_A_DECISION);
    expect(row?.classList.contains('is-needs-decision')).toBe(true);
    expect(row?.querySelector('details[data-verifier-note]')).toBeNull();
    expect(host.textContent).not.toContain(REVIEW.NO_RESULT_YET);
    expect(host.textContent).not.toContain(REVIEW.NO_RESULT_COORDINATOR_HANDLES);
  });

  it('"Why it stopped" keeps only the first sentence of the note when the coordinator holds it', async () => {
    await mount(wikovaCandidate({ reviewHolder: 'COORDINATOR', gateSummary: null }, [...WIKOVA_SHELL_STEPS, macCheck()]));
    expect(host.querySelector('[data-why-it-stopped]')?.textContent).toBe(
      `${REVIEW.WHY_IT_STOPPED} This verifier could not run the step, so the step has no result for the candidate`,
    );
  });

});

describe('2 · entries of one step with the same text', () => {
  it('draw as one card', async () => {
    const passed = withEvidence(
      { ...wikovaAgentStep('PASSED', 'Home and settings render on iPad.'), name: 'iPad visual check' },
      ['img1', 'img2', 'img1'],
    );
    await mount(wikovaCandidate({ state: 'VERIFYING', reviewHolder: null, gateVerdict: null, gateSummary: null }, [passed]));
    const tiles = host.querySelectorAll('.candidate-evidence-tile');
    expect(tiles).toHaveLength(1);
    expect(tiles[0]!.querySelectorAll('.candidate-evidence-caption')).toHaveLength(1);
    expect(tiles[0]!.querySelector('.candidate-evidence-caption')?.textContent).toBe('Home and settings render on iPad.');
    expect(tiles[0]!.querySelector('.candidate-evidence-name')?.textContent).toBe('ipad-home.png +1');
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });
});

describe('3 · only stored images draw a tile', () => {
  it.each([
    ['no stored file', ['gone']],
    ['not an image', ['script']],
    ['neither', ['script', 'gone']],
  ])('%s: no tile, no file-name placeholder', async (_name, ids) => {
    const passed = withEvidence({ ...wikovaAgentStep('PASSED', 'Looked fine.'), name: 'Mac check' }, ids);
    await mount(wikovaCandidate({ state: 'VERIFYING', reviewHolder: null, gateVerdict: null, gateSummary: null }, [passed]));
    expect(host.querySelector('[data-evidence-strip]')).toBeNull();
    expect(host.querySelector('img')).toBeNull();
    expect(host.textContent).not.toMatch(/mac-check-\d\.png|mac-verify\.sh|evidence-\d\.png/);
  });

  it('a stored image draws its thumbnail under its stored name; a missing sibling adds nothing', async () => {
    const passed = withEvidence({ ...wikovaAgentStep('PASSED', 'Looked fine.'), name: 'Mac check' }, ['gone', 'img1']);
    await mount(wikovaCandidate({ state: 'VERIFYING', reviewHolder: null, gateVerdict: null, gateSummary: null }, [passed]));
    const tiles = host.querySelectorAll('.candidate-evidence-tile');
    expect(tiles).toHaveLength(1);
    expect(tiles[0]!.querySelector('img')?.getAttribute('src')).toBe('blob:evidence-1');
    expect(tiles[0]!.querySelector('.candidate-evidence-name')?.textContent).toBe('ipad-home.png');
  });
});

describe('4 · long step summaries do not stretch evidence tiles', () => {
  it('sets the full caption as title and clamps .candidate-evidence-caption to two lines in CSS', async () => {
    const longReport = 'Ran candidate f67bc65 on this Linux host (not a sandbox): '.repeat(12).trim();
    const passed = withEvidence({ ...wikovaAgentStep('PASSED', longReport), name: 'Browser visual check' }, ['img1', 'img2']);
    await mount(wikovaCandidate({ state: 'VERIFYING', reviewHolder: null, gateVerdict: null, gateSummary: null }, [passed]));

    const caption = host.querySelector<HTMLElement>('.candidate-evidence-caption');
    expect(caption?.textContent).toBe(longReport);
    expect(caption?.getAttribute('title')).toBe(longReport);

    const css = readFileSync(resolve(import.meta.dirname, 'LandingPolicy.css'), 'utf8');
    const captionRule = /\.candidate-evidence-caption\s*\{([^}]*)\}/.exec(css)?.[1] ?? '';
    expect(captionRule).toMatch(/-webkit-line-clamp:\s*2/);
    expect(captionRule).toMatch(/overflow:\s*hidden/);

    const tileRule = /\.candidate-evidence-tile\s*\{([^}]*)\}/.exec(css)?.[1] ?? '';
    expect(tileRule).toMatch(/min-width:\s*0/);

    // The viewer names the picture, and keeps the summary to a line of its own (ImagePreview.test.tsx opens it in full).
    await act(async () => host.querySelector<HTMLButtonElement>('.candidate-evidence-tile')!.click());
    expect(document.querySelector('.orbit-image-preview-name')?.textContent).toBe('ipad-home.png');
    expect(document.querySelector('.orbit-image-preview-report-line')?.textContent).toBe(longReport);
  });
});
