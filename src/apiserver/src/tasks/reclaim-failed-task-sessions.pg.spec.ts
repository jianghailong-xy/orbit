import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import test from 'node:test';
import { TaskStatus } from '@orbit/shared';
import { Client } from 'pg';
import { prismaClientFor } from '../prisma/prisma-client';
import type { PrismaService } from '../prisma/prisma.service';
import { assertCoordinatorPgUrlIsIsolated, verifyCoordinatorPgIdentity } from '../projects/coordinator-pg-test-safety';
import { assertFailedRunFiled, seedFailedTaskRun } from '../test-support/failed-task-run';
import { TasksService } from './tasks.service';

const url = process.env.COORDINATOR_PG_URL;

test('task cancellation and deletion file only open released failed work, before deletion detaches the runs',
  { skip: !url }, async (t) => {
    assertCoordinatorPgUrlIsIsolated(url);
    const db = prismaClientFor(url!);
    const sql = new Client({ connectionString: url });
    await sql.connect();
    t.after(async () => {
      await db.$disconnect();
      await sql.end();
    });
    await verifyCoordinatorPgIdentity(sql);

    const ownerId = randomUUID();
    await db.user.create({
      data: { id: ownerId, email: `${ownerId}@test.invalid`, name: 'Owner', passwordHash: 'unused' },
    });
    const { id: workspaceId } = await db.workspace.create({
      data: { ownerId, name: 'Workspace' },
    });
    const published: string[] = [];
    const tasks = new TasksService(db as unknown as PrismaService, { cancel: async () => {} } as never, {
      publishForUser: () => {},
      publishTaskChanged: () => {},
      publishSessionUpdated: (id: string) => published.push(id),
    } as never);

    for (const action of ['cancel', 'delete'] as const) {
      await t.test(action, async () => {
        const { id: taskId } = await db.task.create({
          data: { ownerId, title: action, creatorType: 'USER', creatorId: ownerId, completionCriterion: 'EVIDENCE_JUDGMENT', autoRunWhenReady: false },
        });
        const task = { ownerId, workspaceId, taskId };
        const failed = await seedFailedTaskRun(db, task);
        const controls = await Promise.all([
          seedFailedTaskRun(db, task, { finishedAt: null }),
          seedFailedTaskRun(db, task, { retryAt: new Date(Date.now() + 60_000) }),
          seedFailedTaskRun(db, task, { lastTurnOutcome: 'ANSWERED', endReason: 'task_done', startedAt: new Date() }),
          seedFailedTaskRun(db, task, { startsTaskWork: false }),
        ]);
        const turn = await db.conversationTurn.create({
          data: { sessionId: failed, seq: 1, clientTurnId: randomUUID(), kind: 'message', content: 'Retained transcript' },
        });

        published.length = 0;
        if (action === 'cancel') {
          const updated = await tasks.update(ownerId, taskId, { status: TaskStatus.CANCELLED });
          assert.equal(updated.status, TaskStatus.CANCELLED);
        } else {
          await tasks.remove(ownerId, taskId);
          assert.equal(await db.task.findUnique({ where: { id: taskId } }), null);
          const row = await db.session.findUniqueOrThrow({ where: { id: failed } });
          assert.equal(row.taskId, null);
        }

        await assertFailedRunFiled(db, failed);
        assert.deepEqual(published, [failed]);
        assert.equal((await db.conversationTurn.findUniqueOrThrow({ where: { id: turn.id } })).content, 'Retained transcript');
        for (const id of controls) {
          const row = await db.session.findUniqueOrThrow({ where: { id } });
          assert.equal(row.completedAt, null);
          assert.equal(row.archivedAt, null);
        }
      });
    }
  });
