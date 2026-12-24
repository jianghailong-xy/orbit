/**
 * Who answers a card in a team (docs/team-design.md §5, §5.1), filed at the runner's door and answered at the app's: a
 * permission prompt by the member whose turn it is on, one of Orbit's own cards by the one in charge of what it lands in,
 * one about the team's own resources by an admin, one about a Cloud Machine's browser by its member. Everybody else is
 * refused and nothing is written, an admin included.
 *
 *   bash scripts/run-pg-spec.sh src/apiserver/src/sessions/card-deciders.pg.spec.ts
 *
 * Not destructive: every row belongs to an account this run creates.
 */
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { test } from 'node:test';

import { uuidToBase62, type ApprovalDecisionRequest, type PermissionRule } from '@orbit/shared';

import { NOT_IN_CHARGE } from '../auth/work-decisions';
import type { AuthUser } from '../common/current-user.decorator';
import { PushService } from '../push/push.service';
import { RunnerApiController } from '../runner-api/runner-api.controller';
import { privateWorkTeam, refusalOf } from '../test-support/private-work-team';
import { CARD_ANSWERS_TO_SEVERAL } from './card-deciders';
import { SessionsController } from './sessions.controller';
import { SessionsService } from './sessions.service';

const URL = process.env.COORDINATOR_PG_URL;

