/**
 * What people and the coordinator are told about a hold (docs/landing-hold-design.md R2, §6 A and F), over PostgreSQL
 * with the real landing services and the real PushService, whose APNs requests are recorded instead of sent: the
 * suggestion to ask, the request to those who may approve, the reminder before the end, and the result to whoever
 * approved. The clock is the spec's own.
 *
 *   bash scripts/run-pg-spec.sh src/apiserver/src/projects/landing-hold-notices.pg.spec.ts
 */
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { test } from 'node:test';

import type { ConfigService } from '@nestjs/config';
import { uuidToBase62 } from '@orbit/shared';
import type { AccountRole, LandingHold } from '@prisma/client';

import { PushService } from '../push/push.service';
import { after, landingHoldWorld, type HoldCandidate } from '../test-support/landing-hold-world';
import { CoordinatorConvergenceService } from './coordinator-convergence.service';
import { CoordinatorDeliveryService } from './coordinator-delivery.service';
import { CoordinatorWakeService } from './coordinator-wake.service';
import { LandingCandidateCoordinatorProducer } from './landing-candidate-coordinator.producer';
import { approveHold, extendHold, releaseHold, requestHold } from './landing-hold';
import { LandingHoldService } from './landing-hold.service';

const URL = process.env.COORDINATOR_PG_URL;
const CONFIG = {
  get: (key: string) => ({ APNS_KEY_ID: 'hold', APNS_TEAM_ID: 'hold', APNS_KEY: Buffer.from('unused').toString('base64') })[key],
} as unknown as ConfigService;

