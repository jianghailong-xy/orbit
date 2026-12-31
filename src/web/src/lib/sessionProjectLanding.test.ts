import { describe, expect, it } from 'vitest';
import { createTranslator, type ProjectListIntegration, type SessionProjectMembership } from '@orbit/shared';
import { messages } from '@orbit/shared/i18n/zh-Hans';
import type { SidebarProject } from './projectAttention';
import {
  sessionProjectLandingLine,
  sessionProjectListing,
  type SessionProjectLine,
  type SessionProjectSession,
} from './sessionProjects';

// The project row's second line while the platform lands work (docs/mocks/project-sessions-landing/02).
const NOW = Date.parse('2026-10-05T11:24:00Z');
const ago = (minutes: number) => new Date(NOW - minutes * 60_000).toISOString();
interface Row extends SessionProjectSession {
  line: SessionProjectLine;
  motion?: 'spinner' | 'pulse' | null;
}
const membership = (role: SessionProjectMembership['role']): SessionProjectMembership => ({
  projectId: 'p1', projectTitle: 'Project one', projectStatus: 'OPEN', role,
});
const coordinator = (over: Partial<Row> = {}): Row => ({
  id: 'coordinator', title: 'coordinator', createdAt: ago(600), lastTurnAt: ago(1),
  projectMembership: membership('COORDINATOR'),
  line: { text: 'Watching P5：接通 Web、macOS 和 iOS', tone: 'watching' },
  ...over,
});
const integration = (over: Partial<ProjectListIntegration> = {}): ProjectListIntegration => ({
  line: 'MAIN', ref: 'main', activeJobCount: 1,
  inFlight: { taskTitle: null, kind: 'LAND_PROMOTION', phase: null, state: 'QUEUED', startedAt: ago(13), heartbeatAt: null },
  ...over,
});
const project = (over: Partial<SidebarProject> = {}): SidebarProject => ({
  id: 'p1', title: 'Project one', status: 'OPEN', createdAt: ago(900), lastActivityAt: ago(1),
  buckets: { running: 0 }, taskCounts: { done: 12, failed: 0, total: 15 }, ...over,
});
const lineOf = (sessions: Row[], summary: SidebarProject) => sessionProjectListing(sessions, [], [summary], {
  view: 'open', byTag: false, now: NOW,
  line: (session: Row) => session.line,
  needsYou: (session: Row) => session.line.tone === 'approval',
  motion: (session: Row) => session.motion ?? null,
}).projects[0];

describe('sessionProjectLandingLine', () => {
  it('says the job, its state and its wait in minutes', () => {
    expect(sessionProjectLandingLine(integration(), NOW)).toEqual({ text: 'Merge to main · queued · 13m', tone: 'queued' });
    expect(sessionProjectLandingLine(integration({
      inFlight: { taskTitle: 'P5：接通 Web、macOS 和 iOS', kind: 'LAND_TASK', phase: 'CHECK', state: 'RUNNING', startedAt: ago(4), heartbeatAt: ago(0) },
    }), NOW)).toEqual({ text: 'Landing · checking · 4m · P5：接通 Web、macOS 和 iOS', tone: 'running' });
  });

  it('says the job, its state and its wait in the reader’s language', () => {
    const zh = createTranslator('zh-Hans', messages).t;
    const text = sessionProjectLandingLine(integration(), NOW, 'main', zh)!.text;
    expect(text).toMatch(/ · 13 分钟$/);
    expect(text).not.toMatch(/Merge|queued|13m/);
  });

  it('names the count instead of one task when several jobs are in flight', () => {
    expect(sessionProjectLandingLine(integration({
      activeJobCount: 2,
      inFlight: { taskTitle: 'P5', kind: 'LAND_TASK', phase: 'REBASE', state: 'RUNNING', startedAt: ago(4), heartbeatAt: ago(1) },
    }), NOW)).toEqual({ text: 'Landing 2 jobs · rebasing · 4m', tone: 'running' });
  });

  it('goes quiet when the runner stopped reporting, and says why rather than calling it a timeout', () => {
    const silent = sessionProjectLandingLine(integration({
      inFlight: { taskTitle: null, kind: 'CHECK_PROMOTION', phase: 'CHECK', state: 'RUNNING', startedAt: ago(30), heartbeatAt: ago(11) },
    }), NOW);
    expect(silent).toEqual({ text: 'Merge check · no report for 11m · 30m', tone: 'queued' });
    // How long it has been silent, never a verdict — a timeout is the job's own, and the server
    // words it in the landing's `blockingReason` (`LandTaskStatus`), not here.
    expect(silent!.text).not.toMatch(/timed? ?out/i);
    // A claim whose runner has not reported once says so; one with a live report keeps its phase.
    expect(sessionProjectLandingLine(integration({
      inFlight: { taskTitle: 'P5', kind: 'LAND_TASK', phase: 'FETCH', state: 'RUNNING', startedAt: ago(4), heartbeatAt: null },
    }), NOW)?.text).toBe('Landing · no report yet · 4m · P5');
    expect(sessionProjectLandingLine(integration({
      inFlight: { taskTitle: 'P5', kind: 'LAND_TASK', phase: 'FETCH', state: 'RUNNING', startedAt: ago(4), heartbeatAt: ago(0) },
    }), NOW)?.text).toBe('Landing · fetching · 4m · P5');
  });

  it('says a queued job held by a merge conflict is blocked, in amber, and any other wait is queued', () => {
    const held = (code: 'WAITING_MAIN_SYNC' | 'WAITING_RUNNER') => sessionProjectLandingLine(integration({
      inFlight: { taskTitle: 'P5', kind: 'STAGE_TASK', phase: null, state: 'QUEUED', startedAt: ago(13), heartbeatAt: null,
        blockingReason: { code, summary: 'Waiting' } },
    }), NOW);
    expect(held('WAITING_MAIN_SYNC')).toEqual({ text: 'Staging · blocked by merge conflict · 13m · P5', tone: 'warning' });
    expect(held('WAITING_RUNNER')).toEqual({ text: 'Staging · queued · 13m · P5', tone: 'queued' });
  });

  it('falls back to the count on older servers', () => {
    expect(sessionProjectLandingLine({ line: 'MAIN', ref: 'main', activeJobCount: 1 }, NOW))
      .toEqual({ text: 'Landing · 1 job', tone: 'queued' });
    expect(sessionProjectLandingLine({ line: 'MAIN', ref: 'main', activeJobCount: 0 }, NOW)).toBeNull();
    expect(sessionProjectLandingLine(null, NOW)).toBeNull();
  });
});

