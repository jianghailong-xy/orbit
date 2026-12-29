// @vitest-environment jsdom
import { act, type ReactElement } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { MemoryRouter } from 'react-router-dom';
import { createTranslator, type ProjectPromotionView } from '@orbit/shared';
import { messages } from '@orbit/shared/i18n/zh-Hans';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { RecordedStandardSetConfirmation } from '../lib/acceptanceConfirmation';
import type { ProjectCrossingRow } from '../lib/attribution';
import { crossingBatches } from '../lib/crossingBatches';
import { LocaleProvider, UI_LANGUAGE_STORAGE_KEY } from '../lib/locale';
import { resetSnoozesForTest, type OwnerRequest } from '../lib/ownerRequests';
import { projectDoneTally } from '../lib/projectDone';
import {
  runSettingsLine,
  startAskedLine,
  startComesToYou,
  startDoneWhenHead,
  startHowItRunsNote,
  startPlanHead,
} from '../lib/projectStart';
import { api } from '../api';
import { ConfirmCriterionDialog } from './ConfirmCriterionDialog';
import { AcceptanceConfirmationReceipt } from './AcceptanceConfirmationCard';
import { ReviewRequestedCard } from './ConfirmationReviewTurnCards';
import { SessionCriteriaChangeCard } from './CriteriaChangeCard';
import { CriteriaDecisionReceipt } from './CriteriaDecisionCard';
import { useCrossingDecisionCards } from './CrossingDecisionCard';
import { MoveCriterionDialog } from './MoveCriterionDialog';
import { OwnerRequestCard } from './OwnerRequestCard';
import { OwnerConfirmationCard } from './OwnerConfirmationCard';
import { AcceptanceCriteriaCard } from './ProjectAcceptanceCard';
import { CrossingRow } from './ProjectCrossingsCard';
import { ProjectDoneDeclineRow } from './ProjectDoneDeclineRow';
import { ProjectPromotionCard } from './ProjectPromotionCard';
import { ProjectReopenRow } from './ProjectReopenCard';
import { ProjectDoneCard, ProjectWhyNotDoneCard } from './ProjectSettlementCard';
import { ProjectStaleDoneRow } from './ProjectStaleDoneRow';
import { SessionStartProjectCard } from './StartProjectCard';
import { Transcript } from './Transcript';

/**
 * A project's life (its start, what counts as done, the owner's confirmations, crossings and
 * promotion) in the interface's language. What people and agents wrote is Chinese in these fixtures,
 * so any run of English words left on a card is copy that did not come from the catalog.
 */

vi.mock('../api', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../api')>()),
  api: vi.fn(),
}));

const zh = createTranslator('zh-Hans', messages).t;
const PROJECT = '34WvwUS8YMXfOfWbMqVuu';
const TASK = '34PfK2xQ9aB7cD1eF3gH5';
const SESSION = '34MOJw69NzKSq2X0exxf9';
const SEAL = `c2b4e16c4b59${'0'.repeat(52)}`;
const NOW = Date.now();
const ago = (minutes: number) => new Date(NOW - minutes * 60_000).toISOString();

let container: HTMLDivElement;
let root: Root;
let answers: Record<string, unknown> = {};

beforeEach(() => {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  globalThis.ResizeObserver ??= class { observe() {} unobserve() {} disconnect() {} } as unknown as typeof ResizeObserver;
  localStorage.setItem(UI_LANGUAGE_STORAGE_KEY, 'zh-Hans');
  answers = {};
  resetSnoozesForTest();
  vi.mocked(api).mockImplementation((async (path: string) => {
    if (path in answers) return answers[path];
    if ('*' in answers) return answers['*'];
    throw new Error(`nothing is stubbed at ${path}`);
  }) as unknown as typeof api);
  container = document.createElement('div');
  document.body.appendChild(container);
  root = createRoot(container);
});

afterEach(() => {
  act(() => root.unmount());
  container.remove();
  localStorage.clear();
});

