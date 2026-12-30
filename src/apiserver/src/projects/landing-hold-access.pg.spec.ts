/**
 * Who may ask for a hold, approve, decline, extend and release one, and use Merge now during it (docs/landing-hold-design.md §5), over HTTP to the
 * production apiserver, in a personal account and in a team: each door is taken by those the table names and refused to
 * everybody else, with nothing written. Beside them, what the owner's card says (§6 A): its figures against rows whose
 * figures are known, and the other card once one of two requests for a branch is approved.
 *
 *   bash scripts/run-pg-spec.sh src/apiserver/src/projects/landing-hold-access.pg.spec.ts
 *
 * What a hold does once it is held is landing-hold.pg.spec.ts's; what people are told, landing-hold-notices.pg.spec.ts's.
 * Not destructive: every row belongs to a user this run creates.
 */
import assert from 'node:assert/strict';
import { randomBytes, randomUUID } from 'node:crypto';
import { test } from 'node:test';

import { JwtService } from '@nestjs/jwt';
import { SESSION_MERGE_BESIDE_TURN_V1, SESSION_MERGE_RECOVERY_V1, toUuid, type LandingHoldDto, type LandingHoldLineDto, type LandingHoldSubject, type MergeFirstResponse } from '@orbit/shared';
import type { PrismaClient } from '@prisma/client';
import { Client } from 'pg';

import { PAT_SCOPES, PatService } from '../auth/pat.service';
import { call, startApiserver, type Apiserver, type Reply } from '../auth/pat-test-apiserver';
import { TEAM_ROLE_REQUIRED } from '../auth/team-role';
import { WRITE_TRAP, censusFixtures, headersOf, runnerTokenOf, takeSingletonSweeps, type CensusAccount } from '../auth/tenant-isolation-fixtures';
import { NOT_IN_CHARGE } from '../auth/work-decisions';
import { prismaClientFor } from '../prisma/prisma-client';
import type { PrismaService } from '../prisma/prisma.service';
import { landingHoldWorld } from '../test-support/landing-hold-world';
import { assertCoordinatorPgUrlIsIsolated, verifyCoordinatorPgIdentity } from './coordinator-pg-test-safety';
import { LANDING_HOLD_COORDINATOR_ONLY, LANDING_HOLD_OWNER_CHANNEL_ONLY } from './landing-hold.service';

const URL = process.env.COORDINATOR_PG_URL;
const RUN = randomUUID().slice(0, 8);
const sha = () => randomBytes(20).toString('hex');
const minutesAgo = (count: number) => new Date(Date.now() - count * 60_000);

/** The repositories holds are switched on for: each landing takes the next, so that no two share a branch by accident. */
const REPOS = Array.from({ length: 60 }, (_, n) => `https://github.com/acme/hold-access-${RUN}-${n}`);

interface Landing { projectId: string; candidateId: string; codebaseId: string; coordinatorId: string; title: string }
/** One request: who sends it, and how. */
interface Caller { name: string; send(method: string, path: string, body?: unknown): Promise<Reply> }

