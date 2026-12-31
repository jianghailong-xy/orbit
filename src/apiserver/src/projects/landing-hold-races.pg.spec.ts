/**
 * The ten moments at which a merge could be lost, or go in twice, around a hold (docs/landing-hold-design.md,
 * docs/design/parallel-landing-queue.md §3.12.2). Two API servers with their own connections run the real services, and
 * each case makes its race happen in a known order in one of two ways:
 *
 *   `inOrder`  a third connection keeps a lock both sides need until PostgreSQL shows them both waiting for it, one after
 *              the other, and then lets go;
 *   `pauseAt`  one server stands still just before a transaction begins, or with all its writes made and not committed.
 *
 * Then the same two sides are let loose on each other without any order, RACE_ROUNDS times.
 *
 *   bash scripts/run-pg-spec.sh src/apiserver/src/projects/landing-hold-races.pg.spec.ts
 */
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { test } from 'node:test';

import { Prisma, type LandingHold } from '@prisma/client';
import { MAIN_CHECKOUT_GIT_CAPABILITY, SESSION_MERGE_BESIDE_TURN_V1, SESSION_MERGE_RECOVERY_V1, type SessionMergeResultRequest } from '@orbit/shared';
import { Client } from 'pg';

import { worktreeOperationFenceSql } from '../common/session-inbox-fence';
import { prismaClientFor } from '../prisma/prisma-client';
import type { PrismaService } from '../prisma/prisma.service';
import { RealtimeService } from '../realtime/realtime.service';
import { RunnerApiController } from '../runner-api/runner-api.controller';
import { settleQueuedCommit } from '../sessions/queued-merge';
import { SessionsService } from '../sessions/sessions.service';
import { landingHoldWorld, sha, type HoldAccount, type HoldCandidate } from '../test-support/landing-hold-world';
import { MainCheckoutService } from '../workspaces/main-checkout.service';
import { approveHold, reapLandingHolds, releaseHold, requestHold, startHold } from './landing-hold';
import { landingHoldsInUse } from './landing-hold-check';
import { LandingHoldLineService } from './landing-hold-line.service';

const URL = process.env.COORDINATOR_PG_URL;
const ROUNDS = Number(process.env.RACE_ROUNDS ?? 6);
const BASE = sha();

type Point = 'begin' | 'commit';
interface Pause {
  /** The server has got there. */
  reached: Promise<void>;
  go(): void;
  /** The server dies there: its connections are cut by PostgreSQL, so what was not committed is rolled back. */
  die(): Promise<void>;
}

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
const settledOf = <T>(work: Promise<T>): Promise<PromiseSettledResult<T>> => Promise.allSettled([work]).then(([one]) => one!);

