import { Fragment, useState, type ReactNode } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { DndContext, KeyboardSensor, PointerSensor, closestCenter, useSensor, useSensors, type DragEndEvent } from '@dnd-kit/core';
import { SortableContext, arrayMove, sortableKeyboardCoordinates, useSortable, verticalListSortingStrategy } from '@dnd-kit/sortable';
import { CSS } from '@dnd-kit/utilities';
import {
  ArrowDownOutlined, ArrowUpOutlined, CheckOutlined, DeleteOutlined, DownOutlined, EditOutlined, EllipsisOutlined,
  ExperimentOutlined, HistoryOutlined, HolderOutlined, LockOutlined, PauseCircleOutlined, PlusOutlined, RightOutlined,
  StopOutlined, UndoOutlined, UnlockOutlined, WarningOutlined,
} from '@ant-design/icons';
import {
  toUuid, type ModelTierAdaptiveState, type ModelTierAdaptiveUpdate, type ModelTierOffered, type ModelTiersResponse,
  type ModelTierTableRow, type ModelTierWrite, type SubagentSize,
} from '@orbit/shared';
import { api } from '../api';
import { ModelTierHistory, modelTierHistoryQuery } from '../components/ModelTierHistory';
import { modelTiersQuery, useRowAction } from '../components/modelTierActions';
import { SettingsCard, SettingsHeader, SettingsRow, SettingsSection } from '../components/settings';
import { Button } from '../components/ui/Button';
import { Checkbox } from '../components/ui/Checkbox';
import { useConfirm } from '../components/ui/ConfirmDialog';
import { Dialog } from '../components/ui/Dialog';
import { Input } from '../components/ui/Input';
import { Menu } from '../components/ui/Menu';
import { MultiSelect } from '../components/ui/MultiSelect';
import { Select } from '../components/ui/Select';
import { Spinner } from '../components/ui/Spinner';
import { Switch } from '../components/ui/Switch';
import { TableFrame } from '../components/ui/Table';
import {
  benchedText, cellView, checkedText, DEFAULT_EFFORT, dayText, judged, lockedText, markText, needsHistory, SIZES, SWITCHES,
  tierLine, tierMarks, trialText, worseLines, type CellView,
} from '../lib/modelTierAdaptive';
import { meQuery } from '../lib/queries';
import { useLocale } from '../lib/locale';
import { useToast } from '../lib/toast';
import './AdminModelTiersPage.css';

export { modelTiersQuery };

/** The efforts a size may ask for, least first (the apiserver's EFFORT_ORDER). */
const EFFORTS = ['minimal', 'low', 'medium', 'high', 'xhigh', 'max'] as const;

/** When a row was added. Its id is a UUIDv7 (model_tier.id defaults to uuid(7)), whose first 48 bits are the time it
 *  was made; `updatedAt` cannot say, as every reorder moves it. Null for an id of another version. */
function addedAt(id: string): string | null {
  try {
    const hex = toUuid(id).replace(/-/g, '');
    return hex[12] === '7' ? new Date(parseInt(hex.slice(0, 12), 16)).toISOString() : null;
  } catch {
    return null;
  }
}

/** "openai.com/…": where a row came from, short enough for its cell. */
function sourceText(url: string): string {
  try {
    const parsed = new URL(url);
    return parsed.pathname.length > 1 || parsed.search ? `${parsed.host}/…` : parsed.host;
  } catch {
    return url;
  }
}

interface Draft {
  /** null: a new row. */
  id: string | null;
  name: string;
  ids: string[];
  tiers: Partial<Record<SubagentSize, string>>;
  measuredOn: string | null;
}

const draftOf = (row: ModelTierTableRow): Draft => ({
  id: row.id,
  name: row.name,
  ids: [...row.ids],
  tiers: { ...row.tiers },
  measuredOn: row.measuredOn,
});
const newDraft = (ids: string[] = []): Draft => ({ id: null, name: '', ids, tiers: {}, measuredOn: null });

