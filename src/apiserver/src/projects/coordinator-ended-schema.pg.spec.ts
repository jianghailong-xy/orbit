import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { cpSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { test } from 'node:test';

import { PROJECT_PAUSE_REASONS } from '@orbit/shared';
import { Client } from 'pg';

import { assertCoordinatorPgUrlIsIsolated, verifyCoordinatorPgIdentity } from './coordinator-pg-test-safety';
import { OPEN_ITEM_RESOLUTIONS } from './project-open-item';

/**
 * Migration 2195 on PostgreSQL: `project_open_item_resolution_chk` admits RETIRED and
 * `project_paused_shape` admits COORDINATOR_ENDED (docs/evidence-undecided-to-coordinator-design.md §4).
 *
 * A database beside the case's own is migrated by `prisma migrate deploy` as far as the migration
 * before 2195, given a row of every value both columns already held, and then deployed up to, not
 * including, 2225, which narrows the pause CHECK again (`project-coordinator-enabled-drop.pg.spec.ts`).
 * Both new values are refused before and admitted after, and running the shipped file twice more
 * changes nothing.
 *
 * Destructive: it creates and drops a database next to the one it is handed, so it needs a server of
 * its own (scripts/run-pg-spec.sh gives each spec one).
 */

const PG_URL = process.env.COORDINATOR_PG_URL;
const skip = !PG_URL;

const API = path.resolve(__dirname, '../..');
const MIGRATIONS = path.join(API, 'prisma', 'migrations');
const UNIT = '2195_retired_item_and_coordinator_ended_pause';
const NARROWED = '2225_drop_project_coordinator_enabled';
const PRISMA = require.resolve('prisma/build/index.js');

/** Spelled out rather than read from the unions, so a value the migration dropped cannot go unnoticed. */
const OLD_RESOLUTIONS = [
  'LANDED', 'RETRIED', 'TASK_DONE', 'TASK_CLOSED', 'SUCCESSOR_FILED', 'PROMOTION_MOVED_ON', 'HANDLED',
  'APPROVED', 'DECLINED', 'ANSWERED', 'WITHDRAWN', 'RESUMED', 'JOB_MOVED_ON', 'ACCEPTED', 'CODELESS',
  'DECIDED', 'REVISED',
];
const OLD_PAUSE_REASONS = ['OWNER', 'LEGACY_AUTOMATIC_OFF'];

test('2195 over rows of every earlier value: RETIRED and COORDINATOR_ENDED are admitted, and it runs twice',
  { skip, timeout: 300_000 }, async (t) => {
    assertCoordinatorPgUrlIsIsolated(PG_URL);
    const caseClient = new Client({ connectionString: PG_URL, connectionTimeoutMillis: 10_000 });
    await caseClient.connect();
    let replay: Client | null = null;
    let admin: Client | null = null;
    let tree: string | null = null;
    const url = new URL(PG_URL!);
    const name = `${decodeURIComponent(url.pathname.replace(/^\//, ''))}_2195`;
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

    tree = mkdtempSync(path.join(tmpdir(), 'coordinator-ended-2195-'));
    cpSync(path.join(API, 'prisma', 'schema.prisma'), path.join(tree, 'schema.prisma'));
    mkdirSync(path.join(tree, 'migrations'));
    cpSync(path.join(MIGRATIONS, 'migration_lock.toml'), path.join(tree, 'migrations', 'migration_lock.toml'));
    const history = readdirSync(MIGRATIONS, { withFileTypes: true })
      .filter((entry) => entry.isDirectory())
      .map((entry) => entry.name)
      .sort();
    /** `prisma migrate deploy` over the listed migrations, which are copied into the tree first. */
    const deploy = (dirs: string[]): void => {
      for (const dir of dirs) {
        cpSync(path.join(MIGRATIONS, dir), path.join(tree!, 'migrations', dir), { recursive: true });
      }
      try {
        execFileSync(process.execPath, [PRISMA, 'migrate', 'deploy', '--config', path.join(API, 'prisma.frontier.config.ts')], {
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
        });
      } catch (error) {
        const failure = error as { stdout?: Buffer; stderr?: Buffer };
        assert.fail(`prisma migrate deploy failed:\n${failure.stdout?.toString() ?? ''}\n${failure.stderr?.toString() ?? ''}`);
      }
    };
    deploy(history.filter((dir) => dir < UNIT));

    replay = new Client({ connectionString: replayUrl.href, connectionTimeoutMillis: 10_000 });
    await replay.connect();
    const sql = replay;

    const ownerId = randomUUID();
    await sql.query(
      `INSERT INTO "user" ("id", "email", "name", "password_hash") VALUES ($1, $2, 'owner', 'x')`,
      [ownerId, `${ownerId}@coordinator-ended.invalid`],
    );
    /** A started project, paused for `reason`; null is not paused. */
    const insertProject = async (reason: string | null, started = true): Promise<string> => {
      const id = randomUUID();
      await sql.query(
        `INSERT INTO "project" ("id", "owner_id", "title", "updated_at", "started_at", "paused_at", "paused_reason")
         VALUES ($1, $2, 'Fixture', now(), $3, $4, $5)`,
        [id, ownerId, started ? new Date() : null, reason === null ? null : new Date(), reason],
      );
      return id;
    };
    const projectId = await insertProject(null);
    const insertResolved = async (resolution: string): Promise<void> => {
      const id = randomUUID();
      await sql.query(
        `INSERT INTO "project_open_item" ("id", "project_id", "owner_id", "kind", "state", "assignee",
           "assignee_reason", "dedupe_key", "title", "payload", "waiting_since", "assigned_at", "escalated_at",
           "resolution", "resolved_at", "resolved_by")
         VALUES ($1, $2, $3, 'EVIDENCE_UNDECIDED', 'RESOLVED', 'OWNER', 'ESCALATED', $4, 'Fixture', '{}'::jsonb,
           now(), now(), now(), $5, now(), 'PLATFORM')`,
        [id, projectId, ownerId, `fixture:${id}`, resolution],
      );
    };
    const refused = async (write: () => Promise<unknown>, constraint: string): Promise<void> => {
      await assert.rejects(write, (error: unknown) => {
        const e = error as { code?: string; constraint?: string };
        assert.equal(e.code, '23514', String(error));
        assert.equal(e.constraint, constraint, String(error));
        return true;
      });
    };

    for (const resolution of OLD_RESOLUTIONS) await insertResolved(resolution);
    for (const reason of OLD_PAUSE_REASONS) await insertProject(reason);
    await refused(() => insertResolved('RETIRED'), 'project_open_item_resolution_chk');
    await refused(() => insertProject('COORDINATOR_ENDED'), 'project_paused_shape');

    deploy(history.filter((dir) => dir >= UNIT && dir < NARROWED));

    for (const resolution of [...OLD_RESOLUTIONS, 'RETIRED']) await insertResolved(resolution);
    for (const reason of [...OLD_PAUSE_REASONS, 'COORDINATOR_ENDED']) await insertProject(reason);
    await refused(() => insertResolved('RETIRE'), 'project_open_item_resolution_chk');
    await refused(() => insertProject('COORDINATOR'), 'project_paused_shape');
    await refused(() => insertProject('COORDINATOR_ENDED', false), 'project_paused_shape');

    const checks = async () => (await sql.query<{ name: string; def: string }>(
      `SELECT "conname" AS "name", pg_get_constraintdef("oid") AS "def" FROM "pg_constraint"
        WHERE "conrelid" IN ('project'::regclass, 'project_open_item'::regclass) ORDER BY 1`)).rows;
    const deployed = await checks();
    /** The values one of the two CHECKs lists, as PostgreSQL states it back. */
    const listed = (constraint: string): string[] => {
      const def = deployed.find((row) => row.name === constraint)?.def ?? '';
      return [...(/ARRAY\[([^\]]*)\]/.exec(def)?.[1] ?? '').matchAll(/'([^']*)'::text/g)].map((m) => m[1]).sort();
    };
    assert.deepEqual(listed('project_open_item_resolution_chk'), [...OPEN_ITEM_RESOLUTIONS].sort());
    // 2210 took LEGACY_AUTOMATIC_OFF out of the readers' set, and the CHECK kept admitting it until 2225:
    // an old replica could still write it while that release rolled out.
    assert.deepEqual(listed('project_paused_shape'), [...PROJECT_PAUSE_REASONS, 'LEGACY_AUTOMATIC_OFF'].sort());

    const migration = readFileSync(path.join(MIGRATIONS, UNIT, 'migration.sql'), 'utf8');
    await sql.query(migration);
    await sql.query(migration);
    assert.deepEqual(await checks(), deployed);
  });
