import { ConflictException } from '@nestjs/common';
import type { Prisma, PrismaClient } from '@prisma/client';

import type { ServiceDomains } from './service-domains';
import type { ServiceLifecycle } from './service-lifecycle';

const PURGED = { state: 'DELETED', deletedAt: { not: null }, podName: null, reservedDiskGiB: 0 } satisfies Prisma.ManagedServiceWhereInput;

/** Keep ownership rows until the drain, PVC deletion and Cloudflare custom hostname deletion have been observed. */
export async function purgeAccountServices(
  db: PrismaClient,
  lifecycle: ServiceLifecycle | null | undefined,
  accountId: string,
  domains?: ServiceDomains | null,
): Promise<void> {
  try {
    await lifecycle?.deleteAccount(accountId);
  } catch {
    // The durable stop intent, when written, is also picked up by the sweep.
  }
  try {
    await domains?.cleanupForAccountDeletion(accountId);
  } catch {
    // Pending Cloudflare deletions remain recorded on managed_service_domain and are retried by the sweep.
  }
  const [unpurgedServices, pendingCloudflare] = await Promise.all([
    db.managedService.count({ where: { accountId, NOT: PURGED } }),
    db.managedServiceDomain.count({
      where: {
        service: { accountId },
        OR: [
          { cloudflareId: { not: null } },
          { retiringCloudflareIds: { isEmpty: false } },
        ],
      },
    }),
  ]);
  if (unpurgedServices || pendingCloudflare) {
    throw new ConflictException({
      code: 'ACCOUNT_SERVICES_LEFT',
      message: pendingCloudflare
        ? 'Hosted service custom domains are still being removed from Cloudflare. Retry account deletion shortly.'
        : lifecycle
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
