// @vitest-environment jsdom
import { act, type ReactElement } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { MemoryRouter } from 'react-router-dom';
import { createTranslator, SCHEDULE_COPY, t as en, type MessageKey, type WatchView } from '@orbit/shared';
import { messages } from '@orbit/shared/i18n/zh-Hans';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import CONDITION_ENGLISH from '../lib/condition-copy.en.fixture.json';
import { CONDITION_COPY, startWhenLinesWords } from '../lib/conditions';
import { LocaleProvider, UI_LANGUAGE_STORAGE_KEY } from '../lib/locale';
import { STRIP_LABEL, describeCondition, describeReason, sessionTargetWord } from '../lib/watches';
import {
  CREATE_CARD,
  DRAFT_CARD,
  LAND_CARD,
  LIST_ROWS,
  SCHEDULE_NOW,
  WEEKLY_RECORD,
  WS,
  listAnswer,
  scheduleDetail,
} from '../test/scheduleFixtures';

/** The Scheduled page, its cards and the watch surfaces in the interface's language. */

vi.mock('../api', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../api')>()),
  api: vi.fn(),
  getSession: vi.fn(),
}));
vi.mock('../lib/schedules', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../lib/schedules')>()),
  viewerTimezone: () => 'Asia/Shanghai',
}));
const { api, getSession } = await import('../api');
const { ScheduledPage } = await import('../pages/ScheduledPage');
const { ScheduleCreateCardView, ScheduleEnvelopeCardView, ScheduleRecordLine } = await import('./ScheduleCards');
const { TaskScheduleFields } = await import('./TaskScheduleEditor');
const { WatchEditorModal } = await import('./WatchEditor');
const { SessionWatchStrip, TaskFollowedBy } = await import('./WatchRelations');
const { WatchWakeCard } = await import('./WatchWakeCard');

const zh = createTranslator('zh-Hans', messages).t;
let watches: WatchView[] = [];
let container: HTMLDivElement;
let root: Root;

globalThis.ResizeObserver ??= class { observe() {} unobserve() {} disconnect() {} } as unknown as typeof ResizeObserver;

beforeEach(() => {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(new Date(SCHEDULE_NOW));
  localStorage.clear();
  localStorage.setItem(UI_LANGUAGE_STORAGE_KEY, 'zh-Hans');
  watches = [];
  vi.mocked(getSession).mockImplementation((async (id: string) => ({ id, title: `会话 ${id}` })) as never);
  vi.mocked(api).mockImplementation((async (path: string) => {
    if (path.startsWith('/schedules?') || path === '/schedules') return listAnswer(LIST_ROWS);
    if (path === '/schedules/drafts') return { drafts: [DRAFT_CARD] };
    const detail = /^\/schedules\/([^/?]+)$/.exec(path);
    if (detail) return scheduleDetail(decodeURIComponent(detail[1]!));
    if (path === '/workspaces') return [WS.apiserver, WS.web, WS.baseline];
    if (path.startsWith('/watches')) return watches;
    throw new Error(`unserved ${path}`);
  }) as never);
  container = document.createElement('div');
  document.body.appendChild(container);
  root = createRoot(container);
});

afterEach(() => {
  act(() => root.unmount());
  container.remove();
  localStorage.clear();
  vi.useRealTimers();
});

/** Mounts it in Chinese, and waits for the catalog's own chunk to have drawn `words`. */
async function mountZh(element: ReactElement, words: string, url = '/') {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  await act(async () => {
    root.render(
      <QueryClientProvider client={client}>
        <MemoryRouter initialEntries={[url]}><LocaleProvider>{element}</LocaleProvider></MemoryRouter>
      </QueryClientProvider>,
    );
  });
  await vi.waitFor(async () => {
    await act(async () => { await new Promise((resolve) => setTimeout(resolve, 5)); });
    expect(document.body.textContent).toContain(words);
  });
}

