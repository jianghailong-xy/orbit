/**
 * Admin → Billing endpoints over HTTP and PostgreSQL (`scripts/run-pg-spec.sh`):
 *   (1) GET /api/admin/accounts/billing lists open people and teams with plan, currency and available balance equal to
 *       each account's own GET /api/account/billing (Free with and without a balance, Pro, team with and without a plan,
 *       balance below zero), leaves out closed accounts, and writes nothing.
 *   (2) POST /api/admin/accounts/:id/grants records the grant in USD or CNY, and GET /api/admin/accounts/:id/billing/entries
 *       returns the entries with kind, amount, date, reason and who added it.
 *   (3) Only a signed-in administrator can read or grant: a member, a personal access token and an agent are refused;
 *       with billing off, the routes answer 404 BILLING_DISABLED.
 */
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { test } from 'node:test';

import { JwtService } from '@nestjs/jwt';
import type { AccountBillingView, AdminBillingAccountView, AdminBillingEntryPage } from '@orbit/shared';
import { uuidToBase62 } from '@orbit/shared';
import type { PrismaClient } from '@prisma/client';
import { Client } from 'pg';

import { type PaidPlan, periodFrom } from '../accounts/billing';
import { BILLING_DISABLED, BILLING_ENABLED_ENV } from '../accounts/billing-switch';
import { call } from '../auth/pat-test-apiserver';
import { censusFixtures, runnerTokenOf, type CensusAccount } from '../auth/tenant-isolation-fixtures';
import { prismaClientFor } from '../prisma/prisma-client';
import type { PrismaService } from '../prisma/prisma.service';
import { assertCoordinatorPgUrlIsIsolated, verifyCoordinatorPgIdentity } from '../projects/coordinator-pg-test-safety';
import '../test-support/daemon-routes-over-http';
import { bootDriveChatApp, type DriveChatApp } from '../test-support/drive-chat-cloud-app';

const URL_ = process.env.COORDINATOR_PG_URL;
const RUN = randomUUID().slice(0, 8);
const HOUR_MS = 3_600_000;
const DAY_MS = 24 * HOUR_MS;

