/**
 * What a person on Free pays from a balance (billing.ts, billing-ledger.ts, docs/account-balance-design.md §3, §4), over a
 * PostgreSQL that `scripts/run-pg-spec.sh` migrates from empty:
 *
 *   bash scripts/run-pg-spec.sh src/apiserver/src/accounts/billing-free.pg.spec.ts
 *
 * Once in dollars and once in yuan. Every cost is worked out here from the lengths of the runs, not by the code under test:
 *
 *   (1) the month's 10 included core-hours go first, and the charges for the rest add up to its cost at the list's price, to
 *       the last millionth, after missed days, two runs of the job at once, and corrected ends, one of a run from before the
 *       balance;
 *   (2) an account far over 10 core-hours that is then granted an amount starts at nothing, and only what it uses from then
 *       on is charged;
 *   (3) month to month, also when the job missed two months, each with 10 core-hours of its own;
 *   (4) from Free to Pro and back, each at its own terms, with nothing charged twice; Free after Pro ended without a balance;
 *   (5) an account that is closed, and one that is erased;
 *   (6) billing switched off and on.
 *
 * And once: (7) without a balance ever, nothing is written; (8) a balance from before Free paid from it; (9) the cap; (10) a
 * team is not on Free.
 */
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { test } from 'node:test';

import { PRICE_LIST } from '@orbit/shared';
import { Client } from 'pg';

import { prismaClientFor } from '../prisma/prisma-client';
import type { PrismaService } from '../prisma/prisma.service';
import { assertCoordinatorPgUrlIsIsolated, verifyCoordinatorPgIdentity } from '../projects/coordinator-pg-test-safety';
import { FREE_MILLICORE_MS, MILLICORE_MS_PER_CORE_HOUR } from './billing';
import { availableBalance, endBilling, eraseBilling, PERIOD_CLOSES_AFTER_MS } from './billing-ledger';
import { computeLimit } from './billing-limits';
import { PLAN_NOT_STARTED, BillingService } from './billing.service';
import { BILLING_ENABLED_ENV } from './billing-switch';
import { billedUsage } from './billing-usage';

const URL_ = process.env.COORDINATOR_PG_URL;
const at = (iso: string) => new Date(`${iso}Z`);
const HOUR_MS = 60 * 60 * 1000;
const after = (moment: Date, ms: number) => new Date(moment.getTime() + ms);
const hours = (n: number) => BigInt(Math.round(n * MILLICORE_MS_PER_CORE_HOUR));
/** What a run of `cpu` millicores used between two moments. */
const used = (cpu: number, from: Date, to: Date) => BigInt(cpu) * BigInt(to.getTime() - from.getTime());

