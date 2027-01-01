/**
 * What an account is charged and what it has available (billing-ledger.ts, docs/account-balance-design.md §4, §6.1), over a
 * PostgreSQL that `scripts/run-pg-spec.sh` migrates from empty:
 *
 *   bash scripts/run-pg-spec.sh src/apiserver/src/accounts/billing-ledger.pg.spec.ts
 *
 *   (1) once in dollars and once in yuan, a period's charges add up to what billing-usage.ts#billedUsage says it costs, to the
 *       last millionth, after each of: a missed day, two charges on one day, the job run twice at once, a run corrected after
 *       its day was charged, and a seat added during the period; and once more when the period is closed;
 *   (2) the worked example of §4, with its figures;
 *   (3) around a renewal, what is available is the balance less the uncharged usage of both open periods;
 *   (4) extra usage is for a plan, and for Free from its first balance on (billing-free.pg.spec.ts), up to what is available, and up to the cap where there is one; a team's
 *       sandbox is held by that;
 *   (5) an entry cannot be changed, deleted or charged twice;
 *   (6) a balance is never added up over two currencies;
 *   (7) with billing off no entry is written.
 */
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { test } from 'node:test';

import type { AccountKind, BillingCurrency } from '@prisma/client';
import { Client } from 'pg';

import { sandboxAllowanceHold } from '../managed-runners/managed-sandbox-capacity';
import { prismaClientFor } from '../prisma/prisma-client';
import type { PrismaService } from '../prisma/prisma.service';
import { assertCoordinatorPgUrlIsIsolated, verifyCoordinatorPgIdentity } from '../projects/coordinator-pg-test-safety';
import { MILLICORE_MS_PER_CORE_HOUR, type PaidPlan, periodFrom } from './billing';
import { availableBalance, chargeMoments, chargeNow, endBilling, eraseBilling, PERIOD_CLOSES_AFTER_MS } from './billing-ledger';
import { BALANCE_CURRENCY, BALANCE_NOT_EMPTY, BillingService } from './billing.service';
import { computeLimit } from './billing-limits';
import { BILLING_ENABLED_ENV } from './billing-switch';
import { billedUsage } from './billing-usage';

const URL_ = process.env.COORDINATOR_PG_URL;
const at = (iso: string) => new Date(`${iso}Z`);
const HOUR_MS = 60 * 60 * 1000;
const DAY_MS = 24 * HOUR_MS;
const after = (moment: Date, ms: number) => new Date(moment.getTime() + ms);
const hours = (n: number) => BigInt(Math.round(n * MILLICORE_MS_PER_CORE_HOUR));

test('the moments a period is still to be charged through', () => {
  const period = { startsAt: at('2027-01-14T09:30:00'), endsAt: at('2027-02-14T09:30:00') };
  const moments = (last: string | null, through: string) => chargeMoments(period, last ? at(last) : null, at(through)).map((each) => each.toISOString().slice(0, 19));
  assert.deepEqual(moments(null, '2027-01-14T09:30:00'), []);
  assert.deepEqual(moments(null, '2027-01-14T12:00:00'), ['2027-01-14T12:00:00']);
  assert.deepEqual(moments(null, '2027-01-17T00:00:00'), ['2027-01-15T00:00:00', '2027-01-16T00:00:00', '2027-01-17T00:00:00']);
  assert.deepEqual(moments('2027-01-15T00:00:00', '2027-01-16T07:00:00'), ['2027-01-16T00:00:00', '2027-01-16T07:00:00']);
  assert.deepEqual(moments('2027-01-16T07:00:00', '2027-01-16T07:00:00'), []);
  assert.deepEqual(moments('2027-01-16T07:00:00', '2027-01-16T00:00:00'), [], 'never back');
  assert.deepEqual(moments('2027-02-13T00:00:00', '2027-02-17T09:30:00'), ['2027-02-14T00:00:00', '2027-02-14T09:30:00', '2027-02-17T09:30:00']);
});

