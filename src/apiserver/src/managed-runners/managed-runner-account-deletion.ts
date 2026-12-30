import { ConflictException } from '@nestjs/common';
import { Prisma, type PrismaClient } from '@prisma/client';

import type { ManagedRunnerManager } from './managed-runner-manager';
import type { ManagedRunnerRuntime } from './managed-runner-runtime';

/**
 * An account's Cloud Machines when the account is purged (users/account-purge.ts), in two steps as its sandboxes
 * (sandbox-account-deletion.ts): `purgeAccountMachines` deletes each one's data volume, which calls Kubernetes or a
 * Docker host and so is outside any transaction, and `deleteAccountMachineRows`, in the transaction that erases the
 * account, removes the rows. A row goes only once it holds no volume: it is all that says whose a volume is.
 */

export const ACCOUNT_MACHINES_LEFT = 'ACCOUNT_MACHINES_LEFT';

/** A mapping with no volume: deleted, or never admitted, so none was ever made for it. */
const NO_VOLUME = Prisma.sql`(management_state = 'DELETED' OR (reservation IS NULL AND pvc_uid IS NULL))`;

/** The manager that drives this mapping's machine, or none: its host or environment is not in this process's profile. */
function managerOf(runtime: ManagedRunnerRuntime | null | undefined, at: { backend: string; clusterKey: string; namespace: string }): ManagedRunnerManager | undefined {
  if (!runtime?.available) return undefined;
  return (runtime.hosts?.map((host) => host.manager) ?? [runtime.manager]).find(({ backend }) =>
    backend.name === at.backend && backend.location.clusterKey === at.clusterKey && backend.location.namespace === at.namespace);
}

/**
 * Delete the data volume of every machine of the account. Refused, 409 ACCOUNT_MACHINES_LEFT, while one still has its
 * volume: its machine is not proven stopped, the cluster or host has not deleted it yet or refuses to, or this process
 * does not run it. The account is then kept as it is, and the next pass asks again.
 */
export async function purgeAccountMachines(prisma: PrismaClient, runtime: ManagedRunnerRuntime | null | undefined, ownerId: string): Promise<void> {
  const left = await prisma.$queryRaw<Array<{ id: string; backend: string; clusterKey: string; namespace: string }>>`
    SELECT id, backend, cluster_key AS "clusterKey", namespace FROM managed_runner
     WHERE owner_id = ${ownerId}::uuid AND NOT ${NO_VOLUME} ORDER BY seat`;
  const reasons: string[] = [];
  for (const machine of left) {
    try {
      const waiting = await (managerOf(runtime, machine)?.deleteForClosedAccount(machine.id) ?? 'this server does not run the cluster or host it is on');
      if (waiting) reasons.push(waiting);
    } catch (error) {
      reasons.push((error as Error).message);
    }
  }
  if (reasons.length === 0) return;
  throw new ConflictException({
    code: ACCOUNT_MACHINES_LEFT,
    message: `The account was not deleted: ${reasons.length} of its Cloud Machines still has its disk. ${reasons.join('; ')}. Try again in a minute.`,
  });
}

/** The rows of the account's deleted machines. One that still has its volume stays, and so its runner, which it restricts. */
export function deleteAccountMachineRows(tx: Prisma.TransactionClient, ownerId: string): Promise<number> {
  return tx.$executeRaw`DELETE FROM managed_runner WHERE owner_id = ${ownerId}::uuid AND ${NO_VOLUME}`;
}
