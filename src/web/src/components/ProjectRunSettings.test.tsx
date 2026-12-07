// @vitest-environment jsdom
import { MemoryRouter } from 'react-router-dom';
import { QueryClient, QueryClientProvider, notifyManager } from '@tanstack/react-query';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ProjectIntegrationView, ProjectLandingPolicyDto, ProjectPromotionView, PromotionState } from '@orbit/shared';
import { LANDING_POLICY_CHANGE_STALE } from '@orbit/shared';
import { api, ApiError } from '../api';
import { LANDING_POLICY_CHANGE_COPY, LANDING_POLICY_SETTINGS_COPY } from '../lib/landingPolicy';
import { OwnerRequestCard } from './OwnerRequestCard';
import type { OwnerRequest } from '../lib/ownerRequests';
import {
  RUN_APPLIES_FROM_NEXT_TASK,
  RUN_COORDINATOR,
  RUN_AUTOMATIC_HINT_MAIN,
  RUN_AUTOMATIC_HINT_PROJECT_BRANCH,
  RUN_ESCALATE_HINT,
  RUN_LINE_MAIN_HINT,
  RUN_DELIVERY_ANCHOR,
  RUN_MERGE_CHECK_HINT,
  RUN_NO_MERGE_CHECK_WARNING,
  RUN_NOT_CODE,
  RUN_NOT_SAVED,
  RUN_PAUSE,
  RUN_PAUSE_HINT,
  RUN_RESUME,
  RUN_SAVE,
  START_HOW_IT_RUNS,
  START_NO_LINE,
  runAutomaticHintMainNoDelivery,
  runLineLocked,
} from '../lib/projectStart';
import { ProjectRunSettings, type RunSettingsProject } from './ProjectRunSettings';

/**
 * "How it runs" — the settings a start card set, in one block once the project is started (mock
 * board3 ③④): the line (choosable until the first landing, read-only with its reason after),
 * the coordinator's row, At most, the merge check, Escalate after, and Pause project / Resume
 * project. Every project is Automatic, so the coordinator's row has no switch
 * (docs/mocks/all-projects-automatic ①) and the summary opens with where the work lands (②).
 *
 * `../api` is stubbed at the function the component calls, so what these assert is the request
 * each press puts on the wire — method, path and body — and, as much, what a Save leaves OFF it:
 * neither `automatic` nor `coordinatorEnabled`, and nothing unchanged rides along.
 */

vi.mock('../api', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../api')>();
  return { ...actual, api: vi.fn() };
});

const PROJECT = '34WvwUS8YMXfOfWbMqVuu';

function viewOf(over: Partial<ProjectIntegrationView> = {}): ProjectIntegrationView {
  return {
    line: 'PROJECT_BRANCH',
    lineAbsentReason: null,
    ref: `project/${PROJECT}`,
    upstreamRef: 'main',
    source: 'EXPLICIT',
    locked: true,
    startedAt: new Date(Date.now() - 2 * 60 * 60 * 1000).toISOString(),
    mergeCheckCommand: 'cd src/web && npx tsc -b && npx vitest run',
    mergeCheckCommandAbsentReason: null,
    mergeCheckTimeoutSeconds: null,
    escalationSeconds: 7200,
    commitsAheadOfUpstream: 3,
    commitsAheadOfUpstreamAbsentReason: null,
    lastUpstreamSyncAt: null,
    lastUpstreamSyncAbsentReason: 'NEVER_SYNCED',
    integratingCount: 0,
    queuedCount: 0,
    mergeCheckOnTip: 'PASSING',
    inFlight: null,
    ...over,
  };
}

/** A line nobody has decided: the default rule has not run, and nothing has landed. */
const undecided = (): ProjectIntegrationView =>
  viewOf({
    line: null,
    lineAbsentReason: 'NOT_DECIDED',
    ref: null,
    source: null,
    locked: false,
    startedAt: null,
    commitsAheadOfUpstream: null,
    commitsAheadOfUpstreamAbsentReason: 'NO_LANDING_YET',
  });

const projectOf = (over: Partial<RunSettingsProject> = {}): RunSettingsProject => ({
  maxConcurrentTasks: 3,
  configRevision: '7',
  pausedAt: null,
  ...over,
});

const server: {
  view: ProjectIntegrationView;
  /** Sealed Agent-First landing policy (`GET /landing-policy`): null for legacy v1 tests. */
  policy: ProjectLandingPolicyDto | null;
  /** The merge on offer (`GET /promotions/current`): null while none is. */
  promotion: ProjectPromotionView | null;
  door: (method: string, path: string, body: unknown) => Promise<unknown>;
} = { view: viewOf(), policy: null, promotion: null, door: async () => ({}) };
const writes: Array<{ method: string; path: string; body: unknown }> = [];

let root: Root | null = null;
let container: HTMLDivElement | null = null;
let client: QueryClient | null = null;

beforeEach(() => {
  server.view = viewOf();
  server.policy = null;
  server.promotion = null;
  server.door = async () => ({});
  writes.length = 0;
  vi.stubGlobal('ResizeObserver', class { observe() {} unobserve() {} disconnect() {} });
  vi.stubGlobal('matchMedia', (query: string) => ({
    matches: false, media: query, onchange: null,
    addListener: () => {}, removeListener: () => {},
    addEventListener: () => {}, removeEventListener: () => {}, dispatchEvent: () => false,
  }));
  vi.mocked(api).mockImplementation((async (path: string, init?: { method?: string; body?: unknown }) => {
    const method = init?.method ?? 'GET';
    if (method !== 'GET') {
      writes.push({ method, path, body: init?.body });
      return server.door(method, path, init?.body);
    }
    if (path === `/projects/${PROJECT}/integration`) return server.view;
    if (path === `/projects/${PROJECT}/landing-policy`) {
      if (server.policy) return server.policy;
      throw new Error(`nothing is stubbed at ${path}`);
    }
    if (path === `/projects/${PROJECT}/promotions/current`) return server.promotion;
    throw new Error(`nothing is stubbed at ${path}`);
  }) as unknown as typeof api);
});

afterEach(async () => {
  const mounted = root;
  root = null;
  if (mounted) await act(async () => mounted.unmount());
  container?.remove();
  container = null;
  await client?.cancelQueries();
  client?.clear();
  client = null;
  vi.mocked(api).mockReset();
  vi.unstubAllGlobals();
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = false;
});

/** React Query hands every change on its own scheduler; a turn waits for one hand-off of its own. */
async function turn(): Promise<void> {
  await act(async () => {
    await new Promise<void>((resolve) => notifyManager.schedule(() => resolve()));
  });
}

async function until(done: () => boolean, what: string): Promise<void> {
  for (let n = 0; n < 300 && !done(); n += 1) await turn();
  expect(done(), `waited for ${what}`).toBe(true);
}

async function mount(project: RunSettingsProject = projectOf()): Promise<HTMLElement> {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  const qc = new QueryClient({
    defaultOptions: { queries: { retry: false, refetchOnWindowFocus: false }, mutations: { retry: false } },
  });
  client = qc;
  const node = document.createElement('div');
  document.body.appendChild(node);
  container = node;
  const tree = createRoot(node);
  root = tree;
  await act(async () => {
    tree.render(
      <MemoryRouter>
        <QueryClientProvider client={qc}>
          <ProjectRunSettings projectId={PROJECT} project={project} />
        </QueryClientProvider>
      </MemoryRouter>,
    );
  });
  await until(() => node.querySelector('.project-integration-setting') !== null, 'the settings rows');
  return node;
}

