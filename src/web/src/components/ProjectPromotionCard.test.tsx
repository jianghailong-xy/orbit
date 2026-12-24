// @vitest-environment jsdom
import { act, type JSX } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { renderToStaticMarkup } from 'react-dom/server';
import { MemoryRouter, Route, Routes, useLocation } from 'react-router-dom';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ProjectLandTask, ProjectOpenItemRow, ProjectPromotionView } from '@orbit/shared';
import {
  BLOCKERS_DECIDED_TOO,
  CANCEL_MERGE,
  IT_IS_YOURS,
  LET_THE_AGENT_PUSH_INSTEAD,
  MERGED_AUTOMATICALLY_HEADING,
  MERGE_TO_MAIN,
  MERGING,
  NOTHING_TO_DO,
  NOT_NOW,
  OPEN_COORDINATOR,
  RESOLVING,
  ProjectPromotion,
  ProjectPromotionCard,
  ProjectPromotionReceipt,
  MERGED_HEADING,
  BY_ORBIT,
  mergeTo,
  mergedAutomaticallyHeading,
  mergedHeading,
  promotionAsksBecauseMain,
  promotionItem,
  resolvingPress,
  type PromotionProjectView,
} from './ProjectPromotionCard';
import { ProjectMergeStrip } from './ProjectMergeStrip';
import { encodeId } from '../lib/idCodec';
import { SHORTCUT_HINT } from './CardHotkey';
import { CHAT_ABOUT_THIS } from '../lib/coordinatorChat';
import { ON_PASS_ASKS, ON_PASS_MERGES } from '../lib/projectMerge';
import { CriteriaDecisionCard, type PendingCriteriaDecisionRow } from './CriteriaDecisionCard';
import { FROM_ORBIT } from './ProjectProgressStatus';

/**
 * The card that asks the account owner to merge a project branch into main (mock 4,
 * `docs/mocks/project-progress/04-merge-to-main.html`; contract §3.3, §3.6, §7.5).
 *
 * The four states are one card, and each is a different question: A asks, B says it is happening
 * without you, C is a receipt, D says it cannot happen yet and who is on it. What each must say is
 * asserted here in the words the mock uses, and so is the one thing a card like this must never get
 * wrong — a press that cannot succeed is disabled rather than lit and refused.
 */

vi.mock('../api', () => ({ api: vi.fn() }));
const { api } = await import('../api');
const apiMock = vi.mocked(api);

const PROJECT_ID = '34ODoUKJGEsfbgcJDGS4q';
const PROMOTION_ID = '3fFMHLbE7JTsr3vHFOzIDM';
const SESSION_ID = '34OAa5LxnQ1JXpUOfN21W';
const NOW = Date.parse('2026-09-13T12:00:00.000Z');
const MINUTE = 60 * 1000;
const HOUR = 60 * MINUTE;

function at(msAgo: number): string {
  return new Date(NOW - msAgo).toISOString();
}

/** The tasks mock 4's Tasks row lists, in the order the row carries them (§3.6). */
const TASK_TITLES = [
  '后台作业不再阻塞 merge/commit，merge/commit 前也不驱逐 engine',
  'runner 发版重启杀掉 runner 托管作业：有的记成 drain_cap',
  'runner 托管作业在 session 结束路径上被杀仍无终态事件',
  'warmEngineTTL 改回 4 小时',
];

/** A candidate the checks passed on: state A, and the base every other state is a variation of. */
function promotion(over: Partial<ProjectPromotionView> = {}): ProjectPromotionView {
  return {
    promotionId: PROMOTION_ID,
    state: 'READY',
    sourceKind: 'PROJECT_BRANCH',
    sourceRef: 'project/bg-jobs',
    sourceSha: '58f3a4709c1f4c2c0b0a9a1f3d7e5b6c8d9e0f12',
    upstreamRef: 'main',
    commitsAhead: 7,
    filesChanged: 18,
    taskIds: [
      '34OEE9DwfWYjo3aRFuBgo',
      '34OEE9Ftd7jJEDjbB347f',
      '34OEE9JPCk5honx7CQZSm',
      '34OEE9TjocXaJeuD11UVz',
    ],
    tasks: [
      { taskId: '34OEE9DwfWYjo3aRFuBgo', title: TASK_TITLES[0]! },
      { taskId: '34OEE9Ftd7jJEDjbB347f', title: TASK_TITLES[1]! },
      { taskId: '34OEE9JPCk5honx7CQZSm', title: TASK_TITLES[2]! },
      { taskId: '34OEE9TjocXaJeuD11UVz', title: TASK_TITLES[3]! },
    ],
    checks: [
      {
        name: 'MERGE_CHECK',
        command: 'cd src/runner-go && go test -count=1 ./...',
        expectedExitCode: 0,
        exitCode: 0,
        timedOut: false,
        durationMs: 6 * MINUTE + 12 * 1000,
        outputTail: 'ok  	orbit/runner\n',
      },
    ],
    conflicts: [],
    upstreamShaChecked: '9a1b2c3d4e5f60718293a4b5c6d7e8f901234567',
    // Mock 4's `main` row: the branch absorbed main 12 minutes ago, with nothing conflicting.
    upstream: { syncedAt: at(12 * MINUTE), conflicts: false },
    landsTreeSha: '58f3a4700000000000000000000000000000abcd',
    landsAs: 'MERGE_COMMIT',
    askedAt: at(2 * HOUR + 10 * MINUTE),
    recheckedAt: null,
    recheck: null,
    decidedAt: null,
    merged: null,
    ...over,
  };
}

/** The project document the card reads its criteria tally and its open-task count from (M8). */
function project(over: Partial<PromotionProjectView> = {}): PromotionProjectView {
  return {
    acceptanceCriteriaItems: [
      { ordinal: 1, satisfied: true, landing: 'ON_INTEGRATION_LINE' },
      { ordinal: 2, satisfied: true, landing: 'ON_INTEGRATION_LINE' },
      { ordinal: 3, satisfied: true, landing: 'ON_INTEGRATION_LINE' },
      { ordinal: 4, satisfied: false },
      { ordinal: 5, satisfied: false },
      { ordinal: 6, satisfied: false },
    ],
    tasksByStatus: { OPEN: 3, DONE: 4 },
    ...over,
  };
}

