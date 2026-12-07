// @vitest-environment jsdom
import { QueryClient, QueryClientProvider, notifyManager } from '@tanstack/react-query';
import { act, useRef } from 'react';
import type { ReactNode } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { MemoryRouter, useNavigate } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type {
  ProjectIntegrationView,
  ProjectOpenItemRow,
  ProjectStartRequest,
  StartProjectRequestBody,
} from '@orbit/shared';
import { api, ApiError } from '../api';
import { START_LANDING_POLICY_COPY } from '../lib/landingPolicy';
import { MOBILE_QUERY } from '../lib/useMediaQuery';
import { START_REVIEW_COMPACT_BELOW, START_REVIEW_WIDE_FROM } from '../lib/startCardSystem';
import { meQuery } from '../lib/queries';
import { TRANSLATION_COPY } from '../lib/translation';
import { OWNER_LANG, ownerMe } from '../test/ownerCardTranslation';
import { useDecisionCardKeys } from './CardHotkey';
import { revealSettlementCard } from './DecisionRail';
import type { StandardSetConfirmationStanding } from '../lib/acceptanceConfirmation';
import {
  READY_TO_START,
  RUN_AUTOMATIC_HINT_MAIN,
  RUN_AUTOMATIC_HINT_PROJECT_BRANCH,
  RUN_AUTOMATIC_ON_CHECKED,
  RUN_AUTOMATIC_ON_MAIN,
  RUN_AUTOMATIC_ON_UNCHECKED,
  RUN_LANDING_CHECK_NOT_USED,
  RUN_LINE_MAIN_HINT,
  RUN_LINE_PROJECT_BRANCH_HINT,
  RUN_MERGE_CHECK_HINT,
  RUN_MERGE_CHECK_NONE_SAYS,
  RUN_MERGE_CHECK_TIMEOUT,
  RUN_MERGE_CHECK_TIMEOUT_HINT,
  RUN_MERGE_CHECK_TIMEOUT_UNIT,
  START_CHAT_PLACEHOLDER,
  START_NOT_RECORDED,
  START_OPEN_WHOLE_GRAPH,
  START_OPENS_COORDINATOR,
  START_PROJECT_ACTION,
  START_PROJECT_TITLE,
  START_REQUEST_GONE,
  START_TASK_GRAPH,
  START_VIEW_TASKS,
  planLevels,
  planTaskLabel,
  planTaskRest,
  runAutomaticSays,
  runSettingsLine,
  shortBranch,
  startAskedLine,
  startCardBranch,
  startBarCaption,
  startComesToYou,
  startExplanation,
  startHowItRunsNote,
  startNobodyAskedLine,
  startPageRow,
  startPlanHead,
  startWithin,
} from '../lib/projectStart';
import { LANDING_CHECK_COPY } from '../lib/landingCheck';
import {
  ACCEPTANCE_PLAN_CHANGE_PLACEHOLDER,
  ACCEPTANCE_SHOW_LESS_LABEL,
  SessionAcceptanceConfirmationCard,
  acceptancePlanChangePlaceholder,
  acceptanceReadLabel,
  type SettlementPlanChat,
} from './AcceptanceConfirmationCard';
import { ENTER_HINT } from './CardHotkey';
import { PROVENANCE_LABEL, shortSeal } from './CriteriaDecisionCard';
import { OWNER_SEND_BACK_ACTION } from './OwnerConfirmationCard';
import {
  ProjectStartDialog,
  SessionStartProjectCard,
  startBody,
  startDraftOf,
  startPlanView,
  startReviewLayout,
} from './StartProjectCard';

/**
 * "Start this project?" — drawn on the coordinator's request and never inferred, pressed once at
 * the start door with the settings on the card, and stale in place when the request it was drawn
 * for no longer stands.
 *
 * The words are asserted as the constants `lib/projectStart.ts` declares, and those constants
 * against the copy table where the sentence is the claim: OrbitKit's parity tests read the same
 * file, so a sentence drifting there would drift at three ends at once.
 */

vi.mock('../api', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../api')>();
  return { ...actual, api: vi.fn() };
});

/** The canvas is React Flow, which jsdom cannot lay out: whether the plan fits is the arithmetic's
 *  (`startPlanGraphFits`, ProjectDependencyGraph.test.tsx), so the answer is the test's to give.
 *  What stands in the card for that answer (`StartPlanGraph`, and the card around it) is the real
 *  code; `loads: false` is its chunk failing to arrive. */
const planGraph = vi.hoisted(() => ({ fits: false, loads: true }));
vi.mock('./StartPlanGraph', async (importOriginal) => {
  const actual = await importOriginal<typeof import('./StartPlanGraph')>();
  const { createElement } = await import('react');
  return {
    ...actual,
    default: function PlanGraphChunk(props: Parameters<typeof actual.default>[0]) {
      if (!planGraph.loads) throw new TypeError('Failed to fetch dynamically imported module');
      return createElement(actual.default, props);
    },
  };
});
vi.mock('./ProjectDependencyGraph', async () => {
  const { createElement } = await import('react');
  return {
    START_STRIP_CEILING: Number.POSITIVE_INFINITY,
    startPlanGraphFits: () => planGraph.fits,
    ProjectDependencyGraph: function StubCanvas({ embedded, preview, fullScreenOnly, onClose }: {
      embedded?: boolean;
      preview?: boolean;
      fullScreenOnly?: boolean;
      onClose?: () => void;
    }) {
      return fullScreenOnly
        ? createElement('button', { type: 'button', 'data-testid': 'start-task-graph', onClick: onClose }, 'close')
        : createElement('div', {
            'data-testid': 'start-plan-graph',
            'data-reading': embedded ? 'fitted' : preview ? 'preview' : 'pannable',
          });
    },
  };
});

/** Where a test sends the router, as a task opened from the card's graph would. */
let navigateTo: ((path: string) => void) | null = null;
function RouteHand(): null {
  const navigate = useNavigate();
  navigateTo = navigate;
  return null;
}

/** jsdom lays nothing out, so a clamped text never reads as cut; a test that needs one says which. */
function cutText(cut: { why?: boolean; criteria?: boolean }): () => void {
  const tall = (element: Element): boolean =>
    (cut.why === true && element.classList.contains('start-card-quote-text') && !element.classList.contains('is-open'))
    || (cut.criteria === true && element.classList.contains('settlement-card-criterion')
      && element.closest('.is-open') === null);
  const scroll = vi.spyOn(Element.prototype, 'scrollHeight', 'get').mockImplementation(function (this: Element) {
    return tall(this) ? 60 : 20;
  });
  const client = vi.spyOn(Element.prototype, 'clientHeight', 'get').mockImplementation(() => 20);
  return () => {
    scroll.mockRestore();
    client.mockRestore();
  };
}

const PROJECT = '34WvwUS8YMXfOfWbMqVuu';
const SEAL = `c2b4e16c4b59${'0'.repeat(52)}`;
const MOVED = `9c4f7a1bb001${'2'.repeat(52)}`;
const TITLE = 'Runner 页整页改版（iOS/macOS + web）';
const STARTED_AT = '2026-09-29T08:26:00.000Z';

const CRITERIA = [1, 2, 3, 4].map((n) => ({ id: `c${n}`, ordinal: n, text: `condition ${n} holds` }));

function standingOf(digest = SEAL): StandardSetConfirmationStanding {
  const material = CRITERIA.map((c) => ({ definitionId: c.id, revision: 1, contentHash: `h${c.ordinal}` }));
  return {
    state: 'UNCONFIRMED',
    confirmed: false,
    currentVersion: { digest, material },
    confirmation: null,
    changesSinceConfirmed: null,
    changesSinceConfirmedAbsentReason: 'NEVER_CONFIRMED',
  };
}

function requestOf(over: Partial<ProjectStartRequest> = {}): ProjectStartRequest {
  return {
    settings: {
      line: 'PROJECT_BRANCH',
      projectBranchName: `refs/heads/project/${PROJECT}`,
      maxConcurrentTasks: 3,
      mergeCheckCommand: 'cd src/web && npx tsc -b && npx vitest run',
    },
    why: 'B and C both build on A — one branch checks them together before main.',
    criteriaDigest: SEAL,
    planDigest: 'p'.repeat(64),
    repository: 'https://github.com/jianghailong-xy/orbit.git',
    // Filed empty since 2026-10-07: the check's warnings are the coordinator's.
    warnings: [],
    ...over,
  };
}

/** A warning an older server filed with a request, which the card no longer draws. */
const LEGACY_WARNING: ProjectStartRequest['warnings'][number] = {
  severity: 'WARN',
  code: 'START_CRITERION_CODELESS_UNDECLARED',
  message: 'criterion 1 is served only by work that looks like it produces no code',
  requiredAction: 'Declare the tasks that produce no code codeless',
  criterion: null,
  tasks: [],
};

function rowOf(itemId: string, request: ProjectStartRequest = requestOf()): ProjectOpenItemRow {
  return {
    itemId,
    kind: 'START_REQUEST',
    title: START_PROJECT_TITLE,
    detailLine: '',
    assignee: 'OWNER',
    assigneeReason: 'DEFAULT',
    waitingSince: new Date(Date.now() - 2_000).toISOString(),
    escalateAt: null,
    escalatedAt: null,
    taskId: null,
    sessionId: null,
    promotionId: null,
    fuseEpisodeId: null,
    delivery: { state: 'NOT_REQUIRED', sessionId: null, at: null },
    actions: [],
    question: null,
    facts: null,
    startRequest: request,
  };
}

/** The plan of the mock: A, then B and C, then D after B, then E after C and D — four tasks settled on
 *  their evidence and the last one, the go-live, confirmed by the owner. */
const GRAPH = {
  marks: [
    ['task-a', 'A · 提醒规则做成两端共用的真源', 'EVIDENCE_JUDGMENT'],
    ['task-b', 'B · OrbitKit：提醒规则、文案、DTO 与接口', 'EVIDENCE_JUDGMENT'],
    ['task-c', 'C · web：Runners 列表与 runner 详情页', 'EVIDENCE_JUDGMENT'],
    ['task-d', 'D · iOS/macOS：Runners 列表、Add Runner、Edit', 'EVIDENCE_JUDGMENT'],
    ['task-e', 'E · 上线', 'OWNER_CONFIRMED'],
  ].map(([id, title, completionCriterion]) => ({
    kind: 'TASK', id, taskId: id, title, status: 'OPEN', parentTaskId: null, completionCriterion, autoRunWhenReady: true,
  })),
  edges: [
    ['task-a', 'task-b'],
    ['task-a', 'task-c'],
    ['task-b', 'task-d'],
    ['task-c', 'task-e'],
    ['task-d', 'task-e'],
  ].map(([sourceMarkId, targetMarkId]) => ({ sourceMarkId, targetMarkId })),
  taskCount: 5,
  folded: false,
  truncated: false,
  limits: { maxTasks: 500, maxMarks: 500 },
};

type Answer<T> = T | Error;

const server: {
  standing: Answer<StandardSetConfirmationStanding>;
  document: Answer<Record<string, unknown>>;
  row: ProjectOpenItemRow | null;
  /** The project's integration view; null leaves the read unanswered, as a project the card cannot
   *  say has a repository. */
  integration: Answer<ProjectIntegrationView> | null;
  door: (body: StartProjectRequestBody) => Promise<unknown>;
} = {
  standing: standingOf(),
  document: {},
  row: null,
  integration: null,
  door: async () => ({}),
};

const documentOf = (startedAt: string | null = null): Record<string, unknown> => ({
  title: TITLE,
  status: 'OPEN',
  coordinatorEnabled: false,
  coordinatorSessionId: 'coordinator-1',
  exceptionEscalationSeconds: 7_200,
  startedAt,
  _count: { tasks: 5 },
  acceptanceCriteriaItems: CRITERIA,
});

const requests: string[] = [];
const bodies: StartProjectRequestBody[] = [];
const armed: SettlementPlanChat[] = [];
const reports: Array<boolean | string | null> = [];

let root: Root | null = null;
let container: HTMLDivElement | null = null;
let client: QueryClient | null = null;
let narrow = false;
// The width the review surface is laid out at (0: not measured), and whether the window answers every
// min-width query: the layout must follow the first and never the second.
let surfaceWidth = 0;
let windowWide = false;

function answer<T>(value: Answer<T>): Promise<T> {
  return value instanceof Error ? Promise.reject(value) : Promise.resolve(value);
}

