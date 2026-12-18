import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { briefContext, type ProjectOpenItemsView } from '@orbit/shared';
import type { ProjectBlocker } from '../components/ProjectBlockers';
import {
  briefLastActivityAt,
  briefOwnerKindOf,
  briefProjectOf,
  briefReadsFor,
  briefRestOf,
  type BriefListProject,
} from './projectsBrief';

const NOW = Date.parse('2026-12-16T18:10:40.000Z');
const DAY = 24 * 60 * 60 * 1000;
const iso = (ms: number) => new Date(ms).toISOString();

function listRow(over: Partial<BriefListProject> = {}): BriefListProject {
  return {
    id: 'p1',
    title: 'Wikids AI game module',
    _count: { tasks: 8 },
    lastActivityAt: null,
    attention: {
      userBlockers: 0,
      coordinatorBlockers: 0,
      systemBlockers: 0,
      maxSeverity: null,
      attentionSinceAt: null,
      nextCheckAt: null,
      ownerItems: [],
      coordinatorItems: null,
      startRequest: null,
      doneRequest: null,
    },
    coordinatorActivity: null,
    mainBranch: null,
    ...over,
  };
}

function blocker(over: Partial<ProjectBlocker>): ProjectBlocker {
  return {
    id: 'b1',
    kind: 'NEEDS_INPUT',
    owner: 'USER',
    severity: 'CRITICAL',
    requiredAction: 'Provide the voice provider API key',
    subjectType: 'PROJECT',
    subjectId: 'p1',
    subjectTitle: null,
    criterionOrdinal: null,
    criterionRevision: null,
    detail: {},
    firstSeenAt: iso(NOW - 90 * DAY),
    escalatedAt: null,
    resolvedAt: null,
    resolvedBy: null,
    resolutionNote: null,
    ...over,
  } as ProjectBlocker;
}

describe('which projects the Brief reads, and for what', () => {
  it('reads nothing for a project the list says nothing about', () => {
    expect(briefReadsFor(listRow())).toEqual({ openItems: false, blockers: false });
  });

  it('reads open-items for owner items, a start request or a done request, and the detail read for user blockers', () => {
    const base = listRow().attention!;
    expect(briefReadsFor(listRow({
      attention: { ...base, ownerItems: [{ kind: 'COORDINATOR_QUESTION', count: 1, oldestWaitingSince: iso(NOW) }] },
    }))).toEqual({ openItems: true, blockers: false });
    expect(briefReadsFor(listRow({ attention: { ...base, startRequest: { waitingSince: iso(NOW) } } })))
      .toEqual({ openItems: true, blockers: false });
    expect(briefReadsFor(listRow({ attention: { ...base, doneRequest: { waitingSince: iso(NOW) } } })))
      .toEqual({ openItems: true, blockers: false });
    expect(briefReadsFor(listRow({ attention: { ...base, userBlockers: 2 } })))
      .toEqual({ openItems: false, blockers: true });
    // A coordinator's or the system's blocker is not the owner's, and costs no read.
    expect(briefReadsFor(listRow({ attention: { ...base, coordinatorBlockers: 3, systemBlockers: 1 } })))
      .toEqual({ openItems: false, blockers: false });
  });
});

describe('last activity and the rest line', () => {
  it('takes the later of the last task write and the coordinator’s last turn', () => {
    expect(briefLastActivityAt(listRow({ lastActivityAt: iso(NOW - 3 * DAY) }))).toBe(iso(NOW - 3 * DAY));
    expect(briefLastActivityAt(listRow({
      lastActivityAt: iso(NOW - 3 * DAY),
      coordinatorActivity: { working: false, lastTurnAt: iso(NOW - DAY / 2) },
    }))).toBe(iso(NOW - DAY / 2));
    expect(briefLastActivityAt(listRow({
      coordinatorActivity: { working: false, lastTurnAt: null },
    }))).toBeNull();
  });

  it('puts a project without items in moved or quiet at 24 hours, and one with items in neither', () => {
    expect(briefRestOf(listRow({ lastActivityAt: iso(NOW - DAY + 1000) }), NOW)).toBe('moved');
    expect(briefRestOf(listRow({ lastActivityAt: iso(NOW - DAY) }), NOW)).toBe('quiet');
    expect(briefRestOf(listRow(), NOW)).toBe('quiet');
    const asking = listRow({
      lastActivityAt: iso(NOW - 1000),
      attention: { ...listRow().attention!, userBlockers: 1 },
    });
    expect(briefRestOf(asking, NOW)).toBeNull();
  });
});

