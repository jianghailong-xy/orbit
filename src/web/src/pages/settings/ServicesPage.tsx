import { useRef, useState, type FormEvent, type TouchEvent } from 'react';
import { CopyOutlined, ExportOutlined, LeftOutlined, ReloadOutlined, RightOutlined } from '@ant-design/icons';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import {
  deleteService,
  deleteServiceSecret,
  getServiceLogs,
  listServices,
  putServiceSecret,
  restartService,
  rollbackService,
  serviceUsage,
  setServiceVisibility,
  startService,
  stopService,
  type ServiceState,
  type ServiceView,
} from '../../api';
import { SettingsCard, SettingsHeader, SettingsRow, SettingsSection } from '../../components/settings';
import { Button } from '../../components/ui/Button';
import { Drawer } from '../../components/ui/Drawer';
import { Input } from '../../components/ui/Input';
import { PasswordInput } from '../../components/ui/PasswordInput';
import { Popconfirm } from '../../components/ui/Popconfirm';
import { Spinner } from '../../components/ui/Spinner';
import { Switch } from '../../components/ui/Switch';
import { copyText } from '../../lib/clipboard';
import { coreHoursLine, coreHoursNumber, formatPublicUntil, monthLabel, shiftMonth } from '../../lib/sandboxRows';
import { useToast } from '../../lib/toast';
import { usePreferences } from './preferences';
import { PERSONAL_SETTINGS as S } from './settingsIndex';
import { DailyChart, ShareBar } from './SandboxUsageCharts';

const QUERY_KEY = 'services';
const ENABLE_TITLE = 'Enable hosted apps';
const SECRET_NAME_RE = /^[A-Z][A-Z0-9_]{0,63}$/;
const ACTIVE_POLL_STATES = new Set<ServiceState>(['PROVISIONING', 'DEPLOYING', 'STOPPING', 'QUEUED']);
const RUNNING_STATES = new Set<ServiceState>(['RUNNING']);
const LIVE_LOG_STATES = new Set<ServiceState>(['PROVISIONING', 'DEPLOYING', 'RUNNING', 'CRASH_LOOP']);

const publicLabel = (service: ServiceView): string =>
  service.publicUntil ? `Public until ${formatPublicUntil(service.publicUntil)}` : 'Public until you turn it off';

/** Two components can each have a secret of one name. */
const secretKey = ({ component, name }: { component: string; name: string }): string => `${component}/${name}`;

export type ServiceBadgeTone = 'healthy' | 'deploying' | 'warning' | 'danger' | 'stopped';

export function serviceStateInfo(state: ServiceState, health?: ServiceView['health']): { label: string; tone: ServiceBadgeTone } {
  if (health === 'UNHEALTHY') return { label: 'Unhealthy', tone: 'danger' };
  switch (state) {
    case 'RUNNING':
      return { label: 'Healthy', tone: 'healthy' };
    case 'PROVISIONING':
    case 'DEPLOYING':
      return { label: 'Deploying', tone: 'deploying' };
    case 'QUEUED':
      return { label: 'Queued', tone: 'deploying' };
    case 'AWAITING_SECRETS':
      return { label: 'Awaiting secrets', tone: 'warning' };
    case 'CRASH_LOOP':
    case 'FAILED':
      return { label: state === 'FAILED' ? 'Failed' : 'Crash loop', tone: 'danger' };
    case 'STOPPED':
    case 'STOPPING':
    case 'DELETED':
    default:
      return { label: 'Stopped', tone: 'stopped' };
  }
}

export function serviceRunningNowLine(runningCount: number, cores: number): string {
  if (runningCount === 0) return 'Nothing is running right now';
  const noun = runningCount === 1 ? '1 app' : `${runningCount} apps`;
  const coreWord = cores === 1 ? '1 core' : `${cores} cores`;
  return `${noun} running (${coreWord})`;
}

