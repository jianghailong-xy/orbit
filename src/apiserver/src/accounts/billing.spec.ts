import assert from 'node:assert/strict';
import { test } from 'node:test';
import { HttpException, NotFoundException } from '@nestjs/common';
import { PLAN_DRIVE_BYTES } from '@orbit/shared';

import { DRIVE_STORAGE_FULL, DriveQuotaService } from '../drive/drive-quota.service';
import { computeAccountAllowances, planNotStarted, teamTerms } from './allowances';
import { addedSeatMillicoreMs, type Billed, billingView, coreHoursOf, currentPeriod, freePeriod, monthAfter, periodAfter, periodFrom, type Period } from './billing';
import { BILLING_DISABLED, BILLING_ENABLED_ENV, BILLING_LIMITS_ENV, billingEnabled, BillingEnabledGuard, readBillingSwitch } from './billing-switch';

const at = (iso: string) => new Date(`${iso}Z`);

/** Runs `fn` with the switch set to `value` (undefined: absent), and puts the environment back. */
function withSwitch<T>(value: string | undefined, fn: () => T): T {
  const before = process.env[BILLING_ENABLED_ENV];
  if (value === undefined) delete process.env[BILLING_ENABLED_ENV];
  else process.env[BILLING_ENABLED_ENV] = value;
  try {
    return fn();
  } finally {
    if (before === undefined) delete process.env[BILLING_ENABLED_ENV];
    else process.env[BILLING_ENABLED_ENV] = before;
  }
}

/** A team's billing records with one period, as `BILLED` reads them. */
function billed(period: Partial<Period> = {}, spendCapMicros: bigint | null = null): NonNullable<Billed> {
  const terms = periodFrom({ plan: 'TEAM', seats: 5, currency: 'USD', anchorDay: 14 }, at('2027-01-14T09:30:00'));
  return { id: 'b', currency: period.currency ?? 'USD', spendCapMicros, periods: [{ id: 'p', ...terms, ...period }] };
}

test('billing is off unless the switch says true', () => {
  assert.deepEqual(readBillingSwitch(undefined), { enabled: false, problem: null });
  assert.deepEqual(readBillingSwitch(''), { enabled: false, problem: null });
  assert.deepEqual(readBillingSwitch('false'), { enabled: false, problem: null });
  assert.deepEqual(readBillingSwitch(' TRUE '), { enabled: true, problem: null });
  for (const value of ['1', 'yes', 'on']) {
    const read = readBillingSwitch(value);
    assert.equal(read.enabled, false, value);
    assert.match(read.problem ?? '', /neither true nor false/);
  }
  assert.equal(withSwitch('true', () => billingEnabled()), true);
});

test('off, a plan route answers 404 BILLING_DISABLED; on, it is let through', () => {
  const guard = new BillingEnabledGuard();
  withSwitch(undefined, () => assert.throws(() => guard.canActivate(), (error: unknown) =>
    error instanceof NotFoundException && (error.getResponse() as { code: string }).code === BILLING_DISABLED));
  withSwitch('true', () => assert.equal(guard.canActivate(), true));
});

test('a period is a month from the day the plan was started, and keeps that day over a short month', () => {
  assert.deepEqual(monthAfter(at('2027-01-14T09:30:00'), 14), at('2027-02-14T09:30:00'));
  assert.deepEqual(monthAfter(at('2027-01-31T23:00:00'), 31), at('2027-02-28T23:00:00'));
  assert.deepEqual(monthAfter(at('2027-02-28T23:00:00'), 31), at('2027-03-31T23:00:00'));
  assert.deepEqual(monthAfter(at('2027-12-31T00:00:00'), 31), at('2028-01-31T00:00:00'));
  assert.deepEqual(monthAfter(at('2028-01-30T00:00:00'), 30), at('2028-02-29T00:00:00'));
});

