import { useQuery } from '@tanstack/react-query';
import { useNavigate } from 'react-router-dom';
import { RightOutlined } from '@ant-design/icons';
import { SettingsCard, SettingsHeader, SettingsRow, SettingsSection } from '../../components/settings';
import { driveUsageQuery, storageUsageQuery, type DriveUsage, type StorageUsage } from '../../lib/queries';
import { Badge } from '../../components/ui/Badge';
import { formatBinarySize } from '../../lib/drive';
import { encodeId } from '../../lib/idCodec';
import { PERSONAL_SETTINGS as S } from '../settings/settingsIndex';

/** A week as its Monday reads, in the zone the server counted it in. */
export function weekLabel(weekStart: string): string {
  return new Date(`${weekStart}T00:00:00Z`).toLocaleDateString('en-US', { month: 'short', day: 'numeric', timeZone: 'UTC' });
}

/** How much a file count and a size come to. */
function storedValue({ totalBytes, fileCount }: StorageUsage): string {
  return `${formatBinarySize(totalBytes)} · ${fileCount.toLocaleString('en-US')} ${fileCount === 1 ? 'file' : 'files'}`;
}

/** A section of rows, each a name and a size. Nothing at all when there are no rows. */
function UsageSection({ title, rows }: { title: string; rows: { key: string; name: string; size: string; to: string }[] }) {
  const navigate = useNavigate();
  if (rows.length === 0) return null;
  return (
    <SettingsSection title={title}>
      <SettingsCard>
        {rows.map(({ key, name, size, to }) => (
          <button key={key} type="button" className="workspace-machine-choice storage-usage-choice" onClick={() => navigate(to)}>
            <SettingsRow
              title={name}
              control={<><span className="settings-storage-size">{size}</span><RightOutlined className="storage-usage-chevron" /></>}
            />
          </button>
        ))}
      </SettingsCard>
    </SettingsSection>
  );
}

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
          <span style={{ width: `${Math.min(100, percent!)}%` }} />
        </div>
      )}
      <div className="storage-drive-split">
        Files {formatBinarySize(files)} · Trash {formatBinarySize(drive.trashBytes)}, older versions included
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

/** Settings → Storage: what this account keeps in Drive, the drive and everything else, each byte once. Read when the page opens. */
export function StorageSettingsPage() {
  const { data: usage, isError } = useQuery(storageUsageQuery());
  const { data: drive } = useQuery(driveUsageQuery());
  return (
    <div className="settings-page">
      <SettingsHeader title="Storage" />
      <SettingsCard>
        <SettingsRow
          anchor={S.storedFiles.anchor}
          title={S.storedFiles.title}
          description={S.storedFiles.description}
          control={
            <div className="settings-storage-value" style={{ color: 'var(--text-2)' }}>
              {usage ? storedValue(usage) : isError ? 'Could not read this' : '…'}
            </div>
          }
        />
      </SettingsCard>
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
          <SettingsRow
            title="Everything else"
            description={`Conversation pictures, attachments, evidence files and earlier file uploads${drive.quotaBytes === undefined ? '' : ' · not limited'}`}
            control={<span className="settings-storage-size">{formatBinarySize(drive.otherBytes)}</span>}
          />
          <SettingsRow title="Total" control={<span className="settings-storage-size">{formatBinarySize(drive.totalBytes)}</span>} />
        </SettingsCard>
      )}
      {usage && (
        <>
          <UsageSection
            title="Largest projects"
            rows={usage.projects.map(({ projectId, title, bytes }) => ({ key: projectId, name: title, size: formatBinarySize(bytes), to: `/settings/storage/projects/${encodeId(projectId)}` }))}
          />
          <UsageSection
            title="Largest tasks"
            rows={usage.tasks.map(({ taskId, title, bytes }) => ({ key: taskId, name: title, size: formatBinarySize(bytes), to: `/settings/storage/tasks/${encodeId(taskId)}` }))}
          />
          <UsageSection
            title="Added each week"
            rows={[...usage.weeks].reverse().map(({ weekStart, bytes }) => ({
              key: weekStart,
              name: `Week of ${weekLabel(weekStart)}`,
              size: formatBinarySize(bytes),
              to: `/settings/storage/weeks/${weekStart}`,
            }))}
          />
        </>
      )}
    </div>
  );
}
