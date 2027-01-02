/**
 * Who reads what of an account's billing (billing-view.ts, docs/account-balance-design.md §6.5), asked of the whole
 * application over HTTP, on a PostgreSQL that `scripts/run-pg-spec.sh` migrates from empty:
 *
 *   bash scripts/run-pg-spec.sh src/apiserver/src/accounts/billing-view.pg.spec.ts
 *
 *   (1) of a team without a plan, everybody in it reads that it has not started, or that it has ended if it had one;
 *   (2) an owner reads the balance, the cap and every amount; an ADMIN, a member, a VIEWER and an agent read the same
 *       core-hours and no amount, on this route and on `GET /account/usage`; a person who is not in the team reads nothing;
 *   (3) the history is an owner's alone, a page at a time, with each charge on the day it is for;
 *   (4) a person reads the amounts of their own account, and their agent does not;
 *   (4b) on Free, what was used before there was a balance has no cost, and what is used after it has the list's price;
 *   (5) what is left: 30 minutes or less, and nothing, said only while limits are enforced;
 *   (6) with billing off none of the routes is there.
 */
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { test } from 'node:test';

import { JwtService } from '@nestjs/jwt';
import type { AccountBillingView, BillingEntryPage } from '@orbit/shared';
import type { AccountRole, ManagedSandboxKind, PrismaClient } from '@prisma/client';
import { Client } from 'pg';

import { call, type Reply } from '../auth/pat-test-apiserver';
import { TEAM_ROLE_REQUIRED } from '../auth/team-role';
import { censusFixtures, runnerTokenOf, type CensusAccount } from '../auth/tenant-isolation-fixtures';
import { prismaClientFor } from '../prisma/prisma-client';
import type { PrismaService } from '../prisma/prisma.service';
import { assertCoordinatorPgUrlIsIsolated, verifyCoordinatorPgIdentity } from '../projects/coordinator-pg-test-safety';
import '../test-support/daemon-routes-over-http';
import { bootDriveChatApp, type DriveChatApp } from '../test-support/drive-chat-cloud-app';
import { type PaidPlan, periodFrom } from './billing';
import { BILLING_DISABLED, BILLING_ENABLED_ENV, BILLING_LIMITS_ENV } from './billing-switch';

const URL_ = process.env.COORDINATOR_PG_URL;
const RUN = randomUUID().slice(0, 8);
const HOUR_MS = 3_600_000;
const DAY_MS = 24 * HOUR_MS;

/** The names an amount of money goes by in any of these answers. */
const AMOUNTS = /balance"|amount|price|cost|cap"|money|currency|spend|entries|available|USD|CNY/i;