/** What is wrong with an app and what Orbit does about it, or null when there is nothing to say. */
export function serviceProblem(service: ServiceView): string | null {
  if (service.failure) return service.failure;
  if (service.health === 'UNHEALTHY') {
    const since = service.unhealthySince ? ` since ${formatPublicUntil(service.unhealthySince)}` : '';
    return `Unhealthy${since}. ${service.healthDetail ?? ''}`.trim();
  }
  if (service.state === 'CRASH_LOOP' && service.nextRetryAt) {
    return `It keeps failing. Orbit tries again at ${formatPublicUntil(service.nextRetryAt)}.`;
  }
  return null;
}

/** Why the last deploy is not what runs, or null when it is. */
export function serviceDeployFailure(service: ServiceView): string | null {
  const last = service.lastDeployFailure;
  if (!last) return null;
  const at = last.at ? ` at ${formatPublicUntil(last.at)}` : '';
  return `The last deploy failed${at}, and the app went back to the version before it. ${last.failure ?? ''}`.trim();
}

function ServiceStateBadge({ state, health }: Pick<ServiceView, 'state' | 'health'>) {
  const { label, tone } = serviceStateInfo(state, health);
  return (
    <span className="service-state-badge" data-tone={tone} data-service-state={state}>
      {label}
    </span>
  );
}

/**
 * Settings → Apps (docs/cloud-services-design.md §6):
 * - per-account `servicesEnabled` switch
 * - beta limits notice
 * - core-hour hero figure & daily chart reusing SandboxesPage.tsx's components
 * - services list with per-service drawer (URL, state, visibility toggle, Start/Stop/Restart/Delete,
 *   live redacted log tail, and write-only secret names with add/replace/remove)
 */