/** The open item the blocked card reads who-has-it and when-it-escalates from (§4.8). */
function blockedItem(over: Partial<ProjectOpenItemRow> = {}): ProjectOpenItemRow {
  return {
    itemId: '4BLRNxGq7TOI1lIiOh4g1j',
    kind: 'INTEGRATION_CONFLICT',
    title: 'Merge conflict — project/bg-jobs cannot absorb main',
    detailLine: '2 files conflict with main · nothing landed',
    assignee: 'COORDINATOR',
    assigneeReason: 'DEFAULT',
    waitingSince: at(12 * MINUTE),
    escalateAt: new Date(NOW + 2 * HOUR).toISOString(),
    escalatedAt: null,
    taskId: null,
    sessionId: null,
    promotionId: PROMOTION_ID,
    fuseEpisodeId: null,
    delivery: { state: 'DELIVERED', sessionId: SESSION_ID, at: at(12 * MINUTE) },
    actions: ['OPEN_COORDINATOR'],
    question: null,
    // A conflict's payload would carry its files and its target; this card draws the item only for
    // the way in it offers, so the block is not what is under test here.
    facts: null,
    ...over,
  };
}

function client(): QueryClient {
  return new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
  });
}

function markup(ui: JSX.Element): string {
  return renderToStaticMarkup(
    <MemoryRouter>
      <QueryClientProvider client={client()}>{ui}</QueryClientProvider>
    </MemoryRouter>,
  );
}

function card(
  view: ProjectPromotionView,
  over: {
    /** Undefined: the project's items have not been read. Null: they have, and none holds it. */
    item?: ProjectOpenItemRow | null;
    project?: PromotionProjectView | null;
    /** The project's current landings, for state D's "who is in front of it" row. */
    landings?: ProjectLandTask[] | null;
  } = {},
): string {
  return markup(
    <ProjectPromotionCard
      projectId={PROJECT_ID}
      promotion={view}
      item={'item' in over ? over.item : null}
      project={over.project === undefined ? project() : over.project}
      landings={over.landings ?? null}
      now={NOW}
    />,
  );
}

describe('state A — the checks passed and it is waiting on you', () => {
  it('says what merging would bring into main, and that it is Orbit asking', () => {
    const html = card(promotion());
    expect(html).toContain('Merge project/bg-jobs into main?');
    expect(html).toContain(FROM_ORBIT);
    expect(html).toContain('project/bg-jobs');
    expect(html).toContain('7 commits ahead of main');
  });

  it('lists the tasks this merge would bring in, by title, in the row’s own order', () => {
    const html = card(promotion());
    expect(html).toContain('4 landed on the branch');
    for (const title of TASK_TITLES) {
      expect(html).toContain(title);
    }
    const positions = TASK_TITLES.map((title) => html.indexOf(title));
    expect(positions).toEqual([...positions].sort((a, b) => a - b));
  });

  it('says when the branch last absorbed main, and that nothing conflicted', () => {
    const html = card(promotion());
    expect(html).toContain('synced 12m ago');
    expect(html).toContain('no conflicts');
    expect(html).not.toContain('checked against');
  });

  it('falls back to the commit the check ran against when it has never absorbed main', () => {
    const html = card(promotion({ upstream: { syncedAt: null, conflicts: false } }));
    expect(html).toContain('checked against');
    expect(html).toContain('9a1b2c3');
    expect(html).toContain('no conflicts');
    expect(html).not.toContain('synced');
  });

  it('says the checks passed on the combined tree, with the command and what it took', () => {
    const html = card(promotion());
    expect(html).toContain('Passed on the combined tree');
    expect(html).toContain('cd src/runner-go &amp;&amp; go test -count=1 ./...');
    expect(html).toContain('6m 12s');
    expect(html).toContain('no conflicts');
  });

  it('says merging does not close the project, and how many criteria this branch met', () => {
    const html = card(promotion());
    expect(html).toContain('3 of 6 met on this branch');
    expect(html).toContain('merging does not close the project');
  });

  it('says exactly which tree lands and how', () => {
    const html = card(promotion());
    expect(html).toContain('exactly the tested tree');
    expect(html).toContain('58f3a47');
    expect(html).toContain('as a merge commit');
    expect(html).toContain('18 files');
  });

  it('offers both answers, neither of them disabled, and says how long it has asked', () => {
    const html = card(promotion());
    expect(html).toContain(MERGE_TO_MAIN);
    expect(html).toContain(NOT_NOW);
    expect(html).not.toContain('disabled');
    expect(html).toContain('asked 2h 10m ago');
  });

  it('lists the blockers merging would decide along with it (B5)', () => {
    const html = card(
      promotion(),
      {
        project: project({
          blockers: {
            open: [
              {
                id: '288WS8lN2ycrqaSCZtlscB',
                kind: 'AWAITING_USER_APPROVAL',
                owner: 'USER',
                severity: 'CRITICAL',
                requiredAction: 'decide whether to accept these files',
                subjectType: 'TASK',
                subjectId: '34OEE9Ftd7jJEDjbB347f',
                subjectTitle: 'blocker 可见、带理由解除、条件消失后自动解除',
                criterionOrdinal: 3,
                criterionRevision: 1,
                detail: { reason: 'OUTSIDE_DECLARED_SCOPE' },
                firstSeenAt: at(3 * HOUR),
                resolvedAt: null,
                resolvedBy: null,
                resolutionNote: null,
              },
            ],
          },
        }),
      },
    );
    expect(html).toContain('1 blocker open on the tasks this brings in');
    expect(html).toContain(BLOCKERS_DECIDED_TOO);
    expect(html).toContain('Changed files it didn’t declare');
    expect(html).toContain('blocker 可见、带理由解除、条件消失后自动解除');
  });

  it('leaves the blockers row out when none of them is on a task this brings in', () => {
    const html = card(
      promotion(),
      {
        project: project({
          blockers: {
            open: [
              {
                id: '5ZaG7YFZ2sECMxvIJKzpL8',
                kind: 'AWAITING_USER_APPROVAL',
                owner: 'USER',
                severity: 'CRITICAL',
                requiredAction: 'decide',
                subjectType: 'TASK',
                // A task this candidate does not carry.
                subjectId: '34RDG2wELFdz9UfJ3cRGV',
                subjectTitle: 'another task entirely',
                criterionOrdinal: null,
                criterionRevision: null,
                detail: {},
                firstSeenAt: at(3 * HOUR),
                resolvedAt: null,
                resolvedBy: null,
                resolutionNote: null,
              },
            ],
          },
        }),
      },
    );
    expect(html).not.toContain('open on the tasks this brings in');
  });

  it('says a fast-forward lands as one, for a task branch on a main-line project', () => {
    const html = card(promotion({ sourceKind: 'TASK_BRANCH', landsAs: 'FAST_FORWARD' }));
    expect(html).toContain('by fast-forward');
    expect(html).not.toContain('as a merge commit');
  });
});