/**
 * Mounts it in Chinese, and waits for the catalog's own chunk to have drawn `words`. On a loaded host
 * the first card's first draw alone can outlast `waitFor`'s default second, before `words` is looked for.
 */
async function mountZh(element: ReactElement, words: string) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false }, mutations: { retry: false } } });
  await act(async () => {
    root.render(
      <QueryClientProvider client={client}>
        <MemoryRouter><LocaleProvider>{element}</LocaleProvider></MemoryRouter>
      </QueryClientProvider>,
    );
  });
  await vi.waitFor(async () => {
    await act(async () => { await new Promise((resolve) => setTimeout(resolve, 5)); });
    expect(document.body.textContent).toContain(words);
  }, { timeout: 20_000, interval: 20 });
}

/** Two or more English words in a row, in what is drawn or spoken. */
function englishLeft(): string[] {
  const said: string[] = [];
  const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
  for (let node = walker.nextNode(); node; node = walker.nextNode()) said.push(node.textContent ?? '');
  for (const node of document.body.querySelectorAll('*')) {
    for (const name of ['aria-label', 'title', 'placeholder', 'alt']) said.push(node.getAttribute(name) ?? '');
  }
  return said.filter((text) => /[A-Za-z]{2,} [a-z]{2,}/u.test(text));
}

const byReason = { IN_FLIGHT: 0, ON_PROJECT_BRANCH: 0, NOTHING_TO_LAND: 1, NO_RECEIPT: 0, CODELESS: 0 };
const project = {
  id: PROJECT,
  title: '发布 v1',
  status: 'OPEN' as const,
  acceptanceCriteriaItems: [
    { id: 'c1', ordinal: 1, text: '发布已在主分支上' },
    { id: 'c2', ordinal: 2, text: '线上检查已完成' },
  ],
  derivedDone: {
    status: 'OPEN' as const,
    done: false,
    withheld: ['CRITERION_UNLANDED'],
    confirmation: 'CONFIRMED' as const,
    criteria: [
      { definitionId: 'c1', satisfied: true, landing: 'LANDED' as const, landingReason: null },
      { definitionId: 'c2', satisfied: true, landing: 'LANDED' as const, landingReason: 'NOTHING_TO_LAND' as const },
    ],
    counts: { criteria: 2, met: 2, landed: 2, onMain: 1, byReason },
  },
};

const CRITERIA = [1, 2, 3].map((n) => ({ id: `c${n}`, ordinal: n, text: `条件 ${n} 成立` }));
const material = CRITERIA.map((c) => ({ definitionId: c.id, revision: 1, contentHash: `h${c.ordinal}` }));
const documentOf = (startedAt: string | null) => ({
  title: '发布 v1', status: 'OPEN', coordinatorEnabled: true, coordinatorSessionId: SESSION,
  exceptionEscalationSeconds: 7_200, startedAt, _count: { tasks: 2 }, acceptanceCriteriaItems: CRITERIA,
});

