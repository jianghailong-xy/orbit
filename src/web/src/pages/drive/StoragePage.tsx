import { useQuery } from '@tanstack/react-query';
import { useNavigate } from 'react-router-dom';
import { RightOutlined } from '@ant-design/icons';
import { SettingsCard, SettingsHeader, SettingsRow } from '../../components/settings';
import { driveUsageQuery, storageUsageQuery, type DriveUsage } from '../../lib/queries';
import { Badge } from '../../components/ui/Badge';
import { formatBinarySize } from '../../lib/drive';
import { PERSONAL_SETTINGS as S } from '../settings/settingsIndex';

/** A week as its Monday reads, in the zone the server counted it in. */
export function weekLabel(weekStart: string): string {
  return new Date(`${weekStart}T00:00:00Z`).toLocaleDateString('en-US', { month: 'short', day: 'numeric', timeZone: 'UTC' });
}

/** "3,120 files". */
function fileCountLabel(count: number): string {
  return `${count.toLocaleString('en-US')} ${count === 1 ? 'file' : 'files'}`;
}

/** A width for a part of a bar, as a percent of its whole. */
const share = (part: number, whole: number) => `${(Math.max(0, part) / whole) * 100}%`;

/**
 * The Drive's row (docs/mocks/drive-account-quota/02-storage): what it keeps, against its quota where it has one, over a
 * bar blue below 90%, amber with the percent from 90% and red with Full at or past it (the Drive storage pill's thresholds), then
 * what it is made of and, near or at the limit, what happens and how to make room. Older versions live in Trash, so
 * Trash counts them.
 */
function DriveBlock({ drive }: { drive: DriveUsage }) {
  const navigate = useNavigate();
  const limit = drive.quotaBytes;
  const percent = limit !== undefined && limit > 0 ? Math.floor((drive.driveBytes / limit) * 100) : null;
  const level = percent === null ? null : drive.driveBytes >= limit! ? 'red' : percent >= 90 ? 'amber' : 'blue';
  const files = Math.max(0, drive.driveBytes - drive.trashBytes);
  return (
    <div className="storage-drive" data-level={level ?? undefined}>
      <div className="storage-drive-head">
        <span className="settings-row-title">Drive</span>
        <span className="settings-storage-size">
          <span className="storage-drive-used">{formatBinarySize(drive.driveBytes)}</span>
          {limit !== undefined && ` of ${formatBinarySize(limit)}`}
          {level === 'red' && <Badge tone="error">Full</Badge>}
          {level === 'amber' && <Badge tone="warning">{percent}%</Badge>}
        </span>
      </div>
      {level && (
        <div className="storage-drive-bar" aria-hidden>
          <span style={{ width: share(Math.min(files, limit!), limit!) }} />
          {files < limit! && drive.trashBytes > 0 && (
            <span className="storage-drive-bar-trash" style={{ width: share(Math.min(drive.trashBytes, limit! - files), limit!) }} />
          )}
        </div>
      )}
      <div className="storage-drive-split">
        Files {formatBinarySize(files)} · Trash {formatBinarySize(drive.trashBytes)}, older versions included. Stays until you delete it.
      </div>
      {level === 'amber' && (
        <div className="storage-drive-note">
          Uploads stop at {formatBinarySize(limit!)}.{drive.trashBytes > 0 && ` Emptying Trash makes ${formatBinarySize(drive.trashBytes)} of room.`}
        </div>
      )}
      {level === 'red' && (
        <div className="storage-drive-note">
          New uploads are refused until the Drive is under {formatBinarySize(limit!)}. Empty Trash or delete files to make room,
          or ask your administrator for a larger quota.
        </div>
      )}
      {/* Emptying Trash is how a Drive makes room, so its Trash is a step away (docs/mocks/drive-settings-to-settings ⑥). */}
      <button type="button" className="storage-drive-trash" onClick={() => navigate('/drive/trash')}>
        Open Trash <RightOutlined />
      </button>
    </div>
  );
}

/**
 * Settings → Storage (docs/mocks/storage-page-rethink/01-board, revision 2): one total, each file once, split in a bar into
 * the Drive's files, its Trash and everything else; then a card for each place the bytes live, saying how it empties. With
 * the Drive off on this server the total is everything else, with no bar and no Drive card. Read when the page opens.
 */
export function StorageSettingsPage() {
  const { data: usage, isError } = useQuery(storageUsageQuery());
  const { data: drive } = useQuery(driveUsageQuery());
  const total = drive?.totalBytes ?? usage?.totalBytes;
  const other = drive ? drive.otherBytes : usage?.totalBytes;
  const driveFiles = drive ? Math.max(0, drive.driveBytes - drive.trashBytes) : 0;
  return (
    <div className="settings-page">
      <SettingsHeader title="Storage" />
      <div className="storage-total" data-setting-anchor={S.storedFiles.anchor}>
        <div className="storage-total-head">
          <span className="storage-total-bytes">{total !== undefined ? formatBinarySize(total) : isError ? 'Could not read this' : '…'}</span>
          {total !== undefined && <span className="storage-total-caption">kept in this account, each file once</span>}
        </div>
        {drive && drive.totalBytes > 0 && (
          <>
            <div className="storage-total-bar" aria-hidden>
              <span className="storage-part-files" style={{ width: share(driveFiles, drive.totalBytes) }} />
              <span className="storage-part-trash" style={{ width: share(drive.trashBytes, drive.totalBytes) }} />
              <span className="storage-part-other" style={{ width: share(drive.otherBytes, drive.totalBytes) }} />
            </div>
            <div className="storage-total-legend">
              <span className="storage-part-files">Drive files {formatBinarySize(driveFiles)}</span>
              <span className="storage-part-trash">Trash {formatBinarySize(drive.trashBytes)}</span>
              <span className="storage-part-other">Everything else {formatBinarySize(drive.otherBytes)}</span>
            </div>
          </>
        )}
      </div>
      {drive && (
        <SettingsCard>
          <DriveBlock drive={drive} />
          {drive.nearQuota && drive.storeUsedBytes !== undefined && drive.storeQuotaBytes !== undefined && (
            <SettingsRow
              title="Drive storage"
              description={
                <span className="settings-storage-full" style={{ color: 'var(--warning)' }}>
                  {drive.storeUsedBytes >= drive.storeQuotaBytes
                    ? "The drive's storage is full. Ask the operator to raise the limit."
                    : `Drive storage is ${Math.floor((drive.storeUsedBytes / drive.storeQuotaBytes) * 100)}% full. Uploads stop at 100%. Ask the operator to raise the limit.`}
                </span>
              }
            />
          )}
        </SettingsCard>
      )}
      {other !== undefined && (
        <SettingsCard>
          <SettingsRow
            title="Everything else"
            description={`Conversation pictures, attachments, evidence files and earlier uploads.${drive?.quotaBytes !== undefined ? " Not counted against the Drive's quota." : ''} Files agents upload expire after 14 days unless evidence keeps them or they are pinned.`}
            control={
              <span className="settings-storage-size">
                {formatBinarySize(other)}
                {usage && ` · ${fileCountLabel(usage.fileCount)}`}
              </span>
            }
          />
        </SettingsCard>
      )}
    </div>
  );
}
