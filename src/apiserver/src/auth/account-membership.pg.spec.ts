/**
 * Acting in a team's account (docs/team-design.md §3.1, §8.2), against two production apiservers (`build/main.js`) on
 * one PostgreSQL that `scripts/run-pg-spec.sh` migrates from empty:
 *
 *   bash scripts/run-pg-spec.sh src/apiserver/src/auth/account-membership.pg.spec.ts
 *
 * A member reaches the team's rows by naming it in `X-Orbit-Account`, and what they make there is the team's.
 * Anybody else is answered 404. When a membership ends, in a statement no apiserver made, the member's streams end on
 * both servers and their next request is a 404, also on a server whose listener was down when it ended. A personal
 * access token acts in the account it was issued in whatever the request names, and one issued in a team ends with its
 * person's membership.
 *
 * Which routes this holds for is the census's (tenant-isolation.pg.spec.ts). Not destructive: every row belongs to a user
 * this run creates.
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
import { assertCoordinatorPgUrlIsIsolated, verifyCoordinatorPgIdentity } from '../projects/coordinator-pg-test-safety';
import { type HeldStream, openStream } from '../test-support/sse-client';
import { ACCOUNT_NOT_FOUND } from './jwt-auth.guard';
import { call, startApiserver, type Apiserver } from './pat-test-apiserver';
import { ACCOUNT_STREAMS } from './tenant-isolation-cases';
import { censusFixtures, headersOf, type CensusAccount } from './tenant-isolation-fixtures';

const URL = process.env.COORDINATOR_PG_URL;
const RUN = randomUUID().slice(0, 8);
/** How soon a stream has to have ended: far inside the half minute its own recheck would take. */
const ENDS_WITHIN_MS = 8_000;