describe('state B — you confirmed it and main moved since the check', () => {
  const rechecking = promotion({
    state: 'RECHECKING',
    execution: { state: 'RUNNING', phase: 'CHECK', startedAt: at(2 * MINUTE) },
    recheckedAt: at(2 * MINUTE),
    recheck: { upstreamMovedBy: 1, startedAt: at(2 * MINUTE), typicalMs: 6 * MINUTE + 12 * 1000 },
  });

  it('says how far main moved, and how long a check like this one takes', () => {
    const html = card(rechecking);
    expect(html).toContain('Re-checking project/bg-jobs before merging into main…');
    expect(html).toContain('main moved 1 commit since the check');
    expect(html).toContain('re-checking the combined tree');
    expect(html).toContain('(2m of ~6m)');
  });

  it('counts the commits main moved in the plural', () => {
    const html = card(promotion({
      ...rechecking,
      state: 'RECHECKING',
      recheckedAt: at(2 * MINUTE),
      recheck: { upstreamMovedBy: 3, startedAt: at(2 * MINUTE), typicalMs: 6 * MINUTE },
    }));
    expect(html).toContain('main moved 3 commits since the check');
  });

  it('says less rather than inventing a count or a typical the runner never reported', () => {
    const html = card(promotion({
      ...rechecking,
      state: 'RECHECKING',
      recheckedAt: at(2 * MINUTE),
      recheck: { upstreamMovedBy: null, startedAt: at(2 * MINUTE), typicalMs: null },
    }));
    expect(html).toContain('main moved since the check');
    expect(html).toContain('(2m so far)');
    expect(html).not.toContain('commit');
  });

  it('says there is nothing for you to do', () => {
    expect(card(rechecking)).toContain(NOTHING_TO_DO);
  });

  it('cannot be merged again, and can be called back', () => {
    const html = card(rechecking);
    expect(html).toContain('Re-checking…');
    expect(html).toContain(CANCEL_MERGE);
    // The one that says "it is happening" is the one that cannot be pressed.
    expect(html).toMatch(/<button[^>]*disabled[^>]*>(?:(?!<\/button>).)*Re-checking/);
    // State B is untouched by state D's readout: the press is still `Merging…`, and the mark is
    // still on the Status row rather than over the button.
    expect(html).toContain('promotion-spin');
    expect(html).not.toContain(RESOLVING);
  });

  it('draws a confirmed merge as running only when its runner has started', () => {
    const html = card(promotion({
      state: 'CONFIRMED', execution: { state: 'RUNNING', phase: 'VERIFY', startedAt: at(MINUTE) },
    }));
    expect(html).toContain('Merging project/bg-jobs into main…');
    expect(html).toContain(MERGING);
    expect(html).not.toContain('main moved since the check');
    expect(html).toContain('verifying the tested tree');
  });

  it('keeps a confirmed or rechecking merge queued until a runner claims it', () => {
    for (const state of ['CONFIRMED', 'RECHECKING'] as const) {
      const html = card(promotion({
        ...rechecking, state, execution: { state: 'QUEUED', phase: null, startedAt: at(MINUTE) },
      }));
      expect(html).toContain('Merge queued: project/bg-jobs into main');
      expect(html).toContain('confirmed — queued to merge into main');
      expect(html).not.toContain('promotion-spin');
      expect(html).not.toContain('re-checking the combined tree');
      expect(html).not.toContain(MERGING);
    }
  });

  it('does not invent execution when a server has no active job reading', () => {
    const html = card(promotion({ state: 'CONFIRMED' }));
    expect(html).toContain('Merge confirmed: project/bg-jobs into main');
    expect(html).toContain('waiting for merge execution');
    expect(html).not.toContain('promotion-spin');
    expect(html).not.toContain(MERGING);
  });

  it('stops describing an old re-check once the runner is pushing, and cannot cancel that push', () => {
    const html = card(promotion({
      ...rechecking, execution: { state: 'RUNNING', phase: 'PUSH', startedAt: at(MINUTE) },
    }));
    expect(html).toContain('publishing the tested tree to main');
    expect(html).not.toContain('re-checking the combined tree');
    expect(html).toMatch(/<button[^>]*disabled[^>]*>(?:(?!<\/button>).)*Cancel/);
  });
});

describe('state C — it merged, and the card is the receipt', () => {
  const merged = promotion({
    state: 'MERGED',
    merged: {
      sha: '324cf003a7b8c9d0e1f2a3b4c5d6e7f809a1b2c3',
      byUserId: '2p7QMFOwEGtL5oaTxZHihm',
      at: at(2 * MINUTE),
      automatic: false,
      revert: 'git revert -m 1 324cf003a7b8c9d0e1f2a3b4c5d6e7f809a1b2c3',
    },
  });

  it('is a receipt: the commit, who merged it and when', () => {
    const html = card(merged);
    expect(html).toContain('Merged into main');
    expect(html).toContain('324cf00');
    expect(html).toContain('merge of project/bg-jobs');
    expect(html).toContain('by you');
    expect(html).toContain('2m ago');
  });

  it('says what is on main now, and that the branch keeps going', () => {
    const html = card(merged);
    expect(html).toContain('4 tasks');
    expect(html).toContain('project/bg-jobs keeps going — 3 tasks still open');
  });

  it('asks for nothing: a receipt has no presses', () => {
    expect(card(merged)).not.toContain('<button');
  });

  it('only names criteria whose landing reading actually says on upstream', () => {
    const html = card(merged, { project: project({ acceptanceCriteriaItems: [
      { ordinal: 1, satisfied: true, landing: 'UNKNOWN' },
      { ordinal: 2, satisfied: true, landing: 'ON_INTEGRATION_LINE' },
      { ordinal: 3, satisfied: true, landing: 'LANDED' },
    ] }) });
    expect(html).toContain('criterion 3 show “on main”');
    expect(html).not.toContain('criteria 1, 2');
  });
});

/**
 * State C when nobody pressed Merge (§3.3 M-T11): the project integrates on a branch of its own and
 * the check was clean — so the platform merged it, and this receipt is the only place the owner
 * learns that it did. It has to say three things a pressed merge's receipt does not need to: that
 * Orbit made it, which commit is now on main, and how to take it back.
 */
