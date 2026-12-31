import assert from 'node:assert/strict';
import { LIVE_BINDING_WHERE } from './project-criterion-landing';
import { test } from 'node:test';
import { Prisma } from '@prisma/client';
import { ProjectStatus, uuidToBase62 } from '@orbit/shared';
import { everyPrerequisiteDoneOrRetiredSql } from '../tasks/task-dependencies';
import { criterionKeyOf } from './project-acceptance';
import { ProjectsService } from './projects.service';
import { renderRawQuery } from '../test-support/prisma-transaction-double';

const { PrismaClientKnownRequestError } = Prisma;

const OWNER_ID = '00000000-0000-7000-8000-000000000001';
const PROJECT_ID = '00000000-0000-7000-8000-0000000000a1';
const CRITERION_A_ID = '00000000-0000-7000-8000-0000000000b1';
const CRITERION_B_ID = '00000000-0000-7000-8000-0000000000b2';

function deferred<T>() {
  let resolve!: (value: T | PromiseLike<T>) => void;
  const promise = new Promise<T>((resolvePromise) => {
    resolve = resolvePromise;
  });
  return { promise, resolve };
}

// The acceptance service is a stub: since 0229 nothing on ProjectsService's read paths calls into
// it, and no test in this file is about the merge-evidence write that remains on it.
function serviceWith(prisma: unknown): ProjectsService {
  return new ProjectsService(prisma as never, {} as never);
}

test('create files the project against the caller and stores blank prose as null', async () => {
  let created: any;
  const service = serviceWith({
    project: {
      create: async (args: any) => {
        created = args.data;
        // The two rows every project response is folded from, in the shape the include asks for.
        return { id: PROJECT_ID, ...args.data, members: [], runtime: { coordinatorGeneration: 0n } };
      },
    },
  });

  await service.create(OWNER_ID, {
    title: 'Ship the coordinator',
    goal: 'A project can be driven end to end',
    // Whitespace is not an instruction. Stored as null so "not set" has one representation.
    instructions: '   ',
  } as never);

  assert.equal(created.ownerId, OWNER_ID);
  assert.equal(created.title, 'Ship the coordinator');
  assert.equal(created.goal, 'A project can be driven end to end');
  assert.equal(created.instructions, null);
  // 0229 removed the legacy text column and the marker beside it; neither is written any more.
  assert.equal(created.acceptanceCriteria, undefined);
  assert.equal(created.acceptanceCriteriaFormat, undefined);
});

test('create stores explicit assertions and required methods', async () => {
  let created: any;
  const definitions: any[] = [];
  const prisma: any = {
    project: {
      create: async (args: any) => {
        created = args.data;
        return {
          id: PROJECT_ID, ...args.data, acceptanceCriterionDefinitions: [],
          members: [], runtime: { coordinatorGeneration: 0n },
        };
      },
      // The re-read a structured create makes once its definitions are written.
      findUniqueOrThrow: async () => ({
        id: PROJECT_ID,
        ...created,
        acceptanceCriterionDefinitions: definitions,
        members: [],
        runtime: { coordinatorGeneration: 0n },
      }),
    },
    projectAcceptanceCriterionDefinition: {
      findMany: async () => [],
      updateMany: async () => undefined,
      deleteMany: async () => undefined,
      create: async ({ data }: any) => { definitions.push(data); },
    },
  };
  prisma.$transaction = async (fn: any) => fn(prisma);
  const service = serviceWith(prisma);

  const project: any = await service.create(OWNER_ID, {
    title: 'Structured',
    acceptanceCriteriaItems: [
      {
        text: '  the image boots  ',
        verificationMethod: ' Run the image smoke test ',
        completionCriterionOverrideReason: 'A person judges the visible product behaviour',
      },
      {
        text: 'the full suite passes',
        verificationMethod: 'Run npm test; require exit code 0',
        completionCriterionOverrideReason: 'This fixture exercises structured persistence',
      },
    ],
  } as never);

  assert.deepEqual(definitions.map(({ id: _id, projectId: _projectId, contentHash: _hash, ...row }) => row), [
    {
      ordinal: 1,
      text: 'the image boots',
      verificationMethod: 'Run the image smoke test',
      completionCriterionOverrideReason: 'A person judges the visible product behaviour',
      satisfiedBy: 'TASKS',
      revision: 1,
    },
    {
      ordinal: 2,
      text: 'the full suite passes',
      verificationMethod: 'Run npm test; require exit code 0',
      completionCriterionOverrideReason: 'This fixture exercises structured persistence',
      satisfiedBy: 'TASKS',
      revision: 1,
    },
  ]);
  assert.deepEqual(project.acceptanceCriteriaItems.map((item: any) => ({
    text: item.text,
    verificationMethod: item.verificationMethod,
  })), [
    { text: 'the image boots', verificationMethod: 'Run the image smoke test' },
    { text: 'the full suite passes', verificationMethod: 'Run npm test; require exit code 0' },
  ]);
});

test('the service refuses structured input with no verification method before writing', async () => {
  const service = serviceWith({ project: { create: async () => assert.fail('must not insert') } });
  await assert.rejects(
    () => service.create(OWNER_ID, {
      title: 'Incomplete',
      acceptanceCriteriaItems: [{ text: 'the suite passes' }],
    } as never),
    /requires a verificationMethod/,
  );
});

test('create refuses a null acceptanceCriteriaItems rather than reading it as a clear', async () => {
  const service = serviceWith({ project: { create: async () => assert.fail('must not insert') } });
  await assert.rejects(
    () => service.create(OWNER_ID, {
      title: 'Ambiguous',
      acceptanceCriteriaItems: null,
    } as never),
    /must be an array/,
  );
});

// The status vocabulary is the work's, not a reader's list's: a project is OPEN, was achieved
// (DONE), or was abandoned (CANCELLED). Filing — archived, hidden — is a different fact about a
// different thing and must not be spelled by overwriting this one.
test('project status is the work’s lifecycle, in the same words its tasks use', () => {
  assert.deepEqual(Object.values(ProjectStatus), ['OPEN', 'DONE', 'CANCELLED']);
  for (const filing of ['ACTIVE', 'ARCHIVED', 'HIDDEN']) {
    assert.equal(Object.values<string>(ProjectStatus).includes(filing), false);
  }
});