test('no merge is lost or repeated when a hold starts or ends', { skip: !URL, timeout: 900_000 }, async (t) => {
  const world = await landingHoldWorld(t, URL!, { line: true });
  const { prisma, side, judged, submitted, newProject, holdOf, rowOf } = world;
  const lease = randomUUID();

  /** One API server: its own connections, and points at which it can be made to stand still. */
  async function server(name: string) {
    const application = `race-${name}-${randomUUID().slice(0, 8)}`;
    const client = prismaClientFor(`${URL}${URL!.includes('?') ? '&' : '?'}application_name=${application}`);
    const pauses: Array<{ at: Point; reach: () => Promise<void> }> = [];
    const reach = async (at: Point) => {
      const index = pauses.findIndex((pause) => pause.at === at);
      if (index >= 0) await pauses.splice(index, 1)[0]!.reach();
    };
    const db = new Proxy(client, {
      get(target, property) {
        const own = Reflect.get(target, property) as unknown;
        if (property !== '$transaction') return typeof own === 'function' ? own.bind(target) : own;
        return async (work: (tx: Prisma.TransactionClient) => Promise<unknown>, options?: object) => {
          await reach('begin');
          return target.$transaction(async (tx) => {
            const answer = await work(tx);
            await reach('commit');
            return answer;
          }, options);
        };
      },
    }) as unknown as PrismaService;
    const quiet = new Proxy({}, { get: () => async () => undefined });
    const sessions = new SessionsService(db, { notifySessionQueued: () => undefined } as never, quiet as never);
    const line = new LandingHoldLineService(db, sessions, quiet as never);
    const realtime = new RealtimeService(db, quiet as never);
    const api = new RunnerApiController(
      db, { notifySessionQueued() {} } as never, realtime, {} as never, {} as never, {} as never, {} as never,
      undefined, undefined, undefined, undefined, sessions,
    );
    /** Stand still the next time it gets to this point. */
    const pauseAt = (at: Point): Pause => {
      let arrived!: () => void;
      let leave!: (dead: boolean) => void;
      const reached = new Promise<void>((resolve) => { arrived = resolve; });
      const left = new Promise<boolean>((resolve) => { leave = resolve; });
      pauses.push({ at, reach: async () => {
        arrived();
        if (await left) throw new Error('this server has stopped');
      } });
      return {
        reached,
        go: () => leave(false),
        die: async () => {
          await side.query('SELECT pg_terminate_backend(pid) FROM pg_stat_activity WHERE application_name = $1', [application]);
          leave(true);
        },
      };
    };
    t.after(() => client.$disconnect().catch(() => undefined));
    return { db, sessions, line, realtime, api, pauseAt, checkout: new MainCheckoutService(db) };
  }
  type Server = Awaited<ReturnType<typeof server>>;
  const [A, B] = [await server('a'), await server('b')];

  /** Until this many connections wait for a lock: the proof that the sides of a race have met. */
  async function waiting(count: number): Promise<void> {
    const deadline = Date.now() + 4_000;
    for (;;) {
      const { rows } = await side.query(`SELECT count(*)::int AS n FROM pg_stat_activity
        WHERE wait_event_type = 'Lock' AND datname = current_database()`);
      if (rows[0].n >= count) return;
      assert.ok(Date.now() < deadline, `only ${rows[0].n} of ${count} sides wait for the lock: they did not meet`);
      await sleep(5);
    }
  }

  /** Start each side behind the lock `sql` takes, in this order, and let them go once they all wait for it. */
  async function inOrder(lock: { sql: string; values: unknown[] }, ...sides: Array<() => Promise<unknown>>) {
    const gate = new Client({ connectionString: URL });
    await gate.connect();
    try {
      await gate.query('BEGIN');
      await gate.query(lock.sql, lock.values);
      const running: Array<Promise<PromiseSettledResult<unknown>>> = [];
      for (const run of sides) {
        running.push(settledOf(run()));
        await waiting(running.length);
      }
      await gate.query('COMMIT');
      return await Promise.all(running);
    } finally {
      await gate.end();
    }
  }
  const sessionRow = (id: string) => ({ sql: 'SELECT 1 FROM "session" WHERE "id" = $1 FOR UPDATE', values: [id] });
  const holdRow = (id: string) => ({ sql: 'SELECT 1 FROM "landing_hold" WHERE "id" = $1 FOR UPDATE', values: [id] });
  const candidateRow = (id: string) => ({ sql: 'SELECT 1 FROM "project_landing_candidate" WHERE "id" = $1 FOR UPDATE', values: [id] });
  /** The lock a hold is taken under, and a landing let into the branch. */
  const branchLock = (ownerId: string, repoKey: string) => ({
    sql: 'SELECT pg_advisory_xact_lock(4002522, hashtext($1))', values: [`${ownerId} ${repoKey} refs/heads/main`],
  });
  /** For a side that is one step where the other is several: late by chance, so that it meets any of them. */
  const late = (run: () => Promise<unknown>) => async () => { await sleep(Math.random() * 120); return run(); };
  /** Both at once, in whatever order they come out: each a little late by chance. */
  const loose = (...sides: Array<() => Promise<unknown>>) => Promise.all(sides.map(async (run) => {
    await sleep(Math.random() * 40);
    return settledOf(run());
  }));

  /** How often the unordered rounds came out each way. */
  const tally = (seen: string[]) => [...new Set(seen)].sort().map((one) => `${one}: ${seen.filter((other) => other === one).length}`).join(', ');

  // ── The scene ──────────────────────────────────────────────────────────────────────────────────

  /** An account with a project that wants to land on main, and session agents on the same repository. */
  async function scene(options: { hold?: boolean; besideTurn?: boolean } = {}) {
    // A pass goes over every line there is, so what an earlier case left behind would be met first.
    await prisma.landingHold.deleteMany();
    await prisma.session.updateMany({ where: { OR: [{ mergeHeldAt: { not: null } }, { mergeStatus: 'pending' }] }, data: { mergeHeldAt: null, mergeStatus: null } });
    const account = await world.newAccount();
    const repo = world.newRepo();
    await prisma.workspace.update({ where: { id: account.workspaceId }, data: { repoUrl: repo } });
    await prisma.runner.update({ where: { id: account.runnerId }, data: {
      capabilities: { push: [SESSION_MERGE_RECOVERY_V1, ...(options.besideTurn === false ? [] : [SESSION_MERGE_BESIDE_TURN_V1])] },
    } });
    const holder = await judged(await submitted(await newProject(repo, account)));
    const hold = options.hold === false ? null : await world.start(holder, new Date());
    if (hold) assert.equal(hold.state, 'HELD');
    return { account, repo, holder, hold: hold! };
  }
  type Scene = Awaited<ReturnType<typeof scene>>;
  const start = (on: Server, of: Scene) => startHold(on.db, {
    ownerId: of.account.ownerId, projectId: of.holder.project.projectId, candidateId: of.holder.id, approvedById: of.account.ownerId,
  });
  const release = (on: Server, of: Scene, hold = of.hold) => releaseHold(on.db, { ownerId: of.account.ownerId, holdId: hold.id });
  const holdNow = (of: Scene) => prisma.landingHold.findFirstOrThrow({ where: { repoKey: of.repo, ownerId: of.account.ownerId } });

  const session = async (account: HoldAccount, data: Partial<Prisma.SessionUncheckedCreateInput> = {}) => {
    const tip = sha();
    return (await world.newSession(account, {
      branch: `orbit/${randomUUID().slice(0, 8)}`, isolationStatus: 'worktree', baseSha: BASE, branchSha: tip, mergeDefaultTarget: 'main',
      branchCommits: [{ sha: tip, subject: 'work', committedAt: new Date(Date.now() - 60_000).toISOString() }], inboxLeaseOwner: lease, ...data,
    })).id;
  };
  const row = (id: string) => prisma.session.findUniqueOrThrow({ where: { id } });
  /** The runner's next report of the branch, which confirms the commit each merge was queued with. */
  const reported = async (...ids: string[]) => {
    for (const id of ids) await settleQueuedCommit(world.db, id, new Date(Date.now() + 11_000));
    // With holds switched off everywhere no report is read for it, and the merge goes in a minute after it was asked for.
    if (!landingHoldsInUse()) {
      await prisma.session.updateMany({
        where: { id: { in: ids }, mergeHeldShaAskedAt: { not: null } }, data: { mergeHeldShaAskedAt: new Date(Date.now() - 61_000) },
      });
    }
  };
  const merge = (on: Server, of: Scene, id: string) =>
    on.sessions.mergeToMain(of.account.ownerId, id, 'main', undefined, { requestedBy: 'USER', requestedById: of.account.ownerId });
  const cancel = (on: Server, of: Scene, id: string) => on.sessions.cancelQueuedMerge(of.account.ownerId, id, { personId: of.account.ownerId });
  const say = (on: Server, of: Scene, id: string) =>
    on.sessions.createTurn(of.account.ownerId, id, { clientTurnId: randomUUID(), content: 'Go on with the next part.' });
  /** Sessions whose merge waits already. */
  async function queued(of: Scene, count: number, data: Partial<Prisma.SessionUncheckedCreateInput> = {}): Promise<string[]> {
    const ids: string[] = [];
    for (let index = 0; index < count; index += 1) {
      const id = await session(of.account, data);
      await merge(A, of, id);
      assert.ok((await row(id)).mergeHeldAt, 'it waits');
      ids.push(id);
    }
    await reported(...ids);
    return ids;
  }

  // ── What came of it ────────────────────────────────────────────────────────────────────────────

  /** Every operation a runner was handed, by session, in the order it was handed out. */
  const given = new Map<string, string[]>();
  const givenOrder: string[] = [];
  /** A heartbeat of the account's runner, answered by this server. */
  async function heartbeat(on: Server, of: Scene) {
    const commands = await on.realtime.drainMergeRequests(of.account.runnerId, lease, true);
    for (const { sessionId, operationId } of commands) {
      const operations = given.get(sessionId) ?? [];
      if (!operations.includes(operationId)) givenOrder.push(sessionId);
      given.set(sessionId, [...new Set([...operations, operationId])]);
    }
    return commands;
  }
  type Command = Awaited<ReturnType<typeof heartbeat>>[number];
  const merged = (on: Server, of: Scene, command: Command) => on.api.mergeResult({ id: of.account.runnerId } as never, command.sessionId, {
    operationId: command.operationId, leaseOwner: lease, targetBranch: 'main', status: 'merged',
    sourceSha: command.pinnedSourceSha ?? sha(), mergedSha: sha(), targetShaBefore: BASE,
  } as SessionMergeResultRequest);
  const pendingOf = async (of: Scene) => (await prisma.session.findMany({
    where: { ownerId: of.account.ownerId, mergeStatus: 'pending' }, select: { id: true },
  })).map((one) => one.id);

  /**
   * All that is left to happen, as it does by itself: both servers pass over the lines at once, and the runner beats and
   * merges what it is handed.
   */
  async function playOut(of: Scene, ...ids: string[]): Promise<void> {
    for (let beat = 0; beat < 40; beat += 1) {
      await reported(...ids);
      await Promise.all([A.line.advance(), B.line.advance()]);
      const on = beat % 2 ? A : B;
      const commands = await heartbeat(on, of);
      for (const command of commands) await merged(on, of, command);
      const left = await prisma.session.count({
        where: { id: { in: ids }, OR: [{ mergeStatus: 'pending' }, { mergeHeldAt: { not: null } }] },
      });
      if (left === 0) {
        await Promise.all([A.line.advance(), B.line.advance()]);
        return;
      }
    }
    assert.fail(`something never went in: ${JSON.stringify(await prisma.session.findMany({
      where: { id: { in: ids } }, select: { id: true, mergeStatus: true, mergeHeldAt: true, mergeHeldSkippedReason: true, turnState: true },
    }))}`);
  }
  /** One operation, one receipt, nothing left over: neither lost nor repeated. */
  async function wentInOnce(...ids: string[]): Promise<void> {
    for (const id of ids) {
      const after = await row(id);
      const receipts = await prisma.sessionMergeReceipt.findMany({ where: { sessionId: id } });
      assert.deepEqual([given.get(id)?.length ?? 0, receipts.map((one) => one.result), after.mergeStatus, after.mergeHeldAt],
        [1, ['MERGED'], 'merged', null], `the merge of ${id} goes in once`);
    }
  }
  /** What the hold's own record says became of a merge that waited for it. */
  async function leftAs(hold: LandingHold, id: string): Promise<string | null | undefined> {
    const delayed = (await holdOf(hold.id)).delayed as unknown as Array<{ id: string; left: string | null }>;
    return delayed.find((one) => one.id === id)?.left;
  }

  // ── 1 ──────────────────────────────────────────────────────────────────────────────────────────

  await t.test('1. a merge request racing the hold\'s start', async (race) => {
    await race.test('asked for while the approval is written and not committed: the runner is not handed it, and it waits', async () => {
      const of = await scene({ hold: false });
      const id = await session(of.account);
      const approval = A.pauseAt('commit');
      const starting = settledOf(start(A, of));
      await approval.reached;
      await merge(B, of, id);
      assert.deepEqual([(await row(id)).mergeStatus, (await row(id)).mergeHeldAt], ['pending', null], 'it could not see the hold');
      approval.go();
      await starting;
      const hold = await holdNow(of);
      assert.equal(hold.state, 'HELD', 'no runner has begun it, so the hold does not wait for it');
      assert.deepEqual(await heartbeat(B, of), []);
      assert.ok((await row(id)).mergeHeldAt, 'it is in the line');
      await release(A, of, hold);
      await playOut(of, id);
      await wentInOnce(id);
    });

    await race.test('it has looked and not committed when the hold is taken: the same', async () => {
      const of = await scene({ hold: false });
      const id = await session(of.account);
      const asked = B.pauseAt('commit');
      const asking = settledOf(merge(B, of, id));
      await asked.reached;
      const hold = await start(A, of);
      assert.equal(hold.state, 'HELD');
      asked.go();
      await asking;
      assert.equal((await row(id)).mergeStatus, 'pending');
      assert.deepEqual(await heartbeat(A, of), []);
      assert.ok((await row(id)).mergeHeldAt);
      await release(B, of, hold);
      await playOut(of, id);
      await wentInOnce(id);
    });

    await race.test('the server stops between a runner\'s claim and its look at the hold: the next heartbeat looks', async () => {
      const of = await scene({ hold: false });
      const id = await session(of.account);
      await merge(A, of, id);
      const hold = await start(A, of);
      assert.equal(hold.state, 'HELD');
      const dying = await server('dying');
      const look = dying.pauseAt('begin');
      const beat = settledOf(dying.realtime.drainMergeRequests(of.account.runnerId, lease, true));
      await look.reached;
      assert.ok((await row(id)).mergeOperationOwner, 'claimed, and committed');
      await look.die();
      assert.equal((await beat).status, 'rejected');
      assert.deepEqual(await heartbeat(B, of), [], 'main is held, so the runner is not handed it');
      assert.ok((await row(id)).mergeHeldAt, 'it is in the line');
      await release(A, of, hold);
      await playOut(of, id);
      await wentInOnce(id);
    });

    await race.test('a second heartbeat comes between a claim and its look: it does not hand out what goes to the line', async () => {
      const of = await scene({ hold: false });
      const id = await session(of.account);
      await merge(A, of, id);
      const hold = await start(A, of);
      const look = A.pauseAt('begin');
      const first = heartbeat(A, of);
      await look.reached;
      const second = await heartbeat(B, of);
      look.go();
      const handed = [await first, second];
      await release(A, of, hold);
      await playOut(of, id);
      await wentInOnce(id);
      assert.deepEqual(handed, [[], []], 'and not while main was held');
    });

    await race.test('in any order', async (loosely) => {
      const seen: string[] = [];
      for (let round = 0; round < ROUNDS; round += 1) {
        const of = await scene({ hold: false });
        const id = await session(of.account);
        const racing: Command[] = [];
        await loose(
          () => start(A, of), () => merge(B, of, id),
          async () => { await sleep(Math.random() * 40); racing.push(...await heartbeat(B, of)); },
        );
        const hold = await holdNow(of);
        const { mergeHeldAt } = await row(id);
        seen.push(racing.length > 0 ? 'merged before the hold' : mergeHeldAt ? 'in the line at once' : 'in the line at the heartbeat');
        if (racing.length > 0) {
          assert.equal(hold.state, 'TAKING', 'a merge the runner has is waited for');
          await merged(B, of, racing[0]!);
          await reapLandingHolds(A.db);
          assert.equal((await holdOf(hold.id)).state, 'HELD');
        }
        assert.deepEqual(await heartbeat(A, of), [], 'nothing goes in while main is held');
        await release(B, of, hold);
        await playOut(of, id);
        await wentInOnce(id);
      }
      loosely.diagnostic(tally(seen));
    });
  });

  // ── 2 ──────────────────────────────────────────────────────────────────────────────────────────

  await t.test('2. a merge request racing the hold\'s end', async (race) => {
    await race.test('asked for while the branch is being freed: it waits for that, and goes straight in', async () => {
      const of = await scene();
      const id = await session(of.account);
      const freeing = A.pauseAt('commit');
      const ending = settledOf(release(A, of));
      await freeing.reached;
      const asking = settledOf(merge(B, of, id));
      await waiting(1);
      freeing.go();
      await Promise.all([ending, asking]);
      assert.deepEqual([(await holdOf(of.hold.id)).state, (await row(id)).mergeStatus], ['FREE', 'pending']);
      await playOut(of, id);
      await wentInOnce(id);
    });

    await race.test('it has joined the line and not committed when the hold ends: the line is not empty', async () => {
      const of = await scene();
      const id = await session(of.account);
      const joining = B.pauseAt('commit');
      const asking = settledOf(merge(B, of, id));
      await joining.reached;
      const ending = settledOf(release(A, of));
      await waiting(1);
      joining.go();
      await Promise.all([ending, asking]);
      assert.equal((await holdOf(of.hold.id)).state, 'DRAINING');
      assert.ok((await row(id)).mergeHeldAt);
      await playOut(of, id);
      await wentInOnce(id);
      assert.equal((await holdOf(of.hold.id)).state, 'FREE');
    });

    await race.test('in any order', async (loosely) => {
      const seen: string[] = [];
      for (let round = 0; round < ROUNDS; round += 1) {
        const of = await scene();
        const id = await session(of.account);
        await loose(() => release(A, of), () => merge(B, of, id), () => A.line.advance(), () => B.line.advance());
        await playOut(of, id);
        await wentInOnce(id);
        assert.equal((await holdOf(of.hold.id)).state, 'FREE');
        seen.push(await leftAs(of.hold, id) ? 'through the line' : 'straight in');
      }
      loosely.diagnostic(tally(seen));
    });
  });

  // ── 3 ──────────────────────────────────────────────────────────────────────────────────────────

  await t.test('3. two releases of the same waiting merge at once', async (race) => {
    await race.test('two servers give it its turn at the same moment: one operation', async () => {
      const of = await scene();
      const [id] = await queued(of, 1) as [string];
      await release(A, of);
      await inOrder(sessionRow(id), () => A.line.advance(), () => B.line.advance());
      assert.equal((await row(id)).mergeStatus, 'pending');
      const { mergeOperationId } = await row(id);
      await playOut(of, id);
      await wentInOnce(id);
      assert.deepEqual(given.get(id), [mergeOperationId]);
    });

    await race.test('two servers send what was passed over, with no hold left: one operation each, and one merge out at a time', async () => {
      const of = await scene();
      const ids = await queued(of, 2);
      // Both are passed over because their machine is away, and the branch is free without them.
      await prisma.runner.update({ where: { id: of.account.runnerId }, data: { status: 'OFFLINE' } });
      await release(A, of);
      await A.line.advance();
      assert.equal((await holdOf(of.hold.id)).state, 'FREE');
      assert.deepEqual((await Promise.all(ids.map(row))).map((one) => one.mergeHeldSkippedReason), ['RUNNER_OFFLINE', 'RUNNER_OFFLINE']);
      await prisma.runner.update({ where: { id: of.account.runnerId }, data: { status: 'ONLINE', lastHeartbeatAt: new Date() } });
      await inOrder(sessionRow(ids[0]!), () => A.line.advance(), () => B.line.advance());
      assert.deepEqual(await pendingOf(of), [ids[0]], 'the second waits until the first is in');
      await playOut(of, ...ids);
      await wentInOnce(...ids);
    });

    await race.test('in any order, with three in the line: each once, in the order they were asked for', async () => {
      for (let round = 0; round < ROUNDS; round += 1) {
        const of = await scene();
        const ids = await queued(of, 3);
        const from = givenOrder.length;
        await loose(() => release(A, of), () => release(B, of), () => A.line.advance(), () => B.line.advance(), () => A.line.advance());
        assert.ok((await pendingOf(of)).length <= 1, 'one at a time');
        await playOut(of, ...ids);
        await wentInOnce(...ids);
        assert.deepEqual(givenOrder.slice(from), ids);
      }
    });
  });

  // ── 4 ──────────────────────────────────────────────────────────────────────────────────────────

  await t.test('4. a cancel racing a release', async (race) => {
    const refusedLate = (result: PromiseSettledResult<unknown>) => {
      assert.equal(result.status, 'rejected');
      assert.equal(((result as PromiseRejectedResult).reason.getResponse() as { code: string }).code, 'NO_QUEUED_MERGE');
    };

    await race.test('the cancel comes first: nothing goes in, and the hold records that it was cancelled', async () => {
      const of = await scene();
      const [id] = await queued(of, 1) as [string];
      await release(A, of);
      const [cancelled] = await inOrder(sessionRow(id), () => cancel(B, of, id), () => A.line.advance());
      assert.equal(cancelled!.status, 'fulfilled');
      await playOut(of, id);
      assert.deepEqual([given.get(id), (await row(id)).mergeStatus, (await row(id)).mergeHeldAt, await leftAs(of.hold, id)],
        [undefined, null, null, 'CANCELLED']);
      assert.equal((await holdOf(of.hold.id)).state, 'FREE');
    });

    await race.test('the release comes first: the cancel is refused, and the merge goes in once', async () => {
      const of = await scene();
      const [id] = await queued(of, 1) as [string];
      await release(A, of);
      const [, cancelled] = await inOrder(sessionRow(id), () => A.line.advance(), () => cancel(B, of, id));
      refusedLate(cancelled!);
      await playOut(of, id);
      await wentInOnce(id);
      assert.equal(await leftAs(of.hold, id), 'SENT');
    });

    await race.test('in any order: cancelled or merged, as whoever cancelled was told', async (loosely) => {
      const seen: string[] = [];
      for (let round = 0; round < ROUNDS; round += 1) {
        const of = await scene();
        const [id] = await queued(of, 1) as [string];
        const [cancelled] = await loose(late(() => cancel(B, of, id)), async () => { await release(A, of); await A.line.advance(); }, () => B.line.advance());
        await playOut(of, id);
        seen.push(cancelled!.status === 'fulfilled' ? 'cancelled' : 'merged');
        if (cancelled!.status === 'fulfilled') {
          assert.deepEqual([given.get(id), (await row(id)).mergeStatus, await leftAs(of.hold, id)], [undefined, null, 'CANCELLED']);
        } else {
          refusedLate(cancelled!);
          await wentInOnce(id);
        }
      }
      loosely.diagnostic(tally(seen));
    });
  });

  // ── 5 ──────────────────────────────────────────────────────────────────────────────────────────

  await t.test('5. a new turn starting on the session as its merge is released', async (race) => {
    const turnsOf = (id: string) => prisma.conversationTurn.findMany({ where: { sessionId: id, content: 'Go on with the next part.' } });
    /** Whether the merge keeps the session's turns from being claimed. */
    const fenced = async (id: string) => (await prisma.$queryRaw<Array<{ fenced: boolean }>>(
      Prisma.sql`SELECT ${worktreeOperationFenceSql('s')} AS "fenced" FROM "session" s WHERE s."id" = ${id}::uuid`))[0]!.fenced;
    const turnEnds = (id: string) => prisma.session.update({ where: { id }, data: { turnState: null } });

    for (const besideTurn of [true, false]) {
      const runner = besideTurn ? 'a runner that merges beside a turn' : 'an older runner, which does one or the other';

      await race.test(`${runner}: the merge is released first`, async () => {
        const of = await scene({ besideTurn });
        const [id] = await queued(of, 1) as [string];
        await release(A, of);
        const [, turn] = await inOrder(sessionRow(id), () => A.line.advance(), () => say(B, of, id));
        assert.deepEqual([turn!.status, (await turnsOf(id)).length], ['fulfilled', 1], 'the message is taken');
        const turnWaits = await fenced(id);
        await playOut(of, id);
        await wentInOnce(id);
        assert.deepEqual([turnWaits, await fenced(id)], [!besideTurn, false], 'an older runner starts the turn once the merge is in');
      });

      await race.test(`${runner}: the turn comes first`, async () => {
        const of = await scene({ besideTurn });
        const [id] = await queued(of, 1) as [string];
        await release(A, of);
        const [turn] = await inOrder(sessionRow(id), () => say(B, of, id), () => A.line.advance());
        assert.equal(turn!.status, 'fulfilled');
        const after = await row(id);
        if (!besideTurn) {
          assert.deepEqual([after.mergeStatus, after.mergeHeldSkippedReason], [null, 'TURN_RUNNING'], 'it keeps its place');
          await turnEnds(id);
        }
        await playOut(of, id);
        await wentInOnce(id);
        assert.equal((await turnsOf(id)).length, 1);
      });

      await race.test(`${runner}: the session had ended, and the message opens it again`, async () => {
        const of = await scene({ besideTurn });
        const [id] = await queued(of, 1, { finishedAt: new Date(), endReason: 'ended' } as never) as [string];
        await release(A, of);
        await A.line.advance();
        assert.equal((await row(id)).mergeStatus, 'pending');
        await B.sessions.resume(of.account.ownerId, id, { clientTurnId: randomUUID(), content: 'Go on with the next part.' });
        assert.deepEqual([(await row(id)).finishedAt, (await turnsOf(id)).length], [null, 1], 'the session is open again');
        // The runner takes the session up.
        await prisma.$transaction(async (tx) => {
          await tx.$executeRaw`SELECT set_config('orbit.claim_reads_session_engine', '1', true)`;
          await tx.session.update({ where: { id }, data: { inboxLeaseOwner: lease } });
        });
        await playOut(of, id);
        await wentInOnce(id);
      });
    }

    await race.test('in any order, on both kinds of runner', async (loosely) => {
      const seen: string[] = [];
      for (let round = 0; round < ROUNDS; round += 1) {
        const of = await scene({ besideTurn: round % 2 === 0 });
        const [id] = await queued(of, 1) as [string];
        const [turn] = await loose(late(() => say(B, of, id)), async () => { await release(A, of); await A.line.advance(); }, () => B.line.advance());
        assert.equal(turn!.status, 'fulfilled');
        assert.equal((await turnsOf(id)).length, 1);
        const { mergeStatus } = await row(id);
        seen.push(`${round % 2 === 0 ? 'beside a turn' : 'older runner'}, ${mergeStatus === 'pending' ? 'merge out' : 'merge not out'}`);
        await turnEnds(id);
        await playOut(of, id);
        await wentInOnce(id);
      }
      loosely.diagnostic(tally(seen));
    });
  });

  // ── 6 ──────────────────────────────────────────────────────────────────────────────────────────

  await t.test('6. the server stops between ending a hold and releasing the merges', async (race) => {
    /** A server that has just started knows only what is in the database: its minute's pass. */
    async function restarted(of: Scene, ids: string[]): Promise<void> {
      const next = await server('next');
      await reapLandingHolds(next.db);
      await next.line.advance();
      assert.equal((await pendingOf(of)).length, 1, 'the first goes in');
      await playOut(of, ...ids);
      await wentInOnce(...ids);
      assert.equal((await holdOf(of.hold.id)).state, 'FREE');
    }

    await race.test('the end is committed, and nothing after it', async () => {
      const of = await scene();
      const ids = await queued(of, 2);
      const dying = await server('dying');
      const freeing = dying.pauseAt('begin');
      const ending = settledOf(release(dying, of));
      await freeing.reached;
      assert.equal((await holdOf(of.hold.id)).state, 'DRAINING');
      await freeing.die();
      await ending;
      await restarted(of, ids);
    });

    await race.test('the turn is given, and the merge not sent', async () => {
      const of = await scene();
      const ids = await queued(of, 2);
      await release(A, of);
      const dying = await server('dying');
      const choosing = dying.pauseAt('commit');
      const passing = dying.line.advance();
      await choosing.reached;
      const sending = dying.pauseAt('begin');
      choosing.go();
      await sending.reached;
      const { turnKind, turnId } = await holdOf(of.hold.id);
      assert.deepEqual([turnKind, turnId, (await row(ids[0]!)).mergeStatus], ['SESSION_MERGE', ids[0], null]);
      await sending.die();
      await passing;
      await restarted(of, ids);
    });

    await race.test('the merge is sent, and that is not committed', async () => {
      const of = await scene();
      const ids = await queued(of, 2);
      await release(A, of);
      const dying = await server('dying');
      const choosing = dying.pauseAt('commit');
      const sending = dying.pauseAt('commit');
      const passing = dying.line.advance();
      await choosing.reached;
      choosing.go();
      await sending.reached;
      assert.ok((await row(ids[0]!)).mergeHeldAt, 'to everybody else it still waits');
      await sending.die();
      await passing;
      assert.ok((await row(ids[0]!)).mergeHeldAt, 'what was not committed is gone');
      await restarted(of, ids);
    });
  });

  // ── 7 ──────────────────────────────────────────────────────────────────────────────────────────

  await t.test('7. the switch is turned off while merges wait', async (race) => {
    async function switchedOff(repos: string | undefined, work: () => Promise<void>): Promise<void> {
      const before = process.env.ORBIT_LANDING_HOLD_REPOS;
      if (repos === undefined) delete process.env.ORBIT_LANDING_HOLD_REPOS;
      else process.env.ORBIT_LANDING_HOLD_REPOS = repos;
      try {
        await work();
      } finally {
        process.env.ORBIT_LANDING_HOLD_REPOS = before;
      }
    }
    const without = (repo: string) => process.env.ORBIT_LANDING_HOLD_REPOS!.split(',').filter((one) => one !== repo).join(',');

    for (const everywhere of [false, true]) {
      await race.test(`${everywhere ? 'everywhere' : 'for this repository'}: what waits goes in, with one that is just joining`, async () => {
        const of = await scene();
        const ids = await queued(of, 2);
        const last = await session(of.account);
        const joining = B.pauseAt('commit');
        const asking = settledOf(merge(B, of, last));
        await joining.reached;
        await switchedOff(everywhere ? undefined : without(of.repo), async () => {
          const ending = reapLandingHolds(A.db);
          await waiting(1);
          joining.go();
          await asking;
          await ending;
          const ended = await holdOf(of.hold.id);
          assert.deepEqual([ended.state, ended.outcome, ended.reason], ['DRAINING', 'RELEASED', 'SWITCHED_OFF']);
          // Asked again with the switch off: it is the merge that waits already, and not another one.
          await merge(B, of, ids[1]!);
          assert.equal((await row(ids[1]!)).mergeStatus, null);
          await playOut(of, ...ids, last);
        });
        await wentInOnce(...ids, last);
        assert.equal((await holdOf(of.hold.id)).state, 'FREE');
      });
    }

    await race.test('in any order with a request, and with two servers letting the line in', async () => {
      for (let round = 0; round < ROUNDS; round += 1) {
        const of = await scene();
        const ids = [...await queued(of, 2), await session(of.account)];
        const from = givenOrder.length;
        const off = without(of.repo);
        await switchedOff(process.env.ORBIT_LANDING_HOLD_REPOS, async () => {
          await loose(
            async () => { process.env.ORBIT_LANDING_HOLD_REPOS = off; await reapLandingHolds(A.db); await A.line.advance(); },
            () => merge(B, of, ids[2]!), () => B.line.advance(),
          );
          await playOut(of, ...ids);
        });
        await wentInOnce(...ids);
        assert.deepEqual(givenOrder.slice(from).filter((id) => id !== ids[2]), ids.slice(0, 2), 'those that waited keep their order');
      }
    });
  });

  // ── 8 ──────────────────────────────────────────────────────────────────────────────────────────

  await t.test('8. an approval racing a write to the branch that is already under way', async (race) => {
    await race.test('the runner has the merge before the approval commits: the hold waits until it is in', async () => {
      const of = await scene({ hold: false });
      const id = await session(of.account);
      await merge(A, of, id);
      const approval = A.pauseAt('commit');
      const starting = settledOf(start(A, of));
      await approval.reached;
      const [command] = await heartbeat(B, of);
      assert.ok(command, 'nobody has the branch yet, so the runner merges');
      approval.go();
      await starting;
      const hold = await holdNow(of);
      assert.equal(hold.state, 'TAKING');
      await reapLandingHolds(A.db);
      assert.equal((await holdOf(hold.id)).state, 'TAKING', 'for as long as the runner is there');
      await merged(B, of, command);
      await reapLandingHolds(A.db);
      assert.equal((await holdOf(hold.id)).state, 'HELD');
      await wentInOnce(id);
    });

    await race.test('the approval commits between the runner\'s claim and its look: the hold waits, the merge goes to the line', async () => {
      const of = await scene({ hold: false });
      const id = await session(of.account);
      await merge(A, of, id);
      const look = B.pauseAt('begin');
      const beat = heartbeat(B, of);
      await look.reached;
      const hold = await start(A, of);
      assert.equal(hold.state, 'TAKING', 'the claim is seen');
      look.go();
      assert.deepEqual(await beat, [], 'and so is the hold');
      assert.ok((await row(id)).mergeHeldAt);
      await reapLandingHolds(A.db);
      assert.equal((await holdOf(hold.id)).state, 'HELD');
      await release(A, of, hold);
      await playOut(of, id);
      await wentInOnce(id);
    });

    /** Another project's landing on the same branch that has passed, and is let in at the same moment as the hold is taken. */
    async function otherLanding(of: Scene): Promise<HoldCandidate> {
      return judged(await submitted(await newProject(of.repo, of.account)));
    }
    await race.test('another landing is let in first: the hold waits until it has landed', async () => {
      const of = await scene({ hold: false });
      const other = await otherLanding(of);
      await inOrder(branchLock(of.account.ownerId, of.repo), () => world.pass(other), () => start(A, of));
      const hold = await holdNow(of);
      assert.deepEqual([(await rowOf(other.id)).state, hold.state], ['LANDING', 'TAKING']);
      await world.land(other);
      await reapLandingHolds(A.db);
      assert.deepEqual([(await rowOf(other.id)).state, (await holdOf(hold.id)).state], ['LANDED', 'HELD']);
      await release(A, of, hold);
    });

    await race.test('the hold is taken first: the other landing waits, and lands once afterwards', async () => {
      const of = await scene({ hold: false });
      const other = await otherLanding(of);
      await inOrder(branchLock(of.account.ownerId, of.repo), () => start(A, of), () => world.pass(other));
      const hold = await holdNow(of);
      assert.deepEqual([(await rowOf(other.id)).state, hold.state], ['QUEUED_TO_LAND', 'HELD']);
      await release(A, of, hold);
      await Promise.all([world.line.advance(), world.candidates.promoteQueues()]);
      await world.land(other);
      const jobs = await prisma.projectIntegrationJob.findMany({ where: { landingId: (await rowOf(other.id)).landingId, kind: 'LAND_CANDIDATE' } });
      assert.deepEqual([(await rowOf(other.id)).state, jobs.map((job) => job.state)], ['LANDED', ['LANDED']]);
    });

    await race.test('a push from the main checkout handed out before the approval commits: the hold waits until it has finished', async () => {
      const of = await scene({ hold: false });
      const { ownerId, workspaceId, runnerId } = of.account;
      const push = await prisma.mainCheckoutRequest.create({ data: {
        ownerId, workspaceId, runnerId, askedById: ownerId, root: '/srv/hold', op: 'action', kind: 'push', requestId: randomUUID(), state: 'pending',
        input: { kind: 'push', targetBranch: 'main' }, expiresAt: new Date(Date.now() + 600_000),
      } });
      const approval = A.pauseAt('commit');
      const starting = settledOf(start(A, of));
      await approval.reached;
      const handed = await B.checkout.dispatch({ runnerId, capabilities: [MAIN_CHECKOUT_GIT_CAPABILITY] });
      assert.deepEqual(handed.map((one) => one.id), [push.id]);
      approval.go();
      await starting;
      const hold = await holdNow(of);
      assert.equal(hold.state, 'TAKING');
      await prisma.mainCheckoutRequest.update({ where: { id: push.id }, data: { state: 'finished', finishedAt: new Date(), result: {} } });
      await reapLandingHolds(A.db);
      assert.equal((await holdOf(hold.id)).state, 'HELD');
    });

    await race.test('in any order: a merge the runner has is waited for, any other is in the line', async (loosely) => {
      const seen: string[] = [];
      for (let round = 0; round < ROUNDS; round += 1) {
        const of = await scene({ hold: false });
        const id = await session(of.account);
        await merge(A, of, id);
        const [, beat] = await loose(() => start(A, of), () => heartbeat(B, of));
        const [command] = (beat as PromiseFulfilledResult<Command[]>).value;
        const hold = await holdNow(of);
        seen.push(command ? 'waited for' : 'in the line');
        if (command) {
          assert.equal(hold.state, 'TAKING');
          await merged(B, of, command);
        } else {
          assert.ok((await row(id)).mergeHeldAt);
        }
        await reapLandingHolds(A.db);
        assert.equal((await holdOf(hold.id)).state, 'HELD');
        await release(A, of, hold);
        await playOut(of, id);
        await wentInOnce(id);
      }
      loosely.diagnostic(tally(seen));
    });
  });

  // ── 9 ──────────────────────────────────────────────────────────────────────────────────────────

  await t.test('9. the limit is reached as the holder starts to land', async (race) => {
    // The database itself notes what the holder was doing in the transaction that ended its hold at the limit.
    await side.query(`
      CREATE TABLE "race_expired" ("hold_id" uuid, "holder" text);
      CREATE FUNCTION race_expired() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN
        INSERT INTO "race_expired" SELECT NEW."id", c."state" FROM "project_landing_candidate" c WHERE c."id" = NEW."candidate_id";
        RETURN NEW; END $$;
      CREATE TRIGGER race_expired AFTER UPDATE ON "landing_hold" FOR EACH ROW
        WHEN (NEW."outcome" = 'EXPIRED' AND OLD."outcome" IS NULL) EXECUTE FUNCTION race_expired();`);
    const holderAtTheLimit = async (hold: LandingHold) =>
      (await side.query('SELECT "holder" FROM "race_expired" WHERE "hold_id" = $1', [hold.id])).rows.map((one) => one.holder as string);
    const justPast = (hold: LandingHold) => new Date(hold.expiresAt!.getTime() + 1);
    const landJobs = async (c: HoldCandidate) => (await prisma.projectIntegrationJob.findMany({
      where: { landingId: (await rowOf(c.id)).landingId, kind: 'LAND_CANDIDATE' }, select: { state: true },
    })).map((job) => job.state);

    await race.test('it passes first: the limit does not end the hold, also while it lands', async () => {
      const of = await scene();
      const [id] = await queued(of, 1) as [string];
      const limit = justPast(of.hold);
      await inOrder(candidateRow(of.holder.id), () => world.pass(of.holder), () => reapLandingHolds(B.db, limit));
      assert.equal((await holdOf(of.hold.id)).state, 'HELD');
      // The reaper had the landing locked, so the promotion may have passed it by. The same minute's pass promotes it.
      await world.candidates.promoteQueues();
      assert.equal((await rowOf(of.holder.id)).state, 'LANDING');
      await reapLandingHolds(B.db, limit);
      await Promise.all([A.line.advance(), B.line.advance()]);
      assert.deepEqual([(await holdOf(of.hold.id)).state, (await row(id)).mergeStatus], ['HELD', null], 'nothing gets in before it');
      await world.land(of.holder);
      assert.deepEqual([(await holdOf(of.hold.id)).outcome, await holderAtTheLimit(of.hold), await landJobs(of.holder)], ['LANDED', [], ['LANDED']]);
      await playOut(of, id);
      await wentInOnce(id);
    });

    await race.test('the limit comes first: the hold ends, and the landing still lands, once', async () => {
      const of = await scene();
      await inOrder(candidateRow(of.holder.id), () => reapLandingHolds(B.db, justPast(of.hold)), () => world.pass(of.holder));
      assert.deepEqual([(await holdOf(of.hold.id)).outcome, await holderAtTheLimit(of.hold)], ['EXPIRED', ['JUDGING']]);
      await world.candidates.promoteQueues();
      assert.equal((await rowOf(of.holder.id)).state, 'LANDING');
      await world.land(of.holder);
      assert.deepEqual([(await rowOf(of.holder.id)).state, await landJobs(of.holder)], ['LANDED', ['LANDED']]);
    });

    await race.test('in any order: no hold ends at its limit while its holder is queued to land or landing', async (loosely) => {
      const seen: string[] = [];
      for (let round = 0; round < ROUNDS; round += 1) {
        const of = await scene();
        const limit = justPast(of.hold);
        await loose(() => world.pass(of.holder), () => reapLandingHolds(A.db, limit), async () => { await sleep(20); await reapLandingHolds(B.db, limit); });
        await reapLandingHolds(A.db, limit);
        const { outcome } = await holdOf(of.hold.id);
        assert.deepEqual(await holderAtTheLimit(of.hold), outcome === 'EXPIRED' ? ['JUDGING'] : []);
        seen.push(outcome ?? 'still held');
        await world.candidates.promoteQueues();
        await world.land(of.holder);
        assert.deepEqual([(await rowOf(of.holder.id)).state, await landJobs(of.holder)], ['LANDED', ['LANDED']]);
      }
      loosely.diagnostic(tally(seen));
    });
  });

  // ── 10 ─────────────────────────────────────────────────────────────────────────────────────────

  await t.test('10. two holds for the same branch approved at once', async (race) => {
    async function twoRequests() {
      const of = await scene({ hold: false });
      const other = await submitted(await newProject(of.repo, of.account));
      const ask = (c: HoldCandidate) => requestHold(world.db, { ownerId: of.account.ownerId, projectId: c.project.projectId, candidateId: c.id });
      return { of, requests: [await ask(of.holder), await ask(other)] as const };
    }
    const approve = (on: Server, of: Scene, request: LandingHold) =>
      approveHold(on.db, { ownerId: of.account.ownerId, holdId: request.id, approvedById: of.account.ownerId });
    async function oneHolds(of: Scene, requests: readonly LandingHold[], answers: Array<PromiseSettledResult<unknown>>): Promise<LandingHold> {
      const active = await prisma.landingHold.findMany({ where: { repoKey: of.repo, state: { in: ['TAKING', 'HELD', 'DRAINING'] } } });
      assert.equal(active.length, 1);
      const won = answers.findIndex((one) => one.status === 'fulfilled');
      assert.equal(active[0]!.id, requests[won]!.id);
      const lost = answers[1 - won] as PromiseRejectedResult;
      assert.equal(lost.status, 'rejected');
      const refusal = lost.reason.getResponse() as { code: string; takenBy: { holdId: string } };
      assert.deepEqual([refusal.code, refusal.takenBy.holdId], ['LANDING_HOLD_TAKEN', active[0]!.id], 'the other is told who has the branch');
      assert.equal((await holdOf(requests[1 - won]!.id)).state, 'REQUESTED');
      return active[0]!;
    }

    for (const first of [0, 1] as const) {
      await race.test(`request ${first + 1} is a moment ahead: it has the branch, and the other is told so`, async () => {
        const { of, requests } = await twoRequests();
        const order = [requests[first], requests[1 - first]!] as const;
        const answers = await inOrder(branchLock(of.account.ownerId, of.repo), () => approve(A, of, order[0]), () => approve(B, of, order[1]));
        assert.equal((await oneHolds(of, order, answers)).id, order[0].id);
      });
    }

    await race.test('the first has taken it and not committed when the second is approved', async () => {
      const { of, requests } = await twoRequests();
      const taking = A.pauseAt('commit');
      const first = settledOf(approve(A, of, requests[0]));
      await taking.reached;
      const second = settledOf(approve(B, of, requests[1]));
      await waiting(1);
      taking.go();
      assert.equal((await oneHolds(of, requests, await Promise.all([first, second]))).id, requests[0].id);
    });

    await race.test('one request approved twice is one hold', async () => {
      const { of, requests } = await twoRequests();
      const answers = await inOrder(branchLock(of.account.ownerId, of.repo), () => approve(A, of, requests[0]), () => approve(B, of, requests[0]));
      assert.deepEqual(answers.map((one) => one.status), ['fulfilled', 'fulfilled']);
      const active = await prisma.landingHold.findMany({ where: { repoKey: of.repo, state: { in: ['TAKING', 'HELD', 'DRAINING'] } } });
      assert.deepEqual(active.map((one) => one.id), [requests[0].id]);
    });

    await race.test('in any order', async (loosely) => {
      const seen: string[] = [];
      for (let round = 0; round < ROUNDS; round += 1) {
        const { of, requests } = await twoRequests();
        const held = await oneHolds(of, requests, await loose(() => approve(A, of, requests[0]), () => approve(B, of, requests[1])));
        seen.push(held.id === requests[0].id ? 'the first request' : 'the second request');
      }
      loosely.diagnostic(tally(seen));
    });
  });
});