describe('the project row states a landing between the coordinator working and its other lines', () => {
  it('replaces a watching coordinator’s line and keeps the coordinator as the target', () => {
    const row = lineOf([coordinator()], project({ integration: integration() }));
    expect(row.line).toEqual({ text: 'Merge to main · queued · 13m', tone: 'queued' });
    expect(row.target).toEqual({ kind: 'session', id: 'coordinator' });
  });

  it('comes before a held exception, whose age is not this landing’s, unless a merge conflict holds the job', () => {
    const attention = { coordinatorItems: { count: 1, leadKind: 'INTEGRATION_CHECK_FAILED' as const, oldestWaitingSince: ago(8 * 1440), nextEscalationAt: null } };
    const verifying = integration({ activeCandidate: {
      candidateId: 'c1', state: 'VERIFYING', upstreamRef: 'main', taskCount: 2, startedAt: ago(38),
      stepProgress: { completed: 4, total: 5 }, quiet: false, quietSeconds: null,
    } });
    const row = lineOf([coordinator()], project({ integration: verifying, attention }));
    expect(row.line).toEqual({ text: 'Merge check · verifying (4/5) · 38m', tone: 'running' });
    expect(row.target).toEqual({ kind: 'session', id: 'coordinator' });
    const running = coordinator({ motion: 'spinner', line: { text: 'Running Edit…', tone: 'running' } });
    expect(lineOf([running], project({ integration: verifying, attention })).line.text).toBe('Merge check · verifying (4/5) · 38m');
    expect(lineOf([coordinator()], project({ integration: integration(), attention })).line.text).toBe('Merge to main · queued · 13m');
    const blocked = { taskTitle: 'P5', kind: 'LAND_TASK' as const, phase: null, state: 'QUEUED' as const, startedAt: ago(13), heartbeatAt: null,
      blockingReason: { code: 'WAITING_MAIN_SYNC' as const, summary: 'Waiting' } };
    expect(lineOf([coordinator()], project({ integration: integration({ inFlight: blocked }), attention })).line.text).toBe('Checks failed · 8d');
    expect(lineOf([coordinator()], project({ integration: { ...verifying, inFlight: blocked }, attention })).line.text)
      .toBe('Merge check · verifying (4/5) · 38m');
  });

  it('yields to a coordinator mid-turn and anything waiting on you, and leaves an exception alone once nothing lands', () => {
    const running = coordinator({ motion: 'spinner', line: { text: 'Running Edit…', tone: 'running' } });
    expect(lineOf([running], project({ integration: integration() })).line.text).toBe('Running Edit…');
    const held = project({
      integration: integration({ activeJobCount: 0, inFlight: undefined }),
      attention: { coordinatorItems: { count: 1, leadKind: 'INTEGRATION_CHECK_FAILED', oldestWaitingSince: ago(12), nextEscalationAt: null } },
    });
    expect(lineOf([coordinator()], held).line.text).toBe('Checks failed · 12m');
    const asking = coordinator({ line: { text: 'Waiting for approval', tone: 'approval' } });
    expect(lineOf([asking], project({ integration: integration() })).line.tone).toBe('approval');
  });

  it('is said with no coordinator, opening the project', () => {
    const worker: Row = { ...coordinator(), id: 'worker', projectMembership: membership('TASK') };
    const row = lineOf([worker], project({ integration: integration() }));
    expect(row.line.text).toBe('Merge to main · queued · 13m');
    expect(row.target).toEqual({ kind: 'project', id: 'p1' });
  });

  it('leaves the coordinator’s line alone when nothing is landing', () => {
    expect(lineOf([coordinator()], project({ integration: integration({ activeJobCount: 0, inFlight: undefined }) })).line.text)
      .toBe('Watching P5：接通 Web、macOS 和 iOS');
  });
});