test('people are told of a hold once, and the coordinator that it may ask for one', { skip: !URL, timeout: 300_000 }, async (t) => {
  type Alert = { to: string; title: string; body: string; sessionId?: string; holdId?: string };
  const sent: Alert[] = [];
  let push!: PushService;
  const world = await landingHoldWorld(t, URL!, {
    push: (db) => {
      push = new PushService(db, CONFIG);
      Object.assign(push as object, {
        authToken: () => 'unused',
        send: async (_host: string, token: string, raw: string) => {
          const { aps, sessionID, holdID } = JSON.parse(raw);
          if (holdID) sent.push({ to: token.split(':')[0]!, ...aps.alert, sessionId: sessionID, holdId: holdID });
          return { status: 200 };
        },
      });
      return push;
    },
    landingCoordinator: (db, sessions) => new LandingCandidateCoordinatorProducer(
      db, new CoordinatorConvergenceService(db), new CoordinatorDeliveryService(db, new CoordinatorWakeService(db), sessions),
    ),
  });
  const { prisma, db, candidates, account: { ownerId }, submitted, judged, pass, verdict, start, holdOf } = world;
  const phone = (userId: string, name: string) => prisma.deviceToken.create({
    data: { userId, token: `${name}:${randomUUID()}`, platform: 'ios', bundleId: 'io.orbitd.app', environment: 'sandbox' },
  });
  await phone(ownerId, 'owner');

  /** What was said about this hold since the last time this was asked: to whom, and the title. */
  const told = (hold: Pick<LandingHold, 'id'>) => {
    const mine = sent.filter((one) => one.holdId === hold.id).map(({ to, title }) => [to, title]);
    sent.length = 0;
    return mine;
  };
  const pass_ = (now: Date) => candidates.lookAfterHolds(now);
  const by = (hold: LandingHold) => ({ ownerId, holdId: hold.id });
  const T0 = new Date();

  await t.test('the reminder comes 15 minutes before the end, once, and again only for the end an extension sets', async () => {
    const hold = await start(await submitted(), T0, 60);
    await pass_(after(T0, 44));
    assert.deepEqual(told(hold), []);
    await pass_(after(T0, 45));
    assert.deepEqual(told(hold), [['owner', 'main is held for 15 more minutes']]);
    for (const minute of [46, 50, 59]) await pass_(after(T0, minute));
    assert.deepEqual(told(hold), [], 'said once');

    const extended = await extendHold(db, { ...by(hold), now: after(T0, 50) });
    assert.deepEqual(extended.expiresAt, after(T0, 90), '30 minutes more');
    await pass_(after(T0, 60));
    assert.equal((await holdOf(hold.id)).state, 'HELD', 'it is held past its first limit');
    assert.deepEqual(told(hold), []);
    await pass_(after(T0, 75));
    await pass_(after(T0, 76));
    assert.deepEqual(told(hold), [['owner', 'main is held for 15 more minutes']], 'the new end is announced, once');

    await pass_(after(T0, 90));
    await pass_(after(T0, 91));
    assert.deepEqual(told(hold), [['owner', '“hold” reached the end of its hold']]);
  });

  await t.test('a session merge and a landing that wait are counted together, for whoever reads the hold and in its result', async () => {
    const repo = world.newRepo();
    await prisma.workspace.update({ where: { id: world.account.workspaceId }, data: { repoUrl: repo } });
    const hold = await start(await judged(await submitted(await world.newProject(repo))), new Date(), 60);
    const holds = new LandingHoldService(db, push);
    const count = async () =>
      (await holds.list({ ownerId, actorId: ownerId, role: 'OWNER' }, { projectId: hold.projectId })).holds[0]!.waitingCount;
    assert.equal(await count(), 0, 'its own landing does not wait');

    const landing = await judged(await submitted(await world.newProject(repo)));
    await pass(landing);
    assert.equal((await world.rowOf(landing.id)).state, 'QUEUED_TO_LAND');
    assert.equal(await count(), 1);
    const { id } = await world.newSession(world.account, {
      branch: 'orbit/waits', isolationStatus: 'worktree', branchSha: 'a'.repeat(40), mergeDefaultTarget: 'main',
    });
    await world.sessions.mergeToMain(ownerId, id, 'main', undefined, { requestedBy: 'USER', requestedById: ownerId });
    assert.notEqual((await prisma.session.findUniqueOrThrow({ where: { id } })).mergeHeldAt, null);
    assert.equal(await count(), 2);

    // Given back by the coordinator, so whoever approved it is told.
    await releaseHold(db, by(hold));
    assert.deepEqual([(await holdOf(hold.id)).state, await count()], ['DRAINING', 2], 'they still wait until each has had its turn');
    sent.length = 0;
    await pass_(new Date());
    assert.deepEqual(sent.filter((one) => one.holdId === hold.id).map(({ title, body }) => [title, body]),
      [['“hold” gave main back early', '2 queued merges are next.']]);
    sent.length = 0;
  });

  await t.test('two servers that pass at the same moment remind once and report once', async () => {
    const hold = await start(await submitted(), T0, 60);
    const other = world.newCandidateService();
    await Promise.all([pass_(after(T0, 50)), other.lookAfterHolds(after(T0, 50))]);
    assert.deepEqual(told(hold), [['owner', 'main is held for 10 more minutes']]);
    await Promise.all([pass_(after(T0, 60)), other.lookAfterHolds(after(T0, 60))]);
    assert.equal(told(hold).length, 1);
  });

  await t.test('a landing that has passed is not reminded of: its limit no longer cuts it off', async () => {
    const c = await judged(await submitted());
    const hold = await start(c, T0, 60);
    await pass(c);
    await pass_(after(T0, 50));
    assert.deepEqual(told(hold), []);
    await world.land(c);
    await pass_(after(T0, 51));
    assert.deepEqual(told(hold), [['owner', '“hold” landed']]);
  });

  await t.test('whoever approved is told how it ended: landed, or did not pass and the branch is no longer held', async () => {
    const good = await judged(await submitted());
    const landed = await start(good, new Date(), 60);
    await pass(good);
    await world.land(good);
    await pass_(new Date());
    assert.deepEqual(sent.filter((one) => one.holdId === landed.id).map(({ title, body }) => [title, body]), [['“hold” landed', 'main is no longer held.']]);
    told(landed);

    const bad = await judged(await submitted());
    const failed = await start(bad, new Date(), 60);
    await verdict(bad, { verdict: 'FAIL', summary: 'One test is red.' });
    await pass_(new Date());
    await pass_(new Date());
    assert.deepEqual(sent.filter((one) => one.holdId === failed.id).map(({ title, body }) => [title, body]),
      [['“hold” didn’t pass its checks', 'main is no longer held.']]);
    told(failed);

    // Released by the coordinator, they are told; by themselves, they know.
    const given = await start(await submitted(), new Date(), 60);
    await releaseHold(db, by(given));
    const own = await start(await submitted(), new Date(), 60);
    await releaseHold(db, { ...by(own), releasedById: ownerId });
    await pass_(new Date());
    assert.deepEqual(sent.map(({ holdId, title }) => [holdId, title]), [[given.id, '“hold” gave main back early']]);
    sent.length = 0;

    // A request that was closed never held the branch, so nothing is reported.
    const c = await submitted();
    const request = await requestHold(db, { ownerId, projectId: c.project.projectId, candidateId: c.id });
    await candidates.cancelCandidateForOwner({ ownerId, projectId: c.project.projectId, candidateId: c.id, actingSessionId: undefined });
    await pass_(new Date());
    assert.deepEqual([(await holdOf(request.id)).state, told(request)], ['CLOSED', []]);
  });

  await t.test('in a team a request reaches every admin, the reminder and the result only the one who approved', async () => {
    const teamId = randomUUID();
    await prisma.account.create({ data: { id: teamId, kind: 'TEAM', plan: 'TEAM', name: 'Harbor', slug: `harbor-${teamId.slice(0, 8)}` } });
    const member = async (name: string, role: AccountRole) => {
      const id = randomUUID();
      await prisma.user.create({ data: { id, email: `${name}-${id}@hold.invalid`, name, passwordHash: 'x' } });
      await prisma.accountMember.create({ data: { accountId: teamId, userId: id, role } });
      await phone(id, name);
      return id;
    };
    const [boss, admin, lead] = [await member('boss', 'OWNER'), await member('admin', 'ADMIN'), await member('lead', 'MEMBER')];
    await member('viewer', 'VIEWER');
    const project = await prisma.project.create({ data: { ownerId: teamId, title: 'the harbor wall', requestedById: lead, visibility: 'TEAM' } });
    const secret = await prisma.project.create({ data: { ownerId: teamId, title: 'the secret wall', requestedById: lead, visibility: 'PRIVATE' } });
    const hold = (projectId: string, data: object = {}) => {
      const candidateId = randomUUID();
      return prisma.landingHold.create({ data: {
        ownerId: teamId, repoKey: `https://git.invalid/${candidateId}`, branchRef: 'refs/heads/main', projectId, rootCandidateId: candidateId, candidateId,
        state: 'REQUESTED', requestedAt: T0,
        requestFacts: { checkMinutes: 60, movesDuringChecks: 2, movesLast24Hours: 5, defaultLimitMinutes: 90, maxLimitMinutes: 180 }, ...data,
      } });
    };
    const held = { state: 'HELD', approvedAt: T0, approvedById: admin, limitMinutes: 60, takingAt: T0, heldAt: T0, expiresAt: after(T0, 60) };

    const request = await hold(project.id);
    await push.notifyLandingHold('REQUEST', request, T0);
    assert.deepEqual(sent.map(({ to, title, body }) => [to, title, body]).sort(), ['admin', 'boss'].map((who) => [
      who, 'Hold main for “the harbor wall”?',
      'main moved during 2 checks, so they had to start over. One check takes about 60 min. main moved 5 times in the last 24 hours. Proposed limit: 90 min.',
    ]));
    told(request);
    const privately = await hold(secret.id);
    await push.notifyLandingHold('REQUEST', privately, T0);
    assert.deepEqual(told(privately).sort(), ['admin', 'boss'].map((who) => [who, 'Hold main for another member’s work?']));

    const running = await hold(project.id, held);
    await push.notifyLandingHold('REMINDER', running, after(T0, 45));
    assert.deepEqual(told(running), [['admin', 'main is held for 15 more minutes']]);
    const over = await hold(project.id, { ...held, state: 'FREE', outcome: 'LANDED', endedAt: after(T0, 30), freedAt: after(T0, 30) });
    await push.notifyLandingHold('RESULT', over, after(T0, 31));
    assert.deepEqual(told(over), [['admin', '“the harbor wall” landed']]);
    void boss;
  });

  await t.test('a request is announced when it is made, not when it is asked for again', async () => {
    const holds = new LandingHoldService(db, push);
    const c: HoldCandidate = await submitted();
    const { coordinatorSessionId } = await prisma.project.findUniqueOrThrow({ where: { id: c.project.projectId } });
    const agent = { ownerId, sessionId: coordinatorSessionId!, viewer: { ownerId, people: [ownerId] } };
    const ask = () => holds.requestAsAgent(agent, { projectId: c.project.projectId, candidateId: c.id });
    const asked = await ask();
    await ask();
    for (let tries = 0; tries < 40 && sent.length === 0; tries += 1) await new Promise((resolve) => setTimeout(resolve, 50));
    await new Promise((resolve) => setTimeout(resolve, 200));
    assert.deepEqual(sent.map(({ to, title, sessionId }) => [to, title, sessionId]), [['owner', 'Hold main for “hold”?', coordinatorSessionId]]);
    sent.length = 0;
    // Nobody is held up by it, and only the owner's yes makes it a hold.
    await pass_(after(T0, 24 * 60));
    assert.deepEqual([(await holdOf(asked.id)).state, (await holdOf(asked.id)).heldAt], ['REQUESTED', null]);
    assert.equal((await approveHold(db, { ownerId, holdId: asked.id, approvedById: ownerId })).state, 'HELD');
  });

  await t.test('the coordinator is told it may ask when a landing starts over a second time, and once', async () => {
    const movedAgain = async (c: HoldCandidate): Promise<HoldCandidate> => {
      const checked = await judged(c);
      await pass(checked);
      await world.targetMoved(checked);
      return world.childOf(checked);
    };
    const messages = async (c: HoldCandidate) => {
      const { coordinatorSessionId } = await prisma.project.findUniqueOrThrow({ where: { id: c.project.projectId } });
      const turns = await prisma.conversationTurn.findMany({ where: { sessionId: coordinatorSessionId! }, orderBy: { seq: 'asc' } });
      return turns.map((turn) => turn.content ?? '').filter((text) => text.includes('landing_hold_request'));
    };
    const first = await submitted();
    const second = await movedAgain(first);
    assert.deepEqual(await messages(first), [], 'once is ordinary');
    const third = await movedAgain(second);
    const [suggestion, ...more] = await messages(first);
    assert.equal(more.length, 0);
    assert.match(suggestion!, new RegExp(`landing_hold_request \\(projectId: ${uuidToBase62(first.project.projectId)}, candidateId: ${uuidToBase62(third.id)}\\)`));
    assert.match(suggestion!, /happened 2 times/);
    assert.equal(await prisma.landingHold.count({ where: { projectId: first.project.projectId } }), 0, 'Orbit asks for nothing itself');
    await movedAgain(third);
    assert.equal((await messages(first)).length, 1, 'said once for this landing');

    // A landing whose repository is not switched on is never talked about.
    const quiet = await submitted(await world.newProject(`https://github.com/acme/off-${randomUUID().slice(0, 8)}`));
    await movedAgain(await movedAgain(quiet));
    assert.deepEqual(await messages(quiet), []);
  });
});
