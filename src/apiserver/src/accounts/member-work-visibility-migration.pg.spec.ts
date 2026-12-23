/** Migration 2376 over a database at 2375, including existing work and membership rows. */
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { cpSync, mkdtempSync, readdirSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import { Client } from 'pg';
import { assertCoordinatorPgUrlIsIsolated, verifyCoordinatorPgIdentity } from '../projects/coordinator-pg-test-safety';

const URL_ = process.env.COORDINATOR_PG_URL;
const API = join(__dirname, '..', '..');
const MIGRATION = '2376_member_work_visibility';

test('2376 deploys on 2375 with constant defaults and preserves every existing work row', { skip: !URL_, timeout: 600_000 }, async (t) => {
  assertCoordinatorPgUrlIsIsolated(URL_);
  const admin = new Client({ connectionString: URL_ });
  await admin.connect();
  await verifyCoordinatorPgIdentity(admin);
  const name = `pcc_visibility_${randomUUID().slice(0, 8)}`;
  await admin.query(`CREATE DATABASE "${name}"`);
  const own = new URL(URL_);
  own.pathname = `/${name}`;
  const sql = new Client({ connectionString: own.toString() });
  const dir = mkdtempSync(join(API, '.visibility-'));
  t.after(async () => {
    await sql.end().catch(() => undefined);
    await admin.query(`DROP DATABASE IF EXISTS "${name}" WITH (FORCE)`).catch(() => undefined);
    await admin.end();
    rmSync(dir, { recursive: true, force: true });
  });
  cpSync(join(API, 'prisma'), join(dir, 'prisma'), { recursive: true });
  cpSync(join(API, 'prisma.config.ts'), join(dir, 'prisma.config.ts'));
  const target = join(dir, 'prisma', 'migrations', MIGRATION);
  for (const migration of readdirSync(join(dir, 'prisma', 'migrations'))) {
    if (/^\d{4}_/.test(migration) && migration >= MIGRATION) {
      rmSync(join(dir, 'prisma', 'migrations', migration), { recursive: true });
    }
  }
  const deploy = () => execFileSync(process.execPath, [require.resolve('prisma/build/index.js'), 'migrate', 'deploy'], {
    cwd: dir, env: { ...process.env, DATABASE_URL: own.toString() }, encoding: 'utf8', stdio: 'pipe',
  });
  deploy();
  await sql.connect();
  const rows = async (query: string, values: unknown[] = []) => (await sql.query(query, values)).rows;
  assert.equal((await rows('SELECT max(migration_name) AS name FROM _prisma_migrations'))[0].name, '2375_wiki_plan_job_maintenance_trigger');
  const person = randomUUID();
  const runner = randomUUID();
  const workspace = randomUUID();
  await sql.query(`INSERT INTO "user" (id, email, name) VALUES ($1, 'visibility@account.invalid', 'Member')`, [person]);
  await sql.query(`INSERT INTO runner (id, owner_id, name, token_hash) VALUES ($1, $2, 'r', 'token')`, [runner, person]);
  await sql.query(`INSERT INTO workspace (id, owner_id, name, runner_id) VALUES ($1, $2, 'w', $3)`, [workspace, person, runner]);
  await sql.query(`INSERT INTO project (id, owner_id, title, updated_at) VALUES (gen_random_uuid(), $1, 'p', now())`, [person]);
  await sql.query(`INSERT INTO task (id, owner_id, title, creator_type, creator_id, updated_at, completion_criterion, acceptance_command, acceptance_expected_exit_code)
    VALUES (gen_random_uuid(), $1, 't', 'USER', $1, now(), 'EXECUTABLE', 'true', 0)`, [person]);
  await sql.query(`INSERT INTO session (id, owner_id, creator_id, title, prompt, updated_at, workspace_id)
    VALUES (gen_random_uuid(), $1, $1, 's', 's', now(), $2)`, [person, workspace]);
  await sql.query(`INSERT INTO schedule (id, owner_id, workspace_id, intent, title, prompt, rule, timezone, start_at, access_level,
    envelope_workspace_id, envelope_access_level, envelope_runs_per_week)
    VALUES (gen_random_uuid(), $1, $2, 'i', 's', 'p', '{}', 'UTC', now(), 'CHECK_ONLY', $2, 'CHECK_ONLY', 1)`, [person, workspace]);

  const tables = ['account', 'account_member', 'session', 'project', 'task', 'schedule'];
  const snapshot = (table: string) => rows(`SELECT xmin::text AS version,
    to_jsonb(w) - 'preferences' - 'new_work_visibility' - 'handed_over_to_owners' AS data FROM ${table} w`);
  const before = await Promise.all(tables.map(snapshot));
  assert.ok(before.every((table) => table.length === 1));
  cpSync(join(API, 'prisma', 'migrations', MIGRATION), target, { recursive: true });
  deploy();
  assert.equal((await rows('SELECT max(migration_name) AS name FROM _prisma_migrations'))[0].name, MIGRATION);
  assert.deepEqual(await Promise.all(tables.map(snapshot)), before, 'no existing row or row version changed');
  assert.deepEqual(await rows('SELECT preferences FROM account'), [{ preferences: {} }]);
  assert.deepEqual(await rows('SELECT new_work_visibility FROM account_member'), [{ new_work_visibility: 'PRIVATE' }]);
  for (const table of tables.slice(2)) {
    assert.deepEqual(await rows(`SELECT handed_over_to_owners FROM ${table}`), [{ handed_over_to_owners: false }]);
  }
  assert.deepEqual(await rows('SELECT id FROM work_move_request'), []);
});
