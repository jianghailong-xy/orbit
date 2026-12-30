/**
 * Which work a runner takes in a team (docs/team-design.md §6.1), from end to end: the production apiserver
 * (`build/main.js`) on a PostgreSQL that `scripts/run-pg-spec.sh` migrates from empty:
 *
 *   bash scripts/run-pg-spec.sh src/apiserver/src/runners/added-runner.pg.spec.ts
 *
 * People press the card and ask for work over HTTP, and each machine registers, beats and asks for its next session with
 * its own credential, as the daemon does. What it is held to:
 *
 *   (1) an ADMIN registers a runner into the team, and a team session runs on it;
 *   (2) while a full team runner has work waiting from two members, they take turns;
 *   (3) a member's own runner that was not added gets none of the team's work;
 *   (4) added, it gets what its person asks for, and nothing another member asks for or Orbit runs by itself;
 *   (5) opened, it gets any member's; closed again, only its person's;
 *   (6) it does the team's work on every engine it has, as the team's own runner does;
 *   (7) taken back, it gets no new team work, and goes on with its person's own;
 *   (8) it is taken back by itself when its person leaves the team.
 *
 * Not destructive: every row belongs to users this run creates.
 */
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { test } from 'node:test';

import { JwtService } from '@nestjs/jwt';
import { ACCOUNT_ENGINES, AgentProvider, CONDITION_PROBE_CAPABILITY, toUuid } from '@orbit/shared';
import type { PrismaClient } from '@prisma/client';
import { Client } from 'pg';

import { call, startApiserver, type Apiserver, type Reply } from '../auth/pat-test-apiserver';
import { TEAM_ROLE_REQUIRED } from '../auth/team-role';
import { censusFixtures, type CensusAccount } from '../auth/tenant-isolation-fixtures';
import { prismaClientFor } from '../prisma/prisma-client';
import { assertCoordinatorPgUrlIsIsolated, verifyCoordinatorPgIdentity } from '../projects/coordinator-pg-test-safety';
import '../test-support/daemon-routes-over-http';
import { signedIn, signedInReport, teamKey } from '../test-support/runner-logins';
import { primaryAutoMachine } from '../workspaces/workspace-machine';
import { RUNNER_NOT_ADDED, RUNNER_NOT_ADDED_ERROR, RUNNER_NOT_OPENED, RUNNER_NOT_OPENED_ERROR } from './added-runner';
import { NO_MACHINE_LOGIN_V1 } from './added-runners.service';

const URL = process.env.COORDINATOR_PG_URL;
const RUN = randomUUID().slice(0, 8);
/** What each machine says it can do, and the engines it has: every one there is. */
const DECLARES = {
  'x-orbit-runner-capabilities': `create-workdir/v1,clone-workdir/v1,source-pin/v1,${CONDITION_PROBE_CAPABILITY},${NO_MACHINE_LOGIN_V1}`,
  'x-orbit-supported-providers': Object.values(AgentProvider).join(','),
};
const ENGINES = [
  { engine: 'claude', installed: true, auth: 'yes', version: '2.3.0' },
  { engine: 'dsh', installed: true, auth: 'yes', version: '1.0.0', dsh: { versionCompatible: true } },
];