/**
 * Admin → Model tiers (docs/mocks/model-tier-table/admin.html, parts 1-2, and docs/mocks/model-tier-adaptive): the
 * server-wide table routing picks a model for each size from. Rows are dragged into order (within a size, higher goes
 * first), each edited or deleted from its ⋯; On this server now lists every model id offered today with the row it
 * uses, and offers to add one as a model of its own. With the adaptive tiers the page holds their three switches and
 * a line for each tier, each row shows its cells' standings and the marks of automatic changes, and a row is locked,
 * undone, put back and its history read from it.
 */
export function AdminModelTiersPage() {
  const { t } = useLocale();
  const tiers = useQuery(modelTiersQuery());
  const [draft, setDraft] = useState<Draft | null>(null);
  return (
    <div className="settings-page settings-page--wide model-tiers-page">
      <SettingsHeader
        title={t('admin.navModelTiers')}
        description={t('admin.modelTiersDesc')}
        action={
          <Button variant="primary" icon={<PlusOutlined />} onClick={() => setDraft(newDraft())}>
            {t('admin.modelTiersAddModel')}
          </Button>
        }
      />
      {tiers.isPending ? (
        <Spinner />
      ) : tiers.isError ? (
        <p className="admin-signin-error" role="alert">
          {t('admin.modelTiersLoadError', { error: tiers.error.message })}
        </p>
      ) : (
        <>
          <Adaptive rows={tiers.data.rows} adaptive={tiers.data.adaptive} />
          <Models rows={tiers.data.rows} adaptive={tiers.data.adaptive} onEdit={(row) => setDraft(draftOf(row))} />
          <OnServer offered={tiers.data.onServer} onAdd={(model) => setDraft(newDraft([model]))} />
        </>
      )}
      {draft && <ModelDialog draft={draft} onClose={() => setDraft(null)} />}
    </div>
  );
}

/** The three switches (§7.1) and a line for each tier: whether it is explored, and what is being tried there. */
function Adaptive({ rows, adaptive }: { rows: ModelTierTableRow[]; adaptive: ModelTierAdaptiveState }) {
  const { t } = useLocale();
  const qc = useQueryClient();
  const message = useToast();
  const key = modelTiersQuery().queryKey;
  const flip = useMutation({
    mutationFn: (change: ModelTierAdaptiveUpdate) => api<ModelTierAdaptiveState>('/admin/model-tiers/adaptive', { method: 'PATCH', body: change }),
    onMutate: async (change) => {
      await qc.cancelQueries({ queryKey: key });
      const previous = qc.getQueryData<ModelTiersResponse>(key);
      if (previous) qc.setQueryData<ModelTiersResponse>(key, { ...previous, adaptive: { ...previous.adaptive, ...change } });
      return { previous };
    },
    onSuccess: (_state, change) => {
      const entry = SWITCHES.find((s) => s.key in change)!;
      const on = change[entry.key] === true;
      const title = t(entry.titleKey);
      message.success(
        on ? t('admin.modelTiersSwitchOnToast', { title }) : t('admin.modelTiersSwitchOffToast', { title }),
        on ? t(entry.onKey) : t(entry.offKey),
      );
    },
    onError: (e: Error, change, context) => {
      if (context?.previous) qc.setQueryData(key, context.previous);
      const entry = SWITCHES.find((s) => s.key in change)!;
      const title = t(entry.titleKey);
      const cleanError = e.message.replace(/\.$/, '');
      message.error(
        t('admin.modelTiersSwitchErrorTitle', { title }),
        change[entry.key]
          ? t('admin.modelTiersSwitchErrorStillOff', { error: cleanError })
          : t('admin.modelTiersSwitchErrorStillOn', { error: cleanError }),
      );
    },
    onSettled: () => void qc.invalidateQueries({ queryKey: key }),
  });
  return (
    <SettingsSection
      title={t('admin.modelTiersAdaptiveTitle')}
      action={<span className="model-tiers-checked">{checkedText(adaptive, Date.now(), t)}</span>}
    >
      <SettingsCard>
        {SWITCHES.map((entry) => {
          const title = t(entry.titleKey);
          return (
            <SettingsRow
              key={entry.key}
              title={title}
              description={t(entry.descriptionKey)}
              control={
                <Switch
                  aria-label={title}
                  checked={adaptive[entry.key]}
                  loading={flip.isPending && entry.key in (flip.variables ?? {})}
                  disabled={flip.isPending || (entry.key !== 'enabled' && !adaptive.enabled)}
                  onCheckedChange={(on) => flip.mutate({ [entry.key]: on })}
                />
              }
            />
          );
        })}
      </SettingsCard>
      {adaptive.enabled ? (
        <div className="model-tiers-lines">
          {SIZES.map((size) => {
            const line = tierLine(size, rows, adaptive, t);
            return (
              <div className={`model-tiers-line${line.out ? ' model-tiers-line--out' : ''}`} key={size} data-size={size}>
                <b>{line.head}</b>
                <span>{line.trial}</span>
              </div>
            );
          })}
        </div>
      ) : (
        <p className="model-tiers-notice">
          <PauseCircleOutlined aria-hidden />
          <span>{t('admin.modelTiersAdaptiveOffNotice')}</span>
        </p>
      )}
    </SettingsSection>
  );
}