test('a period is stored on the terms of its currency', () => {
  const team = periodFrom({ plan: 'TEAM', seats: 3, currency: 'CNY', anchorDay: 1 }, at('2027-01-01T00:00:00'));
  assert.deepEqual([team.priceMicros, team.coreHourPriceMicros, coreHoursOf(team.includedMillicoreMs)], [149_000_000n, 200_000n, 600]);
  const pro = periodFrom({ plan: 'PRO', seats: null, currency: 'USD', anchorDay: 1 }, at('2027-01-01T00:00:00'));
  assert.deepEqual([pro.priceMicros, pro.coreHourPriceMicros, coreHoursOf(pro.includedMillicoreMs)], [15_000_000n, 40_000n, 100]);
});

test('a seat added with 10 of 30 days left adds 66.7 core-hours', () => {
  const month = { startsAt: at('2027-04-01T00:00:00'), endsAt: at('2027-05-01T00:00:00') };
  assert.equal(coreHoursOf(addedSeatMillicoreMs(month, 1, at('2027-04-21T00:00:00'))), 66.667);
  assert.equal(coreHoursOf(addedSeatMillicoreMs(month, 2, month.startsAt)), 400);
});

test('a period that is due reads as its renewal, with the seats set for it, until the job writes it', () => {
  const account = billed({ nextSeats: 3 });
  const [period] = account.periods;
  assert.equal(currentPeriod(account, at('2027-02-14T09:29:59'))?.seats, 5);
  const next = currentPeriod(account, at('2027-02-14T09:30:00'));
  assert.deepEqual(next, periodAfter(period));
  assert.deepEqual([next?.seats, next?.nextSeats, next?.startsAt, next?.endsAt], [3, null, at('2027-02-14T09:30:00'), at('2027-03-14T09:30:00')]);
  assert.deepEqual(currentPeriod(account, at('2027-04-20T00:00:00'))?.startsAt, at('2027-04-14T09:30:00'), 'months late');
  assert.equal(currentPeriod(billed({ renews: false }), at('2027-02-14T09:30:00')), null, 'one that was ended is over');
  assert.equal(currentPeriod(null, at('2027-02-14T09:30:00')), null);
});

test('Free is the calendar month, and starts where a paid plan ended', () => {
  assert.deepEqual(freePeriod(null, at('2027-02-10T00:00:00')), { startsAt: at('2027-02-01T00:00:00'), endsAt: at('2027-03-01T00:00:00') });
  const ended = billed({ plan: 'PRO', seats: null, renews: false, endsAt: at('2027-02-10T08:00:00') });
  assert.deepEqual(freePeriod(ended, at('2027-02-20T00:00:00')), { startsAt: at('2027-02-10T08:00:00'), endsAt: at('2027-03-01T00:00:00') });
  assert.deepEqual(freePeriod(ended, at('2027-03-02T00:00:00')).startsAt, at('2027-03-01T00:00:00'));
  assert.deepEqual(billingView('PERSONAL', null, at('2027-02-10T00:00:00')), {
    plan: 'FREE', currency: null, spendCap: null, seats: null, nextSeats: null,
    period: { startsAt: '2027-02-01T00:00:00.000Z', endsAt: '2027-03-01T00:00:00.000Z', includedCoreHours: 10 },
  });
  assert.equal(billingView('TEAM', null).period, null, 'a team without a plan has no period, and no Free one');
});

test('with billing off a team has what its own columns say, and a plan counts for nothing', () => withSwitch(undefined, () => {
  const terms = teamTerms({ seats: null, spendCapCents: 400, billing: billed() }, 3);
  assert.deepEqual([terms.started, terms.seats, terms.seatLimit, coreHoursOf(terms.includedMillicoreMs), coreHoursOf(terms.extraMillicoreMs)], [true, 3, null, 600, 100]);
  assert.equal(planNotStarted({ kind: 'TEAM', seats: null, billing: null }), false);
}));