test('admin billing list, entries and grants over PostgreSQL', { skip: !URL_, concurrency: 1, timeout: 600_000 }, async (t) => {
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
  const secret = `admin-billing-${randomUUID()}`;
  booted = await bootDriveChatApp({
    url: URL_!,
    scratch: __dirname,
    label: 'admin-billing-app',
    cloud: 'off',
    prisma: db as unknown as PrismaService,
    env: { JWT_SECRET: secret, PROVIDER_SECRET_KEY: secret, MODEL_CATALOG_URL: 'http://127.0.0.1:9/', [BILLING_ENABLED_ENV]: 'true' },
  });
  const { server } = booted;
  const { api, ok, idOf, account, runner } = censusFixtures({ run: RUN, db, sql, server, jwt: new JwtService({ secret }) });

  const admin = await account('admin', 'ADMIN');
  const freeNoBalance = await account('free-plain', 'MEMBER');
  const freeWithBalance = await account('free-funded', 'MEMBER');
  const proUser = await account('pro-user', 'MEMBER');
  const negUser = await account('neg-user', 'MEMBER');
  const closedUser = await account('closed-user', 'MEMBER');
  const accountIdOf = (who: CensusAccount) => who.accountId ?? who.userId;
  const teamStartedId = idOf(await api(admin, 'POST', '/api/accounts', { name: `Started Team ${RUN}` }), 'started team');
  const teamUnstartedId = idOf(await api(admin, 'POST', '/api/accounts', { name: `Unstarted Team ${RUN}` }), 'unstarted team');
  const closedTeamId = idOf(await api(admin, 'POST', '/api/accounts', { name: `Closed Team ${RUN}` }), 'closed team');

  // Start Pro and Team plans in USD / CNY.
  const startPlan = async (accountId: string, plan: PaidPlan, seats: number | null, currency: 'USD' | 'CNY') => {
    const startsAt = new Date(Date.now() - 2 * DAY_MS);
    const { id } = await db.billingAccount.create({ data: { accountId, currency } });
    await db.billingPeriod.create({
      data: { billingAccountId: id, ...periodFrom({ plan, seats, currency, anchorDay: startsAt.getUTCDate() }, startsAt) },
    });
  };
  await startPlan(accountIdOf(proUser), 'PRO', null, 'CNY');
  await startPlan(teamStartedId, 'TEAM', 3, 'USD');

  // Give freeWithBalance $20 USD and negUser $1 USD, then add usage after the Free period opened so negUser's available balance goes below zero.
  ok(await api(admin, 'POST', `/api/admin/accounts/${accountIdOf(freeWithBalance)}/grants`, { amount: 20, currency: 'USD', reason: 'Trial credit' }), 'grant free');
  ok(await api(admin, 'POST', `/api/admin/accounts/${accountIdOf(negUser)}/grants`, { amount: 1, currency: 'USD', reason: 'Small credit' }), 'grant neg');
  await db.billingPeriod.updateMany({
    where: { billingAccount: { accountId: accountIdOf(negUser) } },
    data: { startsAt: new Date(Date.now() - 4 * HOUR_MS) },
  });

  const addUsage = (accountId: string, coreHours: number) =>
    db.managedSandbox.create({
      data: {
        accountId,
        kind: 'LINUX',
        state: 'PURGED',
        deploymentId: 'before',
        imageRef: 'x:1',
        pvcName: randomUUID(),
        cpu: 1000,
        memoryMiB: 1024,
        diskGiB: 4,
        runs: {
          create: [{
            cpu: Math.round(coreHours * 1000),
            startedAt: new Date(Date.now() - 3 * HOUR_MS),
            endedAt: new Date(Date.now() - 2 * HOUR_MS),
          }],
        },
      },
    });
  // negUser is on Free (10 core-hours included) and uses 50 core-hours -> 40 extra * $0.04 = $1.60 -> available = -$0.60.
  await addUsage(accountIdOf(negUser), 50);
  // proUser has 100 core-hours included and uses 120 core-hours -> 20 extra * ¥0.20 = ¥4.00 -> available = -¥4.00.
  await addUsage(accountIdOf(proUser), 120);
  // freeNoBalance uses 25 core-hours on Free with no balance -> still has no billing records.
  await addUsage(accountIdOf(freeNoBalance), 25);

  // Close closedUser and closedTeam.
  const closedAt = new Date();
  await db.user.update({ where: { id: closedUser.userId }, data: { closedAt, disabledAt: closedAt } });
  await db.account.update({ where: { id: closedTeamId }, data: { closedAt } });

  // Snapshot counts before reading to verify the read writes nothing.
  const countsBefore = await Promise.all([
    db.billingAccount.count(),
    db.billingEntry.count(),
    db.billingPeriod.count(),
    db.activity.count(),
  ]);

  const list = ok(await api(admin, 'GET', '/api/admin/accounts/billing'), 'admin list').json as AdminBillingAccountView[];

  const countsAfter = await Promise.all([
    db.billingAccount.count(),
    db.billingEntry.count(),
    db.billingPeriod.count(),
    db.activity.count(),
  ]);
  assert.deepEqual(countsAfter, countsBefore, 'reading the admin billing list writes nothing');

  // Closed accounts are excluded.
  assert.equal(list.some((row) => row.id === uuidToBase62(accountIdOf(closedUser)) || row.id === uuidToBase62(closedTeamId)), false);

  // Verify each test account matches its own GET /api/account/billing view.
  const byId = new Map(list.map((row) => [row.id, row]));
  const ownView = async (who: CensusAccount) => ok(await api(who, 'GET', '/api/account/billing'), 'own billing').json as AccountBillingView;

  for (const [label, who] of [
    ['freeNoBalance', freeNoBalance],
    ['freeWithBalance', freeWithBalance],
    ['proUser', proUser],
    ['negUser', negUser],
    ['teamStarted', { ...admin, accountId: teamStartedId }],
    ['teamUnstarted', { ...admin, accountId: teamUnstartedId }],
  ] as const) {
    const row = byId.get(uuidToBase62(accountIdOf(who)));
    assert.ok(row, `${label} present in admin billing list`);
    const own = await ownView(who);
    assert.equal(row.plan, own.plan, `${label} plan matches`);
    assert.equal(row.currency, own.money?.currency ?? null, `${label} currency matches`);
    assert.equal(row.available, own.money ? own.money.available : null, `${label} available matches`);
  }

  assert.equal(byId.get(uuidToBase62(accountIdOf(freeNoBalance)))!.currency, null);
  assert.equal(byId.get(uuidToBase62(accountIdOf(freeNoBalance)))!.available, null);
  assert.equal(byId.get(uuidToBase62(accountIdOf(negUser)))!.available! < 0, true, 'negative available balance preserved');
  assert.equal(byId.get(uuidToBase62(teamUnstartedId))!.plan, null);
  assert.equal(byId.get(uuidToBase62(teamUnstartedId))!.available, null);

  // Grant in CNY to freeNoBalance (sets currency to CNY) and verify entries include actor.
  ok(await api(admin, 'POST', `/api/admin/accounts/${accountIdOf(freeNoBalance)}/grants`, { amount: 50, currency: 'CNY', reason: 'Welcome bonus' }), 'grant CNY');
  const entries = ok(await api(admin, 'GET', `/api/admin/accounts/${accountIdOf(freeNoBalance)}/billing/entries`), 'admin entries').json as AdminBillingEntryPage;
  assert.equal(entries.entries.length, 1);
  assert.equal(entries.entries[0].kind, 'GRANT');
  assert.equal(entries.entries[0].amount, 50);
  assert.equal(entries.entries[0].currency, 'CNY');
  assert.equal(entries.entries[0].reason, 'Welcome bonus');
  assert.ok(entries.entries[0].actor, 'actor is recorded');

  // Closed account entries return 404.
  const closedEntries = await api(admin, 'GET', `/api/admin/accounts/${accountIdOf(closedUser)}/billing/entries`);
  assert.equal(closedEntries.status, 404);

  // Start and end plans via the admin routes, reading back GET /api/admin/accounts/billing after each step.
  const readRow = async (id: string) => {
    const rows = ok(await api(admin, 'GET', '/api/admin/accounts/billing'), 'admin list after plan change').json as AdminBillingAccountView[];
    const found = rows.find((r) => r.id === uuidToBase62(id));
    assert.ok(found, `account ${id} present in list`);
    return found;
  };

  // Person: Free -> Pro -> Free with balance unchanged (no plan fee taken).
  const freeFundedId = accountIdOf(freeWithBalance);
  assert.equal((await readRow(freeFundedId)).plan, 'FREE');
  assert.equal((await readRow(freeFundedId)).available, 20);
  ok(await api(admin, 'POST', `/api/admin/accounts/${freeFundedId}/plan`, { plan: 'PRO', currency: 'USD' }), 'start pro');
  const afterPro = await readRow(freeFundedId);
  assert.equal(afterPro.plan, 'PRO');
  assert.equal(afterPro.available, 20);
  ok(await api(admin, 'DELETE', `/api/admin/accounts/${freeFundedId}/plan`), 'end pro');
  const afterEndPro = await readRow(freeFundedId);
  assert.equal(afterEndPro.plan, 'FREE');
  assert.equal(afterEndPro.available, 20);

  // Team: none -> Team -> none.
  assert.equal((await readRow(teamUnstartedId)).plan, null);
  ok(await api(admin, 'POST', `/api/admin/accounts/${teamUnstartedId}/plan`, { plan: 'TEAM', seats: 3, currency: 'CNY' }), 'start team');
  assert.equal((await readRow(teamUnstartedId)).plan, 'TEAM');
  ok(await api(admin, 'DELETE', `/api/admin/accounts/${teamUnstartedId}/plan`), 'end team');
  assert.equal((await readRow(teamUnstartedId)).plan, null);

  // Authorization: member, PAT, and agent are refused.
  const adminPat = ok(await api(admin, 'POST', '/api/access-tokens', { name: 'admin-pat', scopes: ['tasks:read'] }), 'pat').json.token as string;
  const agentToken = runnerTokenOf(await runner(teamStartedId, 'agents'), RUN);
  const memberList = await api(freeNoBalance, 'GET', '/api/admin/accounts/billing');
  assert.equal(memberList.status, 403, memberList.text);
  const memberEntries = await api(freeNoBalance, 'GET', `/api/admin/accounts/${accountIdOf(freeNoBalance)}/billing/entries`);
  assert.equal(memberEntries.status, 403, memberEntries.text);
  const memberStartPlan = await api(freeNoBalance, 'POST', `/api/admin/accounts/${freeFundedId}/plan`, { plan: 'PRO', currency: 'USD' });
  assert.equal(memberStartPlan.status, 403, memberStartPlan.text);
  const memberEndPlan = await api(freeNoBalance, 'DELETE', `/api/admin/accounts/${freeFundedId}/plan`);
  assert.equal(memberEndPlan.status, 403, memberEndPlan.text);

  for (const [label, bearer] of [['PAT', adminPat], ['agent', agentToken]] as const) {
    const rList = await call(server, 'GET', '/api/admin/accounts/billing', bearer);
    assert.equal([401, 403].includes(rList.status), true, `${label} refused on list: ${rList.status} ${rList.text}`);
    const rEntries = await call(server, 'GET', `/api/admin/accounts/${accountIdOf(freeNoBalance)}/billing/entries`, bearer);
    assert.equal([401, 403].includes(rEntries.status), true, `${label} refused on entries: ${rEntries.status} ${rEntries.text}`);
    const rStartPlan = await call(server, 'POST', `/api/admin/accounts/${freeFundedId}/plan`, bearer, { plan: 'PRO', currency: 'USD' });
    assert.equal([401, 403].includes(rStartPlan.status), true, `${label} refused on start plan: ${rStartPlan.status} ${rStartPlan.text}`);
    const rEndPlan = await call(server, 'DELETE', `/api/admin/accounts/${freeFundedId}/plan`, bearer);
    assert.equal([401, 403].includes(rEndPlan.status), true, `${label} refused on end plan: ${rEndPlan.status} ${rEndPlan.text}`);
  }

  // With billing off, both endpoints return 404 BILLING_DISABLED.
  const prev = process.env[BILLING_ENABLED_ENV];
  process.env[BILLING_ENABLED_ENV] = 'false';
  try {
    const offList = await api(admin, 'GET', '/api/admin/accounts/billing');
    assert.equal(offList.status, 404);
    assert.equal(offList.json.code, BILLING_DISABLED);
    const offEntries = await api(admin, 'GET', `/api/admin/accounts/${accountIdOf(freeNoBalance)}/billing/entries`);
    assert.equal(offEntries.status, 404);
    assert.equal(offEntries.json.code, BILLING_DISABLED);
  } finally {
    process.env[BILLING_ENABLED_ENV] = prev;
  }
});
