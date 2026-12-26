import { useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import {
  ArrowDownOutlined, ArrowUpOutlined, DownOutlined, ExperimentOutlined, LockOutlined, RightOutlined, StopOutlined,
  UndoOutlined, UnlockOutlined, WarningOutlined,
} from '@ant-design/icons';
import type { ModelTierEvent, ModelTierEventKind, ModelTierTableRow } from '@orbit/shared';
import { api } from '../api';
import { useLocale } from '../lib/locale';
import { actorText, dayText, eventNumbers, eventText, eventTiersText, KIND_LABEL, reversalOf } from '../lib/modelTierAdaptive';
import { modelTiersQuery, useRowAction } from './modelTierActions';
import { Button } from './ui/Button';
import { Drawer } from './ui/Drawer';
import { Spinner } from './ui/Spinner';

/** GET /admin/model-tiers/:id/history: a row's entries, newest first. Under the table's key, so an action reads both. */
export const modelTierHistoryQuery = (rowId: string) => ({
  queryKey: [...modelTiersQuery().queryKey, rowId, 'history'] as const,
  queryFn: () => api<ModelTierEvent[]>(`/admin/model-tiers/${rowId}/history`),
});

const KIND_ICON: Record<ModelTierEventKind, typeof LockOutlined> = {
  PROMOTE: ArrowUpOutlined,
  DEMOTE: ArrowDownOutlined,
  BENCH: StopOutlined,
  TRIAL_OPENED: ExperimentOutlined,
  TRIAL_FAILED: ExperimentOutlined,
  TRIAL_NOT_PROVEN: ExperimentOutlined,
  SKIPPED_ENGINES_DISAGREE: WarningOutlined,
  SHOWN_WORSE: ArrowDownOutlined,
  UNDO: UndoOutlined,
  LOCK: LockOutlined,
  UNLOCK: UnlockOutlined,
  PUT_BACK: UndoOutlined,
};

/** History (docs/mocks/model-tier-adaptive, part 4): one row's entries, with the figures each decision used. */
export function ModelTierHistory({ row, onClose }: { row: ModelTierTableRow; onClose: () => void }) {
  const { t } = useLocale();
  const history = useQuery(modelTierHistoryQuery(row.id));
  const action = useRowAction(row);
  return (
    <Drawer open onClose={onClose} title={t('admin.modelTiersHistoryTitle', { name: row.name })} width="min(560px, 100vw)" className="model-tiers-history">
      {history.isPending ? (
        <Spinner />
      ) : history.isError ? (
        <p className="admin-signin-error" role="alert">
          {t('admin.modelTiersHistoryLoadError', { error: history.error.message })}
        </p>
      ) : history.data.length === 0 ? (
        <p className="model-tiers-hint">{t('admin.modelTiersHistoryEmpty')}</p>
      ) : (
        history.data.map((event) => {
          // The one change Undo reverses now; a bench's undo is Put back.
          const reverses = row.canUndo && row.adjustment?.id === event.id;
          return (
            <Entry key={event.id} event={event} history={history.data}>
              {reverses && (
                <Button
                  size="small"
                  icon={<UndoOutlined />}
                  loading={action.isPending}
                  onClick={() => action.mutate(event.kind === 'BENCH' ? 'put-back' : 'undo')}
                >
                  {event.kind === 'BENCH' ? t('admin.modelTiersPutBack') : t('common.undo')}
                </Button>
              )}
            </Entry>
          );
        })
      )}
    </Drawer>
  );
}

function Entry({ event, history, children }: { event: ModelTierEvent; history: ModelTierEvent[]; children: React.ReactNode }) {
  const { t, resolved } = useLocale();
  const [open, setOpen] = useState(false);
  const { labelKey, tone } = KIND_LABEL[event.kind];
  const Icon = KIND_ICON[event.kind];
  const tiers = eventTiersText(event, t);
  const numbers = eventNumbers(event, t, resolved);
  const reversal = reversalOf(event, history);
  return (
    <article className="model-tiers-entry" data-kind={event.kind}>
      <div className="model-tiers-entry-head">
        <span className={`model-tiers-badge model-tiers-badge--${tone}`}>
          <Icon aria-hidden />
          {t(labelKey)}
        </span>
        <time dateTime={event.createdAt}>
          {dayText(event.createdAt, resolved)} · {actorText(event, t)}
        </time>
      </div>
      <p>{eventText(event, history, t, resolved)}</p>
      {tiers && <div className="model-tiers-entry-tiers">{tiers}</div>}
      {children && <div className="model-tiers-entry-action">{children}</div>}
      <div className="model-tiers-entry-foot">
        {event.undoneAt && (
          <span className="model-tiers-note">
            {reversal
              ? t('admin.modelTiersUndoneByOn', { actor: actorText(reversal, t), date: dayText(event.undoneAt, resolved) })
              : t('admin.modelTiersUndoneOn', { date: dayText(event.undoneAt, resolved) })}
          </span>
        )}
        {numbers && (
          <button type="button" className="model-tiers-numbers-toggle" aria-expanded={open} onClick={() => setOpen(!open)}>
            {open ? <DownOutlined aria-hidden /> : <RightOutlined aria-hidden />} {t('admin.modelTiersNumbers')}
          </button>
        )}
      </div>
      {open && numbers && (
        <div className="model-tiers-numbers">
          {numbers.table.length > 0 && (
            <table aria-label={t('admin.modelTiersNumbers')}>
              <thead>
                <tr>
                  <th scope="col" aria-label={t('admin.modelTiersColSide')} />
                  <th scope="col">{t('admin.modelTiersColPassed')}</th>
                  <th scope="col">{t('admin.modelTiersColWeighted')}</th>
                  <th scope="col">{t('admin.modelTiersColEffectiveSize')}</th>
                  <th scope="col">{t('admin.modelTiersColRate')}</th>
                </tr>
              </thead>
              <tbody>
                {numbers.table.map((cells) => (
                  <tr key={cells[0]}>
                    {cells.map((cell, index) => (
                      <td key={index}>{cell}</td>
                    ))}
                  </tr>
                ))}
              </tbody>
            </table>
          )}
          <dl>
            {numbers.facts.map((fact) => (
              <div key={fact.term}>
                <dt>{fact.term}</dt>
                <dd>
                  {fact.lines.map((line) => (
                    <div key={line}>{line}</div>
                  ))}
                </dd>
              </div>
            ))}
          </dl>
        </div>
      )}
    </article>
  );
}
