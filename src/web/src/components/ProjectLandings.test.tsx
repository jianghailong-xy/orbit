// @vitest-environment jsdom
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { MemoryRouter } from 'react-router-dom';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import type { ProjectLandingCandidateDto, ProjectLandingPlanStepDto } from '@orbit/shared';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { api, fetchAttachment } from '../api';
import { WIKOVA_SHELL_STEPS, wikovaAgentStep, wikovaCandidate } from '../test/landingCandidateFixtures';
import { closeLandingPanel } from '../lib/landingPanel';
import { LandingPanelHost } from '../test/LandingPanelHost';
import { ProjectLandingsButton, ProjectLatestLanding } from './ProjectLandings';

/** What an owner who comes back after a landing finds on the project page (docs/mocks/landed-result-return). */

vi.mock('../api', () => ({ api: vi.fn(), fetchAttachment: vi.fn() }));

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
globalThis.ResizeObserver ??= class { observe() {} unobserve() {} disconnect() {} } as unknown as typeof ResizeObserver;

const apiMock = vi.mocked(api);
const fetchMock = vi.mocked(fetchAttachment);
let root: Root | null = null;

function landed(id: string, settledAt: string, files: string[] = [], over: Partial<ProjectLandingCandidateDto> = {}) {
  const agent: ProjectLandingPlanStepDto = { ...wikovaAgentStep('PASSED', 'The Brief matches the board'), evidenceFileIds: files };
  return wikovaCandidate({
    id, state: 'LANDED', settledAt, landedSha: 'ab35488558c11e35', gateVerdict: 'PASS', reviewHolder: null, ownerActions: null,
    sourceTaskIds: ['t1', 't2'], sourceTaskTitles: ['Keep totals right', 'Name the kind filter'], ...over,
  }, [...WIKOVA_SHELL_STEPS, agent]);
}

const settle = () => act(async () => { await new Promise((resolve) => setTimeout(resolve, 0)); });

async function mount(candidates: ProjectLandingCandidateDto[]): Promise<void> {
  apiMock.mockImplementation(async (path: string) =>
    path === '/projects/P/landings?state=LANDED' ? { projectId: 'P', landingPolicy: null, candidates } : {});
  const host = document.body.appendChild(document.createElement('div'));
  root = createRoot(host);
  await act(async () => {
    root!.render(
      <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
        <MemoryRouter>
          <ProjectLatestLanding projectId="P" />
          <nav><ProjectLandingsButton projectId="P" /></nav>
          <LandingPanelHost />
        </MemoryRouter>
      </QueryClientProvider>,
    );
  });
  await settle();
  await settle();
}

const block = () => document.querySelector('[data-latest-landing]');
const press = async (el: Element | null | undefined) => {
  await act(async () => { (el as HTMLElement).click(); });
  await settle();
};

beforeEach(() => {
  apiMock.mockReset();
  fetchMock.mockReset();
  fetchMock.mockImplementation(async (id: string) => {
    if (id === 'gone') throw Object.assign(new Error('404 Not Found'), { status: 404 });
    if (id === 'broken') throw new TypeError('Failed to fetch');
    const mime = id.startsWith('log') ? 'text/plain' : 'image/png';
    return { blob: new Blob(['x'], { type: mime }), mime, fileName: `${id}.file` };
  });
  let n = 0;
  URL.createObjectURL = vi.fn(() => `blob:picture-${(n += 1)}`);
  URL.revokeObjectURL = vi.fn();
});

afterEach(() => {
  act(() => { closeLandingPanel(); root?.unmount(); });
  root = null;
  document.body.innerHTML = '';
});