const settingRow = (node: ParentNode, label: string): HTMLElement => {
  const row = [...node.querySelectorAll<HTMLElement>('.project-integration-setting')]
    .find((each) => each.querySelector('.project-integration-setting-label')?.textContent === label);
  if (!row) throw new Error(`no "${label}" row`);
  return row;
};
const labels = (node: ParentNode): string[] =>
  [...node.querySelectorAll('.project-integration-setting-label')].map((label) => label.textContent ?? '');
function button(node: ParentNode, label: string): HTMLButtonElement {
  const found = [...node.querySelectorAll<HTMLButtonElement>('button')].find(
    (each) => (each.textContent ?? '').trim() === label,
  );
  if (!found) throw new Error(`no "${label}" button`);
  return found;
}
const lineInput = (node: ParentNode, line: 'MAIN' | 'PROJECT_BRANCH'): HTMLInputElement =>
  settingRow(node, 'Tasks land on').querySelector<HTMLInputElement>(`input[value="${line}"]`)!;
const summary = (node: ParentNode): { headline: string; line: string } => ({
  headline: node.querySelector('.project-run-settings-summary strong')?.textContent ?? '',
  line: node.querySelector('.project-run-settings-summary span:not(.project-run-settings-summary-dot)')?.textContent ?? '',
});

/** Types into an input the way the browser does: the native setter, then the event React reads. */
async function type(input: HTMLInputElement, value: string): Promise<void> {
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(input, value);
    input.dispatchEvent(new Event('input', { bubbles: true }));
  });
}

async function press(element: HTMLElement): Promise<void> {
  await act(async () => {
    element.click();
  });
}

/** Press Save, and wait for the writes it makes to have left. */
async function save(node: HTMLElement, count: number): Promise<void> {
  await press(button(node, RUN_SAVE));
  await until(() => writes.length >= count, `${count} write(s)`);
  for (let n = 0; n < 5; n += 1) await turn();
}

describe('How it runs — what the block says', () => {
  it('draws the six settings of the mock, in its order, under its own heading', async () => {
    const node = await mount();
    const text = node.textContent ?? '';

    expect(node.querySelector('section')?.getAttribute('aria-label')).toBe(START_HOW_IT_RUNS);
    expect(node.querySelector('.project-open-items-title')?.textContent).toBe('How it runs');
    expect(node.querySelector('.project-open-items-hint')?.textContent).toBe(RUN_APPLIES_FROM_NEXT_TASK);
    expect(RUN_APPLIES_FROM_NEXT_TASK).toBe('applies from the next task');
    expect(labels(node)).toEqual(['Tasks land on', 'Coordinator', 'At most', 'Landing check', 'Merge check', 'Escalate after']);
    // The lines by their start-card names, the branch shortened the way every line names one.
    expect(settingRow(node, 'Tasks land on').textContent).toContain('A project branch · project/34Wvw…');
    expect(settingRow(node, 'Tasks land on').textContent).toContain('Directly into main');
    expect(settingRow(node, 'At most').textContent).toContain('tasks at a time');
    expect(settingRow(node, 'At most').querySelector<HTMLInputElement>('input')!.value).toBe('3');
    expect(settingRow(node, 'Merge check').querySelector<HTMLInputElement>('input')!.value)
      .toBe('cd src/web && npx tsc -b && npx vitest run');
    expect(settingRow(node, 'Merge check').textContent).toContain(RUN_MERGE_CHECK_HINT);
    expect(settingRow(node, 'Escalate after').textContent).toContain('2 hours');
    expect(settingRow(node, 'Escalate after').textContent).toContain(RUN_ESCALATE_HINT);
    expect(RUN_ESCALATE_HINT).toBe('Items the coordinator hasn’t handled by then come to you.');
    // The press that is not a setting, and what it does, in the copy table's words.
    expect(button(node, RUN_PAUSE)).toBeTruthy();
    expect(text).toContain(RUN_PAUSE_HINT);
    expect(RUN_PAUSE_HINT).toBe('Stops new tasks, wake-ups and merges into main. Running tasks finish.');
  });

  it('draws the coordinator’s row with no switch, only the sentence for the line it is on', async () => {
    const node = await mount();
    expect(RUN_COORDINATOR).toBe('Coordinator');
    const row = settingRow(node, 'Coordinator');
    expect(row.querySelector('[role="switch"]')).toBeNull();
    expect(row.querySelector('.project-integration-setting-hint')?.textContent).toBe(RUN_AUTOMATIC_HINT_PROJECT_BRANCH);
    expect(RUN_AUTOMATIC_HINT_PROJECT_BRANCH).toContain(
      'merges the branch into main once the merge check passes — with a receipt you can revert',
    );
    // The switch, and every word of it, is gone from the block.
    expect(node.querySelector('[role="switch"]')).toBeNull();
    expect(node.textContent).not.toContain('Automatic');
  });

  it('opens with where the work lands, and how many run at once under it', async () => {
    const node = await mount();
    expect(summary(node)).toEqual({ headline: 'A project branch · project/34Wvw…', line: '3 tasks at a time' });
  });

  it('heads a main line’s summary with its line, and one with no repository with Not code', async () => {
    server.view = viewOf({ line: 'MAIN', ref: 'main' });
    let node = await mount(projectOf({ maxConcurrentTasks: 1 }));
    expect(summary(node)).toEqual({ headline: 'Directly into main', line: '1 task at a time' });
    await act(async () => root!.unmount());
    root = null;
    container!.remove();

    server.view = viewOf({ ...undecided(), repository: null, branches: null });
    node = await mount();
    expect(RUN_NOT_CODE).toBe('Not code');
    expect(summary(node)).toEqual({ headline: RUN_NOT_CODE, line: '3 tasks at a time' });
  });

  it('heads an undecided line with the sentence the start card says it in', async () => {
    server.view = undecided();
    const node = await mount();
    expect(summary(node).headline).toBe(START_NO_LINE);
  });

  it('says the merge half is always asked about on a project that lands on main, and how to skip it', async () => {
    server.view = viewOf({ line: 'MAIN', ref: 'main', deliveryMode: 'PLATFORM', deliveryModeChosenAt: null });
    const node = await mount();
    expect(settingRow(node, 'Coordinator').textContent).toContain(RUN_AUTOMATIC_HINT_MAIN);
    expect(RUN_AUTOMATIC_HINT_MAIN).toBe(
      'The coordinator runs it for you: it decides when each task is done and handles conflicts and failed '
      + 'checks. Merging into main always asks you — to skip that card, choose “The agent pushes it” under '
      + 'Delivery. The criteria and anything irreversible stay yours.');
    expect(settingRow(node, 'Coordinator').textContent).not.toContain(RUN_AUTOMATIC_HINT_PROJECT_BRANCH);
  });

  it('keeps the older sentence where the server reports no delivery mode: there is no Delivery to point to', async () => {
    server.view = viewOf({ line: 'MAIN', ref: 'main' });
    const node = await mount();
    expect(settingRow(node, 'Coordinator').textContent).toContain(
      'Merging into main always asks you — a project that lands directly on main never merges by itself.');
    expect(settingRow(node, 'Coordinator').textContent).toContain(runAutomaticHintMainNoDelivery('main'));
    expect(settingRow(node, 'Coordinator').textContent).not.toContain(RUN_AUTOMATIC_HINT_MAIN);
  });

  it('marks the merge check amber on a project branch that would merge into main unchecked', async () => {
    server.view = viewOf({ mergeCheckCommand: null, mergeCheckCommandAbsentReason: 'NOT_CONFIGURED' });
    const node = await mount();
    expect(settingRow(node, 'Merge check').classList.contains('is-warn')).toBe(true);
    expect(settingRow(node, 'Merge check').textContent).toContain(RUN_NO_MERGE_CHECK_WARNING);
    expect(RUN_NO_MERGE_CHECK_WARNING).toBe(
      'No merge check: the branch merges into main with nothing run on the combined tree.');
  });
});