test('with billing on a team has what its period says, and nothing without one', () => withSwitch('true', () => {
  const now = at('2027-01-20T00:00:00');
  const none = teamTerms({ seats: 40, spendCapCents: 100_000, billing: null }, 20, now);
  assert.deepEqual(none, { started: false, seats: 0, seatLimit: null, includedMillicoreMs: 0, extraMillicoreMs: 0 }, 'whatever its columns and members');
  assert.equal(planNotStarted({ kind: 'TEAM', billing: null }, now), true);
  assert.equal(planNotStarted({ kind: 'PERSONAL', billing: null }, now), false);

  const paid = teamTerms({ seats: 40, spendCapCents: 100_000, billing: billed({ nextSeats: 4 }) }, 1, now);
  assert.deepEqual([paid.started, paid.seats, paid.seatLimit, coreHoursOf(paid.includedMillicoreMs), paid.extraMillicoreMs], [true, 5, 4, 1000, 0]);
}));

test('a cap allows the hours it buys at the period’s own price', () => withSwitch('true', () => {
  const now = at('2027-01-20T00:00:00');
  const extra = (account: Billed) => coreHoursOf(teamTerms({ billing: account }, 1, now).extraMillicoreMs);
  assert.equal(extra(billed({}, 4_000_000n)), 100, '$4');
  assert.equal(extra(billed({ currency: 'CNY', coreHourPriceMicros: 200_000n }, 10_000_000n)), 50, '¥10');
  assert.equal(extra(billed({}, 0n)), 0);
}));

test('an administrator’s Drive quota applies to a team without a plan', () => withSwitch('true', () => {
  const team = { kind: 'TEAM' as const, seats: null, seatedMembers: 20, billing: null, driveQuotaUnlimited: false, defaultPersonalDriveBytes: 5 };
  assert.deepEqual(computeAccountAllowances({ ...team, driveQuotaBytes: null }), {
    sandboxCoreHours: 0, maxSandboxCoreHours: 0, driveBytes: 0, cloudMachines: 0, runningSandboxes: 0,
  });
  assert.equal(computeAccountAllowances({ ...team, driveQuotaBytes: 2000n }).driveBytes, 2000);
  const started = computeAccountAllowances({
    ...team,
    billing: billed({ startsAt: new Date(Date.now() - 86_400_000), endsAt: new Date(Date.now() + 29 * 86_400_000) }),
    driveQuotaBytes: null,
  });
  assert.equal(started.runningSandboxes, null);
}));

