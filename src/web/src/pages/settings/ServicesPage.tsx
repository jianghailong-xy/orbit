import { useCallback, useRef, useState, type TouchEvent } from 'react';
import { LeftOutlined, RightOutlined } from '@ant-design/icons';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { listServices, serviceUsage, type ServiceState, type ServiceView } from '../../api';
import { SettingsCard, SettingsHeader, SettingsRow, SettingsSection } from '../../components/settings';
import { Popconfirm } from '../../components/ui/Popconfirm';
import { Spinner } from '../../components/ui/Spinner';
import { Switch } from '../../components/ui/Switch';
import { useLocale } from '../../lib/locale';
import { rightSlot } from '../../lib/rightSlot';
import { coreHoursLine, coreHoursNumber, monthLabel, shiftMonth } from '../../lib/sandboxRows';
import { AppPanel } from './AppPanel';
import { appProblem, publicLabel, AppStateBadge, backupNote, coresText, PartIcon, partLabel, serviceRunningNowLine } from './appStatus';
import { usePreferences } from './preferences';
import { PERSONAL_SETTINGS as S } from './settingsIndex';
import { DailyChart, ShareBar } from './SandboxUsageCharts';

const QUERY_KEY = 'services';
const ENABLE_TITLE = 'Enable hosted apps';
const ACTIVE_POLL_STATES = new Set<ServiceState>(['PROVISIONING', 'DEPLOYING', 'STOPPING', 'QUEUED']);
const RUNNING_STATES = new Set<ServiceState>(['RUNNING']);

/**
 * Settings → Apps (docs/cloud-services-design.md §6):
 * - per-account `servicesEnabled` switch
 * - core-hour hero figure and daily chart, shared with SandboxesPage.tsx
 * - the apps, each with its components, backup age and health, and a side panel for everything else (AppPanel.tsx)
 */
export function ServicesSettingsPage({ initialSelectedId = null }: { initialSelectedId?: string | null }) {
  const { t } = useLocale();
  const { prefs, save } = usePreferences();
  const client = useQueryClient();
  const switchRef = useRef<HTMLDivElement>(null);
  const touchStartRef = useRef<{ x: number; y: number } | null>(null);
  const [askingOff, setAskingOff] = useState(false);
  const [monthsBack, setMonthsBack] = useState(0);
  const [selectedId, setSelectedId] = useState<string | null>(initialSelectedId);
  const page = useRef<HTMLDivElement | null>(null);
  const [shell, setShell] = useState<HTMLElement | null>(null);
  const attach = useCallback((el: HTMLDivElement | null) => {
    page.current = el;
    setShell(el?.closest<HTMLElement>('.settings-shell') ?? null);
  }, []);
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

  const backupsOff = rows.some((row) => row.backup.state === 'OFF');

  const refresh = async () => {
    void client.invalidateQueries({ queryKey: ['share-links'] });
    await client.invalidateQueries({ queryKey: [QUERY_KEY] });
  };

  const openApp = (id: string) => {
    // Under Help or the guide, the panel comes back to the front.
    rightSlot.resume('app');
    setSelectedId(id);
  };
  const closeApp = () => {
    setSelectedId(null);
    page.current?.querySelector<HTMLElement>(`.service-list-row[data-service-id="${selectedId}"]`)?.focus();
  };

  return (
    <div ref={attach} className="settings-page sandboxes-page services-page">
      <SettingsHeader
        title="Apps"
        description="Long-lived Orbit Cloud apps your agents deploy and manage, with stable HTTPS URLs, write-only secrets, and redacted logs."
      />

      <div className="service-beta-notice" role="note">
        <strong>Beta:</strong> Apps restart by themselves
        {rows.length === 0 ? '' : backupsOff ? ', and this server does not back up their data' : ' and their data is backed up'}, but they run
        on one machine, so expect short outages. Up to 3 apps per account and 2 CPU cores per app, shared by its components.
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
              const problem = appProblem(service, t);
              const note = backupNote(service);
              const visLabel =
                service.visibility === 'public'
                  ? service.publicUntil ? publicLabel(service) : 'Public'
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
                  onClick={() => openApp(service.id)}
                >
                  <div className="settings-row-text">
                    <div className="settings-row-title service-row-title">
                      <span>{service.name}</span>
                      <AppStateBadge service={service} />
                    </div>
                    <div className="settings-row-description">
                      {[
                        service.url?.replace('https://', '') ?? 'No address',
                        visLabel,
                        `${coresText(service.cpuMillis)} · ${Math.round(service.memoryMiB / 1024)} GiB`,
                      ].join(' · ')}
                    </div>
                    <div className="app-parts">
                      {service.components.map((component) => (
                        <span key={component.name} className="app-part"><PartIcon component={component} />{partLabel(component)}</span>
                      ))}
                      <span className="app-part-note" data-late={service.backup.state === 'LATE' || undefined}>{note}</span>
                    </div>
                    {problem && <div className="app-row-problem" data-tone={problem.tone}>{problem.text}</div>}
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

      {selected && shell && (
        <AppPanel
          key={selected.id}
          service={selected}
          shell={shell}
          onClose={closeApp}
          onEvict={() => setSelectedId(null)}
          onChanged={refresh}
          onDeleted={() => {
            setSelectedId(null);
            void refresh();
          }}
        />
      )}
    </div>
  );
}
