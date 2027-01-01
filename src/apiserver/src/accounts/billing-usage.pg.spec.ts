/**
 * The one count of billed usage (billing-usage.ts, docs/account-balance-design.md §3), over a PostgreSQL that
 * `scripts/run-pg-spec.sh` migrates from empty, with the real sandbox and hosted service lifecycles:
 *
 *   bash scripts/run-pg-spec.sh src/apiserver/src/accounts/billing-usage.pg.spec.ts
 *
 *   (1) sandboxes and services count together, across every deployment, and no other account's do;
 *   (2) a run across a period's end is split between the two periods, and one still going counts up to the moment asked;
 *   (3) the count is the same at once and day by day, also when a run was corrected in between;
 *   (4) a run that ended before that was seen is counted to its real end: a sandbox's (podEndedAt) and a service's (recordLoss);
 *   (5) 30 extra core-hours cost 1,200,000 millionths of a dollar or 6,000,000 of a yuan, rounded down once, exactly;
 *   (6) a seat added during a period turns extra usage into included usage;
 *   (7) hours used under Pro do not count against the Free period that follows it;
 *   (8) with billing on, a team's sandbox is held by its period's usage, services included, not by the calendar month's
 *       sandboxes; with it off, by those alone, as before.
 */
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { test } from 'node:test';

import type { AccountKind, BillingCurrency } from '@prisma/client';

import { sandboxAllowanceHold } from '../managed-runners/managed-sandbox-capacity';
import { sandboxRunPodName } from '../managed-runners/managed-sandbox-pods';
import { serviceRunPodName } from '../managed-runners/managed-service-pods';
import { serviceWorld } from '../test-support/service-world';
import { addedSeatMillicoreMs, BILLED, MILLICORE_MS_PER_CORE_HOUR, type PaidPlan, periodAfter, periodFrom, usagePeriod } from './billing';
import { computeLimit } from './billing-limits';
import { BILLING_ENABLED_ENV, billingEnabled } from './billing-switch';
import { billedUsage } from './billing-usage';

const at = (iso: string) => new Date(`${iso}Z`);
const DAY_MS = 24 * 60 * 60 * 1000;
const hours = (n: number) => BigInt(n) * BigInt(MILLICORE_MS_PER_CORE_HOUR);