describe('state C, merged by Orbit — the receipt says so and how to undo it', () => {
  const automatic = promotion({
    state: 'MERGED',
    merged: {
      sha: '324cf003a7b8c9d0e1f2a3b4c5d6e7f809a1b2c3',
      byUserId: null,
      at: at(2 * MINUTE),
      automatic: true,
      revert: 'git revert -m 1 324cf003a7b8c9d0e1f2a3b4c5d6e7f809a1b2c3',
    },
  });

  it('says it merged into main automatically, by Orbit — not by them', () => {
    const html = card(automatic);
    expect(html).toContain(MERGED_AUTOMATICALLY_HEADING);
    expect(BY_ORBIT).toBe('by Orbit');
    expect(html).toContain(`merge of project/bg-jobs · ${BY_ORBIT} · 2m ago`);
    expect(html).not.toContain('Automatic setting');
    expect(html).not.toContain('by you');
  });

  it('names the commit now on main and the one command that takes it back out', () => {
    const html = card(automatic);
    expect(html).toContain('324cf00');
    expect(html).toContain('Undo');
    expect(html).toContain('git revert -m 1 324cf003a7b8c9d0e1f2a3b4c5d6e7f809a1b2c3');
  });

  it('says the same where the conversation draws the record, and still asks for nothing', () => {
    const html = markup(<ProjectPromotionReceipt promotion={automatic} now={NOW} />);
    expect(html).toContain(MERGED_AUTOMATICALLY_HEADING);
    expect(html).toContain(BY_ORBIT);
    expect(html).toContain('git revert -m 1 324cf003a7b8c9d0e1f2a3b4c5d6e7f809a1b2c3');
    expect(html).not.toContain('<button');
  });

  it('leaves a pressed merge\'s receipt exactly as it was: by you, and no undo row', () => {
    const pressed = promotion({
      state: 'MERGED',
      merged: {
        sha: '324cf003a7b8c9d0e1f2a3b4c5d6e7f809a1b2c3',
        byUserId: '2p7QMFOwEGtL5oaTxZHihm',
        at: at(2 * MINUTE),
        automatic: false,
        revert: 'git revert -m 1 324cf003a7b8c9d0e1f2a3b4c5d6e7f809a1b2c3',
      },
    });
    const html = card(pressed);
    expect(html).toContain('✓ Merged into main<');
    expect(html).not.toContain(MERGED_AUTOMATICALLY_HEADING);
    expect(html).toContain('by you');
    expect(html).not.toContain('git revert');
  });
});

/**
 * The same state C as a record, drawn in the conversation at the moment it happened
 * (`WorkspaceView.promotionPlacement.test.tsx`): what it says is the merge's OWN, and the two rows
 * about where the branch stands now are the live card's business rather than the record's.
 */
describe('the record a merge leaves', () => {
  const merged = promotion({
    state: 'MERGED',
    merged: {
      sha: '324cf003a7b8c9d0e1f2a3b4c5d6e7f809a1b2c3',
      byUserId: '2p7QMFOwEGtL5oaTxZHihm',
      at: at(2 * MINUTE),
      automatic: false,
      revert: 'git revert -m 1 324cf003a7b8c9d0e1f2a3b4c5d6e7f809a1b2c3',
    },
  });

  it('says the commit it put on main, the branch it came from, and what it carried', () => {
    const html = markup(<ProjectPromotionReceipt promotion={merged} now={NOW} />);
    expect(html).toContain('Merged into main');
    expect(html).toContain('324cf00');
    expect(html).toContain('merge of project/bg-jobs');
    expect(html).toContain('2m ago');
    // How many tasks arrived on main — the count is the record's, and the names are the live card's
    // (`Now on main`), the same split state C already draws in the strip.
    expect(html).toContain('4 tasks');
    expect(html).toContain('project/bg-jobs keeps going');
  });

  it('reads no present tense into it, and asks for nothing', () => {
    const html = markup(<ProjectPromotionReceipt promotion={merged} now={NOW} />);
    // `project` is never handed to a record (the two rows the live card adds are readings of NOW,
    // and a record that re-reads the present says something different every time it is scrolled
    // past), so the tally and the open-task count are not on it.
    expect(html).not.toContain('of 6 met on this branch');
    expect(html).not.toContain('still open');
    expect(html).not.toContain('<button');
  });

  it('omits the landing link even when the round names a session', () => {
    const LANDING = '0195c0de-0000-7000-8000-00000000c001';
    const withLanding = markup(
      <ProjectPromotionReceipt promotion={{ ...merged, landingSessionId: LANDING }} now={NOW} />,
    );
    expect(withLanding).not.toContain('project-promotion-landing');
    expect(withLanding).not.toContain('Open landing ›');
    expect(withLanding).not.toContain(`/sessions/${encodeId(LANDING)}`);
    expect(markup(<ProjectPromotionReceipt promotion={merged} now={NOW} />))
      .not.toContain('project-promotion-landing');
  });

  it('is drawn for nothing that has not merged', () => {
    for (const state of ['READY', 'CONFIRMED', 'RECHECKING', 'BLOCKED'] as const) {
      expect(
        markup(<ProjectPromotionReceipt promotion={promotion({ state })} now={NOW} />),
        `${state} was drawn as a record of a merge`,
      ).toBe('');
    }
  });
});

