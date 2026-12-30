// @vitest-environment jsdom
import { act, type ReactElement } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { MemoryRouter } from 'react-router-dom';
import {
  createTranslator,
  mainCheckoutResultLine,
  type LandingPullRequestView,
  type MainCheckoutActionResult,
  type MainCheckoutChangedNotice,
  type MainCheckoutResultNotice,
  type MergeRecovery,
  type SessionLandingView,
  type TaskIntegrationView,
} from '@orbit/shared';
import { messages } from '@orbit/shared/i18n/zh-Hans';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { landingSentence, sentenceText } from '../lib/landingSentence';
import { landingAttemptCard } from '../lib/landingSession';
import { landingPolicyDiff } from '../lib/landingPolicyDiff';
import { triggerMessage } from '../lib/landingTrigger';
import { LocaleProvider, UI_LANGUAGE_STORAGE_KEY } from '../lib/locale';
import { MainCheckoutCtx, type MainCheckoutHost } from '../lib/mainCheckout';
import type { LandingFixTurn } from '../lib/landingFix';
import type { OwnerRequest } from '../lib/ownerRequests';
import { WIKOVA_NOW, WIKOVA_SHELL_STEPS, wikovaAgentStep, wikovaCandidate } from '../test/landingCandidateFixtures';
import { CandidateReceiptCard } from './CandidateReceiptCard';
import { LandTaskStatus } from './LandTaskStatus';
import { LandingFixCard } from './LandingFixCard';
import { LandingPolicyChangeCard } from './LandingPolicyChangeCard';
import { LandingPullRequest, pullRequestCard } from './LandingPullRequest';
import { MainCheckoutCard, MainCheckoutResultRow } from './MainCheckout';
import { MergeRecoveryPanel } from './MergeRecoveryPanel';

/** The Git surfaces (the main checkout, a stuck merge, a landing and its pull request) in the interface's language. */

vi.mock('../api', async (original) => ({
  ...(await original<typeof import('../api')>()),
  api: vi.fn(async () => ({})),
}));

const zhTranslator = createTranslator('zh-Hans', messages);
const zh = zhTranslator.t;
let container: HTMLDivElement;
let root: Root;