describe('owner items, as the server counts them', () => {
  it('names the four owner-born kinds and an exception that ended up with the owner', () => {
    const row = (kind: string, assigneeReason = 'DEFAULT', assignee = 'OWNER') =>
      briefOwnerKindOf({ kind, assignee, assigneeReason } as never);
    expect(row('PROMOTION_APPROVAL')).toBe('PROMOTION_APPROVAL');
    expect(row('COORDINATOR_QUESTION')).toBe('COORDINATOR_QUESTION');
    expect(row('FUSE_PAUSED')).toBe('FUSE_PAUSED');
    expect(row('LANDED_WITHOUT_CONFIRMATION')).toBe('LANDED_WITHOUT_CONFIRMATION');
    for (const reason of ['NO_COORDINATOR', 'COORDINATOR_ENDED', 'CHAIN_LIMIT', 'ESCALATED', 'HANDED_OVER']) {
      expect(row('TASK_FAILED', reason)).toBe('ESCALATED');
    }
    // Neither an owner assignment with no story behind it, nor anything the coordinator holds.
    expect(row('TASK_FAILED')).toBeNull();
    expect(row('COORDINATOR_QUESTION', 'DEFAULT', 'COORDINATOR')).toBeNull();
  });
});

describe('one project as the Brief reads it', () => {
  it('turns open USER blockers into rows waiting since escalation, else since first seen', () => {
    const project = briefProjectOf(listRow(), undefined, [
      blocker({ id: 'b1', firstSeenAt: iso(NOW - 200 * DAY), escalatedAt: iso(NOW - 88 * DAY) }),
      blocker({ id: 'b2', firstSeenAt: iso(NOW - 10 * DAY), severity: 'WARNING', requiredAction: 'Pick a region' }),
      blocker({ id: 'b3', owner: 'COORDINATOR' }),
      blocker({ id: 'b4', resolvedAt: iso(NOW) }),
    ]);
    expect(project.items).toEqual([
      { kind: 'BLOCKER', id: 'b1', waitingSince: iso(NOW - 88 * DAY), text: 'Provide the voice provider API key', severity: 'CRITICAL' },
      { kind: 'BLOCKER', id: 'b2', waitingSince: iso(NOW - 10 * DAY), text: 'Pick a region', severity: 'WARNING' },
    ]);
  });

  it('reads owner items, start and done requests off open-items, and nothing else it serves', () => {
    const view = {
      needsYou: [
        {
          itemId: 'q1', kind: 'COORDINATOR_QUESTION', assignee: 'OWNER', assigneeReason: 'DEFAULT',
          waitingSince: iso(NOW - 2 * DAY), title: 'Coordinator asks: …', promotionId: null,
          question: { question: 'How often should iOS sync in the background?' },
        },
        {
          itemId: 'q2', kind: 'COORDINATOR_QUESTION', assignee: 'OWNER', assigneeReason: 'DEFAULT',
          waitingSince: iso(NOW - DAY), title: '', promotionId: null,
          question: { question: 'Original wording' },
          translation: { lang: 'en', question: 'Translated wording' },
        },
        {
          itemId: 'e1', kind: 'TASK_FAILED', assignee: 'OWNER', assigneeReason: 'COORDINATOR_ENDED',
          waitingSince: iso(NOW - 26 * DAY), title: 'the coordinator conversation ended with 1 item open',
          promotionId: null, question: null,
        },
        {
          itemId: 'm1', kind: 'PROMOTION_APPROVAL', assignee: 'OWNER', assigneeReason: 'DEFAULT',
          waitingSince: iso(NOW - 3600_000), title: 'Merge', promotionId: null, landingCandidateId: 'c1',
          question: null,
        },
        {
          itemId: 'x1', kind: 'TASK_FAILED', assignee: 'OWNER', assigneeReason: 'DEFAULT',
          waitingSince: iso(NOW), title: 'Not an owner item', promotionId: null, question: null,
        },
      ],
      withCoordinator: [
        {
          itemId: 'w1', kind: 'COORDINATOR_QUESTION', assignee: 'COORDINATOR', assigneeReason: 'DEFAULT',
          waitingSince: iso(NOW), title: '', promotionId: null, question: null,
        },
      ],
      startRequest: { itemId: 's1', waitingSince: iso(NOW - 30 * DAY) },
      doneRequest: { itemId: 'd1', waitingSince: iso(NOW - DAY), doneRequest: { gaps: [] } },
      mainBranch: 'trunk',
      awaitingLandingCandidate: { id: 'c1', sourceTaskIds: ['t1', 't2', 't3'] },
    } as unknown as ProjectOpenItemsView;

    const project = briefProjectOf(
      listRow({ coordinatorActivity: { working: false, lastTurnAt: null } }),
      view,
      undefined,
    );
    expect(project).toMatchObject({ id: 'p1', mainBranch: 'trunk', hasCoordinator: true });
    expect(project.items).toEqual([
      { kind: 'COORDINATOR_QUESTION', id: 'q1', waitingSince: iso(NOW - 2 * DAY), text: 'How often should iOS sync in the background?' },
      { kind: 'COORDINATOR_QUESTION', id: 'q2', waitingSince: iso(NOW - DAY), text: 'Translated wording' },
      { kind: 'ESCALATED', id: 'e1', waitingSince: iso(NOW - 26 * DAY), text: 'the coordinator conversation ended with 1 item open' },
      {
        kind: 'PROMOTION_APPROVAL', id: 'm1', waitingSince: iso(NOW - 3600_000),
        landingCandidateId: 'c1', promotionId: null, taskCount: 3,
      },
      { kind: 'START_REQUEST', id: 's1', waitingSince: iso(NOW - 30 * DAY), taskCount: 8 },
      { kind: 'DONE_REQUEST', id: 'd1', waitingSince: iso(NOW - DAY), gapCount: 0 },
    ]);
  });

  it('is a project with no items when it was read for neither', () => {
    const project = briefProjectOf(listRow({ mainBranch: 'main' }), undefined, undefined);
    expect(project).toEqual({
      id: 'p1',
      title: 'Wikids AI game module',
      mainBranch: 'main',
      lastActivityAt: null,
      hasCoordinator: false,
      items: [],
    });
  });
});

/** `projects-brief-candidate.fixture.json`: the merge approval's task count, read the same way by every client. */
describe('projects-brief-candidate.fixture.json', () => {
  const fixture = JSON.parse(
    readFileSync(resolve(__dirname, '../../../shared/src/projects-brief-candidate.fixture.json'), 'utf8'),
  ) as {
    now: string;
    cases: { case: string; openItems: unknown; expect: { taskCount: number | null; context: string } }[];
  };

  for (const c of fixture.cases) {
    it(c.case, () => {
      const project = briefProjectOf(listRow(), c.openItems as ProjectOpenItemsView, undefined);
      expect(project.items).toHaveLength(1);
      const item = project.items[0]!;
      expect(item.taskCount ?? null).toBe(c.expect.taskCount);
      expect(briefContext(item, project, fixture.now)).toBe(c.expect.context);
    });
  }
});
