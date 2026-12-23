/**
 * P0 / T1 schema migration (`2276_workspace_machines`, docs/workspace-machines-design.md §3.1)
 * over a real PostgreSQL that `scripts/run-pg-spec.sh` migrates from empty:
 *
 *   bash scripts/run-pg-spec.sh src/apiserver/src/workspaces/workspace-machine-schema.pg.spec.ts
 *
 *   (1) enums, columns, constraints, indexes, and composite FKs are present on the migrated database;
 *   (2) `workspace_source_github_chk` rejects `GITHUB` without `github_repo_id` and `MACHINE` with `github_repo_id`;
 *   (3) `workspace_machine_clone_state_chk` and `workspace_machine_clone_cred_chk` enforce allowed values;
 *   (4) `workspace_machine_active_pair_key` rejects duplicate active `(workspace_id, runner_id)` pairs while allowing
 *       re-attachment after soft delete and multiple distinct runners on the same workspace;
 *   (5) composite tenant-safe FKs reject cross-tenant `(workspace_id, owner_id)` and `(runner_id, owner_id)` pairs;
 *   (6) `session.workspace_machine_id` nulls cleanly (`ON DELETE SET NULL`) when its machine row is deleted;
 *   (7) running `2276_workspace_machines/migration.sql` backfills `workspace.source`, one position-0 `workspace_machine`
 *       row per workspace with a same-owner runner (exact count match and copied fields), and `session.workspace_machine_id`
 *       for all non-ended sessions (`finished_at IS NULL`) while leaving ended sessions untouched, and re-running the
 *       migration is a clean no-op.
 *
 * Not destructive: every row belongs to users this run creates.
 */
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { test } from 'node:test';

import type { PrismaClient } from '@prisma/client';
import { Client } from 'pg';

import { prismaClientFor } from '../prisma/prisma-client';
import { assertCoordinatorPgUrlIsIsolated, verifyCoordinatorPgIdentity } from '../projects/coordinator-pg-test-safety';

const PG_URL = process.env.COORDINATOR_PG_URL;
const MIGRATION_NAME = '2276_workspace_machines';
const MIGRATION_SQL = readFileSync(
  path.resolve(__dirname, '../../prisma/migrations', MIGRATION_NAME, 'migration.sql'),
  'utf8',
);

