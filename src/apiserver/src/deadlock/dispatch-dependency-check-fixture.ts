import { randomUUID } from 'node:crypto';

import type { Client } from 'pg';

import { establishProjectContractWithPgClientForTest } from '../projects/project-contract-test-helper';

/**
 * A run start for a task with prerequisites, and the dependency writes that race it, as the
 * statements each side issues.
 *
 * Written at the SQL level for the same reason the 40P01 fixtures are: what is under test is what
 * the database does with these statements — `session_dispatch_dependency_check` at COMMIT, and an
 * edge write that writes no `task` row — and that is not visible through a service call.
 *
 * HISTORY. Until 2341 this file was `dependency-revision-fixture.ts` and also replayed the
 * Coordinator dispatch 0132 wrote: a rank-10 owner pre-lock and a rank-70 read of a per-Task
 * revision row. That dispatch was deleted with the coordinator loop (`6418a1e5`, 2026-08-23), and
 * 2341 dropped the revision with its triggers and functions; the cases that only measured them went
 * with it. What 0132 left in force, and this fixture still serves, is the commit-time check.
 *
 * The Session insert goes through every guard still installed on `session`, because a fixture that
 * bypassed them would prove nothing about the one checked here.
 */

export interface DispatchCheckIds {
  label: string;
  ownerId: string;
  runnerId: string;
  workspaceId: string;
  projectId: string;
  /** The task a dispatch is attempted for. */
  dependentTaskId: string;
  /** A prerequisite that is already DONE: an edge onto it does not block a dispatch. */
  doneTaskId: string;
  /** A prerequisite that is OPEN: an edge onto it does. */
  openTaskId: string;
  sessionId: string;
}

export function newDispatchCheckIds(label: string): DispatchCheckIds {
  return {
    label,
    ownerId: randomUUID(),
    runnerId: randomUUID(),
    workspaceId: randomUUID(),
    projectId: randomUUID(),
    dependentTaskId: randomUUID(),
    doneTaskId: randomUUID(),
    openTaskId: randomUUID(),
    sessionId: randomUUID(),
  };
}

const INSERT_TASK = `
  INSERT INTO "task" ("id", "title", "owner_id", "creator_type", "creator_id", "project_id",
                      "status", "updated_at", "completion_criterion")
  VALUES ($1::uuid, $2, $3::uuid, 'USER', $3::uuid, $4::uuid, $5::task_status, CURRENT_TIMESTAMP, 'EVIDENCE_JUDGMENT')`;

/**
 * An owner, a runner, an agent, a Project with its runtime row, and three tasks: the dispatch
 * subject, a DONE prerequisite and an OPEN one.
 *
 * (The Project's Automatic switch used to be set here first: 0122's `task_dispatch_authority_
 * derive` stamped each task at birth from it, and 0290's fan-out rewrote the ones that predated the
 * flip. Both are gone, and since every project is Automatic there is no switch to set.)
 */