test('a team account is reached by its members alone, and a membership that ends takes its streams and tokens with it', {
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
  process.env.PROVIDER_SECRET_KEY = `account-membership-${RUN}`;
  const jwtSecret = `account-membership-${randomUUID()}`;
  const env = { PROVIDER_SECRET_KEY: process.env.PROVIDER_SECRET_KEY, MODEL_CATALOG_URL: 'http://127.0.0.1:9/' };
  servers.push(...(await Promise.all([startApiserver(url, jwtSecret, env), startApiserver(url, jwtSecret, env)])));
  const [one, two] = servers;
  const { api, ok, idOf, account, team, runner, workspace, session } = censusFixtures({
    run: RUN, db, sql, server: one, jwt: new JwtService({ secret: jwtSecret }),
  });

  const [m, k, o] = [await account('m', 'MEMBER'), await account('k', 'MEMBER'), await account('o', 'MEMBER')];
  const teamId = await team('t', [[m, 'MEMBER'], [k, 'OWNER']]);
  const inTeam = (who: CensusAccount, accountId = teamId): CensusAccount => ({ ...who, accountId });
  const sessionOf = async (ownerId: string, title: string) => {
    const runnerId = await runner(ownerId, `${title}-runner`);
    return session(ownerId, await workspace(ownerId, runnerId, `${title}-workspace`), runnerId, title, m.userId);
  };
  const teamSession = await sessionOf(teamId, 'team');
  await db.session.update({ where: { id: teamSession }, data: { visibility: 'TEAM' } });
  const ownSession = await sessionOf(m.userId, 'own');
  const read = async (who: CensusAccount, id = teamSession) => (await api(who, 'GET', `/api/sessions/${id}`)).status;
  const newTask = (title: string) => ({
    title, completionCriterion: 'EXECUTABLE', acceptanceCommand: 'true', acceptanceExpectedExitCode: 0, autoRunWhenReady: false,
  });
  /** End or restore a membership as something other than these apiservers would: one statement, on another connection. */
  const setRemoved = (who: CensusAccount, removed: boolean) =>
    sql.query('UPDATE account_member SET removed_at = CASE WHEN $3 THEN now() END WHERE account_id = $1 AND user_id = $2', [teamId, who.userId, removed]);
  const within = <T>(ms: number, what: string, done: Promise<T>) =>
    Promise.race([done, sleep(ms, undefined, { ref: false }).then(() => assert.fail(`${what} within ${ms} ms`))]);
  /** One stream of each route in ACCOUNT_STREAMS, opened on `server` with these headers or this query. */
  const open = async (server: Apiserver, headers: Record<string, string>, id: string, query = '') => {
    const held = await Promise.all(ACCOUNT_STREAMS.map((route) =>
      openStream(`http://127.0.0.1:${server.port}/api${route.replace('GET ', '').replace(':id', id)}${query}`, headers)));
    streams.push(...held);
    return held;
  };

  await t.test("a member reaches the team's rows by naming it, in either spelling, and only then", async () => {
    assert.equal(await read(inTeam(m)), 200);
    assert.equal(await read(inTeam(m, uuidToBase62(teamId))), 200);
    assert.ok([403, 404].includes(await read(m)), 'naming none, they act in their own account');
    assert.ok([403, 404].includes(await read(inTeam(m), ownSession)), "in the team, their own account's rows are another's");
    assert.equal(await read(m, ownSession), 200);
    assert.equal(await read(inTeam(m, m.userId), ownSession), 200, 'naming their own account is naming none');
  });

  await t.test("what a member makes in the team is the team's", async () => {
    const id = idOf(await api(inTeam(m), 'POST', '/api/tasks', newTask('made in the team')), 'a task');
    assert.equal((await db.task.findUniqueOrThrow({ where: { id } })).ownerId, teamId);
    assert.equal((await api(inTeam(k), 'GET', `/api/tasks/${id}`)).status, 404, "private to who made it, whatever the reader's role");
    await db.task.update({ where: { id }, data: { visibility: 'TEAM' } });
    assert.equal((await api(inTeam(k), 'GET', `/api/tasks/${id}`)).status, 200);
    assert.equal((await api(m, 'GET', `/api/tasks/${id}`)).status, 404);
  });

  await t.test('anybody else is answered the same 404 as for an account that does not exist', async () => {
    for (const [who, named] of [[o, teamId], [o, m.userId], [o, randomUUID()], [m, k.userId], [m, 'not an account'], [m, '']] as const) {
      const reply = await call(one, 'GET', '/api/sessions', undefined, undefined, { ...headersOf(who), 'x-orbit-account': named });
      assert.deepEqual([reply.status, reply.json], [404, { code: ACCOUNT_NOT_FOUND, message: 'account not found' }], `naming ${named}`);
    }
    for (const stream of await open(one, headersOf(inTeam(o)), teamSession)) assert.equal(stream.status, 404);
  });

  const patHeaders = (token: string, accountId?: string) => ({ authorization: `Bearer ${token}`, ...(accountId && { 'x-orbit-account': accountId }) });
  const issue = async (who: CensusAccount, name: string) =>
    ok(await api(who, 'POST', '/api/access-tokens', { name, scopes: ['tasks:write', 'sessions:read', 'events:read'] }), 'a token').json.token as string;
  const readWith = async (token: string, id: string, accountId?: string) =>
    (await call(one, 'GET', `/api/sessions/${id}`, undefined, undefined, patHeaders(token, accountId))).status;
  const ownToken = await issue(m, 'own');
  const teamToken = await issue(inTeam(m), 'team');

  await t.test('an access token acts in the account it was issued in, whatever the request names', async () => {
    assert.equal(await readWith(ownToken, ownSession, teamId), 200, 'the header does not switch it');
    assert.ok([403, 404].includes(await readWith(ownToken, teamSession, teamId)));
    const made = idOf(await call(one, 'POST', '/api/tasks', undefined, newTask('made by a token'), patHeaders(ownToken, teamId)), 'a task');
    assert.equal((await db.task.findUniqueOrThrow({ where: { id: made } })).ownerId, m.userId);

    assert.equal(await readWith(teamToken, teamSession), 200);
    assert.ok([403, 404].includes(await readWith(teamToken, ownSession, m.userId)));
    const inside = idOf(await call(one, 'POST', '/api/tasks', undefined, newTask("made by the team's token"), patHeaders(teamToken)), 'a task');
    assert.equal((await db.task.findUniqueOrThrow({ where: { id: inside } })).ownerId, teamId);
    // Recorded once the answer has gone out (pat-request-audit.ts), as the person's.
    const recorded = async () => db.activity.findFirst({ where: { type: 'pat.request', credentialKind: 'PAT' }, orderBy: { id: 'desc' } });
    const { id: teamTokenId } = await db.personalAccessToken.findFirstOrThrow({ where: { ownerId: teamId, name: 'team' } });
    const by = Date.now() + ENDS_WITHIN_MS;
    while ((await recorded())?.credentialId !== teamTokenId) {
      assert.ok(Date.now() < by, "the team token's write is recorded");
      await sleep(20);
    }
    assert.equal((await recorded())!.actorId, m.userId);
    const self = await call(one, 'GET', '/api/pat/self', undefined, undefined, patHeaders(teamToken));
    assert.deepEqual([self.json.userId, self.json.email].map(String), [uuidToBase62(m.userId), m.email]);
  });

  let deviceToken = '';
  await t.test('a device login is for the account it was approved in', async () => {
    const start = ok(await call(one, 'POST', '/api/access-tokens/device/start', undefined, { name: 'cli', scopes: ['sessions:read'] }), 'a device login').json;
    assert.equal((await api(inTeam(o), 'POST', `/api/access-tokens/device/${start.userCode}/approve`)).status, 404);
    ok(await api(inTeam(m), 'POST', `/api/access-tokens/device/${start.userCode}/approve`), 'the approval');
    deviceToken = ok(await call(one, 'POST', '/api/access-tokens/device/poll', undefined, { deviceCode: start.deviceCode }), 'the poll').json.token;
    assert.equal(await readWith(deviceToken, teamSession), 200);
    assert.ok([403, 404].includes(await readWith(deviceToken, ownSession, m.userId)));
  });

  await t.test('a removed member is refused on the next request, on every server, and their streams of the team end', async () => {
    const viaUrl = `?access_token=${m.bearer}&account=${uuidToBase62(teamId)}`;
    const theirs = [
      ...(await open(one, headersOf(inTeam(m)), teamSession)),
      ...(await open(two, {}, teamSession, viaUrl)),
      ...(await open(two, patHeaders(teamToken), teamSession)),
    ];
    const others = [...(await open(one, headersOf(inTeam(k)), teamSession)), ...(await open(two, headersOf(m), ownSession))];
    for (const stream of [...theirs, ...others]) assert.equal(stream.status, 200, stream.body());
    // Both servers hold M's memberships from these requests, so what follows is not a first read.
    assert.equal(await read(inTeam(m)), 200);

    let ended = 0;
    for (const stream of others) void stream.ended.then(() => { ended += 1; });
    await setRemoved(m, true);
    await within(ENDS_WITHIN_MS, "a removed member's streams end", Promise.all(theirs.map((stream) => stream.ended)));
    for (const server of servers) {
      const reply = await call(server, 'GET', `/api/sessions/${teamSession}`, undefined, undefined, headersOf(inTeam(m)));
      assert.deepEqual([reply.status, reply.json?.code], [404, ACCOUNT_NOT_FOUND]);
      for (const token of [teamToken, deviceToken]) {
        assert.equal((await call(server, 'GET', `/api/sessions/${teamSession}`, undefined, undefined, patHeaders(token))).status, 401);
      }
    }
    for (const stream of await open(two, {}, teamSession, viaUrl)) assert.equal(stream.status, 404, 'a stream opened again');

    assert.equal(await read(m, ownSession), 200, 'their own account is untouched');
    assert.equal(await readWith(ownToken, ownSession), 200);
    assert.equal(await read(inTeam(k)), 200, 'and so is the other member');
    assert.equal(ended, 0, 'no other stream ended');
  });

  await t.test('a membership that ends while a server does not hear of it is refused there all the same', async () => {
    await setRemoved(m, false);
    const back = Date.now() + ENDS_WITHIN_MS;
    while ((await read(inTeam(m))) !== 200) assert.ok(Date.now() < back, 'a member added again reaches the team');
    const theirs = await open(one, headersOf(inTeam(m)), teamSession);
    for (const stream of theirs) assert.equal(stream.status, 200);

    // Every apiserver's LISTEN connection, cut: they connect again about two seconds later.
    const lost = () => servers.every((server) => server.output().includes('listener connection error'));
    await sql.query(`SELECT pg_terminate_backend(pid) FROM pg_stat_activity WHERE datname = current_database() AND query LIKE 'LISTEN %'`);
    const by = Date.now() + ENDS_WITHIN_MS;
    while (!lost()) {
      assert.ok(Date.now() < by, 'the listeners are lost');
      await sleep(5);
    }
    await setRemoved(m, true);
    assert.equal(await read(inTeam(m)), 404, 'on the very next request');
    await within(ENDS_WITHIN_MS, 'their streams end once the listener is back', Promise.all(theirs.map((stream) => stream.ended)));
  });
});
