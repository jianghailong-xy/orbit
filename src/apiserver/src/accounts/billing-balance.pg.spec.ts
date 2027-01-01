/**
 * Who may change an account's balance, and what is left of it once the account is gone (docs/account-balance-design.md §6.4,
 * §6.5), over the whole application in this process and a PostgreSQL that `scripts/run-pg-spec.sh` migrates from empty:
 *
 *   bash scripts/run-pg-spec.sh src/apiserver/src/accounts/billing-balance.pg.spec.ts
 *
 *   (1) an OWNER, an admin, a member and an agent, whichever token it holds, are refused both routes, and nothing is written;
 *   (2) an administrator grants and adjusts with a reason, and what is asked for wrongly is refused;
 *   (3) each use is recorded once with the administrator, and the team's log names no amount;
 *   (4) an account is charged up to the moment it is closed, and corrected when its period closes, before it is erased;
 *   (5) an erased person's and an erased team's entries stay, adding up as before, and no column of any table names the
 *       account or the people who were in it or acted; nor does an administrator who was erased;
 *   (6) an account an administrator deletes is charged first, and leaves its entries the same way;
 *   (6b) a person on Free with a balance is charged up to the moment they close their account, and corrected and erased alike;
 *   (7) with billing off both routes are closed, and closing and erasing an account writes no entry.
 */
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { test } from 'node:test';

import { JwtService } from '@nestjs/jwt';
import { uuidToBase62 } from '@orbit/shared';
import { Client } from 'pg';

import { call } from '../auth/pat-test-apiserver';
import { censusFixtures, runnerTokenOf, type CensusAccount } from '../auth/tenant-isolation-fixtures';
import { FilesService } from '../files/files.service';
import { prismaClientFor } from '../prisma/prisma-client';
import type { PrismaService } from '../prisma/prisma.service';
import { assertCoordinatorPgUrlIsIsolated, verifyCoordinatorPgIdentity } from '../projects/coordinator-pg-test-safety';
import { bootDriveChatApp, type DriveChatApp } from '../test-support/drive-chat-cloud-app';
import { ACCOUNT_PURGE_GRACE_DAYS, AccountPurge } from '../users/account-purge';
import { PERIOD_CLOSES_AFTER_MS } from './billing-ledger';
import { BALANCE_CURRENCY, BillingService } from './billing.service';
import { BILLING_DISABLED, BILLING_ENABLED_ENV } from './billing-switch';
import { billedUsage } from './billing-usage';

const URL_ = process.env.COORDINATOR_PG_URL;
const RUN = randomUUID().slice(0, 8);
const HOUR_MS = 60 * 60 * 1000;
const DAY_MS = 24 * HOUR_MS;