describe('state D — it cannot merge yet, and somebody is on it', () => {
  const blocked = promotion({
    state: 'BLOCKED',
    conflicts: ['src/runner-go/session_pool.go', 'src/apiserver/prisma/schema.prisma'],
  });

  it('says why, in files', () => {
    const html = card(blocked, { item: blockedItem() });
    expect(html).toContain('project/bg-jobs can’t merge into main yet');
    expect(html).toContain('2 files conflict');
    expect(html).toContain('src/runner-go/session_pool.go');
    expect(html).toContain('src/apiserver/prisma/schema.prisma');
  });

  /**
   * The owner's report of 2026-10-08, on the project page: the orange card said "2 files conflict"
   * and "Coordinator is resolving it" and nothing about what the merge was actually behind — a
   * landing on the project branch, itself queued behind another task's landing. Both links are in
   * the reads the page already holds, so the card names them.
   */
  it('names the landing in front of it, and what that landing is itself waiting for', () => {
    const html = card(blocked, {
      item: blockedItem(),
      landings: [{
        taskId: '34c2uuNTzRnCT03HWdCgq',
        taskTitle: '同步项目线与 main：解开迁移台账冲突（0393/0394）',
        integration: {
          state: 'QUEUED', since: null, handler: null, openItemId: null, jobId: 'job-9',
          checksRunningForMs: null,
          landTask: {
            jobId: 'job-9', state: 'QUEUED', phase: null, generation: '2',
            queuedAt: at(3 * MINUTE), startedAt: null, heartbeatAt: null, finishedAt: null,
            targetRef: 'project/bg-jobs', waitMs: 60_000,
            blockingReason: { code: 'WAITING_SERIAL_SLOT', jobId: 'job-8',
              summary: 'Waiting to land: the landing of “修合并树上的 11 个 Swift 失败” is running on this branch first' },
          },
        },
      }],
    });
    expect(html).toContain('Blocked by');
    expect(html).toContain('“同步项目线与 main：解开迁移台账冲突（0393/0394）” is landing on the project line');
    expect(html).toContain('the landing of “修合并树上的 11 个 Swift 失败” is running on this branch first');
    // The reason the reader was given before is still there, unchanged.
    expect(html).toContain('2 files conflict');
  });

  it('says nothing about who is in front of it when the line is doing nothing here', () => {
    expect(card(blocked, { item: blockedItem(), landings: [] })).not.toContain('Blocked by');
    expect(card(blocked, { item: blockedItem() })).not.toContain('Blocked by');
  });

  it('carries who has it and how long on the press, and does not say it twice', () => {
    const html = card(blocked, { item: blockedItem() });
    expect(html).toContain(`${RESOLVING} · 12m`);
    // The `Who` row that used to repeat the press is gone — and the rows that were not it stay.
    expect(html).not.toContain('The coordinator is resolving it on the project branch');
    expect(html).toContain('2 files conflict');
    expect(html).not.toContain('goes to you');
    expect(html).toContain('Merge project/bg-jobs into main?');
  });

  it('marks the press as work somebody else is doing, with the merging card’s own mark', () => {
    const html = card(blocked, { item: blockedItem() });
    expect(html).toMatch(/<button[^>]*disabled[^>]*>(?:(?!<\/button>).)*promotion-spin/);
    expect(html).toMatch(
      /<button[^>]*disabled[^>]*>(?:(?!<\/button>).)*Coordinator is resolving it/,
    );
    // The press that would fail is still disabled — it just says a state rather than refusing.
    expect(html).not.toContain(MERGE_TO_MAIN);
    expect(html).toContain(OPEN_COORDINATOR);
  });

  it('says it is yours, and turns no mark over work nobody is doing, once its runner went quiet', () => {
    const html = card(blocked, {
      item: blockedItem({ kind: 'LANDING_LEASE_EXPIRED', assignee: 'OWNER', escalatedAt: at(2 * MINUTE) }),
    });
    expect(html).toContain(`${IT_IS_YOURS} · waiting 12m`);
    expect(html).not.toContain('promotion-spin');
    expect(html).not.toContain(MERGE_TO_MAIN);
  });

  it('says the checks failed when that is why, rather than inventing a conflict', () => {
    const html = card(
      promotion({
        state: 'BLOCKED',
        conflicts: [],
        checks: [
          {
            name: 'MERGE_CHECK',
            command: 'cd src/runner-go && go test -count=1 ./...',
            expectedExitCode: 0,
            exitCode: 1,
            timedOut: false,
            durationMs: 5 * MINUTE + 40 * 1000,
            outputTail: 'FAIL\torbit/runner\t340.2s\n',
          },
        ],
      }),
      { item: blockedItem({ kind: 'INTEGRATION_CHECK_FAILED' }) },
    );
    expect(html).toContain('Checks failed on the combined tree');
    expect(html).toContain('cd src/runner-go &amp;&amp; go test -count=1 ./...');
    expect(html).not.toContain('files conflict');
  });

  it('still says who is on it while the project’s items have not been read, and names no wait', () => {
    const html = card(blocked, { item: undefined });
    expect(html).toContain('project/bg-jobs can’t merge into main yet');
    expect(html).toMatch(
      /<button[^>]*disabled[^>]*>(?:(?!<\/button>).)*Coordinator is resolving it/,
    );
    // How long it has waited is the item's to know: without one the press does not invent a clock.
    expect(html).not.toContain(`${RESOLVING} · `);
  });

  /**
   * 2026-10-09: the coordinator closed the exception — the work was already on main — and the card
   * went on saying "Coordinator is resolving it", mark turning. Once the items are read and none
   * holds the candidate, nobody is resolving it, and the card names nobody.
   */
  it('names nobody, and turns nothing, once the items are read and none holds it', () => {
    const html = card(blocked, { item: null });
    expect(html).toContain('project/bg-jobs can’t merge into main yet');
    expect(html).not.toContain(RESOLVING);
    expect(html).not.toContain(IT_IS_YOURS);
    expect(html).not.toContain('promotion-spin');
    // The conversation about it is still there to be had.
    expect(html).toContain(CHAT_ABOUT_THIS);
    // The same three answers the strip on the sessions view reads.
    expect(resolvingPress(null, NOW)).toBeNull();
    expect(resolvingPress(undefined, NOW)).toEqual({ label: RESOLVING, spinning: true });
    expect(promotionItem(undefined, blocked.promotionId)).toBeUndefined();
    expect(promotionItem({ needsYou: [], withCoordinator: [] }, blocked.promotionId)).toBeNull();
    const held = blockedItem();
    expect(promotionItem({ needsYou: [], withCoordinator: [held] }, held.promotionId!)).toBe(held);
  });

  it('says there is nothing to merge, or that it stopped on an error — never that a check failed', () => {
    const landed = card(promotion({ state: 'BLOCKED', conflicts: [], checks: [], blockedReason: 'ALREADY_LANDED' }),
      { item: blockedItem() });
    expect(landed).toContain('Nothing to merge — project/bg-jobs is already on main');
    expect(landed).not.toContain('could not be built');
    const errored = card(promotion({ state: 'BLOCKED', conflicts: [], checks: [], blockedReason: 'ERROR' }),
      { item: blockedItem() });
    expect(errored).toContain('The merge stopped on an error — no check failed');
    expect(errored).not.toContain('could not be built');
  });
});

describe('what the card refuses to draw', () => {
  it('draws nothing while the checks are still running: nobody is being asked anything', () => {
    expect(card(promotion({ state: 'CHECKING', askedAt: null }))).toBe('');
  });

  it('draws nothing for a candidate that was declined, cancelled or superseded', () => {
    for (const state of ['DECLINED', 'CANCELLED', 'SUPERSEDED'] as const) {
      expect(card(promotion({ state }))).toBe('');
    }
  });

  it('leaves out the criteria tally rather than guessing it from a document it has not read', () => {
    const html = card(promotion(), { project: null });
    expect(html).toContain('Merge project/bg-jobs into main?');
    expect(html).not.toContain('met on this branch');
  });
});

