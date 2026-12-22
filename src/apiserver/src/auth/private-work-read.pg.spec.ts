/**
 * The reads of a team's work whose private row the census has none of (docs/team-design.md §7.1). The census asks every
 * route twice and holds the answer to say nothing of another member's private work; what it asks with says nothing of
 * the rows here: a crossing on its way to a coordinator, a task that waits for a condition, a badge, a list an agent is
 * told of, a Trash that is emptied. Each is asked here by itself, with O's work private and with it shared
 * (test-support/private-work-team.ts), and has to answer differently.
 *
 *   bash scripts/run-pg-spec.sh src/apiserver/src/auth/private-work-read.pg.spec.ts
 *
 * Not destructive: every row belongs to an account this run creates.
 */
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { test } from 'node:test';

import { ConflictException } from '@nestjs/common';
import { uuidToBase62 } from '@orbit/shared';
import { lastValueFrom, throwError } from 'rxjs';

import { DriveActivity } from '../drive/drive-activity';
import { FilesService } from '../files/files.service';
import { readSessions, readTasks } from '../help/help-ask-reads';
import { OwnerRequestsService } from '../owner-requests/owner-requests.service';
import { readOwnerDecisionSignals } from '../projects/owner-decision-signal';
import { ProjectsService } from '../projects/projects.service';
import { ScheduleReadsService } from '../schedules/schedule-reads.service';
import { readCreatedTaskTallies } from '../sessions/created-task-tallies';
import { SessionsService } from '../sessions/sessions.service';
import { readCreatedTasksActive } from '../sessions/task-work-carrier';
import { TaskListsService } from '../task-lists/task-lists.service';
import { evidenceReviewTurnId } from '../tasks/evidence-review';
import { ReferenceExpansionService } from '../tasks/reference-expansion';
import { SubagentRoutingReportService } from '../tasks/subagent-routing-report.service';
import { taskFirstPassByModel, TaskModelRoutingReportService } from '../tasks/task-model-routing-report.service';
import { TasksService } from '../tasks/tasks.service';
import { privateWorkTeam, refusalOf, WORD } from '../test-support/private-work-team';
import { WatchesService } from '../watches/watches.service';
import { AgentViewers } from './agent-viewer';
import { WorkVisibilityInterceptor } from './work-visibility.interceptor';

const URL = process.env.COORDINATOR_PG_URL;
const sha = (letter: string) => letter.repeat(64);

