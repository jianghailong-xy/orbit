/**
 * With billing off, a team's sandbox that its own limits hold back is said to wait for room, counts in the queue and has an old
 * sandbox recycled for it at once, as before there was billing (docs/account-balance-design.md §9 step 1):
 *
 *   bash scripts/run-pg-spec.sh src/apiserver/src/accounts/team-sandbox-holds-billing-off.pg.spec.ts
 *
 * It uses nothing that the limits of a plan brought (billing-limits.ts), so that it can be run unchanged on the code from before
 * them, where it passes too.
 */
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { test } from 'node:test';

import { uuidToBase62 } from '@orbit/shared';
import type { ManagedSandbox, Prisma } from '@prisma/client';

import { requireExecSandbox } from '../managed-runners/sandbox-exec-records';
import type { SandboxCreateRequest } from '../managed-runners/sandbox-lifecycle';
import { SandboxControl } from '../managed-runners/sandbox-control';
import type { SandboxRuntime } from '../managed-runners/sandbox-worker';
import type { PrismaService } from '../prisma/prisma.service';
import { queueSpecDatabase, queueWorld } from '../test-support/sandbox-queue-world';
import { parkedSandboxSession } from '../test-support/sandbox-world';

const URL_ = process.env.COORDINATOR_PG_URL;
const HOUR = 3_600_000;
const GIB = 1024 ** 3;

type Hold = 'CORE_HOURS' | 'MEMBER_CAP';
const HOLDS: Hold[] = ['CORE_HOURS', 'MEMBER_CAP'];

/** The words of a wait for room, written out here: what an agent has always read. */
const receiptWords = (position: number) => `Orbit Cloud has no room for this sandbox right now, so it is queued: position ${position}. It starts when room frees, `
  + 'and this session is told. It waits until then unless it is stopped. Nothing is stopped to make room.';
const noticeWords = (id: string, position: number) => `Sandbox ${id} is queued: Orbit Cloud has no room for it right now. Position ${position}. It starts when `
  + 'room frees, and you are told. It waits until then unless it is stopped. Nothing was stopped to make room.';
const NOT_RUNNING = 'The sandbox is queued for room on Orbit Cloud: only a running sandbox takes commands.';

