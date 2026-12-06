import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { cpSync, mkdirSync, mkdtempSync, readdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { test } from 'node:test';

import { Client } from 'pg';

import { assertCoordinatorPgUrlIsIsolated, verifyCoordinatorPgIdentity } from './coordinator-pg-test-safety';

/**
 * Migration 2225 on PostgreSQL: the Automatic switch's column is dropped one release after the code
 * (docs/all-projects-automatic-design.md §3.3, where it is called 2211).
 *
 * A database beside the case's own is migrated by `prisma migrate deploy` as far as the migration
 * before 2225 and populated the way production can be once 2210 has run and an older replica has
 * written during the rollout: a project an older replica switched off, running and not started; one
 * it paused with the legacy reason; one paused by its owner, one by the orphan sweep; Automatic ones
 * running, unstarted, coordinated from a workspace; one with no completion contract row. Then
 * `prisma migrate deploy` runs the rest of the way, and the case reads:
 *
 *   * the column is gone, and no function body, constraint, index, view or trigger names it;
 *   * the gate passed: Prisma recorded the migration as finished;
 *   * the completion-contract trigger exists without the column, with the rest of its list, and still
 *     refreshes a contract when a listed field moves;
 *   * `project_paused_shape` refuses the legacy reason and admits OWNER and COORDINATOR_ENDED;
 *   * the mop-up: a switched-off row has `config_revision` one higher, a legacy pause reads OWNER with
 *     the same `paused_at`, and `started_at` and `paused_at` are unchanged on every row;
 *   * every contract row carries AUTOMATIC_SWITCH_REMOVED, its permission digest is the new material's
 *     digest, the risk, budget and recipient digests are unchanged, and no contract row was made for
 *     the project that had none;
 *   * the two event-source functions 0118 left still answer, without the column;
 *   * a second `prisma migrate deploy` applies nothing and writes no row (every `xmin` is unchanged).
 *
 * Destructive: it creates and drops a database next to the one it is handed, so it needs a server of
 * its own (scripts/run-pg-spec.sh gives each spec one).
 */

const PG_URL = process.env.COORDINATOR_PG_URL;
const skip = !PG_URL;

const API = path.resolve(__dirname, '../..');
const MIGRATIONS = path.join(API, 'prisma', 'migrations');
const UNIT = '2225_drop_project_coordinator_enabled';
const PRISMA = require.resolve('prisma/build/index.js');

/** The completion-contract trigger's columns after 2225, as PostgreSQL states them back. */
const TRIGGER_COLUMNS = 'goal, instructions, max_concurrent_tasks, session_budget_per_day, config_revision, '
  + 'convergence_thresholds, attempt_budget, unbounded_authorized_by';

interface Fixture {
  label: string;
  /** The switch as an older replica left it during 2210's rollout. */
  on: boolean;
  started: boolean;
  pause: 'OWNER' | 'LEGACY_AUTOMATIC_OFF' | 'COORDINATOR_ENDED' | null;
  /** Coordinated from a workspace, so the event-source functions name it. */
  workspace?: boolean;
  /** Its completion contract row removed before the migration. */
  noContract?: boolean;
}

const FIXTURES: Fixture[] = [
  { label: 'switched off by an older replica, running', on: false, started: true, pause: null },
  { label: 'switched off by an older replica, not started', on: false, started: false, pause: null },
  { label: 'paused by an older replica\'s switch', on: false, started: true, pause: 'LEGACY_AUTOMATIC_OFF' },
  { label: 'legacy pause on an Automatic row', on: true, started: true, pause: 'LEGACY_AUTOMATIC_OFF' },
  { label: 'paused by its owner', on: true, started: true, pause: 'OWNER' },
  { label: 'paused by the orphan sweep', on: true, started: true, pause: 'COORDINATOR_ENDED' },
  { label: 'Automatic, running, coordinated from a workspace', on: true, started: true, pause: null, workspace: true },
  { label: 'Automatic, not started', on: true, started: false, pause: null },
  { label: 'Automatic, no contract row', on: true, started: true, pause: null, noContract: true },
];

interface ProjectRow {
  id: string;
  config_revision: string;
  max_concurrent_tasks: number;
  started_at: Date | null;
  paused_at: Date | null;
  paused_reason: string | null;
  xmin: string;
}

interface ContractRow {
  project_id: string;
  contract_revision: string;
  contract_digest: string;
  evaluation_plan_digest: string;
  risk_policy_digest: string;
  permission_digest: string;
  budget_digest: string;
  recipient_digest: string;
  last_change_reason: string;
  xmin: string;
}

test('2225 over a populated database: the column, its trigger entry and the legacy pause go, every contract is refreshed, and it runs twice',
  { skip, timeout: 600_000 }, async (t) => {
    assertCoordinatorPgUrlIsIsolated(PG_URL);
    const caseClient = new Client({ connectionString: PG_URL, connectionTimeoutMillis: 10_000 });
    await caseClient.connect();
    let replay: Client | null = null;
    let admin: Client | null = null;
    let tree: string | null = null;
    const url = new URL(PG_URL!);
    const name = `${decodeURIComponent(url.pathname.replace(/^\//, ''))}_2225`;
    const dropReplay = async (): Promise<void> => {
      if (!admin) return;
      await admin.query(
        `SELECT pg_terminate_backend("pid") FROM "pg_stat_activity" WHERE "datname" = $1 AND "pid" <> pg_backend_pid()`,
        [name]);
      await admin.query(`DROP DATABASE IF EXISTS "${name}"`);
    };
    t.after(async () => {
      await replay?.end().catch(() => undefined);
      await dropReplay().catch(() => undefined);
      await admin?.end().catch(() => undefined);
      await caseClient.end().catch(() => undefined);
      if (tree) rmSync(tree, { recursive: true, force: true });
    });
    await verifyCoordinatorPgIdentity(caseClient);

    assert.ok(name.length <= 63, `${name} is longer than a PostgreSQL identifier`);
    assert.match(name, /^pcc[0-9a-z]*[_-]/, 'the replay database keeps the case database\'s pcc* prefix');
    const maintenance = new URL(PG_URL!);
    maintenance.pathname = '/postgres';
    admin = new Client({ connectionString: maintenance.href, connectionTimeoutMillis: 10_000 });
    await admin.connect();
    await dropReplay();
    await admin.query(`CREATE DATABASE "${name}" TEMPLATE template0`);
    const replayUrl = new URL(PG_URL!);
    replayUrl.pathname = `/${name}`;

    tree = mkdtempSync(path.join(tmpdir(), 'coordinator-enabled-drop-2225-'));
    cpSync(path.join(API, 'prisma', 'schema.prisma'), path.join(tree, 'schema.prisma'));
    mkdirSync(path.join(tree, 'migrations'));
    cpSync(path.join(MIGRATIONS, 'migration_lock.toml'), path.join(tree, 'migrations', 'migration_lock.toml'));
    const history = readdirSync(MIGRATIONS, { withFileTypes: true })
      .filter((entry) => entry.isDirectory())
      .map((entry) => entry.name)
      .sort();
    assert.ok(history.includes(UNIT), `${UNIT} is not in prisma/migrations`);
    /** `prisma migrate deploy` over the listed migrations, which are copied into the tree first. Its stdout. */
    const deploy = (dirs: string[]): string => {
      for (const dir of dirs) {
        cpSync(path.join(MIGRATIONS, dir), path.join(tree!, 'migrations', dir), { recursive: true });
      }
      try {
        return execFileSync(process.execPath, [PRISMA, 'migrate', 'deploy', '--config', path.join(API, 'prisma.frontier.config.ts')], {
          cwd: API,
          timeout: 240_000,
          stdio: ['ignore', 'pipe', 'pipe'],
          env: {
            ...process.env,
            CHECKPOINT_DISABLE: '1',
            PRISMA_HIDE_UPDATE_MESSAGE: 'true',
            DATABASE_URL: replayUrl.href,
            ORBIT_FRONTIER_PRISMA_SCHEMA: path.join(tree!, 'schema.prisma'),
            ORBIT_FRONTIER_PRISMA_MIGRATIONS: path.join(tree!, 'migrations'),
          },
        }).toString();
      } catch (error) {
        const failure = error as { stdout?: Buffer; stderr?: Buffer };
        assert.fail(`prisma migrate deploy failed:\n${failure.stdout?.toString() ?? ''}\n${failure.stderr?.toString() ?? ''}`);
      }
    };
    deploy(history.filter((dir) => dir < UNIT));

    replay = new Client({ connectionString: replayUrl.href, connectionTimeoutMillis: 10_000 });
    await replay.connect();
    const sql = replay;

    /** Every catalog object whose definition names the column: 0292's five queries. */
    const readers = async (): Promise<string[]> => (await sql.query<{ obj: string }>(
      `SELECT 'prosrc: '||p.oid::regprocedure::text AS obj
         FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
        WHERE n.nspname = 'public' AND p.prosrc LIKE '%coordinator_enabled%'
       UNION ALL
       SELECT 'constraintdef: '||conrelid::regclass::text||'.'||conname
         FROM pg_constraint WHERE pg_get_constraintdef(oid) LIKE '%coordinator_enabled%'
       UNION ALL
       SELECT 'indexdef: '||indexname FROM pg_indexes WHERE schemaname = 'public' AND indexdef LIKE '%coordinator_enabled%'
       UNION ALL
       SELECT 'viewdef: '||schemaname||'.'||viewname FROM pg_views WHERE definition LIKE '%coordinator_enabled%'
       UNION ALL
       SELECT 'triggerdef: '||c.relname||'.'||t.tgname
         FROM pg_trigger t JOIN pg_class c ON c.oid = t.tgrelid
        WHERE NOT t.tgisinternal AND pg_get_triggerdef(t.oid) LIKE '%coordinator_enabled%'
       ORDER BY 1`)).rows.map((row) => row.obj);
    const columnExists = async (): Promise<boolean> => (await sql.query(
      `SELECT 1 FROM information_schema.columns
        WHERE table_schema = 'public' AND table_name = 'project' AND column_name = 'coordinator_enabled'`)).rowCount === 1;
    const triggerDef = async (): Promise<string | null> => (await sql.query<{ def: string }>(
      `SELECT pg_get_triggerdef(t.oid) AS def FROM pg_trigger t JOIN pg_class c ON c.oid = t.tgrelid
        WHERE c.relname = 'project' AND t.tgname = 'zz_project_completion_contract_project'`)).rows[0]?.def ?? null;

    // ── before: what 2225 is about ─────────────────────────────────────────────────────────────────
    assert.equal(await columnExists(), true, 'CONTROL: the column is not there before 2225');
    assert.deepEqual(await readers(), [
      'prosrc: project_completion_contract_snapshot(uuid)',
      'prosrc: project_event_runner_projects(uuid)',
      'prosrc: project_event_workspace_projects(uuid)',
      'triggerdef: project.zz_project_completion_contract_project',
    ], 'CONTROL: the objects that name the column before 2225 are not the ones it rewrites');

    // ── populate, at the migration before 2225 ─────────────────────────────────────────────────────
    const ownerId = randomUUID();
    await sql.query(
      `INSERT INTO "user" ("id", "email", "name", "password_hash") VALUES ($1, $2, 'owner', 'x')`,
      [ownerId, `${ownerId}@coordinator-enabled-drop.invalid`],
    );
    const workspaceId = randomUUID();
    await sql.query(`INSERT INTO "workspace" ("id", "owner_id", "name") VALUES ($1, $2, 'coordinator-enabled-drop')`,
      [workspaceId, ownerId]);

    /** Distinct instants, so "unchanged" cannot pass by two rows sharing one. */
    let clock = Date.parse('2026-11-01T00:00:00.000Z');
    const instant = (): Date => new Date(clock += 61_000);

    interface Seeded extends Fixture { id: string }
    const seeded: Seeded[] = [];
    for (const fixture of FIXTURES) {
      const id = randomUUID();
      const startedAt = fixture.started ? instant() : null;
      const pausedAt = fixture.pause ? instant() : null;
      await sql.query(
        `INSERT INTO "project" ("id", "owner_id", "title", "goal", "updated_at", "coordinator_enabled",
                                "coordinator_workspace_id", "started_at", "paused_at", "paused_reason")
         VALUES ($1, $2, $3, $4, now(), $5, $6, $7, $8, $9)`,
        [id, ownerId, fixture.label, `the goal of ${fixture.label}`, fixture.on,
          fixture.workspace ? workspaceId : null, startedAt, pausedAt, fixture.pause],
      );
      if (fixture.noContract) {
        await sql.query(`DELETE FROM "project_completion_contract" WHERE "project_id" = $1`, [id]);
      }
      seeded.push({ ...fixture, id });
    }
    const ids = seeded.map((one) => one.id);
    const coordinated = seeded.find((one) => one.workspace)!;

    const readProjects = async (): Promise<Map<string, ProjectRow>> => new Map((await sql.query<ProjectRow>(
      `SELECT "id", "config_revision"::text AS "config_revision", "max_concurrent_tasks", "started_at", "paused_at",
              "paused_reason", "xmin"::text AS "xmin"
         FROM "project" WHERE "id" = ANY($1::uuid[])`, [ids])).rows.map((row) => [row.id, row]));
    const readContracts = async (): Promise<Map<string, ContractRow>> => new Map((await sql.query<ContractRow>(
      `SELECT "project_id", "contract_revision"::text AS "contract_revision", "contract_digest", "evaluation_plan_digest",
              "risk_policy_digest", "permission_digest", "budget_digest", "recipient_digest", "last_change_reason",
              "xmin"::text AS "xmin"
         FROM "project_completion_contract" WHERE "project_id" = ANY($1::uuid[])`, [ids])).rows
      .map((row) => [row.project_id, row]));

    const projectsBefore = await readProjects();
    const contractsBefore = await readContracts();
    assert.equal(contractsBefore.size, FIXTURES.length - 1, 'CONTROL: the fixtures do not have their contract rows');
    assert.deepEqual(
      (await sql.query<{ project_id: string }>(`SELECT "project_id" FROM "project_member"
        WHERE "project_id" = $1 AND "role" = 'COORDINATOR'`, [coordinated.id])).rows.length, 1,
      'CONTROL: the workspace-coordinated project has no coordinator member');
    const eventSources = async () => ({
      workspace: (await sql.query<{ project_id: string }>(
        `SELECT "project_id" FROM project_event_workspace_projects($1::uuid)`, [workspaceId])).rows.map((r) => r.project_id),
    });
    assert.deepEqual(await eventSources(), { workspace: [coordinated.id] }, 'CONTROL: the event source does not name it');

    // ── deploy 2225 through the real Prisma ────────────────────────────────────────────────────────
    const applied = deploy(history.filter((dir) => dir >= UNIT));
    assert.match(applied, new RegExp(UNIT), `prisma migrate deploy did not apply ${UNIT}`);
    const { rows: [recorded] } = await sql.query<{ finished: boolean; rolled_back: boolean }>(
      `SELECT "finished_at" IS NOT NULL AS "finished", "rolled_back_at" IS NOT NULL AS "rolled_back"
         FROM "_prisma_migrations" WHERE "migration_name" = $1`, [UNIT]);
    assert.deepEqual([recorded.finished, recorded.rolled_back], [true, false], 'the gate refused, or Prisma did not record it');

    // The column, and every reader of it.
    assert.equal(await columnExists(), false, 'the column survives 2225');
    assert.deepEqual(await readers(), [], 'an object still names the column');

    // The trigger, without the column and with the rest of its list.
    const def = await triggerDef();
    assert.ok(def, 'the completion-contract trigger was not created again');
    assert.equal(def,
      `CREATE TRIGGER zz_project_completion_contract_project AFTER INSERT OR UPDATE OF ${TRIGGER_COLUMNS} `
      + 'ON public.project FOR EACH ROW EXECUTE FUNCTION project_completion_contract_project_trigger()');

    // The rows: the mop-up, and nothing else moved.
    const projectsAfter = await readProjects();
    for (const one of seeded) {
      const was = projectsBefore.get(one.id)!;
      const now = projectsAfter.get(one.id)!;
      assert.equal(BigInt(now.config_revision), BigInt(was.config_revision) + (one.on ? 0n : 1n),
        `${one.label}: config_revision ${was.config_revision} → ${now.config_revision}`);
      assert.equal(now.started_at?.toISOString() ?? null, was.started_at?.toISOString() ?? null, `${one.label}: started_at moved`);
      assert.equal(now.paused_at?.toISOString() ?? null, was.paused_at?.toISOString() ?? null, `${one.label}: paused_at moved`);
      assert.equal(now.paused_reason, one.pause === 'LEGACY_AUTOMATIC_OFF' ? 'OWNER' : one.pause,
        `${one.label}: paused_reason ${was.paused_reason} → ${now.paused_reason}`);
    }

    // Every contract: refreshed with this migration's reason, its permission digest the new material's,
    // and the lanes the column was not in unchanged.
    const contractsAfter = await readContracts();
    assert.deepEqual([...contractsAfter.keys()].sort(), [...contractsBefore.keys()].sort(),
      'a contract row was made or lost');
    const { rows: everyReason } = await sql.query<{ reason: string; count: number }>(
      `SELECT "last_change_reason" AS "reason", count(*)::int AS "count" FROM "project_completion_contract" GROUP BY 1`);
    assert.deepEqual(everyReason, [{ reason: 'AUTOMATIC_SWITCH_REMOVED', count: contractsAfter.size }],
      'a contract row in the database does not carry AUTOMATIC_SWITCH_REMOVED');
    for (const one of seeded.filter((fixture) => !fixture.noContract)) {
      const was = contractsBefore.get(one.id)!;
      const now = contractsAfter.get(one.id)!;
      const project = projectsAfter.get(one.id)!;
      const { rows: [expected] } = await sql.query<{ digest: string }>(
        `SELECT outcome_sha256_json(jsonb_build_object('authorizationRevision', $1::text, 'maxConcurrentTasks', $2::int))
           AS "digest"`, [project.config_revision, project.max_concurrent_tasks]);
      assert.equal(now.permission_digest, expected.digest, `${one.label}: the permission digest is not the new material's`);
      assert.notEqual(now.permission_digest, was.permission_digest, `${one.label}: the permission digest did not move`);
      assert.notEqual(now.contract_digest, was.contract_digest, `${one.label}: the contract digest did not move`);
      // A switched-off row moves twice: the mop-up's write refreshes it through the trigger, then the
      // migration's own refresh drops the key.
      assert.equal(BigInt(now.contract_revision), BigInt(was.contract_revision) + (one.on ? 1n : 2n),
        `${one.label}: contract_revision ${was.contract_revision} → ${now.contract_revision}`);
      assert.deepEqual(
        [now.evaluation_plan_digest, now.recipient_digest],
        [was.evaluation_plan_digest, was.recipient_digest],
        `${one.label}: a lane the column was not in moved`);
      if (one.on) {
        // No revision bump, so the lanes that carry the revision and not the column did not move.
        assert.deepEqual([now.risk_policy_digest, now.budget_digest], [was.risk_policy_digest, was.budget_digest],
          `${one.label}: the risk or budget digest moved`);
      }
      assert.equal((await sql.query<{ has: boolean }>(
        `SELECT ("semantic_material"->'permissions') ? 'coordinatorEnabled' AS "has"
           FROM "project_completion_contract" WHERE "project_id" = $1`, [one.id])).rows[0].has, false,
      `${one.label}: the stored material still names the switch`);
    }

    // The event sources still answer.
    assert.deepEqual(await eventSources(), { workspace: [coordinated.id] }, 'the event source lost the project');
    const runnerProjects = await sql.query(`SELECT * FROM project_event_runner_projects($1::uuid)`, [randomUUID()]);
    assert.equal(runnerProjects.rowCount, 0, 'the runner event source does not answer');

    // The pause CHECK: the legacy reason is refused; the two live ones are admitted.
    const running = seeded.find((one) => one.label === 'Automatic, running, coordinated from a workspace')!;
    await assert.rejects(
      sql.query(`UPDATE "project" SET "paused_at" = now(), "paused_reason" = 'LEGACY_AUTOMATIC_OFF' WHERE "id" = $1`,
        [running.id]),
      (error: { code?: string; constraint?: string }) => error.code === '23514' && error.constraint === 'project_paused_shape',
      'project_paused_shape admitted the legacy reason');
    for (const reason of ['OWNER', 'COORDINATOR_ENDED']) {
      await sql.query(`UPDATE "project" SET "paused_at" = now(), "paused_reason" = $2 WHERE "id" = $1`, [running.id, reason]);
      await sql.query(`UPDATE "project" SET "paused_at" = NULL, "paused_reason" = NULL WHERE "id" = $1`, [running.id]);
    }

    // The trigger still refreshes a contract when a listed field moves, and a project created now gets one.
    await sql.query(`UPDATE "project" SET "goal" = 'a goal moved after 2225' WHERE "id" = $1`, [running.id]);
    assert.equal((await readContracts()).get(running.id)!.last_change_reason, 'PROJECT_FIELDS_CHANGED',
      'a goal moved and the trigger did not refresh the contract');
    const created = randomUUID();
    await sql.query(`INSERT INTO "project" ("id", "owner_id", "title", "updated_at") VALUES ($1, $2, 'created after 2225', now())`,
      [created, ownerId]);
    assert.equal((await sql.query(`SELECT 1 FROM "project_completion_contract" WHERE "project_id" = $1`, [created])).rowCount, 1,
      'a project created after 2225 has no completion contract');

    // ── a second run writes nothing ────────────────────────────────────────────────────────────────
    const settled = { projects: await readProjects(), contracts: await readContracts(), readers: await readers() };
    const again = deploy([]);
    assert.match(again, /No pending migrations to apply/, 'a second prisma migrate deploy found something to apply');
    assert.deepEqual(
      { projects: await readProjects(), contracts: await readContracts(), readers: await readers() },
      settled,
      'a second prisma migrate deploy wrote a row',
    );
  });
