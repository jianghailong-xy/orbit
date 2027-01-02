// @vitest-environment jsdom
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { act, type JSX } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { MemoryRouter } from 'react-router-dom';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import type { ProjectLandingCandidateDto, ProjectLandingPlanStepDto } from '@orbit/shared';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { api, fetchAttachment } from '../api';
import { OWNER_REVIEW_LANDING_COPY as REVIEW } from '../lib/landingPolicy';
import { WIKOVA_NOW, WIKOVA_SHELL_STEPS, wikovaAgentStep, wikovaCandidate } from '../test/landingCandidateFixtures';
import { closeLandingPanel } from '../lib/landingPanel';
import { LandingPanelHost } from '../test/LandingPanelHost';
import { CandidateReceiptCard } from './CandidateReceiptCard';
import { InlineLandingCard } from './InlineLandingCard';
import { ProjectMergeStrip } from './ProjectMergeStrip';

/**
 * The landing card's step evidence in the owner's views (the coordinator conversation's inline card and
 * the project side panel's window card), after the 2026-12-14 report: a check the verifier could not run
 * drew its raw note twice, as two grey tiles with made-up file names.
 *  1. A check left without a result that is not the owner's to decide draws one line, its note behind a
 *     disclosure, no "Needs a decision" cue and no evidence cards: while the candidate still verifies in a
 *     project with a coordinator ("… yet"), and once the coordinator holds it ("… is handling it"). The
 *     owner holding it, or a project with no coordinator, keeps the full note and the cue.
 *  2. The files of one step draw as one row, each once (board docs/mocks/landing-card-screenshots).
 *  3. A file that is not stored, or is not an image, is not drawn or counted.
 *  4. A place is held while its file loads and when it fails to, with a way to try again.
 *  5. A long conclusion opens in place.
 *  6. The viewer opens on the picture pressed and goes through every check's.
 *  7. The conversation's compact card draws the rows itself; the project column's does not.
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
  { coordinator = true, card }: { coordinator?: boolean; card?: JSX.Element } = {},
): Promise<void> {
  const project = { title: 'Autonomous Agent-First Wiki Maintenance', coordinatorSessionId: coordinator ? 'coord' : null };
  const openItems = { needsYou: [], withCoordinator: [] };
  apiMock.mockImplementation(async (path: string) => {
    if (path === '/projects/P/open-items') return openItems;
    if (path === '/projects/P') return project;
    if (path.startsWith('/projects/P/landings?')) return { projectId: 'P', candidates: [candidate] };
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
          {card ?? <CandidateReceiptCard candidate={candidate} projectId="P" variant={variant} now={WIKOVA_NOW} />}
          <LandingPanelHost />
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
    if (!stored) throw Object.assign(new Error('404 Not Found'), { status: 404 });
    return { blob: new Blob(['x'], { type: stored.mime }), mime: stored.mime, fileName: stored.fileName };
  });
  let n = 0;
  URL.createObjectURL = vi.fn(() => `blob:evidence-${(n += 1)}`);
  URL.revokeObjectURL = vi.fn();
});

afterEach(() => {
  act(() => { closeLandingPanel(); root?.unmount(); });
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
    expect(host.querySelectorAll('.candidate-shot')).toHaveLength(0);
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

const QUIET = { state: 'VERIFYING', reviewHolder: null, gateVerdict: null, gateSummary: null } as const;

/** A check named `name` that attached `files`. */
function check(name: string, status: ProjectLandingPlanStepDto['status'], files: string[], summary = `${name} is fine.`): ProjectLandingPlanStepDto {
  return withEvidence({ ...wikovaAgentStep(status, summary), id: name, name }, files);
}

const mountChecks = (...steps: ProjectLandingPlanStepDto[]) => mount(wikovaCandidate(QUIET, steps));
const rows = () => [...host.querySelectorAll<HTMLElement>('.candidate-shots-row')];
const heads = () => rows().map((row) => row.querySelector('.candidate-shots-head')!.textContent!.trim());
const shots = () => [...host.querySelectorAll<HTMLButtonElement>('.candidate-shot')];
const states = () => shots().map((shot) => shot.dataset.evidenceState);
const viewer = () => document.querySelector<HTMLElement>('.orbit-image-preview');
const viewed = () => ({
  src: viewer()!.querySelector('.orbit-image-preview-img')?.getAttribute('src') ?? null,
  position: viewer()!.querySelector('.orbit-image-preview-progress')?.textContent,
  name: viewer()!.querySelector('.orbit-image-preview-name')?.textContent?.trim(),
  conclusion: viewer()!.querySelector('.orbit-image-preview-report-line')?.textContent,
});
const press = (target: Element | null | undefined) => act(async () => {
  (target as HTMLElement).click();
  await new Promise((resolve) => setTimeout(resolve, 0));
});
const image = (id: string) => ({ blob: new Blob([id], { type: 'image/png' }), mime: 'image/png', fileName: `${id}.png` });

