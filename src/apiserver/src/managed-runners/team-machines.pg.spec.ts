/**
 * A Cloud Machine for each seat of a team (docs/team-design.md §6.1), from end to end: the whole application in this
 * process, its Kubernetes the in-memory one (test-support/drive-chat-cloud-app.ts), on a PostgreSQL that
 * `scripts/run-pg-spec.sh` migrates from empty:
 *
 *   bash scripts/run-pg-spec.sh src/apiserver/src/managed-runners/team-machines.pg.spec.ts
 *
 * Members ask over HTTP, each with their own sign-in. This file makes the manager's passes and is each machine: it beats
 * and claims with the credential, and as the instance, its Pod was given. What it is held to:
 *
 *   (1) a team has as many as it has seats and no more, however many ask at once, a member has one, and a viewer none;
 *   (2) a member's sessions start on theirs, whichever machine the agent has first, on their login: it is ready once they
 *       are signed in on it;
 *   (3) what another member asks for there waits with that reason, and never runs on the login that is there;
 *   (4) an admin assigns it to a member who has none, or to nobody; no one else does, and to no one from outside the team;
 *   (5) from then on the new member's sessions start there, on their login, and its browser is cleared for them;
 *   (6) its browser is its member's alone, an admin's no more than anybody's: its page, the tools of a session there, the
 *       card that clears it, and the engine sign-ins it finishes;
 *   (7) a member's Drive chats run on theirs;
 *   (8) an Update Now that is refused for the work there does not say what another member's private session is;
 *   (9) when its member leaves, is removed, closes their account or only views the team from then on, it stays the team's,
 *       disk and all, and is nobody's until an admin assigns it; a leaver is signed out there;
 *  (10) a person's own Cloud Machine is as it was;
 *  (11) a team has its first without anybody asking: at once when it is made, and from the pass when it was there before,
 *       for the owner longest in it, once, and never again after it was deleted.
 *
 * Not destructive: every row belongs to accounts this run creates.
 */
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { test } from 'node:test';

import { JwtService } from '@nestjs/jwt';
import {
  type AccountRemoveCommand, AgentProvider, BROWSER_CLEAR_V1, type CloudBrowserSignIn, DRIVE_CHAT_CWD_V1, LOGIN_CLOUD_BROWSER_V1,
  MANAGED_RUNNER_GENERATION_HEADER, MANAGED_RUNNER_INSTANCE_CAPABILITY, MANAGED_RUNNER_POD_UID_HEADER, MANAGED_RUNNER_SLEEP_CAPABILITY,
  type ManagedRunnerStatus, toUuid,
} from '@orbit/shared';
import { Prisma, type PrismaClient } from '@prisma/client';
import { Client } from 'pg';

import { call, type Reply } from '../auth/pat-test-apiserver';
import { censusFixtures, type CensusAccount } from '../auth/tenant-isolation-fixtures';
import { prismaClientFor } from '../prisma/prisma-client';
import type { PrismaService } from '../prisma/prisma.service';
import { assertCoordinatorPgUrlIsIsolated, verifyCoordinatorPgIdentity } from '../projects/coordinator-pg-test-safety';
import '../test-support/daemon-routes-over-http';
import { bootDriveChatApp, type DriveChatApp } from '../test-support/drive-chat-cloud-app';
import { homeOf, signedIn, signedInReport, slotOf } from '../test-support/runner-logins';
import type { ManagedKubeClient } from './kube-client';
import {
  bootstrapCredentialOf, GENERATION_ANNOTATION, MANAGED_RUNNER_NAME, managedPodName, managedSecretName,
} from './managed-runner-resources';
import { MANAGED_RUNNER_KUBE_CLIENT_FACTORY, MANAGED_RUNNER_RUNTIME, type ManagedRunnerRuntime } from './managed-runner-runtime';
import { ManagedRunnerService } from './managed-runner.service';

const URL = process.env.COORDINATOR_PG_URL;
const RUN = randomUUID().slice(0, 8);
const IDLE = { activeTurns: 0, backgroundJobs: 0, operations: 0, unflushedEvents: 0, idleSeconds: 1 };
const DECLARES = [
  MANAGED_RUNNER_INSTANCE_CAPABILITY, MANAGED_RUNNER_SLEEP_CAPABILITY, 'session-terminal-handoff-v1', 'source-pin/v1', 'account-sign-out/v1',
  DRIVE_CHAT_CWD_V1, BROWSER_CLEAR_V1, LOGIN_CLOUD_BROWSER_V1,
];

const NOT_SIGNED_IN = 'Not signed in to Claude Code on this runner. A session runs only on a login of the member who asked for it, never on '
  + "another member's. It starts once they sign in on the runner's page, or with one of the team's keys.";
const SEATS_TAKEN = 'Every seat of this team has its Cloud Machine already. An admin can assign one of them to you.';

type Beat = { clearBrowserProfile?: boolean; accountRemoveRequest?: AccountRemoveCommand; cloudBrowserSignIns?: CloudBrowserSignIn[] };