test('a team’s sandbox its own limits hold back, with billing off', { skip: !URL_, concurrency: 1, timeout: 600_000 }, async (t) => {
  const before = Object.fromEntries(['ORBIT_BILLING_ENABLED', 'ORBIT_BILLING_LIMITS'].map((name) => [name, process.env[name]]));
  t.after(() => { for (const [name, value] of Object.entries(before)) if (value === undefined) delete process.env[name]; else process.env[name] = value; });
  delete process.env.ORBIT_BILLING_ENABLED;
  // Says nothing while billing is off.
  process.env.ORBIT_BILLING_LIMITS = 'enforce';

  const db = await queueSpecDatabase(t, URL_!);
  const w = await queueWorld(db);
  const later = (ms: number) => { w.clock.now = new Date(w.clock.now.getTime() + ms); };
  // Ten days into a month: what a team used an hour ago is then of this month.
  w.clock.now = new Date(Date.UTC(w.clock.now.getUTCFullYear(), w.clock.now.getUTCMonth(), 10, 12));
  await w.sweepNow();
  const control = new SandboxControl(db as unknown as PrismaService, {
    enabled: true, lifecycle: w.lifecycle, readiness: w.readiness, sweep: w.sweep,
  } as unknown as SandboxRuntime);
  const inside = w.lifecycle as unknown as {
    keptLimit: number;
    evictIn(tx: Prisma.TransactionClient, row: ManagedSandbox, short: { storageBytes?: number; claims?: number }, now: Date): Promise<ManagedSandbox[]>;
    heldByAllowanceInQueue(row: ManagedSandbox): Promise<boolean>;
  };
  const sweep = w.sweep as unknown as { tellEvent(row: ManagedSandbox, event: 'QUEUED'): Promise<void> };

  const person = async () => (await db.user.create({ data: { email: `${randomUUID()}@holds.invalid`, name: 'Alex' } })).id;
  /** A team of one seat, which runs 2 sandboxes and has 200 core-hours a month, and its owner. */
  const team = async () => {
    const [accountId, ownerId] = [randomUUID() as string, await person()];
    await db.account.create({ data: { id: accountId, kind: 'TEAM', name: 'Team', slug: accountId, plan: 'TEAM', seats: 1 } });
    await db.accountMember.create({ data: { accountId, userId: ownerId, role: 'OWNER' } });
    return { accountId, ownerId };
  };
  const uses = (accountId: string, coreHours: number, actorId: string) => db.managedSandbox.create({ data: {
    accountId, deploymentId: 'before', imageRef: 'postgres:17', pvcName: randomUUID(), cpu: 1000, memoryMiB: 1024, diskGiB: 4, state: 'PURGED',
    runs: { create: { cpu: coreHours * 1000, actorId, startedAt: new Date(w.clock.now.getTime() - HOUR), endedAt: w.clock.now } },
  } });
  /** A team at the limit that `hold` names. What it runs already is let start. */
  const teamAt = async (hold: Hold) => {
    const made = await team();
    if (hold === 'CORE_HOURS') await uses(made.accountId, 200, made.ownerId);
    if (hold === 'MEMBER_CAP') {
      await db.accountMember.updateMany({ where: { accountId: made.accountId }, data: { sandboxCoreHoursCap: 1 } });
      await uses(made.accountId, 1, made.ownerId);
    }
    return made;
  };
  const ask = async (accountId: string, runActorId: string, over: Partial<SandboxCreateRequest> = {}) => {
    later(1_000);
    return w.ask(accountId, { runActorId, ...over } as Partial<SandboxCreateRequest>);
  };
  /** A pass that is due, whatever the ones before it put the next one off to. */
  const due = async () => {
    later(3_000);
    await db.managedSandboxQueue.updateMany({ where: { deploymentId: w.deploymentId }, data: { retryAt: w.clock.now } });
  };
  const pass = async () => {
    await due();
    const made = await w.lifecycle.queuePass();
    assert.equal(made.outcome, 'passed');
    return made;
  };
  /** Ends whatever is left of every account, so that the next case has the queue to itself. */
  const clear = async () => {
    w.quota(null);
    for (const row of await db.managedSandbox.findMany({ where: { deploymentId: w.deploymentId, reservedPods: { gt: 0 } } })) {
      await w.lifecycle.stop(row.accountId, row.id, 'AGENT');
      await w.settle(row.id);
    }
  };

  for (const hold of HOLDS) {
    await t.test(`${hold}: the receipt, a later read and the notice say it waits for room, and it counts in the queue`, async () => {
      const { accountId, ownerId } = await teamAt(hold);
      const caller = { accountId, actorId: ownerId, runnerId: null };
      later(1_000);
      const receipt = await control.create(caller, { purpose: hold, cpu: 1, seed: 'none' });
      const row = await w.row(receipt.id);
      assert.deepEqual([row.state, row.allowanceHold, row.queueCause], ['QUEUED', hold, 'QUOTA'], 'the limit holds it');
      assert.deepEqual([receipt.state, receipt.queuePosition, 'hold' in receipt], ['QUEUED', 1, false]);
      assert.equal(receipt.message, receiptWords(1));

      const listed = (await control.list(caller, ownerId)).find(({ id }) => id === receipt.id)!;
      assert.deepEqual([listed.state, listed.queuePosition, 'hold' in listed, 'message' in listed], ['QUEUED', 1, false, false]);

      await assert.rejects(db.$transaction((tx) => requireExecSandbox(tx, { sandboxId: receipt.id, accountId })),
        (error: Error) => { assert.equal(error.message, NOT_RUNNING); return true; });

      // Another account's request behind it is second, here and after a pass.
      w.quota({ pods: 0 });
      const other = await person();
      later(1_000);
      const behind = await w.made(other);
      assert.deepEqual([behind.state, behind.allowanceHold, await w.lifecycle.queuePosition(behind)], ['QUEUED', null, 2]);
      await pass();
      assert.deepEqual([(await w.row(receipt.id)).allowanceHold, await w.lifecycle.queuePosition(await w.row(behind.id))], [hold, 2]);
      await clear();
    });
  }

  await t.test('its session is told once that it waits for room, whatever holds it since', async () => {
    const { accountId, ownerId } = await teamAt('MEMBER_CAP');
    const session = await parkedSandboxSession(db, ownerId);
    const waits = await ask(accountId, ownerId, { createdBySessionId: session, runsForSessionId: session });
    const notices = () => w.told.filter(({ sessionId }) => sessionId === session);
    await pass();
    assert.deepEqual(notices(), [], 'its receipt said so already');
    await sweep.tellEvent(await w.row(waits.id), 'QUEUED');
    assert.equal(notices()[0].text, noticeWords(uuidToBase62(waits.id), 1));
    assert.equal(notices()[0].key, `sandbox:${waits.id}:queued:${waits.requestedAt.getTime()}`);
    await uses(accountId, 199, ownerId);
    await db.accountMember.updateMany({ where: { accountId }, data: { sandboxCoreHoursCap: null } });
    await pass();
    const now = await w.row(waits.id);
    assert.deepEqual([now.state, now.allowanceHold], ['QUEUED', 'CORE_HOURS'], 'another limit holds it now');
    await sweep.tellEvent(now, 'QUEUED');
    assert.equal(notices().length, 1);
    await clear();
  });

  await t.test('at the kept limit the oldest stopped one is recycled at the call, and a held one is kept', async () => {
    const usual = inside.keptLimit;
    try {
      for (const hold of ['CORE_HOURS', 'MEMBER_CAP'] as const) {
        const { accountId, ownerId } = await team();
        const old = await w.made(accountId);
        await w.stopped(accountId, old.id);
        if (hold === 'CORE_HOURS') await uses(accountId, 200, ownerId);
        else {
          await db.accountMember.updateMany({ where: { accountId }, data: { sandboxCoreHoursCap: 1 } });
          await uses(accountId, 1, ownerId);
        }
        inside.keptLimit = 1;
        const waits = await ask(accountId, ownerId);
        assert.deepEqual([waits.state, waits.allowanceHold], ['QUEUED', hold]);
        const gone = await w.row(old.id);
        assert.deepEqual([gone.state, gone.purgeReason], ['PURGED', 'RECYCLED'], hold);
        await assert.rejects(ask(accountId, ownerId), /An account keeps at most \d sandboxes, running and stopped, and \d are kept\./);
        await clear();
        inside.keptLimit = usual;
      }
    } finally {
      inside.keptLimit = usual;
    }
  });

  await t.test('it is let go once its limit allows it, though its session has ended', async () => {
    const { accountId, ownerId } = await teamAt('CORE_HOURS');
    const session = await parkedSandboxSession(db, ownerId);
    const waits = await ask(accountId, ownerId, { createdBySessionId: session, runsForSessionId: session });
    await db.session.update({ where: { id: session }, data: { completedAt: new Date() } });
    await pass();
    const held = await w.row(waits.id);
    assert.deepEqual([held.state, held.allowanceHold, held.stopReason], ['QUEUED', 'CORE_HOURS', null], 'a pass ends nothing');
    await db.account.update({ where: { id: accountId }, data: { seats: 2 } });
    assert.deepEqual((await pass()).moved, [waits.id]);
    await clear();
  });

  await t.test('one held on its way to a volume counts among those that need volumes deleted', async () => {
    const [mine, old, { accountId, ownerId }] = [await person(), await person(), await team()];
    for (let i = 0; i < 3; i += 1) await w.stopped(old, (await w.made(old)).id);
    // Volumes deleted a moment ago, in the cases before, would count as room that is still to come.
    later(HOUR);
    w.quota({ pods: 0 });
    const queued = async (account: string, data: Prisma.ManagedSandboxUpdateInput) => {
      const row = await ask(account, ownerId);
      return db.managedSandbox.update({ where: { id: row.id }, data: { state: 'QUEUED', queuedFrom: 'PROVISIONING', queuedAt: w.clock.now, stateDeadlineAt: null, ...data } });
    };
    await queued(accountId, { allowanceHold: 'CORE_HOURS', queueCause: 'QUOTA' });
    const asking = await queued(mine, { queueCause: 'QUOTA' });
    const evicted = await db.$transaction((tx) => inside.evictIn(tx, asking, { storageBytes: asking.diskGiB * GIB, claims: 1 }, w.clock.now));
    assert.equal(evicted.length, 2, 'its own volume, and that of the one ahead');
    await clear();
  });

  await t.test('a limit that cannot be read ends the pass with its error', async () => {
    const { accountId, ownerId } = await teamAt('CORE_HOURS');
    await ask(accountId, ownerId);
    inside.heldByAllowanceInQueue = async () => { throw new Error('not read'); };
    await due();
    await assert.rejects(w.lifecycle.queuePass(), /not read/);
    delete (inside as Partial<typeof inside>).heldByAllowanceInQueue;
    await clear();
  });

  await t.test('one still held for a plan from when billing was on says so, keeps its place, and is let go by the next pass', async () => {
    const { accountId, ownerId } = await teamAt('CORE_HOURS');
    const row = await ask(accountId, ownerId);
    await db.managedSandbox.update({ where: { id: row.id }, data: { allowanceHold: 'PLAN_NOT_STARTED' } });
    const view = (await control.list({ accountId, actorId: ownerId, runnerId: null }, ownerId)).find(({ id }) => id === row.id)!;
    assert.deepEqual([view.hold, view.queuePosition], ['PLAN_NOT_STARTED', 1]);
    assert.match(view.message!, /is held, and waits for no room: this team's plan has not started/);
    await pass();
    assert.equal((await w.row(row.id)).allowanceHold, 'CORE_HOURS');
    await clear();
  });
});