test('a card in a team is answered by the one it waits for', { skip: !URL, concurrency: 1, timeout: 180_000 }, async (t) => {
  const { db, prisma, o, m, ownerId, user, member, runnerId, workspaceId, session, task, project } = await privateWorkTeam(t, URL);
  const [admin, owner] = [await member('ADMIN'), await member('OWNER')];
  const quiet = new Proxy({}, { get: (_target, key) => (key === 'then' ? undefined : () => undefined) }) as never;
  const sessions = new SessionsService(prisma, quiet, quiet);
  const app = new SessionsController(sessions, prisma, quiet, quiet, quiet, quiet);
  const runner = new RunnerApiController(prisma, quiet, quiet, quiet, quiet, quiet, quiet);
  const push = new PushService(prisma, { get: () => undefined } as never);

  /** A session of `person`'s that the team sees, on one turn sent by `sender`. */
  const running = async (person: string, sender: string | null, data: object = {}) => {
    const id = await session(person, 'running', {
      visibility: 'TEAM', provider: 'claude', engine: 'claude', permissionMode: 'default', numTurns: 1, startedAt: new Date(),
      runtimeSessionId: randomUUID(), turnState: 'IN_FLIGHT', ...data,
    });
    return { id, turnId: await turn(id, 1, sender) };
  };
  const turn = async (sessionId: string, seq: number, sentById: string | null, data: object = {}): Promise<string> =>
    (await db.conversationTurn.create({ data: {
      sessionId, seq, clientTurnId: randomUUID(), content: 'x', sentById, status: 'IN_FLIGHT', deliveredAt: new Date(), leaseDeadlineAt: new Date(Date.now() + 3_600_000), ...data,
    } })).id;
  /** What a runner files: a prompt to run a command, unless it says another card. */
  const ask = async (sessionId: string, dto: object = {}): Promise<string> =>
    (await runner.createApproval({ id: runnerId, ownerId } as never, sessionId, {
      toolName: 'Bash', input: { command: 'make deploy' }, toolUseId: randomUUID(), ...dto,
    } as never)).id;
  const as = (actorId: string) => ({ ownerId, actorId }) as AuthUser;
  const answer = (person: string, sessionId: string, card: string, dto: ApprovalDecisionRequest = { behavior: 'allow' }) =>
    app.decideApproval(as(person), sessionId, card, dto);
  const row = (id: string) => db.approval.findUniqueOrThrow({ where: { id }, select: { status: true, decidedById: true } });

  /** Only `person` answers it: everybody else is refused, told whose it is, and leaves it as it was. */
  const answeredOnlyBy = async (person: string, sessionId: string, card: string, what: string) => {
    for (const other of [o, m, admin, owner].filter((id) => id !== person)) {
      const refused = await refusalOf(answer(other, sessionId, card)) as { code: string; responsibleId: string };
      assert.deepEqual([refused.code, refused.responsibleId], [NOT_IN_CHARGE, person], what);
      const [shown] = (await app.approvals(as(other), sessionId, 'PENDING')).filter(({ id }) => id === card);
      assert.deepEqual(shown.decider, { userId: person, admins: false, you: false }, what);
      assert.ok(!(await push.needsYouSessions({ ownerId, people: [other] })).includes(sessionId), `${what}: counted for somebody it does not wait for`);
    }
    assert.deepEqual(await row(card), { status: 'PENDING', decidedById: null }, what);
    assert.ok((await push.needsYouSessions({ ownerId, people: [person] })).includes(sessionId), `${what}: not counted for the one it waits for`);
    assert.equal((await app.approvals(as(person), sessionId, 'PENDING')).find(({ id }) => id === card)?.decider?.you, true, what);
    await answer(person, sessionId, card);
    assert.deepEqual(await row(card), { status: 'ALLOWED', decidedById: person }, what);
  };

  await t.test('a permission prompt, by the member whose turn is running', async () => {
    const { id, turnId } = await running(o, m);
    await answeredOnlyBy(m, id, await ask(id), "M's turn in O's session");
    // A wake-up that joined it is nobody's, and the turn stays M's.
    await turn(id, 2, null, { kind: 'steer', sendIntent: 'CURRENT_WORK', targetTurnId: turnId });
    await answeredOnlyBy(m, id, await ask(id), "M's turn, with a wake-up in it");
    const own = await running(o, null);
    await answeredOnlyBy(o, own.id, await ask(own.id), 'a turn nobody sent is of the session\'s own person');
    await answeredOnlyBy(o, own.id, await ask(own.id, { toolName: 'AskUserQuestion', input: { questions: [{ question: 'Which?', options: [] }] } }), 'and so is its question');
  });

  await t.test('one a SubAgent or a background job asks, by the member whose turn started it, whoever\'s is running now', async () => {
    const { id, turnId } = await running(o, m, { runningBgShells: ['bgj_x', 'bgj_y'] });
    const call = randomUUID();
    const started = (seq: number, toolUse: string) => db.runEvent.create({ data: { sessionId: id, seq, turnId, type: 'tool_use', payload: { id: toolUse, name: 'delegate', input: {} } } });
    await started(1, call);
    await started(2, 'bgj_x');
    const { id: subagentRunId } = await db.subagentRun.create({ data: { ownerId, sessionId: id, toolUseId: call, type: 'general', definitionSource: 'builtin', decision: {} } });
    await db.session.update({ where: { id }, data: { runningSubagents: [subagentRunId] } });
    await db.conversationTurn.update({ where: { id: turnId }, data: { status: 'ANSWERED' } });
    await turn(id, 2, o);
    await answeredOnlyBy(m, id, await ask(id, { subagentRunId }), "a SubAgent of M's turn");
    await answeredOnlyBy(m, id, await ask(id, { backgroundJobId: 'bgj_x' }), "a job of M's turn");
    // One whose start is not on record yet asks in the turn it is starting in.
    await answeredOnlyBy(o, id, await ask(id, { backgroundJobId: 'bgj_y', toolUseId: 'bgj_y' }), "a job O's turn is starting");
  });

  await t.test('one about a piece of work, by the one in charge of what it lands in', async () => {
    const theirs = await project(o, 'project', { visibility: 'TEAM' });
    const ofTheirs = { projectId: uuidToBase62(theirs), title: 'x' };
    // M's session and M's turn: the work is O's all the same.
    const { id } = await running(m, m);
    const parentTaskId = uuidToBase62(await task(o, 'parent', { visibility: 'TEAM' }));
    const inTheirs = uuidToBase62(await task(m, 'in it', { projectId: theirs }));
    const cards: Array<[string, object]> = [
      ['orbit_task_create', ofTheirs],
      ['orbit_task_create', { parentTaskId, title: 'x' }],
      ['orbit_task_batch', { tasks: [{ ...ofTheirs, ref: 'a' }, { parentRef: 'a', title: 'y' }] }],
      ['orbit_dag_change', { listId: 'x', ops: [{ op: 'add', taskId: inTheirs, dependsOnTaskId: parentTaskId }] }],
      ['orbit_blocker_resolve', { projectId: ofTheirs.projectId, blockerId: 'x' }],
      ['orbit_integration_skip_merge_check', { projectId: ofTheirs.projectId, taskId: 'x' }],
      ['orbit_project_update_integration', { projectId: ofTheirs.projectId }],
    ];
    for (const [toolName, input] of cards) await answeredOnlyBy(o, id, await ask(id, { toolName, input }), `${toolName} in O's work`);
    // What lands in nothing yet is of the conversation it is asked in, which on O's turn is still M's.
    const onTheirs = await running(m, o);
    for (const [toolName, input] of [['orbit_task_create', { title: 'x' }], ['orbit_project_create', { title: 'x' }], ['orbit_task_create', { title: 'x', projectId: uuidToBase62(randomUUID()) }]] as const) {
      await answeredOnlyBy(m, onTheirs.id, await ask(onTheirs.id, { toolName, input }), `${toolName} in no work`);
    }
  });

  await t.test('one whose tasks answer to two people is not filed', async () => {
    const { id } = await running(m, m);
    const tasks = [await project(o, 'one', { visibility: 'TEAM' }), await project(m, 'other')].map((projectId) => ({ projectId: uuidToBase62(projectId), title: 'x' }));
    const refused = await refusalOf(ask(id, { toolName: 'orbit_task_batch', input: { tasks } })) as { code: string };
    assert.equal(refused.code, CARD_ANSWERS_TO_SEVERAL);
    assert.equal(await db.approval.count({ where: { sessionId: id } }), 0);
  });

  await t.test("creates go without a card in the asker's own work, and are asked about in another member's", async () => {
    const { id } = await running(m, m, { permissionMode: 'auto' });
    const create = async (projectId: string) => (await row(await ask(id, { toolName: 'orbit_task_create', input: { projectId: uuidToBase62(projectId), title: 'x' } }))).status;
    assert.deepEqual([await create(await project(m, 'mine')), await create(await project(o, 'theirs', { visibility: 'TEAM' }))], ['ALLOWED', 'PENDING']);
  });

  await t.test("one about the team's own resources, by an admin or an owner", async () => {
    const { id } = await running(m, m);
    const toolNames = ['orbit_agent_create', 'orbit_agent_update', 'orbit_agent_delete', 'orbit_runner_delete', 'orbit_provider_create', 'orbit_provider_update', 'orbit_provider_delete'];
    for (const [i, toolName] of toolNames.entries()) {
      // The row itself: what the runner's door puts on each of these is its own spec's.
      const { id: card } = await db.approval.create({ data: { sessionId: id, toolName, input: {} } });
      for (const person of [m, o]) {
        const refused = await refusalOf(answer(person, id, card)) as { code: string; requiredRole: string };
        assert.deepEqual([refused.code, refused.requiredRole], ['TEAM_ROLE_REQUIRED', 'ADMIN'], toolName);
        assert.deepEqual((await app.approvals(as(person), id, 'PENDING'))[0].decider, { userId: null, admins: true, you: false });
        assert.ok(!(await push.needsYouSessions({ ownerId, people: [person] })).includes(id));
      }
      for (const person of [admin, owner]) assert.ok((await push.needsYouSessions({ ownerId, people: [person] })).includes(id));
      const by = [admin, owner][i % 2];
      await answer(by, id, card, { behavior: 'deny' });
      assert.deepEqual(await row(card), { status: 'DENIED', decidedById: by }, toolName);
    }
  });

  await t.test('one about the browser of a Cloud Machine, by the member it is assigned to', async () => {
    const { id: machine } = await db.runner.create({ data: { ownerId, name: 'cloud', tokenHash: randomUUID() } });
    const mapping = await db.managedRunner.create({ data: { ownerId, runnerId: machine, assignedToId: m, clusterKey: 'x', namespace: 'x', pvcName: `mr-data-${machine}` } });
    const { id } = await running(o, o);
    const clear = async () => (await db.approval.create({ data: { sessionId: id, toolName: 'orbit_browser_clear_logins', input: { runnerId: machine } } })).id;
    await answeredOnlyBy(m, id, await clear(), "the browser of M's machine");
    await db.managedRunner.update({ where: { id: mapping.id }, data: { assignedToId: null } });
    const card = await clear();
    for (const person of [o, m, admin, owner]) assert.equal((await refusalOf(answer(person, id, card)) as { code: string }).code, NOT_IN_CHARGE);
    assert.deepEqual(await row(card), { status: 'PENDING', decidedById: null }, "nobody's machine");
  });

  await t.test('"Always allow" is an admin\'s, and names them', async () => {
    const rememberRules: PermissionRule[] = [{ toolName: 'Bash', ruleContent: 'make deploy' }];
    const theirs = await running(o, m);
    const asked = await ask(theirs.id);
    assert.equal((await refusalOf(answer(m, theirs.id, asked, { behavior: 'allow', rememberRules })) as { code: string }).code, 'TEAM_ROLE_REQUIRED');
    assert.deepEqual(await row(asked), { status: 'PENDING', decidedById: null });
    const own = await running(o, admin);
    await answer(admin, own.id, await ask(own.id), { behavior: 'allow', rememberRules });
    assert.deepEqual(await db.workspacePermissionRule.findMany({ where: { workspaceId }, select: { createdById: true } }), [{ createdById: admin }]);
  });

  await t.test('in their own account a person answers everything, and nothing says whose it is', async () => {
    const own = await user();
    const { id } = await db.session.create({ data: { ownerId: own, creatorId: own, title: 'x', prompt: 'x', turnState: 'IN_FLIGHT' } });
    const { id: turnId } = await db.conversationTurn.create({ data: { sessionId: id, seq: 1, clientTurnId: randomUUID(), status: 'IN_FLIGHT' } });
    const me = { ownerId: own, actorId: own } as AuthUser;
    for (const toolName of ['Bash', 'orbit_task_create', 'orbit_agent_create']) {
      const { id: card } = await db.approval.create({ data: { sessionId: id, turnId, toolName, input: {} } });
      const [shown] = await app.approvals(me, id, 'PENDING');
      assert.ok(!('decider' in shown));
      await app.decideApproval(me, id, card, { behavior: 'allow' });
      assert.deepEqual(await row(card), { status: 'ALLOWED', decidedById: own });
    }
  });
});