describe('the landing line, by the project’s main branch', () => {
  const syncing = integration({
    inFlight: { taskTitle: 'P5', kind: 'LAND_TASK', phase: 'MAIN_SYNC', state: 'RUNNING', startedAt: ago(4), heartbeatAt: ago(0) },
  });

  it('names the merge and the sync by the main branch the row carries', () => {
    expect(lineOf([coordinator()], project({ integration: integration(), mainBranch: 'master' })).line.text)
      .toBe('Merge to master · queued · 13m');
    expect(lineOf([coordinator()], project({ integration: syncing, mainBranch: 'master' })).line.text)
      .toBe('Landing · syncing master · 4m · P5');
    expect(sessionProjectLandingLine(integration(), NOW, 'master')?.text).toBe('Merge to master · queued · 13m');
  });

  it('says main as before for a project on main, with no repository bound, or from an older server', () => {
    for (const mainBranch of ['main', null, undefined]) {
      expect(lineOf([coordinator()], project({ integration: integration(), mainBranch })).line.text, String(mainBranch))
        .toBe('Merge to main · queued · 13m');
      expect(lineOf([coordinator()], project({ integration: syncing, mainBranch })).line.text, String(mainBranch))
        .toBe('Landing · syncing main · 4m · P5');
    }
  });
});

/** §7.2 V6 on the row: the server's liveness replaces this line's own claim-lease reading. */
describe('the project row, from a server that derives the claim’s liveness', () => {
  const v6 = (over: Partial<NonNullable<ProjectListIntegration['inFlight']>>) => integration({
    inFlight: { taskTitle: null, kind: 'CHECK_PROMOTION', phase: 'CHECK', state: 'RUNNING',
      startedAt: ago(31), heartbeatAt: ago(0), liveness: 'LIVE', ...over },
  });

  it('writes a timeout in amber words and lights no needs-you dot', () => {
    const row = lineOf([coordinator()], project({
      integration: integration({ inFlight: { taskTitle: null, kind: 'LAND_PROMOTION', phase: 'CHECK', state: 'RUNNING',
        startedAt: ago(31), heartbeatAt: ago(23), liveness: 'LEASE_EXPIRED' } }),
    }));
    expect(row.line).toEqual({ text: 'Merge to main · timed out · no report for 23m', tone: 'warning' });
    // The amber dot means somebody is waiting on you; a stopped landing is a fact, not a question.
    expect(row.indicator).toBeNull();
    expect(row.needsYou).toBe(false);
  });

  it('says SILENT without calling it a timeout, and keeps a healthy long check checking', () => {
    expect(sessionProjectLandingLine(v6({ liveness: 'SILENT', heartbeatAt: ago(4) }), NOW))
      .toEqual({ text: 'Merge check · no word from runner · 4m', tone: 'queued' });
    // LIVE and QUIET are healthy, and so is LEGACY: a legacy runner reports only between steps, so
    // twelve quiet minutes are not a stall — the row says the step, not "no report".
    for (const liveness of ['LIVE', 'QUIET'] as const) {
      expect(sessionProjectLandingLine(v6({ liveness, heartbeatAt: ago(0), startedAt: ago(12) }), NOW))
        .toEqual({ text: 'Merge check · checking · 12m', tone: 'running' });
    }
    const legacy = sessionProjectLandingLine(v6({ liveness: 'LEGACY', heartbeatAt: ago(12), startedAt: ago(12) }), NOW);
    expect(legacy).toEqual({ text: 'Merge check · checking · 12m', tone: 'running' });
    expect(legacy!.text).not.toMatch(/no report|timed? ?out/i);
  });

  it('is word for word the older server’s line when the server sends no liveness', () => {
    const old = integration({
      inFlight: { taskTitle: 'P5', kind: 'LAND_TASK', phase: 'FETCH', state: 'RUNNING', startedAt: ago(4), heartbeatAt: ago(11) },
    });
    expect(sessionProjectLandingLine(old, NOW)).toEqual({ text: 'Landing · no report for 11m · 4m · P5', tone: 'queued' });
  });
});

