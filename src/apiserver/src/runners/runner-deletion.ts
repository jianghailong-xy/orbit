import { Logger, NotFoundException } from '@nestjs/common';
import { Prisma } from '@prisma/client';

import { loggedRetry, withTransactionRetry } from '../common/transaction-retry';
import { refuseManagedRunnerDeletion } from '../managed-runners/managed-runner-delete';
import type { PrismaService } from '../prisma/prisma.service';
import { repointWorkspace } from '../workspaces/workspace-machine';
import { answersForRunner, type AuditActor, recordForTeam } from '../accounts/team-audit';
import { recordTakenBack } from './added-runners.service';

const logger = new Logger('RunnerDeletion');

/**
 * Release N: do not let the legacy runner FK cascade into GitHub workspaces. Without `by` the runner removes itself.
 */
export async function deleteRunnerWithWorkspaces(
  prisma: PrismaService, id: string, ownerId?: string, by: string | AuditActor | undefined = ownerId,
): Promise<void> {
  // The serializable snapshot prevents a concurrent FK reference from slipping into the legacy CASCADE.
  await withTransactionRetry(prisma, async (tx) => {
    if (ownerId !== undefined && !await tx.runner.findFirst({ where: { id, ownerId }, select: { id: true } })) {
      throw new NotFoundException('runner not found');
    }
    await refuseManagedRunnerDeletion(tx, id);

    // The teams it is added to (13), whose rows go with it, before their workspaces.
    const added = await tx.$queryRaw<Array<{ accountId: string; personId: string }>>`
      SELECT account_id AS "accountId", person_id AS "personId" FROM added_runner WHERE runner_id = ${id}::uuid ORDER BY account_id FOR UPDATE`;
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
    for (const workspaceId of githubIds) await repointWorkspace(tx, workspaceId);
    const gone = await tx.runner.findUnique({ where: { id }, select: { ownerId: true, name: true, displayName: true } });
    // Its own person's going from the teams it was added to, and the team's own where it was one of those.
    if (added.length > 0) await recordTakenBack(tx, typeof by === 'string' ? by : by?.actorId ?? null, added.map((row) => ({ ...row, runnerId: id })), !by);
    if (gone) {
      const name = gone.displayName || gone.name;
      await recordForTeam(tx, gone.ownerId, by ?? (() => answersForRunner(tx, { id, ownerId: gone.ownerId, name })), 'team.runner_removed', { runnerId: id, name });
    }
    await tx.runner.delete({ where: { id } });
  }, loggedRetry(logger, 'runner.deleteWithWorkspaces', { transaction: { isolationLevel: Prisma.TransactionIsolationLevel.Serializable } }));
}