test('a runner in a team takes the work it may, and no other', { skip: !URL, concurrency: 1, timeout: 300_000 }, async (t) => {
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
  const secret = `added-runner-${randomUUID()}`;
  process.env.PROVIDER_SECRET_KEY = secret;
  server = await startApiserver(url, secret, {
    PROVIDER_SECRET_KEY: secret, MODEL_CATALOG_URL: 'http://127.0.0.1:9/', ORBIT_MULTI_MACHINE_READS: 'true', ORBIT_MULTI_MACHINE_ATTACH: 'true',
  });
  const { api, ok, idOf, account, team } = censusFixtures({ run: RUN, db, sql, server, jwt: new JwtService({ secret }) });

  const olga = await account('olga', 'MEMBER');
  const adam = await account('adam', 'MEMBER');
  const alice = await account('alice', 'MEMBER');
  const blair = await account('blair', 'MEMBER');
  const teamId = await team('harbor', [[olga, 'OWNER'], [adam, 'ADMIN'], [alice, 'MEMBER'], [blair, 'MEMBER']]);
  const inTeam = (who: CensusAccount): CensusAccount => ({ ...who, accountId: teamId });
  // What the team's work runs on: a login on a machine serves only its own person's (providers/runner-logins.ts).
  const KEY = await teamKey(db, teamId, `added-key-${RUN}`);
  const refusedAs = (reply: Reply, status: number, code: string) =>
    assert.deepEqual([reply.status, reply.json?.code], [status, code], reply.text.slice(0, 300));

  interface Machine { id: string; token: string; root: string }
  /** As `orbit register` does it with a token its person made on the web, in the account they act in. */
  async function register(who: CensusAccount, name: string): Promise<Machine> {
    const minted = ok(await api(who, 'POST', '/api/runners/enrollment-tokens', { label: name }), 'an enrollment token').json;
    const made = ok(await call(server!, 'POST', '/api/runner/register', undefined, { enrollmentToken: minted.token, name, hostname: name }), 'a registration').json;
    const machine = { id: toUuid(made.runnerId), token: made.runnerToken, root: `/srv/${name}` };
    await beat(machine);
    return machine;
  }
  const beat = async ({ token, root }: Machine, body: Record<string, unknown> = {}) =>
    ok(await call(server!, 'POST', '/api/runner/heartbeat', token, {
      status: 'ONLINE', idleCapacity: 4, reposRoot: root, engines: ENGINES, ...body,
    }, DECLARES), 'a heartbeat').json;
  /** The session this machine is handed next, or null. */
  async function claim({ token }: Machine): Promise<string | null> {
    const reply = await call(server!, 'GET', '/api/runner/sessions/claim', token, undefined, DECLARES);
    assert.ok(reply.status === 200 || reply.status === 204, reply.text);
    return reply.json?.sessionId ? toUuid(reply.json.sessionId) : null;
  }
  /** Its turn ended: the slot is free. */
  const finish = (id: string) => sql.query('UPDATE "session" SET "turn_state" = NULL WHERE "id" = $1::uuid', [id]);
  const sessionRow = (id: string) => db.session.findUniqueOrThrow({ where: { id } });

  /** A team's GitHub agent on one of the team's own runners, cloned. */
  async function agent(name: string, on: Machine): Promise<string> {
    const { id } = await db.workspace.create({ data: {
      ownerId: teamId, runnerId: on.id, name, enabled: true, source: 'GITHUB', githubRepoId: 1n, repoUrl: 'https://github.com/octo/repo.git',
      workDir: `${on.root}/repo`, cloneState: 'READY',
    } });
    await db.workspaceMachine.create({ data: {
      ownerId: teamId, workspaceId: id, runnerId: on.id, position: 0, workDir: `${on.root}/repo`, cloneState: 'READY',
    } });
    return id;
  }
  const ask = (who: CensusAccount, workspaceId: string, more: Record<string, unknown> = {}) =>
    api(who, 'POST', '/api/sessions', { prompt: 'Look at the failing build', workspaceId, provider: KEY, ...more });
  const session = async (who: CensusAccount, workspaceId: string, more?: Record<string, unknown>) => idOf(await ask(who, workspaceId, more), 'a session');
  /** A task of this member's, started: the session it runs in. */
  async function taskRun(who: CensusAccount, title: string): Promise<string> {
    const taskId = idOf(await api(inTeam(who), 'POST', '/api/tasks', {
      title, assigneeId: repo, provider: KEY, completionCriterion: 'EXECUTABLE', acceptanceCommand: 'true', acceptanceExpectedExitCode: 0, autoRunWhenReady: false,
    }), 'a task');
    ok(await api(inTeam(who), 'POST', `/api/tasks/${taskId}/execute`, {}), 'its run');
    return (await db.session.findFirstOrThrow({ where: { taskId } })).id;
  }
  const card = (method: 'PUT' | 'DELETE', who: CensusAccount, machine: Machine, body?: unknown) =>
    api(who, method, `/api/runners/${machine.id}/teams/${teamId}`, body);

  let lab: Machine;
  let laptop: Machine;
  let repo: string;

  await t.test('(1) an ADMIN registers a runner into the team, and a team session runs on it', async () => {
    refusedAs(await api(inTeam(alice), 'POST', '/api/runners/enrollment-tokens', { label: 'mine' }), 403, TEAM_ROLE_REQUIRED);
    lab = await register(inTeam(adam), `lab-${RUN}`);
    laptop = await register(alice, `laptop-${RUN}`);
    assert.deepEqual((await db.runner.findMany({ where: { id: { in: [lab.id, laptop.id] } }, orderBy: { name: 'asc' } })).map((r) => r.ownerId), [teamId, alice.userId]);
    repo = await agent('repo', lab);
    const id = await session(inTeam(blair), repo);
    assert.equal(await claim(laptop), null, 'a member\'s own runner is not asked');
    assert.equal(await claim(lab), id);
    await finish(id);
  });

  await t.test('(2) while the team\'s runner is full, two members\' tasks take turns', async () => {
    const slots = async (maxConcurrent: number) => ok(await api(inTeam(olga), 'PATCH', `/api/runners/${lab.id}`, { maxConcurrent }), 'its slots');
    await slots(1);
    const busy = await session(inTeam(olga), repo);
    assert.equal(await claim(lab), busy);
    const whose = new Map<string, string>();
    // Every one of Alice's waits before Blair asks for anything.
    for (const [name, who, count] of [['alice', alice, 4], ['blair', blair, 2]] as const) {
      for (let n = 1; n <= count; n += 1) whose.set(await taskRun(who, `${name} ${n}`), `${name} ${n}`);
    }
    assert.equal(await claim(lab), null, 'the runner is full');
    const order: string[] = [];
    for (let last = busy; order.length < whose.size;) {
      await finish(last);
      const next = await claim(lab);
      assert.ok(next, `nothing was claimed after ${order.join(', ')}`);
      order.push(whose.get(next)!);
      last = next;
      if (order.length === whose.size) await finish(last);
    }
    assert.deepEqual(order, ['alice 1', 'blair 1', 'alice 2', 'blair 2', 'alice 3', 'alice 4']);

    // With more slots than one, the next is for whoever has fewer turns running, even if one was just started for them.
    await slots(3);
    const running: string[] = [];
    for (const [who, title] of [[alice, 'alice 5'], [alice, 'alice 6'], [blair, 'blair 3']] as const) {
      running.push(await taskRun(who, title));
      assert.equal(await claim(lab), running.at(-1));
    }
    const [alices, blairs] = [await taskRun(alice, 'alice 7'), await taskRun(blair, 'blair 4')];
    assert.equal(await claim(lab), null, 'the runner is full again');
    await finish(running[2]);
    assert.equal(await claim(lab), blairs);
    await finish(running[0]);
    assert.equal(await claim(lab), alices);
    for (const id of [running[1], alices, blairs]) await finish(id);
    await slots(4);
  });

  /** A session of the team's that a row says is on the laptop, however it came there. */
  async function placedOnLaptop(who: CensusAccount): Promise<string> {
    const id = await session(inTeam(who), repo);
    await db.session.update({ where: { id }, data: { assignedRunnerId: laptop.id, workspaceMachineId: null } });
    return id;
  }

  await t.test('(3) a member\'s own runner that was not added gets none of the team\'s work', async () => {
    for (const who of [olga, alice, blair]) {
      const attached = await api(inTeam(who), 'POST', `/api/workspaces/${repo}/machines`, { runnerId: laptop.id, folder: 'repo' });
      assert.equal(attached.status, 404, attached.text);
      const named = await ask(inTeam(who), repo, { assignedRunnerId: laptop.id });
      assert.ok(named.status >= 400 && named.status < 500, named.text);
    }
    // Its own person's team work included.
    const placed = [await placedOnLaptop(alice), await placedOnLaptop(blair)];
    assert.equal(await claim(laptop), null);
    for (const id of placed) assert.equal((await sessionRow(id)).error, RUNNER_NOT_ADDED_ERROR, 'and it says why it waits');
    await db.session.updateMany({ where: { id: { in: placed } }, data: { turnState: null } });
  });

  let laptopMachine: string;
  let waiting: string;
  let condition: string;
  /** The commands Orbit has this machine run by itself, for the team's conditions. */
  const checks = async (machine: Machine) => (await beat(machine)).conditionProbes.map((probe: { id: string }) => toUuid(probe.id));
  /** The runner a feature picks for the team's repository: by itself, or for this member. */
  const picked = async (who?: CensusAccount) => (await primaryAutoMachine(db, repo, who?.userId))?.runnerId;

  await t.test('(4) added, it gets what its person asks for, and nothing another member asks for', async () => {
    ok(await card('PUT', alice, laptop, { opened: false }), 'the card');
    laptopMachine = idOf(await api(inTeam(alice), 'POST', `/api/workspaces/${repo}/machines`, { runnerId: laptop.id, folder: 'repo' }), 'the machine');
    // The laptop hears of the team's repository from its own heartbeat, and says it has cloned it.
    assert.deepEqual((await beat(laptop)).cloneRequests.map((asked: { workspaceId: string }) => toUuid(asked.workspaceId)), [repo]);
    await beat(laptop, { cloneReports: [{ workspaceId: repo, state: 'READY' }] });
    // First in line for every session that names no machine.
    const labMachine = (await db.workspaceMachine.findFirstOrThrow({ where: { workspaceId: repo, runnerId: lab.id } })).id;
    ok(await api(inTeam(olga), 'POST', `/api/workspaces/${repo}/machines/reorder`, { machineIds: [laptopMachine, labMachine] }), 'the order');

    const alices = await session(inTeam(alice), repo);
    assert.equal((await sessionRow(alices)).assignedRunnerId, laptop.id, 'its person\'s own goes to the first machine');
    const blairs = await session(inTeam(blair), repo);
    assert.equal((await sessionRow(blairs)).assignedRunnerId, lab.id, 'another member\'s passes over it');
    refusedAs(await ask(inTeam(blair), repo, { machineId: laptopMachine }), 409, RUNNER_NOT_OPENED);
    refusedAs(await ask(inTeam(olga), repo, { assignedRunnerId: laptop.id }), 409, RUNNER_NOT_OPENED);

    waiting = await placedOnLaptop(blair);
    assert.equal(await claim(laptop), alices);
    assert.equal(await claim(laptop), null, 'whatever a row says');
    assert.equal((await sessionRow(waiting)).error, RUNNER_NOT_OPENED_ERROR);
    assert.equal(await claim(lab), blairs);

    // What Orbit runs by itself is for nobody, whoever's task it is for.
    condition = (await db.condition.create({ data: {
      ownerId: teamId, workspaceId: repo, taskId: (await db.task.findFirstOrThrow({ where: { ownerId: teamId, requestedById: alice.userId } })).id,
      probeCommand: 'true', compareOp: 'EXIT_ZERO', text: 'x', approvedCommandHash: 'x', approvedAt: new Date(),
    } })).id;
    assert.deepEqual([await checks(laptop), await checks(lab)], [[], [condition]]);
    assert.deepEqual([await picked(), await picked(alice), await picked(blair)], [lab.id, laptop.id, lab.id]);

    // Its person's for as long as they answer for it.
    const handed = await session(inTeam(alice), repo);
    await db.session.update({ where: { id: handed }, data: { responsibleId: blair.userId } });
    assert.equal(await claim(laptop), null, 'handed over, it is no longer theirs');
    await db.session.update({ where: { id: handed }, data: { responsibleId: null } });
    assert.equal(await claim(laptop), handed);
    for (const id of [alices, blairs, handed]) await finish(id);
  });

  await t.test('(5) opened, it gets any member\'s; closed again, only its person\'s', async () => {
    ok(await card('PUT', alice, laptop, { opened: true }), 'opened');
    assert.equal(await claim(laptop), waiting, 'what waited there for it starts');
    assert.equal((await sessionRow(waiting)).error, null);
    const named = await session(inTeam(blair), repo, { machineId: laptopMachine });
    const auto = await session(inTeam(blair), repo);
    assert.deepEqual(new Set([await claim(laptop), await claim(laptop)]), new Set([named, auto]));
    for (const id of [waiting, named, auto]) await finish(id);
    assert.deepEqual([await checks(laptop), await checks(lab)], [[condition], []], 'and what Orbit runs by itself');

    // Alice's session, with a message of Blair's in it that the runner has not started on when it is closed.
    const joined = await session(inTeam(alice), repo);
    await db.session.update({ where: { id: joined }, data: { visibility: 'TEAM' } });
    assert.equal(await claim(laptop), joined);
    await finish(joined);
    const said = () => api(inTeam(blair), 'POST', `/api/sessions/${joined}/turns`, { content: 'And now?', clientTurnId: randomUUID() });
    ok(await said(), 'a message');

    ok(await card('PUT', alice, laptop, { opened: false }), 'closed');
    refusedAs(await ask(inTeam(blair), repo, { machineId: laptopMachine }), 409, RUNNER_NOT_OPENED);
    refusedAs(await said(), 409, RUNNER_NOT_OPENED);
    const after = await session(inTeam(blair), repo);
    assert.equal(await claim(laptop), null);
    assert.equal((await sessionRow(joined)).error, RUNNER_NOT_OPENED_ERROR);
    assert.equal(await claim(lab), after);
    for (const id of [joined, after]) await finish(id);
  });

  await t.test('(6) it does the team\'s work on every engine it has, as the team\'s own runner does', async () => {
    const started: Array<string | null> = [];
    // Signed in to each on the team's runner too. Grok's CLI keeps one login, the machine's.
    for (const engine of ACCOUNT_ENGINES) await signedIn(db, lab.id, teamId, engine, [alice.userId]);
    await db.runnerLogin.create({ data: { runnerId: lab.id, accountId: teamId, engine: 'grok', slot: 'default', userId: alice.userId } });
    await beat(lab, { engines: [
      ...ENGINES.filter(({ engine }) => engine === 'dsh'), ...ACCOUNT_ENGINES.map((engine) => signedInReport(engine, [alice.userId])),
      { engine: 'grok', installed: true, auth: 'yes', version: '0.9.0' },
    ] });
    for (const engine of Object.values(AgentProvider)) {
      for (const machine of [lab, laptop]) {
        const { id } = await db.session.create({ data: {
          ownerId: teamId, creatorId: alice.userId, requestedById: alice.userId, workspaceId: repo, assignedRunnerId: machine.id,
          title: engine, prompt: engine, provider: engine, providerBuiltin: true, engine, turnState: 'QUEUED',
        } });
        started.push(await claim(machine) === id ? `${engine} on ${machine.root}` : (await sessionRow(id)).error);
        await db.session.update({ where: { id }, data: { turnState: null } });
      }
    }
    assert.deepEqual(started, Object.values(AgentProvider).flatMap((engine) => [lab, laptop].map(({ root }) => `${engine} on ${root}`)));
  });

  await t.test('(7) taken back, it gets no new team work, and goes on with its person\'s own', async () => {
    ok(await card('PUT', alice, laptop, { opened: true }), 'opened');
    const running = await session(inTeam(alice), repo);
    assert.equal(await claim(laptop), running);
    const queued = [await session(inTeam(alice), repo), await session(inTeam(blair), repo)];
    for (const id of queued) assert.equal((await sessionRow(id)).assignedRunnerId, laptop.id);

    ok(await card('DELETE', alice, laptop), 'taken back');
    assert.equal(await claim(laptop), null, 'what waited there does not start');
    for (const id of queued) assert.equal((await sessionRow(id)).error, RUNNER_NOT_ADDED_ERROR);
    assert.equal((await sessionRow(running)).turnState, 'IN_FLIGHT', 'what was running goes on');
    assert.deepEqual([await checks(laptop), await checks(lab)], [[], [condition]]);
    await finish(running);
    // Its files are there, so a message to it is refused, and says so.
    refusedAs(await api(inTeam(alice), 'POST', `/api/sessions/${running}/turns`, { content: 'And now?', clientTurnId: randomUUID() }), 409, RUNNER_NOT_ADDED);
    for (const who of [alice, blair]) {
      const next = await session(inTeam(who), repo);
      assert.equal((await sessionRow(next)).assignedRunnerId, lab.id, 'and new work goes to the team\'s runner');
      assert.equal(await claim(lab), next);
      await finish(next);
      const named = await ask(inTeam(who), repo, { machineId: laptopMachine });
      assert.ok(named.status >= 400 && named.status < 500, named.text);
    }

    const own = idOf(await api(alice, 'POST', '/api/workspaces', { name: 'mine', runnerId: laptop.id, workDir: `${laptop.root}/mine` }), 'an agent of their own');
    const personal = await session(alice, own, { provider: 'claude' });
    assert.equal(await claim(laptop), personal);
    await finish(personal);
  });

  await t.test('(8) it is taken back by itself when its person leaves the team', async () => {
    ok(await card('PUT', alice, laptop, { opened: true }), 'opened');
    const waits = await placedOnLaptop(blair);
    ok(await api(inTeam(alice), 'POST', '/api/account/leave'), 'its person leaves');
    assert.equal(await db.addedRunner.count({ where: { runnerId: laptop.id } }), 0);
    assert.equal(await claim(laptop), null);
    assert.equal((await sessionRow(waits)).error, RUNNER_NOT_ADDED_ERROR);
    refusedAs(await card('PUT', alice, laptop, { opened: true }), 404, 'ACCOUNT_NOT_FOUND');
  });
});
