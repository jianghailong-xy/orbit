import { STRIPS_KEEP_MS } from '../lib/useStripsHeld';
import { useEffect, useRef, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { ClockCircleOutlined, CloudServerOutlined, LoadingOutlined } from '@ant-design/icons';
import { backgroundRow, type BackgroundRowInput, type SandboxPreviewView, type SandboxView } from '@orbit/shared';
import { ApiError, exposeSandbox, grantPreview, listSandboxes, stopSandbox, unexposeSandbox, wakeSandbox } from '../api';
import { useManagesAccount, useMayWork } from '../lib/accounts';
import { cardAgo } from '../lib/cardAgo';
import { copyText } from '../lib/clipboard';
import { useLocale } from '../lib/locale';
import {
  accountDiskLine,
  ephemeralStopCopy,
  failureReason,
  formatPublicUntil,
  historyTime,
  machineDetail,
  machineLabel,
  orderSandboxes,
  osName,
  purposeLine,
  previewFailureLines,
  previewProgressLine,
  previewShowsTryAgain,
  queuedCountLine,
  sandboxPreviewsNeedFastRefresh,
  SANDBOX_REVEAL_EVENT,
  sandboxComputeLine,
  stateLine,
  timeLine,
} from '../lib/sandboxRows';
import { useToast } from '../lib/toast';
import { FoldedName, useRotation } from './BackgroundShellsTray';
import { SandboxOsIcon } from './SandboxOsIcon';
import { Popconfirm } from './ui/Popconfirm';
import { useNow } from './WatchParts';

const QUERY_KEY = 'sandboxes';
const SETTLED = new Set(['STOPPED', 'CANCELLED', 'FAILED', 'PURGED']);

/**
 * The Sandboxes row of the session panel (docs/sandbox-design.md §9, S11): one row per sandbox that runs for the
 * open session, running first, then stopped, then deleted. Each is headed by its purpose, with its Android profile or its Linux image, its CPU and memory,
 * a Linux one's disk, the time left or the purge date under it, and its state beside it; one made without a purpose is headed by its identity. Stop is on a running one, and asks first; a queued one says
 * "Waiting for room" with its place and since when, and has Stop waiting in Stop's place, the same stop (§16.8). There
 * is no Delete here: Android, Windows and macOS machines are discarded on stop and Linux disks are kept for 30 days. Drawn in the Background processes tray's shell (`.bg-tray`) and rows (`.bg-shell`), and folded
 * by the Background row's shared rule (docs/mocks/background-processes-row v2): one running sandbox is named; several
 * running take turns, newest first; with none running, the one that stopped last is named. While any runs, a spinner sits
 * at the right edge, after "N running" when more than one is listed; with none running there is no mark. A queued one
 * is named with the running ones but counted apart: "1 running · 1 queued", or "1 queued" (§16.8); with only queued ones
 * the mark is the session list's grey Queued clock instead of the spinner, since nothing runs yet. Unlike that row, a settled sandbox stays after the
 * person's next message: the panel keeps every sandbox of the session, deleted ones too. Hidden while the session has
 * none and while the server has sandboxes off (the route is a 404).
 */
export const sessionSandboxesKey = (sessionId: string) => [QUERY_KEY, sessionId] as const;

/** Shared query for the session's sandboxes (deduplicated across the Sandboxes strip and transcript cards). */
export function useSessionSandboxes(sessionId: string, enabled = true) {
  return useQuery({
    queryKey: sessionSandboxesKey(sessionId),
    queryFn: () => listSandboxes(sessionId),
    enabled,
    gcTime: STRIPS_KEEP_MS,
    retry: (count, error) => !(error instanceof ApiError && error.status === 404) && count < 2,
    // A stop or a wake takes seconds, and a preview's app starts after its sandbox: read again soon while either is
    // between states; never re-poll a 404.
    refetchInterval: (q) => {
      if (q.state.error instanceof ApiError && q.state.error.status === 404) return false;
      return sandboxPreviewsNeedFastRefresh(q.state.data) ? 3_000 : 30_000;
    },
  });
}

export function SessionSandboxesStrip({ sessionId }: { sessionId: string }) {
  const { t } = useLocale();
  const [open, setOpen] = useState(false);
  // The sandbox a notice's `Open in Sandboxes ›` asked for: the strip opens on it and marks it for a moment.
  const [revealed, setRevealed] = useState<string | null>(null);
  const listRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const on = (event: Event) => {
      const id = (event as CustomEvent<{ id?: string }>).detail?.id;
      if (!id) return;
      setOpen(true);
      setRevealed(id);
    };
    window.addEventListener(SANDBOX_REVEAL_EVENT, on);
    return () => window.removeEventListener(SANDBOX_REVEAL_EVENT, on);
  }, []);
  useEffect(() => {
    if (!revealed || !open) return;
    const row = [...(listRef.current?.querySelectorAll<HTMLElement>('[data-sandbox-id]') ?? [])]
      .find((el) => el.dataset.sandboxId === revealed);
    row?.scrollIntoView({ block: 'nearest', behavior: 'smooth' });
    const timer = window.setTimeout(() => setRevealed(null), 2000);
    return () => window.clearTimeout(timer);
  }, [revealed, open]);
  const toast = useToast();
  const client = useQueryClient();
  const now = useNow(30_000);
  const query = useSessionSandboxes(sessionId);
  const refresh = () => client.invalidateQueries({ queryKey: [QUERY_KEY] });
  const stop = useMutation({
    mutationFn: (id: string) => stopSandbox(id),
    onSuccess: () => {
      void refresh();
      // A stopped wait leaves the session's list row reading "Sandbox waiting for room" until it is read again: no
      // session event follows a stop.
      void client.invalidateQueries({ queryKey: ['sessions'] });
    },
    onError: (error: Error) => toast.error(error.message),
  });
  // The server narrows the list to this session; an apiserver from before that parameter answers the whole account's.
  const rows = orderSandboxes((query.data ?? []).filter((row) => row.runsForSessionId === sessionId));
  // No cut-off: a settled sandbox stays named until it leaves the list.
  const folded = backgroundRow(rows.map(asBackgroundItem), null, true);
  const rotation = useRotation(folded.hidden ? null : folded.name, open);
  if (folded.hidden) return null;
  const { name } = folded;
  const count =
    queuedCountLine(rows, t) ??
    (folded.countLine &&
      t('settings.sandboxesHomeRunning', { count: String(rows.filter((row) => !SETTLED.has(row.state)).length) }));
  // The rule names a running sandbox whenever one runs; a queued one counts there, but only the others spin.
  const anyRunning = name.mode === 'rotate' || name.item.mark === 'running';
  const onlyQueued = anyRunning && !rows.some((row) => row.state !== 'QUEUED' && !SETTLED.has(row.state));
  const spoken = count ?? (name.mode === 'rotate' ? name.items[0].name : name.item.name);
  return (
    <div className={`bg-tray sandbox-strip${open ? ' bg-open' : ''}`}>
      <div className="bg-tray-row" onClick={() => setOpen((o) => !o)}>
        <CloudServerOutlined className="bg-tray-ico" />
        {open ? (
          <>
            <span className="bg-tray-title">{t('sessions.transcriptSandboxes')}</span>
            {count && <span className="bg-tray-count">{count}</span>}
          </>
        ) : (
          <>
            <span className="bg-tray-title bg-tray-label">{t('sessions.transcriptSandboxes')}</span>
            <FoldedName name={name} rotation={rotation} />
          </>
        )}
        <span className="wt-spacer" />
        {!open && count && <span className="bg-tray-count">{count}</span>}
        {!open && anyRunning && !onlyQueued && <LoadingOutlined spin className="chat-tool-status running" />}
        {!open && onlyQueued && (
          <ClockCircleOutlined className="chat-tool-status queued" style={{ color: 'var(--scrollbar-hover)' }} />
        )}
        <button
          type="button"
          className="wt-expand"
          onClick={(event) => {
            event.stopPropagation();
            setOpen((o) => !o);
          }}
          aria-expanded={open}
          aria-label={open ? t('sessions.transcriptHideSandboxes') : t('sessions.transcriptSandboxesNamed', { summary: spoken })}
        >
          {open ? '▾' : '▸'}
        </button>
      </div>
      {open && (
        <div className="bg-tray-list" ref={listRef}>
          {rows.map((row) => (
            <SandboxRow
              key={row.id}
              row={row}
              revealed={row.id === revealed}
              now={now}
              onStop={() => stop.mutateAsync(row.id)}
            />
          ))}
        </div>
      )}
    </div>
  );
}