describe('the latest landing', () => {
  it('draws nothing, and no Landings button, before the first landing', async () => {
    await mount([]);
    expect(block()).toBeNull();
    expect(document.querySelector('nav button')).toBeNull();
  });

  it('shows the landing that settled last: its tasks, checks, commit and pictures', async () => {
    // Submitted first, landed last: the server's order (by submission) is not the order they landed in.
    await mount([landed('early', '2026-12-24T00:00:00Z'), landed('late', '2026-12-25T00:00:00Z', ['a', 'log1', 'gone'])]);
    expect(block()?.getAttribute('data-latest-landing')).toBe('late');
    const text = block()!.textContent!;
    for (const said of ['2 tasks are on main', 'Keep totals right', 'Name the kind filter', '7 of 7 checks passed', 'ab35488']) {
      expect(text).toContain(said);
    }
    // Only the stored image is a picture.
    expect(block()!.querySelectorAll('.latest-landing-picture')).toHaveLength(1);
    expect(block()!.querySelector('.latest-landing-checks')).toBeNull();
  });

  it('draws three pictures at most, says how many more there are, and enlarges the one pressed', async () => {
    await mount([landed('l', '2026-12-25T00:00:00Z', ['a', 'b', 'c', 'd', 'e'])]);
    const tiles = [...block()!.querySelectorAll('.latest-landing-picture')];
    expect(tiles).toHaveLength(3);
    expect(tiles[2]!.textContent).toContain('+2');
    // One check's summary is said once.
    expect(block()!.textContent!.split('The Brief matches the board')).toHaveLength(2);
    await press(tiles[1]);
    const shown = [...document.querySelectorAll('img')].filter((img) => !block()!.contains(img)).map((img) => img.getAttribute('src'));
    expect(shown).toContain(tiles[1]!.querySelector('img')!.getAttribute('src'));
  });

  it('draws the pictures the server chose, by their labels, instead of what the checks cite', async () => {
    const evidencePictures = [
      { summary: 'The Brief matches the board', files: [{ id: 'a', label: 'Brief, dark mode' }, { id: 'b', label: null }] },
      { summary: 'Phone matches too', files: [{ id: 'c', label: 'Brief on a phone' }] },
    ];
    // The checks themselves cite a folder, which is not an image.
    await mount([landed('l', '2026-12-25T00:00:00Z', ['log-folder'], { evidencePictures })]);
    const tiles = [...block()!.querySelectorAll('.latest-landing-picture')].map((tile) => tile.textContent);
    expect(tiles).toEqual(['Brief, dark modeThe Brief matches the board', 'b.file', 'Brief on a phonePhone matches too']);
    expect(fetchMock).not.toHaveBeenCalledWith('log-folder');
    fetchMock.mockClear();
    await press(document.querySelector('nav button'));
    // A row draws one picture, so it loads one.
    expect(fetchMock.mock.calls.map(([id]) => id)).toEqual(['a']);
    expect(document.querySelector('[data-landing-row] img')).not.toBeNull();
  });

  it('leaves out a picture that failed to load', async () => {
    await mount([landed('l', '2026-12-25T00:00:00Z', ['a', 'broken'])]);
    expect(block()!.querySelectorAll('.latest-landing-picture')).toHaveLength(1);
  });

  it('its details draw one row per check, named by the step its pictures came from', async () => {
    const evidencePictures = [
      { summary: 'The Brief matches the board', files: [{ id: 'a', label: 'Dark' }, { id: 'b', label: null }] },
      { summary: 'Taken by an earlier attempt', files: [{ id: 'c', label: null }] },
    ];
    await mount([landed('l', '2026-12-25T00:00:00Z', ['a'], { evidencePictures })]);
    const step = landed('l', '2026-12-25T00:00:00Z', ['a']).plan!.steps.find((one) => one.evidenceFileIds.includes('a'))!;
    await press(block()!.querySelector('.latest-landing-foot button'));
    await settle();
    const panel = document.querySelector('.landing-details-panel')!;
    expect(panel.textContent).toContain('Pictures');
    // No step lists the second one's file or says its summary: the total takes the name's place.
    expect([...panel.querySelectorAll('.candidate-shots-head')].map((head) => head.textContent!.trim())).toEqual([`${step.name} 2 screenshots`, '1 screenshot']);
    await press(panel.querySelector('.candidate-shot'));
    // The uploader's own words for a picture follow the check's name.
    expect(document.querySelector('.orbit-image-preview-name')?.textContent?.trim()).toBe(`${step.name} · Dark`);
  });

  it('names the passed checks when the landing has no picture', async () => {
    await mount([landed('l', '2026-12-25T00:00:00Z', ['log1', 'gone'])]);
    expect(block()!.querySelector('.latest-landing-pictures')).toBeNull();
    const checks = block()!.querySelector('.latest-landing-checks')!.textContent!;
    expect(checks).toContain('Build native iOS simulator app');
    expect(checks).toContain('and 2 more');
  });

  it('keeps a picture that finishes loading after the landings are read again', async () => {
    let finish = () => {};
    fetchMock.mockImplementation(() => new Promise((resolve) => {
      finish = () => resolve({ blob: new Blob(['x'], { type: 'image/png' }), mime: 'image/png', fileName: 'a.png' });
    }));
    const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const key = ['project-landings', 'P', 'landed'];
    const answer = (gateSummary: string) => ({ projectId: 'P', landingPolicy: null, candidates: [landed('l', '2026-12-25T00:00:00Z', ['a'], { gateSummary })] });
    apiMock.mockResolvedValue(answer('one'));
    root = createRoot(document.body.appendChild(document.createElement('div')));
    await act(async () => {
      root!.render(<QueryClientProvider client={qc}><MemoryRouter><ProjectLatestLanding projectId="P" /></MemoryRouter></QueryClientProvider>);
    });
    await settle();
    // While it loads, the block does not claim there is no picture.
    expect(block()!.querySelector('.latest-landing-checks')).toBeNull();
    await act(async () => { qc.setQueryData(key, answer('two')); });
    await act(async () => { finish(); });
    await settle();
    expect(block()!.querySelectorAll('.latest-landing-picture')).toHaveLength(1);
  });
});

