/**
 * Migration 2500 over a database at the migration before it, which holds a person, a team, its members and a sandbox that
 * waits: no row of theirs is written, and what the release before writes is still taken. The database given is migrated
 * whole, so what 2500 made is taken back first.
 *
 *   bash scripts/run-pg-spec.sh src/apiserver/src/accounts/billing-migration.pg.spec.ts
 */
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';

import { Client } from 'pg';

import { prismaClientFor } from '../prisma/prisma-client';
import { assertCoordinatorPgUrlIsIsolated, verifyCoordinatorPgIdentity } from '../projects/coordinator-pg-test-safety';
import { sandboxWorld } from '../test-support/sandbox-world';

const URL_ = process.env.COORDINATOR_PG_URL;
const UP = readFileSync(join(__dirname, '..', '..', 'prisma', 'migrations', '2500_billing_accounts_and_periods', 'migration.sql'), 'utf8');
/** The database as main's 2488 left it: 2501's table, which names 2500's, goes first. */
const BACK = `
  DROP TABLE billing_entry, billing_period, billing_account;
  DROP TYPE billing_currency;
  ALTER TABLE managed_sandbox DROP CONSTRAINT managed_sandbox_allowance_hold_chk, ADD CONSTRAINT managed_sandbox_allowance_hold_chk
    CHECK (allowance_hold IS NULL OR (state = 'QUEUED' AND allowance_hold IN ('RUNNING', 'CORE_HOURS', 'MEMBER_CAP')))`;

test('2500 adds the billing records and writes no row that was there', { skip: !URL_, timeout: 120_000 }, async (t) => {
  assertCoordinatorPgUrlIsIsolated(URL_);
  const sql = new Client({ connectionString: URL_ });
  await sql.connect();
  await verifyCoordinatorPgIdentity(sql);
  const db = prismaClientFor(URL_);
  t.after(async () => {
    await db.$disconnect();
    await sql.end();
  });
  const rows = async (query: string, values: unknown[] = []) => (await sql.query(query, values)).rows;

  const person = await db.user.create({ data: { email: `${randomUUID()}@billing.invalid`, name: 'Alex' } });
  const team = randomUUID();
  await db.account.create({
    data: { id: team, kind: 'TEAM', plan: 'TEAM', name: 'Team', slug: team, seats: 4, spendCapCents: 500, members: { create: { userId: person.id, role: 'OWNER' } } },
  });
  const world = await sandboxWorld(db);
  await world.sweepNow();
  const sandbox = await world.lifecycle.create({ accountId: team, purpose: 'Waits', cpuMillis: 1000 } as never);
  await sql.query(`UPDATE managed_sandbox SET state = 'QUEUED', queued_from = 'RESOLVING', queued_at = now(), queue_cause = 'QUOTA', allowance_hold = 'CORE_HOURS' WHERE id = $1`, [sandbox.id]);

  await sql.query(BACK);
  const hold = (value: string) => sql.query('UPDATE managed_sandbox SET allowance_hold = $2 WHERE id = $1', [sandbox.id, value]);
  await assert.rejects(hold('PLAN_NOT_STARTED'), /managed_sandbox_allowance_hold_chk/, 'what the release before refuses');
  // Every row with the transaction that wrote it: a row written again, even to what it was, has another.
  const there = async () => Object.fromEntries(await Promise.all(['user', 'account', 'account_member', 'managed_sandbox'].map(async (table) =>
    [table, await rows(`SELECT xmin::text, ctid::text, to_jsonb(r) AS data FROM "${table}" r ORDER BY ctid`)] as const)));
  const before = await there();
  for (const [table, held] of Object.entries(before)) assert.ok(held.length > 0, `${table} holds a row`);

  await sql.query(UP);
  assert.deepEqual(await there(), before);
  assert.deepEqual(await rows('SELECT (SELECT count(*) FROM billing_account)::int AS accounts, (SELECT count(*) FROM billing_period)::int AS periods'), [{ accounts: 0, periods: 0 }]);
  assert.deepEqual(await rows(`SELECT convalidated FROM pg_constraint WHERE conname = 'managed_sandbox_allowance_hold_chk'`), [{ convalidated: true }]);
  await hold('RUNNING');
  await hold('PLAN_NOT_STARTED');
  await assert.rejects(hold('NO_REASON'), /managed_sandbox_allowance_hold_chk/);

  await sql.query(UP);
  assert.equal((await rows('SELECT 1 FROM account')).length, before.account.length, 'and it can be run again');
});
