import '../../pages/DrivePage.css';
import { useState, type MouseEvent as ReactMouseEvent } from 'react';
import { FileOutlined, FolderOutlined } from '@ant-design/icons';
import { useQuery } from '@tanstack/react-query';
import { Link, useNavigate } from 'react-router-dom';
import { driveEntryQuery, formatSize, type DriveEntry } from '../../lib/drive';
import { useLocale } from '../../lib/locale';
import { ApiError } from '../../api';
import { Tooltip, TEXT_TOOLTIP_DELAY_MS } from '../ui/Tooltip';
import { DriveViewer, viewerOriginOf, type ViewerOrigin } from './DriveViewer';

export const DRIVE_LINK_PREFIX = 'orbit-drive:';
/** The scheme while Drive was called Drive, which stored transcripts carry and which still draws the same card. */
const LEGACY_DRIVE_LINK_PREFIX = 'orbit-document:';

/** The entry id in an `orbit-drive:<id>` or `orbit-document:<id>` link (design §4.5), or null when `href` is not one. */
export function driveIdFromHref(href: unknown): string | null {
  if (typeof href !== 'string') return null;
  const trimmed = href.trim();
  const prefix = [DRIVE_LINK_PREFIX, LEGACY_DRIVE_LINK_PREFIX].find((p) => trimmed.toLowerCase().startsWith(p));
  if (!prefix) return null;
  return trimmed.slice(prefix.length).trim().split(/\s+/, 1)[0] || null;
}

/** The folder a path sits in, as the board's card writes it: `Files › Orbit UI migration`. */
function folderTrail(path: string | undefined, driveTitle: string): string {
  const parts = (path ?? '').split('/').filter(Boolean);
  return [driveTitle, ...parts.slice(0, -1)].join(' › ');
}

export function ResolvedDriveFileCard({
  file,
  label,
  errorMessage,
}: {
  file: DriveEntry | null | undefined;
  label?: string;
  errorMessage?: string;
}) {
  const { t } = useLocale();
  const navigate = useNavigate();
  const [viewer, setViewer] = useState<{ origin: ViewerOrigin } | null>(null);
  if (!file || file.trashedAt) {
    const gone = file?.trashedAt ? t('drive.inTrash') : t('drive.noLongerInFiles');
    return (
      <Tooltip content={errorMessage} delay={TEXT_TOOLTIP_DELAY_MS}>
        <span className="drive-file-card gone">
          <FileOutlined aria-hidden="true" />
          <span className="drive-file-text">
            <span className="drive-file-name">{file?.name ?? label ?? t('drive.file')}</span>
            <span className="drive-file-sub">{gone}</span>
          </span>
        </span>
      </Tooltip>
    );
  }
  // A folder (what drive_sync's summary links) opens itself and has no size of its own.
  const folder = file.kind === 'FOLDER';
  const folderTo = file.parentId ? `/drive?${new URLSearchParams({ folder: file.parentId })}` : '/drive';
  const to = folder
    ? `/drive?${new URLSearchParams({ folder: file.id })}`
    : `/drive?${new URLSearchParams({ ...(file.parentId ? { folder: file.parentId } : {}), file: file.id })}`;
  const onClick = (event: ReactMouseEvent<HTMLAnchorElement>) => {
    if (folder || event.defaultPrevented || event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) {
      return;
    }
    event.preventDefault();
    setViewer({ origin: viewerOriginOf(event.currentTarget) });
  };
  const trail = folderTrail(file.path, t('drive.title'));
  return (
    <>
      <Link className="drive-file-card" to={to} onClick={onClick}>
        {folder ? <FolderOutlined aria-hidden="true" /> : <FileOutlined aria-hidden="true" />}
        <span className="drive-file-text">
          <span className="drive-file-name">{file.name}</span>
          <span className="drive-file-sub">
            {folder ? trail : `${trail} · ${formatSize(file.sizeBytes)}`}
          </span>
        </span>
      </Link>
      {viewer && (
        <DriveViewer
          files={[file]}
          file={file}
          origin={viewer.origin}
          onClose={() => setViewer(null)}
          onShowInDrive={() => {
            setViewer(null);
            navigate(folderTo);
          }}
        />
      )}
    </>
  );
}

/**
 * A reply's `orbit-drive:<id>` (or `orbit-document:<id>`) link drawn as that drive file (board 02-web frame 8): name,
 * folder and size, read live so a later overwrite shows. A file opens in the viewer right over the session
 * so closing it returns to the session instead of leaving for Drive; folders and modifier clicks open on
 * the Drive page. A file that went to Trash or is gone says so instead.
 */
export function DriveFileCard({ id, label }: { id: string; label?: string }) {
  const { t } = useLocale();
  const entry = useQuery(driveEntryQuery(id || null));
  if (id && entry.isPending) {
    return <span className="drive-file-card loading">{label || t('drive.loadingFile')}</span>;
  }
  return (
    <ResolvedDriveFileCard
      file={id ? entry.data : null}
      label={label}
      errorMessage={entry.error instanceof ApiError ? entry.error.message : undefined}
    />
  );
}
