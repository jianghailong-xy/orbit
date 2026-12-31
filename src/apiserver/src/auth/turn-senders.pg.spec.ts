/**
 * A member's message names them (docs/team-design.md §5.1), because the agent answers it with what they may see and
 * asks them what it has to ask: at every door it comes in by, whatever state the session is in, and when Orbit writes
 * it again. Here O asked for the session and M writes in it, so a door that forgot who sent it has O answered instead.
 *
 *   bash scripts/run-pg-spec.sh src/apiserver/src/auth/turn-senders.pg.spec.ts
 *
 * Not destructive: every row belongs to an account this run creates.
 */
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { test } from 'node:test';

import { OVER_CAPACITY_V1, RunEventType, SESSION_CURRENT_WORK_ROUTING_V1 } from '@orbit/shared';

import type { AuthUser } from '../common/current-user.decorator';
import { ProjectsService } from '../projects/projects.service';
import { QueueService } from '../queue/queue.service';
import { AutoRetryService } from '../sessions/auto-retry.service';
import { joinStartingTurn } from '../sessions/join-starting-turn';
import { openingTurnKey } from '../sessions/orbit-authored-turn';
import { SessionsController } from '../sessions/sessions.controller';
import { SessionsService } from '../sessions/sessions.service';
import { TasksService } from '../tasks/tasks.service';
import { privateWorkTeam, refusalOf } from '../test-support/private-work-team';
import { signedIn, signedInReport } from '../test-support/runner-logins';

const URL = process.env.COORDINATOR_PG_URL;
const WORDS = 'can you look at the export?';
/** What every session of the shared set-up opens with. */
const OPENING = 'x';