describe('the presses', () => {
  let host: HTMLDivElement;
  let root: Root;

  beforeEach(() => {
    (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
    apiMock.mockReset();
    host = document.createElement('div');
    document.body.appendChild(host);
    root = createRoot(host);
  });

  afterEach(() => {
    act(() => root.unmount());
    host.remove();
    (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = false;
  });

  async function draw(ui: JSX.Element) {
    await act(async () => {
      root.render(
        <MemoryRouter>
          <QueryClientProvider client={client()}>{ui}</QueryClientProvider>
        </MemoryRouter>,
      );
    });
  }

  /**
   * How long a wait is given before it gives up, in wall clock. The budget a file's waits have is
   * the 30s test timeout (vite.config.ts); this sits inside it, so a wait that is never satisfied
   * still fails, and fails naming what never appeared.
   */
  const UNTIL_MS = 10_000;

  /**
   * Wait for what the render is supposed to show, by the clock rather than by a count of ticks. A
   * tick is one turn of the event loop and costs whatever the machine charges for it, and 50 of them
   * cost no time at all exactly when the wait has nothing to flush — measured on the CI that reds
   * this file: 50 ticks in 0ms, with a `setTimeout(0)` armed before the first of them still unfired
   * when the last ran out. What a read needs is time, so every turn here hands the event loop a
   * macrotask — which is where a read lands: react-query notifies its subscribers through
   * `setTimeout`, and a real door answers on a macrotask too.
   */
  async function until(held: () => boolean, what: string) {
    const deadline = Date.now() + UNTIL_MS;
    for (;;) {
      if (held()) return;
      if (Date.now() >= deadline) {
        throw new Error(`never became true within ${UNTIL_MS}ms: ${what}`);
      }
      await act(async () => {
        await new Promise((resolve) => setTimeout(resolve, 0));
      });
    }
  }

  function press(label: string): HTMLButtonElement {
    const button = [...host.querySelectorAll('button')].find((element) =>
      element.textContent?.includes(label),
    );
    if (!button) throw new Error(`no ${label} button`);
    return button;
  }

  it('confirms the candidate it drew, and names the SHA it was drawn from', async () => {
    apiMock.mockResolvedValue({ ...promotion(), state: 'CONFIRMED' });
    await draw(
      <ProjectPromotionCard
        projectId={PROJECT_ID}
        promotion={promotion()}
        item={null}
        project={project()}
        now={NOW}
      />,
    );
    await act(async () => press(MERGE_TO_MAIN).click());
    await until(() => apiMock.mock.calls.length > 0, 'the confirm');

    expect(apiMock.mock.calls[0]![0]).toBe(
      `/projects/${PROJECT_ID}/promotions/${PROMOTION_ID}/confirm`,
    );
    expect(apiMock.mock.calls[0]![1]).toEqual({
      method: 'POST',
      body: { sourceSha: promotion().sourceSha },
    });
  });

  /** One keypress, as the browser delivers it: on the window, with whatever focus is standing. */
  async function key(init: KeyboardEventInit = {}) {
    await act(async () => {
      window.dispatchEvent(
        new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true, ...init }),
      );
    });
  }

  it('merges on ⌘/Ctrl + Enter, says so on the button, and leaves the bare key alone', async () => {
    apiMock.mockResolvedValue({ ...promotion(), state: 'CONFIRMED' });
    await draw(
      <ProjectPromotionCard
        projectId={PROJECT_ID}
        promotion={promotion()}
        item={null}
        project={project()}
        now={NOW}
      />,
    );
    expect(press(MERGE_TO_MAIN).querySelector('.approval-kbd')?.textContent).toBe(SHORTCUT_HINT);

    await key();
    expect(apiMock, 'the bare key merged').not.toHaveBeenCalled();

    await key({ metaKey: true });
    await until(() => apiMock.mock.calls.length > 0, 'the confirm');
    // The same request the button sends: the confirm door, naming the SHA the card was drawn from.
    expect(apiMock.mock.calls).toEqual([
      [
        `/projects/${PROJECT_ID}/promotions/${PROMOTION_ID}/confirm`,
        { method: 'POST', body: { sourceSha: promotion().sourceSha } },
      ],
    ]);
  });

  it('waits its turn under the ruler’s card, whichever of the two started asking first', async () => {
    // The coordinator conversation of the owner's report (2026-10-03): the ruler's card drawn above
    // the merge, both asking. The merge was asking first; the keys still go to the card on top, and
    // come down to the merge once the ruler's question is no longer open (`CardHotkey.ts`).
    apiMock.mockResolvedValue({ ...promotion(), state: 'CONFIRMED' });
    const decide = vi.fn();
    const ruler: PendingCriteriaDecisionRow = {
      intentId: '4TdXP1ChQx7vLmN3pR5sT8',
      projectId: PROJECT_ID,
      commitToken: 'token-4TdXP1ChQx7vLmN3pR5sT8',
      actionDigest: 'a'.repeat(64),
      filedAt: at(MINUTE),
      ageSeconds: 60,
      baselineSeal: 'b'.repeat(64),
      currentSeal: 'b'.repeat(64),
      proposed: [],
      diff: { entries: [], sameCount: 0, changedCount: 0, newCount: 0, removedCount: 0 },
      supersededIntentId: null,
      decidability: { decidable: true, refusal: null, requiredAction: null },
    };
    const screen = (rulerBusy: boolean): JSX.Element => (
      <>
        <CriteriaDecisionCard
          standing={{ state: 'DECIDABLE', intentId: ruler.intentId, row: ruler }}
          busy={rulerBusy}
          onDecide={decide}
        />
        <ProjectPromotionCard
          projectId={PROJECT_ID}
          promotion={promotion()}
          item={null}
          project={project()}
          now={NOW}
        />
      </>
    );
    /** Which card the one hint on screen is drawn in. */
    const hinted = (): string[] =>
      [...host.querySelectorAll('.approval-kbd')].map((hint) => hint.closest('.approval-card')!.id);

    await draw(screen(true));
    expect(hinted(), 'the merge was asking alone').toEqual([`promotion-${PROMOTION_ID}`]);

    await draw(screen(false));
    expect(hinted(), 'the card on top took the keys').toEqual([`criteria-decision-${ruler.intentId}`]);
    // The ruler on top takes the bare key; the chord is the merge's and is not the ruler's.
    await key({ metaKey: true });
    expect(decide, 'the chord answered the ruler').not.toHaveBeenCalled();
    expect(apiMock, 'the chord reached the merge under the ruler').not.toHaveBeenCalled();
    await key();
    expect(decide.mock.calls).toEqual([['APPROVE']]);
    expect(apiMock, 'one press answered both cards').not.toHaveBeenCalled();

    // The ruler's answer is on its way, so its card stops asking and the merge is next.
    await draw(screen(true));
    expect(hinted()).toEqual([`promotion-${PROMOTION_ID}`]);
    await key({ metaKey: true });
    await until(() => apiMock.mock.calls.length > 0, 'the confirm');
    expect(apiMock.mock.calls[0]![0]).toBe(`/projects/${PROJECT_ID}/promotions/${PROMOTION_ID}/confirm`);
    expect(decide).toHaveBeenCalledTimes(1);
  });

  it('holds no key while the merge it would make is already under way', async () => {
    await draw(
      <ProjectPromotionCard
        projectId={PROJECT_ID}
        promotion={promotion({ state: 'CONFIRMED' })}
        item={null}
        project={project()}
        now={NOW}
      />,
    );
    expect(host.querySelector('.approval-kbd')).toBeNull();
    await key({ metaKey: true });
    expect(apiMock).not.toHaveBeenCalled();
  });

  it('declines at the decline door, which merges nothing', async () => {
    apiMock.mockResolvedValue({ ...promotion(), state: 'DECLINED' });
    await draw(
      <ProjectPromotionCard
        projectId={PROJECT_ID}
        promotion={promotion()}
        item={null}
        project={project()}
        now={NOW}
      />,
    );
    await act(async () => press(NOT_NOW).click());
    await until(() => apiMock.mock.calls.length > 0, 'the decline');

    expect(apiMock.mock.calls[0]![0]).toBe(
      `/projects/${PROJECT_ID}/promotions/${PROMOTION_ID}/decline`,
    );
    expect(apiMock.mock.calls[0]![1]).toEqual({ method: 'POST', body: {} });
  });

  it('calls a confirmed merge back at the cancel door', async () => {
    apiMock.mockResolvedValue({ ...promotion(), state: 'CANCELLED' });
    await draw(
      <ProjectPromotionCard
        projectId={PROJECT_ID}
        promotion={promotion({ state: 'CONFIRMED' })}
        item={null}
        project={project()}
        now={NOW}
      />,
    );
    await act(async () => press(CANCEL_MERGE).click());
    await until(() => apiMock.mock.calls.length > 0, 'the cancel');

    expect(apiMock.mock.calls[0]![0]).toBe(
      `/projects/${PROJECT_ID}/promotions/${PROMOTION_ID}/cancel`,
    );
  });

  it('says so when the door refuses, and leaves the card pressable', async () => {
    apiMock.mockRejectedValue(new Error('this card was drawn from an older candidate'));
    await draw(
      <ProjectPromotionCard
        projectId={PROJECT_ID}
        promotion={promotion()}
        item={null}
        project={project()}
        now={NOW}
      />,
    );
    await act(async () => press(MERGE_TO_MAIN).click());
    await until(
      () => host.textContent!.includes('this card was drawn from an older candidate'),
      'the refusal',
    );
    expect(host.textContent).toContain('was not merged');
  });

  it('asks the door nothing for a session that coordinates no project', async () => {
    await draw(<ProjectPromotion projectId={null} now={NOW} />);
    expect(apiMock).not.toHaveBeenCalled();
    expect(host.textContent).toBe('');
  });

  it('reads the candidate, the item and the project, and draws the card from them', async () => {
    apiMock.mockImplementation(async (path: string) => {
      if (path.endsWith('/promotions/current')) return promotion() as never;
      if (path.endsWith('/open-items')) return { needsYou: [], withCoordinator: [] } as never;
      return project() as never;
    });
    await draw(<ProjectPromotion projectId={PROJECT_ID} now={NOW} />);
    await until(
      () => host.textContent!.includes('Merge project/bg-jobs into main?'),
      'the card',
    );
    expect(apiMock.mock.calls.map((call) => call[0])).toContain(
      `/projects/${PROJECT_ID}/promotions/current`,
    );
  });

  it('waits for a door that answers on a macrotask, not within a count of ticks', async () => {
    // The same three reads one macrotask later, which is when a real door answers: this one is a
    // fetch. `mockResolvedValue` answers on a microtask, and that is the whole reason a wait counted
    // in ticks ever reached a read here — the ticks it spent on one still in flight cost no time at
    // all (measured on the CI that reds these files: 50 ticks in 0ms), so the budget ran out before
    // the answer was even due.
    apiMock.mockImplementation(async (path: string) => {
      await new Promise((resolve) => setTimeout(resolve, 0));
      if (path.endsWith('/promotions/current')) return promotion() as never;
      if (path.endsWith('/open-items')) return { needsYou: [], withCoordinator: [] } as never;
      return project() as never;
    });
    await draw(<ProjectPromotion projectId={PROJECT_ID} now={NOW} />);
    await until(
      () => host.textContent!.includes('Merge project/bg-jobs into main?'),
      'the card',
    );
    expect(host.textContent).toContain('project/bg-jobs');
  });
});