function Models({
  rows,
  adaptive,
  onEdit,
}: {
  rows: ModelTierTableRow[];
  adaptive: ModelTierAdaptiveState;
  onEdit: (row: ModelTierTableRow) => void;
}) {
  const { t, resolved } = useLocale();
  const qc = useQueryClient();
  const message = useToast();
  const [confirm, confirmation] = useConfirm();
  const key = modelTiersQuery().queryKey;
  const admins = useQuery({ queryKey: ['admin', 'users'], queryFn: () => api<Array<{ id: string; name: string; email: string }>>('/admin/users') });
  const [historyOf, setHistoryOf] = useState<string | null>(null);
  const historyRow = rows.find((row) => row.id === historyOf);
  const reorder = useMutation({
    mutationFn: (ids: string[]) => api<ModelTierTableRow[]>('/admin/model-tiers/order', { method: 'PUT', body: { ids } }),
    onMutate: async (ids) => {
      await qc.cancelQueries({ queryKey: key });
      const previous = qc.getQueryData<ModelTiersResponse>(key);
      if (previous) {
        const byId = new Map(previous.rows.map((row) => [row.id, row]));
        qc.setQueryData<ModelTiersResponse>(key, { ...previous, rows: ids.map((id) => byId.get(id)!).filter(Boolean) });
      }
      return { previous };
    },
    onError: (e: Error, _ids, context) => {
      if (context?.previous) qc.setQueryData(key, context.previous);
      message.error(t('admin.modelTiersReorderError'), e.message);
    },
    onSettled: () => void qc.invalidateQueries({ queryKey: key }),
  });
  const remove = useMutation({
    mutationFn: (id: string) => api(`/admin/model-tiers/${id}`, { method: 'DELETE' }),
    onSettled: () => void qc.invalidateQueries({ queryKey: key }),
  });
  const sensors = useSensors(
    useSensor(PointerSensor, { activationConstraint: { distance: 5 } }),
    useSensor(KeyboardSensor, { coordinateGetter: sortableKeyboardCoordinates }),
  );
  const onDragEnd = ({ active, over }: DragEndEvent) => {
    if (!over || active.id === over.id || reorder.isPending) return;
    const from = rows.findIndex((row) => row.id === active.id);
    const to = rows.findIndex((row) => row.id === over.id);
    if (from < 0 || to < 0) return;
    reorder.mutate(arrayMove(rows, from, to).map((row) => row.id));
  };
  const addedBy = (row: ModelTierTableRow) => {
    if (row.addedBy === 'initial') return t('admin.modelTiersAddedByInitial');
    if (row.addedBy === 'schedule') {
      const added = addedAt(row.id);
      return (
        <>
          {t('admin.modelTiersAddedBySchedule')}
          <small>
            {added && dayText(added, resolved)}
            {added && row.sourceUrl && ' · '}
            {row.sourceUrl && (
              <>
                <a href={row.sourceUrl} target="_blank" rel="noreferrer">
                  {sourceText(row.sourceUrl)}
                </a>
              </>
            )}
          </small>
        </>
      );
    }
    const admin = admins.data?.find((user) => user.id === row.addedById);
    return admin ? admin.name || admin.email : t('admin.modelTiersAddedByAdmin');
  };
  const askDelete = (row: ModelTierTableRow) =>
    void confirm({
      title: t('admin.modelTiersDeleteTitle', { name: row.name }),
      description: t('admin.modelTiersDeleteDesc'),
      confirmText: t('common.delete'),
      danger: true,
      onConfirm: () => remove.mutateAsync(row.id),
    });
  return (
    <SettingsSection
      title={t('admin.modelTiersModelsSection')}
      description={adaptive.enabled ? t('admin.modelTiersModelsAdaptiveDesc') : undefined}
    >
      <TableFrame>
        <table className="orbit-table model-tiers-table" aria-label={t('admin.modelTiersModelsSection')}>
          <thead>
            <tr>
              <th scope="col" aria-label={t('admin.modelTiersColOrder')} />
              <th scope="col">{t('admin.modelTiersColModel')}</th>
              {SIZES.map((size) => (
                <th scope="col" key={size}>
                  {size}
                </th>
              ))}
              <th scope="col">{t('admin.modelTiersColIds')}</th>
              <th scope="col">{t('admin.modelTiersColMeasured')}</th>
              <th scope="col">{t('admin.modelTiersColAddedBy')}</th>
              <th scope="col" aria-label={t('common.actions')} />
            </tr>
          </thead>
          {rows.length === 0 ? (
            <tbody>
              <tr className="orbit-table-empty">
                <td colSpan={10}>
                  <div>{t('admin.modelTiersEmptyModels')}</div>
                </td>
              </tr>
            </tbody>
          ) : (
            <DndContext
              sensors={sensors}
              collisionDetection={closestCenter}
              onDragEnd={onDragEnd}
              // Its live region would otherwise be a <div> inside the <table>.
              accessibility={{ container: document.body }}
            >
              <SortableContext items={rows.map((row) => row.id)} strategy={verticalListSortingStrategy}>
                {rows.map((row) => (
                  <ModelRow
                    key={row.id}
                    rows={rows}
                    row={row}
                    adaptive={adaptive}
                    dragDisabled={reorder.isPending}
                    addedBy={addedBy(row)}
                    onEdit={() => onEdit(row)}
                    onDelete={() => askDelete(row)}
                    onHistory={() => setHistoryOf(row.id)}
                  />
                ))}
              </SortableContext>
            </DndContext>
          )}
        </table>
      </TableFrame>
      {confirmation}
      {historyRow && <ModelTierHistory row={historyRow} onClose={() => setHistoryOf(null)} />}
    </SettingsSection>
  );
}

