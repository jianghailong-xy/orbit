import '../../pages/DrivePage.css';
import { useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { formatUiNumber } from '@orbit/shared';
import { formatSize } from '../../lib/drive';
import { useLocale, type Translator } from '../../lib/locale';
import { useDriveSync, syncRunning, type DriveSync } from '../../lib/driveSyncs';
import { durationText, rateText, timeLeftText } from '../../lib/driveTransfer';
import { Tooltip } from '../ui/Tooltip';

/** Failed paths the card shows before "Show all". */
const FAILED_SHOWN = 5;

function Bar({ fraction, tone, indeterminate, label }: { fraction: number; tone?: 'ok' | 'off' | 'bad'; indeterminate?: boolean; label: string }) {
  const percent = Math.round(Math.min(1, Math.max(0, fraction)) * 100);
  return (
    <div
      className={`drive-xfer-bar${tone ? ` is-${tone}` : ''}${indeterminate ? ' is-indeterminate' : ''}`}
      role="progressbar"
      aria-label={label}
      aria-valuemin={0}
      aria-valuemax={100}
      aria-valuenow={indeterminate ? undefined : percent}
    >
      <span style={indeterminate ? undefined : { width: `${percent}%` }} />
    </div>
  );
}

function took(sync: DriveSync, t: Translator['t']): string {
  return sync.endedAt ? t('drive.syncInDuration', { duration: durationText(Date.parse(sync.endedAt) - Date.parse(sync.startedAt), t) }) : '';
}

/**
 * An agent's drive_sync (or documents_sync) call as its sync's card (board docs/mocks/drive-sync-card): the same live numbers as the
 * Drive tray, kept current after the agent's turn ends, since the sync runs in the background. The card stays open
 * when the sync ends; Hide folds a clean one to one line.
 */
export function DriveSyncCard({ syncId }: { syncId: string }) {
  const { t, resolved } = useLocale();
  const sync = useDriveSync(syncId);
  const navigate = useNavigate();
  const running = sync ? syncRunning(sync) : false;
  const clean = !!sync && sync.status === 'DONE' && sync.failedCount === 0;
  const [open, setOpen] = useState(true);
  const [allFailed, setAllFailed] = useState(false);

  const count = (n: number) => formatUiNumber(n, resolved);
  const files = (n: number) => t('drive.fileCount', { count: n, formatted: count(n) });

  if (!sync) {
    return (
      <div className="drive-xfer-fold">
        <span className="drive-xfer-muted">{t('drive.syncPending')}</span>
      </div>
    );
  }
  const openFolder = sync.destEntryId
    ? () => navigate(`/drive?${new URLSearchParams({ folder: sync.destEntryId! })}`)
    : null;
  const folderLink = (
    <button type="button" className="drive-xfer-link" onClick={openFolder ?? undefined} disabled={!openFolder}>
      {sync.destPath}
    </button>
  );

  if (clean && !open) {
    const nothing = sync.filesDone === 0;
    return (
      <div className="drive-xfer-fold drive-sync">
        <span className="drive-xfer-tick" aria-hidden="true">
          ✓
        </span>
        <button type="button" className="drive-xfer-fold-open" aria-expanded={false} onClick={() => setOpen(true)}>
          {nothing ? t('drive.syncAlreadyUpToDateColon') : t('drive.syncSyncedFilesTo', { files: files(sync.filesDone) })}
        </button>
        {folderLink}
        <span className="drive-xfer-muted">
          {nothing
            ? ` · ${t('drive.syncFilesChecked', { count: count(sync.filesSame) })}${took(sync, t)}`
            : ` · ${formatSize(sync.bytesSent)}${took(sync, t)}${sync.filesSame ? ` · ${t('drive.syncAlreadySame', { count: count(sync.filesSame) })}` : ''}`}
          {sync.filesDeleted ? ` · ${t('drive.syncMovedToTrash', { count: count(sync.filesDeleted) })}` : ''}
        </span>
      </div>
    );
  }

  const failed = sync.status === 'FAILED';
  const nothing = clean && sync.filesDone === 0;
  const stopped = sync.status === 'STOPPED';
  const title = running
    ? t('drive.syncTitleRunning')
    : failed
      ? t('drive.syncTitleFailed')
      : stopped
        ? t('drive.syncTitleStopped')
        : nothing
          ? t('drive.syncAlreadyUpToDate')
          : sync.failedCount
            ? t('drive.syncSyncedOfFiles', {
                done: count(sync.filesDone),
                total: count(sync.filesTotal ?? sync.filesDone + sync.failedCount),
              })
            : t('drive.syncSyncedFiles', { files: files(sync.filesDone) });
  const icon = running ? '⟳' : clean ? '✓' : stopped ? '■' : '!';
  const iconTone = running || stopped ? '' : clean ? ' is-ok' : ' is-bad';
  const fraction = sync.bytesTotal ? sync.bytesSent / sync.bytesTotal : 0;
  const shown = allFailed ? sync.failed : sync.failed.slice(0, FAILED_SHOWN);
  const more = sync.failedCount - shown.length;

  return (
    <section className={`drive-xfer drive-sync${sync.failedCount || failed ? ' has-failed' : ''}`} aria-label={t('drive.syncToDriveAria')}>
      <header className="drive-xfer-head">
        <span className={`drive-xfer-icon${iconTone}`} aria-hidden="true">
          {icon}
        </span>
        <span className="drive-xfer-title">{title}</span>
        <span className="drive-xfer-folder">{sync.destPath}</span>
        {running && <span className="drive-sync-chip">{t('drive.syncBackground')}</span>}
        <span className="drive-xfer-actions">
          {openFolder && (
            <button type="button" onClick={openFolder}>
              {t('drive.syncOpenFolder')}
            </button>
          )}
          {clean && (
            <button type="button" aria-expanded onClick={() => setOpen(false)}>
              {t('drive.hide')}
            </button>
          )}
        </span>
      </header>
      {failed && sync.error ? (
        <div className="drive-sync-error">{sync.error}</div>
      ) : (
        <div className="drive-xfer-sum">
          {sync.status === 'CHECKING' ? (
            <>
              <Bar fraction={0} indeterminate label={t('drive.syncCheckingLabel')} />
              <div className="drive-xfer-stats">
                <span>
                  <b>{t('drive.syncCheckingLead')}</b>{t('drive.syncSoFar', { seen: count(sync.filesSeen) })}
                </span>
              </div>
            </>
          ) : (
            <>
              <Bar
                fraction={clean || (!running && !stopped) ? 1 : fraction}
                tone={clean ? 'ok' : stopped ? 'off' : running ? undefined : 'ok'}
                label={t('drive.syncSyncedLabel')}
              />
              <div className="drive-xfer-stats">
                <span>
                  {running || stopped ? (
                    <>
                      <b>
                        {t('drive.syncFilesOf', { done: count(sync.filesDone), total: count(sync.filesTotal ?? 0) })}
                      </b>
                      {stopped ? t('drive.syncSyncedWord') : ''} · {t('drive.bytesOf', { sent: formatSize(sync.bytesSent), total: formatSize(sync.bytesTotal ?? 0) })}
                    </>
                  ) : nothing ? (
                    <>
                      <b>{t('drive.syncFilesChecked', { count: count(sync.filesSame) })}</b>
                      {took(sync, t)}
                    </>
                  ) : (
                    <>
                      {sync.failedCount ? <b>{t('drive.syncFailedCount', { count: count(sync.failedCount) })}</b> : <b>{files(sync.filesDone)}</b>} ·{' '}
                      {formatSize(sync.bytesSent)}
                      {took(sync, t)}
                    </>
                  )}
                  {!running && sync.filesDeleted ? ` · ${t('drive.syncMovedToTrash', { count: count(sync.filesDeleted) })}` : ''}
                </span>
                {running && sync.rate ? (
                  <span className="drive-xfer-pace">
                    {[rateText(sync.rate), sync.bytesTotal ? timeLeftText(sync.bytesTotal - sync.bytesSent, sync.rate, t) : null]
                      .filter(Boolean)
                      .join(' · ')}
                  </span>
                ) : (
                  !running &&
                  !nothing &&
                  sync.filesSame > 0 && <span className="drive-xfer-pace">{t('drive.syncAlreadySame', { count: count(sync.filesSame) })}</span>
                )}
              </div>
              {running && sync.currentPath && (
                <div className="drive-sync-current">
                  ↑ <span>{sync.currentPath}</span>
                </div>
              )}
            </>
          )}
          {(running || sync.status === 'CHECKING') && (
            <div className="drive-sync-meta">
              {sync.filesSame > 0 && (
                <span>
                  <b>{count(sync.filesSame)}</b>{t('drive.syncAlreadySameTail')}
                </span>
              )}
              <span>
                {t('drive.syncFromLead')}<b>{sync.sourceName}/</b>
              </span>
            </div>
          )}
        </div>
      )}
      {sync.failed.length > 0 && (
        <ul className="drive-xfer-list">
          {shown.map((f) => (
            <Tooltip key={f.path} content={f.path} truncatedOnly mono>
              <li className="drive-xfer-row is-failed">
                <span className="drive-xfer-mark" aria-hidden="true">
                  ✕
                </span>
                <span className="drive-xfer-name">{f.path}</span>
                <span className="drive-xfer-size">{f.error}</span>
              </li>
            </Tooltip>
          ))}
          {more > 0 && (
            <li className="drive-xfer-more">
              {allFailed || shown.length === sync.failed.length ? (
                <span className="drive-xfer-muted">{t('drive.syncMoreFailures', { count: count(more) })}</span>
              ) : (
                <button type="button" onClick={() => setAllFailed(true)}>
                  {t('drive.syncShowAllCount', { count: count(sync.failedCount) })}
                </button>
              )}
            </li>
          )}
        </ul>
      )}
    </section>
  );
}
