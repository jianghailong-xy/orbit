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
import { useLocale, type Translator } from '../../lib/locale';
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
import { restoreUndoDescription, restoreUndoOfferFromService } from './restoreUndoCopy';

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
  const { t, resolved: locale } = useLocale();
  const toast = useToast();
  const [dialog, setDialog] = useState<'restore' | 'undo' | 'delete' | 'grow' | 'return' | null>(null);
  const close = () => setDialog(null);
  const action = useMutation({
    mutationFn: (kind: 'start' | 'stop' | 'restart') =>
      (kind === 'start' ? startService : kind === 'stop' ? stopService : restartService)(service.id),
    onSuccess: (_res, kind) => {
      toast.success(t(kind === 'start' ? 'settings.servicesToastStarting' : kind === 'stop' ? 'settings.servicesToastStopping' : 'settings.servicesToastRestarting'));
      void onChanged();
    },
    onError: (e: Error) => toast.error(t('settings.servicesToastActionFailed'), e.message),
  });

  const problem = appProblem(service, t, locale);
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
      resize={{ handleProps: { ...handleProps, 'aria-label': t('settings.servicesResizePanelAria'), className: `help-panel-resizer${resizing ? ' resizing' : ''}` } }}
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
          <button type="button" className="session-folder-back session-project-page-close" aria-label={t('common.close')} onClick={onClose}><CloseOutlined /></button>
        </header>
        <div className="session-col-list autohide-scrollbar">
          <div className="app-panel-body" data-service-id={service.id}>
            <Progress service={service} />
            {problem && <Alert type={problem.tone === 'danger' ? 'error' : 'warning'} title={problem.text} />}
            <DeployFailure service={service} />
            {restore?.state === 'FAILED' && restore.endedAt && Date.now() - Date.parse(restore.endedAt) < WEEK && (
              <Alert
                type="warning"
                title={t('settings.servicesLastRestoreFailedTitle')}
                description={restore.failure?.trim()
                  ? t('settings.servicesLastRestoreFailedDesc', { failure: restore.failure.trim() })
                  : t('settings.servicesLastRestoreFailedDescNoReason')}
              />
            )}

            <Address service={service} canManage={canManage} onChanged={onChanged} />
            <Components service={service} />
            <Backups service={service} canRestore={canRestoreBackup} onRestore={() => setDialog('restore')} onUndo={() => setDialog('undo')} />
            <Disk service={service} canGrow={settled} onGrow={() => setDialog('grow')} />
            <Versions service={service} canReturn={settled} onReturn={() => setDialog('return')} />
            <Logs service={service} />
            <AppConfiguration service={service} canManage={canManage} canWork={canWork} onChanged={onChanged} onRestart={() => action.mutate('restart')} restarting={action.isPending} />

            <section className="app-panel-section" data-section="controls">
              <div className="app-panel-heading">{t('settings.servicesSectionControls')}</div>
              <div className="app-panel-actions">
                {button('start', t('settings.servicesStartApp'), ['STOPPED', 'FAILED', 'CRASH_LOOP', 'AWAITING_SECRETS'])}
                {button('stop', t('settings.servicesStopApp'), ['RUNNING', 'DEPLOYING', 'PROVISIONING', 'QUEUED', 'CRASH_LOOP'])}
                {button('restart', t('settings.servicesRestartApp'), ['RUNNING', 'DEPLOYING', 'CRASH_LOOP'])}
                <Button size="small" danger disabled={busy || !canWork} onClick={() => setDialog('delete')}>{t('settings.servicesDeleteEllipsis')}</Button>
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
          toast.success(t('settings.servicesToastDeleted'));
          onDeleted();
        }} />
      )}
      <ConfirmDialog
        open={dialog === 'undo'}
        onClose={close}
        title={t('settings.servicesUndoRestoreTitle')}
        description={t('settings.servicesUndoRestoreDesc', { undo: restoreUndoDescription(restoreUndoOfferFromService(service), 'undo', t) })}
        confirmText={t('settings.servicesUndoRestoreConfirm')}
        danger
        onConfirm={async () => { await restoreService(service.id, { backupId: restore!.undoBackupId! }); await onChanged(); }}
      />
      <ConfirmDialog
        open={dialog === 'return'}
        onClose={close}
        title={t('settings.servicesRollbackTitle', { version: String(service.previousRelease?.sequence ?? '') })}
        description={t('settings.servicesRollbackDesc')}
        confirmText={t('settings.servicesRollbackConfirm')}
        onConfirm={async () => { await rollbackService(service.id); await onChanged(); }}
      />
    </SidePanel>,
    shell,
  );
}