test('what an account is charged, and what it has available', { skip: !URL_, concurrency: 1, timeout: 600_000 }, async (t) => {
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
  const { id: adminId } = await db.user.create({ data: { email: `${randomUUID()}@billing.invalid`, name: 'Admin', role: 'ADMIN' } });

  const account = async (kind: AccountKind = 'PERSONAL') => {
    if (kind === 'PERSONAL') return (await db.user.create({ data: { email: `${randomUUID()}@billing.invalid`, name: 'Alex' } })).id;
    const id = randomUUID();
    await db.account.create({ data: { id, kind, name: 'Team', slug: id, plan: 'TEAM' } });
    return id;
  };
  /** A period as an administrator's start of the plan writes it. */
  const starts = async (accountId: string, startsAt: Date, { plan = 'PRO' as PaidPlan, currency = 'USD' as BillingCurrency, seats = null as number | null, endsAt = undefined as Date | undefined } = {}) => {
    const { id: billingAccountId } = await db.billingAccount.upsert({ where: { accountId }, create: { accountId, currency }, update: {} });
    const terms = periodFrom({ plan, seats, currency, anchorDay: startsAt.getUTCDate() }, startsAt);
    return db.billingPeriod.create({ data: { billingAccountId, ...terms, ...(endsAt && { endsAt }) } });
  };
  const run = async (accountId: string, cpu: number, startedAt: Date, endedAt: Date | null) => {
    const { runs: [{ id }] } = await db.managedSandbox.create({
      data: { accountId, deploymentId: 'one', imageRef: 'postgres:17', pvcName: randomUUID(), cpu, memoryMiB: 1024, diskGiB: 4, runs: { create: { cpu, startedAt, endedAt } } },
      select: { runs: { select: { id: true } } },
    });
    return id;
  };
  const ends = (runId: string, endedAt: Date) => db.managedSandboxRun.update({ where: { id: runId }, data: { endedAt } });
  const charges = async (periodId: string) => (await db.billingEntry.findMany({ where: { periodId }, orderBy: { through: 'asc' } }))
    .map(({ through, amountMicros }) => ({ through: through!, charged: -amountMicros }));
  /** The one criterion: what `periodId` was charged is what the counting function says it costs through the last charge. */
  const addsUp = async (accountId: string, periodId: string, what: string) => {
    const period = await db.billingPeriod.findUniqueOrThrow({ where: { id: periodId } });
    const all = await charges(periodId);
    const { extraCostMicros } = await billedUsage(db, accountId, period, all.at(-1)!.through);
    assert.equal(all.reduce((sum, { charged }) => sum + charged, 0n), extraCostMicros, what);
    assert.equal(new Set(all.map(({ through }) => through.getTime())).size, all.length, `${what}: no moment twice`);
    return extraCostMicros;
  };
  /** Under the account's lock, as every caller of it holds. */
  const now = (accountId: string, moment: Date) => db.$transaction(async (tx) => {
    await tx.$queryRaw`SELECT "id" FROM "account" WHERE "id" = ${accountId}::uuid FOR NO KEY UPDATE`;
    await chargeNow(tx, accountId, moment);
  });

  for (const currency of ['USD', 'CNY'] as const) {
    const price = currency === 'USD' ? 40_000n : 200_000n;
    await t.test(`(1) in ${currency} a period's charges add up to its cost`, async () => {
      const mine = await account();
      const start = at('2027-01-14T09:30:00');
      const period = await starts(mine, start, { currency });
      const through = async () => (await charges(period.id)).map((each) => each.through.toISOString().slice(0, 13));
      // 100 included core-hours are gone in the first hours of the 15th, and every length is an odd number of milliseconds.
      await run(mine, 7000, at('2027-01-14T10:00:00.123'), at('2027-01-15T03:17:41.456'));
      const lost = await run(mine, 1333, at('2027-01-15T01:02:03.004'), null);

      await billing.chargeDue(at('2027-01-15T00:59:59'));
      assert.deepEqual(await through(), [], 'a day is charged an hour after it ends');
      await billing.chargeDue(at('2027-01-15T01:00:00'));
      assert.deepEqual(await charges(period.id), [{ through: at('2027-01-15T00:00:00'), charged: 0n }], 'nothing extra yet');

      // The job does not run on the 16th and the 17th.
      await billing.chargeDue(at('2027-01-18T04:00:00'));
      assert.deepEqual(await through(), ['2027-01-15T00', '2027-01-16T00', '2027-01-17T00', '2027-01-18T00']);
      assert.ok(await addsUp(mine, period.id, 'after missed days') > 0n);
      const [, , seventeenth, eighteenth] = await charges(period.id);
      // One run went on through both: 1.333 cores for 24 hours, whatever each day's rounding was.
      for (const { charged } of [seventeenth, eighteenth]) assert.ok(charged >= 1333n * 24n * price / 1000n && charged <= 1333n * 24n * price / 1000n + 1n, String(charged));

      await now(mine, at('2027-01-18T13:14:15.167'));
      await now(mine, at('2027-01-18T13:14:15.167'));
      await now(mine, at('2027-01-18T19:20:21.223'));
      assert.deepEqual((await through()).slice(4), ['2027-01-18T13', '2027-01-18T19'], 'the same moment is charged once');
      await addsUp(mine, period.id, 'after two charges on one day');
      await billing.chargeDue(at('2027-01-19T01:30:00'));
      await addsUp(mine, period.id, 'and at the end of that day');

      const another = new BillingService(db as unknown as PrismaService);
      await Promise.all([billing.chargeDue(at('2027-01-22T02:00:00')), another.chargeDue(at('2027-01-22T02:00:00')), now(mine, at('2027-01-22T01:59:59.999'))]);
      assert.deepEqual((await through()).slice(7), ['2027-01-20T00', '2027-01-21T00', '2027-01-22T00', '2027-01-22T01']);
      const high = await addsUp(mine, period.id, 'after the job ran twice at once');

      // The run ended in a crash on the 19th, which is seen only now.
      await ends(lost, at('2027-01-19T05:06:07.891'));
      await billing.chargeDue(at('2027-01-23T02:00:00'));
      assert.ok((await charges(period.id)).at(-1)!.charged < 0n, 'the next charge gives it back');
      assert.ok(await addsUp(mine, period.id, 'after a run was corrected') < high);

      // The period ends with a run still going, which turns out to have ended before.
      const last = await run(mine, 2111, at('2027-02-14T00:00:00.777'), null);
      await db.billingPeriod.update({ where: { id: period.id }, data: { renews: false } });
      await billing.chargeDue(at('2027-02-14T10:00:00'));
      assert.deepEqual((await charges(period.id)).at(-1)!.through, period.endsAt, 'through its end');
      const atEnd = await addsUp(mine, period.id, 'at the end of the period');
      await ends(last, at('2027-02-14T08:59:59.111'));
      const closes = after(period.endsAt, PERIOD_CLOSES_AFTER_MS);
      await billing.chargeDue(after(closes, -1));
      assert.deepEqual((await charges(period.id)).at(-1)!.through, period.endsAt, 'nothing in between');
      await Promise.all([billing.chargeDue(closes), another.chargeDue(closes)]);
      assert.deepEqual((await charges(period.id)).at(-1)!.through, closes);
      assert.ok(await addsUp(mine, period.id, 'once it is closed') < atEnd);
      assert.deepEqual((await db.billingPeriod.findUniqueOrThrow({ where: { id: period.id } })).closedAt, closes);
      const all = await charges(period.id);
      await billing.chargeDue(after(closes, 40 * DAY_MS));
      assert.deepEqual(await charges(period.id), all, 'and is charged no more');
      assert.ok((await db.billingEntry.findMany({ where: { periodId: period.id } })).every((entry) => entry.currency === currency && entry.kind === 'CHARGE'));
    });

    await t.test(`(1) in ${currency} a seat added during a period gives extra usage back`, async () => {
      const team = await account('TEAM');
      // It began 20 days ago and has 10 to go: the plan is changed at the moment it is asked.
      const startsAt = new Date(Date.now() - 20 * DAY_MS);
      const period = await starts(team, startsAt, { plan: 'TEAM', seats: 1, currency, endsAt: after(startsAt, 30 * DAY_MS) });
      await run(team, 1000, after(startsAt, DAY_MS), after(startsAt, DAY_MS + 250 * HOUR_MS + 17));
      await billing.chargeDue(new Date(Date.now() - 2 * DAY_MS));
      assert.equal(await addsUp(team, period.id, 'before'), (hours(50) + 17_000n) * price / hours(1));
      const days = (await charges(period.id)).length;

      await billing.setSeats(team, adminId, 2);
      const all = await charges(period.id);
      assert.ok(all.length > days && all.at(-1)!.through.getTime() > Date.now() - 60_000, 'it was charged through that moment first, at the terms before');
      assert.equal(all.slice(days).reduce((sum, { charged }) => sum + charged, 0n), 0n);
      await billing.chargeDue(new Date(Date.now() + DAY_MS + 2 * HOUR_MS));
      assert.equal(await addsUp(team, period.id, 'after a seat was added'), 0n, '66.7 more core-hours cover all 50 of them');
      assert.equal((await charges(period.id)).reduce((least, { charged }) => (charged < least ? charged : least), 0n), -((hours(50) + 17_000n) * price / hours(1)));
    });
  }

  await t.test('(2) the example of §4, day by day', async () => {
    const mine = await account();
    const period = await starts(mine, at('2027-03-01T00:00:00'));
    const day = async (n: number, cores: number, runHours: number) => run(mine, cores * 1000, at(`2027-03-0${n}T00:00:00`), at(`2027-03-0${n}T${String(runHours).padStart(2, '0')}:00:00`));
    const used: bigint[] = [];
    const charged = async (n: number) => {
      const end = at(`2027-03-0${n + 1}T00:00:00`);
      await billing.chargeDue(after(end, HOUR_MS));
      const { total, extra, extraCostMicros } = await billedUsage(db, mine, period, end);
      used.push(total, extra, extraCostMicros);
      assert.deepEqual((await charges(period.id)).at(-1)!.through, end);
      return (await charges(period.id)).at(-1)!.charged;
    };
    await day(1, 5, 18); // 90
    assert.equal(await charged(1), 0n);
    await day(2, 4, 10); // 40
    assert.equal(await charged(2), 1_200_000n);
    const third = await day(3, 2, 10); // 20
    assert.equal(await charged(3), 800_000n);
    await day(4, 1, 5); // 5, and day 3 is corrected down by 10
    await ends(third, at('2027-03-03T05:00:00'));
    assert.equal(await charged(4), -200_000n);
    assert.deepEqual(used, [
      hours(90), 0n, 0n,
      hours(130), hours(30), 1_200_000n,
      hours(150), hours(50), 2_000_000n,
      hours(145), hours(45), 1_800_000n,
    ]);
    assert.equal((await availableBalance(db, mine, at('2027-03-05T00:00:00'))).balanceMicros, -1_800_000n);
  });

  await t.test('(3) around a renewal two periods have usage not charged yet, and both are off what is available', async () => {
    const mine = await account();
    const first = await starts(mine, at('2027-05-14T12:00:00'));
    await billing.grant(mine, adminId, 50, 'USD', 'A trial');
    await run(mine, 10_000, at('2027-05-20T00:00:00'), at('2027-05-20T15:00:00')); // 150: 50 extra
    await billing.chargeDue(at('2027-06-14T02:00:00'));
    // 20 extra in the first period since then, and 130, so 30 extra, in the second.
    await run(mine, 10_000, at('2027-06-14T10:00:00'), at('2027-06-15T01:00:00'));
    const moment = at('2027-06-15T01:30:00');
    const sees = async () => {
      const { balanceMicros, availableMicros, usage, extraMillicoreMs } = await availableBalance(db, mine, moment);
      return { balanceMicros, availableMicros, extra: usage?.extra, extraMillicoreMs };
    };
    // $50 − $2 charged; $0.80 and $1.20 not yet; and the rest, $46, buys 1150 more core-hours in this period.
    const uncharged = { balanceMicros: 48_000_000n, availableMicros: 46_000_000n, extra: hours(30), extraMillicoreMs: hours(1180) };
    assert.deepEqual(await sees(), uncharged, 'before the job wrote the renewal');
    await billing.renewDue(moment);
    assert.equal(await db.billingPeriod.count({ where: { billingAccountId: first.billingAccountId, closedAt: null } }), 2);
    assert.deepEqual(await sees(), uncharged, 'and after');

    await billing.chargeDue(at('2027-06-15T01:30:00'));
    // The first through its end, the second through the end of the 14th: 120 of its 130 core-hours.
    assert.deepEqual(await sees(), { ...uncharged, balanceMicros: 46_400_000n }, 'a charge moves nothing that was available');
    for (const { id } of await db.billingPeriod.findMany({ where: { billingAccountId: first.billingAccountId } })) await addsUp(mine, id, 'each of the two');
    await now(mine, moment);
    assert.deepEqual(await sees(), { ...uncharged, balanceMicros: 46_000_000n });
    await billing.chargeDue(at('2027-06-17T13:00:00'));
    assert.equal(await db.billingPeriod.count({ where: { billingAccountId: first.billingAccountId, closedAt: null } }), 1);
    assert.deepEqual(await sees(), { ...uncharged, balanceMicros: 46_000_000n }, 'and once the first is closed');
  });

  await t.test('(4) extra usage is up to what is available, and up to the cap', async () => {
    const startsAt = new Date(Date.now() - 5 * DAY_MS);
    const extra = async (id: string) => (await availableBalance(db, id)).extraMillicoreMs;
    const cap = (id: string, spendCapMicros: bigint | null) => db.billingAccount.update({ where: { accountId: id }, data: { spendCapMicros } });

    const free = await account();
    assert.deepEqual(await availableBalance(db, free), { currency: null, balanceMicros: 0n, availableMicros: 0n, usage: null, extraMillicoreMs: 0n, extraStopsAt: null });
    await billing.grant(free, adminId, 10, 'CNY', 'Before a plan');
    assert.deepEqual(await availableBalance(db, free), {
      currency: 'CNY', balanceMicros: 10_000_000n, availableMicros: 10_000_000n, extraMillicoreMs: hours(50), extraStopsAt: 'BALANCE',
      usage: { total: 0n, included: 0n, extra: 0n, extraCostMicros: 0n },
    }, 'and on Free, from its first balance on');

    const pro = await account();
    await starts(pro, startsAt);
    assert.equal(await extra(pro), 0n, 'none without money, cap or no cap');
    await cap(pro, 100_000_000n);
    assert.equal(await extra(pro), 0n);
    await billing.grant(pro, adminId, 4, 'USD', 'A trial');
    assert.equal(await extra(pro), hours(100), '$4');
    await cap(pro, 1_000_000n);
    assert.equal(await extra(pro), hours(25), 'a cap of $1 stops it first');
    await run(pro, 10_000, after(startsAt, DAY_MS), after(startsAt, DAY_MS + 11 * HOUR_MS));
    assert.equal(await extra(pro), hours(25), 'of which 10 are used');
    await cap(pro, null);
    assert.equal(await extra(pro), hours(100));
    await now(pro, new Date());
    assert.equal(await extra(pro), hours(100), 'and charging them changes nothing');
    await cap(pro, 0n);
    assert.equal(await extra(pro), hours(10), 'a cap of 0 allows no more than was used');
    await cap(pro, null);
    await billing.adjust(pro, adminId, -4.000001, 'USD', 'Taken back');
    assert.deepEqual([(await availableBalance(db, pro)).availableMicros, await extra(pro)], [-400_001n, hours(10)], 'nor does a balance below 0');

    const team = await account('TEAM');
    // What stops a sandbox of one core, which needs 10 minutes of it (billing-limits.ts).
    const hold = async () => (await db.$transaction((tx) => computeLimit(tx, { accountId: team, asked: 'LINUX', cpu: 1000, at: new Date() })))?.reason ?? null;
    await billing.grant(team, adminId, 1, 'USD', 'Before its plan');
    assert.deepEqual([await extra(team), await hold()], [0n, 'PLAN_NOT_STARTED'], 'a balance is no plan');
    await starts(team, startsAt, { plan: 'TEAM', seats: 1 });
    await run(team, 10_000, after(startsAt, DAY_MS), after(startsAt, DAY_MS + 20 * HOUR_MS));
    assert.deepEqual([await extra(team), await hold()], [hours(25), null]);
    await run(team, 1000, after(startsAt, 3 * DAY_MS), after(startsAt, 3 * DAY_MS + 25 * HOUR_MS - HOUR_MS / 6));
    assert.equal(await hold(), null, '10 minutes are left, to the millionth');
    await run(team, 1000, after(startsAt, 3 * DAY_MS), after(startsAt, 3 * DAY_MS + 90));
    assert.equal(await hold(), 'BALANCE_EMPTY');
    await billing.grant(team, adminId, 0.01, 'USD', 'A little more');
    assert.equal(await hold(), null);
  });

  await t.test('(5) an entry cannot be changed, deleted or charged twice', async () => {
    const mine = await account();
    const period = await starts(mine, at('2027-07-01T00:00:00'));
    await billing.grant(mine, adminId, 5, 'USD', 'A trial');
    await now(mine, at('2027-07-01T05:00:00'));
    for (const { id } of await db.billingEntry.findMany({ where: { billingAccountId: period.billingAccountId } })) {
      for (const change of ['amount_micros = amount_micros + 1', "currency = 'CNY'", "created_at = now() - interval '1 day'", "through = now()", "reason = 'another'", `actor_id = '${mine}'`]) {
        await assert.rejects(sql.query(`UPDATE billing_entry SET ${change} WHERE id = $1`, [id]), /BILLING_ENTRY_APPEND_ONLY/, change);
      }
      await assert.rejects(sql.query('DELETE FROM billing_entry WHERE id = $1', [id]), /BILLING_ENTRY_APPEND_ONLY/);
    }
    const again = { billingAccountId: period.billingAccountId, periodId: period.id, through: at('2027-07-01T05:00:00'), amountMicros: 0n, currency: 'USD' as const };
    await assert.rejects(db.billingEntry.create({ data: { ...again, kind: 'CHARGE' } }), { code: 'P2002' });
    await assert.rejects(db.billingEntry.create({ data: { ...again, through: null, kind: 'CHARGE' } }), /billing_entry_cause_chk/);
    await assert.rejects(db.billingEntry.create({ data: { billingAccountId: period.billingAccountId, kind: 'GRANT', amountMicros: -1n, currency: 'USD' } }), /billing_entry_cause_chk/);
  });

  await t.test('(6) a balance is in one currency', async () => {
    const mine = await account();
    await billing.startPlan(mine, adminId, 'PRO', null, 'USD');
    await billing.grant(mine, adminId, 3, 'USD', 'A trial');
    await assert.rejects(billing.grant(mine, adminId, 3, 'CNY', 'The wrong one'), { response: { code: BALANCE_CURRENCY, message: "This account's balance is in USD, not CNY." } });
    await billing.endPlan(mine, adminId);
    await assert.rejects(billing.startPlan(mine, adminId, 'PRO', null, 'CNY'), (error: { getResponse(): { code: string } }) => error.getResponse().code === BALANCE_NOT_EMPTY);
    assert.deepEqual((({ balance, available }) => ({ balance, available }))(await billing.adjust(mine, adminId, -3, 'USD', 'To change to yuan')), { balance: 0, available: 0 });
    assert.equal((await billing.startPlan(mine, adminId, 'PRO', null, 'CNY')).currency, 'CNY');
    await billing.grant(mine, adminId, 7, 'CNY', 'A trial');
    assert.deepEqual((({ currency, balanceMicros }) => ({ currency, balanceMicros }))(await availableBalance(db, mine)), { currency: 'CNY', balanceMicros: 7_000_000n });

    // A balance of 0 that a corrected run is still to change, 72 hours after its period ended.
    const late = await account();
    await starts(late, new Date(Date.now() - 5 * DAY_MS));
    const crashed = await run(late, 10_000, new Date(Date.now() - 4 * DAY_MS), new Date(Date.now() - 4 * DAY_MS + 15 * HOUR_MS));
    await billing.endPlan(late, adminId);
    await billing.adjust(late, adminId, 2, 'USD', 'Written off');
    await ends(crashed, new Date(Date.now() - 4 * DAY_MS + 11 * HOUR_MS));
    await assert.rejects(billing.startPlan(late, adminId, 'PRO', null, 'CNY'), (error: { getResponse(): { code: string; message: string } }) =>
      error.getResponse().code === BALANCE_NOT_EMPTY && /corrected.*72 hours/.test(error.getResponse().message));
    assert.equal((await billing.startPlan(late, adminId, 'PRO', null, 'USD')).currency, 'USD', 'the same currency need not wait');
  });

  await t.test('(7) with billing off no entry is written', async () => {
    const mine = await account();
    await starts(mine, new Date(Date.now() - 5 * DAY_MS));
    await run(mine, 10_000, new Date(Date.now() - 4 * DAY_MS), null);
    const entries = await db.billingEntry.count();
    delete process.env[BILLING_ENABLED_ENV];
    try {
      await billing.chargeDue();
      await db.$transaction(async (tx) => {
        await endBilling(tx, mine, new Date());
        await eraseBilling(tx, mine, new Date());
      });
      assert.equal(await sandboxAllowanceHold(db, { accountId: mine, runActorId: null, at: new Date() }), null);
    } finally {
      process.env[BILLING_ENABLED_ENV] = 'true';
    }
    assert.equal(await db.billingEntry.count(), entries);
    await billing.chargeDue();
    assert.ok(await db.billingEntry.count() > entries, 'and on again, it is');
  });
});
