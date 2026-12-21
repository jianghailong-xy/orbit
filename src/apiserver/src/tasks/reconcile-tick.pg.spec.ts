/**
 * The reconcile tick's loop metrics (common/background-loop-metrics.ts), against a real PostgreSQL: one tick is
 * counted and timed once, its items are the rows its scans read, a pass that fails makes it a failed tick and no more,
 * and a process that does not hold the sweeps' lock records nothing.
 *
 *   bash scripts/run-pg-spec.sh src/apiserver/src/tasks/reconcile-tick.pg.spec.ts
 *
 * Not destructive: every row belongs to a user this run creates, on the disposable database the script creates.
 */
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { test } from 'node:test';
import type { PrismaClient } from '@prisma/client';
import { Client } from 'pg';

import { loopTicks, resetBackgroundLoopMetrics } from '../common/background-loop-metrics';
import { prismaClientFor } from '../prisma/prisma-client';
import type { PrismaService } from '../prisma/prisma.service';
import {
  assertCoordinatorPgUrlIsIsolated,
  verifyCoordinatorPgIdentity,
} from '../projects/coordinator-pg-test-safety';
import type { ControlPlaneLeader } from '../realtime/control-plane-leader';
import type { RealtimeService } from '../realtime/realtime.service';
import type { SessionsService } from '../sessions/sessions.service';
import { TasksService } from './tasks.service';

const URL = process.env.COORDINATOR_PG_URL;

/** Whatever the service asks of these, it is answered with nothing: they are not what is under test. */
const nothing = new Proxy({}, { get: () => () => undefined });

function ticks() {
  const { count, items, failed } = loopTicks('task_reconcile');
  return { count, items, failed };
}

test('one reconcile tick moves its duration count and its items', { skip: !URL, timeout: 120_000 }, async (t) => {
  assertCoordinatorPgUrlIsIsolated(URL!);
  const sql = new Client({ connectionString: URL!, connectionTimeoutMillis: 5_000 });
  await sql.connect();
  await verifyCoordinatorPgIdentity(sql);
  const db: PrismaClient = prismaClientFor(URL!);
  t.after(async () => {
    await db.$disconnect().catch(() => undefined);
    await sql.end().catch(() => undefined);
  });

  // A list the foreman scan reads as stalled: it opted in, is old enough, has work left, and nothing in it runs.
  const ownerId = randomUUID();
  const workspaceId = randomUUID();
  const listId = randomUUID();
  await db.user.create({ data: { id: ownerId, email: `${ownerId}@reconcile-tick.invalid`, name: 'reconcile', passwordHash: 'x' } });
  await db.workspace.create({ data: { id: workspaceId, ownerId, name: 'reconcile', enabled: true } });
  await db.taskList.create({
    data: {
      id: listId, ownerId, title: 'stalled', foremanWorkspaceId: workspaceId, foremanStallMinutes: 1,
      createdAt: new Date(Date.now() - 10 * 60_000),
    },
  });
  await db.task.create({
    data: {
      title: 'work left', ownerId, listId, creatorType: 'USER', creatorId: ownerId, autoRunWhenReady: false,
      completionCriterion: 'EVIDENCE_JUDGMENT', completionCriterionOverrideReason: 'a fixture of the reconcile tick',
    },
  });

  const errors: string[] = [];
  const service = (): TasksService => {
    const tasks = new TasksService(
      db as unknown as PrismaService, nothing as SessionsService, nothing as RealtimeService,
    );
    (tasks as unknown as { logger: unknown }).logger = {
      log: () => undefined, warn: () => undefined, error: (message: string) => errors.push(message),
    };
    return tasks;
  };

  resetBackgroundLoopMetrics();
  await service().reconcileTick();
  assert.deepEqual(errors, []);
  assert.deepEqual(ticks(), { count: 1, items: 1, failed: 0 }, 'one tick, which read the one stalled list');

  const failing = service();
  failing.deliverMentions = async () => { throw new Error('the database went away'); };
  await failing.reconcileTick();
  assert.deepEqual(errors, ['mention delivery sweep failed: the database went away'], 'logged as it was, and not thrown');
  const after = ticks();
  assert.deepEqual([after.count, after.failed], [2, 1]);

  const follower = service();
  (follower as unknown as { leader: ControlPlaneLeader }).leader = { leads: () => false } as unknown as ControlPlaneLeader;
  await follower.reconcileTick();
  assert.deepEqual(ticks(), after, 'a process that does not hold the lock records no tick');
});
