/**
 * Hold main, from the request to the time limit (docs/landing-hold-design.md, docs/design/parallel-landing-queue.md
 * §3.12), over PostgreSQL with the specs' own clock. How a hold ends with its landing is landing-hold-endings.pg.spec.ts's.
 *
 *   bash scripts/run-pg-spec.sh src/apiserver/src/projects/landing-hold.pg.spec.ts
 */
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { test } from 'node:test';
import { setTimeout as delay } from 'node:timers/promises';

import { prismaClientFor } from '../prisma/prisma-client';
import type { PrismaService } from '../prisma/prisma.service';
import { after, landingHoldWorld, minutes, sha, type HoldAccount, type HoldCandidate } from '../test-support/landing-hold-world';
import {
  approveHold,
  declineHold,
  extendHold,
  releaseHold,
  requestHold,
  reapLandingHolds,
  type LandingHoldRequestFacts,
} from './landing-hold';

const URL = process.env.COORDINATOR_PG_URL;
const T0 = new Date('2031-03-01T10:00:00.000Z');

const refusal = (code: string) => (error: unknown) => {
  assert.equal((error as { getResponse?: () => { code?: string } }).getResponse?.().code, code, String(error));
  return true;
};

test('a hold is asked for, taken, timed and given back', { skip: !URL, timeout: 300_000 }, async (t) => {
  const world = await landingHoldWorld(t, URL!);
  const { prisma, db, account, submitted, newProject, newRepo, start, holdOf, rowOf } = world;
  const ask = (c: HoldCandidate, now = T0) => requestHold(db, {
    ownerId: c.project.account.ownerId, projectId: c.project.projectId, candidateId: c.id, requestedById: account.ownerId, now,
  });
  const by = (hold: { id: string; ownerId: string }) => ({ ownerId: hold.ownerId, holdId: hold.id });
  const heard = (of: HoldAccount, at: Date) => prisma.runner.update({ where: { id: of.runnerId }, data: { lastHeartbeatAt: at } });

  await t.test('nothing is held, or asked for, where the switch does not name the repository', async () => {
    const before = process.env.ORBIT_LANDING_HOLD_REPOS;
    const c = await submitted(await newProject('https://github.com/acme/not-listed'));
    for (const value of [undefined, '', 'https://github.com/acme/another']) {
      if (value === undefined) delete process.env.ORBIT_LANDING_HOLD_REPOS;
      else process.env.ORBIT_LANDING_HOLD_REPOS = value;
      await assert.rejects(start(c, T0), refusal('LANDING_HOLD_DISABLED'));
      await assert.rejects(ask(c), refusal('LANDING_HOLD_DISABLED'));
      await reapLandingHolds(db, T0);
    }
    assert.equal(await prisma.landingHold.count(), 0);

    // One repository over SSH and HTTPS is one entry.
    process.env.ORBIT_LANDING_HOLD_REPOS = 'git@github.com:Acme/Not-Listed.git';
    const hold = await start(c, T0);
    assert.deepEqual([hold.state, hold.repoKey, hold.branchRef], ['HELD', 'https://github.com/acme/not-listed', 'refs/heads/main']);
    if (before === undefined) delete process.env.ORBIT_LANDING_HOLD_REPOS;
    else process.env.ORBIT_LANDING_HOLD_REPOS = before;
  });

  await t.test('each state: REQUESTED, TAKING, HELD, DRAINING, FREE, and CLOSED for a request that was refused', async () => {
    const c = await submitted();
    const asked = await ask(c);
    assert.deepEqual([asked.state, asked.candidateId, asked.rootCandidateId, asked.requestedById], ['REQUESTED', c.id, c.id, account.ownerId]);
    assert.equal((await ask(c, after(T0, 1))).id, asked.id, 'asking twice is one request');

    const merge = await world.newSession(account, { mergeStatus: 'pending', mergeOperationOwner: randomUUID(), mergeTarget: 'main' });
    await prisma.workspace.update({ where: { id: account.workspaceId }, data: { repoUrl: `git@github.com:${c.project.repoUrl.split('github.com/')[1]}.git` } });
    await heard(account, after(T0, 5));
    const taking = await approveHold(db, { ...by(asked), approvedById: account.ownerId, limitMinutes: 60, now: after(T0, 5) });
    assert.deepEqual([taking.id, taking.state, taking.limitMinutes, taking.approvedById, taking.takingAt, taking.heldAt, taking.expiresAt],
      [asked.id, 'TAKING', 60, account.ownerId, after(T0, 5), null, null]);
    assert.equal((await approveHold(db, { ...by(asked), approvedById: account.ownerId, now: after(T0, 6) })).state, 'TAKING', 'pressed twice');

    await prisma.session.update({ where: { id: merge.id }, data: { mergeStatus: 'merged', mergeOperationOwner: null } });
    await reapLandingHolds(db, after(T0, 7));
    const held = await holdOf(asked.id);
    assert.deepEqual([held.state, held.heldAt, held.expiresAt], ['HELD', after(T0, 7), after(T0, 67)], 'the limit counts from when the branch is held');

    await world.candidates.cancelCandidateForOwner({
      ownerId: account.ownerId, projectId: c.project.projectId, candidateId: c.id, actingSessionId: undefined,
    });
    const draining = await holdOf(asked.id);
    assert.deepEqual([draining.state, draining.outcome, draining.freedAt], ['DRAINING', 'CANCELLED', null]);
    await reapLandingHolds(db, after(T0, 9));
    assert.deepEqual([(await holdOf(asked.id)).state, (await holdOf(asked.id)).freedAt], ['FREE', after(T0, 9)]);

    const refused = await ask(await submitted());
    const closed = await declineHold(db, by(refused));
    assert.deepEqual([closed.state, closed.outcome, closed.reason], ['CLOSED', null, 'DECLINED']);
    await assert.rejects(approveHold(db, { ...by(refused), approvedById: account.ownerId, now: T0 }), refusal('LANDING_HOLD_OUTDATED'));
    await assert.rejects(declineHold(db, by(asked)), refusal('LANDING_HOLD_OUTDATED'));
    await assert.rejects(releaseHold(db, by(refused)), refusal('LANDING_HOLD_OUTDATED'));
  });

  await t.test('two starts at the same moment leave one hold, and the other is told who has the branch', async () => {
    for (let round = 0; round < 5; round += 1) {
      const repo = newRepo();
      const [a, b] = [await submitted(await newProject(repo)), await submitted(await newProject(repo))];
      const waiting = await ask(b);
      const answers = await Promise.allSettled([
        start(a, T0), approveHold(db, { ...by(waiting), approvedById: account.ownerId, now: T0 }),
      ]);
      assert.deepEqual(answers.map((one) => one.status).sort(), ['fulfilled', 'rejected'], `round ${round}`);
      const active = await prisma.landingHold.findMany({ where: { repoKey: repo, state: { in: ['TAKING', 'HELD', 'DRAINING'] } } });
      assert.equal(active.length, 1);
      const { reason } = answers.find((one) => one.status === 'rejected') as PromiseRejectedResult;
      refusal('LANDING_HOLD_TAKEN')(reason);
      assert.deepEqual(reason.getResponse().takenBy, { holdId: active[0]!.id, projectId: active[0]!.projectId, candidateId: active[0]!.candidateId });
      if (active[0]!.id !== waiting.id) assert.equal((await holdOf(waiting.id)).state, 'REQUESTED', 'the request keeps waiting');

      // The database refuses a second one whoever writes it, in each of the three states.
      for (const state of ['TAKING', 'HELD', 'DRAINING']) {
        const { id: _id, requestFacts: _facts, figures: _figures, delayed: _delayed, ...copy } = active[0]!;
        await assert.rejects(prisma.landingHold.create({
          data: { ...copy, rootCandidateId: randomUUID(), candidateId: randomUUID(), state, outcome: state === 'DRAINING' ? 'EXPIRED' : null },
        }), /landing_hold_active_key|Unique constraint/);
      }
    }
  });

  await t.test('another account holds the same branch of the same repository on its own', async () => {
    const repo = newRepo();
    const mine = await start(await submitted(await newProject(repo)), T0);
    const others = await world.newAccount();
    // A merge under way in one account is not waited for in the other.
    await prisma.workspace.update({ where: { id: account.workspaceId }, data: { repoUrl: repo } });
    await heard(account, T0);
    await world.newSession(account, { mergeStatus: 'pending', mergeOperationOwner: randomUUID(), mergeTarget: 'main' });
    const theirs = await start(await submitted(await newProject(repo, others)), T0);
    assert.deepEqual([mine.state, theirs.state], ['HELD', 'HELD']);
    await releaseHold(db, { ...by(theirs), now: after(T0, 1) });
    assert.equal((await holdOf(mine.id)).state, 'HELD');
    await assert.rejects(releaseHold(db, { ownerId: others.ownerId, holdId: mine.id }), /not found/);
    await assert.rejects(extendHold(db, { ownerId: others.ownerId, holdId: mine.id }), /not found/);
    await prisma.session.updateMany({ where: { ownerId: account.ownerId, mergeStatus: 'pending' }, data: { mergeStatus: null, mergeOperationOwner: null } });
  });

  await t.test('TAKING waits for each write under way on the branch, and gives up on a lost runner after 2 minutes', async (sub) => {
    /** Puts a write under way in the candidate's repository, and gives back how it finishes. */
    type Write = (c: HoldCandidate, of: HoldAccount) => Promise<() => Promise<unknown>>;
    const merge = (data: Record<string, unknown>): Write => async (_c, of) => {
      const { id } = await world.newSession(of, { mergeStatus: 'pending', mergeOperationOwner: randomUUID(), ...data });
      return () => prisma.session.update({ where: { id }, data: { mergeStatus: 'merged', mergeOperationOwner: null } });
    };
    const landing = (state: string, targetRef = 'refs/heads/main'): Write => async (c, of) => {
      const other = await newProject(c.project.repoUrl, of);
      const { id } = await prisma.projectIntegrationJob.create({
        data: {
          projectId: other.projectId, ownerId: of.ownerId, codebaseId: other.codebaseId, kind: 'LAND_PROMOTION', serialKey: randomUUID(),
          targetRef, upstreamRef: 'refs/heads/main', sourceRef: 'refs/heads/project/x', state,
          ...(state === 'RUNNING' ? { runnerId: of.runnerId, claimLeaseOwner: randomUUID(), claimGeneration: 1, claimedAt: T0, heartbeatAt: T0, startedAt: T0 } : {}),
          idempotencyKey: randomUUID(),
        },
      });
      return () => prisma.projectIntegrationJob.update({ where: { id }, data: { state: 'CANCELLED', finishedAt: T0, runnerId: null, claimLeaseOwner: null } });
    };
    const push = (state: string): Write => async (_c, of) => {
      const { id } = await prisma.mainCheckoutRequest.create({
        data: {
          ownerId: of.ownerId, workspaceId: of.workspaceId, runnerId: of.runnerId, root: '/srv/hold', op: 'action', kind: 'push',
          requestId: randomUUID(), state, claimedAt: state === 'claimed' ? T0 : null, expiresAt: after(T0, 60),
        },
      });
      return () => prisma.mainCheckoutRequest.update({ where: { id }, data: { state: 'finished', finishedAt: T0, result: {} } });
    };
    const waitedFor: Record<string, Write> = {
      'a session merge into main': merge({ mergeTarget: 'main' }),
      'a session merge that has not named its branch': merge({ mergeTarget: null }),
      'a recovery Apply': merge({ mergeTarget: 'main', mergeRecoveryAction: 'apply' }),
      'a promotion that is landing': landing('RUNNING'),
      'a push from the main checkout': push('claimed'),
    };
    const notWaitedFor: Record<string, Write> = {
      'a session merge into another branch': merge({ mergeTarget: 'release' }),
      'a session merge no runner has claimed': merge({ mergeTarget: 'main', mergeOperationOwner: null }),
      'a recovery preview': merge({ mergeTarget: 'main', mergeRecoveryAction: 'preview' }),
      'a promotion on another branch': landing('RUNNING', 'refs/heads/release'),
      'a promotion no runner has claimed': landing('QUEUED'),
      'a push no runner has claimed': push('pending'),
    };
    async function underWay(write: Write) {
      const of = await world.newAccount();
      const c = await submitted(await newProject(newRepo(), of));
      await prisma.workspace.update({ where: { id: of.workspaceId }, data: { repoUrl: c.project.repoUrl } });
      const finish = await write(c, of);
      await heard(of, T0);
      return { of, finish, hold: await start(c, T0, 60) };
    }
    for (const [name, write] of Object.entries(waitedFor)) {
      await sub.test(name, async () => {
        const finished = await underWay(write);
        assert.equal(finished.hold.state, 'TAKING');
        // Its runner is still heard from, so it is waited for as long as it takes.
        await heard(finished.of, after(T0, 10));
        await reapLandingHolds(db, after(T0, 11));
        assert.equal((await holdOf(finished.hold.id)).state, 'TAKING');
        await finished.finish();
        await reapLandingHolds(db, after(T0, 11));
        assert.deepEqual([(await holdOf(finished.hold.id)).state, (await holdOf(finished.hold.id)).expiresAt], ['HELD', after(T0, 71)]);

        const lost = await underWay(write);
        await reapLandingHolds(db, new Date(after(T0, 2).getTime() - 1));
        assert.equal((await holdOf(lost.hold.id)).state, 'TAKING', 'not before 2 minutes');
        await reapLandingHolds(db, after(T0, 2));
        assert.equal((await holdOf(lost.hold.id)).state, 'HELD');
      });
    }
    for (const [name, write] of Object.entries(notWaitedFor)) {
      await sub.test(`not ${name}`, async () => assert.equal((await underWay(write)).hold.state, 'HELD'));
    }
    await sub.test('nor its own landing, but another landing on the branch', async () => {
      const of = await world.newAccount();
      const landingNow = async (repo: string) => {
        const c = await world.judged(await submitted(await newProject(repo, of)));
        await world.pass(c);
        assert.equal((await rowOf(c.id)).state, 'LANDING');
        return c;
      };
      const now = new Date();
      const own = await start(await landingNow(newRepo()), now);
      assert.equal(own.state, 'HELD');
      await releaseHold(db, { ...by(own), now });
      assert.equal((await holdOf(own.id)).state, 'DRAINING', 'given back while it lands, the branch is free once it has landed');
      await reapLandingHolds(db, after(now, 3));
      assert.equal((await holdOf(own.id)).state, 'FREE');

      const repo = newRepo();
      await landingNow(repo);
      const other = await start(await submitted(await newProject(repo, of)), now);
      assert.equal(other.state, 'TAKING');
      // No runner took that landing, so after 2 minutes it is waited for no longer.
      await reapLandingHolds(db, after(now, 3));
      assert.equal((await holdOf(other.id)).state, 'HELD');
    });
    await sub.test('and a branch it never gets is given up after the limit', async () => {
      const stuck = await underWay(waitedFor['a session merge into main']!);
      await heard(stuck.of, after(T0, 60));
      await reapLandingHolds(db, after(T0, 59));
      assert.equal((await holdOf(stuck.hold.id)).state, 'TAKING');
      await reapLandingHolds(db, after(T0, 60));
      const ended = await holdOf(stuck.hold.id);
      assert.deepEqual([ended.state, ended.outcome], ['DRAINING', 'EXPIRED'], 'the merge is still under way');
      await stuck.finish();
      await reapLandingHolds(db, after(T0, 61));
      assert.equal((await holdOf(stuck.hold.id)).state, 'FREE');
    });
  });

  await t.test('the limit is one measured round times 1.5, to the half hour, at most 3 hours', async () => {
    /** A round of the project that was judged: Prepare 4, Plan 6, two stages, Judge 5 minutes. */
    async function round(c: HoldCandidate, stages: number[][], reused?: string) {
      const { landingId } = await rowOf(c.id);
      let at = T0;
      const later = (count: number) => (at = after(at, count));
      await prisma.projectIntegrationJob.updateMany({
        where: { landingId, kind: 'PREPARE_CANDIDATE' }, data: { state: 'READY', startedAt: at, finishedAt: later(4) },
      });
      const plan = await prisma.projectLandingPlan.create({
        data: {
          candidateId: c.id, ownerId: account.ownerId, candidateCommitSha: sha(), candidateTreeSha: sha(), riskLevel: 'LOW',
          rationale: 'x', createdAt: later(6),
        },
      });
      const ids: string[] = [];
      for (const [stageIndex, steps] of stages.entries()) {
        const startedAt = at;
        for (const took of steps) {
          const step = await prisma.projectLandingPlanStep.create({
            data: {
              planId: plan.id, candidateId: c.id, ownerId: account.ownerId, stageIndex, kind: 'SHELL', name: 'unit', why: 'x', spec: {},
              ...(reused
                ? { status: 'REUSED', reusedStepId: reused, startedAt, finishedAt: startedAt }
                : { status: 'PASSED', startedAt, finishedAt: after(startedAt, took) }),
            },
          });
          ids.push(step.id);
        }
        later(reused ? 0 : Math.max(...steps));
      }
      const gate = await world.newSession(account, { finishedAt: later(5) });
      await prisma.projectLandingCandidate.update({
        where: { id: c.id }, data: { state: 'CANCELLED', settledAt: at, gateVerdict: 'PASS', policySessionId: gate.id },
      });
      return ids;
    }
    const limit = async (c: HoldCandidate) => {
      const hold = await start(c, T0);
      await releaseHold(db, { ...by(hold), now: T0 });
      return [(hold.requestFacts as unknown as LandingHoldRequestFacts).checkMinutes, hold.limitMinutes];
    };

    const project = await newProject();
    assert.deepEqual(await limit(await submitted(project)), [null, 180], 'nothing measured yet');
    await prisma.projectLandingCandidate.updateMany({ where: { projectId: project.projectId }, data: { state: 'CANCELLED', settledAt: T0 } });

    // 4 + 6 + (20, the slower of two) + 10 + 5 = 45 → 67.5 → 60.
    const first = await submitted(project);
    const [slowStep] = await round(first, [[20, 12], [10]]);
    const second = await submitted(project);
    assert.deepEqual(await limit(second), [45, 60]);
    // A round that reused the 20-minute step ran no check itself. 4 + 6 + 20 + 5 = 35 → 52.5 → 60.
    await round(second, [[0]], slowStep);
    const third = await submitted(project);
    assert.deepEqual(await limit(third), [35, 60]);
    // 4 + 6 + 45 + 5 = 60 → 90.
    await round(third, [[45]]);
    const fourth = await submitted(project);
    assert.deepEqual(await limit(fourth), [60, 90]);
    // 4 + 6 + 185 + 5 = 200 → 300 → the maximum.
    await round(fourth, [[185]]);
    assert.deepEqual(await limit(await submitted(project)), [200, 180]);

    // A person may choose another limit, up to the same maximum.
    for (const wrong of [0, 181, 30.5]) await assert.rejects(start(await submitted(), T0, wrong), /limitMinutes/);
  });

  await t.test('an extension moves the end, may pass 3 hours, and is counted', async () => {
    const hold = await start(await submitted(), T0, 180);
    await prisma.landingHold.update({ where: { id: hold.id }, data: { remindedAt: after(T0, 150) } });
    const once = await extendHold(db, { ...by(hold), now: after(T0, 170) });
    assert.deepEqual([once.expiresAt, once.extensionCount, once.extendedMinutes, once.remindedAt], [after(T0, 210), 1, 30, null]);
    await reapLandingHolds(db, after(T0, 209));
    assert.equal((await holdOf(hold.id)).state, 'HELD');
    // Pressed just after the limit, before the reaper came: the 30 minutes count from now.
    const twice = await extendHold(db, { ...by(hold), now: after(T0, 211) });
    assert.deepEqual([twice.expiresAt, twice.extensionCount, twice.extendedMinutes], [after(T0, 241), 2, 60]);
    await reapLandingHolds(db, after(T0, 241));
    assert.equal((await holdOf(hold.id)).outcome, 'EXPIRED');
    await assert.rejects(extendHold(db, { ...by(hold), now: after(T0, 241) }), refusal('LANDING_HOLD_OUTDATED'));
  });

  await t.test('released early, it is free at once and the landing goes on', async () => {
    const c = await submitted();
    const hold = await start(c, T0, 60);
    const released = await releaseHold(db, { ...by(hold), now: after(T0, 10) });
    assert.deepEqual([released.state, released.outcome, released.endedAt, released.freedAt], ['FREE', 'RELEASED', after(T0, 10), after(T0, 10)]);
    assert.deepEqual(await releaseHold(db, { ...by(hold), now: after(T0, 20) }), released, 'released twice');
    assert.equal((await rowOf(c.id)).state, 'PREPARING');
  });

  await t.test('switched off with holds in flight, requests close and holds are given back', async () => {
    const [held, asked] = [await start(await submitted(), T0, 60), await ask(await submitted())];
    const before = process.env.ORBIT_LANDING_HOLD_REPOS;
    delete process.env.ORBIT_LANDING_HOLD_REPOS;
    await reapLandingHolds(db, after(T0, 1));
    process.env.ORBIT_LANDING_HOLD_REPOS = before;
    assert.deepEqual([(await holdOf(held.id)).state, (await holdOf(held.id)).outcome, (await holdOf(held.id)).reason], ['FREE', 'RELEASED', 'SWITCHED_OFF']);
    assert.deepEqual([(await holdOf(asked.id)).state, (await holdOf(asked.id)).reason], ['CLOSED', 'OUTDATED']);
    assert.equal((await rowOf(held.candidateId)).state, 'PREPARING');
  });

  await t.test('at the limit it ends, also after a restart, through the once-a-minute reaper, and the landing goes on', async (sub) => {
    const c = await submitted();
    const hold = await start(c, T0, 60);
    await reapLandingHolds(db, new Date(after(T0, 60).getTime() - 1));
    assert.equal((await holdOf(hold.id)).state, 'HELD');

    // A server that has just started: nothing in memory, only its timer.
    sub.mock.timers.enable({ apis: ['setInterval', 'Date'], now: after(T0, 59) });
    const restarted = world.newCandidateService();
    restarted.onModuleInit();
    sub.after(() => restarted.onModuleDestroy());
    sub.mock.timers.tick(minutes(1));
    const other = prismaClientFor(URL!) as unknown as PrismaService;
    sub.after(() => other.$disconnect());
    for (let tries = 0; tries < 200; tries += 1) {
      if ((await holdOf(hold.id)).state === 'FREE') break;
      await delay(50);
    }
    const ended = await other.landingHold.findUniqueOrThrow({ where: { id: hold.id } });
    assert.deepEqual([ended.state, ended.outcome, ended.reason, ended.endedAt], ['FREE', 'EXPIRED', null, after(T0, 60)]);
    assert.equal((await rowOf(c.id)).state, 'PREPARING', 'the landing itself is untouched');
  });
});
