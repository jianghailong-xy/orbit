/**
 * Whose preferences a team's work runs with (docs/team-design.md §5). Each of them decides what is done without asking,
 * so it is the choice of the one who would be asked: the responsible person, not the one who asked for the work, and not
 * the team, which is no person and has none. O asked for all of the work here. M answers for one half of it and O for the
 * other, and what each of them set is neither the other's nor the default.
 *
 *   bash scripts/run-pg-spec.sh src/apiserver/src/auth/work-preferences.pg.spec.ts
 *
 * Not destructive: every row belongs to an account this run creates.
 */
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { test } from 'node:test';

import { PermissionMode } from '@orbit/shared';

import { ProjectOpenItemService } from '../projects/project-open-item.service';
import { QueueService } from '../queue/queue.service';
import { RunnerOrchestrationAuthorizer } from '../runner-api/runner-orchestration-authorizer';
import { sessionCreateAllowedBy } from '../runner-api/session-create-allowance';
import { SessionsService } from '../sessions/sessions.service';
import { TasksService } from '../tasks/tasks.service';
import { privateWorkTeam, refusalOf } from '../test-support/private-work-team';
import { signedIn, signedInReport } from '../test-support/runner-logins';

const URL = process.env.COORDINATOR_PG_URL;
const MODEL = 'claude-opus-5-5';

test("a team's work runs with the preferences of the one who answers for it", { skip: !URL, timeout: 120_000 }, async (t) => {
  const { db, prisma, o, m, ownerId, runnerId, workspaceId, session, task, project } = await privateWorkTeam(t, URL);
  const quiet = new Proxy({}, { get: () => () => undefined }) as never;
  const queue = new QueueService(prisma, quiet);
  const sessions = new SessionsService(prisma, queue, quiet);
  const tasks = new TasksService(prisma, sessions, quiet);
  const orchestration = new RunnerOrchestrationAuthorizer(prisma, { signAsync: async () => 'credential' } as never);
  await db.runner.update({ where: { id: runnerId }, data: {
    maxConcurrent: 4, runtimeDefaultModels: { claude: MODEL },
    modelCatalog: { claude: [{ value: MODEL, label: 'Opus 5.5', priority: 0, permissionModes: Object.values(PermissionMode) }] },
    engines: [signedInReport('claude', [o])] as never,
  } });
  // Whoever answers for it, it runs on the login of the one who asked (providers/runner-logins.ts).
  await signedIn(db, runnerId, ownerId, 'claude', [o]);

  const set = [
    { person: m, mode: PermissionMode.ACCEPT_EDITS, enableOrchestration: true, modelRouting: true, cardFreeTaskCreates: 1, coordinatorLivenessWindowSeconds: 3_600 },
    { person: o, mode: PermissionMode.PLAN, enableOrchestration: false, modelRouting: false, cardFreeTaskCreates: 0, coordinatorLivenessWindowSeconds: 10_800 },
  ];
  for (const { person, mode, ...preferences } of set) {
    await db.user.update({ where: { id: person }, data: { preferences: { ...preferences, defaultPermissionMode: mode } } });
  }
  const queued = { provider: 'claude', engine: 'claude', model: MODEL, turnState: 'QUEUED' };
  /** Whether the session may orchestrate now: a credential for it, or why there is none. */
  const orchestrates = (id: string) => orchestration.reissue({ id: runnerId, ownerId }, id);

  await t.test('a claimed session is in their default mode, and is offered orchestration if they allow it', async () => {
    for (const { person, mode, enableOrchestration } of set) {
      const id = await session(o, 'claimed', { ...queued, responsibleId: person });
      const job = await queue.claimSessionForRunner({ id: runnerId });
      assert.deepEqual([job?.sessionId, job?.agent.permissionMode, job?.allowOrchestration], [id, mode, enableOrchestration]);
    }
  });

  await t.test('handed over, it orchestrates as the next one allows, from its next call on', async () => {
    const id = await session(o, 'handed over', { responsibleId: m });
    assert.equal(await orchestrates(id), 'credential');
    await db.session.update({ where: { id }, data: { responsibleId: o } });
    assert.equal((await refusalOf(orchestrates(id)) as { code?: string }).code, 'ORCHESTRATION_DISABLED');
  });

  await t.test('it creates as many tasks without a card as they allow', async () => {
    const allowed = [];
    for (const { person } of set) {
      const id = await session(o, 'creates', { responsibleId: person, permissionMode: PermissionMode.AUTO });
      const without = (count: number) => sessionCreateAllowedBy(prisma, { id, ownerId }, 'orbit_task_batch', { tasks: Array(count).fill({}) });
      allowed.push([await without(1), await without(2)].map((message) => message !== null));
    }
    assert.deepEqual(allowed, [[true, false], [false, false]]);
  });

  await t.test('a run of a task is routed to a model if they have routing on', async () => {
    for (const { person, modelRouting } of set) {
      const id = await task(o, 'routed', { responsibleId: person, assigneeId: workspaceId, provider: 'claude', modelHint: 'M', modelHintReason: 'x' });
      const { sessionId } = await tasks.execute(ownerId, id, undefined, randomUUID());
      const run = await db.session.findUniqueOrThrow({ where: { id: sessionId! } });
      assert.deepEqual([run.responsibleId, await db.taskRouteDecision.count({ where: { taskId: id } })], [person, modelRouting ? 1 : 0]);
    }
  });

  await t.test('they are reminded of a question they left unanswered after as long as they chose', async () => {
    for (const { person, coordinatorLivenessWindowSeconds } of set) {
      const coordinator = await session(o, 'coordinator', { responsibleId: person });
      const id = await project(o, 'coordinated', { responsibleId: person, coordinatorSessionId: coordinator });
      const { itemId } = await new ProjectOpenItemService(prisma, sessions).askOwner(ownerId, id, coordinator, {
        question: 'Which one first?', options: [{ label: 'This' }, { label: 'That' }], ifUnanswered: 'this one',
      });
      const { waitingSince, remindAt } = await db.projectOpenItem.findUniqueOrThrow({ where: { id: itemId } });
      assert.equal(remindAt!.getTime() - waitingSince.getTime(), coordinatorLivenessWindowSeconds * 1_000);
    }
  });
});