test('2276_workspace_machines: schema, constraints, composite FKs, backfill, and idempotency', { skip: !PG_URL, concurrency: 1, timeout: 120_000 }, async (t) => {
  const url = PG_URL!;
  assertCoordinatorPgUrlIsIsolated(url);
  const sql = new Client({ connectionString: url, connectionTimeoutMillis: 5_000 });
  await sql.connect();
  const db: PrismaClient = prismaClientFor(url);
  const createdOwners: string[] = [];

  t.after(async () => {
    try {
      if (createdOwners.length > 0) {
        await db.session.deleteMany({ where: { ownerId: { in: createdOwners } } });
        await db.workspaceMachine.deleteMany({ where: { ownerId: { in: createdOwners } } });
        await db.workspace.deleteMany({ where: { ownerId: { in: createdOwners } } });
        await db.runner.deleteMany({ where: { ownerId: { in: createdOwners } } });
        await db.user.deleteMany({ where: { id: { in: createdOwners } } });
      }
    } finally {
      await db.$disconnect().catch(() => undefined);
      await sql.end().catch(() => undefined);
    }
  });

  await verifyCoordinatorPgIdentity(sql);

  const makeOwner = async (label: string) => {
    const id = randomUUID();
    createdOwners.push(id);
    await db.user.create({
      data: { id, email: `wm-schema-${label}-${id}@example.invalid`, name: label, passwordHash: 'h' },
    });
    return id;
  };
  const makeRunner = async (ownerId: string, name: string) =>
    db.runner.create({
      data: { name, ownerId, tokenHash: `tok-${randomUUID()}` },
    });

  await t.test('(1) enums, columns, constraints, and indexes are present on the migrated schema', async () => {
    const applied = await sql.query(
      `SELECT finished_at IS NOT NULL AS finished
         FROM _prisma_migrations
        WHERE migration_name = $1 AND rolled_back_at IS NULL`,
      [MIGRATION_NAME],
    );
    assert.deepEqual(applied.rows, [{ finished: true }], `template database applied ${MIGRATION_NAME}`);

    const enums = (await sql.query<{ typname: string; labels: string[] }>(
      `SELECT t.typname, array_agg(e.enumlabel::text ORDER BY e.enumsortorder) AS labels
         FROM pg_type t
         JOIN pg_enum e ON e.enumtypid = t.oid
        WHERE t.typname IN ('workspace_source', 'workspace_machine_scheduling_mode')
        GROUP BY t.typname`,
    )).rows;
    const labels = (name: string) => enums.find((e) => e.typname === name)?.labels;
    assert.deepEqual(labels('workspace_source'), ['GITHUB', 'MACHINE']);
    assert.deepEqual(labels('workspace_machine_scheduling_mode'), ['AUTO', 'MANUAL']);

    const columns = (await sql.query<{ table_name: string; column_name: string }>(
      `SELECT table_name, column_name
         FROM information_schema.columns
        WHERE table_schema = current_schema()
          AND (
            table_name = 'workspace_machine'
            OR (table_name = 'workspace' AND column_name = 'source')
            OR (table_name = 'session' AND column_name = 'workspace_machine_id')
          )`,
    )).rows;
    const of = (table: string) => columns.filter((c) => c.table_name === table).map((c) => c.column_name).sort();
    assert.deepEqual(of('workspace'), ['source']);
    assert.deepEqual(of('session'), ['workspace_machine_id']);
    assert.deepEqual(of('workspace_machine'), [
      'auto_create_work_dir',
      'auto_init_git',
      'clone_credential',
      'clone_error',
      'clone_finished_at',
      'clone_started_at',
      'clone_state',
      'created_at',
      'deleted_at',
      'env',
      'git_remotes',
      'id',
      'owner_id',
      'person_id',
      'position',
      'runner_id',
      'runner_owner_id',
      'scheduling_mode',
      'work_dir',
      'work_dir_exists',
      'work_dir_free_bytes',
      'work_dir_is_git',
      'work_dir_probed_at',
      'work_dir_total_bytes',
      'workspace_id',
    ]);

    const indexes = (await sql.query<{ indexname: string }>(
      `SELECT indexname FROM pg_indexes
        WHERE schemaname = current_schema()
          AND indexname IN (
            'workspace_machine_active_pair_key',
            'workspace_machine_workspace_id_position_idx',
            'workspace_machine_runner_id_idx',
            'workspace_machine_owner_id_idx',
            'session_workspace_machine_id_idx'
          )`,
    )).rows.map((r) => r.indexname).sort();
    assert.deepEqual(indexes, [
      'session_workspace_machine_id_idx',
      'workspace_machine_active_pair_key',
      'workspace_machine_owner_id_idx',
      'workspace_machine_runner_id_idx',
      'workspace_machine_workspace_id_position_idx',
    ]);
  });

  await t.test('(2) workspace_source_github_chk enforces GITHUB iff github_repo_id IS NOT NULL', async () => {
    const ownerId = await makeOwner('source-chk');

    await assert.rejects(
      db.workspace.create({
        data: { ownerId, name: 'bad-github-no-repo', source: 'GITHUB', githubRepoId: null },
      }),
      /workspace_source_github_chk/,
    );
    await assert.rejects(
      db.workspace.create({
        data: { ownerId, name: 'bad-machine-with-repo', source: 'MACHINE', githubRepoId: 12345n },
      }),
      /workspace_source_github_chk/,
    );

    const gh = await db.workspace.create({
      data: { ownerId, name: 'good-github', source: 'GITHUB', githubRepoId: 12345n },
    });
    const local = await db.workspace.create({
      data: { ownerId, name: 'good-machine', source: 'MACHINE' },
    });
    assert.equal(gh.source, 'GITHUB');
    assert.equal(local.source, 'MACHINE');
  });

  await t.test('(3) workspace_machine clone_state and clone_credential CHECKs reject invalid values', async () => {
    const ownerId = await makeOwner('clone-chk');
    const runner = await makeRunner(ownerId, 'r-clone');
    const ws = await db.workspace.create({
      data: { ownerId, name: 'ws-clone', source: 'GITHUB', githubRepoId: 777n, runnerId: runner.id },
    });

    await assert.rejects(
      db.workspaceMachine.create({
        data: { workspaceId: ws.id, runnerId: runner.id, ownerId, workDir: '/repos/app', cloneState: 'UNKNOWN' },
      }),
      /workspace_machine_clone_state_chk/,
    );
    await assert.rejects(
      db.workspaceMachine.create({
        data: { workspaceId: ws.id, runnerId: runner.id, ownerId, workDir: '/repos/app', cloneCredential: 'ssh-key' },
      }),
      /workspace_machine_clone_cred_chk/,
    );

    const wm = await db.workspaceMachine.create({
      data: {
        workspaceId: ws.id,
        runnerId: runner.id,
        ownerId,
        workDir: '/repos/app',
        cloneState: 'READY',
        cloneCredential: 'github-app',
      },
    });
    assert.equal(wm.cloneState, 'READY');
    assert.equal(wm.cloneCredential, 'github-app');
    assert.equal(wm.schedulingMode, 'AUTO');
    assert.equal(wm.position, 0);
  });

  await t.test('(4) workspace_machine_active_pair_key rejects duplicate active pairs but allows re-attach after soft delete', async () => {
    const ownerId = await makeOwner('pair-key');
    const r1 = await makeRunner(ownerId, 'r1');
    const r2 = await makeRunner(ownerId, 'r2');
    const ws = await db.workspace.create({
      data: { ownerId, name: 'ws-pair', source: 'GITHUB', githubRepoId: 888n, runnerId: r1.id },
    });

    const first = await db.workspaceMachine.create({
      data: { workspaceId: ws.id, runnerId: r1.id, ownerId, position: 0, workDir: '/srv/r1' },
    });
    await assert.rejects(
      db.workspaceMachine.create({
        data: { workspaceId: ws.id, runnerId: r1.id, ownerId, position: 1, workDir: '/srv/r1-dup' },
      }),
      /Unique constraint|workspace_machine_active_pair_key/,
    );

    // Distinct runner on the same workspace is allowed.
    const second = await db.workspaceMachine.create({
      data: { workspaceId: ws.id, runnerId: r2.id, ownerId, position: 1, schedulingMode: 'MANUAL', workDir: '/srv/r2' },
    });
    assert.equal(second.schedulingMode, 'MANUAL');

    // Soft-deleting the first row frees the active pair for re-attachment.
    await db.workspaceMachine.update({ where: { id: first.id }, data: { deletedAt: new Date() } });
    const reattached = await db.workspaceMachine.create({
      data: { workspaceId: ws.id, runnerId: r1.id, ownerId, position: 2, workDir: '/srv/r1-reattached' },
    });
    assert.notEqual(reattached.id, first.id);
    assert.equal(reattached.deletedAt, null);
  });

  await t.test('(5) composite tenant-safe FKs reject cross-tenant workspace/runner attachments', async () => {
    const ownerA = await makeOwner('tenant-a');
    const ownerB = await makeOwner('tenant-b');
    const runnerA = await makeRunner(ownerA, 'runner-a');
    const runnerB = await makeRunner(ownerB, 'runner-b');
    const wsA = await db.workspace.create({
      data: { ownerId: ownerA, name: 'ws-a', source: 'GITHUB', githubRepoId: 999n, runnerId: runnerA.id },
    });

    // Owner A's workspace + Owner B's runner with ownerId = ownerA → fails runner composite FK.
    await assert.rejects(
      sql.query(
        `INSERT INTO "workspace_machine" ("id", "workspace_id", "runner_id", "owner_id", "work_dir")
         VALUES (gen_random_uuid(), $1, $2, $3, '/srv/cross')`,
        [wsA.id, runnerB.id, ownerA],
      ),
      /workspace_machine_runner_fkey/,
    );

    // Owner A's workspace + Owner B's runner with ownerId = ownerB → fails workspace composite FK.
    await assert.rejects(
      sql.query(
        `INSERT INTO "workspace_machine" ("id", "workspace_id", "runner_id", "owner_id", "work_dir")
         VALUES (gen_random_uuid(), $1, $2, $3, '/srv/cross')`,
        [wsA.id, runnerB.id, ownerB],
      ),
      /workspace_machine_workspace_fkey/,
    );
  });

  await t.test('(6) Session.workspaceMachineId uses ON DELETE SET NULL', async () => {
    const ownerId = await makeOwner('session-set-null');
    const runner = await makeRunner(ownerId, 'r-null');
    const ws = await db.workspace.create({
      data: { ownerId, name: 'ws-null', source: 'MACHINE', runnerId: runner.id, workDir: '/srv/null' },
    });
    const wm = await db.workspaceMachine.create({
      data: { workspaceId: ws.id, runnerId: runner.id, ownerId, position: 0, workDir: '/srv/null' },
    });
    const sess = await db.session.create({
      data: {
        ownerId,
        creatorId: ownerId,
        workspaceId: ws.id,
        assignedRunnerId: runner.id,
        workspaceMachineId: wm.id,
        title: 'pinned session',
        prompt: 'hello',
      },
    });
    assert.equal(sess.workspaceMachineId, wm.id);

    await db.workspaceMachine.delete({ where: { id: wm.id } });
    const after = await db.session.findUniqueOrThrow({ where: { id: sess.id }, select: { id: true, workspaceMachineId: true } });
    assert.equal(after.workspaceMachineId, null);
  });

  await t.test('(7) migration backfills source, position-0 WorkspaceMachine rows, and non-ended sessions idempotently', async () => {
    const ownerId = await makeOwner('backfill');
    const foreignOwner = await makeOwner('backfill-foreign');
    const r1 = await makeRunner(ownerId, 'r-bf-1');
    const foreignRunner = await makeRunner(foreignOwner, 'r-bf-foreign');

    const probedAt = new Date('2026-12-10T12:00:00.000Z');
    const cloneStartedAt = new Date('2026-12-10T11:58:00.000Z');
    const cloneFinishedAt = new Date('2026-12-10T11:59:00.000Z');

    // Simulate pre-2276 rows: temporarily drop workspace_source_github_chk so we can insert a
    // GitHub-backed workspace with the default `source = 'MACHINE'` and verify the migration
    // backfills `source = 'GITHUB'` and reinstalls the CHECK.
    await sql.query(`ALTER TABLE "workspace" DROP CONSTRAINT "workspace_source_github_chk"`);

    const ghWsId = randomUUID();
    await sql.query(
      `INSERT INTO "workspace" (
         "id", "owner_id", "runner_id", "name", "source", "work_dir",
         "auto_create_work_dir", "auto_init_git",
         "github_repo_id", "github_installation_id",
         "clone_state", "clone_error", "clone_started_at", "clone_finished_at", "clone_credential",
         "work_dir_exists", "work_dir_is_git", "work_dir_probed_at", "work_dir_free_bytes", "work_dir_total_bytes"
       ) VALUES (
         $1, $2, $3, 'bf-github', 'MACHINE', '/home/orbit/orbit-repos/app',
         false, true,
         555001, 77001,
         'READY', NULL, $4, $5, 'github-app',
         true, true, $6, 9876543210, 50000000000
       )`,
      [ghWsId, ownerId, r1.id, cloneStartedAt, cloneFinishedAt, probedAt],
    );

    const localWs = await db.workspace.create({
      data: {
        ownerId,
        runnerId: r1.id,
        name: 'bf-local',
        workDir: '/srv/local-project',
        autoCreateWorkDir: true,
        autoInitGit: false,
      },
    });

    // Workspace with runnerId set and workDir NULL: backfilled workDir should coalesce to ''.
    const nullDirWs = await db.workspace.create({
      data: { ownerId, runnerId: r1.id, name: 'bf-null-dir', workDir: null },
    });

    // Soft-deleted workspace with a runner still gets its attachment row (can be restored or have in-flight work).
    const deletedWs = await db.workspace.create({
      data: { ownerId, runnerId: r1.id, name: 'bf-deleted', workDir: '/srv/deleted', deletedAt: new Date() },
    });

    // Runnerless workspace gets no WorkspaceMachine row.
    const runnerlessWs = await db.workspace.create({
      data: { ownerId, runnerId: null, name: 'bf-runnerless', workDir: null },
    });

    // Stale cross-tenant runnerId is skipped safely instead of failing the composite FK.
    const staleCrossOwnerWs = await db.workspace.create({
      data: { ownerId, runnerId: foreignRunner.id, name: 'bf-stale-foreign', workDir: '/srv/stale' },
    });

    // Non-ended sessions (finishedAt: null)
    const liveGhSession = await db.session.create({
      data: { ownerId, creatorId: ownerId, workspaceId: ghWsId, assignedRunnerId: r1.id, title: 'live gh', prompt: 'p' },
    });
    const liveLocalSession = await db.session.create({
      data: { ownerId, creatorId: ownerId, workspaceId: localWs.id, assignedRunnerId: r1.id, title: 'live local', prompt: 'p' },
    });
    const liveUnassignedRunnerSession = await db.session.create({
      data: { ownerId, creatorId: ownerId, workspaceId: localWs.id, assignedRunnerId: null, title: 'live unassigned', prompt: 'p' },
    });
    const liveRunnerlessSession = await db.session.create({
      data: { ownerId, creatorId: ownerId, workspaceId: runnerlessWs.id, assignedRunnerId: null, title: 'live runnerless', prompt: 'p' },
    });
    // Ended session (finishedAt != null) — must NOT be backfilled (N3).
    const endedGhSession = await db.session.create({
      data: {
        ownerId,
        creatorId: ownerId,
        workspaceId: ghWsId,
        assignedRunnerId: r1.id,
        title: 'ended gh',
        prompt: 'p',
        finishedAt: new Date(),
      },
    });

    // Run migration SQL against the seeded rows.
    await sql.query(MIGRATION_SQL);

    // 1. workspace_source_github_chk is back and workspace.source was backfilled.
    const ghWsAfter = await db.workspace.findUniqueOrThrow({
      where: { id: ghWsId },
      select: { source: true, workDirProbedAt: true },
    });
    assert.equal(ghWsAfter.source, 'GITHUB');
    assert.ok(ghWsAfter.workDirProbedAt instanceof Date);
    await assert.rejects(
      db.workspace.create({ data: { ownerId, name: 'chk-restored', source: 'GITHUB', githubRepoId: null } }),
      /workspace_source_github_chk/,
    );

    // 2. Backfill counts match: exactly 4 workspaces have a valid same-owner runner.
    const expectedSameOwnerCount = (await sql.query<{ n: number }>(
      `SELECT count(*)::int AS n
         FROM "workspace" w
         JOIN "runner" r ON r."id" = w."runner_id" AND r."owner_id" = w."owner_id"
        WHERE w."owner_id" = $1`,
      [ownerId],
    )).rows[0].n;
    assert.equal(expectedSameOwnerCount, 4);

    const machines = await db.workspaceMachine.findMany({
      where: { ownerId, deletedAt: null },
      orderBy: { workspaceId: 'asc' },
    });
    assert.equal(machines.length, expectedSameOwnerCount, 'backfilled WorkspaceMachine count matches workspaces with same-owner runner');

    const byWorkspace = new Map(machines.map((m) => [m.workspaceId, m]));
    assert.equal(byWorkspace.has(runnerlessWs.id), false, 'runnerless workspace gets no WorkspaceMachine');
    assert.equal(byWorkspace.has(staleCrossOwnerWs.id), false, 'cross-owner runnerId is skipped cleanly');
    assert.equal(byWorkspace.has(deletedWs.id), true, 'soft-deleted workspace with same-owner runner is backfilled');

    const ghMachine = byWorkspace.get(ghWsId)!;
    assert.equal(ghMachine.position, 0);
    assert.equal(ghMachine.schedulingMode, 'AUTO');
    assert.equal(ghMachine.runnerId, r1.id);
    assert.equal(ghMachine.workDir, '/home/orbit/orbit-repos/app');
    assert.equal(ghMachine.autoCreateWorkDir, false);
    assert.equal(ghMachine.autoInitGit, true);
    assert.equal(ghMachine.cloneState, 'READY');
    assert.equal(ghMachine.cloneError, null);
    assert.equal(ghMachine.cloneStartedAt?.toISOString(), cloneStartedAt.toISOString());
    assert.equal(ghMachine.cloneFinishedAt?.toISOString(), cloneFinishedAt.toISOString());
    assert.equal(ghMachine.cloneCredential, 'github-app');
    assert.equal(ghMachine.workDirExists, true);
    assert.equal(ghMachine.workDirIsGit, true);
    assert.equal(ghMachine.workDirProbedAt?.toISOString(), ghWsAfter.workDirProbedAt?.toISOString());
    assert.equal(ghMachine.workDirFreeBytes, 9876543210n);
    assert.equal(ghMachine.workDirTotalBytes, 50000000000n);

    const localMachine = byWorkspace.get(localWs.id)!;
    assert.equal(localMachine.position, 0);
    assert.equal(localMachine.workDir, '/srv/local-project');
    assert.equal(localMachine.autoCreateWorkDir, true);

    const nullDirMachine = byWorkspace.get(nullDirWs.id)!;
    assert.equal(nullDirMachine.workDir, '');

    // 3. Non-ended sessions are backfilled (N3); ended and runnerless sessions stay NULL.
    const sessionRows = await db.session.findMany({
      where: {
        id: {
          in: [
            liveGhSession.id,
            liveLocalSession.id,
            liveUnassignedRunnerSession.id,
            liveRunnerlessSession.id,
            endedGhSession.id,
          ],
        },
      },
      select: { id: true, workspaceMachineId: true },
    });
    const wmOf = new Map(sessionRows.map((s) => [s.id, s.workspaceMachineId]));
    assert.equal(wmOf.get(liveGhSession.id), ghMachine.id);
    assert.equal(wmOf.get(liveLocalSession.id), localMachine.id);
    assert.equal(wmOf.get(liveUnassignedRunnerSession.id), localMachine.id);
    assert.equal(wmOf.get(liveRunnerlessSession.id), null);
    assert.equal(wmOf.get(endedGhSession.id), null, 'ended sessions are not rewritten by backfill (N3)');

    // 4. Re-running the migration is a complete no-op.
    const snapshotBefore = {
      machineIds: machines.map((m) => m.id),
      sessionLinks: [...wmOf.entries()].sort(([a], [b]) => a.localeCompare(b)),
    };
    await sql.query(MIGRATION_SQL);

    const machinesAfterRerun = await db.workspaceMachine.findMany({
      where: { ownerId, deletedAt: null },
      orderBy: { workspaceId: 'asc' },
    });
    const sessionsAfterRerun = await db.session.findMany({
      where: { id: { in: [...wmOf.keys()] } },
      select: { id: true, workspaceMachineId: true },
    });
    assert.deepEqual(
      machinesAfterRerun.map((m) => m.id),
      snapshotBefore.machineIds,
      're-running migration creates no duplicate WorkspaceMachine rows',
    );
    assert.deepEqual(
      sessionsAfterRerun.map((s) => [s.id, s.workspaceMachineId] as const).sort(([a], [b]) => a.localeCompare(b)),
      snapshotBefore.sessionLinks,
      're-running migration leaves session.workspace_machine_id unchanged',
    );
  });
});
