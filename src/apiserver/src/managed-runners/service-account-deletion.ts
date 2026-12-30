import { ConflictException } from '@nestjs/common';
import type { Prisma, PrismaClient } from '@prisma/client';

import type { ServiceLifecycle } from './service-lifecycle';

const PURGED = { state: 'DELETED', deletedAt: { not: null }, podName: null, reservedDiskGiB: 0 } satisfies Prisma.ManagedServiceWhereInput;

/** Keep ownership rows until the drain and PVC deletion have been observed. */
export async function purgeAccountServices(db: PrismaClient, lifecycle: ServiceLifecycle | null | undefined, accountId: string): Promise<void> {
  try {
    await lifecycle?.deleteAccount(accountId);
  } catch {
    // The durable stop intent, when written, is also picked up by the sweep.
  }
  if (await db.managedService.count({ where: { accountId, NOT: PURGED } })) {
    throw new ConflictException({
      code: 'ACCOUNT_SERVICES_LEFT',
      message: lifecycle
        ? 'Hosted service resources are still being removed. Retry account deletion shortly.'
        : 'Hosted service resources remain. Restore the services runtime before deleting the account.',
    });
  }
}

export async function deleteAccountServiceRows(tx: Prisma.TransactionClient, accountId: string): Promise<number> {
  // Nothing opens the copies any more. The backup sweep deletes them once the bucket's lock ends.
  await tx.managedServiceBackup.deleteMany({ where: { set: { ownerId: accountId } } });
  await tx.managedServiceBackupSet.updateMany({ where: { ownerId: accountId }, data: { passwordEnc: null, purgeAt: new Date() } });
  return (await tx.managedService.deleteMany({ where: { accountId, ...PURGED } })).count;
}
