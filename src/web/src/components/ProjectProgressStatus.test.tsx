// @vitest-environment jsdom
import { act, type JSX } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { renderToStaticMarkup } from 'react-dom/server';
import { MemoryRouter } from 'react-router-dom';
import { QueryClient, QueryClientProvider, useQuery } from '@tanstack/react-query';
import type {
  CoordinatorFuseUsage,
  CoordinatorWakeups,
  OpenItemFacts,
  ProjectOpenItemRow,
  ProjectOpenItemsView,
} from '@orbit/shared';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  CoordinatorProgressRows,
  ItemAsCard,
  ACTION_CONSEQUENCES,
  FIXING_TAG,
  PROMOTION_RETRY_CONSEQUENCE,
  RERUN_CHECK_ACTION_LABEL,
  TASK_RUN_AGAIN_CONSEQUENCE,
  retryPromotionMutationOptions,
  retryTaskMutationOptions,
  ProjectOpenItems,
  exceptionCardRows,
  isOwnerExceptionCard,
} from './ProjectProgressStatus';
import { encodeId } from '../lib/idCodec';
import { projectIntegrationQuery, projectOpenItemsQuery } from '../lib/queries';
import {
  START_NO_LINE,
  START_PROJECT_TITLE,
  START_ROW_NOT_ASKED,
  START_ROW_OWN,
  startRequestSummary,
} from '../lib/projectStart';

/**
 * What a project still owes somebody, on the project page and in its coordinator's own conversation
 * (mocks 2 ②, 5 and 6 ①; contract §7.2 V5 / V7, §7.5).
 *
 * Static renders for what is drawn, because that is what these assertions are about: an item's
 * owner, how long it has waited, when it stops being the coordinator's, and which press it offers.
 * jsdom only for the one press that reaches a door — Resume.
 */

vi.mock('../api', () => ({ api: vi.fn() }));
const { api } = await import('../api');
const apiMock = vi.mocked(api);

const PROJECT_ID = '34ODoUKJGEsfbgcJDGS4q';
const NOW = Date.parse('2026-09-13T12:00:00.000Z');
const MINUTE = 60 * 1000;
const HOUR = 60 * MINUTE;

function at(msAgo: number): string {
  return new Date(NOW - msAgo).toISOString();
}

function inFuture(ms: number): string {
  return new Date(NOW + ms).toISOString();
}

/** What the item's payload holds, as the server reads it into the row (§7.5). Every key is absent
 *  unless a test gives one, which is also the shape an item an older build opened arrives in. */
function facts(over: Partial<OpenItemFacts> = {}): OpenItemFacts {
  return {
    task: null,
    targetRef: null,
    targetSha: null,
    files: [],
    nothingLanded: false,
    check: null,
    branchUnchanged: false,
    errorCode: null,
    failure: null,
    ...over,
  };
}

function item(over: Partial<ProjectOpenItemRow> = {}): ProjectOpenItemRow {
  return {
    itemId: '3mZLAZL3OvQix77hxsBQYH',
    kind: 'TASK_FAILED',
    title: 'Task failed: 有存活 Monitor 的 warm engine 不回收（带硬上限）',
    detailLine:
      'The acceptance command disagreed with what the task declared · exit 1, expected 0'
      + ' · attempt 2 of 3 in this chain',
    assignee: 'COORDINATOR',
    assigneeReason: 'DEFAULT',
    waitingSince: at(118 * MINUTE),
    escalateAt: inFuture(2 * MINUTE),
    escalatedAt: null,
    taskId: '34OEE9DwfWYjo3aRFuBgo',
    sessionId: '6XUcYl0KepT3lwbwsCe40k',
    promotionId: null,
    fuseEpisodeId: null,
    delivery: { state: 'DELIVERED', sessionId: '34OAa5LxnQ1JXpUOfN21W', at: at(117 * MINUTE) },
    actions: ['OPEN_COORDINATOR', 'OPEN_TASK_SESSION', 'RETRY', 'CANCEL_TASK'],
    question: null,
    facts: facts({
      task: { id: '34OEE9DwfWYjo3aRFuBgo', title: '有存活 Monitor 的 warm engine 不回收（带硬上限）' },
      failure: {
        how: 'ACCEPTANCE_EXIT_MISMATCH',
        exitCode: 1,
        expectedExitCode: 0,
        attempt: 2,
        limit: 3,
      },
    }),
    ...over,
  };
}

const CONFLICT = item({
  itemId: '4Cni9q41xFEqJovhFRs5a',
  kind: 'INTEGRATION_CONFLICT',
  title: 'Merge conflict: runner 托管作业支持「事件发生时叫醒会话」',
  detailLine: '3 files conflict with project/bg-jobs · nothing landed',
  waitingSince: at(18 * MINUTE),
  escalateAt: inFuture(102 * MINUTE),
  // A conflict's cell holds no rerun door (`decideIntegrationRetry` refuses one), so the server
  // lists none: the card leads with the way onto the branch and draws no `Retry` at all.
  actions: ['OPEN_COORDINATOR', 'OPEN_TASK_SESSION', 'CANCEL_TASK'],
  facts: facts({
    task: { id: '34OEE9DwfWYjo3aRFuBgo', title: 'runner 托管作业支持「事件发生时叫醒会话」' },
    targetRef: 'project/bg-jobs',
    targetSha: 'b70a4460d0e3a5a4b1c1f5d0f9f1e6a1b2c3d4e5',
    files: ['src/runner-go/session_pool.go', 'src/runner-go/background.go', 'src/runner-go/mcp.go'],
    nothingLanded: true,
  }),
});

/** A delivery whose coordinator has to decide the landing: files outside the declaration
 *  (`blocker-disposition.ts` §4 on the server). */
const REVIEW = item({
  itemId: '5uQ5yXbG1u6pBkkrc2ZLz8',
  kind: 'DELIVERY_REVIEW',
  title: 'Changed files it didn’t declare: ③ 实现所有者收尾门与 Done 优先语义',
  detailLine: '2 files outside its declaration · src/shared/src/project-done.ts · +1',
  waitingSince: at(3 * MINUTE),
  escalateAt: inFuture(117 * MINUTE),
  facts: facts({
    task: { id: '34Y7Utvsd47A14DjMzIzD', title: '③ 实现所有者收尾门与 Done 优先语义' },
    files: ['src/shared/src/project-done.ts', 'src/apiserver/src/projects/project-done-request.ts'],
    review: {
      reason: 'OUTSIDE_DECLARED_SCOPE',
      declaredPaths: ['src/apiserver/src/projects/project-owner-done.pg.spec.ts'],
    },
  }),
});

/** The tail of the failing check's output, longer than the block keeps folded — what a reader needs
 *  from a log is its END, so the folded form has to be the last lines and not the first. */
const CHECK_TAIL = [
  'go: downloading github.com/orbit/runner v0.3.1',
  'ok  \torbit\t0.412s',
  '?   \torbit/cmd\t[no test files]',
  '=== RUN   TestSessionPoolReclaimsWarm',
  '--- PASS: TestSessionPoolReclaimsWarm (0.11s)',
  '=== RUN   TestBackgroundJobExit',
  '--- PASS: TestBackgroundJobExit (0.28s)',
  '=== RUN   TestScheduleWakeupSurvivesWarmEviction',
  '--- FAIL: TestScheduleWakeupSurvivesWarmEviction (2.31s)',
  '    wake_test.go:88: wake not delivered after eviction',
  'FAIL',
  'FAIL\torbit\t341.207s',
].join('\n');

const CHECK_FAILED = item({
  itemId: '2Ae0EwGDfgvMRtD6k76fP0',
  kind: 'INTEGRATION_CHECK_FAILED',
  title: 'Checks failed on the combined tree: 核实 ScheduleWakeup 是否随 warm 回收丢失',
  detailLine: 'go test exited 1 after 5m 40s · TestScheduleWakeupSurvivesWarmEviction',
  waitingSince: at(5 * MINUTE),
  escalateAt: inFuture(115 * MINUTE),
  facts: facts({
    task: { id: '34OEE9DwfWYjo3aRFuBgo', title: '核实 ScheduleWakeup 是否随 warm 回收丢失' },
    check: {
      name: 'TASK_ACCEPTANCE',
      command: 'cd src/runner-go && go test -count=1 ./...',
      expectedExitCode: 0,
      exitCode: 1,
      timedOut: false,
      durationMs: 5 * MINUTE + 40 * 1000,
      outputTail: CHECK_TAIL,
    },
    branchUnchanged: true,
  }),
});

const QUESTION = item({
  itemId: '6opx8CVdFgBrOcmNXo9J7Q',
  kind: 'COORDINATOR_QUESTION',
  title: 'Coordinator asks: start t4 first, or run t4 and t7 together?',
  detailLine: 'Blocks 2 tasks · If nobody answers: nothing starts',
  assignee: 'OWNER',
  assigneeReason: 'DEFAULT',
  waitingSince: at(35 * MINUTE),
  escalateAt: null,
  taskId: null,
  sessionId: null,
  delivery: { state: 'NOT_REQUIRED', sessionId: null, at: null },
  actions: ['ANSWER'],
  // A question is its own card, and its payload is the question itself rather than an exception's
  // — the server serves it as `question` and serves no facts for one.
  facts: null,
  question: {
    question: 't4 and t7 both change session_pool.go. Which first?',
    options: [{ label: 'Start t4 first, then t7 once t4 lands' }, { label: 'Hold both' }],
    recommendedOption: 0,
    blocksTaskIds: ['34OEE9TjocXaJeuD11UVz', '34OEE9VaYqm6pXhYAEq8B'],
    ifUnanswered: 'nothing starts',
  },
});

const ESCALATED = item({
  itemId: 'Pamt8Lq7mr2MGZV41pKTo',
  kind: 'TASK_FAILED',
  title: 'Task failed: 有存活 Monitor 的 warm engine 不回收（带硬上限）',
  assignee: 'OWNER',
  assigneeReason: 'ESCALATED',
  waitingSince: at(2 * HOUR + 6 * MINUTE),
  escalateAt: at(6 * MINUTE),
  escalatedAt: at(6 * MINUTE),
  delivery: { state: 'NOT_REQUIRED', sessionId: null, at: null },
  // What the server lists for an escalated task item (§4.7): the way back to the coordinator that
  // should have had it, the run, and stopping the task — and no `RETRY`, because the work is the
  // coordinator's to run again, not the owner's.
  actions: ['ASK_COORDINATOR_AGAIN', 'OPEN_TASK_SESSION', 'CANCEL_TASK'],
});

/** A failed check of the merge into main that escalated to the owner: about the candidate, not a
 *  task. What the server lists for one while the project has a coordinator conversation to ask: the
 *  way back to it, and the merge card the row leads to. */
const ESCALATED_MERGE_CHECK = item({
  itemId: '5xQwJrT2mNcV8bLpZ0aYkE',
  kind: 'INTEGRATION_CHECK_FAILED',
  title: 'Checks failed on the combined tree: merging the project branch into main',
  detailLine: '',
  assignee: 'OWNER',
  assigneeReason: 'ESCALATED',
  waitingSince: at(2 * HOUR + 6 * MINUTE),
  escalateAt: at(6 * MINUTE),
  escalatedAt: at(6 * MINUTE),
  taskId: null,
  sessionId: null,
  promotionId: '3fFMHLbE7JTsr3vHFOzIDM',
  delivery: { state: 'NOT_REQUIRED', sessionId: null, at: null },
  actions: ['ASK_COORDINATOR_AGAIN', 'REVIEW'],
  facts: facts({
    targetRef: 'main',
    check: {
      name: 'MERGE_CHECK',
      command: 'npm test',
      expectedExitCode: 0,
      exitCode: 1,
      timedOut: false,
      durationMs: 4 * MINUTE + 2 * 1000,
      outputTail: 'FAIL src/web/src/components/ProjectsPage.test.tsx',
    },
  }),
});