describe('Agent-First Landing activeCandidate stages, quiet warning, and uncoordinated needsYou', () => {
  const candidate = (
    over: Partial<NonNullable<ProjectListIntegration['activeCandidate']>> = {},
  ): NonNullable<ProjectListIntegration['activeCandidate']> => ({
    candidateId: 'cand-1',
    state: 'PREPARING',
    upstreamRef: 'main',
    taskCount: 2,
    startedAt: ago(4),
    stepProgress: null,
    quiet: false,
    quietSeconds: null,
    ...over,
  });

  it('formats every moving activeCandidate stage and tone', () => {
    expect(sessionProjectLandingLine(integration({
      inFlight: { taskTitle: null, kind: 'PREPARE_CANDIDATE', phase: 'REBASE', state: 'RUNNING', startedAt: ago(2), heartbeatAt: ago(0) },
      activeCandidate: candidate({ state: 'PREPARING', startedAt: ago(2) }),
    }), NOW)).toEqual({ text: 'Merge check · preparing · 2m', tone: 'running' });

    expect(sessionProjectLandingLine(integration({
      inFlight: { taskTitle: null, kind: 'PREPARE_CANDIDATE', phase: null, state: 'QUEUED', startedAt: ago(2), heartbeatAt: null },
      activeCandidate: candidate({ state: 'PREPARING', startedAt: ago(2) }),
    }), NOW)).toEqual({ text: 'Merge check · preparing · 2m', tone: 'queued' });

    expect(sessionProjectLandingLine(integration({
      activeCandidate: candidate({ state: 'PLANNING', startedAt: ago(3) }),
    }), NOW)).toEqual({ text: 'Merge check · planning · 3m', tone: 'running' });

    expect(sessionProjectLandingLine(integration({
      activeCandidate: candidate({ state: 'VERIFYING', startedAt: ago(5), stepProgress: { completed: 1, total: 3 } }),
    }), NOW)).toEqual({ text: 'Merge check · verifying (1/3) · 5m', tone: 'running' });

    expect(sessionProjectLandingLine(integration({
      activeCandidate: candidate({ state: 'VERIFYING', startedAt: ago(5), stepProgress: null }),
    }), NOW)).toEqual({ text: 'Merge check · verifying · 5m', tone: 'running' });

    expect(sessionProjectLandingLine(integration({
      activeCandidate: candidate({ state: 'JUDGING', startedAt: ago(6) }),
    }), NOW)).toEqual({ text: 'Merge check · reviewing results · 6m', tone: 'running' });

    expect(sessionProjectLandingLine(integration({
      activeCandidate: candidate({ state: 'QUEUED_TO_LAND', queuePosition: 2, queueLength: 3, startedAt: ago(4) }),
    }), NOW)).toEqual({ text: 'Merge to main · queued (#2) · 4m', tone: 'queued' });

    expect(sessionProjectLandingLine(integration({
      activeCandidate: candidate({ state: 'QUEUED_TO_LAND', startedAt: ago(4) }),
    }), NOW)).toEqual({ text: 'Merge to main · queued · 4m', tone: 'queued' });

    expect(sessionProjectLandingLine(integration({
      inFlight: { taskTitle: null, kind: 'LAND_CANDIDATE', phase: 'PUSH', state: 'RUNNING', startedAt: ago(1), heartbeatAt: ago(0) },
      activeCandidate: candidate({ state: 'LANDING', upstreamRef: 'master', startedAt: ago(1) }),
    }), NOW)).toEqual({ text: 'Merge to master · landing · 1m', tone: 'running' });

    expect(sessionProjectLandingLine(integration({
      inFlight: { taskTitle: null, kind: 'LAND_CANDIDATE', phase: null, state: 'QUEUED', startedAt: ago(1), heartbeatAt: null },
      activeCandidate: candidate({ state: 'LANDING', upstreamRef: 'main', startedAt: ago(1) }),
    }), NOW)).toEqual({ text: 'Merge to main · landing · 1m', tone: 'queued' });

    expect(sessionProjectLandingLine(integration({
      inFlight: {
        taskTitle: null,
        kind: 'LAND_CANDIDATE',
        phase: null,
        state: 'PULL_REQUEST',
        startedAt: ago(7),
        heartbeatAt: null,
        pullRequest: { number: 42, url: 'https://github.com/org/repo/pull/42', headBranch: 'orbit/pr-42', baseBranch: 'main', state: 'OPEN', openedAt: ago(7), mergedAt: null, closedAt: null, lastSyncedAt: ago(1), headSha: 'abc1234' },
      },
      activeCandidate: candidate({ state: 'PULL_REQUEST', upstreamRef: 'main', startedAt: ago(7) }),
    }), NOW)).toEqual({ text: 'Merge to main · awaiting PR #42 · 7m', tone: 'queued' });
  });

  it('shows warning-tone no progress for Xm when quiet === true without lighting needsYou', () => {
    const row = lineOf([coordinator()], project({
      integration: integration({
        activeCandidate: candidate({ state: 'VERIFYING', quiet: true, quietSeconds: 18 * 60 }),
      }),
    }));
    expect(row.line).toEqual({ text: 'Merge check · no progress for 18m', tone: 'warning' });
    expect(row.needsYou).toBe(false);
    expect(row.indicator).toBeNull();
  });

  it('surfaces AWAITING_OWNER via attention.ownerItems approval line with amber dot and no spinner, even without an open coordinator', () => {
    expect(sessionProjectLandingLine(integration({
      activeJobCount: 0,
      inFlight: undefined,
      activeCandidate: candidate({ state: 'AWAITING_OWNER' }),
    }), NOW)).toBeNull();

    const worker: Row = { ...coordinator(), id: 'worker-1', projectMembership: membership('TASK') };
    const row = lineOf([worker], project({
      mainBranch: 'main',
      integration: integration({
        activeJobCount: 0,
        inFlight: undefined,
        activeCandidate: candidate({ state: 'AWAITING_OWNER' }),
      }),
      attention: {
        ownerItems: [{ kind: 'PROMOTION_APPROVAL', count: 1, oldestWaitingSince: ago(4) }],
        startRequest: null,
      },
    }));
    expect(row.coordinator).toBeNull();
    expect(row.needsYou).toBe(true);
    expect(row.indicator).toBe('needs-you');
    expect(row.line).toEqual({ text: 'Approve merge to main', tone: 'approval' });
    expect(row.target).toEqual({ kind: 'project', id: 'p1' });
  });
});