export async function seedDispatchCheckFixture(client: Client, ids: DispatchCheckIds): Promise<void> {
  try {
    await client.query('BEGIN');
    await client.query(
      `INSERT INTO "user" ("id", "email", "name", "password_hash")
       VALUES ($1::uuid, $2, $3, 'x')`,
      [ids.ownerId, `${ids.label}-${ids.ownerId}@pcc40p01.invalid`, ids.label],
    );
    await client.query(
      `INSERT INTO "runner" ("id", "owner_id", "name", "token_hash", "status")
       VALUES ($1::uuid, $2::uuid, $3, 'x', 'ONLINE'::runner_status)`,
      [ids.runnerId, ids.ownerId, `${ids.label}-runner`],
    );
    await client.query(
      `INSERT INTO "workspace" ("id", "owner_id", "name", "runner_id")
       VALUES ($1::uuid, $2::uuid, $3, $4::uuid)`,
      [ids.workspaceId, ids.ownerId, `${ids.label}-workspace`, ids.runnerId],
    );
    await client.query(
      `INSERT INTO "project" ("id", "owner_id", "title", "goal", "updated_at")
       VALUES ($1::uuid, $2::uuid, $3, 'prove the dependency dispatch fence', CURRENT_TIMESTAMP)`,
      [ids.projectId, ids.ownerId, `${ids.label}-project`],
    );
    await client.query(
      `INSERT INTO "project_acceptance_criterion_definition" (
         "id", "project_id", "ordinal", "text", "verification_method",
         "content_hash", "semantic_hash"
       ) VALUES (
         gen_random_uuid(), $1::uuid, 1, 'dependency dispatch remains fenced',
         'exercise both observed PostgreSQL commit orders',
         repeat('a', 64), repeat('b', 64)
       )`,
      [ids.projectId],
    );
    await client.query(
      `INSERT INTO "project_runtime" ("project_id", "fencing_token", "updated_at")
       VALUES ($1::uuid, 1, CURRENT_TIMESTAMP)`,
      [ids.projectId],
    );
    await client.query(
      `INSERT INTO "project_member" ("id", "project_id", "agent_id", "role")
       VALUES (gen_random_uuid(), $1::uuid, $2::uuid, 'COORDINATOR')`,
      [ids.projectId, ids.workspaceId],
    );
    for (const [id, title, status] of [
      [ids.dependentTaskId, 'dependent', 'OPEN'],
      [ids.doneTaskId, 'done-prerequisite', 'DONE'],
      [ids.openTaskId, 'open-prerequisite', 'OPEN'],
    ] as Array<[string, string, string]>) {
      await client.query(INSERT_TASK, [
        id, `${ids.label}-${title}`, ids.ownerId, ids.projectId, status,
      ]);
    }
    await client.query(
      `UPDATE "task" SET "assignee_id" = $2::uuid WHERE "id" = $1::uuid`,
      [ids.dependentTaskId, ids.workspaceId],
    );
    await establishProjectContractWithPgClientForTest(client, ids.ownerId, ids.projectId, ids.label);
    await client.query('COMMIT');
  } catch (e) {
    await client.query('ROLLBACK').catch(() => undefined);
    throw e;
  }
}

/** The admission fact the commit-time check keeps true. */
export const COUNT_INCOMPLETE_PREREQUISITES = `
  SELECT count(*)::int AS "incomplete" FROM "task_dependency" d
    JOIN "task" prerequisite ON prerequisite."id" = d."depends_on_task_id"
   WHERE d."task_id" = $1::uuid
     AND prerequisite."owner_id" = $2::uuid
     AND prerequisite."status"::text <> 'DONE'`;

/**
 * `TasksService.addDependency`: the owner graph mutex, then the edge. The mutex is `lockOwnerTaskGraph`'s two
 * statements, in order: the user row (rank 10), then the `account` row every owner key checks (rank 12).
 */
export const LOCK_OWNER_GRAPH = [
  'SELECT "id" FROM "user" WHERE "id" = $1::uuid FOR NO KEY UPDATE',
  'SELECT "id" FROM "account" WHERE "id" = $1::uuid FOR UPDATE',
];
export const INSERT_EDGE = `
  INSERT INTO "task_dependency" ("id", "task_id", "depends_on_task_id")
  VALUES (gen_random_uuid(), $1::uuid, $2::uuid)`;
export const DELETE_EDGE =
  'DELETE FROM "task_dependency" WHERE "task_id" = $1::uuid AND "depends_on_task_id" = $2::uuid';

/**
 * A Coordinator-started Session insert. `session_dispatch_dependency_check` verifies it at COMMIT.
 */
export const INSERT_COORDINATOR_SESSION = `
  INSERT INTO "session" ("id", "title", "prompt", "turn_state", "provider", "provider_builtin",
    "uses_runtime_default_model", "source", "creator_id", "owner_id", "task_id", "workspace_id",
    "assigned_runner_id", "dispatch_origin", "run_source", "resolution",
    "snapshot_frozen_at", "updated_at")
  VALUES ($1::uuid, 'dispatch', 'dispatch', 'QUEUED', 'claude', true, true, 'user',
    $2::uuid, $2::uuid, $3::uuid, $4::uuid, $5::uuid,
    'PROJECT_COORDINATOR', 'PROJECT_COORDINATOR', '{"v": 1}'::jsonb,
    CURRENT_TIMESTAMP, CURRENT_TIMESTAMP)`;

export async function liveSessionCount(client: Client, taskId: string): Promise<number> {
  const { rows } = await client.query<{ n: string }>(
    `SELECT count(*)::text AS n FROM "session"
      WHERE "task_id" = $1::uuid AND "deleted_at" IS NULL`,
    [taskId],
  );
  return Number(rows[0].n);
}
