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
import { filePaths, Fact } from './appFacts';
import { listText, when } from './appStatus';
import { useAppAction } from './useAppAction';

const DAY = 24 * 60 * 60_000;

/** A moment as `<input type="datetime-local">` holds it: this browser's time, to the minute. */
function localMinute(at: Date): string {
  const two = (n: number) => String(n).padStart(2, '0');
  return `${at.getFullYear()}-${two(at.getMonth() + 1)}-${two(at.getDate())}T${two(at.getHours())}:${two(at.getMinutes())}`;
}

/** Brings the app's data back to a minute its database's log reaches, or to one of the copies. */
export function RestoreDialog({ service, onClose, onDone }: { service: ServiceView; onClose: () => void; onDone: () => Promise<void> }) {
  const backupsQ = useQuery({ queryKey: ['services', 'backups', service.id], queryFn: () => listServiceBackups(service.id) });
  return backupsQ.data
    ? <RestoreForm service={service} list={backupsQ.data} onClose={onClose} onDone={onDone} />
    : (
      <Dialog open onClose={onClose} title={`Restore ${service.name}`} width={520} footer={<Button onClick={onClose}>Cancel</Button>}>
        {backupsQ.isError ? <div className="app-form-error" role="alert">Couldn’t load the backups: {backupsQ.error.message}</div> : <Spinner />}
      </Dialog>
    );
}

function RestoreForm({ service, list, onClose, onDone }: {
  service: ServiceView; list: ServiceBackupList; onClose: () => void; onDone: () => Promise<void>;
}) {
  const { moments, backups } = list;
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
  const submit = async () => {
    if (to && await restore.run(() => restoreService(service.id, to))) {
      onClose();
      await onDone();
    }
  };

  return (
    <Dialog open onClose={onClose} busy={restore.busy} title={`Restore ${service.name}`} width={520}
      footer={(
        <>
          <Button onClick={onClose} disabled={restore.busy}>Cancel</Button>
          <Button variant="primary" danger disabled={!to} loading={restore.busy} onClick={() => void submit()}>Restore data</Button>
        </>
      )}>
      <div className="app-dialog">
        {backups.length === 0 ? <p>This app has no copy to restore from yet.</p> : (
          <>
            {moments.length > 0 && (
              <Segmented aria-label="Restore from" value={by} onValueChange={setBy}
                options={[{ value: 'minute', label: 'A minute you choose' }, { value: 'copy', label: 'One of the copies' }]} />
            )}
            {by === 'minute' ? (
              <>
                <label className="app-field">
                  <span>Go back to</span>
                  <Input type="datetime-local" aria-label="Go back to" value={minute} invalid={!reachable} onChange={(e) => setMinute(e.target.value)}
                    min={localMinute(new Date(moments[moments.length - 1].from))} max={localMinute(new Date(moments[0].to))} />
                </label>
                <p className={reachable ? 'app-panel-muted' : 'app-form-error'}>
                  {reachable ? 'Any minute' : 'The database can be brought back to any minute'} from {moments.map(({ from, to: end }) => `${when(from)} to ${when(end)}`).join(', or from ')}.
                </p>
              </>
            ) : (
              <div className="app-field">
                <span>Go back to</span>
                <Select aria-label="Copy" value={copyId} onValueChange={setCopyId} options={backups.map((one) => ({
                  value: one.id,
                  label: `${when(one.dataAt)} · ${formatBinarySize(one.folders.reduce((sum, { bytes }) => sum + bytes, 0))}${one.kind === 'BEFORE_RESTORE' ? ' · made before a restore' : ''}`,
                }))} />
              </div>
            )}
            {to && (
              <div className="app-facts">
                {service.components.some(({ preset }) => preset) && (
                  <Fact title="Database" detail={`Restored to ${when(by === 'minute' ? at!.toISOString() : copy!.dataAt)}`} />
                )}
                {files.length > 0 && (
                  <Fact title={`Files in ${listText(files)}`}
                    detail={by === 'copy' ? `Restored to ${when(copy!.dataAt)}`
                      : copy ? `Restored to ${when(copy.dataAt)}, the last copy before that` : 'Restored to the last copy before that'} />
                )}
                <Fact title="App version" detail={version ? `Stays on version ${version}` : 'Stays as it is'} />
              </div>
            )}
            <Alert type="warning" title="Changes made after this time are removed"
              description={service.restoreOffersUndo
                ? 'The app is offline while it restores. Orbit saves the current data first, so you can undo this for 7 days.'
                : 'The app is offline while it restores. There is no current data to save, so this restore cannot be undone.'} />
          </>
        )}
        {restore.error && <div className="app-form-error" role="alert">{restore.error}</div>}
      </div>
    </Dialog>
  );
}