/**
 * A sandbox as an item of the Background row's rule: named by its purpose, else its system and its profile or image; running until it settles.
 * No stop time is kept, so a stopped one ends at its purge date (always 30 days after its last stop), a deleted one when
 * it was deleted, and a failed one, which has neither, when it was created.
 */
function asBackgroundItem(row: SandboxView): BackgroundRowInput {
  return {
    shellId: row.id,
    command: machineLabel(row),
    description: purposeLine(row) ?? undefined,
    startedSeq: Date.parse(row.createdAt),
    status: !SETTLED.has(row.state) ? 'running' : row.state === 'FAILED' ? 'failed' : 'killed',
    endedAt: row.purgedAt ?? row.purgeAt ?? row.createdAt,
  };
}

function SandboxRow({
  row,
  revealed,
  now,
  onStop,
}: {
  row: SandboxView;
  revealed?: boolean;
  now: number;
  onStop: () => Promise<unknown>;
}) {
  const { t, resolved } = useLocale();
  const mayWork = useMayWork();
  const purpose = purposeLine(row);
  const os = osName(row, t);
  const detail = machineDetail(row);
  const machine = (
    <>
      {os && <b className="sandbox-os-name">{os}</b>}
      {os && detail && ' · '}
      {detail && <span className="sandbox-image">{detail}</span>}
    </>
  );
  const time = timeLine(row, now, true, t, resolved);
  // A macOS sandbox can fail for what a person has to put right (its Mac is locked): it says so here (docs/mocks/macos-sandbox, Q2).
  const why = row.kind === 'MACOS' && row.state === 'FAILED' ? failureReason(row) : null;
  const facts = [sandboxComputeLine(row, t, resolved), accountDiskLine(row, t), time, why].filter(Boolean).join(' · ');
  const purgedAt = row.state === 'PURGED' ? row.purgedAt : null;
  return (
    <div
      className={`bg-shell sandbox-row sandbox-${row.state.toLowerCase()}${revealed ? ' is-revealed' : ''}`}
      data-sandbox-state={row.state}
      data-sandbox-id={row.id}
    >
      <div className="bg-shell-head">
        <span className="sandbox-row-os">
          <SandboxOsIcon kind={row.kind} />
        </span>
        {purpose ? (
          <span className="bg-shell-cmd sandbox-purpose" title={purpose}>
            {purpose}
          </span>
        ) : (
          <span className="bg-shell-cmd">{machine}</span>
        )}
        <span className="sandbox-state" title={purgedAt ? historyTime(purgedAt, resolved) : undefined}>
          {stateLine(row, t)}{purgedAt && ` ${cardAgo(purgedAt, now, t)}`}
        </span>
        {mayWork && row.state === 'QUEUED' && (
          <button type="button" className="chat-subagent-link chat-job-stop-btn" onClick={() => void onStop().catch(() => undefined)}>
            {t('settings.sandboxesStopWaiting')}
          </button>
        )}
        {mayWork && row.state === 'RUNNING' && !row.sessionEnded && (
          <Popconfirm
            title={t('settings.sandboxesStopTitle')}
            description={ephemeralStopCopy(row, t) ?? t('sessions.transcriptSandboxStopDesc')}
            confirmText={t('settings.sandboxesStop')}
            danger
            onConfirm={onStop}
            trigger={
              <button type="button" className="chat-subagent-link chat-job-stop-btn">
                {t('settings.sandboxesStop')}
              </button>
            }
          />
        )}
      </div>
      {(purpose || facts) && (
        <div className="bg-shell-sub sandbox-facts">
          {purpose && (
            <>
              {machine}
              {facts && ' · '}
            </>
          )}
          {facts}
        </div>
      )}
      {(row.previews?.length ?? 0) > 0 && (
        <div className="sandbox-previews">
          {row.previews!.map((preview) => (
            <SandboxPreviewRow key={preview.id} sandbox={row} preview={preview} />
          ))}
        </div>
      )}
    </div>
  );
}

