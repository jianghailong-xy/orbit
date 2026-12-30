// @vitest-environment jsdom
import { act, type ReactElement } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { MemoryRouter } from 'react-router-dom';
import { createTranslator, englishMessages, type Messages } from '@orbit/shared';
import { messages } from '@orbit/shared/i18n/zh-Hans';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { api, type SharedTask } from '../api';
import { encodeId } from '../lib/idCodec';
import { LocaleProvider, UI_LANGUAGE_STORAGE_KEY } from '../lib/locale';
import type { TaskAttribution } from '../lib/attribution';
import { SharedTaskPage } from '../pages/SharedTaskPage';
import { TaskListView } from '../pages/TaskListView';
import { TaskAttributionBody } from './TaskAttributionCard';
import { TaskDetailPanel } from './TaskDetailPanel';
import { TaskSignInHoldNote } from './TaskSignInHold';
import { TaskStatusPill } from './TaskStatusPill';

/** The task pages (the list, a task's panel both ways it is arranged, its public page) in the interface's language. */

vi.mock('../api', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../api')>()),
  api: vi.fn(),
}));

const zh = createTranslator('zh-Hans', messages).t;
const TASK = encodeId('0195c0de-0000-7000-8000-0000000000a1');
const RUN = encodeId('0195c0de-0000-7000-8000-0000000000a2');
const OTHER = encodeId('0195c0de-0000-7000-8000-0000000000a3');
const NEXT = encodeId('0195c0de-0000-7000-8000-0000000000a4');
const AT = '2026-11-25T12:41:00.000Z';

let container: HTMLDivElement;
let root: Root;

beforeEach(() => {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  localStorage.setItem(UI_LANGUAGE_STORAGE_KEY, 'zh-Hans');
  vi.mocked(api).mockImplementation((() => new Promise(() => {})) as typeof api);
  for (const name of ['ResizeObserver', 'IntersectionObserver']) {
    vi.stubGlobal(name, class { observe() {} unobserve() {} disconnect() {} });
  }
  vi.stubGlobal('matchMedia', (media: string) => ({
    matches: false, media, onchange: null, addListener: () => {}, removeListener: () => {},
    addEventListener: () => {}, removeEventListener: () => {}, dispatchEvent: () => false,
  }));
  container = document.createElement('div');
  document.body.appendChild(container);
  root = createRoot(container);
});

afterEach(() => {
  act(() => root.unmount());
  container.remove();
  vi.unstubAllGlobals();
  localStorage.clear();
});

/** Mounts it in Chinese, and waits for the catalog's own chunk to have drawn `words`. */
async function mountZh(element: ReactElement, words: string, seeded: Array<[unknown[], unknown]> = [], at = '/tasks') {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false, staleTime: Infinity } } });
  for (const [key, value] of seeded) qc.setQueryData(key, value);
  await act(async () => {
    root.render(
      <QueryClientProvider client={qc}>
        <MemoryRouter initialEntries={[at]}><LocaleProvider>{element}</LocaleProvider></MemoryRouter>
      </QueryClientProvider>,
    );
  });
  await vi.waitFor(async () => {
    await act(async () => { await new Promise((resolve) => setTimeout(resolve, 5)); });
    expect(document.body.textContent).toContain(words);
  });
}

/** Every sentence without arguments the catalog holds in English that Chinese says differently. */
const plain = (catalog: Messages, key: string): string | null => {
  const nodes = catalog[key as keyof Messages];
  return nodes.length === 1 && nodes[0][0] === 'text' ? nodes[0][1] : null;
};
const ENGLISH = new Set(Object.keys(englishMessages).filter((key) => plain(englishMessages, key) !== plain(messages, key)).map((key) => plain(englishMessages, key)));

/** The catalog's English still on the page: its text nodes and the names controls are read by. An icon's own name,
 *  a status code printed as the code, and the shared shell and controls around the page are not the page's words. */
const NOT_OURS = ['OPEN', 'Live', 'Read-only', 'Clear', 'English'];
function englishLeft(): string[] {
  const seen: string[] = [];
  const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
  for (let node = walker.nextNode(); node; node = walker.nextNode()) seen.push(node.textContent!.trim());
  for (const el of document.body.querySelectorAll('[aria-label]:not(.anticon), [placeholder]')) {
    seen.push(el.getAttribute('aria-label') ?? '', el.getAttribute('placeholder') ?? '');
  }
  return seen.filter((words) => ENGLISH.has(words) && !NOT_OURS.includes(words));
}