const PAUSED = item({
  itemId: '6fWujE4NBkVyzMWkL975oc',
  kind: 'FUSE_PAUSED',
  title: 'The coordinator paused itself',
  detailLine:
    'It started 31 turns on its own today — the limit is 30. '
    + 'Spent today: 31 self-started turns · 4 sessions opened · 0 retries on one chain. '
    + 'Tasks keep running and landing; task results, merges and your answers still reach it. '
    + '3 things it would have started are on hold, and they go out as soon as you resume. '
    + 'What it starts inside its own engine cannot be held: those turns are counted, not held.',
  assignee: 'OWNER',
  assigneeReason: 'DEFAULT',
  waitingSince: at(4 * MINUTE),
  escalateAt: null,
  escalatedAt: null,
  taskId: null,
  sessionId: null,
  fuseEpisodeId: '5Grmtl4G1LatjDDEmX492i',
  delivery: { state: 'NOT_REQUIRED', sessionId: null, at: null },
  actions: ['RESUME'],
  // A pause's payload is the pause — what it spent, what is still running, what resuming does — and
  // the card for it writes its own sentence rather than drawing rows.
  facts: null,
});

const PROMOTION = item({
  itemId: 'GGONnllUvG4Ph8tADpZQZ',
  kind: 'PROMOTION_APPROVAL',
  title: 'Approve merge to main',
  detailLine: 'project/bg-jobs → main · 4 tasks · 7 commits · checks passed on the combined tree',
  assignee: 'OWNER',
  assigneeReason: 'DEFAULT',
  waitingSince: at(2 * HOUR + 10 * MINUTE),
  escalateAt: null,
  taskId: null,
  sessionId: null,
  promotionId: '3fFMHLbE7JTsr3vHFOzIDM',
  delivery: { state: 'NOT_REQUIRED', sessionId: null, at: null },
  actions: ['REVIEW'],
  // A merge approval is drawn from the candidate itself, by the card that decides it.
  facts: null,
});

function client(items: ProjectOpenItemsView) {
  const qc = new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
  });
  qc.setQueryData(projectOpenItemsQuery(PROJECT_ID).queryKey, items);
  return qc;
}

function paint(
  items: ProjectOpenItemsView,
  ui: (qc: QueryClient) => JSX.Element,
): string {
  const qc = client(items);
  return renderToStaticMarkup(
    <MemoryRouter>
      <QueryClientProvider client={qc}>{ui(qc)}</QueryClientProvider>
    </MemoryRouter>,
  );
}

const STANDING = {
  needsYou: [PROMOTION, QUESTION, ESCALATED],
  withCoordinator: [CONFLICT, CHECK_FAILED],
};

/** Mount the card renderer directly for card content and action tests. */
function ExceptionCards({ projectId, now }: { projectId: string; now: number }): JSX.Element {
  const items = useQuery({ ...projectOpenItemsQuery(projectId), enabled: true });
  return (
    <>
      {[...(items.data?.needsYou ?? []), ...(items.data?.withCoordinator ?? [])].map((row) => (
        <ItemAsCard key={row.itemId} projectId={projectId} row={row} now={now} />
      ))}
    </>
  );
}

describe('ProjectOpenItems — the project page’s Open items card', () => {
  it('renders only the owner’s open items with waiting time and escalation', () => {
    const html = paint(STANDING, () => <ProjectOpenItems projectId={PROJECT_ID} now={NOW} />);

    expect(html).toContain('Open items');
    expect(html).toContain('3 need you · oldest first');

    expect(html.indexOf('Needs you')).toBeGreaterThan(-1);
    expect(html).not.toContain('With the coordinator');

    // The owner's group: each row says it is theirs and how long it has been.
    expect(html).toContain('Approve merge to main');
    expect(html).toContain('project/bg-jobs → main · 4 tasks · 7 commits · checks passed');
    expect(html).toContain('waiting 2h 10m');
    expect(html).toContain('Coordinator asks: start t4 first, or run t4 and t7 together?');
    expect(html).toContain('waiting 35m');
    // An escalated item says WHEN it became the owner's, not merely that it is waiting.
    expect(html).toContain('escalated 6m ago');

    expect(html).not.toContain(CONFLICT.title);
    expect(html).not.toContain(CHECK_FAILED.title);
    expect(html.match(/>You</g) ?? []).toHaveLength(3);

    // The one press each row offers, from the server's own `actions` — never one with no door.
    // A row is a way in (§7.2 V5): the presses that WRITE are the card's, and a row leaves them
    // out, which is why these two appear on the cards below and nowhere here.
    expect(html).toContain('Answer');
    expect(html).not.toContain('Open coordinator');
    expect(html).not.toContain('Retry');
    expect(html).not.toContain('Cancel task');
  });

  it('opens a merge approval on the card that decides it, rather than in the row', () => {
    const html = paint(STANDING, () => <ProjectOpenItems projectId={PROJECT_ID} now={NOW} />);

    // The row is the way in: Review points at `ProjectPromotionCard`, which the page mounts below
    // this card and which is where what would land and what the checks came to are said (§7.5).
    expect(html).toContain('Review');
    expect(html).toContain('href="#promotion-3fFMHLbE7JTsr3vHFOzIDM"');
  });

  it('leads an escalated merge-into-main failure to the merge card too, leaving the hand-back to its card', () => {
    const html = paint(
      { needsYou: [ESCALATED_MERGE_CHECK], withCoordinator: [] },
      () => <ProjectOpenItems projectId={PROJECT_ID} now={NOW} />,
    );

    // A row is a way in (§7.2 V5): the hand-back writes, so it is the card's press, not the row's.
    expect(html).toContain('Checks failed on the combined tree: merging the project branch into main');
    expect(html).toContain('href="#promotion-3fFMHLbE7JTsr3vHFOzIDM"');
    expect(html).not.toContain('Ask the coordinator again');
  });

  it('renders the pause card first', () => {
    const html = paint(
      { needsYou: [PROMOTION, PAUSED], withCoordinator: [CONFLICT] },
      () => <ProjectOpenItems projectId={PROJECT_ID} now={NOW} />,
    );

    expect(html).toContain('The coordinator paused itself');
    expect(html).toContain('It started 31 turns on its own today — the limit is 30');
    expect(html).toContain('Resume');
    // Above everything else in the card, including the older item it is drawn beside.
    expect(html.indexOf('The coordinator paused itself')).toBeLessThan(
      html.indexOf('Approve merge to main'),
    );
    // And it is a card, not one of the rows: the pause is not counted into either group's tally.
    expect(html).toContain('1 need you · oldest first');
  });

  it('draws nothing while nothing is open', () => {
    expect(paint(
      { needsYou: [], withCoordinator: [] },
      () => <ProjectOpenItems projectId={PROJECT_ID} now={NOW} />,
    )).toBe('');
  });
});

/**
 * The start, in a project nobody has started (mock board3 ②): the coordinator's request as the first
 * row of Needs you — what it suggests, and Review, which the page answers by opening the card in the
 * coordinator conversation — or, while nobody has asked, the owner's own "Start…", quiet, which
 * opens the same card over the page.
 */
describe('ProjectOpenItems — the start of a project nobody has started', () => {
  const START = item({
    itemId: '5sTrtReQuEsT0000000001',
    kind: 'START_REQUEST',
    title: 'Start this project?',
    detailLine: 'project/34Wvw… · Automatic on · 3 tasks at a time · merge check set',
    assignee: 'OWNER',
    assigneeReason: 'DEFAULT',
    waitingSince: at(2 * MINUTE),
    escalateAt: null,
    escalatedAt: null,
    taskId: null,
    sessionId: null,
    delivery: { state: 'NOT_REQUIRED', sessionId: null, at: null },
    // The server lists no door for it: the page's Review is the way to the card.
    actions: [],
    facts: null,
    startRequest: {
      settings: {
        line: 'PROJECT_BRANCH',
        maxConcurrentTasks: 3,
        mergeCheckCommand: 'npm test',
      },
      why: 'B and C both build on A.',
      criteriaDigest: 'c'.repeat(64),
      planDigest: 'p'.repeat(64),
      repository: null,
      warnings: [],
    },
  });
  const asked = { needsYou: [QUESTION], withCoordinator: [], startRequest: START };
  const openItems = (
    items: ProjectOpenItemsView,
    props: Partial<Parameters<typeof ProjectOpenItems>[0]> = {},
  ): string =>
    paint(items, () => (
      <ProjectOpenItems
        projectId={PROJECT_ID}
        now={NOW}
        started={false}
        onReviewStart={() => {}}
        onStartProject={() => {}}
        {...props}
      />
    ));

  it('leads Needs you with Start this project?, the settings it suggests, how long it has waited, and Review', () => {
    const html = openItems(asked);

    expect(html).toContain(START_PROJECT_TITLE);
    expect(START_PROJECT_TITLE).toBe('Start this project?');
    // The row's sentence is the request's own settings, in the mock's words.
    const summary = startRequestSummary(START.startRequest!.settings);
    expect(summary).toBe('The coordinator asked · a project branch · at most 3 at a time');
    expect(html).toContain(summary);
    expect(html).toContain('waiting 2m');
    expect(html).toMatch(/<button[^>]*class="project-open-item-action is-primary"[^>]*>Review<\/button>/);
    // First in the group, ahead of an older question: nothing else here runs until it is answered.
    expect(html.indexOf(START_PROJECT_TITLE)).toBeLessThan(html.indexOf('Coordinator asks: start t4 first'));
    // Somebody is waiting on the owner for it, so it counts with what needs them.
    expect(html).toContain('2 need you · oldest first');
    expect(html).not.toContain(START_ROW_NOT_ASKED);
  });

  it('a request that names no line names none on its row: the start card\'s one sentence, not "a project branch"', () => {
    const lineless = item({
      ...START,
      startRequest: { ...START.startRequest!, settings: { maxConcurrentTasks: 3, mergeCheckCommand: 'npm test' } },
    });
    const summary = startRequestSummary(lineless.startRequest!.settings);
    expect(summary).toBe('The coordinator asked · Lands on the project’s branch when a task commits · at most 3 at a time');
    expect(summary).toContain(START_NO_LINE);
    const html = openItems({ needsYou: [], withCoordinator: [], startRequest: lineless });
    expect(html).toContain(summary);
    expect(html).not.toContain('a project branch');
    // A request that names its line reads as before.
    expect(startRequestSummary(START.startRequest!.settings))
      .toBe('The coordinator asked · a project branch · at most 3 at a time');
  });

  it('says directly into the main branch the start card opens with: main as before, else the branch by name', () => {
    const direct = (upstreamRef?: string) => item({
      ...START,
      startRequest: {
        ...START.startRequest!,
        settings: { line: 'MAIN', maxConcurrentTasks: 1, mergeCheckCommand: null,
          ...(upstreamRef ? { upstreamRef } : {}) },
      },
    });
    const page = (row: ProjectOpenItemRow, standing?: object): string =>
      paint({ needsYou: [], withCoordinator: [], startRequest: row }, (qc) => {
        if (standing) qc.setQueryData(projectIntegrationQuery(PROJECT_ID).queryKey, standing as never);
        return <ProjectOpenItems projectId={PROJECT_ID} now={NOW} started={false} onReviewStart={() => {}} />;
      });
    expect(startRequestSummary(direct().startRequest!.settings))
      .toBe('The coordinator asked · directly into main · at most 1 at a time');
    expect(page(direct())).toContain('The coordinator asked · directly into main · at most 1 at a time');
    // The coordinator's suggestion, then the owner's last choice for the repository over it.
    expect(page(direct('refs/heads/master')))
      .toContain('The coordinator asked · directly into master · at most 1 at a time');
    expect(page(direct('refs/heads/master'), {
      upstreamRef: 'main', upstreamChosenAt: null,
      lastMainBranch: { branch: 'develop', repository: 'acme/payments-api', chosenAt: at(MINUTE) },
    })).toContain('The coordinator asked · directly into develop · at most 1 at a time');
    expect(startRequestSummary(direct('refs/heads/master').startRequest!.settings, 'trunk'))
      .toBe('The coordinator asked · directly into trunk · at most 1 at a time');
  });

  it('draws the request only while the page knows the project is not started', () => {
    for (const started of [true, null, undefined]) {
      const html = openItems(asked, { started });
      expect(html, String(started)).not.toContain(START_PROJECT_TITLE);
      expect(html, String(started)).not.toContain(START_ROW_OWN);
      expect(html, String(started)).toContain('1 need you · oldest first');
    }
  });

  it('offers the owner’s own Start… — not asked yet — while nobody has asked, even with nothing else open', () => {
    const html = openItems({ needsYou: [], withCoordinator: [], startRequest: null });

    expect(html).toContain('Open items');
    expect(html).toMatch(/<button[^>]*class="project-open-item-title project-open-item-start"[^>]*>Start…<\/button>/);
    expect(START_ROW_OWN).toBe('Start…');
    expect(html).toContain(START_ROW_NOT_ASKED);
    expect(START_ROW_NOT_ASKED).toBe('not asked yet');
    // Quiet: nobody is waiting on it, so it is not counted, and it carries no wait.
    expect(html).toContain('0 need you · oldest first');
    expect(html).not.toContain('waiting');
    expect(html).not.toContain(START_PROJECT_TITLE);
  });

  it('draws no Start… where the page offers no way to open the card', () => {
    expect(openItems({ needsYou: [], withCoordinator: [], startRequest: null }, { onStartProject: undefined }))
      .toBe('');
  });

  it('hands Review and Start… to the page — the card is answered in one place', async () => {
    const reviewed: string[] = [];
    const started: string[] = [];
    const press = async (items: ProjectOpenItemsView, label: string): Promise<void> => {
      const qc = client(items);
      await mount(
        <MemoryRouter>
          <QueryClientProvider client={qc}>
            <ProjectOpenItems
              projectId={PROJECT_ID}
              now={NOW}
              started={false}
              onReviewStart={() => reviewed.push('review')}
              onStartProject={() => started.push('start')}
            />
          </QueryClientProvider>
        </MemoryRouter>,
      );
      const found = button(label);
      expect(found, label).toBeTruthy();
      await act(async () => found!.click());
      const mounted = root;
      root = null;
      if (mounted) await act(async () => mounted.unmount());
      container?.remove();
    };
    apiMock.mockImplementation(() => new Promise(() => {}));

    await press(asked, 'Review');
    await press({ needsYou: [], withCoordinator: [], startRequest: null }, START_ROW_OWN);

    expect(reviewed).toEqual(['review']);
    expect(started).toEqual(['start']);
  });
});

