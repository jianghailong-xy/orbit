import { Logger, NotFoundException } from '@nestjs/common';
import { Prisma } from '@prisma/client';

import { loggedRetry, withTransactionRetry } from '../common/transaction-retry';
import { refuseManagedRunnerDeletion } from '../managed-runners/managed-runner-delete';
import type { PrismaService } from '../prisma/prisma.service';

const logger = new Logger('RunnerDeletion');

/** Release N: do not let the legacy runner FK cascade into GitHub workspaces. */
export async function deleteRunnerWithWorkspaces(prisma: PrismaService, id: string, ownerId?: string): Promise<void> {
  // The serializable snapshot prevents a concurrent FK reference from slipping into the legacy CASCADE.
  await withTransactionRetry(prisma, async (tx) => {
    if (ownerId !== undefined && !await tx.runner.findFirst({ where: { id, ownerId }, select: { id: true } })) {
      throw new NotFoundException('runner not found');
    }
    await refuseManagedRunnerDeletion(tx, id);

    // Workspace (15) before workspace_machine (18), including rows a local-folder delete
    // will cascade into. Both sets are locked in id order before deletes reach sessions.
    const workspaces = await tx.$queryRaw<Array<{ id: string; source: 'MACHINE' | 'GITHUB' }>>`
      SELECT w.id, w.source FROM workspace w
      WHERE w.runner_id = ${id}::uuid OR (w.source = 'GITHUB' AND EXISTS (
        SELECT 1 FROM workspace_machine m WHERE m.workspace_id = w.id AND m.runner_id = ${id}::uuid
      ))
      ORDER BY w.id FOR UPDATE OF w`;
    const workspaceIds = workspaces.map((w) => w.id);
    await tx.$queryRaw`
      SELECT id FROM workspace_machine
      WHERE workspace_id = ANY(${workspaceIds}::uuid[])
      ORDER BY id FOR UPDATE`;

    const localIds = workspaces.filter((w) => w.source === 'MACHINE').map((w) => w.id);
    const githubIds = workspaces.filter((w) => w.source === 'GITHUB').map((w) => w.id);
    await tx.workspace.deleteMany({ where: { id: { in: localIds } } });
    await tx.workspaceMachine.deleteMany({ where: { workspaceId: { in: githubIds }, runnerId: id } });
    for (const workspaceId of githubIds) {
      const next = await tx.workspaceMachine.findFirst({
        where: { workspaceId, deletedAt: null },
        orderBy: [{ position: 'asc' }, { id: 'asc' }],
      });
      await tx.workspace.update({
        where: { id: workspaceId },
        data: {
          runnerId: next?.runnerId ?? null,
          workDir: next?.workDir ?? null,
          autoCreateWorkDir: next?.autoCreateWorkDir ?? false,
          autoInitGit: next?.autoInitGit ?? false,
          cloneState: next?.cloneState ?? null,
          cloneError: next?.cloneError ?? null,
          cloneStartedAt: next?.cloneStartedAt ?? null,
          cloneFinishedAt: next?.cloneFinishedAt ?? null,
          cloneCredential: next?.cloneCredential ?? null,
          workDirExists: next?.workDirExists ?? null,
          workDirIsGit: next?.workDirIsGit ?? null,
          workDirProbedAt: next?.workDirProbedAt ?? null,
          workDirFreeBytes: next?.workDirFreeBytes ?? null,
          workDirTotalBytes: next?.workDirTotalBytes ?? null,
        },
      });
    }
    await tx.runner.delete({ where: { id } });
  }, loggedRetry(logger, 'runner.deleteWithWorkspaces', { transaction: { isolationLevel: Prisma.TransactionIsolationLevel.Serializable } }));
}
