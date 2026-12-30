import { useEffect, useRef, useState, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import { CloseOutlined, CopyOutlined, ExportOutlined, LockOutlined } from '@ant-design/icons';
import { useMutation, useQuery } from '@tanstack/react-query';
import {
  deleteService, getServiceLogs, restartService, restoreService, rollbackService, setServiceVisibility, startService, stopService,
  type ServiceState, type ServiceView,
} from '../../api';
import { Alert } from '../../components/ui/Alert';
import { Button } from '../../components/ui/Button';
import { ConfirmDialog } from '../../components/ui/ConfirmDialog';
import { Popconfirm } from '../../components/ui/Popconfirm';
import { SidePanel } from '../../components/ui/SidePanel';
import { Switch } from '../../components/ui/Switch';
import { NARROW_SETTINGS_QUERY } from '../../components/settings/SettingsLayout';
import { roleAtLeast, useMayWork, useTeam } from '../../lib/accounts';
import { copyText } from '../../lib/clipboard';
import { formatBinarySize } from '../../lib/drive';
import { PANEL_BREAKPOINT, useSideFit } from '../../lib/panelLayout';
import { useRightSlot, useSlotOccupant } from '../../lib/rightSlot';
import { savedSidebarWidth } from '../../lib/sidebarWidth';
import { useToast } from '../../lib/toast';
import { useMediaQuery } from '../../lib/useMediaQuery';
import { usePanelWidth } from '../../lib/usePanelWidth';
import { AppConfiguration } from './AppConfiguration';
import { DeleteDialog, GrowDiskDialog, RestoreDialog } from './AppDialogs';
import { Fact, filePaths } from './appFacts';
import {
  appProblem, AppStateBadge, Badge, coresText, isRestoring, listText, PartIcon, partKind, publicLabel, since, when,
} from './appStatus';

const WEEK = 7 * 24 * 60 * 60_000;
const LIVE_LOG_STATES = new Set<ServiceState>(['PROVISIONING', 'DEPLOYING', 'RUNNING', 'CRASH_LOOP']);
/** The states a deploy, a return, a restore and a larger disk can begin in. */
const SETTLED_STATES = new Set<ServiceState>(['RUNNING', 'STOPPED', 'FAILED', 'CRASH_LOOP']);
/** Lines of each component when all are shown together, and of one shown alone. */
const LOG_TAIL = { all: 50, one: 200 };
const PANEL_WIDTH = { key: 'orbit.appPanelWidth', initial: 480, min: 360, max: 800 };
/** What the list keeps beside the panel. */
const KEEP_MAIN = 360;
/** Something drawn over the page that takes Esc for itself. */
const OVERLAY = '[role="dialog"], [role="alertdialog"], [aria-modal="true"], [role="menu"], [role="listbox"]';

interface Props {
  service: ServiceView;
  /** The Settings window, whose row the panel is a column of. */
  shell: HTMLElement;
  onClose: () => void;
  /** Another panel took the right-hand slot. */
  onEvict: () => void;
  onChanged: () => Promise<void>;
  onDeleted: () => void;
}

/** One app's details, in the window's one right-hand panel: beside the list where it fits, else over it. */
export function AppPanel({ service, shell, onClose, onEvict, onChanged, onDeleted }: Props) {
  const toast = useToast();
  const [dialog, setDialog] = useState<'restore' | 'undo' | 'delete' | 'grow' | 'return' | null>(null);
  const close = () => setDialog(null);
  const action = useMutation({
    mutationFn: (kind: 'start' | 'stop' | 'restart') =>
      (kind === 'start' ? startService : kind === 'stop' ? stopService : restartService)(service.id),
    onSuccess: (_res, kind) => {
      toast.success(kind === 'start' ? 'App starting' : kind === 'stop' ? 'App stopping' : 'App restarting');
      void onChanged();
    },
    onError: (e: Error) => toast.error('Action failed', e.message),
  });

  const problem = appProblem(service);
  const team = useTeam();
  const canManage = !team || roleAtLeast(team.role, 'ADMIN');
  const canWork = useMayWork();
  const busy = action.isPending || service.state === 'STOPPING';
  const settled = SETTLED_STATES.has(service.state) && !busy && canWork;
  const canRestoreBackup = service.canRestore && canWork && !busy;
  const { restore } = service.backup;
  const button = (kind: 'start' | 'stop' | 'restart', label: string, states: ServiceState[]) => states.includes(service.state) && (
    <Button size="small" disabled={busy || !canWork} loading={action.isPending && action.variables === kind} onClick={() => action.mutate(kind)}>{label}</Button>
  );

  const { width, resizing, handleProps } = usePanelWidth({
    ...PANEL_WIDTH, edge: 'left',
    keepBeside: (handle) => {
      const main = handle?.previousElementSibling?.clientWidth;
      const panel = handle?.nextElementSibling?.clientWidth;
      return main && panel ? Math.max(PANEL_WIDTH.initial, main + panel - KEEP_MAIN) : Infinity;
    },
  });
  const fit = useSideFit(shell, { width: PANEL_WIDTH.initial, keepMain: savedSidebarWidth() + KEEP_MAIN, dockAt: PANEL_BREAKPOINT.desktop });
  const phone = useMediaQuery(NARROW_SETTINGS_QUERY);
  const mode = phone ? 'phone' : fit;

  // Help and the guide draw in this panel's place, and closing them comes back to it as it was left.
  const [slotHost, setSlotHost] = useState<HTMLDivElement | null>(null);
  const { top } = useRightSlot();
  const hosting = top !== undefined && top.id !== 'app';
  useSlotOccupant('app', true, onEvict, service.name, slotHost ?? undefined);

  // Esc closes the panel however it stands. Read in the capture phase, as Help's is: Settings' own Esc leaves Settings,
  // and a dialog over the panel is still there to take the key for itself.
  const latestClose = useRef(onClose);
  latestClose.current = onClose;
  useEffect(() => {
    if (hosting) return;
    const onKey = (event: KeyboardEvent) => {
      if (event.key !== 'Escape' || event.defaultPrevented || event.isComposing || document.querySelector(OVERLAY)) return;
      event.preventDefault();
      latestClose.current();
    };
    window.addEventListener('keydown', onKey, true);
    return () => window.removeEventListener('keydown', onKey, true);
  }, [hosting]);

  const panel = useRef<HTMLElement>(null);
  useEffect(() => panel.current?.focus({ preventScroll: true }), []);

  return createPortal(
    <SidePanel
      ref={panel}
      tabIndex={-1}
      mode={mode}
      width={mode === 'docked' ? width : mode === 'over' ? PANEL_WIDTH.initial : undefined}
      resize={{ handleProps: { ...handleProps, 'aria-label': 'Resize app details', className: `help-panel-resizer${resizing ? ' resizing' : ''}` } }}
      className={`app-panel${hosting ? ' is-task-host' : ''}`}
      label={hosting ? undefined : service.name}
    >
      {hosting && <div className="session-project-task-host" ref={setSlotHost} />}
      <div className="app-panel-view" hidden={hosting}>
        <header className="session-col-head session-folder-head app-panel-head">
          <span className="session-folder-titles">
            <span className="app-panel-title"><span className="session-folder-title">{service.name}</span><AppStateBadge service={service} /></span>
            {service.purpose && <span className="session-folder-workspace">{service.purpose}</span>}
          </span>
          <button type="button" className="session-folder-back session-project-page-close" aria-label="Close" onClick={onClose}><CloseOutlined /></button>
        </header>
        <div className="session-col-list autohide-scrollbar">
          <div className="app-panel-body" data-service-id={service.id}>
            <Progress service={service} />
            {problem && <Alert type={problem.tone === 'danger' ? 'error' : 'warning'} title={problem.text} />}
            <DeployFailure service={service} />
            {restore?.state === 'FAILED' && restore.endedAt && Date.now() - Date.parse(restore.endedAt) < WEEK && (
              <Alert type="warning" title="The last restore failed" description={`${restore.failure ?? ''} The app’s data was not changed.`.trim()} />
            )}

            <Address service={service} canManage={canManage} onChanged={onChanged} />
            <Components service={service} />
            <Backups service={service} canRestore={canRestoreBackup} onRestore={() => setDialog('restore')} onUndo={() => setDialog('undo')} />
            <Disk service={service} canGrow={settled} onGrow={() => setDialog('grow')} />
            <Versions service={service} canReturn={settled} onReturn={() => setDialog('return')} />
            <Logs service={service} />
            <AppConfiguration service={service} canManage={canManage} canWork={canWork} onChanged={onChanged} onRestart={() => action.mutate('restart')} restarting={action.isPending} />

            <section className="app-panel-section" data-section="controls">
              <div className="app-panel-heading">Controls</div>
              <div className="app-panel-actions">
                {button('start', 'Start app', ['STOPPED', 'FAILED', 'CRASH_LOOP', 'AWAITING_SECRETS'])}
                {button('stop', 'Stop app', ['RUNNING', 'DEPLOYING', 'PROVISIONING', 'QUEUED', 'CRASH_LOOP'])}
                {button('restart', 'Restart app', ['RUNNING', 'DEPLOYING', 'CRASH_LOOP'])}
                <Button size="small" danger disabled={busy || !canWork} onClick={() => setDialog('delete')}>Delete…</Button>
              </div>
            </section>
          </div>
        </div>
      </div>

      {dialog === 'restore' && <RestoreDialog service={service} onClose={close} onDone={onChanged} />}
      {dialog === 'grow' && <GrowDiskDialog service={service} onClose={close} onDone={onChanged} />}
      {dialog === 'delete' && (
        <DeleteDialog service={service} onClose={close} onDelete={async () => {
          await deleteService(service.id);
          toast.success('App deleted');
          onDeleted();
        }} />
      )}
      <ConfirmDialog
        open={dialog === 'undo'}
        onClose={close}
        title="Undo the last restore?"
        description={service.restoreOffersUndo
          ? 'The app’s data goes back to how it was just before the restore, and changes made since then are removed. The app is offline while this runs. Orbit saves the current data first, so you can undo this too for 7 days.'
          : 'The app’s data goes back to how it was just before the restore, and changes made since then are removed. The app is offline while this runs. There is no current data to save, so this undo cannot be reversed.'}
        confirmText="Undo restore"
        danger
        onConfirm={async () => { await restoreService(service.id, { backupId: restore!.undoBackupId! }); await onChanged(); }}
      />
      <ConfirmDialog
        open={dialog === 'return'}
        onClose={close}
        title={`Go back to version ${service.previousRelease?.sequence}?`}
        description="This changes the code and its environment variables. The app’s data and secrets stay as they are now. The app is offline while the version starts, usually for about a minute."
        confirmText="Go back"
        onConfirm={async () => { await rollbackService(service.id); await onChanged(); }}
      />
    </SidePanel>,
    shell,
  );
}

/** What Orbit is doing with the app now, and how long that takes. */
function Progress({ service }: { service: ServiceView }) {
  const { state, nextRelease, currentRelease, backup } = service;
  if (state === 'AWAITING_SECRETS') {
    const missing = service.components.flatMap(({ name, secrets }) => secrets.filter(({ required, set }) => required && !set).map((secret) => `${secret.name} (${name})`));
    return <Alert type="warning" title="Waiting for secrets" description={`The app starts once it has ${missing.length ? listText(missing) : 'its secrets'}. Set them under Configuration.`} />;
  }
  if (state === 'QUEUED') return <Alert type="info" title="Waiting for room to start" description="The app starts by itself once the cluster has room for it." />;
  if (isRestoring(service)) {
    return <Alert type="info" title={`Restoring the data${backup.restore?.targetAt ? ` of ${when(backup.restore.targetAt)}` : ' from a copy'}`}
      description="The app is offline while it restores. If the restore fails, the data stays as it was." />;
  }
  if (!['PROVISIONING', 'DEPLOYING'].includes(state) || service.health === 'UNHEALTHY') return null;
  if (!nextRelease) return <Alert type="info" title="Starting" description="The app is offline until it passes its health check." />;
  return currentRelease ? (
    <Alert type="info" title={`Deploying version ${nextRelease.sequence}`}
      description={`The app is offline while its data is copied and the new version starts, usually for about a minute. If version ${nextRelease.sequence} does not become healthy, Orbit goes back to version ${currentRelease.sequence}. That can take more than 6 minutes.`} />
  ) : <Alert type="info" title="Starting for the first time" description="This usually takes a few minutes." />;
}

function DeployFailure({ service }: { service: ServiceView }) {
  const failed = service.lastDeployFailure;
  // A newer deploy is under way: this one is history.
  if (!failed || service.nextRelease) return null;
  return (
    <Alert type="warning"
      title={`Version ${failed.sequence} did not start, so Orbit went back to ${service.currentRelease ? `version ${service.currentRelease.sequence}` : 'the version before it'}`}
      description={`${failed.failure ?? ''} The app and its data are as they were before the deploy.`.trim()} />
  );
}

function Address({ service, canManage = true, onChanged }: Pick<Props, 'service' | 'onChanged'> & { canManage?: boolean }) {
  const toast = useToast();
  const visibility = useMutation({
    mutationFn: ({ next, untilTurnedOff }: { next: 'owner' | 'public'; untilTurnedOff?: boolean }) => setServiceVisibility(service.id, next, untilTurnedOff),
    onSuccess: (updated) => {
      toast.success(updated.visibility === 'public' ? 'App is now public' : 'Only you can open the app now');
      void onChanged();
    },
    onError: (e: Error) => toast.error("Couldn't change who can open the app", e.message),
  });
  const { url } = service;
  const isPublic = service.visibility === 'public';
  const noBackups = service.backup.state === 'OFF';
  return (
    <section className="app-panel-section" data-section="address">
      <div className="app-panel-heading">Address & access</div>
      {!url ? <p className="app-panel-muted">This app has no address. Only its own components can reach it.</p> : (
        <>
          <div className="app-panel-url-row">
            <a className="app-panel-url" href={url} target="_blank" rel="noreferrer">{url} <ExportOutlined /></a>
            <Button size="small" icon={<CopyOutlined />}
              onClick={() => void copyText(url).then((ok) => (ok ? toast.success('Address copied') : toast.error("Couldn't copy the address")))}>
              Copy
            </Button>
          </div>
          <div className="app-panel-vis-row">
            <span>{isPublic ? publicLabel(service) : 'Only you, signed in to Orbit'}</span>
            <Switch aria-label="Public" checked={isPublic} loading={visibility.isPending} disabled={!canManage || service.publicBlocked}
              onCheckedChange={(on) => visibility.mutate({ next: on ? 'public' : 'owner' })} />
          </div>
          {service.publicBlocked ? (
            <p className="app-panel-muted" role="status">
              An administrator revoked this app’s public access. You can make it public again once an administrator allows it.
            </p>
          ) : !service.publicUntilTurnedOff && (
            <div className="app-panel-vis-row">
              <span className="app-panel-muted">
                {noBackups
                  ? 'An app can stay public with no end only on a server that makes backups. This one makes none.'
                  : 'The switch makes the app public for 24 hours.'}
              </span>
              <Popconfirm
                title="Keep this app public until you turn it off?"
                description="Anyone with the URL can open it, with no end date, and search engines may list it. You can turn it off here at any time."
                confirmText="Make public"
                onConfirm={() => visibility.mutate({ next: 'public', untilTurnedOff: true })}
                trigger={<Button size="small" disabled={!canManage || noBackups || visibility.isPending}>Public until I turn it off</Button>}
              />
            </div>
          )}
        </>
      )}
    </section>
  );
}

function Components({ service }: { service: ServiceView }) {
  const parts = [...service.components].sort((a, b) => Number(b.hasUrl) - Number(a.hasUrl) || Number(Boolean(a.preset)) - Number(Boolean(b.preset)));
  const usesDatabase = parts.some(({ setByOrbit }) => setByOrbit.includes('DATABASE_URL'));
  return (
    <section className="app-panel-section" data-section="components">
      <div className="app-panel-heading">Components</div>
      <div className="app-cards">
        {parts.map((part, i) => {
          const sizes = service.folders.filter(({ mounted, component, usedBytes }) => mounted && component === part.name && usedBytes !== null);
          const facts = [
            part.hasUrl ? (service.visibility === 'public' ? 'Public address' : 'Address only you can open') : 'Private',
            `Port ${part.port}`,
            sizes.length > 0 && `${formatBinarySize(sizes.reduce((sum, { usedBytes }) => sum + usedBytes!, 0))} of data`,
          ].filter(Boolean).join(' · ');
          return (
            <div key={part.name} data-component-card={part.name}>
              {i > 0 && (part.preset && usesDatabase
                ? <div className="app-link"><LockOutlined /> Private connection. Orbit manages the password.</div>
                : <div className="app-link" />)}
              <div className="app-card">
                <span className="app-card-icon"><PartIcon component={part} /></span>
                <div className="app-card-main">
                  <div className="app-card-title">
                    <b>{part.name}</b><span>{partKind(part)}</span>
                    {part.health ? <Badge tone={part.health === 'HEALTHY' ? 'healthy' : 'warning'}>{part.health === 'HEALTHY' ? 'Healthy' : 'Unhealthy'}</Badge>
                      : service.state === 'RUNNING' && <Badge tone="deploying">Starting</Badge>}
                  </div>
                  <div className="app-panel-muted">{facts}</div>
                  {part.health === 'UNHEALTHY' && part.healthDetail && <div className="app-row-problem" data-tone="warning">{part.healthDetail}</div>}
                </div>
              </div>
            </div>
          );
        })}
      </div>
      <p className="app-panel-muted">
        {parts.length > 1 ? 'They share' : 'It has'} {coresText(service.cpuMillis)}, {Math.round(service.memoryMiB / 1024)} GiB of memory and a disk of {service.diskGiB} GiB.
      </p>
    </section>
  );
}

const Age = ({ at, late }: { at: string | null; late: boolean }) => (
  <span className="app-value-end" data-tone={!at || late ? 'warning' : 'ok'}>{at ? since(at) : 'Not yet'}</span>
);

function Backups({ service, canRestore, onRestore, onUndo }: { service: ServiceView; canRestore: boolean; onRestore: () => void; onUndo: () => void }) {
  const { backup } = service;
  const { database, restore, restoreTest } = backup;
  const files = filePaths(service);
  const on = backup.state !== 'OFF' && backup.state !== 'NOTHING_TO_BACK_UP';
  const undoUntil = restore?.state === 'DONE' && restore.undoBackupId && restore.endedAt ? Date.parse(restore.endedAt) + WEEK : 0;
  const failure = (last: { reason: string } | null | undefined) => last && <span className="app-row-problem" data-tone="warning">The last try failed: {last.reason}</span>;
  return (
    <section className="app-panel-section" data-section="backups">
      <div className="app-panel-heading-row">
        <span className="app-panel-heading">Data & backups</span>
        {on && <Button size="small" disabled={!canRestore || !backup.lastGoodAt} onClick={onRestore}>Restore…</Button>}
      </div>
      <div className="app-facts">
        {backup.state === 'OFF' && <Fact title="No backups" detail="This Orbit server makes no backups. The app’s data is on its own disk and nowhere else." />}
        {backup.state === 'NOTHING_TO_BACK_UP' && <Fact title="No saved data" detail="The app keeps no folder, so there is nothing to back up." />}
        {on && (
          <>
            {database && (
              <Fact title="Database" detail={<>Every few minutes · restore to any minute in the last 7 days {failure(database.lastFailure)}</>}>
                <Age at={database.completeUntil} late={database.state === 'LATE'} />
              </Fact>
            )}
            <Fact title={files.length > 0 ? `Files in ${listText(files)}` : 'Full copy'}
              detail={<>{service.state === 'STOPPED' ? 'Once a day while the app is stopped' : 'Every hour'} · kept for 7 days {failure(backup.lastFailure)}</>}>
              <Age at={backup.lastGoodAt} late={backup.state === 'LATE'} />
            </Fact>
            <Fact title="Restore test" detail={restoreTest?.state === 'FAILED' && restoreTest.failure ? restoreTest.failure : 'Orbit restores a copy every week to prove it works'}>
              <span className="app-value-end" data-tone={restoreTest?.state === 'DONE' ? 'ok' : restoreTest?.state === 'FAILED' ? 'warning' : undefined}>
                {!restoreTest ? 'Not yet' : restoreTest.state === 'RUNNING' ? 'Running'
                  : `${restoreTest.state === 'DONE' ? 'Passed' : 'Failed'} ${when(restoreTest.endedAt ?? restoreTest.startedAt)}`}
              </span>
            </Fact>
            {undoUntil > Date.now() && (
              <Fact title={`Restored ${when(restore!.endedAt!)}`} detail={`You can undo this until ${when(new Date(undoUntil).toISOString())}`}>
                <Button size="small" disabled={!canRestore} onClick={onUndo}>Undo…</Button>
              </Fact>
            )}
          </>
        )}
      </div>
    </section>
  );
}

function Disk({ service, canGrow, onGrow }: { service: ServiceView; canGrow: boolean; onGrow: () => void }) {
  const { disk, folders } = service;
  const notKept = service.components.flatMap((component) => component.notKept.map((one) => ({ ...one, component: component.name })));
  const used = disk ? Math.round((disk.usedBytes / disk.totalBytes) * 100) : 0;
  return (
    <section className="app-panel-section" data-section="disk">
      <div className="app-panel-heading-row">
        <span className="app-panel-heading">Disk</span>
        <Button size="small" disabled={!canGrow} onClick={onGrow}>Grow…</Button>
      </div>
      <div className="app-facts">
        <Fact title={`${service.diskGiB} GiB`} detail={disk
          ? (
            <>
              {formatBinarySize(disk.usedBytes)} used · {formatBinarySize(disk.freeBytes)} free · read {since(disk.measuredAt)}
              <span className="app-disk-bar" data-low={disk.low || undefined} role="img" aria-label={`${used}% used`}><span style={{ width: `${used}%` }} /></span>
              {disk.low && <span className="app-row-problem" data-tone="warning">Nearly full.{disk.largestFolder && ` ${disk.largestFolder} uses the most.`}</span>}
            </>
          ) : 'The space used is read while the app runs.'} />
        {folders.map((folder) => (
          <Fact key={folder.name} data-folder={folder.name}
            title={<><code className="service-secret-name">{folder.path}</code>{!folder.mounted && <Badge tone="stopped">Not mounted</Badge>}</>}
            detail={[
              folder.component, folder.name, folder.fromImage && 'declared by the image',
              !folder.mounted && 'the app no longer sees it, and its data is still on the disk',
            ].filter(Boolean).join(' · ')}>
            {folder.usedBytes !== null && <span className="app-value-end">{formatBinarySize(folder.usedBytes)}</span>}
          </Fact>
        ))}
        {notKept.map(({ component, path, reason }) => (
          <Fact key={`${component}:${path}`} title={<><code className="service-secret-name">{path}</code><Badge tone="warning">Not kept</Badge></>}
            detail={`${component} · the image declares it, but ${reason}`} />
        ))}
      </div>
      <p className="app-panel-muted">
        {folders.some(({ mounted }) => mounted)
          ? 'A deploy keeps these folders and replaces everything else in the app.'
          : 'Nothing is kept after a deploy. Ask an agent to list the folders the app keeps its data in.'}
      </p>
    </section>
  );
}

function Versions({ service, canReturn, onReturn }: { service: ServiceView; canReturn: boolean; onReturn: () => void }) {
  const { nextRelease, lastDeployFailure: failed, currentRelease: current, previousRelease: previous } = service;
  const about = (at: string | null, changed: string[]) => [
    at && when(at),
    service.components.length > 1 && changed.length > 0 && `${listText(changed)}${changed.length === 1 ? ' only' : ''}`,
  ].filter(Boolean).join(' · ') || undefined;
  if (!nextRelease && !failed && !current && !previous) return null;
  return (
    <section className="app-panel-section" data-section="versions">
      <div className="app-panel-heading">Versions</div>
      <div className="app-facts">
        {nextRelease && <Fact title={<>Version {nextRelease.sequence} <Badge tone="deploying">Deploying</Badge></>} />}
        {failed && <Fact title={<>Version {failed.sequence} <Badge tone="danger">Failed</Badge></>} detail={about(failed.at, failed.changed)} />}
        {current && (
          <Fact title={<>Version {current.sequence} {service.state === 'RUNNING' ? <Badge tone="healthy">Live</Badge> : <Badge tone="stopped">Current</Badge>}</>}
            detail={about(current.liveAt, current.changed)} />
        )}
        {previous && (
          <Fact title={`Version ${previous.sequence}`} detail={about(previous.liveAt, previous.changed)}>
            <Button size="small" disabled={!canReturn} onClick={onReturn}>Go back to this</Button>
          </Fact>
        )}
      </div>
    </section>
  );
}

function Logs({ service }: { service: ServiceView }) {
  const names = service.components.map(({ name }) => name);
  const [chosen, setChosen] = useState('all');
  const one = names.length === 1 || names.includes(chosen);
  const live = LIVE_LOG_STATES.has(service.state);
  const logsQ = useQuery({
    queryKey: ['services', 'logs', service.id, one ? chosen : 'all', names.join()],
    queryFn: async (): Promise<string> => {
      if (names.length === 1) return (await getServiceLogs(service.id, { tail: LOG_TAIL.one })).data;
      if (one) return (await getServiceLogs(service.id, { component: chosen, tail: LOG_TAIL.one })).data;
      // Each component has its own log and its lines carry no time, so they stand one component after another.
      const width = Math.max(...names.map((name) => name.length));
      const logs = await Promise.all(names.map((component) => getServiceLogs(service.id, { component, tail: LOG_TAIL.all })));
      return logs.flatMap(({ data }, i) => data.split('\n').filter(Boolean).map((line) => `${names[i].padEnd(width)}  ${line}`)).join('\n');
    },
    refetchInterval: live ? 3_000 : false,
  });
  let shown: ReactNode = logsQ.data || (live ? 'No log output yet.' : 'The log is shown while the app runs.');
  if (logsQ.isPending) shown = 'Loading logs…';
  if (logsQ.isError) shown = `Couldn’t load logs: ${logsQ.error.message}`;
  return (
    <section className="app-panel-section" data-section="logs">
      <div className="app-panel-heading-row">
        <span className="app-panel-heading">Live logs (redacted)</span>
        {names.length > 1 && (
          <span className="app-tabs" role="group" aria-label="Component">
            {['all', ...names].map((name) => (
              <button key={name} type="button" aria-pressed={(one ? chosen : 'all') === name} onClick={() => setChosen(name)}>{name === 'all' ? 'All' : name}</button>
            ))}
          </span>
        )}
      </div>
      <pre className="service-log-tail" aria-label="Redacted app log tail">{shown}</pre>
    </section>
  );
}