/**
 * The branch a candidate merges into is the project's main branch (`promotion.upstreamRef`), and the
 * card names it the one way the project page does: the press, both receipts' headings and every row.
 */
describe('the merge, by the project’s main branch', () => {
  const merged = (upstreamRef: string, automatic: boolean) => promotion({
    upstreamRef,
    state: 'MERGED',
    merged: {
      sha: '324cf003a7b8c9d0e1f2a3b4c5d6e7f809a1b2c3',
      byUserId: automatic ? null : '2p7QMFOwEGtL5oaTxZHihm',
      at: at(2 * MINUTE),
      automatic,
      revert: 'git revert -m 1 324cf003a7b8c9d0e1f2a3b4c5d6e7f809a1b2c3',
    },
  });
  const pressLabels = (html: string) => [...new DOMParser().parseFromString(html, 'text/html')
    .querySelectorAll('button')].map((button) => button.textContent);
  function strip(view: ProjectPromotionView): string {
    const qc = client();
    qc.setQueryData(['project', PROJECT_ID, 'promotion'], view);
    return renderToStaticMarkup(
      <MemoryRouter>
        <QueryClientProvider client={qc}>
          <ProjectMergeStrip projectId={PROJECT_ID} onOpenCoordinator={null} />
        </QueryClientProvider>
      </MemoryRouter>,
    );
  }

  it('says Merge to main and Merged into main word for word as before for a project on main', () => {
    expect([mergeTo(), mergeTo('main')]).toEqual(['Merge to main', MERGE_TO_MAIN]);
    expect([mergedHeading(), mergedHeading('main')]).toEqual(['✓ Merged into main', MERGED_HEADING]);
    expect([mergedAutomaticallyHeading(), mergedAutomaticallyHeading('main')])
      .toEqual(['✓ Merged into main automatically', MERGED_AUTOMATICALLY_HEADING]);
    expect(pressLabels(card(promotion()))[0]).toBe('Merge to main');
    expect(pressLabels(strip(promotion()))).toContain('Merge to main');
    expect(card(merged('main', false))).toContain('✓ Merged into main</span>');
    expect(card(merged('main', true))).toContain('✓ Merged into main automatically</span>');
  });

  it('names master on the press, both receipts and the rows, for a project on master', () => {
    const asking = card(promotion({ upstreamRef: 'refs/heads/master' }));
    expect(pressLabels(asking)[0]).toBe('Merge to master');
    expect(asking).toContain('Merge project/bg-jobs into master?');
    expect(asking).toContain('7 commits ahead of master');
    expect(asking).not.toContain('Merge to main');
    expect(pressLabels(strip(promotion({ upstreamRef: 'master' })))).toContain('Merge to master');
    const pressed = card(merged('master', false), { project: project({ acceptanceCriteriaItems: [
      { ordinal: 3, satisfied: true, landing: 'LANDED' },
    ] }) });
    expect(pressed).toContain('✓ Merged into master</span>');
    expect(pressed).toContain('Now on master');
    expect(pressed).toContain('criterion 3 show “on master”');
    expect(card(merged('master', true))).toContain('✓ Merged into master automatically</span>');
    expect(markup(<ProjectPromotionReceipt promotion={merged('master', true)} now={NOW} />))
      .toContain('✓ Merged into master automatically');
  });
});

