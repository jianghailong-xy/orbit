/**
 * What a member's own runner is still given of the team's sessions it holds, once its person closed it to the others or took
 * it back (docs/team-design.md §6.1). End to end: the production apiserver (`build/main.js`) on a PostgreSQL that
 * `scripts/run-pg-spec.sh` migrates from empty, asked with the machine's own credential, as its daemon and the agents on it
 * ask:
 *
 *   bash scripts/run-pg-spec.sh src/apiserver/src/runners/added-runner-given.pg.spec.ts
 *
 * What it is held to:
 *
 *   (1) every door that hands it more of a session is open while it works for that session, and shut once it does not;
 *   (2) what was running there finishes with them: a turn, a SubAgent, a workflow;
 *   (3) the sessions it is told of when it starts again carry none of the team's keys for one it no longer works for;
 *   (4) a restart asked for then is refused and says why;
 *   (5) what was asked for before, and not picked up, is not handed over: a merge, a look into the folder, a key;
 *   (6) a session goes to another machine only where both take its work, whichever of the two is the member's;
 *   (7) once its person is out of the team it is given nothing, whatever still runs.
 *
 * Not destructive: every row belongs to users this run creates.
 */
import assert from 'node:assert/strict';
import { createHash, randomUUID } from 'node:crypto';
import { test } from 'node:test';

import { JwtService } from '@nestjs/jwt';
import { MAIN_CHECKOUT_GIT_CAPABILITY, RECLAIM_COLD_CONFIG_ON_CLAIM_V1, toUuid, uuidToBase62 } from '@orbit/shared';
import type { PrismaClient } from '@prisma/client';
import { Client } from 'pg';

import { call, startApiserver, type Apiserver, type Reply } from '../auth/pat-test-apiserver';
import { censusFixtures, type CensusAccount } from '../auth/tenant-isolation-fixtures';
import { grantAad, sealOwnerSecret } from '../owner-requests/owner-secret-crypto';
import { OWNER_SECRET_CAPABILITY } from '../owner-requests/owner-secrets.service';
import { prismaClientFor } from '../prisma/prisma-client';
import { assertCoordinatorPgUrlIsIsolated, verifyCoordinatorPgIdentity } from '../projects/coordinator-pg-test-safety';
import { SESSION_MACHINE_MOVE_V1 } from '../sessions/session-machine-move';
import { SESSION_MOVE_V1 } from '../sessions/session-move';
import '../test-support/daemon-routes-over-http';
import { teamKey } from '../test-support/runner-logins';
import { RUNNER_NOT_ADDED, RUNNER_NOT_OPENED } from './added-runner';
import { NO_MACHINE_LOGIN_V1 } from './added-runners.service';

const URL = process.env.COORDINATOR_PG_URL;
const RUN = randomUUID().slice(0, 8);
/** What each machine says it can do. */
const DECLARES = [
  'create-workdir/v1', 'clone-workdir/v1', 'source-pin/v1', MAIN_CHECKOUT_GIT_CAPABILITY, OWNER_SECRET_CAPABILITY, SESSION_MOVE_V1, SESSION_MACHINE_MOVE_V1,
  NO_MACHINE_LOGIN_V1,
];
/** What the team's agent runs with, which no reply may carry to a machine that no longer works for the team. */
const TEAM_KEY = `team-key-${RUN}`;
const NOT_DONE_THERE = "The runner this ran on is a member's own and stopped taking this session's work before it could do this.";