test('a new project starts OPEN without the caller saying so', async () => {
  let created: any;
  const service = serviceWith({
    project: {
      create: async (args: any) => {
        created = args.data;
        return {
          id: PROJECT_ID,
          status: 'OPEN',
          ...args.data,
          members: [],
          runtime: { coordinatorGeneration: 0n },
        };
      },
    },
  });

  await service.create(OWNER_ID, { title: 'Fresh' } as never);

  // Left to the column default rather than written here, so one place decides what "new" means.
  assert.equal(created.status, undefined);
});

test('the index is owner-scoped and newest first, and narrows only when asked', async () => {
  const queries: any[] = [];
  let rawQueries = 0;
  const service = serviceWith({
    project: {
      findMany: async (args: any) => {
        queries.push(args);
        return [];
      },
    },
    $queryRaw: async () => {
      rawQueries += 1;
      return [];
    },
  });

  await service.list(OWNER_ID);
  await service.list(OWNER_ID, ProjectStatus.DONE as never);

  assert.deepEqual(queries[0].where, { ownerId: OWNER_ID });
  assert.deepEqual(queries[0].orderBy, { createdAt: 'desc' });
  // Counted, not embedded: `GET /task-lists/:id` embeds its tasks and had to grow an escape
  // hatch when one list reached 27k of them. The two coordination rows are bounded the same way —
  // at most one apiece, joined by their own key — and are folded into two fields on the way out.
  assert.deepEqual(queries[0].select, {
    id: true,
    title: true,
    status: true,
    doneBy: true,
    doneById: true,
    doneAt: true,
    acceptedGaps: true,
    goal: true,
    createdAt: true,
    updatedAt: true,
    members: { where: { role: 'COORDINATOR' }, select: { agentId: true } },
    runtime: { select: { coordinatorGeneration: true } },
    // The coordinator's conversation, for what it is doing — its state columns and nothing else.
    coordinatorSession: {
      select: {
        finishedAt: true,
        turnState: true,
        engineTurnActive: true,
        runningSubagents: true,
        lastTurnAt: true,
        _count: { select: { approvals: { where: { status: 'PENDING' } } } },
      },
    },
  });
  assert.equal(queries[0].include, undefined);
  assert.deepEqual(queries[1].where, { ownerId: OWNER_ID, status: 'DONE' });
  // An empty page has no task or blocker groups to discover.
  assert.equal(rawQueries, 0);
});

/** A queued landing, as the page's one in-flight read answers it. */
const inFlightRow = (projectId: string, id: string) => ({
  id, projectId, state: 'QUEUED', kind: 'LAND_TASK', targetRef: 'refs/heads/project/bg',
  upstreamRef: 'refs/heads/main', createdAt: new Date(),
});

// The one claim a fake Prisma can settle about the buckets: what they COST. Their values are
// SQL and are checked against a real server, and against the project page's own numbers, in
// project-list-rollup.pg.spec.ts.
test('the index buckets every project in one aggregate, not one query per project', async () => {
  const listed = ['a1', 'b2', 'c3'].map((id) => ({
    id,
    members: [],
    runtime: { coordinatorGeneration: 0n },
  }));
  let rawQueries = 0;
  let bindingReads = 0;
  const service = serviceWith({
    project: { findMany: async () => listed },
    projectCodebase: {
      findMany: async () => {
        bindingReads += 1;
        return [{ projectId: 'a1', upstreamRef: 'main', integrationRef: 'refs/heads/project/bg',
          integrationRefSource: 'EXPLICIT', integrationStartedAt: new Date('2026-07-30T00:00:00.000Z'),
          mergeCheckCommand: null, mergeCheckTimeoutSeconds: null }];
      },
    },
    $queryRaw: async (...args: unknown[]) => {
      rawQueries += 1;
      if (rawQueries === 2) {
        return [{
          projectId: 'a1',
          userBlockers: 2,
          coordinatorBlockers: 1,
          systemBlockers: 0,
          maxSeverity: 'CRITICAL',
          attentionSinceAt: new Date('2026-07-31T00:00:00.000Z'),
          nextCheckAt: new Date('2026-08-01T01:00:00.000Z'),
        }];
      }
      if (rawQueries === 3) {
        return [{
          projectId: 'a1', kind: 'PROMOTION_APPROVAL', assignee: 'OWNER', assigneeReason: 'DEFAULT',
          count: 1, oldestWaitingSince: new Date('2026-07-31T12:00:00.000Z'), nextEscalationAt: null,
        }];
      }
      // The page's in-flight jobs, read by the same function the project page uses.
      if (rawQueries === 4) return [inFlightRow('a1', 'j1'), inFlightRow('a1', 'j2')];
      // Two of the three projects grouped; `c3` has no tasks and so has no row here at all.
      return [
        { projectId: 'a1', taskCount: 15, running: 1, ready: 2, blocked: 3,
          awaitingVerification: 0, done: 4, failed: 0, cancelled: 5,
          lastActivityAt: new Date('2026-08-01T00:00:00.000Z') },
        { projectId: 'b2', taskCount: 9, running: 0, ready: 0, blocked: 0,
          awaitingVerification: 0, done: 9, failed: 0, cancelled: 0,
          lastActivityAt: new Date('2026-08-02T00:00:00.000Z') },
      ];
    },
  });

  const rows: any[] = await service.list(OWNER_ID);

  // Page-wide overlays, none of which grows with the number of projects: the task rollup, open
  // blockers, the exception items behind them (§7.1 V1), the integration bindings and the jobs in
  // flight on them — the last read through the project page's own reader, so the two rows state
  // one job the same way.
  assert.equal(rawQueries, 4);
  assert.equal(bindingReads, 1);
  // The line each project lands on, read through the one definition of "which line is this" and
  // stated as a branch name: null for the two bindings nobody decided a line for.
  const { inFlight, ...line } = rows[0].integration;
  assert.deepEqual(line, { line: 'PROJECT_BRANCH', ref: 'project/bg', activeJobCount: 2 });
  assert.equal(inFlight.jobId, 'j1');
  assert.equal(rows[1].integration, null);
  assert.deepEqual(rows[0].buckets, {
    running: 1, ready: 2, blocked: 3, awaitingVerification: 0, done: 4, failed: 0, cancelled: 5,
  });
  assert.deepEqual(rows[0].lastActivityAt, new Date('2026-08-01T00:00:00.000Z'));
  // A project the aggregate had nothing to say about is seven zeroes and no activity, never a row
  // missing the fields: one shape for every element, so no client has to handle two.
  assert.deepEqual(rows[2].buckets, {
    running: 0, ready: 0, blocked: 0, awaitingVerification: 0, done: 0, failed: 0, cancelled: 0,
  });
  assert.equal(rows[2].lastActivityAt, null);
  assert.deepEqual(rows[0].attention, {
    userBlockers: 2,
    coordinatorBlockers: 1,
    systemBlockers: 0,
    maxSeverity: 'CRITICAL',
    attentionSinceAt: new Date('2026-07-31T00:00:00.000Z'),
    nextCheckAt: new Date('2026-08-01T01:00:00.000Z'),
    // The item behind the count (§7.1 V1): what the owner is being asked to do, by the same
    // classifier the push and the Needs-you count use.
    ownerItems: [{
      kind: 'PROMOTION_APPROVAL',
      count: 1,
      oldestWaitingSince: new Date('2026-07-31T12:00:00.000Z'),
    }],
    coordinatorItems: null,
    startRequest: null,
    doneRequest: null,
  });
  assert.deepEqual(rows[2].attention, {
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
  });
  // The established tally shape is kept, now sourced from the same aggregate. The missing group
  // for c3 means it has no tasks, so its explicit total is zero.
  assert.deepEqual(rows.map((row) => row._count.tasks), [15, 9, 0]);
});