beforeEach(() => {
  narrow = false;
  surfaceWidth = 0;
  windowWide = false;
  startedCalls = 0;
  planGraph.fits = false;
  planGraph.loads = true;
  navigateTo = null;
  server.standing = standingOf();
  server.document = documentOf();
  server.row = rowOf('item-1');
  server.integration = null;
  server.door = async () => {
    // A start the door took: the project is started, the request answered.
    server.document = documentOf(STARTED_AT);
    server.row = null;
    return {};
  };
  requests.length = 0;
  bodies.length = 0;
  armed.length = 0;
  reports.length = 0;
  // The merge check's box grows with its command (the Textarea's autoSize), which watches its own size;
  // the review surface (`StartReviewSurface`) is told its own width, as a browser lays it out.
  vi.stubGlobal('ResizeObserver', class {
    private readonly told: ResizeObserverCallback;
    constructor(told: ResizeObserverCallback) {
      this.told = told;
    }
    observe(target: Element): void {
      if (!target.classList.contains('start-review') || surfaceWidth <= 0) return;
      this.told([{ target, contentRect: { width: surfaceWidth } } as unknown as ResizeObserverEntry],
        this as unknown as ResizeObserver);
    }
    unobserve(): void {}
    disconnect(): void {}
  });
  // The width `StartPlanGraph` measures its plan area at; jsdom lays nothing out.
  vi.spyOn(HTMLElement.prototype, 'clientWidth', 'get').mockReturnValue(650);
  vi.stubGlobal('matchMedia', (query: string) => ({
    matches: (narrow && query === MOBILE_QUERY) || (windowWide && query.includes('min-width')), media: query, onchange: null,
    addListener: () => {}, removeListener: () => {},
    addEventListener: () => {}, removeEventListener: () => {}, dispatchEvent: () => false,
  }));
  vi.mocked(api).mockImplementation((async (path: string, init?: { method?: string; body?: StartProjectRequestBody }) => {
    if (init?.method === 'POST' && path === `/projects/${PROJECT}/start`) {
      requests.push(`POST ${path}`);
      bodies.push(init.body!);
      return server.door(init.body!);
    }
    requests.push(`GET ${path}`);
    if (path === `/projects/${PROJECT}/acceptance/confirmation`) return answer(server.standing);
    if (path === `/projects/${PROJECT}/open-items`) {
      return { needsYou: [], withCoordinator: [], startRequest: server.row };
    }
    if (path === `/projects/${PROJECT}/dependency-graph`) return GRAPH;
    if (path === `/projects/${PROJECT}/integration` && server.integration) return answer(server.integration);
    if (path === `/projects/${PROJECT}`) return answer(server.document);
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
  vi.restoreAllMocks();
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

let startedCalls = 0;

async function mount(
  options: { router?: boolean; bare?: boolean; dialog?: boolean; own?: boolean; onViewTasks?: () => void } = {},
): Promise<{ node: HTMLElement; qc: QueryClient }> {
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
      <MemoryRouter initialEntries={[`/projects/${PROJECT}`]}>
        <RouteHand />
        <QueryClientProvider client={qc}>
          {options.own ? (
            <ProjectStartDialog projectId={PROJECT} open onClose={() => { startedCalls += 1; }} />
          ) : options.dialog ? (
            <ProjectStartDialog projectId={PROJECT} asked open onClose={() => { startedCalls += 1; }} />
          ) : options.bare ? (
            <SessionStartProjectCard projectId={PROJECT} bare onStarted={() => { startedCalls += 1; }} />
          ) : options.router ? (
            <SessionAcceptanceConfirmationCard
              projectId={PROJECT}
              onOpenQuestion={(question) => reports.push(question)}
              onChatAbout={(plan) => armed.push(plan)}
            />
          ) : (
            <SessionStartProjectCard
              projectId={PROJECT}
              onOpen={(open) => reports.push(open)}
              onChatAbout={(plan) => armed.push(plan)}
              onViewTasks={options.onViewTasks}
            />
          )}
        </QueryClientProvider>
      </MemoryRouter>,
    );
  });
  return { node, qc };
}

const cardIn = (_node: ParentNode): HTMLElement | null => document.querySelector<HTMLElement>('.start-card');

async function delivered(options: { onViewTasks?: () => void } = {}) {
  const { node, qc } = await mount(options);
  await until(
    () => cardIn(node) !== null
      && cardIn(node)!.querySelector('.start-card-plan span, .start-card-plan [data-testid="start-plan-graph"]') !== null,
    'the card and its plan',
  );
  // The conversation draws the preview on every width; its press opens the whole card.
  const preview = node.querySelector<HTMLButtonElement>('.review-card-preview');
  if (preview && preview.getAttribute('aria-expanded') !== 'true') {
    await act(async () => preview.click());
    await until(() => preview.getAttribute('aria-expanded') === 'true', 'the review to open');
  }
  const card = (): HTMLElement => {
    const found = cardIn(node);
    if (!found) throw new Error('the card is not on the page');
    return found;
  };
  return { node, qc, card };
}

/** Every read coming round again, as the card's polls bring them. */
async function reread(qc: QueryClient): Promise<void> {
  await act(async () => {
    await qc.invalidateQueries();
  });
  for (let n = 0; n < 10; n += 1) await turn();
}

function labelOf(button: HTMLButtonElement): string {
  const hint = button.querySelector<HTMLElement>('.approval-kbd');
  const text = button.textContent ?? '';
  return (hint?.textContent ? text.replace(hint.textContent, '') : text).trim();
}
const actionsOf = (card: HTMLElement): HTMLButtonElement[] => [
  ...card.querySelectorAll<HTMLButtonElement>('.settlement-card-actions button'),
];
function action(card: HTMLElement, label: string): HTMLButtonElement {
  const found = actionsOf(card).find((button) => labelOf(button) === label);
  if (!found) throw new Error(`no "${label}" on the card`);
  return found;
}
const sections = (card: HTMLElement): string[] =>
  [...card.querySelectorAll('.start-card-section')].map((section) => section.textContent ?? '');
/** How it runs' first panel: the coordinator's sentence, whether the start opens one, and what still
 *  comes to the owner. It has no row head: every project is Automatic, so there is no switch. */
const coordinatorPanel = (card: HTMLElement): HTMLElement =>
  card.querySelector<HTMLElement>('.start-card-settings > .start-card-row:first-child')!;
const settingRow = (card: HTMLElement, label: string): HTMLElement => {
  const row = [...card.querySelectorAll<HTMLElement>('.start-card-row')]
    .find((each) => each.querySelector('.start-card-row-head > span:first-child')?.textContent === label);
  if (!row) throw new Error(`no "${label}" row`);
  return row;
};
/** The value a setting's row shows beside its name. */
const valueOf = (card: HTMLElement, label: string): string =>
  settingRow(card, label).querySelector('.start-card-row-value > span:first-child')?.textContent ?? '';

/** Presses a setting's row: the editor opens under it, or closes. */
async function press(card: HTMLElement, label: string): Promise<void> {
  await act(async () => {
    settingRow(card, label).querySelector<HTMLButtonElement>('.start-card-row-button')!.click();
  });
}

/** The row's editor, pressed open when it is not. */
async function editorOf(card: HTMLElement, label: string): Promise<HTMLElement> {
  if (!settingRow(card, label).querySelector('.start-card-editor')) await press(card, label);
  return settingRow(card, label).querySelector<HTMLElement>('.start-card-editor')!;
}

const atMostBox = async (card: HTMLElement): Promise<HTMLInputElement> =>
  (await editorOf(card, 'At most')).querySelector<HTMLInputElement>('input')!;

const comesToYou = (card: HTMLElement): string[] =>
  [...card.querySelectorAll('.start-card-comes li')].map((li) => li.textContent ?? '');
const levelsOf = (card: HTMLElement): string[] =>
  [...card.querySelectorAll('.start-card-level')].map((li) => li.textContent ?? '');

/** Types into a field the way the browser does: the native setter, then the event React reads. */
async function type(input: HTMLInputElement | HTMLTextAreaElement, value: string): Promise<void> {
  await act(async () => {
    const proto = input instanceof HTMLTextAreaElement ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
    Object.getOwnPropertyDescriptor(proto, 'value')!.set!.call(input, value);
    input.dispatchEvent(new Event('input', { bubbles: true }));
  });
}

/** The merge check, opened from its row: the command's own box. */
async function mergeCheckBox(card: HTMLElement): Promise<HTMLTextAreaElement> {
  return (await editorOf(card, 'Merge check')).querySelector<HTMLTextAreaElement>('textarea')!;
}

/** The budget under the merge check's command, in the row the command lives in. */
async function mergeCheckBudgetBox(card: HTMLElement): Promise<HTMLInputElement> {
  await mergeCheckBox(card);
  return settingRow(card, 'Merge check').querySelector<HTMLInputElement>('input')!;
}

async function key(init: KeyboardEventInit = {}): Promise<void> {
  await act(async () => {
    window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true, ...init }));
  });
  await turn();
}

// ── the words ───────────────────────────────────────────────────────────────────────────────

describe('the words, as the copy table has them', () => {
  it('says the card, the lines and the coordinator in the owner-approved sentences', () => {
    expect(START_PROJECT_TITLE).toBe('Start this project?');
    expect(START_PROJECT_ACTION).toBe('Start the project');
    expect(READY_TO_START).toBe('Ready to start');
    expect(RUN_LINE_PROJECT_BRANCH_HINT).toBe(
      'Recommended when tasks depend on each other: they land here first and are checked together.');
    expect(RUN_LINE_MAIN_HINT).toBe('For a single task or an urgent fix. Every merge into main asks you.');
    // How it runs after the start (the project page) keeps its longer sentences.
    expect(RUN_AUTOMATIC_HINT_PROJECT_BRANCH).toBe(
      'The coordinator runs it for you: it decides when each task is done, handles conflicts and failed '
      + 'checks, and merges the branch into main once the merge check passes — with a receipt you can '
      + 'revert. The criteria and anything irreversible stay yours.');
    expect(RUN_AUTOMATIC_HINT_MAIN).toContain(
      'Merging into main always asks you — to skip that card, choose “The agent pushes it” under Delivery.');
    expect(RUN_MERGE_CHECK_HINT).toBe(
      'Runs before merging into main.');
    expect(startExplanation(4)).toBe(
      'Orbit derives done from these 4 criteria and nothing else. If they change later, it asks you to '
      + 'confirm the new version — the project keeps running.');
    expect(START_CHAT_PLACEHOLDER).toBe('What should change before it starts?');
    expect(acceptancePlanChangePlaceholder('START')).toBe(START_CHAT_PLACEHOLDER);
    expect(acceptancePlanChangePlaceholder()).toBe(ACCEPTANCE_PLAN_CHANGE_PLACEHOLDER);
  });

  it('says who asked, what the coordinator does for the line and the check, and whose settings these are', () => {
    expect(startAskedLine('56m ago')).toBe('The coordinator asked 56m ago');
    expect(startNobodyAskedLine(true)).toBe('Nobody asked yet');
    expect(startNobodyAskedLine(false)).toBe('Nobody asked yet · no coordinator yet');
    expect(runAutomaticSays('PROJECT_BRANCH', true)).toBe(RUN_AUTOMATIC_ON_CHECKED);
    expect(RUN_AUTOMATIC_ON_CHECKED).toBe(
      'The coordinator decides when each task is done and merges into main once the merge check passes '
      + '— with a receipt you can revert.');
    expect(runAutomaticSays('PROJECT_BRANCH', false)).toBe(RUN_AUTOMATIC_ON_UNCHECKED);
    expect(RUN_AUTOMATIC_ON_UNCHECKED).toContain('merges into main by itself');
    expect(runAutomaticSays('MAIN', true)).toBe(RUN_AUTOMATIC_ON_MAIN);
    expect(START_OPENS_COORDINATOR).toBe(
      'This project has no coordinator yet. Orbit opens one where its tasks run when it starts.');
    expect(RUN_MERGE_CHECK_NONE_SAYS).toBe('Work lands once it rebases cleanly.');
    // The footnote of the approved board (docs/mocks/all-projects-automatic ③).
    expect(startHowItRunsNote(true)).toBe(
      'These settings are the coordinator’s suggestion. You can change any of them later on the project page.');
    expect(startHowItRunsNote(false)).toBe('You can change any of these later on the project page.');
  });

  it('says under Start what pressing it does', () => {
    expect(startBarCaption({ opensCoordinator: false, startsNow: ['P1a'], criteria: 7, seal: '7c1e9a42' }))
      .toBe('Starts P1a now · confirms these 7 criteria · seal 7c1e9a42');
    expect(startBarCaption({ opensCoordinator: true, startsNow: ['P1a'], criteria: 7, seal: '7c1e9a42' }))
      .toBe('Opens a coordinator · starts P1a now · confirms these 7 criteria');
    expect(startBarCaption({ opensCoordinator: false, startsNow: [], criteria: 1, seal: 'abc' }))
      .toBe('Confirms this criterion · seal abc');
    expect(startBarCaption({ opensCoordinator: false, startsNow: ['A', 'B', 'C'], criteria: 2, seal: 'abc' }))
      .toBe('Starts A, B and C now · confirms these 2 criteria · seal abc');
  });

  it('writes the settings line the way the receipts do', () => {
    expect(shortBranch('refs/heads/project/34WvwUS8YMXfOfWbMqVuu')).toBe('project/34Wvw…');
    expect(shortBranch('project/352xNyEH2ocPve03J9jKb')).toBe('project/352xN…');
    expect(shortBranch('refs/heads/release/next')).toBe('release/next');
    // A readable name is the name: shown whole, the 8-character form with no title words too.
    expect(shortBranch('refs/heads/project/readable-project-branch-names-352xNyEH'))
      .toBe('project/readable-project-branch-names-352xNyEH');
    expect(shortBranch('project/352xNyEH')).toBe('project/352xNyEH');
    expect(shortBranch('project/bg-jobs')).toBe('project/bg-jobs');
    expect(runSettingsLine(requestOf().settings))
      .toBe('project/34Wvw… · 3 tasks at a time · merge check set');
    expect(runSettingsLine({ line: 'MAIN', maxConcurrentTasks: 1, mergeCheckCommand: null }))
      .toBe('Directly into main · 1 task at a time · no merge check');
    // A record stored before every project was Automatic still says it; the line does not.
    expect(runSettingsLine({ line: 'MAIN', automatic: false, maxConcurrentTasks: 1, mergeCheckCommand: null }))
      .toBe('Directly into main · 1 task at a time · no merge check');
  });
});

