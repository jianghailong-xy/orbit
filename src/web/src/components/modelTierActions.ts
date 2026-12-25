import { useMutation, useQueryClient } from '@tanstack/react-query';
import type { ModelTiersResponse, ModelTierTableRow } from '@orbit/shared';
import { api } from '../api';
import { useLocale } from '../lib/locale';
import { listText, sizesOf } from '../lib/modelTierAdaptive';
import { useToast } from '../lib/toast';

/** GET /admin/model-tiers: the table in order, every model id offered now with the row it uses, and the switches. */
export const modelTiersQuery = () => ({
  queryKey: ['admin', 'model-tiers'] as const,
  queryFn: () => api<ModelTiersResponse>('/admin/model-tiers'),
});

export type RowAction = 'undo' | 'lock' | 'unlock' | 'put-back';

/**
 * Undo, Lock, Unlock and Put back on one row (docs/mocks/model-tier-adaptive, part 3): one press, no confirm, answered
 * with a toast. The row the server answers replaces the one on the page at once; the table and the histories are then
 * read again.
 */
export function useRowAction(row: ModelTierTableRow) {
  const { t } = useLocale();
  const qc = useQueryClient();
  const message = useToast();
  const key = modelTiersQuery().queryKey;
  return useMutation({
    mutationFn: (action: RowAction) => api<ModelTierTableRow>(`/admin/model-tiers/${row.id}/${action}`, { method: 'POST' }),
    onSuccess: (after, action) => {
      qc.setQueryData<ModelTiersResponse>(key, (data) => data && { ...data, rows: data.rows.map((r) => (r.id === after.id ? after : r)) });
      if (action === 'lock') {
        message.success(t('admin.modelTiersLockSuccess', { name: after.name }), t('admin.modelTiersLockSuccessDetail'));
      } else if (action === 'unlock') {
        message.success(t('admin.modelTiersUnlockSuccess', { name: after.name }), t('admin.modelTiersUnlockSuccessDetail'));
      } else if (action === 'put-back') {
        message.success(t('admin.modelTiersPutBackSuccess', { name: after.name }), t('admin.modelTiersPutBackSuccessDetail'));
      } else {
        const title = row.adjustment?.kind === 'PROMOTE'
          ? t('admin.modelTiersUndoPromoteSuccess', { name: after.name })
          : t('admin.modelTiersUndoDemoteSuccess', { name: after.name });
        message.success(title, t('admin.modelTiersUndoSuccessDetail', { sizes: listText(sizesOf(after.tiers), t) }));
      }
    },
    onError: (e: Error, action) => {
      const title = action === 'undo'
        ? t('admin.modelTiersUndoError')
        : action === 'put-back'
          ? t('admin.modelTiersPutBackError', { name: row.name })
          : action === 'lock'
            ? t('admin.modelTiersLockError', { name: row.name })
            : t('admin.modelTiersUnlockError', { name: row.name });
      message.error(title, e.message);
    },
    // Not returned: the button stops spinning on the answer, not on the reads after it.
    onSettled: () => void qc.invalidateQueries({ queryKey: key }),
  });
}
