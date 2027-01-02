import type { ServiceState, ServiceView } from '../../api';
import { englishTranslator, type Translator } from '../../lib/locale';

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

export function restoreUndoDescription(
  offer: RestoreUndoOffer,
  action: 'restore' | 'undo',
  t: Translator['t'] = englishTranslator.t,
): string {
  if (offer === 'offers') {
    return t(action === 'restore' ? 'settings.servicesRestoreUndoOffers' : 'settings.servicesUndoUndoOffers');
  }
  if (offer === 'withholds') {
    return t(action === 'restore' ? 'settings.servicesRestoreUndoWithholds' : 'settings.servicesUndoUndoWithholds');
  }
  return t(action === 'restore' ? 'settings.servicesRestoreOffline' : 'settings.servicesUndoOffline');
}