test('who changes a balance, and what an erased account leaves of it', { skip: !URL_, concurrency: 1, timeout: 600_000 }, async (t) => {
  const url = URL_!;
  assertCoordinatorPgUrlIsIsolated(url);
  const sql = new Client({ connectionString: url, connectionTimeoutMillis: 5_000 });
  await sql.connect();
  const db = prismaClientFor(url);
  const filesDir = mkdtempSync(path.join(tmpdir(), 'balance-files-'));
  let booted: DriveChatApp | undefined;
  t.after(async () => {
    await booted?.close();
    await db.$disconnect().catch(() => undefined);
    await sql.end().catch(() => undefined);
    rmSync(filesDir, { recursive: true, force: true });
  });
  await verifyCoordinatorPgIdentity(sql);
  const secret = `balance-${randomUUID()}`;
  booted = await bootDriveChatApp({
    url, scratch: __dirname, label: 'balance-app', cloud: 'off', prisma: db as unknown as PrismaService,
    env: { JWT_SECRET: secret, PROVIDER_SECRET_KEY: secret, MODEL_CATALOG_URL: 'http://127.0.0.1:9/', [BILLING_ENABLED_ENV]: 'true' },
  });
  const { server, app } = booted;
  const { api, ok, account, team, runner } = censusFixtures({ run: RUN, db, sql, server, jwt: new JwtService({ secret }) });
  const billing = app.get(BillingService, { strict: false });
  const purge = new AccountPurge(db as never, new FilesService(db as never, { dir: filesDir, storage: 'local' }));
  const rows = async (query: string, values: unknown[] = []) => (await sql.query(query, values)).rows;

  const admin = await account('admin', 'ADMIN');
  const [olga, ada, max] = [await account('olga', 'MEMBER'), await account('ada', 'MEMBER'), await account('max', 'MEMBER')];
  const harbor = await team('harbor', [[olga, 'OWNER'], [ada, 'ADMIN'], [max, 'MEMBER']]);
  const inTeam = (who: CensusAccount): CensusAccount => ({ ...who, accountId: harbor });
  const post = (who: CensusAccount, id: string, route: 'grants' | 'adjustments', body: unknown) => api(who, 'POST', `/api/admin/accounts/${id}/${route}`, body);
  const amount = (value: number, more: object = {}) => ({ amount: value, currency: 'USD', reason: 'A trial', ...more });
  /** A period that began 10 days ago, as an administrator's start of the plan would have left it. */
  const started = async (id: string, plan: 'PRO' | 'TEAM', seats: number | null) => {
    ok(await api(admin, 'POST', `/api/admin/accounts/${id}/plan`, { plan, currency: 'USD', ...(seats && { seats }) }), 'a plan');
    const { id: periodId } = await db.billingPeriod.findFirstOrThrow({ where: { billingAccount: { accountId: id } } });
    return db.billingPeriod.update({ where: { id: periodId }, data: { startsAt: new Date(Date.now() - 10 * DAY_MS), endsAt: new Date(Date.now() + 20 * DAY_MS) } });
  };
  /** A run of a sandbox of which only the row is left, as the purge needs it. */
  const run = async (accountId: string, cpu: number, startedAt: Date, endedAt: Date | null) => (await db.managedSandbox.create({
    data: {
      accountId, deploymentId: 'one', imageRef: 'postgres:17', pvcName: randomUUID(), cpu, memoryMiB: 1024, diskGiB: 4, state: 'PURGED', reservedDiskGiB: 0,
      runs: { create: { cpu, startedAt, endedAt } },
    }, select: { runs: { select: { id: true } } },
  })).runs[0].id;
  const entriesOf = (billingAccountId: string) => rows(
    'SELECT kind, amount_micros::text AS amount, currency, reason, actor_id AS actor FROM billing_entry WHERE billing_account_id = $1 ORDER BY id', [billingAccountId]);
  /** Every column of every table that names `id`, in either spelling. */
  const references = async (id: string): Promise<string[]> => {
    const columns = await rows(`SELECT c.table_name AS "table", c.column_name AS "column" FROM information_schema.columns c
      JOIN information_schema.tables t USING (table_schema, table_name)
      WHERE t.table_type = 'BASE TABLE' AND c.table_schema = current_schema() AND (c.data_type IN ('uuid', 'text', 'character varying', 'jsonb', 'json', 'ARRAY'))`);
    const each = columns.map(({ table, column }) =>
      `SELECT '${table}.${column}' AS "at" WHERE EXISTS (SELECT 1 FROM "${table}" WHERE strpos("${column}"::text, $1) > 0 OR strpos("${column}"::text, $2) > 0)`);
    return (await rows(each.join(' UNION ALL '), [id, uuidToBase62(id)])).map(({ at }) => at).sort();
  };
  const pastGrace = `now() - make_interval(days => ${ACCOUNT_PURGE_GRACE_DAYS + 1})`;
  const sumOf = (entries: Array<{ kind: string; amount: string }>, kind: string) => entries.filter((each) => each.kind === kind).reduce((sum, each) => sum + BigInt(each.amount), 0n);

  await t.test('(1) nobody but an administrator, signed in, changes a balance', async () => {
    const tokenOf = async (who: CensusAccount) => ok(await api({ ...who }, 'POST', '/api/access-tokens', { name: 'agent', scopes: ['tasks:read', 'tasks:write'] }), 'a token').json.token as string;
    // An agent acts with a person's token, an administrator's included, or with its runner's.
    const agents = [await tokenOf(olga), await tokenOf(admin), runnerTokenOf(await runner(harbor, 'agents'), RUN)];
    for (const route of ['grants', 'adjustments'] as const) {
      for (const who of [inTeam(olga), inTeam(ada), inTeam(max), olga]) assert.equal((await post(who, harbor, route, amount(5))).status, 403, `${who.email} ${route}`);
      assert.equal((await post(olga, olga.userId, route, amount(5))).status, 403, 'nor their own');
      for (const bearer of agents) {
        const reply = await call(server, 'POST', `/api/admin/accounts/${harbor}/${route}`, bearer, amount(5), { 'x-orbit-account': harbor });
        assert.ok(reply.status === 401 || reply.status === 403, `an agent was answered ${reply.status}: ${reply.text}`);
      }
    }
    assert.deepEqual([await db.billingAccount.count(), await db.billingEntry.count()], [0, 0]);
    assert.deepEqual(await rows(`SELECT 1 FROM activity WHERE type LIKE '%.balance_%'`), []);
  });

  await t.test('(2) an administrator grants and adjusts, with a reason', async () => {
    const granted = ok(await post(admin, harbor, 'grants', amount(20)), 'a grant').json;
    assert.deepEqual([granted.currency, granted.balance, granted.available], ['USD', 20, 20]);
    const adjusted = ok(await post(admin, harbor, 'adjustments', amount(-0.000001, { reason: 'Below a cent' })), 'an adjustment').json;
    assert.deepEqual([adjusted.balance, adjusted.available], [19.999999, 19.999999]);

    const wrong = await post(admin, harbor, 'grants', amount(20, { currency: 'CNY' }));
    assert.deepEqual([wrong.status, wrong.json.code], [409, BALANCE_CURRENCY]);
    for (const body of [amount(0), amount(-5), amount(1.005), amount(5, { reason: ' ' }), amount(5, { reason: undefined }), amount(5, { currency: 'EUR' })]) {
      assert.equal((await post(admin, harbor, 'grants', body)).status, 400, JSON.stringify(body));
    }
    for (const body of [amount(0), amount(0.0000001), amount(1.0000005), amount(5, { reason: '' }), amount(5, { currency: undefined })]) {
      assert.equal((await post(admin, harbor, 'adjustments', body)).status, 400, JSON.stringify(body));
    }
    assert.equal((await post(admin, randomUUID(), 'grants', amount(5))).status, 404);
    const { id } = await db.billingAccount.findUniqueOrThrow({ where: { accountId: harbor } });
    assert.deepEqual(await entriesOf(id), [
      { kind: 'GRANT', amount: '20000000', currency: 'USD', reason: 'A trial', actor: admin.userId },
      { kind: 'ADJUSTMENT', amount: '-1', currency: 'USD', reason: 'Below a cent', actor: admin.userId },
    ]);
  });

  await t.test('(3) each use is recorded with the administrator, and the team’s log names no amount', async () => {
    ok(await post(admin, olga.userId, 'grants', amount(7)), "a grant to a person's own account");
    const recorded = await rows(`SELECT type, actor_id AS actor, payload - 'entryId' AS payload, (SELECT count(*)::int FROM billing_entry e WHERE e.id::text = payload ->> 'entryId') AS entry
      FROM activity WHERE type LIKE '%.balance_%' ORDER BY id`);
    assert.deepEqual(recorded, [
      { type: 'team.balance_granted', actor: admin.userId, payload: { accountId: harbor, amount: 20, currency: 'USD', reason: 'A trial' }, entry: 1 },
      { type: 'team.balance_adjusted', actor: admin.userId, payload: { accountId: harbor, amount: -0.000001, currency: 'USD', reason: 'Below a cent' }, entry: 1 },
      { type: 'user.balance_granted', actor: admin.userId, payload: { userId: olga.userId, amount: 7, currency: 'USD', reason: 'A trial' }, entry: 1 },
    ]);
    const log = ok(await api(inTeam(ada), 'GET', '/api/account/audit-log'), 'the log');
    assert.deepEqual(log.json.entries.slice(0, 2).map(({ text, actor }: { text: string; actor: { name: string } }) => `${actor.name} ${text}`),
      ["Tenant admin corrected the team's balance", "Tenant admin added a free amount to the team's balance"]);
    assert.doesNotMatch(log.text, /A trial|Below a cent|\$20/);
  });

  const pat = await account('pat', 'MEMBER');
  const quay = await team('quay', [[pat, 'OWNER']]);
  const closed: Array<{ id: string; billingAccountId: string; periodId: string; runId: string }> = [];

  await t.test('(4) an account is charged up to the moment it is closed, and corrected before it is erased', async () => {
    for (const [id, plan, seats, included] of [[quay, 'TEAM', 1, 200], [pat.userId, 'PRO', null, 100]] as const) {
      const { id: periodId, billingAccountId } = await started(id, plan, seats);
      ok(await post(admin, id, 'grants', amount(30, { reason: `For ${pat.email}, account ${id}` })), 'a grant');
      await run(id, 10_000, new Date(Date.now() - 8 * DAY_MS), new Date(Date.now() - 8 * DAY_MS + (included / 10) * HOUR_MS));
      closed.push({ id, billingAccountId, periodId, runId: await run(id, 1000, new Date(Date.now() - 5 * HOUR_MS), null) });
    }
    ok(await api({ ...pat, accountId: quay }, 'DELETE', '/api/account', { name: 'Team quay' }), 'deleting the team');
    ok(await api({ ...pat }, 'DELETE', '/api/users/me'), 'closing the account');
    for (const { id, periodId, runId, billingAccountId } of closed) {
      const period = await db.billingPeriod.findUniqueOrThrow({ where: { id: periodId } });
      assert.ok(!period.renews && Math.abs(period.endsAt.getTime() - Date.now()) < 60_000, 'its plan ended then');
      const { extraCostMicros } = await billedUsage(db, id, period, period.endsAt);
      // Five hours at $0.04, and the moments this test took.
      assert.ok(extraCostMicros >= 200_000n && extraCostMicros < 201_000n, String(extraCostMicros));
      assert.equal(sumOf(await entriesOf(billingAccountId), 'CHARGE'), -extraCostMicros);

      // It had ended in a crash after 2 of them.
      await db.managedSandboxRun.update({ where: { id: runId }, data: { endedAt: new Date((await db.managedSandboxRun.findUniqueOrThrow({ where: { id: runId } })).startedAt.getTime() + 2 * HOUR_MS) } });
      await billing.chargeDue(new Date(period.endsAt.getTime() + PERIOD_CLOSES_AFTER_MS));
      assert.equal(sumOf(await entriesOf(billingAccountId), 'CHARGE'), -80_000n);
      assert.ok((await db.billingPeriod.findUniqueOrThrow({ where: { id: periodId } })).closedAt);
    }
  });

  await t.test('(5) the entries of an erased account stay, and name nobody', async () => {
    const before = await Promise.all(closed.map(({ billingAccountId }) => entriesOf(billingAccountId)));
    await sql.query(`UPDATE account SET closed_at = ${pastGrace} WHERE id = $1`, [quay]);
    await sql.query(`UPDATE "user" SET closed_at = ${pastGrace} WHERE id = $1`, [pat.userId]);
    for (const { id } of closed) assert.ok(await purge.purge(id), 'it is erased');
    for (const [i, { id, billingAccountId }] of closed.entries()) {
      const entries = await entriesOf(billingAccountId);
      assert.deepEqual(entries, before[i].map((entry) => ({ ...entry, reason: null, actor: null })));
      assert.ok(before[i].some(({ actor, reason }) => actor === admin.userId && reason.includes(id)), 'which did name them');
      assert.deepEqual([sumOf(entries, 'GRANT'), sumOf(entries, 'CHARGE')], [30_000_000n, -80_000n]);
      assert.deepEqual(await rows('SELECT account_id FROM billing_account WHERE id = $1', [billingAccountId]), [{ account_id: null }]);
      assert.deepEqual(await references(id), [], 'no column of any table');
    }
    assert.deepEqual(await rows(`SELECT 1 FROM billing_entry e WHERE strpos(to_jsonb(e)::text, $1) > 0`, [pat.email]), []);

    // An administrator who acted on accounts that are still there, and is erased.
    const amy = await account('amy', 'ADMIN');
    ok(await post(amy, harbor, 'grants', amount(1, { reason: 'By Amy' })), 'a grant');
    ok(await api({ ...amy }, 'DELETE', '/api/users/me'), 'closing their account');
    await sql.query(`UPDATE "user" SET closed_at = ${pastGrace} WHERE id = $1`, [amy.userId]);
    assert.ok(await purge.purge(amy.userId));
    const { id: harborsId } = await db.billingAccount.findUniqueOrThrow({ where: { accountId: harbor } });
    assert.deepEqual((await entriesOf(harborsId)).at(-1), { kind: 'GRANT', amount: '1000000', currency: 'USD', reason: 'By Amy', actor: null });
    assert.ok(!(await references(amy.userId)).some((column) => column.startsWith('billing_')));
  });

  await t.test('(6) an account an administrator deletes is charged first', async () => {
    const zoe = await account('zoe', 'MEMBER');
    const { id: periodId, billingAccountId } = await started(zoe.userId, 'PRO', null);
    ok(await post(admin, zoe.userId, 'grants', amount(30)), 'a grant');
    await run(zoe.userId, 10_000, new Date(Date.now() - 2 * DAY_MS), new Date(Date.now() - 2 * DAY_MS + 15 * HOUR_MS));
    ok(await api(admin, 'DELETE', `/api/admin/users/${zoe.userId}`), 'deleting them');
    assert.equal(await db.user.count({ where: { id: zoe.userId } }), 0);
    const entries = await entriesOf(billingAccountId);
    assert.equal(sumOf(entries, 'CHARGE'), -2_000_000n, '50 extra core-hours');
    assert.equal(sumOf(entries, 'GRANT'), 30_000_000n);
    assert.ok(entries.every(({ actor, reason }) => actor === null && reason === null));
    assert.ok((await db.billingPeriod.findUniqueOrThrow({ where: { id: periodId } })).closedAt);
    assert.deepEqual((await references(zoe.userId)).filter((column) => column.startsWith('billing_')), []);
  });

  await t.test('(6b) a person on Free with a balance is charged until they close their account, and leaves only its entries', async () => {
    const fred = await account('fred', 'MEMBER');
    const usedUp = new Date();
    await run(fred.userId, 60 * 3_600_000, new Date(usedUp.getTime() - 1000), usedUp); // 60, before there was a balance
    ok(await post(admin, fred.userId, 'grants', amount(9, { reason: `For ${fred.email}` })), 'a grant');
    const { id: periodId, billingAccountId, startsAt, plan, includedMillicoreMs } = await db.billingPeriod.findFirstOrThrow({ where: { billingAccount: { accountId: fred.userId } } });
    assert.deepEqual([plan, includedMillicoreMs], ['FREE', 0n]);
    const from = new Date(startsAt.getTime() + 1);
    const runId = await run(fred.userId, 3_600_000, from, null); // a core-hour each second
    await new Promise((resolve) => { setTimeout(resolve, 1_500); });
    ok(await api({ ...fred }, 'DELETE', '/api/users/me'), 'closing the account');
    const ended = await db.billingPeriod.findUniqueOrThrow({ where: { id: periodId } });
    const cost = (until: Date) => (3_600_000n * BigInt(until.getTime() - from.getTime()) * 40_000n) / 3_600_000_000n;
    assert.ok(cost(ended.endsAt) >= 60_000n, 'more than a second and a half');
    assert.equal(sumOf(await entriesOf(billingAccountId), 'CHARGE'), -cost(ended.endsAt));
    const crashed = new Date(from.getTime() + 500);
    await db.managedSandboxRun.update({ where: { id: runId }, data: { endedAt: crashed } });
    await billing.renewDue(new Date(ended.endsAt.getTime() + PERIOD_CLOSES_AFTER_MS));
    await billing.chargeDue(new Date(ended.endsAt.getTime() + PERIOD_CLOSES_AFTER_MS));
    assert.equal(sumOf(await entriesOf(billingAccountId), 'CHARGE'), -20_000n);
    await sql.query(`UPDATE "user" SET closed_at = ${pastGrace} WHERE id = $1`, [fred.userId]);
    assert.ok(await purge.purge(fred.userId), 'it is erased');
    assert.deepEqual([sumOf(await entriesOf(billingAccountId), 'GRANT'), sumOf(await entriesOf(billingAccountId), 'CHARGE')], [9_000_000n, -20_000n]);
    assert.ok((await entriesOf(billingAccountId)).every(({ actor, reason }) => actor === null && reason === null));
    assert.deepEqual(await references(fred.userId), [], 'no column of any table');
    assert.equal(await db.billingPeriod.count({ where: { billingAccountId } }), 1, 'and no month of Free follows');
  });

  await t.test('(7) with billing off both routes are closed, and no entry is written', async () => {
    const lee = await account('lee', 'MEMBER');
    await started(lee.userId, 'PRO', null);
    await run(lee.userId, 10_000, new Date(Date.now() - 2 * DAY_MS), new Date(Date.now() - 2 * DAY_MS + 15 * HOUR_MS));
    const entries = await db.billingEntry.count();
    delete process.env[BILLING_ENABLED_ENV];
    try {
      for (const route of ['grants', 'adjustments'] as const) {
        const reply = await post(admin, lee.userId, route, amount(5));
        assert.deepEqual([reply.status, reply.json.code], [404, BILLING_DISABLED]);
      }
      await billing.chargeDue(new Date(Date.now() + 40 * DAY_MS));
      ok(await api({ ...lee }, 'DELETE', '/api/users/me'), 'closing the account');
      await sql.query(`UPDATE "user" SET closed_at = ${pastGrace} WHERE id = $1`, [lee.userId]);
      assert.ok(await purge.purge(lee.userId));
    } finally {
      process.env[BILLING_ENABLED_ENV] = 'true';
    }
    assert.equal(await db.billingEntry.count(), entries);
  });

});