export function ServicesSettingsPage({ initialSelectedId = null }: { initialSelectedId?: string | null }) {
  const { prefs, save } = usePreferences();
  const client = useQueryClient();
  const toast = useToast();
  const switchRef = useRef<HTMLDivElement>(null);
  const touchStartRef = useRef<{ x: number; y: number } | null>(null);
  const [askingOff, setAskingOff] = useState(false);
  const [monthsBack, setMonthsBack] = useState(0);
  const [selectedId, setSelectedId] = useState<string | null>(initialSelectedId);
  const enabled = prefs.servicesEnabled ?? true;

  const servicesQ = useQuery({
    queryKey: [QUERY_KEY, 'list'],
    queryFn: listServices,
    refetchInterval: (q) => (q.state.data?.some((row) => ACTIVE_POLL_STATES.has(row.state)) ? 3_000 : 15_000),
  });
  const usageQ = useQuery({
    queryKey: [QUERY_KEY, 'usage'],
    queryFn: serviceUsage,
    refetchInterval: 60_000,
  });

  const rows = servicesQ.data ?? [];
  const selected = selectedId ? (rows.find((row) => row.id === selectedId) ?? null) : null;

  const current = usageQ.data?.months[0];
  const isCurrentMonth = monthsBack === 0;
  const viewedMonth = current ? shiftMonth(current.month, -monthsBack) : null;
  const viewedData = viewedMonth ? usageQ.data?.months.find((m) => m.month === viewedMonth) : undefined;
  const viewedDays = viewedMonth
    ? (viewedData?.days ?? (usageQ.data?.days ?? []).filter((d) => d.day.startsWith(viewedMonth)))
    : [];

  const handleHeroTouchStart = (event: TouchEvent<HTMLDivElement>) => {
    const touch = event.touches[0];
    if (!touch) return;
    touchStartRef.current = { x: touch.clientX, y: touch.clientY };
  };
  const handleHeroTouchEnd = (event: TouchEvent<HTMLDivElement>) => {
    const start = touchStartRef.current;
    touchStartRef.current = null;
    const touch = event.changedTouches[0];
    if (!start || !touch || !viewedMonth) return;
    const dx = touch.clientX - start.x;
    const dy = touch.clientY - start.y;
    if (Math.abs(dx) >= 40 && Math.abs(dx) > Math.abs(dy) * 1.2) {
      if (dx > 0) setMonthsBack((n) => n + 1);
      else setMonthsBack((n) => Math.max(0, n - 1));
    }
  };

  const running = rows.filter((row) => RUNNING_STATES.has(row.state));
  const runningCores = running.reduce((sum, row) => sum + row.cpuMillis / 1000, 0);
  const shareOf = new Map((current?.services ?? []).map((share) => [share.serviceId, share.coreHours]));
  const largestShare = Math.max(0, ...rows.map((row) => shareOf.get(row.id) ?? 0));

  const refresh = () => {
    void client.invalidateQueries({ queryKey: [QUERY_KEY] });
    void client.invalidateQueries({ queryKey: ['share-links'] });
  };

  return (
    <div className="settings-page sandboxes-page services-page">
      <SettingsHeader
        title="Apps"
        description="Long-lived Orbit Cloud apps your agents deploy and manage, with stable HTTPS URLs, write-only secrets, and redacted logs."
      />

      <div className="service-beta-notice" role="note">
        <strong>Beta limits:</strong> Hosted apps run on a single node with best-effort availability (no HA, shared
        egress IP). Defaults allow up to 3 apps per account, up to 2 CPU cores (8 GiB memory, 32 GiB disk) per
        app, and a 64 MiB rotated log cap.
      </div>

      <SettingsCard>
        <SettingsRow
          anchor={S.servicesEnabled.anchor}
          title={ENABLE_TITLE}
          description={S.servicesEnabled.description}
          control={
            <div ref={switchRef}>
              <Switch
                aria-label={ENABLE_TITLE}
                checked={enabled}
                onCheckedChange={(on) => (on ? save.mutate({ servicesEnabled: true }) : setAskingOff(true))}
                loading={save.isPending}
              />
            </div>
          }
        />
      </SettingsCard>

      <Popconfirm
        anchor={switchRef}
        open={askingOff}
        onOpenChange={setAskingOff}
        title="Turn off hosted apps?"
        description="Agents can no longer deploy or manage hosted apps for this account, and app hosting tools are removed from their sessions."
        confirmText="Turn off"
        danger
        side="bottom"
        align="end"
        onConfirm={() => save.mutateAsync({ servicesEnabled: false }).then(refresh)}
      />

      <SettingsCard>
        <div
          className="sandbox-hero"
          data-usage-month={viewedMonth ?? undefined}
          onTouchStart={handleHeroTouchStart}
          onTouchEnd={handleHeroTouchEnd}
        >
          <div className="sandbox-hero-header">
            <div className="sandbox-hero-label">
              {viewedMonth ? (isCurrentMonth ? `${monthLabel(viewedMonth)} so far` : monthLabel(viewedMonth)) : 'This month'}
            </div>
            {viewedMonth && (
              <div className="sandbox-hero-nav">
                <button
                  type="button"
                  className="sandbox-hero-nav-btn"
                  aria-label="Previous month"
                  onClick={() => setMonthsBack((n) => n + 1)}
                >
                  <LeftOutlined />
                </button>
                <button
                  type="button"
                  className="sandbox-hero-nav-btn"
                  aria-label="Next month"
                  disabled={isCurrentMonth}
                  onClick={() => setMonthsBack((n) => Math.max(0, n - 1))}
                >
                  <RightOutlined />
                </button>
              </div>
            )}
          </div>
          <div className="sandbox-hero-figure">
            {viewedMonth ? coreHoursNumber(viewedData?.coreHours ?? 0) : '…'}
            <span className="sandbox-hero-unit">core-hours</span>
          </div>
          {isCurrentMonth && (
            <div className="sandbox-hero-now">
              <span>
                {running.length > 0 && <span className="sandbox-state-mark" data-state="RUNNING" aria-hidden />}
                {serviceRunningNowLine(running.length, runningCores)}
              </span>
            </div>
          )}
          {viewedMonth && usageQ.data && (
            <DailyChart
              month={viewedMonth}
              days={viewedDays}
              today={isCurrentMonth ? new Date(usageQ.data.asOf).getDate() : null}
              unitLabel="service"
            />
          )}
          <div className="sandbox-hero-note">
            A core-hour is one CPU core an app asked for, for one hour it ran. Stopped apps add nothing. Days and months in your time zone.
          </div>
        </div>
      </SettingsCard>

      <SettingsSection title="Your apps">
        <SettingsCard>
          {servicesQ.isPending ? (
            <div className="settings-row settings-empty">
              <Spinner />
            </div>
          ) : servicesQ.isError ? (
            <div className="settings-row settings-empty">
              Couldn’t load hosted apps: {servicesQ.error.message}
            </div>
          ) : rows.length === 0 ? (
            <div className="settings-row settings-empty">
              No hosted apps yet. Ask an agent to deploy an app from a sandbox or container image.
            </div>
          ) : (
            rows.map((service) => {
              const share = shareOf.get(service.id) ?? 0;
              const cpuCores = service.cpuMillis / 1000;
              const visLabel =
                service.visibility === 'public'
                  ? publicLabel(service)
                  : service.publicBlocked
                    ? 'Public access revoked'
                    : service.pendingPublicApproval
                      ? 'Pending public approval'
                      : 'Only you';
              return (
                <button
                  key={service.id}
                  type="button"
                  data-row-focus
                  className="settings-row sandbox-account-row service-list-row"
                  data-service-id={service.id}
                  data-service-state={service.state}
                  onClick={() => setSelectedId(service.id)}
                >
                  <div className="settings-row-text">
                    <div className="settings-row-title service-row-title">
                      <span>{service.name}</span>
                      <ServiceStateBadge state={service.state} health={service.health} />
                    </div>
                    <div className="settings-row-description">
                      {[
                        service.url ?? `Port ${service.port}`,
                        visLabel,
                        `${cpuCores} ${cpuCores === 1 ? 'core' : 'cores'} · ${Math.round(service.memoryMiB / 1024)} GiB`,
                      ].join(' · ')}
                    </div>
                    {serviceProblem(service) && <div className="service-row-failure">{serviceProblem(service)}</div>}
                  </div>
                  <div className="service-row-usage">
                    <span className="service-row-hours">{coreHoursLine(share)}</span>
                    <ShareBar coreHours={share} largest={largestShare} />
                  </div>
                </button>
              );
            })
          )}
        </SettingsCard>
      </SettingsSection>

      <ServiceDetailDrawer
        service={selected}
        onClose={() => setSelectedId(null)}
        onChanged={refresh}
        onDeleted={() => {
          setSelectedId(null);
          refresh();
        }}
      />
    </div>
  );
}