describe('what still comes to the owner', () => {
  const p10 = [{ label: 'P10', title: '本部署切换到服务端执行' }];
  it('is the tasks they confirm, the criteria and what the coordinator cannot resolve', () => {
    expect(startComesToYou({
      line: 'PROJECT_BRANCH', ownerConfirmed: p10, escalationSeconds: 7_200,
    })).toEqual([
      { text: 'P10 · 本部署切换到服务端执行', detail: 'you confirm it' },
      { text: 'Any change to the criteria', detail: null },
      { text: 'Problems it can’t resolve within 2 h', detail: null },
    ]);
    // Directly into main, every merge asks the owner whoever runs the project.
    expect(startComesToYou({
      line: 'MAIN', ownerConfirmed: [], escalationSeconds: 1_800,
    }).map((item) => item.text)).toEqual([
      'Each merge into main', 'Any change to the criteria', 'Problems it can’t resolve within 30 min',
    ]);
  });

  it('counts the tasks the owner confirms once there are more than a list should name', () => {
    const many = ['A', 'B', 'C', 'D'].map((label) => ({ label, title: `${label} task` }));
    expect(startComesToYou({
      line: 'PROJECT_BRANCH', ownerConfirmed: many, escalationSeconds: 7_200,
    })[0]).toEqual({ text: '4 tasks you confirm', detail: null });
    expect(startWithin(7_200)).toBe('2 h');
    expect(startWithin(5_400)).toBe('2 h');
    expect(startWithin(600)).toBe('10 min');
  });
});

describe('the plan by level', () => {
  it('names each task by the marker its title opens with, and by its title when it has none', () => {
    expect(planTaskLabel('A · 提醒规则做成两端共用的真源')).toBe('A');
    expect(planTaskLabel('① 服务端 · 开工门')).toBe('①');
    expect(planTaskLabel('B：OrbitKit 接口')).toBe('B');
    expect(planTaskLabel('12) wire the card')).toBe('12');
    expect(planTaskLabel('Fix login redirect')).toBe('Fix login redirect');
    // "A new card" opens with a word, not a marker.
    expect(planTaskLabel('A new card for the start')).toBe('A new card for the start');
    expect(planTaskLabel('x'.repeat(40))).toBe(`${'x'.repeat(23)}…`);
    // A capital, one or two digits and at most one small letter is a code; a space after it is enough.
    expect(planTaskLabel('P1 Web：合并 Runners 与 Providers 为 Infrastructure 页')).toBe('P1');
    expect(planTaskLabel('P5：接通 Web、macOS 和 iOS 的 DeepSeek Harness 操作链')).toBe('P5');
    expect(planTaskLabel('D12. wire the card')).toBe('D12');
    expect(planTaskLabel('P1a · wiki-worker 服务骨架与 System model 客户端')).toBe('P1a');
    expect(planTaskLabel('P12c: the third part')).toBe('P12c');
    expect(planTaskLabel('v2 API changes')).toBe('v2 API changes');
    expect(planTaskLabel('P123 three')).toBe('P123 three');
    expect(planTaskLabel('P1ab two letters')).toBe('P1ab two letters');
    // The rest of a title, once the plan names it by its label.
    expect(planTaskRest('P1a · wiki-worker 服务骨架', 'P1a')).toBe('wiki-worker 服务骨架');
    expect(planTaskRest('B：OrbitKit 接口', 'B')).toBe('OrbitKit 接口');
    expect(planTaskRest('Fix login redirect', 'Fix login redirect')).toBe('Fix login redirect');
  });

  it('puts each task one level after the deepest of what it waits on', () => {
    const tasks = GRAPH.marks.map((mark) => ({
      id: mark.id,
      title: mark.title,
      after: GRAPH.edges.filter((edge) => edge.targetMarkId === mark.id).map((edge) => edge.sourceMarkId),
      completionCriterion: mark.completionCriterion,
      autoRunWhenReady: mark.autoRunWhenReady,
    }));
    expect(planLevels(tasks).map((level) => level.map((task) => task.label))).toEqual([['A'], ['B', 'C'], ['D'], ['E']]);
    expect(planLevels(tasks)[0]?.[0]).toMatchObject({ label: 'A', now: true, you: false });
    expect(planLevels(tasks)[3]?.[0]).toMatchObject({ label: 'E', now: false, you: true });
    // A task set to start by hand does not start with the project.
    expect(planLevels([{ id: 'x', title: 'X · one', after: [], autoRunWhenReady: false }])[0]?.[0]?.now).toBe(false);
    // A prerequisite outside the plan — settled work, another project — waits on nothing here.
    expect(planLevels([{ id: 'x', title: 'X · one', after: ['elsewhere'] }])).toHaveLength(1);
    expect(startPlanHead(5, 4)).toBe('Plan · 5 tasks in 4 levels');
    expect(startPlanHead(1)).toBe('Plan · 1 task');
  });

  it('reads the plan off the graph: its levels, who confirms what, and what starts now', () => {
    const view = startPlanView(GRAPH, 0);
    expect(view.count).toBe(5);
    expect(view.levels?.map((level) => level.map((task) => task.label))).toEqual([['A'], ['B', 'C'], ['D'], ['E']]);
    expect(view.ownerConfirmed).toEqual([{ label: 'E', title: '上线' }]);
    expect(view.startsNow).toEqual(['A']);
    // A folded plan is too big to list: it says how many, and nothing about their order.
    const folded = startPlanView({ ...GRAPH, folded: true, taskCount: 900 }, 0);
    expect(folded).toMatchObject({ count: 900, levels: null, ownerConfirmed: [], startsNow: [] });
  });
});

describe('what a press sends', () => {
  it('opens on what the coordinator suggested, its check budget included, and reads no `automatic`', () => {
    // An older coordinator may still suggest off; every project is Automatic, so the card does not read it.
    const suggestedOff = requestOf({
      settings: { ...requestOf().settings, automatic: false, mergeCheckTimeoutSeconds: 900 },
    });
    expect(startDraftOf(suggestedOff.settings)).toEqual({
      line: 'PROJECT_BRANCH',
      upstream: null,
      maxConcurrentTasks: 3,
      mergeCheckCommand: 'cd src/web && npx tsc -b && npx vitest run',
      mergeCheckTimeoutSeconds: 900,
      landingCheckCommand: '', landingCheckTimeoutSeconds: null,
      // No integration read: no delivery choice on offer, and none sent.
      deliveryMode: null,
    });
    // A coordinator that suggested no budget leaves the box empty, which is the default one.
    expect(startDraftOf(requestOf().settings).mergeCheckTimeoutSeconds).toBeNull();
  });

  it('words the coordinator’s sentence and the Comes-to-you list without a branch for a request with no line', () => {
    expect(runAutomaticSays(null, false)).toBe('The coordinator decides when each task is done.');
    expect(runAutomaticSays(null, true)).toBe('The coordinator decides when each task is done.');
    const list = startComesToYou({ line: null, ownerConfirmed: [], escalationSeconds: 7_200 });
    expect(list.map((item) => item.text).join(' ')).not.toMatch(/\bmain\b|merge/i);
    // With a line the sentences are today's.
    expect(runAutomaticSays('PROJECT_BRANCH', false)).toContain('merges into main by itself');
  });

  it('opens a request with no line on no line, and the body carries no line key', () => {
    const request = requestOf({ settings: { maxConcurrentTasks: 3, mergeCheckCommand: null } });
    const draft = startDraftOf(request.settings, integrationOf());
    expect(draft.line).toBeNull();
    expect(draft.upstream).toBeNull();
    const body = startBody(request, draft, 'item-1');
    expect(Object.keys(body)).not.toContain('line');
  });

  it('sends the seal it was asked about, every setting as the card shows it, and the request', () => {
    const request = requestOf();
    expect(startBody(request, {
      line: 'PROJECT_BRANCH', upstream: null, maxConcurrentTasks: 5, mergeCheckCommand: '  npm test  ',
      mergeCheckTimeoutSeconds: 90, deliveryMode: null,
    }, 'item-1')).toEqual({
      criteriaDigest: SEAL,
      line: 'PROJECT_BRANCH',
      projectBranchName: `refs/heads/project/${PROJECT}`,
      maxConcurrentTasks: 5,
      mergeCheckCommand: 'npm test',
      mergeCheckTimeoutSeconds: 90,
      landingCheckCommand: null, landingCheckTimeoutSeconds: null,
      requestId: 'item-1',
    });
    // Directly into main names no branch — the door refuses one — and a blank check is none. An
    // empty budget box is the naming that runs the check on its one-hour default.
    expect(startBody(request, {
      line: 'MAIN', upstream: null, maxConcurrentTasks: 3, mergeCheckCommand: '   ',
      mergeCheckTimeoutSeconds: null, deliveryMode: null,
    }, 'item-1')).toEqual({
      criteriaDigest: SEAL,
      line: 'MAIN',
      maxConcurrentTasks: 3,
      mergeCheckCommand: null,
      mergeCheckTimeoutSeconds: null,
      requestId: 'item-1',
    });
  });
});

// ── the card, wired ─────────────────────────────────────────────────────────────────────────

describe('when the card is drawn', () => {
  it('is a preview in the conversation, in iOS’s words, and its press opens the whole card', async () => {
    const { node } = await mount();
    await until(() => node.querySelector('.review-card-preview') !== null, 'the preview');
    const preview = node.querySelector<HTMLButtonElement>('.review-card-preview')!;
    expect(preview.querySelector('.review-card-title')?.textContent).toBe(START_PROJECT_TITLE);
    await until(() => preview.querySelector('.review-card-summary')?.textContent === `${TITLE} · ${CRITERIA.length} criteria · 5 tasks`,
      'the project and its tally');
    expect(preview.querySelector('.start-card-preview-open')?.textContent).toBe('View details & act›');
    // Nothing of the form is drawn in the conversation itself.
    expect(node.querySelector('.start-card')).toBeNull();
    await act(async () => preview.click());
    // The one start dialog every way in opens (`StartDialog`), which lays the decision and the plan
    // side by side on a wide screen.
    await until(() => document.querySelector('.start-card-dialog[data-open] .start-card') !== null, 'the whole card');
    const review = document.querySelector('.start-card-dialog[data-open]')!;
    expect(review.querySelector('.start-card-main .settlement-card-criteria')).not.toBeNull();
    expect(review.querySelector('.start-card-side .start-card-plan')).not.toBeNull();
    // The project's name and who asks are a row of their own, which the wide review lays across the top.
    expect(review.querySelector('.start-card-head .start-card-project')?.textContent).toBe(TITLE);
  });

  it('draws nothing for a plan nobody asked to start, however ready it looks, and the card once asked', async () => {
    server.row = null;
    const { node, qc } = await mount();
    await until(() => requests.includes(`GET /projects/${PROJECT}/open-items`), 'the open items to be read');
    for (let n = 0; n < 10; n += 1) await turn();
    expect(cardIn(node), 'a card was inferred from the plan').toBeNull();

    server.row = rowOf('item-1');
    await reread(qc);
    await until(() => cardIn(node) !== null, 'the card once the coordinator asked');
  });

  it('draws nothing for a project already started, and never asks for its open items', async () => {
    server.document = documentOf(STARTED_AT);
    const { node } = await mount();
    await until(() => requests.includes(`GET /projects/${PROJECT}`), 'the project to be read');
    for (let n = 0; n < 10; n += 1) await turn();
    expect(cardIn(node)).toBeNull();
    expect(requests).not.toContain(`GET /projects/${PROJECT}/open-items`);
  });

  it('tells the page it is on screen, and the router tells it which question that is', async () => {
    const { node } = await mount({ router: true });
    await until(() => cardIn(node) !== null, 'the card');
    await until(() => reports.includes('START'), 'the router to report the start question');
    expect(document.querySelectorAll('.settlement-card, .start-card'), 'another settlement card was drawn beside it').toHaveLength(1);
  });
});

