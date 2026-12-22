import { useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { DownOutlined, FolderFilled, FolderAddOutlined, RightOutlined } from '@ant-design/icons';
import { Button } from '../ui/Button';
import { Dialog } from '../ui/Dialog';
import { Input } from '../ui/Input';
import { createDriveFolder, driveFolderQuery, driveItemCount, messageOf, moveDriveEntry, type DriveEntry } from '../../lib/drive';
import { useLocale } from '../../lib/locale';
import { useToast } from '../../lib/toast';

interface Pick {
  id: string;
  name: string;
}

/** One folder of the picker and, opened, the folders in it. */
function PickerFolder({
  folder,
  depth,
  moving,
  picked,
  onPick,
  open,
  toggle,
}: {
  folder: Pick & { root?: boolean };
  depth: number;
  moving: readonly DriveEntry[];
  picked: string | null;
  onPick: (folder: Pick) => void;
  open: ReadonlySet<string>;
  toggle: (id: string) => void;
}) {
  const { t } = useLocale();
  const isOpen = open.has(folder.id);
  const listing = useQuery({ ...driveFolderQuery(folder.root ? null : folder.id), enabled: isOpen });
  const here = moving.length > 0 && moving.every((entry) => entry.parentId === folder.id);
  // A folder cannot go into itself (or under itself).
  const itself = moving.some((entry) => entry.id === folder.id);
  const disabled = here || itself;
  return (
    <>
      <div
        role="treeitem"
        aria-selected={picked === folder.id}
        aria-disabled={disabled || undefined}
        aria-expanded={isOpen}
        className={`files-picker-row${picked === folder.id ? ' picked' : ''}${disabled ? ' disabled' : ''}`}
        style={{ paddingLeft: 8 + depth * 16 }}
        onClick={() => !disabled && onPick(folder)}
      >
        <button
          type="button"
          className="files-tree-toggle"
          aria-label={isOpen ? t('drive.closeFolderAria', { folder: folder.name }) : t('drive.openFolderAria', { folder: folder.name })}
          onClick={(event) => {
            event.stopPropagation();
            toggle(folder.id);
          }}
        >
          {itself ? null : isOpen ? <DownOutlined /> : <RightOutlined />}
        </button>
        <FolderFilled className="files-folder-icon" aria-hidden="true" />
        <span>{folder.name}</span>
        {here && <span className="files-picker-note">{t('drive.moveHereNow')}</span>}
      </div>
      {isOpen &&
        !itself &&
        listing.data?.entries
          .filter((entry) => entry.kind === 'FOLDER')
          .map((child) => (
            <PickerFolder
              key={child.id}
              folder={child}
              depth={depth + 1}
              moving={moving}
              picked={picked}
              onPick={onPick}
              open={open}
              toggle={toggle}
            />
          ))}
    </>
  );
}

/**
 * Move to… (board 02-web frame 4): a folder picker over the drive's folders, the item's own folder greyed, with
 * New folder, which adds a folder under the picked one and picks it.
 */
export function DriveMoveDialog({
  entries,
  rootId,
  onClose,
  onMoved,
}: {
  entries: readonly DriveEntry[];
  rootId: string;
  onClose: () => void;
  onMoved?: () => void;
}) {
  const { t, resolved } = useLocale();
  const client = useQueryClient();
  const toast = useToast();
  const [open, setOpen] = useState<ReadonlySet<string>>(() => new Set([rootId]));
  const [picked, setPicked] = useState<Pick | null>(null);
  const [naming, setNaming] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const toggle = (id: string) =>
    setOpen((was) => {
      const next = new Set(was);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });

  const makeFolder = async () => {
    const under = picked ?? { id: rootId, name: t('drive.title') };
    const name = (naming ?? '').trim();
    if (!name) return;
    try {
      const made = await createDriveFolder(under.id, name);
      await client.invalidateQueries({ queryKey: ['drive', 'folder'] });
      setOpen((was) => new Set([...was, under.id]));
      setPicked({ id: made.id, name: made.name });
      setNaming(null);
    } catch (failure) {
      setError(messageOf(failure));
    }
  };

  const move = async () => {
    if (!picked) return;
    setBusy(true);
    setError(null);
    const moved: DriveEntry[] = [];
    let firstError: unknown = null;
    for (const entry of entries) {
      if (entry.id === picked.id || entry.parentId === picked.id) continue;
      try {
        await moveDriveEntry(entry.id, picked.id);
        moved.push(entry);
      } catch (failure) {
        if (firstError === null) firstError = failure;
      }
    }
    if (moved.length > 0) {
      await client.invalidateQueries({ queryKey: ['drive'] });
      if (moved.length === 1) toast.success(t('drive.movedTo', { folder: picked.name }), moved[0]!.name);
      else toast.success(t('drive.movedItemsTo', { count: String(moved.length), folder: picked.name }), moved.map((e) => e.name).join(', '));
      onMoved?.();
    }
    if (firstError !== null) {
      setError(messageOf(firstError));
      setBusy(false);
      return;
    }
    onClose();
  };

  const title =
    entries.length === 1
      ? t('drive.moveSingleTitle', { name: entries[0]!.name })
      : t('drive.moveMultipleTitle', { items: driveItemCount(entries.length, t, resolved) });

  return (
    <Dialog
      open
      onClose={onClose}
      width={460}
      className="files-move-dialog"
      title={title}
      busy={busy}
      footer={
        <>
          {naming === null ? (
            <Button className="files-move-new-folder" icon={<FolderAddOutlined />} onClick={() => setNaming('')}>
              {t('drive.newFolder')}
            </Button>
          ) : (
            <span className="files-move-naming">
              <Input
                autoFocus
                size="small"
                aria-label={t('drive.newFolderNameAria')}
                placeholder={t('drive.folderNamePlaceholder')}
                value={naming}
                onChange={(event) => setNaming(event.target.value)}
                onKeyDown={(event) => {
                  if (event.key === 'Enter') void makeFolder();
                  if (event.key === 'Escape') {
                    event.stopPropagation();
                    setNaming(null);
                  }
                }}
              />
              <Button size="small" onClick={() => void makeFolder()}>
                {t('drive.pickerAdd')}
              </Button>
            </span>
          )}
          <span className="files-move-spacer" />
          <Button onClick={onClose}>{t('common.cancel')}</Button>
          <Button variant="primary" disabled={!picked} loading={busy} onClick={() => void move()}>
            {picked ? t('drive.moveToFolder', { folder: picked.name }) : t('drive.move')}
          </Button>
        </>
      }
    >
      <div className="files-picker" role="tree" aria-label={t('drive.folders')}>
        <PickerFolder
          folder={{ id: rootId, name: t('drive.title'), root: true }}
          depth={0}
          moving={entries}
          picked={picked?.id ?? null}
          onPick={setPicked}
          open={open}
          toggle={toggle}
        />
      </div>
      {error && (
        <div className="files-dialog-error" role="alert">
          {error}
        </div>
      )}
    </Dialog>
  );
}