describe('How it runs — the line', () => {
  it('is read-only once the project has started integrating, and says why', async () => {
    const node = await mount();
    for (const line of ['PROJECT_BRANCH', 'MAIN'] as const) {
      expect(lineInput(node, line).disabled, line).toBe(true);
    }
    expect(lineInput(node, 'PROJECT_BRANCH').checked).toBe(true);
    const row = settingRow(node, 'Tasks land on').textContent ?? '';
    expect(row).toContain(runLineLocked('2h ago'));
    expect(row).toContain(
      'This project started integrating 2h ago, so the line it lands on can no longer change. '
      + 'Merge it into main, or give up the branch, to start another.',
    );
  });

  it('can be chosen while nobody has decided it — none is drawn as chosen, and the pick is what a Save writes', async () => {
    server.view = undecided();
    const node = await mount();
    // The block is there — the old integration row drew nothing at all until a line was decided.
    expect(lineInput(node, 'PROJECT_BRANCH').disabled).toBe(false);
    expect(lineInput(node, 'MAIN').disabled).toBe(false);
    expect(lineInput(node, 'PROJECT_BRANCH').checked).toBe(false);
    expect(lineInput(node, 'MAIN').checked).toBe(false);
    expect(settingRow(node, 'Tasks land on').textContent).toContain(RUN_LINE_MAIN_HINT);
    expect(settingRow(node, 'Tasks land on').textContent).not.toContain('started integrating');
    expect(button(node, RUN_SAVE).disabled).toBe(true);

    await press(lineInput(node, 'MAIN'));
    expect(button(node, RUN_SAVE).disabled).toBe(false);
    // The coordinator's sentence follows the line being chosen (this server reports no delivery
    // mode, so it is the one that does not point to Delivery).
    expect(settingRow(node, 'Coordinator').textContent).toContain(runAutomaticHintMainNoDelivery('main'));
    await save(node, 1);

    expect(writes).toEqual([
      { method: 'PATCH', path: `/projects/${PROJECT}/integration`, body: { line: 'MAIN' } },
    ]);
  });
});

describe('How it runs — what a Save writes', () => {
  it('writes nothing until something changed', async () => {
    const node = await mount();
    expect(button(node, RUN_SAVE).disabled).toBe(true);
  });

  it('writes At most alone, fenced by the revision it was drawn at — never `automatic` or `coordinatorEnabled`', async () => {
    const node = await mount(projectOf({ configRevision: '42' }));
    await type(settingRow(node, 'At most').querySelector<HTMLInputElement>('input')!, '4');
    await save(node, 1);

    expect(writes).toEqual([
      { method: 'PATCH', path: `/projects/${PROJECT}`, body: { maxConcurrentTasks: 4, expectedConfigRevision: '42' } },
    ]);
    expect(writes[0]!.body).not.toHaveProperty('automatic');
    expect(writes[0]!.body).not.toHaveProperty('coordinatorEnabled');
  });

  it('writes At most to the project, and the merge check and escalation window to the integration door', async () => {
    const node = await mount();
    await type(settingRow(node, 'At most').querySelector<HTMLInputElement>('input')!, '5');
    await type(settingRow(node, 'Merge check').querySelector<HTMLInputElement>('input')!, 'npm test');
    await save(node, 2);

    // The line first: it is the one that can have locked since the block was drawn. A locked line
    // is never sent at all — the trigger refuses even its own value.
    expect(writes).toEqual([
      { method: 'PATCH', path: `/projects/${PROJECT}/integration`, body: { mergeCheckCommand: 'npm test' } },
      { method: 'PATCH', path: `/projects/${PROJECT}`, body: { maxConcurrentTasks: 5, expectedConfigRevision: '7' } },
    ]);
  });

  it('clears the merge check as null, not as an empty command', async () => {
    const node = await mount();
    await type(settingRow(node, 'Merge check').querySelector<HTMLInputElement>('input')!, '  ');
    await save(node, 1);
    expect(writes).toEqual([
      { method: 'PATCH', path: `/projects/${PROJECT}/integration`, body: { mergeCheckCommand: null } },
    ]);
  });

  it('holds Save while At most is empty', async () => {
    const node = await mount();
    await type(settingRow(node, 'At most').querySelector<HTMLInputElement>('input')!, '');
    expect(button(node, RUN_SAVE).disabled).toBe(true);
  });

  it('says a refused Save in the door’s own words', async () => {
    server.door = async () => {
      throw new ApiError(
        'this project is at configRevision 9, not 7 — its coordination settings changed after you read them, so nothing was written',
        409,
        'STALE_CONFIG_REVISION',
      );
    };
    const node = await mount();
    await type(settingRow(node, 'At most').querySelector<HTMLInputElement>('input')!, '5');
    await save(node, 1);
    await until(() => (node.textContent ?? '').includes(RUN_NOT_SAVED), 'the refusal');

    expect(node.textContent).toContain(RUN_NOT_SAVED);
    expect(node.textContent).toContain('its coordination settings changed after you read them');
  });
});

describe('How it runs — Pause project', () => {
  it('pauses with the pause door, at once, and nothing else', async () => {
    const node = await mount();
    await press(button(node, RUN_PAUSE));
    await until(() => writes.length > 0, 'the pause');

    expect(writes).toEqual([{ method: 'POST', path: `/projects/${PROJECT}/pause`, body: undefined }]);
  });

  it('offers Resume project on a paused project, says since when, and resumes with the resume door', async () => {
    const node = await mount(projectOf({ pausedAt: new Date(Date.now() - 20 * 60 * 1000).toISOString() }));
    expect(() => button(node, RUN_PAUSE)).toThrow();
    expect(node.textContent).toContain('Paused 20m ago.');
    await press(button(node, RUN_RESUME));
    await until(() => writes.length > 0, 'the resume');

    expect(writes).toEqual([{ method: 'POST', path: `/projects/${PROJECT}/resume`, body: undefined }]);
  });
});