/** One model: its row, then a line for each thing it has to say and, when opened, each cell's standing in words. The
 *  whole of it is one <tbody>, which is what is dragged. */
function ModelRow({
  rows,
  row,
  adaptive,
  dragDisabled,
  addedBy,
  onEdit,
  onDelete,
  onHistory,
}: {
  rows: ModelTierTableRow[];
  row: ModelTierTableRow;
  adaptive: ModelTierAdaptiveState;
  dragDisabled: boolean;
  addedBy: ReactNode;
  onEdit: () => void;
  onDelete: () => void;
  onHistory: () => void;
}) {
  const { t, resolved } = useLocale();
  const { attributes, listeners, setActivatorNodeRef, setNodeRef, transform, transition, isDragging } = useSortable({
    id: row.id,
    disabled: dragDisabled,
  });
  const [open, setOpen] = useState(false);
  const action = useRowAction(row);
  const meId = useQuery(meQuery()).data?.id;
  // The marks of changes older than the newest are named from the row's history.
  const older = useQuery({ ...modelTierHistoryQuery(row.id), enabled: needsHistory(row) });
  const fresh = row.addedBy === 'schedule' && row.measuredOn === null;
  const cells = SIZES.map((size) => ({ size, view: cellView(rows, row, size, adaptive, t, resolved) }));
  const standings = cells.filter(({ view }) => view.standing);
  const benched = row.benchedAt !== null;
  const lines: ReactNode[] = [];
  const press = (label: string, icon: ReactNode, what: 'undo' | 'unlock' | 'put-back') => (
    <Button size="small" icon={icon} loading={action.isPending && action.variables === what} disabled={action.isPending} onClick={() => action.mutate(what)}>
      {label}
    </Button>
  );
  if (row.autoLocked) {
    lines.push(
      <Fragment key="locked">
        <span className="model-tiers-badge model-tiers-badge--locked">
          <LockOutlined aria-hidden />
          {t('admin.modelTiersLockedBadge')}
        </span>
        <span className="model-tiers-note">{lockedText(row, meId, Date.now(), t, resolved)}</span>
        {press(t('admin.modelTiersUnlock'), <UnlockOutlined />, 'unlock')}
      </Fragment>,
    );
  }
  if (benched) {
    lines.push(
      <Fragment key="benched">
        <span className="model-tiers-badge model-tiers-badge--bad">
          <StopOutlined aria-hidden />
          {t('admin.modelTiersBenchedBadge')}
        </span>
        <span className="model-tiers-note">{benchedText(row, t, resolved)}</span>
        {press(t('admin.modelTiersPutBack'), <UndoOutlined />, 'put-back')}
      </Fragment>,
    );
  }
  for (const mark of tierMarks(row, older.data ?? [])) {
    const newest = mark.event.id === row.adjustment?.id;
    lines.push(
      <Fragment key={`mark-${mark.size}`}>
        {mark.kind === 'added' ? (
          <span className="model-tiers-badge model-tiers-badge--added">
            <ArrowUpOutlined aria-hidden />
            {mark.size} · {markText(mark, t)}
          </span>
        ) : (
          <span className="model-tiers-badge model-tiers-badge--removed">
            <s>{mark.size}</s>· {markText(mark, t)}
          </span>
        )}
        <span className="model-tiers-note">
          {dayText(mark.event.createdAt, resolved)}
          {!newest && row.canUndo && t('admin.modelTiersChangeByEditing')}
        </span>
        {newest && row.canUndo && press(t('common.undo'), <UndoOutlined />, 'undo')}
      </Fragment>,
    );
  }
  if (adaptive.enabled && row.trial) {
    const trial = trialText(row, t, resolved);
    lines.push(
      <Fragment key="trial">
        <span className="model-tiers-badge model-tiers-badge--trial">
          <ExperimentOutlined aria-hidden />
          {trial.badge}
        </span>
        <span className="model-tiers-note">{trial.note}</span>
      </Fragment>,
    );
  }
  if (judged(row, adaptive)) {
    for (const line of worseLines(row, t)) {
      lines.push(
        <Fragment key={`worse-${line.size}`}>
          <span className="model-tiers-badge model-tiers-badge--bad">
            <ArrowDownOutlined aria-hidden />
            {line.badge}
          </span>
          <span className="model-tiers-note">{line.note}</span>
        </Fragment>,
      );
    }
  }
  const opened = open && standings.length > 0;
  const lock = () => action.mutate(row.autoLocked ? 'unlock' : 'lock');
  return (
    <tbody
      ref={setNodeRef}
      data-id={row.id}
      className={[
        'model-tiers-group',
        fresh && 'model-tiers-row--new',
        benched && 'model-tiers-row--benched',
        isDragging && 'model-tiers-row--dragging',
      ].filter(Boolean).join(' ')}
      style={{ transform: CSS.Translate.toString(transform), transition }}
    >
      <tr className={`model-tiers-main${lines.length > 0 || opened ? ' model-tiers-main--sub' : ''}`}>
        <td className="model-tiers-handle-cell">
          <button
            type="button"
            ref={setActivatorNodeRef}
            className="model-tiers-handle"
            aria-label={t('common.reorderItem', { name: row.name })}
            {...attributes}
            {...listeners}
          >
            <HolderOutlined />
          </button>
        </td>
        <td className="model-tiers-name">
          <div className="model-tiers-name-line">
            <button
              type="button"
              className="model-tiers-fold"
              aria-label={opened ? t('admin.modelTiersHideStandings', { name: row.name }) : t('admin.modelTiersShowStandings', { name: row.name })}
              aria-expanded={opened}
              disabled={standings.length === 0}
              onClick={() => setOpen(!open)}
            >
              {opened ? <DownOutlined aria-hidden /> : <RightOutlined aria-hidden />}
            </button>
            <span className="model-tiers-name-text">{row.name}</span>
          </div>
        </td>
        {cells.map(({ size, view }) => (
          <TierCell key={size} size={size} view={view} />
        ))}
        <td>
          <div className="model-tiers-ids">
            {row.ids.map((id) => (
              <span className="model-tiers-chip model-tiers-chip--mono" key={id}>
                {id}
              </span>
            ))}
          </div>
        </td>
        <td className="model-tiers-muted model-tiers-measured-cell">
          {row.measuredOn ? dayText(row.measuredOn, resolved) : row.addedBy === 'initial' ? '—' : t('admin.modelTiersNotMeasured')}
        </td>
        <td className="model-tiers-muted model-tiers-source">{addedBy}</td>
        <td className="model-tiers-more">
          <Button
            size="small"
            variant="text"
            className={row.autoLocked ? 'model-tiers-lock-on' : undefined}
            icon={row.autoLocked ? <LockOutlined /> : <UnlockOutlined />}
            aria-label={row.autoLocked ? t('admin.modelTiersUnlockNamed', { name: row.name }) : t('admin.modelTiersLockNamed', { name: row.name })}
            disabled={action.isPending}
            onClick={lock}
          />
          <Button size="small" variant="text" icon={<HistoryOutlined />} aria-label={t('admin.modelTiersHistoryNamed', { name: row.name })} onClick={onHistory} />
          <Menu
            align="end"
            items={[
              { key: 'edit', label: t('common.edit'), icon: <EditOutlined />, onSelect: onEdit },
              { key: 'lock', label: row.autoLocked ? t('admin.modelTiersUnlock') : t('admin.modelTiersLock'), icon: row.autoLocked ? <UnlockOutlined /> : <LockOutlined />, onSelect: lock },
              { key: 'history', label: t('admin.modelTiersHistory'), icon: <HistoryOutlined />, onSelect: onHistory },
              { type: 'separator', key: 'separator' },
              { key: 'delete', label: t('common.delete'), icon: <DeleteOutlined />, danger: true, onSelect: onDelete },
            ]}
            trigger={<Button size="small" variant="text" icon={<EllipsisOutlined />} aria-label={t('admin.modelTiersMoreFor', { name: row.name })} />}
          />
        </td>
      </tr>
      {lines.map((line, index) => (
        <tr className="model-tiers-sub" key={index}>
          <td />
          <td colSpan={9}>
            <div className="model-tiers-state">{line}</div>
          </td>
        </tr>
      ))}
      {opened && (
        <tr className="model-tiers-sub">
          <td />
          <td colSpan={9}>
            <dl className="model-tiers-standings" aria-label={t('admin.modelTiersStandingsOf', { name: row.name })}>
              {standings.map(({ size, view }) => (
                <Fragment key={size}>
                  <dt>
                    {size} <span>· {view.effort}</span>
                  </dt>
                  <dd>
                    {view.standing!.say}
                    <small>{view.standing!.more}</small>
                  </dd>
                </Fragment>
              ))}
            </dl>
          </td>
        </tr>
      )}
    </tbody>
  );
}

