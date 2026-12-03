import { useState, type ReactNode } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { DndContext, KeyboardSensor, PointerSensor, closestCenter, useSensor, useSensors, type DragEndEvent } from '@dnd-kit/core';
import { SortableContext, arrayMove, sortableKeyboardCoordinates, useSortable, verticalListSortingStrategy } from '@dnd-kit/sortable';
import { CSS } from '@dnd-kit/utilities';
import { EllipsisOutlined, HolderOutlined, PlusOutlined } from '@ant-design/icons';
import { toUuid, type ModelTierOffered, type ModelTiersResponse, type ModelTierTableRow, type ModelTierWrite, type SubagentSize } from '@orbit/shared';
import { api } from '../api';
import { SettingsHeader, SettingsSection } from '../components/settings';
import { Button } from '../components/ui/Button';
import { Checkbox } from '../components/ui/Checkbox';
import { useConfirm } from '../components/ui/ConfirmDialog';
import { Dialog } from '../components/ui/Dialog';
import { Input } from '../components/ui/Input';
import { Menu } from '../components/ui/Menu';
import { MultiSelect } from '../components/ui/MultiSelect';
import { Select } from '../components/ui/Select';
import { Spinner } from '../components/ui/Spinner';
import { TableFrame } from '../components/ui/Table';
import { useToast } from '../lib/toast';
import './AdminModelTiersPage.css';

/** GET /admin/model-tiers: the table in order, and every model id offered now with the row it uses. */
export const modelTiersQuery = () => ({
  queryKey: ['admin', 'model-tiers'] as const,
  queryFn: () => api<ModelTiersResponse>('/admin/model-tiers'),
});

const SIZES: SubagentSize[] = ['S', 'M', 'L', 'XL'];
/** The efforts a size may ask for, least first (the apiserver's EFFORT_ORDER). */
const EFFORTS = ['minimal', 'low', 'medium', 'high', 'xhigh', 'max'] as const;
/** What a size asks for when it is first ticked. */
const DEFAULT_EFFORT: Record<SubagentSize, string> = { S: 'low', M: 'medium', L: 'high', XL: 'max' };

/** "Nov 21": a stored day or instant, read in UTC as the server writes it. */
const dayText = (value: string): string =>
  new Date(value.length === 10 ? `${value}T00:00:00Z` : value).toLocaleDateString('en-US', { month: 'short', day: 'numeric', timeZone: 'UTC' });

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
 * Admin → Model tiers (docs/mocks/model-tier-table/admin.html, parts 1-2): the server-wide table routing picks a
 * model for each size from. Rows are dragged into order (within a size, higher goes first), each edited or deleted
 * from its ⋯; On this server now lists every model id offered today with the row it uses, and offers to add one as
 * a model of its own.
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
          <Models rows={tiers.data.rows} onEdit={(row) => setDraft(draftOf(row))} />
          <OnServer offered={tiers.data.onServer} onAdd={(model) => setDraft(newDraft([model]))} />
        </>
      )}
      {draft && <ModelDialog draft={draft} onClose={() => setDraft(null)} />}
    </div>
  );
}

function Models({ rows, onEdit }: { rows: ModelTierTableRow[]; onEdit: (row: ModelTierTableRow) => void }) {
  const qc = useQueryClient();
  const message = useToast();
  const [confirm, confirmation] = useConfirm();
  const key = modelTiersQuery().queryKey;
  const admins = useQuery({ queryKey: ['admin', 'users'], queryFn: () => api<Array<{ id: string; name: string; email: string }>>('/admin/users') });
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
          Daily new-model check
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
    <SettingsSection title="Models">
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
          <tbody>
            {rows.length === 0 ? (
              <tr className="orbit-table-empty">
                <td colSpan={10}>
                  <div>No models yet. Routing has no table to pick from.</div>
                </td>
              </tr>
            ) : (
              <DndContext sensors={sensors} collisionDetection={closestCenter} onDragEnd={onDragEnd}>
                <SortableContext items={rows.map((row) => row.id)} strategy={verticalListSortingStrategy}>
                  {rows.map((row) => (
                    <ModelRow
                      key={row.id}
                      row={row}
                      dragDisabled={reorder.isPending}
                      addedBy={addedBy(row)}
                      onEdit={() => onEdit(row)}
                      onDelete={() => askDelete(row)}
                    />
                  ))}
                </SortableContext>
              </DndContext>
            )}
          </tbody>
        </table>
      </TableFrame>
      {confirmation}
    </SettingsSection>
  );
}

function ModelRow({
  row,
  dragDisabled,
  addedBy,
  onEdit,
  onDelete,
}: {
  row: ModelTierTableRow;
  dragDisabled: boolean;
  addedBy: ReactNode;
  onEdit: () => void;
  onDelete: () => void;
}) {
  const { attributes, listeners, setActivatorNodeRef, setNodeRef, transform, transition, isDragging } = useSortable({
    id: row.id,
    disabled: dragDisabled,
  });
  const fresh = row.addedBy === 'schedule' && row.measuredOn === null;
  return (
    <tr
      ref={setNodeRef}
      data-id={row.id}
      className={[fresh && 'model-tiers-row--new', isDragging && 'model-tiers-row--dragging'].filter(Boolean).join(' ') || undefined}
      style={{ transform: CSS.Translate.toString(transform), transition }}
    >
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
      <td className="model-tiers-name">{row.name}</td>
      {SIZES.map((size) => {
        const effort = row.tiers[size];
        return (
          <td key={size} data-size={size}>
            {effort ? (
              <span className={`model-tiers-effort model-tiers-effort--${size === 'S' || size === 'M' ? 'small' : 'large'}`}>{effort}</span>
            ) : (
              <span className="model-tiers-effort model-tiers-effort--off">—</span>
            )}
          </td>
        );
      })}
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
        <Menu
          align="end"
          items={[
            { key: 'edit', label: 'Edit', onSelect: onEdit },
            { key: 'delete', label: 'Delete', danger: true, onSelect: onDelete },
          ]}
          trigger={<Button size="small" variant="text" icon={<EllipsisOutlined />} aria-label={`More for ${row.name}`} />}
        />
      </td>
    </tr>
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
