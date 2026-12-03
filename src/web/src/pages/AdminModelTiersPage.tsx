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
  const tiers = useQuery(modelTiersQuery());
  const [draft, setDraft] = useState<Draft | null>(null);
  return (
    <div className="settings-page settings-page--wide model-tiers-page">
      <SettingsHeader
        title="Model tiers"
        description="Which model routing picks for each task size. Within a size, models higher in the list go first. A person’s own tiers in Providers come before this table."
        action={
          <Button variant="primary" icon={<PlusOutlined />} onClick={() => setDraft(newDraft())}>
            Add model
          </Button>
        }
      />
      {tiers.isPending ? (
        <Spinner />
      ) : tiers.isError ? (
        <p className="admin-signin-error" role="alert">
          Couldn’t load the model tiers: {tiers.error.message}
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
      message.success(`${entry.title} is ${on ? 'on' : 'off'}`, on ? entry.on : entry.off);
    },
    onError: (e: Error, change, context) => {
      if (context?.previous) qc.setQueryData(key, context.previous);
      const entry = SWITCHES.find((s) => s.key in change)!;
      message.error(`Couldn’t change ${entry.title}`, `${e.message.replace(/\.$/, '')}. It is still ${change[entry.key] ? 'off' : 'on'}.`);
    },
    onSettled: () => void qc.invalidateQueries({ queryKey: key }),
  });
  return (
    <SettingsSection
      title="Adaptive tiers"
      action={<span className="model-tiers-checked">{checkedText(adaptive, Date.now())}</span>}
    >
      <SettingsCard>
        {SWITCHES.map((entry) => (
          <SettingsRow
            key={entry.key}
            title={entry.title}
            description={entry.description}
            control={
              <Switch
                aria-label={entry.title}
                checked={adaptive[entry.key]}
                loading={flip.isPending && entry.key in (flip.variables ?? {})}
                disabled={flip.isPending || (entry.key !== 'enabled' && !adaptive.enabled)}
                onCheckedChange={(on) => flip.mutate({ [entry.key]: on })}
              />
            }
          />
        ))}
      </SettingsCard>
      {adaptive.enabled ? (
        <div className="model-tiers-lines">
          {SIZES.map((size) => {
            const line = tierLine(size, rows, adaptive);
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
          <span>Adaptive tiers is off. Orbit isn’t judging runs; routing uses the table as it stands.</span>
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
      message.error("Couldn't reorder the models", e.message);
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
    if (row.addedBy === 'initial') return 'Initial table';
    if (row.addedBy === 'schedule') {
      const added = addedAt(row.id);
      return (
        <>
          Daily check
          <small>
            {added && dayText(added)}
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
    return admin ? admin.name || admin.email : 'An admin';
  };
  const askDelete = (row: ModelTierTableRow) =>
    void confirm({
      title: `Delete ${row.name}?`,
      description: 'Routing stops using it at once. Runs already going are not affected.',
      confirmText: 'Delete',
      danger: true,
      onConfirm: () => remove.mutateAsync(row.id),
    });
  return (
    <SettingsSection
      title="Models"
      description={adaptive.enabled ? 'Under each tier: first runs that passed there. A tick holds its own, an arrow is below the other models, “n of 20” still needs runs.' : undefined}
    >
      <TableFrame>
        <table className="orbit-table model-tiers-table" aria-label="Models">
          <thead>
            <tr>
              <th scope="col" aria-label="Order" />
              <th scope="col">Model</th>
              {SIZES.map((size) => (
                <th scope="col" key={size}>
                  {size}
                </th>
              ))}
              <th scope="col">IDs</th>
              <th scope="col">Measured</th>
              <th scope="col">Added by</th>
              <th scope="col" aria-label="Actions" />
            </tr>
          </thead>
          {rows.length === 0 ? (
            <tbody>
              <tr className="orbit-table-empty">
                <td colSpan={10}>
                  <div>No models yet. Routing has no table to pick from.</div>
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
  const cells = SIZES.map((size) => ({ size, view: cellView(rows, row, size, adaptive) }));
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
          Locked
        </span>
        <span className="model-tiers-note">{lockedText(row, meId, Date.now())}</span>
        {press('Unlock', <UnlockOutlined />, 'unlock')}
      </Fragment>,
    );
  }
  if (benched) {
    lines.push(
      <Fragment key="benched">
        <span className="model-tiers-badge model-tiers-badge--bad">
          <StopOutlined aria-hidden />
          Not routed: below the other tier S models
        </span>
        <span className="model-tiers-note">{benchedText(row)}</span>
        {press('Put back', <UndoOutlined />, 'put-back')}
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
            {mark.size} · {markText(mark)}
          </span>
        ) : (
          <span className="model-tiers-badge model-tiers-badge--removed">
            <s>{mark.size}</s>· {markText(mark)}
          </span>
        )}
        <span className="model-tiers-note">
          {dayText(mark.event.createdAt)}
          {!newest && row.canUndo && ' · change it by editing the row’s tiers'}
        </span>
        {newest && row.canUndo && press('Undo', <UndoOutlined />, 'undo')}
      </Fragment>,
    );
  }
  if (adaptive.enabled && row.trial) {
    const trial = trialText(row);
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
    for (const line of worseLines(row)) {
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
            aria-label={`Reorder ${row.name}`}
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
              aria-label={`${opened ? 'Hide' : 'Show'} standings of ${row.name}`}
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
          {row.measuredOn ? dayText(row.measuredOn) : row.addedBy === 'initial' ? '—' : 'Not measured'}
        </td>
        <td className="model-tiers-muted model-tiers-source">{addedBy}</td>
        <td className="model-tiers-more">
          <Button
            size="small"
            variant="text"
            className={row.autoLocked ? 'model-tiers-lock-on' : undefined}
            icon={row.autoLocked ? <LockOutlined /> : <UnlockOutlined />}
            aria-label={`${row.autoLocked ? 'Unlock' : 'Lock'} ${row.name}`}
            disabled={action.isPending}
            onClick={lock}
          />
          <Button size="small" variant="text" icon={<HistoryOutlined />} aria-label={`History of ${row.name}`} onClick={onHistory} />
          <Menu
            align="end"
            items={[
              { key: 'edit', label: 'Edit', icon: <EditOutlined />, onSelect: onEdit },
              { key: 'lock', label: row.autoLocked ? 'Unlock' : 'Lock', icon: row.autoLocked ? <UnlockOutlined /> : <LockOutlined />, onSelect: lock },
              { key: 'history', label: 'History', icon: <HistoryOutlined />, onSelect: onHistory },
              { type: 'separator', key: 'separator' },
              { key: 'delete', label: 'Delete', icon: <DeleteOutlined />, danger: true, onSelect: onDelete },
            ]}
            trigger={<Button size="small" variant="text" icon={<EllipsisOutlined />} aria-label={`More for ${row.name}`} />}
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
            <dl className="model-tiers-standings" aria-label={`Standings of ${row.name}`}>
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
  const { effort, flag, standing } = view;
  const kind = size === 'S' || size === 'M' ? 'small' : 'large';
  const tone = !effort ? 'off' : flag === 'removed' || flag === 'trial' ? flag : kind;
  const Glyph = standing?.glyph ? STANDING_ICON[standing.glyph] : null;
  return (
    <td data-size={size}>
      <span
        className={`model-tiers-effort model-tiers-effort--${tone}${flag === 'added' ? ' model-tiers-effort--added' : ''}`}
        title={flag === 'added' ? 'Added by performance' : flag === 'removed' ? 'Removed by performance' : undefined}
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
          trial
        </span>
      )}
    </td>
  );
}

/** Ids that need an admin's eye come first: one inheriting another model's row, then one with no tier at all. */
const offeredRank = (entry: ModelTierOffered): number => (entry.row ? (entry.inherited ? 0 : 2) : 1);

function OnServer({ offered, onAdd }: { offered: ModelTierOffered[]; onAdd: (model: string) => void }) {
  const ordered = [...offered].sort((a, b) => offeredRank(a) - offeredRank(b));
  return (
    <SettingsSection
      title="On this server now"
      description="Model IDs the runners and providers offer today, and the row each one uses. Inherited IDs go just before the model they inherit from."
    >
      <TableFrame>
        <table className="orbit-table model-tiers-table" aria-label="On this server now">
          <thead>
            <tr>
              <th scope="col">ID</th>
              <th scope="col">Offered by</th>
              <th scope="col">Uses</th>
              <th scope="col" aria-label="Actions" />
            </tr>
          </thead>
          <tbody>
            {ordered.length === 0 ? (
              <tr className="orbit-table-empty">
                <td colSpan={4}>
                  <div>No runner or provider offers a model on this server now.</div>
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
                      <span className="model-tiers-chip model-tiers-chip--off">No tier</span>
                    ) : entry.inherited ? (
                      <span className="model-tiers-chip model-tiers-chip--inherits">Inherits {entry.row.name} · Not measured</span>
                    ) : (
                      <span className="model-tiers-chip model-tiers-chip--own">{entry.row.name}</span>
                    )}
                  </td>
                  <td className="model-tiers-add">
                    {(!entry.row || entry.inherited) && (
                      <Button size="small" onClick={() => onAdd(entry.model)}>
                        Add as model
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
      title={draft.id ? 'Edit model' : 'Add model'}
      width={560}
      className="model-tiers-dialog"
      footer={
        <>
          <Button onClick={onClose} disabled={save.isPending}>
            Cancel
          </Button>
          <Button variant="primary" loading={save.isPending} disabled={!ready} onClick={() => save.mutate()}>
            Save
          </Button>
        </>
      }
    >
      <div className="model-tiers-field">
        <label htmlFor="model-tier-name">Name</label>
        <Input id="model-tier-name" value={name} onChange={(event) => setName(event.target.value)} />
      </div>
      <div className="model-tiers-field">
        <label htmlFor="model-tier-ids">IDs</label>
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
          placeholder="Add an ID…"
          aria-describedby="model-tier-ids-hint"
        />
        <p className="model-tiers-hint" id="model-tier-ids-hint">
          Every spelling of this model on any engine or key. Case, a vendor/ prefix and a [variant] are ignored when matching.
        </p>
      </div>
      <div className="model-tiers-field" role="group" aria-labelledby="model-tier-sizes">
        <span className="model-tiers-label" id="model-tier-sizes">
          Sizes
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
                  aria-label={`${size} effort`}
                  disabled={!effort}
                  value={effort ?? DEFAULT_EFFORT[size]}
                  options={EFFORTS.map((value) => ({ value, label: value }))}
                  onValueChange={(value) => value && setTiers((current) => ({ ...current, [size]: value }))}
                />
              </div>
            );
          })}
        </div>
        <p className="model-tiers-hint">The effort each size asks for. A model that can’t run that effort runs the nearest one below it.</p>
      </div>
      <div className="model-tiers-field">
        <label htmlFor="model-tier-measured">Measured</label>
        <div className="model-tiers-measured">
          <Select
            id="model-tier-measured"
            value={measuredOn === null ? 'no' : 'yes'}
            options={[
              { value: 'no', label: 'Not measured' },
              { value: 'yes', label: 'Measured on' },
            ]}
            onValueChange={(value) => setMeasuredOn(value === 'yes' ? (measuredOn ?? new Date().toISOString().slice(0, 10)) : null)}
          />
          {measuredOn !== null && (
            <Input
              type="date"
              aria-label="Measured on"
              value={measuredOn}
              onChange={(event) => setMeasuredOn(event.target.value)}
            />
          )}
        </div>
        <p className="model-tiers-hint">The date it was tested against the size benchmarks, if it was.</p>
      </div>
      {save.isError && (
        <p className="admin-signin-error" role="alert">
          Couldn’t save the model: {save.error.message}
        </p>
      )}
    </Dialog>
  );
}