const STANDING_ICON = { share: CheckOutlined, worse: ArrowDownOutlined, unreached: WarningOutlined } as const;

/** One size of one model: the effort it asks, marked when a trial or the job made it differ, and its standing. */
function TierCell({ size, view }: { size: SubagentSize; view: CellView }) {
  const { t } = useLocale();
  const { effort, flag, standing } = view;
  const kind = size === 'S' || size === 'M' ? 'small' : 'large';
  const tone = !effort ? 'off' : flag === 'removed' || flag === 'trial' ? flag : kind;
  const Glyph = standing?.glyph ? STANDING_ICON[standing.glyph] : null;
  return (
    <td data-size={size}>
      <span
        className={`model-tiers-effort model-tiers-effort--${tone}${flag === 'added' ? ' model-tiers-effort--added' : ''}`}
        title={flag === 'added' ? t('admin.modelTiersAddedByPerfTitle') : flag === 'removed' ? t('admin.modelTiersRemovedByPerfTitle') : undefined}
      >
        {effort ?? '—'}
      </span>
      {standing && (
        <span className={`model-tiers-standing model-tiers-standing--${standing.tone}`} title={standing.say}>
          {Glyph && <Glyph aria-hidden />}
          {standing.short}
        </span>
      )}
      {flag === 'trial' && (
        <span className="model-tiers-standing model-tiers-standing--trial">
          <ExperimentOutlined aria-hidden />
          {t('admin.modelTiersTrialCell')}
        </span>
      )}
    </td>
  );
}