/** What Orbit is doing with the app now, and how long that takes. */
function Progress({ service }: { service: ServiceView }) {
  const { t, resolved: locale } = useLocale();
  const { state, nextRelease, currentRelease, backup } = service;
  if (state === 'AWAITING_SECRETS') {
    const missing = service.components.flatMap(({ name, secrets }) => secrets.filter(({ required, set }) => required && !set).map((secret) => `${secret.name} (${name})`));
    return (
      <Alert
        type="warning"
        title={t('settings.servicesProgressWaitingSecretsTitle')}
        description={missing.length
          ? t('settings.servicesProgressWaitingSecretsNamed', { secrets: listText(missing, t) })
          : t('settings.servicesProgressWaitingSecretsGeneric')}
      />
    );
  }
  if (state === 'QUEUED') return <Alert type="info" title={t('settings.servicesProgressQueuedTitle')} description={t('settings.servicesProgressQueuedDesc')} />;
  if (isRestoring(service)) {
    return (
      <Alert
        type="info"
        title={backup.restore?.targetAt
          ? t('settings.servicesProgressRestoringAtTitle', { time: when(backup.restore.targetAt, locale) })
          : t('settings.servicesProgressRestoringCopyTitle')}
        description={t('settings.servicesProgressRestoringDesc')}
      />
    );
  }
  if (!['PROVISIONING', 'DEPLOYING'].includes(state) || service.health === 'UNHEALTHY') return null;
  if (!nextRelease) return <Alert type="info" title={t('settings.servicesStateStarting')} description={t('settings.servicesProgressStartingDesc')} />;
  return currentRelease ? (
    <Alert
      type="info"
      title={t('settings.servicesProgressDeployingTitle', { version: String(nextRelease.sequence) })}
      description={t('settings.servicesProgressDeployingDesc', { next: String(nextRelease.sequence), current: String(currentRelease.sequence) })}
    />
  ) : <Alert type="info" title={t('settings.servicesProgressFirstStartTitle')} description={t('settings.servicesProgressFirstStartDesc')} />;
}

function DeployFailure({ service }: { service: ServiceView }) {
  const { t } = useLocale();
  const failed = service.lastDeployFailure;
  // A newer deploy is under way: this one is history.
  if (!failed || service.nextRelease) return null;
  return (
    <Alert
      type="warning"
      title={service.currentRelease
        ? t('settings.servicesDeployFailedToVersionTitle', { failed: String(failed.sequence), current: String(service.currentRelease.sequence) })
        : t('settings.servicesDeployFailedToPrevTitle', { failed: String(failed.sequence) })}
      description={failed.failure?.trim()
        ? t('settings.servicesDeployFailedDesc', { failure: failed.failure.trim() })
        : t('settings.servicesDeployFailedDescNoReason')}
    />
  );
}

function Address({ service, canManage = true, onChanged }: Pick<Props, 'service' | 'onChanged'> & { canManage?: boolean }) {
  const { t, resolved: locale } = useLocale();
  const toast = useToast();
  const visibility = useMutation({
    mutationFn: ({ next, untilTurnedOff }: { next: 'owner' | 'public'; untilTurnedOff?: boolean }) => setServiceVisibility(service.id, next, untilTurnedOff),
    onSuccess: (updated) => {
      toast.success(t(updated.visibility === 'public' ? 'settings.servicesToastNowPublic' : 'settings.servicesToastNowPrivate'));
      void onChanged();
    },
    onError: (e: Error) => toast.error(t('settings.servicesToastVisibilityFailed'), e.message),
  });
  const { url } = service;
  const isPublic = service.visibility === 'public';
  const noBackups = service.backup.state === 'OFF';
  return (
    <section className="app-panel-section" data-section="address">
      <div className="app-panel-heading">{t('settings.servicesSectionAddress')}</div>
      {!url ? <p className="app-panel-muted">{t('settings.servicesNoAddressNote')}</p> : (
        <>
          <div className="app-panel-url-row">
            <a className="app-panel-url" href={url} target="_blank" rel="noreferrer">{url} <ExportOutlined /></a>
            <Button size="small" icon={<CopyOutlined />}
              onClick={() => void copyText(url).then((ok) => (ok ? toast.success(t('settings.servicesAddressCopied')) : toast.error(t('settings.servicesAddressCopyFailed'))))}>
              {t('settings.servicesCopy')}
            </Button>
          </div>
          <div className="app-panel-vis-row">
            <span>{isPublic ? publicLabel(service, t, locale) : t('settings.servicesOnlyYouSignedIn')}</span>
            <Switch aria-label={t('settings.servicesVisPublic')} checked={isPublic} loading={visibility.isPending} disabled={!canManage || service.publicBlocked}
              onCheckedChange={(on) => visibility.mutate({ next: on ? 'public' : 'owner' })} />
          </div>
          {service.publicBlocked ? (
            <p className="app-panel-muted" role="status">
              {t('settings.servicesPublicRevokedNote')}
            </p>
          ) : !service.publicUntilTurnedOff && (
            <div className="app-panel-vis-row">
              <span className="app-panel-muted">
                {t(noBackups ? 'settings.servicesPublicNeedsBackupsNote' : 'settings.servicesPublic24hNote')}
              </span>
              <Popconfirm
                title={t('settings.servicesPublicUntilOffConfirmTitle')}
                description={t('settings.servicesPublicUntilOffConfirmDesc')}
                confirmText={t('settings.servicesMakePublic')}
                onConfirm={() => visibility.mutate({ next: 'public', untilTurnedOff: true })}
                trigger={<Button size="small" disabled={!canManage || noBackups || visibility.isPending}>{t('settings.servicesPublicUntilITurnItOff')}</Button>}
              />
            </div>
          )}
        </>
      )}
    </section>
  );
}