describe('the Landings list', () => {
  it('opens every landing, newest first, ten at a time, each with its receipt', async () => {
    await mount(Array.from({ length: 12 }, (_, i) => landed(`l${i}`, new Date(Date.UTC(2026, 11, i + 1)).toISOString())));
    const button = document.querySelector('nav button')!;
    expect(button.textContent).toBe('Landings · 12');
    await press(button);
    const rows = () => [...document.querySelectorAll('[data-landing-row]')];
    expect(rows().map((row) => row.getAttribute('data-landing-row')).slice(0, 2)).toEqual(['l11', 'l10']);
    expect(rows()).toHaveLength(10);
    await press([...document.querySelectorAll('button')].find((b) => b.textContent === 'Show more'));
    expect(rows()).toHaveLength(12);
    await press(rows()[0]!.querySelector('button'));
    expect(document.querySelector('.landing-details-panel [data-candidate-id="l11"]')?.textContent).toContain('Landed into main');
    // The panel is beside the page, so the list over it is gone.
    expect(rows()).toHaveLength(0);
  });

  it('opens a large landing screenshot whole from the project page instead of at actual size', async () => {
    const w = vi.spyOn(HTMLElement.prototype, 'offsetWidth', 'get').mockImplementation(function (this: HTMLElement) {
      return this.classList.contains('orbit-image-preview-body') ? 1280 : 0;
    });
    const h = vi.spyOn(HTMLElement.prototype, 'offsetHeight', 'get').mockImplementation(function (this: HTMLElement) {
      return this.classList.contains('orbit-image-preview-body') ? 600 : 0;
    });
    const nw = vi.spyOn(HTMLImageElement.prototype, 'naturalWidth', 'get').mockReturnValue(1080);
    const nh = vi.spyOn(HTMLImageElement.prototype, 'naturalHeight', 'get').mockReturnValue(2400);
    try {
      await mount([landed('l', '2026-12-25T00:00:00Z', ['a', 'b'])]);
      await press(block()!.querySelector('.latest-landing-picture'));
      const img = document.querySelector<HTMLImageElement>('.orbit-image-preview-img')!;
      await act(async () => { img.dispatchEvent(new Event('load')); });
      expect(img.style.transform).toContain('scale3d(0.25, 0.25, 1)');
      expect(document.querySelector('.orbit-image-preview-scale')?.textContent).toBe('25%');
    } finally {
      w.mockRestore();
      h.mockRestore();
      nw.mockRestore();
      nh.mockRestore();
    }
  });
});
