import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { cpSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { test } from 'node:test';

import { PrismaClient } from '@prisma/client';
import { Client } from 'pg';

import { pgAdapterFor } from '../prisma/prisma-client';
import { COORDINATOR_PAUSE_SELECT, coordinatorEndedKey } from './coordinator-evidence-queue';
import { assertCoordinatorPgUrlIsIsolated, verifyCoordinatorPgIdentity } from './coordinator-pg-test-safety';
import { establishProjectContractWithPgClientForTest } from './project-contract-test-helper';
import { conversationIsOver } from './project-open-item';

/**
 * Migration 2210 on PostgreSQL: every project is Automatic (docs/all-projects-automatic-design.md §3.2).
 *
 * A database beside the case's own is migrated by `prisma migrate deploy` as far as the migration before
 * 2210 and populated the way production can be: Manual projects running, unstarted, paused by their
 * owner, paused by the older switch (`LEGACY_AUTOMATIC_OFF`), with a live coordinator, an ended one, a
 * coordinator that is only down, none at all, with and without a completion contract; and Automatic
 * projects beside them. Then `prisma migrate deploy` runs the rest of the way, and the case reads:
 *
 *   * every formerly Manual project is `coordinator_enabled = true` with `config_revision` one higher,
 *     and an Automatic one is not written at all;
 *   * `started_at` and `paused_at` are unchanged on every row;
 *   * a `LEGACY_AUTOMATIC_OFF` pause reads `OWNER` with the same `paused_at`;
 *   * a formerly Manual, started project whose coordinator conversation is over has the orphan
 *     sweep's ledger row (D2) and is not paused, and exactly those projects have one — decided by the
 *     product's own `conversationIsOver` read through Prisma, not by a copy of the SQL;
 *   * a second `prisma migrate deploy` and two more runs of the shipped file write nothing (every
 *     row's `xmin` is unchanged).
 *
 * Destructive: it creates and drops a database next to the one it is handed, so it needs a server of
 * its own (scripts/run-pg-spec.sh gives each spec one).
 */

const PG_URL = process.env.COORDINATOR_PG_URL;
const skip = !PG_URL;

const API = path.resolve(__dirname, '../..');
const MIGRATIONS = path.join(API, 'prisma', 'migrations');
const UNIT = '2210_all_projects_automatic';
const PRISMA = require.resolve('prisma/build/index.js');

/** How a fixture's coordinator conversation stands, as the session columns record it. */
type Coordinator =
  | 'none'
  | 'live'
  | 'completed'      // filed in Completed
  | 'ended'          // the owner's End: released with an end reason
  | 'cancelRequested'
  | 'abandoned'      // held, its turn ABANDONED, an end reason recorded
  | 'down';          // released by a failure, still filed open: not over

interface Fixture {
  label: string;
  manual: boolean;
  started: boolean;
  pause: 'OWNER' | 'LEGACY_AUTOMATIC_OFF' | null;
  coordinator: Coordinator;
  tasks: number;
  contract?: boolean;
  /** A ledger row for this conversation already there before the migration. */
  ledgerBefore?: boolean;
}

const FIXTURES: Fixture[] = [
  { label: 'manual running, live coordinator', manual: true, started: true, pause: null, coordinator: 'live', tasks: 1, contract: true },
  { label: 'manual running, coordinator completed', manual: true, started: true, pause: null, coordinator: 'completed', tasks: 2, contract: true },
  { label: 'manual running, coordinator ended, no task', manual: true, started: true, pause: null, coordinator: 'ended', tasks: 0 },
  { label: 'manual running, coordinator end requested', manual: true, started: true, pause: null, coordinator: 'cancelRequested', tasks: 1 },
  { label: 'manual running, coordinator abandoned with an end', manual: true, started: true, pause: null, coordinator: 'abandoned', tasks: 1 },
  { label: 'manual running, coordinator down', manual: true, started: true, pause: null, coordinator: 'down', tasks: 1 },
  { label: 'manual running, no coordinator', manual: true, started: true, pause: null, coordinator: 'none', tasks: 1 },
  { label: 'manual paused by owner, coordinator ended', manual: true, started: true, pause: 'OWNER', coordinator: 'completed', tasks: 1 },
  { label: 'manual paused by the older switch', manual: true, started: true, pause: 'LEGACY_AUTOMATIC_OFF', coordinator: 'live', tasks: 1, contract: true },
  { label: 'manual paused by the older switch, coordinator ended', manual: true, started: true, pause: 'LEGACY_AUTOMATIC_OFF', coordinator: 'ended', tasks: 1 },
  { label: 'manual not started, coordinator ended', manual: true, started: false, pause: null, coordinator: 'completed', tasks: 1 },
  { label: 'manual not started, no coordinator', manual: true, started: false, pause: null, coordinator: 'none', tasks: 0 },
  { label: 'manual running, coordinator ended, ledger row already there', manual: true, started: true, pause: null, coordinator: 'completed', tasks: 1, ledgerBefore: true },
  { label: 'automatic running, live coordinator', manual: false, started: true, pause: null, coordinator: 'live', tasks: 1, contract: true },
  { label: 'automatic running, coordinator ended', manual: false, started: true, pause: null, coordinator: 'completed', tasks: 1 },
  { label: 'automatic paused by owner', manual: false, started: true, pause: 'OWNER', coordinator: 'none', tasks: 0 },
  { label: 'automatic paused by the older switch', manual: false, started: true, pause: 'LEGACY_AUTOMATIC_OFF', coordinator: 'none', tasks: 0 },
];

interface ProjectRow {
  id: string;
  coordinator_enabled: boolean;
  config_revision: string;
  started_at: Date | null;
  paused_at: Date | null;
  paused_reason: string | null;
  xmin: string;
}

interface LedgerRow {
  id: string;
  project_id: string;
  owner_id: string;
  task_id: string;
  orphan_key: string;
  kind: string;
  recipient: string;
  session_id: string | null;
  xmin: string;
}

test('2210 over a populated database: every project Automatic, nothing paused on the way in, and it runs twice',
  { skip, timeout: 600_000 }, async (t) => {
    assertCoordinatorPgUrlIsIsolated(PG_URL);
    const caseClient = new Client({ connectionString: PG_URL, connectionTimeoutMillis: 10_000 });
    await caseClient.connect();
    let replay: Client | null = null;
    let admin: Client | null = null;
    let db: PrismaClient | null = null;
    let tree: string | null = null;
    const url = new URL(PG_URL!);
    const name = `${decodeURIComponent(url.pathname.replace(/^\//, ''))}_2210`;
    const dropReplay = async (): Promise<void> => {
      if (!admin) return;
      await admin.query(
        `SELECT pg_terminate_backend("pid") FROM "pg_stat_activity" WHERE "datname" = $1 AND "pid" <> pg_backend_pid()`,
        [name]);
      await admin.query(`DROP DATABASE IF EXISTS "${name}"`);
    };
    t.after(async () => {
      await db?.$disconnect().catch(() => undefined);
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

    tree = mkdtempSync(path.join(tmpdir(), 'all-projects-automatic-2210-'));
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

    // ── populate, at 2209 ──────────────────────────────────────────────────────────────────────────
    const { rows: [{ default: before }] } = await sql.query<{ default: string }>(
      `SELECT pg_get_expr(d."adbin", d."adrelid") AS "default"
         FROM "pg_attrdef" d JOIN "pg_attribute" a ON a."attrelid" = d."adrelid" AND a."attnum" = d."adnum"
        WHERE d."adrelid" = 'project'::regclass AND a."attname" = 'coordinator_enabled'`);
    assert.equal(before, 'false', 'CONTROL: the column default was not false before 2210');

    const ownerId = randomUUID();
    await sql.query(
      `INSERT INTO "user" ("id", "email", "name", "password_hash") VALUES ($1, $2, 'owner', 'x')`,
      [ownerId, `${ownerId}@all-projects-automatic.invalid`],
    );
    const insertSession = async (coordinator: Coordinator): Promise<string | null> => {
      if (coordinator === 'none') return null;
      const id = randomUUID();
      const columns: Record<string, unknown> = {
        id, owner_id: ownerId, creator_id: ownerId, title: `coordinator ${coordinator}`, prompt: 'coordinate',
      };
      if (coordinator === 'completed') Object.assign(columns, { finished_at: new Date(), end_reason: 'completed', completed_at: new Date() });
      if (coordinator === 'ended') Object.assign(columns, { finished_at: new Date(), end_reason: 'ended' });
      if (coordinator === 'cancelRequested') Object.assign(columns, { turn_state: 'IN_FLIGHT', cancel_requested_at: new Date() });
      if (coordinator === 'abandoned') Object.assign(columns, { turn_state: 'ABANDONED', end_reason: 'ended' });
      if (coordinator === 'down') Object.assign(columns, { finished_at: new Date(), last_turn_outcome: 'FAILED' });
      const names = Object.keys(columns);
      await sql.query(
        `INSERT INTO "session" (${names.map((n) => `"${n}"`).join(', ')}, "updated_at")
         VALUES (${names.map((_, i) => `$${i + 1}`).join(', ')}, now())`,
        names.map((n) => columns[n]),
      );
      return id;
    };

    /** Distinct instants, so "unchanged" cannot pass by two rows sharing one. */
    let clock = Date.parse('2026-11-01T00:00:00.000Z');
    const instant = (): Date => new Date(clock += 61_000);

    interface Seeded extends Fixture { id: string; sessionId: string | null; taskIds: string[]; ledgerId: string | null }
    const seeded: Seeded[] = [];
    for (const fixture of FIXTURES) {
      const id = randomUUID();
      const sessionId = await insertSession(fixture.coordinator);
      const startedAt = fixture.started ? instant() : null;
      const pausedAt = fixture.pause ? instant() : null;
      await sql.query(
        `INSERT INTO "project" ("id", "owner_id", "title", "updated_at", "coordinator_enabled", "coordinator_session_id",
                                "started_at", "paused_at", "paused_reason")
         VALUES ($1, $2, $3, now(), $4, $5, $6, $7, $8)`,
        [id, ownerId, fixture.label, !fixture.manual, sessionId, startedAt, pausedAt, fixture.pause],
      );
      const taskIds: string[] = [];
      for (let n = 0; n < fixture.tasks; n += 1) {
        const taskId = randomUUID();
        await sql.query(
          `INSERT INTO "task" ("id", "owner_id", "project_id", "title", "creator_type", "creator_id", "status",
                               "updated_at", "created_at", "completion_criterion")
           VALUES ($1, $2, $3, $4, 'USER'::"creator_type", $2, 'OPEN'::"task_status", now(), $5, 'EVIDENCE_JUDGMENT')`,
          [taskId, ownerId, id, `${fixture.label} task ${n}`, instant()],
        );
        taskIds.push(taskId);
      }
      if (fixture.contract) await establishProjectContractWithPgClientForTest(sql, ownerId, id, fixture.label);
      let ledgerId: string | null = null;
      if (fixture.ledgerBefore) {
        ledgerId = randomUUID();
        await sql.query(
          `INSERT INTO "project_orphan_notice" ("id", "project_id", "owner_id", "task_id", "orphan_key", "kind",
                                               "recipient", "session_id")
           VALUES ($1, $2, $3, $4, $5, 'EVIDENCE', 'OWNER', $6)`,
          [ledgerId, id, ownerId, taskIds[taskIds.length - 1], coordinatorEndedKey(sessionId!), sessionId],
        );
      }
      seeded.push({ ...fixture, id, sessionId, taskIds, ledgerId });
    }
    const ids = seeded.map((one) => one.id);

    const readProjects = async (): Promise<Map<string, ProjectRow>> => new Map((await sql.query<ProjectRow>(
      `SELECT "id", "coordinator_enabled", "config_revision"::text AS "config_revision", "started_at", "paused_at",
              "paused_reason", "xmin"::text AS "xmin"
         FROM "project" WHERE "id" = ANY($1::uuid[])`, [ids])).rows.map((row) => [row.id, row]));
    const readLedger = async (): Promise<Map<string, LedgerRow>> => new Map((await sql.query<LedgerRow>(
      `SELECT "id", "project_id", "owner_id", "task_id", "orphan_key", "kind", "recipient", "session_id",
              "xmin"::text AS "xmin"
         FROM "project_orphan_notice" WHERE "project_id" = ANY($1::uuid[])`, [ids])).rows.map((row) => [row.project_id, row]));
    const readContracts = async (): Promise<Map<string, { permission_digest: string; xmin: string }>> => new Map((await sql.query<{
      project_id: string; permission_digest: string; xmin: string;
    }>(
      `SELECT "project_id", "permission_digest", "xmin"::text AS "xmin"
         FROM "project_completion_contract" WHERE "project_id" = ANY($1::uuid[])`, [ids])).rows.map((row) => [row.project_id, row]));

    const projectsBefore = await readProjects();
    const ledgerBefore = await readLedger();
    const contractsBefore = await readContracts();
    assert.equal(contractsBefore.size, FIXTURES.filter((one) => one.contract).length, 'CONTROL: a contract row is missing');

    // ── deploy 2210 through the real Prisma ────────────────────────────────────────────────────────
    const applied = deploy(history.filter((dir) => dir >= UNIT));
    assert.match(applied, new RegExp(UNIT), `prisma migrate deploy did not apply ${UNIT}`);

    const projectsAfter = await readProjects();
    const ledgerAfter = await readLedger();
    const contractsAfter = await readContracts();

    db = new PrismaClient({ adapter: pgAdapterFor(replayUrl.href) });
    for (const one of seeded) {
      const was = projectsBefore.get(one.id)!;
      const now = projectsAfter.get(one.id)!;
      assert.equal(now.coordinator_enabled, true, `${one.label}: not Automatic after 2210`);
      assert.equal(BigInt(now.config_revision), BigInt(was.config_revision) + (one.manual ? 1n : 0n),
        `${one.label}: config_revision ${was.config_revision} → ${now.config_revision}`);
      assert.equal(now.started_at?.toISOString() ?? null, was.started_at?.toISOString() ?? null, `${one.label}: started_at moved`);
      assert.equal(now.paused_at?.toISOString() ?? null, was.paused_at?.toISOString() ?? null, `${one.label}: paused_at moved`);
      const reason = one.pause === 'LEGACY_AUTOMATIC_OFF' ? 'OWNER' : one.pause;
      assert.equal(now.paused_reason, reason, `${one.label}: paused_reason ${was.paused_reason} → ${now.paused_reason}`);
      if (!one.manual && one.pause !== 'LEGACY_AUTOMATIC_OFF') {
        assert.equal(now.xmin, was.xmin, `${one.label}: an Automatic project with nothing to rewrite was written`);
      }

      // The ledger row of D2: exactly the formerly Manual, started projects whose coordinator conversation
      // is over, as the product decides "over".
      const over: boolean = one.sessionId !== null && conversationIsOver(await db.session.findUniqueOrThrow({
        where: { id: one.sessionId },
        select: COORDINATOR_PAUSE_SELECT,
      }));
      const expectedOver = ['completed', 'ended', 'cancelRequested', 'abandoned'].includes(one.coordinator);
      assert.equal(over, expectedOver, `CONTROL: ${one.label}: the fixture's conversation is not what it says`);
      const owed = one.manual && one.started && over;
      const row = ledgerAfter.get(one.id);
      if (!owed) {
        assert.equal(row, undefined, `${one.label}: a ledger row was written for a project that is not owed one`);
        continue;
      }
      assert.ok(row, `${one.label}: no ledger row for a formerly Manual project whose coordinator has ended`);
      assert.equal(now.paused_at === null, one.pause === null, `${one.label}: the migration paused or resumed it`);
      if (one.ledgerBefore) {
        assert.deepEqual(row, ledgerBefore.get(one.id), `${one.label}: the ledger row already there was rewritten`);
        continue;
      }
      assert.deepEqual(
        { owner: row.owner_id, key: row.orphan_key, kind: row.kind, recipient: row.recipient, session: row.session_id },
        { owner: ownerId, key: coordinatorEndedKey(one.sessionId!), kind: 'EVIDENCE', recipient: 'OWNER', session: one.sessionId },
        `${one.label}: the ledger row is not the sweep's`,
      );
      assert.equal(row.task_id, one.taskIds[0] ?? one.id,
        `${one.label}: the row names neither the project's oldest task nor, with none, the project`);
    }
    assert.equal(ledgerBefore.size, 1, 'CONTROL: the pre-existing ledger row is missing');

    // The completion contract of a project whose switch moved was refreshed by its trigger; one whose
    // switch did not move was left alone.
    for (const one of seeded.filter((fixture) => fixture.contract)) {
      const was = contractsBefore.get(one.id)!;
      const now = contractsAfter.get(one.id)!;
      if (one.manual) {
        assert.notEqual(now.permission_digest, was.permission_digest, `${one.label}: the permission digest did not move`);
      } else {
        assert.deepEqual(now, was, `${one.label}: an Automatic project's contract was rewritten`);
      }
    }

    const { rows: [{ default: after }] } = await sql.query<{ default: string }>(
      `SELECT pg_get_expr(d."adbin", d."adrelid") AS "default"
         FROM "pg_attrdef" d JOIN "pg_attribute" a ON a."attrelid" = d."adrelid" AND a."attnum" = d."adnum"
        WHERE d."adrelid" = 'project'::regclass AND a."attname" = 'coordinator_enabled'`);
    assert.equal(after, 'true', 'the column default is not true after 2210');
    const created = randomUUID();
    await sql.query(`INSERT INTO "project" ("id", "owner_id", "title", "updated_at") VALUES ($1, $2, 'created after', now())`,
      [created, ownerId]);
    assert.equal((await sql.query<{ on: boolean }>(`SELECT "coordinator_enabled" AS "on" FROM "project" WHERE "id" = $1`,
      [created])).rows[0].on, true, 'a project an old replica creates without naming the column lands Manual');
    await sql.query(`DELETE FROM "project" WHERE "id" = $1`, [created]);
    // The CHECK still admits the legacy reason: an old replica may write it until 2211.
    const legacyLate = seeded.find((one) => one.label === 'manual running, live coordinator')!;
    await sql.query(`UPDATE "project" SET "paused_at" = now(), "paused_reason" = 'LEGACY_AUTOMATIC_OFF' WHERE "id" = $1`,
      [legacyLate.id]);
    await sql.query(`UPDATE "project" SET "paused_at" = $2, "paused_reason" = NULL WHERE "id" = $1`,
      [legacyLate.id, null]);

    // ── a second run writes nothing ────────────────────────────────────────────────────────────────
    const settled = { projects: await readProjects(), ledger: await readLedger(), contracts: await readContracts() };
    const again = deploy([]);
    assert.match(again, /No pending migrations to apply/, 'a second prisma migrate deploy found something to apply');
    const migration = readFileSync(path.join(MIGRATIONS, UNIT, 'migration.sql'), 'utf8');
    await sql.query(migration);
    await sql.query(migration);
    assert.deepEqual(
      { projects: await readProjects(), ledger: await readLedger(), contracts: await readContracts() },
      settled,
      'running 2210 again wrote a row',
    );
  });