const target = (kind: 'TASK' | 'SESSION', id: string) => ({
  targetKind: kind, targetResourceId: id, state: 'OBSERVED', targetEpoch: 0, lastEvaluatedAt: SCHEDULE_NOW,
});
const watch = (id: string, over: object = {}) => ({
  id, observerType: 'USER', observerSessionId: null, predicateVersion: 1,
  predicate: { kind: 'ALL', over: 'ALL_TARGETS', leaf: 'TASK_TERMINAL' },
  mode: 'ONE_SHOT', action: 'NOTIFY_USER', state: 'ACTIVE', generation: 0, expiresAt: '2025-11-15T01:00:00.000Z',
  nextEvaluateAt: null, lastEvaluatedAt: SCHEDULE_NOW, idempotencyKey: null, createdAt: SCHEDULE_NOW, updatedAt: SCHEDULE_NOW,
  targets: [target('TASK', 'T1')], matches: [], expiryDeliveries: [], ...over,
}) as unknown as WatchView;

describe('the Scheduled page in Chinese', () => {
  it('draws its groups, its rows and a schedule’s inspector', async () => {
    await mountZh(<ScheduledPage />, zh(SCHEDULE_COPY.page.allWorkspaces), '/scheduled?past=1');
    const page = container.textContent!;
    for (const words of [
      '今天11月14日 周五', '明天11月15日 周六', '周一11月17日', '结束时没有汇报', '连续失败 3 次',
      '每周五 17:00 · Orbit baseline · 创建 PR', '每天 12:00 · web · 仅检查 · 已运行 21 分钟', '智能体“auditor”已停用',
    ]) expect(page).toContain(words);

    const press = async (el: Element) => {
      await act(async () => { (el as HTMLElement).click(); });
      await act(async () => { await new Promise((resolve) => setTimeout(resolve, 10)); });
    };
    await press([...container.querySelectorAll('.sched-row')].find((r) => r.textContent!.includes('Codex stable check') && r.textContent!.includes('09:00'))!);
    await press([...container.querySelectorAll('[data-schedule-inspector="not-started"] button')].find((b) => b.textContent!.includes('›'))!);
    const inspector = container.querySelector('[data-schedule-inspector]')!.textContent!;
    for (const words of ['下次运行', '立即运行', '你的要求', '给下次运行的备注', '14 次运行 · 41 分钟', '已允许：最多每周 7 次', '历史记录', '经你允许']) {
      expect(inspector).toContain(words);
    }
    // What the person and the agent wrote stays as they wrote it.
    expect(inspector).toContain('Release notes moved to github.com/openai/codex/releases.');
  });

  it('draws the create and envelope cards, a change’s line and a task’s start', async () => {
    await mountZh(
      <>
        <ScheduleCreateCardView card={CREATE_CARD} />
        <ScheduleEnvelopeCardView card={LAND_CARD} />
        <ScheduleRecordLine record={WEEKLY_RECORD} />
        <TaskScheduleFields
          draft="2025-11-15T09:00" current="" scheduled savePending={false} cancelPending={false}
          onDraft={() => {}} onSave={() => {}} onCancel={() => {}}
        />
      </>,
      zh(SCHEDULE_COPY.actions.allow),
    );
    for (const words of [
      '创建定时任务？', '每天 10:00 · Asia/Shanghai · 首次运行：明天', 'apiserver · Codex 智能体', '只读取和汇报，不做任何修改',
      '最多每周 7 次', '仅在有新的 versions 或失败时通知你。', '允许 Codex stable check 合入 main？', '从下次运行起生效。',
      '已更改 Codex stable check', '每天 → 每周一 10:00', '开始时间', '取消定时',
    ]) expect(container.textContent).toContain(words);
  });
});