/**
 * The merge check on the sessions view, and the line under it that says what a pass leads to (owner
 * decision 2026-10-15): the Automatic setting's merge, or the asking card — the server's answer.
 */
describe('the merge check says what a pass leads to', () => {
  const checking = (onPass: ProjectPromotionView['onPass']) =>
    promotion({ state: 'CHECKING', askedAt: null, onPass });
  function strip(view: ProjectPromotionView): string {
    const qc = client();
    qc.setQueryData(['project', PROJECT_ID, 'promotion'], view);
    qc.setQueryData(['project', PROJECT_ID, 'integration'], {
      upstreamRef: 'main',
      integratingCount: 1,
      queuedCount: 0,
      inFlight: {
        taskTitle: null, state: 'RUNNING', kind: 'CHECK_PROMOTION', phase: 'CHECK',
        startedAt: at(2 * MINUTE), heartbeatAt: at(MINUTE),
      },
    });
    return renderToStaticMarkup(
      <MemoryRouter>
        <QueryClientProvider client={qc}>
          <ProjectMergeStrip projectId={PROJECT_ID} onOpenCoordinator={null} />
        </QueryClientProvider>
      </MemoryRouter>,
    );
  }

  it('merges on its own when Automatic will, and asks the reader when it will not', () => {
    const merges = strip(checking('MERGE'));
    expect(merges).toContain('data-shape="checking"');
    expect(merges).toContain('Merge check');
    expect(merges).toContain(ON_PASS_MERGES);
    expect(merges).not.toContain(ON_PASS_ASKS);
    const asks = strip(checking('ASK'));
    expect(asks).toContain(ON_PASS_ASKS);
    expect(asks).not.toContain(ON_PASS_MERGES);
  });

  it('draws the check alone for a server that does not say', () => {
    const silent = strip(checking(undefined));
    expect(silent).toContain('Merge check');
    expect(silent).not.toContain(ON_PASS_MERGES);
    expect(silent).not.toContain(ON_PASS_ASKS);
  });
});

// The card's content/decision contract is tested inline; real dialogs are covered in ReviewCard.test.tsx.
vi.mock('./ReviewCard', () => import('../test/inlineReviewCard'));

describe('why a card asks on a main line (owner decision 2026-11-10)', () => {
  /** A project landing directly on main, Orbit landing its work: the one case the line is for. The
   *  read carries no `coordinatorEnabled`: every project is Automatic. */
  const onMain = (over: Partial<PromotionProjectView> = {}): PromotionProjectView => project({
    integration: { line: 'MAIN', deliveryMode: 'PLATFORM' },
    ...over,
  });
  // The approved board's wording (docs/mocks/all-projects-automatic ⑤).
  const REASON = 'Asks you because this project lands directly on main, where no merge happens by itself.';

  it('says why above the presses, and offers the way not to be asked', () => {
    const html = card(promotion(), { project: onMain() });
    expect(html).toContain(REASON);
    expect(html).toContain(LET_THE_AGENT_PUSH_INSTEAD);
    expect(LET_THE_AGENT_PUSH_INSTEAD).toBe('Let the agent push instead…');
    expect(html.indexOf(REASON)).toBeLessThan(html.indexOf(mergeTo('main')));
  });

  it('names the project’s main branch', () => {
    expect(promotionAsksBecauseMain('feature/v1.1.1')).toBe(
      'Asks you because this project lands directly on feature/v1.1.1, where no merge happens by itself.');
    const html = card(promotion({ upstreamRef: 'refs/heads/feature/v1.1.1' }), { project: onMain() });
    expect(html).toContain(promotionAsksBecauseMain('feature/v1.1.1'));
  });

  it('says nothing when either is not so or unknown, or the card is not asking', () => {
    const without: Array<[string, PromotionProjectView | null]> = [
      ['the project not read', null],
      ['a project branch', onMain({ integration: { line: 'PROJECT_BRANCH', deliveryMode: 'PLATFORM' } })],
      ['the agent pushing', onMain({ integration: { line: 'MAIN', deliveryMode: 'AGENT_PUSH' } })],
      ['no delivery mode', onMain({ integration: { line: 'MAIN' } })],
      ['no integration', onMain({ integration: undefined })],
    ];
    for (const [what, doc] of without) {
      expect(card(promotion(), { project: doc }), what).not.toContain(LET_THE_AGENT_PUSH_INSTEAD);
    }
    expect(card(promotion({ state: 'CONFIRMED' }), { project: onMain() })).not.toContain(LET_THE_AGENT_PUSH_INSTEAD);
    expect(card(promotion({ state: 'BLOCKED' }), { project: onMain() })).not.toContain(LET_THE_AGENT_PUSH_INSTEAD);
  });

  describe('the press', () => {
    let host: HTMLDivElement;
    let root: Root;

    beforeEach(() => {
      (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
      host = document.createElement('div');
      document.body.appendChild(host);
      root = createRoot(host);
    });

    afterEach(() => {
      act(() => root.unmount());
      host.remove();
      document.getElementById('project-run-delivery')?.remove();
      (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = false;
    });

    function Where() {
      const location = useLocation();
      return <output data-where>{`${location.pathname}${location.hash}`}</output>;
    }

    async function draw() {
      await act(async () => {
        root.render(
          <MemoryRouter initialEntries={['/sessions/somewhere']}>
            <QueryClientProvider client={client()}>
              <Routes>
                <Route path="*" element={<>
                  <ProjectPromotionCard projectId={PROJECT_ID} promotion={promotion()} item={null}
                    project={onMain()} now={NOW} bare />
                  <Where />
                </>} />
              </Routes>
            </QueryClientProvider>
          </MemoryRouter>,
        );
      });
    }

    const pressLink = async () => {
      const link = [...host.querySelectorAll('button')].find((each) => each.textContent === LET_THE_AGENT_PUSH_INSTEAD);
      expect(link, 'the press').toBeTruthy();
      await act(async () => link!.click());
    };
    const where = () => host.querySelector('[data-where]')?.textContent;

    it('opens the project’s How it runs at Delivery from anywhere else', async () => {
      await draw();
      await pressLink();
      expect(where()).toBe(`/projects/${encodeId(PROJECT_ID)}#project-run-delivery`);
    });

    it('brings Delivery into view where How it runs is already on the page', async () => {
      const row = document.createElement('div');
      row.id = 'project-run-delivery';
      row.tabIndex = -1;
      document.body.appendChild(row);
      await draw();
      await pressLink();
      expect(where()).toBe('/sessions/somewhere');
      expect(document.activeElement).toBe(row);
    });
  });
});
