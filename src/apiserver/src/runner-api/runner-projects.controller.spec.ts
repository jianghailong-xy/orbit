import 'reflect-metadata';
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { BadRequestException, ForbiddenException, RequestMethod } from '@nestjs/common';
import { ProjectStatus } from '@orbit/shared';
import { METHOD_METADATA, PATH_METADATA, ROUTE_ARGS_METADATA } from '@nestjs/common/constants';
import { PublicIdPipe } from '../common/public-id';
import { CreateProjectDto, UpdateProjectDto } from '../projects/dto';
import { RunnerProjectsController } from './runner-projects.controller';

/** The acceptance service this controller also takes. A double rather than a real one: every
 *  scenario in this file is about the project routes, and a scenario that reached acceptance would
 *  say so by failing here. */
function acceptanceDouble(): never {
  return {
    recordMergeEvidence: async () => assert.fail('this scenario does not record merge evidence'),
  } as never;
}

/**
 * The orchestration authorizer, which only the `workspaceId` path consults.
 *
 * It FAILS rather than passing when a scenario that should not need it reaches it: the gate is
 * the whole of what naming a workspace costs, and a test that silently authorized would be
 * asserting the routing while proving nothing about the authority.
 */
function orchestrationDouble(calls?: unknown[][]): never {
  return {
    assert: async (...args: unknown[]) => {
      if (!calls) assert.fail('this scenario does not name a workspace, so nothing to authorize');
      calls.push(args);
      return args[1] as string;
    },
  } as never;
}

/** An authorizer that refuses, the way it does for a session without the grant. */
function orchestrationRefuses(reason = 'orchestration is not enabled for this session'): never {
  return { assert: async () => { throw new ForbiddenException(reason); } } as never;
}


const RUNNER = { id: 'runner-1', ownerId: 'owner-1' } as never;

/** The session the runner injects into an in-session call, already decoded by `publicIdHeaders`. */
const SESSION_ID = '00000000-0000-7000-8000-0000000000c1';

test('getProject reads the project through ProjectsService, scoped to the runner owner', async () => {
  const seen: { ownerId?: string; projectId?: string } = {};
  const expected = {
    id: 'project-1',
    title: 'Crawl',
    goal: 'Index the corpus',
    acceptanceCriteria: 'Every shard reported',
    instructions: 'Work shard by shard',
    status: 'OPEN',
    coordinatorSessionId: 'session-1',
    coordinatorWorkspaceId: 'workspace-1',
    _count: { tasks: 3 },
    tasksByStatus: { OPEN: 2, DONE: 1 },
  };
  const projects = {
    get: async (ownerId: string, projectId: string) => {
      seen.ownerId = ownerId;
      seen.projectId = projectId;
      return expected;
    },
  } as never;
  const controller = new RunnerProjectsController(
    projects,
    acceptanceDouble(),
    {} as never,
    orchestrationDouble(),
  );

  const result = await controller.getProject(RUNNER, 'project-1');

  assert.deepEqual(seen, { ownerId: 'owner-1', projectId: 'project-1' });
  // Returned verbatim: the runner door must not reshape a payload the user door already defines,
  // or the two drift and an agent reads a different project than a person does.
  assert.equal(result, expected);
});

test('a project belonging to another owner stays a 404 from the service', async () => {
  const projects = {
    get: async () => {
      throw new Error('project not found');
    },
  } as never;
  const controller = new RunnerProjectsController(projects, acceptanceDouble(), {} as never, {} as never);

  await assert.rejects(() => controller.getProject(RUNNER, 'someone-elses-project'), /not found/);
});

test('getProject is exposed as GET projects/:id', () => {
  const handler = RunnerProjectsController.prototype.getProject;
  assert.equal(Reflect.getMetadata(PATH_METADATA, handler), 'projects/:id');
  assert.equal(Reflect.getMetadata(METHOD_METADATA, handler), RequestMethod.GET);
});

test('getProjectIntegration is GET projects/:id/integration and passes the session and page slots through', async () => {
  const handler = RunnerProjectsController.prototype.getProjectIntegration;
  assert.equal(Reflect.getMetadata(PATH_METADATA, handler), 'projects/:id/integration');
  assert.equal(Reflect.getMetadata(METHOD_METADATA, handler), RequestMethod.GET);

  const seen: unknown[] = [];
  const expected = { projectId: 'project-1', queue: [] };
  const projects = {
    integrationForAgent: async (...args: unknown[]) => {
      seen.push(args);
      return expected;
    },
  } as never;
  const controller = new RunnerProjectsController(projects, acceptanceDouble(), {} as never, {} as never);

  const result = await controller.getProjectIntegration(
    RUNNER, 'project-1', ' session-1 ', 'job-1', '1', '2', '3', 'cursor-1',
  );

  assert.deepEqual(seen, [[
    'owner-1',
    'project-1',
    'session-1',
    { jobId: 'job-1', claim: 1, round: 2, check: 3, cursor: 'cursor-1' },
  ]]);
  assert.equal(result, expected);
});

test('getProjectIntegration refuses a page slot that is not a non-negative integer', async () => {
  const projects = {
    integrationForAgent: async () => assert.fail('a malformed page slot reached the service'),
  } as never;
  const controller = new RunnerProjectsController(projects, acceptanceDouble(), {} as never, {} as never);

  for (const bad of ['-1', '1.5', 'x', '']) {
    await assert.rejects(
      () => controller.getProjectIntegration(RUNNER, 'project-1', 'session-1', undefined, bad),
      (error) => error instanceof BadRequestException
        && (error.getResponse() as { message?: string }).message
          === 'claim must be a non-negative integer',
      `claim=${JSON.stringify(bad)} was accepted`,
    );
  }
});

// The id an agent holds is the base62 short form (that is what every payload encodes ids as), so
// the param has to decode before it reaches a `@db.Uuid` column — the same gate the user-facing
// ProjectsController puts on the same id. Both id-bearing routes, not just the read: a write that
// skipped it would hand Prisma a base62 string and answer a legitimate id with a 500.
for (const method of [
  'getProject',
  'updateProject',
  'removeProject',
  'resolveBlocker',
  'ensureCoordinator',
  'requestStart',
] as const) {
  test(`the project id is resolved through PublicIdPipe on ${method}`, () => {
    const args = Reflect.getMetadata(ROUTE_ARGS_METADATA, RunnerProjectsController, method) as
      | Record<string, { data?: unknown; pipes?: unknown[] }>
      | undefined;
    const idArg = Object.values(args ?? {}).find((arg) => arg.data === 'id');
    assert.ok(idArg, `no id param on ${method}`);
    assert.ok(
      (idArg.pipes ?? []).some((pipe) => pipe === PublicIdPipe || pipe instanceof PublicIdPipe),
      'id does not resolve through PublicIdPipe',
    );
  });
}

test('createProject is exposed as POST projects', () => {
  const handler = RunnerProjectsController.prototype.createProject;
  assert.equal(Reflect.getMetadata(PATH_METADATA, handler), 'projects');
  assert.equal(Reflect.getMetadata(METHOD_METADATA, handler), RequestMethod.POST);
});

test('updateProject is exposed as PATCH projects/:id', () => {
  const handler = RunnerProjectsController.prototype.updateProject;
  assert.equal(Reflect.getMetadata(PATH_METADATA, handler), 'projects/:id');
  assert.equal(Reflect.getMetadata(METHOD_METADATA, handler), RequestMethod.PATCH);
});

test('removeProject is exposed as DELETE projects/:id', () => {
  const handler = RunnerProjectsController.prototype.removeProject;
  assert.equal(Reflect.getMetadata(PATH_METADATA, handler), 'projects/:id');
  assert.equal(Reflect.getMetadata(METHOD_METADATA, handler), RequestMethod.DELETE);
});