/**
 * Where each of those cards is drawn in a conversation (mock `escalated-card-placement`).
 *
 * The card used to be a block under the transcript, so an exception that became the owner's
 * thirty-four minutes ago sat under the newest message reading `waiting 34m` — one card, two
 * stories about when it happened. `exceptionCardRows` is the placement: the moment it happened,
 * resolved against the events the conversation holds, by the rule the records are placed by
 * (`decisionReceiptAnchor`) and the same field the card's heading counts its wait from — which
 * both native clients read too (`DeliveryAnchor.exception`).
 */
describe('exceptionCardRows — where each exception lands in a conversation', () => {
  /** 11:00 → 11:30 → 11:54 → 12:00: the fixtures are built relative to NOW (12:00). */
  const EVENTS = [
    { seq: 1, ts: '2026-09-13T11:00:00.000Z' },
    { seq: 2, ts: '2026-09-13T11:30:00.000Z' },
    { seq: 3, ts: '2026-09-13T11:54:00.000Z' },
  ];
  const anchors = (items: {
    needsYou: ProjectOpenItemRow[];
    withCoordinator: ProjectOpenItemRow[];
  }): Array<number | 'head' | null> =>
    exceptionCardRows(items, EVENTS).map(({ anchor }) => anchor);

  it('anchors an escalated item where it became the owner’s, not where its wait started', () => {
    // ESCALATED opened 2h6m ago (09:54) and the clock handed it over 6m ago (11:54). The second is
    // the moment: the first would draw the card two hours early, at the top of a conversation it
    // had not been escalated in yet.
    expect(anchors({ needsYou: [ESCALATED], withCoordinator: [] })).toEqual([3]);
  });

  it('falls back to when the item opened, for one that was never the coordinator’s', () => {
    // A project with no coordinator lands the item on the owner with no escalation instant.
    const landed = { ...ESCALATED, escalatedAt: null, waitingSince: at(28 * MINUTE) };
    expect(anchors({ needsYou: [landed], withCoordinator: [] })).toEqual([2]);
  });

  it('leads at the head when the moment is older than every loaded event', () => {
    const old = { ...ESCALATED, escalatedAt: null, waitingSince: '2026-09-13T09:00:00.000Z' };
    expect(anchors({ needsYou: [old], withCoordinator: [] })).toEqual(['head']);
  });

  it('drops a row whose stamp no clock can parse, rather than placing it by a guess', () => {
    const broken = { ...ESCALATED, escalatedAt: null, waitingSince: 'not a stamp' };
    expect(anchors({ needsYou: [broken], withCoordinator: [] })).toEqual([null]);
  });

  it('keeps the pause first and the rest oldest first, as the one block drew them', () => {
    const older = { ...ESCALATED, itemId: 'OLDER', escalatedAt: null, waitingSince: at(3 * HOUR) };
    const rows = exceptionCardRows(
      { needsYou: [older, PAUSED], withCoordinator: [CONFLICT] },
      EVENTS,
    );
    expect(rows.map(({ row }) => row.itemId)).toEqual([PAUSED.itemId, 'OLDER']);
  });
});

/**
 * Which of those cards the conversation's pinned line points at, and the handle a press reaches one
 * by. The line pointed at questions only, so an escalation drawn hours up the conversation had
 * nothing pointing at it while the phone's bar did (the account owner's report, 2026-10-02).
 */
describe('isOwnerExceptionCard — the cards the pinned line points at', () => {
  it('is the owner’s group, without the two kinds that have cards of their own', () => {
    const rows = [PROMOTION, QUESTION, ESCALATED, PAUSED, CONFLICT, CHECK_FAILED];
    expect(rows.filter(isOwnerExceptionCard).map((row) => row.itemId)).toEqual([
      ESCALATED.itemId,
      PAUSED.itemId,
    ]);
  });

  it('carries its item on each card an item is drawn as, under whichever id that card has', () => {
    const items = { needsYou: [ESCALATED, PAUSED], withCoordinator: [CONFLICT] };
    for (const row of [ESCALATED, PAUSED, CONFLICT]) {
      const html = paint(items, () => <ItemAsCard projectId={PROJECT_ID} row={row} now={NOW} />);
      expect(html).toContain(`data-open-item="${row.itemId}"`);
    }
  });
});

describe('ExceptionCards — the same items in the coordinator’s conversation', () => {
  it('offers a check-only rerun and a link to edit an unavailable check', () => {
    const row = item({
      kind: 'CHECK_UNAVAILABLE', title: 'The check could not run', detailLine: 'The machine ran out of memory.',
      actions: ['RERUN_CHECK', 'EDIT_CHECK'], primaryAction: 'RERUN_CHECK', facts: facts(),
    });
    const html = paint({ needsYou: [], withCoordinator: [row] },
      () => <ItemAsCard projectId={PROJECT_ID} row={row} now={NOW} />);
    expect(html).toContain('Run check again');
    expect(html).toContain('Edit check');
    expect(html).toContain('#edit-check');
  });

  it('draws a card for each exception with its owner, waiting time and escalation', () => {
    const html = paint(
      { needsYou: [], withCoordinator: [CONFLICT, CHECK_FAILED, item()] },
      () => <ExceptionCards projectId={PROJECT_ID} now={NOW} />,
    );

    // Each card is its kind's own heading, and what the item is about is a row under it rather
    // than a second half of the heading (§7.5, mock 5).
    expect(html).toContain('Merge conflict — needs a fix on the task branch');
    expect(html).toContain('runner 托管作业支持「事件发生时叫醒会话」');
    expect(html).toContain('src/runner-go/session_pool.go');
    expect(html).toContain('Checks failed on the combined tree');
    expect(html).toContain('核实 ScheduleWakeup 是否随 warm 回收丢失');
    expect(html).toContain('cd src/runner-go &amp;&amp; go test -count=1 ./...');
    expect(html).toContain('Task failed');
    expect(html).toContain('attempt 2 of 3 in this chain');

    // The footer every exception card carries (§7.5).
    expect(html).toContain('Owner: coordinator · waiting 18m · goes to the owner in 1h 42m');
    expect(html).toContain('Owner: coordinator · waiting 1h 58m · goes to the owner in 2m');

    // It says the platform filed it, in the mark the other Orbit-filed cards use.
    expect(html.match(/FROM ORBIT/g) ?? []).toHaveLength(3);
  });

  it('says an escalated item is now yours, and why', () => {
    const html = paint(
      { needsYou: [ESCALATED], withCoordinator: [] },
      () => <ExceptionCards projectId={PROJECT_ID} now={NOW} />,
    );

    // The owner exception card (board owner-exception-who-fixes, D3 = A): the heading carries no
    // number, the one clock is the total wait, and there is no footer.
    expect(html).toContain('Now yours — the coordinator didn’t get to it');
    expect(html).toContain('有存活 Monitor 的 warm engine 不回收（带硬上限）');
    expect(html).toContain('<span class="project-open-item-clock">waiting 2h 6m</span>');
    expect(html).toContain('Reachable. It had this for 2h and didn’t get to it.');
    expect(html).not.toContain('Owner: you');
    expect(html).not.toContain('goes to the owner');
  });

  it('says an escalated item\u2019s coordinator can\u2019t take messages when the server read it unreachable, and keeps the heading otherwise', () => {
    // 2026-11-15: "no one acted on this" over doors and a chat that could not reach the coordinator.
    const unreachable = paint(
      {
        needsYou: [{ ...ESCALATED, coordinatorUnreachable: true, actions: ['OPEN_TASK_SESSION', 'CANCEL_TASK'] }],
        withCoordinator: [],
      },
      () => <ExceptionCards projectId={PROJECT_ID} now={NOW} />,
    );
    expect(unreachable).toContain('Now yours — the coordinator can’t take messages');
    expect(unreachable).not.toContain('no one acted on this');

    const reachable = paint(
      { needsYou: [{ ...ESCALATED, coordinatorUnreachable: false }], withCoordinator: [] },
      () => <ExceptionCards projectId={PROJECT_ID} now={NOW} />,
    );
    expect(reachable).toContain('Now yours — the coordinator didn’t get to it');
    expect(reachable).not.toContain('can’t take messages');
  });

  it('gives each other way an item became yours its own heading', () => {
    // The heading is the live reading (board owner-exception-who-fixes part 6): an ended
    // conversation is one Ask again is no longer drawn for.
    const ended = {
      ...ESCALATED,
      assigneeReason: 'COORDINATOR_ENDED' as const,
      actions: ['OPEN_TASK_SESSION', 'CANCEL_TASK'] as ProjectOpenItemRow['actions'],
    };
    const chain = { ...ESCALATED, assigneeReason: 'CHAIN_LIMIT' as const };
    const handed = { ...ESCALATED, assigneeReason: 'HANDED_OVER' as const };
    const draw = (row: ProjectOpenItemRow) =>
      paint({ needsYou: [row], withCoordinator: [] }, () => (
        <ExceptionCards projectId={PROJECT_ID} now={NOW} />
      ));

    expect(draw(ended)).toContain('Now yours — the coordinator conversation ended');
    expect(draw(chain)).toContain('Now yours — the 3rd failure in this chain');
    expect(draw(handed)).toContain('Now yours — the coordinator handed it over');
  });

  it('draws the pause card and nothing else when only the fuse is open', () => {
    const html = paint(
      { needsYou: [PAUSED], withCoordinator: [] },
      () => <ExceptionCards projectId={PROJECT_ID} now={NOW} />,
    );
    expect(html).toContain('The coordinator paused itself');
    expect(html).toContain('3 things it would have started are on hold');
    expect(html).toContain('Resume');
  });

  it('leaves a merge approval to its own card, the way it leaves a question to its own', () => {
    // Drawing it here too would be two cards about one merge, and the one that says what would
    // land is the other one.
    expect(paint(
      { needsYou: [PROMOTION], withCoordinator: [] },
      () => <ExceptionCards projectId={PROJECT_ID} now={NOW} />,
    )).toBe('');
  });

  it('draws nothing while nothing is open', () => {
    expect(paint(
      { needsYou: [], withCoordinator: [] },
      () => <ExceptionCards projectId={PROJECT_ID} now={NOW} />,
    )).toBe('');
  });
});

