import { useEffect, useRef, useState, type TouchEvent } from 'react';
import { LeftOutlined, RightOutlined } from '@ant-design/icons';
import { useInfiniteQuery, useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import type { AccountSandboxView, SandboxKind, SandboxPreviewView } from '@orbit/shared';
import { exposeSandbox, grantPreview, listAccountSandboxesPage, sandboxUsage, stopSandbox, unexposeSandbox } from '../../api';
import { roleAtLeast, useMayWork, useTeam } from '../../lib/accounts';
import { copyText } from '../../lib/clipboard';
import { AppLink } from '../../components/AppLink';
import { SandboxOsIcon } from '../../components/SandboxOsIcon';
import { SettingsCard, SettingsHeader, SettingsRow, SettingsSection } from '../../components/settings';
import { Button } from '../../components/ui/Button';
import { Popconfirm } from '../../components/ui/Popconfirm';
import { Switch } from '../../components/ui/Switch';
import { useNow } from '../../components/WatchParts';
import { useLocale } from '../../lib/locale';
import {
  billName,
  coreHoursLine,
  coreHoursNumber,
  deletedLine,
  ephemeralStopCopy,
  failureLine,
  formatPublicUntil,
  groupRank,
  historyResources,
  isEphemeral,
  machineDetail,
  machineLabel,
  monthLabel,
  osName,
  purposeLine,
  queuedLine,
  queuedPlaceLine,
  runWhen,
  previewShowsTryAgain,
  previewStatusLine,
  runningNowLine,
  sandboxPreviewsNeedFastRefresh,
  SANDBOX_OS,
  sandboxResourceStrip,
  sandboxSizeLine,
  shiftMonth,
  stateLine,
  stoppedByTurningOff,
  timeLine,
  turnOffQuestion,
} from '../../lib/sandboxRows';
import { useToast } from '../../lib/toast';
import { linkId } from '../../lib/watches';
import { BillingNotice, useAccountBilling } from './billing';
import './Billing.css';
import { usePreferences } from './preferences';
import { PERSONAL_SETTINGS as S } from './settingsIndex';
import { DailyChart, ShareBar } from './SandboxUsageCharts';

/** The session panel's Sandboxes row reads under the same first key, so a Stop or Delete on either refreshes both. */
const QUERY_KEY = 'sandboxes';
const SETTLED = new Set(['RUNNING', 'STOPPED', 'CANCELLED', 'FAILED', 'PURGED']);
/** The states the meter counts (§9: a run is recorded from RUNNING or SEEDING): these are adding core-hours now. */
const METERED = new Set(['RUNNING', 'SEEDING']);
/** Starting/waking rows list their requested size inline on their facts line. */
const STARTING_STATES = new Set(['RESOLVING', 'PROVISIONING', 'UNPACKING', 'STARTING', 'WAKING']);
/** Number of sandboxes fetched per page under History → All sandboxes. */
const HISTORY_PAGE_SIZE = 50;

/** A session by its title, opening it; "Untitled conversation" for one with none. */
function SessionLink({ id, title }: { id: string; title: string }) {
  const { t } = useLocale();
  return <AppLink to={`/sessions/${linkId(id)}`}>{title || t('settings.sandboxesUntitledConversation')}</AppLink>;
}

/** The sandbox's system as its logo, with its state on the corner. */
function OsMark({ row }: { row: AccountSandboxView }) {
  return (
    <span className="sandbox-os-mark" aria-hidden>
      <SandboxOsIcon kind={row.kind} />
      <span className="sandbox-state-mark" data-state={row.state} />
    </span>
  );
}

/** What it runs, its system's name first and strongest: "Linux · orbit-sandbox · ". */
function MachineLead({ row }: { row: AccountSandboxView }) {
  const { t } = useLocale();
  const os = osName(row, t);
  const detail = machineDetail(row);
  return (
    <>
      {os && <b className="sandbox-os-name">{os}</b>}
      {os && detail && ' · '}
      {detail}
      {' · '}
    </>
  );
}

/**
 * Settings → Sandboxes (docs/sandbox-design.md §9; docs/mocks/sandboxes-page-rethink boards 02 to 05): the account's switch, Enable sandboxes, at the top; then the types of
 * sandbox, each narrowing everything below it to itself (S39, docs/mocks/sandbox-type-filter); then what the account
 * uses, first. This month's core-hours as the page's figure, with what is adding to it now and a chart of it by day;
 * the sandboxes running or on their way to it, each with its share of this month and a bar; the months as a chart, the earlier ones each
 * opening to its shares; and every
 * sandbox the account has had, with its total core-hours, folded under History as All sandboxes. The switch is the preference
 * `sandboxesEnabled`: off stops every running sandbox, which the question before it says, and on wakes nothing.
 */
export function SandboxesSettingsPage() {
  const { t, resolved: locale } = useLocale();
  const { me, prefs, save } = usePreferences();
  const client = useQueryClient();
  const toast = useToast();
  const now = useNow(30_000);
  const billing = useAccountBilling();
  const switchRef = useRef<HTMLDivElement>(null);
  const previewsSwitchRef = useRef<HTMLDivElement>(null);
  const loadMoreRef = useRef<HTMLDivElement>(null);
  const touchStartRef = useRef<{ x: number; y: number } | null>(null);
  const [asking, setAsking] = useState(false);
  const [askingPreviews, setAskingPreviews] = useState(false);
  const [troubleOpen, setTroubleOpen] = useState(false);
  const [monthsBack, setMonthsBack] = useState(0);
  const [picked, setPicked] = useState<SandboxKind | null>(null);
  const enabled = prefs.sandboxesEnabled ?? true;
  const previewsAvailable = me?.previewsAvailable === true;
  const previewsEnabled = prefs.previewsEnabled ?? true;

  const activeList = useQuery({
    queryKey: [QUERY_KEY, 'account', 'active'],
    queryFn: () => listAccountSandboxesPage({ scope: 'active' }),
    // A stop or a wake takes seconds: read again soon while any sandbox is between states.
    refetchInterval: (q) => (sandboxPreviewsNeedFastRefresh(q.state.data?.items) || q.state.data?.items.some((row) => !SETTLED.has(row.state)) ? 3_000 : 30_000),
  });
  const usage = useQuery({ queryKey: [QUERY_KEY, 'usage'], queryFn: sandboxUsage, refetchInterval: 60_000 });
  // The types this server has turned on; none from an apiserver that does not say.
  const kinds = (usage.data?.kinds ?? []).filter((it) => SANDBOX_OS[it]);
  // An apiserver that does not tell usage apart by type cannot narrow the lists to one either: its tiles only inform.
  const byKind = usage.data?.byKind;
  const kind = picked && byKind?.[picked] && kinds.includes(picked) ? picked : null;
  const kindName = kind ? t(SANDBOX_OS[kind]!.name) : null;
  // How many of the picked type History has: the server's count, since this page holds only what it has loaded.
  const kindList = useQuery({
    queryKey: [QUERY_KEY, 'account', 'active', kind],
    queryFn: () => listAccountSandboxesPage({ scope: 'active', kind: kind! }),
    enabled: kind !== null,
    refetchInterval: 30_000,
  });
  const historyPages = useInfiniteQuery({
    queryKey: [QUERY_KEY, 'account', 'history', kind],
    initialPageParam: null as string | null,
    queryFn: ({ pageParam }) => listAccountSandboxesPage({ cursor: pageParam, limit: HISTORY_PAGE_SIZE, kind: kind ?? undefined }),
    getNextPageParam: (page) => page.nextCursor,
    enabled: troubleOpen,
  });

  // Load the next History page automatically as the sentinel nears the bottom of .settings-main (the Settings scroll
  // container), re-arming once each page lands and pausing on error so a failed request does not spin.
  useEffect(() => {
    const sentinel = loadMoreRef.current;
    if (
      !troubleOpen ||
      !sentinel ||
      !historyPages.hasNextPage ||
      historyPages.isFetchingNextPage ||
      historyPages.isFetchNextPageError ||
      typeof IntersectionObserver === 'undefined'
    ) {
      return;
    }
    const observer = new IntersectionObserver(
      (entries) => {
        if (entries.some((entry) => entry.isIntersecting)) void historyPages.fetchNextPage();
      },
      { root: sentinel.closest('.settings-main'), rootMargin: '400px' },
    );
    observer.observe(sentinel);
    return () => observer.disconnect();
  }, [
    troubleOpen,
    historyPages.hasNextPage,
    historyPages.isFetchingNextPage,
    historyPages.isFetchNextPageError,
    historyPages.fetchNextPage,
    historyPages.data?.pages.length,
  ]);

  // Every sandbox running or on its way, which this read lists whole: the switch's question is about all of them.
  const allActive = activeList.data?.items ?? [];
  const activeRows = kind ? allActive.filter((row) => row.kind === kind) : allActive;
  const historyRows = (() => {
    const seen = new Set<string>();
    const out: AccountSandboxView[] = [];
    for (const page of historyPages.data?.pages ?? []) {
      for (const row of page.items) {
        if (seen.has(row.id)) continue;
        seen.add(row.id);
        out.push(row);
      }
    }
    return out;
  })();
  const counted = kind ? kindList : activeList;
  const totalCount = historyPages.data?.pages[0]?.total ?? counted.data?.total ?? 0;

  const current = usage.data?.months[0];
  const isCurrentMonth = monthsBack === 0;
  const viewedMonth = current ? shiftMonth(current.month, -monthsBack) : null;
  const months = kind ? byKind![kind] : usage.data?.months;
  const viewedData = viewedMonth ? months?.find((m) => m.month === viewedMonth) : undefined;
  const viewedDays = viewedMonth
    ? (viewedData?.days ?? (kind ? [] : usage.data?.days ?? []).filter((d) => d.day.startsWith(viewedMonth)))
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

  const running = activeRows.filter((row) => METERED.has(row.state));
  const refresh = () => client.invalidateQueries({ queryKey: [QUERY_KEY] });
  const stop = useMutation({
    mutationFn: (id: string) => stopSandbox(id),
    onSuccess: refresh,
    onError: (error: Error) => toast.error(error.message),
  });

  const stopping = stoppedByTurningOff(allActive);
  const question = turnOffQuestion(
    stopping.length,
    stopping.filter((row) => row.kind === 'ANDROID').length,
    stopping.filter((row) => row.kind === 'WINDOWS').length,
    stopping.filter((row) => row.kind === 'MACOS').length,
    t,
  );
  const cores = running.reduce((sum, row) => sum + row.cpuMillis / 1000, 0);
  // What its account's plan holds waits for no room.
  const held = activeRows.filter((row) => row.state === 'QUEUED' && row.hold).length;
  const queued = activeRows.filter((row) => row.state === 'QUEUED').length - held;
  // Only the sandboxes running or on their way to it (starting, copying, waking, stopping): a stopped one is All sandboxes'.
  // Each with its share of this month; the running ones first, then the largest share. Every queued one is here too, waiting
  // for room (§16.8), with no share until it runs.
  const shareOf = new Map((current?.sandboxes ?? []).map((share) => [share.sandboxId, share.coreHours]));
  const totalOf = new Map((usage.data?.sandboxes ?? []).map((share) => [share.sandboxId, share.coreHours]));
  const active = activeRows
    .filter((row) => groupRank(row) === 0)
    .map((row) => ({ row, coreHours: row.state === 'QUEUED' ? 0 : (shareOf.get(row.id) ?? 0) }))
    .sort((a, b) => Number(METERED.has(b.row.state)) - Number(METERED.has(a.row.state)) || b.coreHours - a.coreHours);
  const largest = Math.max(0, ...active.map((share) => share.coreHours));
  const enableTitle = t('settings.sandboxesEnableTitle');

  return (
    <div className="settings-page sandboxes-page">
      <SettingsHeader title={t('settings.pageSandboxes')} description={t('settings.sandboxesPageDescription')} />
      <BillingNotice billing={billing.data} low />

      {/* The switch, in a card of its own: whether agents may use sandboxes at all (board 05). */}
      <SettingsCard>
        <SettingsRow
          anchor={S.sandboxesEnabled.anchor}
          title={enableTitle}
          description={t('settings.sandboxesDescription')}
          control={
            <div ref={switchRef}>
              <Switch
                aria-label={enableTitle}
                checked={enabled}
                // Turning it off stops what runs, so it asks first; turning it on wakes nothing and just saves.
                onCheckedChange={(on) => (on ? save.mutate({ sandboxesEnabled: true }) : setAsking(true))}
                loading={save.isPending}
              />
            </div>
          }
        />
        {previewsAvailable && (
          <SettingsRow
            anchor={S.previewsEnabled.anchor}
            title={t('settings.sandboxesEnablePreviewsTitle')}
            description={t('settings.previewsDescription')}
            control={
              <div ref={previewsSwitchRef}>
                <Switch
                  aria-label={t('settings.sandboxesEnablePreviewsTitle')}
                  checked={previewsEnabled}
                  onCheckedChange={(on) => (on ? save.mutate({ previewsEnabled: true }) : setAskingPreviews(true))}
                  loading={save.isPending}
                />
              </div>
            }
          />
        )}
      </SettingsCard>

      {kinds.length > 0 && (
        <SettingsSection
          title={t('settings.sandboxesTypesHeader')}
          action={kind && <Button size="small" onClick={() => setPicked(null)}>{t('settings.sandboxesShowAllTypes')}</Button>}
        >
          <ul className="sandbox-types">
            {kinds.map((it) => {
              const tile = (
                <>
                  <SandboxOsIcon kind={it} />
                  <span className="sandbox-type-name">{t(SANDBOX_OS[it]!.name)}</span>
                  <span className="sandbox-type-use">{t(SANDBOX_OS[it]!.use)}</span>
                </>
              );
              return (
                <li key={it}>
                  {byKind?.[it] ? (
                    <button type="button" className="sandbox-type" data-kind={it} aria-pressed={kind === it} onClick={() => setPicked(kind === it ? null : it)}>
                      {tile}
                    </button>
                  ) : (
                    <div className="sandbox-type" data-kind={it}>{tile}</div>
                  )}
                </li>
              );
            })}
          </ul>
        </SettingsSection>
      )}

      <SettingsCard>
        <div
          className="sandbox-hero"
          data-usage-month={viewedMonth ?? undefined}
          onTouchStart={handleHeroTouchStart}
          onTouchEnd={handleHeroTouchEnd}
        >
          <div className="sandbox-hero-header">
            <div className="sandbox-hero-label">
              {kindName && `${kindName} · `}
              {viewedMonth
                ? isCurrentMonth
                  ? t('settings.sandboxesMonthSoFar', { month: monthLabel(viewedMonth, locale) })
                  : monthLabel(viewedMonth, locale)
                : t('settings.sandboxesThisMonth')}
            </div>
            {viewedMonth && (
              <div className="sandbox-hero-nav">
                <button
                  type="button"
                  className="sandbox-hero-nav-btn"
                  aria-label={t('settings.sandboxesPrevMonth')}
                  onClick={() => setMonthsBack((n) => n + 1)}
                >
                  <LeftOutlined />
                </button>
                <button
                  type="button"
                  className="sandbox-hero-nav-btn"
                  aria-label={t('settings.sandboxesNextMonth')}
                  disabled={isCurrentMonth}
                  onClick={() => setMonthsBack((n) => Math.max(0, n - 1))}
                >
                  <RightOutlined />
                </button>
              </div>
            )}
          </div>
          <div className="sandbox-hero-figure">
            {viewedMonth ? coreHoursNumber(viewedData?.coreHours ?? 0, locale) : '…'}
            <span className="sandbox-hero-unit">{t('settings.sandboxesCoreHoursUnit')}</span>
          </div>
          {isCurrentMonth && (
            <div className="sandbox-hero-now">
              <span>
                {running.length > 0 && <span className="sandbox-state-mark" data-state="RUNNING" aria-hidden />}
                {runningNowLine(running.length, cores, queued, t, locale, held)}
              </span>
            </div>
          )}
          {viewedMonth && usage.data && (
            <DailyChart
              month={viewedMonth}
              days={viewedDays}
              today={isCurrentMonth ? new Date(usage.data.asOf).getDate() : null}
            />
          )}
          <div className="sandbox-hero-note">{t('settings.sandboxesHeroNote')}</div>
        </div>
      </SettingsCard>

      <SettingsSection title={t('settings.sandboxesRunningAndPending')}>
        <SettingsCard>
          {active.length === 0 ? (
            <div className="settings-row settings-empty">
              {!activeList.isFetched
                ? t('settings.sandboxesLoading')
                : kindName
                  ? t('settings.sandboxesTypeEmptyRunning', { type: kindName })
                  : t('settings.sandboxesEmptyRunning')}
            </div>
          ) : (
            active.map(({ row, coreHours }) => (
              <BillRow
                key={row.id}
                row={row}
                now={now}
                coreHours={coreHours}
                largest={largest}
                onStop={() => stop.mutateAsync(row.id)}
              />
            ))
          )}
        </SettingsCard>
      </SettingsSection>

      <Popconfirm
        anchor={switchRef}
        open={asking}
        onOpenChange={setAsking}
        title={question.title}
        description={question.description}
        confirmText={t('settings.sandboxesTurnOffConfirm')}
        danger
        side="bottom"
        align="end"
        onConfirm={() => save.mutateAsync({ sandboxesEnabled: false }).then(refresh)}
      />

      {previewsAvailable && (
        <Popconfirm
          anchor={previewsSwitchRef}
          open={askingPreviews}
          onOpenChange={setAskingPreviews}
          title={t('settings.sandboxesTurnOffPreviewsTitle')}
          description={t('settings.sandboxesTurnOffPreviewsDesc')}
          confirmText={t('settings.sandboxesTurnOffConfirm')}
          danger
          side="bottom"
          align="end"
          onConfirm={() => save.mutateAsync({ previewsEnabled: false }).then(refresh)}
        />
      )}

      {/* Only a Linux sandbox has previews. */}
      {previewsAvailable && (kind === null || kind === 'LINUX') && (
        <ActivePreviewsSection
          rows={activeRows}
          loaded={activeList.isFetched}
          onRefresh={() => {
            void refresh();
            void client.invalidateQueries({ queryKey: ['share-links'] });
          }}
        />
      )}

      <SettingsSection title={t('settings.sandboxesHistory')}>
        <SettingsCard>
          {totalCount === 0 ? (
            <div className="settings-row settings-empty">
              {!counted.isFetched
                ? t('settings.sandboxesLoading')
                : kindName
                  ? t(kindList.isError ? 'settings.sandboxesCouldNotLoad' : 'settings.sandboxesTypeEmptyHistory', { type: kindName })
                  : t('settings.sandboxesEmptyHistory')}
            </div>
          ) : (
            <>
              <button type="button" data-row-focus className="settings-row sandbox-fold" aria-expanded={troubleOpen} onClick={() => setTroubleOpen((o) => !o)}>
                <RightOutlined className="sandbox-fold-chevron" data-open={troubleOpen || undefined} />
                <span>{kindName ? t('settings.sandboxesTypeAll', { type: kindName }) : t('settings.sandboxesAllSandboxes')}</span>
                <span className="sandbox-fold-count">{totalCount}</span>
              </button>
              {troubleOpen && (
                <>
                  {historyPages.isError && historyRows.length === 0 ? (
                    <div className="settings-row settings-empty">{t('settings.sandboxesCouldNotLoad')}</div>
                  ) : historyPages.isPending ? (
                    <div className="settings-row settings-empty">{t('settings.sandboxesLoading')}</div>
                  ) : (
                    historyRows.map((row) => (
                      <SandboxRow
                        key={row.id}
                        row={row}
                        now={now}
                        coreHours={row.coreHours ?? (usage.data ? (totalOf.get(row.id) ?? 0) : null)}
                      />
                    ))
                  )}
                  {historyPages.hasNextPage && (
                    <div ref={loadMoreRef} className="settings-row sandbox-history-more">
                      <Button size="small" loading={historyPages.isFetchingNextPage} onClick={() => void historyPages.fetchNextPage()}>
                        {t('settings.sandboxesShowMore')}
                      </Button>
                      {totalCount > historyRows.length && (
                        <span className="sandbox-history-more-count">
                          {t('settings.sandboxesShowingOf', { shown: String(historyRows.length), total: String(totalCount) })}
                        </span>
                      )}
                    </div>
                  )}
                </>
              )}
            </>
          )}
        </SettingsCard>
      </SettingsSection>
    </div>
  );
}

/** A sandbox running or on its way to it, with its share of this month, its requested resources while running, and Stop. */
function BillRow({
  row,
  now,
  coreHours,
  largest,
  onStop,
}: {
  row: AccountSandboxView;
  now: number;
  coreHours: number;
  largest: number;
  onStop: () => unknown;
}) {
  const { t, resolved: locale } = useLocale();
  const canWork = useMayWork();
  const stopCopy = ephemeralStopCopy(row, t);
  const live = row.state === 'RUNNING';
  const metered = METERED.has(row.state);
  const state = live
    ? [t('settings.sandboxesStateRunning'), timeLine(row, now, true, t, locale)].filter(Boolean).join(' · ')
    : row.state === 'QUEUED'
      ? queuedPlaceLine(row, t)
      : STARTING_STATES.has(row.state)
        ? `${stateLine(row, t)} · ${sandboxSizeLine(row, t, locale)}`
        : stateLine(row, t);
  const res = metered ? sandboxResourceStrip(row, t, locale) : null;
  const name = billName(row, t, locale);
  return (
    <div className="settings-row sandbox-account-row sandbox-bill-row" data-sandbox-state={row.state} data-sandbox-id={row.id}>
      <div className="sandbox-bill-top">
        <OsMark row={row} />
        <div className="settings-row-text">
          <div className="settings-row-title sandbox-account-name">{name}</div>
          <div className="settings-row-description sandbox-account-facts">
            {purposeLine(row) && <MachineLead row={row} />}
            {state}
            {row.runsForSessionId === null ? (
              ` · ${t('settings.sandboxesForOwnTerminal')}`
            ) : row.runsForSessionTitle === null ? null : (
              <>
                {` · ${t('settings.sandboxesForPrefix')}`}
                <SessionLink id={row.runsForSessionId} title={row.runsForSessionTitle} />
              </>
            )}
          </div>
        </div>
        <div className="settings-row-control sandbox-account-side">
          <ShareBar coreHours={coreHours} largest={largest} />
          <span className="sandbox-bill-hours">{coreHoursLine(coreHours, t, locale)}</span>
          <span className="sandbox-account-stop">
            {canWork && live && (
              <Popconfirm
                title={t('settings.sandboxesStopTitle')}
                description={stopCopy ? t('settings.sandboxesStopEphemeralDesc', { copy: stopCopy }) : t('settings.sandboxesStopLinuxDesc')}
                confirmText={t('settings.sandboxesStop')}
                danger
                onConfirm={onStop}
                trigger={<Button size="small">{t('settings.sandboxesStop')}</Button>}
              />
            )}
          </span>
        </div>
      </div>
      {res && (
        <div className="sandbox-meters" aria-label={t('settings.sandboxesResourcesAria', { name })}>
          <div className="sandbox-meter" data-resource="cpu">
            <span className="sandbox-meter-label">{t('settings.sandboxesCpuLabel')}</span>
            <span className="sandbox-meter-value">{res.cpu}</span>
          </div>
          <div className="sandbox-meter" data-resource="memory">
            <span className="sandbox-meter-label">{t('settings.sandboxesMemoryLabel')}</span>
            <span className="sandbox-meter-value">{res.memory}</span>
          </div>
          {!isEphemeral(row) && (
            <div className={`sandbox-meter${res.disk.warn ? ' warn' : ''}`} data-resource="disk">
              <span className="sandbox-meter-label">{t('settings.sandboxesDiskLabel')}</span>
              <span className="sandbox-meter-value">{res.disk.detail}</span>
              {res.disk.percent !== null && (
                <span className="sandbox-meter-track" aria-hidden>
                  <span className="sandbox-meter-fill" style={{ width: `${res.disk.percent}%` }} />
                </span>
              )}
            </div>
          )}
        </div>
      )}
    </div>
  );
}

/** One sandbox under All sandboxes: its system and image, its state with its reason, its disk, and its total core-hours. */
function SandboxRow({
  row,
  now,
  coreHours,
}: {
  row: AccountSandboxView;
  now: number;
  coreHours: number | null;
}) {
  const { t, resolved: locale } = useLocale();
  const purpose = purposeLine(row);
  const gone = row.state === 'PURGED';
  const failed = row.state === 'FAILED' ? failureLine(row, t) : null;
  const queued = row.state === 'QUEUED';
  // First line: what it is. Its strip under it: when it ran, and what it holds (docs/mocks/sandbox-run-start-native/history-rows.png).
  const facts = failed
    ? null
    : (queued ? [queuedLine(row, t)] : [gone ? deletedLine(row, t, locale) : stateLine(row, t), gone ? null : timeLine(row, now, false, t, locale)])
        .filter(Boolean)
        .join(' · ');
  const ran = runWhen(row, now, t, locale);
  const res = historyResources(row, t, locale);
  const displayName = purpose ?? machineLabel(row, t);
  return (
    <div className="settings-row sandbox-account-row sandbox-trouble-row" data-sandbox-state={row.state} data-sandbox-kind={row.kind} data-sandbox-id={row.id}>
      <OsMark row={row} />
      <div className="settings-row-text">
        <div className="settings-row-title sandbox-account-name">{displayName}</div>
        <div className="settings-row-description sandbox-account-facts">
          {purpose && <MachineLead row={row} />}
          {failed ? <span className="sandbox-account-failure">{failed}</span> : facts}
        </div>
        <div className="sandbox-meters sandbox-history-meters" aria-label={t('settings.sandboxesWhenAndResourcesAria', { name: displayName })}>
          <div className="sandbox-meter" data-resource="when">
            {ran && (
              <>
                <span className="sandbox-meter-label">{ran.label}</span>
                <span className="sandbox-meter-value">{ran.value}</span>
              </>
            )}
          </div>
          <div className="sandbox-meter" data-resource="cpu">
            <span className="sandbox-meter-label">{t('settings.sandboxesCpuLabel')}</span>
            <span className="sandbox-meter-value">{res.cpu}</span>
          </div>
          <div className="sandbox-meter" data-resource="memory">
            <span className="sandbox-meter-label">{t('settings.sandboxesMemoryLabel')}</span>
            <span className="sandbox-meter-value">{res.memory}</span>
          </div>
          <div className={`sandbox-meter${res.disk?.warn ? ' warn' : ''}`} data-resource="disk">
            {res.disk && (
              <>
                <span className="sandbox-meter-label">{t('settings.sandboxesDiskLabel')}</span>
                <span className="sandbox-meter-value">{res.disk.detail}</span>
                {res.disk.percent !== null && (
                  <span className="sandbox-meter-track" aria-hidden>
                    <span className="sandbox-meter-fill" style={{ width: `${res.disk.percent}%` }} />
                  </span>
                )}
              </>
            )}
          </div>
        </div>
      </div>
      <div className="settings-row-control sandbox-account-side">
        <span className="sandbox-bill-hours">{coreHours === null ? '…' : coreHoursLine(coreHours, t, locale)}</span>
      </div>
    </div>
  );
}

export function ActivePreviewsSection({
  rows,
  loaded,
  onRefresh,
}: {
  rows: AccountSandboxView[];
  loaded: boolean;
  onRefresh: () => void;
}) {
  const { t, resolved: locale } = useLocale();
  const toast = useToast();
  const team = useTeam();
  const canManage = !team || roleAtLeast(team.role, 'ADMIN');
  const canWork = useMayWork();
  const items = rows.flatMap((row) =>
    (row.previews ?? [])
      .filter((preview) => preview.state !== 'REVOKED')
      .map((preview) => ({ row, preview })),
  );
  const openPreview = useMutation({
    mutationFn: (preview: SandboxPreviewView) => grantPreview(new URL(preview.url).host),
    onSuccess: ({ authorizationUrl }) => {
      window.open(authorizationUrl, '_blank', 'noopener,noreferrer');
    },
    onError: (error: Error) => toast.error(error.message),
  });
  const toggleVisibility = useMutation({
    mutationFn: ({ sandboxId, port, visibility }: { sandboxId: string; port: number; visibility: 'owner' | 'public' }) =>
      exposeSandbox(sandboxId, { port, visibility }),
    onSuccess: (_data, vars) => {
      onRefresh();
      toast.success(
        vars.visibility === 'public' ? t('settings.sandboxesPreviewNowPublic') : t('settings.sandboxesPreviewNowPrivate'),
      );
    },
    onError: (error: Error) => toast.error(error.message),
  });
  const removePreview = useMutation({
    mutationFn: ({ sandboxId, port }: { sandboxId: string; port: number }) => unexposeSandbox(sandboxId, { port }),
    onSuccess: () => {
      onRefresh();
      toast.success(t('settings.sandboxesPreviewRemoved'));
    },
    onError: (error: Error) => toast.error(error.message),
  });
  const tryPreviewAgain = useMutation({
    mutationFn: ({ sandboxId, port }: { sandboxId: string; port: number }) => exposeSandbox(sandboxId, { port }),
    onSuccess: () => onRefresh(),
    onError: (error: Error) => toast.error(error.message),
  });

  return (
    <SettingsSection title={t('settings.sandboxesActivePreviews')}>
      <SettingsCard>
        {items.length === 0 ? (
          <div className="settings-row settings-empty">
            {loaded ? t('settings.sandboxesEmptyPreviews') : t('settings.sandboxesLoading')}
          </div>
        ) : (
          items.map(({ row, preview }) => {
            const isPublic = preview.visibility === 'public' && preview.publicUntil !== null;
            const chip = isPublic
              ? t('settings.sandboxesPreviewPublicUntil', { time: formatPublicUntil(preview.publicUntil!, locale) })
              : t('settings.sandboxesPreviewOnlyYou');
            const title = purposeLine(row) ?? machineLabel(row, t);
            const canOpen = preview.state !== 'STOPPED' && preview.state !== 'FAILED';
            const stateLabel = previewStatusLine(row, preview, t);
            return (
              <div key={preview.id} className="settings-row sandbox-account-preview-row" data-preview-id={preview.id}>
                <div className="settings-row-main">
                  <div className="settings-row-title">
                    {title} · {t('settings.sandboxesPreviewPort', { port: String(preview.port) })}{' '}
                    <span className={`sandbox-preview-chip${isPublic ? ' is-public' : ''}`}>{chip}</span>
                  </div>
                  <div className="settings-row-description">
                    {preview.url} · {stateLabel}
                  </div>
                </div>
                <div className="settings-row-control sandbox-preview-actions">
                  <Button
                    size="small"
                    disabled={!canOpen || !canManage || openPreview.isPending}
                    onClick={() => openPreview.mutate(preview)}
                  >
                    {t('settings.sandboxesPreviewOpen')}
                  </Button>
                  <Button
                    size="small"
                    onClick={() =>
                      void copyText(preview.url).then((ok) =>
                        ok
                          ? toast.success(t('settings.sandboxesPreviewUrlCopied'))
                          : toast.error(t('settings.sandboxesPreviewCopyUrlFailed')),
                      )
                    }
                  >
                    {t('settings.sandboxesPreviewCopyUrl')}
                  </Button>
                  <Button
                    size="small"
                    disabled={!canWork || toggleVisibility.isPending}
                    onClick={() =>
                      toggleVisibility.mutate({
                        sandboxId: row.id,
                        port: preview.port,
                        visibility: isPublic ? 'owner' : 'public',
                      })
                    }
                  >
                    {isPublic ? t('settings.sandboxesPreviewMakePrivate') : t('settings.sandboxesPreviewMakePublic')}
                  </Button>
                  {previewShowsTryAgain(preview) && (
                    <Button
                      size="small"
                      disabled={!canWork || tryPreviewAgain.isPending}
                      onClick={() => tryPreviewAgain.mutate({ sandboxId: row.id, port: preview.port })}
                    >
                      {t('settings.sandboxesPreviewTryAgain')}
                    </Button>
                  )}
                  <Button
                    size="small"
                    danger
                    disabled={!canWork || removePreview.isPending}
                    onClick={() => removePreview.mutate({ sandboxId: row.id, port: preview.port })}
                  >
                    {t('settings.sandboxesPreviewRemove')}
                  </Button>
                </div>
              </div>
            );
          })
        )}
      </SettingsCard>
    </SettingsSection>
  );
}