/** Ids that need an admin's eye come first: one inheriting another model's row, then one with no tier at all. */
const offeredRank = (entry: ModelTierOffered): number => (entry.row ? (entry.inherited ? 0 : 2) : 1);

function OnServer({ offered, onAdd }: { offered: ModelTierOffered[]; onAdd: (model: string) => void }) {
  const { t } = useLocale();
  const ordered = [...offered].sort((a, b) => offeredRank(a) - offeredRank(b));
  return (
    <SettingsSection
      title={t('admin.modelTiersOnServerTitle')}
      description={t('admin.modelTiersOnServerDesc')}
    >
      <TableFrame>
        <table className="orbit-table model-tiers-table" aria-label={t('admin.modelTiersOnServerTitle')}>
          <thead>
            <tr>
              <th scope="col">{t('admin.modelTiersColId')}</th>
              <th scope="col">{t('admin.modelTiersColOfferedBy')}</th>
              <th scope="col">{t('admin.modelTiersColUses')}</th>
              <th scope="col" aria-label={t('common.actions')} />
            </tr>
          </thead>
          <tbody>
            {ordered.length === 0 ? (
              <tr className="orbit-table-empty">
                <td colSpan={4}>
                  <div>{t('admin.modelTiersOnServerEmpty')}</div>
                </td>
              </tr>
            ) : (
              ordered.map((entry) => (
                <tr key={entry.model} data-model={entry.model} className={entry.inherited ? 'model-tiers-row--inherits' : undefined}>
                  <td>
                    <span className="model-tiers-chip model-tiers-chip--mono">{entry.model}</span>
                  </td>
                  <td className="model-tiers-muted">{entry.offeredBy.map((by) => by.label).join(', ')}</td>
                  <td>
                    {!entry.row ? (
                      <span className="model-tiers-chip model-tiers-chip--off">{t('admin.modelTiersNoTier')}</span>
                    ) : entry.inherited ? (
                      <span className="model-tiers-chip model-tiers-chip--inherits">{t('admin.modelTiersInherits', { name: entry.row.name })}</span>
                    ) : (
                      <span className="model-tiers-chip model-tiers-chip--own">{entry.row.name}</span>
                    )}
                  </td>
                  <td className="model-tiers-add">
                    {(!entry.row || entry.inherited) && (
                      <Button size="small" onClick={() => onAdd(entry.model)}>
                        {t('admin.modelTiersAddAsModel')}
                      </Button>
                    )}
                  </td>
                </tr>
              ))
            )}
          </tbody>
        </table>
      </TableFrame>
    </SettingsSection>
  );
}

