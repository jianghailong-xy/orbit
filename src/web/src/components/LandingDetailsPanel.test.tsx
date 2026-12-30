// @vitest-environment jsdom
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { MemoryRouter, useNavigate } from 'react-router-dom';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import type { ProjectLandingCandidateDto } from '@orbit/shared';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { api } from '../api';
import { closeLandingPanel, useOpenLanding } from '../lib/landingPanel';
import { rightSlot } from '../lib/rightSlot';
import { TASK_COLUMN_QUERY } from '../lib/useMediaQuery';
import { WIKOVA_SHELL_STEPS, wikovaAgentStep, wikovaCandidate } from '../test/landingCandidateFixtures';
import { CandidateReceiptCard } from './CandidateReceiptCard';
import { LandingDetailsPanel } from './LandingDetailsPanel';

/** Where a landing's details open and how they close (docs/mocks/landing-details-side-panel). */

vi.mock('../api', () => ({ api: vi.fn(), fetchAttachment: vi.fn() }));

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
globalThis.ResizeObserver ??= class { observe() {} unobserve() {} disconnect() {} } as unknown as typeof ResizeObserver;

const apiMock = vi.mocked(api);
const WIDE = Number(/min-width: (\d+)px/.exec(TASK_COLUMN_QUERY)![1]);
let root: Root | null = null;
let go: (to: string) => void;
/** What the server answers for the landing: itself, and the newest of its re-runs. */
let latest: ProjectLandingCandidateDto;

const verifying = (id = 'C1', over: Partial<ProjectLandingCandidateDto> = {}) => wikovaCandidate(
  { id, state: 'VERIFYING', gateVerdict: null, gateSummary: null, reviewHolder: null, needsOwnerReason: null, ...over },
  [...WIKOVA_SHELL_STEPS],
);

function Shell({ onOpenSession }: { onOpenSession?: (id: string) => void }) {
  const landing = useOpenLanding();
  go = useNavigate();
  return (
    <div className="app-shell">
      <main><CandidateReceiptCard candidate={verifying()} projectId="P" variant="inline" compact onOpenSession={onOpenSession} /></main>
      {landing ? <LandingDetailsPanel landing={landing} /> : null}
    </div>
  );
}