function ServiceDetailDrawer({
  service,
  onClose,
  onChanged,
  onDeleted,
}: {
  service: ServiceView | null;
  onClose: () => void;
  onChanged: () => void;
  onDeleted: () => void;
}) {
  const toast = useToast();
  const deleteRef = useRef<HTMLDivElement>(null);
  const [confirmDelete, setConfirmDelete] = useState(false);
  const rollbackRef = useRef<HTMLDivElement>(null);
  const [confirmRollback, setConfirmRollback] = useState(false);
  const [newSecretName, setNewSecretName] = useState('');
  const [newSecretValue, setNewSecretValue] = useState('');
  const [replacingSecret, setReplacingSecret] = useState<string | null>(null);
  const [replaceValue, setReplaceValue] = useState('');

  const logsQ = useQuery({
    queryKey: [QUERY_KEY, 'logs', service?.id],
    queryFn: () => getServiceLogs(service!.id, { tail: 200 }),
    enabled: Boolean(service),
    refetchInterval: service && LIVE_LOG_STATES.has(service.state) ? 3_000 : false,
  });

  const action = useMutation({
    mutationFn: async (kind: 'start' | 'stop' | 'restart' | 'rollback' | 'delete') => {
      if (!service) return;
      if (kind === 'start') return startService(service.id);
      if (kind === 'stop') return stopService(service.id);
      if (kind === 'restart') return restartService(service.id);
      if (kind === 'rollback') return rollbackService(service.id);
      return deleteService(service.id);
    },
    onSuccess: (_res, kind) => {
      if (kind === 'delete') {
        toast.success('App deleted');
        onDeleted();
        return;
      }
      toast.success(
        kind === 'start'
          ? 'App starting'
          : kind === 'stop'
            ? 'App stopping'
            : kind === 'rollback'
              ? 'Returning to the previous version'
              : 'App restarting',
      );
      onChanged();
    },
    onError: (e: Error) => toast.error('Action failed', e.message),
  });

  const visibility = useMutation({
    mutationFn: ({ next, untilTurnedOff }: { next: 'owner' | 'public'; untilTurnedOff?: boolean }) =>
      setServiceVisibility(service!.id, next, untilTurnedOff),
    onSuccess: (updated) => {
      toast.success(updated.visibility === 'public' ? 'App is now public' : 'App is now owner-only');
      onChanged();
    },
    onError: (e: Error) => toast.error("Couldn't change visibility", e.message),
  });

  const saveSecret = useMutation({
    mutationFn: ({ component, name, value }: { component: string; name: string; value: string }) => putServiceSecret(service!.id, component, name, value),
    onSuccess: (_res, { name }) => {
      toast.success(`Secret ${name} saved`);
      setNewSecretName('');
      setNewSecretValue('');
      setReplacingSecret(null);
      setReplaceValue('');
      onChanged();
    },
    onError: (e: Error) => toast.error("Couldn't save secret", e.message),
  });

  const removeSecret = useMutation({
    mutationFn: ({ component, name }: { component: string; name: string }) => deleteServiceSecret(service!.id, component, name),
    onSuccess: (_res, { name }) => {
      toast.success(`Secret ${name} removed`);
      onChanged();
    },
    onError: (e: Error) => toast.error("Couldn't remove secret", e.message),
  });

  if (!service) return null;

  const canStart = ['STOPPED', 'FAILED', 'CRASH_LOOP', 'AWAITING_SECRETS'].includes(service.state);
  const canStop = ['RUNNING', 'DEPLOYING', 'PROVISIONING', 'QUEUED', 'CRASH_LOOP'].includes(service.state);
  const canRestart = ['RUNNING', 'DEPLOYING', 'CRASH_LOOP'].includes(service.state);
  const canRollback = ['RUNNING', 'STOPPED', 'FAILED', 'CRASH_LOOP'].includes(service.state);
  const isBusy = action.isPending || service.state === 'STOPPING';
  const isPublic = service.visibility === 'public';
  const deployFailure = serviceDeployFailure(service);
  const mounted = service.folders.filter((folder) => folder.mounted);
  const previous = service.previousRelease;
  const newSecretComponent = (service.components.find(({ hasUrl }) => hasUrl) ?? service.components[0]).name;

  const handleAddSecret = (event: FormEvent) => {
    event.preventDefault();
    const name = newSecretName.trim().toUpperCase();
    if (!SECRET_NAME_RE.test(name)) {
      toast.error('Invalid secret name', 'Use uppercase letters, digits, and underscores (e.g. API_KEY).');
      return;
    }
    if (!newSecretValue) {
      toast.error('Secret value is required');
      return;
    }
    saveSecret.mutate({ component: newSecretComponent, name, value: newSecretValue });
  };

  return (
    <Drawer
      open={Boolean(service)}
      onClose={onClose}
      width={560}
      title={
        <span className="service-drawer-title">
          <span>{service.name}</span>
          <ServiceStateBadge state={service.state} health={service.health} />
        </span>
      }
    >
      <div className="service-drawer-body" data-service-id={service.id}>
        {service.purpose && <p className="service-drawer-purpose">{service.purpose}</p>}
        {serviceProblem(service) && (
          <div className="service-drawer-error" role="alert">
            {serviceProblem(service)}
          </div>
        )}
        {deployFailure && deployFailure !== serviceProblem(service) && (
          <div className="service-drawer-error" role="status">
            {deployFailure}
          </div>
        )}

        <section className="service-drawer-section">
          <div className="service-drawer-heading">Endpoint & visibility</div>
          <div className="service-drawer-url-row">
            {service.url ? (
              <>
                <a className="service-drawer-url" href={service.url} target="_blank" rel="noreferrer">
                  {service.url} <ExportOutlined />
                </a>
                <Button
                  size="small"
                  icon={<CopyOutlined />}
                  onClick={() =>
                    void copyText(service.url!).then((ok) =>
                      ok ? toast.success('URL copied') : toast.error("Couldn't copy URL"),
                    )
                  }
                >
                  Copy
                </Button>
              </>
            ) : (
              <span className="service-drawer-muted">Port {service.port} (no URL yet)</span>
            )}
          </div>
          <div className="service-drawer-vis-row">
            <span>
              {isPublic ? publicLabel(service) : 'Only you (Orbit auth required)'}
            </span>
            <Switch
              aria-label="Public visibility"
              checked={isPublic}
              loading={visibility.isPending}
              disabled={service.publicBlocked}
              onCheckedChange={(on) => visibility.mutate({ next: on ? 'public' : 'owner' })}
            />
          </div>
          {service.publicBlocked ? (
            <p className="service-drawer-muted" role="status">
              An administrator revoked this app’s public access. You can make it public again once an administrator allows it.
            </p>
          ) : service.url && !service.publicUntilTurnedOff && (
            <div className="service-drawer-vis-row">
              <span className="service-drawer-muted">
                {service.backup.state === 'OFF'
                  ? 'An app can stay public with no end only on a server that makes backups. This one makes none.'
                  : 'The switch makes the app public for 24 hours.'}
              </span>
              <Popconfirm
                title="Keep this app public until you turn it off?"
                description="Anyone with the URL can open it, with no end date, and search engines may list it. You can turn it off here at any time."
                confirmText="Make public"
                onConfirm={() => visibility.mutate({ next: 'public', untilTurnedOff: true })}
                trigger={
                  <Button size="small" disabled={service.backup.state === 'OFF' || visibility.isPending}>
                    Public until I turn it off
                  </Button>
                }
              />
            </div>
          )}
        </section>

        <section className="service-drawer-section">
          <div className="service-drawer-heading">Controls</div>
          <div className="service-drawer-actions">
            <Button
              size="small"
              disabled={!canStart || isBusy}
              loading={action.isPending && action.variables === 'start'}
              onClick={() => action.mutate('start')}
            >
              Start
            </Button>
            <Button
              size="small"
              disabled={!canStop || isBusy}
              loading={action.isPending && action.variables === 'stop'}
              onClick={() => action.mutate('stop')}
            >
              Stop
            </Button>
            <Button
              size="small"
              disabled={!canRestart || isBusy}
              loading={action.isPending && action.variables === 'restart'}
              onClick={() => action.mutate('restart')}
            >
              Restart
            </Button>
            <div ref={deleteRef}>
              <Button
                size="small"
                danger
                disabled={isBusy}
                loading={action.isPending && action.variables === 'delete'}
                onClick={() => setConfirmDelete(true)}
              >
                Delete
              </Button>
            </div>
          </div>
          <Popconfirm
            anchor={deleteRef}
            open={confirmDelete}
            onOpenChange={setConfirmDelete}
            title={`Delete ${service.name}?`}
            description="This permanently removes the hosted app, the data in every folder it keeps, and its secrets."
            confirmText="Delete"
            danger
            side="bottom"
            align="end"
            onConfirm={() => action.mutateAsync('delete')}
          />
        </section>

        <section className="service-drawer-section">
          <div className="service-drawer-heading">Kept after a deploy</div>
          <p className="service-drawer-muted">
            {mounted.length > 0
              ? 'A deploy replaces everything else in the app.'
              : 'Nothing is kept after a deploy. Ask an agent to list the folders the app keeps its data in.'}
          </p>
          {service.folders.length > 0 && (
            <ul className="service-secrets-list">
              {service.folders.map((folder) => (
                <li key={folder.name} className="service-secret-row" data-folder-name={folder.name}>
                  <div className="service-secret-meta">
                    <code className="service-secret-name">{folder.path}</code>
                    <span className="service-secret-status" data-set={folder.mounted || undefined}>
                      {folder.mounted ? folder.name : `${folder.name} · Not mounted, data still on the disk`}
                    </span>
                  </div>
                </li>
              ))}
            </ul>
          )}
        </section>

        {previous && (
          <section className="service-drawer-section">
            <div className="service-drawer-heading">Previous version</div>
            <div className="service-drawer-vis-row">
              <span>
                Version {previous.sequence}
                {previous.imageRef ? ` · ${previous.imageRef}` : ''}
                {previous.liveAt ? ` · deployed ${formatPublicUntil(previous.liveAt)}` : ''}
              </span>
              <div ref={rollbackRef}>
                <Button
                  size="small"
                  disabled={!canRollback || isBusy}
                  loading={action.isPending && action.variables === 'rollback'}
                  onClick={() => setConfirmRollback(true)}
                >
                  Return to this version
                </Button>
              </div>
            </div>
            <Popconfirm
              anchor={rollbackRef}
              open={confirmRollback}
              onOpenChange={setConfirmRollback}
              title={`Return to version ${previous.sequence}?`}
              description="This changes the code and its environment variables. The app's data and secrets stay as they are now, and the app is down while the version starts."
              confirmText="Return"
              side="bottom"
              align="end"
              onConfirm={() => action.mutateAsync('rollback')}
            />
          </section>
        )}

        <section className="service-drawer-section">
          <div className="service-drawer-heading-row">
            <span className="service-drawer-heading">Live logs (redacted)</span>
            <Button size="small" icon={<ReloadOutlined />} loading={logsQ.isFetching} onClick={() => void logsQ.refetch()}>
              Refresh
            </Button>
          </div>
          <pre className="service-log-tail" aria-label="Redacted app log tail">
            {logsQ.isPending
              ? 'Loading logs…'
              : logsQ.isError
                ? `Couldn’t load logs: ${logsQ.error.message}`
                : logsQ.data.data || 'No log output yet.'}
          </pre>
        </section>

        <section className="service-drawer-section">
          <div className="service-drawer-heading">Secrets (write-only)</div>
          <p className="service-drawer-muted">
            Secret values are encrypted at rest and never shown again after saving.
            {service.components.length > 1 && ` A secret added here goes to ${newSecretComponent}.`}
          </p>
          {service.secrets.length === 0 ? (
            <div className="service-drawer-muted">No secrets configured.</div>
          ) : (
            <ul className="service-secrets-list">
              {service.secrets.map((secret) => (
                <li key={secretKey(secret)} className="service-secret-row" data-secret-name={secret.name}>
                  <div className="service-secret-meta">
                    <code className="service-secret-name">{secret.name}</code>
                    <span className="service-secret-status" data-set={secret.set || undefined}>
                      {secret.set ? 'Set' : 'Missing'}
                      {service.components.length > 1 && ` · ${secret.component}`}
                    </span>
                  </div>
                  {replacingSecret === secretKey(secret) ? (
                    <form
                      className="service-secret-replace"
                      onSubmit={(e) => {
                        e.preventDefault();
                        if (!replaceValue) return;
                        saveSecret.mutate({ component: secret.component, name: secret.name, value: replaceValue });
                      }}
                    >
                      <PasswordInput
                        size="small"
                        placeholder="New value"
                        aria-label={`New value for ${secret.name}`}
                        value={replaceValue}
                        onChange={(e) => setReplaceValue(e.target.value)}
                      />
                      <Button size="small" variant="primary" type="submit" disabled={!replaceValue} loading={saveSecret.isPending}>
                        Save
                      </Button>
                      <Button
                        size="small"
                        onClick={() => {
                          setReplacingSecret(null);
                          setReplaceValue('');
                        }}
                      >
                        Cancel
                      </Button>
                    </form>
                  ) : (
                    <div className="service-secret-actions">
                      <Button
                        size="small"
                        onClick={() => {
                          setReplacingSecret(secretKey(secret));
                          setReplaceValue('');
                        }}
                      >
                        Replace
                      </Button>
                      <Button
                        size="small"
                        danger
                        loading={removeSecret.isPending && secretKey(removeSecret.variables) === secretKey(secret)}
                        onClick={() => removeSecret.mutate(secret)}
                      >
                        Remove
                      </Button>
                    </div>
                  )}
                </li>
              ))}
            </ul>
          )}

          <form className="service-secret-add" onSubmit={handleAddSecret}>
            <Input
              size="small"
              placeholder="SECRET_NAME"
              aria-label="Secret name"
              value={newSecretName}
              onChange={(e) => setNewSecretName(e.target.value)}
            />
            <PasswordInput
              size="small"
              placeholder="Secret value"
              aria-label="Secret value"
              value={newSecretValue}
              onChange={(e) => setNewSecretValue(e.target.value)}
            />
            <Button size="small" variant="primary" type="submit" loading={saveSecret.isPending}>
              Add
            </Button>
          </form>
        </section>
      </div>
    </Drawer>
  );
}
