import { useQuery } from '@tanstack/react-query';
import { useNavigate } from 'react-router-dom';
import { ExclamationCircleFilled, RightOutlined } from '@ant-design/icons';
import { formatUiDate, formatUiNumber, type UiLanguage } from '@orbit/shared';
import { SettingsCard, SettingsHeader, SettingsRow } from '../../components/settings';
import { driveUsageQuery, storageUsageQuery, type DriveUsage } from '../../lib/queries';
import { Badge } from '../../components/ui/Badge';
import { Button } from '../../components/ui/Button';
import { Spinner } from '../../components/ui/Spinner';
import { useNow } from '../../components/WatchParts';
import { formatBinarySize, storageFreshness } from '../../lib/drive';
import { englishTranslator, useLocale, type Translator } from '../../lib/locale';
import { PERSONAL_SETTINGS as S } from '../settings/settingsIndex';

/** A week as its Monday reads, in the zone the server counted it in. */
export function weekLabel(weekStart: string, locale: UiLanguage = 'en'): string {
  return formatUiDate(new Date(`${weekStart}T00:00:00Z`), locale, { month: 'short', day: 'numeric', timeZone: 'UTC' });
}

/** "3,120 files". */
function fileCountLabel(count: number, t: Translator['t'] = englishTranslator.t, locale: UiLanguage = 'en'): string {
  return t('settings.storageFilesCount', { count, formatted: formatUiNumber(count, locale) });
}

/** A width for a part of a bar, as a percent of its whole. */
const share = (part: number, whole: number) => `${(Math.max(0, part) / whole) * 100}%`;

/**
 * The Drive's row (docs/mocks/drive-account-quota/02-storage): what it keeps, against its quota where it has one, over a
 * bar blue below 90%, amber with the percent from 90% and red with Full at or past it (the Drive storage pill's thresholds), then
 * what it is made of and, near or at the limit, what happens and how to make room. Older versions live in Trash, so
 * Trash counts them. Beside the figure, when it is being recomputed or how old it is (docs/mocks/drive-usage-states).
 */
function DriveBlock({ drive, refreshFailed }: { drive: DriveUsage; refreshFailed: boolean }) {
  const { t, resolved: locale } = useLocale();
  const navigate = useNavigate();
  const now = useNow();
  const freshness = storageFreshness(drive, new Date(now), refreshFailed, t, locale);
  const limit = drive.quotaBytes;
  const percent = limit !== undefined && limit > 0 ? Math.floor((drive.driveBytes / limit) * 100) : null;
  const level = percent === null ? null : drive.driveBytes >= limit! ? 'red' : percent >= 90 ? 'amber' : 'blue';
  const files = Math.max(0, drive.driveBytes - drive.trashBytes);
  return (
    <div className="storage-drive" data-level={level ?? undefined}>
      <div className="storage-drive-head">
        <span className="settings-row-title">{t('settings.storageDrive')}</span>
        {freshness && (
          <span className="storage-drive-freshness">
            {drive.stale && <Spinner size="small" aria-hidden />}
            {freshness}
          </span>
        )}
        <span className="settings-storage-size">
          <span className="storage-drive-used">{formatBinarySize(drive.driveBytes)}</span>
          {limit !== undefined && t('settings.storageOfLimit', { limit: formatBinarySize(limit) })}
          {level === 'red' && <Badge tone="error">{t('settings.storageFull')}</Badge>}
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
        {t('settings.storageDriveSplit', { files: formatBinarySize(files), trash: formatBinarySize(drive.trashBytes) })}
      </div>
      {level === 'amber' && (
        <div className="storage-drive-note">
          {drive.trashBytes > 0
            ? t('settings.storageNoteNearWithTrash', {
                limit: formatBinarySize(limit!),
                trash: formatBinarySize(drive.trashBytes),
              })
            : t('settings.storageNoteNear', { limit: formatBinarySize(limit!) })}
        </div>
      )}
      {level === 'red' && (
        <div className="storage-drive-note">
          {t('settings.storageNoteFull', { limit: formatBinarySize(limit!) })}
        </div>
      )}
      {/* Emptying Trash is how a Drive makes room, so its Trash is a step away (docs/mocks/drive-settings-to-settings ⑥). */}
      <button type="button" className="storage-drive-trash" onClick={() => navigate('/drive/trash')}>
        {t('settings.storageOpenTrash')} <RightOutlined />
      </button>
    </div>
  );
}