test('resolveBlocker is exposed as POST projects/:id/blockers/:blockerId/resolve', () => {
  const handler = RunnerProjectsController.prototype.resolveBlocker;
  assert.equal(Reflect.getMetadata(PATH_METADATA, handler), 'projects/:id/blockers/:blockerId/resolve');
  assert.equal(Reflect.getMetadata(METHOD_METADATA, handler), RequestMethod.POST);
});

// The blocker id is the second id on this route, and it arrives base62 like every other: an
// undecoded one reaches a `@db.Uuid` column and answers a legitimate id with a 500.
test('the blocker id is resolved through PublicIdPipe on resolveBlocker', () => {
  const args = Reflect.getMetadata(ROUTE_ARGS_METADATA, RunnerProjectsController, 'resolveBlocker') as
    | Record<string, { data?: unknown; pipes?: unknown[] }>
    | undefined;
  const blockerArg = Object.values(args ?? {}).find((arg) => arg.data === 'blockerId');
  assert.ok(blockerArg, 'no blockerId param on resolveBlocker');
  assert.ok(
    (blockerArg.pipes ?? []).some((pipe) => pipe === PublicIdPipe || pipe instanceof PublicIdPipe),
    'blockerId does not resolve through PublicIdPipe',
  );
});

test('requestStart is exposed as POST projects/:id/start-requests', () => {
  const handler = RunnerProjectsController.prototype.requestStart;
  assert.equal(Reflect.getMetadata(PATH_METADATA, handler), 'projects/:id/start-requests');
  assert.equal(Reflect.getMetadata(METHOD_METADATA, handler), RequestMethod.POST);
});

/**
 * A start request is filed in the runner owner's scope, as the session that sent it: the service is
 * what compares that session with the project's coordinator, so the header has to reach it — read
 * from `x-orbit-session-id`, trimmed, and nothing else.
 */
test('requestStart files the request in the runner owner scope, as the acting session', async () => {
  const args = Reflect.getMetadata(ROUTE_ARGS_METADATA, RunnerProjectsController, 'requestStart') as
    | Record<string, { data?: unknown }>
    | undefined;
  const headers = Object.values(args ?? {})
    .map((arg) => arg.data)
    .filter((data) => typeof data === 'string' && data.includes('-'));
  assert.deepEqual(headers, ['x-orbit-session-id']);

  const seen: unknown[] = [];
  const openItems = {
    requestStart: async (...call: unknown[]) => {
      seen.push(call);
      return { itemId: 'item-1', state: 'OPEN', warnings: [] };
    },
  } as never;
  const controller = new RunnerProjectsController(
    {} as never,
    acceptanceDouble(),
    {} as never,
    orchestrationDouble(),
    openItems,
  );
  const body = {
    line: 'PROJECT_BRANCH' as const,
    automatic: true,
    maxConcurrentTasks: 3,
    mergeCheckCommand: 'npm test',
    why: 'every criterion has a task serving it',
  };

  const filed = await controller.requestStart(RUNNER, ` ${SESSION_ID} `, 'project-1', body);

  assert.deepEqual(seen, [['owner-1', 'project-1', SESSION_ID, body]]);
  assert.deepEqual(filed, { itemId: 'item-1', state: 'OPEN', warnings: [] });
});

test('requestDone is exposed as POST projects/:id/done-requests', () => {
  const handler = RunnerProjectsController.prototype.requestDone;
  assert.equal(Reflect.getMetadata(PATH_METADATA, handler), 'projects/:id/done-requests');
  assert.equal(Reflect.getMetadata(METHOD_METADATA, handler), RequestMethod.POST);
});

/** A done request is filed the same way: in the runner owner's scope, as the acting session. */
test('requestDone files the request in the runner owner scope, as the acting session', async () => {
  const args = Reflect.getMetadata(ROUTE_ARGS_METADATA, RunnerProjectsController, 'requestDone') as
    | Record<string, { data?: unknown }>
    | undefined;
  const headers = Object.values(args ?? {})
    .map((arg) => arg.data)
    .filter((data) => typeof data === 'string' && data.includes('-'));
  assert.deepEqual(headers, ['x-orbit-session-id']);

  const seen: unknown[] = [];
  const openItems = {
    requestDone: async (...call: unknown[]) => {
      seen.push(call);
      return { itemId: 'item-2', state: 'OPEN', warnings: [] };
    },
  } as never;
  const controller = new RunnerProjectsController(
    {} as never,
    acceptanceDouble(),
    {} as never,
    orchestrationDouble(),
    openItems,
  );
  const body = {
    judgment: 'Every criterion is met and on main; the go-live made no commits, and I checked it.',
    gaps: [{
      criterionKey: 'criterion-7',
      whyNotProven: 'its task made no commits, so there is no merge to hold a receipt for',
      coordinatorChecked: 'the live web bundle has the new strings',
      evidenceRefs: ['task 34Y4xlxE comment'],
    }],
  };

  const filed = await controller.requestDone(RUNNER, ` ${SESSION_ID} `, 'project-1', body);

  assert.deepEqual(seen, [['owner-1', 'project-1', SESSION_ID, body]]);
  assert.deepEqual(filed, { itemId: 'item-2', state: 'OPEN', warnings: [] });
});

test('retryIntegration is exposed as POST projects/:id/tasks/:taskId/integration/retry', () => {
  const handler = RunnerProjectsController.prototype.retryIntegration;
  assert.equal(
    Reflect.getMetadata(PATH_METADATA, handler),
    'projects/:id/tasks/:taskId/integration/retry',
  );
  assert.equal(Reflect.getMetadata(METHOD_METADATA, handler), RequestMethod.POST);
  // The task is the second id on this route, base62 like the first: undecoded, it would reach a
  // `::uuid` cast and answer a legitimate id with a 500.
  const args = Reflect.getMetadata(ROUTE_ARGS_METADATA, RunnerProjectsController, 'retryIntegration') as
    | Record<string, { data?: unknown; pipes?: unknown[] }>
    | undefined;
  for (const id of ['id', 'taskId']) {
    const arg = Object.values(args ?? {}).find((candidate) => candidate.data === id);
    assert.ok(arg, `no ${id} param on retryIntegration`);
    assert.ok(
      (arg.pipes ?? []).some((pipe) => pipe === PublicIdPipe || pipe instanceof PublicIdPipe),
      `${id} does not resolve through PublicIdPipe`,
    );
  }
});

/**
 * A rerun is asked for in the runner owner's scope, as the session that sent it — the service is what
 * compares that session with the project's coordinator, so the header reaches it trimmed and nothing
 * else stands in for it.
 */
test('retryIntegration reruns the landing in the runner owner scope, as the acting session', async () => {
  const args = Reflect.getMetadata(ROUTE_ARGS_METADATA, RunnerProjectsController, 'retryIntegration') as
    | Record<string, { data?: unknown }>
    | undefined;
  const headers = Object.values(args ?? {})
    .map((arg) => arg.data)
    .filter((data) => typeof data === 'string' && data.includes('-'));
  assert.deepEqual(headers, ['x-orbit-session-id']);

  const seen: unknown[] = [];
  const openItems = {
    retryIntegration: async (...call: unknown[]) => {
      seen.push(call);
      return { taskId: 'task-1', jobId: 'job-2', generation: 2, landingSessionId: 'landing-session-1' };
    },
  } as never;
  const controller = new RunnerProjectsController(
    {} as never,
    acceptanceDouble(),
    {} as never,
    orchestrationDouble(),
    openItems,
  );
  const body = { reason: 'the merge check baseline was repaired' };

  const retried = await controller.retryIntegration(RUNNER, ` ${SESSION_ID} `, 'project-1', 'task-1', body);

  assert.deepEqual(seen, [['owner-1', 'project-1', 'task-1', body, SESSION_ID]]);
  assert.deepEqual(retried, { taskId: 'task-1', jobId: 'job-2', generation: 2, landingSessionId: 'landing-session-1' },
    'the answer reaches the caller whole, the landing session address included');
  // A missing header is passed on as missing, for the service to refuse — never read as the owner.
  await controller.retryIntegration(RUNNER, undefined, 'project-1', 'task-1', body);
  assert.deepEqual(seen[1], ['owner-1', 'project-1', 'task-1', body, undefined]);
});