test('the sidebar reads queued and running integration work once for the whole page', async () => {
  const ids = ['a1', 'b2', 'c3'];
  let bindingReads = 0;
  let rawQueries = 0;
  const service = serviceWith({
    project: { findMany: async () => ids.map((id) => ({ id })) },
    projectCodebase: {
      findMany: async (args: any) => {
        bindingReads += 1;
        assert.deepEqual(args.where, { projectId: { in: ids }, ...LIVE_BINDING_WHERE });
        return [{ projectId: ids[0], upstreamRef: 'main', integrationRef: 'refs/heads/project/bg',
          integrationRefSource: 'EXPLICIT', integrationStartedAt: null,
          mergeCheckCommand: null, mergeCheckTimeoutSeconds: null }];
      },
    },
    // The count and the line's job come from the one in-flight read, so what it leaves out is in neither.
    $queryRaw: async (sql: { sql: string }) => {
      rawQueries += 1;
      return sql.sql.includes('in_flight_jobs')
        ? [inFlightRow(ids[0], 'job')] : [];
    },
  });
  const rows = await service.listSidebar(OWNER_ID);
  assert.equal(bindingReads, 1);
  assert.equal(rawQueries, 6,
    'the sidebar keeps its page-wide task/attention readers, the closed-landing read, the one in-flight read and the one fuse read');
  const { inFlight, ...line } = rows[0].integration!;
  assert.deepEqual(line, { line: 'PROJECT_BRANCH', ref: 'project/bg', activeJobCount: 1 });
  assert.equal(inFlight?.jobId, 'job');
  assert.deepEqual(rows[0].buckets, { running: 0 }, 'integration work is not a task session');
  assert.deepEqual(rows[0].taskCounts, { done: 0, failed: 0, total: 0 });
  assert.equal(rows[1].integration, null);
});

test('the sidebar maps the maintained task tally and gives missing rollups zero counts', async () => {
  let tallyReads = 0;
  const service = serviceWith({
    project: {
      findMany: async (args: any) => {
        assert.deepEqual(args.where, { ownerId: OWNER_ID, status: ProjectStatus.OPEN });
        assert.ok(!('tasks' in args.select) && !('_count' in args.select),
          'the polling project select does not aggregate task rows');
        return [{ id: 'a1' }, { id: 'empty' }];
      },
    },
    projectCodebase: { findMany: async () => [] },
    $queryRaw: async (query: Prisma.Sql) => {
      if (!query.sql.includes('"project_task_status_count"')) return [];
      tallyReads += 1;
      return [{
        projectId: 'a1', running: 2, done: 3, failed: 4, total: 12,
        lastActivityAt: null,
      }];
    },
  });

  const rows = await service.listSidebar(OWNER_ID);
  assert.equal(tallyReads, 1, 'all project tallies ride in the sidebar reader');
  assert.deepEqual(rows[0].taskCounts, { done: 3, failed: 4, total: 12 });
  assert.deepEqual(rows[0].buckets, { running: 2 });
  assert.deepEqual(rows[1].taskCounts, { done: 0, failed: 0, total: 0 });
});

