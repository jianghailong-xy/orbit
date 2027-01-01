/**
 * Another member's private work in a team's search, counts and realtime streams (docs/team-design.md §7.1), against two
 * production apiservers (`build/main.js`) on one PostgreSQL that `scripts/run-pg-spec.sh` migrates from empty:
 *
 *   bash scripts/run-pg-spec.sh src/apiserver/src/auth/private-work.pg.spec.ts
 *
 * O, a MEMBER, makes a session, tasks, a project and a schedule whose titles have a word no other work has. M, an OWNER,
 * N, a MEMBER, and V, a VIEWER, search for it, count the team's work and hold its streams open: before there is any,
 * while it is private, and once O shares it. Each absence is held against what O is told at the same moment.
 *
 * That every other route says nothing of it is the census's (tenant-isolation.pg.spec.ts and its runner half). Not
 * destructive: every row belongs to a user this run creates.
 */
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { test } from 'node:test';
import { setTimeout as sleep } from 'node:timers/promises';

import { JwtService } from '@nestjs/jwt';
import { uuidToBase62 } from '@orbit/shared';
import type { PrismaClient } from '@prisma/client';
import { Client } from 'pg';

import { prismaClientFor } from '../prisma/prisma-client';
import type { PrismaService } from '../prisma/prisma.service';
import { assertCoordinatorPgUrlIsIsolated, verifyCoordinatorPgIdentity } from '../projects/coordinator-pg-test-safety';
import { SchedulesService } from '../schedules/schedules.service';
import '../test-support/daemon-routes-over-http';
import { type HeldStream, openStream } from '../test-support/sse-client';
import { call, startApiserver, type Apiserver } from './pat-test-apiserver';
import { ACCOUNT_STREAMS } from './tenant-isolation-cases';
import { answerOf, censusFixtures, headersOf, runnerTokenOf, type CensusAccount } from './tenant-isolation-fixtures';

const URL = process.env.COORDINATOR_PG_URL;
const RUN = randomUUID().slice(0, 8);
/** In the titles of the private work, and in what is said there. */
const TITLED = 'quagga';
const SAID = 'okapi';
/** How soon a stream has to have ended: far inside the half minute its own recheck would take. */
const ENDS_WITHIN_MS = 8_000;