describe('How it runs — the main branch', () => {
  const PAYMENTS = {
    names: ['develop', 'master', 'release/2.4'],
    workspaceName: 'payments-api',
    reportedAt: '2026-10-09T03:00:00.000Z',
  };
  /** The payments project of the board (⑨⑩): started on master, before anything integrated. */
  const onMaster = (over: Partial<ProjectIntegrationView> = {}): ProjectIntegrationView => viewOf({
    upstreamRef: 'master',
    upstreamChosenAt: '2026-10-07T03:00:00.000Z',
    lastMainBranch: { branch: 'master', repository: 'acme/payments-api', chosenAt: '2026-10-07T03:00:00.000Z' },
    repository: 'acme/payments-api',
    branches: PAYMENTS,
    locked: false,
    startedAt: null,
    ...over,
  });

  /** A mouse press as a browser delivers it, the mouse being the primary pointer. */
  async function pointerPress(element: Element | null | undefined, what: string): Promise<void> {
    expect(element, `${what} is on screen`).toBeTruthy();
    await act(async () => {
      const init = { bubbles: true, cancelable: true, button: 0, buttons: 1, detail: 1 };
      element!.dispatchEvent(new PointerEvent('pointerdown', { ...init, pointerType: 'mouse', isPrimary: true }));
      element!.dispatchEvent(new MouseEvent('mousedown', init));
      element!.dispatchEvent(new PointerEvent('pointerup', { ...init, buttons: 0, pointerType: 'mouse', isPrimary: true }));
      element!.dispatchEvent(new MouseEvent('mouseup', { ...init, buttons: 0 }));
      element!.dispatchEvent(new MouseEvent('click', { ...init, buttons: 0 }));
    });
    for (let n = 0; n < 5; n += 1) await turn();
  }
  const field = (node: ParentNode): HTMLInputElement =>
    settingRow(node, 'Main branch').querySelector<HTMLInputElement>('input[role="combobox"]')!;
  const shown = (node: ParentNode): string =>
    settingRow(node, 'Main branch').querySelector('.orbit-combobox-value')?.textContent ?? '';
  const menu = (): HTMLElement[] => [...document.body.querySelectorAll<HTMLElement>('[role="listbox"] [role="option"]')];
  async function pick(node: HTMLElement, name: string): Promise<void> {
    await pointerPress(field(node), 'the Main branch field');
    await until(() => menu().length > 0, 'the Main branch menu');
    await pointerPress(menu().find((option) => option.querySelector('.main-branch-option')?.textContent === name), name);
  }

  it('draws Main branch under Tasks land on, says a save there is the repository’s next default, and names it everywhere', async () => {
    server.view = onMaster();
    const node = await mount();
    expect(labels(node)).toEqual(['Tasks land on', 'Main branch', 'Coordinator', 'At most', 'Landing check', 'Merge check', 'Escalate after']);
    expect(shown(node)).toBe('master');
    expect(field(node).disabled).toBe(false);
    expect(settingRow(node, 'Main branch').querySelector('.project-integration-setting-hint')?.textContent).toBe(
      'Tasks start from it, and the project’s work ends up on it. New projects in acme/payments-api start '
      + 'with your last choice.');
    expect(settingRow(node, 'Tasks land on').textContent).toContain('Directly into master');
    expect(settingRow(node, 'Tasks land on').textContent).toContain(
      'For a single task or an urgent fix. Every merge into master asks you.');
    expect(settingRow(node, 'Coordinator').textContent).toContain(
      'merges the branch into master once the merge check passes — with a receipt you can revert');
    expect(settingRow(node, 'Merge check').textContent).toContain(
      'Runs before merging into master.');
    expect(node.textContent).toContain('Stops new tasks, wake-ups and merges into master. Running tasks finish.');
    expect(node.textContent).not.toMatch(/\bmain\./u);
  });

  it('tags the owner’s last choice for the repository in the menu', async () => {
    server.view = onMaster();
    const node = await mount();
    await pointerPress(field(node), 'the Main branch field');
    await until(() => menu().length > 0, 'the Main branch menu');
    expect(menu().map((option) => option.textContent)).toEqual(['develop', 'masterlast chosen', 'release/2.4']);
    expect(document.body.querySelector('.main-branch-menu-head')?.textContent).toBe('Branches in payments-api');
  });

  it('saves a main branch picked here to the integration door, as a full ref', async () => {
    server.view = onMaster();
    const node = await mount();
    expect(button(node, RUN_SAVE).disabled).toBe(true);
    await pick(node, 'develop');
    expect(shown(node)).toBe('develop');
    // The sentences follow the branch being chosen.
    expect(settingRow(node, 'Coordinator').textContent).toContain('merges the branch into develop');
    await save(node, 1);
    expect(writes).toEqual([
      { method: 'PATCH', path: `/projects/${PROJECT}/integration`, body: { upstreamRef: 'refs/heads/develop' } },
    ]);
  });

  it('saves the line and the main branch together, and nothing for a main branch picked back to where it was', async () => {
    server.view = onMaster({ line: null, lineAbsentReason: 'NOT_DECIDED', ref: null, source: null });
    const node = await mount();
    await pick(node, 'develop');
    await pick(node, 'master');
    expect(button(node, RUN_SAVE).disabled).toBe(true);
    await press(lineInput(node, 'MAIN'));
    await pick(node, 'release/2.4');
    await save(node, 1);
    expect(writes).toEqual([{
      method: 'PATCH',
      path: `/projects/${PROJECT}/integration`,
      body: { line: 'MAIN', upstreamRef: 'refs/heads/release/2.4' },
    }]);
  });

  it('stands an unbound project on the branch binding would give it, and writes it only when changed', async () => {
    server.view = onMaster({ upstreamRef: null, upstreamChosenAt: null });
    const node = await mount();
    expect(shown(node)).toBe('master');
    await type(settingRow(node, 'Merge check').querySelector<HTMLInputElement>('input')!, 'make test');
    await save(node, 1);
    expect(writes).toEqual([
      { method: 'PATCH', path: `/projects/${PROJECT}/integration`, body: { mergeCheckCommand: 'make test' } },
    ]);
  });

  it('is read-only once the project started integrating, with why under it, naming the main branch', async () => {
    server.view = onMaster({ locked: true, startedAt: new Date(Date.now() - 3 * 24 * 60 * 60 * 1000).toISOString() });
    const node = await mount();
    expect(field(node).disabled).toBe(true);
    expect(settingRow(node, 'Main branch').querySelector('.project-integration-setting-hint')?.textContent).toBe(
      'This project started integrating 3d ago, so the line it lands on and its main branch can no longer '
      + 'change. Merge it into master, or give up the branch, to start another.');
    // Said once, under the second of the two: the line's own row no longer carries it.
    expect(settingRow(node, 'Tasks land on').textContent).not.toContain('started integrating');
    expect(settingRow(node, 'Tasks land on').textContent).toContain('Directly into master');
    expect(button(node, RUN_SAVE).disabled).toBe(true);
  });

  it('draws no Main branch for a project with no repository, and keeps why the line is locked under the line', async () => {
    server.view = viewOf({ repository: null, branches: null });
    const node = await mount();
    expect(labels(node)).toEqual(['Tasks land on', 'Coordinator', 'At most', 'Landing check', 'Merge check', 'Escalate after']);
    expect(settingRow(node, 'Tasks land on').textContent).toContain(runLineLocked('2h ago'));
    expect(node.querySelector('.main-branch-select')).toBeNull();
  });
});

// ── how the work reaches main (§10.5 O-L1) ──────────────────────────────────────────────────────

const deliveryInput = (node: ParentNode, mode: 'PLATFORM' | 'AGENT_PUSH'): HTMLInputElement =>
  settingRow(node, 'Delivery').querySelector<HTMLInputElement>(`input[value="${mode}"]`)!;

