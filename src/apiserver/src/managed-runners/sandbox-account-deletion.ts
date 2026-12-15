import { ConflictException } from '@nestjs/common';
import type { Prisma, PrismaClient } from '@prisma/client';

import type { SandboxRuntime } from './sandbox-worker';

/**
 * An account's sandboxes when the account is deleted (docs/sandbox-design.md §6, ACCOUNT_DELETED), for the account
 * purge (users/account-purge.ts) and the administrator's delete (users/admin.controller.ts). Two steps, because
 * Kubernetes is never called inside a transaction: `purgeAccountSandboxes` deletes their Pods and volumes, and
 * `deleteAccountSandboxRows`, in the transaction that deletes the user, removes the rows, which the account's foreign
 * key restricts. A row goes only once it names no Pod and no volume: it is all that says whose a volume is, and the
 * sweep never deletes a volume no row holds.
 */

export const ACCOUNT_SANDBOXES_LEFT = 'ACCOUNT_SANDBOXES_LEFT';

/** A sandbox of which only the row is left. */
const ROW_ONLY = { state: { in: ['PURGED', 'FAILED', 'CANCELLED'] }, reservedDiskGiB: 0, podName: null } satisfies Prisma.ManagedSandboxWhereInput;

/**
 * Delete every sandbox of the account, with ACCOUNT_DELETED. Refused, 409 ACCOUNT_SANDBOXES_LEFT, while any of them
 * still names a Pod or a volume: Kubernetes did not delete it, or this process cannot reach it (`runtime` null:
 * managed runners are off or have no sandbox section; or it was made under another deployment).
 */
export async function purgeAccountSandboxes(prisma: PrismaClient, runtime: SandboxRuntime | null | undefined, accountId: string): Promise<void> {
  let failure: string | null = null;
  try {
    await runtime?.lifecycle.deleteAccount(accountId);
  } catch (error) {
    failure = (error as Error).message;
  }
  const left = await prisma.managedSandbox.count({ where: { accountId, NOT: ROW_ONLY } });
  if (left === 0) return;
  const why = failure
    ? `Deleting them failed: ${failure}. Try again.`
    : runtime
      ? 'Their Pods or volumes are not gone yet, or they were made under another deployment. Try again in a minute.'
      : 'This server has no sandbox runtime: switch managed runners on, with the sandbox profile they were made under.';
  throw new ConflictException({
    code: ACCOUNT_SANDBOXES_LEFT,
    message: `The account was not deleted: ${left} of its sandboxes still hold a Pod or a volume. ${why}`,
  });
}

/** The rows of the account's deleted sandboxes (their commands cascade). One that still holds something stays. */
export async function deleteAccountSandboxRows(tx: Prisma.TransactionClient, accountId: string): Promise<number> {
  return (await tx.managedSandbox.deleteMany({ where: { accountId, ...ROW_ONLY } })).count;
}