/**
 * The exception card's fact block (mock 5's left column, §7.5).
 *
 * The four kinds each have something of their own to say — a conflict names the files and where the
 * work was going, a failed check names the command, what it returned and the tail of what it
 * printed, a failed task says how it failed and where its chain stands — and every one of those
 * facts was a key of the item's own payload the whole time. What was missing was the rows.
 */
describe('the exception card’s fact block', () => {
  function card(row: ProjectOpenItemRow): string {
    return paint(
      row.assignee === 'OWNER'
        ? { needsYou: [row], withCoordinator: [] }
        : { needsYou: [], withCoordinator: [row] },
      () => <ExceptionCards projectId={PROJECT_ID} now={NOW} />,
    );
  }

  it('draws the shared baseline card and links every held task', () => {
    const html = card(item({ kind: 'INTEGRATION_CHECK_FAILED', detailLine: '', requiredAction: '', actions: [], facts: facts({ targetRef: 'refs/heads/project/payments' }),
      baseline: { upstreamSha: 'upstream-sha', targetSha: 'target-sha', mergeTreeSha: 'baseline-sha',
        check: { name: 'LANDING_CHECK', command: 'make fast', exitCode: 1, expectedExitCode: 0, timedOut: false, durationMs: 1 } },
      heldTaskIds: ['34OEE9DwfWYjo3aRFuBgo', '34WvwUS8YMXfOfWbMqVuu'] }));
    for (const text of ['Baseline checks failing on project/payments', 'The project branch with the latest main fails its checks without this task.',
      'Landings on hold', 'Upstream', 'Project tip', 'Combined baseline', 'Landing check', 'View held tasks',
      'upstream-sha', 'target-sha', 'baseline-sha', 'make fast', 'Landings resume automatically when this open item is resolved.']) expect(html).toContain(text);
    expect(html).not.toContain('class="project-open-item-next"');
    expect(html.match(/href="\/tasks\//g)).toHaveLength(2);
  });

  it('draws the same baseline card once the item escalated to the owner, not the who-fixes card', () => {
    const html = card(item({ kind: 'INTEGRATION_CHECK_FAILED', assignee: 'OWNER', assigneeReason: 'ESCALATED',
      escalatedAt: at(6 * MINUTE), detailLine: '', requiredAction: '', actions: [], facts: facts({ targetRef: 'refs/heads/project/payments' }),
      baseline: { upstreamSha: 'upstream-sha', targetSha: 'target-sha', mergeTreeSha: 'baseline-sha',
        check: { name: 'LANDING_CHECK', command: 'make fast', exitCode: 1, expectedExitCode: 0, timedOut: false, durationMs: 1 } },
      heldTaskIds: ['34OEE9DwfWYjo3aRFuBgo', '34WvwUS8YMXfOfWbMqVuu'] }));
    for (const text of ['Baseline checks failing on project/payments', 'The project branch with the latest main fails its checks without this task.',
      'Landings on hold', 'Upstream', 'Project tip', 'Combined baseline', 'Landing check', 'View held tasks',
      'upstream-sha', 'target-sha', 'baseline-sha', 'make fast', 'Landings resume automatically when this open item is resolved.']) expect(html).toContain(text);
    expect(html).not.toContain('is-who-fixes');
    expect(html.match(/href="\/tasks\//g)).toHaveLength(2);
  });

  it('draws the check that failed: its command, its exit code and its output’s tail', () => {
    const html = card(CHECK_FAILED);

    // The command as the payload carries it, escaped by the renderer like any other markup.
    expect(html).toContain('cd src/runner-go &amp;&amp; go test -count=1 ./...');
    expect(html).toContain('exit 1');
    expect(html).toContain('after 5m 40s');
    // The tail, from the end of the log — which is where the reason a check is red always is.
    expect(html).toContain('FAIL: TestScheduleWakeupSurvivesWarmEviction');
    expect(html).toContain('wake_test.go:88: wake not delivered after eviction');
    // Folded past a few lines like any other block of output, and folded from the END: the lines it
    // hides are the ones before the failure, not the failure.
    expect(html).toContain('Show 6 more lines');
    expect(html).not.toContain('go: downloading github.com/orbit/runner v0.3.1');
    // And the branch the check disagreed on, which the payload says it left alone.
    expect(html).toContain('unchanged — the task passed on its own branch');
  });

  it('draws a conflict’s files, and says the target branch did not move', () => {
    const html = card(CONFLICT);

    expect(html).toContain('src/runner-go/session_pool.go');
    expect(html).toContain('src/runner-go/background.go');
    expect(html).toContain('src/runner-go/mcp.go');
    expect(html).toContain('project/bg-jobs');
    expect(html).toContain('b70a446');
    expect(html).toContain('nothing landed');
  });

  it('folds a long file list to five paths, with the rest one press away', async () => {
    const files = Array.from({ length: 8 }, (_, i) => `src/file-${i}.ts`);
    const row = { ...REVIEW, facts: { ...REVIEW.facts!, files } };
    const html = card(row);
    expect(html).toContain('<span class="criteria-decision-k">Files (8)</span>');
    expect(html).toContain('src/file-4.ts');
    expect(html).not.toContain('src/file-5.ts');
    expect(html).toContain('Show 3 more');
    // A short list is drawn whole, under its plain label and with nothing to press.
    expect(card(REVIEW)).not.toContain('more</button>');

    await mount(
      <MemoryRouter>
        <QueryClientProvider client={client({ needsYou: [], withCoordinator: [row] })}>
          <ExceptionCards projectId={PROJECT_ID} now={NOW} />
        </QueryClientProvider>
      </MemoryRouter>,
    );
    await act(async () => button('Show 3 more')!.click());
    expect(document.body.textContent).toContain('src/file-7.ts');
    await act(async () => button('Show less')!.click());
    expect(document.body.textContent).not.toContain('src/file-7.ts');
  });

  it('draws a delivery review as the coordinator’s: what changed beside what was declared', () => {
    const TASK = '③ 实现所有者收尾门与 Done 优先语义';
    const html = card(REVIEW);

    expect(html).toContain('Changed files it didn’t declare');
    expect(html).not.toContain(`Changed files it didn’t declare: ${TASK}`);
    expect(html).toContain(`<span class="criteria-decision-k">Task</span><span class="criteria-decision-v">${TASK}</span>`);
    expect(html).toContain('src/shared/src/project-done.ts');
    expect(html).toContain('<span class="criteria-decision-k">Declared</span>');
    expect(html).toContain('src/apiserver/src/projects/project-owner-done.pg.spec.ts');
    expect(html).not.toContain('push to the task branch');
    expect(html).toContain('Owner: coordinator');
    expect(html.indexOf('Open task session')).toBeLessThan(html.indexOf('Retry'));

    const refused = card({
      ...REVIEW,
      title: `Git refused to merge it: ${TASK}`,
      facts: { ...REVIEW.facts!, review: { reason: 'MERGE_REFUSED_BY_GIT', declaredPaths: [] } },
    });
    expect(refused).toContain('Git refused to merge it');
    expect(refused).toContain('no paths');

    // An argued exemption is about the task's reason, not about paths: the reason is the row.
    const REASON = '判据 2 要求先复现修复前的 500，再证明修复后的行为——一条命令的退出码判定不了。';
    const exemption = card({
      ...REVIEW,
      title: `Kept the judgment method Orbit questioned: ${TASK}`,
      facts: {
        ...REVIEW.facts!,
        files: [],
        review: { reason: 'CRITERION_EXEMPTION_ARGUED', declaredPaths: [], argument: REASON },
      },
    });
    expect(exemption).toContain('Kept the judgment method Orbit questioned');
    expect(exemption).not.toContain(`Kept the judgment method Orbit questioned: ${TASK}`);
    expect(exemption).toContain(`<span class="criteria-decision-k">Its reason</span><span class="criteria-decision-v">${REASON}</span>`);
    expect(exemption).not.toContain('<span class="criteria-decision-k">Declared</span>');
  });

  it('names the task in its own row rather than in the heading', () => {
    const html = card(CHECK_FAILED);
    const TASK = '核实 ScheduleWakeup 是否随 warm 回收丢失';

    // The heading is the kind's line and nothing else: what an item is about is a row, not a second
    // half of the heading, so the two never arrive as one run-on sentence.
    expect(html).toContain('Checks failed on the combined tree');
    expect(html).not.toContain(`Checks failed on the combined tree: ${TASK}`);
    expect(html).toContain(`<span class="criteria-decision-k">Task</span><span class="criteria-decision-v">${TASK}</span>`);

    // The same where the item has become the owner's: an escalation heading, then the task.
    const escalated = card({
      ...CHECK_FAILED,
      assignee: 'OWNER',
      assigneeReason: 'ESCALATED',
      waitingSince: at(2 * HOUR + 6 * MINUTE),
      escalateAt: at(6 * MINUTE),
      escalatedAt: at(6 * MINUTE),
    });
    // The owner exception card names it on its subline instead (board owner-exception-who-fixes ②).
    expect(escalated).toContain('Now yours — the coordinator can’t take messages');
    expect(escalated).not.toContain(`Checks failed on the combined tree: ${TASK}`);
    expect(escalated).toContain(`<p class="project-open-item-subline">Checks failed · ${TASK}</p>`);
    expect(card(CONFLICT)).not.toContain('Merge conflict: runner 托管作业支持「事件发生时叫醒会话」');
  });

  it('says in the footer when an item becomes the owner’s, and when it did', () => {
    // While the coordinator has it, the footer says when it stops being the coordinator's (§7.5).
    expect(card(CONFLICT)).toContain('Owner: coordinator · waiting 18m · goes to the owner in 1h 42m');
    // And once the clock has made it the owner's, the same sentence in the past tense: how long the
    // coordinator had it before the wait ran out. That is what the escalation heading above it is
    // about, and the footer was the one line that did not say it.
    // The owner exception card has no footer (D3 = A): one clock at the top right, and how long the
    // coordinator had it moves into Details.
    expect(card(ESCALATED)).toContain('<span class="project-open-item-clock">waiting 2h 6m</span>');
    expect(card(ESCALATED)).not.toContain('project-open-item-foot');
  });

  it('draws what it can when the payload carries none of it, rather than throwing', () => {
    // An item whose payload this build cannot read at all: the card is the card it was before the
    // rows existed — the kind's heading, the server's own sentence about the fact, and its doors.
    const unreadable = card(item({ facts: null }));
    expect(unreadable).toContain('Task failed');
    expect(unreadable).toContain('attempt 2 of 3 in this chain');
    expect(unreadable).toContain('Retry');
    expect(unreadable).toContain('Owner: coordinator · waiting 1h 58m');

    // And a payload with every key absent: the heading and the doors, and no row invented for a
    // fact nobody recorded.
    const bare = card(item({ kind: 'INTEGRATION_CONFLICT', facts: facts({}) }));
    expect(bare).toContain('Merge conflict — needs a fix on the task branch');
    expect(bare).not.toContain('<span class="criteria-decision-k">');
    expect(bare).toContain('Cancel task');
    expect(bare).toContain('Owner: coordinator');
  });
});

describe('the exception cards’ presses', () => {
  function card(row: ProjectOpenItemRow): string {
    return paint(
      row.assignee === 'OWNER'
        ? { needsYou: [row], withCoordinator: [] }
        : { needsYou: [], withCoordinator: [row] },
      () => <ExceptionCards projectId={PROJECT_ID} now={NOW} />,
    );
  }

  it('offers a failed task’s three presses: retry it, open the run, or stop it', () => {
    const html = card(item());

    expect(html).toContain('Retry');
    expect(html).toContain('Open task session');
    expect(html).toContain('Cancel task');
  });

  it('sends an escalated item back to its coordinator rather than retrying its work', () => {
    const html = card(ESCALATED);

    expect(html).toContain('Ask the coordinator again');
    // The task session is "Fix it myself" on the owner exception card (board ② 2).
    expect(html).toContain('Fix it myself');
    expect(html).toContain('Cancel task');
    // The work is the coordinator's to run again (§4.7) — the owner's press is to ask, which is
    // why the server lists no RETRY on an item it escalated.
    expect(html).not.toContain('Retry');
  });

  it('sends an escalated merge-into-main failure back to its coordinator, beside the merge card', () => {
    const html = card(ESCALATED_MERGE_CHECK);

    expect(html).toContain('Now yours — the coordinator didn’t get to it');
    expect(html).toContain('Ask the coordinator again');
    expect(html).toContain('href="#promotion-3fFMHLbE7JTsr3vHFOzIDM"');
    // About the candidate and no task: nothing here runs, opens or stops one.
    expect(html).not.toContain('Retry');
    expect(html).not.toContain('Open task session');
    expect(html).not.toContain('Cancel task');
  });

  it('leaves a merge approval to its own card, with no way back to the coordinator', () => {
    // The merge card is the owner's to decide, and drawn by `ProjectPromotionCard`: the exception
    // cards draw nothing for it, beside an escalated failure of the same candidate that they do draw.
    const html = paint(
      { needsYou: [PROMOTION, ESCALATED_MERGE_CHECK], withCoordinator: [] },
      () => <ExceptionCards projectId={PROJECT_ID} now={NOW} />,
    );

    expect(html).not.toContain('Approve merge to main');
    expect(html.match(/Ask the coordinator again/g) ?? []).toHaveLength(1);
  });

  it('leaves out a press this row carries no target for', () => {
    // An item whose task is gone — no `taskId` to run or stop. It is still readable, and the two
    // presses that need a task are not drawn rather than drawn dead.
    const orphan = item({ taskId: null, sessionId: null });

    expect(card(orphan)).not.toContain('Retry');
    expect(card(orphan)).not.toContain('Cancel task');
  });
});

/** The weight a press is drawn in, which is the whole of what mock 7 changes: the press the card is
 *  asking for, the other way to take that step, or one of the doors that only look or only stop. */
type Weight = 'primary' | 'secondary' | 'link';

/** A card's action row, in the order the card draws it, each press with the weight it is drawn in.
 *
 *  Read off the variant the press wears — the solid button, the outlined button, or the link the two
 *  doors that neither lead nor write were demoted to (mock 7, 方案 B). An `<a>` is a way in, which is
 *  a link wherever it is drawn; a press wearing none of the three is one this test cannot read, and
 *  says so rather than being taken for a link.
 */
function actionRow(html: string): { label: string; weight: Weight }[] {
  const row = new DOMParser()
    .parseFromString(html, 'text/html')
    .querySelector('.project-open-item-actions');
  expect(row, 'the card draws an action row').not.toBeNull();
  return Array.from(row!.querySelectorAll(':scope > .project-open-item-door')).map((door) => {
    const press = door.querySelector<HTMLElement>('button, a');
    expect(press, `a door has a press: ${door.outerHTML}`).not.toBeNull();
    const variant = press!.className.match(/orbit-button-(primary|default|link)\b/)?.[1];
    const weight: Weight | null =
      press!.tagName === 'A' || variant === 'link'
        ? 'link'
        : variant === 'primary'
          ? 'primary'
          : variant === 'default'
            ? 'secondary'
            : null;
    expect(weight, `a press in one of the three weights: ${door.outerHTML}`).not.toBeNull();
    return { label: press!.textContent?.trim() ?? '', weight: weight as Weight };
  });
}

/** The owner exception card's presses, by the group it draws them in (board
 *  owner-exception-who-fixes ②): the coordinator row, the You row, and "Already settled?". */
function whoFixesPresses(html: string): Record<'coordinator' | 'you' | 'settled', { label: string; weight: Weight }[]> {
  const doc = new DOMParser().parseFromString(html, 'text/html');
  const read = (el: Element | null) =>
    Array.from(el?.querySelectorAll<HTMLElement>('button, a') ?? []).map((press) => {
      const variant = press.className.match(/orbit-button-(primary|default|link)\b/)?.[1];
      const weight: Weight = press.tagName === 'A' || variant === 'link'
        ? 'link'
        : variant === 'primary' ? 'primary' : 'secondary';
      return { label: press.textContent?.trim() ?? '', weight };
    });
  return {
    coordinator: read(doc.querySelector('[data-who="coordinator"]')),
    you: read(doc.querySelector('[data-who="you"]')),
    settled: read(doc.querySelector('.project-open-item-settled')),
  };
}

/**
 * The action row's three weights (mock 7, 方案 B): four equal buttons became the press this kind of
 * exception is asking for, the other way to take the same step, and — behind both — the two doors
 * that only look and only stop, demoted to text links.
 *
 * What each card leads with is the mock's rule 1: the next step for THAT kind, taken from the doors
 * the server lists for it and never from a door this build invented; the alternative is the same
 * step taken another way. Rule 2 is the demotion: `Open coordinator` and `Cancel task` are both
 * still there, and `Cancel task` still asks before it writes.
 */
describe('the exception card’s action row', () => {
  function card(row: ProjectOpenItemRow): string {
    return paint(
      row.assignee === 'OWNER'
        ? { needsYou: [row], withCoordinator: [] }
        : { needsYou: [], withCoordinator: [row] },
      () => <ExceptionCards projectId={PROJECT_ID} now={NOW} />,
    );
  }

  it('draws an escalated card as who fixes it — the coordinator, you — and the two endings apart', () => {
    // Board owner-exception-who-fixes ②: the way back to the coordinator leads its row, the way onto
    // the run is "Fix it myself" in the owner's row, and both endings are links under "Already
    // settled?".
    expect(whoFixesPresses(card(ESCALATED))).toEqual({
      coordinator: [{ label: 'Ask the coordinator again', weight: 'primary' }],
      you: [{ label: 'Fix it myself', weight: 'secondary' }],
      settled: [
        { label: 'Mark as handled', weight: 'link' },
        { label: 'Cancel task', weight: 'link' },
      ],
    });
  });

  it('leads an escalated merge-into-main failure with the way back to the coordinator', () => {
    // No task to open or stop: the press is the hand-back, the merge card is the owner's way in, and
    // the owner's own "handled" is the ending.
    expect(whoFixesPresses(card(ESCALATED_MERGE_CHECK))).toEqual({
      coordinator: [{ label: 'Ask the coordinator again', weight: 'primary' }],
      you: [{ label: 'Review', weight: 'link' }],
      settled: [{ label: 'Mark as handled', weight: 'link' }],
    });
  });

  it('leads a conflict with the way onto the branch, and draws no Retry under it', () => {
    // Rule 1 of the mock: a conflict wants the branch fixed, so the way onto it leads. The heavier
    // step behind it is not drawn: the server refuses a rerun for a conflict, so a conflict's cell
    // lists none and the card cannot come to offer a press no door answers.
    expect(actionRow(card(CONFLICT))).toEqual([
      { label: 'Open task session', weight: 'primary' },
      { label: 'Open coordinator', weight: 'link' },
      { label: 'Cancel task', weight: 'link' },
    ]);
  });

  it('leads a failed check with the way onto the branch, Retry as the alternative', () => {
    // A failed combined-tree check is the same step, but its cell does hold the rerun door: the
    // way onto the branch leads and Retry — the heavier step, a whole new run — is the way to take
    // the same step differently. Neither of these is the server's first door: `Open coordinator` is.
    expect(actionRow(card(CHECK_FAILED))).toEqual([
      { label: 'Open task session', weight: 'primary' },
      { label: 'Retry', weight: 'secondary' },
      { label: 'Open coordinator', weight: 'link' },
      { label: 'Cancel task', weight: 'link' },
    ]);
  });

  it('leads a failed task with Retry, and the run as the alternative', () => {
    // The one kind whose next step is another run (mock 7 ③): the press and its alternative swap,
    // and the two doors behind them are the same two links.
    expect(actionRow(card(item()))).toEqual([
      { label: 'Retry', weight: 'primary' },
      { label: 'Open task session', weight: 'secondary' },
      { label: 'Open coordinator', weight: 'link' },
      { label: 'Cancel task', weight: 'link' },
    ]);
  });

  it('says what Retry re-runs: the task itself on a failed task, the landing otherwise', () => {
    // Three doors wear the one word: the consequence line under it is what tells a reader which
    // step they are taking, so a failed task's press may not say an integration attempt is queued
    // when what it does is run the task again (`taskFailureDoors`).
    const runAgain = card(item());
    expect(runAgain).toContain(TASK_RUN_AGAIN_CONSEQUENCE);
    expect(runAgain).not.toContain(ACTION_CONSEQUENCES.RETRY);

    const landing = card(CHECK_FAILED);
    expect(landing).toContain(ACTION_CONSEQUENCES.RETRY);
    expect(landing).not.toContain(TASK_RUN_AGAIN_CONSEQUENCE);

    const check = card(item({
      kind: 'INTEGRATION_CHECK_FAILED',
      promotionId: '34Y7UuNN81bhgBOdQTtcp',
      actions: ['ASK_COORDINATOR_AGAIN', 'RETRY', 'REVIEW'],
    }));
    expect(check).toContain(PROMOTION_RETRY_CONSEQUENCE);
  });

  it('asks for the reason from the row’s link, and sends nothing without one', async () => {
    // The ending 方案 B demotes is still the press: a quiet link nobody could press would be an
    // ending nobody could make, which is the one thing this door exists for. Mounted rather than
    // painted, because what it does when pressed is the whole of the assertion.
    let open: ProjectOpenItemRow[] = [ESCALATED];
    apiMock.mockImplementation(async (path: string) => {
      if (String(path).endsWith('/open-items')) return { needsYou: open, withCoordinator: [] };
      open = [];
      return { itemId: ESCALATED.itemId, state: 'RESOLVED', resolution: 'HANDLED' };
    });
    await mount(
      <MemoryRouter>
        <QueryClientProvider client={client({ needsYou: [ESCALATED], withCoordinator: [] })}>
          <ExceptionCards projectId={PROJECT_ID} now={NOW} />
        </QueryClientProvider>
      </MemoryRouter>,
    );
    await settle();

    const press = button('Mark as handled');
    expect(press?.className).toContain('orbit-button-link');

    await act(async () => press!.click());
    await settle();
    expect(
      document.body.querySelector<HTMLElement>('[role="dialog"]'),
      'the press opens the dialog that asks for the reason',
    ).not.toBeNull();

    // Empty is not a reason — the server requires one (`ResolveOpenItemDto.note`) — so the press
    // sends nothing. Read off the requests rather than off the button's own disabled state.
    const ok = await buttonAppears('Mark as handled', 2);
    await act(async () => ok!.click());
    await settle();
    expect(apiMock.mock.calls.filter(([, options]) => options?.method === 'POST')).toEqual([]);
  });

  it('draws no ending on a card that is neither the owner’s nor one of the three exceptions', () => {
    // The negative control. An integration error is not one of the three kinds the mock gives a next
    // step to, and the coordinator has it rather than the owner: the row is therefore the doors the
    // server listed in the server's own order, and the ending only the owner may make is not drawn.
    const error = item({
      itemId: '5bQpWm2rT8vXkAeNcJ4ZhL',
      kind: 'INTEGRATION_ERROR',
      title: 'Integration error: the integration job ended with a code Orbit cannot read',
      facts: facts({ errorCode: 'INTEGRATION_REPOSITORY_UNKNOWN' }),
    });
    const html = card(error);

    expect(html).toContain('Integration error');
    expect(actionRow(html)).toEqual([
      { label: 'Open task session', weight: 'primary' },
      { label: 'Retry', weight: 'secondary' },
      { label: 'Open coordinator', weight: 'link' },
      { label: 'Cancel task', weight: 'link' },
    ]);
    expect(html).not.toContain('Mark as handled');

    // And it is the ASSIGNEE that withholds it, not the kind: the same item once it is the owner's
    // carries the ending, which is what makes the absence above about who has it.
    expect(card({ ...error, assignee: 'OWNER' })).toContain('Mark as handled');
  });
});

describe('T10 required actions and current-candidate doors', () => {
  it('puts requiredAction first, follows primaryAction, and explains every door', () => {
    const row = item({
      assignee: 'OWNER',
      assigneeReason: 'ESCALATED',
      requiredAction: 'Nothing on the project branch reaches main until this check passes — re-run it or ask the coordinator to fix it.',
      primaryAction: 'ASK_COORDINATOR_AGAIN',
      actions: ['OPEN_TASK_SESSION', 'ASK_COORDINATOR_AGAIN'],
      handledBy: [{ taskId: '34Y7Utvsd47A14DjMzIzD', title: 'repair the combined tree', state: 'OPEN' }],
    });
    const html = paint(
      { needsYou: [row], withCoordinator: [] },
      () => <ExceptionCards projectId={PROJECT_ID} now={NOW} />,
    );
    const parsed = new DOMParser().parseFromString(html, 'text/html');
    const body = parsed.querySelector('.project-open-item-body')!;
    // The owner exception card (board owner-exception-who-fixes ②) says what to do as "Who fixes
    // it?" rather than as the server's sentence, and still says the coordinator is fixing it.
    expect(body.querySelector('.project-open-item-required-action')).toBeNull();
    expect(body.querySelector('.project-open-item-handled-by')?.textContent).toContain('repair the combined tree');
    expect(body.querySelector('[data-who="coordinator"] .orbit-button-primary')?.textContent).toContain('Ask the coordinator again');
    expect(body.querySelectorAll('.project-open-item-consequence').length).toBeGreaterThanOrEqual(2);
    expect(ACTION_CONSEQUENCES.MARK_HANDLED).toContain('reason');
  });

  it('a coordinator item with a live repair says so once, links the task, and asks nothing', () => {
    const fixing = (state: string) => item({
      kind: 'INTEGRATION_CONFLICT',
      assignee: 'COORDINATOR',
      requiredAction: 'A repair task is already handling this item — let it finish or open the task to see what it needs.',
      primaryAction: 'REVIEW',
      actions: ['REVIEW', 'OPEN_LANDING'],
      landingSessionId: '34Y7Utvsd47A14DjMzIzE',
      facts: facts({ targetRef: 'refs/heads/main', targetSha: '928ed7e0000', nothingLanded: true, files: ['docs/api-reference.md'] }),
      handledBy: [{ taskId: '34Y7Utvsd47A14DjMzIzD', title: 'regenerate api-reference.md', state }],
    });
    const draw = (row: ProjectOpenItemRow) => new DOMParser().parseFromString(paint(
      { needsYou: [], withCoordinator: [row] },
      () => <ExceptionCards projectId={PROJECT_ID} now={NOW} />,
    ), 'text/html');

    const live = draw(fixing('IN_PROGRESS'));
    expect(live.querySelector('.project-open-item-state')?.textContent).toBe(FIXING_TAG);
    // The server's sentence and the old handled-by line are one line now, with the task a link.
    expect(live.querySelector('.project-open-item-required-action')).toBeNull();
    expect(live.querySelector('.project-open-item-handled-by')).toBeNull();
    const link = live.querySelector('.project-open-item-fixing a');
    expect(link?.textContent).toContain('regenerate api-reference.md');
    expect(link?.getAttribute('href')).toContain('/tasks/');
    // No press is the reader's next step while it is being fixed: every door is a quiet link.
    expect(live.querySelector('.orbit-button-primary, .project-open-item-action.is-primary')).toBeNull();
    expect(live.querySelector('.project-open-item-quiet-row')).not.toBeNull();
    expect(live.querySelectorAll('.project-open-item-consequence')).toHaveLength(0);
    expect(live.body.textContent).toContain('main at 928ed7e');
    expect(live.body.textContent).not.toContain('refs/heads/main');

    // Once the repair ended, the card is the plain one again: the sentence and a leading press.
    const ended = draw(fixing('DONE'));
    expect(ended.querySelector('.project-open-item-fixing')).toBeNull();
    expect(ended.querySelector('.project-open-item-required-action')).not.toBeNull();
    expect(ended.querySelectorAll('.project-open-item-consequence')).toHaveLength(0);
  });

  it('only draws Review for the candidate mounted beside the row', () => {
    const row = item({
      kind: 'DELIVERY_REVIEW',
      promotionId: '34Y7UuNN81bhgBOdQTtcp',
      actions: ['REVIEW'],
      requiredAction: 'Review the delivery before it is accepted.',
    });
    const render = (currentPromotionId: string | null) => renderToStaticMarkup(
      <MemoryRouter>
        <ItemAsCard projectId={PROJECT_ID} row={row} now={NOW} currentPromotionId={currentPromotionId} />
      </MemoryRouter>,
    );
    expect(render('34Y7UuNN81bhgBOdQTtcp')).toContain('Review');
    expect(render('34ZK1ab2Cd3Ef4Gh5Ij6Kl')).not.toContain('href="#promotion-34Y7UuNN81bhgBOdQTtcp"');
  });

  it('uses the two owner integration retry routes', async () => {
    apiMock.mockResolvedValue({});
    const qc = client({ needsYou: [], withCoordinator: [] });
    await retryTaskMutationOptions(qc, PROJECT_ID, item().taskId!).mutationFn({ reason: 'fix it' });
    await retryPromotionMutationOptions(qc, PROJECT_ID, '34Y7UuNN81bhgBOdQTtcp').mutationFn({ reason: 're-check it' });
    expect(apiMock.mock.calls).toContainEqual([
      `/projects/${PROJECT_ID}/tasks/${item().taskId}/integration/retry`,
      { method: 'POST', body: { reason: 'fix it' } },
    ]);
    expect(apiMock.mock.calls).toContainEqual([
      `/projects/${PROJECT_ID}/promotions/34Y7UuNN81bhgBOdQTtcp/integration/retry`,
      { method: 'POST', body: { reason: 're-check it' } },
    ]);
  });

  it('draws the owner’s re-check on a candidate with no task to run', () => {
    // The shape the incident opened: the combined-tree check failed on a merge, so the item carries
    // a candidate and no task at all (promotion_id 有、task_id 空). The server still lists RETRY —
    // the owner's promotion door (`open-item-doors.ts` integration-retry-promotion) — and the card
    // must draw it rather than a press that needs a task the row does not have.
    const row = item({
      assignee: 'OWNER',
      assigneeReason: 'ESCALATED',
      taskId: null,
      sessionId: null,
      promotionId: '34Y7UuNN81bhgBOdQTtcp',
      actions: ['ASK_COORDINATOR_AGAIN', 'RETRY', 'REVIEW'],
      requiredAction: 'Nothing on the project branch reaches main until this check passes.',
    });
    const html = paint(
      { needsYou: [row], withCoordinator: [] },
      () => <ExceptionCards projectId={PROJECT_ID} now={NOW} />,
    );
    expect(whoFixesPresses(html)).toEqual({
      coordinator: [
        { label: 'Ask the coordinator again', weight: 'primary' },
        { label: 'or Chat about this first', weight: 'link' },
      ],
      you: [
        { label: RERUN_CHECK_ACTION_LABEL, weight: 'secondary' },
        { label: 'Review', weight: 'link' },
      ],
      settled: [{ label: 'Mark as handled', weight: 'link' }],
    });
    // The re-check states its own consequence, not the landing rerun's.
    expect(html).toContain(PROMOTION_RETRY_CONSEQUENCE);
  });
});

describe('CoordinatorProgressRows — wake-ups and the day’s self-started turns', () => {
  function rows(
    wakeups: CoordinatorWakeups,
    fuse: CoordinatorFuseUsage,
  ): string {
    return renderToStaticMarkup(
      <CoordinatorProgressRows wakeups={wakeups} fuse={fuse} now={NOW} />,
    );
  }

  /** What a reader reads, with the elements that colour it taken away: the state word is its own
   *  span so that a returned delivery can be amber, and a sentence is still one sentence. */
  function text(html: string): string {
    return html.replace(/<[^>]*>/g, '');
  }

  it('renders wake-up delivery and self-started usage on the coordinator card', () => {
    const html = rows(
      { state: 'DELIVERED', at: at(4 * MINUTE) },
      { selfStartedToday: 6, limit: 30, paused: false, episodeId: null },
    );

    expect(html).toContain('Wake-ups');
    expect(html).toContain('delivered');
    expect(html).toContain('last 4m ago');
    expect(html).toContain('Self-started today');
    expect(html).toContain('6 of 30');
    // The meter is the same number seen as a proportion, and it is bounded by the limit.
    expect(html).toContain('width:20%');
  });

  it('tells a queued wake-up from one that was handed back, and from none at all', () => {
    expect(text(rows(
      { state: 'QUEUED', at: at(90 * 1000) },
      { selfStartedToday: 0, limit: 30, paused: false, episodeId: null },
    ))).toContain('queued · 1m ago');

    const returned = rows(
      { state: 'RETURNED', at: at(12 * MINUTE) },
      { selfStartedToday: 0, limit: 30, paused: false, episodeId: null },
    );
    expect(text(returned)).toContain('returned · 12m ago');
    // The one of the four where a delivery did not happen is the one that is marked.
    expect(returned).toContain('is-returned');

    expect(text(rows(
      { state: 'NONE', at: null },
      { selfStartedToday: 0, limit: 30, paused: false, episodeId: null },
    ))).toContain('none yet');
  });

  it('says paused rather than a proportion while the fuse is open', () => {
    const html = rows(
      { state: 'DELIVERED', at: at(4 * MINUTE) },
      { selfStartedToday: 31, limit: 30, paused: true, episodeId: '5Grmtl4G1LatjDDEmX492i' },
    );
    expect(text(html)).toContain('31 of 30 · paused');
    // Bounded at the limit: a bar past its end would be a bar nobody can read a number off.
    expect(html).toContain('width:100%');
  });

  it('says a limit nobody set is no limit rather than drawing a full meter', () => {
    const html = rows(
      { state: 'NONE', at: null },
      { selfStartedToday: 12, limit: null, paused: false, episodeId: null },
    );
    expect(text(html)).toContain('12 · no limit');
    expect(html).not.toContain('project-coordinator-meter');
  });
});

let root: Root | null = null;
let container: HTMLElement | null = null;

beforeEach(() => {
  // The reason field the owner types into grows with its text, which it measures with a
  // ResizeObserver jsdom lacks — the same stub the blockers dialog's own suite carries.
  vi.stubGlobal('ResizeObserver', class {
    observe() {}
    unobserve() {}
    disconnect() {}
  });
  vi.stubGlobal('matchMedia', (query: string) => ({
    matches: false,
    media: query,
    onchange: null,
    addListener: () => {},
    removeListener: () => {},
    addEventListener: () => {},
    removeEventListener: () => {},
    dispatchEvent: () => false,
  }));
});

afterEach(async () => {
  const mounted = root;
  root = null;
  if (mounted) await act(async () => mounted.unmount());
  container?.remove();
  container = null;
  document.body.innerHTML = '';
  apiMock.mockReset();
  vi.unstubAllGlobals();
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = false;
});

async function mount(ui: JSX.Element): Promise<void> {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  const node = document.createElement('div');
  document.body.appendChild(node);
  container = node;
  const next = createRoot(node);
  root = next;
  await act(async () => next.render(ui));
}

async function settle(): Promise<void> {
  for (let turn = 0; turn < 10; turn += 1) {
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 0));
    });
  }
}