describe('How it runs — how the work reaches main', () => {
  it('offers the agent pushing on a main line, even once it started, and writes the choice alone', async () => {
    server.view = viewOf({ line: 'MAIN', ref: 'main', deliveryMode: 'PLATFORM', deliveryModeChosenAt: null });
    const node = await mount();
    expect(labels(node)).toEqual(['Tasks land on', 'Delivery', 'Coordinator', 'At most', 'Landing check', 'Merge check', 'Escalate after']);
    expect(deliveryInput(node, 'PLATFORM').checked).toBe(true);
    // The line is locked; the delivery mode is not (O-L1).
    expect(lineInput(node, 'MAIN').disabled).toBe(true);
    expect(deliveryInput(node, 'AGENT_PUSH').disabled).toBe(false);
    const row = settingRow(node, 'Delivery').textContent ?? '';
    expect(row).toContain('Orbit lands it');
    expect(row).toContain('The agent doesn’t push to main: Orbit lands its branch once the work is accepted.');
    expect(row).toContain('The agent pushes it');
    expect(row).toContain(
      'No merge card. The agent pushes to main itself, and Orbit records each commit once it sees it there.');
    expect(settingRow(node, 'Merge check').textContent).toContain(RUN_MERGE_CHECK_HINT);

    await press(deliveryInput(node, 'AGENT_PUSH'));
    // The coordinator's row no longer says a merge into main asks you: nothing of Orbit's merges there now.
    expect(settingRow(node, 'Coordinator').textContent).toContain('The agent pushes each task’s work to main itself.');
    expect(settingRow(node, 'Coordinator').textContent).not.toContain(RUN_AUTOMATIC_HINT_MAIN);
    // …and the merge check is the agent's to run.
    expect(settingRow(node, 'Merge check').textContent).toContain(
      'Run by the agent before it pushes, on its work rebased onto main. Orbit doesn’t run it.');
    expect(settingRow(node, 'Merge check').textContent).not.toContain(RUN_MERGE_CHECK_HINT);
    await save(node, 1);

    expect(writes).toEqual([
      { method: 'PATCH', path: `/projects/${PROJECT}/integration`, body: { deliveryMode: 'AGENT_PUSH' } },
    ]);
  });

  it('does not offer it on a project branch, and says why — the door would refuse it', async () => {
    server.view = viewOf({ deliveryMode: 'PLATFORM', deliveryModeChosenAt: null });
    const node = await mount();
    expect(deliveryInput(node, 'PLATFORM').checked).toBe(true);
    expect(deliveryInput(node, 'AGENT_PUSH').disabled).toBe(true);
    expect(settingRow(node, 'Delivery').textContent).toContain(
      'The agent can push only on a project that lands directly into main. On a project branch, Orbit lands the work.');
    expect(settingRow(node, 'Delivery').textContent).not.toContain('Orbit records each commit');
    await press(deliveryInput(node, 'AGENT_PUSH'));
    expect(button(node, RUN_SAVE).disabled).toBe(true);
  });

  it('does not offer it while nobody decided the line, and writes it with main once main is chosen', async () => {
    server.view = { ...undecided(), deliveryMode: 'PLATFORM', deliveryModeChosenAt: null };
    const node = await mount();
    expect(deliveryInput(node, 'AGENT_PUSH').disabled).toBe(true);
    await press(lineInput(node, 'MAIN'));
    expect(deliveryInput(node, 'AGENT_PUSH').disabled).toBe(false);
    await press(deliveryInput(node, 'AGENT_PUSH'));
    // The line it needs travels in the same write (O-L1: AGENT_PUSH on an undecided line needs MAIN).
    await save(node, 1);
    expect(writes).toEqual([
      { method: 'PATCH', path: `/projects/${PROJECT}/integration`, body: { line: 'MAIN', deliveryMode: 'AGENT_PUSH' } },
    ]);
  });

  it('takes the delivery back to Orbit’s in the same write that moves an agent-push line off main', async () => {
    server.view = viewOf({
      line: 'MAIN', ref: 'main', locked: false, startedAt: null, deliveryMode: 'AGENT_PUSH',
      deliveryModeChosenAt: '2026-10-28T09:00:00.000Z',
    });
    const node = await mount();
    expect(deliveryInput(node, 'AGENT_PUSH').checked).toBe(true);
    // Directly into main says no merge asks anybody while the agent pushes.
    expect(settingRow(node, 'Tasks land on').textContent)
      .toContain('For a single task or an urgent fix. The agent pushes each task’s work to main itself.');
    expect(settingRow(node, 'Tasks land on').textContent).not.toContain(RUN_LINE_MAIN_HINT);

    await press(lineInput(node, 'PROJECT_BRANCH'));
    expect(deliveryInput(node, 'PLATFORM').checked).toBe(true);
    expect(deliveryInput(node, 'AGENT_PUSH').disabled).toBe(true);
    await save(node, 1);
    expect(writes).toEqual([
      { method: 'PATCH', path: `/projects/${PROJECT}/integration`, body: { line: 'PROJECT_BRANCH', deliveryMode: 'PLATFORM' } },
    ]);
  });

  it('says the door’s refusal in its own words', async () => {
    server.view = viewOf({ line: 'MAIN', ref: 'main', deliveryMode: 'PLATFORM', deliveryModeChosenAt: null });
    server.door = async () => {
      throw new ApiError('this project has no repository to integrate into', 409, 'INTEGRATION_REPOSITORY_UNKNOWN');
    };
    const node = await mount();
    await press(deliveryInput(node, 'AGENT_PUSH'));
    await save(node, 1);
    await until(() => (node.textContent ?? '').includes(RUN_NOT_SAVED), 'the refusal');
    expect(node.textContent).toContain('this project has no repository to integrate into');
  });

  it('draws Delivery straight under Tasks land on, before Main branch', async () => {
    server.view = viewOf({
      line: 'MAIN', ref: 'main', repository: 'acme/payments-api', deliveryMode: 'PLATFORM', deliveryModeChosenAt: null,
    });
    const node = await mount();
    expect(labels(node)).toEqual(
      ['Tasks land on', 'Delivery', 'Main branch', 'Coordinator', 'At most', 'Landing check', 'Merge check', 'Escalate after']);
    expect(settingRow(node, 'Delivery').id).toBe(RUN_DELIVERY_ANCHOR);
  });

  it('draws no Delivery row for a server that predates it', async () => {
    server.view = viewOf({ line: 'MAIN', ref: 'main' });
    const node = await mount();
    expect(labels(node)).not.toContain('Delivery');
  });
});