/**
 * Skipping one landing's merge check (contract §2.4 J-S5) is the rerun's route with the card on it:
 * the same ids, resolved the same way, and the same acting session — which is the authority the
 * service compares with the project's coordinator before it will read a card at all.
 */
test('skipIntegrationMergeCheck is exposed as POST projects/:id/tasks/:taskId/integration/skip-merge-check', () => {
  const handler = RunnerProjectsController.prototype.skipIntegrationMergeCheck;
  assert.equal(
    Reflect.getMetadata(PATH_METADATA, handler),
    'projects/:id/tasks/:taskId/integration/skip-merge-check',
  );
  assert.equal(Reflect.getMetadata(METHOD_METADATA, handler), RequestMethod.POST);
  const args = Reflect.getMetadata(ROUTE_ARGS_METADATA, RunnerProjectsController, 'skipIntegrationMergeCheck') as
    | Record<string, { data?: unknown; pipes?: unknown[] }>
    | undefined;
  for (const id of ['id', 'taskId']) {
    const arg = Object.values(args ?? {}).find((candidate) => candidate.data === id);
    assert.ok(arg, `no ${id} param on skipIntegrationMergeCheck`);
    assert.ok(
      (arg.pipes ?? []).some((pipe) => pipe === PublicIdPipe || pipe instanceof PublicIdPipe),
      `${id} does not resolve through PublicIdPipe`,
    );
  }
});

test('abandonIntegrationJob is exposed as POST projects/:id/integration/jobs/:jobId/abandon', () => {
  const handler = RunnerProjectsController.prototype.abandonIntegrationJob;
  assert.equal(
    Reflect.getMetadata(PATH_METADATA, handler),
    'projects/:id/integration/jobs/:jobId/abandon',
  );
  assert.equal(Reflect.getMetadata(METHOD_METADATA, handler), RequestMethod.POST);
  const args = Reflect.getMetadata(ROUTE_ARGS_METADATA, RunnerProjectsController, 'abandonIntegrationJob') as
    | Record<string, { data?: unknown; pipes?: unknown[] }>
    | undefined;
  for (const id of ['id', 'jobId']) {
    const arg = Object.values(args ?? {}).find((candidate) => candidate.data === id);
    assert.ok(arg, `no ${id} param on abandonIntegrationJob`);
    assert.ok(
      (arg.pipes ?? []).some((pipe) => pipe === PublicIdPipe || pipe instanceof PublicIdPipe),
      `${id} does not resolve through PublicIdPipe`,
    );
  }
});

/**
 * The abandon door is the retry doors' shape: the runner owner's scope, the acting session as the
 * authority, and the reason trimmed so the record keeps the sentence the caller meant. A blank
 * reason is refused before the service — an abandonment nobody explained is a record with only its
 * consequence on it.
 */
test('abandonIntegrationJob abandons in the runner owner scope, as the acting session', async () => {
  const seen: unknown[] = [];
  const integrationJobs = {
    abandon: async (input: unknown) => {
      seen.push(input);
      return {
        abandoned: {
          jobId: 'job-1', kind: 'LAND_TASK', state: 'ERROR',
          errorCode: 'PUSH_OUTCOME_UNKNOWN', openItemId: null,
        },
        after: null,
      };
    },
  } as never;
  const controller = new RunnerProjectsController(
    {} as never,
    acceptanceDouble(),
    {} as never,
    orchestrationDouble(),
    undefined,
    undefined,
    integrationJobs,
  );

  const abandoned = await controller.abandonIntegrationJob(
    RUNNER, ` ${SESSION_ID} `, 'project-1', 'job-1', { reason: ' its runner is gone ' },
  );

  assert.deepEqual(seen, [{
    jobId: 'job-1',
    projectId: 'project-1',
    ownerId: 'owner-1',
    by: 'coordinator',
    sessionId: SESSION_ID,
    reason: 'its runner is gone',
  }]);
  assert.equal(abandoned.state, 'ERROR');
  await assert.rejects(
    controller.abandonIntegrationJob(RUNNER, SESSION_ID, 'project-1', 'job-1', { reason: '   ' }),
    /reason is required/,
  );
  assert.equal(seen.length, 1, 'a blank reason never reached the service');
});

test('abandonIntegrationJob hands the committed abandon to its aftermath, which retires the owner token', async () => {
  const applied = {
    abandoned: { jobId: 'job-1', kind: 'LAND_CANDIDATE', state: 'ERROR', errorCode: 'PUSH_OUTCOME_UNKNOWN', openItemId: null },
    after: null,
  };
  const delivered: unknown[] = [];
  const doors: unknown[] = [{}, acceptanceDouble(), {}, orchestrationDouble()];
  doors[6] = { abandon: async () => applied };
  // The door's last dependency, whatever is added before it.
  doors[RunnerProjectsController.length - 1] = { deliver: async (input: unknown) => { delivered.push(input); } };
  const controller = Reflect.construct(RunnerProjectsController, doors) as RunnerProjectsController;
  await controller.abandonIntegrationJob(RUNNER, SESSION_ID, 'project-1', 'job-1', { reason: 'its runner is gone' });
  assert.deepEqual(delivered, [applied]);
});

test('observeIntegration is exposed as POST projects/:id/integration/observe', () => {
  const handler = RunnerProjectsController.prototype.observeIntegration;
  assert.equal(Reflect.getMetadata(PATH_METADATA, handler), 'projects/:id/integration/observe');
  assert.equal(Reflect.getMetadata(METHOD_METADATA, handler), RequestMethod.POST);
  const args = Reflect.getMetadata(ROUTE_ARGS_METADATA, RunnerProjectsController, 'observeIntegration') as
    | Record<string, { data?: unknown; pipes?: unknown[] }>
    | undefined;
  const id = Object.values(args ?? {}).find((candidate) => candidate.data === 'id');
  assert.ok(id, 'no id param on observeIntegration');
  assert.ok((id.pipes ?? []).some((pipe) => pipe === PublicIdPipe || pipe instanceof PublicIdPipe),
    'id does not resolve through PublicIdPipe');
});

/** The observation door is the retry doors' shape: the runner owner's scope and the acting session
 *  as the authority, trimmed — a missing header is passed on as blank, never read as the owner. */
test('observeIntegration asks in the runner owner scope, as the acting session', async () => {
  const seen: unknown[] = [];
  const openItems = {
    observeIntegration: async (...input: unknown[]) => {
      seen.push(input);
      return { projectId: 'project-1', jobId: 'job-1', generation: 1, queued: true, reason: 'pushed', handlingItemIds: [] };
    },
  } as never;
  const controller = new RunnerProjectsController({} as never, acceptanceDouble(), {} as never, orchestrationDouble(), openItems);

  await controller.observeIntegration(RUNNER, ` ${SESSION_ID} `, 'project-1', { reason: ' pushed ' });
  await controller.observeIntegration(RUNNER, undefined, 'project-1', { reason: 'pushed' });

  assert.deepEqual(seen, [
    ['owner-1', 'project-1', { reason: ' pushed ' }, { kind: 'SESSION', sessionId: SESSION_ID }],
    ['owner-1', 'project-1', { reason: 'pushed' }, { kind: 'SESSION', sessionId: '' }],
  ]);
});