test('a hold is asked for, approved, extended and released by those who may, and by nobody else', { skip: !URL, concurrency: 1, timeout: 600_000 }, async (t) => {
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
  const jwtSecret = `hold-access-${randomUUID()}`;
  server = await startApiserver(url, jwtSecret, {
    MODEL_CATALOG_URL: 'http://127.0.0.1:9/', ORBIT_LANDING_HOLD_REPOS: REPOS.join(','),
    // The minute's pass writes candidates and holds on a timer; what a refused caller wrote must be theirs alone.
    ORBIT_DISABLE_LANDING_REAPER: '1',
  });
  const { account, team, runner, workspace, session } = censusFixtures({ run: RUN, db, sql, server, jwt: new JwtService({ secret: jwtSecret }) });
  await takeSingletonSweeps(sql, db);
  const pats = new PatService(db as unknown as PrismaService);

  // ── Callers ────────────────────────────────────────────────────────────────────────────────────

  const person = (name: string, who: CensusAccount, extra: Record<string, string> = {}): Caller => ({
    name, send: (method, path, body) => call(server!, method, `/api${path}`, undefined, body, { ...headersOf(who), ...extra }),
  });
  const token = async (name: string, who: CensusAccount): Promise<Caller> => {
    const issued = await pats.issue(who.userId, { name, scopes: [...PAT_SCOPES], expiresInDays: 30, createdVia: 'WEB' });
    return { name, send: (method, path, body) => call(server!, method, `/api${path}`, undefined, body, { ...headersOf(who), authorization: `Bearer ${issued.token}` }) };
  };
  /** An agent: the runner's credential, and the session it names. */
  const agent = (name: string, runnerId: string, sessionId?: string): Caller => ({
    name, send: (method, path, body) => call(server!, method, `/api/runner${path}`, runnerTokenOf(runnerId, RUN), body,
      sessionId ? { 'x-orbit-session-id': sessionId, 'x-orbit-caller-session': sessionId } : {}),
  });
  /** The runner's credential on a person's own door. */
  const runnerAsPerson = (name: string, runnerId: string, sessionId: string): Caller => ({
    name, send: (method, path, body) => call(server!, method, `/api${path}`, runnerTokenOf(runnerId, RUN), body, { 'x-orbit-session-id': sessionId }),
  });

  // ── Landings ───────────────────────────────────────────────────────────────────────────────────

  let nextRepo = 0;
  const newRepo = () => REPOS[nextRepo++]!;
  const place = async (ownerId: string) => {
    const runnerId = await runner(ownerId, `hold-${ownerId.slice(0, 8)}`);
    return { ownerId, runnerId, workspaceId: await workspace(ownerId, runnerId, 'hold') };
  };
  type Place = Awaited<ReturnType<typeof place>>;

  /** One more round in this project, in a state that says the owner has not been asked anything. */
  async function round(at: Place, projectId: string, codebaseId: string, data: object = {}): Promise<{ id: string; landingId: string }> {
    const { id: landingId } = await db.projectLanding.create({ data: {
      id: randomUUID(), projectId, ownerId: at.ownerId, codebaseId, subject: 'CANDIDATE',
      sessionId: await session(at.ownerId, at.workspaceId, at.runnerId, 'a landing', personOfPlace.get(at.ownerId)),
    } });
    const { id } = await db.projectLandingCandidate.create({ data: {
      projectId, ownerId: at.ownerId, codebaseId, landingId, serialKey: `hold-access:${landingId}`, policyRevision: 1,
      upstreamRef: 'refs/heads/main', state: 'VERIFYING', ...data,
    } });
    return { id, landingId };
  }
  const personOfPlace = new Map<string, string>();

  /** A landing that is being checked, in a project of `who`'s with a coordinator of its own. */
  async function landing(at: Place, who: CensusAccount, over: { repo?: string; visibility?: 'PRIVATE' | 'TEAM'; data?: object } = {}): Promise<Landing> {
    personOfPlace.set(at.ownerId, who.userId);
    const title = `landing ${randomUUID().slice(0, 8)}`;
    const coordinatorId = await session(at.ownerId, at.workspaceId, at.runnerId, `coordinates ${title}`, who.userId);
    const { id: projectId } = await db.project.create({ data: {
      ownerId: at.ownerId, title, coordinatorWorkspaceId: at.workspaceId, coordinatorSessionId: coordinatorId, requestedById: who.userId,
      ...(at.ownerId === who.userId ? {} : { visibility: over.visibility ?? 'TEAM' }),
    } });
    const { id: codebaseId } = await db.projectCodebase.create({ data: {
      ownerId: at.ownerId, projectId, canonicalRepoUrl: over.repo ?? newRepo(), upstreamRef: 'refs/heads/main', integrationRef: 'refs/heads/main',
      refAuthority: 'REMOTE', remoteName: 'origin', integrationRefSource: 'EXPLICIT', integrationStartedAt: new Date(),
    } });
    const { id: candidateId } = await round(at, projectId, codebaseId, over.data);
    return { projectId, candidateId, codebaseId, coordinatorId, title };
  }

  const ofLanding = (l: Landing) => `/projects/${l.projectId}/landings/${l.candidateId}/hold`;
  const ofHold = (id: string) => `/landing-holds/${id}`;
  const took = (reply: Reply): LandingHoldDto => {
    assert.equal(reply.status, 200, reply.text);
    return { ...reply.json, id: toUuid(reply.json.id) };
  };
  const rowOf = (id: string) => db.landingHold.findUniqueOrThrow({ where: { id } });

  // ── The people ─────────────────────────────────────────────────────────────────────────────────

  const solo = await account('solo', 'MEMBER');
  const stranger = await account('stranger', 'MEMBER');
  const people = { owner: await account('owner', 'MEMBER'), admin: await account('admin', 'MEMBER'), lead: await account('lead', 'MEMBER'), member: await account('member', 'MEMBER'), viewer: await account('viewer', 'MEMBER') };
  const teamId = await team('hold', [[people.owner, 'OWNER'], [people.admin, 'ADMIN'], [people.lead, 'MEMBER'], [people.member, 'MEMBER'], [people.viewer, 'VIEWER']]);
  const [ownerOf, adminOf, leadOf, memberOf, viewerOf] = Object.values(people).map((who): CensusAccount => ({ ...who, accountId: teamId }));
  const own = await place(solo.userId);
  const shared = await place(teamId);
  const strangers = await place(stranger.userId);

  const [owner, admin, lead, member, viewer] = [
    person('the OWNER', ownerOf!), person('an ADMIN', adminOf!), person('the responsible MEMBER', leadOf!), person('another MEMBER', memberOf!), person('a VIEWER', viewerOf!),
  ];
  const outsider = person('somebody in no team', stranger);
  const intruder = person('somebody who names a team they are not in', { ...stranger, accountId: teamId });
  const [ownerToken, adminToken] = [await token('a token of the OWNER', ownerOf!), await token('a token of an ADMIN', adminOf!)];
  const me = person('the person', solo);
  const myToken = await token('a token of theirs', solo);

  await sql.query(WRITE_TRAP);
  const mark = async (): Promise<string> => (await sql.query(`SELECT coalesce(max("seq"), 0)::text AS "seq" FROM "tenant_census_write"`)).rows[0].seq;
  const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

  type Refusal = [caller: Caller, method: string, path: string, status: number, code?: string, body?: unknown];
  /**
   * Each is refused as it says, and none of them writes a row in any table. Two things a token's request leaves are not
   * its doing: when the token was last used, and the audit line that says it was refused.
   */
  async function refused(asks: Refusal[]): Promise<void> {
    // What was set going before may still be writing: until nothing has for two seconds.
    let since = await mark();
    for (let quiet = 0; quiet < 2;) {
      await sleep(1_000);
      const now = await mark();
      quiet = now === since ? quiet + 1 : 0;
      since = now;
    }
    const wrong: string[] = [];
    for (const [caller, method, path, status, code, body] of asks) {
      const reply = await caller.send(method, path, body);
      if (reply.status !== status || (code && reply.json?.code !== code)) wrong.push(`${caller.name}, ${method} ${path}: ${reply.status} ${reply.text.slice(0, 200)}`);
    }
    await sleep(1_000);
    const { rows } = await sql.query(`SELECT "tbl", "op", "row"::text FROM "tenant_census_write" WHERE "seq" > $1 
      AND "tbl" <> 'personal_access_token' AND NOT ("tbl" = 'activity' AND "row"->>'type' = 'pat.request.denied')`, [since]);
    assert.deepEqual({ wrong, written: rows.map((row) => `${row.op} ${row.tbl} ${row.row.slice(0, 200)}`) }, { wrong: [], written: [] });
  }

  // ── A personal account ─────────────────────────────────────────────────────────────────────────

  await t.test('in a personal account its owner decides, and no token, session or other person does', async () => {
    const l = await landing(own, solo);
    const actsForSession = person('a login that acts for a session', solo, { 'x-orbit-session-id': l.coordinatorId });
    const coordinator = agent('the coordinator', own.runnerId, l.coordinatorId);
    const asRunner = runnerAsPerson('the runner on the person\'s door', own.runnerId, l.coordinatorId);
    const other = agent('another session of the runner', own.runnerId, await session(own.ownerId, own.workspaceId, own.runnerId, 'other work'));
    const foreign = agent('a runner of another account', strangers.runnerId, l.coordinatorId);

    await refused([
      [myToken, 'POST', ofLanding(l), 403], [actsForSession, 'POST', ofLanding(l), 403, LANDING_HOLD_OWNER_CHANNEL_ONLY],
      [asRunner, 'POST', ofLanding(l), 401], [outsider, 'POST', ofLanding(l), 404],
      [actsForSession, 'POST', `${ofLanding(l)}/request`, 403, LANDING_HOLD_OWNER_CHANNEL_ONLY], [outsider, 'POST', `${ofLanding(l)}/request`, 404],
      [other, 'POST', `${ofLanding(l)}/request`, 403, LANDING_HOLD_COORDINATOR_ONLY],
      [agent('a runner that names no session', own.runnerId), 'POST', `${ofLanding(l)}/request`, 403, LANDING_HOLD_COORDINATOR_ONLY],
      [foreign, 'POST', `${ofLanding(l)}/request`, 404],
      // An agent has no door that starts a hold.
      [coordinator, 'POST', ofLanding(l), 404],
    ]);
    assert.equal(await db.landingHold.count({ where: { ownerId: solo.userId } }), 0);

    const asked = took(await coordinator.send('POST', `${ofLanding(l)}/request`));
    assert.deepEqual([asked.state, asked.heldUntil, asked.approvedAt, asked.actions], ['REQUESTED', null, null, { approve: false, decline: false, extend: false, release: false }]);
    assert.equal(took(await coordinator.send('POST', `${ofLanding(l)}/request`)).id, asked.id, 'asked twice, it is one request');
    const asking = await rowOf(asked.id);
    assert.deepEqual([asking.requestedBySessionId, asking.requestedById], [l.coordinatorId, null]);

    const at = ofHold(asked.id);
    const everyDoor = ['approve', 'decline', 'extend', 'release'];
    await refused([
      ...everyDoor.flatMap((door): Refusal[] => [
        [myToken, 'POST', `${at}/${door}`, 403], [actsForSession, 'POST', `${at}/${door}`, 403, LANDING_HOLD_OWNER_CHANNEL_ONLY],
        [asRunner, 'POST', `${at}/${door}`, 401], [outsider, 'POST', `${at}/${door}`, 404],
      ]),
      ...['approve', 'decline', 'extend'].map((door): Refusal => [coordinator, 'POST', `${at}/${door}`, 404]),
      // Nothing is held, so there is nothing to extend or release: a request does not hold the branch.
      [me, 'POST', `${at}/extend`, 409, 'LANDING_HOLD_OUTDATED'], [me, 'POST', `${at}/release`, 409, 'LANDING_HOLD_OUTDATED'],
      ...[0, 181, 45.5, '60'].map((limitMinutes): Refusal => [me, 'POST', `${at}/approve`, 400, undefined, { limitMinutes }]),
    ]);

    const held = took(await me.send('POST', `${at}/approve`, { limitMinutes: 180 }));
    assert.deepEqual([held.state, held.actions], ['HELD', { approve: false, decline: false, extend: true, release: true }]);
    assert.equal(Date.parse(held.heldUntil!) - Date.parse(held.heldAt!), 180 * 60_000, 'the limit the owner chose');
    assert.equal((await rowOf(held.id)).approvedById, solo.userId);

    await refused([
      [myToken, 'POST', `${at}/extend`, 403], [coordinator, 'POST', `${at}/extend`, 404], [other, 'POST', `${at}/release`, 403, LANDING_HOLD_COORDINATOR_ONLY],
      [foreign, 'POST', `${at}/release`, 404], [me, 'POST', `${at}/extend`, 400, undefined, { minutes: 181 }],
    ]);
    const extended = took(await me.send('POST', `${at}/extend`));
    assert.equal(Date.parse(extended.heldUntil!) - Date.parse(held.heldUntil!), 30 * 60_000, 'one extension is 30 minutes');

    const released = took(await coordinator.send('POST', `${at}/release`));
    assert.deepEqual([released.state, released.outcome, released.heldUntil], ['FREE', 'RELEASED', null]);
    assert.equal((await db.projectLandingCandidate.findUniqueOrThrow({ where: { id: l.candidateId } })).state, 'VERIFYING', 'the landing goes on');

    // The owner starts one that nobody asked for, and declines one that somebody did.
    const direct = took(await me.send('POST', ofLanding(await landing(own, solo)), { limitMinutes: 45 }));
    assert.deepEqual([direct.state, Date.parse(direct.heldUntil!) - Date.parse(direct.heldAt!)], ['HELD', 45 * 60_000]);
    const mine = took(await myToken.send('POST', `${ofLanding(await landing(own, solo))}/request`));
    assert.equal(mine.state, 'REQUESTED', 'a token may ask, as a session may');
    const declined = took(await me.send('POST', `${ofHold(mine.id)}/decline`));
    assert.deepEqual([declined.state, declined.reason, declined.heldAt], ['CLOSED', 'DECLINED', null]);
    await refused([[me, 'POST', `${ofHold(mine.id)}/approve`, 409, 'LANDING_HOLD_OUTDATED']]);
  });

  await t.test('where the switch does not name the repository nobody can ask for a hold or start one', async () => {
    const l = await landing(own, solo, { repo: `https://github.com/acme/not-switched-on-${RUN}` });
    await refused([
      [me, 'POST', ofLanding(l), 409, 'LANDING_HOLD_DISABLED'], [me, 'POST', `${ofLanding(l)}/request`, 409, 'LANDING_HOLD_DISABLED'],
      [agent('the coordinator', own.runnerId, l.coordinatorId), 'POST', `${ofLanding(l)}/request`, 409, 'LANDING_HOLD_DISABLED'],
    ]);
  });

  // ── A team ─────────────────────────────────────────────────────────────────────────────────────

  /** Everybody an ADMIN's door refuses, and how. */
  const notAnAdmin = (l: Landing): Array<[Caller, number, string?]> => [
    [lead!, 403, TEAM_ROLE_REQUIRED], [member!, 403, TEAM_ROLE_REQUIRED], [viewer!, 403, TEAM_ROLE_REQUIRED],
    [ownerToken, 403], [adminToken, 403],
    [person('an ADMIN\'s login that acts for a session', adminOf!, { 'x-orbit-session-id': l.coordinatorId }), 403, LANDING_HOLD_OWNER_CHANNEL_ONLY],
    [runnerAsPerson('the runner on a person\'s door', shared.runnerId, l.coordinatorId), 401],
    [intruder, 404], [outsider, 404],
  ];

  await t.test('in a team an ADMIN or OWNER approves, declines and extends; the coordinator and the responsible person ask', async () => {
    const l = await landing(shared, leadOf!);
    const coordinator = agent('the coordinator', shared.runnerId, l.coordinatorId);
    await refused([
      ...notAnAdmin(l).map(([who, status, code]): Refusal => [who, 'POST', ofLanding(l), status, code]),
      // An ADMIN needs no request: they start the hold. Asking is for whoever is in charge of the project.
      ...[owner!, admin!, member!].map((who): Refusal => [who, 'POST', `${ofLanding(l)}/request`, 403, NOT_IN_CHARGE]),
      [viewer!, 'POST', `${ofLanding(l)}/request`, 403], [intruder, 'POST', `${ofLanding(l)}/request`, 404], [outsider, 'POST', `${ofLanding(l)}/request`, 404],
      [agent('another session of the runner', shared.runnerId, await session(teamId, shared.workspaceId, shared.runnerId, 'other work', people.lead.userId)),
        'POST', `${ofLanding(l)}/request`, 403, LANDING_HOLD_COORDINATOR_ONLY],
    ]);

    const asked = took(await lead!.send('POST', `${ofLanding(l)}/request`));
    assert.deepEqual([asked.state, asked.heldAt, asked.actions.approve], ['REQUESTED', null, false]);
    assert.equal((await rowOf(asked.id)).requestedById, people.lead.userId);
    const at = ofHold(asked.id);
    await refused([
      ...['approve', 'decline', 'extend'].flatMap((door) => notAnAdmin(l).map(([who, status, code]): Refusal => [who, 'POST', `${at}/${door}`, status, code])),
      ...['approve', 'decline', 'extend'].map((door): Refusal => [coordinator, 'POST', `${at}/${door}`, 404]),
    ]);

    const seen = async (who: Caller) => (await who.send('GET', `/landing-holds?projectId=${l.projectId}`)).json.holds.map((one: LandingHoldDto) => one.actions);
    assert.deepEqual(await seen(admin!), [{ approve: true, decline: true, extend: false, release: false }]);
    assert.deepEqual(await seen(member!), [{ approve: false, decline: false, extend: false, release: false }]);

    const held = took(await admin!.send('POST', `${at}/approve`, { limitMinutes: 60 }));
    assert.deepEqual([held.state, (await rowOf(held.id)).approvedById], ['HELD', people.admin.userId]);
    await refused([
      ...notAnAdmin(l).map(([who, status, code]): Refusal => [who, 'POST', `${at}/extend`, status, code]),
      [member!, 'POST', `${at}/release`, 403, NOT_IN_CHARGE], [viewer!, 'POST', `${at}/release`, 403], [adminToken, 'POST', `${at}/release`, 403],
      [intruder, 'POST', `${at}/release`, 404], [outsider, 'POST', `${at}/release`, 404],
    ]);
    assert.deepEqual(await seen(lead!), [{ approve: false, decline: false, extend: false, release: true }]);
    const extended = took(await owner!.send('POST', `${at}/extend`));
    assert.equal(Date.parse(extended.heldUntil!) - Date.parse(held.heldUntil!), 30 * 60_000);
    assert.equal(took(await lead!.send('POST', `${at}/release`)).outcome, 'RELEASED', 'the responsible person gives it back');

    // The rest of who may, each on a landing of its own.
    const toDecline = await landing(shared, leadOf!);
    const request = took(await agent('its coordinator', shared.runnerId, toDecline.coordinatorId).send('POST', `${ofLanding(toDecline)}/request`));
    assert.equal(took(await owner!.send('POST', `${ofHold(request.id)}/decline`)).reason, 'DECLINED');
    for (const [starts, releases] of [[admin!, owner!], [owner!, admin!]] as const) {
      const started = took(await starts.send('POST', ofLanding(await landing(shared, leadOf!))));
      assert.equal(started.state, 'HELD');
      assert.equal(took(await releases.send('POST', `${ofHold(started.id)}/release`)).outcome, 'RELEASED');
    }
    const theirs = await landing(shared, leadOf!);
    const started = took(await admin!.send('POST', ofLanding(theirs)));
    assert.equal(took(await agent('its coordinator', shared.runnerId, theirs.coordinatorId).send('POST', `${ofHold(started.id)}/release`)).outcome, 'RELEASED');
  });

  // ── Merge now ─────────────────────────────────────────────────────────────────────────────────

  /** A session with a branch in this place whose merge into main waits for the hold, asked for by `who` over HTTP. */
  async function queued(at: Place, who: Caller, personId: string, repo: string): Promise<string> {
    await db.workspace.update({ where: { id: at.workspaceId }, data: { repoUrl: repo } });
    await db.runner.update({ where: { id: at.runnerId }, data: {
      status: 'ONLINE', lastHeartbeatAt: new Date(), capabilities: [SESSION_MERGE_RECOVERY_V1, SESSION_MERGE_BESIDE_TURN_V1],
    } });
    const id = await session(at.ownerId, at.workspaceId, at.runnerId, 'a hotfix', personId);
    await db.session.update({ where: { id }, data: { branch: `orbit/${id.slice(0, 8)}`, isolationStatus: 'worktree', baseSha: sha(), branchSha: sha(), mergeDefaultTarget: 'main' } });
    const reply = await who.send('POST', `/sessions/${id}/merge`, { targetBranch: 'main' });
    assert.equal(reply.json?.outcome, 'QUEUED_BEHIND_HOLD', reply.text);
    // The runner's next report, which settles the commit.
    await db.session.update({ where: { id }, data: { mergeHeldShaAskedAt: null } });
    return id;
  }
  const mergeStatusOf = async (id: string) => (await db.session.findUniqueOrThrow({ where: { id } })).mergeStatus;
  const went = (reply: Reply): MergeFirstResponse => {
    assert.equal(reply.status, 200, reply.text);
    return reply.json;
  };
  /** The hold after Merge now: held as before, to the same time, and the person who allowed it kept with what went in. */
  async function goesOn(before: LandingHoldDto, answer: MergeFirstResponse, kind: string, itemId: string, allowedById: string): Promise<void> {
    assert.deepEqual([answer.outcome, answer.hold.state, answer.hold.heldUntil], ['GOING_IN', 'HELD', before.heldUntil]);
    const row = await rowOf(before.id);
    assert.deepEqual([row.state, row.expiresAt!.toISOString(), row.extensionCount, row.turnId], ['HELD', before.heldUntil, 0, itemId]);
    const { letFirst } = row.figures as { letFirst: Array<Record<string, string>> };
    assert.deepEqual(letFirst.map(({ allowedAt: _, ...one }) => one), [{ kind, id: itemId, allowedById }]);
  }

  await t.test('Merge now in a personal account: its owner lets a ready merge or landing in, and nobody else and nothing unready', async () => {
    const repo = newRepo();
    const l = await landing(own, solo, { repo });
    const held = took(await me.send('POST', ofLanding(l), { limitMinutes: 60 }));
    const ready = await queued(own, me, solo.userId, repo);
    const checking = await landing(own, solo, { repo });
    const unqueued = await session(own.ownerId, own.workspaceId, own.runnerId, 'nothing queued');
    const theirs = await session(strangers.ownerId, strangers.workspaceId, strangers.runnerId, 'another account');
    const door = `${ofHold(held.id)}/merge-first`;
    const item = { kind: 'SESSION_MERGE', id: ready };
    await refused([
      [myToken, 'POST', door, 403, 'OWNER_INTERACTIVE_CREDENTIAL_REQUIRED', item],
      [person('a login that acts for a session', solo, { 'x-orbit-session-id': l.coordinatorId }), 'POST', door, 403, LANDING_HOLD_OWNER_CHANNEL_ONLY, item],
      [runnerAsPerson('the runner on the person\'s door', own.runnerId, l.coordinatorId), 'POST', door, 401, undefined, item],
      [agent('the coordinator', own.runnerId, l.coordinatorId), 'POST', door, 404, undefined, item],
      [agent('the session that waits', own.runnerId, ready), 'POST', door, 404, undefined, item],
      [outsider, 'POST', door, 404, undefined, item],
      [me, 'POST', door, 409, 'LANDING_HOLD_ITEM_NOT_READY', { kind: 'PROJECT_LANDING', id: checking.candidateId }],
      [me, 'POST', door, 409, 'LANDING_HOLD_ITEM_NOT_READY', { kind: 'PROJECT_LANDING', id: l.candidateId }],
      [me, 'POST', door, 409, 'LANDING_HOLD_ITEM_NOT_READY', { kind: 'SESSION_MERGE', id: unqueued }],
      [me, 'POST', door, 404, undefined, { kind: 'SESSION_MERGE', id: theirs }], [me, 'POST', door, 404, undefined, { kind: 'PROJECT_LANDING', id: ready }],
      // They wait in the same line, and go in on their turn only.
      [me, 'POST', door, 400, undefined, { kind: 'PULL_REQUEST', id: ready }], [me, 'POST', door, 400, undefined, { kind: 'LAND_PROMOTION', id: ready }],
      [me, 'POST', door, 400, undefined, { kind: 'PUSH', id: ready }], [me, 'POST', door, 400, undefined, { kind: 'SESSION_MERGE' }],
      [me, 'POST', door, 400, undefined, { ...item, extendMinutes: 181 }],
    ]);
    await goesOn(held, went(await me.send('POST', door, item)), 'SESSION_MERGE', ready, solo.userId);
    assert.equal(await mergeStatusOf(ready), 'pending', 'it is sent to its runner at once');

    // A landing that really passed its checks, on another branch line; with the time the owner chose to add.
    process.env.ORBIT_LANDING_HOLD_REPOS = REPOS.join(',');
    const world = await landingHoldWorld(t, url);
    const landings = newRepo();
    const at = { ownerId: own.ownerId, runnerId: own.runnerId, workspaceId: own.workspaceId };
    const holder = took(await me.send('POST', ofLanding(await landing(own, solo, { repo: landings })), { limitMinutes: 60 }));
    const passed = await world.judged(await world.submitted(await world.newProject(landings, at)));
    await world.pass(passed);
    assert.equal((await world.rowOf(passed.id)).state, 'QUEUED_TO_LAND');
    const answer = went(await me.send('POST', `${ofHold(holder.id)}/merge-first`, { kind: 'PROJECT_LANDING', id: passed.id, extendMinutes: 30 }));
    assert.deepEqual([answer.outcome, (await world.rowOf(passed.id)).state], ['GOING_IN', 'LANDING']);
    assert.equal(Date.parse(answer.hold.heldUntil!) - Date.parse(holder.heldUntil!), 30 * 60_000, 'extended only because the owner said so');
  });

  await t.test('Merge now in a team: an ADMIN and the OWNER may, and nobody else', async () => {
    for (const [index, [who, whoId]] of ([[admin!, people.admin.userId], [owner!, people.owner.userId]] as const).entries()) {
      const repo = newRepo();
      const l = await landing(shared, leadOf!, { repo });
      const held = took(await admin!.send('POST', ofLanding(l), { limitMinutes: 60 }));
      const ready = await queued(shared, lead!, people.lead.userId, repo);
      await db.session.update({ where: { id: ready }, data: { visibility: 'TEAM' } });
      const door = `${ofHold(held.id)}/merge-first`;
      const item = { kind: 'SESSION_MERGE', id: ready };
      if (index === 0) {
        const hidden = await queued(shared, lead!, people.lead.userId, repo);
        await db.session.update({ where: { id: hidden }, data: { visibility: 'PRIVATE' } });
        await refused([
          ...notAnAdmin(l).map(([caller, status, code]): Refusal => [caller, 'POST', door, status, code, item]),
          [agent('the coordinator', shared.runnerId, l.coordinatorId), 'POST', door, 404, undefined, item],
          [admin!, 'POST', door, 404, undefined, { kind: 'SESSION_MERGE', id: hidden }],
        ]);
      }
      assert.equal((await member!.send('GET', `/landing-holds?projectId=${l.projectId}`)).json.holds[0].mergeFirst, null, 'a member is not offered it');
      await goesOn(held, went(await who.send('POST', door, item)), 'SESSION_MERGE', ready, whoId);
      assert.equal(await mergeStatusOf(ready), 'pending');
    }
  });

  // ── The owner's card ───────────────────────────────────────────────────────────────────────────

  await t.test('of two requests for one branch, once one is approved the other says the branch is held', async () => {
    const repo = newRepo();
    const [first, second] = [await landing(shared, leadOf!, { repo }), await landing(shared, leadOf!, { repo })];
    const [one, two] = [took(await lead!.send('POST', `${ofLanding(first)}/request`)), took(await lead!.send('POST', `${ofLanding(second)}/request`))];
    const card = async (who = admin!): Promise<LandingHoldDto> => {
      const { json } = await who.send('GET', '/landing-holds?state=REQUESTED');
      return json.holds.find((hold: LandingHoldDto) => toUuid(hold.id) === two.id);
    };
    const before = await card();
    assert.deepEqual([before.request!.takenBy, before.actions.approve, before.actions.decline], [null, true, true]);

    took(await admin!.send('POST', `${ofHold(one.id)}/approve`));
    const after = await card();
    assert.deepEqual([after.request!.takenBy!.title, after.request!.takenBy!.private], [first.title, false]);
    assert.deepEqual(after.actions, { approve: false, decline: true, extend: false, release: false }, 'no button that would fail');
    // One that pressed before the card changed is told the same, and nothing is held twice.
    const late = await admin!.send('POST', `${ofHold(two.id)}/approve`);
    assert.deepEqual([late.status, late.json.code, late.json.takenBy.title], [409, 'LANDING_HOLD_TAKEN', first.title]);
    await refused([[admin!, 'POST', `${ofHold(two.id)}/approve`, 409, 'LANDING_HOLD_TAKEN'], [admin!, 'POST', ofLanding(second), 409, 'LANDING_HOLD_TAKEN']]);

    took(await admin!.send('POST', `${ofHold(one.id)}/release`));
    const again = await card();
    assert.deepEqual([again.request!.takenBy, again.actions.approve], [null, true]);
  });

  await t.test('another member\'s private work is not named to those who do not see it', async () => {
    const nothingOf = ({ private: hidden, ...said }: LandingHoldSubject) => hidden && Object.values(said).every((value) => value === null);
    const repo = newRepo();
    const hidden = await landing(shared, leadOf!, { repo, visibility: 'PRIVATE' });
    const open = await landing(shared, memberOf!, { repo });
    const request = took(await member!.send('POST', `${ofLanding(open)}/request`));
    const asked = took(await lead!.send('POST', `${ofLanding(hidden)}/request`));
    assert.equal(asked.heldFor.title, hidden.title, 'its own member reads it');
    assert.ok(!(await member!.send('GET', '/landing-holds')).text.includes(asked.id), 'another member is not told of a private request');
    // An admin answers it, and is told only whose it is not.
    const toAnswer = (await admin!.send('GET', '/landing-holds?state=REQUESTED')).json.holds.find((hold: LandingHoldDto) => toUuid(hold.id) === asked.id);
    assert.deepEqual([nothingOf(toAnswer.heldFor), toAnswer.actions.approve], [true, true]);

    took(await admin!.send('POST', `${ofHold(asked.id)}/approve`));
    for (const who of [member!, admin!]) {
      const reply = await who.send('GET', '/landing-holds');
      const other = reply.json.holds.find((hold: LandingHoldDto) => toUuid(hold.id) === request.id);
      assert.ok(nothingOf(other.request.takenBy), `${who.name} is told only that it is private`);
      assert.ok(!reply.text.includes(hidden.title), `${who.name} is not told its title`);
    }
    const late = await admin!.send('POST', `${ofHold(request.id)}/approve`);
    assert.deepEqual([late.json.code, late.json.takenBy.private, late.text.includes(hidden.title)], ['LANDING_HOLD_TAKEN', true, false]);
  });

  await t.test('the line is read in order with all four kinds, and names nobody\'s private work to others', async () => {
    const repo = newRepo();
    const l = await landing(shared, leadOf!, { repo });
    const held = took(await admin!.send('POST', ofLanding(l), { limitMinutes: 60 }));
    const at = (minute: number) => new Date(Date.UTC(2027, 0, 4, 9, minute));
    const [promoted, landed] = [await landing(shared, leadOf!, { repo, data: { state: 'CANCELLED' } }), await landing(shared, leadOf!, {
      repo, data: { state: 'QUEUED_TO_LAND', queuedToLandAt: at(2), queuedBy: 'AUTOMATIC', candidateCommitSha: sha() },
    })];
    // The shared workspace moves to this case's repository, and a merge an earlier case left in line would come with it.
    for (const left of await db.session.findMany({ where: { workspaceId: shared.workspaceId, mergeHeldAt: { not: null } } })) {
      const gone = await lead!.send('POST', `/sessions/${left.id}/queued-merge/cancel`);
      assert.ok(gone.status < 300, gone.text);
    }
    const open = await queued(shared, member!, people.member.userId, repo);
    const hidden = await queued(shared, lead!, people.lead.userId, repo);
    await db.session.update({ where: { id: open }, data: { visibility: 'TEAM', title: 'an open merge', mergeHeldAt: at(1) } });
    await db.session.update({ where: { id: hidden }, data: { visibility: 'PRIVATE', title: 'a secret merge', mergeHeldAt: at(3) } });
    const { id: pullId } = await db.githubPullRequest.create({ data: {
      ownerId: teamId, workspaceId: shared.workspaceId, githubRepoId: BigInt(Date.now()), installationId: 1n, sessionId: open, number: 412,
      baseRef: 'refs/heads/main', headRef: `refs/heads/orbit/land/${randomUUID()}`, headSha: sha(), state: 'OPEN', condition: 'MERGEABLE', mergeHeldAt: at(4),
    } });
    const { id: jobId } = await db.projectIntegrationJob.create({ data: {
      ownerId: teamId, projectId: promoted.projectId, codebaseId: promoted.codebaseId, kind: 'LAND_PROMOTION', state: 'QUEUED', serialKey: `line:${repo}`, idempotencyKey: randomUUID(),
      generation: 1, targetRef: 'refs/heads/main', upstreamRef: 'refs/heads/main', sourceRef: 'refs/heads/project/x', sourceSha: sha(), createdAt: at(5),
    } });
    const checking = await landing(shared, memberOf!, { repo });

    const read = async (who: Caller): Promise<LandingHoldLineDto> => {
      const reply = await who.send('GET', ofHold(held.id));
      assert.equal(reply.status, 200, reply.text);
      return reply.json;
    };
    const rows = (line: LandingHoldLineDto) => line.items.map((item) => [item.position, item.kind, item.id && toUuid(item.id), item.state, item.title, item.actions.mergeFirst]);
    const forAdmin = await read(admin!);
    assert.equal(toUuid(forAdmin.hold.id), held.id);
    assert.deepEqual(rows(forAdmin), [
      [1, 'SESSION_MERGE', open, 'READY', 'an open merge', true],
      [2, 'PROJECT_LANDING', landed.candidateId, 'READY', landed.title, true],
      [3, 'SESSION_MERGE', null, 'READY', null, false],
      [4, 'PULL_REQUEST', pullId, 'READY', 'an open merge', false],
      [5, 'LAND_PROMOTION', jobId, 'READY', promoted.title, false],
      [6, 'PROJECT_LANDING', checking.candidateId, 'CHECKING', checking.title, false],
    ]);
    assert.equal(forAdmin.hold.waitingCount, 5, 'what is being checked does not wait yet');
    const other = forAdmin.items[2]!;
    assert.deepEqual([other.private, other.sourceSha, other.queuedAt], [true, null, at(3).toISOString()], 'its place and time, and nothing that names it');
    assert.deepEqual([forAdmin.items[5]!.queuedAt, typeof forAdmin.items[5]!.checkingSince], [null, 'string']);
    assert.ok(forAdmin.items[0]!.sourceSha);

    // Every member reads the line; only an approver is offered to change it, and only its member reads the private merge.
    for (const who of [member!, viewer!]) {
      const line = await read(who);
      assert.deepEqual(line.items.map((item) => item.position), [1, 2, 3, 4, 5, 6]);
      assert.ok(line.hold.mergeFirst === null && line.items.every((item) => !item.actions.mergeFirst), `${who.name} is not offered Merge now`);
      assert.ok(!JSON.stringify(line).includes('a secret merge'));
    }
    assert.equal((await read(lead!)).items[2]!.title, 'a secret merge');
    await refused([[intruder, 'GET', ofHold(held.id), 404], [outsider, 'GET', ofHold(held.id), 404], [me, 'GET', ofHold(held.id), 404]]);

    // One whose turn came and could not go keeps its place and says why; it is not offered first.
    await db.session.update({ where: { id: open }, data: { mergeHeldSkippedAt: at(6), mergeHeldSkippedReason: 'TURN_RUNNING' } });
    const skipped = (await read(admin!)).items[0]!;
    assert.deepEqual([skipped.position, skipped.state, skipped.skippedReason, skipped.actions.mergeFirst], [1, 'SKIPPED', 'TURN_RUNNING', false]);

    // Ended: what waited is still in line, nothing can be let in first; once the branch is free there is no line.
    await db.landingHold.update({ where: { id: held.id }, data: { state: 'DRAINING', outcome: 'RELEASED', endedAt: new Date() } });
    const draining = await read(admin!);
    assert.deepEqual([draining.hold.state, draining.hold.heldUntil, draining.items.some((item) => item.actions.mergeFirst)], ['DRAINING', null, false]);
    assert.deepEqual(draining.items.slice(0, 5).map((item) => item.kind), ['SESSION_MERGE', 'PROJECT_LANDING', 'SESSION_MERGE', 'PULL_REQUEST', 'LAND_PROMOTION']);
    await db.landingHold.update({ where: { id: held.id }, data: { state: 'FREE', freedAt: new Date() } });
    assert.deepEqual((await read(admin!)).items, []);
  });

  await t.test('a private request is read by its own member and by who answers it, and by nobody else', async () => {
    const l = await landing(shared, leadOf!, { visibility: 'PRIVATE' });
    const asked = took(await lead!.send('POST', `${ofLanding(l)}/request`));
    for (const [who, title] of [[lead!, l.title], [admin!, null]] as const) {
      const { json } = await who.send('GET', ofHold(asked.id));
      assert.deepEqual([json.hold.heldFor.title, json.items], [title, []]);
    }
    await refused([[member!, 'GET', ofHold(asked.id), 404], [viewer!, 'GET', ofHold(asked.id), 404]]);
  });

  await t.test('the card\'s figures are the ones the server works out, whatever an agent sends', async () => {
    const repo = newRepo();
    const l = await landing(own, solo, { repo, data: { state: 'JUDGING' } });
    const at = own;
    // One check: Prepare 10, Plan 5, the slower of two steps 40, Judge 5 minutes. 60 in all, so the limit is 90.
    const [root] = await db.projectLandingCandidate.findMany({ where: { id: l.candidateId } });
    const start = minutesAgo(300);
    const later = (count: number) => new Date(start.getTime() + count * 60_000);
    const job = (data: object) => db.projectIntegrationJob.create({ data: {
      projectId: l.projectId, ownerId: at.ownerId, codebaseId: l.codebaseId, kind: 'LAND_CANDIDATE', state: 'LANDED', serialKey: randomUUID(),
      targetRef: 'refs/heads/main', upstreamRef: 'refs/heads/main', sourceRef: 'refs/heads/orbit/x', idempotencyKey: `hold-access:${randomUUID()}`, ...data,
    } });
    await job({ kind: 'PREPARE_CANDIDATE', state: 'READY', landingId: root!.landingId, startedAt: start, finishedAt: later(10) });
    const { id: planId } = await db.projectLandingPlan.create({ data: {
      candidateId: root!.id, ownerId: at.ownerId, candidateCommitSha: sha(), candidateTreeSha: sha(), riskLevel: 'LOW', rationale: 'x', createdAt: later(15),
    } });
    for (const took of [40, 25]) {
      await db.projectLandingPlanStep.create({ data: {
        planId, candidateId: root!.id, ownerId: at.ownerId, kind: 'SHELL', name: 'x', why: 'x', spec: {}, status: 'PASSED', startedAt: later(15), finishedAt: later(15 + took),
      } });
    }
    const gateId = await session(at.ownerId, at.workspaceId, at.runnerId, 'the reviewer', solo.userId);
    await db.session.update({ where: { id: gateId }, data: { finishedAt: later(60) } });
    await db.projectLandingCandidate.update({ where: { id: root!.id }, data: { state: 'SUPERSEDED', gateVerdict: 'PASS', policySessionId: gateId } });
    // It started over twice because main moved; the round in between was carried on without a check, and does not count.
    const checked = await round(at, l.projectId, l.codebaseId, { state: 'SUPERSEDED', catchUpFromId: root!.id });
    const carried = await round(at, l.projectId, l.codebaseId, { state: 'SUPERSEDED', catchUpFromId: checked.id, fastCarried: true, fastCarryFromBaseSha: sha(), fastCarryProof: {} });
    const now = await round(at, l.projectId, l.codebaseId, { catchUpFromId: carried.id });

    const lands = (landedSha: string, finishedAt: Date, data: object = {}) => {
      const tree = sha();
      return job({ landedSha, testedSha: landedSha, landedTreeSha: tree, testedTreeSha: tree, finishedAt, ...data });
    };

    // Main moved four times in the last 24 hours: three landings and one session merge.
    const landed = sha();
    await lands(landed, minutesAgo(30));
    await lands(sha(), minutesAgo(600));
    await lands(sha(), minutesAgo(1_400), { kind: 'LAND_PROMOTION' });
    const receipt = async (targetShaAfter: string, data: object = {}) => db.sessionMergeReceipt.create({ data: {
      ownerId: at.ownerId, sessionId: merged, result: 'MERGED', sourceBranch: 'orbit/x', sourceSha: sha(), targetBranch: 'main', targetShaBefore: sha(),
      targetShaAfter, recordedBy: 'RUNNER', idempotencyKey: randomUUID(), createdAt: minutesAgo(20), ...data,
    } });
    const merged = await session(at.ownerId, at.workspaceId, at.runnerId, 'merged by hand', solo.userId);
    await db.workspace.update({ where: { id: at.workspaceId }, data: { repoUrl: `${repo}.git` } });
    await receipt(sha());
    // None of these is another move: the landing's own receipt, one a day old, one of another branch, and one that did not merge.
    await receipt(landed);
    await receipt(sha(), { createdAt: minutesAgo(1_500) });
    await receipt(sha(), { targetBranch: 'release' });
    await receipt(sha(), { result: 'CONFLICT' });
    await lands(sha(), minutesAgo(1_500));
    await lands(sha(), minutesAgo(5), { targetRef: 'refs/heads/release' });

    const path = `/projects/${l.projectId}/landings/${now.id}/hold/request`;
    const claimed = { checkMinutes: 1, movesDuringChecks: 99, movesLast24Hours: 99, defaultLimitMinutes: 180, limitMinutes: 180, requestFacts: { checkMinutes: 1 } };
    const asked = took(await agent('the coordinator', at.runnerId, l.coordinatorId).send('POST', path, claimed));
    const { json } = await me.send('GET', `/landing-holds?projectId=${l.projectId}`);
    const card: LandingHoldDto = json.holds[0];
    const { proposedUntil, ...figures } = card.request!;
    assert.deepEqual(figures, {
      movesDuringChecks: 2, checkMinutes: 60, movesLast24Hours: 4, defaultLimitMinutes: 90, maxLimitMinutes: 180, takenBy: null, waitsFor: null,
    });
    const ahead = (Date.parse(proposedUntil) - Date.now()) / 60_000;
    assert.ok(ahead > 89 && ahead <= 90, `approved now, it would end in 90 minutes, not ${ahead}`);

    // The landing itself carries the same card, and approved without another limit it holds for the proposed one.
    const landings = await me.send('GET', `/projects/${l.projectId}/landings?candidateId=${now.id}`);
    const [candidate] = landings.json.landings ?? landings.json.candidates;
    assert.equal(toUuid(candidate.hold.id), asked.id);
    const held = took(await me.send('POST', `${ofHold(asked.id)}/approve`));
    assert.equal(Date.parse(held.heldUntil!) - Date.parse(held.heldAt!), 90 * 60_000);

    // What Merge now would cost this landing: a check of 60 minutes, and whether the time left is enough for one.
    const { minutesLeft, ...cost } = held.mergeFirst!;
    assert.deepEqual(cost, { checksMayStartAgain: true, checkMinutes: 60, enoughForARound: true });
    assert.ok(minutesLeft === 89 || minutesLeft === 90, `${minutesLeft} minutes left`);
    const hotfix = await queued(at, me, solo.userId, repo);
    await db.landingHold.update({ where: { id: held.id }, data: { expiresAt: new Date(Date.now() + 30.5 * 60_000) } });
    const costs = went(await me.send('POST', `${ofHold(held.id)}/merge-first`, { kind: 'SESSION_MERGE', id: hotfix }));
    assert.deepEqual([costs.outcome, costs.hold.mergeFirst], ['GOING_IN', { checksMayStartAgain: true, checkMinutes: 60, minutesLeft: 30, enoughForARound: false }]);
  });
});