test('what a person on Free pays from a balance', { skip: !URL_, concurrency: 1, timeout: 600_000 }, async (t) => {
  assertCoordinatorPgUrlIsIsolated(URL_);
  const sql = new Client({ connectionString: URL_ });
  await sql.connect();
  await verifyCoordinatorPgIdentity(sql);
  const db = prismaClientFor(URL_);
  const before = process.env[BILLING_ENABLED_ENV];
  process.env[BILLING_ENABLED_ENV] = 'true';
  t.after(async () => {
    if (before === undefined) delete process.env[BILLING_ENABLED_ENV]; else process.env[BILLING_ENABLED_ENV] = before;
    await db.$disconnect();
    await sql.end();
  });
  const billing = new BillingService(db as unknown as PrismaService);
  const another = new BillingService(db as unknown as PrismaService);
  const { id: adminId } = await db.user.create({ data: { email: `${randomUUID()}@billing.invalid`, name: 'Admin', role: 'ADMIN' } });

  // An administrator's changes are made at the clock's time, so it is set for each.
  t.mock.timers.enable({ apis: ['Date'], now: at('2027-01-01T00:00:00') });
  const when = <T>(moment: Date, act: () => Promise<T>): Promise<T> => { t.mock.timers.setTime(moment.getTime()); return act(); };
  /** The hourly job, at a moment. */
  const job = (moment: Date, service = billing) => service.renewDue(moment).then(() => service.chargeDue(moment));

  const person = async () => (await db.user.create({ data: { email: `${randomUUID()}@billing.invalid`, name: 'Alex' } })).id;
  const run = async (accountId: string, cpu: number, startedAt: Date, endedAt: Date | null) => (await db.managedSandbox.create({
    data: { accountId, deploymentId: 'one', imageRef: 'postgres:17', pvcName: randomUUID(), cpu, memoryMiB: 1024, diskGiB: 4, runs: { create: { cpu, startedAt, endedAt } } },
    select: { runs: { select: { id: true } } },
  })).runs[0].id;
  const service = (accountId: string, cpu: number, startedAt: Date, endedAt: Date | null) => db.managedService.create({
    data: {
      accountId, deploymentId: 'one', name: `svc-${randomUUID().slice(0, 8)}`, pvcName: randomUUID(), sourceKind: 'IMAGE', imageRef: 'web:1', command: 'web', port: 8080,
      cpu, memoryMiB: 1024, diskGiB: 4, runs: { create: { cpu, startedAt, endedAt } },
    },
  });
  const ends = (runId: string, endedAt: Date) => db.managedSandboxRun.update({ where: { id: runId }, data: { endedAt } });
  const periods = (accountId: string) => db.billingPeriod.findMany({ where: { billingAccount: { accountId } }, orderBy: { startsAt: 'asc' } });
  const charges = async (periodId: string) => (await db.billingEntry.findMany({ where: { periodId }, orderBy: { through: 'asc' } }))
    .map(({ through, amountMicros }) => ({ through: through!, charged: -amountMicros }));
  const charged = async (periodId: string) => {
    const all = await charges(periodId);
    assert.equal(new Set(all.map(({ through }) => through.getTime())).size, all.length, 'no moment twice');
    return all.reduce((sum, each) => sum + each.charged, 0n);
  };
  const locked = (accountId: string, act: (tx: Parameters<typeof endBilling>[0]) => Promise<unknown>) => db.$transaction(async (tx) => {
    await tx.$queryRaw`SELECT "id" FROM "account" WHERE "id" = ${accountId}::uuid FOR UPDATE`;
    await act(tx);
  });

  for (const currency of ['USD', 'CNY'] as const) {
    const price = PRICE_LIST[currency].CORE_HOUR;
    assert.equal(price, currency === 'USD' ? 40_000n : 200_000n);
    const cost = (extra: bigint) => (extra > 0n ? (extra * price) / hours(1) : 0n);
    const grant = (accountId: string, moment: Date, amount = 5) => when(moment, () => billing.grant(accountId, adminId, amount, currency, 'A trial'));

    await t.test(`(1) in ${currency} the included core-hours go first, and the rest adds up to its cost`, async () => {
      const mine = await person();
      // 3.x core-hours by a run that is over, and one that goes on past the grant.
      const [a, b] = [at('2027-01-04T10:00:00.123'), at('2027-01-04T13:07:09.457')];
      await run(mine, 1000, a, b);
      const across = at('2027-01-10T09:00:00.001');
      const early = await run(mine, 777, across, null);
      const opened = at('2027-01-10T12:34:56.789');
      const { available } = await grant(mine, opened);
      assert.equal(available, 5, 'nothing is owed at the start');
      const [free] = await periods(mine);
      const usedBefore = used(1000, a, b) + used(777, across, opened);
      assert.ok(usedBefore < hours(10));
      assert.deepEqual([free.plan, free.startsAt, free.endsAt, free.includedMillicoreMs, free.coreHourPriceMicros, free.priceMicros, free.renews, free.currency],
        ['FREE', opened, at('2027-02-01T00:00:00'), hours(10) - usedBefore, price, 0n, false, currency]);

      /** All the month used through a moment, less 10 core-hours, at the price. */
      let [earlyEnd, lateEnd] = [null as Date | null, null as Date | null];
      const web = at('2027-01-11T00:00:00.500');
      const late = at('2027-01-15T01:02:03.004');
      const owes = (through: Date) => {
        const to = (end: Date | null) => (end && end < through ? end : through);
        const clip = (cpu: number, from: Date, end: Date | null) => (through > from ? used(cpu, from, to(end)) : 0n);
        return cost(used(1000, a, b) + clip(777, across, earlyEnd) + clip(250, web, null) + clip(1333, late, lateEnd) - hours(10));
      };
      await service(mine, 250, web, null);
      const lost = await run(mine, 1333, late, null);
      const through = async () => (await charges(free.id)).map((each) => each.through.toISOString().slice(0, 13));
      const addsUp = async (what: string) => {
        const last = (await charges(free.id)).at(-1)!.through;
        assert.equal(await charged(free.id), owes(last < free.endsAt ? last : free.endsAt), what);
        const row = await db.billingPeriod.findUniqueOrThrow({ where: { id: free.id } });
        assert.equal((await billedUsage(db, mine, row, last)).extraCostMicros, await charged(free.id), `${what}: as the counting function has it`);
        return charged(free.id);
      };

      await job(at('2027-01-11T00:59:59'));
      assert.deepEqual(await through(), [], 'a day is charged an hour after it ends');
      await job(at('2027-01-11T01:00:00'));
      assert.deepEqual(await through(), ['2027-01-11T00'], 'no day before the first balance');
      // The job misses the 12th to the 17th.
      await job(at('2027-01-18T04:00:00'));
      assert.equal((await through()).length, 8);
      assert.ok(await addsUp('after missed days') > 0n);
      await Promise.all([job(at('2027-01-20T02:00:00')), job(at('2027-01-20T02:00:00'), another)]);
      assert.equal((await through()).length, 10, 'each day once');
      const high = await addsUp('after the job ran twice at once');

      lateEnd = at('2027-01-16T05:06:07.891');
      await ends(lost, lateEnd);
      await job(at('2027-01-21T02:00:00'));
      const lower = await addsUp('after a run was corrected');
      assert.ok(lower < high && (await charges(free.id)).at(-1)!.charged < 0n);
      // The one that was running when the balance came had ended before it: the month included more than was thought then.
      earlyEnd = at('2027-01-10T10:11:12.013');
      await ends(early, earlyEnd);
      await job(at('2027-01-22T02:00:00'));
      assert.ok(await addsUp('after a run from before the balance was corrected') < lower);
      assert.equal((await periods(mine))[0].includedMillicoreMs, hours(10) - used(1000, a, b) - used(777, across, earlyEnd));

      await job(at('2027-02-01T10:00:00'));
      assert.deepEqual((await charges(free.id)).at(-1)!.through, free.endsAt);
      const closes = after(free.endsAt, PERIOD_CLOSES_AFTER_MS);
      await Promise.all([job(closes), job(closes, another)]);
      await addsUp('once it is closed');
      assert.deepEqual((await periods(mine)).map(({ closedAt }) => closedAt), [closes, null], 'and February goes on');
    });

    await t.test(`(2) in ${currency} what was used before the first balance is never charged`, async () => {
      const mine = await person();
      const crashed = await run(mine, 2000, at('2027-01-03T00:00:00'), at('2027-01-04T01:00:00')); // 50
      const going = at('2027-01-10T00:00:00.007');
      await run(mine, 1000, going, null);
      const opened = at('2027-01-12T06:00:00.011');
      await job(at('2027-01-12T05:00:00'));
      assert.deepEqual(await periods(mine), []);
      assert.deepEqual((({ balance, available }) => [balance, available])(await grant(mine, opened)), [5, 5], 'over 100 core-hours before, and all of the amount is there');
      const [free] = await periods(mine);
      assert.equal(free.includedMillicoreMs, 0n);
      for (const moment of [opened, at('2027-01-12T18:00:00.011')]) {
        const { availableMicros, usage } = await availableBalance(db, mine, moment);
        assert.equal(availableMicros, 5_000_000n - cost(used(1000, opened, moment)));
        assert.equal(usage!.total, used(1000, opened, moment));
      }
      await job(at('2027-01-15T01:00:00'));
      assert.equal(await charged(free.id), cost(used(1000, opened, at('2027-01-15T00:00:00'))));
      // The 50 were 2, by a crash seen late. The other run alone had used up the 10 by then: nothing changes.
      await ends(crashed, at('2027-01-03T01:00:00'));
      await job(at('2027-01-16T01:00:00'));
      assert.equal(await charged(free.id), cost(used(1000, opened, at('2027-01-16T00:00:00'))));
    });

    await t.test(`(3) in ${currency} each month of Free has its own core-hours, also where the job missed it`, async () => {
      const mine = await person();
      await grant(mine, at('2027-01-20T08:00:00'), 100);
      const from = at('2027-01-31T06:00:00.003');
      const id = await run(mine, 1500, from, null);
      const february = at('2027-02-01T00:00:00');
      const [march, april] = [at('2027-03-01T00:00:00'), at('2027-04-01T00:00:00')];
      const owed = (through: Date) => {
        const months = [[from, february], [february, march], [march, april], [april, at('2027-05-01T00:00:00')]];
        return months.filter(([start]) => start < through).map(([start, end]) => cost(used(1500, start, end < through ? end : through) - hours(10)));
      };
      await job(at('2027-01-31T23:00:00'));
      // The month is over and no job has run: what is available reads as if it had.
      for (const moment of [at('2027-02-01T00:30:00'), at('2027-04-02T12:00:00.001')]) {
        const sees = async () => { const { availableMicros, usage, extraStopsAt } = await availableBalance(db, mine, moment); return { availableMicros, usage, extraStopsAt }; };
        const unwritten = await sees();
        assert.deepEqual([unwritten.availableMicros, unwritten.extraStopsAt], [100_000_000n - owed(moment).reduce((sum, each) => sum + each, 0n), 'BALANCE'], moment.toISOString());
        if (moment < march) continue;
        // February and March were missed.
        await Promise.all([job(moment), job(moment, another)]);
        assert.deepEqual(await sees(), unwritten);
      }
      const all = await periods(mine);
      assert.deepEqual(all.map(({ plan, startsAt, endsAt, includedMillicoreMs }) => [plan, startsAt, endsAt, includedMillicoreMs]), [
        ['FREE', at('2027-01-20T08:00:00'), february, hours(10)], ['FREE', february, march, hours(10)],
        ['FREE', march, april, hours(10)], ['FREE', april, at('2027-05-01T00:00:00'), hours(10)],
      ]);
      const end = at('2027-04-03T00:00:00');
      await ends(id, end);
      await job(at('2027-04-10T01:00:00'));
      assert.deepEqual(await Promise.all(all.map((each) => charged(each.id))), owed(end));
      assert.deepEqual((await periods(mine)).map(({ closedAt }) => closedAt !== null), [true, true, true, false]);
    });

    await t.test(`(4) in ${currency} Free, Pro and Free again are each charged once, at their own terms`, async () => {
      const mine = await person();
      await grant(mine, at('2027-01-05T00:00:00'), 100);
      const from = at('2027-01-06T00:00:00.001');
      const id = await run(mine, 2000, from, null);
      await job(at('2027-01-08T01:00:00'));
      const starts = at('2027-01-10T15:16:17.018');
      assert.equal((await when(starts, () => billing.startPlan(mine, adminId, 'PRO', null, currency))).plan, 'PRO');
      const [free, pro] = await periods(mine);
      assert.deepEqual([free.endsAt, pro.startsAt, pro.plan], [starts, starts, 'PRO']);
      const underFree = cost(used(2000, from, starts) - hours(10));
      assert.equal(await charged(free.id), underFree, 'charged up to then');
      await assert.rejects(when(after(starts, 1000), () => billing.startPlan(mine, adminId, 'PRO', null, currency)), /already started/);

      await job(at('2027-01-15T01:00:00'));
      assert.equal(await charged(pro.id), cost(used(2000, starts, at('2027-01-15T00:00:00')) - hours(100)));
      const stops = at('2027-01-16T11:12:13.014');
      const view = await when(stops, () => billing.endPlan(mine, adminId));
      assert.deepEqual([view.plan, view.period?.startsAt, view.period?.includedCoreHours], ['FREE', stops.toISOString(), 10]);
      const again = (await periods(mine))[2];
      assert.deepEqual([again.plan, again.startsAt, again.endsAt, again.includedMillicoreMs], ['FREE', stops, at('2027-02-01T00:00:00'), hours(10)]);
      const end = at('2027-01-20T00:00:00');
      await ends(id, end);
      await job(at('2027-02-05T01:00:00'));
      const underPro = cost(used(2000, starts, stops) - hours(100));
      const afterPro = cost(used(2000, stops, end) - hours(10));
      assert.deepEqual([await charged(free.id), await charged(pro.id), await charged(again.id)], [underFree, underPro, afterPro]);
      assert.equal((await availableBalance(db, mine, at('2027-02-05T01:00:00'))).availableMicros, 100_000_000n - underFree - underPro - afterPro);

      // Pro that ended without ever having had a balance: Free is not charged, a debt written off included.
      const poor = await person();
      await when(at('2027-01-05T00:00:00'), () => billing.startPlan(poor, adminId, 'PRO', null, currency));
      await run(poor, 2000, at('2027-01-05T00:00:00'), at('2027-01-08T00:00:00')); // 144
      await when(at('2027-01-10T00:00:00'), () => billing.endPlan(poor, adminId));
      await run(poor, 1000, at('2027-01-10T00:00:00'), at('2027-01-10T04:00:00'));
      await when(at('2027-01-11T00:00:00'), () => billing.adjust(poor, adminId, Number(cost(hours(44))) / 1_000_000, currency, 'Written off'));
      await job(at('2027-01-12T01:00:00'));
      assert.deepEqual((await periods(poor)).map(({ plan }) => plan), ['PRO']);
      // Its first balance: Free's month began when Pro ended, and 4 of its 10 core-hours are used.
      await grant(poor, at('2027-01-13T00:00:00'));
      assert.deepEqual((await periods(poor)).map(({ plan, startsAt, includedMillicoreMs }) => [plan, startsAt, includedMillicoreMs]).at(-1), ['FREE', at('2027-01-13T00:00:00'), hours(6)]);
    });

    await t.test(`(5) in ${currency} a closed account is charged up to then and corrected, and so is an erased one`, async () => {
      for (const erased of [false, true]) {
        const mine = await person();
        await grant(mine, at('2027-01-05T00:00:00'));
        const from = at('2027-01-06T00:00:00');
        const id = await run(mine, 1000, from, null);
        const closed = at('2027-01-07T13:00:00.123');
        await locked(mine, (tx) => endBilling(tx, mine, closed));
        const [free] = await periods(mine);
        assert.deepEqual([free.endsAt, await charged(free.id)], [closed, cost(used(1000, from, closed) - hours(10))]);
        await db.user.update({ where: { id: mine }, data: { closedAt: closed } });
        const end = at('2027-01-07T01:02:03.004');
        await ends(id, end);
        if (erased) await locked(mine, (tx) => eraseBilling(tx, mine, at('2027-01-08T00:00:00')));
        await job(at('2027-02-10T00:00:00'));
        assert.equal(await charged(free.id), cost(used(1000, from, end) - hours(10)));
        const all = await periods(mine);
        assert.deepEqual([all.length, all[0].closedAt !== null], [1, true], 'no month follows');
      }
      // Erased with its period still running, as an administrator deletes an account.
      const mine = await person();
      await grant(mine, at('2027-01-05T00:00:00'));
      await run(mine, 1000, at('2027-01-06T00:00:00'), null);
      const now = at('2027-01-06T20:00:00.001');
      await locked(mine, async (tx) => { await endBilling(tx, mine, now); await eraseBilling(tx, mine, now); });
      const [free] = await periods(mine);
      assert.deepEqual([await charged(free.id), free.closedAt], [cost(hours(10) + 1000n), now]);
    });

    await t.test(`(6) in ${currency} billing switched off writes nothing, and on again charges each day once`, async () => {
      const mine = await person();
      await grant(mine, at('2027-01-05T00:00:00'));
      const from = at('2027-01-06T00:00:00.005');
      await run(mine, 500, from, null);
      await job(at('2027-01-10T01:00:00'));
      const entries = await db.billingEntry.count();
      delete process.env[BILLING_ENABLED_ENV];
      try {
        await billing.chargeDue(at('2027-02-03T01:00:00'));
        await locked(mine, (tx) => endBilling(tx, mine, at('2027-02-03T01:00:00')));
        assert.equal(await db.billingEntry.count(), entries);
      } finally {
        process.env[BILLING_ENABLED_ENV] = 'true';
      }
      await job(at('2027-02-10T01:00:00'));
      const [january, february] = await periods(mine);
      const turn = at('2027-02-01T00:00:00');
      assert.deepEqual([await charged(january.id), await charged(february.id)], [
        cost(used(500, from, turn) - hours(10)), cost(used(500, turn, at('2027-02-10T00:00:00')) - hours(10)),
      ]);
    });
  }

  await t.test('(7) without a balance ever, nothing is written, whatever is used', async () => {
    const mine = await person();
    await run(mine, 2000, at('2027-01-02T00:00:00'), null);
    for (const moment of [at('2027-01-20T01:00:00'), at('2027-02-02T01:00:00'), at('2027-05-02T01:00:00')]) await job(moment);
    assert.equal(await db.billingAccount.count({ where: { accountId: mine } }), 0);
    const moment = at('2027-05-02T01:00:00');
    assert.deepEqual(await availableBalance(db, mine, moment),
      { currency: null, balanceMicros: 0n, availableMicros: 0n, usage: null, extraMillicoreMs: 0n, extraStopsAt: null });
    assert.equal((await db.$transaction((tx) => computeLimit(tx, { accountId: mine, asked: 'LINUX', cpu: 1000, at: moment })))?.reason, 'CORE_HOURS');
  });

  await t.test('(8) a balance that was only kept until now pays from the job’s first run on', async () => {
    const mine = await person();
    await run(mine, 1000, at('2027-01-02T00:00:00'), null);
    await db.billingAccount.create({ data: { accountId: mine, currency: 'CNY', entries: { create: { kind: 'GRANT', amountMicros: 9_000_000n, currency: 'CNY', reason: 'Before' } } } });
    const first = at('2027-01-04T10:00:00');
    await Promise.all([job(first), job(first, another)]);
    const [free, ...more] = await periods(mine);
    assert.deepEqual([free.startsAt, free.includedMillicoreMs, more], [first, 0n, []]);
    assert.equal(await charged(free.id), 0n);
    await job(at('2027-01-05T01:00:00'));
    assert.equal(await charged(free.id), 14n * 200_000n);
    // An amount taken back is no first balance.
    const other = await person();
    await when(at('2027-01-05T02:00:00'), () => billing.adjust(other, adminId, -1, 'USD', 'A correction'));
    await job(at('2027-01-06T01:00:00'));
    assert.deepEqual(await periods(other), []);
  });

  await t.test('(9) a cap holds on Free too, and needs only a currency', async () => {
    const mine = await person();
    await assert.rejects(billing.setSpendCap(mine, adminId, 1), { response: {
      code: PLAN_NOT_STARTED, message: 'This account has no plan and never had a balance, so its cap has no currency. Grant it an amount or start a plan first.',
    } });
    await when(at('2027-01-05T00:00:00'), () => billing.grant(mine, adminId, 4, 'USD', 'A trial'));
    assert.equal((await when(at('2027-01-05T00:00:01'), () => billing.setSpendCap(mine, adminId, 1))).spendCap, 1);
    const sees = async (moment: Date) => (({ extraMillicoreMs, extraStopsAt }) => [extraMillicoreMs, extraStopsAt])(await availableBalance(db, mine, moment));
    assert.deepEqual(await sees(at('2027-01-06T00:00:00')), [hours(25), 'CAP']);
    await run(mine, 1000, at('2027-01-06T00:00:00'), at('2027-01-07T15:00:00')); // 39
    assert.deepEqual(await sees(at('2027-01-08T00:00:00')), [hours(29), 'CAP'], 'what was used, and no more');
    assert.equal((await db.$transaction((tx) => computeLimit(tx, { accountId: mine, asked: 'LINUX', cpu: 1000, at: at('2027-01-08T00:00:00') })))?.reason, 'SPEND_CAP');
    assert.deepEqual(await sees(at('2027-02-01T00:00:01')), [hours(25), 'CAP'], 'and each month again');
    await when(at('2027-01-08T00:00:01'), () => billing.setSpendCap(mine, adminId, null));
    assert.deepEqual(await sees(at('2027-01-08T00:00:02')), [hours(100), 'BALANCE']);
  });

  await t.test('(10) a team without a plan gets nothing for its balance', async () => {
    const id = randomUUID();
    await db.account.create({ data: { id, kind: 'TEAM', name: 'Team', slug: id, plan: 'TEAM' } });
    await when(at('2027-01-05T00:00:00'), () => billing.grant(id, adminId, 40, 'USD', 'A trial'));
    await run(id, 1000, at('2027-01-05T00:00:00'), null);
    await job(at('2027-02-05T01:00:00'));
    assert.deepEqual([await periods(id), await db.billingEntry.count({ where: { billingAccount: { accountId: id } } })], [[], 1]);
    const limit = await db.$transaction((tx) => computeLimit(tx, { accountId: id, asked: 'LINUX', cpu: 1000, at: at('2027-02-05T01:00:00') }));
    assert.equal(limit?.reason, 'PLAN_NOT_STARTED');
    await assert.rejects(billing.setSpendCap(id, adminId, 1), /plan has not started/);
    // Nor does one whose plan ended.
    await when(at('2027-02-06T00:00:00'), () => billing.startPlan(id, adminId, 'TEAM', 1, 'USD'));
    await when(at('2027-02-07T00:00:00'), () => billing.endPlan(id, adminId));
    await job(at('2027-02-12T01:00:00'));
    assert.deepEqual((await periods(id)).map(({ plan }) => plan), ['TEAM']);
  });

  assert.equal(FREE_MILLICORE_MS, hours(10));
});