test('skipIntegrationMergeCheck skips in the runner owner scope, as the acting session and its card', async () => {
  const args = Reflect.getMetadata(ROUTE_ARGS_METADATA, RunnerProjectsController, 'skipIntegrationMergeCheck') as
    | Record<string, { data?: unknown }>
    | undefined;
  const headers = Object.values(args ?? {})
    .map((arg) => arg.data)
    .filter((data) => typeof data === 'string' && data.includes('-'));
  assert.deepEqual(headers, ['x-orbit-session-id']);

  const seen: unknown[] = [];
  const openItems = {
    skipIntegrationMergeCheck: async (...call: unknown[]) => {
      seen.push(call);
      return { taskId: 'task-1', jobId: 'job-2', generation: 2, skippedCheck: {} };
    },
  } as never;
  const controller = new RunnerProjectsController(
    {} as never,
    acceptanceDouble(),
    {} as never,
    orchestrationDouble(),
    openItems,
  );
  const body = { reason: 'this machine has no GNU timeout', approvalId: 'card-1' };

  const skipped = await controller.skipIntegrationMergeCheck(RUNNER, ` ${SESSION_ID} `, 'project-1', 'task-1', body);

  // The card travels with the reason: the service reads the row it names and refuses the call when
  // nobody answered it, so a coordinator cannot skip a check by saying so.
  assert.deepEqual(seen, [['owner-1', 'project-1', 'task-1', body, SESSION_ID]]);
  assert.deepEqual(skipped, { taskId: 'task-1', jobId: 'job-2', generation: 2, skippedCheck: {} });
  // A missing header is passed on as missing, for the service to refuse — never read as the owner.
  await controller.skipIntegrationMergeCheck(RUNNER, undefined, 'project-1', 'task-1', body);
  assert.deepEqual(seen[1], ['owner-1', 'project-1', 'task-1', body, undefined]);
});

test('retryPromotionCheck is exposed as POST projects/:id/promotions/:promotionId/integration/retry', () => {
  const handler = RunnerProjectsController.prototype.retryPromotionCheck;
  assert.equal(
    Reflect.getMetadata(PATH_METADATA, handler),
    'projects/:id/promotions/:promotionId/integration/retry',
  );
  assert.equal(Reflect.getMetadata(METHOD_METADATA, handler), RequestMethod.POST);
  const args = Reflect.getMetadata(ROUTE_ARGS_METADATA, RunnerProjectsController, 'retryPromotionCheck') as
    | Record<string, { data?: unknown; pipes?: unknown[] }>
    | undefined;
  for (const id of ['id', 'promotionId']) {
    const arg = Object.values(args ?? {}).find((candidate) => candidate.data === id);
    assert.ok(arg, `no ${id} param on retryPromotionCheck`);
    assert.ok(
      (arg.pipes ?? []).some((pipe) => pipe === PublicIdPipe || pipe instanceof PublicIdPipe),
      `${id} does not resolve through PublicIdPipe`,
    );
  }
});

/** The candidate's re-check, asked for the same way: the runner owner's scope, the acting session. */
test('retryPromotionCheck re-checks the candidate in the runner owner scope, as the acting session', async () => {
  const args = Reflect.getMetadata(ROUTE_ARGS_METADATA, RunnerProjectsController, 'retryPromotionCheck') as
    | Record<string, { data?: unknown }>
    | undefined;
  const headers = Object.values(args ?? {})
    .map((arg) => arg.data)
    .filter((data) => typeof data === 'string' && data.includes('-'));
  assert.deepEqual(headers, ['x-orbit-session-id']);

  const seen: unknown[] = [];
  const openItems = {
    retryPromotionCheck: async (...call: unknown[]) => {
      seen.push(call);
      return { promotionId: 'promotion-1', jobId: 'job-3', generation: 2 };
    },
  } as never;
  const controller = new RunnerProjectsController(
    {} as never,
    acceptanceDouble(),
    {} as never,
    orchestrationDouble(),
    openItems,
  );
  const body = { reason: 'main\'s merge-check baseline was repaired' };

  const retried = await controller.retryPromotionCheck(RUNNER, ` ${SESSION_ID} `, 'project-1', 'promotion-1', body);

  assert.deepEqual(seen, [['owner-1', 'project-1', 'promotion-1', body, SESSION_ID]]);
  assert.deepEqual(retried, { promotionId: 'promotion-1', jobId: 'job-3', generation: 2 });
  // A missing header is passed on as missing, for the service to refuse — never read as the owner.
  await controller.retryPromotionCheck(RUNNER, undefined, 'project-1', 'promotion-1', body);
  assert.deepEqual(seen[1], ['owner-1', 'project-1', 'promotion-1', body, undefined]);
});

/**
 * An agent ending a blocker writes into the runner's owner and is recorded as the COORDINATOR.
 *
 * Both halves matter and they are different properties. The owner scope is the same one every write
 * here has: the credential names a machine, and the only tenant a machine writes into is the one
 * that owns it. The provenance is what keeps the audit honest — the account owner authorized this
 * by answering the runner's confirmation card, but the reason on the row is the agent's sentence,
 * and a row claiming `USER` would be attributing the agent's argument to the person who read it.
 */
test('resolveBlocker ends the blocker in the runner owner scope, recorded as COORDINATOR', async () => {
  const seen: unknown[] = [];
  const projects = {
    resolveBlocker: async (...args: unknown[]) => {
      seen.push(args);
      return { id: 'blocker-1', resolvedBy: 'COORDINATOR' };
    },
  } as never;
  const controller = new RunnerProjectsController(
    projects,
    acceptanceDouble(),
    {} as never,
    orchestrationDouble(),
  );

  const resolved = await controller.resolveBlocker(RUNNER, 'project-1', 'blocker-1', {
    reason: '这条豁免的活已经合进 main，不再需要人裁定。',
  });

  assert.deepEqual(seen, [[
    'owner-1', 'project-1', 'blocker-1', '这条豁免的活已经合进 main，不再需要人裁定。', 'COORDINATOR',
  ]]);
  assert.deepEqual(resolved, { id: 'blocker-1', resolvedBy: 'COORDINATOR' });
});

// An agent's project write is the runner owner's project, exactly as its task writes are — the
// credential names a machine, and the only tenant a machine can write into is the one that owns
// it. If this ever reads an id off the body instead, a runner becomes able to file work into
// somebody else's account.
test('createProject writes into the runner owner, with the body untouched', async () => {
  const seen: { ownerId?: string; dto?: CreateProjectDto } = {};
  const created = { id: 'project-1', title: 'Crawl' };
  const projects = {
    create: async (ownerId: string, dto: CreateProjectDto) => {
      seen.ownerId = ownerId;
      seen.dto = dto;
      return created;
    },
  } as never;
  const controller = new RunnerProjectsController(
    projects,
    acceptanceDouble(),
    {} as never,
    orchestrationDouble(),
  );
  const dto: CreateProjectDto = {
    title: 'Crawl',
    goal: 'Index the corpus',
    acceptanceCriteriaItems: [{
      text: 'Every shard reported',
      verificationMethod: 'Compare the shard manifest with durable completion receipts.',
    }],
    instructions: 'Work shard by shard',
  };

  const result = await controller.createProject(RUNNER, undefined, undefined, dto);

  assert.equal(seen.ownerId, 'owner-1');
  // The same object, not a copy: a runner door that rebuilt the payload could drop a field the
  // canonical DTO grows later, and the two doors would quietly accept different projects.
  assert.equal(seen.dto, dto);
  assert.equal(result, created);
});