test('what an account used in a billing period', { skip: !process.env.COORDINATOR_PG_URL, concurrency: 1, timeout: 600_000 }, async (t) => {
  const hosted = await serviceWorld(t);
  const { db, world } = hosted;

  const account = async (kind: AccountKind = 'PERSONAL') => {
    if (kind === 'PERSONAL') return world.account();
    const id = randomUUID();
    await db.account.create({ data: { id, kind, name: 'Team', slug: `team-${id.slice(0, 8)}`, plan: 'TEAM' } });
    return id;
  };
  const sandboxRun = async (accountId: string, cpu: number, startedAt: Date, endedAt: Date | null, deploymentId = 'one') => {
    const id = randomUUID();
    await db.managedSandbox.create({
      data: { id, accountId, deploymentId, imageRef: 'postgres:17', pvcName: `sbx-${id}`, cpu, memoryMiB: 1024, diskGiB: 4, runs: { create: { cpu, startedAt, endedAt } } },
    });
    return id;
  };
  const serviceRun = async (accountId: string, cpu: number, startedAt: Date, endedAt: Date | null, deploymentId = 'one') => {
    const id = randomUUID();
    await db.managedService.create({
      data: {
        id, accountId, deploymentId, name: `svc-${id.slice(0, 8)}`, pvcName: `svc-${id}`, sourceKind: 'IMAGE', imageRef: 'web:1', command: 'web', port: 8080,
        cpu, memoryMiB: 1024, diskGiB: 4, runs: { create: { cpu, startedAt, endedAt } },
      },
    });
  };
  const period = (startsAt: Date, plan: PaidPlan = 'PRO', currency: BillingCurrency = 'USD', seats: number | null = null) =>
    periodFrom({ plan, seats, currency, anchorDay: startsAt.getUTCDate() }, startsAt);
  /** A plan as the administrator's start of it writes it. */
  const starts = async (accountId: string, terms: ReturnType<typeof period>) => {
    const { id } = await db.billingAccount.create({ data: { accountId, currency: terms.currency } });
    return db.billingPeriod.create({ data: { billingAccountId: id, ...terms } });
  };
  const january = period(at('2027-01-14T00:00:00'));

  await t.test('(1) sandboxes and services count together, across deployments, and only the account’s own', async () => {
    const mine = await account();
    await sandboxRun(mine, 2000, at('2027-01-15T00:00:00'), at('2027-01-15T03:00:00'));
    await sandboxRun(mine, 1000, at('2027-01-15T00:00:00'), at('2027-01-15T01:00:00'), 'two');
    await serviceRun(mine, 250, at('2027-01-16T00:00:00'), at('2027-01-16T08:00:00'));
    await serviceRun(mine, 1000, at('2027-01-16T00:00:00'), at('2027-01-16T05:00:00'), 'two');
    await sandboxRun(await account(), 16000, at('2027-01-15T00:00:00'), null);
    assert.deepEqual(await billedUsage(db, mine, january, january.endsAt), { total: hours(14), included: hours(14), extra: 0n, extraCostMicros: 0n });
    await sandboxRun(mine, 4000, at('2027-01-10T00:00:00'), january.startsAt);
    await sandboxRun(mine, 4000, january.endsAt, null);
    assert.equal((await billedUsage(db, mine, january, at('2027-03-01T00:00:00'))).total, hours(14), 'a run that only touches the period is not in it');
  });

  await t.test('(2) a run across a period’s end is split, and one still going counts up to the moment asked', async () => {
    const mine = await account();
    const next = periodAfter(january);
    await sandboxRun(mine, 1000, at('2027-02-13T21:00:00'), at('2027-02-14T05:00:00'));
    assert.equal((await billedUsage(db, mine, january, next.endsAt)).total, hours(3));
    assert.equal((await billedUsage(db, mine, next, next.endsAt)).total, hours(5));
    assert.equal((await billedUsage(db, mine, january, at('2027-02-13T22:00:00'))).total, hours(1), 'and one that has ended since, up to a moment before it did');
    assert.equal((await billedUsage(db, mine, next, at('2027-02-14T00:00:00'))).total, 0n);

    await serviceRun(mine, 1000, at('2027-02-20T00:00:00'), null);
    assert.equal((await billedUsage(db, mine, next, at('2027-02-20T00:00:00.001'))).total, hours(5) + 1000n);
    assert.equal((await billedUsage(db, mine, next, at('2027-02-20T02:00:00'))).total, hours(7));
    assert.equal((await billedUsage(db, mine, next, at('2027-06-01T00:00:00'))).total, hours(5 + 22 * 24), 'and never past the period');
  });

  await t.test('(3) the count is the same at once and day by day', async () => {
    const mine = await account();
    await sandboxRun(mine, 1500, at('2027-01-14T07:11:13.017'), at('2027-01-17T19:23:29.501'));
    const lost = await sandboxRun(mine, 4000, at('2027-01-20T23:59:59.999'), null);
    await serviceRun(mine, 250, at('2027-01-01T00:00:00'), null);
    let days = 0n;
    for (let day = january.startsAt.getTime(); day < january.endsAt.getTime(); day += DAY_MS) {
      // Its end is recorded on the 25th, dated back to the 22nd: every day so far is counted again.
      if (day === at('2027-01-25T00:00:00').getTime()) {
        await db.managedSandboxRun.updateMany({ where: { sandboxId: lost }, data: { endedAt: at('2027-01-22T10:00:00.333') } });
        days = 0n;
        for (let past = january.startsAt.getTime(); past < day; past += DAY_MS) {
          days += (await billedUsage(db, mine, { ...january, startsAt: new Date(past), endsAt: new Date(past + DAY_MS) }, january.endsAt)).total;
        }
      }
      const end = new Date(day + DAY_MS);
      days += (await billedUsage(db, mine, { ...january, startsAt: new Date(day), endsAt: end }, end)).total;
      assert.equal((await billedUsage(db, mine, january, end)).total, days, end.toISOString());
    }
    const once = await billedUsage(db, mine, january, january.endsAt);
    // By hand: 1.5 cores for 3 d 12:12:16.484, 4 cores for 1 d 10:00:00.334, and a quarter for 31 days.
    assert.equal(once.total, 1500n * 303_136_484n + 4000n * 122_400_334n + 250n * BigInt(31 * DAY_MS));
    assert.equal(days, once.total);
    assert.ok(once.extra > 0n && once.included === january.includedMillicoreMs && once.included + once.extra === once.total);
  });

  await t.test('(4) a run whose end is recorded late is counted to its real end', async () => {
    const terms = period(at('2026-12-01T00:00:00'));
    const mine = await account();
    world.clock.now = at('2026-12-05T08:00:00');
    await world.sweepNow();
    const sandbox = await world.running(mine, null);
    world.cluster.stopPod(sandboxRunPodName(sandbox.id), 137, 'OOMKilled', at('2026-12-05T08:20:00'));
    world.clock.now = at('2026-12-05T09:00:00');
    assert.equal((await billedUsage(db, mine, terms, world.clock.now)).total, hours(1), 'before it is seen');
    await world.drive(sandbox.id, 'STOPPED');
    assert.equal((await billedUsage(db, mine, terms, world.clock.now)).total, hours(1) / 3n);

    hosted.images['web:1'] = { files: { '/app/index.js': 'x' } };
    const service = await hosted.deployed('app', 'web:1');
    const { startedAt, cpu } = await db.managedServiceRun.findFirstOrThrow({ where: { serviceId: service.id } });
    const usedAfter = (minutes: number) => BigInt(cpu) * BigInt(minutes * 60_000);
    const minutesOn = (minutes: number) => new Date(startedAt.getTime() + minutes * 60_000);
    hosted.cluster.stopPod(serviceRunPodName(service.id), 137, 'OOMKilled', minutesOn(30));
    world.clock.now = minutesOn(90);
    assert.equal((await billedUsage(db, hosted.owner.id, terms, world.clock.now)).total, usedAfter(90), 'before it is seen');
    await hosted.pass(service.id, 0);
    assert.equal((await billedUsage(db, hosted.owner.id, terms, world.clock.now)).total, usedAfter(30));
  });

  await t.test('(5) extra usage costs exact millionths of the account’s own currency, rounded down once', async () => {
    const mine = await account();
    await sandboxRun(mine, 1000, at('2027-01-15T00:00:00'), at('2027-01-20T10:00:00'));
    for (const [currency, cost] of [['USD', 1_200_000n], ['CNY', 6_000_000n]] as const) {
      assert.deepEqual(await billedUsage(db, mine, period(january.startsAt, 'PRO', currency), january.endsAt),
        { total: hours(130), included: hours(100), extra: hours(30), extraCostMicros: cost }, currency);
    }
    // $0.04 is 90,000 millicore-milliseconds a millionth: 89 ms of a core more is not one yet, 90 ms is.
    for (const [ms, cost] of [[89, 1_200_000n], [90, 1_200_001n]] as const) {
      const start = at('2027-02-01T00:00:00');
      const id = await sandboxRun(mine, 1000, start, new Date(start.getTime() + ms));
      assert.equal((await billedUsage(db, mine, january, january.endsAt)).extraCostMicros, cost);
      await db.managedSandbox.delete({ where: { id } });
    }
    // Two of 89 ms cost what 178 ms do, not nothing twice; and past 2^53 not a unit is lost.
    for (const day of ['02', '03']) await serviceRun(mine, 1000, at(`2027-02-${day}T00:00:00`), at(`2027-02-${day}T00:00:00.089`));
    assert.equal((await billedUsage(db, mine, january, january.endsAt)).extraCostMicros, 1_200_001n);
    const huge = await account();
    await sandboxRun(huge, 2_000_000_000, january.startsAt, january.endsAt);
    await sandboxRun(huge, 1, january.startsAt, new Date(january.startsAt.getTime() + 1));
    assert.equal((await billedUsage(db, huge, january, january.endsAt)).total, 2_000_000_000n * BigInt(31 * DAY_MS) + 1n);
  });

  await t.test('(6) a seat added during a period turns extra usage into included usage', async () => {
    const team = await account('TEAM');
    const april = period(at('2027-04-01T00:00:00'), 'TEAM', 'USD', 1);
    const now = at('2027-04-21T00:00:00');
    await sandboxRun(team, 1000, at('2027-04-02T00:00:00'), at('2027-04-12T10:00:00'));
    const before = await billedUsage(db, team, april, now);
    assert.deepEqual([before.total, before.extra, before.extraCostMicros], [hours(250), hours(50), 2_000_000n]);
    const more = { ...april, seats: 2, includedMillicoreMs: april.includedMillicoreMs + addedSeatMillicoreMs(april, 1, now) };
    assert.deepEqual(await billedUsage(db, team, more, now), { total: hours(250), included: hours(250), extra: 0n, extraCostMicros: 0n });
    assert.equal(more.includedMillicoreMs, hours(200) + hours(200) / 3n, '66.7 core-hours with 10 of 30 days left');
  });

  await t.test('(7) hours used under Pro do not count against Free’s', async () => {
    const mine = await account();
    const pro = await starts(mine, january);
    const ended = at('2027-01-25T12:00:00');
    await sandboxRun(mine, 1000, at('2027-01-21T12:00:00'), at('2027-01-25T14:00:00'));
    await serviceRun(mine, 250, at('2027-01-25T08:00:00'), null);
    await db.billingPeriod.update({ where: { id: pro.id }, data: { endsAt: ended, renews: false } });
    const now = at('2027-01-25T16:00:00');
    const { kind, billing } = await db.account.findUniqueOrThrow({ where: { id: mine }, select: { kind: true, ...BILLED } });

    const paid = usagePeriod(kind, billing, at('2027-01-25T11:59:59'))!;
    assert.deepEqual([paid.endsAt, (await billedUsage(db, mine, paid, now)).total], [ended, hours(97)]);
    const free = usagePeriod(kind, billing, now)!;
    assert.deepEqual([free.startsAt, free.endsAt, free.includedMillicoreMs], [ended, at('2027-02-01T00:00:00'), hours(10)]);
    assert.deepEqual(await billedUsage(db, mine, free, now), { total: hours(3), included: hours(3), extra: 0n, extraCostMicros: 0n });
    const over = await billedUsage(db, mine, free, at('2027-01-31T20:00:00'));
    assert.deepEqual([over.included, over.extra > 0n, over.extraCostMicros], [hours(10), true, 0n], 'Free without a balance is charged nothing');
    assert.equal(usagePeriod('TEAM', null, now), null, 'a team without a plan has no period');
  });

  await t.test('(8) with billing on a team is held by its period’s usage, services included', async () => {
    const switched = async (value: string | undefined, fn: () => Promise<void>) => {
      const before = process.env[BILLING_ENABLED_ENV];
      const set = (to: string | undefined) => { if (to === undefined) delete process.env[BILLING_ENABLED_ENV]; else process.env[BILLING_ENABLED_ENV] = to; };
      set(value);
      try { await fn(); } finally { set(before); }
    };
    const team = await account('TEAM');
    await starts(team, period(january.startsAt, 'TEAM', 'USD', 1));
    // What stops a sandbox of one core, which needs 10 minutes of it.
    const hold = async (now: Date) => (billingEnabled()
      ? (await db.$transaction((tx) => computeLimit(tx, { accountId: team, asked: 'LINUX', cpu: 1000, at: now })))?.reason ?? null
      : sandboxAllowanceHold(db, { accountId: team, runActorId: null, at: now }));
    const now = at('2027-02-02T00:00:00');
    // 199 core-hours in January's part of the period, and one of a service's in February.
    await sandboxRun(team, 1000, at('2027-01-20T00:00:00'), at('2027-01-28T07:00:00'));
    await switched('true', async () => assert.equal(await hold(now), null));
    await serviceRun(team, 1000, at('2027-02-01T00:00:00'), at('2027-02-01T01:00:00'));
    await switched('true', async () => {
      assert.equal(await hold(now), 'CORE_HOURS');
      assert.equal(await hold(at('2027-02-15T00:00:00')), null, 'the next period starts from nothing');
      // $1 to pay with: a cap allows nothing by itself (billing-ledger.ts).
      await db.billingAccount.update({
        where: { accountId: team }, data: { spendCapMicros: 40_000n, entries: { create: { kind: 'GRANT', amountMicros: 1_000_000n, currency: 'USD' } } },
      });
      assert.equal(await hold(now), null, 'a cap of $0.04 allows one more');
      await serviceRun(team, 1000, at('2027-02-01T05:00:00'), at('2027-02-01T06:00:00'));
      assert.equal(await hold(now), 'SPEND_CAP', 'and no more than that');
    });
    await switched(undefined, async () => {
      assert.equal(await hold(now), null, 'off, a new calendar month starts from nothing');
      await sandboxRun(team, 2000, at('2027-01-01T00:00:00'), at('2027-01-01T01:00:00'));
      assert.equal(await hold(at('2027-01-31T00:00:00')), 'CORE_HOURS', 'and its sandboxes count from the 1st');
    });
  });
});
