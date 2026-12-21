/**
 * Migration 2342 (docs/team-design.md §3, §8.1) over a database that already has users, against PostgreSQL, on a
 * database of its own holding every migration before it:
 *
 *   (1) `prisma migrate deploy` gives each user one PERSONAL account with the user's id, name, creation time and Drive
 *       quota, and that user as its one OWNER;
 *   (2) it writes no row of any table that was there before, and changes no foreign key that was there before;
 *   (3) an apiserver of the release before, which knows no account, still makes and changes users on what it leaves: its
 *       new user has an account, and the quota it sets reaches it;
 *   (4) a TRUNCATE of the user table, which fires no row trigger, leaves no PERSONAL account behind.
 *
 *     bash scripts/run-pg-spec.sh src/apiserver/src/users/account-migration.pg.spec.ts
 */
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { cpSync, mkdtempSync, readdirSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';

import { Client } from 'pg';

import { WRITE_TRAP } from '../auth/tenant-isolation-fixtures';
import { assertCoordinatorPgUrlIsIsolated, verifyCoordinatorPgIdentity } from '../projects/coordinator-pg-test-safety';
import { assertOnePersonalAccountPerUser } from '../test-support/personal-accounts';

const URL_ = process.env.COORDINATOR_PG_URL;
const API = join(__dirname, '..', '..');
const MIGRATION = '2342_account';

/** `prisma migrate deploy` over this tree's migrations up to `MIGRATION`, with it or without. */
function migrateDeploy(url: string, withIt: boolean): void {
  // Inside the apiserver directory, so the config's imports resolve as they do for the real one.
  const dir = mkdtempSync(join(API, '.account-'));
  try {
    cpSync(join(API, 'prisma'), join(dir, 'prisma'), { recursive: true });
    cpSync(join(API, 'prisma.config.ts'), join(dir, 'prisma.config.ts'));
    for (const name of readdirSync(join(dir, 'prisma', 'migrations'))) {
      if (/^\d{4}_/.test(name) && (name > MIGRATION || (name === MIGRATION && !withIt))) {
        rmSync(join(dir, 'prisma', 'migrations', name), { recursive: true });
      }
    }
    execFileSync(process.execPath, [require.resolve('prisma/build/index.js'), 'migrate', 'deploy'], {
      cwd: dir, env: { ...process.env, DATABASE_URL: url }, encoding: 'utf8', stdio: 'pipe',
    });
  } catch (error) {
    const e = error as { stdout?: string; stderr?: string };
    assert.fail(`prisma migrate deploy failed:\n${e.stdout ?? ''}${e.stderr ?? ''}`);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

test('2342 gives every user that exists a PERSONAL account', { skip: !URL_, concurrency: 1, timeout: 900_000 }, async (t) => {
  assertCoordinatorPgUrlIsIsolated(URL_!);
  const admin = new Client({ connectionString: URL_, connectionTimeoutMillis: 5_000 });
  await admin.connect();
  await verifyCoordinatorPgIdentity(admin);
  const name = `pcc_account_${randomUUID().slice(0, 8)}`;
  await admin.query(`CREATE DATABASE "${name}"`);
  const own = new URL(URL_!);
  own.pathname = `/${name}`;
  const sql = new Client({ connectionString: own.toString(), connectionTimeoutMillis: 5_000 });
  t.after(async () => {
    await sql.end().catch(() => undefined);
    await admin.query(`DROP DATABASE IF EXISTS "${name}" WITH (FORCE)`).catch(() => undefined);
    await admin.end().catch(() => undefined);
  });
  migrateDeploy(own.toString(), false);
  await sql.connect();
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const rows = async (query: string, values: unknown[] = []): Promise<any[]> => (await sql.query(query, values)).rows;
  assert.deepEqual(await rows(`SELECT to_regclass('account') AS account`), [{ account: null }], 'the database is the one before 2342');

  // Users of every shape a deployment has, one of them owning work.
  const users = { plain: randomUUID(), custom: randomUUID(), unlimited: randomUUID(), closed: randomUUID() };
  const add = (id: string, label: string, bytes: number | null = null, unlimited = false) => sql.query(
    `INSERT INTO "user" (id, email, name, created_at, drive_quota_bytes, drive_quota_unlimited)
     VALUES ($1, $2, $3, '2026-01-02 03:04:05.678', $4, $5)`, [id, `${label}@account.invalid`, label, bytes, unlimited]);
  await add(users.plain, 'plain');
  await add(users.custom, 'custom', 2_000);
  await add(users.unlimited, 'unlimited', null, true);
  await add(users.closed, 'closed');
  await sql.query(`UPDATE "user" SET disabled_at = now(), closed_at = now() WHERE id = $1`, [users.closed]);
  await sql.query(`INSERT INTO project (id, owner_id, title, updated_at) VALUES (gen_random_uuid(), $1, 'owned', now())`, [users.plain]);
  await sql.query(`INSERT INTO task_list (id, owner_id, title, updated_at) VALUES (gen_random_uuid(), $1, 'owned', now())`, [users.plain]);

  const foreignKeys = () => rows(
    `SELECT conrelid::regclass::text AS "table", conname, pg_get_constraintdef(oid) AS def FROM pg_constraint
      WHERE contype = 'f' AND conrelid::regclass::text NOT IN ('account', 'account_member') ORDER BY 1, 2`);
  const before = await foreignKeys();
  assert.ok(before.some((key) => key.table === 'project' && key.conname === 'project_owner_id_fkey'), 'the owner keys are among them');
  // From here on, every row written to a table that is there now is recorded.
  await sql.query(WRITE_TRAP);
  await sql.query(`UPDATE project SET title = title`);
  assert.equal((await rows(`SELECT 1 FROM tenant_census_write WHERE tbl = 'project' AND op = 'UPDATE'`)).length, 1, 'the trap records a write');
  await sql.query(`TRUNCATE tenant_census_write`);

  migrateDeploy(own.toString(), true);

  await t.test('(1) one PERSONAL account per user, with the user\'s id, name, creation time and Drive quota', async () => {
    await assertOnePersonalAccountPerUser(sql, 'the migration');
    const account = (id: string, label: string, bytes: string | null, unlimited: boolean) => ({
      id, kind: 'PERSONAL', name: label, slug: id, plan: 'FREE', seats: null, drive_quota_bytes: bytes, drive_quota_unlimited: unlimited,
      created: '2026-01-02 03:04:05.678',
    });
    assert.deepEqual(
      await rows(`SELECT id, kind, name, slug, plan, seats, drive_quota_bytes, drive_quota_unlimited,
                         to_char(created_at AT TIME ZONE 'UTC', 'YYYY-MM-DD HH24:MI:SS.MS') AS created
                    FROM account ORDER BY name`),
      [
        account(users.closed, 'closed', null, false),
        account(users.custom, 'custom', '2000', false),
        account(users.plain, 'plain', null, false),
        account(users.unlimited, 'unlimited', null, true),
      ],
    );
    assert.deepEqual(await rows(`SELECT count(*)::int AS n FROM account_member`), [{ n: 4 }]);
  });

  await t.test('(2) no row of an older table is written, and no older foreign key changes', async () => {
    assert.deepEqual(await rows(`SELECT tbl, op FROM tenant_census_write`), []);
    assert.deepEqual(await foreignKeys(), before);
  });

  await t.test('(3) an apiserver of the release before makes a user and sets a quota on the user row', async () => {
    const late = randomUUID();
    await add(late, 'late');
    await assertOnePersonalAccountPerUser(sql, 'a user the release before made');
    const quota = async () => (await rows(`SELECT drive_quota_bytes AS bytes, drive_quota_unlimited AS unlimited FROM account WHERE id = $1`, [late]))[0];
    await sql.query(`UPDATE "user" SET drive_quota_bytes = 5000, drive_quota_unlimited = false WHERE id = $1`, [late]);
    assert.deepEqual(await quota(), { bytes: '5000', unlimited: false });
    // This release sets it on the account; the release before then writes the user row without changing the quota there.
    await sql.query(`UPDATE account SET drive_quota_bytes = NULL, drive_quota_unlimited = true WHERE id = $1`, [late]);
    await sql.query(`UPDATE "user" SET name = 'Later' WHERE id = $1`, [late]);
    assert.deepEqual(await quota(), { bytes: null, unlimited: true });
    await assertOnePersonalAccountPerUser(sql, 'a rename');
  });

  await t.test('(4) clearing the user table, as specs do, clears the PERSONAL accounts and leaves a team', async () => {
    const team = randomUUID();
    await sql.query(`INSERT INTO account (id, kind, name, slug, plan) VALUES ($1, 'TEAM', 'Team', 'team', 'TEAM')`, [team]);
    await sql.query('TRUNCATE "user" CASCADE');
    assert.deepEqual(await rows('SELECT id FROM account'), [{ id: team }]);
    await add(users.plain, 'plain');
    await assertOnePersonalAccountPerUser(sql, 'the same user made again');
  });
});
