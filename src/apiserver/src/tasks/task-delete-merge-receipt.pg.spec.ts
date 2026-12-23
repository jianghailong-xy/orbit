/**
 * Deleting a task whose checkpoint a merge receipt names, on real PostgreSQL, through `TasksService`.
 *
 * WHAT WAS BROKEN
 * ---------------
 * A task's checkpoints go with it (`task_checkpoint`, ON DELETE CASCADE), and a receipt that named one
 * has its `checkpoint_id` set to NULL by its own foreign key (0152, ON DELETE SET NULL). That is an
 * UPDATE of the receipt, and `session_merge_receipt_immutable()` (0128, older than the column) let
 * only `task_id` be cleared, so it refused with MERGE_RECEIPT_IMMUTABLE and the whole DELETE rolled
 * back. Nor did it compare `checkpoint_id`, so an UPDATE that cleared `task_id` could re-point the
 * receipt at another checkpoint unnoticed.
 *
 * 2343 lets either reference, or both, go to NULL and refuses every other change. The refusal cases
 * below walk the table's own column list, so a column added later has to be named here.
 *
 *   bash scripts/run-pg-spec.sh src/apiserver/src/tasks/task-delete-merge-receipt.pg.spec.ts
 */
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import type { PrismaClient } from '@prisma/client';
import { Client } from 'pg';
import type { PrismaService } from '../prisma/prisma.service';
import { prismaClientFor } from '../prisma/prisma-client';
import { ConvergenceLedgerService } from '../projects/convergence-ledger.service';
import {
  assertCoordinatorPgUrlIsIsolated,
  verifyCoordinatorPgIdentity,
} from '../projects/coordinator-pg-test-safety';
import { establishProjectContractForPgTest } from '../projects/project-contract-test-helper';
import { TaskCheckpointService } from '../projects/task-checkpoint.service';
import { MergeReceiptService } from '../sessions/merge-receipt.service';
import { TasksService } from './tasks.service';

const URL = process.env.COORDINATOR_PG_URL;
const FIRST_SHA = 'a'.repeat(40);
const SECOND_SHA = 'c'.repeat(40);
const BASE_SHA = '3'.repeat(40);
const TARGET_SHA = '2'.repeat(40);

/** Every column a receipt may never change, with a value that differs from the fixture's. */
const FROZEN: Readonly<Record<string, string>> = {
  id: 'gen_random_uuid()',
  owner_id: 'gen_random_uuid()',
  session_id: 'gen_random_uuid()',
  project_id: 'NULL',
  result: `'ERROR'`,
  source_branch: `'orbit/another'`,
  source_sha: `repeat('d', 40)`,
  target_branch: `'another'`,
  target_sha_before: `repeat('d', 40)`,
  target_sha_after: `repeat('d', 40)`,
  rebase_base_sha: `repeat('d', 40)`,
  conflicts: `ARRAY['src/b.ts']`,
  recorded_by: `'USER'`,
  detail: `'{"message": "rewritten"}'::jsonb`,
  idempotency_key: `'another-key'`,
  created_at: `"created_at" + interval '1 second'`,
};

interface World {
  ownerId: string;
  projectId: string;
  taskId: string;
  sessionId: string;
  checkpointId: string;
  otherCheckpointId: string;
}

