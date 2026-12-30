/**
 * How a hold ends with the landing it is for (docs/landing-hold-design.md R1, R3 and R5), through the real candidate,
 * Policy Gate and relay services over PostgreSQL. Asking, taking and the limit itself are landing-hold.pg.spec.ts's.
 *
 *   bash scripts/run-pg-spec.sh src/apiserver/src/projects/landing-hold-endings.pg.spec.ts
 */
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { test } from 'node:test';

import { after, landingHoldWorld, sha, type HoldCandidate } from '../test-support/landing-hold-world';
import { MAX_NON_CLEAN_CATCH_UPS } from './landing-candidate';
import { reapLandingHolds, releaseHold, requestHold } from './landing-hold';
import { regateWaitingCandidatesInTx } from './landing-owner-reach';

const URL = process.env.COORDINATOR_PG_URL;

test('a hold ends with its landing, and goes on through a catch-up', { skip: !URL, timeout: 300_000 }, async (t) => {
  const world = await landingHoldWorld(t, URL!);
  const { prisma, db, account: { ownerId }, submitted, planned, judged, stepDone, verdict, pass, approve, newProject, holdOf, rowOf } = world;
  const start = (c: HoldCandidate, now = new Date(), limitMinutes = 60) => world.start(c, now, limitMinutes);
  const needsOwner = (c: HoldCandidate, needsOwnerReason = 'OWNER_JUDGMENT') => verdict(c, {
    verdict: 'NEEDS_OWNER', summary: 'A person decides.', needsOwnerReason, ownerBrief: 'Merge it?',
  });
  /** A judged candidate whose approval card went to the owner. */
  async function withOwner() {
    const c = await judged(await submitted(await newProject(undefined, undefined, 'ASK_OWNER')));
    await pass(c);
    assert.equal((await rowOf(c.id)).state, 'AWAITING_OWNER');
    return c;
  }
  const decided = (c: HoldCandidate) => ({
    ownerId, projectId: c.project.projectId, candidateId: c.id, actingSessionId: undefined,
  });
  // A hold is written under a savepoint, whose number is not its transaction's, so xmin does not tell: a trigger notes it.
  await prisma.$executeRaw`CREATE TABLE hold_spec_writes (at bigserial, row_id uuid, tx xid8)`;
  await prisma.$executeRaw`CREATE FUNCTION hold_spec_note() RETURNS trigger LANGUAGE plpgsql AS $$
    BEGIN INSERT INTO hold_spec_writes (row_id, tx) VALUES (NEW."id", pg_current_xact_id()); RETURN NULL; END $$`;
  await prisma.$executeRaw`CREATE TRIGGER hold_spec_note AFTER UPDATE ON "project_landing_candidate" FOR EACH ROW EXECUTE FUNCTION hold_spec_note()`;
  await prisma.$executeRaw`CREATE TRIGGER hold_spec_note AFTER UPDATE ON "landing_hold" FOR EACH ROW EXECUTE FUNCTION hold_spec_note()`;
  /** The transactions that last wrote a candidate and a hold. */
  async function writtenBy(candidateId: string, holdId: string) {
    const [row] = await prisma.$queryRaw<Array<{ candidate: string; hold: string }>>`
      SELECT (SELECT tx::text FROM hold_spec_writes WHERE row_id = ${candidateId}::uuid ORDER BY at DESC LIMIT 1) AS "candidate",
             (SELECT tx::text FROM hold_spec_writes WHERE row_id = ${holdId}::uuid ORDER BY at DESC LIMIT 1) AS "hold"`;
    return row!;
  }

  type Ending = { state: string; outcome: string; reason?: string; run: () => Promise<{ c: HoldCandidate; end: () => Promise<unknown> }> };
  const prepared = (outcome: 'CONFLICT' | 'FAILED') => async () => {
    const c = await submitted();
    return { c, end: () => world.candidates.onPrepareCompleted({ ownerId, candidateId: c.id, outcome, conflicts: ['a.ts'] }) };
  };
  const landing = async () => {
    const c = await judged(await submitted());
    await pass(c);
    return c;
  };
  const endings: Record<string, Ending> = {
    'it lands': { state: 'LANDED', outcome: 'LANDED', run: async () => { const c = await landing(); return { c, end: () => world.land(c) }; } },
    'it opens a pull request': {
      state: 'PULL_REQUEST', outcome: 'PULL_REQUEST', run: async () => { const c = await landing(); return { c, end: () => world.opensPullRequest(c) }; },
    },
    'it cannot be prepared': { state: 'FAILED', outcome: 'FAILED', run: prepared('FAILED') },
    'it conflicts': { state: 'CONFLICT', outcome: 'FAILED', reason: 'CONFLICT', run: prepared('CONFLICT') },
    'its reviewer rejects it': {
      state: 'FAILED', outcome: 'FAILED',
      run: async () => { const c = await judged(await submitted()); return { c, end: () => verdict(c, { verdict: 'FAIL', summary: 'Broken.' }) }; },
    },
    'its reviewer cannot be started': {
      state: 'FAILED', outcome: 'FAILED',
      run: async () => {
        const c = await judged(await submitted());
        return { c, end: () => world.policyGate.failCandidateOnGateSpawnError({ ownerId, candidateId: c.id, state: 'JUDGING', error: new Error('no runner') }) };
      },
    },
    'its reviewer is gone': {
      state: 'FAILED', outcome: 'FAILED',
      run: async () => {
        const c = await judged(await submitted());
        await prisma.projectLandingCandidate.update({ where: { id: c.id }, data: { policySessionId: randomUUID() } });
        return { c, end: () => world.candidates.reapOrphanedPolicyGateCandidates({ now: after(new Date(), 24 * 60) }) };
      },
    },
    'it is stopped': {
      state: 'CANCELLED', outcome: 'CANCELLED',
      run: async () => { const c = await submitted(); return { c, end: () => world.candidates.cancelCandidateForOwner(decided(c)) }; },
    },
    'the owner declines it': {
      state: 'DECLINED', outcome: 'CANCELLED', run: async () => { const c = await withOwner(); return { c, end: () => world.candidates.declineCandidate(decided(c)) }; },
    },
    'a new landing replaces it': {
      state: 'SUPERSEDED', outcome: 'CANCELLED',
      run: async () => {
        const c = await submitted();
        return { c, end: () => world.candidates.cancelOrSupersedeCandidate({ ownerId, candidateId: c.id, targetState: 'SUPERSEDED', reason: 'replaced' }) };
      },
    },
    'the landing rules change': {
      state: 'SUPERSEDED', outcome: 'CANCELLED',
      run: async () => {
        const c = await withOwner();
        const { projectId } = c.project;
        return { c, end: () => prisma.$transaction(async (tx) => {
          await tx.projectLandingPolicy.update({ where: { projectId }, data: { policyRevision: 2 } });
          await regateWaitingCandidatesInTx(tx, { ownerId, projectId, now: new Date() });
        }) };
      },
    },
  };
  for (const [name, ending] of Object.entries(endings)) {
    await t.test(`it ends when ${name}, in the same transaction`, async () => {
      const { c, end } = await ending.run();
      const hold = await start(c);
      assert.equal(hold.state, 'HELD');
      await end();
      assert.equal((await rowOf(c.id)).state, ending.state);
      const ended = await holdOf(hold.id);
      assert.deepEqual([ended.state, ended.outcome, ended.reason], ['DRAINING', ending.outcome, ending.reason ?? null]);
      assert.ok(ended.endedAt);
      const by = await writtenBy(c.id, hold.id);
      assert.equal(by.hold, by.candidate);
      await reapLandingHolds(db);
      assert.equal((await holdOf(hold.id)).state, 'FREE');
    });
  }

  await t.test('a request closes when its landing ends', async () => {
    const c = await submitted();
    const asked = await requestHold(db, { ownerId, projectId: c.project.projectId, candidateId: c.id });
    await world.candidates.cancelCandidateForOwner(decided(c));
    assert.deepEqual([(await holdOf(asked.id)).state, (await holdOf(asked.id)).outcome, (await holdOf(asked.id)).reason], ['CLOSED', null, 'OUTDATED']);
    await assert.rejects(start(c), /ended or moved on/);
  });

  await t.test('one red step does not end it: the reviewer has yet to say', async () => {
    const { candidate: c, stepJobIds } = await planned(await submitted(), 2);
    const hold = await start(c);
    await stepDone(c, stepJobIds[0]!, false);
    await reapLandingHolds(db);
    assert.equal((await holdOf(hold.id)).state, 'HELD', 'with the other step still running');
    await stepDone(c, stepJobIds[1]!);
    assert.equal((await rowOf(c.id)).state, 'JUDGING');
    await reapLandingHolds(db);
    assert.equal((await holdOf(hold.id)).state, 'HELD', 'and with every step done');
    await verdict(c, { verdict: 'FAIL', summary: 'The red step is right.' });
    assert.equal((await holdOf(hold.id)).outcome, 'FAILED');
  });

  await t.test('two catch-ups in a row keep the hold and its limit, and it ends when the last one lands', async () => {
    const first = await landing();
    const hold = await start(first);
    await world.targetMoved(first);
    const second = await world.childOf(first);
    let now = await holdOf(hold.id);
    assert.deepEqual([now.state, now.candidateId, now.rootCandidateId, now.expiresAt], ['HELD', second.id, first.id, hold.expiresAt]);
    assert.equal((await writtenBy(first.id, hold.id)).candidate, (await writtenBy(second.id, hold.id)).hold, 'moved as the catch-up is created');
    assert.equal((await start(second)).id, hold.id, 'and it cannot be held twice');

    const checked = await judged(second);
    await pass(checked);
    await world.targetMoved(checked);
    const third = await world.childOf(checked);
    now = await holdOf(hold.id);
    assert.deepEqual([now.state, now.candidateId, now.heldAt, now.expiresAt, now.limitMinutes], ['HELD', third.id, hold.heldAt, hold.expiresAt, 60]);
    // The limit is the first one's, however late the round began.
    await reapLandingHolds(db, new Date(hold.expiresAt!.getTime() - 1));
    assert.equal((await holdOf(hold.id)).state, 'HELD');

    const last = await judged(third);
    await pass(last);
    await world.land(last);
    assert.equal((await holdOf(hold.id)).outcome, 'LANDED');
    assert.equal(await prisma.landingHold.count({ where: { projectId: first.project.projectId } }), 1);
  });

  await t.test('it ends when the catch-ups run out', async () => {
    const c = await landing();
    await prisma.projectLandingCandidate.update({ where: { id: c.id }, data: { nonCleanCatchUpCount: MAX_NON_CLEAN_CATCH_UPS } });
    const hold = await start(c);
    await world.targetMoved(c);
    assert.equal((await rowOf(c.id)).failureCode, 'TARGET_MOVED_EXHAUSTED');
    assert.equal((await holdOf(hold.id)).outcome, 'FAILED');
  });

  await t.test('once it has ended, no round of the landing takes it again by itself', async () => {
    const c = await landing();
    const hold = await start(c);
    await releaseHold(db, { ownerId, holdId: hold.id });
    await world.targetMoved(c);
    const again = await world.childOf(c);
    const checked = await judged(again);
    await reapLandingHolds(db);
    await pass(checked);
    await reapLandingHolds(db, after(new Date(), 5));
    await world.land(checked);
    assert.deepEqual((await prisma.landingHold.findMany({ where: { projectId: c.project.projectId } })).map((one) => [one.id, one.state, one.outcome, one.candidateId]),
      [[hold.id, 'FREE', 'RELEASED', c.id]]);
  });

  await t.test('it waits 15 minutes for the owner\'s approval, from when the card is theirs', async () => {
    const c = await withOwner();
    const at = new Date();
    const hold = await start(c, at);
    assert.deepEqual(hold.awaitingOwnerSince, at, 'a landing that was waiting already counts from the start of the hold');
    await reapLandingHolds(db, new Date(after(at, 15).getTime() - 1));
    assert.equal((await holdOf(hold.id)).state, 'HELD');
    await reapLandingHolds(db, after(at, 15));
    const ended = await holdOf(hold.id);
    assert.deepEqual([ended.state, ended.outcome, ended.reason, ended.endedAt], ['FREE', 'EXPIRED', 'OWNER_NO_ANSWER', after(at, 15)]);
    assert.equal((await rowOf(c.id)).state, 'AWAITING_OWNER', 'the approval still waits');

    // Reaching the owner while the branch is held.
    const later = await judged(await submitted(await newProject(undefined, undefined, 'ASK_OWNER')));
    const held = await start(later);
    assert.equal(held.awaitingOwnerSince, null);
    await pass(later);
    const since = (await holdOf(held.id)).awaitingOwnerSince;
    assert.ok(since);
    // An answer in time: it is on its way to land, and the 15 minutes no longer count.
    await approve(later);
    assert.equal((await holdOf(held.id)).awaitingOwnerSince, null);
    await reapLandingHolds(db, after(since, 20));
    assert.equal((await holdOf(held.id)).state, 'HELD');
    await world.land(later);
    assert.equal((await holdOf(held.id)).outcome, 'LANDED');
  });

  await t.test('while the coordinator has the decision, the 15 minutes start when the owner is asked', async () => {
    const c = await judged(await submitted());
    const hold = await start(c);
    await needsOwner(c);
    assert.equal((await rowOf(c.id)).ownerReviewHolder, 'COORDINATOR');
    await reapLandingHolds(db, after(new Date(), 20));
    assert.deepEqual([(await holdOf(hold.id)).state, (await holdOf(hold.id)).awaitingOwnerSince], ['HELD', null]);

    // The coordinator asks the owner about this landing.
    const asked = after(new Date(), 21);
    const question = await prisma.projectOpenItem.create({
      data: {
        projectId: c.project.projectId, ownerId, kind: 'COORDINATOR_QUESTION', state: 'OPEN', assignee: 'OWNER', assigneeReason: 'DEFAULT',
        dedupeKey: randomUUID(), title: 'Merge it?', payload: { landingApproval: { candidateId: c.id } }, waitingSince: asked, assignedAt: asked,
      },
    });
    await reapLandingHolds(db, asked);
    assert.deepEqual((await holdOf(hold.id)).awaitingOwnerSince, asked);
    await prisma.projectOpenItem.update({ where: { id: question.id }, data: { state: 'RESOLVED', resolution: 'ANSWERED', resolvedAt: asked, resolvedBy: 'USER' } });
    await reapLandingHolds(db, after(asked, 1));
    assert.equal((await holdOf(hold.id)).awaitingOwnerSince, null, 'answered');

    // The coordinator did nothing, so the card went to the owner.
    await prisma.projectLandingCandidate.update({ where: { id: c.id }, data: { ownerReviewEscalateAt: asked } });
    const handed = after(asked, 2);
    assert.deepEqual((await world.candidates.surfaceOwnerReviewsDue(handed)).filter((id) => id === c.id), [c.id]);
    assert.deepEqual((await holdOf(hold.id)).awaitingOwnerSince, handed);
    await reapLandingHolds(db, after(handed, 15));
    assert.equal((await holdOf(hold.id)).reason, 'OWNER_NO_ANSWER');
  });

  await t.test('the limit does not cut off a landing that has passed', async () => {
    const project = await newProject();
    const ahead = await judged(await submitted(project));
    await pass(ahead);
    const c = await judged(await submitted(await newProject(project.repoUrl)));
    const now = new Date();
    // The landing ahead is under way, and is waited for no longer once nobody has taken it for 2 minutes.
    const hold = await start(c, now);
    await reapLandingHolds(db, after(now, 3));
    assert.equal((await holdOf(hold.id)).state, 'HELD');
    const late = after(now, 600);
    await pass(c);
    assert.equal((await rowOf(c.id)).state, 'QUEUED_TO_LAND');
    await reapLandingHolds(db, late);
    assert.equal((await holdOf(hold.id)).state, 'HELD', 'queued to land');
    await world.land(ahead);
    assert.equal((await rowOf(c.id)).state, 'LANDING');
    await reapLandingHolds(db, late);
    assert.equal((await holdOf(hold.id)).state, 'HELD', 'landing');
    // Main moved after all, so it has to be checked again: now the limit, long past, counts.
    await world.targetMoved(c, sha());
    await reapLandingHolds(db, late);
    assert.equal((await holdOf(hold.id)).outcome, 'EXPIRED');
    const child = await world.childOf(c);
    assert.equal((await rowOf(child.id)).state, 'PREPARING', 'and the landing goes on without the hold');
  });

  await t.test('a hold left on a landing that moved without it is brought along a minute later', async () => {
    const c = await landing();
    const hold = await start(c);
    await world.targetMoved(c);
    const child = await world.childOf(c);
    await prisma.landingHold.update({ where: { id: hold.id }, data: { candidateId: c.id } });
    await reapLandingHolds(db);
    assert.deepEqual([(await holdOf(hold.id)).state, (await holdOf(hold.id)).candidateId], ['HELD', child.id]);
    await prisma.projectLandingCandidate.update({ where: { id: child.id }, data: { state: 'CANCELLED', settledAt: new Date() } });
    await reapLandingHolds(db);
    assert.equal((await holdOf(hold.id)).outcome, 'CANCELLED');
  });

  // ── A hold that cannot follow its landing ──────────────────────────────────────────────────────

  /** Runs `work` while nothing can read or write `landing_hold`. */
  async function withoutHolds(work: () => Promise<unknown>) {
    await prisma.$executeRaw`ALTER TABLE "landing_hold" RENAME TO "landing_hold_gone"`;
    try {
      await work();
    } finally {
      await prisma.$executeRaw`ALTER TABLE "landing_hold_gone" RENAME TO "landing_hold"`;
    }
  }
  /** Runs `work` while every UPDATE of a hold raises: `raise` is the body of the trigger. */
  async function withFailingHolds(raise: string, work: () => Promise<unknown>) {
    await prisma.$executeRawUnsafe(`CREATE FUNCTION hold_spec_raise() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN ${raise} END $$`);
    await prisma.$executeRaw`CREATE TRIGGER hold_spec_raise BEFORE UPDATE ON "landing_hold" FOR EACH ROW EXECUTE FUNCTION hold_spec_raise()`;
    try {
      await work();
    } finally {
      await prisma.$executeRaw`DROP TRIGGER hold_spec_raise ON "landing_hold"`;
      await prisma.$executeRaw`DROP FUNCTION hold_spec_raise()`;
    }
  }

  for (const on of [false, true]) {
    await t.test(`with the switch ${on ? 'on' : 'off'}, a landing lands and ends also when no hold can be read`, async () => {
      const [lands, stops, conflicts] = [await landing(), await submitted(), await submitted()];
      const repos = process.env.ORBIT_LANDING_HOLD_REPOS;
      if (!on) delete process.env.ORBIT_LANDING_HOLD_REPOS;
      try {
        await withoutHolds(async () => {
          await world.land(lands);
          await world.candidates.cancelCandidateForOwner(decided(stops));
          await world.candidates.onPrepareCompleted({ ownerId, candidateId: conflicts.id, outcome: 'CONFLICT', conflicts: ['a.ts'] });
        });
      } finally {
        process.env.ORBIT_LANDING_HOLD_REPOS = repos;
      }
      const states = await Promise.all([lands, stops, conflicts].map(async (c) => (await rowOf(c.id)).state));
      assert.deepEqual(states, ['LANDED', 'CANCELLED', 'CONFLICT']);
    });
  }

  await t.test('a hold that cannot be written stays as it was, figures included, and still ends at its limit', async () => {
    const now = new Date();
    const c = await landing();
    const hold = await start(c, now, 60);
    const before = await holdOf(hold.id);
    assert.equal(before.state, 'HELD');
    await withFailingHolds(`RAISE EXCEPTION 'this hold cannot be written';`, () => world.land(c));
    assert.equal((await rowOf(c.id)).state, 'LANDED');
    assert.deepEqual(await holdOf(hold.id), before);
    // Whatever keeps it from following its landing for good, the limit ends it.
    await withFailingHolds(
      `IF NEW."outcome" = 'LANDED' OR NEW."figures" IS DISTINCT FROM OLD."figures" THEN RAISE EXCEPTION 'it cannot follow'; END IF; RETURN NEW;`,
      async () => {
        await reapLandingHolds(db, after(now, 59));
        assert.equal((await holdOf(hold.id)).state, 'HELD');
        await reapLandingHolds(db, after(now, 60));
      },
    );
    assert.equal((await holdOf(hold.id)).outcome, 'EXPIRED');
  });

  await t.test('a conflict with another transaction is tried again as a whole, and the hold ends with its landing', async () => {
    const c = await landing();
    const hold = await start(c);
    // A sequence keeps its count when the transaction that moved it is rolled back.
    await prisma.$executeRaw`CREATE SEQUENCE hold_spec_tries`;
    try {
      await withFailingHolds(
        `IF nextval('hold_spec_tries') = 1 THEN RAISE EXCEPTION 'could not serialize access' USING ERRCODE = 'serialization_failure'; END IF; RETURN NEW;`,
        () => world.land(c),
      );
      const [{ tries }] = await prisma.$queryRaw<[{ tries: number }]>`SELECT last_value::int AS "tries" FROM hold_spec_tries`;
      assert.ok(tries > 1, `the hold was written ${tries} time(s)`);
    } finally {
      await prisma.$executeRaw`DROP SEQUENCE hold_spec_tries`;
    }
    assert.equal((await rowOf(c.id)).state, 'LANDED');
    assert.equal((await holdOf(hold.id)).outcome, 'LANDED');
    const by = await writtenBy(c.id, hold.id);
    assert.equal(by.hold, by.candidate);
  });
});