test("what a member's own screens and agents are told leaves out another member's private work, read by read", { skip: !URL, timeout: 180_000 }, async (t) => {
  const { db, prisma, o, m, ownerId, asM, runnerId, workspaceId, by, session, task, project, share, askedTwice, saidTwice } = await privateWorkTeam(t, URL);
  const silent = new Proxy({}, { get: () => () => undefined }) as never;
  const sessions = new SessionsService(prisma, silent, silent);
  const tasks = new TasksService(prisma, sessions, silent);
  /** Read while O's work is private, and again once it is shared. */
  const readTwice = async (what: string, read: () => Promise<unknown>, hidden: unknown, shared: unknown) =>
    assert.deepEqual(await askedTwice(read), [hidden, shared], what);

  const now = new Date();
  const coordinator = await session(m, 'coordinator');
  const [mine, theirs] = [await project(m, 'project', { coordinatorSessionId: coordinator }), await project(o, 'project')];
  const [theirSession, theirTask] = [await session(o, 'session'), await task(o, 'task', { projectId: theirs })];
  const { id: theirSchedule } = await db.schedule.create({ data: {
    ...by(o, 'schedule'), workspaceId, intent: 'x', prompt: 'x', rule: { kind: 'DAILY', time: '10:00' }, timezone: 'UTC', startAt: now, accessLevel: 'CHECK_ONLY', envelopeWorkspaceId: workspaceId,
    envelopeAccessLevel: 'CHECK_ONLY', envelopeRunsPerWeek: 1, state: 'PAUSED',
  } });

  await t.test("a crossing, a move and an evidence card of private work are on nobody else's badge", async () => {
    for (const [kind, subjectTaskId, digest] of [['FILE_TASK', null, sha('a')], ['MOVE_TASK', theirTask, sha('b')]] as const) {
      await db.projectHandoffApproval.create({ data: {
        id: randomUUID(), ownerId, kind, subjectTaskId, state: 'PENDING', fromProjectId: theirs, toProjectId: mine, payloadDigest: digest, crossingKey: digest, title: `${WORD} crossing`,
        requestedBySessionId: theirSession, requestedAt: now,
      } });
    }
    // Evidence the conversation that filed the task was handed long ago, and has not decided: the card is a person's now.
    const judged = await task(o, 'judged', { creatorSessionId: coordinator, acceptanceCriteria: 'x' });
    const { id: evidenceId } = await db.taskCompletionEvidence.create({ data: {
      ownerId, taskId: judged, actorType: 'AGENT', actorId: workspaceId, sourceSessionId: theirSession, criterionRevision: sha('c'), criterion: {},
      evidence: { criterion: { key: uuidToBase62(judged), text: 'x' } }, evidenceDigest: sha('d'), revision: 1,
    } });
    await db.conversationTurn.create({ data: {
      sessionId: coordinator, seq: 1, clientTurnId: evidenceReviewTurnId(evidenceId), content: 'x', deliveredAt: new Date(0), answeredAt: new Date(0), status: 'ANSWERED',
    } });
    const lit = async () => (await readOwnerDecisionSignals(db, asM)).filter(({ sessionId }) => sessionId === coordinator).map(({ kind, count }) => `${kind} ${count}`).sort();
    await readTwice('the badge of the conversation each is drawn in', lit, [], ['CROSSING_REQUEST 1', 'EVIDENCE_DECISION 1', 'MOVE_REQUEST 1']);
  });

  await t.test('how much is stored names no private project', async () => {
    await db.attachment.create({ data: { ownerId, taskId: theirTask, mimeType: 'text/plain', sizeBytes: 1, fileName: 'x', data: Buffer.from('x') } });
    await saidTwice('the projects that keep most', async () => (await new FilesService(prisma).usage(asM)).projects);
  });

  await t.test('the schedules page lists no private task that waits for a condition, and a conversation no change it made to a private schedule', async () => {
    const reads = new ScheduleReadsService(prisma);
    const waiting = await task(o, 'waiting');
    const { id: startWhenConditionId } = await db.condition.create({ data: {
      ownerId, workspaceId, taskId: waiting, probeCommand: 'true', compareOp: 'EXIT_ZERO', text: 'x', approvedCommandHash: 'x', approvedAt: now,
    } });
    await db.task.update({ where: { id: waiting }, data: { startWhenConditionId } });
    await saidTwice('the tasks that wait', async () => (await reads.list(asM, { timeline: true })).waitingTasks);

    await db.scheduleRevision.create({ data: { scheduleId: theirSchedule, revision: 1, changedBy: 'SESSION', sessionId: coordinator, fields: {} } });
    await saidTwice('the changes it made', () => reads.sessionCards(asM, coordinator));
  });

  await t.test('a shared list says how much of it runs by what its reader sees, and is steered from a conversation they can read', async () => {
    const consoleId = await session(o, 'console');
    const { id: listId } = await db.taskList.create({ data: { ownerId, title: 'List', ownerSessionId: consoleId } });
    await session(o, 'work', { taskId: await task(o, 'running', { listId, status: 'IN_PROGRESS' }), turnState: 'QUEUED' });
    const lists = new TaskListsService(prisma, silent, {
      create: async (_: string, __: unknown, { requestedById }: { requestedById: string }) => ({ id: await session(requestedById, 'console') }),
    } as never);
    await readTwice('every list', async () => (await lists.list(asM)).find(({ id }) => id === listId)!.runningTasks, 0, 1);
    await readTwice('one list', async () => (await lists.summary(asM, listId)).liveSessions, 0, 1);

    const chat = await session(m, 'chat');
    const { id: turnId } = await db.conversationTurn.create({ data: { sessionId: chat, seq: 1, clientTurnId: randomUUID(), content: 'x', sentById: m } });
    const expansion = new ReferenceExpansionService(prisma, new AgentViewers(prisma, { role: async () => 'MEMBER' } as never));
    const told = (what: string) => expansion.expand(ownerId, `[it](orbit-${what})`, { byOwner: true, sessionId: chat, turnId });
    await readTwice('what an agent is told of it', async () => [...(await told(`list:${listId}`))!.matchAll(/^ {2}(?:Tasks|Running) +(.+)$/gm)].map((line) => line[1]),
      ['(no tasks)', '0'], ['IN_PROGRESS 1', '1']);
    await saidTwice('what it is told of a task', () => told(`task:${theirTask}`));
    await db.session.update({ where: { id: theirSession }, data: { lastTurnAt: now } });
    await saidTwice('what it is told of the workspace', () => told(`workspace:${workspaceId}`));

    await share('TEAM');
    assert.deepEqual(await lists.console(ownerId, listId, workspaceId, m), { sessionId: consoleId, created: false });
    await share('PRIVATE');
    const opened = await lists.console(ownerId, listId, workspaceId, m);
    assert.deepEqual([opened.created, opened.sessionId === consoleId], [true, false], 'M is not sent to a conversation of O that is private');
  });

  await t.test('a conversation counts of the tasks it made those its reader sees', async () => {
    const tallyOf = async (creator: string) => (await readCreatedTaskTallies(prisma, asM, [creator])).get(creator) ?? null;
    const takenOver = (person: string, creatorSessionId: string, by: string) =>
      task(person, 'taken over', { creatorSessionId, status: 'CANCELLED', terminalReason: 'SUPERSEDED', supersededByTaskId: by, supersededAt: now });
    const one = { total: 1, failed: 0, done: 0 };
    const [filing, replaced, replacing, working] = [await session(m, 'a'), await session(m, 'b'), await session(m, 'c'), await session(m, 'd')];

    await task(o, 'filed', { creatorSessionId: filing });
    await readTwice('its own', () => tallyOf(filing), null, one);
    await takenOver(o, replaced, await task(m, 'successor'));
    await readTwice("a private one that a shared one took over", () => tallyOf(replaced), null, one);
    await takenOver(m, replacing, await task(o, 'successor'));
    await readTwice("a shared one that a private one took over", () => tallyOf(replacing), null, one);
    await session(o, 'work', { taskId: await task(o, 'carried', { creatorSessionId: working, status: 'IN_PROGRESS' }), turnState: 'QUEUED' });
    await readTwice('one that is worked on', async () => (await readCreatedTasksActive(prisma, asM, null)).get(working)?.queued ?? 0, 0, 1);
  });

  await t.test('the reports count and name the runs their reader sees', async () => {
    await db.subagentWorkflowRun.create({ data: { ownerId, sessionId: theirSession, toolUseId: 'toolu_x', name: `${WORD} workflow`, script: 'x', scriptSha256: 'x' } });
    await saidTwice('the workflows', async () => (await new SubagentRoutingReportService(prisma).read(asM)).workflows);
    const [finished, ran] = [await task(o, 'finished', { status: 'DONE' }), { provider: 'claude', model: 'claude-haiku-5-5' }];
    await db.taskRouteDecision.create({ data: {
      ownerId, taskId: finished, sessionId: await session(o, 'run', { ...ran, taskId: finished }), requestToken: 'x', applied: true, policyVersion: 1, ...ran,
      baseline: {}, features: { quotaPace: {} }, reasons: [],
    } });
    await readTwice('the runs moved to keep a quota', async () => (await new TaskModelRoutingReportService(prisma).read(asM)).quotaPaceRuns, 0, 1);
    await readTwice('the tasks done the first time', async () => (await taskFirstPassByModel(db, asM, new Date(0))).map((row) => row.completedTaskCount), [], [1]);
  });

  await t.test('the project rail and the counts of tasks in projects', async () => {
    const closed = await project(o, 'closed', { status: 'DONE' });
    const { id: codebaseId } = await db.projectCodebase.create({ data: {
      ownerId, projectId: closed, canonicalRepoUrl: `https://read.invalid/${closed}`, upstreamRef: 'refs/heads/main', integrationRef: 'refs/heads/main', refAuthority: 'REMOTE',
    } });
    const landing = await task(o, 'landing', { projectId: closed, status: 'DONE' });
    await db.projectIntegrationJob.create({ data: {
      projectId: closed, ownerId, codebaseId, kind: 'LAND_TASK', taskId: landing, sessionId: theirSession, serialKey: closed, targetRef: 'refs/heads/main',
      upstreamRef: 'refs/heads/main', sourceRef: 'refs/heads/orbit/x', idempotencyKey: closed, state: 'QUEUED', runnerId,
    } });
    const rail = async () => (await new ProjectsService(prisma).listSidebar(asM)).map(({ id }) => id);
    const [hidden, shared] = await askedTwice(rail);
    assert.deepEqual([hidden, [...shared].sort()], [[mine], [mine, theirs, closed].sort()], 'a closed project whose work is still landing');

    await task(m, 'in the project', { projectId: mine });
    const [seen, all] = await askedTwice(async () => (await tasks.taskCounts(asM, { projectId: 'none' })).inProjects);
    assert.deepEqual([seen, all], [{ tasks: 1, projects: 1 }, { tasks: 3, projects: 3 }]);
  });

  await t.test("the watches that need a look, a shared task's neighbours, and what the help center reads", async () => {
    await db.watch.create({ data: {
      ownerId, observerType: 'USER', predicate: {}, action: 'NOTIFY_USER', state: 'REVOKED', expiresAt: now, targets: { create: { targetKind: 'TASK', targetResourceId: theirTask } },
    } });
    await saidTwice('the watches', () => new WatchesService(prisma).listNeedingAttention(asM));
    const seen = await task(m, 'seen');
    await saidTwice('the tasks of a graph, read again', () => tasks.dependencyGraphNodes(asM, seen, [seen, theirTask]));
    await saidTwice('the newest sessions', () => readSessions(prisma, asM));
    await saidTwice('the newest tasks', () => readTasks(prisma, asM));
  });

  await t.test("a list of requests leaves out a private session's and the guide's cards, and is full of what its reader sees all the same", async () => {
    const LIST_LIMIT = 200;
    const [asking, privateAsking] = [await session(m, 'asking'), await session(o, 'asking')];
    const filed = { ownerId, kind: 'MANUAL_STEP', title: 'x', why: 'x' };
    // Oldest first: one more than a list holds from M's session, then as many newer ones that M is not to read.
    const at = (minute: number) => new Date(now.getTime() + minute * 60_000);
    await db.ownerRequest.createMany({ data: Array.from({ length: LIST_LIMIT + 1 }, (_, i) => ({ ...filed, askedBySessionId: asking, createdAt: at(i) })) });
    await db.ownerRequest.createMany({ data: Array.from({ length: LIST_LIMIT }, (_, i) => ({ ...filed, title: `${WORD} request`, askedBySessionId: privateAsking, createdAt: at(1_000 + i) })) });
    for (let i = 0; i < 3; i += 1) {
      const { id: askedByHelpAskId } = await db.helpAskConversation.create({ data: { ownerId, title: 'x', status: 'answered' } });
      await db.ownerRequest.create({ data: { ...filed, kind: 'GUIDE_RESEND', title: 'of the guide', askedByHelpAskId, payload: { sessionId: asking, sessionTitle: 'x', text: 'x' }, createdAt: at(2_000 + i) } });
    }
    const requests = new OwnerRequestsService(prisma, silent);
    const read = (state: string) => async () => (await requests.list(asM, state)).requests;
    for (const state of ['open', 'all']) {
      const [hidden, shared] = await askedTwice(read(state));
      assert.equal(hidden.length, LIST_LIMIT, `${state}: as many as a list holds`);
      assert.deepEqual([...new Set(hidden.map((request) => request.askedBySessionId))], [asking], `${state}: each of them M's to see`);
      assert.deepEqual([...new Set(shared.map((request) => request.askedBySessionId))], [privateAsking], `${state}: the newest, once O shares them`);
    }
  });

  await t.test("the session list, and a project's place in it", async () => {
    await saidTwice('the open list', () => sessions.list(asM, { view: 'open' }));
    const placed = async (id: string) => (await sessions.projectPlacement(asM, { projectIds: [id], view: 'open' })).map((row) => row.sessionCount);
    await readTwice('a private project', () => placed(theirs), [], [0]);
    await session(o, 'about it', { contextTaskId: await task(m, 'asked about', { projectId: mine }), changeScheduleId: theirSchedule });
    await readTwice("a conversation about a shared project's task that changes a private schedule too", () => placed(mine), [1], [2]);
  });

  await t.test('what a Drive chat waits to be allowed to do', async () => {
    // M's own chat waits too, so that the day is read either way.
    for (const [person, fromPath] of [[o, `/${WORD}/x`], [m, '/x']]) {
      const sessionId = await session(person, 'Drive chat', { openedBy: 'DRIVE_CHAT' });
      const { id: groupId } = await db.driveChatChangeGroup.create({ data: { ownerId, sessionId, turnId: randomUUID(), status: 'PENDING', held: true } });
      await db.driveChatHeldChange.create({ data: { ownerId, groupId, kind: 'TRASH', op: {}, name: 'x', fromPath } });
    }
    await saidTwice('the activity page', async () => (await new DriveActivity(prisma).page(asM)).groups.map((group) => group.lines));
  });

  await t.test('a refusal names no private work in its text or its body', async () => {
    const claudeSessionId = randomUUID();
    await session(o, 'imported', { runtimeSessionId: claudeSessionId });
    await saidTwice('an import of what a private session holds', () => refusalOf(sessions.importSession(ownerId, { claudeSessionId, workspaceId }, { requestedById: m })));

    class Controller { handler() { /* its refusal is `next`'s, below */ } }
    const request = { user: { ownerId, actorId: m, role: 'MEMBER' }, params: {}, query: {}, headers: {} };
    const context = { switchToHttp: () => ({ getRequest: () => request }), getHandler: () => Controller.prototype.handler, getClass: () => Controller };
    const door = new WorkVisibilityInterceptor(prisma, silent, silent);
    await saidTwice('the body of any other', () => refusalOf((async () => lastValueFrom(await door.intercept(context as never, {
      handle: () => throwError(() => new ConflictException({ message: 'in the way', session: { id: theirSession, title: `${WORD} session` } })),
    })))()));
  });

  // Last, for they take O's sessions away: an account's Trash and its imports are emptied for whoever asks, of what they see.
  await t.test('a member empties no private session out of the Trash, and takes back no private import', async () => {
    await session(o, 'in the Trash', { deletedAt: now });
    await readTwice('the Trash', () => sessions.emptyTrash(asM, workspaceId), { purged: 0 }, { purged: 1 });
    await session(o, 'imported', { importedAt: now });
    await readTwice('the imports', () => sessions.removeImported(asM, workspaceId), { removed: 0, requested: 0 }, { removed: 1, requested: 1 });
  });
});
