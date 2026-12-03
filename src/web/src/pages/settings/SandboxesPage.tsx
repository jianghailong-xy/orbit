import { useRef, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import type { AccountSandboxView, SandboxEventView } from '@orbit/shared';
import { deleteSandbox, listAccountSandboxes, sandboxHistory, sandboxUsage, stopSandbox } from '../../api';
import { AppLink } from '../../components/AppLink';
import { SettingsCard, SettingsHeader, SettingsRow, SettingsSection } from '../../components/settings';
import { Button } from '../../components/ui/Button';
import { Popconfirm } from '../../components/ui/Popconfirm';
import { Switch } from '../../components/ui/Switch';
import { useNow } from '../../components/WatchParts';
import {
  accountDiskLine,
  coreHoursLine,
  deleteQuestion,
  deletedLine,
  historyLine,
  historyTime,
  imageLine,
  monthLabel,
  purposeLine,
  stateLine,
  stoppedByTurningOff,
  timeLine,
  turnOffQuestion,
} from '../../lib/sandboxRows';
import { useToast } from '../../lib/toast';
import { linkId } from '../../lib/watches';
import { usePreferences } from './preferences';
import { PERSONAL_SETTINGS as S } from './settingsIndex';

/** The session panel's Sandboxes row reads under the same first key, so a Stop or Delete on either refreshes both. */
const QUERY_KEY = 'sandboxes';
const SETTLED = new Set(['RUNNING', 'STOPPED', 'FAILED', 'PURGED']);

/** A session by its title, opening it; "Untitled conversation" for one with none. */
function SessionLink({ id, title }: { id: string; title: string }) {
  return <AppLink to={`/sessions/${linkId(id)}`}>{title || 'Untitled conversation'}</AppLink>;
}

/** What a sandbox is called on this page: its purpose, or its image for one made before create asked for a purpose. */
const nameOf = (row: AccountSandboxView): string => purposeLine(row) ?? imageLine(row).image;

/**
 * Settings → Sandboxes (docs/sandbox-design.md §9): the account's own switch, its core-hours by calendar month, and
 * every sandbox it has had, a deleted one included, each with its history. The switch is the preference
 * `sandboxesEnabled`: off stops every running sandbox, which the question before it says, and on wakes nothing.
 */
export function SandboxesSettingsPage() {
  const { prefs, save } = usePreferences();
  const client = useQueryClient();
  const toast = useToast();
  const now = useNow(30_000);
  const switchRef = useRef<HTMLDivElement>(null);
  const [asking, setAsking] = useState(false);
  const enabled = prefs.sandboxesEnabled ?? true;

  const list = useQuery({
    queryKey: [QUERY_KEY, 'account'],
    queryFn: listAccountSandboxes,
    // A stop or a wake takes seconds: read again soon while any sandbox is between states.
    refetchInterval: (q) => (q.state.data?.some((row) => !SETTLED.has(row.state)) ? 3_000 : 30_000),
  });
  const usage = useQuery({ queryKey: [QUERY_KEY, 'usage'], queryFn: sandboxUsage, refetchInterval: 60_000 });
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

  const rows = list.data ?? [];
  const names = new Map(rows.map((row) => [row.id, nameOf(row)]));
  const totals = new Map((usage.data?.sandboxes ?? []).map((row) => [row.sandboxId, row.coreHours]));
  const question = turnOffQuestion(stoppedByTurningOff(rows).length);

  return (
    <div className="settings-page sandboxes-page">
      <SettingsHeader title="Sandboxes" description="Orbit Cloud sandboxes your agents create for checks that need root, another OS or a service." />
      <SettingsCard>
        <SettingsRow
          anchor={S.sandboxesEnabled.anchor}
          title={S.sandboxesEnabled.title}
          description={S.sandboxesEnabled.description}
          control={
            <div ref={switchRef}>
              <Switch
                aria-label={S.sandboxesEnabled.title}
                checked={enabled}
                // Turning it off stops what runs, so it asks first; turning it on wakes nothing and just saves.
                onCheckedChange={(on) => (on ? save.mutate({ sandboxesEnabled: true }) : setAsking(true))}
                loading={save.isPending}
              />
            </div>
          }
        />
      </SettingsCard>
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

      <SettingsSection
        title="Usage"
        description="Core-hours: CPU cores a sandbox asked for, times the hours it ran. A running sandbox counts up to now. Months are calendar months in UTC."
      >
        <SettingsCard>
          {(usage.data?.months ?? []).map((month, index) => (
            <div className="settings-row sandbox-usage-month" key={month.month} data-usage-month={month.month}>
              <div className="settings-row-text">
                <div className="settings-row-title">{index === 0 ? `${monthLabel(month.month)} (this month)` : monthLabel(month.month)}</div>
                {month.sandboxes.map((share) => (
                  <div className="settings-row-description sandbox-usage-share" key={share.sandboxId}>
                    <span className="sandbox-usage-name">{names.get(share.sandboxId) ?? 'A sandbox'}</span>
                    <span>{coreHoursLine(share.coreHours)}</span>
                  </div>
                ))}
              </div>
              <div className="settings-row-control sandbox-usage-total">{coreHoursLine(month.coreHours)}</div>
            </div>
          ))}
        </SettingsCard>
      </SettingsSection>

      <SettingsSection title="All sandboxes" description="Every sandbox this account has had, newest first. A deleted one stays here with its history.">
        <SettingsCard>
          {rows.length === 0 ? (
            <div className="settings-row settings-empty">{list.isFetched ? 'No sandbox yet. An agent creates one when a check needs it.' : 'Loading…'}</div>
          ) : (
            rows.map((row) => (
              <SandboxRow
                key={row.id}
                row={row}
                now={now}
                coreHours={totals.get(row.id) ?? 0}
                onStop={() => stop.mutateAsync(row.id)}
                onDelete={() => remove.mutateAsync(row.id)}
              />
            ))
          )}
        </SettingsCard>
      </SettingsSection>
    </div>
  );
}

function SandboxRow({
  row,
  now,
  coreHours,
  onStop,
  onDelete,
}: {
  row: AccountSandboxView;
  now: number;
  coreHours: number;
  onStop: () => Promise<unknown>;
  onDelete: () => Promise<unknown>;
}) {
  const [open, setOpen] = useState(false);
  const history = useQuery({ queryKey: [QUERY_KEY, 'history', row.id], queryFn: () => sandboxHistory(row.id), enabled: open });
  const { image, digest } = imageLine(row);
  const purpose = purposeLine(row);
  const question = deleteQuestion(row);
  const gone = row.state === 'PURGED';
  const when = deletedLine(row) ?? timeLine(row, now);
  return (
    <div className="settings-row sandbox-account-row" data-sandbox-state={row.state} data-sandbox-id={row.id}>
      <div className="settings-row-text">
        <div className="sandbox-account-head">
          <div className="settings-row-title sandbox-account-name" title={purpose ?? undefined}>
            {purpose ?? image}
          </div>
          <span className="sandbox-account-state">{gone ? 'Deleted' : stateLine(row)}</span>
        </div>
        <div className="settings-row-description sandbox-account-facts">
          <span className="sandbox-account-image">
            {image}
            {digest && ` @${digest}`}
          </span>
          {' · '}
          {accountDiskLine(row)}
          {' · '}
          {coreHoursLine(coreHours)}
          {when && ` · ${when}`}
        </div>
        <div className="settings-row-description sandbox-account-session">
          {row.runsForSessionId === null ? (
            'Runs for your own terminal'
          ) : row.runsForSessionTitle === null ? (
            'Runs for a session that is gone'
          ) : (
            <>
              {'Runs for '}
              <SessionLink id={row.runsForSessionId} title={row.runsForSessionTitle} />
            </>
          )}
        </div>
        <div className="sandbox-account-actions">
          <Button size="small" variant="text" aria-expanded={open} onClick={() => setOpen((o) => !o)}>
            {open ? 'Hide history' : 'History'}
          </Button>
          {row.state === 'RUNNING' && (
            <Popconfirm
              title="Stop this sandbox?"
              description="Its processes end. Its disk is kept for 30 days, and it can be woken with everything as it was."
              confirmText="Stop"
              danger
              onConfirm={onStop}
              trigger={
                <Button size="small" variant="text">
                  Stop
                </Button>
              }
            />
          )}
          {!gone && (
            <Popconfirm
              title={question.title}
              description={question.description}
              confirmText="Delete"
              danger
              onConfirm={onDelete}
              trigger={
                <Button size="small" variant="text" danger>
                  Delete
                </Button>
              }
            />
          )}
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
