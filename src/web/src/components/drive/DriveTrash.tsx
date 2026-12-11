import { useIsMobile } from '../../lib/useMediaQuery';
import { SidePanel } from '../ui/SidePanel';
import { type SideFit, useSideFit } from '../../lib/panelLayout';
import { Fragment, useRef, useState } from 'react';
import { useQueries, useQuery, useQueryClient } from '@tanstack/react-query';
import { Link, useNavigate } from 'react-router-dom';
import { CloseOutlined, DeleteOutlined, DownOutlined, EllipsisOutlined, FileOutlined, FolderFilled, RightOutlined } from '@ant-design/icons';
import { Button } from '../ui/Button';
import { useConfirm } from '../ui/ConfirmDialog';
import { Menu, type MenuItem } from '../ui/Menu';
import {
  deleteDriveGroup,
  driveEntryQuery,
  driveShareLinksQuery,
  driveTrashQuery,
  emptyDriveTrash,
  formatSize,
  formatWhen,
  groupEndsALink,
  messageOf,
  restoreDriveGroup,
  restoreDriveItem,
  restoreDriveVersion,
  type DriveEntry,
  type DriveTrashGroup,
} from '../../lib/drive';
import { showToast } from '../../lib/toastStore';
import { useToast } from '../../lib/toast';
import { DriveWriterName } from './DriveWriterName';

/** Said in the confirmation of a delete for good that ends a link (§9). */
export const ENDS_A_SHARE_LINK = 'This ends a share link.';

/** Where a group was deleted from, under the drive: "Orbit UI migration/old", or "Drive" for the top. */
const whereOf = (path: string) => path.split('/').filter(Boolean).join('/') || 'Drive';

/** The same, whole: "Drive/Orbit UI migration/old", or "Drive". */
const fullWhere = (path: string) => (whereOf(path) === 'Drive' ? 'Drive' : `Drive/${whereOf(path)}`);

const items = (n: number) => `${n} ${n === 1 ? 'item' : 'items'}`;

const dayKey = (at: Date) => `${at.getFullYear()}-${at.getMonth()}-${at.getDate()}`;

/** Today, Yesterday, then the date: the day headings the list is under, as the Drive's Activity has them. */
function dayLabel(iso: string, now = new Date()): string {
  const at = new Date(iso);
  const yesterday = new Date(now.getFullYear(), now.getMonth(), now.getDate() - 1);
  if (dayKey(at) === dayKey(now)) return 'Today';
  if (dayKey(at) === dayKey(yesterday)) return 'Yesterday';
  return at.toLocaleDateString('en-US', { month: 'short', day: 'numeric', ...(at.getFullYear() === now.getFullYear() ? {} : { year: 'numeric' }) });
}