test("search, counts and the realtime streams say nothing of another member's private work", {
  skip: !URL, concurrency: 1, timeout: 300_000,
}, async (t) => {
  const url = URL!;
  assertCoordinatorPgUrlIsIsolated(url);
  const sql = new Client({ connectionString: url, connectionTimeoutMillis: 5_000 });
  await sql.connect();
  const db: PrismaClient = prismaClientFor(url);
  const servers: Apiserver[] = [];
  const streams: HeldStream[] = [];
  t.after(async () => {
    for (const stream of streams) stream.close();
    await Promise.all(servers.map((server) => server.stop()));
    await db.$disconnect().catch(() => undefined);
    await sql.end().catch(() => undefined);
  });
  await verifyCoordinatorPgIdentity(sql);
  process.env.PROVIDER_SECRET_KEY = `private-work-${RUN}`;
  const jwtSecret = `private-work-${randomUUID()}`;
  const env = { PROVIDER_SECRET_KEY: process.env.PROVIDER_SECRET_KEY, MODEL_CATALOG_URL: 'http://127.0.0.1:9/' };
  servers.push(...(await Promise.all([startApiserver(url, jwtSecret, env), startApiserver(url, jwtSecret, env)])));
  const [one] = servers;
  const { api, ok, idOf, account, team, runner, workspace, session } = censusFixtures({
    run: RUN, db, sql, server: one, jwt: new JwtService({ secret: jwtSecret }),
  });

  const [userO, userM, userN, userV] = [await account('o', 'MEMBER'), await account('m', 'MEMBER'), await account('n', 'MEMBER'), await account('v', 'MEMBER')];
  const teamId = await team('t', [[userO, 'MEMBER'], [userM, 'OWNER'], [userN, 'MEMBER'], [userV, 'VIEWER']]);
  const [o, m, n, v] = [userO, userM, userN, userV].map((who): CensusAccount => ({ ...who, accountId: teamId }));
  const others = [['M, an OWNER', m], ['N, a MEMBER', n], ['V, a VIEWER', v]] as const;
  const runnerId = await runner(teamId, 'runner');
  const workspaceId = await workspace(teamId, runnerId, 'workspace');

  const by = async (who: CensusAccount, method: string, path: string, body?: unknown) => ok(await api(who, method, `/api${path}`, body), `${method} ${path}`).json;
  const newTask = (title: string, extra: object = {}) =>
    ({ title, completionCriterion: 'EXECUTABLE', acceptanceCommand: 'true', acceptanceExpectedExitCode: 0, autoRunWhenReady: false, ...extra });
  /** What O makes, each piece titled with the word, and a request for O to answer in the session. */
  const make = async (word: string) => {
    const sessionId = await session(teamId, workspaceId, runnerId, `${word} session`, userO.userId);
    await db.runEvent.create({ data: { sessionId, seq: 1, type: 'assistant', payload: { text: `the ${SAID} of ${word}` } } });
    await db.ownerRequest.create({ data: { ownerId: teamId, askedBySessionId: sessionId, kind: 'MANUAL_STEP', title: `${word} request`, why: 'the spec' } });
    const taskId = idOf(await api(o, 'POST', '/api/tasks', newTask(`${word} task`)), 'a task');
    const projectId = idOf(await api(o, 'POST', '/api/projects', { title: `${word} project`, acceptanceCriteriaItems: [{ text: 'it holds', verificationMethod: 'read it' }] }), 'a project');
    const projectTaskId = idOf(await api(o, 'POST', '/api/tasks', newTask(`${word} task of the project`, { projectId })), 'a task of the project');
    const scheduled = await new SchedulesService(db as unknown as PrismaService).create({ kind: 'OWNER', ownerId: teamId, actorId: userO.userId }, {
      workspaceId, intent: `${word} intent`, title: `${word} schedule`, prompt: `${word} prompt`, rule: { kind: 'DAILY', time: '10:00' }, timezone: 'UTC', accessLevel: 'CHECK_ONLY',
    });
    assert.ok(scheduled.outcome === 'CREATED', 'a schedule');
    return { session: sessionId, task: taskId, project: projectId, projectTask: projectTaskId, schedule: scheduled.schedule.id };
  };
  type Made = Awaited<ReturnType<typeof make>>;
  const TABLE = { session: 'session', task: 'task', project: 'project', schedule: 'schedule' } as const;
  /** Shares O's work, or takes it back, as one statement on another connection would: the project's task follows it. */
  const setVisibility = async (made: Partial<Made>, visibility: 'TEAM' | 'PRIVATE') => {
    for (const kind of Object.keys(TABLE) as Array<keyof typeof TABLE>) {
      if (made[kind]) await sql.query(`UPDATE "${TABLE[kind]}" SET visibility = $1 WHERE id = $2`, [visibility, made[kind]]);
    }
  };

  // ── what everybody reads ──
  /** Which count or list the work, and to somebody who sees it say that there is more. */
  const TELLING = ['/accounts', '/sessions/counts', '/tasks/counts', '/projects/sidebar', '/schedules', '/owner-requests'];
  const COUNTS = [...TELLING, '/workspaces', '/runners', '/task-lists'];
  const counted = async (who: CensusAccount) => Object.fromEntries(await Promise.all(COUNTS.map(async (path) => [path, answerOf(await api(who, 'GET', `/api${path}`))])));
  /** What each search finds: titles, and how many it says there are. */
  const found = async (who: CensusAccount, word: string, scope = 'mine') => {
    const [sessions, tasks, page] = await Promise.all([`/sessions/search?q=${word}`, `/tasks?q=${word}&scope=${scope}`, `/tasks/page?q=${word}&scope=${scope}`].map((path) => by(who, 'GET', path)));
    return {
      sessions: [sessions.total, ...sessions.hits.map((hit: { title: string }) => hit.title)],
      tasks: tasks.map((task: { title: string }) => task.title).sort(),
      page: page.items.map((task: { title: string }) => task.title).sort(),
    };
  };
  const nothing = { sessions: [0], tasks: [], page: [] };
  const titled = { tasks: [`${TITLED} task`, `${TITLED} task of the project`], page: [`${TITLED} task`, `${TITLED} task of the project`] };

  // ── the streams of the account, held open from before the work is there ──
  const [ofAWork, ofTheAccount] = [ACCOUNT_STREAMS.filter((route) => route.includes('/:')), ACCOUNT_STREAMS.filter((route) => !route.includes('/:'))];
  const HINTS = '?hints=list_changed,list_scopes,owner_requests,schedule_cards';
  /** Each of these streams on both servers. */
  const open = async (routes: readonly string[], who: CensusAccount, sessionId = '', query = '') => {
    const held = await Promise.all(servers.flatMap((server) => routes.map((route) =>
      openStream(`http://127.0.0.1:${server.port}/api${route.replace('GET ', '').replace(':id', sessionId)}${query}`, headersOf(who)))));
    streams.push(...held);
    return held;
  };
  const within = <T>(ms: number, what: string, done: Promise<T>) =>
    Promise.race([done, sleep(ms, undefined, { ref: false }).then(() => assert.fail(`${what} within ${ms} ms`))]);
  const [forO, forOthers] = [await open(ofTheAccount, o, '', HINTS), (await Promise.all(others.map(([, who]) => open(ofTheAccount, who, '', HINTS)))).flat()];
  for (const stream of [...forO, ...forOthers]) assert.equal(stream.status, 200, stream.body());
  const spellings = (id: string) => [id, uuidToBase62(id)];
  const names = (frame: unknown, id: string) => spellings(id).some((spelling) => JSON.stringify(frame).includes(spelling));
  /**
   * What `write` sends down these streams, read once each has the event after it: a rename of `beacon`, a session
   * everybody sees. What a session's event says is read before it is sent, so one may be overtaken by a later one: the
   * streams that are to hear of `hears`, the first of `on`, are read once they have.
   */
  const beacon = await session(teamId, workspaceId, runnerId, 'shared session', userO.userId);
  await setVisibility({ session: beacon }, 'TEAM');
  let lit = 0;
  const sentDuring = async (on: readonly HeldStream[], write: () => Promise<unknown>, hears: { first: number; ids: () => string[] } = { first: 0, ids: () => [] }) => {
    const from = on.map((stream) => stream.frames.length);
    await write();
    lit += 1;
    const since = on.map((stream) => stream.frames.length);
    await by(o, 'PATCH', `/sessions/${beacon}`, { title: `shared session ${lit}` });
    await Promise.all(on.map((stream, at) => stream.until((frame) => stream.frames.indexOf(frame) >= since[at] && names(frame, beacon), 'event after it')));
    await Promise.all(on.slice(0, hears.first).flatMap((stream, at) => hears.ids().map((id) =>
      stream.until((frame) => stream.frames.indexOf(frame) >= from[at] && names(frame, id), `event that names ${id}`))));
    return on.map((stream, at) => stream.frames.slice(from[at]));
  };
  /** O changing every piece: a new title each, and a message in the session. */
  const change = async (made: Made) => {
    await by(o, 'PATCH', `/sessions/${made.session}`, { title: `${TITLED} session` });
    await by(o, 'PATCH', `/tasks/${made.task}`, { title: `${TITLED} task`, description: 'changed' });
    await by(o, 'PATCH', `/tasks/${made.projectTask}`, { title: `${TITLED} task of the project`, description: 'changed' });
    await by(o, 'PATCH', `/projects/${made.project}`, { title: `${TITLED} project`, goal: 'changed' });
    await by(o, 'POST', `/sessions/${made.session}/turns`, { clientTurnId: randomUUID(), content: `${SAID}, again` });
  };
  /** What an event could say of it: an id of the work, or a word of it. */
  const saysOf = (made: Made) => (frame: unknown) =>
    Object.values(made).some((id) => names(frame, id)) || [TITLED, SAID].some((word) => JSON.stringify(frame).includes(word));

  const before = await Promise.all(others.map(([, who]) => counted(who)));
  const oBefore = await counted(o);
  let made!: Made;
  await t.test('while the work is private, no stream of the account tells anybody else of it as it is made and changed', async () => {
    const sent = await sentDuring([...forO, ...forOthers], async () => {
      made = await make(TITLED);
      await change(made);
    }, { first: forO.length, ids: () => [made.session, made.task, made.project, made.projectTask] });
    forO.forEach((_, at) => {
      for (const kind of ['session', 'task', 'project', 'projectTask'] as const) {
        assert.ok(sent[at].some((frame) => names(frame, made[kind])), `O's own stream tells of the ${kind}: ${JSON.stringify(sent[at]).slice(0, 2_000)}`);
      }
    });
    assert.deepEqual(sent.slice(forO.length).flat().filter(saysOf(made)), []);
  });

  await t.test('nobody else finds it by a word of a title or of what was said, and their searches count nothing', async () => {
    for (const [name, who] of others) {
      assert.deepEqual(await found(who, TITLED), nothing, name);
      assert.deepEqual((await found(who, SAID)).sessions, [0], name);
    }
    assert.deepEqual(await found(o, TITLED), { sessions: [1, `${TITLED} session`], ...titled });
    assert.deepEqual((await found(o, SAID)).sessions, [1, `${TITLED} session`]);
  });

  await t.test('nor does an agent of theirs, in a session of theirs on the machine that runs it', async () => {
    const mine = await session(teamId, workspaceId, runnerId, "M's session", userM.userId);
    const token = runnerTokenOf(runnerId, RUN);
    const asked = async (sessionId: string) => {
      const { orchestrationToken } = ok(await call(one, 'POST', `/api/runner/sessions/${sessionId}/orchestration-credential`, token), 'a credential').json;
      const headers = { 'x-orbit-session-id': sessionId, 'x-orbit-session-token': orchestrationToken };
      const [sessions, tasks] = await Promise.all(['/sessions/search', '/tasks'].map(async (path) =>
        ok(await call(one, 'GET', `/api/runner${path}?q=${TITLED}`, token, undefined, headers), path).json));
      return { sessions: sessions.total, tasks: tasks.map((task: { title: string }) => task.title).sort() };
    };
    assert.deepEqual(await asked(mine), { sessions: 0, tasks: [] });
    assert.deepEqual(await asked(made.session), { sessions: 1, tasks: titled.tasks }, "O's agent finds it");
    assert.deepEqual(ok(await call(one, 'GET', `/api/runner/tasks?q=${TITLED}`, token), 'the tasks').json, [], 'a call that names no session is told what the team shares');
    await db.session.delete({ where: { id: mine } });
  });

  await t.test('no count of the team says there is any of it', async () => {
    const after = await Promise.all(others.map(([, who]) => counted(who)));
    others.forEach(([name], at) => assert.deepEqual(after[at], before[at], name));
    const now = await counted(o);
    for (const path of TELLING) assert.notEqual(now[path], oBefore[path], `O is told of it by ${path}`);
  });

  await t.test('once O shares it, everybody finds it in Team, Mine counts stay the same, and streams hear of it', async () => {
    await setVisibility(made, 'TEAM');
    const heard = await sentDuring(forOthers, () => change(made), { first: forOthers.length, ids: () => [made.session, made.task, made.project] });
    others.forEach(([name], at) => {
      for (const frames of heard.slice(at * forO.length, (at + 1) * forO.length)) {
        for (const kind of ['session', 'task', 'project'] as const) assert.ok(frames.some((frame) => names(frame, made[kind])), `${name} hears of the ${kind}`);
      }
    });
    for (const [name, who] of others) assert.deepEqual(await found(who, TITLED, 'team'), { sessions: [1, `${TITLED} session`], ...titled }, name);
    const shared = await counted(m);
    // The requests and responsibilities stay with O, so sharing changes none of M's Mine badge counts.
    for (const path of TELLING) assert.equal(shared[path], before[0][path], path);
  });

  /** What each server says to somebody who opens the streams of a session: let in, or refused. */
  const reopened = async (who: CensusAccount, id: string) =>
    [...new Set((await open(ofAWork, who, id)).map(({ status }) => (status === 200 ? 'let in' : [403, 404].includes(status) ? 'refused' : status)))];
  await t.test('made private again, it takes the streams others had open of it with it, on every server, and leaves the rest without it', async () => {
    const theirs = (await Promise.all(others.map(([, who]) => open(ofAWork, who, made.session)))).flat();
    const own = await open(ofAWork, o, made.session);
    for (const stream of [...theirs, ...own]) assert.equal(stream.status, 200, stream.body());
    let ended = 0;
    for (const stream of [...own, ...forO, ...forOthers]) void stream.ended.then(() => { ended += 1; });

    await setVisibility(made, 'PRIVATE');
    await within(ENDS_WITHIN_MS, 'the streams of a session no longer shared end', Promise.all(theirs.map((stream) => stream.ended)));
    for (const [name, who] of others) assert.deepEqual(await reopened(who, made.session), ['refused'], `${name} opens it again`);
    const heard = await sentDuring(forOthers, () => change(made));
    assert.deepEqual(heard.flat().filter(saysOf(made)), []);
    for (const [name, who] of others) assert.deepEqual(await found(who, TITLED), nothing, name);
    assert.equal(ended, 0, "O's own streams, and everybody's of the account, go on");
  });

  await t.test('handed to M, it is told to M as to O, and to nobody else', async () => {
    await sql.query('UPDATE "session" SET responsible_id = $1 WHERE id = $2', [userM.userId, made.session]);
    assert.deepEqual(await reopened(m, made.session), ['let in']);
    assert.deepEqual(await reopened(n, made.session), ['refused']);
    assert.deepEqual((await found(m, TITLED)).sessions, [1, `${TITLED} session`]);
    assert.deepEqual((await found(n, TITLED)).sessions, [0]);
    const [mine, theirs] = [forOthers.slice(0, forO.length), forOthers.slice(forO.length)];
    const heard = await sentDuring([...mine, ...theirs], () => by(o, 'PATCH', `/sessions/${made.session}`, { title: `${TITLED} session` }),
      { first: mine.length, ids: () => [made.session] });
    for (const frames of heard.slice(0, mine.length)) assert.ok(frames.some((frame) => names(frame, made.session)));
    assert.deepEqual(heard.slice(mine.length).flat().filter(saysOf(made)), []);

    const held = await open(ofAWork, m, made.session);
    await sql.query('UPDATE "session" SET responsible_id = $1 WHERE id = $2', [userO.userId, made.session]);
    await within(ENDS_WITHIN_MS, "M's streams end once it is handed on", Promise.all(held.map((stream) => stream.ended)));
  });

  await t.test('a shared task moved into a private project takes the streams of its session with it', async () => {
    const taskId = idOf(await api(o, 'POST', '/api/tasks', newTask('shared task')), 'a task');
    const about = await session(teamId, workspaceId, runnerId, 'about the shared task', userO.userId);
    await db.session.update({ where: { id: about }, data: { contextTaskId: taskId } });
    await setVisibility({ task: taskId }, 'TEAM');
    const theirs = await open(ofAWork, n, about);
    for (const stream of theirs) assert.equal(stream.status, 200, 'a session about it is shared with it');
    await by(o, 'PATCH', `/tasks/${taskId}`, { projectId: made.project });
    await within(ENDS_WITHIN_MS, 'they end', Promise.all(theirs.map((stream) => stream.ended)));
    assert.equal((await api(n, 'GET', `/api/tasks/${taskId}`)).status, 404);
  });

  await t.test('a server that did not hear that work was made private ends its streams once its listener is back', async () => {
    const theirs = await open(ofAWork, m, beacon);
    for (const stream of theirs) assert.equal(stream.status, 200);
    const lost = () => servers.every((server) => server.output().includes('listener connection error'));
    await sql.query(`SELECT pg_terminate_backend(pid) FROM pg_stat_activity WHERE datname = current_database() AND query LIKE 'LISTEN %'`);
    const deadline = Date.now() + ENDS_WITHIN_MS;
    while (!lost()) {
      assert.ok(Date.now() < deadline, 'the listeners are lost');
      await sleep(5);
    }
    await setVisibility({ session: beacon }, 'PRIVATE');
    assert.equal((await api(m, 'GET', `/api/sessions/${beacon}`)).status, 404, 'on the very next request');
    await within(ENDS_WITHIN_MS, 'their streams end', Promise.all(theirs.map((stream) => stream.ended)));
  });
});
