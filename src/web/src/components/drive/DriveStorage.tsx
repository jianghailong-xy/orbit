import { useQuery } from '@tanstack/react-query';
import { useNavigate } from 'react-router-dom';
import { DeleteOutlined } from '@ant-design/icons';
import { driveUsageQuery } from '../../lib/queries';
import { formatSize } from '../../lib/drive';

export type DriveStorageLevel = 'ok' | 'amber' | 'red';

/** The account's Drive quota counts the drive's share, Trash and older versions included (GET /drive/usage driveBytes
 *  against quotaBytes; attachments are not limited, docs/mocks/drive-account-quota); the server store's own limit is
 *  storeUsedBytes of storeQuotaBytes, flagged by nearQuota. Each is read apart, and the worst of the two sets the
 *  Drive header's storage pill. */
export function driveStorageState(
  drive: { driveBytes?: number; quotaBytes?: number; nearQuota?: boolean; storeUsedBytes?: number; storeQuotaBytes?: number } | undefined,
) {
  const limit = drive?.quotaBytes ?? null;
  const used = drive?.driveBytes ?? 0;
  const quotaPercent = limit !== null && limit > 0 ? Math.floor((used / limit) * 100) : null;
  const quotaFull = quotaPercent !== null && used >= limit!;
  const hasStore = drive?.storeUsedBytes !== undefined && !!drive.storeQuotaBytes;
  const storeFull = hasStore && drive!.storeUsedBytes! >= drive!.storeQuotaBytes!;
  const storePercent = hasStore ? Math.floor((drive!.storeUsedBytes! / drive!.storeQuotaBytes!) * 100) : null;
  const storeNear = !!drive?.nearQuota || (storePercent !== null && storePercent >= 90);
  const quotaLevel: DriveStorageLevel = quotaFull ? 'red' : quotaPercent !== null && quotaPercent >= 90 ? 'amber' : 'ok';
  const storeLevel: DriveStorageLevel = storeFull ? 'red' : storeNear ? 'amber' : 'ok';
  const level: DriveStorageLevel = quotaLevel === 'red' || storeLevel === 'red' ? 'red' : quotaLevel === 'amber' || storeLevel === 'amber' ? 'amber' : 'ok';
  return { level, quotaLevel, storeLevel, quotaPercent, storePercent, limit };
}

/** Beside the Drive title from 90% of a limit (docs/mocks/drive-settings-to-settings ④): amber near it, red at it. It
 *  opens Settings → Storage. With room to spare there is nothing. */
export function DriveStoragePill() {
  const navigate = useNavigate();
  const { data: drive } = useQuery(driveUsageQuery());
  const s = driveStorageState(drive);
  if (s.level === 'ok') return null;
  const label =
    s.level === 'red'
      ? 'Drive full · uploads stopped'
      : s.quotaLevel === 'amber'
        ? `Drive ${s.quotaPercent}% full`
        : `Drive storage ${s.storePercent ?? 90}% full`;
  return (
    <button type="button" className="drive-storage-pill" data-level={s.level} onClick={() => navigate('/settings/storage')}>
      {label}
    </button>
  );
}

/** Drive's Trash, with what it holds: the last row under the folder tree, or an icon in the header where the tree is
 *  hidden (docs/mocks/drive-settings-to-settings ③). */
export function DriveTrashLink({ compact = false }: { compact?: boolean }) {
  const navigate = useNavigate();
  const { data: drive } = useQuery(driveUsageQuery());
  if (compact) {
    return (
      <button type="button" className="drive-trash-icon" aria-label="Trash" onClick={() => navigate('/drive/trash')}>
        <DeleteOutlined />
      </button>
    );
  }
  return (
    <button type="button" className="files-tree-row drive-trash-row" data-row-focus="" onClick={() => navigate('/drive/trash')}>
      <DeleteOutlined className="files-folder-icon" />
      <span className="files-tree-name">Trash</span>
      <span className="drive-trash-size">{drive ? formatSize(drive.trashBytes) : ''}</span>
    </button>
  );
}
