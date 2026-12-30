import type { ManagedService } from '@prisma/client';

import type { ServiceLifecycle } from './service-lifecycle';

/** What the API and the restore dialog use when describing a pre-restore copy for undo. */
export type RestoreUndoOffer = 'offers' | 'withholds' | 'unknown';

/** Stored on the row when recovery has established the volume is gone (ServiceLifecycle). */
export const SERVICE_VOLUME_MISSING_DETAIL = 'The hosted service volume is missing.';

/** Decides undo copy wording when the owner opens the backups list; one cluster read at most. */
export async function restoreUndoOffer(lifecycle: ServiceLifecycle, row: ManagedService): Promise<RestoreUndoOffer> {
  if (row.healthDetail === SERVICE_VOLUME_MISSING_DETAIL) return 'withholds';
  try {
    const claim = await lifecycle.claim(row);
    return claim ? 'offers' : 'withholds';
  } catch {
    return 'unknown';
  }
}
