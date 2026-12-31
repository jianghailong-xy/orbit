import assert from 'node:assert/strict';
import test from 'node:test';

import { Client } from 'pg';

import {
  COUNT_INCOMPLETE_PREREQUISITES,
  DELETE_EDGE,
  INSERT_COORDINATOR_SESSION,
  INSERT_EDGE,
  LOCK_OWNER_GRAPH,
  liveSessionCount,
  newDispatchCheckIds,
  seedDispatchCheckFixture,
  type DispatchCheckIds,
} from './dispatch-dependency-check-fixture';

const URL = process.env.COORDINATOR_PG_URL;

async function xminOf(client: Client, taskId: string): Promise<string> {
  const { rows } = await client.query<{ xmin: string }>(
    'SELECT xmin::text AS xmin FROM "task" WHERE "id" = $1::uuid', [taskId],
  );
  return rows[0].xmin;
}

async function incompletePrerequisites(client: Client, ids: DispatchCheckIds): Promise<number> {
  const { rows } = await client.query<{ incomplete: number }>(
    COUNT_INCOMPLETE_PREREQUISITES, [ids.dependentTaskId, ids.ownerId],
  );
  return rows[0].incomplete;
}

/**
 * What 0132 left in the database for a task's prerequisites, as it stands today.
 *
 * 0122 gave a dispatch decision something to lock by touching the dependent Task on every edge
 * write. 0132 dropped that touch and added `session_dispatch_dependency_check`, a deferred
 * constraint trigger that refuses, at COMMIT, a session that starts work on a task whose
 * prerequisites are not all DONE. Both still hold, and this file proves them:
 *
 *  1. the touch is not installed, and the commit-time check is a DEFERRED constraint trigger;
 *  2. an edge write does not write its dependent Task at all — read from `xmin`, not argued;
 *  3. a start whose prerequisites changed after it read them is refused at COMMIT, whole;
 *  4. a start whose prerequisites are DONE commits, and a manual start is held to the same rule.
 *
 * HISTORY. Until 2341 this was `dependency-revision.pg.spec.ts`, and it also proved 0132's
 * per-Task revision row: that an edge write advanced it once per statement in Task-uuid order, the
 * two commit orders of a dispatch holding it FOR SHARE against an edge write, the 40P01 a dispatch
 * without the rank-10 owner pre-lock met, and 0132's rollback. The revision's only reader was
 * deleted with the coordinator loop (`6418a1e5`, 2026-08-23) and 2341 dropped the revision, so
 * those cases went with it.
 *
 * Destructive: it seeds and contends, so it runs only against the disposable server
 * `scripts/deadlock-barrier.sh` provisions (see coordinator-pg-test-safety).
 */