describe('the project branch the card names', () => {
  const READABLE = 'refs/heads/project/runner-ios-macos-web-34WvwUS8';
  const { projectBranchName: _named, ...unnamed } = requestOf().settings;

  it('names the branch the request names, else the server’s default, else project/<id> from an older server', () => {
    expect(startCardBranch(requestOf(), PROJECT)).toBe(`project/${PROJECT}`);
    expect(startCardBranch(requestOf({ defaultProjectBranchName: READABLE }), PROJECT))
      .toBe(`project/${PROJECT}`);
    expect(startCardBranch(requestOf({ settings: unnamed, defaultProjectBranchName: READABLE }), PROJECT))
      .toBe('project/runner-ios-macos-web-34WvwUS8');
    expect(startCardBranch(requestOf({ settings: unnamed }), PROJECT)).toBe(`project/${PROJECT}`);
  });

  it('draws the server’s default in the line menu when the coordinator named none', async () => {
    server.row = rowOf('item-1', requestOf({ settings: unnamed, defaultProjectBranchName: READABLE }));
    const { card } = await delivered();
    await pointerPress(settingRow(card(), 'Tasks land on').querySelector('[role="combobox"]'), 'the line menu');
    await until(() => menuOptions().length === 2, 'the line menu');
    expect(menuOptions()[0]!.querySelector('.start-card-branch')?.textContent)
      .toBe('project/runner-ios-macos-web-34WvwUS8');
  });

  it('draws project/<id> from a server that sends no default', async () => {
    server.row = rowOf('item-1', requestOf({ settings: unnamed }));
    const { card } = await delivered();
    await pointerPress(settingRow(card(), 'Tasks land on').querySelector('[role="combobox"]'), 'the line menu');
    await until(() => menuOptions().length === 2, 'the line menu');
    expect(menuOptions()[0]!.querySelector('.start-card-branch')?.textContent).toBe(`project/${PROJECT}`);
  });
});

describe('what the card says', () => {
  it('asks in order: who asks, what done is, how it runs and what comes to the owner, the plan, and Start', async () => {
    // With the graph's chunk out of reach the plan is its list, whose every word is asserted here.
    vi.spyOn(console, 'error').mockImplementation(() => {});
    planGraph.loads = false;
    const { card } = await delivered();
    await until(() => levelsOf(card()).length > 0, 'the levels');
    // The question is the review's own title, with Orbit's mark beside it; the card asks it no second time.
    const title = card().closest('.start-card-dialog')!.querySelector('.orbit-overlay-title')!;
    expect(title.querySelector('.start-review-heading')?.textContent).toBe(START_PROJECT_TITLE);
    expect(title.querySelector('.criteria-provenance')?.textContent).toBe(PROVENANCE_LABEL);
    expect(card().querySelector('.criteria-provenance')).toBeNull();
    // Who is asking, and in their own words.
    expect(card().querySelector('.start-card-project')?.textContent).toBe(TITLE);
    expect(card().querySelector('.settlement-card-meta')?.textContent).toBe(startAskedLine('just now'));
    expect(card().querySelector('.start-card-quote-text')?.textContent)
      .toBe('B and C both build on A — one branch checks them together before main.');
    // The three sections, in the order of the questions they answer.
    expect(sections(card())).toEqual(['Done when · 4 criteria', 'How it runs', 'Plan · 5 tasks in 4 levels']);
    // Every criterion is on the card before anything is pressed, clamped until read in full — and
    // here nothing is cut, so there is nothing to open: no Read all, and no More under the words —
    // and what starting binds the project to under them.
    expect([...card().querySelectorAll('.settlement-card-criteria li')].map((li) => li.textContent))
      .toEqual(CRITERIA.map((c) => c.text));
    expect(card().querySelector('.settlement-card-read')).toBeNull();
    expect(card().querySelector('.start-card-quote .start-card-link')).toBeNull();
    expect(card().querySelector('.start-card-note')?.textContent).toBe(startExplanation(4));
    // How it runs opens with what the coordinator does with this merge check — no switch, no
    // Automatic — and what still comes to the owner.
    const panel = coordinatorPanel(card());
    expect(panel.querySelector('[role="switch"]')).toBeNull();
    expect(panel.querySelector('.start-card-row-head')).toBeNull();
    expect(panel.querySelector('.start-card-hint')?.textContent).toBe(RUN_AUTOMATIC_ON_CHECKED);
    expect(panel.textContent).not.toContain(START_OPENS_COORDINATOR);
    expect(card().querySelector('[role="switch"]')).toBeNull();
    expect(card().textContent).not.toMatch(/\bAutomatic\b/u);
    expect(comesToYou(card())).toEqual([
      'E · 上线 · you confirm it',
      'Any change to the criteria',
      'Problems it can’t resolve within 2 h',
    ]);
    // The settings that can change later, one row each.
    expect(valueOf(card(), 'Tasks land on')).toBe('A project branch');
    expect(valueOf(card(), 'Merge check')).toBe('Set');
    expect(valueOf(card(), 'At most')).toBe('3 tasks at a time');
    expect(card().querySelectorAll('.start-card-note')[1]?.textContent).toBe(startHowItRunsNote(true));
    // The plan by level: what starts now, what runs side by side, and who confirms the last one.
    expect(levelsOf(card())).toEqual([
      '1A提醒规则做成两端共用的真源Now',
      '2B · C2 in parallel',
      '3DiOS/macOS：Runners 列表、Add Runner、Edit',
      '4E上线You',
    ]);
    // No warning of the ready check, and no check line: they are the coordinator's.
    expect(card().querySelector('.start-card-warn')).toBeNull();
    expect(card().querySelector('.start-card-checked')).toBeNull();
    // Start, and the line saying what it does.
    expect(actionsOf(card()).map(labelOf)).toEqual([OWNER_SEND_BACK_ACTION, START_PROJECT_ACTION]);
    expect(card().querySelector('.start-card-caption')?.textContent)
      .toBe(`Starts A now · confirms these 4 criteria · seal ${shortSeal(SEAL)}`);
    // The primary action shows Enter; Chat about this has no shortcut.
    expect(action(card(), START_PROJECT_ACTION).querySelector('.approval-kbd')?.textContent).toBe(ENTER_HINT);
    expect(action(card(), OWNER_SEND_BACK_ACTION).querySelector('.approval-kbd')).toBeNull();
  });

  it('draws a request an older coordinator filed with Automatic off as any other, and sends no `automatic`', async () => {
    server.row = rowOf('item-1', requestOf({ settings: { ...requestOf().settings, automatic: false } }));
    const { card } = await delivered();
    expect(card().querySelector('[role="switch"]')).toBeNull();
    expect(coordinatorPanel(card()).querySelector('.start-card-hint')?.textContent).toBe(RUN_AUTOMATIC_ON_CHECKED);
    expect(card().querySelectorAll('.start-card-note')[1]?.textContent).toBe(startHowItRunsNote(true));
    await act(async () => {
      action(card(), START_PROJECT_ACTION).click();
    });
    await until(() => bodies.length === 1, 'the press to reach the door');
    expect(bodies[0]).not.toHaveProperty('automatic');
  });

  it('draws none of the warnings an older request was filed with', async () => {
    server.row = rowOf('item-1', requestOf({ warnings: [LEGACY_WARNING] }));
    const { card } = await delivered();
    expect(card().textContent).not.toContain(LEGACY_WARNING.message);
    expect(card().querySelector('.start-card-warn')).toBeNull();
  });

  it('says an empty merge check plainly', async () => {
    const { card } = await delivered();
    // An empty merge check is a choice like any other — None, what it means, nothing amber.
    await type(await mergeCheckBox(card()), '');
    // What an empty check means is the editor's to say; closed, the row says None and nothing more.
    expect(settingRow(card(), 'Merge check').textContent).toContain(RUN_MERGE_CHECK_NONE_SAYS);
    await press(card(), 'Merge check');
    expect(valueOf(card(), 'Merge check')).toBe('None');
    expect(settingRow(card(), 'Merge check').textContent).not.toContain(RUN_MERGE_CHECK_NONE_SAYS);
    expect(coordinatorPanel(card()).textContent).toContain(RUN_AUTOMATIC_ON_UNCHECKED);
    expect(card().querySelector('.is-warn, .start-card-warn')).toBeNull();
  });

  it('opens the tasks it names where the page keeps them, or links to the project when it keeps none', async () => {
    const opened: number[] = [];
    const { card } = await delivered({ onViewTasks: () => opened.push(1) });
    const view = card().querySelector<HTMLButtonElement>('.start-card-plan button.start-card-link')!;
    expect(view.textContent).toBe(START_VIEW_TASKS);
    await act(async () => {
      view.click();
    });
    expect(opened).toEqual([1]);
  });

  it('links to the project’s tasks when the page keeps none of them', async () => {
    const { card } = await delivered();
    const link = card().querySelector<HTMLAnchorElement>('a.start-card-link');
    expect(link?.textContent).toBe(START_VIEW_TASKS);
    expect(new URL(link!.href, window.location.href).pathname).toBe(`/projects/${PROJECT}`);
    // The plan's one press that is not a link is the preview of the graph.
    await until(() => card().querySelector('.start-card-graph-open') !== null, 'the preview');
    expect([...card().querySelectorAll('.start-card-plan button')].map((b) => b.className))
      .toEqual(['start-card-graph-open']);
  });

  it('offers More and Read all only while the clamp hides words, and keeps them once opened', async () => {
    const restore = cutText({ why: true, criteria: true });
    try {
      const { card } = await delivered();
      const more = () => card().querySelector<HTMLButtonElement>('.start-card-quote .start-card-link');
      const read = () => card().querySelector<HTMLButtonElement>('.settlement-card-read');
      expect(more()?.textContent).toBe('More');
      expect(read()?.textContent).toBe(acceptanceReadLabel(4));
      // Opened, the clamp is off and nothing is cut any more — the toggles stay, to close it again.
      await act(async () => {
        more()!.click();
        read()!.click();
      });
      expect(more()?.textContent).toBe('Less');
      expect(read()?.textContent).toBe(ACCEPTANCE_SHOW_LESS_LABEL);
      expect(card().querySelector('.settlement-card-criteria.is-open')).not.toBeNull();
    } finally {
      restore();
    }
  });

  it('draws the plan as the project’s task graph when the whole of it fits, and counts tasks only', async () => {
    planGraph.fits = true;
    const { card } = await delivered();
    await until(() => card().querySelector('[data-testid="start-plan-graph"]') !== null, 'the graph');
    expect(card().querySelector('.start-card-levels')).toBeNull();
    // The graph's rows are its layout's, not levels: the head says how many tasks and no more.
    expect(sections(card()).at(-1)).toBe('Plan · 5 tasks');
    expect(card().querySelector('.start-card-graph-link')).toBeNull();
    expect(card().querySelector<HTMLElement>('[data-testid="start-plan-graph"]')?.dataset.reading).toBe('fitted');
  });

  it('keeps the plan by level when the graph’s chunk never arrives: a tab older than the last deploy', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    planGraph.fits = true;
    planGraph.loads = false;
    const { card } = await delivered();
    await until(() => levelsOf(card()).length > 0, 'the levels');
    expect(levelsOf(card())).toHaveLength(4);
    expect(sections(card()).at(-1)).toBe('Plan · 5 tasks in 4 levels');
    expect(card().querySelector('[data-testid="start-plan-graph"]')).toBeNull();
    vi.restoreAllMocks();
  });

  const openFullScreenAndClose = async (press: Element): Promise<void> => {
    await act(async () => {
      (press as HTMLButtonElement).click();
    });
    await until(() => document.querySelector('[data-testid="start-task-graph"]') !== null, 'the full-screen graph');
    await act(async () => {
      document.querySelector<HTMLButtonElement>('[data-testid="start-task-graph"]')!.click();
    });
    expect(document.querySelector('[data-testid="start-task-graph"]')).toBeNull();
  };
  const reading = (card: HTMLElement): string | undefined =>
    card.querySelector<HTMLElement>('[data-testid="start-plan-graph"]')?.dataset.reading;

  it('previews a plan too big for one column, and a press on it opens the graph full screen', async () => {
    const { card } = await delivered();
    await until(() => card().querySelector('.start-card-graph-open') !== null, 'the preview');
    expect(reading(card())).toBe('preview');
    expect(card().querySelector('.start-card-graph-open')?.textContent).toBe(START_OPEN_WHOLE_GRAPH);
    expect(card().querySelector('.start-card-levels')).toBeNull();
    expect(card().querySelector('.start-card-graph-link')).toBeNull();
    expect(sections(card()).at(-1)).toBe('Plan · 5 tasks');
    expect(card().querySelector('.start-card-plan')?.textContent).toContain(START_VIEW_TASKS);
    await openFullScreenAndClose(card().querySelector('.start-card-graph-open')!);
  });

  it('draws a plan too big for the wide review’s column to pan and zoom, not as the preview', async () => {
    surfaceWidth = START_REVIEW_WIDE_FROM;
    const { card } = await delivered();
    await until(() => reading(card()) === 'pannable', 'the pannable graph');
    expect(card().querySelector('.start-card-graph-open')).toBeNull();
    expect(card().querySelector('.start-card-levels')).toBeNull();
    expect(sections(card()).at(-1)).toBe('Plan · 5 tasks');
  });

  it('lists the plan by level when there is no graph to draw, keeping the Task graph press', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    planGraph.loads = false;
    const { card } = await delivered();
    await until(() => levelsOf(card()).length > 0, 'the levels');
    const link = card().querySelector('.start-card-graph-link')!;
    expect(levelsOf(card())).toHaveLength(4);
    expect(link.textContent).toBe(`${START_TASK_GRAPH} ⤢`);
  });
});

