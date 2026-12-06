import { useRef, useState } from 'react';
import { EllipsisOutlined, RightOutlined } from '@ant-design/icons';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import type { AccountSandboxView, SandboxEventView } from '@orbit/shared';
import { deleteSandbox, listAccountSandboxes, sandboxHistory, sandboxUsage, stopSandbox } from '../../api';
import { AppLink } from '../../components/AppLink';
import { SettingsCard, SettingsHeader, SettingsRow, SettingsSection } from '../../components/settings';
import { Button } from '../../components/ui/Button';
import { Menu } from '../../components/ui/Menu';
import { Popconfirm } from '../../components/ui/Popconfirm';
import { Switch } from '../../components/ui/Switch';
import { useNow } from '../../components/WatchParts';
import {
  accountDiskLine,
  billName,
  coreHoursLine,
  coreHoursNumber,
  deleteQuestion,
  deletedLine,
  failureLine,
  groupRank,
  historyLine,
  historyTime,
  imageLine,
  monthLabel,
  purposeLine,
  queuedLine,
  queuedPlaceLine,
  runningNowLine,
  sandboxResourceStrip,
  sandboxSizeLine,
  stateLine,
  stoppedByTurningOff,
  timeLine,
  turnOffQuestion,
} from '../../lib/sandboxRows';
import { useToast } from '../../lib/toast';
import { linkId } from '../../lib/watches';
import { usePreferences } from './preferences';
import { PERSONAL_SETTINGS as S } from './settingsIndex';
import { DailyChart, MonthChart, ShareBar } from './SandboxUsageCharts';

/** The session panel's Sandboxes row reads under the same first key, so a Stop or Delete on either refreshes both. */
const QUERY_KEY = 'sandboxes';
const SETTLED = new Set(['RUNNING', 'STOPPED', 'FAILED', 'PURGED']);
/** The states the meter counts (§9: a run is recorded from RUNNING or SEEDING): these are adding core-hours now. */
const METERED = new Set(['RUNNING', 'SEEDING']);
/** Starting/waking rows list their requested size inline on their facts line. */
const STARTING_STATES = new Set(['RESOLVING', 'PROVISIONING', 'UNPACKING', 'STARTING', 'WAKING']);
/** The page's own name for the account's switch; search and the other clients' cards call it Sandboxes (PERSONAL_SETTINGS). */
const ENABLE_TITLE = 'Enable sandboxes';

/** A session by its title, opening it; "Untitled conversation" for one with none. */
function SessionLink({ id, title }: { id: string; title: string }) {
  return <AppLink to={`/sessions/${linkId(id)}`}>{title || 'Untitled conversation'}</AppLink>;
}

/**
 * Settings → Sandboxes (docs/sandbox-design.md §9; docs/mocks/sandboxes-page-rethink boards 02 to 05): the account's switch, Enable sandboxes, at the top; then what the account
 * uses, first. This month's core-hours as the page's figure, with what is adding to it now and a chart of it by UTC day;
 * the sandboxes running or on their way to it, each with its share of this month and a bar; the months as a chart, the earlier ones each
 * opening to its shares; and every
 * sandbox the account has had, with its history, folded under History as All sandboxes. The switch is the preference
 * `sandboxesEnabled`: off stops every running sandbox, which the question before it says, and on wakes nothing.
 */
