import { useMutation, useQueryClient } from '@tanstack/react-query';
import type { ModelTiersResponse, ModelTierTableRow } from '@orbit/shared';
import { api } from '../api';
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
  const qc = useQueryClient();
  const message = useToast();
  const key = modelTiersQuery().queryKey;
  return useMutation({
    mutationFn: (action: RowAction) => api<ModelTierTableRow>(`/admin/model-tiers/${row.id}/${action}`, { method: 'POST' }),
    onSuccess: (after, action) => {
      qc.setQueryData<ModelTiersResponse>(key, (data) => data && { ...data, rows: data.rows.map((r) => (r.id === after.id ? after : r)) });
      if (action === 'lock') message.success(`Locked ${after.name}`, 'Orbit won’t try or move it until you unlock it.');
      else if (action === 'unlock') message.success(`Unlocked ${after.name}`, 'Orbit judges it again, with the runs gathered meanwhile.');
      else if (action === 'put-back') message.success(`Put back ${after.name}`, 'It is routed again. Orbit counts only new runs and waits 30 days.');
      else {
        const change = row.adjustment?.kind === 'PROMOTE' ? 'the promotion' : 'the demotion';
        message.success(`Undid ${change} of ${after.name}`, `It serves ${listText(sizesOf(after.tiers))} again. Orbit won’t change it for 30 days.`);
      }
    },
    onError: (e: Error, action) => {
      const title = action === 'undo' ? 'Couldn’t undo the change'
        : action === 'put-back' ? `Couldn’t put back ${row.name}`
          : `Couldn’t ${action} ${row.name}`;
      message.error(title, e.message);
    },
    // Not returned: the button stops spinning on the answer, not on the reads after it.
    onSettled: () => void qc.invalidateQueries({ queryKey: key }),
  });
}