test('personal Drive quotas: Free 50 GiB and Pro 500 GiB with billing on; deployment default when off', async () => {
  const now = new Date();
  const proBilling: NonNullable<Billed> = {
    id: 'ba',
    currency: 'USD',
    spendCapMicros: null,
    periods: [{ id: 'bp', ...periodFrom({ plan: 'PRO', seats: null, currency: 'USD', anchorDay: now.getUTCDate() }, new Date(now.getTime() - 60_000)) }],
  };
  let storedBytes = 0;
  let accountRow: { kind: 'PERSONAL'; seats: null; billing: Billed; driveQuotaBytes: bigint | null; driveQuotaUnlimited: boolean; _count: { members: number } } = {
    kind: 'PERSONAL', seats: null, billing: null, driveQuotaBytes: null, driveQuotaUnlimited: false, _count: { members: 1 },
  };
  const makeQuota = (accountQuotaBytes?: number) => new DriveQuotaService(
    {
      account: { findUnique: async () => accountRow },
      driveVersionChunk: { findFirst: async () => null },
      driveStagingChunk: { findFirst: async () => null },
    } as never,
    { config: { accountQuotaBytes } } as never,
    {
      stored: async () => ({ driveBytes: storedBytes }),
      recompute: async () => ({ driveBytes: storedBytes }),
      all: async () => new Map(),
    } as never,
  );

  // Billing off: follows ORBIT_DRIVE_ACCOUNT_QUOTA_BYTES (or null when unset).
  withSwitch(undefined, () => {
    const q = makeQuota(1234);
    assert.equal(q.quotaOf({ kind: 'PERSONAL', driveQuotaBytes: null, driveQuotaUnlimited: false }).limitBytes, 1234);
    assert.equal(
      computeAccountAllowances({ kind: 'PERSONAL', seats: null, seatedMembers: 1, billing: proBilling, driveQuotaBytes: null, driveQuotaUnlimited: false, defaultPersonalDriveBytes: 1234 }).driveBytes,
      1234,
    );
  });

  // Billing on: Free gets 50 GiB and Pro gets 500 GiB (custom and unlimited overrides still win).
  const prevLimits = process.env[BILLING_LIMITS_ENV];
  try {
    process.env[BILLING_ENABLED_ENV] = 'true';
    const q = makeQuota(PLAN_DRIVE_BYTES.FREE);
    assert.equal(q.quotaOf({ kind: 'PERSONAL', billing: null, driveQuotaBytes: null, driveQuotaUnlimited: false }, now).limitBytes, PLAN_DRIVE_BYTES.FREE);
    assert.equal(q.quotaOf({ kind: 'PERSONAL', billing: proBilling, driveQuotaBytes: null, driveQuotaUnlimited: false }, now).limitBytes, PLAN_DRIVE_BYTES.PRO);
    assert.equal(q.quotaOf({ kind: 'PERSONAL', billing: proBilling, driveQuotaBytes: 999n, driveQuotaUnlimited: false }, now).limitBytes, 999);
    assert.equal(q.quotaOf({ kind: 'PERSONAL', billing: null, driveQuotaBytes: null, driveQuotaUnlimited: true }, now).limitBytes, null);

    // Pro unlocks writes above 50 GiB up to 500 GiB; enforce refuses Free past 50 GiB and Pro past 500 GiB.
    process.env[BILLING_LIMITS_ENV] = 'enforce';
    const qUnsetEnv = makeQuota(undefined);
    accountRow = { kind: 'PERSONAL', seats: null, billing: null, driveQuotaBytes: null, driveQuotaUnlimited: false, _count: { members: 1 } };
    storedBytes = PLAN_DRIVE_BYTES.FREE;
    qUnsetEnv.forget('u1');
    await assert.rejects(
      qUnsetEnv.assertRoom('u1', 1),
      (err: unknown) => err instanceof HttpException && (err.getResponse() as { code?: string }).code === DRIVE_STORAGE_FULL,
    );

    // Record mode with no ORBIT_DRIVE_ACCOUNT_QUOTA_BYTES does not newly block Free writes, while reporting 50 GiB.
    process.env[BILLING_LIMITS_ENV] = 'record';
    qUnsetEnv.forget('u1');
    assert.equal(await qUnsetEnv.limitOf('u1'), PLAN_DRIVE_BYTES.FREE);
    await assert.doesNotReject(qUnsetEnv.assertRoom('u1', 1));

    // Upgrading to Pro allows writes past 50 GiB and refuses past 500 GiB under enforce.
    process.env[BILLING_LIMITS_ENV] = 'enforce';
    accountRow = { kind: 'PERSONAL', seats: null, billing: proBilling, driveQuotaBytes: null, driveQuotaUnlimited: false, _count: { members: 1 } };
    q.forget('u1');
    await assert.doesNotReject(q.assertRoom('u1', 1024));
    storedBytes = PLAN_DRIVE_BYTES.PRO;
    q.forget('u1');
    await assert.rejects(
      q.assertRoom('u1', 1),
      (err: unknown) => err instanceof HttpException && (err.getResponse() as { code?: string }).code === DRIVE_STORAGE_FULL,
    );
  } finally {
    delete process.env[BILLING_ENABLED_ENV];
    if (prevLimits === undefined) delete process.env[BILLING_LIMITS_ENV];
    else process.env[BILLING_LIMITS_ENV] = prevLimits;
  }
});