function button(label: string): HTMLButtonElement | undefined {
  return Array.from(document.querySelectorAll('button')).find(
    (candidate) => candidate.textContent?.trim() === label,
  ) as HTMLButtonElement | undefined;
}

/** The `atLeast`-th button wearing this label, once there are that many — what a dialog needs when
 *  its own button repeats the label of the press that opened it. Bounded, and it waits for the
 *  document rather than for a fixed number of turns, which is what an animation frame or two of
 *  portal mounting costs on a machine that is busy. */
async function buttonAppears(label: string, atLeast: number): Promise<HTMLButtonElement | undefined> {
  const found = (): HTMLButtonElement[] =>
    Array.from(document.querySelectorAll('button')).filter(
      (candidate) => candidate.textContent?.trim() === label,
    ) as HTMLButtonElement[];
  for (let turn = 0; turn < 50; turn += 1) {
    const buttons = found();
    if (buttons.length >= atLeast) return buttons.at(-1);
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 10));
    });
  }
  return undefined;
}

describe('FusePauseCard — resuming', () => {
  it('resumes through the project’s own fuse door and re-reads the items', async () => {
    // Routed by path: a blanket mock answers the items read with the resume receipt, and the card
    // under test disappears before it can be pressed.
    apiMock.mockImplementation(async (path: string) =>
      path.endsWith('/open-items')
        ? { needsYou: [PAUSED], withCoordinator: [] }
        : { episodeId: PAUSED.fuseEpisodeId, resumedAt: at(0) });
    const qc = client({ needsYou: [PAUSED], withCoordinator: [] });
    await mount(
      <MemoryRouter>
        <QueryClientProvider client={qc}>
          <ExceptionCards projectId={PROJECT_ID} now={NOW} />
        </QueryClientProvider>
      </MemoryRouter>,
    );
    await settle();

    const resume = button('Resume');
    expect(resume).toBeTruthy();
    await act(async () => resume!.click());
    await settle();

    expect(apiMock).toHaveBeenCalledWith(
      `/projects/${PROJECT_ID}/fuse/${PAUSED.fuseEpisodeId}/resume`,
      { method: 'POST', body: {} },
    );
  });
});