/** A controller whose two create paths are told apart by which one was called. */
function createSpy() {
  const calls: Array<{ path: 'headless' | 'in-session'; args: unknown[] }> = [];
  const projects = {
    create: async (...args: unknown[]) => {
      calls.push({ path: 'headless', args });
      return { id: 'project-1' };
    },
    createInSession: async (...args: unknown[]) => {
      calls.push({ path: 'in-session', args });
      return { id: 'project-1' };
    },
  } as never;
  return {
    calls,
    controller: new RunnerProjectsController(
      projects,
      acceptanceDouble(),
      {} as never,
      orchestrationDouble(),
    ),
  };
}

// The whole point of the header: a project an agent records while working on it should be
// coordinated from the conversation it was planned in, so opening its coordinator comes back to
// that conversation rather than starting another. The runner id travels with the owner id because
// the header is the caller's own claim about itself — see ProjectsService.coordinatorFromSession.
test('a project created from inside a session is created in that session’s context', async () => {
  const f = createSpy();
  const dto: CreateProjectDto = { title: 'Crawl', goal: 'Index the corpus' };

  await f.controller.createProject(RUNNER, SESSION_ID, undefined, dto);

  assert.equal(f.calls.length, 1);
  assert.equal(f.calls[0].path, 'in-session');
  assert.deepEqual(f.calls[0].args.slice(0, 3), ['owner-1', 'runner-1', SESSION_ID]);
  // Still the same object, exactly as the headless path forwards it: the session decides where the
  // coordinator will open and nothing about what the project IS.
  assert.equal(f.calls[0].args[3], dto);
});

// A cron/launchd bridge belongs to no session and has no workspace to inherit. It must reach the
// plain create — not a session lookup for `undefined`, and not one for the empty string a shell
// exports when ORBIT_SESSION_ID is unset.
for (const [label, header] of [
  ['absent', undefined],
  ['empty', ''],
  ['whitespace', '   '],
] as const) {
  test(`a headless create with an ${label} session header keeps the old behaviour`, async () => {
    const f = createSpy();

    await f.controller.createProject(RUNNER, header, undefined, { title: 'Nightly sweep' });

    assert.equal(f.calls.length, 1);
    assert.equal(f.calls[0].path, 'headless');
    assert.deepEqual(f.calls[0].args.slice(0, 1), ['owner-1']);
  });
}

// The session is context, not content. `workspaceId` is a field and the session is not, and the
// difference is what each one is: one is a choice the caller makes and pays an orchestration gate
// for, the other is a fact about where the request came from that only the server can establish.
// A door that copied the header into the body would blur them.
test('the session never becomes part of the project body', async () => {
  const f = createSpy();
  const dto = { title: 'Crawl' } as CreateProjectDto;

  await f.controller.createProject(RUNNER, SESSION_ID, undefined, dto);

  assert.deepEqual(Object.keys(dto), ['title']);
  assert.equal('workspaceId' in dto, false);
  assert.equal('coordinatorWorkspaceId' in dto, false);
});

// `workspaceId` used not to exist on CreateProjectDto, and this asserted that a body carrying one
// anyway could not decide where the coordinator went. The field exists now — see "Naming the
// workspace" below — and the half of that claim which survives is the half that matters: it is
// not a body field the door simply honours. Without the credential that proves the caller may
// name one, nothing is created at all, in any workspace.
test('a workspaceId is never honoured on the strength of being in the body', async () => {
  const f = workspaceSpy(orchestrationRefuses());

  await assert.rejects(
    () => f.controller.createProject(RUNNER, SESSION_ID, undefined, {
      title: 'Crawl',
      workspaceId: 'workspace-somebody-elses',
    }),
    (e: unknown) => e instanceof ForbiddenException,
  );

  assert.deepEqual(f.calls, [], 'not created here, and not quietly created in the session’s own');
});

// A session that is not this runner's, or has no workspace left, is refused by the service. The
// door must let that through rather than falling back to a project with no default — an
// unopenable project reported as success is exactly the outcome this path exists to prevent.
test('a session the service refuses is not quietly downgraded to a headless create', async () => {
  const calls: string[] = [];
  const projects = {
    create: async () => {
      calls.push('headless');
      return { id: 'project-1' };
    },
    createInSession: async () => {
      calls.push('in-session');
      throw new ForbiddenException('no workspace');
    },
  } as never;
  const controller = new RunnerProjectsController(
    projects,
    acceptanceDouble(),
    {} as never,
    orchestrationDouble(),
  );

  await assert.rejects(
    () => controller.createProject(RUNNER, SESSION_ID, undefined, { title: 'Crawl' }),
    (e: unknown) => e instanceof ForbiddenException,
  );
  assert.deepEqual(calls, ['in-session']);
});

// The exact header, spelled the way `publicIdHeaders` normalizes and the way every shipped runner
// sends it. A typo here is silent: the parameter is `undefined` on every request and every
// in-session create quietly becomes headless again.
test('createProject reads exactly three headers: which session, the proof it is that session, and the request id', () => {
  const args = Reflect.getMetadata(ROUTE_ARGS_METADATA, RunnerProjectsController, 'createProject') as
    | Record<string, { index: number; data?: unknown }>
    | undefined;
  const headers = Object.values(args ?? {}).filter((arg) => typeof arg.data === 'string' && arg.data.includes('-'));
  // The pair, and nothing else. The id says which conversation this request came from; the token
  // is what makes that claim worth anything when the body names a workspace, since a session id is
  // discoverable and this door would otherwise let any live runner place a coordinator anywhere.
  // The request id names the create, so a repeat of it reads its receipt (create-request-receipts.ts).
  assert.deepEqual(
    headers.map((arg) => arg.data).sort(),
    ['x-orbit-request-id', 'x-orbit-session-id', 'x-orbit-session-token'],
  );
});

// Reading a project and deleting one are not "where am I" questions: neither has a coordinator
// default to seed, so neither may grow a dependence on the caller's session.
for (const method of ['getProject', 'removeProject'] as const) {
  test(`${method} takes no session context`, () => {
    const args = Reflect.getMetadata(ROUTE_ARGS_METADATA, RunnerProjectsController, method) as
      | Record<string, { data?: unknown }>
      | undefined;
    for (const arg of Object.values(args ?? {})) {
      assert.notEqual(arg.data, 'x-orbit-session-id');
    }
  });
}

// `updateProject` used to be in that list, and unit T6 took it out. The rule it was under is about
// SEEDING — a route that quietly derives a default from whichever session happened to call it —
// and that rule still holds here: nothing about the update is defaulted from the session. What the
// header buys is the opposite, an authorization boundary that has to know WHO is writing, since
// editing acceptance criteria is a person's rather than a judgment session's to do.
// Asserted rather than left implicit because a typo in the header name is
// silent: the parameter would be `undefined` on every request and the boundary would never bite.
// The two acceptance-run routes that stood beside it went with the judgment in 0229.
for (const method of ['updateProject'] as const) {
  test(`${method} reads the acting session from x-orbit-session-id`, () => {
    const args = Reflect.getMetadata(ROUTE_ARGS_METADATA, RunnerProjectsController, method) as
      | Record<string, { data?: unknown }>
      | undefined;
    const headers = Object.values(args ?? {})
      .map((arg) => arg.data)
      .filter((data) => typeof data === 'string' && data.includes('-'));
    assert.deepEqual(headers, ['x-orbit-session-id']);
  });
}

test('updateProject writes into the runner owner, with the id and body untouched', async () => {
  const seen: { ownerId?: string; projectId?: string; dto?: UpdateProjectDto } = {};
  const updated = { id: 'project-1', title: 'Crawl the archive' };
  const projects = {
    update: async (ownerId: string, projectId: string, dto: UpdateProjectDto) => {
      seen.ownerId = ownerId;
      seen.projectId = projectId;
      seen.dto = dto;
      return updated;
    },
  } as never;
  const controller = new RunnerProjectsController(projects, acceptanceDouble(), {} as never, {} as never);
  const dto: UpdateProjectDto = { title: 'Crawl the archive', status: ProjectStatus.DONE };

  const result = await controller.updateProject(RUNNER, 'project-1', undefined, dto);

  assert.deepEqual({ ownerId: seen.ownerId, projectId: seen.projectId }, {
    ownerId: 'owner-1',
    projectId: 'project-1',
  });
  // The same object, not a copy: this door holds no DTO of its own, so a field the canonical DTO
  // grows later reaches the write without anybody remembering to forward it here.
  assert.equal(seen.dto, dto);
  assert.equal(result, updated);
});