test('a team has a Cloud Machine for each of its seats, and each is one member’s', { skip: !URL, concurrency: 1, timeout: 300_000 }, async (t) => {
  const url = URL!;
  assertCoordinatorPgUrlIsIsolated(url);
  const sql = new Client({ connectionString: url, connectionTimeoutMillis: 5_000 });
  await sql.connect();
  const db: PrismaClient = prismaClientFor(url);
  let booted: DriveChatApp | undefined;
  t.after(async () => {
    await booted?.close();
    await db.$disconnect().catch(() => undefined);
    await sql.end().catch(() => undefined);
  });
  await verifyCoordinatorPgIdentity(sql);
  const secret = `team-machines-${randomUUID()}`;
  booted = await bootDriveChatApp({
    // Beside this file in the build folder, which every build empties.
    url, scratch: __dirname, label: 'team-machines-app', cloud: 'on', prisma: db as unknown as PrismaService,
    env: {
      JWT_SECRET: secret, PROVIDER_SECRET_KEY: secret, MODEL_CATALOG_URL: 'http://127.0.0.1:9/',
      ORBIT_MANAGED_RUNNER_BROWSER_ENABLED: 'true', ORBIT_MULTI_MACHINE_READS: 'true', ORBIT_MULTI_MACHINE_ATTACH: 'true',
    },
  });
  const { server, app } = booted;
  const { manager } = app.get<Extract<ManagedRunnerRuntime, { available: true }>>(MANAGED_RUNNER_RUNTIME, { strict: false });
  const kube = app.get<() => ManagedKubeClient>(MANAGED_RUNNER_KUBE_CLIENT_FACTORY, { strict: false })();
  const { api, ok, idOf, account, team } = censusFixtures({ run: RUN, db, sql, server, jwt: new JwtService({ secret }) });

  const people = Object.fromEntries(await Promise.all((
    ['olga', 'adam', 'alice', 'blair', 'casey', 'dana', 'vera', 'quinn'].map(async (name) => [name, await account(name, 'MEMBER')] as const)
  ))) as Record<'olga' | 'adam' | 'alice' | 'blair' | 'casey' | 'dana' | 'vera' | 'quinn', CensusAccount>;
  const harbor = await team('harbor', [
    [people.olga, 'OWNER'], [people.adam, 'ADMIN'], [people.alice, 'MEMBER'], [people.blair, 'MEMBER'], [people.casey, 'MEMBER'],
    [people.dana, 'MEMBER'], [people.vera, 'VIEWER'],
  ]);
  const quay = await team('quay', [[people.quinn, 'OWNER']]);
  const inTeam = (who: CensusAccount, accountId = harbor): CensusAccount => ({ ...who, accountId });
  const [olga, adam, alice, blair, casey, dana, vera] = [people.olga, people.adam, people.alice, people.blair, people.casey, people.dana, people.vera]
    .map((who) => inTeam(who));
  const seats = (n: number | null) => db.account.update({ where: { id: harbor }, data: { seats: n } });

  // ── The members ──────────────────────────────────────────────────────────────────────────────────────────────────

  const refused = async (reply: Promise<Reply>, status: number, code: string, said?: string) => {
    const { status: got, json, text } = await reply;
    assert.deepEqual([got, json?.code], [status, code], text);
    if (said) assert.equal(json.message, said);
  };
  const notInTeam = async (reply: Promise<Reply>, who: string) => {
    const { status: got, json } = await reply;
    assert.deepEqual([got, json.message], [404, 'nobody with that id is in this team'], who);
  };
  const ensure = (who: CensusAccount) => api(who, 'POST', '/api/managed-runner/ensure', { idempotencyKey: randomUUID() });
  const status = async (who: CensusAccount) => ok(await api(who, 'GET', '/api/managed-runner'), 'their machine').json as ManagedRunnerStatus;
  /** The runner of the machine they are told is theirs. */
  const theirs = async (who: CensusAccount) => {
    const { runnerId } = await status(who);
    return runnerId && toUuid(runnerId);
  };
  const assign = (who: CensusAccount, runnerId: string, to: CensusAccount | null) => api(who, 'PUT', `/api/runners/${runnerId}/assignee`, { userId: to && to.userId });
  interface Listed {
    id: string;
    name: string;
    displayName: string | null;
    managed: boolean;
    assignedTo?: { id: string; name: string } | null;
    teamShared?: boolean;
  }
  /** The team's Cloud Machines as somebody's list has them, first to last: whose each is. */
  const listed = async (who: CensusAccount) => (ok(await api(who, 'GET', '/api/runners'), 'the runners').json as Listed[])
    .filter(({ managed }) => managed).map(({ assignedTo }) => assignedTo && toUuid(assignedTo.id));
  const listedRows = async (who: CensusAccount) => (ok(await api(who, 'GET', '/api/runners'), 'the runners').json as Listed[])
    .filter(({ managed }) => managed);

  // ── The machines ─────────────────────────────────────────────────────────────────────────────────────────────────

  const mapping = (runnerId: string) => db.managedRunner.findUniqueOrThrow({ where: { runnerId } });
  const pass = async (runnerId: string) => manager.reconcile((await mapping(runnerId)).id);
  /** Who is signed in to Claude Code on each, as it reports it. */
  const reports = new Map<string, CensusAccount[]>();
  async function daemon(runnerId: string, method: string, path: string, body?: unknown, headers: Record<string, string> = {}): Promise<Reply> {
    const [pod, credential] = [await kube.pods.get(managedPodName(runnerId)), await kube.secrets.get(managedSecretName(runnerId))];
    return call(server, method, `/api/runner/${path}`, bootstrapCredentialOf(credential!)!, body, {
      'x-orbit-runner-capabilities': DECLARES.join(), 'x-orbit-supported-providers': Object.values(AgentProvider).join(),
      [MANAGED_RUNNER_GENERATION_HEADER]: pod!.metadata.annotations![GENERATION_ANNOTATION], [MANAGED_RUNNER_POD_UID_HEADER]: pod!.metadata.uid!, ...headers,
    });
  }
  const beat = async (runnerId: string, more: Record<string, unknown> = {}): Promise<Beat> => ok(await daemon(runnerId, 'POST', 'heartbeat', {
    status: 'ONLINE', version: '0.1.0', managedWorkload: IDLE, engines: [signedInReport('claude', (reports.get(runnerId) ?? []).map(({ userId }) => userId))], ...more,
  }), 'a beat').json;
  /** A machine somebody asked for, up and beating, and with nobody signed in on it yet. */
  async function up(runnerId: string): Promise<void> {
    for (let i = 0; i < 10 && (await mapping(runnerId)).managementState !== 'STARTING'; i += 1) await pass(runnerId);
    await beat(runnerId);
    await pass(runnerId);
  }
  async function signsIn(who: CensusAccount, runnerId: string): Promise<void> {
    await signedIn(db, runnerId, harbor, 'claude', [who.userId]);
    reports.set(runnerId, [...reports.get(runnerId) ?? [], who]);
    await beat(runnerId);
    await pass(runnerId);
  }
  async function signsOut(who: CensusAccount, runnerId: string): Promise<void> {
    await db.runnerLogin.deleteMany({ where: { runnerId, userId: who.userId } });
    reports.set(runnerId, reports.get(runnerId)!.filter((each) => each !== who));
    await beat(runnerId);
  }
  const stateOf = async (runnerId: string) => {
    const { managementState, lastError } = await mapping(runnerId);
    return managementState === 'READY' ? 'READY' : (lastError as { code?: string } | null)?.code;
  };

  // ── Their work ───────────────────────────────────────────────────────────────────────────────────────────────────

  let repo = '';
  /** Which of the agent's machines each runner is. */
  const onRunner = new Map<string, string>();
  const row = (id: string) => db.session.findUniqueOrThrow({ where: { id } });
  const asks = async (who: CensusAccount, more: Record<string, unknown> = {}): Promise<{ id: string; on: string | null }> => {
    const id = idOf(await api(who, 'POST', '/api/sessions', { prompt: 'x', workspaceId: repo, provider: 'claude', ...more }), 'a session');
    return { id, on: (await row(id)).assignedRunnerId };
  };
  /** What a machine is handed next: the session, the login it starts on, and whether it has the browser's tools. */
  async function takes(runnerId: string): Promise<{ id: string; login?: string; browser: boolean } | null> {
    const { json } = ok(await daemon(runnerId, 'GET', 'sessions/claim'), 'what is next');
    return json?.sessionId ? { id: toUuid(json.sessionId), login: json.agent.env?.CLAUDE_CONFIG_DIR, browser: json.browserEnabled === true } : null;
  }
  const over = (...ids: string[]) => db.session.updateMany({ where: { id: { in: ids } }, data: { turnState: null, deletedAt: new Date() } });
  /** A session of theirs starts on this machine without their naming one, on their own login. */
  async function startsOn(who: CensusAccount, runnerId: string): Promise<void> {
    const { id, on } = await asks(who);
    assert.equal(on, runnerId);
    assert.deepEqual(await takes(runnerId), { id, login: homeOf('claude', who.userId), browser: true });
    await over(id);
  }
  /** One they ask for on this machine waits there with the reason. */
  async function waitsOn(who: CensusAccount, runnerId: string): Promise<string> {
    const { id, on } = await asks(who, { machineId: onRunner.get(runnerId) });
    assert.equal(on, runnerId);
    for (let n = 0; n < 3; n += 1) assert.equal(await takes(runnerId), null);
    const { turnState, error, claudeAccount } = await row(id);
    assert.deepEqual([turnState, error, claudeAccount], ['QUEUED', NOT_SIGNED_IN, null]);
    return id;
  }

  let [alices, blairs, caseys] = ['', '', ''];

  await t.test('(1) a team has as many as it has seats and no more, a member has one, and a viewer none', async () => {
    await seats(2);
    assert.deepEqual([(await status(alice)).managementState, (await status(alice)).actions.canEnsure], ['NOT_PROVISIONED', true]);
    await refused(ensure(vera), 403, 'TEAM_ROLE_REQUIRED');
    assert.deepEqual([(await status(vera)).actions.canEnsure, (await status(vera)).reason?.message], [false, 'A viewer has no Cloud Machine in this team.']);

    // Asked for twice at once, a member has one.
    const twice = await Promise.all([ensure(alice), ensure(alice)]);
    assert.deepEqual(twice.map(({ status: got }) => got), [202, 202]);
    alices = (await theirs(alice))!;
    assert.deepEqual(twice.map(({ json }) => toUuid(json.runnerId)), [alices, alices]);

    // Two ask for the last seat's at once, and one of them has it.
    const last = [blair, casey];
    const both = await Promise.all(last.map(ensure));
    assert.deepEqual(both.map(({ status: got }) => got).sort(), [202, 409]);
    const [first, second] = both[0].status === 202 ? last : [...last].reverse();
    await refused(ensure(second), 409, 'MANAGED_RUNNER_SEATS_TAKEN', SEATS_TAKEN);
    const without = await status(second);
    assert.deepEqual([without.runnerId, without.actions.canEnsure, without.reason?.code, without.reason?.message], [null, false, 'MANAGED_RUNNER_SEATS_TAKEN', SEATS_TAKEN]);
    await refused(ensure(olga), 409, 'MANAGED_RUNNER_SEATS_TAKEN');

    // Each is the team's, its member's, and named after its member.
    const made = await db.managedRunner.findMany({ where: { ownerId: harbor }, orderBy: { seat: 'asc' }, include: { runner: true } });
    assert.deepEqual(made.map((each) => [each.seat, each.assignedToId, each.runner.ownerId, each.runner.displayName]), [
      [1, alice.userId, harbor, "Tenant alice's Cloud Machine"],
      [2, first.userId, harbor, `${first === blair ? 'Tenant blair' : 'Tenant casey'}'s Cloud Machine`],
    ]);

    // One seat more is one machine more.
    await seats(3);
    ok(await ensure(second), 'the third');
    await refused(ensure(adam), 409, 'MANAGED_RUNNER_SEATS_TAKEN');
    [blairs, caseys] = [(await theirs(blair))!, (await theirs(casey))!];
    assert.equal(new Set([alices, blairs, caseys]).size, 3);
    assert.equal(await db.managedRunner.count({ where: { ownerId: harbor } }), 3);
    // Where nobody has said how many seats it has, it has as many as it has members who take one: all but the viewer.
    await seats(null);
    assert.deepEqual([(await status(olga)).actions.canEnsure, (await status(vera)).actions.canEnsure], [true, false]);
    await seats(3);

    // Everybody sees whose each is, their own first.
    assert.deepEqual((await listed(blair))[0], blair.userId);
    assert.deepEqual((await listed(casey))[0], casey.userId);
    assert.deepEqual((await listed(adam)).sort(), [alice, blair, casey].map(({ userId }) => userId).sort());
  });

  await t.test('(2) their sessions start on it, and it is ready, once they are signed in on it', async () => {
    // The agent has Casey's first, and then Blair's and Alice's.
    repo = (await db.workspace.create({ data: { ownerId: harbor, runnerId: caseys, name: 'repo', enabled: true, workDir: '/srv/repo' } })).id;
    for (const [position, runnerId] of [caseys, blairs, alices].entries()) {
      onRunner.set(runnerId, (await db.workspaceMachine.create({ data: { ownerId: harbor, workspaceId: repo, runnerId, position, workDir: '/srv/repo' } })).id);
      await up(runnerId);
      assert.equal(await stateOf(runnerId), 'MODEL_UNAVAILABLE');
    }
    const [first, blairsFirst] = [await asks(alice), await asks(blair)];
    assert.deepEqual([first.on, blairsFirst.on], [alices, blairs]);
    assert.equal(await takes(alices), null);
    assert.equal((await row(first.id)).error, NOT_SIGNED_IN);

    await signsIn(blair, alices);
    assert.equal(await stateOf(alices), 'MODEL_UNAVAILABLE', "another member's login does not make it ready");
    assert.equal(await takes(alices), null);
    await signsIn(alice, alices);
    assert.deepEqual([await stateOf(alices), (await status(alice)).usable], ['READY', true]);
    assert.deepEqual(await takes(alices), { id: first.id, login: homeOf('claude', alice.userId), browser: true });
    await signsIn(blair, blairs);
    assert.deepEqual(await takes(blairs), { id: blairsFirst.id, login: homeOf('claude', blair.userId), browser: true });
    assert.deepEqual([await stateOf(caseys), (await status(casey)).reason?.code], ['MODEL_UNAVAILABLE', 'MODEL_UNAVAILABLE']);
    await over(first.id, blairsFirst.id);

    // Signed in on Blair's as well, which the agent has before it, Alice's start on Alice's all the same.
    await signsIn(alice, blairs);
    await startsOn(alice, alices);
    await signsOut(alice, blairs);
    await signsOut(blair, alices);
  });

  await t.test('(3) what another member asks for there waits with that reason, and never runs on the login that is there', async () => {
    const waiting = await waitsOn(blair, alices);
    // Not by its name either.
    const named = await asks(blair, { machineId: onRunner.get(alices), claudeAccount: slotOf(alice.userId) });
    assert.equal(await takes(alices), null);
    assert.equal((await row(named.id)).error, NOT_SIGNED_IN);
    // Alice's own goes ahead of it, and it starts once Blair is signed in there: on Blair's login, without Alice's browser.
    await startsOn(alice, alices);
    await over(named.id);
    await signsIn(blair, alices);
    assert.deepEqual(await takes(alices), { id: waiting, login: homeOf('claude', blair.userId), browser: false });
    await over(waiting);
    // It is Alice's still, and Blair's sessions start on Blair's.
    await startsOn(blair, blairs);
  });

  await t.test('(4) an admin assigns it to a member who has none, or to nobody, and no one else does', async () => {
    const before = await mapping(alices);
    for (const who of [alice, blair, vera]) await refused(assign(who, alices, dana), 403, 'TEAM_ROLE_REQUIRED');
    // As another team's admin, and in a person's own account, theirs is one that is not there.
    for (const who of [inTeam(people.quinn, quay), people.adam]) {
      const elsewhere = await assign(who, alices, null);
      assert.ok(elsewhere.status === 404 || elsewhere.status === 403, elsewhere.text);
      assert.ok(!elsewhere.text.includes('Cloud Machine 1'), elsewhere.text);
    }
    await notInTeam(assign(adam, alices, people.quinn), 'a stranger');
    await notInTeam(assign(adam, alices, { ...people.quinn, userId: randomUUID() }), 'an id of nobody');
    assert.equal((await assign(adam, randomUUID(), dana)).status, 404);
    await refused(assign(adam, alices, vera), 409, 'MANAGED_RUNNER_NOT_ELIGIBLE');
    const hasOne = await assign(adam, alices, blair);
    assert.deepEqual([hasOne.status, hasOne.json.code], [409, 'MEMBER_HAS_MACHINE'], hasOne.text);
    assert.match(hasOne.json.message, /^Tenant blair has Tenant blair's Cloud Machine already, and a member has one Cloud Machine\.$/);
    assert.deepEqual(await mapping(alices), before, 'nothing of it changed');
    assert.equal((await db.runner.findUniqueOrThrow({ where: { id: alices } })).browserClearRequestedAt, null);
  });

  await t.test("(5) from then on the new member's sessions start there, on their login, and its browser is cleared", async () => {
    const earlier = await asks(alice, { machineId: onRunner.get(alices) });
    const given = ok(await assign(adam, alices, dana), 'to Dana').json;
    assert.deepEqual([toUuid(given.id), toUuid(given.assignedTo.id)], [alices, dana.userId]);
    assert.deepEqual([await theirs(alice), await theirs(dana), (await mapping(alices)).ownerId], [null, alices, harbor]);
    assert.deepEqual([(await beat(alices)).clearBrowserProfile, (await beat(alices)).clearBrowserProfile], [true, undefined], 'once');

    // Dana's start there, and wait until Dana is signed in on it; Alice's login is there still, and for Alice alone.
    const waiting = await asks(dana);
    assert.equal(waiting.on, alices);
    assert.deepEqual(await takes(alices), { id: earlier.id, login: homeOf('claude', alice.userId), browser: false }, 'what Alice asked for there goes on');
    assert.equal(await takes(alices), null);
    assert.equal((await row(waiting.id)).error, NOT_SIGNED_IN);
    await over(earlier.id);
    await signsIn(dana, alices);
    assert.deepEqual(await takes(alices), { id: waiting.id, login: homeOf('claude', dana.userId), browser: true });
    await over(waiting.id);
    await startsOn(dana, alices);
    // Alice's start as anybody's who has none: on the first of the agent's machines they are signed in on.
    assert.equal((await asks(alice)).on, alices);
    await db.session.updateMany({ where: { ownerId: harbor }, data: { turnState: null, deletedAt: new Date() } });

    // Three seats and three machines: Alice is told to ask an admin, who takes Casey's for Alice.
    await refused(ensure(alice), 409, 'MANAGED_RUNNER_SEATS_TAKEN', SEATS_TAKEN);
    ok(await assign(olga, caseys, null), "nobody's");
    assert.deepEqual([await theirs(casey), (await mapping(caseys)).assignedToId, (await listed(adam)).includes(null)], [null, null, true]);
    ok(await assign(olga, caseys, alice), "Alice's");
    assert.equal(await theirs(alice), caseys);
    const caseySeat = (await mapping(caseys)).seat;
    const { entries } = ok(await api(adam, 'GET', '/api/account/audit-log'), "the team's log").json as { entries: Array<{ actor: { name: string }; text: string }> };
    assert.deepEqual(entries.slice(0, 3).map(({ actor, text }) => `${actor.name} ${text}`), [
      `Tenant olga assigned the runner “Cloud Machine ${caseySeat}” to Tenant alice`,
      "Tenant olga took the runner “Tenant casey's Cloud Machine” from Tenant casey",
      "Tenant adam assigned the runner “Tenant alice's Cloud Machine” to Tenant dana, in place of Tenant alice",
    ]);
    // Reassignment updated names automatically when no custom name was given.
    assert.equal((await db.runner.findUniqueOrThrow({ where: { id: alices } })).displayName, "Tenant dana's Cloud Machine");
    assert.equal((await db.runner.findUniqueOrThrow({ where: { id: caseys } })).displayName, "Tenant alice's Cloud Machine");
    [alices, caseys] = [caseys, ''];
    await signsIn(alice, alices);
    assert.equal(await stateOf(alices), 'READY');
    await startsOn(alice, alices);
  });

  await t.test("(6) its browser is its member's alone, an admin's no more than anybody's", async () => {
    await beat(alices, { browser: { running: true, viewers: 0, savedLogins: true } });
    const page = (who: CensusAccount) => api(who, 'GET', `/api/runners/${alices}/browser`);
    assert.equal(ok(await page(alice), 'its page').json.state, 'RUNNING');
    const clear = (who: CensusAccount) => api(who, 'POST', `/api/runners/${alices}/browser/clear`);
    for (const who of [blair, adam, olga]) assert.deepEqual([(await page(who)).status, (await clear(who)).status], [404, 404]);
    assert.equal((await clear(alice)).status, 202);
    assert.equal((await beat(alices)).clearBrowserProfile, true);

    // A session that somebody else asked for there has none of its tools, and its card is about their own.
    const { id } = await asks(alice, { machineId: onRunner.get(blairs) });
    const doors = { 'x-orbit-session-id': id };
    assert.equal(toUuid(ok(await daemon(blairs, 'GET', 'browser', undefined, doors), 'the browser it is told of').json.runnerId), alices);
    const card = ok(await daemon(blairs, 'POST', `sessions/${id}/approvals`, { toolName: 'orbit_browser_clear_logins', input: {} }), 'a card').json;
    const { input } = await db.approval.findUniqueOrThrow({ where: { id: toUuid(card.id) } });
    assert.equal((input as { runnerId: string }).runnerId, alices);
    const answer = (who: CensusAccount) => api(who, 'POST', `/api/sessions/${id}/approvals/${card.id}/decision`, { behavior: 'allow' });
    await db.session.update({ where: { id }, data: { visibility: 'TEAM' } });
    await refused(answer(adam), 403, 'NOT_IN_CHARGE', "This is about the browser of another member's Cloud Machine, so only they answer.");
    ok(await answer(alice), 'Alice answers');
    ok(await daemon(blairs, 'POST', 'browser/clear', { approvalId: card.id }, doors), 'it is cleared');
    assert.deepEqual([(await beat(blairs)).clearBrowserProfile, (await beat(alices)).clearBrowserProfile], [undefined, true]);
    await over(id);

    // Blair signs in on a runner of the team's and finishes it in the browser of Blair's machine; Alice's is told nothing.
    const { id: lab } = await db.runner.create({ data: {
      ownerId: harbor, name: 'lab', tokenHash: randomUUID(), loginStatus: 'awaiting_code', loginEngine: 'claude', loginUrl: 'https://claude.ai/oauth/authorize',
      loginAt: new Date(), loginById: blair.userId,
    } });
    const inBrowser = (who: CensusAccount) => api(who, 'POST', `/api/runners/${lab}/browser/sign-in`);
    assert.equal((await inBrowser(alice)).status, 409, "it is not Alice's sign-in");
    assert.equal((await inBrowser(adam)).status, 404, 'and an admin has no machine to do it on');
    ok(await inBrowser(blair), 'in the browser');
    assert.deepEqual([(await beat(blairs)).cloudBrowserSignIns?.map(({ runnerId }) => toUuid(runnerId)), (await beat(alices)).cloudBrowserSignIns ?? []], [[lab], []]);
    const report = async (from: string) => daemon(from, 'POST', 'browser/sign-in-result', {
      runnerId: lab, attempt: (await db.runner.findUniqueOrThrow({ where: { id: lab } })).loginAt!.toISOString(), browser: 'code-taken', code: 'x',
    });
    assert.equal((await report(alices)).status, 404);
    assert.equal(ok(await report(blairs), 'signed in').json.applied, true);
  });

  await t.test("(7) a member's Drive chats run on their own", async () => {
    const chat = async (who: CensusAccount) => {
      const made = ok(await api(who, 'POST', '/api/drive/chats', { clientTurnId: randomUUID(), text: 'Sort my scans by year.' }), 'a chat').json;
      const session = await db.session.findUniqueOrThrow({ where: { id: toUuid(made.sessionId) }, include: { workspace: true } });
      return [session.assignedRunnerId, session.workspace?.runnerId, session.workspace?.systemPurpose];
    };
    assert.deepEqual([await chat(alice), await chat(blair)], [[alices, alices, 'DRIVE_CHAT'], [blairs, blairs, 'DRIVE_CHAT']]);
    const none = await api(casey, 'POST', '/api/drive/chats', { clientTurnId: randomUUID(), text: 'x' });
    assert.deepEqual([none.status, none.json.message], [409, SEATS_TAKEN]);
    await db.session.updateMany({ where: { ownerId: harbor }, data: { turnState: null, deletedAt: new Date() } });
  });

  await t.test("(8) a refused Update Now does not say what another member's private session is", async () => {
    const [mine, blairsOwn] = [await asks(alice, { machineId: onRunner.get(alices), title: 'mine' }), await asks(blair, { machineId: onRunner.get(alices), title: 'quagga' })];
    await db.session.updateMany({ where: { id: { in: [mine.id, blairsOwn.id] } }, data: { visibility: 'PRIVATE' } });
    await signsIn(blair, alices);
    const got = [await takes(alices), await takes(alices)].map((each) => each?.id).sort();
    assert.deepEqual(got, [mine.id, blairsOwn.id].sort());
    await db.managedRunner.update({ where: { runnerId: alices }, data: { imageOutdatedSince: new Date(), currentImageSha: 'b'.repeat(40) } });
    await beat(alices, { version: `managed-${'a'.repeat(40)}`, managedWorkload: { ...IDLE, activeTurns: 2 } });
    const busy = await api(alice, 'POST', '/api/managed-runner/update-now', {});
    assert.deepEqual([busy.status, busy.json.code], [409, 'MANAGED_RUNNER_BUSY'], busy.text);
    assert.deepEqual((busy.json.turns as Array<{ title: string }>).map(({ title }) => title).sort(), ["Another member's private session", 'mine']);
    assert.ok(!busy.text.includes('quagga') && !busy.text.includes(blairsOwn.id), busy.text);
    await over(mine.id, blairsOwn.id);
  });

  await t.test("(9) it stays the team's when its member goes, and is nobody's until an admin assigns it", async () => {
    /** The machine and its disk are the team's as before, and nobody's. */
    const stays = async (runnerId: string, pvcUid: string, what: string) => {
      const { ownerId, assignedToId, pvcUid: disk, managementState } = await mapping(runnerId);
      assert.deepEqual([ownerId, assignedToId, disk, managementState], [harbor, null, pvcUid, 'READY'], what);
      assert.equal((await db.runner.findUniqueOrThrow({ where: { id: runnerId } })).ownerId, harbor, what);
    };
    const left = async (runnerId: string, pvcUid: string, what: string) => {
      await stays(runnerId, pvcUid, what);
      assert.equal((await beat(runnerId)).clearBrowserProfile, true, `${what}: its browser is cleared`);
    };
    const pvcOf = async (runnerId: string) => {
      const { pvcUid } = await mapping(runnerId);
      assert.ok(pvcUid);
      return pvcUid;
    };
    const danas = (await theirs(dana))!;
    const [ofAlice, ofBlair, ofDana] = [await pvcOf(alices), await pvcOf(blairs), await pvcOf(danas)];

    ok(await api(alice, 'POST', '/api/account/leave'), 'Alice leaves');
    const told = await beat(alices);
    assert.deepEqual([told.clearBrowserProfile, told.accountRemoveRequest?.action, told.accountRemoveRequest?.account], [true, 'sign-out', slotOf(alice.userId)]);
    assert.equal(await db.runnerLogin.count({ where: { userId: alice.userId } }), 0, 'and no login in the team is Alice’s');
    await stays(alices, ofAlice, 'left');
    await notInTeam(assign(adam, alices, people.alice), 'a former member');

    ok(await api(adam, 'DELETE', `/api/account/members/${blair.userId}`), 'Blair is removed');
    await left(blairs, ofBlair, 'removed');
    ok(await api(adam, 'PATCH', `/api/account/members/${dana.userId}`, { role: 'VIEWER' }), 'Dana only views it');
    await left(danas, ofDana, 'a viewer');
    assert.deepEqual([await theirs(dana), await db.runnerLogin.count({ where: { runnerId: danas, userId: dana.userId } })], [null, 1], 'whose login is theirs to end');

    // Each is given to the next member, and their sessions start there.
    await refused(ensure(casey), 409, 'MANAGED_RUNNER_SEATS_TAKEN');
    ok(await assign(adam, alices, casey), 'to Casey');
    await signsIn(casey, alices);
    await startsOn(casey, alices);
    // And one whose member closes their account.
    ok(await api(people.casey, 'DELETE', '/api/users/me'), 'closed');
    await left(alices, ofAlice, 'closed');
  });

  await t.test("(10) a person's own Cloud Machine is as it was", async () => {
    const own = people.dana;
    ok(await ensure(own), 'their own');
    ok(await ensure(own), 'again');
    const made = await db.managedRunner.findMany({ where: { ownerId: own.userId }, include: { runner: true } });
    assert.deepEqual(made.map((each) => [each.seat, each.assignedToId, each.runner.name, each.runner.displayName]), [[1, null, MANAGED_RUNNER_NAME, null]]);
    const [{ runnerId }] = made;
    assert.equal(await theirs(own), runnerId);
    await up(runnerId);
    const [mine] = ok(await api(own, 'GET', '/api/runners'), 'their runners').json as Listed[];
    assert.deepEqual([toUuid(mine.id), 'assignedTo' in mine, 'teamShared' in mine], [runnerId, false, false]);
    ok(await api(own, 'GET', `/api/runners/${runnerId}/browser`), 'its browser');
    const notATeams = await assign(own, runnerId, null);
    assert.equal(notATeams.status, 404, notATeams.text);
    // Leaving the team takes nothing of it.
    ok(await api(inTeam(own), 'POST', '/api/account/leave'), 'Dana leaves');
    assert.deepEqual([await theirs(own), (await db.runner.findUniqueOrThrow({ where: { id: runnerId } })).browserClearRequestedAt], [runnerId, null]);
  });

  await t.test('(11) every team gets its shared Team Cloud Machine outside the seats, once, with concurrent creation safe', async () => {
    const service = app.get(ManagedRunnerService, { strict: false });
    const machinesOf = async (accountId: string) => (await db.managedRunner.findMany({
      where: { ownerId: accountId }, orderBy: { seat: 'asc' }, include: { runner: true },
    })).map((each) => [each.seat, each.teamShared, each.assignedToId, each.runner.displayName]);

    // A new team of one person: Team Cloud Machine is made at once, and the owner can still set up their own seat machine.
    const pier = idOf(await api(people.quinn, 'POST', '/api/accounts', { name: `Pier ${RUN}` }), 'a one-person team');
    assert.deepEqual(await machinesOf(pier), [[0, true, null, 'Team Cloud Machine']]);
    const quinnInPier = inTeam(people.quinn, pier);
    // GET /managed-runner keeps meaning the caller's own machine (not yet provisioned), NOT the Team Cloud Machine.
    const beforeOwn = await status(quinnInPier);
    assert.deepEqual([beforeOwn.managementState, beforeOwn.runnerId, beforeOwn.actions.canEnsure], ['NOT_PROVISIONED', null, true]);
    ok(await ensure(quinnInPier), 'owner of 1-seat team still gets their own seat machine');
    assert.deepEqual(await machinesOf(pier), [
      [0, true, null, 'Team Cloud Machine'],
      [1, false, people.quinn.userId, "Tenant quinn's Cloud Machine"],
    ]);
    assert.equal(await theirs(quinnInPier), (await db.managedRunner.findFirstOrThrow({ where: { ownerId: pier, seat: 1 } })).runnerId);

    // Existing teams (both without machines and with full seat machines like harbor): the pass gives each one Team Cloud Machine,
    // without touching existing seat machines or closed teams.
    const wharf = await team('wharf', [[people.alice, 'ADMIN'], [people.olga, 'OWNER'], [people.quinn, 'OWNER']]);
    await db.accountMember.update({ where: { accountId_userId: { accountId: wharf, userId: people.quinn.userId } }, data: { addedAt: new Date('2026-01-01T00:00:00Z') } });
    const closed = await team('closed', [[people.quinn, 'OWNER']]);
    await db.account.update({ where: { id: closed }, data: { closedAt: new Date() } });
    const harborSeatsBefore = await db.managedRunner.findMany({
      where: { ownerId: harbor, teamShared: false }, orderBy: { seat: 'asc' },
      select: { id: true, seat: true, assignedToId: true },
    });
    assert.deepEqual(await machinesOf(quay), []);

    // Concurrent teamMade + provisionTeams produce exactly one Team Cloud Machine per team.
    const [passCount] = await Promise.all([
      service.provisionTeams(),
      service.teamMade(quay, people.quinn.userId),
      service.teamMade(wharf, people.olga.userId),
      service.teamMade(harbor, people.olga.userId),
    ]);
    assert.ok(passCount >= 0);
    for (const id of [quay, wharf]) assert.deepEqual(await machinesOf(id), [[0, true, null, 'Team Cloud Machine']]);
    assert.deepEqual(await machinesOf(closed), [], 'none for a closed team');
    // Harbor had 3 seat machines on 3 seats: still gets its Team Cloud Machine without disturbing any seat machine.
    const harborTeamMachine = await db.managedRunner.findFirstOrThrow({ where: { ownerId: harbor, teamShared: true }, include: { runner: true } });
    assert.deepEqual([harborTeamMachine.seat, harborTeamMachine.assignedToId, harborTeamMachine.runner.displayName], [0, null, 'Team Cloud Machine']);
    const harborSeatsAfter = await db.managedRunner.findMany({
      where: { ownerId: harbor, teamShared: false }, orderBy: { seat: 'asc' },
      select: { id: true, seat: true, assignedToId: true },
    });
    assert.deepEqual(harborSeatsAfter, harborSeatsBefore, 'existing seat machines are untouched');

    // Seat counting: a team with N=2 seats and a Team Cloud Machine can still give 2 members their own machines, and refuses the 3rd.
    await db.account.update({ where: { id: wharf }, data: { seats: 2 } });
    ok(await ensure(inTeam(people.olga, wharf)), "Olga's own");
    ok(await ensure(inTeam(people.quinn, wharf)), "Quinn's own");
    await refused(ensure(inTeam(people.alice, wharf)), 409, 'MANAGED_RUNNER_SEATS_TAKEN', SEATS_TAKEN);

    // Deleted Team Cloud Machine is never made again.
    await db.managedRunner.updateMany({ where: { ownerId: quay, teamShared: true }, data: { desiredState: 'DELETED', managementState: 'DELETED' } });
    assert.equal(await service.provisionTeams(), 0);
    assert.equal((await machinesOf(quay)).length, 1);
  });

  await t.test('(12) Team Cloud Machine roles, names, custom-name preservation, and list/page ordering', async () => {
    const teamRow = await db.managedRunner.findFirstOrThrow({ where: { ownerId: harbor, teamShared: true } });
    const teamRunnerId = teamRow.runnerId;
    await up(teamRunnerId);
    // Give harbor a team API key or mark READY directly so we can exercise READY -> sleep -> wake -> update-now -> retry.
    await db.managedRunner.update({ where: { id: teamRow.id }, data: { managementState: 'READY', desiredState: 'RUNNING', lastError: Prisma.DbNull } });

    // Re-add Alice as MEMBER in harbor (Alice left in (9)) and give Olga her own seat machine (assign unassigned seat).
    const berth = await team('berth', [
      [people.olga, 'OWNER'], [people.adam, 'ADMIN'], [people.alice, 'MEMBER'], [people.blair, 'MEMBER'], [people.vera, 'VIEWER'],
    ]);
    await db.account.update({ where: { id: berth }, data: { seats: 2 } });
    const [bOlga, bAdam, bAlice, bBlair, bVera] = [people.olga, people.adam, people.alice, people.blair, people.vera].map((who) => inTeam(who, berth));
    const service = app.get(ManagedRunnerService, { strict: false });
    await service.teamMade(berth, people.olga.userId);
    const berthTeam = await db.managedRunner.findFirstOrThrow({ where: { ownerId: berth, teamShared: true } });
    const berthTeamId = berthTeam.runnerId;

    // Create two seat machines (Alice's and Blair's) + a self-managed runner so we can check list order and names.
    ok(await ensure(bAlice), "Alice's seat machine");
    ok(await ensure(bBlair), "Blair's seat machine");
    const bAliceId = (await theirs(bAlice))!;
    const bBlairId = (await theirs(bBlair))!;
    await db.runner.create({ data: { ownerId: berth, name: 'berth-build', tokenHash: randomUUID(), status: 'ONLINE' } });

    // Runner list & page: `teamShared` field, names, and order (own first -> Team Cloud Machine -> others).
    const asAlice = await listedRows(bAlice);
    assert.deepEqual(
      asAlice.map((r) => [toUuid(r.id), r.displayName, r.teamShared, r.assignedTo && toUuid(r.assignedTo.id)]),
      [
        [bAliceId, "Tenant alice's Cloud Machine", false, bAlice.userId],
        [berthTeamId, 'Team Cloud Machine', true, null],
        [bBlairId, "Tenant blair's Cloud Machine", false, bBlair.userId],
      ],
    );
    // For a reader without their own machine (Adam), Team Cloud Machine comes first.
    const asAdam = await listedRows(bAdam);
    assert.deepEqual([toUuid(asAdam[0].id), asAdam[0].teamShared, asAdam[0].displayName], [berthTeamId, true, 'Team Cloud Machine']);
    const teamPage = ok(await api(bAlice, 'GET', `/api/runners/${berthTeamId}`), 'Team Cloud Machine page').json as Listed;
    assert.deepEqual([teamPage.teamShared, teamPage.assignedTo, teamPage.displayName], [true, null, 'Team Cloud Machine']);

    // Custom name stays across reassignment & unassignment; clearing returns to dynamic name.
    ok(await api(bAdam, 'PATCH', `/api/runners/${bBlairId}`, { displayName: 'Blair Rig' }), 'admin gives custom name');
    ok(await assign(bAdam, bBlairId, null), 'unassign custom-named machine');
    assert.equal(ok(await api(bAdam, 'GET', `/api/runners/${bBlairId}`), 'after unassign').json.displayName, 'Blair Rig');
    ok(await assign(bAdam, bBlairId, bOlga), 'reassign custom-named machine');
    assert.equal(ok(await api(bAdam, 'GET', `/api/runners/${bBlairId}`), 'after reassign').json.displayName, 'Blair Rig');
    ok(await api(bAdam, 'PATCH', `/api/runners/${bBlairId}`, { displayName: '' }), 'clear custom name');
    assert.equal(ok(await api(bAdam, 'GET', `/api/runners/${bBlairId}`), 'back to member name').json.displayName, "Tenant olga's Cloud Machine");
    ok(await assign(bAdam, bBlairId, null), 'unassign default-named machine');
    assert.equal(ok(await api(bAdam, 'GET', `/api/runners/${bBlairId}`), 'back to Cloud Machine N').json.displayName, 'Cloud Machine 2');

    // Assigning the Team Cloud Machine is refused with 409 for ADMIN/OWNER (and 403 for MEMBER/VIEWER).
    await refused(assign(bAdam, berthTeamId, bOlga), 409, 'TEAM_CLOUD_MACHINE_NOT_ASSIGNABLE');
    await refused(assign(bOlga, berthTeamId, null), 409, 'TEAM_CLOUD_MACHINE_NOT_ASSIGNABLE');
    await refused(assign(bAlice, berthTeamId, bAlice), 403, 'TEAM_ROLE_REQUIRED');

    // Bring Team Cloud Machine up and READY for role checks.
    await up(berthTeamId);
    await db.managedRunner.update({ where: { id: berthTeam.id }, data: { managementState: 'READY', desiredState: 'RUNNING', lastError: Prisma.DbNull } });
    await beat(berthTeamId);

    // GET /runners/:id/managed reflects role-gated actions and isolates across accounts.
    const adminRead = ok(await api(bAdam, 'GET', `/api/runners/${berthTeamId}/managed`), 'admin status').json as ManagedRunnerStatus;
    const memberRead = ok(await api(bAlice, 'GET', `/api/runners/${berthTeamId}/managed`), 'member status').json as ManagedRunnerStatus;
    const viewerRead = ok(await api(bVera, 'GET', `/api/runners/${berthTeamId}/managed`), 'viewer status').json as ManagedRunnerStatus;
    assert.deepEqual([adminRead.actions.canSleep, memberRead.actions.canSleep, viewerRead.actions.canSleep], [true, false, false]);
    assert.equal((await api(inTeam(people.quinn, quay), 'GET', `/api/runners/${berthTeamId}/managed`)).status, 404);
    assert.equal((await api(people.adam, 'GET', `/api/runners/${berthTeamId}/managed`)).status, 404);
    // Cross-account write is 404.
    assert.equal((await api(inTeam(people.quinn, quay), 'POST', `/api/runners/${berthTeamId}/managed/wake`, { idempotencyKey: randomUUID() })).status, 404);

    // MEMBER cannot rename, sleep, update, retry, or delete the Team Cloud Machine; VIEWER cannot wake either.
    await refused(api(bAlice, 'PATCH', `/api/runners/${berthTeamId}`, { displayName: 'Nope' }), 403, 'TEAM_ROLE_REQUIRED');
    await refused(api(bAlice, 'POST', `/api/runners/${berthTeamId}/managed/sleep`, { idempotencyKey: randomUUID(), revision: adminRead.revision }), 403, 'TEAM_ROLE_REQUIRED');
    await refused(api(bAlice, 'POST', `/api/runners/${berthTeamId}/managed/update-now`, {}), 403, 'TEAM_ROLE_REQUIRED');
    await refused(api(bAlice, 'POST', `/api/runners/${berthTeamId}/managed/retry`, { idempotencyKey: randomUUID(), revision: adminRead.revision }), 403, 'TEAM_ROLE_REQUIRED');
    await refused(api(bAlice, 'POST', `/api/runners/${berthTeamId}/managed/delete`, { idempotencyKey: randomUUID(), revision: adminRead.revision }), 403, 'TEAM_ROLE_REQUIRED');
    await refused(api(bAlice, 'DELETE', `/api/runners/${berthTeamId}`), 403, 'TEAM_ROLE_REQUIRED');
    await refused(api(bVera, 'POST', `/api/runners/${berthTeamId}/managed/wake`, { idempotencyKey: randomUUID() }), 403, 'TEAM_ROLE_REQUIRED');

    // ADMIN CAN rename, update-now, sleep, retry, and passes role gate on delete.
    ok(await api(bAdam, 'PATCH', `/api/runners/${berthTeamId}`, { displayName: 'Berth Shared' }), 'admin renames');
    assert.equal(ok(await api(bAlice, 'GET', `/api/runners/${berthTeamId}`), 'renamed').json.displayName, 'Berth Shared');
    ok(await api(bAdam, 'PATCH', `/api/runners/${berthTeamId}`, { displayName: '' }), 'admin resets name');
    assert.equal(ok(await api(bAlice, 'GET', `/api/runners/${berthTeamId}`), 'default name back').json.displayName, 'Team Cloud Machine');

    // ADMIN can Update Now on an outdated Team Cloud Machine.
    await db.managedRunner.update({ where: { id: berthTeam.id }, data: { imageOutdatedSince: new Date(), currentImageSha: 'c'.repeat(40) } });
    await beat(berthTeamId, { version: `managed-${'a'.repeat(40)}`, managedWorkload: IDLE });
    const updated = ok(await api(bAdam, 'POST', `/api/runners/${berthTeamId}/managed/update-now`, {}), 'admin update-now').json as ManagedRunnerStatus;
    assert.equal(updated.update?.phase, 'updating');
    await db.managedRunner.update({ where: { id: berthTeam.id }, data: { updateRequestedAt: null, imageOutdatedSince: null, currentImageSha: null } });

    // ADMIN passes role check on delete (reaches managed runner delete refusal rather than 403).
    await refused(api(bAdam, 'POST', `/api/runners/${berthTeamId}/managed/delete`, { idempotencyKey: randomUUID(), revision: updated.revision }), 409, 'MANAGED_RUNNER_TRANSITION_REFUSED');
    await refused(api(bAdam, 'DELETE', `/api/runners/${berthTeamId}`), 409, 'MANAGED_RUNNER_DELETE_REFUSED');

    // ADMIN can sleep it.
    const latest = await mapping(berthTeamId);
    const slept = ok(await api(bAdam, 'POST', `/api/runners/${berthTeamId}/managed/sleep`, { idempotencyKey: randomUUID(), revision: latest.revision }), 'admin sleeps').json as ManagedRunnerStatus;
    assert.equal(slept.desiredState, 'SLEEPING');

    // Simulate SLEEPING: MEMBER can wake it by hand!
    await db.managedRunner.update({ where: { id: berthTeam.id }, data: { managementState: 'SLEEPING', desiredState: 'SLEEPING' } });
    const memberSleeping = ok(await api(bAlice, 'GET', `/api/runners/${berthTeamId}/managed`), 'member sleeping status').json as ManagedRunnerStatus;
    assert.deepEqual([memberSleeping.actions.canWake, memberSleeping.actions.canSleep], [true, false]);
    const woken = ok(await api(bAlice, 'POST', `/api/runners/${berthTeamId}/managed/wake`, { idempotencyKey: randomUUID() }), 'member wakes by hand').json as ManagedRunnerStatus;
    assert.equal(woken.desiredState, 'RUNNING');

    // Work wakes a sleeping Team Cloud Machine whoever asked (a MEMBER queueing a session on it).
    await db.managedRunner.update({ where: { id: berthTeam.id }, data: { managementState: 'SLEEPING', desiredState: 'SLEEPING' } });
    const berthWs = await db.workspace.create({ data: { ownerId: berth, runnerId: berthTeamId, name: 'berth-repo', enabled: true, workDir: '/srv/berth' } });
    await db.workspaceMachine.create({ data: { ownerId: berth, workspaceId: berthWs.id, runnerId: berthTeamId, position: 0, workDir: '/srv/berth' } });
    ok(await api(bAlice, 'POST', '/api/sessions', { prompt: 'wake team machine', workspaceId: berthWs.id, provider: 'claude' }), 'member session wakes team machine');
    assert.equal((await mapping(berthTeamId)).desiredState, 'RUNNING', 'work from member woke sleeping Team Cloud Machine');

    // FAILED retryable: MEMBER is refused 403, ADMIN retries successfully!
    const beforeFail = await mapping(berthTeamId);
    await db.managedRunner.update({
      where: { id: berthTeam.id },
      data: { managementState: 'FAILED', desiredState: 'RUNNING', lastError: { code: 'PROVISION_FAILED', message: 'boom', retryable: true } },
    });
    const failedMember = ok(await api(bAlice, 'GET', `/api/runners/${berthTeamId}/managed`), 'member failed status').json as ManagedRunnerStatus;
    const failedAdmin = ok(await api(bAdam, 'GET', `/api/runners/${berthTeamId}/managed`), 'admin failed status').json as ManagedRunnerStatus;
    assert.deepEqual([failedMember.actions.canRetry, failedAdmin.actions.canRetry], [false, true]);
    await refused(api(bAlice, 'POST', `/api/runners/${berthTeamId}/managed/retry`, { idempotencyKey: randomUUID(), revision: beforeFail.revision }), 403, 'TEAM_ROLE_REQUIRED');
    const retried = ok(await api(bAdam, 'POST', `/api/runners/${berthTeamId}/managed/retry`, { idempotencyKey: randomUUID(), revision: beforeFail.revision }), 'admin retries').json as ManagedRunnerStatus;
    assert.equal(retried.managementState, 'REQUESTED');

    // /runners/:id/managed* answers for the Team Cloud Machine ONLY:
    // an ADMIN and an OWNER are refused GET and every write on another member's seat machine (bAliceId)
    // and on an unassigned seat machine (bBlairId, nobody's), leaving each row unchanged.
    await up(bAliceId);
    await db.managedRunner.update({
      where: { runnerId: bAliceId },
      data: { managementState: 'READY', desiredState: 'RUNNING', lastError: Prisma.DbNull, imageOutdatedSince: new Date(), currentImageSha: 'd'.repeat(40) },
    });
    await beat(bAliceId, { version: `managed-${'a'.repeat(40)}`, managedWorkload: IDLE });
    for (const [label, seatRunnerId] of [['another member\'s seat machine', bAliceId], ['nobody\'s seat machine', bBlairId]] as const) {
      const beforeSeat = await mapping(seatRunnerId);
      for (const actor of [bAdam, bOlga]) {
        await refused(api(actor, 'GET', `/api/runners/${seatRunnerId}/managed`), 404, 'MANAGED_RUNNER_NOT_FOUND');
        await refused(api(actor, 'POST', `/api/runners/${seatRunnerId}/managed/wake`, { idempotencyKey: randomUUID() }), 404, 'MANAGED_RUNNER_NOT_FOUND');
        await refused(api(actor, 'POST', `/api/runners/${seatRunnerId}/managed/sleep`, { idempotencyKey: randomUUID(), revision: beforeSeat.revision }), 404, 'MANAGED_RUNNER_NOT_FOUND');
        await refused(api(actor, 'POST', `/api/runners/${seatRunnerId}/managed/retry`, { idempotencyKey: randomUUID(), revision: beforeSeat.revision }), 404, 'MANAGED_RUNNER_NOT_FOUND');
        await refused(api(actor, 'POST', `/api/runners/${seatRunnerId}/managed/update-now`, { interruptTurns: true }), 404, 'MANAGED_RUNNER_NOT_FOUND');
        await refused(api(actor, 'POST', `/api/runners/${seatRunnerId}/managed/delete`, { idempotencyKey: randomUUID(), revision: beforeSeat.revision }), 404, 'MANAGED_RUNNER_NOT_FOUND');
      }
      assert.deepEqual(await mapping(seatRunnerId), beforeSeat, `${label} row is unchanged`);
    }
    // Even its own member gets 404 on /runners/:id/managed*, and keeps operating their own via /managed-runner.
    await refused(api(bAlice, 'GET', `/api/runners/${bAliceId}/managed`), 404, 'MANAGED_RUNNER_NOT_FOUND');
    await refused(api(bAlice, 'POST', `/api/runners/${bAliceId}/managed/wake`, { idempotencyKey: randomUUID() }), 404, 'MANAGED_RUNNER_NOT_FOUND');
    const aliceOwn = await status(bAlice);
    assert.equal(toUuid(aliceOwn.runnerId!), bAliceId);
    const aliceSlept = ok(await api(bAlice, 'POST', '/api/managed-runner/sleep', { idempotencyKey: randomUUID(), revision: aliceOwn.revision }), 'member sleeps own via /managed-runner').json as ManagedRunnerStatus;
    assert.equal(aliceSlept.desiredState, 'SLEEPING');
    // Renaming a seat machine through PATCH /runners/:id stays an ADMIN's.
    await refused(api(bAlice, 'PATCH', `/api/runners/${bAliceId}`, { displayName: 'Self Rename' }), 403, 'TEAM_ROLE_REQUIRED');
    ok(await api(bAdam, 'PATCH', `/api/runners/${bAliceId}`, { displayName: 'Admin Renamed Seat' }), 'admin still renames seat machine');
  });
});