describe('the exception cards’ presses, through their doors', () => {
  /** A card, mounted, with one of its presses already made — the write each press reaches is what
   *  these are about, so the read that draws the card is stubbed and nothing else is. */
  async function press(
    items: { needsYou: ProjectOpenItemRow[]; withCoordinator: ProjectOpenItemRow[] },
    label: string,
  ): Promise<void> {
    apiMock.mockImplementation(async (path: string) =>
      String(path).endsWith('/open-items') ? items : {});
    const qc = client(items);
    await mount(
      <MemoryRouter>
        <QueryClientProvider client={qc}>
          <ExceptionCards projectId={PROJECT_ID} now={NOW} />
        </QueryClientProvider>
      </MemoryRouter>,
    );
    await settle();

    const trigger = button(label);
    expect(trigger).toBeTruthy();
    await act(async () => trigger!.click());
    await settle();
  }

  it('runs a failed task again through the owner’s own door, and sends no integration retry', async () => {
    await press({ needsYou: [], withCoordinator: [item()] }, 'Retry');

    // A failed task's Retry is the run-again door (`taskFailureDoors`): the owner's own route —
    // the one Run now presses — named by this press's own token. The integration retry would be
    // refused by design (the task is not DONE), which is the press this test replaced.
    expect(apiMock).toHaveBeenCalledWith(
      `/tasks/${item().taskId}/execute`,
      { method: 'POST', body: { triggerId: expect.any(String) } },
    );
    expect(apiMock.mock.calls.filter(([path]) => String(path).endsWith('/integration/retry')))
      .toEqual([]);
  });

  it('retries the landing of a failed integration through the owner integration door with a reason', async () => {
    await press({ needsYou: [], withCoordinator: [CHECK_FAILED] }, 'Retry');

    // An integration row is unchanged: its task is the one that failed to LAND, and the door that
    // queues another landing is the integration retry, carrying the required reason.
    expect(apiMock).toHaveBeenCalledWith(
      `/projects/${PROJECT_ID}/tasks/${CHECK_FAILED.taskId}/integration/retry`,
      { method: 'POST', body: { reason: expect.any(String) } },
    );
  });

  it('asks before it cancels a task, and answers with the status write', async () => {
    await press({ needsYou: [], withCoordinator: [item()] }, 'Cancel task');

    // The press alone asks. Nothing has been written while the question stands.
    expect(apiMock.mock.calls.filter(([, options]) => options?.method === 'PATCH')).toEqual([]);

    // The confirm is the last 'Cancel task' in the document: the card's press, then the modal's
    // own button, which the portal puts after it. Waited for rather than counted in turns — a
    // dialog mounts into its portal a tick or two after the press, and how many is not something
    // this test should be pinning on a loaded box.
    const confirm = await buttonAppears('Cancel task', 2);
    expect(confirm).toBeTruthy();
    await act(async () => confirm!.click());
    await settle();

    expect(apiMock).toHaveBeenCalledWith(
      `/tasks/${item().taskId}`,
      { method: 'PATCH', body: { status: 'CANCELLED' } },
    );
  });

  it('hands an escalated item back through the project’s own door', async () => {
    await press({ needsYou: [ESCALATED], withCoordinator: [] }, 'Ask the coordinator again');

    expect(apiMock).toHaveBeenCalledWith(
      `/projects/${PROJECT_ID}/open-items/${ESCALATED.itemId}/return-to-coordinator`,
      { method: 'POST', body: {} },
    );
  });

  it('hands an escalated merge-into-main failure back through the same door, by the item', async () => {
    await press({ needsYou: [PROMOTION, ESCALATED_MERGE_CHECK], withCoordinator: [] }, 'Ask the coordinator again');

    expect(apiMock).toHaveBeenCalledWith(
      `/projects/${PROJECT_ID}/open-items/${ESCALATED_MERGE_CHECK.itemId}/return-to-coordinator`,
      { method: 'POST', body: {} },
    );
    // Only the item was handed back: nothing was written about the merge it is about.
    expect(apiMock.mock.calls.filter(([, options]) => options?.method === 'POST')).toHaveLength(1);
  });
});