/** The pane's fuller time: "Dec 2, 10:52". */
const fullWhen = (iso: string) =>
  new Date(iso).toLocaleString('en-US', { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' });

/** What the list shows of a group: its one item, or "N items" with its top items under a chevron. */
const single = (group: DriveTrashGroup): DriveEntry | null => (group.items.length === 1 ? group.items[0] : null);

/** A folder's contents, from its group's count, which counts the folder itself. */
const inside = (group: DriveTrashGroup) => group.itemCount - 1;

/** Which row is picked: a group, or one top item of a group of several. */
type Pick = { groupId: string; itemId: string | null };

/** The folder path a restore lands in, for Show in Drive. */
const driveLink = (folderId: string | null, fileId?: string) => {
  const params = new URLSearchParams();
  if (folderId) params.set('folder', folderId);
  if (fileId) params.set('file', fileId);
  const query = params.toString();
  return query ? `/drive?${query}` : '/drive';
};

/**
 * Trash (docs/mocks/trash-redesign 01): the Drive's own list, newest first under day headings, one row per deletion.
 * What one `rm -rf` removed is one row, "N items", whose top items open under a chevron and restore one by one (rule 3);
 * a replaced file's earlier version is a row of its own, marked so, whose Restore asks whether it becomes the current
 * version or a copy (choice c). Restore and ⋯ show on hover; a click picks a row and opens its facts in the details pane.
 */
export function DriveTrash() {
  const rowRef = useRef<HTMLDivElement>(null);
  const mode = useSideFit(rowRef, { width: 336, keepMain: 360 });
  const phone = useIsMobile();
  const navigate = useNavigate();
  const client = useQueryClient();
  const toast = useToast();
  const [confirm, holder] = useConfirm();
  const [picked, setPicked] = useState<Pick | null>(null);
  const [open, setOpen] = useState<ReadonlySet<string>>(new Set());
  const trash = useQuery(driveTrashQuery());
  const links = useQuery(driveShareLinksQuery());
  // A shared file in Trash has a paused link; which group it went in is its own entry's.
  const paused = (links.data ?? []).filter((link) => link.state === 'PAUSED');
  const pausedEntries = useQueries({ queries: paused.map((link) => driveEntryQuery(link.root.id)) });
  const trashGroupOf = new Map(paused.map((link, i) => [link.root.id, pausedEntries[i]?.data?.trashGroupId ?? null]));
  const groups = trash.data ?? [];
  const total = groups.reduce((sum, g) => sum + g.itemCount, 0);
  const bytes = groups.reduce((sum, g) => sum + g.sizeBytes, 0);
  const refresh = () => client.invalidateQueries({ queryKey: ['drive'] });
  const pickedGroup = picked ? groups.find((g) => g.id === picked.groupId) ?? null : null;
  // The details pane says who; the list gives its column to the names while the pane is open, as the Drive list does.
  const columns = pickedGroup ? 4 : 5;
  const pickedItem = pickedGroup && picked?.itemId ? pickedGroup.items.find((item) => item.id === picked.itemId) ?? null : null;

  /** The toast after a restore: the name it came back under (a taken name gets a suffix), and the way to it. */
  const restored = async (group: DriveTrashGroup, entryId: string | undefined, asked: string | null, count: number) => {
    const entry = entryId ? await client.fetchQuery(driveEntryQuery(entryId)).catch(() => null) : null;
    const where = fullWhere(group.folderPath);
    showToast({
      message: entry ? `Restored ${entry.name}` : `Restored ${items(count)}`,
      subtitle: entry && asked && entry.name !== asked ? `${asked} was taken in ${where}` : `To ${where}`,
      tone: 'success',
      action: {
        label: 'Show in Drive',
        ariaLabel: `Show ${entry?.name ?? 'what was restored'} in Drive`,
        onClick: () => navigate(entry ? driveLink(entry.parentId, entry.kind === 'FILE' ? entry.id : undefined) : driveLink(group.folderId)),
      },
    });
  };

  const restore = async (group: DriveTrashGroup) => {
    try {
      const { entryIds } = await restoreDriveGroup(group.id);
      await refresh();
      setPicked(null);
      const one = single(group);
      await restored(group, one ? one.id : undefined, one?.name ?? null, entryIds.length || group.itemCount);
    } catch (error) {
      toast.error("Couldn't restore", messageOf(error));
    }
  };

  // One item back without the rest (rule 3): a file out of an agent's `rm -rf`.
  const restoreOne = async (group: DriveTrashGroup, item: DriveEntry) => {
    try {
      await restoreDriveItem(group.id, item.id);
      await refresh();
      setPicked(null);
      await restored(group, item.id, item.name, 1);
    } catch (error) {
      toast.error(`Couldn't restore ${item.name}`, messageOf(error));
    }
  };

  const restoreVersion = async (group: DriveTrashGroup, as: 'CURRENT' | 'COPY') => {
    try {
      const entry = await restoreDriveVersion(group.version!.id, as);
      await refresh();
      setPicked(null);
      showToast({
        message: as === 'CURRENT' ? 'Restored as the current version' : 'Restored as a copy',
        subtitle: entry.name,
        tone: 'success',
        action: {
          label: 'Show in Drive',
          ariaLabel: `Show ${entry.name} in Drive`,
          onClick: () => navigate(driveLink(entry.parentId, entry.id)),
        },
      });
    } catch (error) {
      toast.error("Couldn't restore the version", messageOf(error));
    }
  };

  const deleteForGood = (group: DriveTrashGroup) => {
    const endsLink = groupEndsALink(group, links.data ?? [], trashGroupOf);
    void confirm({
      title: 'Delete for good?',
      description: (
        <div className="files-confirm-lines">
          <div>
            {group.version
              ? `This earlier version of ${group.version.entry.name} is deleted for good.`
              : `${items(group.itemCount)} from ${whereOf(group.folderPath)} are deleted for good.`}{' '}
            This can't be undone.
          </div>
          {endsLink && <div className="files-ends-link">{ENDS_A_SHARE_LINK}</div>}
        </div>
      ),
      confirmText: 'Delete for good',
      cancelText: 'Cancel',
      danger: true,
      onConfirm: async () => {
        await deleteDriveGroup(group.id);
        if (picked?.groupId === group.id) setPicked(null);
        await refresh();
      },
    });
  };

  const empty = () => {
    const endsLink = groups.some((group) => groupEndsALink(group, links.data ?? [], trashGroupOf));
    void confirm({
      title: 'Empty Trash?',
      description: (
        <div className="files-confirm-lines">
          <div>
            {items(total)} ({formatSize(bytes)}) are deleted for good. This can't be undone.
          </div>
          {endsLink && <div className="files-ends-link">{ENDS_A_SHARE_LINK}</div>}
        </div>
      ),
      confirmText: 'Empty Trash',
      cancelText: 'Cancel',
      danger: true,
      onConfirm: async () => {
        await emptyDriveTrash();
        setPicked(null);
        await refresh();
      },
    });
  };

  /** An earlier version's two ways back (choice c): its Restore asks rather than overwriting on one click. */
  const versionChoices = (group: DriveTrashGroup): MenuItem[] => {
    const live = !group.version!.entry.trashedAt;
    return [
      {
        key: 'current',
        label: 'Make it the current version',
        disabled: !live,
        title: live ? "The file's current version goes to Trash" : 'The file itself is in Trash',
        onSelect: () => void restoreVersion(group, 'CURRENT'),
      },
      { key: 'copy', label: 'Restore as a copy', title: 'Next to the file, with a suffix', onSelect: () => void restoreVersion(group, 'COPY') },
    ];
  };

  const rowMenu = (group: DriveTrashGroup, label: string) => (
    <Menu
      items={[
        ...(group.version ? versionChoices(group) : [{ key: 'restore', label: 'Restore', onSelect: () => void restore(group) }]),
        { type: 'separator', key: 'sep' },
        { key: 'delete', label: 'Delete for good…', danger: true, onSelect: () => deleteForGood(group) },
      ]}
      trigger={
        <button type="button" className="files-row-more" aria-label={`More for ${label}`}>
          <EllipsisOutlined />
        </button>
      }
    />
  );

  const restoreButton = (group: DriveTrashGroup, label: string) =>
    group.version ? (
      <Menu
        items={versionChoices(group)}
        trigger={
          <button type="button" className="files-trash-restore" aria-label={`Restore ${label}`}>
            Restore
          </button>
        }
      />
    ) : (
      <button type="button" className="files-trash-restore" aria-label={`Restore ${label}`} onClick={() => void restore(group)}>
        Restore
      </button>
    );

  /** The row's name and what kind of row it is. */
  const nameOf = (group: DriveTrashGroup) => group.version?.entry.name ?? single(group)?.name ?? items(group.itemCount);

  const row = (group: DriveTrashGroup) => {
    const one = single(group);
    const several = !group.version && !one;
    const expanded = several && open.has(group.id);
    const label = nameOf(group);
    const isPicked = picked?.groupId === group.id && !picked.itemId;
    const folder = !group.version && one?.kind === 'FOLDER';
    const size = group.version ? group.version.sizeBytes : group.sizeBytes;
    const toggle = () =>
      setOpen((now) => {
        const next = new Set(now);
        if (next.has(group.id)) next.delete(group.id);
        else next.add(group.id);
        return next;
      });
    return (
      <Fragment key={group.id}>
        <tr
          className={`files-row files-trash-row${isPicked ? ' selected' : ''}`}
          data-entry={label}
          aria-selected={isPicked}
          onClick={() => setPicked(isPicked ? null : { groupId: group.id, itemId: null })}
        >
          <td className="files-col-name">
            <span className="files-name-cell">
              {several ? (
                <button
                  type="button"
                  className="files-trash-chevron"
                  aria-expanded={expanded}
                  aria-label={`${expanded ? 'Hide' : 'Show'} the ${label} from ${whereOf(group.folderPath)}`}
                  onClick={(event) => {
                    event.stopPropagation();
                    toggle();
                  }}
                >
                  {expanded ? <DownOutlined /> : <RightOutlined />}
                </button>
              ) : (
                <span className="files-trash-chevron" aria-hidden="true" />
              )}
              {folder ? <FolderFilled className="files-folder-icon" aria-hidden="true" /> : <FileOutlined className="files-file-icon" aria-hidden="true" />}
              <span className="files-name">{label}</span>
              {group.version && <span className="files-trash-tag is-version">Earlier version</span>}
              {folder && inside(group) > 0 && <span className="files-trash-tag">{items(inside(group))}</span>}
            </span>
            <span className="files-trash-sub">
              {[group.version && 'Earlier version', whereOf(group.folderPath), formatSize(size)].filter(Boolean).join(' · ')}
            </span>
          </td>
          <td className="files-trash-where" title={fullWhere(group.folderPath)}>
            <bdi>{whereOf(group.folderPath)}</bdi>
          </td>
          {!pickedGroup && (
            <td className="files-col-writer">
              <DriveWriterName writer={group.actor} glyph />
            </td>
          )}
          <td className="files-col-size">{formatSize(size)}</td>
          <td className="files-trash-last" onClick={(event) => event.stopPropagation()}>
            <span className="files-trash-when">{formatWhen(group.createdAt)}</span>
            <span className="files-trash-acts">
              {restoreButton(group, label)}
              {rowMenu(group, label)}
            </span>
          </td>
        </tr>
        {expanded &&
          group.items.map((item) => {
            const itemPicked = picked?.groupId === group.id && picked.itemId === item.id;
            return (
              <tr
                key={item.id}
                className={`files-row files-trash-row files-trash-child${itemPicked ? ' selected' : ''}`}
                data-entry={item.name}
                aria-selected={itemPicked}
                onClick={() => setPicked(itemPicked ? null : { groupId: group.id, itemId: item.id })}
              >
                <td className="files-col-name">
                  <span className="files-name-cell">
                    {item.kind === 'FOLDER' ? (
                      <FolderFilled className="files-folder-icon" aria-hidden="true" />
                    ) : (
                      <FileOutlined className="files-file-icon" aria-hidden="true" />
                    )}
                    <span className="files-name">{item.name}</span>
                  </span>
                </td>
                <td className="files-trash-where" />
                {!pickedGroup && <td className="files-col-writer" />}
                <td className="files-col-size">{item.kind === 'FILE' ? formatSize(item.sizeBytes) : ''}</td>
                <td className="files-trash-last" onClick={(event) => event.stopPropagation()}>
                  <span className="files-trash-acts">
                    <button type="button" className="files-trash-restore" aria-label={`Restore ${item.name}`} onClick={() => void restoreOne(group, item)}>
                      Restore
                    </button>
                  </span>
                </td>
              </tr>
            );
          })}
        {/* The list carries a group's first 20 top items; the row's Restore still brings back every one. */}
        {expanded && group.items.length >= 20 && (
          <tr className="files-trash-child files-trash-more">
            <td colSpan={columns}>Only the first {group.items.length} are listed. Restore on the row above brings back all {items(group.itemCount)}.</td>
          </tr>
        )}
      </Fragment>
    );
  };

  const lede = <p className="files-trash-lede">Only you see Trash; agents can't. It counts toward Storage until you empty it.</p>;

  const days: { key: string; label: string; groups: DriveTrashGroup[] }[] = [];
  for (const group of groups) {
    const label = dayLabel(group.createdAt);
    const day = days.at(-1);
    if (day?.label === label) day.groups.push(group);
    else days.push({ key: `${label}-${group.id}`, label, groups: [group] });
  }

  return (
    <div ref={rowRef} className="files-page files-trash panel-row">
      <div className="files-main panel">
      <header className="files-head">
        <h1>
          <Link to="/settings/storage" className="files-title-parent">
            Storage
          </Link>
          <span className="files-title-sep"> / </span>
          Trash{' '}
          {groups.length > 0 && (
            <span className="files-trash-count">
              {items(total)} · {formatSize(bytes)}
            </span>
          )}
        </h1>
        <div className="files-head-actions">
          <Button variant="text" icon={<DeleteOutlined />} disabled={groups.length === 0} onClick={empty}>
            Empty Trash…
          </Button>
        </div>
      </header>
      {trash.isError && (
        <div className="files-empty" role="alert">
          Couldn't read Trash: {messageOf(trash.error)}
        </div>
      )}
      {trash.data && groups.length === 0 && (
        <div className="files-trash-empty">
          <DeleteOutlined className="files-trash-empty-icon" aria-hidden="true" />
          <div className="files-trash-empty-title">Trash is empty</div>
          <div>Deleted and overwritten Drive files land here.</div>
        </div>
      )}
      {groups.length > 0 && (
        <div className="files-body files-trash-body">
          <div className="files-list-wrap">
            {lede}
            <table className="files-list files-trash-list">
              <colgroup>
                <col className="files-col-name" />
                <col className="files-trash-where" />
                {!pickedGroup && <col className="files-col-writer" />}
                <col className="files-col-size" />
                <col className="files-trash-last" />
              </colgroup>
              <thead>
                <tr>
                  <th className="files-col-name">Name</th>
                  <th className="files-trash-where">Was in</th>
                  {!pickedGroup && <th className="files-col-writer">By</th>}
                  <th className="files-col-size">Size</th>
                  <th className="files-trash-last">Deleted</th>
                </tr>
              </thead>
              {days.map((day) => (
                <tbody key={day.key} aria-label={day.label}>
                  <tr className="files-trash-day">
                    <th colSpan={columns} scope="colgroup">
                      {day.label}
                    </th>
                  </tr>
                  {day.groups.map(row)}
                </tbody>
              ))}
            </table>
          </div>
        </div>
      )}
      </div>
      {groups.length > 0 && pickedGroup && (
        <TrashPane
          mode={phone ? 'phone' : mode}
          group={pickedGroup}
          item={pickedItem}
          onClose={() => setPicked(null)}
          restore={() => void (pickedItem ? restoreOne(pickedGroup, pickedItem) : restore(pickedGroup))}
          restoreVersion={(as) => void restoreVersion(pickedGroup, as)}
          deleteForGood={() => deleteForGood(pickedGroup)}
        />
      )}
      {holder}
    </div>
  );
}

/** The picked row's facts (board ③): the long ones the row leaves out — who wrote it, who replaced it, what it is now. */
function TrashPane({
  mode,
  group,
  item,
  onClose,
  restore,
  restoreVersion,
  deleteForGood,
}: {
  mode: SideFit | 'phone';
  group: DriveTrashGroup;
  item: DriveEntry | null;
  onClose: () => void;
  restore: () => void;
  restoreVersion: (as: 'CURRENT' | 'COPY') => void;
  deleteForGood: () => void;
}) {
  const version = group.version;
  const one = item ?? single(group);
  const name = version?.entry.name ?? one?.name ?? items(group.itemCount);
  const kind = version
    ? `Earlier version · ${formatSize(version.sizeBytes)}`
    : item
      ? item.kind === 'FOLDER' ? 'Folder' : formatSize(item.sizeBytes)
      : one?.kind === 'FOLDER'
        ? `Folder · ${items(inside(group))} · ${formatSize(group.sizeBytes)}`
        : one
          ? formatSize(group.sizeBytes)
          : `${items(group.itemCount)} · ${formatSize(group.sizeBytes)}`;
  const live = version ? !version.entry.trashedAt : true;
  return (
    <SidePanel mode={mode} className="files-pane files-trash-pane" onClose={onClose} label={`${name} details`}>
      <button type="button" className="files-trash-pane-close" aria-label="Close details" onClick={onClose}>
        <CloseOutlined />
      </button>
      <h2 className="files-pane-name">{name}</h2>
      <div className="files-pane-kind">{kind}</div>
      <div className="files-pane-actions files-trash-pane-actions">
        {version ? (
          <>
            <Button variant="primary" size="small" disabled={!live} onClick={() => restoreVersion('CURRENT')}>
              Make it current
            </Button>
            <Button size="small" onClick={() => restoreVersion('COPY')}>
              Restore as a copy
            </Button>
          </>
        ) : (
          <Button variant="primary" size="small" onClick={restore}>
            {one || item ? 'Restore' : 'Restore all'}
          </Button>
        )}
      </div>
      <dl className="files-pane-facts">
        <dt>Was in</dt>
        <dd className="files-pane-path">{fullWhere(group.folderPath)}</dd>
        {version ? (
          <>
            <dt>Written</dt>
            <dd>
              {fullWhen(version.createdAt)} by <DriveWriterName writer={version.writer} />
            </dd>
            <dt>Replaced</dt>
            <dd>
              {fullWhen(group.createdAt)} by <DriveWriterName writer={group.actor} />
            </dd>
            <dt>The file now</dt>
            <dd>{live ? `${formatSize(version.entry.sizeBytes)}, still in ${whereOf(group.folderPath)}` : 'In Trash too'}</dd>
          </>
        ) : (
          <>
            <dt>Deleted</dt>
            <dd>
              {fullWhen(group.createdAt)} by <DriveWriterName writer={group.actor} />
            </dd>
          </>
        )}
      </dl>
      <button type="button" className="files-trash-pane-delete" onClick={deleteForGood}>
        {item ? `Delete all ${items(group.itemCount)} for good…` : 'Delete for good…'}
      </button>
    </SidePanel>
  );
}