// A null is an instruction to clear, and it is the one value a "clean up the body" helper would
// throw away. Forwarding the object verbatim is what keeps `goal: null` meaning "there is no
// stated goal any more" rather than "leave the goal alone".
test('updateProject forwards an explicit structured clear rather than dropping it', async () => {
  let seen: UpdateProjectDto | undefined;
  const projects = {
    update: async (_ownerId: string, _id: string, dto: UpdateProjectDto) => {
      seen = dto;
      return {};
    },
  } as never;
  const controller = new RunnerProjectsController(projects, acceptanceDouble(), {} as never, {} as never);

  await controller.updateProject(RUNNER, 'project-1', undefined, {
    goal: null,
    instructions: null,
  });

  assert.deepEqual(seen, { goal: null, instructions: null });
  assert.ok(seen && 'goal' in seen, 'the null clear was dropped on the way through');
});

// An update on somebody else's project is the service's 404 — the same `assertOwned` the user door
// goes through. The bridge must not turn that into a write against an unscoped id.
test("updating another owner's project stays a 404 from the service", async () => {
  const projects = {
    update: async () => {
      throw new Error('project not found');
    },
  } as never;
  const controller = new RunnerProjectsController(projects, acceptanceDouble(), {} as never, {} as never);

  await assert.rejects(
    () => controller.updateProject(RUNNER, 'someone-elses-project', undefined, { status: ProjectStatus.DONE }),
    /not found/,
  );
});

test('removeProject deletes through ProjectsService in the runner owner scope', async () => {
  const seen: { ownerId?: string; projectId?: string } = {};
  const expected = { ok: true };
  const projects = {
    remove: async (ownerId: string, projectId: string) => {
      seen.ownerId = ownerId;
      seen.projectId = projectId;
      return expected;
    },
  } as never;
  const controller = new RunnerProjectsController(projects, acceptanceDouble(), {} as never, {} as never);

  const result = await controller.removeProject(RUNNER, 'project-1');

  assert.deepEqual(seen, { ownerId: 'owner-1', projectId: 'project-1' });
  assert.equal(result, expected);
});

test('removeProject preserves the service refusal for a non-empty project', async () => {
  const projects = {
    remove: async () => {
      throw new Error('This project still holds 2 task(s) and cannot be deleted');
    },
  } as never;
  const controller = new RunnerProjectsController(projects, acceptanceDouble(), {} as never, {} as never);

  await assert.rejects(() => controller.removeProject(RUNNER, 'project-1'), /still holds 2 task/);
});

