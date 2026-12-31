/** Migration 2391 over a database that already holds a team: every member starts unanswered, and no row changes. */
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
const MIGRATION = '2391_member_push_as_me_answer';

test('2391 leaves every member unanswered and every membership row as it was', { skip: !URL_, timeout: 600_000 }, async (t) => {
  assertCoordinatorPgUrlIsIsolated(URL_);
  const admin = new Client({ connectionString: URL_ });
  await admin.connect();
  await verifyCoordinatorPgIdentity(admin);
  const name = `pcc_push_as_me_${randomUUID().slice(0, 8)}`;
  await admin.query(`CREATE DATABASE "${name}"`);
  const own = new URL(URL_);
  own.pathname = `/${name}`;
  const sql = new Client({ connectionString: own.toString() });
  const dir = mkdtempSync(join(API, '.push-as-me-'));
  t.after(async () => {
    await sql.end().catch(() => undefined);
    await admin.query(`DROP DATABASE IF EXISTS "${name}" WITH (FORCE)`).catch(() => undefined);
    await admin.end();
    rmSync(dir, { recursive: true, force: true });
  });
  const migrations = join(dir, 'prisma', 'migrations');
  cpSync(join(API, 'prisma'), join(dir, 'prisma'), { recursive: true });
  cpSync(join(API, 'prisma.config.ts'), join(dir, 'prisma.config.ts'));
  for (const migration of readdirSync(migrations)) {
    if (/^\d{4}_/.test(migration) && migration >= MIGRATION) rmSync(join(migrations, migration), { recursive: true });
  }
  const deploy = () => execFileSync(process.execPath, [require.resolve('prisma/build/index.js'), 'migrate', 'deploy'], {
    cwd: dir, env: { ...process.env, DATABASE_URL: own.toString() }, encoding: 'utf8', stdio: 'pipe',
  });
  deploy();
  await sql.connect();
  const rows = async (query: string, values: unknown[] = []) => (await sql.query(query, values)).rows;
  const [person, team] = [randomUUID(), randomUUID()];
  await sql.query(`INSERT INTO "user" (id, email, name) VALUES ($1, 'push@account.invalid', 'Member')`, [person]);
  await sql.query(`INSERT INTO account (id, kind, plan, name, slug) VALUES ($1, 'TEAM', 'TEAM', 'Team', 'team')`, [team]);
  await sql.query(`INSERT INTO account_member (account_id, user_id, role) VALUES ($1, $2, 'OWNER')`, [team, person]);
  const members = () => rows(`SELECT xmin::text AS version, to_jsonb(m) - 'push_as_me_answer' - 'push_as_me_answered_at' AS data
    FROM account_member m ORDER BY account_id`);
  const before = await members();
  assert.equal(before.length, 2, 'their own account and the team');

  cpSync(join(API, 'prisma', 'migrations', MIGRATION), join(migrations, MIGRATION), { recursive: true });
  deploy();
  assert.deepEqual(await members(), before, 'no row or row version changed');
  assert.deepEqual(await rows('SELECT DISTINCT push_as_me_answer AS answer, push_as_me_answered_at AS at FROM account_member'), [{ answer: null, at: null }]);
  await assert.rejects(sql.query(`UPDATE account_member SET push_as_me_answer = 'ALLOWED'`), /account_member_push_as_me_answer_chk/, 'an answer has its time');
  await sql.query(`UPDATE account_member SET push_as_me_answer = 'ALLOWED', push_as_me_answered_at = now() WHERE account_id = $1`, [team]);
});
