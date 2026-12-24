/**
 * The card that adds a member's own runner to a team (docs/team-design.md §6.1): who may press it, what it says, what is
 * recorded, and what follows from it besides dispatch, which added-runner.pg.spec.ts holds. End to end: the production
 * apiserver (`build/main.js`) on a PostgreSQL that `scripts/run-pg-spec.sh` migrates from empty:
 *
 *   bash scripts/run-pg-spec.sh src/apiserver/src/runners/added-runner-card.pg.spec.ts
 *
 * What it is held to:
 *
 *   (1) only the runner's person sees the card and presses it: no other member, whatever their role, and no token;
 *   (2) somebody who only views the team lends it nothing, but may still take back what they lent;
 *   (3) a Cloud Machine cannot be added, and a runner that could still write other members' commit messages on its person's
 *       own login cannot be opened;
 *   (4) each press says what the runner now does, and is recorded once;
 *   (5) the page of a machine other members' agents run on says so, and no other page does;
 *   (6) a machine on a member's own runner is that member's to attach, and an admin's only once it is open;
 *   (7) a merge nobody picked up there ends with the reason;
 *   (8) an agent on it acts in the account of its session, until the runner is taken back;
 *   (9) removing the member and closing the account take it back too.
 *
 * Not destructive: every row belongs to users this run creates.
 */
import assert from 'node:assert/strict';
import { createHash, randomUUID } from 'node:crypto';
import { test } from 'node:test';

import { JwtService } from '@nestjs/jwt';
import type { PrismaClient } from '@prisma/client';
import { Client } from 'pg';

import { call, startApiserver, type Apiserver, type Reply } from '../auth/pat-test-apiserver';
import { TEAM_ROLE_REQUIRED } from '../auth/team-role';
import { censusFixtures, type CensusAccount } from '../auth/tenant-isolation-fixtures';
import { prismaClientFor } from '../prisma/prisma-client';
import { assertCoordinatorPgUrlIsIsolated, verifyCoordinatorPgIdentity } from '../projects/coordinator-pg-test-safety';
import { RUNNER_NOT_ADDED, RUNNER_NOT_OPENED } from './added-runner';
import { NO_MACHINE_LOGIN_V1, RUNNER_IS_CLOUD_MACHINE, RUNNER_TOO_OLD } from './added-runners.service';

const URL = process.env.COORDINATOR_PG_URL;
const RUN = randomUUID().slice(0, 8);