async function mount(path: string, width: number, onOpenSession?: (id: string) => void): Promise<void> {
  vi.stubGlobal('matchMedia', (query: string) => {
    const min = /min-width: (\d+)px/.exec(query);
    const max = /max-width: (\d+)px/.exec(query);
    return {
      matches: (!min || width >= Number(min[1])) && (!max || width <= Number(max[1])) && Boolean(min || max),
      media: query, addEventListener: () => {}, removeEventListener: () => {},
    };
  });
  root = createRoot(document.body.appendChild(document.createElement('div')));
  await act(async () => {
    root!.render(
      <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
        <MemoryRouter initialEntries={[path]}><Shell onOpenSession={onOpenSession} /></MemoryRouter>
      </QueryClientProvider>,
    );
  });
}
const settle = () => act(async () => { await new Promise((resolve) => setTimeout(resolve, 0)); });
const press = async (el: Element | null | undefined) => {
  await act(async () => { (el as HTMLElement).click(); });
  await settle();
};
const openDetails = () => press(document.querySelector('[data-landing-details]'));
const panel = () => document.querySelector('.project-task-panel');
const details = () => document.querySelector('.landing-details-panel');
const back = () => document.querySelector<HTMLButtonElement>('.tdp-compact-back');
const close = () => details()?.querySelector('button[aria-label="Close"]');
const escape = () => act(async () => { window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', cancelable: true })); });

beforeEach(() => {
  latest = verifying();
  apiMock.mockReset();
  apiMock.mockImplementation(async (path: string) => {
    if (path.startsWith('/projects/P/landings?')) return { projectId: 'P', candidates: [verifying()], latestInLineage: latest };
    if (path === '/projects/P') return { title: 'Wikova' };
    return {};
  });
});
afterEach(() => {
  act(() => { closeLandingPanel(); root?.unmount(); });
  root = null;
  document.body.innerHTML = '';
  vi.unstubAllGlobals();
});

describe('beside a conversation', () => {
  it('is a column on a wide window, with no dialog over the page, and ✕ closes it', async () => {
    await mount('/sessions/s1', WIDE);
    await openDetails();
    expect(panel()!.className).toBe('project-task-panel is-docked');
    expect(document.querySelector('[role="dialog"]')).toBeNull();
    expect(back()).toBeNull();
    await press(close());
    expect(details()).toBeNull();
  });

  it('floats where a column does not fit, and Esc closes it', async () => {
    await mount('/sessions/s1', WIDE - 1);
    await openDetails();
    expect(details()!.className).toContain('panel--float');
    await escape();
    expect(details()).toBeNull();
  });

  it('dismisses floating details so the verifier is visible', async () => {
    const step = wikovaAgentStep('RUNNING');
    latest = verifying('C1', { plan: { ...verifying().plan!, steps: [step] } });
    const open = vi.fn();
    await mount('/sessions/s1', WIDE - 1, open);
    await openDetails();
    await press(details()?.querySelector('.candidate-step-right .candidate-link-btn'));
    expect(open).toHaveBeenCalledWith(step.verifierSessionId);
    expect(details()).toBeNull();
  });

  it('gives its place to a task opened after it, and keeps it under Help', async () => {
    await mount('/sessions/s1', WIDE);
    await openDetails();
    await act(async () => rightSlot.open({ id: 'help', onEvict: () => {} }, 'push'));
    expect(details()).toBeNull();
    expect(document.querySelector('.project-task-slot')).not.toBeNull();
    await act(async () => rightSlot.back());
    expect(details()).not.toBeNull();
    await act(async () => rightSlot.open({ id: 'task', onEvict: () => {} }, 'replace'));
    expect(details()).toBeNull();
    await act(async () => rightSlot.release('task'));
    expect(details()).toBeNull();
  });

  it('is forgotten when the conversation is left', async () => {
    await mount('/sessions/s1', WIDE);
    await openDetails();
    await act(async () => go('/sessions/s2'));
    expect(details()).toBeNull();
    await act(async () => go('/sessions/s1'));
    expect(details()).toBeNull();
  });

  it('follows the landing when it runs again', async () => {
    latest = verifying('C2', { catchUpAttempt: 1, catchUpFromId: 'C1' });
    await mount('/sessions/s1', WIDE);
    await openDetails();
    expect(details()!.querySelector('[data-candidate-id]')!.getAttribute('data-candidate-id')).toBe('C2');
  });
});

describe('over the project column', () => {
  const fold = vi.fn();
  let host: HTMLDivElement;
  beforeEach(() => {
    fold.mockClear();
    host = document.body.appendChild(document.createElement('div'));
    rightSlot.open({ id: 'project', backLabel: 'Wikova', onEvict: fold, host }, 'replace');
  });
  afterEach(() => { act(() => rightSlot.release('project')); });

  // The column is there already, so its place needs no more room than it has.
  it.each([WIDE, WIDE - 200])('at %ipx draws in the column, and "‹" returns to the list', async (width) => {
    await mount('/sessions/s1', width);
    await openDetails();
    expect(host.contains(details())).toBe(true);
    expect(panel()!.className).toBe('project-task-panel is-docked is-in-column');
    expect(back()!.textContent).toBe('Wikova');
    await press(back());
    expect(details()).toBeNull();
    expect(fold).not.toHaveBeenCalled();
  });

  it('keeps the details in the project column while watching a running verifier', async () => {
    const step = wikovaAgentStep('RUNNING');
    latest = verifying('C1', { plan: { ...verifying().plan!, steps: [step] } });
    const open = vi.fn((id: string) => go(`/sessions/${id}`));
    await mount('/sessions/s1', WIDE, open);
    await openDetails();
    const original = details();
    const watch = original?.querySelector('.candidate-step-right .candidate-link-btn');
    expect(watch?.textContent).toContain('Watch');
    await press(watch);
    expect(open).toHaveBeenCalledWith(step.verifierSessionId);
    expect(details()).toBe(original);
    expect(host.contains(details())).toBe(true);
    await act(async () => go('/sessions/s2'));
    expect(details()).toBeNull();
  });

  it('watches the reviewer while it is still writing the plan, and keeps the details', async () => {
    latest = verifying('C1', { state: 'PLANNING', plan: null, gateVerdict: null, gateSummary: null });
    const open = vi.fn((id: string) => go(`/sessions/${id}`));
    await mount('/sessions/s1', WIDE, open);
    await openDetails();
    const watch = details()?.querySelector('[data-details-review] .candidate-link-btn');
    expect(watch?.textContent).toBe('Watch ›');
    await press(watch);
    expect(open).toHaveBeenCalledWith(latest.policySessionId);
    expect(host.contains(details())).toBe(true);
  });

  it('✕ closes the side panel, the list with it', async () => {
    await mount('/sessions/s1', WIDE);
    await openDetails();
    await press(close());
    expect(details()).toBeNull();
    expect(fold).toHaveBeenCalledTimes(1);
  });
});

it('floats over any other page, however wide', async () => {
  await mount('/projects/P', WIDE + 400);
  await openDetails();
  expect(panel()!.className).toBe('project-task-panel');
});

it('on a phone it is a full page: "‹ project" closes it, and there is no ✕', async () => {
  await mount('/sessions/s1', 390);
  await openDetails();
  expect(details()).toBeNull();
  const page = document.querySelector('.landing-details-page')!;
  expect(page.querySelector('[data-candidate-id="C1"]')).not.toBeNull();
  expect(page.querySelector('button[aria-label="Close"]')).toBeNull();
  expect(back()!.textContent).toBe('Wikova');
  await press(back());
  expect(document.querySelector('.landing-details-page')).toBeNull();
});