describe('which start row a page draws', () => {
  it('draws the request once asked, the owner’s own Start… once the read says nobody asked, and nothing else', () => {
    const row = rowOf('item-1');
    expect(startPageRow(false, { startRequest: row })).toEqual({ kind: 'asked', row });
    expect(startPageRow(false, { startRequest: null })).toEqual({ kind: 'own' });
    // A read still on its way is not a project nobody asked about, nor is a read that does not say.
    expect(startPageRow(false, undefined)).toBeNull();
    expect(startPageRow(null, { startRequest: null })).toBeNull();
    expect(startPageRow(true, { startRequest: row })).toBeNull();
  });
});

describe('the card answered over the project’s sessions page', () => {
  it('draws the same request bare — no review around it, no Chat about this — and says once it went through', async () => {
    const { node } = await mount({ bare: true });
    await until(() => cardIn(node) !== null && cardIn(node)!.querySelector('.start-card-plan span') !== null, 'the card');
    expect(document.querySelector('.review-card-preview')).toBeNull();
    expect(actionsOf(cardIn(node)!).map(labelOf)).toEqual([START_PROJECT_ACTION]);
    await act(async () => {
      action(cardIn(node)!, START_PROJECT_ACTION).click();
    });
    await until(() => bodies.length === 1, 'the press to reach the door');
    expect(bodies[0]?.requestId).toBe('item-1');
    await until(() => startedCalls === 1, 'the page to be told the start went through');
  });

  it('says the request no longer stands, rather than drawing an empty dialog', async () => {
    server.row = null;
    const { node } = await mount({ bare: true });
    await until(() => node.textContent?.includes(START_REQUEST_GONE) ?? false, 'the sentence that says so');
    expect(cardIn(node)).toBeNull();
  });

  it.each([[false, '.start-card-dialog'], [true, '.start-card-sheet']] as const)(
    'puts the card up as a dialog on a wide screen and a sheet on a phone (phone=%s)', async (phone, shell) => {
      narrow = phone;
      await mount({ dialog: true });
      await until(() => document.querySelector(`${shell} .start-card`) !== null, `the card in ${shell}`);
    });

  it('gets out of the way of a task opened from its graph, which opens over the page', async () => {
    await mount({ dialog: true });
    await until(() => document.querySelector('.start-card-dialog .start-card') !== null, 'the card');
    expect(startedCalls).toBe(0);
    await act(async () => {
      navigateTo!(`/projects/${PROJECT}/tasks/task-b`);
    });
    expect(startedCalls).toBe(1);
  });
});

describe('the review surface', () => {
  /** The one review open on screen, a dialog or (on a phone) a sheet. */
  const surface = (): HTMLElement | null =>
    document.querySelector<HTMLElement>('.start-card-dialog[data-open], .start-card-sheet[data-open]');
  /** Open the review the way `entry` does: the conversation's preview is pressed; the project panel's
   *  Review and start and the project page's Start… mount `ProjectStartDialog` open. */
  async function openFrom(entry: 'conversation' | 'panel' | 'page'): Promise<HTMLElement> {
    // Nobody asked on the page's own Start…, which is set from the project's integration view.
    if (entry === 'page') {
      server.row = null;
      server.integration = integrationOf();
    }
    const { node } = await mount(entry === 'panel' ? { dialog: true } : entry === 'page' ? { own: true } : {});
    if (entry === 'conversation') {
      await until(() => node.querySelector('.review-card-preview') !== null, 'the preview');
      await act(async () => node.querySelector<HTMLButtonElement>('.review-card-preview')!.click());
    }
    await until(() => surface()?.querySelector('.start-card .start-card-plan') !== null, `the review from the ${entry}`);
    return surface()!;
  }

  it('chooses the layout at its own width: compact below 720, regular to 1100, wide from it', () => {
    expect([START_REVIEW_COMPACT_BELOW, START_REVIEW_WIDE_FROM]).toEqual([720, 1100]);
    expect([0, 390, 719, 720, 900, 1099, 1100, 1320].map(startReviewLayout))
      .toEqual(['compact', 'compact', 'compact', 'regular', 'regular', 'regular', 'wide', 'wide']);
  });

  // The window says the opposite of the surface each time: a 1440px window whose dialog is 640 wide
  // is compact, and a window that answers no min-width query is still wide when the surface is.
  it.each([
    [390, true, false, 'compact'],
    [640, false, true, 'compact'],
    [900, false, true, 'regular'],
    [1320, false, false, 'wide'],
  ] as const)('lays the review out by the surface\u2019s measured width, not the window (%ipx), and keeps one order of presses', async (width, phone, wideWindow, layout) => {
    surfaceWidth = width;
    narrow = phone;
    windowWide = wideWindow;
    const review = await openFrom('conversation');
    expect(review.classList.contains(phone ? 'start-card-sheet' : 'start-card-dialog')).toBe(true);
    expect(review.querySelector('.start-review')?.getAttribute('data-layout')).toBe(layout);
    // The footer is outside the scrolling document, and reads Chat about this then Start, in DOM order.
    expect(review.querySelector('.start-card > .approval-body .settlement-card-actions')).toBeNull();
    expect(review.querySelector('.start-card > .start-card-bar .settlement-card-actions')).not.toBeNull();
    expect(actionsOf(review).map(labelOf)).toEqual([OWNER_SEND_BACK_ACTION, START_PROJECT_ACTION]);
  });

  it('is the same surface from the conversation, the project panel and the project page', async () => {
    const shapes: string[] = [];
    for (const entry of ['conversation', 'panel', 'page'] as const) {
      surfaceWidth = 1320;
      const review = await openFrom(entry);
      expect(document.querySelectorAll('.start-card-dialog[data-open], .start-card-sheet[data-open]'), entry).toHaveLength(1);
      // The dialog's body holds the measured surface, and the card straight inside it.
      expect(review.querySelector(':scope > .orbit-overlay-body > .start-review[data-layout="wide"] > .start-card'), entry)
        .not.toBeNull();
      expect(review.querySelector('.orbit-overlay-title .start-review-heading')?.textContent, entry).toBe(START_PROJECT_TITLE);
      shapes.push([review.className.split(' ').filter((name) => name.startsWith('start-card-')).join(' '),
        ...[...review.querySelectorAll('.start-card-head, .start-card-main, .start-card-side, .start-card-bar')]
          .map((zone) => zone.className)].join('|'));
      await act(async () => root?.unmount());
      root = null;
      container?.remove();
      container = null;
    }
    expect(new Set(shapes).size, shapes.join('\n')).toBe(1);
  });

  it.each([false, true])('holds no framed card and asks its question once (phone: %s)', async (phone) => {
    narrow = phone;
    const review = await openFrom('conversation');
    expect(review.classList.contains(phone ? 'start-card-sheet' : 'start-card-dialog')).toBe(true);
    // No card inside the surface: no card frame, no card head, no second heading.
    expect(review.querySelectorAll('.approval-card, .settlement-card, .approval-head, .settlement-card-head, .settlement-card-heading'))
      .toHaveLength(0);
    expect(review.querySelectorAll('h1, h2, h3, h4, h5, h6, [role="heading"]')).toHaveLength(1);
    const asked = [...review.querySelectorAll('*')].filter((el) => el.childElementCount === 0 && el.textContent === START_PROJECT_TITLE);
    expect(asked).toHaveLength(1);
    expect(asked[0]!.closest('.orbit-overlay-title')).not.toBeNull();
    // Orbit's mark sits beside it, in the same title row, and nowhere else.
    expect(review.querySelectorAll('.criteria-provenance')).toHaveLength(1);
    expect(review.querySelector('.orbit-overlay-title .start-review-title > .criteria-provenance')?.textContent).toBe(PROVENANCE_LABEL);
  });
});

describe('the footer and its states', () => {
  /** Another card asking for Enter, drawn above everything else on the page. */
  async function cardBehind(onConfirm: () => void): Promise<() => Promise<void>> {
    const node = document.createElement('div');
    document.body.prepend(node);
    function Behind() {
      const anchor = useRef<HTMLDivElement>(null);
      const keys = useDecisionCardKeys({ confirmEnabled: true, onConfirm, anchor });
      return <div ref={anchor}>{keys ? 'keys' : 'waits'}</div>;
    }
    const tree = createRoot(node);
    await act(async () => tree.render(<Behind />));
    return async () => {
      await act(async () => tree.unmount());
      node.remove();
    };
  }

  it('starts on Enter only while the review is open, and the cards behind it wait', async () => {
    const behind = vi.fn();
    const remove = await cardBehind(behind);
    try {
      const { node } = await mount();
      await until(() => node.querySelector('.review-card-preview') !== null, 'the preview');
      // Closed: the preview holds no key, so the card above it keeps Enter.
      await key();
      expect(bodies).toEqual([]);
      expect(behind).toHaveBeenCalledTimes(1);

      await act(async () => node.querySelector<HTMLButtonElement>('.review-card-preview')!.click());
      await until(() => cardIn(node)?.querySelector('.approval-kbd') !== null, 'the review to take the keys');
      await key();
      await until(() => bodies.length === 1, 'Enter to start');
      expect(behind).toHaveBeenCalledTimes(1);
    } finally {
      await remove();
    }
  });

  it.each([
    [true, 'Nobody asked yet'],
    [false, 'Nobody asked yet · no coordinator yet'],
  ])('draws the owner’s own Start… with no Chat about this, and says nobody asked (coordinator: %s)', async (hasCoordinator, line) => {
    server.row = null;
    server.integration = integrationOf();
    if (!hasCoordinator) server.document = { ...documentOf(), coordinatorSessionId: null };
    await mount({ own: true });
    await until(() => document.querySelector('.start-card-dialog .start-card .approval-kbd') !== null, 'the owner’s own card');
    const card = document.querySelector<HTMLElement>('.start-card')!;
    expect(actionsOf(card).map(labelOf)).toEqual([START_PROJECT_ACTION]);
    expect(card.querySelector('.settlement-card-meta')?.textContent).toBe(line);
    expect(card.querySelector('.start-card-quote')).toBeNull();
    // Its review is a review: Enter starts it, and the press answers no request.
    await key();
    await until(() => bodies.length === 1, 'Enter to start');
    expect(bodies[0]?.requestId).toBeNull();
  });

  it('draws why a stale request is dead above the footer’s presses, with Start disabled and everything readable', async () => {
    server.standing = standingOf(MOVED);
    const { card } = await delivered();
    await until(() => card().querySelector('.settlement-card-stale') !== null, 'the reason');
    const reason = card().querySelector('.settlement-card-stale')!;
    expect(reason.textContent).toBe(START_REQUEST_GONE);
    const footer = card().querySelector('.start-card-bar .settlement-card-actions')!;
    expect(footer.firstElementChild).toBe(reason);
    expect(card().querySelector('.approval-body .settlement-card-stale')).toBeNull();
    expect(actionsOf(card()).map(labelOf)).toEqual([OWNER_SEND_BACK_ACTION, START_PROJECT_ACTION]);
    expect(action(card(), START_PROJECT_ACTION).disabled).toBe(true);
    expect(action(card(), OWNER_SEND_BACK_ACTION).disabled).toBe(false);
    // The review is still all there to read.
    expect(card().querySelectorAll('.settlement-card-criteria li')).toHaveLength(CRITERIA.length);
    expect(card().querySelector('.start-card-plan')).not.toBeNull();
    await key();
    expect(bodies).toEqual([]);
  });
});