// A project recorded done while its work is still landing: `GET /projects/sidebar` lists it, under its
// own status, until the landing settles, so the row says the landing instead of a bare DONE.
describe('a project recorded done while its landing is in flight', () => {
  const verifying = integration({
    inFlight: undefined,
    activeCandidate: {
      candidateId: 'cand-1', state: 'VERIFYING', upstreamRef: 'main', taskCount: 17, startedAt: ago(109),
      stepProgress: { completed: 6, total: 9 }, quiet: false, quietSeconds: null,
    },
  });
  const done = (over: Partial<SidebarProject> = {}) => project({
    status: 'DONE', taskCounts: { done: 17, failed: 0, total: 17 }, integration: verifying, ...over,
  });
  const ended = coordinator({
    projectMembership: { ...membership('COORDINATOR'), projectStatus: 'DONE' },
    line: { text: 'Gate re-run on new main: static, wiki DB', tone: 'preview' },
  });

  it('says the landing over the coordinator’s last words, with the project’s progress', () => {
    const row = lineOf([ended], done());
    expect(row.status).toBe('DONE');
    expect(row.line).toEqual({ text: 'Merge check · verifying (6/9) · 1h', tone: 'running' });
    expect(row.taskCounts).toEqual({ done: 17, failed: 0, total: 17 });
    expect(row.target).toEqual({ kind: 'session', id: 'coordinator' });
  });

  it('reads no pause and asks nothing of a closed project, whatever its row still holds', () => {
    const row = lineOf([ended], done({
      pausedAt: ago(30), pausedReason: 'COORDINATOR_ENDED',
      fuse: { paused: true, episodeId: 'ep-1', observed: 6, limit: 6, dimension: 'SELF_STARTED_TURNS' } as never,
      attention: { ownerItems: [{ kind: 'COORDINATOR_QUESTION', count: 1, oldestWaitingSince: ago(4) }], startRequest: null },
    }));
    expect(row.pause).toBeNull();
    expect(row.needsYou).toBe(false);
    expect(row.line).toEqual({ text: 'Merge check · verifying (6/9) · 1h', tone: 'running' });
  });
});