describe('How it runs — switching to the agent while a merge is waiting', () => {
  const promotionIn = (state: PromotionState): ProjectPromotionView =>
    ({ promotionId: 'p1', state, sourceRef: 'orbit/fix-export', upstreamRef: 'refs/heads/main' }) as unknown as ProjectPromotionView;
  const onMain = () => viewOf({ line: 'MAIN', ref: 'main', deliveryMode: 'PLATFORM', deliveryModeChosenAt: null });
  const dialog = (): HTMLElement | null =>
    document.body.querySelector<HTMLElement>('.orbit-overlay-footer')?.closest<HTMLElement>('[role="dialog"], [role="alertdialog"]')
    ?? null;
  const dialogButton = (label: string): HTMLButtonElement =>
    button(dialog()!, label);
  /** The candidate read, and the block drawn again from it. */
  async function candidateRead(): Promise<void> {
    await until(() => client!.getQueryState(['project', PROJECT, 'promotion'])?.status === 'success', 'the candidate');
    for (let n = 0; n < 5; n += 1) await turn();
  }

  for (const state of ['CHECKING', 'READY', 'CONFIRMED', 'RECHECKING'] as const) {
    it(`asks first while a candidate is ${state}, and keeps the choice once confirmed`, async () => {
      server.view = onMain();
      server.promotion = promotionIn(state);
      const node = await mount();
      await candidateRead();
      await press(deliveryInput(node, 'AGENT_PUSH'));
      await until(() => dialog() !== null, 'the question');
      expect(dialog()!.textContent).toContain('Let the agent push to main?');
      expect(dialog()!.textContent).toContain(
        'Tasks finished from now on are pushed by their agent: no merge card, and Orbit merges nothing into main. '
        + 'Merges already waiting for you stay until you answer them.');
      expect(deliveryInput(node, 'AGENT_PUSH').checked).toBe(false);
      await press(dialogButton('Let the agent push'));
      await until(() => dialog() === null, 'the question to close');
      expect(deliveryInput(node, 'AGENT_PUSH').checked).toBe(true);
      await save(node, 1);
      expect(writes).toEqual([
        { method: 'PATCH', path: `/projects/${PROJECT}/integration`, body: { deliveryMode: 'AGENT_PUSH' } },
      ]);
    });
  }

  it('leaves Orbit’s way chosen and writes nothing on Cancel', async () => {
    server.view = onMain();
    server.promotion = promotionIn('READY');
    const node = await mount();
    await candidateRead();
    await press(deliveryInput(node, 'AGENT_PUSH'));
    await until(() => dialog() !== null, 'the question');
    await press(dialogButton('Cancel'));
    await until(() => dialog() === null, 'the question to close');
    expect(deliveryInput(node, 'PLATFORM').checked).toBe(true);
    expect(button(node, RUN_SAVE).disabled).toBe(true);
    expect(writes).toEqual([]);
  });

  for (const promotion of [null, promotionIn('MERGED'), promotionIn('DECLINED'), promotionIn('BLOCKED')]) {
    it(`does not ask with ${promotion ? `a ${promotion.state} candidate` : 'no candidate'}`, async () => {
      server.view = onMain();
      server.promotion = promotion;
      const node = await mount();
      await candidateRead();
      await press(deliveryInput(node, 'AGENT_PUSH'));
      for (let n = 0; n < 5; n += 1) await turn();
      expect(dialog()).toBeNull();
      expect(deliveryInput(node, 'AGENT_PUSH').checked).toBe(true);
    });
  }
});

const dialog = (): HTMLElement | null =>
  document.body.querySelector<HTMLElement>('.orbit-overlay-footer')?.closest<HTMLElement>('[role="dialog"], [role="alertdialog"]') ?? null;
const dialogButton = (label: string): HTMLButtonElement => button(dialog()!, label);
async function unmountAll(): Promise<void> {
  const mounted = root;
  root = null;
  if (mounted) await act(async () => mounted.unmount());
  container?.remove();
  container = null;
}

const pressMode = (row: ParentNode, label: string): Promise<void> => {
  const item = [...row.querySelectorAll<HTMLElement>('[role="radio"]')].find((entry) => entry.textContent === label);
  if (!item) throw new Error(`no ${label} in the landing check switch`);
  return press(item);
};

describe('Landing check — who set it, and No check (revision 42 part two, board 03)', () => {
  const setBy = (by: 'OWNER' | 'COORDINATOR' | 'CARD' | 'START', command: string | null) => ({
    landingCheck: { command, setBy: by, setBySessionId: null, setAt: new Date(Date.now() - 12 * 60_000).toISOString() },
  });
  it('draws the three-way switch on the stored value, with a badge and the time under the command', async () => {
    for (const [by, badge] of [['COORDINATOR', 'Coordinator'], ['OWNER', 'You'], ['CARD', 'Approved on a card'], ['START', 'Set at start']] as const) {
      server.view = viewOf({ landingCheckCommand: 'npm run check:landing', ...setBy(by, 'npm run check:landing') });
      const node = await mount();
      const row = settingRow(node, 'Landing check');
      expect([...row.querySelectorAll('[role="radio"]')].map((item) => item.textContent)).toEqual(['Merge check', 'Command', 'No check']);
      expect(row.querySelector('[role="radio"][aria-checked="true"]')?.textContent).toBe('Command');
      expect(row.querySelector('.project-landing-origin .project-landing-badge')?.textContent).toBe(badge);
      expect(row.querySelector('.project-landing-origin-time')?.textContent).toBe('set 12m ago');
      await unmountAll();
    }
  });
  it('reads no-check as its own value, writes it by name, and says what it means', async () => {
    server.view = viewOf({ landingCheckCommand: null, ...setBy('OWNER', 'NONE'), landingCheckCommandAbsentReason: 'NONE' });
    const node = await mount();
    const row = settingRow(node, 'Landing check');
    expect(row.querySelector('[role="radio"][aria-checked="true"]')?.textContent).toBe('No check');
    expect(row.textContent).toContain('Tasks land with only their own acceptance. The merge check still runs before main.');
    expect(row.querySelector('.project-landing-who')?.textContent).toContain('Set at start');
    expect(row.querySelector('input[aria-label="Landing check Timeout (seconds)"]')).toBeNull();
    await pressMode(row, 'Merge check');
    await save(node, 1);
    expect(writes[0]?.body).toEqual({ landingCheckCommand: null });
  });
  it('sends landingCheck NONE when the owner picks No check', async () => {
    server.view = viewOf({ landingCheckCommand: 'make quick', ...setBy('COORDINATOR', 'make quick') });
    const node = await mount();
    await pressMode(settingRow(node, 'Landing check'), 'No check');
    await save(node, 1);
    expect(writes[0]?.body).toEqual({ landingCheck: 'NONE' });
  });
});

const CHANGES = [
  { id: 'c1', projectId: PROJECT, taskId: null, field: 'LANDING_CHECK', origin: 'COORDINATOR',
    oldValue: { command: 'npm run check:landing', timeoutSeconds: null, none: false },
    newValue: { command: null, timeoutSeconds: null, none: true },
    reason: 'This project only changes infrastructure; the command has nothing to build.', writtenBySessionId: 's',
    revertsChangeId: null, revertedAt: null, revertible: true, createdAt: new Date(Date.now() - 12 * 60_000).toISOString() },
  { id: 'c2', projectId: PROJECT, taskId: '350fMiNUjSVyj5VGo47lF', field: 'TASK_LANDING_CHECK_EXEMPT', origin: 'COORDINATOR',
    oldValue: { exempt: false, reason: null }, newValue: { exempt: true, reason: 'x' },
    reason: 'Only moves cron entries.', writtenBySessionId: 's',
    revertsChangeId: null, revertedAt: new Date(Date.now() - 60_000).toISOString(), revertible: false,
    createdAt: new Date(Date.now() - 20 * 60_000).toISOString() },
  { id: 'c3', projectId: PROJECT, taskId: null, field: 'LANDING_CHECK', origin: 'OWNER',
    oldValue: { command: null, timeoutSeconds: null, none: false },
    newValue: { command: 'npm run check:landing', timeoutSeconds: null, none: false },
    reason: null, writtenBySessionId: null, revertsChangeId: null, revertedAt: null, revertible: false,
    createdAt: new Date(Date.now() - 2 * 86_400_000).toISOString() },
] as unknown as RunSettingsProject['settingChanges'];