// The whole surface, named. Growing a list or another destructive verb here is a decision, not a
// side effect of adding a route — and `getProject` staying a GET is what keeps the read working for the
// coordinators that already depend on it.
//
// `projectCoordinatorStatus` joined it in unit 20 (contract AC10) and is a GET for the reason the
// other two reads are: it answers "why is this project not moving" and changes nothing. The write
// that unit added — the manual trigger — deliberately did NOT join it. Enqueuing a signal
// attributed to USER is how a person drives a MANUAL project, so an agent able to do it would be
// driving its own coordinator; that one stays on the door a person signs in to.
test('the runner project bridge exposes exactly create, the reads, update, the question, the coordinator doors, and guarded delete', () => {
  const handlers = Object.getOwnPropertyNames(RunnerProjectsController.prototype).filter(
    (name) => name !== 'constructor',
  );
  assert.deepEqual(handlers.slice().sort(), [
    // `integration_abandon` (§2.2 J-T10): the coordinator ending one of its project's running jobs
    // whose runner has stopped reporting, with a reason. On the machine door because the acting
    // session is the authority — the server checks it against the project's current coordinator —
    // and the gate is the claim's own lease expiry, not an item's assignment.
    'abandonIntegrationJob',
    // Policy Agent Turn 2 repairing its own InspectionPlan (`policy_gate_amend_plan`, §3.2).
    'amendPolicyGatePlan',
    // A coordinator putting a question to the account owner (§5.2 R7). It belongs on the machine
    // door and nowhere else: only the conversation a project is coordinated FROM may ask, and that
    // conversation reaches Orbit through this door. Asking grants nothing and starts nothing — the
    // question is filed and the call returns — so it needs no orchestration credential, and the
    // refusal for any other session is the whole authority check.
    'askOwner',
    'createProject',
    // §7.5's one write about the BINDING itself, and the only rotation an agent may perform. It is
    // not `replace` smuggled onto the machine door: the service opens a replacement only when the
    // conversation the project points at can no longer be handed a message, and hands the standing
    // one straight back otherwise. Ending a conversation somebody is still in stays on the owner's
    // confirmation card — that press is not here, and its absence is the assertion below.
    'ensureCoordinator',
    'getProject',
    // The agent's read of the integration line (`project_integration_get`, §2.2 J-T4, §2.9 LS6):
    // the queue, all three job kinds, the blocking reasons, every current generation, each task's
    // newest landing and each candidate's newest check and merge. A GET because it is READ ONLY —
    // it is the door that replaces a coordinator querying the production database — and the acting
    // session has to be one of the project's, which the service checks.
    'getProjectIntegration',
    // Agent-First Landing read of candidate/plan/step status (`project_landing_get`, §10.3).
    // Read-only GET scoped to an acting session belonging to the project.
    'getProjectLandings',
    'handOverOpenItem',
    // Unit L7's one, and it is a GET on purpose. §7 RB2 puts the ANSWER to a cross-project
    // crossing with the user, so this door carries the question and not the write: an agent that
    // could sign a crossing for another goal is the incident this whole unit exists for wearing a
    // different hat. Migration 0229 took the reopen preview with the acceptance epoch it read, and
    // the three acceptance-judgment routes with the runs and conclusions they wrote.
    'listProjectHandoffs',
    // `integration_observe` (§10.8, O-T5): the coordinator asking for its project's line to be looked
    // at again, with a reason. On the machine door for the retry doors' reason — the acting session is
    // the authority the service checks against the project's current coordinator — and it spends no
    // orchestration credential: the observation only reads, and starts no session.
    'observeIntegration',
    // A coordinator proposing an edit to its project's sealed landing policy (`landing_policy_propose_change`,
    // LANDING_POLICY_CHANGE). Asking files a dedicated owner-request card and writes nothing to the policy:
    // only the owner's interactive Confirm press does.
    'proposeLandingPolicyChange',
    'recordMergeEvidence',
    // Policy Agent Turn 2 (`JUDGING` -> `policy_gate_record_verdict`, mandatory per D2).
    'recordPolicyGateVerdict',
    // A coordinator recording an owner ruling given in its conversation (coordinator handoff v2 §2):
    // the acting session is the authority, checked against the project's coordinator pointer, and the
    // quote against the turn's owner text. It records a fact and grants nothing.
    'recordRuling',
    'removeProject',
    // Isolated LANDING_VERIFIER step result (`verifier_report_step_result`, §6.4).
    'reportLandingVerifierResult',
    // The coordinator asking the owner to record the project done (`project_request_done`). It is
    // the counterpart of requestStart: the service checks readiness and files a card; only the
    // owner's press records DONE.
    'requestDone',
    // K7: the current coordinator may request one promotion with a reason.
    'requestPromotion',
    // Any session refused on a DONE or CANCELLED project asking the owner to reopen it
    // (`project_request_reopen`, PROJECT_REOPEN). Asking files a card and reopens nothing: only the
    // owner's Reopen press does, and it is not on this door.
    'requestReopen',
    // The coordinator asking the owner to START the project (`project_request_start`). Beside the
    // question and for the same reasons: only the conversation the project is coordinated from may
    // ask, and asking starts nothing — the owner's press on the start card does — so the acting
    // session is the whole authority check and no orchestration credential is spent.
    'requestStart',
    // A blocker is this project's OWN wait, which is why it has a write where the crossing above
    // has none: the person it waits on is this account's owner, and the runner puts the agent's
    // argument in front of them as a card before anything here is called. Nobody signs for anybody
    // else, so the reason that keeps `listProjectHandoffs` a GET does not apply.
    'resolveBlocker',
    // §4.7's second item door, and the half of it that belongs on the machine door: the item is the
    // coordinator's — a landing of its project did not go through — and the one ending the platform
    // cannot produce for itself is work that landed by hand. The owner's half of the same door is the
    // user API's, which is why this one takes the acting session and refuses without it.
    'resolveOpenItem',
    // `integration_retry` (§2.3 J-T1b): the coordinator running one of its project's failed landings
    // again, with a reason. On the machine door for the reason the item door above is — the failure
    // is the coordinator's to decide, and the acting session is the authority the service checks —
    // and it spends no orchestration credential: it queues the line's own work and starts no session.
    'retryIntegration',
    // The same door for the item that names no task (§4.7 H1): a blocked candidate's check run again
    // by the coordinator, with a reason, as the acting session. It queues the candidate's next check
    // and nothing past it — the merge into main stays the owner's card or the Automatic setting's.
    'retryPromotionCheck',
    // The second half of the coordinator pair above, and the one that does not go stale: a message
    // ADDRESSED to the project, resolved to whichever conversation coordinates it at the moment of
    // delivery. `ensureCoordinator` answers with an id, and an id is exactly what a rotation between
    // those two requests invalidates — which is why the delivery has to be resolvable in one call
    // rather than being a `session send` the caller lines up behind a read.
    'sendToCoordinator',
    // `integration_skip_merge_check` (§2.4 J-S5): the coordinator queueing one landing again with
    // the merge check NOT run, for the red that is the check's rather than the delivery's. On the
    // machine door because the acting session is half the authority — the service checks it against
    // the project's coordinator AND requires the account owner's answered card — and it spends no
    // orchestration credential: it queues the line's own work and starts no session.
    'skipIntegrationMergeCheck',
    // Coordinator `landing_submit_candidate` (§5.1, §10.3): submit 1 task or a batch of N staged
    // tasks/commits as a `ProjectLandingCandidate` targeting `ProjectCodebase.upstreamRef`.
    'submitLandingCandidate',
    // Policy Agent Turn 1 (`PLANNING` -> `policy_gate_submit_plan`, §6.3).
    'submitPolicyGatePlan',
    'updateProject',
  ]);
  const verbs = Object.fromEntries(
    handlers.map((name) => [
      name,
      Reflect.getMetadata(METHOD_METADATA, (RunnerProjectsController.prototype as never)[name]),
    ]),
  );
  assert.deepEqual(verbs, {
    abandonIntegrationJob: RequestMethod.POST,
    amendPolicyGatePlan: RequestMethod.POST,
    askOwner: RequestMethod.POST,
    createProject: RequestMethod.POST,
    // POST because it may open one, like the owner's open and replace. The verb is not the
    // authority: what keeps this from being a `replace` is the service's reachability check.
    ensureCoordinator: RequestMethod.POST,
    getProject: RequestMethod.GET,
    // GET: the whole verb is the assertion. An agent reads the line it coordinates; it never writes
    // the queue through this door — every write is one of the doors below.
    getProjectIntegration: RequestMethod.GET,
    // GET: read-only Agent-First Landing candidate/plan/step view (`project_landing_get`).
    getProjectLandings: RequestMethod.GET,
    // Unit L7: GET. The verb is the assertion — a POST appearing here would be a coordinator
    // answering a crossing on a person's behalf.
    listProjectHandoffs: RequestMethod.GET,
    observeIntegration: RequestMethod.POST,
    proposeLandingPolicyChange: RequestMethod.POST,
    recordMergeEvidence: RequestMethod.POST,
    recordPolicyGateVerdict: RequestMethod.POST,
    recordRuling: RequestMethod.POST,
    removeProject: RequestMethod.DELETE,
    reportLandingVerifierResult: RequestMethod.POST,
    requestDone: RequestMethod.POST,
    requestPromotion: RequestMethod.POST,
    requestReopen: RequestMethod.POST,
    requestStart: RequestMethod.POST,
    resolveBlocker: RequestMethod.POST,
    resolveOpenItem: RequestMethod.POST,
    handOverOpenItem: RequestMethod.POST,
    retryIntegration: RequestMethod.POST,
    retryPromotionCheck: RequestMethod.POST,
    skipIntegrationMergeCheck: RequestMethod.POST,
    submitLandingCandidate: RequestMethod.POST,
    submitPolicyGatePlan: RequestMethod.POST,
    // POST: it writes a turn, and a rotation is a side effect it may have. Both are the send the
    // project's coordinator would have received anyway — this door moves WHERE it is addressed from
    // a session to a project, and adds no authority to it.
    sendToCoordinator: RequestMethod.POST,
    updateProject: RequestMethod.PATCH,
  });
});

// No trigger over the machine door, stated as its own assertion rather than left to the list
// above: the list is sorted and a reader skims it, and this is the one absence that is a security
// property rather than a scoping choice.
test('the manual trigger is not reachable with a runner credential', () => {
  assert.equal(
    Object.getOwnPropertyNames(RunnerProjectsController.prototype)
      .some((name) => /trigger/i.test(name)),
    false,
  );
});


// ── Naming the workspace ──────────────────────────────────────────────────────────────────────

/** A controller whose THREE create paths are told apart by which one was called. */
function workspaceSpy(orchestration: never) {
  const calls: Array<{ path: 'headless' | 'in-session' | 'in-workspace'; args: unknown[] }> = [];
  const projects = {
    create: async (...args: unknown[]) => {
      calls.push({ path: 'headless', args });
      return { id: 'project-1' };
    },
    createInSession: async (...args: unknown[]) => {
      calls.push({ path: 'in-session', args });
      return { id: 'project-1' };
    },
    createInWorkspace: async (...args: unknown[]) => {
      calls.push({ path: 'in-workspace', args });
      return { id: 'project-1' };
    },
  } as never;
  return {
    calls,
    controller: new RunnerProjectsController(projects, acceptanceDouble(), {} as never, orchestration),
  };
}

const WORKSPACE_ID = '00000000-0000-7000-8000-0000000000d1';

// The point of sending it: the acting session says WHO is asking, the field says WHERE, and a
// coordinator that must not be this conversation has to be able to be somewhere else.
test('a named workspace is authorized against the acting session, then coordinated there', async () => {
  const authorized: unknown[][] = [];
  const f = workspaceSpy(orchestrationDouble(authorized));
  const dto: CreateProjectDto = { title: 'Crawl', workspaceId: WORKSPACE_ID };

  await f.controller.createProject(RUNNER, SESSION_ID, 'orchestration-token', dto);

  // Authorized with the acting session and the credential that proves the caller IS it — a
  // discovered session id alone is what the token exists to be insufficient against.
  assert.deepEqual(authorized, [[RUNNER, SESSION_ID, 'orchestration-token']]);
  assert.equal(f.calls.length, 1);
  assert.equal(f.calls[0].path, 'in-workspace');
  assert.deepEqual(f.calls[0].args.slice(0, 3), ['owner-1', dto, WORKSPACE_ID]);
  assert.deepEqual(f.calls[0].args[3], { type: 'RUNNER', id: 'runner-1' });
});