describe('the watch surfaces in Chinese', () => {
  it('draws who follows a task, what a session waits on, the Follow dialog and a wake', async () => {
    watches = [
      watch('w1'),
      watch('w2', {
        observerType: 'SESSION', observerSessionId: 'S1', action: 'RESUME_SESSION',
        predicate: { kind: 'ALL', over: 'ALL_TARGETS', leaf: 'SESSION_TURN_SETTLED' },
        targets: [target('SESSION', 'S2'), target('SESSION', 'S3')],
      }),
    ];
    await mountZh(
      <>
        <TaskFollowedBy taskId="T1" />
        <SessionWatchStrip sessionId="S1" />
        <WatchEditorModal targets={[{ kind: 'TASK', id: 'T1' }]} onClose={() => {}} />
        <WatchWakeCard
          text="raw"
          undelivered={false}
          wake={{
            kind: 'MATCHED', watchId: 'w1', generation: 2, reason: 'ALL TASK_TERMINAL 5/7',
            changedTargets: [{ kind: 'TASK', id: 'T1', status: 'FAILED' }, { kind: 'TASK', id: 'T2', status: 'DONE' }],
          } as never}
        />
      </>,
      '当该任务结束时',
    );
    const page = document.body.textContent!;
    for (const words of [
      '关注者', '然后通知你', '刚刚检查过', '20 小时后到期', // the task's followers
      '等到任务…', '继续一个会话', '监控期限', '30 天', // the dialog
      '监控已触发', '7 个中有 5 个已结束', '现为失败', '现为已完成', // the wake
    ]) expect(page).toContain(words);
    const strip = container.querySelector('.watch-strip')!;
    expect(strip.textContent).toContain(zh(STRIP_LABEL));
    await act(async () => { (strip.querySelector('.wt-expand') as HTMLElement).click(); });
    expect(strip.textContent).toContain('2 个会话');
    expect(strip.textContent).not.toMatch(/Resumes|session|Watching/);
  });

  it('words a watch through its helpers', () => {
    const one = watch('w1', { action: 'RESUME_SESSION' });
    expect(describeCondition(one.predicate, one.targets, zh)).toBe('当该任务结束时');
    expect(describeReason('ANY_OF(ALL TASK_TERMINAL 5/7, ANY TASK_FAILED 1/7)', zh)).toBe('7 个中有 5 个已结束 · 7 个中有 1 个失败');
    expect(sessionTargetWord('QUEUED', zh)).not.toBe('Queued');
    expect(sessionTargetWord('SOMETHING_NEW', zh)).toBe('SOMETHING_NEW');
  });
});

describe('conditions in Chinese', () => {
  it('words the server’s create-card lines again, and leaves an unknown one as it came', () => {
    const lines = {
      startsWhen: '3 or more OSDs are in', checked: 'Once. Checked every 5 min on HPC, no model.', command: 'ceph osd stat',
      today: '2 OSDs. Not yet.', ifNever: 'Asks you after 30 days of waiting', awake: null,
    };
    expect(startWhenLinesWords(lines)).toEqual(lines);
    expect(startWhenLinesWords(lines, zh)).toEqual({
      ...lines, checked: '仅一次。每 5 分钟在 HPC 上检查，不使用模型。', today: '2 OSDs。尚未满足。', ifNever: '等待 30 天后询问你',
    });
    const hourly = 'Once. Checked every 2 hours, no model.';
    expect(startWhenLinesWords({ ...lines, checked: hourly }).checked).toBe(hourly);
    expect(startWhenLinesWords({ ...lines, checked: hourly }, zh).checked).toBe('仅一次。每 2 小时检查，不使用模型。');
    expect(startWhenLinesWords({ ...lines, checked: 'Checked now and then.' }, zh).checked).toBe('Checked now and then.');
  });

  // condition-copy.en.fixture.json is the English CONDITION_COPY held before each line became a catalog key.
  it('CONDITION_COPY reads the English it replaced, byte for byte', () => {
    for (const [at, text] of Object.entries(CONDITION_ENGLISH)) {
      const key = at.split('.').reduce<unknown>((table, part) => (table as Record<string, unknown>)[part], CONDITION_COPY) as MessageKey;
      const args = Object.fromEntries([...text.matchAll(/\{(\w+)\}/g)].map(([hole, name]) => [name, hole]));
      expect((en as (key: MessageKey, args: object) => string)(key, args), at).toBe(text);
    }
  });
});