const run = (over: Record<string, unknown> = {}) => ({
  id: RUN, status: 'FAILED', runStatus: 'FAILED', createdAt: AT, workspace: { name: 'orbit-ws01' }, acceptanceRounds: [], ...over,
});
const task = (over: Record<string, unknown> = {}) => ({
  id: TASK, title: 'T1', status: 'OPEN', createdAt: AT, completionCriterion: 'EVIDENCE_JUDGMENT', acceptanceCriteria: null,
  acceptanceCommand: null, acceptanceExpectedExitCode: null, description: null, assignee: { id: 'w1', name: 'orbit-ws01' },
  creatorSession: { id: OTHER, title: 'S1' }, sessions: [run()], comments: [], attachments: [],
  dependsOn: [{ dependsOnTask: { id: OTHER, title: 'T0', status: 'DONE' } }],
  dependedOnBy: [{ task: { id: NEXT, title: 'T2', status: 'OPEN' } }],
  dependencyState: 'READY', ...over,
});
const evidence = [{
  revision: '2', submittedAt: AT,
  evidence: { claim: 'claim', gaps: ['gap'], checks: [{ kind: 'COMMIT', ref: '0123456789abcdef', succeeded: true }] },
  decision: { decision: 'CONFIRM', decidedAt: AT, decidedByType: 'USER' },
}];
const panel = (over: Record<string, unknown> = {}) => (
  <TaskDetailPanel taskId={TASK} onOpenTask={() => {}} onClose={() => {}} onDelete={() => {}} deleting={false} {...over} />
);