/**
 * §4.7's "标记已处理", pressed by the owner on an exception nobody else can end: work that landed by
 * hand leaves the platform no fact to read, so the item says "this did not land" and goes on saying
 * it until a person closes it with the reason they know and the platform does not.
 */
describe('an owner marking an exception handled', () => {
  const PRESS = 'Mark as handled';

  async function click(target: HTMLElement): Promise<void> {
    await act(async () => {
      target.dispatchEvent(new MouseEvent('click', { bubbles: true }));
    });
    await settle();
  }

  async function type(field: HTMLTextAreaElement, value: string): Promise<void> {
    const setter = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')?.set;
    await act(async () => {
      setter?.call(field, value);
      field.dispatchEvent(new Event('input', { bubbles: true }));
    });
  }

  /**
   * One owner-assigned exception, mounted, against a read that answers with it until the resolve
   * door has taken it — an item leaves the rail because the server stops serving the row, which is
   * what this whole module is built on.
   */
  async function mountOwnerCard(): Promise<void> {
    let open: ProjectOpenItemRow[] = [ESCALATED];
    apiMock.mockImplementation(async (path: string) => {
      if (!String(path).endsWith('/open-items')) {
        open = [];
        return { itemId: ESCALATED.itemId, state: 'RESOLVED', resolution: 'HANDLED' };
      }
      return { needsYou: open, withCoordinator: [] };
    });
    const qc = client({ needsYou: [ESCALATED], withCoordinator: [] });
    await mount(
      <MemoryRouter>
        <QueryClientProvider client={qc}>
          <ExceptionCards projectId={PROJECT_ID} now={NOW} />
        </QueryClientProvider>
      </MemoryRouter>,
    );
    await settle();
  }

  /** The card's own press, and the dialog it opens, with the reason typed when one is given. */
  async function openDialog(reason?: string): Promise<HTMLElement> {
    const trigger = button(PRESS);
    expect(trigger).toBeTruthy();
    await click(trigger!);

    const dialog = document.body.querySelector<HTMLElement>('[role="dialog"]');
    expect(dialog).not.toBeNull();
    const field = dialog!.querySelector<HTMLTextAreaElement>('textarea');
    expect(field).not.toBeNull();
    if (reason !== undefined) await type(field!, reason);
    return dialog!;
  }

  /** The dialog's own press: the second button wearing the label, after the card's own. */
  async function confirm(): Promise<HTMLButtonElement | undefined> {
    return buttonAppears(PRESS, 2);
  }

  it('sends the reason to the item’s own resolve door', async () => {
    await mountOwnerCard();
    const reason = '09-21 手工 rebase 到 main，patch-id 逐条核过；这 3 个文件的冲突就是那次重放。';
    await openDialog(reason);
    const ok = await confirm();
    expect(ok?.disabled).toBe(false);
    await click(ok!);

    expect(apiMock).toHaveBeenCalledWith(
      `/projects/${PROJECT_ID}/open-items/${ESCALATED.itemId}/resolve`,
      { method: 'POST', body: { note: reason } },
    );
  });

  it('sends nothing while the reason is empty', async () => {
    await mountOwnerCard();
    await openDialog();
    expect((await confirm())?.disabled).toBe(true);

    // Whitespace is not a reason either: the server trims the note before it judges it, so this
    // press is refused here rather than sent off to be refused there.
    await type(document.body.querySelector<HTMLTextAreaElement>('textarea')!, '   ');
    const ok = await confirm();
    expect(ok?.disabled).toBe(true);
    await click(ok!);

    expect(apiMock.mock.calls.filter(([, options]) => options?.method === 'POST')).toEqual([]);
  });

  it('draws the item no more once the door has taken it', async () => {
    await mountOwnerCard();
    expect(document.getElementById(`open-item-${ESCALATED.itemId}`)).not.toBeNull();

    await openDialog('hand-rebased onto main on 09-21');
    await click((await confirm())!);
    await settle();

    expect(document.getElementById(`open-item-${ESCALATED.itemId}`)).toBeNull();
  });
});