async function world(db: PrismaClient): Promise<World> {
  const [ownerId, projectId, taskId, sessionId] = [randomUUID(), randomUUID(), randomUUID(), randomUUID()];
  await db.user.create({
    data: { id: ownerId, email: `${ownerId}@receiptdelete.invalid`, name: 'owner', passwordHash: 'x' },
  });
  await db.project.create({ data: { id: projectId, ownerId, title: 'project' } });
  await db.projectRuntime.upsert({ where: { projectId }, create: { projectId }, update: {} });
  await establishProjectContractForPgTest(db, ownerId, projectId, 'receipt-delete');
  await db.task.create({
    data: {
      id: taskId, ownerId, projectId, title: 'landed work', creatorType: 'USER', creatorId: ownerId,
      completionCriterion: 'EVIDENCE_JUDGMENT',
    },
  });
  await db.session.create({
    data: {
      id: sessionId, ownerId, creatorId: ownerId, taskId, title: 'run', prompt: 'p',
      turnState: null, finishedAt: new Date(), branch: 'orbit/work', isolationStatus: 'worktree',
    },
  });
  const checkpoints = new TaskCheckpointService(
    db as unknown as PrismaService,
    new ConvergenceLedgerService(db as unknown as PrismaService),
  );
  const accepted = async (commitSha: string): Promise<string> => {
    const treeSha = 'b'.repeat(40);
    const recorded = await checkpoints.record({
      ownerId, taskId, scopeRevision: 1,
      commit: { branch: 'orbit/work', commitSha, treeSha, baseSha: BASE_SHA },
      evidence: { suite: 'apiserver', treeSha, passed: 10, failed: 0, skipped: 0 },
      artifact: null, recordedBy: 'WORKER',
    });
    return (recorded as { checkpointId: string }).checkpointId;
  };
  // The one the receipts name comes last: only a task's latest accepted checkpoint may land.
  const otherCheckpointId = await accepted(SECOND_SHA);
  const checkpointId = await accepted(FIRST_SHA);
  return { ownerId, projectId, taskId, sessionId, checkpointId, otherCheckpointId };
}

/** A landing recorded the way an agent records one; the service finds the checkpoint itself. */
async function landedReceipt(db: PrismaClient, w: World): Promise<string> {
  const { receipt } = await new MergeReceiptService(db as unknown as PrismaService).record(
    w.ownerId, w.sessionId,
    { result: 'MERGED', sourceSha: FIRST_SHA, targetBranch: 'main', targetShaAfter: TARGET_SHA },
    'AGENT',
  );
  assert.equal(receipt.checkpointId, w.checkpointId, 'the fixture: the receipt names the checkpoint');
  return receipt.id;
}

/**
 * A receipt with every nullable column filled. CONFLICT, because 0152's checkpoint guard, which fires
 * before the immutability one, judges landed receipts only: a refusal here is the immutability guard's.
 */
async function conflictReceipt(db: PrismaClient, w: World): Promise<string> {
  const row = await db.sessionMergeReceipt.create({
    data: {
      ownerId: w.ownerId, sessionId: w.sessionId, taskId: w.taskId, projectId: w.projectId,
      result: 'CONFLICT', sourceBranch: 'orbit/work', sourceSha: FIRST_SHA, targetBranch: 'main',
      targetShaBefore: BASE_SHA, targetShaAfter: TARGET_SHA, rebaseBaseSha: BASE_SHA,
      conflicts: ['src/a.ts'], recordedBy: 'AGENT', detail: { message: 'as recorded' },
      idempotencyKey: randomUUID(), checkpointId: w.checkpointId,
    },
  });
  return row.id;
}

type Row = Record<string, unknown>;

async function receiptRow(client: Client, id: string): Promise<Row> {
  const { rows } = await client.query(
    'SELECT to_jsonb(r) AS row FROM "session_merge_receipt" r WHERE "id" = $1', [id]);
  assert.equal(rows.length, 1, 'the receipt still exists');
  return rows[0].row;
}

function tasksService(db: PrismaClient): TasksService {
  return new TasksService(
    db as unknown as PrismaService,
    { cancel: async () => { throw new Error('no run in this spec is live'); } } as never,
    { publishTaskChanged: () => {}, publishForUser: () => {} } as never,
  );
}

async function withDatabase(run: (db: PrismaClient, client: Client) => Promise<void>): Promise<void> {
  assert.ok(URL, 'COORDINATOR_PG_URL is required');
  assertCoordinatorPgUrlIsIsolated(URL);
  const db = prismaClientFor(URL);
  const client = new Client({ connectionString: URL });
  await client.connect();
  try {
    await verifyCoordinatorPgIdentity(client);
    await run(db, client);
  } finally {
    await db.$disconnect();
    await client.end();
  }
}

for (const door of ['remove', 'batchDelete'] as const) {
  test(`TasksService.${door} deletes a task whose checkpoint a merge receipt names, and the receipt keeps the rest`, () =>
    withDatabase(async (db, client) => {
      const w = await world(db);
      const ids = [await landedReceipt(db, w), await conflictReceipt(db, w)];
      const before = await Promise.all(ids.map((id) => receiptRow(client, id)));

      const tasks = tasksService(db);
      if (door === 'remove') await tasks.remove(w.ownerId, w.taskId);
      else assert.deepEqual(await tasks.batchDelete(w.ownerId, [w.taskId]), { deleted: 1 });

      assert.equal(await db.task.count({ where: { id: w.taskId } }), 0, 'the task is gone');
      assert.equal(await db.taskCheckpoint.count({ where: { taskId: w.taskId } }), 0, 'and its checkpoints');
      for (const [i, id] of ids.entries()) {
        assert.deepEqual(await receiptRow(client, id), { ...before[i], task_id: null, checkpoint_id: null });
      }
    }));
}

