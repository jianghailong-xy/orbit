import assert from 'node:assert/strict';
import type { Prisma, PrismaClient } from '@prisma/client';

export async function seedFailedTaskRun(
  db: PrismaClient,
  task: { ownerId: string; taskId: string; workspaceId: string },
  overrides: Partial<Prisma.SessionUncheckedCreateInput> = {},
): Promise<string> {
  const { id } = await db.session.create({
    data: {
      ownerId: task.ownerId,
      taskId: task.taskId,
      workspaceId: task.workspaceId,
      creatorId: task.ownerId,
      title: 'Prior failed run',
      prompt: 'Keep this transcript',
      engine: 'claude',
      provider: 'claude',
      startsTaskWork: true,
      lastTurnOutcome: 'FAILED',
      finishedAt: new Date(),
      ...overrides,
    },
    select: { id: true },
  });
  return id;
}

export async function assertFailedRunFiled(db: PrismaClient, id: string): Promise<void> {
  const row = await db.session.findUniqueOrThrow({
    where: { id },
    select: { completedAt: true, archivedAt: true, deletedAt: true, endReason: true, lastTurnOutcome: true },
  });
  assert.ok(row.completedAt, 'failed run should be in Completed');
  assert.deepEqual(row.archivedAt, row.completedAt);
  assert.equal(row.deletedAt, null);
  assert.equal(row.endReason, null);
  assert.equal(row.lastTurnOutcome, 'FAILED');
}