test('a task\'s prerequisites are checked at COMMIT, and an edge write leaves the Task alone',
  { skip: !URL, timeout: 240_000 }, async (t) => {
  const url = URL!;
  const admin = new Client({ connectionString: url });
  await admin.connect();
  t.after(() => admin.end());

  await t.test('the touch is gone and the commit-time check is deferred', async () => {
    const { rows: touch } = await admin.query<{ n: string }>(
      `SELECT count(*)::text AS n FROM pg_trigger t JOIN pg_class r ON r.oid = t.tgrelid
        WHERE r.relname = 'task_dependency' AND t.tgname = 'task_dependency_dispatch_touch'`,
    );
    // Not just "the migration drops it": a run whose earlier gate rebuilt the historical trigger
    // and died before its `finally` would otherwise measure the wrong schema all the way through.
    assert.equal(touch[0].n, '0', 'task_dependency_dispatch_touch is still installed');

    // A DEFERRED constraint trigger, or it would run at insert time and miss an edge that commits
    // between the start's read and its COMMIT.
    const { rows: deferred } = await admin.query<{ deferred: boolean }>(
      `SELECT t.tginitdeferred AS deferred
         FROM pg_trigger t JOIN pg_class r ON r.oid = t.tgrelid
        WHERE r.relname = 'session' AND t.tgname = 'session_dispatch_dependency_check'`,
    );
    assert.equal(deferred.length, 1, 'session_dispatch_dependency_check is missing');
    assert.equal(deferred[0].deferred, true, 'the commit-time check is not deferred');
  });

  await t.test('an edge write does not write its Task', async () => {
    const ids = newDispatchCheckIds('dep-no-touch');
    await seedDispatchCheckFixture(admin, ids);
    const before = await xminOf(admin, ids.dependentTaskId);
    const { rows: stamps } = await admin.query<{ same: boolean }>(
      `SELECT ("updated_at" = "created_at") AS same FROM "task" WHERE "id" = $1::uuid`,
      [ids.dependentTaskId],
    );
    assert.equal(stamps[0].same, true, 'the fixture already moved updated_at');

    await admin.query(INSERT_EDGE, [ids.dependentTaskId, ids.doneTaskId]);
    await admin.query(
      `UPDATE "task_dependency" SET "wait_for_upstream" = true
        WHERE "task_id" = $1::uuid AND "depends_on_task_id" = $2::uuid`,
      [ids.dependentTaskId, ids.doneTaskId],
    );
    await admin.query(DELETE_EDGE, [ids.dependentTaskId, ids.doneTaskId]);

    // `xmin` is the whole claim in one number: unchanged means the row was never written, so no
    // foreign key was re-checked, no FOR EACH ROW trigger on `task` re-fired, and no user-visible
    // clock moved. Under 0122 each statement above bumped it.
    assert.equal(await xminOf(admin, ids.dependentTaskId), before,
      'the dependent Task row was written by an edge change');
    const { rows: after } = await admin.query<{ same: boolean }>(
      `SELECT ("updated_at" = "created_at") AS same FROM "task" WHERE "id" = $1::uuid`,
      [ids.dependentTaskId],
    );
    assert.equal(after[0].same, true, 'updated_at moved for a change that is not a Task change');
  });

  await t.test('a start whose prerequisites changed after it read them is refused at COMMIT', async () => {
    const ids = newDispatchCheckIds('dep-stale-start');
    await seedDispatchCheckFixture(admin, ids);
    const start = new Client({ connectionString: url });
    const mutation = new Client({ connectionString: url });
    await Promise.all([start.connect(), mutation.connect()]);
    try {
      // The start reads the prerequisite set and takes no lock on it.
      await start.query('BEGIN');
      assert.equal(await incompletePrerequisites(start, ids), 0, 'the Task starts ready');

      // Nothing stops the edge: it commits straight through.
      await mutation.query('BEGIN');
      for (const lock of LOCK_OWNER_GRAPH) {
        assert.equal((await mutation.query(lock, [ids.ownerId])).rowCount, 1, `nothing to lock: ${lock}`);
      }
      await mutation.query(INSERT_EDGE, [ids.dependentTaskId, ids.openTaskId]);
      await mutation.query('COMMIT');

      await start.query(INSERT_COORDINATOR_SESSION, [
        ids.sessionId, ids.ownerId, ids.dependentTaskId, ids.workspaceId, ids.runnerId,
      ]);
      await assert.rejects(
        () => start.query('COMMIT'),
        /DISPATCH_DEPENDENCY_CHANGED/,
        'the stale start was allowed to commit',
      );
      // Rolled back whole, Session and all. The caller retries against the state that actually
      // exists, which is the "safe retry" half of the guarantee.
      assert.equal(await liveSessionCount(admin, ids.dependentTaskId), 0);
    } finally {
      await Promise.all([start, mutation].map((c) =>
        c.query('ROLLBACK').catch(() => undefined).then(() => c.end().catch(() => undefined))));
    }
  });

  await t.test('the commit-time check admits ready work and fences every stale task-work start', async () => {
    // Control 1: a Coordinator start whose prerequisites are all DONE commits.
    const ready = newDispatchCheckIds('dep-guard-ready');
    await seedDispatchCheckFixture(admin, ready);
    await admin.query(INSERT_EDGE, [ready.dependentTaskId, ready.doneTaskId]);
    const client = new Client({ connectionString: url });
    await client.connect();
    try {
      await client.query('BEGIN');
      await client.query(INSERT_COORDINATOR_SESSION, [
        ready.sessionId, ready.ownerId, ready.dependentTaskId, ready.workspaceId, ready.runnerId,
      ]);
      await client.query('COMMIT');
      assert.equal(await liveSessionCount(admin, ready.dependentTaskId), 1);
    } finally {
      await client.query('ROLLBACK').catch(() => undefined);
      await client.end().catch(() => undefined);
    }

    // Control 2: 0200 deliberately unified every task-work start. A manual request is not a way
    // around the same stale prerequisite fact the coordinator must obey.
    const manual = newDispatchCheckIds('dep-guard-manual');
    await seedDispatchCheckFixture(admin, manual);
    await admin.query(INSERT_EDGE, [manual.dependentTaskId, manual.openTaskId]);
    await assert.rejects(
      admin.query(
        `INSERT INTO "session" ("id", "title", "prompt", "turn_state", "creator_id", "owner_id",
           "task_id", "workspace_id", "dispatch_origin", "updated_at")
         VALUES ($1::uuid, 'manual', 'manual', 'QUEUED', $2::uuid, $2::uuid, $3::uuid, $4::uuid,
                 'USER', CURRENT_TIMESTAMP)`,
        [manual.sessionId, manual.ownerId, manual.dependentTaskId, manual.workspaceId],
      ),
      /DISPATCH_DEPENDENCY_CHANGED/,
    );
    assert.equal(await liveSessionCount(admin, manual.dependentTaskId), 0);
  });
});
