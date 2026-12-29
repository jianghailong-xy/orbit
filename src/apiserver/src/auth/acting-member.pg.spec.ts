/**
 * What a member of a team does is recorded under them, and never under the team (docs/team-design.md §8), over a real
 * PostgreSQL. Each record is asked for in a team and in a personal account, where it is the owner's as it always was:
 *
 *   (1) `Update now` and `Later` on a runner, through the routes' own controller;
 *   (2) a guest's message, under the member whose session it is, naming the guest;
 *   (3) the row of a task created by a call that names nobody, a list's first version and the version an agent writes,
 *       and a held change to a project's criteria;
 *   (4) and what an agent reads after it asks for a scheduled task that may land: a team's ADMINs have the card.
 *
 * `Update now` on an Orbit Cloud runner is managed-runners/managed-runner-update-now.pg.spec.ts's.
 *
 *   bash scripts/run-pg-spec.sh src/apiserver/src/auth/acting-member.pg.spec.ts
 */
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { test } from 'node:test';

import { SELF_UPDATE_NOW_V1, SELF_UPDATE_POSTPONE_V1 } from '@orbit/shared';
import { CreatorType } from '@prisma/client';

import type { AuthUser } from '../common/current-user.decorator';
import { ProjectAcceptanceService } from '../projects/project-acceptance.service';
import { ProjectsService } from '../projects/projects.service';
import { RunnersController } from '../runners/runners.controller';
import { RUNNER_SELF_UPDATE_NOW_ACTIVITY, RUNNER_SELF_UPDATE_POSTPONED_ACTIVITY, RunnersService } from '../runners/runners.service';
import { ScheduleReadsService } from '../schedules/schedule-reads.service';
import { SchedulesService } from '../schedules/schedules.service';
import { GUEST_TURN_ACTIVITY, SessionGuestsService } from '../session-guests/session-guests.service';
import { SessionsService } from '../sessions/sessions.service';
import { TaskListsService } from '../task-lists/task-lists.service';
import { TasksService } from '../tasks/tasks.service';
import { privateWorkTeam } from '../test-support/private-work-team';

const URL = process.env.COORDINATOR_PG_URL;