/** Add model / ⋯ → Edit (admin.html part 2): Name, IDs, the sizes with an effort each, and Measured. */
function ModelDialog({ draft, onClose }: { draft: Draft; onClose: () => void }) {
  const { t } = useLocale();
  const qc = useQueryClient();
  const [name, setName] = useState(draft.name);
  const [ids, setIds] = useState(draft.ids);
  const [typing, setTyping] = useState('');
  const [tiers, setTiers] = useState(draft.tiers);
  const [measuredOn, setMeasuredOn] = useState(draft.measuredOn);
  const save = useMutation({
    mutationFn: () => {
      const body: ModelTierWrite = { name: name.trim(), ids, tiers, measuredOn: measuredOn || null };
      return draft.id
        ? api<ModelTierTableRow>(`/admin/model-tiers/${draft.id}`, { method: 'PATCH', body })
        : api<ModelTierTableRow>('/admin/model-tiers', { method: 'POST', body });
    },
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: modelTiersQuery().queryKey });
      onClose();
    },
  });
  const ready = name.trim() !== '' && ids.length > 0 && Object.keys(tiers).length > 0 && measuredOn !== '';
  const toggle = (size: SubagentSize, on: boolean) =>
    setTiers((current) => {
      const next = { ...current };
      if (on) next[size] = DEFAULT_EFFORT[size];
      else delete next[size];
      return next;
    });
  return (
    <Dialog
      open
      onClose={onClose}
      busy={save.isPending}
      title={draft.id ? t('admin.modelTiersEditModel') : t('admin.modelTiersAddModel')}
      width={560}
      className="model-tiers-dialog"
      footer={
        <>
          <Button onClick={onClose} disabled={save.isPending}>
            {t('common.cancel')}
          </Button>
          <Button variant="primary" loading={save.isPending} disabled={!ready} onClick={() => save.mutate()}>
            {t('common.save')}
          </Button>
        </>
      }
    >
      <div className="model-tiers-field">
        <label htmlFor="model-tier-name">{t('admin.modelTiersFieldName')}</label>
        <Input id="model-tier-name" value={name} onChange={(event) => setName(event.target.value)} />
      </div>
      <div className="model-tiers-field">
        <label htmlFor="model-tier-ids">{t('admin.modelTiersFieldIds')}</label>
        <MultiSelect
          id="model-tier-ids"
          mode="tags"
          className="model-tiers-ids-input"
          options={[]}
          value={ids}
          onValueChange={(next) => {
            setIds(next);
            setTyping('');
          }}
          onSearch={setTyping}
          searchValue={typing}
          tokenSeparators={[',', ' ']}
          open={false}
          showArrow={false}
          placeholder={t('admin.modelTiersFieldIdsPlaceholder')}
          aria-describedby="model-tier-ids-hint"
        />
        <p className="model-tiers-hint" id="model-tier-ids-hint">
          {t('admin.modelTiersFieldIdsHint')}
        </p>
      </div>
      <div className="model-tiers-field" role="group" aria-labelledby="model-tier-sizes">
        <span className="model-tiers-label" id="model-tier-sizes">
          {t('admin.modelTiersFieldSizes')}
        </span>
        <div className="model-tiers-sizes">
          {SIZES.map((size) => {
            const effort = tiers[size];
            return (
              <div className={`model-tiers-size${effort ? ' model-tiers-size--on' : ''}`} key={size} data-size={size}>
                <Checkbox checked={!!effort} onCheckedChange={(on) => toggle(size, on)}>
                  {size}
                </Checkbox>
                <Select
                  size="small"
                  aria-label={t('admin.modelTiersFieldSizeEffort', { size })}
                  disabled={!effort}
                  value={effort ?? DEFAULT_EFFORT[size]}
                  options={EFFORTS.map((value) => ({ value, label: value }))}
                  onValueChange={(value) => value && setTiers((current) => ({ ...current, [size]: value }))}
                />
              </div>
            );
          })}
        </div>
        <p className="model-tiers-hint">{t('admin.modelTiersFieldSizesHint')}</p>
      </div>
      <div className="model-tiers-field">
        <label htmlFor="model-tier-measured">{t('admin.modelTiersFieldMeasured')}</label>
        <div className="model-tiers-measured">
          <Select
            id="model-tier-measured"
            value={measuredOn === null ? 'no' : 'yes'}
            options={[
              { value: 'no', label: t('admin.modelTiersNotMeasured') },
              { value: 'yes', label: t('admin.modelTiersFieldMeasuredOn') },
            ]}
            onValueChange={(value) => setMeasuredOn(value === 'yes' ? (measuredOn ?? new Date().toISOString().slice(0, 10)) : null)}
          />
          {measuredOn !== null && (
            <Input
              type="date"
              aria-label={t('admin.modelTiersFieldMeasuredOn')}
              value={measuredOn}
              onChange={(event) => setMeasuredOn(event.target.value)}
            />
          )}
        </div>
        <p className="model-tiers-hint">{t('admin.modelTiersFieldMeasuredHint')}</p>
      </div>
      {save.isError && (
        <p className="admin-signin-error" role="alert">
          {t('admin.modelTiersSaveError', { error: save.error.message })}
        </p>
      )}
    </Dialog>
  );
}