// Without an acting session there is nothing to check the choice against, and a machine credential
// that could name any workspace could open a conversation in every workspace this account owns.
for (const [label, header] of [['absent', undefined], ['empty', '  ']] as const) {
  test(`a named workspace with an ${label} session header is refused, and creates nothing`, async () => {
    const f = workspaceSpy(orchestrationDouble());

    await assert.rejects(
      () => f.controller.createProject(RUNNER, header, undefined, {
        title: 'Crawl',
        workspaceId: WORKSPACE_ID,
      }),
      (e: unknown) => {
        assert.ok(e instanceof ForbiddenException, `expected a 403, got ${String(e)}`);
        // Named, because a caller told only "no" concludes there is no way to do this at all —
        // and there is: the owner's own door takes the same field without borrowing a session.
        assert.match(String((e as ForbiddenException).message), /X-Orbit-Session-Id|user API/);
        return true;
      },
    );

    // Not "refused after creating it somewhere else": the headless path would have accepted this
    // body and produced a project whose coordinator nobody chose.
    assert.deepEqual(f.calls, []);
  });
}

// The gate is checked BEFORE the write, not reported after it. A refusal that arrived with the
// project already created would be a project this session was not allowed to place.
test('a refused orchestration credential creates nothing at all', async () => {
  const f = workspaceSpy(orchestrationRefuses());

  await assert.rejects(
    () => f.controller.createProject(RUNNER, SESSION_ID, 'stale-token', {
      title: 'Crawl',
      workspaceId: WORKSPACE_ID,
    }),
    (e: unknown) => e instanceof ForbiddenException,
  );

  assert.deepEqual(f.calls, []);
});

// The old two paths are unchanged by the field's existence: a body without it never consults the
// authorizer at all, which is what `orchestrationDouble()` failing proves.
test('a create without a workspaceId still routes on the session header alone', async () => {
  const f = workspaceSpy(orchestrationDouble());

  await f.controller.createProject(RUNNER, SESSION_ID, 'orchestration-token', { title: 'Crawl' });
  await f.controller.createProject(RUNNER, undefined, undefined, { title: 'Nightly sweep' });

  assert.deepEqual(f.calls.map((call) => call.path), ['in-session', 'headless']);
});

// ── The coordinator door (§7.5) ───────────────────────────────────────────────────────────────

test('ensureCoordinator is exposed as POST projects/:id/coordinator/ensure', () => {
  const handler = RunnerProjectsController.prototype.ensureCoordinator;
  assert.equal(Reflect.getMetadata(PATH_METADATA, handler), 'projects/:id/coordinator/ensure');
  assert.equal(Reflect.getMetadata(METHOD_METADATA, handler), RequestMethod.POST);
});

/** A controller whose `ensureCoordinator` records the gate call and the service call. */
function ensureSpy(refuses = false) {
  const gate: unknown[][] = [];
  const service: unknown[][] = [];
  const projects = {
    ensureCoordinator: async (...args: unknown[]) => {
      service.push(args);
      return { sessionId: 'session-1', created: false, workspaceId: 'workspace-1' };
    },
  } as never;
  const authorizer = refuses
    ? orchestrationRefuses()
    : ({
        assert: async (...args: unknown[]) => {
          gate.push(args);
          return args[1] as string;
        },
      } as never);
  return {
    gate,
    service,
    controller: new RunnerProjectsController(projects, acceptanceDouble(), {} as never, authorizer),
  };
}

// The credential is spent BEFORE anything is opened, which is the half a caller cannot see from the
// response: a refusal that arrived with a replacement already opened would be a conversation this
// session was never allowed to open, and by then nothing takes it back.
test('the ensure door is gated before it opens anything, and hands over the gated session', async () => {
  const f = ensureSpy();

  const answer = await f.controller.ensureCoordinator(RUNNER, 'project-1', SESSION_ID, 'a-credential');

  // The three things the proof is bound to: this machine, this conversation, this credential.
  assert.deepEqual(f.gate, [[RUNNER, SESSION_ID, 'a-credential']]);
  // What the service is told is the session the GATE established, under the runner's own owner —
  // not a body field, and not the raw header either.
  assert.deepEqual(f.service, [['owner-1', 'project-1', SESSION_ID]]);
  assert.deepEqual(answer, { sessionId: 'session-1', created: false, workspaceId: 'workspace-1' });
});

test('a refused orchestration credential opens no coordinator', async () => {
  const f = ensureSpy(true);

  await assert.rejects(
    () => f.controller.ensureCoordinator(RUNNER, 'project-1', SESSION_ID, 'stale-token'),
    (e: unknown) => e instanceof ForbiddenException,
  );

  assert.deepEqual(f.service, []);
});

test('createProject with newCoordinator: true refuses headless callers 403 without touching orchestration or service', async () => {
  const projects = {
    create: async () => assert.fail('must not call create'),
    createInSession: async () => assert.fail('must not call createInSession'),
    createWithNewCoordinator: async () => assert.fail('must not call createWithNewCoordinator'),
  } as never;
  const controller = new RunnerProjectsController(projects, acceptanceDouble(), {} as never, orchestrationDouble());

  await assert.rejects(
    () => controller.createProject(RUNNER, undefined, undefined, { title: 'Spin-off', newCoordinator: true }),
    (e: unknown) =>
      e instanceof ForbiddenException &&
      (e.getResponse() as { code?: string }).code === 'PROJECT_SPINOFF_SESSION_REQUIRED',
  );
  await assert.rejects(
    () => controller.createProject(RUNNER, '   ', undefined, { title: 'Spin-off', newCoordinator: true }),
    (e: unknown) =>
      e instanceof ForbiddenException &&
      (e.getResponse() as { code?: string }).code === 'PROJECT_SPINOFF_SESSION_REQUIRED',
  );
});

test('createProject with newCoordinator: true routes to createWithNewCoordinator without calling orchestration', async () => {
  const calls: unknown[][] = [];
  const expected = { id: 'proj-2', coordinatorSessionId: 'session-new' };
  const projects = {
    createWithNewCoordinator: async (...args: unknown[]) => {
      calls.push(args);
      return expected;
    },
  } as never;
  // orchestrationDouble() with no array FAILS if orchestration.assert is called.
  const controller = new RunnerProjectsController(projects, acceptanceDouble(), {} as never, orchestrationDouble());
  const dto: CreateProjectDto = {
    title: 'Spin-off',
    newCoordinator: true,
    brief: 'Carry over context',
    approvalId: '00000000-0000-7000-8000-0000000000b1',
  };

  const result = await controller.createProject(RUNNER, SESSION_ID, undefined, dto);
  assert.equal(result, expected);
  assert.deepEqual(calls, [['owner-1', 'runner-1', SESSION_ID, dto]]);
});

test('createProject with cross-workspace workspaceId stays orchestration-gated even when newCoordinator: true', async () => {
  const gate: unknown[][] = [];
  const calls: unknown[][] = [];
  const projects = {
    createInWorkspace: async (...args: unknown[]) => {
      calls.push(args);
      return { id: 'proj-3' };
    },
    createWithNewCoordinator: async () => assert.fail('must not bypass orchestration for workspaceId'),
  } as never;
  const controller = new RunnerProjectsController(projects, acceptanceDouble(), {} as never, orchestrationDouble(gate));
  const dto: CreateProjectDto = {
    title: 'Cross-workspace',
    workspaceId: '00000000-0000-7000-8000-0000000000w1',
    newCoordinator: true,
  };

  await controller.createProject(RUNNER, SESSION_ID, 'orch-tok', dto);
  assert.deepEqual(gate, [[RUNNER, SESSION_ID, 'orch-tok']]);
  assert.equal(calls.length, 1);
});