describe("Coordinator's changes (board 05)", () => {
  it('draws no row while the server lists none', async () => {
    const node = await mount(projectOf());
    expect(node.querySelector('.project-changes-row')).toBeNull();
  });
  it('lists each change with who and when, offers Revert only where the server says revertible, and shows a reverted one', async () => {
    const node = await mount(projectOf({ settingChanges: CHANGES }));
    const entry = node.querySelector<HTMLElement>('.project-changes-row')!;
    expect(entry.textContent).toBe('Coordinator’s changes3 changes ›');
    await press(entry);
    const rows = [...node.querySelectorAll<HTMLElement>('.project-change-row')];
    expect(rows).toHaveLength(3);
    expect(rows[0]!.textContent).toContain('npm run check:landing → No check');
    expect(rows[0]!.querySelector('.project-landing-badge')?.textContent).toBe('Coordinator');
    expect(rows[0]!.querySelector('button')?.textContent).toBe('Revert');
    expect(rows[1]!.querySelector('button')).toBeNull();
    expect(rows[1]!.textContent).toContain('not exempt → exempt');
    expect(rows[1]!.textContent).toContain('Reverted by you · 1m ago · coordinator needs a card for this field');
    expect(rows[2]!.querySelector('button')).toBeNull();
    expect(rows[2]!.textContent).toContain('Your change · nothing to revert');
  });
  it('shows Your change · nothing to revert on an owner row, including the row a revert writes', async () => {
    const revertRow = { id: 'c4', projectId: PROJECT, taskId: null, field: 'LANDING_CHECK', origin: 'OWNER',
      oldValue: { command: null, timeoutSeconds: null, none: true },
      newValue: { command: 'npm run check:landing', timeoutSeconds: null, none: false },
      reason: null, writtenBySessionId: null, revertsChangeId: 'c1', revertedAt: null, revertible: false,
      createdAt: new Date(Date.now() - 30_000).toISOString() };
    const node = await mount(projectOf({ settingChanges: [revertRow, ...CHANGES] as unknown as RunSettingsProject['settingChanges'] }));
    await press(node.querySelector<HTMLElement>('.project-changes-row')!);
    const rows = [...node.querySelectorAll<HTMLElement>('.project-change-row')];
    expect(rows[0]!.querySelector('button')).toBeNull();
    expect(rows[0]!.querySelector('.project-change-action')?.textContent).toBe('Your change · nothing to revert');
    expect(rows[0]!.querySelector('.project-landing-badge')?.textContent).toBe('You');
  });
  it.each([
    ['SETTING_CHANGE_NOT_CURRENT', 'This field has changed since, so putting back the old value would undo a later change. Nothing was written.'],
    ['SETTING_CHANGE_NOT_REVERTIBLE', 'Only a change the coordinator made without a card can be reverted. This one is yours or was approved on a card. Nothing was written.'],
    ['SETTING_CHANGE_ALREADY_REVERTED', 'This change was already reverted. Nothing was written.'],
  ])('reads a 409 %s as a plain sentence in place', async (code, sentence) => {
    server.door = async () => { throw new ApiError('conflict', 409, code); };
    const node = await mount(projectOf({ settingChanges: CHANGES }));
    await press(node.querySelector<HTMLElement>('.project-changes-row')!);
    await press(node.querySelector<HTMLElement>('.project-change-row button')!);
    await until(() => dialog() !== null, 'the question');
    await press(dialogButton('Revert'));
    await until(() => node.querySelector('.project-changes .start-card-warn') !== null, 'the sentence');
    expect(node.querySelector('.project-changes .start-card-warn')!.textContent).toBe(sentence);
  });
  it('asks first, says what it will do, and posts the revert only on confirm', async () => {
    const node = await mount(projectOf({ settingChanges: CHANGES }));
    await press(node.querySelector<HTMLElement>('.project-changes-row')!);
    await press(node.querySelector<HTMLElement>('.project-change-row button')!);
    await until(() => dialog() !== null, 'the question');
    expect(dialog()!.textContent).toContain('Revert this change?');
    expect(dialog()!.textContent).toContain('Landing check goes back from No check to npm run check:landing.');
    expect(dialog()!.textContent).toContain('The coordinator can no longer change this field without a card.');
    expect(writes).toEqual([]);
    await press(dialogButton('Revert'));
    await until(() => writes.length === 1, 'the revert');
    expect(writes[0]).toEqual({ method: 'POST', path: `/projects/${PROJECT}/setting-changes/c1/revert`, body: undefined });
  });
});

describe('Landing check settings', () => {
  it('reads independent inheritance, writes the exact command and timeout through integration PATCH', async () => {
    server.view = viewOf({ landingCheckCommand: null, landingCheckTimeoutSeconds: null, mergeCheckTimeoutSeconds: 900 });
    const node = await mount();
    const row = settingRow(node, 'Landing check');
    const timeout = row.querySelector<HTMLInputElement>('input[aria-label="Landing check Timeout (seconds)"]')!;
    expect(timeout.placeholder).toBe('Uses merge check timeout');
    expect(timeout.closest('.project-check-timeout')).not.toBeNull();
    expect(row.textContent).toContain('Uses merge check:');
    expect(row.textContent).toContain('Uses merge check timeout: 900 seconds');
    expect(row.textContent).toContain('Leave blank to use the merge check timeout.');
    await pressMode(row, 'Command');
    expect(row.textContent).toContain('Runs when a task lands on the project branch.');
    await type(row.querySelector<HTMLInputElement>('input[aria-label="Landing check"]')!, '  make quick  ');
    await type(row.querySelector<HTMLInputElement>('input[aria-label="Landing check Timeout (seconds)"]')!, '600');
    await save(node, 1);
    expect(writes).toEqual([{ method: 'PATCH', path: `/projects/${PROJECT}/integration`,
      body: { landingCheckCommand: '  make quick  ', landingCheckTimeoutSeconds: 600 } }]);
  });
  it('sends explicit nulls to restore independent inheritance', async () => {
    server.view = viewOf({ landingCheckCommand: 'make quick', landingCheckTimeoutSeconds: 600 });
    const node = await mount();
    const row = settingRow(node, 'Landing check');
    await type(row.querySelector<HTMLInputElement>('input[aria-label="Landing check"]')!, ' ');
    await type(row.querySelector<HTMLInputElement>('input[aria-label="Landing check Timeout (seconds)"]')!, '');
    await save(node, 1);
    expect(writes[0]?.body).toEqual({ landingCheckCommand: null, landingCheckTimeoutSeconds: null });
  });
  it('keeps MAIN read-only and does not urge configuring checks when both are absent', async () => {
    server.view = viewOf({ line: 'MAIN', landingCheckCommand: null, mergeCheckCommand: null });
    const node = await mount();
    expect(settingRow(node, 'Landing check').textContent).toContain('Not used when tasks land directly on main.');
    expect(settingRow(node, 'Landing check').querySelector('input')).toBeNull();
    expect(node.textContent).not.toContain('Set a landing check or merge check command.');
  });
});

describe('How it runs — no Delivers row', () => {
  it('draws no Code / Not code choice: landing follows the commits each task delivers', async () => {
    const node = await mount();
    expect(labels(node)).not.toContain('Delivers');
    expect(node.querySelector('input[value="NOT_CODE"]')).toBeNull();
    expect(node.textContent).not.toContain('Not code');
  });
});