describe('the task pages in Chinese', () => {
  it('draws a task’s panel: how it is judged, its evidence, its place in the plan and its activity', async () => {
    await mountZh(panel(), zh('projects.taskDoneMeans'), [[['task', TASK], task()], [['task', TASK, 'evidence'], evidence]]);
    const text = container.textContent!;
    for (const words of [
      zh('sessions.approvalBatchJudgedEvidence'),
      zh('projects.taskAcceptanceEmpty'),
      zh('projects.taskPlanPrerequisiteDone'),
      zh('projects.taskPlanWaits', { title: 'T2' }),
      zh('projects.taskSharedConnected', { connected: '2', upstream: '1', downstream: '1' }),
      zh('projects.taskNotProven'),
      zh('projects.taskEvidenceAccepted'),
      '已创建，来自 S1',
      '已接受证据第 2 版，由你裁定',
      zh('projects.taskNoInputFiles'),
    ]) expect(text).toContain(words);
    expect(englishLeft()).toEqual([]);
  });

  it('draws the sidebar arrangement of a failed task: why, its rounds, and what to press', async () => {
    const round = { id: 'r', turnId: 't', exitCode: 1, expectedExitCode: 0, branchSha: '432e94a1b2c3', finishedAt: AT, outputTail: '' };
    await mountZh(
      panel({ docked: true, compact: true, hereSessionId: RUN }),
      zh('projects.taskWhyFailed'),
      [
        [['task', TASK], task({
          status: 'FAILED', completionCriterion: 'EXECUTABLE', acceptanceCommand: 'true', acceptanceExpectedExitCode: 0,
          sessions: [run({ acceptanceRounds: [round] })], comments: [{ id: 'c', authorName: null, createdAt: AT, body: 'comment body' }],
        })],
        [['task', TASK, 'evidence'], []],
      ],
    );
    const text = container.textContent!;
    expect(text).toContain('验收检查 · 退出码 1，预期 0');
    expect(text).toContain('，基于 432e94a');
    for (const key of ['projects.taskRerunCheck', 'projects.taskRetry', 'projects.taskCloseNotNeeded'] as const) {
      expect(text).toContain(zh(key));
    }
    expect(text).toContain('动态 · 3 · 来自 S1');
    expect(englishLeft()).toEqual([]);
  });

  it('draws the task list: its tabs, its counts, the pinned strip and a scheduled row', async () => {
    const row = { id: OTHER, title: 'T0', status: 'OPEN', running: false, queued: false, blocked: true, dependencyState: 'BLOCKED', assignee: null, runAt: AT };
    const counts = { total: 4, open: 1, inProgress: 1, done: 1, failed: 1, cancelled: 1, running: 1, queued: 1, runnable: 1, inProjects: { tasks: 5, projects: 2 } };
    vi.mocked(api).mockImplementation(((path: string) => {
      if (path.startsWith('/tasks/page')) return Promise.resolve({ items: [row], nextCursor: 'more', total: 9 });
      if (path.startsWith('/tasks/counts')) return Promise.resolve(counts);
      if (path.startsWith('/tasks/active')) return Promise.resolve({ items: [{ ...row, id: NEXT, status: 'FAILED', blocked: false, assignee: { id: 'w', name: 'ws' } }], total: 1, truncated: false });
      if (path.startsWith('/tasks/labels')) return Promise.resolve({ items: [], labelTotal: 0, truncated: false });
      if (path === '/task-lists' || path === '/workspaces') return Promise.resolve([]);
      return new Promise(() => {});
    }) as typeof api);
    await mountZh(<TaskListView />, zh('projects.listHappeningNow'));
    const text = container.textContent!;
    for (const words of [
      zh('projects.listAllTasks'), zh('projects.listTabReady'), zh('projects.listActiveHint'),
      '已完成 1 / 4', '另有 2 个项目中的 5 个任务在各自的项目页面上。',
      zh('projects.listStartsOnceNote'), zh('projects.listLoadMore', { loaded: '1', total: '9' }),
    ]) expect(text).toContain(words);
    expect(englishLeft()).toEqual([]);
  });

  it('draws a shared task’s public page', async () => {
    const shared: SharedTask = {
      id: TASK, title: 'T1', status: 'CANCELLED', outcome: 'SUPERSEDED', supersededBy: { id: OTHER, title: 'T3' },
      completionCriterion: 'EXECUTABLE', createdAt: AT, project: null, description: null, acceptanceCriteria: null,
      acceptanceCommand: 'true', acceptanceExpectedExitCode: 0,
      dependencies: { prerequisites: [], dependents: [], prerequisitesInOtherProjects: 2, dependentsInOtherProjects: 1 },
      runs: [{ state: 'SUCCEEDED', startedAt: AT, endedAt: AT, durationMs: 192_000 }],
      comments: [{ author: 'a', body: 'one', createdAt: AT }, { author: 'b', body: 'two', createdAt: AT }],
    } as unknown as SharedTask;
    await mountZh(
      <SharedTaskPage token="tok" data={{ include: { commentsAndFiles: true, conversations: false, toolOutput: false }, root: shared }} />,
      zh('projects.taskSharedNotShared'),
    );
    const text = container.textContent!;
    for (const words of [
      '已被 T3 取代', '退出码为 0 时视为完成', zh('projects.taskSharedJudgedCommand', { code: '0' }),
      zh('projects.taskSharedNeedsElsewhere', { count: 2 }), zh('projects.taskSharedUnblocksElsewhere', { count: 1 }),
      zh('projects.taskSharedShowEarlier', { count: 1 }), zh('sessions.displayFinished'),
    ]) expect(text).toContain(words);
    expect(englishLeft()).toEqual([]);
  });

  it('draws where a task’s work counts', async () => {
    const project = { projectId: 'p', projectPublicId: 'P', title: 'P1', status: 'OPEN' as const };
    const view: TaskAttribution = {
      taskId: TASK, owning: null, owningAbsentReason: 'FILED_UNDER_NO_PROJECT',
      discovery: { project: null, triggerEvent: 'E', task: null, session: null, recorded: true, absentReason: null, authority: 'EVIDENCE_ONLY' },
      crossing: {
        handoffId: 'h', kind: 'MOVE_TASK', state: 'PENDING', from: project, to: project, subjectTaskId: TASK, crossingKey: 'c',
        requestedAt: AT, decidedAt: null, expiresAt: null, code: null, requiredAction: null,
      },
      crossingAbsentReason: null, blocker: null, blockerAbsentReason: 'NOTHING_BLOCKING_ATTRIBUTION',
    };
    await mountZh(<TaskAttributionBody view={view} />, zh('projects.taskAttrNoProject'));
    for (const key of ['projects.taskAttrWaitingAnswer', 'projects.taskAttrMovePending', 'projects.taskAttrNothingBlocking'] as const) {
      expect(container.textContent).toContain(zh(key));
    }
    expect(englishLeft()).toEqual([]);
  });

  it('draws a row’s pill and what holds it', async () => {
    await mountZh(
      <>
        <TaskStatusPill status="OPEN" queued queuedOnHold />
        <TaskStatusPill status="IN_PROGRESS" />
        <TaskSignInHoldNote hold={{ kind: 'ENGINE_SIGNED_OUT', engine: 'claude', engineLabel: 'Claude Code', runnerId: 'r', runnerName: 'mac' }} />
        <TaskSignInHoldNote hold={{ kind: 'ENGINE_SIGNED_OUT', engine: 'claude', engineLabel: 'Claude Code', runnerId: 'r', runnerName: 'mac', askedBy: { name: 'Mei' }, reason: 'Mei is not signed in to Claude Code on mac' }} />
      </>,
      zh('sessions.displayOnHold'),
    );
    expect(container.textContent).toContain('已搁置：Mei 未在 mac 上登录 Claude Code');
    expect(container.textContent).toContain(zh('common.statusInProgress'));
    expect(englishLeft()).toEqual([]);
  });
});