test('a message a member sends a session names them', { skip: !URL, timeout: 120_000 }, async (t) => {
  const { db, prisma, o, m, ownerId, runnerId, workspaceId, session, task, project } = await privateWorkTeam(t, URL);
  const quiet = new Proxy({}, { get: (_target, key) => (key === 'then' ? undefined : () => undefined) }) as never;
  const queue = new QueueService(prisma, quiet);
  const sessions = new SessionsService(prisma, queue, quiet);
  const doors = new SessionsController(sessions, prisma, quiet, quiet, quiet, new AutoRetryService(prisma, sessions, quiet));
  const [asO, asM] = [o, m].map((actorId) => ({ ownerId, actorId }) as AuthUser);
  const slots = (maxConcurrent: number) => db.runner.update({ where: { id: runnerId }, data: {
    maxConcurrent, capabilities: [SESSION_CURRENT_WORK_ROUTING_V1, OVER_CAPACITY_V1],
  } });

  /** The session's messages in order: what each says, and who sent it. */
  const sent = async (sessionId: string) => (await db.conversationTurn.findMany({
    where: { sessionId, kind: { in: ['message', 'shell', 'steer'] } }, orderBy: { seq: 'asc' }, select: { content: true, sentById: true },
  })).map(({ content, sentById }) => [content, sentById && (sentById === o ? 'O' : 'M')]);

  const ran = { provider: 'claude', engine: 'claude', numTurns: 1, startedAt: new Date() };
  /** O's session, on the turn it was opened with. */
  const running = async (data: object = {}): Promise<string> => {
    const id = await session(o, 'running', { visibility: 'TEAM', ...ran, runtimeSessionId: randomUUID(), turnState: 'IN_FLIGHT', ...data });
    await db.conversationTurn.create({ data: {
      sessionId: id, seq: 1, clientTurnId: openingTurnKey(id), content: OPENING, sentById: o,
      status: 'IN_FLIGHT', deliveredAt: new Date(), leaseDeadlineAt: new Date(Date.now() + 3_600_000),
    } });
    return id;
  };
  const words = () => ({ clientTurnId: randomUUID(), content: WORDS });

  await t.test('when they open it: at its claim, over a full runner, with a command', async () => {
    const open = async (dto: object = {}) =>
      (await doors.create(asM, { workspaceId, prompt: WORDS, ...dto } as never, { headers: {} }, 'web/1.0.0')).id;
    await slots(9);
    // On a login of their own there, without which it would wait (providers/runner-logins.ts).
    await db.runner.update({ where: { id: runnerId }, data: { engines: [signedInReport('claude', [m])] as object[] } });
    await signedIn(db, runnerId, ownerId, 'claude', [m]);
    const claimed = await open();
    assert.equal((await queue.claimSessionForRunner({ id: runnerId }))?.sessionId, claimed);
    await slots(1);
    for (const id of [claimed, await open(), await open({ shell: true })]) assert.deepEqual(await sent(id), [[WORDS, 'M']]);
  });

  await t.test('in the session of another, while it runs', async () => {
    const said: Array<[string, (id: string) => Promise<unknown>]> = [
      ['for its next turn', (id) => doors.turn(asM, id, words())],
      ['going on with it', (id) => doors.resume(asM, id, words())],
      ['instead of the turn it is on', (id) => doors.interrupt(asM, id, words())],
    ];
    for (const [how, say] of said) {
      const id = await running();
      await say(id);
      assert.deepEqual(await sent(id), [[OPENING, 'O'], [WORDS, 'M']], how);
    }
  });

  await t.test("and it waits behind another member's turn, at every door that writes into a running one", async () => {
    await slots(9);
    const placed = async (id: string) => (await db.conversationTurn.findMany({
      where: { sessionId: id, seq: { gt: 1 } }, orderBy: { seq: 'asc' }, select: { kind: true, status: true, sentById: true },
    })).map(({ kind, status, sentById }) => [kind, status, sentById === o ? 'O' : 'M']);
    const last = async (id: string) => (await db.conversationTurn.findFirstOrThrow({ where: { sessionId: id }, orderBy: { seq: 'desc' } })).id;
    const unavailable = { code: 'CURRENT_WORK_UNAVAILABLE', reason: 'ANOTHER_MEMBERS_TURN' };
    const refusedInto = async (into: Promise<unknown>) => {
      const { code, reason } = await refusalOf(into) as typeof unavailable;
      assert.deepEqual({ code, reason }, unavailable);
    };
    // O's own message goes into the turn O sent; M's, sent the same way, is a turn of its own.
    for (const [asSender, name, kind] of [[asO, 'O', 'steer'], [asM, 'M', 'message']] as const) {
      const id = await running();
      await doors.turn(asSender, id, words());
      assert.deepEqual(await placed(id), [[kind, 'PENDING', name]], 'sent with no word of where');
    }
    const id = await running();
    await refusedInto(doors.routedTurn(asM, id, { ...words(), intent: 'CURRENT_WORK' }));
    assert.deepEqual(await placed(id), [], 'sent into the turn it is on: refused, and not written');
    await doors.turn(asM, id, words());
    const queued = await last(id);
    for (const presser of [asM, asO]) await refusedInto(doors.steerTurn(presser, id, queued));
    assert.deepEqual(await placed(id), [['message', 'PENDING', 'M']], "the tray's Steer, whoever presses it");
    // One held for its translation is placed when it is released.
    const held = await running();
    await doors.turn(asM, held, words());
    await db.conversationTurn.update({ where: { id: await last(held) }, data: { status: 'HELD', translationState: 'FAILED', translationLang: 'en', displayPrompt: WORDS } });
    await doors.sendTurnAsWritten(asM, held, await last(held));
    assert.deepEqual(await placed(held), [['message', 'PENDING', 'M']]);
    // Those sent while a turn starts join it up to the first that is another member's.
    const starting = await session(o, 'starting', { visibility: 'TEAM', ...ran, runtimeSessionId: randomUUID() });
    for (const asSender of [asO, asO, asM, asO]) await doors.turn(asSender, starting, words());
    const opening = await db.conversationTurn.findFirstOrThrow({ where: { sessionId: starting }, orderBy: { seq: 'asc' } });
    await db.conversationTurn.update({ where: { id: opening.id }, data: { status: 'IN_FLIGHT' } });
    assert.equal(await joinStartingTurn(db, starting, opening), 1);
    assert.deepEqual((await placed(starting)).map(([kind, , name]) => [kind, name]), [['steer', 'O'], ['message', 'M'], ['message', 'O']]);
  });

  await t.test('before it has started, and once it has ended', async () => {
    const waiting = await session(o, 'waiting', { visibility: 'TEAM', turnState: 'QUEUED' });
    await doors.turn(asM, waiting, words());
    assert.deepEqual(await sent(waiting), [[OPENING, 'O'], [WORDS, 'M']]);
    const ended = await session(o, 'ended', { visibility: 'TEAM', ...ran, runtimeSessionId: randomUUID(), finishedAt: new Date() });
    await doors.resume(asM, ended, words());
    assert.deepEqual(await sent(ended), [[WORDS, 'M']]);
  });

  await t.test('sent again after a failure, whoever presses Retry', async () => {
    const failed = await session(o, 'failed', { visibility: 'TEAM', ...ran, runtimeSessionId: randomUUID(), retryAt: new Date(Date.now() + 3_600_000) });
    const { id: turnId } = await db.conversationTurn.create({ data: {
      sessionId: failed, seq: 1, clientTurnId: randomUUID(), content: WORDS, sentById: m, status: 'ANSWERED', answeredAt: new Date(),
    } });
    await db.runEvent.create({ data: { sessionId: failed, turnId, seq: 1, type: RunEventType.USER, payload: { text: WORDS } } });
    await doors.resendRetryMessage(asO, failed, {});
    assert.deepEqual(await sent(failed), [[WORDS, 'M'], [WORDS, 'M']]);
    // One that failed before a turn was laid down for its opening.
    const never = await session(m, 'never started', { ...ran, numTurns: 0, lastTurnOutcome: 'FAILED', error: 'x', finishedAt: new Date() });
    await doors.resendRetryMessage(asO, never, {});
    assert.deepEqual(await sent(never), [[OPENING, 'M']]);
  });

  await t.test("a comment on a task that calls its run, and the first message to a project's next coordinator", async () => {
    const taskId = await task(o, 'shared', { visibility: 'TEAM', assigneeId: workspaceId });
    const run = await running({ taskId, startsTaskWork: true });
    await db.taskComment.create({ data: { taskId, authorType: 'USER', authorId: m, body: WORDS, mentions: [workspaceId], mentionDeliveryVersion: 1 } });
    const tasks = new TasksService(prisma, sessions, quiet);
    await tasks.deliverMentions();
    const [[, opener], [comment, author]] = await sent(run);
    assert.deepEqual([opener, comment?.includes(WORDS), author], ['O', true, 'M']);
    // And one the run's own runner writes, naming no agent: the person's the run is working for.
    const { authorType, authorId } = await tasks.addComment(ownerId, taskId, { body: 'done' }, undefined, run);
    assert.deepEqual([authorType, authorId], ['USER', o]);

    const projectId = await project(o, 'shared', { visibility: 'TEAM', coordinatorWorkspaceId: workspaceId });
    const { sessionId } = await new ProjectsService(prisma, undefined, sessions)
      .coordinator(ownerId, projectId, undefined, 'replace', undefined, undefined, WORDS, { actorId: m });
    assert.deepEqual((await sent(sessionId)).map(([content, sender]) => [content === WORDS, sender]), [[false, null], [true, 'M']]);
  });
});