// A project recorded done while its landing still runs stays on the rail, under its own status, with its
// progress: without its row the session list could only say DONE over a landing that runs.
test('the sidebar also lists a closed project whose landing is still in flight', async () => {
  let where: any;
  let rollupSql = '';
  let rollupValues: unknown[] = [];
  const service = serviceWith({
    project: {
      findMany: async (args: any) => {
        where = args.where;
        return [{ id: 'open1', status: 'OPEN' }, { id: 'done1', status: 'DONE' }];
      },
    },
    projectCodebase: { findMany: async () => [] },
    $queryRaw: async (query: Prisma.Sql) => {
      if (query.sql.includes('"project_landing_candidate" c')) {
        assert.match(query.sql, /"status" <> 'OPEN'/);
        assert.match(query.sql, /"kind" <> 'OBSERVE_LANDING'/);
        return [{ id: 'done1' }];
      }
      if (query.sql.includes('"project_task_status_count"')) {
        rollupSql = query.sql;
        rollupValues = [...renderRawQuery([query]).values];
        return [{ projectId: 'done1', running: 0, done: 17, failed: 0, total: 17, lastActivityAt: null }];
      }
      return [];
    },
  });
  const rows = await service.listSidebar(OWNER_ID);
  assert.deepEqual(where, { ownerId: OWNER_ID, OR: [{ status: ProjectStatus.OPEN }, { id: { in: ['done1'] } }] });
  assert.match(rollupSql, /proj\."id" = ANY\(/);
  assert.ok(rollupValues.some((value) => Array.isArray(value) && value.includes('done1')),
    'the rollup counts the closed project too');
  assert.deepEqual(rows.map((row) => [row.id, row.status]), [['open1', 'OPEN'], ['done1', 'DONE']]);
  assert.deepEqual(rows[1].taskCounts, { done: 17, failed: 0, total: 17 });
});

// The project sessions page offers to start a project nobody has started, and reads which ones
// those are off this row rather than off a project document per page.
test('the sidebar says when each project was started, and null for one nobody has', async () => {
  const startedAt = new Date('2026-10-05T16:00:00.000Z');
  const service = serviceWith({
    project: {
      findMany: async (args: any) => {
        assert.equal(args.select.startedAt, true, 'the rail selects startedAt');
        return [{ id: 'running', startedAt }, { id: 'waiting', startedAt: null }];
      },
    },
    projectCodebase: { findMany: async () => [] },
    $queryRaw: async () => [],
  });

  const rows = await service.listSidebar(OWNER_ID);
  assert.deepEqual(rows.map((row) => row.startedAt), [startedAt, null]);
});

// A landing is no session, so a workspace row runs with one off this field.
test('the sidebar names the workspace each project\'s coordinator runs in, and null with no coordinator', async () => {
  const service = serviceWith({
    project: {
      findMany: async (args: any) => {
        assert.equal(args.select.coordinatorSession.select.workspaceId, true, 'the rail selects the workspace');
        return [{ id: 'led', coordinatorSession: { workspaceId: 'w1', runningSubagents: [], _count: { approvals: 0 } } }, { id: 'bare', coordinatorSession: null }];
      },
    },
    projectCodebase: { findMany: async () => [] },
    $queryRaw: async () => [],
  });

  const rows = await service.listSidebar(OWNER_ID);
  assert.deepEqual(rows.map((row) => row.coordinatorWorkspaceId), ['w1', null]);
});

// The sidebar's working dot and its order both read this, so it has to be the session list's own
// spinner: a project whose coordinator the list shows spinning must not read idle, nor the reverse.
test('the index says whether each coordinator is working, exactly when the session list spins', async () => {
  const lastTurnAt = new Date('2026-09-26T13:46:00.000Z');
  const conversation = (over: Record<string, unknown>) => ({
    status: 'AWAITING_INPUT',
    engineTurnActive: false,
    runningSubagents: [],
    lastTurnAt,
    _count: { approvals: 0 },
    ...over,
  });
  const cases: Array<[string, unknown, boolean | null]> = [
    ['dispatched turn', conversation({ turnState: 'IN_FLIGHT', status: 'RUNNING' }), true],
    ['turn the runtime started for itself', conversation({ engineTurnActive: true }), true],
    ['sub-agent still going', conversation({ runningSubagents: ['agent-1'] }), true],
    ['waiting for a reply', conversation({}), false],
    ['queued, not yet dispatched', conversation({ turnState: 'QUEUED', status: 'PENDING' }), false],
    ['finished', conversation({ status: 'SUCCEEDED' }), false],
    ['asking somebody mid-turn', conversation({ turnState: 'IN_FLIGHT', status: 'RUNNING', _count: { approvals: 1 } }), false],
    ['no coordinator bound', null, null],
  ];
  const service = serviceWith({
    project: {
      findMany: async () => cases.map(([title, coordinatorSession], index) => ({
        id: `p${index}`, title, members: [], runtime: { coordinatorGeneration: 0n }, coordinatorSession,
      })),
    },
    projectCodebase: { findMany: async () => [] },
    $queryRaw: async () => [],
  });

  const rows: any[] = await service.list(OWNER_ID);

  for (const [index, [title, , working]] of cases.entries()) {
    assert.deepEqual(
      rows[index].coordinatorActivity,
      working === null ? null : { working, lastTurnAt },
      title,
    );
    // The row carries the answer, not the session row it was read from.
    assert.equal(rows[index].coordinatorSession, undefined, title);
  }
});

test('concurrent identical project indexes share one aggregate without caching it', async () => {
  const found = deferred<any[]>();
  let projectReads = 0;
  let aggregateReads = 0;
  const service = serviceWith({
    project: {
      findMany: async () => {
        projectReads += 1;
        return found.promise;
      },
    },
    projectCodebase: { findMany: async () => [] },
    $queryRaw: async () => {
      aggregateReads += 1;
      return [];
    },
  });

  const first = service.list(OWNER_ID, ProjectStatus.OPEN as never);
  const second = service.list(OWNER_ID, ProjectStatus.OPEN as never);

  assert.equal(first, second, 'both callers share the exact in-flight promise');
  assert.equal(projectReads, 1);
  found.resolve([{ id: PROJECT_ID, members: [], runtime: { coordinatorGeneration: 0n } }]);
  await Promise.all([first, second]);
  assert.equal(
    aggregateReads,
    3,
    'the task rollup, the blockers and the items for both callers',
  );

  await service.list(OWNER_ID, ProjectStatus.OPEN as never);
  assert.equal(projectReads, 2, 'settlement removes the promise; the next request reads fresh state');
  assert.equal(aggregateReads, 6);
});

// What a fake can say about the READY lane's cost: where the dependency walk sits in it. That the
// narrowing leaves every bucket where it was is proved on real PostgreSQL, retired prerequisites
// included, in project-list-rollup.pg.spec.ts.
test('the index asks the cheap prerequisite guard before it walks a dependency chain', async () => {
  const statements: string[] = [];
  const service = serviceWith({
    project: { findMany: async () => [{ id: PROJECT_ID, members: [], runtime: { coordinatorGeneration: 0n } }] },
    projectCodebase: { findMany: async () => [] },
    $queryRaw: async (query: Prisma.Sql) => {
      statements.push(query.sql);
      return [];
    },
  });
  await service.list(OWNER_ID);

  const rollup = statements.find((sql) => sql.includes('AS "workState"'));
  assert.ok(rollup, 'the task rollup was read');
  const end = rollup.indexOf("THEN 'READY'");
  // From the WHEN after the arm before it: the arm's own predicates may hold a CASE WHEN (the turn state's).
  const ready = rollup.slice(rollup.indexOf('WHEN ', rollup.lastIndexOf("THEN '", end - 1)), end);
  const guard = ready.indexOf(everyPrerequisiteDoneOrRetiredSql('t'));
  const walk = ready.indexOf('task_dependency_tail_id');
  assert.notEqual(guard, -1, 'the READY lane is narrowed by the guard');
  assert.notEqual(walk, -1, 'and is still the execute predicate, chain walk included');
  assert.ok(guard < walk, 'the guard is asked before the walk it is there to spare');
  assert.doesNotMatch(everyPrerequisiteDoneOrRetiredSql('t'), /task_dependency_tail_id/u,
    'a guard that walked the chain itself would spare nothing');
});

test('the detail read reports progress without loading the project’s tasks', async () => {
  let tallyArgs: any;
  let findFirstArgs: any;
  const service = serviceWith({
    project: {
      findFirst: async (args: any) => {
        findFirstArgs = args;
        return {
          id: PROJECT_ID,
          title: 'Ship it',
          // A number the database would not produce for this fixture's buckets (2 + 1). It is here
          // so that reporting `3` below can only mean the total came off the tally: a read that
          // went back to asking the relation for `_count.tasks` would report THIS.
          _count: { tasks: 99 },
          members: [],
          runtime: { coordinatorGeneration: 0n },
        };
      },
    },
    // The tally is the maintained one (0282): rows read by primary key, not a groupBy over this
    // project's tasks. A read that went back to the groupBy would find no delegate here.
    projectRuling: { findMany: async () => [] },
    projectSettingChange: { findMany: async () => [] },
    projectTextTranslation: { findUnique: async () => null },
    projectLandingPolicy: { findUnique: async () => null },
    projectTaskStatusCount: {
      findMany: async (args: any) => {
        tallyArgs = args;
        return [
          { status: 'DONE', count: 2 },
          { status: 'OPEN', count: 1 },
        ];
      },
    },
    task: {
      findMany: async () => assert.fail('the detail read must not load the project’s tasks'),
      groupBy: async () => assert.fail('the detail read must not tally the project’s tasks'),
    },
    // A project with no stated criteria has nothing for the satisfaction read, the landing lane
    // beside it, or the independence lane beside that, to answer about. All three are still
    // asked, and all three ask THIS delegate: the serving work each folds — its settlement facts,
    // its merge receipts, and the sessions that ran it — arrives as a nested select on a criterion
    // query rather than as a task read, which is why the refusal above still holds with them in
    // place.
    projectAcceptanceCriterionDefinition: { findMany: async () => [] },
    // The landing lane's second statement: this project's binding, which says which branches its
    // receipts have to name. No binding here, so it is read the way a project without one is.
    projectCodebase: { findFirst: async () => null },
    // The independence lane's second statement: who wrote each criterion, which cannot be a
    // nested select because 0251 puts no foreign key on `definition_id`.
    projectCriteriaAuthorship: { findMany: async () => [] },
    // The projection's second input, and the one statement `derivedDone` added to this read: the
    // newest standard-set confirmation. None on record, so the projection withholds
    // `STANDARD_SET_UNCONFIRMED` — which is what a project whose criteria nobody has confirmed
    // gets, and not a refusal to answer.
    projectStandardSetConfirmation: { findFirst: async () => null },
    // The landing reasons' one project-wide input: the landings and merges into the upstream in
    // flight. None here.
    projectIntegrationJob: { findMany: async () => [] },
    // The project's blockers, read in one raw statement beside the lanes above.
    $queryRaw: async () => [],
  });

  const project = await service.get(OWNER_ID, PROJECT_ID);

  assert.deepEqual(project.tasksByStatus, { DONE: 2, OPEN: 1 });
  assert.equal(project._count.tasks, 3, 'the total is the sum of the tally above');
  assert.equal(findFirstArgs.include._count, undefined,
    'the detail read must not ask the relation for a second aggregate over the same rows');
  assert.deepEqual(tallyArgs.where, { projectId: PROJECT_ID, count: { gt: 0 } },
    'the tally is read by project, and a status this project no longer has is not in the map');
  // The task tally is a PROCESS measure and it is the only one left: migration 0229 removed the
  // acceptance judgment, so nothing on this read concludes anything about the stated criteria.
  assert.equal('acceptance' in project, false,
    'a standing that would always read the same thing is not a standing');
});

test('the detail read serves the authored criteria and no second representation of them', async () => {
  const text = '项目完成时：1. build； 2. boot';
  const service = serviceWith({
    project: {
      findFirst: async () => ({
        id: PROJECT_ID,
        title: 'LFS',
        acceptanceCriterionDefinitions: [{
          id: CRITERION_A_ID,
          ordinal: 1,
          text,
          verificationMethod: 'Human review against direct evidence for this migrated criterion',
          revision: 1,
          contentHash: 'a'.repeat(64),
        }],
        _count: { tasks: 0 },
        members: [],
        runtime: { coordinatorGeneration: 0n },
      }),
    },
    task: { groupBy: async () => assert.fail('the detail read must not tally the project’s tasks') },
    projectTaskStatusCount: { findMany: async () => [] },
    projectRuling: { findMany: async () => [] },
    projectSettingChange: { findMany: async () => [] },
    projectTextTranslation: { findUnique: async () => null },
    projectLandingPolicy: { findUnique: async () => null },
    projectAcceptanceCriterionDefinition: {
      findMany: async () => [{ id: CRITERION_A_ID, ordinal: 1, revision: 1, servingTasks: [] }],
    },
    projectCodebase: { findFirst: async () => null },
    projectCriteriaAuthorship: { findMany: async () => [] },
    // The projection's second input, and the one statement `derivedDone` added to this read: the
    // newest standard-set confirmation. None on record, so the projection withholds
    // `STANDARD_SET_UNCONFIRMED` — which is what a project whose criteria nobody has confirmed
    // gets, and not a refusal to answer.
    projectStandardSetConfirmation: { findFirst: async () => null },
    // The landing reasons' one project-wide input: the landings and merges into the upstream in
    // flight. None here.
    projectIntegrationJob: { findMany: async () => [] },
    // The project's blockers, read in one raw statement beside the lanes above.
    $queryRaw: async () => [],
  });

  const project: any = await service.get(OWNER_ID, PROJECT_ID);

  assert.deepEqual(project.acceptanceCriteriaItems.map((item: any) => item.text), [text]);
  // 0229 removed the legacy text column, its LEGACY_TEXT/STRUCTURED marker and the ambiguity
  // review that existed to warn about a parse. There is one representation now, so there is
  // nothing for a second one to disagree with.
  assert.equal('acceptanceCriteriaMigration' in project, false);
  assert.equal('acceptanceCriteria' in project, false);
  assert.equal('acceptanceCriteriaFormat' in project, false);
});

test('the detail item is the authored declaration, with no derived verdict beside it', async () => {
  const definition = {
    id: CRITERION_A_ID,
    ordinal: 1,
    text: 'the suite passes',
    verificationMethod: 'Run npm test and require exit code 0',
    completionCriterionOverrideReason: null,
    revision: 2,
    contentHash: 'a'.repeat(64),
  };
  const service = serviceWith({
    project: {
      findFirst: async () => ({
        id: PROJECT_ID,
        title: 'LFS',
        acceptanceCriterionDefinitions: [definition],
        _count: { tasks: 0 },
        members: [],
        runtime: { coordinatorGeneration: 0n },
      }),
    },
    task: { groupBy: async () => assert.fail('the detail read must not tally the project’s tasks') },
    projectTaskStatusCount: { findMany: async () => [] },
    projectRuling: { findMany: async () => [] },
    projectSettingChange: { findMany: async () => [] },
    projectTextTranslation: { findUnique: async () => null },
    projectLandingPolicy: { findUnique: async () => null },
    projectAcceptanceCriterionDefinition: {
      findMany: async () => [{ id: CRITERION_A_ID, ordinal: 1, revision: 2, servingTasks: [] }],
    },
    projectCodebase: { findFirst: async () => null },
    // Nobody recorded who wrote this criterion, which is the case the independence lane reports
    // as INDEPENDENT rather than as a fourth kind of doubt — see the assertion below.
    projectCriteriaAuthorship: { findMany: async () => [] },
    // The projection's second input, and the one statement `derivedDone` added to this read: the
    // newest standard-set confirmation. None on record, so the projection withholds
    // `STANDARD_SET_UNCONFIRMED` — which is what a project whose criteria nobody has confirmed
    // gets, and not a refusal to answer.
    projectStandardSetConfirmation: { findFirst: async () => null },
    // The landing reasons' one project-wide input: the landings and merges into the upstream in
    // flight. None here.
    projectIntegrationJob: { findMany: async () => [] },
    // The project's blockers, read in one raw statement beside the lanes above.
    $queryRaw: async () => [],
  });

  const project: any = await service.get(OWNER_ID, PROJECT_ID);

  // Exactly the stored row, plus what the projection derives: `key`, the name a caller uses for
  // this criterion, which is its own id and not a reading of its text; and the work side's answer
  // about it, which is a reading of TASK rows and still not of this one. `currentStatus` was a
  // projection over acceptance conclusions, and 0229 removed those: reporting a constant
  // 'UNDECIDED' forever would be a verdict pretending to be a reading. Nothing below judges what
  // the criterion says — no work is filed against it, so no work has met it.
  assert.deepEqual(project.acceptanceCriteriaItems[0], {
    ...definition,
    // Migration 0545: met by its tasks (the default), so it carries no confirmation.
    satisfiedBy: 'TASKS',
    confirmation: null,
    key: criterionKeyOf(CRITERION_A_ID),
    satisfied: false,
    unmet: [{ clause: 'NO_WORK_SERVES_IT', heldUpBy: [] }],
    // And whether that work is on the default branch, which is a different question about the
    // same work and never an input to the one above it. Nobody serves this criterion, so there is
    // no receipt to have read: UNKNOWN, which is the absence of evidence and not a claim that
    // nothing merged.
    landing: 'UNKNOWN',
    // And whether the conversation that wrote this criterion is also the one producing its
    // evidence — the one fact of the five that can withhold settlement while the rest read green,
    // so it has to leave the server rather than only reach `project.status`. This fixture records
    // no author, and an author nobody recorded cannot stand on both sides of an equality: it is
    // INDEPENDENT, with nothing to name and nothing to repair. Unlike `satisfied`, the fields are
    // present rather than omitted — the absence of an author is an ANSWER here, not a gap.
    independence: 'INDEPENDENT',
    conflicts: [],
    remedy: null,
    // Board 02 I (0555): no move brought it here.
    movedFrom: null,
  });
  assert.equal(project.acceptanceCriteriaItems[0].key, uuidToBase62(CRITERION_A_ID));

  // And the projection the column is written from, served whole so a client renders WHY rather
  // than re-deriving the rule. The two halves of this assertion are the derivation's own:
  // EVERY clause that does not hold is reported rather than the first, and each criterion carries
  // the same three lane answers the rows above were folded from — one fold, so the document and
  // `project.status` cannot disagree.
  assert.equal(project.derivedDone.done, false);
  assert.equal(project.derivedDone.status, 'OPEN');
  assert.equal(project.derivedDone.confirmation, 'UNCONFIRMED');
  assert.deepEqual(project.derivedDone.withheld, [
    // No work serves it, so nothing has met it.
    'CRITERION_UNSATISFIED',
    // And nothing proves it landed — a different question about the same absence.
    'CRITERION_UNLANDED',
    // And the set nobody has confirmed. Three clauses, not the first one.
    'STANDARD_SET_UNCONFIRMED',
  ]);
  assert.deepEqual(project.derivedDone.criteria, [{
    definitionId: CRITERION_A_ID,
    satisfied: false,
    satisfiedBy: 'TASKS',
    confirmation: null,
    landing: 'UNKNOWN',
    independence: 'INDEPENDENT',
    conflicts: [],
    remedy: null,
    // Why its work is not on main by a receipt of its own: nothing is filed under it, so there is
    // no receipt to stand on — the reason a card groups it by, decided here and not by the card.
    landingReason: 'NO_RECEIPT',
    // Which of the three clauses THIS criterion trips, carried with it so a reader groups the
    // criteria by clause without restating the predicates — and two rather than three, which is
    // the difference between this criterion and the project's own list above.
    withheld: ['CRITERION_UNSATISFIED', 'CRITERION_UNLANDED'],
  }]);
  // And every number a card prints, counted once from those same answers: on main plus each reason
  // adds up to the MET criteria, so no two numbers on one card can disagree — and this unmet one is
  // counted in `criteria` alone, never as "no receipt" (project page parity G1, 2026-11-19).
  assert.deepEqual(project.derivedDone.counts, {
    criteria: 1,
    met: 0,
    landed: 0,
    onMain: 0,
    byReason: { IN_FLIGHT: 0, ON_PROJECT_BRANCH: 0, NOTHING_TO_LAND: 0, NO_RECEIPT: 0, NO_BRANCH: 0, CODELESS: 0 },
  });
});

test('someone else’s project is a 404, not an empty project', async () => {
  const service = serviceWith({
    project: { findFirst: async () => null },
    // remove() authorizes with the row lock rather than a findFirst — an id nobody owns locks
    // nothing, which is the same 404.
    $transaction: async (fn: any) =>
      fn({ $queryRaw: async () => [], task: { count: async () => 0 } }),
  });

  await assert.rejects(() => service.get(OWNER_ID, PROJECT_ID), /project not found/);
  await assert.rejects(
    () => service.update(OWNER_ID, PROJECT_ID, { title: 'mine now' } as never),
    /project not found/,
  );
  await assert.rejects(() => service.remove(OWNER_ID, PROJECT_ID), /project not found/);
});

test('an update writes only the fields it was sent, and null clears one', async () => {
  const writes: any[] = [];
  const prisma: any = {
    project: {
      findFirst: async () => ({ id: PROJECT_ID }),
      update: async (args: any) => {
        writes.push(args.data);
        return {
          id: PROJECT_ID,
          ...args.data,
          members: [],
          runtime: { coordinatorGeneration: 0n },
        };
      },
    },
    // The project row's lock and the write are one transaction (see ProjectsService.update).
    $queryRaw: async () => [{ id: PROJECT_ID }],
  };
  prisma.$transaction = async (fn: any) => fn(prisma);
  const service = serviceWith(prisma);

  // Settling a project must not blank the goal that says what it was for. Since 0229 DONE is an
  // ordinary field write too — it is asserted separately, in the removal suites. A status other
  // than DONE takes the DONE record with it (migration 0345): who recorded a DONE is a fact about a
  // DONE, so it is part of the same write rather than a field of its own. And a status other than
  // OPEN takes any Reopen press with it (migration 0469), since a press is about an OPEN project.
  await service.update(OWNER_ID, PROJECT_ID, { status: ProjectStatus.CANCELLED } as never);
  assert.deepEqual(writes[0], {
    status: 'CANCELLED',
    doneBy: null,
    doneById: null,
    doneAt: null,
    doneCriteriaDigest: null,
    doneTaskEpochs: Prisma.DbNull,
    acceptedGaps: [],
    reopenedAt: null,
    reopenedFacts: Prisma.DbNull,
  });

  await service.update(OWNER_ID, PROJECT_ID, { goal: null, title: 'Renamed' } as never);
  assert.deepEqual(writes[1], { title: 'Renamed', goal: null });
});

// The edit under test is a REORDER plus a promotion of one criterion's verification method up the
// HUMAN → VERIFICATION → EXECUTABLE ladder. It has to be a promotion rather than the reworded text
// it used to be, because a rewriting's direction cannot be read and an edit whose direction cannot
// be read no longer lands at all — it is held as a proposal, which
// `criteria-weakening-intent.pg.spec.ts` covers. A step UP the ladder is the tightening this write
// path still applies, and it moves `revision` for the same reason a reworded text did: the
// definition changed.
test('a structured update preserves ids and revisions across reorder, and increments only an edit', async () => {
  const definitionWrites: any[] = [];
  const authorshipWrites: any[] = [];
  const projectWrites: any[] = [];
  const finalDefinitions = [
    {
      id: CRITERION_B_ID, ordinal: 1, text: 'Image boots', verificationMethod: 'Smoke the image',
      completionCriterionOverrideReason: 'A person judges the visible product behaviour',
      revision: 1, contentHash: 'b'.repeat(64),
    },
    {
      id: CRITERION_A_ID, ordinal: 2, text: 'Build succeeds', verificationMethod: 'EXECUTABLE',
      completionCriterionOverrideReason: 'This fixture exercises structured persistence',
      revision: 3, contentHash: 'a'.repeat(64),
    },
  ];
  const prisma: any = {
    project: {
      findFirst: async () => ({ id: PROJECT_ID }),
      update: async (args: any) => {
        projectWrites.push(args.data);
        if (args.include) {
          return {
            id: PROJECT_ID,
            status: 'OPEN',
            acceptanceCriterionDefinitions: finalDefinitions,
            members: [],
            runtime: { coordinatorGeneration: 0n },
          };
        }
        return { id: PROJECT_ID };
      },
    },
    projectAcceptanceCriterionDefinition: {
      findMany: async () => [
        {
          id: CRITERION_A_ID, text: 'Build succeeds', verificationMethod: 'VERIFICATION',
          completionCriterionOverrideReason: 'This fixture exercises structured persistence',
          revision: 2,
        },
        {
          id: CRITERION_B_ID, text: 'Image boots', verificationMethod: 'Smoke the image',
          completionCriterionOverrideReason: 'A person judges the visible product behaviour',
          revision: 1,
        },
      ],
      updateMany: async (args: any) => definitionWrites.push(['vacate', args.data]),
      deleteMany: async (args: any) => definitionWrites.push(['delete', args.where]),
      update: async (args: any) => definitionWrites.push(['update', args.where.id, args.data]),
      create: async () => assert.fail('retained ids must not create replacement definitions'),
    },
    projectCriteriaAuthorship: {
      createMany: async (args: any) => { authorshipWrites.push(args); },
    },
    $queryRaw: async () => [{
      config_revision: 0n,
      status: 'OPEN',
    }],
  };
  prisma.$transaction = async (fn: any) => fn(prisma);

  const updated: any = await serviceWith(prisma).update(OWNER_ID, PROJECT_ID, {
    acceptanceCriteriaItems: [
      {
        id: CRITERION_B_ID, text: 'Image boots', verificationMethod: 'Smoke the image',
        completionCriterionOverrideReason: 'A person judges the visible product behaviour',
      },
      {
        id: CRITERION_A_ID, text: 'Build succeeds', verificationMethod: 'EXECUTABLE',
        completionCriterionOverrideReason: 'This fixture exercises structured persistence',
      },
    ],
  } as never);

  // One project write, and it carries no criteria: 0229 removed the compatibility text column and
  // its format marker, so a criteria edit writes the definition rows and nothing on `project`.
  assert.equal(projectWrites.length, 1);
  assert.deepEqual(projectWrites[0], {});
  assert.deepEqual(definitionWrites[2], ['update', CRITERION_B_ID, {
    ordinal: 1,
    text: 'Image boots',
    verificationMethod: 'Smoke the image',
    completionCriterionOverrideReason: 'A person judges the visible product behaviour',
    satisfiedBy: 'TASKS',
    contentHash: definitionWrites[2][2].contentHash,
    revision: 1,
  }]);
  assert.deepEqual(definitionWrites[3], ['update', CRITERION_A_ID, {
    ordinal: 2,
    text: 'Build succeeds',
    verificationMethod: 'EXECUTABLE',
    completionCriterionOverrideReason: 'This fixture exercises structured persistence',
    satisfiedBy: 'TASKS',
    contentHash: definitionWrites[3][2].contentHash,
    revision: 3,
  }]);
  // And it landed: an ADDITIVE edit is applied where it is made, so there is no hold beside it.
  assert.equal('acceptanceCriteriaHold' in updated, false);
  // The authorship rows (migration 0251) name the revisions READ BACK after the writes, not the
  // ones those two updates sent: `project_acceptance_definition_normalize` overwrites what the
  // statement supplies, so a number taken from the caller's arithmetic names a version that does
  // not exist. This double still reports A on revision 2 while the update above sent 3, which is
  // that trap in miniature; the rows themselves are checked against a real server in
  // `criteria-authorship.pg.spec.ts`.
  assert.equal(authorshipWrites.length, 1);
  assert.equal(authorshipWrites[0].skipDuplicates, true,
    'reordering must land on the version already there rather than claim it');
  assert.deepEqual(authorshipWrites[0].data.map((row: any) => [
    row.definitionId, row.revision, row.authoredByType, row.authoredBySessionId,
  ]), [
    [CRITERION_A_ID, 2, 'USER', null],
    [CRITERION_B_ID, 1, 'USER', null],
  ]);
  assert.deepEqual(updated.acceptanceCriteriaItems.map((item: any) => ({
    id: item.id, ordinal: item.ordinal, text: item.text,
    verificationMethod: item.verificationMethod,
    completionCriterionOverrideReason: item.completionCriterionOverrideReason,
    revision: item.revision,
  })), finalDefinitions.map(({ contentHash: _contentHash, ...item }) => item));
  // And the four fields migration 0233 removed are absent from the projection, rather than
  // present and null: a null would still be the criterion saying something about the work.
  for (const item of updated.acceptanceCriteriaItems) {
    for (const gone of ['completionCriterion', 'acceptanceCommand',
      'acceptanceExpectedExitCode', 'evidenceTaskId']) {
      assert.equal(gone in item, false, `${gone} is still projected onto a criterion`);
    }
  }
  // No derived status beside the declaration: 0229 removed what would have derived one.
  for (const item of updated.acceptanceCriteriaItems) {
    assert.equal('currentStatus' in item, false);
  }
});

test('a structured update refuses an id from another project before moving any definition', async () => {
  let mutated = false;
  const prisma: any = {
    project: {
      findFirst: async () => ({ id: PROJECT_ID }),
    },
    projectAcceptanceCriterionDefinition: {
      findMany: async () => [{
        id: CRITERION_A_ID, text: 'Build succeeds', verificationMethod: 'Run npm test', revision: 1,
      }],
      updateMany: async () => { mutated = true; },
      deleteMany: async () => { mutated = true; },
      update: async () => { mutated = true; },
      create: async () => { mutated = true; },
    },
    $queryRaw: async () => [{
      config_revision: 0n,
      status: 'OPEN',
    }],
  };
  prisma.$transaction = async (fn: any) => fn(prisma);

  await assert.rejects(
    () => serviceWith(prisma).update(OWNER_ID, PROJECT_ID, {
      acceptanceCriteriaItems: [{
        id: CRITERION_B_ID, text: 'Not ours', verificationMethod: 'Run npm test',
      }],
    } as never),
    /does not belong to this project's current definitions/,
  );
  assert.equal(mutated, false);
});

/** A `remove()` stub: `tasks` is what the count under the lock finds. */
function removableProject(tasks: number, calls: string[] = []) {
  return {
    prisma: {
      $transaction: async (fn: any) =>
        fn({
          $queryRaw: async (strings: TemplateStringsArray) => {
            calls.push(String.raw({ raw: strings }).includes('FOR UPDATE') ? 'lock' : 'read');
            return [{ id: PROJECT_ID }];
          },
          task: {
            count: async (args: any) => {
              calls.push(`count:${JSON.stringify(args.where)}`);
              return tasks;
            },
            updateMany: async () => assert.fail('deleting a project must not write to any task'),
            deleteMany: async () => assert.fail('deleting a project must not delete any task'),
          },
          // The delete withdraws the project's waiting PROJECT_REOPEN and LANDING_POLICY_CHANGE cards in the same transaction.
          ownerRequest: {
            updateManyAndReturn: async (args: any) => {
              const label = args.where?.kind === 'LANDING_POLICY_CHANGE'
                ? 'settleLandingPolicyChanges'
                : 'settleReopens';
              calls.push(`${label}:${args.data.state}`);
              return [];
            },
          },
          project: {
            delete: async () => {
              calls.push('deleteProject');
              return { id: PROJECT_ID };
            },
          },
        }),
    },
    calls,
  };
}

test('an empty project is deleted, under the lock that makes the count binding', async () => {
  const { prisma, calls } = removableProject(0);

  assert.deepEqual(await serviceWith(prisma).remove(OWNER_ID, PROJECT_ID), { ok: true });

  // The lock comes FIRST: inserting a task that references this project takes FOR KEY SHARE on
  // this row, which FOR UPDATE conflicts with, so nothing can be filed into the project between
  // the count and the delete. Counting first would make the check advisory.
  assert.deepEqual(calls, [
    'lock',
    `count:{"projectId":"${PROJECT_ID}"}`,
    'settleReopens:WITHDRAWN',
    'settleLandingPolicyChanges:WITHDRAWN',
    'deleteProject',
  ]);
});

// The invariant this phase exists to protect: a task's project is what the task is FOR, so there
// is no version of "delete the project" that silently leaves the task without one.
test('a project that still holds tasks is refused, and the tasks keep their project', async () => {
  const { prisma, calls } = removableProject(7);

  await assert.rejects(
    () => serviceWith(prisma).remove(OWNER_ID, PROJECT_ID),
    (e: any) =>
      e.status === 409 && /still holds 7 task\(s\).*cannot be deleted/.test(e.message),
  );

  // Not deleted, and — because the refusal happens inside the transaction — nothing else written.
  assert.equal(calls.includes('deleteProject'), false);
});

// The row lock makes the application check binding; this is what happens to a writer that somehow
// gets past it anyway. The database's own RESTRICT answers, and it must answer with the SAME
// error — one race must not produce two different verdicts on the same question.
test('the database’s RESTRICT is reported as the same 409 the check raises', async () => {
  const service = serviceWith({
    $transaction: async (fn: any) =>
      fn({
        $queryRaw: async () => [{ id: PROJECT_ID }],
        // The count is honest at the moment it runs; the FK is not, a moment later.
        task: { count: async () => 0 },
        ownerRequest: { updateManyAndReturn: async () => [] },
        project: {
          delete: async () => {
            throw Object.assign(
              new PrismaClientKnownRequestError('Foreign key constraint failed', {
                code: 'P2003',
                clientVersion: 'test',
              }),
            );
          },
        },
      }),
  });

  await assert.rejects(
    () => service.remove(OWNER_ID, PROJECT_ID),
    (e: any) => e.status === 409 && /cannot be deleted/.test(e.message),
  );
});