describe('2 · one row per check', () => {
  beforeEach(() => fetchMock.mockImplementation(async (id: string) => image(id)));

  it.each([
    [1, '1 screenshot', 1, null],
    [3, '3 screenshots', 3, null],
    [5, '5 screenshots', 3, '+2'],
  ])('%i attached: "%s", %i places, %s on the third', async (count, total, places, more) => {
    await mountChecks(check('Phone', 'PASSED', Array.from({ length: count }, (_, at) => `p${at}`)));
    expect(heads()).toEqual([`Phone ${total}`]);
    expect(shots()).toHaveLength(places);
    expect(shots().map((shot) => shot.textContent).filter(Boolean)).toEqual(more ? [more] : []);
    expect(shots()[0]!.getAttribute('aria-label')).toBe(`Phone: screenshot 1 of ${count}`);
    expect(host.textContent).not.toMatch(/Screenshot \+|\.png/);
  });

  it('counts and loads a file listed twice once', async () => {
    await mountChecks(check('iPad', 'PASSED', ['a', 'b', 'a']));
    expect(heads()).toEqual(['iPad 2 screenshots']);
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it('puts failed checks first, in red, then those that need a decision, then the rest', async () => {
    const steps = [check('One', 'PASSED', ['a']), check('Two', 'INCONCLUSIVE', ['b']), check('Three', 'FAILED', ['c']), check('Four', 'FAILED', ['d'])];
    await mount(wikovaCandidate(QUIET, steps), 'inline', { coordinator: false });
    expect(heads().map((head) => head.split(' ')[0])).toEqual(['Three', 'Four', '◆', 'One']);
    expect(rows().map((row) => row.classList.contains('is-failed'))).toEqual([true, true, false, false]);
    expect(rows()[0]!.querySelector('.candidate-step-glyph')!.getAttribute('aria-label')).toBe('Failed');
  });

  it('shows a picture that is alone and taller than wide whole', async () => {
    const proto = HTMLImageElement.prototype as unknown as { decode?: () => Promise<void> };
    proto.decode = async () => {};
    const height = vi.spyOn(HTMLImageElement.prototype, 'naturalHeight', 'get').mockReturnValue(852);
    try {
      await mountChecks(check('Alone', 'PASSED', ['a']), check('Pair', 'PASSED', ['b', 'c']));
      expect(shots().map((shot) => shot.classList.contains('is-whole'))).toEqual([true, false, false]);
    } finally {
      height.mockRestore();
      delete proto.decode;
    }
  });
});

describe('3 · a file that is not a picture', () => {
  it.each([
    ['never stored (404)', ['gone']],
    ['not an image', ['script']],
    ['neither', ['script', 'gone']],
  ])('%s: no row', async (_name, ids) => {
    await mountChecks(check('Mac', 'PASSED', ids));
    expect(host.querySelector('[data-evidence-strip]')).toBeNull();
    expect(host.querySelector('img')).toBeNull();
  });

  it('is not drawn or counted beside pictures, in the row or the viewer', async () => {
    await mountChecks(check('Mac', 'PASSED', ['gone', 'img1', 'script', 'img2']));
    expect(heads()).toEqual(['Mac 2 screenshots']);
    expect(shots().map((shot) => shot.dataset.evidenceFile)).toEqual(['img1', 'img2']);
    await press(shots()[1]);
    expect(viewed().position).toBe('2 / 2');
  });
});

describe('4 · loading and failed places', () => {
  it('holds every place, with the total and +N, while files load, and drops one that is not an image', async () => {
    const answers = new Map<string, (value: Awaited<ReturnType<typeof fetchAttachment>>) => void>();
    fetchMock.mockImplementation((id: string) => new Promise((resolve) => { answers.set(id, resolve); }));
    await mountChecks(check('Phone', 'PASSED', ['a', 'b', 'c', 'd', 'e']));
    expect(heads()).toEqual(['Phone 5 screenshots']);
    expect(states()).toEqual(['loading', 'loading', 'loading']);
    expect(shots().map((shot) => shot.getAttribute('aria-busy'))).toEqual(['true', 'true', 'true']);
    expect(shots()[2]!.textContent).toBe('+2');
    const places = host.querySelector('.candidate-shots-places')!.className;
    // Open on the second while the first is still unknown: it stays on the second when the first leaves.
    await press(shots()[1]);
    expect(viewed()).toMatchObject({ src: null, position: '2 / 5' });
    await act(async () => {
      for (const id of ['b', 'c', 'd', 'e']) answers.get(id)!(image(id));
      await new Promise((resolve) => setTimeout(resolve, 0));
    });
    expect(states()).toEqual(['loading', 'image', 'image']);
    expect(host.querySelector('.candidate-shots-places')!.className).toBe(places);
    await act(async () => {
      answers.get('a')!({ blob: new Blob(['x']), mime: 'text/plain', fileName: 'a.txt' });
      await new Promise((resolve) => setTimeout(resolve, 0));
    });
    expect(heads()).toEqual(['Phone 4 screenshots']);
    expect(viewed()).toMatchObject({ src: shots()[0]!.querySelector('img')!.getAttribute('src'), position: '1 / 4' });
  });

  it('keeps and counts a picture that failed, and Retry in its place loads it', async () => {
    let offline = true;
    fetchMock.mockImplementation(async (id: string) => {
      if (id === 'b' && offline) throw new TypeError('Failed to fetch');
      return image(id);
    });
    await mountChecks(check('Phone', 'PASSED', ['a', 'b', 'c']));
    expect(heads()).toEqual(['Phone 3 screenshots']);
    expect(states()).toEqual(['image', 'failed', 'image']);
    expect(shots()[1]!.textContent).toBe("Couldn't load the picture.Retry");
    expect(shots()[1]!.getAttribute('aria-label')).toBe('Retry opening Phone: screenshot 2 of 3');
    // Still offline: it fails again and stays.
    await press(shots()[1]);
    expect(states()).toEqual(['image', 'failed', 'image']);
    offline = false;
    await press(shots()[1]);
    expect(states()).toEqual(['image', 'image', 'image']);
    expect(heads()).toEqual(['Phone 3 screenshots']);
    expect(viewer()).toBeNull();
  });

  it('+N moves to a pill on a failed third place', async () => {
    fetchMock.mockImplementation(async (id: string) => {
      if (id === 'c') throw Object.assign(new Error('attachment c: 500'), { status: 500 });
      return image(id);
    });
    await mountChecks(check('Phone', 'PASSED', ['a', 'b', 'c', 'd', 'e']));
    expect(heads()).toEqual(['Phone 5 screenshots']);
    expect(shots()[2]!.querySelector('.candidate-shot-pill')?.textContent).toBe('+2');
    expect(shots()[2]!.querySelector('.candidate-shot-hidden')).toBeNull();
  });

  it('counts an image the browser cannot read as failed', async () => {
    const proto = HTMLImageElement.prototype as unknown as { decode?: () => Promise<void> };
    proto.decode = async () => { throw new DOMException('The source image cannot be decoded.', 'EncodingError'); };
    try {
      await mountChecks(check('Phone', 'PASSED', ['img1']));
      expect(states()).toEqual(['failed']);
      expect(heads()).toEqual(['Phone 1 screenshot']);
    } finally {
      delete proto.decode;
    }
  });

  it('the viewer says so too, and its Retry shows the picture', async () => {
    let offline = true;
    fetchMock.mockImplementation(async (id: string) => {
      if (id === 'b' && offline) throw new TypeError('Failed to fetch');
      return image(id);
    });
    await mountChecks(check('Phone', 'PASSED', ['a', 'b']));
    await press(shots()[0]);
    await press(viewer()!.querySelector('[aria-label="Next image"]'));
    expect(viewed()).toMatchObject({ src: null, position: '2 / 2', name: 'Phone' });
    expect(viewer()!.querySelector('.orbit-image-preview-actions')).toBeNull();
    const retry = viewer()!.querySelector('.candidate-shot-stage button')!;
    expect(viewer()!.querySelector('.candidate-shot-stage')!.textContent).toBe("Couldn't load the picture.Retry");
    offline = false;
    await press(retry);
    expect(viewed().src).toBe(shots()[1]!.querySelector('img')!.getAttribute('src'));
    expect(viewer()!.contains(document.activeElement)).toBe(true);
  });
});

describe('5 · the conclusion', () => {
  const LONG = 'Ran candidate f67bc65 on this Linux host (not a sandbox): '.repeat(12).trim();

  it('opens in place and closes again, only when two lines cut it', async () => {
    const height = vi.spyOn(Element.prototype, 'scrollHeight', 'get').mockImplementation(function (this: Element) {
      return this.textContent === LONG ? 200 : 0;
    });
    try {
      await mountChecks(check('Phone', 'FAILED', ['img1'], LONG), check('Mac', 'PASSED', ['img2']));
      expect(rows()[1]!.querySelector('.candidate-shots-more')).toBeNull();
      const text = rows()[0]!.querySelector('.candidate-shots-text')!;
      const more = rows()[0]!.querySelector('.candidate-shots-more')!;
      expect(text.textContent).toBe(LONG);
      expect([more.textContent, more.getAttribute('aria-expanded'), more.getAttribute('aria-label')])
        .toEqual(['Show more', 'false', 'Show more of the conclusion of Phone']);
      expect(text.classList.contains('is-cut')).toBe(true);
      await press(more);
      expect(text.classList.contains('is-cut')).toBe(false);
      expect([more.textContent, more.getAttribute('aria-expanded'), more.getAttribute('aria-label')])
        .toEqual(['Show less', 'true', 'Show less of the conclusion of Phone']);
      await press(more);
      expect(text.classList.contains('is-cut')).toBe(true);
    } finally {
      height.mockRestore();
    }
  });

  it('is cut to two lines in CSS', () => {
    const css = readFileSync(resolve(import.meta.dirname, 'LandingPolicy.css'), 'utf8');
    const rule = /\.candidate-shots-text\.is-cut\s*\{([^}]*)\}/.exec(css)?.[1] ?? '';
    expect(rule).toMatch(/-webkit-line-clamp:\s*2/);
    expect(rule).toMatch(/overflow:\s*hidden/);
  });
});

describe('6 · the viewer', () => {
  beforeEach(() => fetchMock.mockImplementation(async (id: string) => image(id)));

  it('opens on the picture pressed, and goes through both checks with each one\'s name and conclusion', async () => {
    // Drawn failed first, so the viewer's order is the rows', not the plan's.
    await mountChecks(check('Projects', 'PASSED', ['d', 'e'], 'Rows line up.'), check('Settings', 'FAILED', ['a', 'b', 'c'], 'Save is cut off.'));
    const src = shots().map((shot) => shot.querySelector('img')!.getAttribute('src'));
    const settings = { name: 'Settings', conclusion: 'Save is cut off.' };
    const projects = { name: 'Projects', conclusion: 'Rows line up.' };
    await press(shots()[1]);
    expect(viewed()).toEqual({ src: src[1], position: '2 / 5', ...settings });
    expect(viewer()!.querySelector('.orbit-image-preview-progress')!.getAttribute('aria-label')).toBe('Image 2 of 5');
    const next = () => press(viewer()!.querySelector('[aria-label="Next image"]'));
    await next();
    expect(viewed()).toEqual({ src: src[2], position: '3 / 5', ...settings });
    await next();
    expect(viewed()).toEqual({ src: src[3], position: '4 / 5', ...projects });
    await next();
    expect(viewed()).toEqual({ src: src[4], position: '5 / 5', ...projects });
    await press(viewer()!.querySelector('[aria-label="Previous image"]'));
    await press(viewer()!.querySelector('[aria-label="Previous image"]'));
    expect(viewed()).toEqual({ src: src[2], position: '3 / 5', ...settings });
  });

  it('+N opens the third picture, and the ones it hides are in the viewer', async () => {
    await mountChecks(check('Phone', 'PASSED', ['a', 'b', 'c', 'd', 'e']));
    await press(shots()[2]);
    expect(viewed().position).toBe('3 / 5');
    await press(viewer()!.querySelector('[aria-label="Next image"]'));
    expect(viewed().position).toBe('4 / 5');
    expect(viewed().src).toMatch(/^blob:/);
  });
});

describe('7 · the compact card', () => {
  beforeEach(() => fetchMock.mockImplementation(async (id: string) => image(id)));

  const inConversation = (candidate: ProjectLandingCandidateDto) => mount(candidate, 'inline', {
    card: <InlineLandingCard projectId="P" candidateId={candidate.id} initialCandidate={candidate} />,
  });
  const card = () => host.querySelector<HTMLElement>('.candidate-receipt-card.is-compact-card')!;
  const details = () => document.querySelector('.landing-details-panel');
  const three = () => check('Phone', 'PASSED', ['a', 'b', 'c']);

  it.each([
    ['verifying', QUIET],
    ['with the coordinator', { reviewHolder: 'COORDINATOR' }],
    ['ready to merge', { reviewHolder: 'OWNER' }],
    ['failed', { ...QUIET, state: 'FAILED' }],
    ['declined', { ...QUIET, state: 'DECLINED' }],
    ['landed', { ...QUIET, state: 'LANDED' }],
  ] as const)('in a conversation, %s: the rows are on the card, under its action line', async (_name, over) => {
    await inConversation(wikovaCandidate(over as Partial<ProjectLandingCandidateDto>, [three()]));
    expect(heads()).toEqual(['Phone 3 screenshots']);
    expect(card().querySelector('.candidate-receipt-foot')!.nextElementSibling).toBe(card().querySelector('.candidate-shots'));
    expect(details()).toBeNull();
  });

  it('one press on the second of three opens the viewer there, and nothing pressed in it opens Details', async () => {
    await inConversation(wikovaCandidate(QUIET, [three()]));
    await press(shots()[1]);
    expect(viewed()).toMatchObject({ src: shots()[1]!.querySelector('img')!.getAttribute('src'), position: '2 / 3', name: 'Phone' });
    await press(viewer()!.querySelector('[aria-label="Next image"]'));
    expect(viewed().position).toBe('3 / 3');
    await press(viewer()!.querySelector('.orbit-image-preview-report-line'));
    await press(viewer()!.querySelector('.orbit-image-preview-mask'));
    expect(details()).toBeNull();
  });

  it('Retry, Show more and the rest of a row do not open Details; the summary does, and Details has its own rows', async () => {
    let offline = true;
    fetchMock.mockImplementation(async (id: string) => {
      if (id === 'b' && offline) throw new TypeError('Failed to fetch');
      return image(id);
    });
    const height = vi.spyOn(Element.prototype, 'scrollHeight', 'get').mockReturnValue(200);
    try {
      await inConversation(wikovaCandidate(QUIET, [three()]));
      expect(states()).toEqual(['image', 'failed', 'image']);
      offline = false;
      await press(shots()[1]);
      expect(states()).toEqual(['image', 'image', 'image']);
      const more = card().querySelector('.candidate-shots-more')!;
      await press(more);
      expect(more.getAttribute('aria-expanded')).toBe('true');
      await press(card().querySelector('.candidate-shots-text'));
      expect(details()).toBeNull();
      await press(card().querySelector('.candidate-receipt-head'));
      expect(details()!.querySelectorAll('.candidate-shots-row')).toHaveLength(1);
    } finally {
      height.mockRestore();
    }
  });

  it('without screenshots, or once a newer landing took over, draws no rows', async () => {
    await inConversation(wikovaCandidate(QUIET, [check('Phone', 'PASSED', [])]));
    expect(card().lastElementChild!.className).toBe('candidate-receipt-foot');
    act(() => root?.unmount());
    await inConversation(wikovaCandidate({ ...QUIET, state: 'SUPERSEDED' }, [three()]));
    expect(card().dataset.movedOn).toBe('true');
    expect(shots()).toHaveLength(0);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('in the project column stays without them; Details has them', async () => {
    await mount(wikovaCandidate(QUIET, [three()]), 'inline', { card: <ProjectMergeStrip projectId="P" onOpenCoordinator={null} /> });
    expect(card().lastElementChild!.className).toBe('candidate-receipt-foot');
    expect(shots()).toHaveLength(0);
    expect(fetchMock).not.toHaveBeenCalled();
    await press(card().querySelector('[data-landing-details]'));
    expect(details()!.querySelectorAll('.candidate-shot')).toHaveLength(3);
  });

  it('opens a large landing screenshot whole (fit to the viewer area) instead of at actual size', async () => {
    const w = vi.spyOn(HTMLElement.prototype, 'offsetWidth', 'get').mockImplementation(function (this: HTMLElement) {
      return this.classList.contains('orbit-image-preview-body') ? 1280 : 0;
    });
    const h = vi.spyOn(HTMLElement.prototype, 'offsetHeight', 'get').mockImplementation(function (this: HTMLElement) {
      return this.classList.contains('orbit-image-preview-body') ? 600 : 0;
    });
    const nw = vi.spyOn(HTMLImageElement.prototype, 'naturalWidth', 'get').mockReturnValue(1080);
    const nh = vi.spyOn(HTMLImageElement.prototype, 'naturalHeight', 'get').mockReturnValue(2400);
    try {
      await inConversation(wikovaCandidate(QUIET, [three()]));
      await press(shots()[0]);
      const img = viewer()!.querySelector<HTMLImageElement>('.orbit-image-preview-img')!;
      await act(async () => { img.dispatchEvent(new Event('load')); });
      expect(img.style.transform).toContain('scale3d(0.25, 0.25, 1)');
      expect(viewer()!.querySelector('.orbit-image-preview-scale')?.textContent).toBe('25%');
    } finally {
      w.mockRestore();
      h.mockRestore();
      nw.mockRestore();
      nh.mockRestore();
    }
  });
});