/**
 * One preview of a sandbox. While the sandbox is stopped it offers Start again, the owner's own wake: no agent turn, and
 * the saved start command, shown here, runs again at the same URL. A revoked preview does not offer it, and one whose
 * session was deliberately ended says how to reopen the session instead, since that session would stop it again.
 * A team's viewer is offered none of what changes it, and Open is its owners' and admins' (apiserver auth/team-role-cases.ts).
 */
function SandboxPreviewRow({ sandbox, preview }: { sandbox: SandboxView; preview: SandboxPreviewView }) {
  const sandboxId = sandbox.id;
  const { t, resolved: locale } = useLocale();
  const mayWork = useMayWork();
  const mayOpen = useManagesAccount();
  const toast = useToast();
  const client = useQueryClient();
  const refresh = () => {
    void client.invalidateQueries({ queryKey: [QUERY_KEY] });
    void client.invalidateQueries({ queryKey: ['share-links'] });
  };
  const openPreview = useMutation({
    mutationFn: () => grantPreview(new URL(preview.url).host),
    onSuccess: ({ authorizationUrl }) => {
      window.open(authorizationUrl, '_blank', 'noopener,noreferrer');
    },
    onError: (error: Error) => toast.error(error.message),
  });
  const toggleVisibility = useMutation({
    mutationFn: (visibility: 'owner' | 'public') => exposeSandbox(sandboxId, { port: preview.port, visibility }),
    onSuccess: (_data, visibility) => {
      refresh();
      toast.success(
        visibility === 'public' ? t('settings.sandboxesPreviewNowPublic') : t('settings.sandboxesPreviewNowPrivate'),
      );
    },
    onError: (error: Error) => toast.error(error.message),
  });
  const removePreview = useMutation({
    mutationFn: () => unexposeSandbox(sandboxId, { port: preview.port }),
    onSuccess: () => {
      refresh();
      toast.success(t('settings.sandboxesPreviewRemoved'));
    },
    onError: (error: Error) => toast.error(error.message),
  });
  const startAgain = useMutation({
    mutationFn: () => wakeSandbox(sandboxId),
    // Read again before the button settles, so it does not offer a second start of a sandbox already on its way.
    onSettled: () => Promise.all([
      client.invalidateQueries({ queryKey: [QUERY_KEY] }),
      client.invalidateQueries({ queryKey: ['sessions'] }),
    ]),
  });
  const tryAgain = useMutation({
    mutationFn: () => exposeSandbox(sandboxId, { port: preview.port }),
    onSettled: () => Promise.all([
      client.invalidateQueries({ queryKey: [QUERY_KEY] }),
      client.invalidateQueries({ queryKey: ['sessions'] }),
      client.invalidateQueries({ queryKey: ['share-links'] }),
    ]),
  });
  // A sandbox that failed before it ever ran kept nothing to start.
  const stopped = preview.state === 'STOPPED' && (sandbox.state === 'STOPPED' || (sandbox.state === 'FAILED' && !!sandbox.runStartedAt));
  const progress = previewProgressLine(sandbox, preview, t);
  const failureLines = previewFailureLines(preview, t);
  const startError = stopped ? startAgain.error?.message ?? (sandbox.state === 'FAILED' ? failureReason(sandbox) : null) : null;
  const tryAgainError = tryAgain.error?.message ?? null;
  const isPublic = preview.visibility === 'public' && preview.publicUntil !== null;
  const chip = isPublic
    ? t('settings.sandboxesPreviewPublicUntil', { time: formatPublicUntil(preview.publicUntil!, locale) })
    : t('settings.sandboxesPreviewOnlyYou');
  const canOpen = preview.state !== 'STOPPED' && preview.state !== 'REVOKED' && preview.state !== 'FAILED';
  return (
    <div className="sandbox-preview-row" data-preview-id={preview.id} data-preview-port={preview.port}>
      <span className="sandbox-preview-port">:{preview.port}</span>
      <span className={`sandbox-preview-chip${isPublic ? ' is-public' : ''}`}>{chip}</span>
      {progress && (
        <span className="sandbox-preview-progress" role="status">
          {sandbox.state === 'QUEUED' ? <ClockCircleOutlined /> : <LoadingOutlined spin />} {progress}
        </span>
      )}
      {failureLines.map((line) => (
        <span key={line} className="sandbox-preview-failure">{line}</span>
      ))}
      <div className="sandbox-preview-actions">
        {mayWork && stopped && !sandbox.sessionEnded && (
          <button type="button" className="chat-subagent-link" disabled={startAgain.isPending} onClick={() => startAgain.mutate()}>
            {startAgain.isPending ? t('settings.sandboxesPreviewStateStarting') : t('settings.sandboxesPreviewStartAgain')}
          </button>
        )}
        {mayWork && previewShowsTryAgain(preview) && (
          <button type="button" className="chat-subagent-link" disabled={tryAgain.isPending} onClick={() => tryAgain.mutate()}>
            {tryAgain.isPending ? t('settings.sandboxesPreviewStateStarting') : t('settings.sandboxesPreviewTryAgain')}
          </button>
        )}
        {mayOpen && (
          <button
            type="button"
            className="chat-subagent-link"
            disabled={!canOpen || openPreview.isPending}
            onClick={() => openPreview.mutate()}
          >
            {t('settings.sandboxesPreviewOpen')}
          </button>
        )}
        <button
          type="button"
          className="chat-subagent-link"
          onClick={() =>
            void copyText(preview.url).then((ok) =>
              ok ? toast.success(t('settings.sandboxesPreviewUrlCopied')) : toast.error(t('settings.sandboxesPreviewCopyUrlFailed')),
            )
          }
        >
          {t('settings.sandboxesPreviewCopyUrl')}
        </button>
        {mayWork && (
          <button
            type="button"
            className="chat-subagent-link"
            disabled={toggleVisibility.isPending || preview.state === 'REVOKED'}
            onClick={() => toggleVisibility.mutate(isPublic ? 'owner' : 'public')}
          >
            {isPublic ? t('settings.sandboxesPreviewMakePrivate') : t('settings.sandboxesPreviewMakePublic')}
          </button>
        )}
        {mayWork && (
          <button
            type="button"
            className="chat-subagent-link chat-job-stop-btn"
            disabled={removePreview.isPending}
            onClick={() => removePreview.mutate()}
          >
            {t('settings.sandboxesPreviewRemove')}
          </button>
        )}
      </div>
      {mayWork && stopped && preview.runnerSleeping && (
        <div className="sandbox-preview-note">{t('settings.sandboxesPreviewRunnerSleeping')}</div>
      )}
      {preview.command && (
        <div className="sandbox-preview-note">
          {t('settings.sandboxesPreviewStartCommand')} <code>{preview.command}</code>
        </div>
      )}
      {mayWork && (sandbox.sessionEnded ? preview.state === 'STOPPED' : stopped && !preview.command) && (
        <div className="sandbox-preview-note">
          {sandbox.sessionEnded ? t('settings.sandboxesPreviewSessionEnded') : t('settings.sandboxesPreviewNoCommand')}
        </div>
      )}
      {startError && (
        <div className="sandbox-preview-note is-error" role="alert">
          {t('settings.sandboxesPreviewStartFailed', { reason: startError })}
        </div>
      )}
      {tryAgainError && (
        <div className="sandbox-preview-note is-error" role="alert">
          {t('settings.sandboxesPreviewTryAgainFailed', { reason: tryAgainError })}
        </div>
      )}
    </div>
  );
}
