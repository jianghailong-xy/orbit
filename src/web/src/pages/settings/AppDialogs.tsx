import { useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { growServiceDisk, listServiceBackups, restoreService, type ServiceBackupList, type ServiceView } from '../../api';
import { Alert } from '../../components/ui/Alert';
import { Button } from '../../components/ui/Button';
import { Dialog } from '../../components/ui/Dialog';
import { Input } from '../../components/ui/Input';
import { NumberInput } from '../../components/ui/NumberInput';
import { Segmented } from '../../components/ui/Segmented';
import { Select } from '../../components/ui/Select';
import { Spinner } from '../../components/ui/Spinner';
import { formatBinarySize } from '../../lib/drive';
import { renderSegments, useLocale } from '../../lib/locale';
import { filePaths, Fact } from './appFacts';
import { listText, when } from './appStatus';
import { restoreUndoDescription } from './restoreUndoCopy';
import { useAppAction } from './useAppAction';

const DAY = 24 * 60 * 60_000;

/** A moment as `<input type="datetime-local">` holds it: this browser's time, to the minute. */
function localMinute(at: Date): string {
  const two = (n: number) => String(n).padStart(2, '0');
  return `${at.getFullYear()}-${two(at.getMonth() + 1)}-${two(at.getDate())}T${two(at.getHours())}:${two(at.getMinutes())}`;
}

/** Brings the app's data back to a minute its database's log reaches, or to one of the copies. */
export function RestoreDialog({ service, onClose, onDone }: { service: ServiceView; onClose: () => void; onDone: () => Promise<void> }) {
  const { t } = useLocale();
  const backupsQ = useQuery({ queryKey: ['services', 'backups', service.id], queryFn: () => listServiceBackups(service.id) });
  return backupsQ.data
    ? <RestoreForm service={service} list={backupsQ.data} onClose={onClose} onDone={onDone} />
    : (
      <Dialog open onClose={onClose} title={t('settings.servicesRestoreDialogTitle', { name: service.name })} width={520} footer={<Button onClick={onClose}>{t('common.cancel')}</Button>}>
        {backupsQ.isError ? <div className="app-form-error" role="alert">{t('settings.servicesRestoreLoadError', { reason: backupsQ.error.message })}</div> : <Spinner />}
      </Dialog>
    );
}

function RestoreForm({ service, list, onClose, onDone }: {
  service: ServiceView; list: ServiceBackupList; onClose: () => void; onDone: () => Promise<void>;
}) {
  const { t, resolved: locale } = useLocale();
  const { moments, backups, restoreUndoOffer } = list;
  const [by, setBy] = useState<'minute' | 'copy'>(moments.length > 0 ? 'minute' : 'copy');
  const [minute, setMinute] = useState(() => (moments[0] ? localMinute(new Date(moments[0].to)) : ''));
  const [copyId, setCopyId] = useState<string | null>(backups[0]?.id ?? null);
  const restore = useAppAction();

  const at = minute ? new Date(minute) : null;
  const reachable = at !== null && moments.some(({ from, to }) => at >= new Date(from) && at <= new Date(to));
  const copy = by === 'copy' ? backups.find(({ id }) => id === copyId) : reachable ? backups.find(({ dataAt }) => new Date(dataAt) <= at) : undefined;
  const to = by === 'copy' ? (copyId ? { backupId: copyId } : null) : reachable ? { at: at.toISOString() } : null;
  const files = filePaths(service);
  const version = service.currentRelease?.sequence;
  const ranges = moments
    .map(({ from, to: end }) => t('settings.servicesRestoreRange', { from: when(from, locale), to: when(end, locale) }))
    .join(t('settings.servicesRestoreRangeJoin'));
  const submit = async () => {
    if (to && await restore.run(() => restoreService(service.id, to))) {
      onClose();
      await onDone();
    }
  };

  return (
    <Dialog open onClose={onClose} busy={restore.busy} title={t('settings.servicesRestoreDialogTitle', { name: service.name })} width={520}
      footer={(
        <>
          <Button onClick={onClose} disabled={restore.busy}>{t('common.cancel')}</Button>
          <Button variant="primary" danger disabled={!to} loading={restore.busy} onClick={() => void submit()}>{t('settings.servicesRestoreSubmit')}</Button>
        </>
      )}>
      <div className="app-dialog">
        {backups.length === 0 ? <p>{t('settings.servicesRestoreNoCopies')}</p> : (
          <>
            {moments.length > 0 && (
              <Segmented aria-label={t('settings.servicesRestoreFromAria')} value={by} onValueChange={setBy}
                options={[{ value: 'minute', label: t('settings.servicesRestoreByMinute') }, { value: 'copy', label: t('settings.servicesRestoreByCopy') }]} />
            )}
            {by === 'minute' ? (
              <>
                <label className="app-field">
                  <span>{t('settings.servicesRestoreGoBackTo')}</span>
                  <Input type="datetime-local" aria-label={t('settings.servicesRestoreGoBackTo')} value={minute} invalid={!reachable} onChange={(e) => setMinute(e.target.value)}
                    min={localMinute(new Date(moments[moments.length - 1].from))} max={localMinute(new Date(moments[0].to))} />
                </label>
                <p className={reachable ? 'app-panel-muted' : 'app-form-error'}>
                  {t(reachable ? 'settings.servicesRestoreReachableHint' : 'settings.servicesRestoreUnreachableHint', { ranges })}
                </p>
              </>
            ) : (
              <div className="app-field">
                <span>{t('settings.servicesRestoreGoBackTo')}</span>
                <Select aria-label={t('settings.servicesRestoreCopyAria')} value={copyId} onValueChange={setCopyId} options={backups.map((one) => ({
                  value: one.id,
                  label: `${when(one.dataAt, locale)} · ${formatBinarySize(one.folders.reduce((sum, { bytes }) => sum + bytes, 0))}${one.kind === 'BEFORE_RESTORE' ? t('settings.servicesRestoreBeforeRestoreNote') : ''}`,
                }))} />
              </div>
            )}
            {to && (
              <div className="app-facts">
                {service.components.some(({ preset }) => preset) && (
                  <Fact title={t('settings.servicesDatabaseTitle')} detail={t('settings.servicesRestoredToTime', { time: when(by === 'minute' ? at!.toISOString() : copy!.dataAt, locale) })} />
                )}
                {files.length > 0 && (
                  <Fact title={t('settings.servicesFilesInTitle', { paths: listText(files, t) })}
                    detail={by === 'copy'
                      ? t('settings.servicesRestoredToTime', { time: when(copy!.dataAt, locale) })
                      : copy
                        ? t('settings.servicesRestoredToLastCopyAt', { time: when(copy.dataAt, locale) })
                        : t('settings.servicesRestoredToLastCopy')} />
                )}
                <Fact title={t('settings.servicesAppVersionTitle')} detail={version ? t('settings.servicesAppVersionStaysVersion', { version: String(version) }) : t('settings.servicesAppVersionStays')} />
              </div>
            )}
            <Alert type="warning" title={t('settings.servicesRestoreWarningTitle')}
              description={restoreUndoDescription(restoreUndoOffer, 'restore', t)} />
          </>
        )}
        {restore.error && <div className="app-form-error" role="alert">{restore.error}</div>}
      </div>
    </Dialog>
  );
}

export function DeleteDialog({ service, onClose, onDelete }: { service: ServiceView; onClose: () => void; onDelete: () => Promise<unknown> }) {
  const { t, segments, resolved: locale } = useLocale();
  const [typed, setTyped] = useState('');
  const remove = useAppAction();
  const parts = service.components.length;
  const kept = service.backup.lastGoodAt !== null;
  return (
    <Dialog open onClose={onClose} busy={remove.busy} title={t('settings.servicesDeleteDialogTitle', { name: service.name })} width={520}
      footer={(
        <>
          <Button onClick={onClose} disabled={remove.busy}>{t('common.cancel')}</Button>
          <Button variant="primary" danger disabled={typed.trim() !== service.name} loading={remove.busy} onClick={() => void remove.run(onDelete)}>{t('settings.servicesDeleteSubmit')}</Button>
        </>
      )}>
      <div className="app-dialog">
        <p>
          {parts === 1
            ? t('settings.servicesDeleteBodyOne')
            : parts === 2
              ? t('settings.servicesDeleteBodyTwo')
              : t('settings.servicesDeleteBodyMany', { count: String(parts) })}
        </p>
        {/* There is no way back from a copy once the app is gone (the API restores an app that exists), so this does not offer one. */}
        {kept ? (
          <Alert type="info" title={t('settings.servicesDeleteBackupsKeptTitle', { date: when(new Date(Date.now() + 30 * DAY).toISOString(), locale) })}
            description={t('settings.servicesDeleteBackupsKeptDesc')} />
        ) : <Alert type="warning" title={t('settings.servicesDeleteNoBackupTitle')} description={t('settings.servicesDeleteNoBackupDesc')} />}
        <label className="app-field">
          <span>{renderSegments(segments('settings.servicesDeleteTypeConfirm', { name: service.name }), { 0: (children) => <b>{children}</b> })}</span>
          <Input aria-label={t('settings.servicesDeleteAppNameAria')} autoComplete="off" value={typed} onChange={(e) => setTyped(e.target.value)} />
        </label>
        {remove.error && <div className="app-form-error" role="alert">{restoreOrRemoveError(remove.error)}</div>}
      </div>
    </Dialog>
  );
}

const restoreOrRemoveError = (err: string) => err;

export function GrowDiskDialog({ service, onClose, onDone }: { service: ServiceView; onClose: () => void; onDone: () => Promise<void> }) {
  const { t } = useLocale();
  const [size, setSize] = useState<number | null>(service.diskGiB * 2);
  const grow = useAppAction();
  const minimum = service.diskGiB + 1;
  const accepted = size !== null && size >= minimum;
  const submit = async () => {
    if (accepted && await grow.run(() => growServiceDisk(service.id, size))) {
      onClose();
      await onDone();
    }
  };
  return (
    <Dialog open onClose={onClose} busy={grow.busy} title={t('settings.servicesGrowDialogTitle', { name: service.name })} width={520}
      footer={(
        <>
          <Button onClick={onClose} disabled={grow.busy}>{t('common.cancel')}</Button>
          <Button variant="primary" danger disabled={!accepted} loading={grow.busy} onClick={() => void submit()}>
            {t(service.state === 'STOPPED' ? 'settings.servicesGrowSubmitStopped' : 'settings.servicesGrowSubmitRunning')}
          </Button>
        </>
      )}>
      <div className="app-dialog">
        <label className="app-field">
          <span>{t('settings.servicesGrowFieldLabel', { current: String(service.diskGiB) })}</span>
          {/* No `min`: the field would hold back a smaller number, or raise it to the minimum, and a size nobody chose would be sent. */}
          <NumberInput aria-label={t('settings.servicesGrowFieldAria')} step={1} precision={0} value={size} onValueChange={setSize} />
        </label>
        {size !== null && !accepted && <div className="app-form-error" role="alert">{t('settings.servicesGrowMinError', { min: String(minimum) })}</div>}
        <Alert type="warning" title={t('settings.servicesGrowWarningTitle')}
          description={t(service.state === 'STOPPED' ? 'settings.servicesGrowWarningStopped' : 'settings.servicesGrowWarningRunning')} />
        {grow.error && <div className="app-form-error" role="alert">{grow.error}</div>}
      </div>
    </Dialog>
  );
}