export function SandboxesSettingsPage() {
  const { prefs, save } = usePreferences();
  const client = useQueryClient();
  const toast = useToast();
  const now = useNow(30_000);
  const switchRef = useRef<HTMLDivElement>(null);
  const [asking, setAsking] = useState(false);
  const [troubleOpen, setTroubleOpen] = useState(false);
  const [openMonth, setOpenMonth] = useState<string | null>(null);
  const enabled = prefs.sandboxesEnabled ?? true;

  const list = useQuery({
    queryKey: [QUERY_KEY, 'account'],
    queryFn: listAccountSandboxes,
    // A stop or a wake takes seconds: read again soon while any sandbox is between states.
    refetchInterval: (q) => (q.state.data?.some((row) => !SETTLED.has(row.state)) ? 3_000 : 30_000),
  });
  const usage = useQuery({ queryKey: [QUERY_KEY, 'usage'], queryFn: sandboxUsage, refetchInterval: 60_000 });
  const rows = list.data ?? [];
  const running = rows.filter((row) => METERED.has(row.state));
  const refresh = () => client.invalidateQueries({ queryKey: [QUERY_KEY] });
  const stop = useMutation({
    mutationFn: (id: string) => stopSandbox(id),
    onSuccess: refresh,
    onError: (error: Error) => toast.error(error.message),
  });
  const remove = useMutation({
    mutationFn: (id: string) => deleteSandbox(id),
    onSuccess: refresh,
    onError: (error: Error) => toast.error(error.message),
  });

  const byId = new Map(rows.map((row) => [row.id, row]));
  const question = turnOffQuestion(stoppedByTurningOff(rows).length);
  const [current, ...earlier] = usage.data?.months ?? [];
  const cores = running.reduce((sum, row) => sum + row.cpuMillis / 1000, 0);
  const queued = rows.filter((row) => row.state === 'QUEUED').length;
  // Only the sandboxes running or on their way to it (starting, copying, waking, stopping): a stopped one is All sandboxes'.
  // Each with its share of this month; the running ones first, then the largest share. A queued one is here only with a
  // share this month already, which a queued wake has (§16.8); every queued one is under All sandboxes.
  const shareOf = new Map((current?.sandboxes ?? []).map((share) => [share.sandboxId, share.coreHours]));
  const active = rows
    .filter((row) => groupRank(row) === 0 && (row.state !== 'QUEUED' || shareOf.has(row.id)))
    .map((row) => ({ row, coreHours: shareOf.get(row.id) ?? 0 }))
    .sort((a, b) => Number(METERED.has(b.row.state)) - Number(METERED.has(a.row.state)) || b.coreHours - a.coreHours);
  const largest = Math.max(0, ...active.map((share) => share.coreHours));
  const ordered = rows.map((row, index) => ({ row, index })).sort((a, b) => groupRank(a.row) - groupRank(b.row) || a.index - b.index).map(({ row }) => row);

  return (
    <div className="settings-page sandboxes-page">
      <SettingsHeader title="Sandboxes" description="Orbit Cloud sandboxes your agents create for checks that need root, another OS or a service." />

      {/* The switch first, in a card of its own: whether agents may use sandboxes at all (board 05). */}
      <SettingsCard>
        <SettingsRow
          anchor={S.sandboxesEnabled.anchor}
          title={ENABLE_TITLE}
          description={S.sandboxesEnabled.description}
          control={
            <div ref={switchRef}>
              <Switch
                aria-label={ENABLE_TITLE}
                checked={enabled}
                // Turning it off stops what runs, so it asks first; turning it on wakes nothing and just saves.
                onCheckedChange={(on) => (on ? save.mutate({ sandboxesEnabled: true }) : setAsking(true))}
                loading={save.isPending}
              />
            </div>
          }
        />
      </SettingsCard>

      <SettingsCard>
        <div className="sandbox-hero" data-usage-month={current?.month}>
          <div className="sandbox-hero-label">{current ? `${monthLabel(current.month)} so far` : 'This month'}</div>
          <div className="sandbox-hero-figure">
            {current ? coreHoursNumber(current.coreHours) : '…'}
            <span className="sandbox-hero-unit">core-hours</span>
          </div>
          <div className="sandbox-hero-now">
            <span>
              {running.length > 0 && <span className="sandbox-state-mark" data-state="RUNNING" aria-hidden />}
              {runningNowLine(running.length, cores, queued)}
            </span>
            {earlier[0] && <span className="sandbox-hero-last">{`${monthLabel(earlier[0].month)}: ${coreHoursLine(earlier[0].coreHours)}`}</span>}
          </div>
          {current && usage.data && (
            <DailyChart
              month={current.month}
              days={(usage.data.days ?? []).filter((d) => d.day.startsWith(current.month))}
              today={new Date(usage.data.asOf).getUTCDate()}
            />
          )}
          <div className="sandbox-hero-note">A core-hour is one CPU core a sandbox asked for, for one hour it ran. Stopped sandboxes add nothing. Days and months in UTC.</div>
        </div>
      </SettingsCard>

      <SettingsSection title="Running and pending">
        <SettingsCard>
          {active.length === 0 ? (
            <div className="settings-row settings-empty">{list.isFetched ? 'No sandbox is running or starting.' : 'Loading…'}</div>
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

      {earlier.length > 0 && current && (
        <SettingsSection title="By month">
          <SettingsCard>
            <MonthChart months={usage.data?.months ?? []} current={current.month} open={openMonth} onOpen={(m) => setOpenMonth((o) => (o === m ? null : m))} />
            {earlier.map((month) => (
              <div key={month.month} className="sandbox-month">
                <button
                  type="button"
                  data-row-focus
                  className="settings-row sandbox-fold sandbox-month-row"
                  aria-expanded={openMonth === month.month}
                  onClick={() => setOpenMonth((m) => (m === month.month ? null : month.month))}
                >
                  <RightOutlined className="sandbox-fold-chevron" data-open={openMonth === month.month || undefined} />
                  <span className="sandbox-month-name">{monthLabel(month.month)}</span>
                  <span className="sandbox-bill-hours">{coreHoursLine(month.coreHours)}</span>
                </button>
                {openMonth === month.month && (
                  <div className="sandbox-month-shares">
                    {month.sandboxes.map((share) => {
                      const row = byId.get(share.sandboxId);
                      return (
                        <div key={share.sandboxId} className="sandbox-month-share">
                          <span className="sandbox-month-share-name">{row ? billName(row) : 'A sandbox'}</span>
                          <span className="sandbox-bill-hours">{coreHoursLine(share.coreHours)}</span>
                        </div>
                      );
                    })}
                  </div>
                )}
              </div>
            ))}
          </SettingsCard>
        </SettingsSection>
      )}

      <Popconfirm
        anchor={switchRef}
        open={asking}
        onOpenChange={setAsking}
        title={question.title}
        description={question.description}
        confirmText="Turn off"
        danger
        side="bottom"
        align="end"
        onConfirm={() => save.mutateAsync({ sandboxesEnabled: false }).then(refresh)}
      />

      <SettingsSection title="History">
        <SettingsCard>
          {rows.length === 0 ? (
            <div className="settings-row settings-empty">{list.isFetched ? 'No sandbox yet. An agent creates one when a check needs it.' : 'Loading…'}</div>
          ) : (
            <>
              <button type="button" data-row-focus className="settings-row sandbox-fold" aria-expanded={troubleOpen} onClick={() => setTroubleOpen((o) => !o)}>
                <RightOutlined className="sandbox-fold-chevron" data-open={troubleOpen || undefined} />
                <span>All sandboxes</span>
                <span className="sandbox-fold-count">{rows.length}</span>
              </button>
              {troubleOpen &&
                ordered.map((row) => (
                  <SandboxRow key={row.id} row={row} now={now} onStopWaiting={() => stop.mutate(row.id)} onDelete={() => remove.mutateAsync(row.id)} />
                ))}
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
  const live = row.state === 'RUNNING';
  const metered = METERED.has(row.state);
  const state = live
    ? ['Running', timeLine(row, now)].filter(Boolean).join(' · ')
    : row.state === 'QUEUED'
      ? queuedPlaceLine(row)
      : STARTING_STATES.has(row.state)
        ? `${stateLine(row)} · ${sandboxSizeLine(row)}`
        : stateLine(row);
  const res = metered ? sandboxResourceStrip(row) : null;
  return (
    <div className="settings-row sandbox-account-row sandbox-bill-row" data-sandbox-state={row.state} data-sandbox-id={row.id}>
      <div className="sandbox-bill-top">
        <span className="sandbox-state-mark" data-state={row.state} aria-hidden />
        <div className="settings-row-text">
          <div className="settings-row-title sandbox-account-name">{billName(row)}</div>
          <div className="settings-row-description sandbox-account-facts">
            {state}
            {row.runsForSessionId === null ? (
              ' · for your own terminal'
            ) : row.runsForSessionTitle === null ? null : (
              <>
                {' · for '}
                <SessionLink id={row.runsForSessionId} title={row.runsForSessionTitle} />
              </>
            )}
          </div>
        </div>
        <div className="settings-row-control sandbox-account-side">
          <ShareBar coreHours={coreHours} largest={largest} />
          <span className="sandbox-bill-hours">{coreHoursLine(coreHours)}</span>
          <span className="sandbox-account-stop">
            {live && (
              <Popconfirm
                title="Stop this sandbox?"
                description="It stops adding core-hours. Its disk is kept for 30 days, and it can be woken with everything as it was."
                confirmText="Stop"
                danger
                onConfirm={onStop}
                trigger={<Button size="small">Stop</Button>}
              />
            )}
          </span>
        </div>
      </div>
      {res && (
        <div className="sandbox-meters" aria-label={`Resources for ${billName(row)}`}>
          <div className="sandbox-meter" data-resource="cpu">
            <span className="sandbox-meter-label">CPU</span>
            <span className="sandbox-meter-value">{res.cpu}</span>
          </div>
          <div className="sandbox-meter" data-resource="memory">
            <span className="sandbox-meter-label">Memory</span>
            <span className="sandbox-meter-value">{res.memory}</span>
          </div>
          <div className={`sandbox-meter${res.disk.warn ? ' warn' : ''}`} data-resource="disk">
            <span className="sandbox-meter-label">Disk</span>
            <span className="sandbox-meter-value">{res.disk.detail}</span>
            {res.disk.percent !== null && (
              <span className="sandbox-meter-track" aria-hidden>
                <span className="sandbox-meter-fill" style={{ width: `${res.disk.percent}%` }} />
              </span>
            )}
          </div>
        </div>
      )}
    </div>
  );
}

/** One sandbox under All sandboxes: its state with its reason, its disk and image; History and ⋯ → Delete, with Stop
 *  waiting before it on a queued one. */
function SandboxRow({ row, now, onStopWaiting, onDelete }: { row: AccountSandboxView; now: number; onStopWaiting: () => void; onDelete: () => Promise<unknown> }) {
  const [open, setOpen] = useState(false);
  const [asking, setAsking] = useState(false);
  const moreRef = useRef<HTMLSpanElement>(null);
  const history = useQuery({ queryKey: [QUERY_KEY, 'history', row.id], queryFn: () => sandboxHistory(row.id), enabled: open });
  const { image, digest } = imageLine(row);
  const purpose = purposeLine(row);
  const question = deleteQuestion(row);
  const gone = row.state === 'PURGED';
  const failed = row.state === 'FAILED' ? failureLine(row) : null;
  const queued = row.state === 'QUEUED';
  const said = queued ? [queuedLine(row)] : [gone ? deletedLine(row) : stateLine(row), gone ? null : timeLine(row, now)];
  const facts = failed ? null : [...said, accountDiskLine(row)].filter(Boolean).join(' · ');
  return (
    <div className="settings-row sandbox-account-row sandbox-trouble-row" data-sandbox-state={row.state} data-sandbox-id={row.id}>
      <span className="sandbox-state-mark" data-state={row.state} aria-hidden />
      <div className="settings-row-text">
        <div className="settings-row-title sandbox-account-name">{purpose ?? image}</div>
        <div className="settings-row-description sandbox-account-facts">
          {failed ? <span className="sandbox-account-failure">{failed}</span> : facts}
          {` · ${image}${digest ? ` @${digest}` : ''}`}
        </div>
        {open && (
          <ol className="sandbox-history" aria-label={`History of ${purpose ?? image}`}>
            {history.isError ? (
              <li className="sandbox-history-line">Couldn't load the history. Close and open it to try again.</li>
            ) : !history.data ? (
              <li className="sandbox-history-line">Loading…</li>
            ) : (
              history.data.map((event) => <HistoryLine key={event.id} event={event} />)
            )}
          </ol>
        )}
      </div>
      <div className="settings-row-control sandbox-account-side">
        <Button size="small" variant="text" aria-expanded={open} onClick={() => setOpen((o) => !o)}>
          {open ? 'Hide history' : 'History'}
        </Button>
        <span ref={moreRef}>
          {gone ? (
            <Button size="small" variant="text" icon={<EllipsisOutlined />} aria-hidden tabIndex={-1} style={{ visibility: 'hidden' }} />
          ) : (
            <Menu
              side="bottom"
              align="end"
              trigger={<Button size="small" variant="text" icon={<EllipsisOutlined />} aria-label={`More for ${purpose ?? image}`} />}
              items={[
                ...(queued ? [{ key: 'stop-waiting', label: 'Stop waiting', onSelect: onStopWaiting }] : []),
                { key: 'delete', label: 'Delete…', danger: true, onSelect: () => setAsking(true) },
              ]}
            />
          )}
        </span>
        <Popconfirm anchor={moreRef} open={asking} onOpenChange={setAsking} title={question.title} description={question.description}
          confirmText="Delete" danger side="bottom" align="end" onConfirm={onDelete} />
      </div>
    </div>
  );
}

function HistoryLine({ event }: { event: SandboxEventView }) {
  // A create and a wake name the session that asked; the owner's own terminal has none.
  const by = event.kind === 'CREATED' ? ' by ' : event.kind === 'WOKEN' ? ' for ' : null;
  return (
    <li className="sandbox-history-line" data-history-kind={event.kind}>
      <time className="sandbox-history-at" dateTime={event.at}>
        {historyTime(event.at)}
      </time>
      <span className="sandbox-history-what">
        {historyLine(event)}
        {by && event.sessionId !== null && event.sessionTitle !== null && (
          <>
            {by}
            <SessionLink id={event.sessionId} title={event.sessionTitle} />
          </>
        )}
      </span>
    </li>
  );
}