describe('the press', () => {
  it('starts the project with the settings on the card and the request it answers, and goes', async () => {
    const { node, card } = await delivered();
    // The owner changes two settings from the suggestion before pressing.
    await type(await atMostBox(card()), '5');
    await act(async () => {
      action(card(), START_PROJECT_ACTION).click();
    });
    await until(() => bodies.length === 1, 'the press to reach the door');
    // The whole body: every project is Automatic, so it carries no `automatic`.
    expect(bodies[0]).toEqual({
      criteriaDigest: SEAL,
      line: 'PROJECT_BRANCH',
      projectBranchName: `refs/heads/project/${PROJECT}`,
      maxConcurrentTasks: 5,
      mergeCheckCommand: 'cd src/web && npx tsc -b && npx vitest run',
      mergeCheckTimeoutSeconds: null,
      landingCheckCommand: null, landingCheckTimeoutSeconds: null,
      requestId: 'item-1',
    });
    // The question is answered: the card goes, and the record is the conversation's to draw.
    await until(() => cardIn(node) === null, 'the answered card to go');
    await until(() => reports[reports.length - 1] === false, 'the page to be told');
  });

  it('keeps Start dead while the number of tasks is not one the door would take', async () => {
    const { card } = await delivered();
    await type(await atMostBox(card()), '');
    expect(action(card(), START_PROJECT_ACTION).disabled).toBe(true);
    await key();
    expect(bodies, 'the key started a project with no number of tasks').toEqual([]);
    await type(await atMostBox(card()), '2');
    expect(action(card(), START_PROJECT_ACTION).disabled).toBe(false);
  });

  it('starts on Enter and leaves Chat about this without a shortcut', async () => {
    const { card } = await delivered();
    await key({ metaKey: true });
    await key({ ctrlKey: true });
    expect(armed).toEqual([]);
    expect(bodies, 'the chord reached the door').toEqual([]);
    expect(card().querySelectorAll('textarea'), 'a reply box grew inside the card').toHaveLength(0);

    await key();
    await until(() => bodies.length === 1, 'the bare key to press Start');
    expect(bodies[0]?.requestId).toBe('item-1');
  });

  it('says a refusal over the door’s own words, re-reads, and goes stale when the request no longer stands', async () => {
    server.door = async () => {
      // The criteria moved under the card: the request is superseded by the next read.
      server.standing = standingOf(MOVED);
      server.row = null;
      throw new ApiError(
        'The acceptance criteria changed after the version being confirmed was read.',
        409,
        'PROJECT_CRITERIA_CONFIRMATION_VERSION_MOVED',
      );
    };
    const { card } = await delivered();
    await act(async () => {
      action(card(), START_PROJECT_ACTION).click();
    });
    await until(() => card().querySelector('.settlement-card-error') !== null, 'the refusal to be said');
    const refusal = card().querySelector('.settlement-card-error')?.textContent ?? '';
    expect(refusal).toContain(START_NOT_RECORDED);
    expect(refusal).toContain('The acceptance criteria changed');
    await until(() => card().querySelector('.settlement-card-stale')?.textContent === START_REQUEST_GONE,
      'the card to say its request no longer stands');
    // Still on screen, with nothing to start and the conversation still open to it.
    expect(action(card(), START_PROJECT_ACTION).disabled).toBe(true);
    expect(action(card(), OWNER_SEND_BACK_ACTION).disabled).toBe(false);
    expect(bodies).toHaveLength(1);
  });

  it('goes stale when the criteria moved past the seal it was asked about, before any press', async () => {
    const { qc, card } = await delivered();
    server.standing = standingOf(MOVED);
    await reread(qc);
    await until(() => card().querySelector('.settlement-card-stale')?.textContent === START_REQUEST_GONE,
      'the card to say its request no longer stands');
    expect(action(card(), START_PROJECT_ACTION).disabled).toBe(true);
    await key();
    expect(bodies).toEqual([]);
  });

  it('takes a new request with its own suggestions, whatever was edited on the old one', async () => {
    const { qc, card } = await delivered();
    await type(await atMostBox(card()), '9');
    server.row = rowOf('item-2', requestOf({
      settings: { line: 'MAIN', maxConcurrentTasks: 2, mergeCheckCommand: null },
      why: 'a single fix',
    }));
    await reread(qc);
    await until(() => valueOf(card(), 'At most') === '2 tasks at a time',
      'the new suggestion to replace the edit');
    expect(valueOf(card(), 'Tasks land on'))
      .toBe('Directly into main');
    expect(card().querySelector('.start-card-quote-text')?.textContent).toBe('a single fix');
    await act(async () => {
      action(card(), START_PROJECT_ACTION).click();
    });
    await until(() => bodies.length === 1, 'the press');
    expect(bodies[0]).toMatchObject({ line: 'MAIN', maxConcurrentTasks: 2, requestId: 'item-2' });
    expect(bodies[0]).not.toHaveProperty('projectBranchName');
  });
});

describe('the compact project preview', () => {
  it('holds no shortcut until opened and keeps edited settings across close and reopen', async () => {
    narrow = true;
    const { node } = await mount();
    await until(() => node.querySelector('.review-card-preview') !== null, 'the preview');
    const preview = node.querySelector<HTMLElement>('#settlement-preview')!;
    preview.scrollIntoView = vi.fn();
    await key();
    expect(bodies).toEqual([]);
    await act(async () => { expect(revealSettlementCard()).toBe(true); });
    expect(preview.scrollIntoView).toHaveBeenCalledWith({ block: 'center', behavior: 'instant' });
    expect(document.querySelector('.start-card-sheet[data-open]')).not.toBeNull();
    expect(bodies).toEqual([]);
    await type(await mergeCheckBox(cardIn(node)!), 'npm run my-check');
    await act(async () => { document.querySelector<HTMLButtonElement>('.start-card-sheet [aria-label="Close"]')!.click(); });
    await key();
    expect(bodies).toEqual([]);
    await act(async () => { node.querySelector<HTMLButtonElement>('.review-card-preview')!.click(); });
    expect((await mergeCheckBox(cardIn(node)!)).value).toBe('npm run my-check');
    await act(async () => { action(cardIn(node)!, START_PROJECT_ACTION).click(); });
    await until(() => bodies.length === 1, 'the start decision');
    expect(bodies[0]).toMatchObject({ mergeCheckCommand: 'npm run my-check', requestId: 'item-1' });
  });
});

// ── the main branch ─────────────────────────────────────────────────────────────────────────

/** The payments project of the board (②③⑥⑦): a repository on master, three local branches. */
const PAYMENTS = {
  names: ['develop', 'master', 'release/2.4'],
  workspaceName: 'payments-api',
  reportedAt: '2026-10-09T03:00:00.000Z',
};
const LAST_CHOSEN = { branch: 'master', repository: 'acme/payments-api', chosenAt: '2026-10-07T03:00:00.000Z' };

/** A project nobody has started, as its integration view reads before the start binds it. */
function integrationOf(over: Partial<ProjectIntegrationView> = {}): ProjectIntegrationView {
  return {
    line: null, lineAbsentReason: 'NOT_DECIDED', ref: null, upstreamRef: null, upstreamChosenAt: null,
    lastMainBranch: null, source: null, locked: false, startedAt: null,
    mergeCheckCommand: null, mergeCheckCommandAbsentReason: 'NOT_CONFIGURED', mergeCheckTimeoutSeconds: null,
    escalationSeconds: 7_200, repository: 'acme/payments-api', branches: PAYMENTS,
    commitsAheadOfUpstream: null, commitsAheadOfUpstreamAbsentReason: 'NO_LANDING_YET',
    lastUpstreamSyncAt: null, lastUpstreamSyncAbsentReason: 'NEVER_SYNCED',
    integratingCount: 0, queuedCount: 0, mergeCheckOnTip: 'UNKNOWN', inFlight: null,
    ...over,
  };
}

/** The coordinator's request, suggesting the main branch it read off origin/HEAD. */
const suggestingMaster = (): ProjectStartRequest =>
  requestOf({ settings: { ...requestOf().settings, upstreamRef: 'refs/heads/master' } });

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

const rowNames = (card: HTMLElement): string[] =>
  [...card.querySelectorAll('.start-card-row-head > span:first-child')].map((span) => span.textContent ?? '');
const mainBranchField = (card: HTMLElement): HTMLInputElement =>
  settingRow(card, 'Main branch').querySelector<HTMLInputElement>('input[role="combobox"]')!;
const mainBranchShown = (card: HTMLElement): string => valueOf(card, 'Main branch');
const menuOptions = (): HTMLElement[] => [...document.body.querySelectorAll<HTMLElement>('[role="listbox"] [role="option"]')];

async function openMainBranch(card: HTMLElement): Promise<HTMLElement[]> {
  await editorOf(card, 'Main branch');
  await pointerPress(mainBranchField(card), 'the Main branch field');
  await until(() => menuOptions().length > 0, 'the Main branch menu');
  return menuOptions();
}