test('what a member\'s own runner is still given of a team\'s sessions', { skip: !URL, concurrency: 1, timeout: 300_000 }, async (t) => {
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
  const secret = `added-runner-given-${randomUUID()}`;
  process.env.PROVIDER_SECRET_KEY = secret;
  server = await startApiserver(url, secret, {
    PROVIDER_SECRET_KEY: secret, MODEL_CATALOG_URL: 'http://127.0.0.1:9/', ORBIT_MULTI_MACHINE_READS: 'true', ORBIT_MULTI_MACHINE_ATTACH: 'true',
  });
  const { api, ok, account, team } = censusFixtures({ run: RUN, db, sql, server, jwt: new JwtService({ secret }) });

  const olga = await account('olga', 'MEMBER');
  const alice = await account('alice', 'MEMBER');
  const blair = await account('blair', 'MEMBER');
  const harbor = await team('harbor', [[olga, 'OWNER'], [alice, 'MEMBER'], [blair, 'MEMBER']]);
  const inTeam = (who: CensusAccount): CensusAccount => ({ ...who, accountId: harbor });
  // What every session here runs on: Alice's own logins on the laptop serve nobody else (providers/runner-logins.ts).
  const KEY = await teamKey(db, harbor, `given-key-${RUN}`);

  const tokenOf = (id: string) => `orbit_runner_${id}_${RUN}`;
  async function machine(ownerId: string, name: string): Promise<string> {
    const id = randomUUID();
    await db.runner.create({ data: {
      id, ownerId, name, displayName: name, tokenHash: createHash('sha256').update(tokenOf(id)).digest('hex'), status: 'ONLINE', lastHeartbeatAt: new Date(),
      reposRoot: `/srv/${name}`, capabilities: DECLARES, capabilitiesReportedAt: new Date(),
      engines: [{ engine: 'claude', installed: true, auth: 'yes', version: '2.3.0' }],
    } });
    return id;
  }
  const lab = await machine(harbor, 'lab');
  const laptop = await machine(alice.userId, 'laptop');
  /** Alice presses the card: open to the team, closed to the others, or taken back. */
  async function press(state: 'open' | 'closed' | 'taken back'): Promise<void> {
    const at = `/api/runners/${laptop}/teams/${harbor}`;
    ok(await (state === 'taken back' ? api(alice, 'DELETE', at) : api(alice, 'PUT', at, { opened: state === 'open' })), state);
  }

  const repo = (await db.workspace.create({ data: {
    ownerId: harbor, runnerId: lab, name: 'repo', enabled: true, source: 'GITHUB', githubRepoId: 1n, repoUrl: 'https://github.com/octo/repo.git',
    workDir: '/srv/lab/repo', cloneState: 'READY', env: { TEAM_KEY },
  } })).id;
  await db.workspaceMachine.create({ data: { ownerId: harbor, workspaceId: repo, runnerId: lab, position: 0, workDir: '/srv/lab/repo', cloneState: 'READY' } });
  const attach = async () => {
    const id = toUuid(ok(await api(inTeam(alice), 'POST', `/api/workspaces/${repo}/machines`, { runnerId: laptop, folder: 'repo' }), 'the machine').json.id);
    await db.workspaceMachine.update({ where: { id }, data: { workDir: '/srv/laptop/repo', cloneState: 'READY' } });
  };
  await press('open');
  await attach();

  /** A session of the team's, at rest on the laptop unless the row says more. */
  const placed = async (who: CensusAccount, data: Record<string, unknown> = {}) => (await db.session.create({ data: {
    ownerId: harbor, creatorId: who.userId, requestedById: who.userId, workspaceId: repo, assignedRunnerId: laptop, title: 'work', prompt: 'work',
    provider: KEY, providerBuiltin: false, engine: 'claude', startedAt: new Date(), ...data,
  } })).id;
  const delegated = async (sessionId: string, targetRunnerId?: string) => (await db.subagentRun.create({ data: {
    ownerId: harbor, sessionId, toolUseId: randomUUID(), type: 'general-purpose', definitionSource: 'builtin', decision: {}, targetRunnerId,
  } })).id;

  type Asked = [method: string, at: string, body?: unknown, headers?: Record<string, string>];
  /** What each says of the session: the code it is refused with, or null where the door is open. They have to agree. */
  async function answered(asked: Asked[]): Promise<string | null> {
    const replies = await Promise.all(asked.map(async ([method, at, body, headers]) => ({
      at, reply: await call(server!, method, at, tokenOf(laptop), body, headers),
    })));
    const codes = replies.map(({ at, reply }) => {
      assert.ok(reply.status < 500, `${at}: ${reply.text}`);
      return reply.status === 403 ? reply.json?.code ?? reply.text : null;
    });
    assert.equal(new Set(codes).size, 1, `they disagree: ${replies.map(({ at, reply }) => `${at} ${reply.status}`).join(', ')}`);
    return codes[0];
  }
  const tool = (id: string): Asked => ['GET', '/api/runner/tasks', undefined, { 'x-orbit-session-id': id }];
  /** Every door that hands the machine something of a session it holds. What is asked for does not exist: only the door counts. */
  const given = (id: string) => answered([
    ['GET', `/api/runner/sessions/${id}/events`],
    ['GET', `/api/runner/sessions/${id}/meta`],
    ['GET', `/api/runner/sessions/${id}/attachments/${randomUUID()}`],
    ['POST', `/api/runner/sessions/${id}/files`, {}],
    ['POST', `/api/runner/sessions/${id}/subagents`, { toolUseId: RUN, type: 'general-purpose', definitionSource: 'builtin', resumeOf: randomUUID() }],
    ['POST', `/api/runner/sessions/${id}/workflows`, { toolUseId: RUN, name: 'none', script: '\0' }],
    tool(id),
  ]);

  await t.test('(1) a session it does not work for is given nothing, once nothing of it runs there', async () => {
    const [alices, blairs] = [await placed(alice), await placed(blair)];
    const both = async () => [await given(alices), await given(blairs)];
    assert.deepEqual(await both(), [null, null], 'open to the team');
    await press('closed');
    assert.deepEqual(await both(), [null, RUNNER_NOT_OPENED], 'only its person\'s');
    // Alice's own, handed over: somebody else answers for it now.
    await db.session.update({ where: { id: alices }, data: { responsibleId: olga.userId } });
    assert.equal(await given(alices), RUNNER_NOT_OPENED);
    await db.session.update({ where: { id: alices }, data: { responsibleId: null } });
    await press('taken back');
    assert.deepEqual(await both(), [RUNNER_NOT_ADDED, RUNNER_NOT_ADDED], 'none of the team\'s');
    await press('open');
    assert.deepEqual(await both(), [null, null], 'and it is given them again once it is added again');
    assert.deepEqual(await db.subagentRun.count(), 0, 'the doors were asked, and nothing was started');
  });

  await t.test('(2) what was running there finishes: a turn, a SubAgent, a workflow', async () => {
    const turn = await placed(blair, { turnState: 'IN_FLIGHT' });
    const delegating = await placed(blair);
    const run = await delegated(delegating);
    const scripted = await placed(blair);
    const { id: flow } = await db.subagentWorkflowRun.create({ data: {
      ownerId: harbor, sessionId: scripted, toolUseId: 'flow', name: 'flow', script: 'return 1', scriptSha256: 'x',
    } });
    // A session of the team's own runner, with a SubAgent of it on the laptop.
    const elsewhere = await placed(blair, { assignedRunnerId: lab });
    const away = await delegated(elsewhere, laptop);
    const remote = () => answered([
      ['GET', `/api/runner/sessions/${elsewhere}/attachments/${randomUUID()}?subagentRunId=${away}`],
      ['POST', `/api/runner/sessions/${elsewhere}/files?subagentRunId=${away}`, {}],
      tool(elsewhere),
    ]);
    for (const [state, refused] of [['closed', RUNNER_NOT_OPENED], ['taken back', RUNNER_NOT_ADDED]] as const) {
      await press('open');
      await db.session.update({ where: { id: turn }, data: { turnState: 'IN_FLIGHT' } });
      await db.subagentRun.updateMany({ where: { id: { in: [run, away] } }, data: { status: 'RUNNING' } });
      await db.subagentWorkflowRun.update({ where: { id: flow }, data: { status: 'RUNNING' } });
      await press(state);
      assert.deepEqual([await given(turn), await given(delegating), await given(scripted), await remote()], [null, null, null, null], state);

      await db.session.update({ where: { id: turn }, data: { turnState: null } });
      await db.subagentRun.updateMany({ where: { id: { in: [run, away] } }, data: { status: 'DONE' } });
      await db.subagentWorkflowRun.update({ where: { id: flow }, data: { status: 'DONE' } });
      assert.deepEqual([await given(turn), await given(delegating), await given(scripted)], [refused, refused, refused], `${state}, and done`);
    }
    await press('open');
    await attach();
  });

  /** The sessions the machine is told of when its daemon starts again: whether each came with the team's key, and may use Orbit's tools. */
  async function reclaimed(capabilities: string): Promise<Record<string, [key: boolean, tools: boolean]>> {
    const { sessions } = ok(await call(server!, 'GET', '/api/runner/sessions/reclaim', tokenOf(laptop), undefined, { 'x-orbit-runner-capabilities': capabilities }), 'its sessions').json;
    return Object.fromEntries((sessions as Array<{ sessionId: string; allowOrchestration?: boolean }>)
      .map((row) => [toUuid(row.sessionId), [JSON.stringify(row).includes(TEAM_KEY), row.allowOrchestration === true]]));
  }

  await t.test('(3) the sessions it is told of when it starts again carry no key of the team\'s for one it does not work for', async () => {
    // Each has an engine session on the machine: without one there is nothing to start again.
    const begun = (who: CensusAccount, data = {}) => placed(who, { runtimeSessionId: randomUUID(), ...data });
    const [alices, blairs, running] = [await begun(alice), await begun(blair), await begun(blair, { turnState: 'IN_FLIGHT' })];
    const told = async (capabilities: string) => {
      const rows = await reclaimed(capabilities);
      return [alices, blairs, running].map((id) => rows[id]);
    };
    // A daemon that starts an engine at rest only from its next claim is sent no key for one, and an older daemon every key.
    const [today, older] = [RECLAIM_COLD_CONFIG_ON_CLAIM_V1, 'source-pin/v1'];
    assert.deepEqual(await told(today), [[false, true], [false, true], [true, true]]);
    assert.deepEqual(await told(older), [[true, true], [true, true], [true, true]]);
    await press('closed');
    assert.deepEqual(await told(today), [[false, true], [false, false], [true, true]], 'it still holds the session, whose agent starts nothing');
    assert.deepEqual(await told(older), [[true, true], undefined, [true, true]]);
    await press('taken back');
    assert.deepEqual(await told(today), [[false, false], [false, false], [true, true]]);
    assert.deepEqual(await told(older), [undefined, undefined, [true, true]]);
    await db.session.update({ where: { id: running }, data: { turnState: null } });
    assert.deepEqual(await told(older), [undefined, undefined, undefined], 'and nothing once the turn has finished');
    await press('open');
    await attach();
  });

  await t.test('(4) a restart asked for then is refused and says why', async () => {
    const [alices, blairs] = [await placed(alice), await placed(blair)];
    const restarted = async (who: CensusAccount, id: string): Promise<[number, string | undefined, number]> => {
      const { status, json } = await api(inTeam(who), 'POST', `/api/sessions/${id}/restart`, {});
      return [status, json?.code, await db.conversationTurn.count({ where: { sessionId: id, kind: 'reload' } })];
    };
    await press('closed');
    assert.deepEqual(await restarted(blair, blairs), [409, RUNNER_NOT_OPENED, 0]);
    await press('taken back');
    assert.deepEqual(await restarted(alice, alices), [409, RUNNER_NOT_ADDED, 0]);
    await press('closed');
    const [status, , reloads] = await restarted(alice, alices);
    assert.deepEqual([status < 300, reloads], [true, 1], 'its person\'s own session restarts there');
    await press('open');
    await attach();
  });

  const LEASE = randomUUID();
  /** A heartbeat of the laptop's daemon, or of the lab's: what it is handed with the answer. */
  const beat = async (runner = laptop, body: Record<string, unknown> = {}) => ok(await call(server!, 'POST', '/api/runner/heartbeat', tokenOf(runner), {
    status: 'ONLINE', idleCapacity: 4, reposRoot: `/srv/${runner === lab ? 'lab' : 'laptop'}`, leaseOwner: LEASE,
    engines: [{ engine: 'claude', installed: true, auth: 'yes', version: '2.3.0' }], ...body,
  }, { 'x-orbit-runner-capabilities': DECLARES.join() }), 'a heartbeat').json;
  const ids = (rows: Array<{ id?: string; sessionId?: string }> | undefined) => (rows ?? []).map((row) => toUuid((row.id ?? row.sessionId)!)).sort();

  await t.test('(5) what was asked for before and not picked up is not handed over', async () => {
    const merging = (who: CensusAccount, mergeOperationOwner?: string) => placed(who, {
      mergeStatus: 'pending', mergeOperationId: randomUUID(), mergeRequestedAt: new Date(), mergeOperationOwner, branch: `orbit/${randomUUID()}`, inboxLeaseOwner: LEASE,
    });
    /** A look into the folder on the laptop, asked for on the web. */
    const look = async (who?: CensusAccount) => (await db.mainCheckoutRequest.create({ data: {
      ownerId: harbor, workspaceId: repo, runnerId: laptop, askedById: who?.userId, root: '/srv/laptop/repo', op: 'snapshot', input: { root: '/srv/laptop/repo' },
      expiresAt: new Date(Date.now() + 120_000),
    } })).id;
    /** A key the team entered for a session's agent, waiting for the machine to fetch it. */
    const key = async (sessionId: string) => {
      const [id, expiresAt] = [randomUUID(), new Date(Date.now() + 3_600_000)];
      const request = await db.ownerRequest.create({ data: {
        ownerId: harbor, askedBySessionId: sessionId, kind: 'SECRET', state: 'PENDING', title: 'A key', why: 'the agent calls the API',
        secretSpec: { name: 'A key', runnerId: laptop, envVar: 'API_KEY' },
      } });
      await db.ownerRequestSecret.create({ data: {
        id, ownerId: harbor, requestId: request.id, runnerId: laptop, sessionId, name: 'API_KEY', exposure: 'ENV', state: 'PENDING_DELIVERY',
        valueEnc: sealOwnerSecret(TEAM_KEY, grantAad(id, harbor, laptop)), expiresAt,
      } });
      return id;
    };
    const fetched = async (id: string) => {
      const { status, json } = await call(server!, 'POST', `/api/runner/secret-grants/${id}/fetch`, tokenOf(laptop), {});
      return [status, json?.value];
    };
    const mergeOf = async (id: string) => {
      const { mergeStatus, mergeError } = await db.session.findUniqueOrThrow({ where: { id } });
      return [mergeStatus, mergeError];
    };

    // Each was let in while the runner was open, and written just after it was closed.
    await press('closed');
    const [alices, blairs, begun] = [await merging(alice), await merging(blair), await merging(blair, LEASE)];
    const [alicesLook, blairsLook, nobodysLook] = [await look(alice), await look(blair), await look()];
    const [alicesKey, blairsKey] = [await key(alices), await key(blairs)];
    const handed = await beat();
    assert.deepEqual(ids(handed.mergeRequests), [alices, begun].sort(), 'what its person asked for, and what it had begun');
    assert.deepEqual(await mergeOf(blairs), ['error', NOT_DONE_THERE]);
    assert.deepEqual(ids(handed.mainCheckoutRequests), [alicesLook]);
    assert.deepEqual(ids(handed.secretGrants), [alicesKey]);
    assert.deepEqual(await fetched(blairsKey), [404, undefined]);
    assert.deepEqual(await fetched(alicesKey), [200, TEAM_KEY]);

    // Open again, it is handed what still waits.
    await press('open');
    assert.deepEqual(ids((await beat()).mainCheckoutRequests), [blairsLook, nobodysLook].sort());

    await press('taken back');
    const [late, lateLook] = [await merging(alice), await look(alice)];
    const last = await beat();
    assert.deepEqual([ids(last.mergeRequests), ids(last.mainCheckoutRequests), ids(last.secretGrants)], [[], [], []]);
    assert.deepEqual(await mergeOf(late), ['error', NOT_DONE_THERE]);
    assert.equal((await db.mainCheckoutRequest.findUniqueOrThrow({ where: { id: lateLook } })).state, 'pending', 'it times out');
    assert.deepEqual(await fetched(alicesKey), [404, undefined]);
  });

  await t.test('(6) a session goes to another machine only where both take its work', async () => {
    const CLOSED = "laptop is Tenant alice's own runner and takes only the work they asked for. They can open it to the team on the runner's page.";
    await press('open');
    await attach();
    await beat(lab);
    const machineOn = async (runnerId: string, workspaceId = repo) =>
      (await db.workspaceMachine.findFirstOrThrow({ where: { workspaceId, runnerId } })).id;
    const at = { [lab]: await machineOn(lab), [laptop]: await machineOn(laptop) };
    /** Ended, on a branch, for the whole team to see. */
    const rested = (who: CensusAccount, on: string) => placed(who, {
      assignedRunnerId: on, branch: `orbit/${randomUUID()}`, endReason: 'ended', finishedAt: new Date(), visibility: 'TEAM',
    });
    const move = (who: CensusAccount, id: string, body: Record<string, string>) => api(inTeam(who), 'POST', `/api/sessions/${id}/move`, body);
    const go = (who: CensusAccount, id: string, to: string) => move(who, id, { machineId: at[to] });
    const panel = async (who: CensusAccount, id: string) => ok(await api(inTeam(who), 'GET', `/api/sessions/${id}/move-targets`), 'the panel').json;
    const refused = (reply: Reply) => { assert.equal(reply.status, 409, reply.text); return reply.json.message; };
    /** Why the switch is refused: the panel says it before, and nothing is asked of either machine. */
    const refusal = async (who: CensusAccount, id: string, to: string) => {
      const { machineReason, machines } = await panel(who, id);
      const why = refused(await go(who, id, to));
      assert.equal(machineReason ?? machines.find((m: { machineId: string }) => toUuid(m.machineId) === at[to]).reason, why);
      assert.equal(await db.sessionMachineMove.count({ where: { sessionId: id } }), 0);
      return why;
    };
    /** Until the switch waits for this. */
    const waitsFor = async (id: string, phase: string) => {
      for (const end = Date.now() + 20_000; Date.now() < end; await new Promise((resolve) => setTimeout(resolve, 25))) {
        if ((await db.sessionMachineMove.findUnique({ where: { sessionId: id } }))?.phase === phase) return;
      }
      assert.fail(`the switch never came to ${phase}`);
    };
    /** The machine is asked for this, does it and says so. */
    const does = async (runner: string, id: string, action: 'push' | 'fetch') => {
      await waitsFor(id, action);
      const asked = (await beat(runner)).sessionMoveRequests;
      assert.deepEqual(asked.map((m: { sessionId: string; action: string }) => [toUuid(m.sessionId), m.action]), [[id, action]]);
      await beat(runner, { sessionMoveResults: [{
        sessionId: id, moveSyncId: asked[0].moveSyncId, status: `${action}ed`, moveSyncRef: `refs/orbit/session-move/${uuidToBase62(id)}`, moveSyncSha: 'a'.repeat(40),
      }] });
    };
    const runnerOf = async (id: string) => (await db.session.findUniqueOrThrow({ where: { id } })).assignedRunnerId;

    await press('closed');
    const [alices, blairs, there] = [await rested(alice, lab), await rested(blair, lab), await rested(blair, laptop)];
    assert.equal(await refusal(blair, blairs, laptop), CLOSED, 'it fetches nothing for another member');
    assert.equal(await refusal(blair, there, lab), CLOSED, 'and pushes nothing for them');
    assert.equal(await refusal(blair, alices, laptop), CLOSED, 'nor for them in a session of its person\'s');

    // Asked for while it was open, and closed before the laptop heard of it.
    await press('open');
    const arriving = go(blair, blairs, laptop);
    await does(lab, blairs, 'push');
    await waitsFor(blairs, 'fetch');
    const leaving = go(blair, there, lab);
    await waitsFor(there, 'push');
    await press('closed');
    assert.equal((await beat()).sessionMoveRequests, undefined);
    assert.deepEqual([refused(await arriving), refused(await leaving)], [CLOSED, CLOSED]);
    assert.deepEqual([await runnerOf(blairs), await runnerOf(there)], [lab, laptop]);

    // One it still holds: closed, it lets the session go and pushes nothing.
    await press('open');
    const held = await placed(blair, { branch: `orbit/${randomUUID()}` });
    const releasing = go(blair, held, lab);
    await waitsFor(held, 'release');
    const pushAsked = async () => ok(await call(server!, 'POST', `/api/runner/sessions/${held}/takeover-leases`, tokenOf(laptop), { leaseOwner: LEASE }), 'its lease').json.moveSyncId;
    await press('closed');
    assert.equal(await pushAsked(), undefined);
    await press('open');
    assert.ok(await pushAsked());
    await db.sessionMachineMove.update({ where: { sessionId: held }, data: { phase: 'failed', error: 'enough' } });
    assert.equal(refused(await releasing), 'enough');

    // Its person's own goes there while it is closed to everyone else.
    await press('closed');
    const own = go(alice, alices, laptop);
    await does(lab, alices, 'push');
    await does(laptop, alices, 'fetch');
    ok(await own, 'the switch');
    assert.equal(await runnerOf(alices), laptop);

    // To another agent: the first machine that takes its work, unless the person names one.
    const { id: site } = await db.workspace.create({ data: { ownerId: harbor, runnerId: lab, name: 'site', enabled: true, workDir: '/srv/lab/site' } });
    for (const [position, runnerId, personId] of [[0, laptop, alice.userId], [1, lab, null]] as const) {
      await db.workspaceMachine.create({ data: { ownerId: harbor, workspaceId: site, runnerId, personId, position, workDir: '/srv/site' } });
    }
    const target = (await panel(blair, blairs)).targets.find((w: { workspaceId: string }) => toUuid(w.workspaceId) === site);
    assert.deepEqual([toUuid(target.runnerId), target.reason], [lab, null]);
    assert.equal(refused(await move(blair, blairs, { workspaceId: site, machineId: await machineOn(laptop, site) })), CLOSED);
    ok(await move(blair, blairs, { workspaceId: site }), 'the move');
    assert.equal(await runnerOf(blairs), lab);
  });

  await t.test('(7) once its person is out of the team it is given nothing, whatever still runs', async () => {
    await press('open');
    const running = await placed(alice, { turnState: 'IN_FLIGHT' });
    assert.equal(await given(running), null);
    ok(await api(inTeam(olga), 'DELETE', `/api/account/members/${alice.userId}`), 'Alice is removed');
    assert.equal(await given(running), RUNNER_NOT_ADDED);
    assert.equal((await reclaimed(RECLAIM_COLD_CONFIG_ON_CLAIM_V1))[running], undefined);
    assert.equal(((await call(server!, 'GET', '/api/runner/tasks', tokenOf(laptop))) as Reply).status, 200, 'the runner is its person\'s own again');
  });
});