beforeEach(() => {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  vi.stubGlobal('ResizeObserver', class { observe() {} unobserve() {} disconnect() {} });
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
async function mountZh(element: ReactElement, words: string) {
  await act(async () => {
    root.render(
      <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
        <MemoryRouter><LocaleProvider>{element}</LocaleProvider></MemoryRouter>
      </QueryClientProvider>,
    );
  });
  await vi.waitFor(async () => {
    await act(async () => { await new Promise((resolve) => setTimeout(resolve, 5)); });
    expect(document.body.textContent).toContain(words);
  });
}

/** The words of the page that are still Latin letters, less the ones that are data. */
function latinWords(data: readonly string[]): string[] {
  const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
  const texts: string[] = [];
  while (walker.nextNode()) texts.push(walker.currentNode.textContent ?? '');
  for (const el of document.body.querySelectorAll('[aria-label], [title], [placeholder]')) {
    // An icon's own name (`check-circle`) is not a word of the page.
    if (/^[a-z-]+$/u.test(el.getAttribute('aria-label') ?? '') && el.classList.contains('anticon')) continue;
    for (const name of ['aria-label', 'title', 'placeholder']) texts.push(el.getAttribute(name) ?? '');
  }
  let text = texts.join('\n');
  for (const word of [...data].sort((a, b) => b.length - a.length)) text = text.split(word).join(' ');
  return [...new Set(text.match(/[A-Za-z][A-Za-z’']+/gu) ?? [])];
}

/** Every string in a server record: what a card repeats as it is. */
function strings(value: unknown): string[] {
  if (typeof value === 'string') return value ? [value] : [];
  return value && typeof value === 'object' ? Object.values(value).flatMap(strings) : [];
}

describe('the Git surfaces in Chinese', () => {
  it('draws the main checkout’s card and its result', async () => {
    const host = {
      workspaceId: 'ws-1', sessionId: 'sess-1', sessionTitle: 'T', sessionBranch: 'orbit/fix', actionsSupported: true,
      health: null, targets: [], inFlight: null, openReview: vi.fn(), move: vi.fn(), rescue: vi.fn(), push: vi.fn(),
      cancel: vi.fn(), askAgent: vi.fn(),
    } as unknown as MainCheckoutHost;
    const notice: MainCheckoutChangedNotice = {
      noticeKind: 'main-checkout-changed', notice: '2 files changed in the main checkout during this turn', root: '/srv/app', branch: 'main',
      files: [
        { path: 'src/a.ts', status: 'M', additions: 12, deletions: 3 },
        { path: 'src/b.ts', status: 'A', additions: 4, deletions: 0 },
      ],
      fileCount: 2, truncated: false, fingerprint: 'f',
    };
    await mountZh(
      <MainCheckoutCtx.Provider value={host}><MainCheckoutCard notice={notice} seq={4} onReply={() => {}} /></MainCheckoutCtx.Provider>,
      '移到此工作树',
    );
    expect(latinWords(['/srv/app', 'src/a.ts', 'src/b.ts', 'main', 'Orbit', 'orbit/fix'])).toEqual([]);
    const result: MainCheckoutActionResult = {
      requestId: 'r1', kind: 'move', status: 'done', root: '/srv/app', finishedAt: '2026-11-12T00:00:00Z', fileCount: 2, remaining: 0,
      rescueBranch: 'orbit/rescue-5f2c1a9', targetSessionId: 'sess-1',
    };
    const notified: MainCheckoutResultNotice = {
      noticeKind: 'main-checkout-action-result', notice: mainCheckoutResultLine(result, { sessionId: 'sess-1', isolated: true }).text, result,
    };
    await mountZh(
      <MainCheckoutCtx.Provider value={host}><MainCheckoutResultRow notice={notified} /></MainCheckoutCtx.Provider>,
      'orbit/rescue-5f2c1a9',
    );
    await vi.waitFor(async () => {
      await act(async () => { await new Promise((resolve) => setTimeout(resolve, 5)); });
      expect(latinWords(['orbit/rescue-5f2c1a9'])).toEqual([]);
    });
  });

  it('draws a stuck merge', async () => {
    const recovery: MergeRecovery = {
      code: 'READY', targetBranch: 'develop', previewId: 'p', sourceSha: 'a'.repeat(40), localSha: 'b'.repeat(40),
      remoteSha: 'c'.repeat(40), candidateSha: 'd'.repeat(40), candidateTreeSha: 'e'.repeat(40), patch: 'diff', addsMergeCommit: true,
      localCommits: [{ sha: 'b'.repeat(40), subject: 'S1', author: 'A1', date: '2026-09-30' }],
      remoteCommits: [], check: { status: 'unconfigured' }, repairWorktree: '/w', repairBranch: 'orbit/r',
    };
    await mountZh(
      <MergeRecoveryPanel recovery={recovery} branch="orbit/fix" busy={false} supported checking={false}
        onAction={vi.fn()} onRepair={vi.fn()} onOpenRepair={vi.fn()} />,
      '合并',
    );
    expect(latinWords(['Git', 'PR', 'orbit/r', 'develop', 'origin', 'orbit/fix', 'S1', 'A1', 'diff', 'b'.repeat(8)])).toEqual([]);
  });

  it('draws a landing and its popup, its stops and a decline', async () => {
    const waiting = wikovaCandidate({}, [...WIKOVA_SHELL_STEPS, wikovaAgentStep('NEEDS_OWNER', 'V1')]);
    await mountZh(<CandidateReceiptCard candidate={waiting} projectId="P" variant="window" now={WIKOVA_NOW} />, zh('projects.landingCardShellBadge'));
    expect(latinWords([...strings(waiting), 'NEEDS_OWNER', 'SHELL', 'Shell', '26 additions, iOS only'])).toEqual([]);
    expect(container.textContent).toContain(zh('projects.landingReviewCoordinatorSorting'));
    // The reason a decline recorded is English for the coordinator; the card says its choice in Chinese.
    for (const state of ['VERIFYING', 'LANDED', 'FAILED', 'DECLINED', 'SUPERSEDED'] as const) {
      const c = wikovaCandidate({
        state, reviewHolder: null, needsOwnerReason: null, gateVerdict: state === 'LANDED' ? 'PASS' : null, gateSummary: null,
        ...(state === 'DECLINED' ? { declineReasonKind: 'NEEDS_CHANGES', declineReason: 'Needs changes: N1', settledAt: new Date(WIKOVA_NOW).toISOString() } : {}),
        catchUpAttempt: 1,
      } as never, [...WIKOVA_SHELL_STEPS]);
      for (const compact of [true, false]) {
        await mountZh(<CandidateReceiptCard key={`${state}${compact}`} candidate={c} projectId="P" variant="window" compact={compact} now={WIKOVA_NOW} />, zh('projects.landingCardLandingDetails').slice(0, 2));
        if (state === 'DECLINED' && !compact) expect(container.textContent).toContain('“需要修改：N1”');
        expect(latinWords([...strings(c), 'main', 'SHELL', 'Shell']), `${state} compact=${compact}`).toEqual([]);
      }
    }
  });

  it('draws a task’s landing, its pull request, a failed landing and a policy change', async () => {
    const at = '2026-10-08T05:50:00Z';
    const pullRequest = {
      number: 12, url: 'https://github.com/o/r/pull/12', state: 'OPEN', condition: 'REVIEW_REQUIRED',
      checks: { required: 2, passed: 2, failed: [] }, workspaceId: undefined,
    } as unknown as LandingPullRequestView;
    const integration = {
      state: 'ON_INTEGRATION_LINE', since: at, handler: null, openItemId: null, jobId: 'j', checksRunningForMs: null,
      landTask: {
        jobId: 'j', state: 'RUNNING', phase: 'FETCH', generation: '2', queuedAt: at, startedAt: at, heartbeatAt: at, finishedAt: null,
        targetRef: 'refs/heads/project/p', waitMs: 143_600, blockingReason: null, liveness: 'SILENT', runnerName: 'r1', pullRequest,
      },
    } as unknown as TaskIntegrationView;
    await mountZh(<LandTaskStatus integration={integration} taskStatus="DONE" now={Date.parse('2026-10-08T06:00:00Z')} />, zh('projects.landingTaskTarget'));
    expect(latinWords(['project/p', 'r1', 'main', 'GitHub'])).toEqual([]);
    await mountZh(<LandingPullRequest pullRequest={pullRequest} />, zh('projects.landingPrWaiting'));
    expect(pullRequestCard({ ...pullRequest, state: 'CLOSED' } as LandingPullRequestView, 'main', undefined, zh).detail).toBe('拉取请求 #12 未合并就已关闭。');

    const turn: LandingFixTurn = {
      taskTitle: 'T', target: 'project/p', state: 'CONFLICT', failure: 'Conflict while rebasing onto project/p at 41ac9e0', verb: 'rebasing onto',
      targetSha: '41ac9e0', lines: ['src/a.ts'], steps: [], landingSessionId: null,
    };
    await mountZh(<LandingFixCard turn={turn} undelivered />, zh('projects.landingFixUndelivered'));
    expect(latinWords(['project/p', '41ac9e0', 'src/a.ts', 'ORBIT', 'Orbit'])).toEqual([]);
    expect(container.textContent).toContain('变基到项目分支时发生冲突');

    const request = {
      id: 'r', kind: 'LANDING_POLICY_CHANGE', state: 'PENDING', title: 'T1', why: 'W1', createdAt: at,
      payload: {
        projectId: 'p1', basePolicyRevision: 1, reason: 'W1', proposedAuthority: 'AUTOMATIC',
        previousPolicyText: '(1) aa; (2) bb.', proposedPolicyText: '(1) aa; (2) cc.',
      },
    } as unknown as OwnerRequest;
    await mountZh(<LandingPolicyChangeCard request={request} onChat={() => {}} />, zh('projects.landingChangePrimary'));
    expect(latinWords(['T1', 'W1', 'bb', 'cc', 'main', 'Enter'])).toEqual([]);
    expect(container.textContent).toContain('第 (2) 条中有 1 处替换');
  });

  it('says a landing’s sentence, what queued it and a policy’s change', () => {
    expect(sentenceText(landingSentence({ kind: 'LANDED', task: 'T', line: 'project/p', sha: 'a1b2c3d', tries: 2 }, zhTranslator)))
      .toBe('已合入 T 到 project/p · a1b2c3d，第二次尝试成功。');
    const merged = landingSentence(
      { kind: 'MERGED', task: '', merge: { tasks: 2, sha: 'a1b2c3d', automatic: true, main: 'main' } }, zhTranslator,
    );
    expect(sentenceText(merged)).toBe('已将 2 个任务合并到 main · a1b2c3d · 自动。');
    expect(merged.filter((part) => part.strong).map((part) => part.text)).toEqual(['2 个任务']);
    const queued = triggerMessage(
      { cause: 'CONFIRMED', by: 'AUTOMATIC', at: '', sourceRef: 'refs/heads/project/p', sourceSha: 'a1b2c3d4', sessionId: null, reason: null },
      { task: '', tasks: 2, main: 'main', attempt: { attempt: 2, limit: 3 } }, zhTranslator,
    );
    expect([queued.from, sentenceText(queued.parts)])
      .toEqual(['来自 Orbit', '将 2 个任务合并到 main · project/p · a1b2c3d · 第 2 次尝试，共 3 次']);
    expect(landingPolicyDiff('(1) aa; (2) bb; (3) cc.', '(1) ab; (2) bb; (3) dd.', zh))
      .toMatchObject({ summary: '第 (1)、(3) 条中有 2 处更改' });
  });

  it('says a landing’s attempt and the pull request words', () => {
    const at = (minutesAgo: number) => new Date(Date.parse('2026-10-08T06:00:00Z') - minutesAgo * 60_000).toISOString();
    const landing = {
      settledAt: null, subject: 'TASK', checks: [], timeline: { sections: [], facts: [], truncated: false },
      currentAttempt: {
        jobId: 'j', kind: 'LAND_TASK', state: 'RUNNING', claim: 1, round: 1, phase: 'CHECK', startedAt: at(12), heartbeatAt: at(5),
        liveness: 'SILENT', runnerName: 'r1', check: { name: 'LANDING_CHECK', startedAt: at(12), budgetSeconds: 3600 }, timedOut: false,
      },
    } as unknown as SessionLandingView;
    const card = landingAttemptCard(landing, Date.parse('2026-10-08T06:00:00Z'), {}, { typicalMs: 18 * 60_000 }, zh)!;
    expect(card.live).toBe('运行器 r1 已 5 分钟无响应');
    expect(card.budget).toContain('合入检查');
    expect(card.budget).toContain('通常约 18 分钟');
    expect(`${card.word}${card.state}${card.right}${card.detail}`.replaceAll('r1', '')).not.toMatch(/[A-Za-z]/u);
  });
});