describe('the main branch on the card', () => {
  it('draws Main branch under Tasks land on, set to the coordinator’s suggestion, and names it in every sentence', async () => {
    server.integration = integrationOf();
    server.row = rowOf('item-1', suggestingMaster());
    const { card } = await delivered();
    expect(rowNames(card())).toEqual(['Tasks land on', 'Main branch', 'Landing check', 'Merge check', 'At most']);
    expect(mainBranchShown(card())).toBe('master');
    // Nobody chose it before: nothing to say about it, in the editor either.
    await editorOf(card(), 'Main branch');
    expect(settingRow(card(), 'Main branch').querySelector('.start-card-hint')).toBeNull();
    // Where work goes is master, in the coordinator's sentence.
    expect(coordinatorPanel(card()).textContent).toContain(
      'The coordinator decides when each task is done and merges into master once the merge check passes');
    expect(card().textContent).not.toMatch(/into main\b/u);
    await mergeCheckBox(card());
    expect(settingRow(card(), 'Merge check').textContent).toContain('Runs before merging into master.');
  });

  it('lists the branches the runner reported in the menu, and the line menu says directly into master', async () => {
    server.integration = integrationOf();
    server.row = rowOf('item-1', suggestingMaster());
    const { card } = await delivered();
    const options = await openMainBranch(card());
    expect(document.body.querySelector('.main-branch-menu-head')?.textContent).toBe('Branches in payments-api');
    expect(options.map((option) => option.textContent)).toEqual(['develop', 'master', 'release/2.4']);
    await pointerPress(options.find((option) => option.textContent === 'master'), 'master');

    await pointerPress(settingRow(card(), 'Tasks land on').querySelector('[role="combobox"]'), 'the line menu');
    await until(() => menuOptions().length === 2, 'the line menu');
    expect(menuOptions().map((option) => option.querySelector('b')?.textContent)).toEqual([
      'A project branch', 'Directly into master']);
    expect(menuOptions()[1]!.textContent).toContain('Every merge into master asks you.');
  });

  it('opens on the owner’s last choice for the repository before the suggestion, says so, and tags it in the menu', async () => {
    server.integration = integrationOf({ lastMainBranch: { ...LAST_CHOSEN, branch: 'develop' } });
    server.row = rowOf('item-1', suggestingMaster());
    const { card } = await delivered();
    expect(mainBranchShown(card())).toBe('develop');
    // Where it came from is said in the editor, not under the row.
    expect(settingRow(card(), 'Main branch').querySelector('.start-card-hint')).toBeNull();
    await editorOf(card(), 'Main branch');
    expect(settingRow(card(), 'Main branch').querySelector('.start-card-hint')?.textContent)
      .toBe('Your last choice for acme/payments-api');
    const options = await openMainBranch(card());
    expect(options.map((option) => option.textContent)).toEqual(['developlast chosen', 'master', 'release/2.4']);
    // Another branch is the owner's choice too; the line saying where it came from goes with it.
    await pointerPress(options.find((option) => option.textContent === 'master'), 'master');
    expect(mainBranchShown(card())).toBe('master');
    expect(settingRow(card(), 'Main branch').querySelector('.start-card-hint')).toBeNull();
  });

  it('opens on this project’s own choice before the last choice and the suggestion', async () => {
    server.integration = integrationOf({
      upstreamRef: 'trunk', upstreamChosenAt: '2026-10-09T01:00:00.000Z', lastMainBranch: LAST_CHOSEN,
    });
    server.row = rowOf('item-1', suggestingMaster());
    const { card } = await delivered();
    expect(mainBranchShown(card())).toBe('trunk');
  });

  it('opens on main when nobody chose one and the coordinator suggests none', async () => {
    server.integration = integrationOf({ upstreamRef: 'main' });
    const { card } = await delivered();
    expect(mainBranchShown(card())).toBe('main');
    // A project on main says what it always said.
    expect(coordinatorPanel(card()).textContent).toContain(RUN_AUTOMATIC_ON_CHECKED);
  });

  it('starts with the main branch on the card, as a full ref', async () => {
    server.integration = integrationOf({ lastMainBranch: LAST_CHOSEN });
    const { card } = await delivered();
    const options = await openMainBranch(card());
    await pointerPress(options.find((option) => option.textContent === 'release/2.4'), 'release/2.4');
    await act(async () => {
      action(card(), START_PROJECT_ACTION).click();
    });
    await until(() => bodies.length === 1, 'the press to reach the door');
    expect(bodies[0]).toEqual({
      criteriaDigest: SEAL,
      line: 'PROJECT_BRANCH',
      projectBranchName: `refs/heads/project/${PROJECT}`,
      upstreamRef: 'refs/heads/release/2.4',
      maxConcurrentTasks: 3,
      mergeCheckCommand: 'cd src/web && npx tsc -b && npx vitest run',
      mergeCheckTimeoutSeconds: null,
      landingCheckCommand: null, landingCheckTimeoutSeconds: null,
      requestId: 'item-1',
    });
  });

  it('starts with a branch typed into the menu that the runner never reported', async () => {
    server.integration = integrationOf();
    server.row = rowOf('item-1', suggestingMaster());
    const { card } = await delivered();
    await openMainBranch(card());
    await type(mainBranchField(card()), 'release/3.0');
    await until(() => menuOptions().length === 1, 'the typed name on offer');
    expect(menuOptions()[0]!.textContent).toBe('Use “release/3.0”');
    await pointerPress(menuOptions()[0], 'Use “release/3.0”');
    expect(mainBranchShown(card())).toBe('release/3.0');
    await act(async () => {
      action(card(), START_PROJECT_ACTION).click();
    });
    await until(() => bodies.length === 1, 'the press');
    expect(bodies[0]).toMatchObject({ upstreamRef: 'refs/heads/release/3.0', requestId: 'item-1' });
  });

  it('draws no Main branch for a project with no repository, and the press names none', async () => {
    server.integration = integrationOf({ repository: null, branches: null });
    server.row = rowOf('item-1', requestOf({
      settings: { line: 'MAIN', maxConcurrentTasks: 1, mergeCheckCommand: null },
    }));
    const { card } = await delivered();
    expect(rowNames(card())).toEqual(['Tasks land on', 'Landing check', 'Merge check', 'At most']);
    expect(coordinatorPanel(card()).textContent).toContain(RUN_AUTOMATIC_ON_MAIN);
    await act(async () => {
      action(card(), START_PROJECT_ACTION).click();
    });
    await until(() => bodies.length === 1, 'the press');
    expect(bodies[0]).not.toHaveProperty('upstreamRef');
  });

  it('draws one sentence for a request with no line, and the press sends no line key', async () => {
    server.integration = integrationOf();
    server.row = rowOf('item-1', requestOf({
      settings: { maxConcurrentTasks: 3, mergeCheckCommand: null },
    }));
    const { card } = await delivered();
    expect(rowNames(card())).toEqual(['Merge check', 'At most']);
    // Nothing about the line is decided, so no sentence on the card names main.
    expect(coordinatorPanel(card()).textContent).toContain('The coordinator decides when each task is done.');
    expect(coordinatorPanel(card()).textContent).not.toMatch(/\bmain\b/);
    expect(card().querySelector('.start-card-comes')?.textContent).not.toMatch(/\bmain\b/);
    expect(card().querySelector('[data-no-line="true"]')?.textContent).toBe('Lands on the project’s branch when a task commits');
    expect(card().querySelector('[data-landing-check="true"]')).toBeNull();
    await act(async () => {
      action(card(), START_PROJECT_ACTION).click();
    });
    await until(() => bodies.length === 1, 'the press');
    expect(bodies[0]).not.toHaveProperty('line');
    expect(bodies[0]).not.toHaveProperty('upstreamRef');
    expect(bodies[0]).not.toHaveProperty('landingCheckCommand');
    expect(bodies[0]).toMatchObject({ requestId: 'item-1', mergeCheckCommand: null });
  });

  it('is read-only once the request no longer stands', async () => {
    server.integration = integrationOf();
    const { qc, card } = await delivered();
    await editorOf(card(), 'Main branch');
    expect(mainBranchField(card()).disabled).toBe(false);
    server.standing = standingOf(MOVED);
    await reread(qc);
    await until(() => card().querySelector('.settlement-card-stale')?.textContent === START_REQUEST_GONE,
      'the card to say its request no longer stands');
    expect(mainBranchField(card()).disabled).toBe(true);
  });

  it('draws the same row on the owner’s own Start…, set to the main branch the project stands on', async () => {
    server.row = null;
    server.integration = integrationOf({ line: 'MAIN', lineAbsentReason: null, ref: 'master', upstreamRef: 'master',
      source: 'DEFAULT_RULE' });
    await mount({ own: true });
    await until(() => document.querySelector('.start-card-dialog .start-card') !== null
      && document.querySelector('.start-card-plan span') !== null, 'the card over the page');
    const card = document.querySelector<HTMLElement>('.start-card')!;
    expect(mainBranchShown(card)).toBe('master');
    expect(valueOf(card, 'Tasks land on')).toBe('Directly into master');
    await act(async () => {
      action(card, START_PROJECT_ACTION).click();
    });
    await until(() => bodies.length === 1, 'the press');
    expect(bodies[0]).toMatchObject({ line: 'MAIN', upstreamRef: 'refs/heads/master', requestId: null });
  });

  it('names the server’s default project branch on the owner’s own Start…', async () => {
    server.row = null;
    server.integration = integrationOf({ defaultProjectBranch: 'project/payments-api-34WvwUS8' });
    await mount({ own: true });
    await until(() => document.querySelector('.start-card-dialog .start-card') !== null
      && document.querySelector('.start-card-plan span') !== null, 'the card over the page');
    const card = document.querySelector<HTMLElement>('.start-card')!;
    await pointerPress(settingRow(card, 'Tasks land on').querySelector('[role="combobox"]'), 'the line menu');
    await until(() => menuOptions().length === 2, 'the line menu');
    expect(menuOptions()[0]!.querySelector('.start-card-branch')?.textContent).toBe('project/payments-api-34WvwUS8');
  });
});

describe('the main branch a press sends', () => {
  it('opens a draft on no main branch for a project the card cannot say has a repository', () => {
    expect(startDraftOf(requestOf().settings, null).upstream).toBeNull();
    expect(startDraftOf(requestOf().settings, integrationOf({ repository: null })).upstream).toBeNull();
    // A server that predates the field says nothing either.
    expect(startDraftOf(requestOf().settings, integrationOf({ repository: undefined })).upstream).toBeNull();
    expect(startDraftOf(suggestingMaster().settings, integrationOf()).upstream).toBe('master');
  });

  it('names the main branch only when the card offered one', () => {
    const draft = {
      line: 'MAIN' as const, maxConcurrentTasks: 1, mergeCheckCommand: '',
      mergeCheckTimeoutSeconds: null, deliveryMode: null,
    };
    expect(startBody(requestOf(), { ...draft, upstream: 'master' }, null)).toMatchObject({ upstreamRef: 'refs/heads/master' });
    expect(startBody(requestOf(), { ...draft, upstream: null }, null)).not.toHaveProperty('upstreamRef');
  });
});

// ── the merge check's budget ──────────────────────────────────────────────────────────────────

describe('the merge check budget on the card', () => {
  it('opens on the coordinator’s suggestion, says what an empty box means, and presses it back', async () => {
    server.row = rowOf('item-1', requestOf({
      settings: { ...requestOf().settings, mergeCheckTimeoutSeconds: 900 },
    }));
    const { card } = await delivered();
    const box = await mergeCheckBudgetBox(card());
    expect(box.value).toBe('900');
    // The number and the unit, then what it means and what an empty box is.
    const row = settingRow(card(), 'Merge check');
    expect(row.textContent).toContain(RUN_MERGE_CHECK_TIMEOUT);
    expect(row.textContent).toContain(RUN_MERGE_CHECK_TIMEOUT_UNIT);
    expect(row.textContent).toContain(RUN_MERGE_CHECK_TIMEOUT_HINT);

    // The owner changes the budget the coordinator suggested, and the press carries theirs.
    await type(box, '90');
    await act(async () => {
      action(card(), START_PROJECT_ACTION).click();
    });
    await until(() => bodies.length === 1, 'the press to reach the door');
    expect(bodies[0]).toMatchObject({ mergeCheckTimeoutSeconds: 90, requestId: 'item-1' });
  });

  it('opens empty when nobody suggested a budget, and an empty box presses the default', async () => {
    server.row = rowOf('item-1');
    const { card } = await delivered();
    expect((await mergeCheckBudgetBox(card())).value).toBe('');
    await act(async () => {
      action(card(), START_PROJECT_ACTION).click();
    });
    await until(() => bodies.length === 1, 'the press to reach the door');
    expect(bodies[0]).toMatchObject({ mergeCheckTimeoutSeconds: null, requestId: 'item-1' });
  });
});

// ── how the work reaches main (§10.5 O-L1, A-Q21) ───────────────────────────────────────────────

/** A request to start a project that lands directly into main, as the coordinator suggests it. */
const suggestingMain = (): ProjectStartRequest =>
  requestOf({ settings: { line: 'MAIN', maxConcurrentTasks: 1, mergeCheckCommand: null } });

const deliveryField = (card: HTMLElement): HTMLElement =>
  settingRow(card, 'Delivery').querySelector<HTMLElement>('[role="combobox"]')!;

/** Opens the menu of the row named and presses the option whose bold label is `label`, in that
 *  trigger's own list (`<trigger id>-list`) — a list that closed stays mounted in jsdom, so another
 *  menu's options must not stand in for it — then waits for the menu to close. */
async function choose(card: HTMLElement, row: string, label: string): Promise<void> {
  const trigger = (): HTMLElement => settingRow(card, row).querySelector<HTMLElement>('[role="combobox"]')!;
  await pointerPress(trigger(), `the ${row} menu`);
  const option = (): HTMLElement | undefined =>
    [...(document.getElementById(`${trigger().id}-list`)?.querySelectorAll<HTMLElement>('[role="option"]') ?? [])]
      .find((each) => each.querySelector('b')?.textContent === label);
  await until(() => option() !== undefined, `${label} in the ${row} menu`);
  await pointerPress(option(), label);
  await until(() => trigger().getAttribute('aria-expanded') === 'false', `the ${row} menu to close`);
}

