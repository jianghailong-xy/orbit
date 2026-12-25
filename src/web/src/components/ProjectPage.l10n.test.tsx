// @vitest-environment jsdom
import { act, type ReactElement } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { MemoryRouter } from 'react-router-dom';
import {
  createTranslator,
  SessionLifecycleState,
  SessionRunState,
  type ProjectIntegrationView,
  type ProjectOpenItemRow,
} from '@orbit/shared';
import { messages } from '@orbit/shared/i18n/zh-Hans';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { COORDINATOR_LEAD_COPY, elapsedLabel } from '../lib/projectAttention';
import { changeMoveParagraphs, changeNewParagraphs, changeRowsFromWorkspaces } from '../lib/coordinatorWorkspace';
import { sourceRefusalWhy } from '../lib/sourceRefusal';
import { LocaleProvider, UI_LANGUAGE_STORAGE_KEY } from '../lib/locale';
import { projectOpenItemsQuery } from '../lib/queries';
import { blockerHeadline, ProjectBlockersCard, type ProjectBlocker } from './ProjectBlockers';
import { ProjectCoordinatorCard, type CoordinatorStatus } from './ProjectCoordinatorCard';
import { landingHead, landingLine, ProjectPanoramaCard } from './ProjectPanoramaHeader';
import { ItemAsCard, itemStandingLine, ProjectOpenItems } from './ProjectProgressStatus';
import { BriefBody } from './ProjectsBrief';
import { ProjectsToolbar } from './ProjectsToolbar';

/** The project page's cards in the interface's language, over the English what the server stored. */

vi.mock('../api', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../api')>()),
  api: vi.fn(() => new Promise(() => {})),
}));

const zh = createTranslator('zh-Hans', messages).t;
const PROJECT_ID = '34ODoUKJGEsfbgcJDGS4q';
const NOW = Date.parse('2026-12-22T12:00:00.000Z');
const ago = (minutes: number) => new Date(NOW - minutes * 60_000).toISOString();

let container: HTMLDivElement;
let root: Root;

beforeEach(() => {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  localStorage.setItem(UI_LANGUAGE_STORAGE_KEY, 'zh-Hans');
  container = document.createElement('div');
  document.body.appendChild(container);
  root = createRoot(container);
});

afterEach(() => {
  act(() => root.unmount());
  container.remove();
  localStorage.clear();
});

/** Mounts it in Chinese, and waits for the catalog's own chunk to have drawn `words`. */
async function mountZh(element: ReactElement, words: string, qc = new QueryClient()) {
  await act(async () => {
    root.render(
      <QueryClientProvider client={qc}>
        <MemoryRouter><LocaleProvider>{element}</LocaleProvider></MemoryRouter>
      </QueryClientProvider>,
    );
  });
  await vi.waitFor(async () => {
    await act(async () => { await new Promise((resolve) => setTimeout(resolve, 5)); });
    expect(document.body.innerHTML).toContain(words);
  });
}

const text = () => container.textContent ?? '';

function coordinator(over: Partial<CoordinatorStatus> = {}): CoordinatorStatus {
  return {
    projectId: PROJECT_ID,
    readAt: new Date(NOW).toISOString(),
    state: 'LIVE',
    coordination: {
      sessionId: 's1',
      sessionIdAbsentReason: null,
      session: {
        id: 's1', title: 'Website Revamp', runStatus: 'AWAITING_INPUT', runState: SessionRunState.AWAITING_INPUT,
        lifecycleState: SessionLifecycleState.OPEN, filingState: 'OPEN', endReason: null, startedAt: ago(12),
        finishedAt: null, completedAt: null, deletedAt: null, engineTurnActive: false, pendingApprovals: 2,
      },
      sessionAbsentReason: null,
      coordinatorGeneration: '2',
      workspaceId: 'w1',
      workspaceIdAbsentReason: null,
      workspaceName: 'orbit-main',
      workspaceNameAbsentReason: null,
      agentId: 'w1',
      agentIdAbsentReason: null,
      agentName: 'Claude Opus 5.5',
      agentNameAbsentReason: null,
      wakeups: { state: 'DELIVERED', at: ago(4) },
      fuse: { selfStartedToday: 6, limit: 30, paused: false, episodeId: null },
    },
    openability: {
      canOpen: true, willCreate: false, refusalCode: null, refusalDetail: null, refusalCodeAbsentReason: null,
      requiredAction: null, requiredActionAbsentReason: null,
      landing: {
        workspaceId: null, workspaceIdAbsentReason: null, workspaceName: null, workspaceNameAbsentReason: null,
        agentId: null, agentName: null, fixed: true,
      },
    },
    ...over,
  };
}