test('the foreign key clears checkpoint_id alone when only the checkpoint goes', () =>
  withDatabase(async (db, client) => {
    const w = await world(db);
    const id = await conflictReceipt(db, w);
    const before = await receiptRow(client, id);
    await client.query('DELETE FROM "task_checkpoint" WHERE "id" = $1', [w.checkpointId]);
    assert.deepEqual(await receiptRow(client, id), { ...before, checkpoint_id: null });
  }));

test('every other update of a receipt is refused, alone or beside a cleared reference', () =>
  withDatabase(async (db, client) => {
    const w = await world(db);
    const id = await conflictReceipt(db, w);
    const otherTask = await db.task.create({
      data: {
        ownerId: w.ownerId, projectId: w.projectId, title: 'another', creatorType: 'USER',
        creatorId: w.ownerId, completionCriterion: 'EVIDENCE_JUDGMENT',
      },
    });
    const { rows: columns } = await client.query(
      `SELECT "column_name" FROM information_schema.columns
        WHERE "table_schema" = 'public' AND "table_name" = 'session_merge_receipt'`);
    assert.deepEqual(
      columns.map((c) => c.column_name).sort(),
      [...Object.keys(FROZEN), 'task_id', 'checkpoint_id'].sort(),
      'a column this spec does not name: add it to FROZEN',
    );

    const before = await receiptRow(client, id);
    const accepted: string[] = [];
    const refused = async (set: string): Promise<void> => {
      await client.query('BEGIN');
      try {
        await client.query(`UPDATE "session_merge_receipt" SET ${set} WHERE "id" = $1`, [id]);
        accepted.push(set);
      } catch (error) {
        assert.match(String((error as Error).message), /MERGE_RECEIPT_IMMUTABLE/u, set);
      } finally {
        await client.query('ROLLBACK');
      }
    };

    const cleared = ['', '"task_id" = NULL, ', '"checkpoint_id" = NULL, ', '"task_id" = NULL, "checkpoint_id" = NULL, '];
    for (const [column, value] of Object.entries(FROZEN)) {
      for (const also of cleared) await refused(`${also}"${column}" = ${value}`);
    }
    for (const value of [`'${w.otherCheckpointId}'`, 'gen_random_uuid()']) {
      await refused(`"checkpoint_id" = ${value}`);
      await refused(`"task_id" = NULL, "checkpoint_id" = ${value}`);
    }
    await refused(`"task_id" = '${otherTask.id}'`);
    await refused(`"task_id" = '${otherTask.id}', "checkpoint_id" = NULL`);
    await refused('"result" = "result"');
    assert.deepEqual(accepted, [], 'these updates were let through');
    assert.deepEqual(await receiptRow(client, id), before);

    // A reference that is already gone does not come back.
    await client.query('UPDATE "session_merge_receipt" SET "task_id" = NULL, "checkpoint_id" = NULL WHERE "id" = $1', [id]);
    await refused(`"task_id" = '${w.taskId}'`);
    await refused(`"checkpoint_id" = '${w.checkpointId}'`);
    await refused('"task_id" = NULL, "checkpoint_id" = NULL');
    assert.deepEqual(accepted, [], 'these updates were let through');
  }));

test('2343 runs again without error and leaves the same function', () =>
  withDatabase(async (_db, client) => {
    const sql = readFileSync(path.resolve(
      __dirname, '../../prisma/migrations/2343_merge_receipt_checkpoint_clear/migration.sql'), 'utf8');
    const definition = async (): Promise<string> => (await client.query(
      `SELECT pg_get_functiondef('session_merge_receipt_immutable()'::regprocedure) AS def`)).rows[0].def;
    const migrated = await definition();
    await client.query(sql);
    await client.query(sql);
    assert.equal(await definition(), migrated);
  }));