describe('the delivery mode on the card', () => {
  it('offers both on a main line, Orbit’s by default, and says what the agent pushing means', async () => {
    server.integration = integrationOf({ upstreamRef: 'main', deliveryMode: 'PLATFORM', deliveryModeChosenAt: null });
    server.row = rowOf('item-1', suggestingMain());
    const { card } = await delivered();
    // Delivery straight under the line it belongs to, before Main branch (owner decision 2026-11-10).
    expect(rowNames(card())).toEqual(['Tasks land on', 'Delivery', 'Main branch', 'Landing check', 'Merge check', 'At most']);
    expect(valueOf(card(), 'Delivery')).toBe('Orbit lands it');
    await mergeCheckBox(card());
    expect(settingRow(card(), 'Merge check').textContent).toContain(
      'Runs before merging into main.');
    // Nothing stands under the row: what each way means is said in its menu.
    expect(settingRow(card(), 'Delivery').querySelector('.start-card-hint')).toBeNull();
    expect(comesToYou(card())).toContain('Each merge into main');

    await pointerPress(deliveryField(card()), 'the delivery menu');
    await until(() => menuOptions().length === 2, 'the delivery menu');
    expect(menuOptions().map((option) => option.querySelector('b')?.textContent)).toEqual([
      'Orbit lands it', 'The agent pushes it']);
    expect(menuOptions()[0]!.textContent).toContain(
      'The agent doesn’t push to main: Orbit lands its branch once the work is accepted.');
    expect(menuOptions()[1]!.textContent).toContain(
      'No merge card. The agent pushes to main itself, and Orbit records each commit once it sees it there.');
    await pointerPress(menuOptions()[1], 'The agent pushes it');

    expect(valueOf(card(), 'Delivery')).toBe('The agent pushes it');
    // The merge check is the agent's to run now. The delivery menu closed the editor; press it again.
    expect(settingRow(card(), 'Merge check').querySelector('.start-card-editor')).toBeNull();
    await mergeCheckBox(card());
    expect(settingRow(card(), 'Merge check').textContent).toContain(
      'Run by the agent before it pushes, on its work rebased onto main. Orbit doesn’t run it.');
    expect(settingRow(card(), 'Merge check').textContent).not.toContain('again before main');
    // No merge into main asks anybody now (O-L2): the sentence and the list both say so.
    expect(coordinatorPanel(card()).textContent).toContain(
      'The coordinator decides when each task is done. The agent pushes each task’s work to main itself.');
    expect(coordinatorPanel(card()).textContent).not.toContain('Each merge into main still asks you');
    expect(comesToYou(card())).not.toContain('Each merge into main');

    await act(async () => {
      action(card(), START_PROJECT_ACTION).click();
    });
    await until(() => bodies.length === 1, 'the press to reach the door');
    expect(bodies[0]).toMatchObject({ line: 'MAIN', deliveryMode: 'AGENT_PUSH', requestId: 'item-1' });
  });

  it('records Orbit’s when the owner starts a main line without changing it', async () => {
    server.integration = integrationOf({ upstreamRef: 'main', deliveryMode: 'PLATFORM', deliveryModeChosenAt: null });
    server.row = rowOf('item-1', suggestingMain());
    const { card } = await delivered();
    await act(async () => {
      action(card(), START_PROJECT_ACTION).click();
    });
    await until(() => bodies.length === 1, 'the press');
    expect(bodies[0]).toMatchObject({ line: 'MAIN', deliveryMode: 'PLATFORM' });
  });

  it('draws no Delivery on a project branch, and sends no mode', async () => {
    server.integration = integrationOf({ deliveryMode: 'PLATFORM', deliveryModeChosenAt: null });
    const { card } = await delivered();
    expect(rowNames(card())).toEqual(['Tasks land on', 'Main branch', 'Landing check', 'Merge check', 'At most']);
    await act(async () => {
      action(card(), START_PROJECT_ACTION).click();
    });
    await until(() => bodies.length === 1, 'the press');
    expect(bodies[0]!.line).toBe('PROJECT_BRANCH');
    expect(bodies[0]).not.toHaveProperty('deliveryMode');
  });

  it('goes back to Orbit’s when the line moves off main, which the door would refuse otherwise', async () => {
    server.integration = integrationOf({ upstreamRef: 'main', deliveryMode: 'PLATFORM', deliveryModeChosenAt: null });
    server.row = rowOf('item-1', suggestingMain());
    const { card } = await delivered();
    await choose(card(), 'Delivery', 'The agent pushes it');
    expect(valueOf(card(), 'Delivery')).toBe('The agent pushes it');

    await choose(card(), 'Tasks land on', 'A project branch');
    expect(rowNames(card())).not.toContain('Delivery');
    await act(async () => {
      action(card(), START_PROJECT_ACTION).click();
    });
    await until(() => bodies.length === 1, 'the press');
    expect(bodies[0]).toMatchObject({ line: 'PROJECT_BRANCH' });
    expect(bodies[0]).not.toHaveProperty('deliveryMode');
  });

  it('opens on the agent pushing where the project already chose it, on a line that stays main', () => {
    const chose = integrationOf({ deliveryMode: 'AGENT_PUSH', deliveryModeChosenAt: '2026-10-28T09:00:00.000Z' });
    expect(startDraftOf(suggestingMain().settings, chose).deliveryMode).toBe('AGENT_PUSH');
    expect(startDraftOf(requestOf().settings, chose).deliveryMode).toBe('PLATFORM');
    // A read that does not say, or a server that predates the choice: nothing on offer.
    expect(startDraftOf(suggestingMain().settings, null).deliveryMode).toBeNull();
    expect(startDraftOf(suggestingMain().settings, integrationOf()).deliveryMode).toBeNull();
  });

  it('draws no Delivery row for a server that predates it', async () => {
    server.integration = integrationOf({ upstreamRef: 'main' });
    server.row = rowOf('item-1', suggestingMain());
    const { card } = await delivered();
    expect(rowNames(card())).not.toContain('Delivery');
  });

  it('sends the mode with a main line only', () => {
    const draft = {
      upstream: null, maxConcurrentTasks: 1, mergeCheckCommand: '', mergeCheckTimeoutSeconds: null,
    };
    expect(startBody(suggestingMain(), { ...draft, line: 'MAIN', deliveryMode: 'AGENT_PUSH' }, null))
      .toMatchObject({ line: 'MAIN', deliveryMode: 'AGENT_PUSH' });
    expect(startBody(suggestingMain(), { ...draft, line: 'MAIN', deliveryMode: 'PLATFORM' }, null))
      .toMatchObject({ deliveryMode: 'PLATFORM' });
    expect(startBody(requestOf(), { ...draft, line: 'PROJECT_BRANCH', deliveryMode: 'PLATFORM' }, null))
      .not.toHaveProperty('deliveryMode');
    expect(startBody(suggestingMain(), { ...draft, line: 'MAIN', deliveryMode: null }, null))
      .not.toHaveProperty('deliveryMode');
  });
});

describe('Start this project? in the owner’s language (board 04-owner-cards.html)', () => {
  const WHY = 'B and C both build on A — one branch checks them together before main.';
  const TRANSLATED = 'B et C reposent sur A — une branche les vérifie ensemble avant main.';

  async function drawn(translation: ProjectOpenItemRow['translation'], me = ownerMe()) {
    server.row = { ...rowOf('item-1'), translation };
    const { qc, card } = await delivered();
    await act(async () => { qc.setQueryData(meQuery().queryKey, me); });
    await turn();
    await turn();
    return card;
  }

  it('quotes the translated why with Translated · Show original, and the toggle shows the original', async () => {
    const card = await drawn({ lang: OWNER_LANG, why: TRANSLATED });
    expect(card().textContent).toContain(TRANSLATED);
    expect(card().textContent).not.toContain(WHY);
    expect(card().textContent).toContain(`${TRANSLATION_COPY.translated}·${TRANSLATION_COPY.showOriginal}`);
    const flip = [...card().querySelectorAll('button')].find((b) => b.textContent === TRANSLATION_COPY.showOriginal)!;
    await act(async () => { flip.click(); });
    expect(card().textContent).toContain(WHY);
    expect(card().textContent).not.toContain(TRANSLATED);
    expect(card().textContent).toContain(`${TRANSLATION_COPY.original}·${TRANSLATION_COPY.showTranslation}`);
  });

  it.each([
    ['no translation', undefined, ownerMe()],
    ['a failed translation', { lang: OWNER_LANG, failed: true as const }, ownerMe()],
    ['translation switched off', { lang: OWNER_LANG, why: TRANSLATED }, ownerMe({ translationEnabled: false })],
  ])('quotes the original with %s', async (_, translation, me) => {
    const card = await drawn(translation, me);
    expect(card().textContent).toContain(WHY);
    expect(card().textContent).not.toContain(TRANSLATION_COPY.showOriginal);
  });
});

// ── one row per setting (docs/design/start-card-system.md §5) ───────────────────────────────────

describe('the settings, one row each', () => {
  /** The rows whose editor is open. */
  const openRows = (card: HTMLElement): string[] =>
    [...card.querySelectorAll('.start-card-editor')]
      .map((editor) => editor.parentElement!.querySelector('.start-card-row-head > span:first-child')!.textContent ?? '');
  /** What stands in the settings box under the coordinator's panel: the rows as drawn, with nothing pressed. */
  const drawn = (card: HTMLElement): string[] =>
    [...card.querySelectorAll('.start-card-settings > .start-card-row')].slice(1).map((row) => row.textContent ?? '');

  it('names each setting with its value and a chevron, and writes nothing under any row', async () => {
    server.integration = integrationOf({ lastMainBranch: LAST_CHOSEN, deliveryMode: 'PLATFORM' });
    const { card } = await delivered();
    expect(drawn(card())).toEqual([
      'Tasks land onA project branch›',
      `Main branch${LAST_CHOSEN.branch}›`,
      'Landing checkUses merge check›',
      'Merge checkSet›',
      'At most3 tasks at a time›',
    ]);
    expect(card().querySelectorAll('.start-card-settings > .start-card-row:not(:first-child) :is(.start-card-editor, .start-card-hint)'))
      .toHaveLength(0);
    // The coordinator's panel has no switch: its sentence, and Comes to you under it.
    const panel = coordinatorPanel(card());
    expect(panel.querySelector('[role="switch"]')).toBeNull();
    expect(panel.querySelector('.start-card-hint')?.textContent)
      .toBe(runAutomaticSays('PROJECT_BRANCH', true, LAST_CHOSEN.branch));
    expect(panel.querySelector('.start-card-comes')).not.toBeNull();
  });

  it('opens one editor at a time under its own row, and closes it on a second press', async () => {
    server.integration = integrationOf();
    const { card } = await delivered();
    for (const label of ['Main branch', 'Landing check', 'Merge check', 'At most']) {
      await press(card(), label);
      expect(openRows(card()), label).toEqual([label]);
      expect(settingRow(card(), label).querySelector('.start-card-row-button')?.getAttribute('aria-expanded')).toBe('true');
      expect(settingRow(card(), label).querySelector('.start-card-row-value')?.textContent).toContain('⌄');
    }
    await press(card(), 'At most');
    expect(openRows(card())).toEqual([]);
    // A menu's row closes the editor standing open.
    await press(card(), 'Merge check');
    await pointerPress(settingRow(card(), 'Tasks land on').querySelector('[role="combobox"]'), 'the line menu');
    await until(() => menuOptions().length === 2, 'the line menu');
    expect(openRows(card())).toEqual([]);
  });

  it('edits the landing check’s command and budget in place, and the rows and the press carry them', async () => {
    const { card } = await delivered();
    const editor = await editorOf(card(), 'Landing check');
    expect(editor.textContent).toContain(LANDING_CHECK_COPY.HINT);
    expect(editor.textContent).toContain(LANDING_CHECK_COPY.TIMEOUT_HINT);
    await type(editor.querySelector('textarea')!, 'npm run build');
    await type(editor.querySelector('input')!, '120');
    expect(valueOf(card(), 'Landing check')).toBe('Set');
    await type(await atMostBox(card()), '1');
    expect(valueOf(card(), 'At most')).toBe('1 task at a time');
    await act(async () => {
      action(card(), START_PROJECT_ACTION).click();
    });
    await until(() => bodies.length === 1, 'the press');
    expect(bodies[0]).toMatchObject({
      landingCheckCommand: 'npm run build', landingCheckTimeoutSeconds: 120, maxConcurrentTasks: 1,
    });
  });

  it('says on a main line that the landing check is not used, in the editor and with no box', async () => {
    server.row = rowOf('item-1', suggestingMain());
    const { card } = await delivered();
    expect(valueOf(card(), 'Landing check')).toBe(RUN_LANDING_CHECK_NOT_USED);
    expect(settingRow(card(), 'Landing check').textContent).not.toContain(LANDING_CHECK_COPY.MAIN);
    const editor = await editorOf(card(), 'Landing check');
    expect(editor.textContent).toBe(LANDING_CHECK_COPY.MAIN);
    expect(editor.querySelector('textarea, input')).toBeNull();
  });

  it('draws one line, and no line, landing or delivery row, for a request that named none', async () => {
    server.integration = integrationOf({ deliveryMode: 'PLATFORM' });
    server.row = rowOf('item-1', requestOf({
      settings: { maxConcurrentTasks: 3, mergeCheckCommand: null },
    }));
    const { card } = await delivered();
    expect(drawn(card())).toEqual([
      'Lands on the project’s branch when a task commits',
      'Merge checkNone›',
      'At most3 tasks at a time›',
    ]);
  });

  it('renders Agent-First single-row landing policy settings with zero collapsed sub-row badges and Wiki chip strictly inside the open editor', async () => {
    server.integration = integrationOf({ deliveryMode: 'PLATFORM' });
    server.row = rowOf('item-1', requestOf({
      settings: {
        maxConcurrentTasks: 3,
        mergeCheckCommand: null,
        landingPolicy: {
          upstreamRef: 'refs/heads/main',
          authority: 'AUTOMATIC',
          policyText: '- Run web typecheck, vitest, copy check, and browser visual check.',
          wikiGuidesCount: 2,
        } as ProjectStartRequest['settings']['landingPolicy'],
      },
    }));
    const { card } = await delivered();

    // Tinted COMES TO YOU block uses Agent-First wording.
    expect(card().querySelector('.start-card-comes')?.textContent).toContain(START_LANDING_POLICY_COPY.COMES_TO_YOU_POLICY);

    // Strictly one row per setting, zero sub-row hints or Wiki chip when collapsed (start-card-system.md §5).
    expect(drawn(card())).toEqual([
      'Lands intomain›',
      'Into mainAutomatic when policy passes›',
      'Landing policyProposed›',
      'At most3 tasks at a time›',
    ]);
    expect(card().querySelector('.start-policy-wiki-chip')).toBeNull();
    expect(card().textContent).not.toContain('Grounded in 2 verified Repo Wiki guides');
    expect(card().querySelector('.start-card-caption')?.textContent).toContain('& landing policy');

    // Expand in-place Landing policy editor -> editable textarea + verified Repo Wiki chip appear strictly inside.
    const editor = await editorOf(card(), 'Landing policy');
    expect(editor.querySelector('.start-policy-wiki-chip')?.textContent).toContain('Grounded in 2 verified Repo Wiki guides');
    expect(editor.textContent).toContain(START_LANDING_POLICY_COPY.POLICY_EDITOR_HINT);

    await type(editor.querySelector('textarea')!, 'Run web typecheck, copy check, and visual check on touched screens.');
    expect(valueOf(card(), 'Landing policy')).toBe('Custom');

    await act(async () => {
      action(card(), START_PROJECT_ACTION).click();
    });
    await until(() => bodies.length === 1, 'Agent-First start POST');
    expect(bodies[0]).toMatchObject({
      maxConcurrentTasks: 3,
      landingPolicy: {
        upstreamRef: 'refs/heads/main',
        authority: 'AUTOMATIC',
        policyText: 'Run web typecheck, copy check, and visual check on touched screens.',
      },
    });
  });
});