/**
 * §4.6 X-E5 at the owner's card (board v4 06 c): the heading says how long the claim has been
 * silent, Abandon is the lead press, Open landing is the way to read the attempt, and each door
 * says its consequence — J12's push fact among them.
 */
describe('the X-E5 card — a landing whose runner stopped reporting', () => {
  const LANDING = '0195c0de-0000-7000-8000-00000000b001';
  const landingHref = `/sessions/${encodeId(LANDING)}`;
  // The item opened two minutes ago, on a claim that last reported 29 minutes ago: 27 minutes of
  // silence, which is the number the heading is about.
  const lease = (over: Partial<NonNullable<ProjectOpenItemRow['lease']>> = {}) => ({
    lastReportAt: at(29 * MINUTE), leaseExpiredAt: at(19 * MINUTE), jobKind: 'LAND_TASK',
    generation: 2, phase: 'REBASE', step: null, claimGeneration: 1, round: null, checkCount: null,
    runner: 'workstation-gpu', progressProtocol: 'v2', pushReported: false,
    ...over,
  });
  const XE5 = item({
    itemId: '6LeAsEExpIrEd00000001',
    kind: 'LANDING_LEASE_EXPIRED',
    title: 'No word from the runner: 维护每日轮数上限在服务端路径上没生效',
    detailLine: 'No report from runner workstation-gpu since 2026-10-19 14:35 UTC.',
    assignee: 'OWNER',
    assigneeReason: 'ESCALATED',
    waitingSince: at(2 * MINUTE),
    escalateAt: null,
    escalatedAt: at(2 * MINUTE),
    sessionId: null,
    landingSessionId: LANDING,
    integrationJobId: 'job-xe5',
    delivery: { state: 'NOT_REQUIRED', sessionId: null, at: null },
    actions: ['ABANDON', 'OPEN_LANDING'],
    primaryAction: 'ABANDON',
    requiredAction: 'The runner stopped reporting; abandon this landing, or wait for the runner to come back.',
    facts: facts({ task: { id: 'task-xe5', title: '维护每日轮数上限在服务端路径上没生效' } }),
    lease: lease(),
  });
  const draw = (row: ProjectOpenItemRow): string => paint(
    { needsYou: [row], withCoordinator: [] },
    () => <ExceptionCards projectId={PROJECT_ID} now={NOW} />,
  );

  it('says how long the claim has been silent, and leads with Abandon', () => {
    const html = draw(XE5);
    // Not ESCALATED's "no one acted on this for 2m": X-E5 is escalated at birth, and the fact it
    // is about is the silence, counted from the last report.
    expect(html).toContain('Now yours — no report from the runner for 27m');
    expect(html).not.toContain('no one acted on this');
    expect(html).toContain('The runner stopped reporting; abandon this landing, or wait for the runner to come back.');
    const row = actionRow(html);
    expect(row[0]).toEqual({ label: 'Abandon', weight: 'primary' });
    // Then the way in, and — the owner's own ending — Mark as handled.
    expect(row.slice(1).map((door) => door.label)).toEqual(['Mark as handled']);
  });

  it('writes the push half of Abandon’s sentence by J12, from the claim’s own facts', () => {
    expect(draw(XE5))
      .toContain('Ends this attempt. Nothing was pushed, and nothing is queued again.');
    // A check never pushes, whatever its protocol says.
    expect(draw({ ...XE5, lease: lease({ jobKind: 'CHECK_PROMOTION', progressProtocol: null }) }))
      .toContain('Ends this attempt. Nothing was pushed, and nothing is queued again.');
    // A legacy claim reports only between steps: it may have been pushed.
    expect(draw({ ...XE5, lease: lease({ progressProtocol: null }) }))
      .toContain('Ends this attempt. It may have been pushed, and nothing is queued again.');
    // And a v2 claim that recorded a push proves nothing either way — say the cautious thing.
    expect(draw({ ...XE5, lease: lease({ pushReported: true }) }))
      .toContain('Ends this attempt. It may have been pushed, and nothing is queued again.');
  });

  it('draws the claim it is about in three rows, on the reader’s own clock', () => {
    const html = draw(XE5);
    // The landing that stopped, and which generation of its work.
    expect(html).toContain('>Landing</span><span class="criteria-decision-v">');
    expect(html).toContain('维护每日轮数上限在服务端路径上没生效 · generation 2');
    // The runner, its last report and the lease's expiry — local wall clock, the card's own.
    const row = html.slice(html.indexOf('>Runner</span>'));
    expect(row.slice(0, 260)).toContain('workstation-gpu · last report');
    expect(row.slice(0, 260)).toContain('lease expired');
    expect(row.slice(0, 260)).not.toContain('UTC');
    // The step, the claim and the round it was on.
    expect(html).toContain('rebasing · claim 1');
    // Which round of how many: the M is the job kind's most rounds per claim (§7.2 V6), never the
    // check's count — a task's landing is "of 3" with two checks, and with no check at all.
    expect(draw({ ...XE5, lease: lease({ phase: 'CHECK', round: 2, checkCount: 2 }) }))
      .toContain('checking · claim 1 · round 2 of 3');
    expect(draw({ ...XE5, lease: lease({ round: 1 }) })).toContain('rebasing · claim 1 · round 1 of 3<');
    // A merge check and a merge into main have one round per claim, and an unknown kind names no M.
    expect(draw({ ...XE5, lease: lease({ jobKind: 'CHECK_PROMOTION', phase: 'CHECK', round: 2, checkCount: 3 }) }))
      .toContain('checking · claim 1 · round 2<');
    expect(draw({ ...XE5, lease: lease({ jobKind: 'LAND_PROMOTION', phase: 'PUSH', round: 1, checkCount: 1 }) }))
      .toContain('pushing · claim 1 · round 1<');
    expect(draw({ ...XE5, lease: lease({ jobKind: null, round: 1, checkCount: 3 }) }))
      .toContain('rebasing · claim 1 · round 1<');
  });

  it('is closed by hand as well — the owner’s own ending, with its reason', () => {
    const row = actionRow(draw(XE5));
    expect(row.map((door) => door.label)).toContain('Mark as handled');
    expect(draw(XE5)).toContain('Only if you dealt with it yourself. Your reason goes on the record.');
  });

  it('says the wait alone in the footer — the item never waited for anybody', () => {
    expect(draw(XE5)).toContain('Owner: you · waiting 2m<');
    expect(draw(XE5)).not.toContain('came to the owner at');
  });

  it('keeps the older item’s sentence and no invented rows', () => {
    const old = { ...XE5, lease: null, facts: null } as ProjectOpenItemRow;
    const html = draw(old);
    // A row an older build opened: the sentence it always had, and none of the new rows.
    expect(html).toContain('No report from runner workstation-gpu since 2026-10-19 14:35 UTC.');
    expect(html).not.toContain('>Step</span>');
  });

  it('omits the retired landing action and its consequence', () => {
    const html = draw(XE5);
    expect(html).not.toContain('Open the landing: every attempt, step by step.');
    expect(html).not.toContain(`href="${landingHref}"`);
  });

  it('posts Abandon to the job’s own door', async () => {
    apiMock.mockImplementation(async (path: string) =>
      String(path).endsWith('/open-items') ? { needsYou: [XE5], withCoordinator: [] } : {});
    const qc = client({ needsYou: [XE5], withCoordinator: [] });
    await mount(
      <MemoryRouter>
        <QueryClientProvider client={qc}>
          <ExceptionCards projectId={PROJECT_ID} now={NOW} />
        </QueryClientProvider>
      </MemoryRouter>,
    );
    await settle();
    const abandon = button('Abandon');
    expect(abandon).toBeTruthy();
    await act(async () => abandon!.click());
    await settle();
    expect(apiMock).toHaveBeenCalledWith(
      `/projects/${PROJECT_ID}/integration/jobs/job-xe5/abandon`,
      { method: 'POST' },
    );
  });
});

/** §4.7/§2.9 LS6: an integration card gains Open landing at the END of its doors, and its lead is
 *  untouched — what the coordinator is handling is not re-weighed by a way to look. */
describe('an integration card’s Open landing', () => {
  const LANDING = '0195c0de-0000-7000-8000-00000000b002';

  it('keeps the task session as the lead action', () => {
    const withLanding = {
      ...CHECK_FAILED,
      landingSessionId: LANDING,
      actions: [...CHECK_FAILED.actions, 'OPEN_LANDING'],
    } as ProjectOpenItemRow;
    const row = actionRow(paint(
      { needsYou: [], withCoordinator: [withLanding] },
      () => <ExceptionCards projectId={PROJECT_ID} now={NOW} />,
    ));
    // A failed check leads with the way onto its branch, exactly as before.
    expect(row[0]!.label).toBe('Open task session');
    expect(row.map((door) => door.label)).not.toContain('Open landing');
  });

  it('draws no such door on a row that names no landing session', () => {
    const row = actionRow(paint(
      { needsYou: [], withCoordinator: [CHECK_FAILED] },
      () => <ExceptionCards projectId={PROJECT_ID} now={NOW} />,
    ));
    expect(row.map((door) => door.label)).not.toContain('Open landing');
  });
});