export function DeleteDialog({ service, onClose, onDelete }: { service: ServiceView; onClose: () => void; onDelete: () => Promise<unknown> }) {
  const [typed, setTyped] = useState('');
  const remove = useAppAction();
  const parts = service.components.length;
  const kept = service.backup.lastGoodAt !== null;
  return (
    <Dialog open onClose={onClose} busy={remove.busy} title={`Delete ${service.name}?`} width={520}
      footer={(
        <>
          <Button onClick={onClose} disabled={remove.busy}>Cancel</Button>
          <Button variant="primary" danger disabled={typed.trim() !== service.name} loading={remove.busy} onClick={() => void remove.run(onDelete)}>Delete app</Button>
        </>
      )}>
      <div className="app-dialog">
        <p>This takes the app offline and deletes {parts === 1 ? 'it' : parts === 2 ? 'both components' : `all ${parts} components`}, {parts === 1 ? 'its' : 'their'} disk and {parts === 1 ? 'its' : 'their'} secrets.</p>
        {/* There is no way back from a copy once the app is gone (the API restores an app that exists), so this does not offer one. */}
        {kept ? (
          <Alert type="info" title={`Backups are kept until ${when(new Date(Date.now() + 30 * DAY).toISOString())}`}
            description="This page cannot restore an app once it is deleted. To be able to bring the app back yourself, stop it instead." />
        ) : <Alert type="warning" title="There is no backup of this app" description="Its data cannot be recovered after this." />}
        <label className="app-field">
          <span>Type <b>{service.name}</b> to confirm</span>
          <Input aria-label="App name" autoComplete="off" value={typed} onChange={(e) => setTyped(e.target.value)} />
        </label>
        {remove.error && <div className="app-form-error" role="alert">{remove.error}</div>}
      </div>
    </Dialog>
  );
}

export function GrowDiskDialog({ service, onClose, onDone }: { service: ServiceView; onClose: () => void; onDone: () => Promise<void> }) {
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
    <Dialog open onClose={onClose} busy={grow.busy} title={`Grow the disk of ${service.name}`} width={520}
      footer={(
        <>
          <Button onClick={onClose} disabled={grow.busy}>Cancel</Button>
          <Button variant="primary" danger disabled={!accepted} loading={grow.busy} onClick={() => void submit()}>
            {service.state === 'STOPPED' ? 'Grow disk' : 'Grow disk and restart'}
          </Button>
        </>
      )}>
      <div className="app-dialog">
        <label className="app-field">
          <span>New size in GiB, now {service.diskGiB}</span>
          {/* No `min`: the field would hold back a smaller number, or raise it to the minimum, and a size nobody chose would be sent. */}
          <NumberInput aria-label="New size in GiB" step={1} precision={0} value={size} onValueChange={setSize} />
        </label>
        {size !== null && !accepted && <div className="app-form-error" role="alert">A disk can only grow, so enter at least {minimum} GiB.</div>}
        <Alert type="warning" title="A disk cannot be made smaller again"
          description={service.state === 'STOPPED'
            ? 'The app is stopped and stays stopped. Its data stays.'
            : 'The app restarts to get the new size and is offline while it does. Its data stays.'} />
        {grow.error && <div className="app-form-error" role="alert">{grow.error}</div>}
      </div>
    </Dialog>
  );
}