test('what a member does is recorded under them', { skip: !URL, concurrency: 1, timeout: 180_000 }, async (t) => {
  const { db, prisma, sql, m, ownerId: teamId, user, workspaceId, runnerId, session } = await privateWorkTeam(t, URL);
  const quiet = new Proxy({}, { get: (_target, key) => (key === 'then' ? undefined : () => undefined) }) as never;
  const sessions = new SessionsService(prisma, quiet, quiet);
  const tasks = new TasksService(prisma, sessions, quiet);
  const lists = new TaskListsService(prisma, quiet, sessions);
  const projects = new ProjectsService(prisma, new ProjectAcceptanceService(prisma), sessions, quiet);
  const guests = new SessionGuestsService(prisma, sessions, quiet);
  const schedules = new SchedulesService(prisma);
  const reads = new ScheduleReadsService(prisma);

  // The same place in a person's own account.
  const own = await user();
  const ownRunner = randomUUID();
  await db.runner.create({ data: { id: ownRunner, ownerId: own, name: 'x', tokenHash: randomUUID(), status: 'ONLINE', lastHeartbeatAt: new Date(), capabilities: [] } });
  const { id: ownWorkspace } = await db.workspace.create({ data: { ownerId: own, runnerId: ownRunner, name: 'Workspace', enabled: true, workDir: '/x' } });
  const at = { workspaceId: ownWorkspace, assignedRunnerId: ownRunner, ownerId: own };
  const PLACES = [
    { name: 'a team', ownerId: teamId, actorId: m, runnerId, workspaceId, sessionId: await session(m, 'conversation') },
    { name: 'a personal account', ownerId: own, actorId: own, runnerId: ownRunner, workspaceId: ownWorkspace, sessionId: await session(own, 'conversation', at) },
  ];

  for (const place of PLACES) {
    const { ownerId, actorId, sessionId } = place;
    const recorded = async (type: string, key: string, id: string) =>
      (await db.activity.findMany({ where: { type, payload: { path: [key], equals: id } }, select: { actorId: true, payload: true } }));

    await t.test(`${place.name}: (1) Update now and Later on a runner`, async () => {
      await db.runner.update({ where: { id: place.runnerId }, data: {
        capabilities: [SELF_UPDATE_NOW_V1, SELF_UPDATE_POSTPONE_V1],
        selfUpdate: { state: 'waitingForIdle', phase: 'draining', targetVersion: '0.1.254', drainingSince: new Date().toISOString() },
      } });
      const controller = Object.assign(Object.create(RunnersController.prototype), { runners: new RunnersService(prisma, quiet) }) as RunnersController;
      const signedIn = { ownerId, actorId } as AuthUser;
      await controller.updateSelfNow(signedIn, place.runnerId, { interruptTurns: true });
      await controller.postponeSelfUpdate(signedIn, place.runnerId, { until: new Date(Date.now() + 3_600_000).toISOString(), timeZone: 'UTC' });
      for (const type of [RUNNER_SELF_UPDATE_NOW_ACTIVITY, RUNNER_SELF_UPDATE_POSTPONED_ACTIVITY]) {
        assert.deepEqual((await recorded(type, 'runnerId', place.runnerId)).map((row) => row.actorId), [actorId], type);
      }
    });

    await t.test(`${place.name}: (2) a guest's message`, async () => {
      const guest = await user();
      await db.sessionGuest.create({ data: { sessionId, userId: guest, ownerId } });
      const { turnId } = await guests.turn(guest, sessionId, { clientTurnId: randomUUID(), content: 'and the tests?' });
      assert.deepEqual(await recorded(GUEST_TURN_ACTIVITY, 'sessionId', sessionId), [{ actorId, payload: { sessionId, turnId, guestUserId: guest } }]);
    });

    await t.test(`${place.name}: (3) a task, a list's versions and a held change to the criteria`, async () => {
      const work = { title: 'work', completionCriterion: 'EVIDENCE_JUDGMENT', acceptanceCriteria: 'it holds', autoRunWhenReady: false };
      const one = await tasks.create(ownerId, work as never, undefined, sessionId, { kind: 'LOGIN' } as never) as { id: string };
      const [batched] = await tasks.createMany(ownerId, { tasks: [work] } as never, undefined, sessionId, { kind: 'LOGIN' } as never) as Array<{ id: string }>;
      for (const { id } of [one, batched]) {
        assert.deepEqual((await recorded('task.created', 'taskId', id)).map((row) => row.actorId), [actorId]);
        const { creatorType, creatorId } = await db.task.findUniqueOrThrow({ where: { id } });
        assert.deepEqual([creatorType, creatorId], ['USER', actorId]);
      }

      const versions = async (by: Parameters<TaskListsService['update']>[3]) => {
        const { id } = await db.taskList.create({ data: { ownerId, title: 'list' } });
        await lists.update(ownerId, id, { instructions: 'carefully' }, by);
        return (await db.taskListRevision.findMany({ where: { listId: id }, orderBy: { version: 'asc' } })).map((row) => [row.authorType, row.authorId]);
      };
      assert.deepEqual(await versions({ type: CreatorType.USER, id: actorId }), [['USER', actorId], ['USER', actorId]]);
      assert.deepEqual(await versions({ type: CreatorType.AGENT, id: place.workspaceId, sessionId }), [['USER', actorId], ['AGENT', place.workspaceId]],
        "the first version, written for an agent's change, is the person's it works for");

      const criterion = (text: string) => ({ text, verificationMethod: 'read it' });
      const made = await projects.create(ownerId, { title: 'project', acceptanceCriteriaItems: [criterion('one'), criterion('two')] } as never) as { id: string };
      await db.project.update({ where: { id: made.id }, data: { requestedById: actorId, responsibleId: actorId } });
      const ask = (sessionOfAgent?: string, actor?: string) =>
        projects.update(ownerId, made.id, { acceptanceCriteriaItems: [criterion(sessionOfAgent ? 'three' : 'one')] } as never, sessionOfAgent, undefined, actor);
      await ask(undefined, actorId);
      await ask(sessionId);
      const asked = await db.projectRatifiedActionIntent.findMany({ where: { projectId: made.id }, orderBy: { createdAt: 'asc' }, select: { principalType: true, principalId: true } });
      assert.deepEqual(asked, [{ principalType: 'OWNER', principalId: actorId }, { principalType: 'AGENT', principalId: sessionId }]);
    });

    await t.test(`${place.name}: (4) what an agent reads after asking for a schedule`, async () => {
      const agent = { kind: 'SESSION', ownerId, sessionId } as const;
      const wanted = (accessLevel: 'LAND' | 'CHECK_ONLY') => ({
        workspaceId: place.workspaceId, intent: `x ${accessLevel}`, title: `x ${accessLevel}`, prompt: 'x', rule: { kind: 'DAILY', time: '10:00' } as const, timezone: 'UTC', accessLevel,
      });
      const team = place.ownerId !== place.actorId;
      const land = await reads.createAnswer(ownerId, await schedules.create(agent, wanted('LAND')));
      const check = await reads.createAnswer(ownerId, await schedules.create(agent, wanted('CHECK_ONLY')));
      assert.ok(land.outcome === 'PENDING' && check.outcome === 'PENDING');
      assert.match(check.note, /in front of the person/, 'one that may not land is the person\'s to allow');
      assert.match(land.note, team ? /in front of the team's ADMINs/ : /in front of the person/);
      assert.equal(/ADMIN/.test(land.note), team);

      const made = await schedules.create({ kind: 'OWNER', ownerId, actorId }, { ...wanted('CHECK_ONLY'), title: 'made', intent: 'made' });
      assert.ok(made.outcome === 'CREATED');
      const wider = await reads.updateAnswer(ownerId, await schedules.update(agent, made.schedule.id, { accessLevel: 'LAND' }));
      assert.ok(wider.outcome === 'PENDING');
      assert.match(wider.note, team ? /in front of the team's ADMINs/ : /only the person can allow/);
      assert.equal(/ADMIN/.test(wider.note), team);
    });
  }

  await t.test('nothing of the above names the team', async () => {
    const { rows } = await sql.query('SELECT type FROM activity WHERE actor_id = $1', [teamId]);
    assert.deepEqual(rows, []);
  });
});