test("who reads what of an account's billing", { skip: !URL_, concurrency: 1, timeout: 600_000 }, async (t) => {
  assertCoordinatorPgUrlIsIsolated(URL_!);
  const sql = new Client({ connectionString: URL_, connectionTimeoutMillis: 5_000 });
  await sql.connect();
  const db: PrismaClient = prismaClientFor(URL_!);
  let booted: DriveChatApp | undefined;
  t.after(async () => {
    await booted?.close();
    await db.$disconnect().catch(() => undefined);
    await sql.end().catch(() => undefined);
  });
  await verifyCoordinatorPgIdentity(sql);
  const secret = `billing-view-${randomUUID()}`;
  booted = await bootDriveChatApp({
    url: URL_!, scratch: __dirname, label: 'billing-view-app', cloud: 'off', prisma: db as unknown as PrismaService,
    env: { JWT_SECRET: secret, PROVIDER_SECRET_KEY: secret, MODEL_CATALOG_URL: 'http://127.0.0.1:9/', [BILLING_ENABLED_ENV]: 'true' },
  });
  const { server } = booted;
  const { api, ok, idOf, account, runner } = censusFixtures({ run: RUN, db, sql, server, jwt: new JwtService({ secret }) });
  const inTeam = (who: CensusAccount, accountId: string): CensusAccount => ({ ...who, accountId });
  const read = async (who: CensusAccount) => ok(await api(who, 'GET', '/api/account/billing'), 'billing').json as AccountBillingView;
  const refused = (reply: Reply, status: number, code?: string) => {
    assert.equal(reply.status, status, reply.text);
    if (code) assert.equal(reply.json.code, code);
    assert.doesNotMatch(reply.text, /[$¥]|"(balance|spendCap|available|entries)"/);
  };

  const starts = async (accountId: string, plan: PaidPlan, seats: number | null, currency: 'USD' | 'CNY', daysAgo = 3) => {
    const startsAt = new Date(Date.now() - daysAgo * DAY_MS);
    const { id } = await db.billingAccount.create({ data: { accountId, currency } });
    const period = await db.billingPeriod.create({
      data: { billingAccountId: id, ...periodFrom({ plan, seats, currency, anchorDay: startsAt.getUTCDate() }, startsAt) },
    });
    return { id, period };
  };
  const sandbox = (accountId: string, kind: ManagedSandboxKind, state: 'RUNNING' | 'PURGED' | 'QUEUED', runs: object[] = [], allowanceHold: string | null = null) =>
    db.managedSandbox.create({ data: {
      accountId, kind, state, deploymentId: 'before', imageRef: 'x:1', pvcName: randomUUID(), cpu: 1000, memoryMiB: 1024, diskGiB: 4, allowanceHold,
      ...(kind === 'MACOS' ? { macosProfile: 'macos26-dev', pvcName: null, diskGiB: 0 } : {}), runs: { create: runs as never },
    } });
  /** One hour that ended a day ago, of whatever size used `hours` core-hours. */
  const uses = (accountId: string, hours: number) => sandbox(accountId, 'LINUX', 'PURGED', [{
    cpu: Math.round(hours * 1000), startedAt: new Date(Date.now() - DAY_MS - HOUR_MS), endedAt: new Date(Date.now() - DAY_MS),
  }]);

  const admin = await account('admin', 'ADMIN');
  const olga = await account('olga', 'MEMBER');
  const team = idOf(await api(olga, 'POST', '/api/accounts', { name: `Harbor ${RUN}` }), 'a team');
  const people = {} as Record<AccountRole, CensusAccount>;
  for (const role of ['OWNER', 'ADMIN', 'MEMBER', 'VIEWER'] as const) {
    const who = await account(`team-${role.toLowerCase()}`, 'MEMBER');
    await db.accountMember.create({ data: { accountId: team, userId: who.userId, role } });
    people[role] = inTeam(who, team);
  }
  const owner = inTeam(olga, team);
  const outsider = inTeam(await account('outsider', 'MEMBER'), team);
  const others = [people.ADMIN, people.MEMBER, people.VIEWER];
  const token = runnerTokenOf(await runner(team, 'agents'), RUN);
  const agent = async (path: string, bearer = token) => call(server, 'GET', path, bearer);

  await t.test('(1) a team without a plan', async () => {
    await sandbox(team, 'LINUX', 'QUEUED', [], 'PLAN_NOT_STARTED');
    const mine = await read(owner);
    assert.deepEqual([mine.plan, mine.period, mine.limit?.state, mine.held], [null, null, 'PLAN_NOT_STARTED', [{ reason: 'PLAN_NOT_STARTED', sandboxes: 1 }]]);
    assert.equal(mine.money, null);
    const { money, ...rest } = mine;
    for (const who of others) assert.deepEqual(await read(who), rest);
    assert.equal(mine.limit?.planEnded, undefined, 'it never had one');
    await db.managedSandbox.deleteMany({ where: { accountId: team } });
  });

  await t.test('(1b) a team whose plan was ended', async () => {
    const before = idOf(await api(olga, 'POST', '/api/accounts', { name: `Quay ${RUN}` }), 'a team');
    await db.accountMember.create({ data: { accountId: before, userId: people.MEMBER.userId, role: 'MEMBER' } });
    const had = await starts(before, 'TEAM', 2, 'USD');
    assert.equal((await read(inTeam(olga, before))).limit, null);
    await db.billingPeriod.update({ where: { id: had.period.id }, data: { endsAt: new Date(), renews: false } });
    const limit = { state: 'PLAN_NOT_STARTED', minutes: null, reason: 'PLAN_NOT_STARTED', remedy: 'PLAN', planEnded: true };
    const mine = await read(inTeam(olga, before));
    assert.deepEqual([mine.plan, mine.period, mine.limit], [null, null, limit]);
    const reply = ok(await api(inTeam(people.MEMBER, before), 'GET', '/api/account/billing'), 'billing');
    assert.deepEqual(reply.json.limit, limit);
    assert.doesNotMatch(reply.text, AMOUNTS);
  });

  await t.test("(1c) a team's usage follows its plan, in either currency, and is nothing before and after one", async () => {
    const usageOf = async (name: string, currency?: 'USD' | 'CNY', ended = false) => {
      const id = idOf(await api(olga, 'POST', '/api/accounts', { name: `${name} ${RUN}` }), 'a team');
      if (currency) {
        const { period } = await starts(id, 'TEAM', 3, currency);
        if (ended) await db.billingPeriod.update({ where: { id: period.id }, data: { endsAt: new Date(), renews: false } });
      }
      const { seats, effectiveSeats, allowances, billing } = ok(await api(inTeam(olga, id), 'GET', '/api/account/usage'), 'usage').json;
      const { sandboxCoreHours, driveBytes, cloudMachines, runningSandboxes } = allowances;
      return [seats, effectiveSeats, sandboxCoreHours, driveBytes, cloudMachines, runningSandboxes, billing.currency, billing.period?.includedCoreHours ?? null];
    };
    assert.deepEqual(await usageOf('Dollar', 'USD'), [3, 3, 600, 3 * 1024 ** 4, 4, null, 'USD', 600]);
    assert.deepEqual(await usageOf('Yuan', 'CNY'), [3, 3, 600, 3 * 1024 ** 4, 4, null, 'CNY', 600]);
    assert.deepEqual(await usageOf('Unstarted'), [null, 0, 0, 0, 0, 0, null, null]);
    assert.deepEqual(await usageOf('Ended', 'USD', true), [null, 0, 0, 0, 0, 0, 'USD', null]);
  });

  const plan = await starts(team, 'TEAM', 4, 'CNY');
  await t.test('(2) amounts are an owner’s alone', async () => {
    await uses(team, 810);
    await db.billingAccount.update({ where: { id: plan.id }, data: { spendCapMicros: 77_000_000n } });
    await db.billingEntry.create({ data: { billingAccountId: plan.id, kind: 'GRANT', amountMicros: 50_000_000n, currency: 'CNY', reason: 'a welcome', actorId: admin.userId } });

    const mine = await read(owner);
    assert.deepEqual(mine.money, { currency: 'CNY', planPrice: 149, coreHourPrice: 0.2, extraCost: 2, available: 48, spendCap: 77 });
    assert.deepEqual([mine.plan, mine.seats, mine.renews, mine.period?.includedCoreHours, mine.usedCoreHours, mine.extraCoreHours], ['TEAM', 4, true, 800, 810, 10]);
    assert.deepEqual(await read(people.OWNER), mine, 'every owner');
    const { money, ...rest } = mine;

    const usage = ok(await api(owner, 'GET', '/api/account/usage'), 'usage').json;
    assert.deepEqual([usage.billing.spendCap, usage.billing.currency], [77, 'CNY']);
    for (const who of others) {
      const reply = ok(await api(who, 'GET', '/api/account/billing'), 'billing');
      assert.deepEqual(reply.json, rest);
      assert.doesNotMatch(reply.text, AMOUNTS);
      refused(await api(who, 'GET', '/api/account/usage'), 403, TEAM_ROLE_REQUIRED);
    }

    // An agent: by its runner's credential, or with a token of an owner's own.
    const told = ok(await agent('/api/runner/billing'), 'an agent’s billing');
    assert.deepEqual(told.json, rest);
    assert.doesNotMatch(told.text, AMOUNTS);
    const pat = ok(await api({ ...olga, accountId: team }, 'POST', '/api/access-tokens', { name: 'agent', scopes: ['tasks:read'] }), 'a token').json.token as string;
    for (const path of ['/api/account/billing', '/api/account/billing/entries', '/api/account/usage']) {
      refused(await agent(path), 401);
      refused(await agent(path, pat), 403);
      refused(await api(outsider, 'GET', path), 404, 'ACCOUNT_NOT_FOUND');
    }
    refused(await agent('/api/runner/billing', pat), 401);

    // Somebody taken out of the team reads nothing of it from then on.
    await db.accountMember.updateMany({ where: { accountId: team, userId: people.OWNER.userId }, data: { removedAt: new Date() } });
    refused(await api(people.OWNER, 'GET', '/api/account/billing'), 404, 'ACCOUNT_NOT_FOUND');
  });

  await t.test('(3) the history is an owner’s alone', async () => {
    const day = (n: number) => new Date(Date.UTC(2026, 0, n));
    for (let n = 2; n <= 34; n += 1) {
      await db.billingEntry.create({ data: {
        // Day 4 cost nothing, and day 3 gave something back.
        billingAccountId: plan.id, kind: 'CHARGE', amountMicros: n === 5 ? 0n : n === 4 ? 400_000n : -3_600_000n, currency: 'CNY', periodId: plan.period.id, through: day(n),
      } });
    }
    const page = async (before = '') => ok(await api(owner, 'GET', `/api/account/billing/entries${before}`), 'entries').json as BillingEntryPage;
    const first = await page();
    assert.deepEqual([first.entries.length, first.entries[0].at.slice(0, 10), first.entries[0].amount, first.entries[0].coreHours], [30, '2026-02-02', -3.6, 18]);
    const rest = await page(`?before=${first.nextBefore}`);
    assert.equal(rest.nextBefore, null);
    assert.equal(new Set([...first.entries, ...rest.entries].map(({ id }) => id)).size, 33, 'each once, and none of 0');
    assert.deepEqual(rest.entries.map(({ kind, amount, coreHours, reason }) => [kind, amount, coreHours, reason]), [
      ['CHARGE', -3.6, 18, null], ['CHARGE', -3.6, 18, null], ['GRANT', 50, null, 'a welcome'],
    ]);
    assert.deepEqual([first.entries.at(-1)!.amount, first.entries.at(-1)!.coreHours], [0.4, -2]);
    for (const who of others) refused(await api(who, 'GET', '/api/account/billing/entries'), 403, TEAM_ROLE_REQUIRED);
  });

  await t.test('(4) a person’s own account', async () => {
    const pat = await account('pat', 'MEMBER');
    const free = await read(pat);
    assert.deepEqual([free.plan, free.period?.includedCoreHours, free.renews, free.money], ['FREE', 10, true, null]);
    assert.equal(await db.billingAccount.count({ where: { accountId: pat.userId } }), 0, 'reading it writes nothing');
    await starts(pat.userId, 'PRO', null, 'USD');
    assert.deepEqual((await read(pat)).money, { currency: 'USD', planPrice: 15, coreHourPrice: 0.04, extraCost: 0, available: 0, spendCap: null });
    const told = ok(await agent('/api/runner/billing', runnerTokenOf(await runner(pat.userId, 'own'), RUN)), 'their agent’s');
    assert.equal(told.json.plan, 'PRO');
    assert.doesNotMatch(told.text, AMOUNTS);
  });

  await t.test('(4b) a person on Free, before and after a first balance', async () => {
    for (const [currency, price] of [['USD', 0.04], ['CNY', 0.2]] as const) {
      const fay = await account(`fay-${currency.toLowerCase()}`, 'MEMBER');
      /** One second that ended a moment ago, or is to end, of whatever size used `hours` core-hours. */
      const uses = async (hours: number) => {
        const endedAt = new Date();
        await sandbox(fay.userId, 'LINUX', 'PURGED', [{ cpu: hours * 3_600_000, startedAt: new Date(endedAt.getTime() - 1000), endedAt }]);
      };
      const sees = async () => {
        const { plan, period, usedCoreHours, extraCoreHours, unchargedCoreHours, money, limit } = await read(fay);
        return { plan, period, used: usedCoreHours, extra: extraCoreHours, uncharged: unchargedCoreHours, money, limit };
      };
      await uses(40);
      const now = new Date();
      const month = { startsAt: new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), 1)).toISOString(), endsAt: new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() + 1, 1)).toISOString(), includedCoreHours: 10 };
      const before = { plan: 'FREE', period: month, used: 40, extra: 0, uncharged: 30, limit: null };
      assert.deepEqual(await sees(), { ...before, money: null });

      ok(await api(admin, 'POST', `/api/admin/accounts/${fay.userId}/grants`, { amount: 5, currency, reason: 'A trial' }), 'a grant');
      const money = { currency, planPrice: null, coreHourPrice: price, extraCost: 0, available: 5, spendCap: null };
      assert.deepEqual(await sees(), { ...before, money }, 'all of the amount is there');
      await new Promise((resolve) => { setTimeout(resolve, 1_100); });
      await uses(20);
      assert.deepEqual(await sees(), { ...before, used: 60, extra: 20, money: { ...money, extraCost: 20 * price, available: 5 - 20 * price } });
      const usage = ok(await api(fay, 'GET', '/api/account/usage'), 'usage').json;
      assert.deepEqual([usage.billing.plan, usage.billing.period], ['FREE', month], 'the same month, and not what was left of it');
      const told = ok(await agent('/api/runner/billing', runnerTokenOf(await runner(fay.userId, `own-${currency}`), RUN)), 'their agent’s');
      assert.deepEqual([told.json.extraCoreHours, told.json.unchargedCoreHours], [20, 30]);
      assert.doesNotMatch(told.text, AMOUNTS);
      try {
        process.env[BILLING_LIMITS_ENV] = 'enforce';
        assert.equal((await sees()).limit, null);
        await uses(500);
        assert.deepEqual((await sees()).limit, { state: 'EMPTY', minutes: null, reason: 'BALANCE_EMPTY', remedy: 'BALANCE' });
      } finally {
        delete process.env[BILLING_LIMITS_ENV];
      }
    }
  });

  await t.test('(5) what is left', async () => {
    const lee = await account('lee', 'MEMBER');
    await starts(lee.userId, 'PRO', null, 'USD');
    await sandbox(lee.userId, 'LINUX', 'RUNNING', [{ cpu: 1000, startedAt: new Date() }]);
    await sandbox(lee.userId, 'MACOS', 'RUNNING', [{ cpu: 1000, startedAt: new Date() }]);
    await uses(lee.userId, 99);
    try {
      assert.equal((await read(lee)).limit, null, 'an hour for 2 cores would be 2 core-hours: half of it is left, and limits are only recorded');
      process.env[BILLING_LIMITS_ENV] = 'enforce';
      const low = await read(lee);
      assert.deepEqual([low.limit, low.runningKinds.slice().sort()], [{ state: 'LOW', minutes: 30, reason: 'CORE_HOURS', remedy: 'BALANCE' }, ['LINUX', 'MACOS']]);
      await uses(lee.userId, 1);
      await sandbox(lee.userId, 'LINUX', 'QUEUED', [], 'CORE_HOURS');
      const none = await read(lee);
      assert.deepEqual([none.limit, none.held], [{ state: 'EMPTY', minutes: null, reason: 'CORE_HOURS', remedy: 'BALANCE' }, [{ reason: 'CORE_HOURS', sandboxes: 1 }]]);
      await db.billingAccount.updateMany({ where: { accountId: lee.userId }, data: { spendCapMicros: 0n } });
      assert.equal((await read(lee)).limit?.remedy, 'CAP');
      const kim = await account('kim', 'MEMBER');
      await uses(kim.userId, 10);
      const day = new Date().getUTCDate();
      // The run was a day ago, which on the first of a month was in the last one.
      if (day > 2) assert.deepEqual((await read(kim)).limit, { state: 'EMPTY', minutes: null, reason: 'CORE_HOURS', remedy: 'BALANCE' }, 'a balance would pay for more');
      delete process.env[BILLING_LIMITS_ENV];
      assert.equal((await read(lee)).limit, null);
    } finally {
      delete process.env[BILLING_LIMITS_ENV];
    }
  });

  await t.test('(6) without billing there is none of it', async () => {
    const me = async () => ok(await api({ ...olga }, 'GET', '/api/users/me'), 'me').json as Record<string, unknown>;
    assert.equal((await me()).billingAvailable, true);
    process.env[BILLING_ENABLED_ENV] = 'false';
    try {
      assert.equal('billingAvailable' in (await me()), false, 'left out, not false');
      for (const path of ['/api/account/billing', '/api/account/billing/entries']) refused(await api(owner, 'GET', path), 404, BILLING_DISABLED);
      refused(await agent('/api/runner/billing'), 404, BILLING_DISABLED);
    } finally {
      process.env[BILLING_ENABLED_ENV] = 'true';
    }
  });
});