test('the card that adds a member\'s own runner to a team', { skip: !URL, concurrency: 1, timeout: 300_000 }, async (t) => {
  const url = URL!;
  assertCoordinatorPgUrlIsIsolated(url);
  const sql = new Client({ connectionString: url, connectionTimeoutMillis: 5_000 });
  await sql.connect();
  const db: PrismaClient = prismaClientFor(url);
  let server: Apiserver | undefined;
  t.after(async () => {
    await server?.stop();
    await db.$disconnect().catch(() => undefined);
    await sql.end().catch(() => undefined);
  });
  await verifyCoordinatorPgIdentity(sql);
  const secret = `added-runner-card-${randomUUID()}`;
  process.env.PROVIDER_SECRET_KEY = secret;
  server = await startApiserver(url, secret, {
    PROVIDER_SECRET_KEY: secret, MODEL_CATALOG_URL: 'http://127.0.0.1:9/', ORBIT_MULTI_MACHINE_READS: 'true', ORBIT_MULTI_MACHINE_ATTACH: 'true',
  });
  const { api, ok, idOf, account, team } = censusFixtures({ run: RUN, db, sql, server, jwt: new JwtService({ secret }) });

  // An administrator of the server, so that Alice may close their account.
  await account('root', 'ADMIN');
  const olga = await account('olga', 'MEMBER');
  const adam = await account('adam', 'MEMBER');
  const alice = await account('alice', 'MEMBER');
  const blair = await account('blair', 'MEMBER');
  const zoe = await account('zoe', 'MEMBER');
  const harbor = await team('harbor', [[olga, 'OWNER'], [adam, 'ADMIN'], [alice, 'MEMBER'], [blair, 'MEMBER']]);
  const viewed = await team('atlas', [[olga, 'OWNER'], [alice, 'VIEWER']]);
  const inTeam = (who: CensusAccount, accountId = harbor): CensusAccount => ({ ...who, accountId });
  const refusedAs = (reply: Reply, status: number, code: string) =>
    assert.deepEqual([reply.status, reply.json?.code], [status, code], reply.text.slice(0, 300));

  const tokenOf = (id: string) => `orbit_runner_${id}_${RUN}`;
  /** A machine that is online, as `orbit register` and its first heartbeat leave one. */
  async function machine(ownerId: string, name: string): Promise<string> {
    const id = randomUUID();
    await db.runner.create({ data: {
      id, ownerId, name, displayName: name, tokenHash: createHash('sha256').update(tokenOf(id)).digest('hex'), status: 'ONLINE', lastHeartbeatAt: new Date(),
      reposRoot: `/srv/${name}`, capabilities: ['create-workdir/v1', 'clone-workdir/v1', 'source-pin/v1', NO_MACHINE_LOGIN_V1], capabilitiesReportedAt: new Date(),
      engines: [{ engine: 'claude', installed: true, auth: 'yes', version: '2.3.0' }],
    } });
    return id;
  }
  const lab = await machine(harbor, 'lab');
  const laptop = await machine(alice.userId, 'laptop');
  const path = (runnerId: string, teamId = harbor) => `/api/runners/${runnerId}/teams/${teamId}`;
  const put = (who: CensusAccount, opened: unknown, runnerId = laptop, teamId = harbor) => api(who, 'PUT', path(runnerId, teamId), { opened });
  const takeBack = (who: CensusAccount, runnerId = laptop, teamId = harbor) => api(who, 'DELETE', path(runnerId, teamId));
  const added = () => db.addedRunner.findMany({ where: { runnerId: laptop }, select: { accountId: true, personId: true, opened: true } });
  const recorded = async (accountId = harbor) => (await db.activity.findMany({ where: { type: { startsWith: 'team.runner_' } }, orderBy: { createdAt: 'asc' } }))
    .filter(({ payload }) => (payload as { accountId?: string }).accountId === accountId).map(({ type, actorId, payload }) => ({ type, actorId, payload }));

  await t.test('(1) only its person sees the card and presses it', async () => {
    const asked = ok(await api(alice, 'GET', `/api/runners/${laptop}/teams`), 'the teams').json;
    assert.deepEqual(asked.teams.map((row: { name: string; line: string; opened: boolean; addedAt: null }) => [row.name, row.line, row.opened, row.addedAt]),
      [['Team harbor', 'Not added. None of its work runs here.', false, null]], 'the team they work in, not the one they view');
    assert.match(asked.card.files, /agents will run on this machine with the files and logins of the account its runner uses/);
    assert.match(asked.card.own, /only the work you ask for/);
    assert.match(asked.card.openHint, /every member's work.*never on your own engine sign-ins.*same files and logins.*read and act on your own team sessions/s);
    assert.match(asked.card.takeBack, /at any time/);

    // Whichever account they act in, the team's own included, and whatever they are there.
    for (const who of [olga, adam, blair, zoe, inTeam(olga), inTeam(adam), inTeam(blair)]) {
      assert.equal((await api(who, 'GET', `/api/runners/${laptop}/teams`)).status, 404);
      assert.equal((await put(who, true)).status, 404);
      assert.equal((await takeBack(who)).status, 404);
    }
    // A team's runner is nobody's own.
    for (const who of [olga, inTeam(olga)]) {
      assert.equal((await api(who, 'GET', `/api/runners/${lab}/teams`)).status, 404);
      assert.equal((await put(who, true, lab)).status, 404);
    }
    const pat = ok(await api(alice, 'POST', '/api/access-tokens', { name: 'mine', scopes: ['runners:read', 'workspaces:write'], expiresInDays: 30 }), 'a token').json.token;
    for (const [method, at, body] of [['GET', `/api/runners/${laptop}/teams`], ['PUT', path(laptop), { opened: true }], ['DELETE', path(laptop)]] as const) {
      assert.equal((await call(server!, method, at, pat, body)).status, 403, `${method} with a token`);
    }
    // An agent on it, with the machine's credential.
    assert.equal((await call(server!, 'PUT', path(laptop), tokenOf(laptop), { opened: true })).status, 401);
    assert.deepEqual([await added(), await recorded()], [[], []], 'nothing was written');
  });

  await t.test('(2) somebody who only views the team lends it nothing, but may take back what they lent', async () => {
    refusedAs(await put(alice, false, laptop, viewed), 403, TEAM_ROLE_REQUIRED);
    refusedAs(await put(alice, true, laptop, randomUUID()), 404, 'ACCOUNT_NOT_FOUND');
    refusedAs(await put(alice, true, laptop, alice.userId), 404, 'ACCOUNT_NOT_FOUND');
    const role = (to: 'VIEWER' | 'MEMBER') =>
      db.accountMember.update({ where: { accountId_userId: { accountId: viewed, userId: alice.userId } }, data: { role: to } });
    await role('MEMBER');
    ok(await put(alice, true, laptop, viewed), 'opened');
    await role('VIEWER');
    const rows = ok(await api(alice, 'GET', `/api/runners/${laptop}/teams`), 'the teams').json.teams;
    assert.deepEqual(rows.map((row: { name: string }) => row.name), ['Team atlas', 'Team harbor'], 'it is still listed, to take back');
    ok(await put(alice, false, laptop, viewed), 'closed');
    refusedAs(await put(alice, true, laptop, viewed), 403, TEAM_ROLE_REQUIRED);
    ok(await takeBack(alice, laptop, viewed), 'taken back');
    assert.deepEqual(await added(), []);
  });

  await t.test('(3) a Cloud Machine cannot be added, nor an older runner opened', async () => {
    const cloud = await machine(alice.userId, 'orbit-cloud');
    await db.managedRunner.create({ data: { ownerId: alice.userId, runnerId: cloud, managementState: 'READY', clusterKey: RUN, namespace: RUN, pvcName: `mr-data-${cloud}` } });
    assert.deepEqual(ok(await api(alice, 'GET', `/api/runners/${cloud}/teams`), 'the teams').json.teams, [], 'nothing is offered');
    refusedAs(await put(alice, false, cloud), 409, RUNNER_IS_CLOUD_MACHINE);
    assert.equal(await db.addedRunner.count({ where: { runnerId: cloud } }), 0);

    const third = await team('third', [[olga, 'OWNER'], [alice, 'MEMBER']]);
    const older = await machine(alice.userId, 'older');
    const declares = (...capabilities: string[]) => db.runner.update({ where: { id: older }, data: { capabilities } });
    const opened = async () => (await db.addedRunner.findMany({ where: { runnerId: older } })).map((row) => row.opened);
    await declares('source-pin/v1');
    refusedAs(await put(alice, true, older, third), 409, RUNNER_TOO_OLD);
    assert.deepEqual(await opened(), []);
    ok(await put(alice, false, older, third), 'added for their own work');
    refusedAs(await put(alice, true, older, third), 409, RUNNER_TOO_OLD);
    assert.deepEqual(await opened(), [false]);
    await declares('source-pin/v1', NO_MACHINE_LOGIN_V1);
    ok(await put(alice, true, older, third), 'opened once it is updated');
    await declares('source-pin/v1');
    ok(await put(alice, false, older, third), 'and closed whatever it declares');
  });

  const noticeOf = async (who: CensusAccount, runnerId: string) =>
    ok(await api(who, 'GET', `/api/runners/${runnerId}`), 'the runner').json.sharedNotice;

  await t.test('(4, 5) each press says what the runner now does, once, and the page says when other members share the machine', async () => {
    assert.equal((await put(alice, undefined)).status, 400, 'the card always says which');
    assert.equal(await noticeOf(alice, laptop), null);
    const steps = [
      [() => put(alice, false), 'Takes only the work you ask for', false, 'team.runner_added'],
      [() => put(alice, true), 'Open to the whole team', true, 'team.runner_opened'],
      [() => put(alice, false), 'Takes only the work you ask for', false, 'team.runner_closed'],
      [() => takeBack(alice), 'Not added. None of its work runs here.', null, 'team.runner_taken_back'],
      [() => put(alice, true), 'Open to the whole team', true, 'team.runner_added'],
    ] as const;
    const types: string[] = [];
    for (const [press, line, opened, type] of steps) {
      types.push(type);
      // The second press finds it done.
      for (const _ of [1, 2]) {
        const view = ok(await press(), type).json;
        assert.deepEqual([view.line, view.opened, view.addedAt !== null], [line, opened === true, opened !== null]);
        assert.deepEqual(await added(), opened === null ? [] : [{ accountId: harbor, personId: alice.userId, opened }]);
        assert.deepEqual((await recorded()).map((row) => row.type), types);
      }
      const notice = await noticeOf(alice, laptop);
      if (opened) {
        assert.match(notice, /open to Team harbor.*other members' agents also run on this machine/s);
        assert.match(notice, /private session leaves its worktree and the engine's memory here/);
        assert.match(notice, /can read them, and can act on that session/);
      } else assert.equal(notice, null);
    }
    for (const row of await recorded()) assert.equal(row.actorId, alice.userId);
    assert.match(await noticeOf(inTeam(blair), lab), /^Other members' agents also run on this machine/);

    const listed = ok(await api(inTeam(blair), 'GET', '/api/runners/added'), 'the runners added').json;
    assert.deepEqual(listed.map((row: { name: string; person: { name: string }; opened: boolean; online: boolean }) => [row.name, row.person.name, row.opened, row.online]),
      [['laptop', 'Tenant alice', true, true]], 'and the team sees whose it is');
    assert.deepEqual(ok(await api(blair, 'GET', '/api/runners/added'), 'the runners added').json, []);
    ok(await put(alice, false), 'closed');
  });

  const repo = idOf({ status: 200, text: '', json: await db.workspace.create({ data: {
    ownerId: harbor, runnerId: lab, name: 'repo', enabled: true, source: 'GITHUB', githubRepoId: 1n, repoUrl: 'https://github.com/octo/repo.git',
    workDir: '/srv/lab/repo', cloneState: 'READY',
  } }) } as Reply, 'the agent');
  await db.workspaceMachine.create({ data: { ownerId: harbor, workspaceId: repo, runnerId: lab, position: 0, workDir: '/srv/lab/repo', cloneState: 'READY' } });
  const attach = (who: CensusAccount) => api(inTeam(who), 'POST', `/api/workspaces/${repo}/machines`, { runnerId: laptop, folder: 'repo' });
  const detach = (who: CensusAccount, id: string) => api(inTeam(who), 'DELETE', `/api/workspaces/${repo}/machines/${id}`);

  await t.test('(6) a machine on a member\'s runner is theirs to attach, and an admin\'s only once it is open', async () => {
    refusedAs(await attach(adam), 409, RUNNER_NOT_OPENED);
    refusedAs(await attach(blair), 403, TEAM_ROLE_REQUIRED);
    const attached = ok(await attach(alice), 'the machine').json;
    assert.deepEqual([attached.added.person.name, attached.added.opened], ['Tenant alice', false]);
    refusedAs(await api(inTeam(adam), 'PATCH', `/api/workspaces/${repo}/machines/${attached.id}`, { schedulingMode: 'MANUAL' }), 409, RUNNER_NOT_OPENED);
    refusedAs(await detach(blair, attached.id), 403, TEAM_ROLE_REQUIRED);
    ok(await detach(adam, attached.id), 'an admin takes out any');
    ok(await put(alice, true), 'opened');
    refusedAs(await attach(blair), 403, TEAM_ROLE_REQUIRED);
    ok(await attach(adam), 'an admin attaches one that is open');
  });

  /** A session of the team's on the laptop. */
  const placed = async (who: CensusAccount, data: Record<string, unknown> = {}) => (await db.session.create({ data: {
    ownerId: harbor, creatorId: who.userId, requestedById: who.userId, workspaceId: repo, assignedRunnerId: laptop, title: 'work', prompt: 'work', ...data,
  } })).id;

  await t.test('(7) a merge nobody picked up there ends with the reason', async () => {
    const [alices, blairs] = [await placed(alice, { mergeStatus: 'pending' }), await placed(blair, { mergeStatus: 'pending' })];
    const states = async () => Promise.all([alices, blairs].map(async (id) => {
      const { mergeStatus, mergeError } = await db.session.findUniqueOrThrow({ where: { id } });
      return [mergeStatus, mergeError];
    }));
    const reason = 'The runner this ran on is a member\'s own and stopped taking this session\'s work before it could do this.';
    ok(await put(alice, false), 'closed');
    assert.deepEqual(await states(), [['pending', null], ['error', reason]]);
    ok(await takeBack(alice), 'taken back');
    assert.deepEqual(await states(), [['error', reason], ['error', reason]]);
  });

  await t.test('(8) an agent on it acts in its session\'s account, until the runner is taken back', async () => {
    ok(await put(alice, false), 'added');
    const title = (whose: string) => `${whose} task ${RUN}`;
    const make = async (who: CensusAccount, name: string) => idOf(await api(who, 'POST', '/api/tasks', {
      title: title(name), completionCriterion: 'EXECUTABLE', acceptanceCommand: 'true', acceptanceExpectedExitCode: 0, autoRunWhenReady: false,
    }), 'a task');
    await make(inTeam(alice), 'team');
    await make(alice, 'personal');
    const mine = await db.workspace.create({ data: { ownerId: alice.userId, runnerId: laptop, name: 'mine', enabled: true } });
    const own = (await db.session.create({ data: {
      ownerId: alice.userId, creatorId: alice.userId, requestedById: alice.userId, workspaceId: mine.id, assignedRunnerId: laptop, title: 'own', prompt: 'own', turnState: 'IN_FLIGHT',
    } })).id;
    const running = await placed(alice, { turnState: 'IN_FLIGHT' });
    const idle = await placed(alice);
    const tasks = (from: string) => call(server!, 'GET', '/api/runner/tasks', tokenOf(laptop), undefined, { 'x-orbit-session-id': from });
    const titles = async (from: string) => (ok(await tasks(from), 'the tasks').json as Array<{ title: string }>).map((task) => task.title).filter((said) => said.endsWith(RUN));
    for (const id of [running, idle]) assert.deepEqual(await titles(id), [title('team')], 'the team\'s work, and none of their own account');
    assert.deepEqual(await titles(own), [title('personal')], 'and their own from their own session');

    ok(await takeBack(alice), 'taken back');
    assert.deepEqual(await titles(running), [title('team')], 'what is running finishes with its tools');
    refusedAs(await tasks(idle), 403, RUNNER_NOT_ADDED);
    assert.deepEqual(await titles(own), [title('personal')]);

    // Out of the team, at once, whatever is running.
    ok(await put(alice, true), 'opened');
    ok(await api(inTeam(adam), 'DELETE', `/api/account/members/${alice.userId}`), 'Alice is removed');
    refusedAs(await tasks(running), 403, RUNNER_NOT_ADDED);
    assert.deepEqual(await titles(own), [title('personal')]);
  });

  await t.test('(9) removing the member takes it back, and so does closing the account', async () => {
    assert.deepEqual(await added(), []);
    assert.deepEqual((await recorded()).at(-1), { type: 'team.runner_taken_back', actorId: adam.userId, payload: { accountId: harbor, runnerId: laptop, personId: alice.userId, name: 'laptop' } });
    await db.accountMember.update({ where: { accountId_userId: { accountId: viewed, userId: alice.userId } }, data: { role: 'MEMBER' } });
    ok(await put(alice, true, laptop, viewed), 'opened in the other team');
    ok(await api(alice, 'DELETE', '/api/users/me'), 'the account is closed');
    assert.deepEqual(await added(), []);
    assert.equal((await recorded(viewed)).at(-1)?.type, 'team.runner_taken_back');
  });
});