describe('a project’s life in Chinese', () => {
  it('writes the helpers’ sentences', () => {
    expect(startDoneWhenHead(4)).toBe('Done when · 4 criteria');
    expect(startDoneWhenHead(4, zh)).toBe(zh('projects.startDoneWhenHead', { count: 4 }));
    for (const line of [
      startDoneWhenHead(4, zh),
      startPlanHead(12, 7, zh),
      startAskedLine('5 分钟前', zh),
      startHowItRunsNote(true, zh),
      runSettingsLine(
        { line: 'PROJECT_BRANCH', projectBranchName: `refs/heads/project/${PROJECT}`, maxConcurrentTasks: 3, mergeCheckCommand: 'make' },
        zh,
      ),
      ...startComesToYou({ line: 'MAIN', ownerConfirmed: [{ label: '1', title: '归档发票' }] }, zh).map((item) => item.text),
      projectDoneTally(project.derivedDone.counts, undefined, zh),
    ]) {
      expect(line).toMatch(/\p{Script=Han}/u);
      expect(line).not.toMatch(/[A-Za-z]{2,} [a-z]{2,}/u);
    }
  });

  it('draws the start card', async () => {
    answers = {
      [`/projects/${PROJECT}/acceptance/confirmation`]: {
        state: 'UNCONFIRMED', confirmed: false, currentVersion: { digest: SEAL, material }, confirmation: null,
        changesSinceConfirmed: null, changesSinceConfirmedAbsentReason: 'NEVER_CONFIRMED',
      },
      [`/projects/${PROJECT}`]: documentOf(null),
      [`/projects/${PROJECT}/dependency-graph`]: {
        marks: ['a', 'b'].map((id) => ({
          kind: 'TASK', id, taskId: id, title: `任务 ${id}`, status: 'OPEN', parentTaskId: null,
          completionCriterion: 'OWNER_CONFIRMED', autoRunWhenReady: true,
        })),
        edges: [{ sourceMarkId: 'a', targetMarkId: 'b' }],
        taskCount: 2, folded: true, truncated: false, limits: { maxTasks: 500, maxMarks: 500 },
      },
      [`/projects/${PROJECT}/open-items`]: {
        needsYou: [], withCoordinator: [],
        startRequest: {
          itemId: 'item-1', kind: 'START_REQUEST', title: 'Start this project?', detailLine: '', assignee: 'OWNER',
          assigneeReason: 'DEFAULT', waitingSince: ago(5), escalateAt: null, escalatedAt: null, taskId: null,
          sessionId: null, promotionId: null, fuseEpisodeId: null, actions: [], question: null, facts: null,
          delivery: { state: 'NOT_REQUIRED', sessionId: null, at: null },
          startRequest: {
            settings: { line: 'PROJECT_BRANCH', projectBranchName: `refs/heads/project/${PROJECT}`, maxConcurrentTasks: 3, mergeCheckCommand: 'make' },
            why: '两个任务相互依赖。', criteriaDigest: SEAL, planDigest: 'p'.repeat(64), repository: null, warnings: [],
          },
        },
      },
    };
    await mountZh(<SessionStartProjectCard projectId={PROJECT} bare onStarted={() => {}} />, zh('projects.startProjectAction'));
    expect(document.body.textContent).toContain(zh('projects.startSettingsSuggestedNote'));
    expect(document.body.textContent).toContain('条件 1 成立');
    expect(englishLeft()).toEqual([]);
  });

  it('asks whether the project is done', async () => {
    await mountZh(
      <ProjectDoneCard
        project={project}
        doneRequest={{
          criteriaDigest: SEAL,
          judgment: '目标已达成。',
          gaps: [{ criterionKey: 'c2', title: '线上检查已完成', whyNotProven: '没有提交。', coordinatorChecked: '主分支包含发布文件', evidenceRefs: ['run-42'] }],
        }}
        onRecordDone={() => {}}
        onNotYet={() => {}}
      />,
      zh('projects.doneCardHeading'),
    );
    expect(container.textContent).toContain(zh('projects.doneCardWhatOrbitCantProve'));
    expect(englishLeft()).toEqual([]);
  });

  it('says why the project is not done', async () => {
    await mountZh(
      <ProjectWhyNotDoneCard
        project={{
          ...project,
          derivedDone: {
            ...project.derivedDone,
            criteria: [
              { definitionId: 'c1', satisfied: true, landing: 'ON_INTEGRATION_LINE', landingReason: 'IN_FLIGHT' as const },
              { definitionId: 'c2', satisfied: false, landing: 'UNKNOWN', landingReason: null },
            ],
            counts: { criteria: 2, met: 1, landed: 0, onMain: 0, byReason: { ...byReason, IN_FLIGHT: 1, NOTHING_TO_LAND: 0 } },
          },
        }}
        onAskCoordinator={() => {}}
      />,
      zh('projects.doneWhyHeading'),
    );
    expect(container.textContent).toContain(zh('projects.doneWhyWaitingOnWork'));
    expect(englishLeft()).toEqual([]);
  });

  it('draws the rows a done request leaves', async () => {
    await mountZh(
      <>
        <ProjectDoneDeclineRow
          items={{ needsYou: [], withCoordinator: [], latestDoneRequestDecline: { note: '还没好。', declinedAt: ago(5) } }}
        />
        <ProjectStaleDoneRow view={{ needsYou: [], withCoordinator: [], latestDoneRequestDecline: null } as never} />
      </>,
      zh('projects.doneDeclineHeading'),
    );
    expect(container.textContent).toContain(zh('projects.doneDeclineHint'));
    expect(englishLeft()).toEqual([]);
  });

  it('draws the acceptance criteria and who confirmed them', async () => {
    const confirmation = (over: object) => ({ state: 'UNCONFIRMED', current: null, stale: false, checkRunning: null, ...over });
    const said = (confirmerKind: string, over: object = {}) => ({
      id: `v-${confirmerKind}`, revision: 1, confirmerKind, outcome: 'CONFIRMED', sessionId: null, checkTaskId: null,
      note: '已核对', attachmentIds: [], at: ago(60), ...over,
    });
    const row = (ordinal: number, over: object) => ({
      id: `r${ordinal}`, ordinal, text: `标准 ${ordinal}`, revision: 1, verificationMethod: '打开页面查看。',
      satisfiedBy: 'CONFIRMATION', satisfied: false, unmet: [{ clause: 'NOT_CONFIRMED', heldUpBy: [] }], ...over,
    });
    await mountZh(
      <AcceptanceCriteriaCard
        integrationRef={null}
        projectId={PROJECT}
        criteria={[
          row(1, { satisfiedBy: 'TASKS', satisfied: true, unmet: [], landing: 'LANDED' }),
          row(2, { satisfied: true, unmet: [], confirmation: confirmation({ state: 'CONFIRMED', current: said('COORDINATOR') }) }),
          row(3, { confirmation: confirmation({ state: 'CHECK_FAILED', current: said('AGENT_CHECK', { outcome: 'FAILED' }) }) }),
          row(4, { revision: 2, confirmation: confirmation({ state: 'STALE', stale: true, current: said('OWNER') }) }),
          row(5, { confirmation: confirmation({}) }),
        ] as never}
      />,
      zh('projects.criteriaWaitsConfirmation'),
    );
    expect(container.textContent).toContain(zh('projects.criteriaConfirmedByCoordinator'));
    expect(container.textContent).toContain(zh('projects.criteriaStale'));
    expect(englishLeft()).toEqual([]);
  });

  it('draws the two criterion dialogs', async () => {
    await mountZh(
      <ConfirmCriterionDialog
        open
        onClose={() => {}}
        subject={{ projectId: PROJECT, criterionId: 'r6', ordinal: 6, text: '备案已通过。', revision: 2 }}
      />,
      zh('projects.confirmSheetWhatChecked'),
    );
    expect(document.body.textContent).toContain(zh('projects.confirmSheetFootnote'));
    expect(englishLeft()).toEqual([]);
    await mountZh(
      <MoveCriterionDialog
        open
        onClose={() => {}}
        subject={{
          projectId: PROJECT, projectTitle: '发布 v1', criterionKey: 'k6', ordinal: 6, text: '备案已通过。',
          openTasks: [{ taskId: TASK, title: '归档发票' }], keeps: 2, keepsAllMet: true,
        }}
      />,
      zh('projects.criteriaMoveTitle'),
    );
    expect(englishLeft()).toEqual([]);
  });

  it('asks the owner to confirm a task', async () => {
    const waiting = { requestId: 'q1', sessionId: SESSION, requestedAt: ago(12), report: { text: '已完成。', reportedAt: ago(12) } };
    await mountZh(
      <OwnerConfirmationCard
        view={{
          taskId: TASK, title: '归档发票', status: 'OPEN', projectId: null, completionCriterion: 'OWNER_CONFIRMED',
          acceptanceCriteria: '每张发票都已归档。', waiting, decisions: [],
        }}
        waiting={waiting}
        onDecide={() => {}}
        onSendBack={() => {}}
      />,
      zh('projects.confirmTaskHeading'),
    );
    expect(englishLeft()).toEqual([]);
  });

  it('draws a review request', async () => {
    await mountZh(
      <ReviewRequestedCard
        card={{ taskId: TASK, runSessionId: SESSION, title: '归档发票', dueAt: new Date(NOW + 600_000).toISOString() } as never}
      />,
      zh('projects.confirmReviewRequested'),
    );
    expect(container.textContent).toContain(zh('sessions.approvalOpenTaskSession'));
    expect(englishLeft()).toEqual([]);
  });

  it('asks about criteria that changed after they were confirmed', async () => {
    answers = {
      [`/projects/${PROJECT}/acceptance/confirmation`]: {
        state: 'STALE', confirmed: false, currentVersion: { digest: SEAL, material },
        confirmation: {
          criteriaDigest: `3a9f00c1b2d4${'1'.repeat(52)}`, criteriaMaterial: material.slice(0, 2), confirmedAt: ago(600),
          confirmedById: 'owner', startedWith: null,
        },
        changesSinceConfirmed: {
          added: [{ key: 'k3', ordinal: 3, text: '条件 3 成立' }],
          stricter: [{ key: 'k2', ordinal: 2, verificationMethod: '运行检查', confirmedVerificationMethod: '人工查看' }],
          revised: [], removed: [], unchanged: [1],
        },
        changesSinceConfirmedAbsentReason: null,
      },
      [`/projects/${PROJECT}`]: documentOf(ago(900)),
    };
    await mountZh(<SessionCriteriaChangeCard projectId={PROJECT} />, zh('projects.criteriaChangeTitle'));
    expect(container.textContent).toContain(zh('projects.criteriaChangeNew'));
    expect(englishLeft()).toEqual([]);
  });

  it('leaves the receipt of a decision on the criteria', async () => {
    await mountZh(
      <CriteriaDecisionReceipt
        settled={{ intentId: 'i1', decision: 'APPROVE', decidedAt: ago(5), baseSeal: SEAL, resultingSeal: SEAL } as never}
        reply={{ channel: 'NOT_SENT', sessionId: SESSION, reason: 'SESSION_GONE' } as never}
      />,
      zh('sessions.approvalDecisionRecorded'),
    );
    expect(englishLeft()).toEqual([]);
  });

  it('asks about a crossing', async () => {
    const crossing = {
      id: 'x1', publicId: 'AAACrossing', fromProjectId: PROJECT, fromProjectPublicId: 'AAAFrom', toProjectId: 'p2',
      toProjectPublicId: 'AAATo', fromProject: { title: '协调', status: 'OPEN' }, toProject: { title: '加固', status: 'OPEN' },
      kind: 'FILE_TASK', subjectTaskId: null, crossingKey: 'k', state: 'PENDING', title: '修复竞态', reason: '读日志时发现。',
      requestedAt: ago(5), decidedAt: null, expiresAt: null,
    } as unknown as ProjectCrossingRow;
    await mountZh(
      <ul>
        <CrossingRow row={crossing} confirming="APPROVE" busy={false} error={null} onAsk={() => {}} onCancel={() => {}} onAnswer={() => {}} />
      </ul>,
      zh('common.cancel'),
    );
    expect(container.textContent).toContain('修复竞态');
    expect(englishLeft()).toEqual([]);
    for (const batch of crossingBatches([crossing], 'p2', zh)) expect(JSON.stringify(batch)).not.toContain('Unnamed');
  });

  it('asks about the merge into the main branch', async () => {
    const promotion = (over: Partial<ProjectPromotionView> = {}) => ({
      promotionId: 'm1', state: 'READY', sourceKind: 'PROJECT_BRANCH', sourceRef: 'project/bg-jobs',
      sourceSha: '58f3a4709c1f4c2c0b0a9a1f3d7e5b6c8d9e0f12', upstreamRef: 'main', commitsAhead: 7, filesChanged: 18,
      taskIds: [TASK], tasks: [{ taskId: TASK, title: '后台作业' }],
      checks: [{ name: 'MERGE_CHECK', command: 'make', expectedExitCode: 0, exitCode: 0, timedOut: false, durationMs: 372_000, outputTail: 'ok' }],
      conflicts: [], upstreamShaChecked: '9a1b2c3d4e5f60718293a4b5c6d7e8f901234567', upstream: { syncedAt: ago(12), conflicts: false },
      landsTreeSha: null, landsAs: 'MERGE_COMMIT', askedAt: ago(130), recheckedAt: null, recheck: null, decidedAt: null, merged: null,
      ...over,
    }) as ProjectPromotionView;
    const card = (view: ProjectPromotionView) => (
      <ProjectPromotionCard projectId={PROJECT} promotion={view} item={null} project={{ acceptanceCriteriaItems: [], tasksByStatus: { OPEN: 3 } }} landings={null} now={NOW} />
    );
    await mountZh(card(promotion()), zh('sessions.ownerRequestNotNow'));
    expect(container.textContent).toContain('project/bg-jobs');
    expect(englishLeft()).toEqual([]);
    const blocked = promotion({ state: 'BLOCKED', conflicts: ['a.ts', 'b.ts'] } as Partial<ProjectPromotionView>);
    await mountZh(card(blocked), zh('projects.promoteThenLabel'));
    expect(englishLeft()).toEqual([]);
  });

  it('tells the coordinator its project was started', async () => {
    const card = {
      by: 'CONFIRMATION', projectId: '01a0cca0-aeaa-7618-bd5a-caccc089108c', projectTitle: '多账户登录', criteriaCount: 8,
      held: [1, 2, 3, 4].map((n) => ({ id: `01a0cca7-84ec-75cf-9b65-b94a4ce3bf7${n}`, title: `任务 ${n}` })), heldCount: 4,
    };
    await mountZh(
      <Transcript events={[{
        seq: 7, type: 'user', turnId: 'turn-started', ts: ago(1), payload: { text: '项目已开始。', projectStarted: card },
      }]} />,
      zh('projects.startStartedKindConfirmation'),
    );
    expect(container.querySelector('.psc-lead')?.textContent).toBe(zh('projects.startStartedHeldLead', { count: 4 }));
    expect(englishLeft()).toEqual([]);
  });

  it('asks to reopen a project, on its card and on the project page', async () => {
    const request = {
      id: 'req-1', kind: 'PROJECT_REOPEN', state: 'PENDING', title: '重新打开项目“分享”？', why: '分享面板仍打开旧页面。',
      blocksTaskIds: [], ifUnanswered: null, options: null, recommendedOption: null, steps: null, secretSpec: null,
      secretGrant: null, verifyHint: null,
      payload: { projectId: PROJECT, statusAtAsk: 'DONE', settledAt: ago(60 * 24 * 6), plannedWork: '新增一条验收标准。', askers: [] },
      askedBySessionTitle: '发布检查',
      askers: [
        { sessionId: SESSION, askedAt: ago(1), title: '发布检查' },
        { sessionId: 'other1', askedAt: ago(1), title: '分享修复' },
      ],
      expiresAt: null, askedBySessionId: SESSION, projectId: null, resolvedAt: null, resolvedByUserId: null,
      resolvedBySessionId: null, resolutionNote: null, answer: null, createdAt: ago(1),
    } as unknown as OwnerRequest;
    answers = { '*': { requests: [request] } };
    await mountZh(<OwnerRequestCard request={request} now={NOW} />, zh('projects.reopenPlannedWork'));
    expect(englishLeft()).toEqual([]);
    await mountZh(<ProjectReopenRow projectId={PROJECT} />, zh('projects.reopenRowTitle'));
    expect(englishLeft()).toEqual([]);
  });

  it('asks the coordinator about tasks moved here', async () => {
    const move = (i: number) => ({
      id: `0195c0de-0000-7000-8000-00000000010${i}`, publicId: `Crossing${i}`, fromProjectId: PROJECT,
      toProjectId: '0195c0de-0000-7000-8000-000000000010', toProjectPublicId: 'TgtPub',
      fromProject: { title: 'Runner 链接', status: 'DONE' }, toProject: { title: 'Runner 加固', status: 'OPEN' },
      kind: 'MOVE_TASK', subjectTaskId: `t${i}`, subjectTask: { id: `t${i}`, title: `移动的任务 ${i}` },
      requestedCriterion: { key: `k${i}`, text: `标准 ${3 + i}`, ordinal: 3 + i }, withdrawnCriterion: null,
      crossingKey: `key-${i}`, state: 'PENDING', title: `移动的任务 ${i}`, reason: '原项目已完成。',
      requestedAt: ago(30), decidedAt: null, expiresAt: null,
    });
    const moves = [move(1), move(2)];
    answers = {
      '/projects/TgtPub/handoffs': moves,
      [`/sessions/${SESSION}/task-moves`]: [{
        batchKey: 'batch-1', requestedBySessionId: 'asker', fromProjectId: PROJECT, toProjectId: moves[0].toProjectId,
        state: 'PENDING', since: ago(30), decidedAt: null, drawnAs: ['TARGET_COORDINATOR'], moves,
      }],
    };
    function Host() {
      const { inserts } = useCrossingDecisionCards(SESSION, 'TgtPub', [{ seq: 1, ts: ago(40) }]);
      return <div>{inserts.map((insert) => <div key={insert.key}>{insert.element}</div>)}</div>;
    }
    await mountZh(<Host />, '移动的任务 1');
    const preview = container.querySelector<HTMLButtonElement>('.crossing-decision-preview');
    if (preview) await act(async () => preview.click());
    expect(container.textContent).toContain('Runner 链接');
    expect(englishLeft()).toEqual([]);
  });

  it('leaves the record of a start', async () => {
    const confirmation: RecordedStandardSetConfirmation = {
      criteriaDigest: SEAL, criteriaMaterial: material, confirmedAt: ago(5), confirmedById: 'owner',
      startedWith: {
        settings: { line: 'PROJECT_BRANCH', projectBranchName: `refs/heads/project/${PROJECT}`, maxConcurrentTasks: 3, mergeCheckCommand: 'make' },
        differsFromRequest: ['maxConcurrentTasks'],
      },
      wordingRecorded: true,
      changes: { added: [{ key: 'k3', ordinal: 3, text: '条件 3 成立' }], stricter: [], revised: [], removed: [], unchanged: [1, 2] },
      criteria: [
        { key: 'k1', ordinal: 1, text: '条件 1 成立', verificationMethod: null, since: 'UNCHANGED' },
        { key: 'k2', ordinal: 2, text: '条件 2 成立', verificationMethod: null, since: 'EDITED' },
        { key: 'k3', ordinal: 3, text: '条件 3 成立', verificationMethod: null, since: 'REMOVED' },
      ],
    } as RecordedStandardSetConfirmation;
    await mountZh(<AcceptanceConfirmationReceipt confirmation={confirmation} />, zh('sessions.approvalDecisionRecorded'));
    expect(container.querySelector('.settlement-receipt-settings')?.textContent).toMatch(/\p{Script=Han}/u);
    expect(englishLeft()).toEqual([]);
  });
});