describe('Agent-First Landing settings (LANDING)', () => {
  const policyOf = (over: Partial<ProjectLandingPolicyDto> = {}): ProjectLandingPolicyDto => ({
    id: 'pol-1',
    projectId: PROJECT,
    upstreamRef: 'refs/heads/main',
    pendingUpstreamRef: null,
    authority: 'AUTOMATIC',
    policyText: '- Batch UI tasks on a staging branch.\n- Run web typecheck, affected vitest, copy check, and browser visual check.',
    hardGuardrails: [],
    legacyMergeCheckGuardrail: null,
    policyRevision: 1,
    confirmedAt: new Date(Date.now() - 4 * 60 * 60 * 1000).toISOString(),
    confirmedByUserId: 'user-1',
    updatedAt: new Date(Date.now() - 4 * 60 * 60 * 1000).toISOString(),
    ...over,
  });

  it('replaces INTEGRATION with LANDING and removes Escalate after and legacy check plumbing', async () => {
    server.policy = policyOf();
    const node = await mount();
    await until(() => node.querySelector('[data-landing-settings="agent-first"]') !== null, 'LANDING section');

    const landingGroup = node.querySelector<HTMLElement>('[data-landing-settings="agent-first"]')!;
    expect(landingGroup.querySelector('.project-run-settings-group-head')?.textContent).toBe(LANDING_POLICY_SETTINGS_COPY.SECTION);
    expect(labels(landingGroup)).toEqual(['Target', 'Into main', 'Landing policy', 'Hard guardrails']);
    expect(landingGroup.textContent).toContain('Direct push · PR fallback');
    expect(landingGroup.textContent).toContain('Automatic');
    expect(landingGroup.textContent).toContain('Ask me');
    expect(landingGroup.textContent).toContain('Your policy');
    expect(landingGroup.textContent).toContain('Confirmed at start');
    expect(landingGroup.textContent).toContain('Edit policy');
    expect(landingGroup.textContent).toContain('None ›');
    // Retired controls must not appear in LANDING.
    expect(landingGroup.textContent).not.toContain('Escalate after');
    expect(landingGroup.textContent).not.toContain('Landing check');
    expect(landingGroup.textContent).not.toContain('Timeout (seconds)');
    expect(landingGroup.textContent).not.toContain('Merge check');
    expect(landingGroup.textContent).not.toContain('Coordinator’s changes');
  });

  it('edits policy, toggles Into main and Hard guardrails, and writes PATCH /projects/:id/landing-policy', async () => {
    server.policy = policyOf();
    const node = await mount();
    await until(() => node.querySelector('[data-landing-settings="agent-first"]') !== null, 'LANDING section');
    const landingGroup = node.querySelector<HTMLElement>('[data-landing-settings="agent-first"]')!;

    // Switch Into main -> Ask me
    const askMeBtn = [...landingGroup.querySelectorAll<HTMLElement>('button, [role="radio"]')]
      .find((el) => (el.textContent ?? '').trim() === 'Ask me')!;
    await press(askMeBtn);

    // Open Edit policy and update text
    await press(button(landingGroup, 'Edit policy'));
    const textarea = landingGroup.querySelector<HTMLTextAreaElement>('textarea')!;
    await act(async () => {
      Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!.call(
        textarea,
        'Run web typecheck and visual verification before main.',
      );
      textarea.dispatchEvent(new Event('input', { bubbles: true }));
    });

    // Expand collapsed Hard guardrails and enable Require GitHub PR checks
    const guardrailsBtn = landingGroup.querySelector<HTMLButtonElement>('.landing-guardrails-toggle')!;
    await press(guardrailsBtn);
    const prCheckbox = landingGroup.querySelector<HTMLElement>('.landing-guardrail-pr [role="checkbox"], .landing-guardrail-pr input')!;
    await press(prCheckbox);
    expect(landingGroup.textContent).toContain('GitHub PR');
    expect(landingGroup.textContent).toContain('1 guardrail ⌄');

    await save(node, 1);
    expect(writes).toEqual([
      {
        method: 'PATCH',
        path: `/projects/${PROJECT}/landing-policy`,
        body: {
          authority: 'ASK_OWNER',
          policyText: 'Run web typecheck and visual verification before main.',
          hardGuardrails: [{ kind: 'REQUIRE_GITHUB_PR' }],
        },
      },
    ]);
  });
});

describe('LANDING_POLICY_CHANGE owner-request confirmation card', () => {
  const makePolicyChangeRequest = (over: Partial<OwnerRequest> = {}): OwnerRequest => ({
    id: 'req-pol-1',
    kind: 'LANDING_POLICY_CHANGE',
    state: 'PENDING',
    title: 'Update landing policy for “Agent-First Landing”?',
    why: 'Add full Postgres API suite whenever prisma/ files change.',
    blocksTaskIds: [],
    ifUnanswered: null,
    options: null,
    recommendedOption: null,
    steps: null,
    secretSpec: null,
    secretGrant: null,
    verifyHint: null,
    payload: {
      projectId: PROJECT,
      basePolicyRevision: 1,
      previousPolicyText: 'Run web typecheck only.',
      proposedPolicyText: 'Run web typecheck, and full Postgres API suite whenever prisma/ changes.',
      proposedAuthority: 'ASK_OWNER',
      reason: 'Add full Postgres API suite whenever prisma/ files change.',
    },
    expiresAt: null,
    askedBySessionId: 'coord-1',
    projectId: PROJECT,
    resolvedAt: null,
    resolvedByUserId: null,
    resolvedBySessionId: null,
    resolutionNote: null,
    answer: null,
    createdAt: new Date(Date.now() - 5 * 60 * 1000).toISOString(),
    ...over,
  });

  async function mountCard(request: OwnerRequest): Promise<HTMLElement> {
    (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
    const qc = new QueryClient({
      defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
    });
    client = qc;
    const node = document.createElement('div');
    document.body.appendChild(node);
    container = node;
    const tree = createRoot(node);
    root = tree;
    await act(async () => {
      tree.render(
        <MemoryRouter>
          <QueryClientProvider client={qc}>
            <OwnerRequestCard request={request} />
          </QueryClientProvider>
        </MemoryRouter>,
      );
    });
    return node;
  }

  it('renders current vs proposed policy and posts apply-landing-policy on Confirm', async () => {
    const req = makePolicyChangeRequest();
    server.door = async () => ({ ...req, state: 'DONE' });
    const node = await mountCard(req);

    expect(node.textContent).toContain('Update landing policy for “Agent-First Landing”?');
    expect(node.textContent).toContain('Run web typecheck only.');
    expect(node.textContent).toContain('Run web typecheck, and full Postgres API suite whenever prisma/ changes.');
    expect(node.textContent).toContain('Ask me');

    const confirmBtn = [...node.querySelectorAll<HTMLButtonElement>('button')]
      .find((b) => (b.textContent ?? '').includes(LANDING_POLICY_CHANGE_COPY.PRIMARY))!;
    await press(confirmBtn);
    await until(() => writes.length === 1, 'apply-landing-policy POST');
    expect(writes[0]).toEqual({
      method: 'POST',
      path: '/owner-requests/req-pol-1/apply-landing-policy',
      body: undefined,
    });
    await until(() => (node.textContent ?? '').includes(LANDING_POLICY_CHANGE_COPY.APPLIED), 'folded applied line');
  });

  it('shows stale state when server returns 409 LANDING_POLICY_CHANGE_STALE', async () => {
    const req = makePolicyChangeRequest();
    server.door = async () => {
      throw new ApiError('policy moved', 409, LANDING_POLICY_CHANGE_STALE);
    };
    const node = await mountCard(req);

    const confirmBtn = [...node.querySelectorAll<HTMLButtonElement>('button')]
      .find((b) => (b.textContent ?? '').includes(LANDING_POLICY_CHANGE_COPY.PRIMARY))!;
    await press(confirmBtn);
    await until(() => (node.textContent ?? '').includes(LANDING_POLICY_CHANGE_COPY.STALE), 'stale notice');
  });
});