function Components({ service }: { service: ServiceView }) {
  const { t, resolved: locale } = useLocale();
  const parts = [...service.components].sort((a, b) => Number(b.hasUrl) - Number(a.hasUrl) || Number(Boolean(a.preset)) - Number(Boolean(b.preset)));
  const usesDatabase = parts.some(({ setByOrbit }) => setByOrbit.includes('DATABASE_URL'));
  const cores = coresText(service.cpuMillis, t, locale);
  const memory = String(Math.round(service.memoryMiB / 1024));
  const disk = String(service.diskGiB);
  return (
    <section className="app-panel-section" data-section="components">
      <div className="app-panel-heading">{t('settings.servicesSectionComponents')}</div>
      <div className="app-cards">
        {parts.map((part, i) => {
          const sizes = service.folders.filter(({ mounted, component, usedBytes }) => mounted && component === part.name && usedBytes !== null);
          const facts = [
            part.hasUrl ? t(service.visibility === 'public' ? 'settings.servicesCompPublicAddress' : 'settings.servicesCompOwnerAddress') : t('settings.servicesCompPrivate'),
            t('settings.servicesCompPort', { port: String(part.port) }),
            sizes.length > 0 && t('settings.servicesCompDataSize', { size: formatBinarySize(sizes.reduce((sum, { usedBytes }) => sum + usedBytes!, 0)) }),
          ].filter(Boolean).join(' · ');
          return (
            <div key={part.name} data-component-card={part.name}>
              {i > 0 && (part.preset && usesDatabase
                ? <div className="app-link"><LockOutlined /> {t('settings.servicesCompPrivateLink')}</div>
                : <div className="app-link" />)}
              <div className="app-card">
                <span className="app-card-icon"><PartIcon component={part} /></span>
                <div className="app-card-main">
                  <div className="app-card-title">
                    <b>{part.name}</b><span>{partKind(part, t)}</span>
                    {part.health ? <Badge tone={part.health === 'HEALTHY' ? 'healthy' : 'warning'}>{t(part.health === 'HEALTHY' ? 'settings.servicesStateHealthy' : 'settings.servicesStateUnhealthy')}</Badge>
                      : service.state === 'RUNNING' && <Badge tone="deploying">{t('settings.servicesStateStarting')}</Badge>}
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
        {t(parts.length > 1 ? 'settings.servicesCompShareResources' : 'settings.servicesCompOwnResources', { cores, memory, disk })}
      </p>
    </section>
  );
}

const Age = ({ at, late, t }: { at: string | null; late: boolean; t: Translator['t'] }) => (
  <span className="app-value-end" data-tone={!at || late ? 'warning' : 'ok'}>{at ? since(at, t) : t('settings.servicesNotYet')}</span>
);

function Backups({ service, canRestore, onRestore, onUndo }: { service: ServiceView; canRestore: boolean; onRestore: () => void; onUndo: () => void }) {
  const { t, resolved: locale } = useLocale();
  const { backup } = service;
  const { database, restore, restoreTest } = backup;
  const files = filePaths(service);
  const on = backup.state !== 'OFF' && backup.state !== 'NOTHING_TO_BACK_UP';
  const undoUntil = restore?.state === 'DONE' && restore.undoBackupId && restore.endedAt ? Date.parse(restore.endedAt) + WEEK : 0;
  const failure = (last: { reason: string } | null | undefined) => last && <span className="app-row-problem" data-tone="warning">{t('settings.servicesLastTryFailed', { reason: last.reason })}</span>;
  return (
    <section className="app-panel-section" data-section="backups">
      <div className="app-panel-heading-row">
        <span className="app-panel-heading">{t('settings.servicesSectionBackups')}</span>
        {on && <Button size="small" disabled={!canRestore || !backup.lastGoodAt} onClick={onRestore}>{t('settings.servicesRestoreEllipsis')}</Button>}
      </div>
      <div className="app-facts">
        {backup.state === 'OFF' && <Fact title={t('settings.servicesNoBackupsTitle')} detail={t('settings.servicesNoBackupsDetail')} />}
        {backup.state === 'NOTHING_TO_BACK_UP' && <Fact title={t('settings.servicesBackupNothing')} detail={t('settings.servicesNoSavedDataDetail')} />}
        {on && (
          <>
            {database && (
              <Fact title={t('settings.servicesDatabaseTitle')} detail={<>{t('settings.servicesDatabaseBackupDetail')} {failure(database.lastFailure)}</>}>
                <Age at={database.completeUntil} late={database.state === 'LATE'} t={t} />
              </Fact>
            )}
            <Fact title={files.length > 0 ? t('settings.servicesFilesInTitle', { paths: listText(files, t) }) : t('settings.servicesFullCopyTitle')}
              detail={<>{t(service.state === 'STOPPED' ? 'settings.servicesFilesStoppedDetail' : 'settings.servicesFilesRunningDetail')} {failure(backup.lastFailure)}</>}>
              <Age at={backup.lastGoodAt} late={backup.state === 'LATE'} t={t} />
            </Fact>
            <Fact title={t('settings.servicesRestoreTestTitle')} detail={restoreTest?.state === 'FAILED' && restoreTest.failure ? restoreTest.failure : t('settings.servicesRestoreTestDetail')}>
              <span className="app-value-end" data-tone={restoreTest?.state === 'DONE' ? 'ok' : restoreTest?.state === 'FAILED' ? 'warning' : undefined}>
                {!restoreTest ? t('settings.servicesNotYet') : restoreTest.state === 'RUNNING' ? t('settings.servicesRestoreTestRunning')
                  : t(restoreTest.state === 'DONE' ? 'settings.servicesRestoreTestPassed' : 'settings.servicesRestoreTestFailed', { time: when(restoreTest.endedAt ?? restoreTest.startedAt, locale) })}
              </span>
            </Fact>
            {undoUntil > Date.now() && (
              <Fact title={t('settings.servicesRestoredAtTitle', { time: when(restore!.endedAt!, locale) })} detail={t('settings.servicesRestoredUndoUntil', { time: when(new Date(undoUntil).toISOString(), locale) })}>
                <Button size="small" disabled={!canRestore} onClick={onUndo}>{t('settings.servicesUndoEllipsis')}</Button>
              </Fact>
            )}
          </>
        )}
      </div>
    </section>
  );
}

function Disk({ service, canGrow, onGrow }: { service: ServiceView; canGrow: boolean; onGrow: () => void }) {
  const { t } = useLocale();
  const { disk, folders } = service;
  const notKept = service.components.flatMap((component) => component.notKept.map((one) => ({ ...one, component: component.name })));
  const used = disk ? Math.round((disk.usedBytes / disk.totalBytes) * 100) : 0;
  return (
    <section className="app-panel-section" data-section="disk">
      <div className="app-panel-heading-row">
        <span className="app-panel-heading">{t('settings.servicesSectionDisk')}</span>
        <Button size="small" disabled={!canGrow} onClick={onGrow}>{t('settings.servicesGrowEllipsis')}</Button>
      </div>
      <div className="app-facts">
        <Fact title={t('settings.servicesGiB', { gib: String(service.diskGiB) })} detail={disk
          ? (
            <>
              {t('settings.servicesDiskUsageLine', { used: formatBinarySize(disk.usedBytes), free: formatBinarySize(disk.freeBytes), ago: since(disk.measuredAt, t) })}
              <span className="app-disk-bar" data-low={disk.low || undefined} role="img" aria-label={t('settings.servicesDiskPercentUsed', { percent: String(used) })}><span style={{ width: `${used}%` }} /></span>
              {disk.low && (
                <span className="app-row-problem" data-tone="warning">
                  {disk.largestFolder
                    ? t('settings.servicesDiskNearlyFullLargest', { folder: disk.largestFolder })
                    : t('settings.servicesDiskNearlyFull')}
                </span>
              )}
            </>
          ) : t('settings.servicesDiskReadWhileRunning')} />
        {folders.map((folder) => (
          <Fact key={folder.name} data-folder={folder.name}
            title={<><code className="service-secret-name">{folder.path}</code>{!folder.mounted && <Badge tone="stopped">{t('settings.servicesFolderNotMounted')}</Badge>}</>}
            detail={[
              folder.component, folder.name, folder.fromImage && t('settings.servicesFolderDeclaredByImage'),
              !folder.mounted && t('settings.servicesFolderUnmountedNote'),
            ].filter(Boolean).join(' · ')}>
            {folder.usedBytes !== null && <span className="app-value-end">{formatBinarySize(folder.usedBytes)}</span>}
          </Fact>
        ))}
        {notKept.map(({ component, path, reason }) => (
          <Fact key={`${component}:${path}`} title={<><code className="service-secret-name">{path}</code><Badge tone="warning">{t('settings.servicesFolderNotKept')}</Badge></>}
            detail={t('settings.servicesFolderNotKeptDetail', { component, reason })} />
        ))}
      </div>
      <p className="app-panel-muted">
        {t(folders.some(({ mounted }) => mounted) ? 'settings.servicesDiskKeptNote' : 'settings.servicesDiskNothingKeptNote')}
      </p>
    </section>
  );
}

function Versions({ service, canReturn, onReturn }: { service: ServiceView; canReturn: boolean; onReturn: () => void }) {
  const { t, resolved: locale } = useLocale();
  const { nextRelease, lastDeployFailure: failed, currentRelease: current, previousRelease: previous } = service;
  const about = (at: string | null, changed: string[]) => [
    at && when(at, locale),
    service.components.length > 1 && changed.length > 0 && (
      changed.length === 1
        ? t('settings.servicesVersionOnlyComponent', { component: changed[0] })
        : listText(changed, t)
    ),
  ].filter(Boolean).join(' · ') || undefined;
  if (!nextRelease && !failed && !current && !previous) return null;
  return (
    <section className="app-panel-section" data-section="versions">
      <div className="app-panel-heading">{t('settings.servicesSectionVersions')}</div>
      <div className="app-facts">
        {nextRelease && <Fact title={<>{t('settings.servicesVersionTitle', { version: String(nextRelease.sequence) })} <Badge tone="deploying">{t('settings.servicesStateDeploying')}</Badge></>} />}
        {failed && <Fact title={<>{t('settings.servicesVersionTitle', { version: String(failed.sequence) })} <Badge tone="danger">{t('settings.servicesStateFailed')}</Badge></>} detail={about(failed.at, failed.changed)} />}
        {current && (
          <Fact title={<>{t('settings.servicesVersionTitle', { version: String(current.sequence) })} {service.state === 'RUNNING' ? <Badge tone="healthy">{t('settings.servicesVersionLive')}</Badge> : <Badge tone="stopped">{t('settings.servicesVersionCurrent')}</Badge>}</>}
            detail={about(current.liveAt, current.changed)} />
        )}
        {previous && (
          <Fact title={t('settings.servicesVersionTitle', { version: String(previous.sequence) })} detail={about(previous.liveAt, previous.changed)}>
            <Button size="small" disabled={!canReturn} onClick={onReturn}>{t('settings.servicesGoBackToThis')}</Button>
          </Fact>
        )}
      </div>
    </section>
  );
}

function Logs({ service }: { service: ServiceView }) {
  const { t } = useLocale();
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
  let shown: ReactNode = logsQ.data || t(live ? 'settings.servicesLogsEmptyLive' : 'settings.servicesLogsEmptyStopped');
  if (logsQ.isPending) shown = t('settings.servicesLogsLoading');
  if (logsQ.isError) shown = t('settings.servicesLogsError', { reason: logsQ.error.message });
  return (
    <section className="app-panel-section" data-section="logs">
      <div className="app-panel-heading-row">
        <span className="app-panel-heading">{t('settings.servicesSectionLogs')}</span>
        {names.length > 1 && (
          <span className="app-tabs" role="group" aria-label={t('settings.servicesLogsComponentAria')}>
            {['all', ...names].map((name) => (
              <button key={name} type="button" aria-pressed={(one ? chosen : 'all') === name} onClick={() => setChosen(name)}>{name === 'all' ? t('settings.servicesLogsAll') : name}</button>
            ))}
          </span>
        )}
      </div>
      <pre className="service-log-tail" aria-label={t('settings.servicesLogsTailAria')}>{shown}</pre>
    </section>
  );
}