/** The Drive's row while there is no figure to show: the first read on its way, or failed. */
function DriveUnread({ failed, retry }: { failed: boolean; retry: () => void }) {
  const { t } = useLocale();
  return (
    <div className="storage-drive">
      <div className="storage-drive-head">
        <span className="settings-row-title">{t('settings.storageDrive')}</span>
      </div>
      {failed ? (
        <div className="storage-drive-failed">
          <span role="alert">
            <ExclamationCircleFilled aria-hidden /> {t('settings.storageReadFailed')}
          </span>
          <Button size="small" onClick={retry}>
            {t('common.retry')}
          </Button>
        </div>
      ) : (
        <div className="storage-drive-split">{t('settings.storageReading')}</div>
      )}
    </div>
  );
}

/**
 * Settings → Storage (docs/mocks/storage-page-rethink/01-board, revision 2): one total, each file once, split in a bar into
 * the Drive's files, its Trash and everything else; then a card for each place the bytes live, saying how it empties. The
 * total counts the Drive, so there is none until the Drive's figures are read; its card says Reading or Couldn't read
 * meanwhile. A figure already shown stays when reading it again fails. Read when the page opens, and again while stale.
 */
export function StorageSettingsPage() {
  const { t, resolved: locale } = useLocale();
  const { data: usage } = useQuery(storageUsageQuery());
  const { data: drive, isError: driveFailed, refetch: readDrive } = useQuery(driveUsageQuery());
  const other = drive ? drive.otherBytes : usage?.totalBytes;
  const driveFiles = drive ? Math.max(0, drive.driveBytes - drive.trashBytes) : 0;
  return (
    <div className="settings-page">
      <SettingsHeader title={t('settings.pageStorage')} />
      <div className="storage-total" data-setting-anchor={S.storedFiles.anchor}>
        {drive && (
          <div className="storage-total-head">
            <span className="storage-total-bytes">{formatBinarySize(drive.totalBytes)}</span>
            <span className="storage-total-caption">{t('settings.storageKeptCaption')}</span>
          </div>
        )}
        {drive && drive.totalBytes > 0 && (
          <>
            <div className="storage-total-bar" aria-hidden>
              <span className="storage-part-files" style={{ width: share(driveFiles, drive.totalBytes) }} />
              <span className="storage-part-trash" style={{ width: share(drive.trashBytes, drive.totalBytes) }} />
              <span className="storage-part-other" style={{ width: share(drive.otherBytes, drive.totalBytes) }} />
            </div>
            <div className="storage-total-legend">
              <span className="storage-part-files">{t('settings.storageLegendDriveFiles', { size: formatBinarySize(driveFiles) })}</span>
              <span className="storage-part-trash">{t('settings.storageLegendTrash', { size: formatBinarySize(drive.trashBytes) })}</span>
              <span className="storage-part-other">{t('settings.storageLegendOther', { size: formatBinarySize(drive.otherBytes) })}</span>
            </div>
          </>
        )}
      </div>
      {!drive && (
        <SettingsCard>
          <DriveUnread failed={driveFailed} retry={() => void readDrive()} />
        </SettingsCard>
      )}
      {drive && (
        <SettingsCard>
          <DriveBlock drive={drive} refreshFailed={driveFailed} />
          {drive.nearQuota && drive.storeUsedBytes !== undefined && drive.storeQuotaBytes !== undefined && (
            <SettingsRow
              title={t('settings.storageDriveStorage')}
              description={
                <span className="settings-storage-full" style={{ color: 'var(--warning)' }}>
                  {drive.storeUsedBytes >= drive.storeQuotaBytes
                    ? t('settings.storageStoreFull')
                    : t('settings.storageStoreNear', {
                        percent: String(Math.floor((drive.storeUsedBytes / drive.storeQuotaBytes) * 100)),
                      })}
                </span>
              }
            />
          )}
        </SettingsCard>
      )}
      {other !== undefined && (
        <SettingsCard>
          <SettingsRow
            title={t('settings.storageEverythingElse')}
            description={
              drive?.quotaBytes !== undefined
                ? t('settings.storageEverythingElseDescQuota')
                : t('settings.storageEverythingElseDesc')
            }
            control={
              <span className="settings-storage-size">
                {formatBinarySize(other)}
                {usage && ` · ${fileCountLabel(usage.fileCount, t, locale)}`}
              </span>
            }
          />
        </SettingsCard>
      )}
    </div>
  );
}
