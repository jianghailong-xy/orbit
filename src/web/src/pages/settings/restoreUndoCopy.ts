import type { ServiceState, ServiceView } from '../../api';

export type RestoreUndoOffer = 'offers' | 'withholds' | 'unknown';

/** Matches the detail ServiceLifecycle stores when the volume is gone. */
export const SERVICE_VOLUME_MISSING_DETAIL = 'The hosted service volume is missing.';

const SETTLED: ServiceState[] = ['RUNNING', 'STOPPED', 'FAILED', 'CRASH_LOOP'];

/** Undo wording for the panel (no cluster call): settled apps offer undo unless the row says the volume is gone. */
export function restoreUndoOfferFromService(service: Pick<ServiceView, 'healthDetail' | 'state'>): RestoreUndoOffer {
  if (service.healthDetail === SERVICE_VOLUME_MISSING_DETAIL) return 'withholds';
  if (SETTLED.includes(service.state)) return 'offers';
  return 'unknown';
}

export function restoreUndoDescription(offer: RestoreUndoOffer, action: 'restore' | 'undo'): string {
  const offline = action === 'restore' ? 'The app is offline while it restores.' : 'The app is offline while this runs.';
  if (offer === 'offers') {
    return action === 'restore'
      ? `${offline} Orbit saves the current data first, so you can undo this for 7 days.`
      : `${offline} Orbit saves the current data first, so you can undo this too for 7 days.`;
  }
  if (offer === 'withholds') {
    return action === 'restore'
      ? `${offline} There is no current data to save, so this restore cannot be undone.`
      : `${offline} There is no current data to save, so this undo cannot be reversed.`;
  }
  return offline;
}