function openItem(over: Partial<ProjectOpenItemRow> = {}): ProjectOpenItemRow {
  return {
    itemId: 'i1', kind: 'TASK_FAILED', title: 'Task failed: build the page', detailLine: null,
    assignee: 'OWNER', assigneeReason: 'ESCALATED', waitingSince: ago(90), escalateAt: null, escalatedAt: ago(30),
    taskId: 't1', sessionId: 's2', promotionId: null, fuseEpisodeId: null,
    delivery: { state: 'DELIVERED', sessionId: 's1', at: ago(89) },
    actions: ['OPEN_TASK_SESSION', 'CANCEL_TASK'],
    question: null, facts: null,
    ...over,
  } as ProjectOpenItemRow;
}

const blocker = (over: Partial<ProjectBlocker> = {}): ProjectBlocker => ({
  id: 'b1', kind: 'POLICY_MANUAL_HOLD', owner: 'USER', severity: 'CRITICAL', requiredAction: 'Say whether it passes.',
  subjectType: 'TASK', subjectId: 't1', subjectTitle: 'build the page', criterionOrdinal: 5, criterionRevision: 2,
  detail: { reason: 'ACCEPTANCE_STANDARD_MOVED' }, firstSeenAt: ago(240), resolvedAt: null, resolvedBy: null, resolutionNote: null,
  ...over,
});

describe('the project page in Chinese', () => {
  it('draws the coordinator card, and still knows it needs you', async () => {
    await mountZh(<ProjectCoordinatorCard status={coordinator()} openTaskCount={3} />, '协调者');
    expect(text()).toContain('待你处理');
    expect(text()).toContain('12 分钟前活动 · 此项目的第 3 任协调者');
    expect(text()).toContain('3 个未完成的任务由这个会话协调。');
    expect(text()).toContain('查看 2 个请求');
    expect(text()).toContain('已送达');
    expect(text()).toContain('6 / 30');
    expect(text()).not.toMatch(/Needs you|Coordinator|Wake-ups|last active/);
  });

  it('says why a coordinator cannot be opened, with the workspace in bold', async () => {
    const status = coordinator({ state: 'UNAVAILABLE' });
    status.openability.refusalDetail = 'WORKSPACE_DISABLED';
    await mountZh(<ProjectCoordinatorCard status={status} />, '无法打开');
    expect(text()).toContain('它在 orbit-main 中运行，但该工作区已停用');
    expect(container.querySelector('p b')?.textContent).toBe('orbit-main');
    expect(text()).toContain('启用 orbit-main');
  });

  it('draws the blockers, and leaves the server’s own next step as written', async () => {
    await mountZh(
      <ProjectBlockersCard
        projectId={PROJECT_ID}
        now={NOW}
        blockers={{
          open: [blocker()],
          resolved: [blocker({ id: 'b2', resolvedAt: ago(10), resolvedBy: 'COORDINATOR' })],
          resolvedCount: 1,
        }}
      />,
      '标准已变更',
    );
    expect(text()).toContain('标准 5 现为修订版 2');
    expect(text()).toContain('已持续 4 小时');
    expect(text()).toContain('Say whether it passes.');
    expect(text()).toContain('已解除 1 项 · 最近：由协调者解除');
  });

  it('draws the panorama and its meter', async () => {
    await mountZh(
      <ProjectPanoramaCard
        projectStatus="OPEN"
        panorama={{
          buckets: { running: 1, ready: 4, blocked: 30, awaitingVerification: 0, done: 5, failed: 0, cancelled: 0 },
          shape: { taskCount: 40, edgeCount: 41, ratio: 1, maxDepth: 12, form: 'chain' },
        }}
      />,
      '工作概览',
    );
    expect(text()).toContain('40 个任务');
    expect(text()).toContain('4 就绪');
    expect(container.querySelector('[role="img"]')?.getAttribute('aria-label')).toContain('任务状态：1 运行中、4 就绪');
  });

  it('draws an owner item and what each press costs', async () => {
    await mountZh(<ItemAsCard projectId={PROJECT_ID} row={openItem()} now={NOW} />, '任务失败');
    expect(text()).toContain('打开任务会话');
    expect(text()).toContain('打开任务会话以修复分支。');
    expect(text()).toContain('取消任务');
    expect(text()).toContain('聊聊这个');
    expect(text()).toContain('负责人：你 · 已等待 1 小时 30 分钟');
    expect(text()).not.toMatch(/Open task session|Cancel task|Chat about this|FROM ORBIT/);
  });

  it('lists the open items', async () => {
    const qc = new QueryClient({ defaultOptions: { queries: { staleTime: Infinity, retry: false } } });
    qc.setQueryData(projectOpenItemsQuery(PROJECT_ID).queryKey, { needsYou: [openItem()], withCoordinator: [] });
    await mountZh(<ProjectOpenItems projectId={PROJECT_ID} now={NOW} />, '待处理事项', qc);
    expect(text()).toContain('1 项待你处理 · 最早的在前');
    expect(text()).toContain('30 分钟前上报');
  });

  it('draws the projects toolbar', async () => {
    await mountZh(
      <ProjectsToolbar search="" onSearchChange={() => undefined} filter="OPEN" onFilterChange={() => undefined}
        openView="ALL" onOpenViewChange={() => undefined} runningCount={2} readyCount={1} onNewProject={() => undefined}
        tab="BRIEF" onTabChange={() => undefined} openCount={3} />,
      '搜索项目',
    );
    expect(text()).toContain('简报');
    expect(text()).toContain('全部项目 3');
    expect(text()).not.toMatch(/History|Running|Ready|Brief|All projects/);
  });

  it('draws the Projects Brief in Chinese', async () => {
    await mountZh(
      <BriefBody
        input={{
          projects: [
            {
              id: PROJECT_ID,
              title: 'Website Revamp',
              mainBranch: 'main',
              lastActivityAt: ago(10),
              hasCoordinator: true,
              items: [
                { kind: 'BLOCKER', id: 'b1', waitingSince: ago(120), text: 'Approve firewall rule', severity: 'CRITICAL' },
              ],
            },
          ],
          now: new Date(NOW).toISOString(),
          checkedAt: new Date(NOW - 40_000).toISOString(),
          refreshFailed: false,
          checkedClock: '12:00',
        }}
        phone={false}
        onRetry={() => undefined}
        restPath={(half) => `/projects?tab=all&rest=${half}`}
        onOpenCoordinator={() => undefined}
      />,
      '已在推进的工作',
    );
    expect(text()).toContain('1 个项目中有 1 项需要你处理。');
    expect(text()).toContain('阻塞');
    expect(text()).toContain('打开阻塞 ›');
    expect(text()).toContain('回复协调者');
    expect(text()).toContain('严重');
    expect(text()).toContain('没有其他项目需要你处理。');
    expect(text()).toContain('40 秒前检查');
    expect(text()).not.toMatch(/Work already under way|Open blocker|Reply to coordinator|Critical/);
  });
});

