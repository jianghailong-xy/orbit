/**
 * Migrations 2360 and 2361 (docs/team-design.md §5, §7.1) over a database that already holds work, against PostgreSQL, on a
 * database of its own holding every migration before them:
 *
 *   (1) `prisma migrate deploy` makes each session, task, project and schedule of a personal account its person's, who asked
 *       for it and answers for it, and PRIVATE; it changes nothing else of them or of their turns, and names nobody in a
 *       team's;
 *   (2) an apiserver of the release before, which names nobody, still makes work: a personal account's is its person's,
 *       and a team's is nobody's rather than everybody's. A requester answers for what they asked for.
 *
 *     bash scripts/run-pg-spec.sh src/apiserver/src/users/work-people-migration.pg.spec.ts
 */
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
const KINDS = ['session', 'task', 'project', 'schedule'] as const;

/** `prisma migrate deploy` over this tree's migrations up to these two, with them or without. */
function migrateDeploy(url: string, withThem: boolean): void {
  // Inside the apiserver directory, so the config's imports resolve as they do for the real one.
  const dir = mkdtempSync(join(API, '.work-people-'));
  try {
    cpSync(join(API, 'prisma'), join(dir, 'prisma'), { recursive: true });
    cpSync(join(API, 'prisma.config.ts'), join(dir, 'prisma.config.ts'));
    for (const name of readdirSync(join(dir, 'prisma', 'migrations'))) {
      if (/^\d{4}_/.test(name) && name >= (withThem ? '2362_' : '2360_')) rmSync(join(dir, 'prisma', 'migrations', name), { recursive: true });
    }
    execFileSync(process.execPath, [require.resolve('prisma/build/index.js'), 'migrate', 'deploy'], {
      cwd: dir, env: { ...process.env, DATABASE_URL: url }, encoding: 'utf8', stdio: 'pipe',
    });
  } catch (error) {
    const e = error as { stdout?: string; stderr?: string };
    assert.fail(`prisma migrate deploy failed:\n${e.stdout ?? ''}${e.stderr ?? String(error)}`);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

test('2360 and 2361 give the work already there its person, and change nothing else', { skip: !URL_, concurrency: 1, timeout: 900_000 }, async (t) => {
  assertCoordinatorPgUrlIsIsolated(URL_!);
  const admin = new Client({ connectionString: URL_, connectionTimeoutMillis: 5_000 });
  await admin.connect();
  await verifyCoordinatorPgIdentity(admin);
  const name = `pcc_people_${randomUUID().slice(0, 8)}`;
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
  const added = () => rows(`SELECT 1 FROM pg_attribute WHERE attname IN ('requested_by_id', 'responsible_id', 'sent_by_id') AND attrelid::regclass::text = ANY($1)`,
    [[...KINDS, 'conversation_turn']]);
  assert.deepEqual(await added(), [], 'the database is the one before 2360');

  /** One of each kind in the account, and a turn, as the release before writes them: naming the person who made it at most. */
  const work = async (ownerId: string, creatorId: string): Promise<void> => {
    const [runnerId, workspaceId, sessionId] = [randomUUID(), randomUUID(), randomUUID()];
    await sql.query(`INSERT INTO runner (id, owner_id, name, token_hash) VALUES ($1, $2, 'r', $3)`, [runnerId, ownerId, runnerId]);
    await sql.query(`INSERT INTO workspace (id, owner_id, name, runner_id) VALUES ($1, $2, 'w', $3)`, [workspaceId, ownerId, runnerId]);
    await sql.query(`INSERT INTO session (id, owner_id, creator_id, title, prompt, updated_at, workspace_id) VALUES ($1, $2, $3, 's', 's', now(), $4)`,
      [sessionId, ownerId, creatorId, workspaceId]);
    await sql.query(`INSERT INTO conversation_turn (id, session_id, seq, client_turn_id) VALUES (gen_random_uuid(), $1, 1, 'first')`, [sessionId]);
    await sql.query(
      `INSERT INTO task (id, owner_id, title, creator_type, creator_id, updated_at, completion_criterion, acceptance_command, acceptance_expected_exit_code)
       VALUES (gen_random_uuid(), $1, 't', 'USER', $2, now(), 'EXECUTABLE', 'true', 0)`, [ownerId, creatorId]);
    await sql.query(`INSERT INTO project (id, owner_id, title, updated_at) VALUES (gen_random_uuid(), $1, 'p', now())`, [ownerId]);
    await sql.query(
      `INSERT INTO schedule (id, owner_id, workspace_id, intent, title, prompt, rule, timezone, start_at, access_level, envelope_workspace_id,
         envelope_access_level, envelope_runs_per_week)
       VALUES (gen_random_uuid(), $1, $2, 'i', 't', 'p', '{}', 'UTC', now(), 'CHECK_ONLY', $2, 'CHECK_ONLY', 1)`, [ownerId, workspaceId]);
  };
  /** Whose the account's work is, one line for each kind and each different answer. */
  const whose = (ownerId: string) => rows(KINDS
    .map((kind) => `SELECT DISTINCT '${kind}' AS kind, requested_by_id AS requested, responsible_id AS responsible, visibility::text FROM "${kind}" WHERE owner_id = $1`)
    .join(' UNION ALL ') + ' ORDER BY 1', [ownerId]);
  const allOf = (person: string | null) => [...KINDS].sort().map((kind) => ({ kind, requested: person, responsible: person, visibility: 'PRIVATE' }));
  /** Every row of the five tables without what 2360 adds. */
  const rest = () => rows([...KINDS, 'conversation_turn']
    .map((table) => `SELECT '${table}' AS "table", to_jsonb(x) - '{requested_by_id,responsible_id,visibility,sent_by_id}'::text[] AS row FROM "${table}" x`)
    .join(' UNION ALL ') + ' ORDER BY 1, 2');

  const [a, b, team] = [randomUUID(), randomUUID(), randomUUID()];
  for (const id of [a, b]) await sql.query(`INSERT INTO "user" (id, email, name) VALUES ($1, $2, 'n')`, [id, `${id}@people.invalid`]);
  await sql.query(`INSERT INTO account (id, kind, name, slug, plan) VALUES ($1, 'TEAM', 'Team', 'team', 'TEAM')`, [team]);
  for (const [ownerId, creatorId] of [[a, a], [b, b], [team, a]]) await work(ownerId, creatorId);
  const before = await rest();
  assert.equal(before.length, 15, 'three accounts, five rows each');

  migrateDeploy(own.toString(), true);

  await t.test("(1) a personal account's work is its person's and PRIVATE, a team's is nobody's, and the rest of every row is as it was", async () => {
    assert.deepEqual({ a: await whose(a), b: await whose(b), team: await whose(team) }, { a: allOf(a), b: allOf(b), team: allOf(null) });
    assert.deepEqual(await rest(), before);
    assert.deepEqual(await rows('SELECT DISTINCT sent_by_id FROM conversation_turn'), [{ sent_by_id: null }], 'a turn from before names no sender');
    assert.deepEqual(
      await rows(`SELECT count(*)::int AS keys, bool_and(convalidated) AS validated FROM pg_constraint WHERE conname ~ '_(requested_by|responsible|sent_by)_id_fkey$'`),
      [{ keys: 9, validated: true }]);
  });

  await t.test("(2) the release before still makes work: its person's in their own account, and nobody's in a team", async () => {
    await work(b, b);
    await work(team, a);
    assert.deepEqual({ b: await whose(b), team: await whose(team) }, { b: allOf(b), team: allOf(null) });
    // In a team this release names who asked. In a personal account there is one person, whoever the statement names.
    const project = async (ownerId: string) => (await rows(
      `INSERT INTO project (id, owner_id, title, updated_at, requested_by_id) VALUES (gen_random_uuid(), $1, 'p', now(), $2)
       RETURNING requested_by_id AS requested, responsible_id AS responsible, visibility::text`, [ownerId, a]))[0];
    assert.deepEqual([await project(team), await project(b)], [a, b].map((person) => ({ requested: person, responsible: person, visibility: 'PRIVATE' })));
  });
});
