import { useQuery } from '@tanstack/react-query';
import { useNavigate } from 'react-router-dom';
import { useLocale } from '../../lib/locale';
import { driveUsageQuery } from '../../lib/queries';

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
  const { t } = useLocale();
  const navigate = useNavigate();
  const { data: drive } = useQuery(driveUsageQuery());
  const s = driveStorageState(drive);
  if (s.level === 'ok') return null;
  const label =
    s.level === 'red'
      ? t('drive.storageFullPill')
      : s.quotaLevel === 'amber'
        ? t('drive.storageQuotaPercentPill', { percent: String(s.quotaPercent ?? 90) })
        : t('drive.storageStorePercentPill', { percent: String(s.storePercent ?? 90) });
  return (
    <button type="button" className="drive-storage-pill" data-level={s.level} onClick={() => navigate('/settings/storage')}>
      {label}
    </button>
  );
}