describe('the project page’s sentences', () => {
  it('tells a landing whose runner went silent from one that is running, in either language', () => {
    const view = {
      inFlight: { kind: 'LAND_TASK', state: 'RUNNING', phase: 'CHECK', taskTitle: 'build', startedAt: ago(20), heartbeatAt: ago(15) },
      integratingCount: 1, queuedCount: 0, upstreamRef: 'main',
    } as unknown as ProjectIntegrationView;
    const line = landingLine(view, NOW, {}, zh)!;
    expect(line).toMatchObject({ word: '合入', state: '没有上报', updated: '已 15 分钟没有上报' });
    expect(landingHead(line, zh).detail).toBe('已 15 分钟没有上报');
    expect(landingHead(landingLine(view, NOW)!).detail).toBe('No report for 15m');
  });

  it('localizes the helpers and keeps English the default', () => {
    expect(elapsedLabel(ago(0.5), NOW)).toBe('<1m');
    expect(elapsedLabel(ago(0.5), NOW, zh)).toBe('<1 分钟');
    expect(zh(COORDINATOR_LEAD_COPY.INTEGRATION_CONFLICT)).toBe('正在解决合并冲突');
    expect(sourceRefusalWhy('BIND_CODEBASE', zh)).toBe('此项目尚未绑定仓库，因此没有可以开始的起点。');
    expect(sourceRefusalWhy('SOMETHING_NEW')).toBe('The runner refused this run’s baseline before it started.');
    expect(blockerHeadline(blocker({ kind: 'BUDGET_EXHAUSTED', detail: {} }), zh)).toMatchObject({ tag: '待你处理', title: '预算已用尽' });
    expect(blockerHeadline(blocker({ kind: 'BRAND_NEW_KIND', detail: {} }), zh).title).toBe('Brand new kind');
  });

  it('says where a coordinator can move', () => {
    expect(changeMoveParagraphs({ to: 'prod', from: 'orbit', files: null }, zh)[0]).toBe('移动会话：这个会话会移到 prod 并在那里继续。');
    expect(changeNewParagraphs({ to: 'prod', from: null, outgoing: 'none', reason: null }, zh)[0]).toBe('prod 中会打开一个新的空会话。');
    expect(changeRowsFromWorkspaces([{ id: 'w', name: 'HPC', runnerId: null }], null, null, (slug) => slug, null, zh)[0].detail)
      .toBe('此工作区没有运行器。');
  });

  it('keeps what the coordinator is told in English', () => {
    expect(itemStandingLine(openItem(), NOW)).toBe('waiting on the owner for 1h 30m');
  });
});
