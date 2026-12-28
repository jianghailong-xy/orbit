import { createContext, useContext, useEffect, useState } from 'react';
import { CheckCircleFilled, ClockCircleOutlined, CloseCircleFilled } from '@ant-design/icons';
import type { createTranslator, SubagentRunView, SubagentSlotWait } from '@orbit/shared';
import { useLocale } from '../lib/locale';
import { spanWords } from '../lib/timeWords';
import { wikiDuration } from '../lib/wikiRuns';
import { ExportCtx, MD, relTime } from './Transcript';

type TranslateFn = ReturnType<typeof createTranslator>['t'];

/**
 * How a background SubAgent's card ends (docs/mocks/subagent-card-and-end-line, approved 2026-11-20). Like
 * Claude Code's built-in Agent, a SubAgent is one card from start to end: when its run ends, the card's
 * row turns into the end and the line under it into the ending. The turn the control plane opened for
 * the end (`<orbit-subagent-finished>`) draws nothing: the agent still reads that block unchanged, and
 * the card keeps it under `What the agent read`.
 */

export type SubagentEndedRun = SubagentRunView & { status: 'DONE' | 'FAILED' | 'INTERRUPTED' | 'STOPPED' };

/** What a SubAgent's end turn told the agent about one run, joined to its card by run id. */
export interface SubagentWakeSeen {
  /** The `<orbit-subagent-finished>` block, exactly as the agent read it. */
  text: string;
  /** When the agent read it; unset while it was never confirmed delivered. */
  readAt?: string;
}

/** The end turns loaded in this transcript, by run id (built by `Transcript` from its own nodes). */
export const SubagentWakesCtx = createContext<ReadonlyMap<string, SubagentWakeSeen>>(new Map());

/** The end turns still on the queue, by run id: each one's `Don't send`, which takes it off the queue. */
export const SubagentQueuedWakesCtx = createContext<ReadonlyMap<string, () => void>>(new Map());

/** Callback to stop a queued or running SubAgent by its run id (POST /sessions/:id/subagents/:runId/stop). */
export const SubagentStopCtx = createContext<((runId: string) => void) | null>(null);

/** A run whose end the card draws: a background one that has ended. A foreground call is its own end. */
export function subagentEnded(run: SubagentRunView | undefined): SubagentEndedRun | undefined {
  return run && run.background && run.status !== 'RUNNING' ? (run as SubagentEndedRun) : undefined;
}

/**
 * Why a run ended, said to the reader. The control plane's block says it to the agent in one fixed sentence
 * per end (apiserver `ENDED_BECAUSE`), so the card needs nothing but the run's status to say it — even
 * where the block was never loaded, or never sent.
 */
const BECAUSE = {
  INTERRUPTED: 'sessions.subagentBecauseInterrupted',
  FAILED: 'sessions.subagentBecauseFailed',
  STOPPED: 'sessions.subagentBecauseStopped',
} as const satisfies Record<Exclude<SubagentEndedRun['status'], 'DONE'>, string>;

/** How a run ended, as its chip and its mark say it. */
const ENDED = {
  DONE: 'sessions.subagentDone',
  INTERRUPTED: 'sessions.subagentInterrupted',
  FAILED: 'sessions.subagentFailed',
  STOPPED: 'sessions.subagentStopped',
} as const satisfies Record<SubagentEndedRun['status'], string>;

/** Red for a run that did not finish; grey for one somebody stopped, which is no failure. */
const toneOf = (status: SubagentEndedRun['status']): 'ok' | 'failed' | 'stopped' =>
  status === 'DONE' ? 'ok' : status === 'STOPPED' ? 'stopped' : 'failed';

const basename = (path: string): string => path.slice(path.lastIndexOf('/') + 1) || path;

/** The row's end: ✓ alone for DONE; the mark and a word chip for every other end. */
export function SubagentEndStatus({ status }: { status: SubagentEndedRun['status'] }) {
  const { t } = useLocale();
  const tone = toneOf(status);
  const word = t(ENDED[status]);
  if (tone === 'ok') return <CheckCircleFilled className="chat-tool-status ok" aria-label={word} />;
  return (
    <>
      <span className={`chat-subagent-end-chip is-${tone}`}>{word}</span>
      {tone === 'stopped' ? (
        <span className="chat-tool-status stopped" role="img" aria-label={word} />
      ) : (
        <CloseCircleFilled className="chat-tool-status err" aria-label={word} />
      )}
    </>
  );
}

/** `9 files left uncommitted Show files model-routing.ts · task-route-decision.ts · +7` */
function FilesLine({ files, onShow }: { files: string[]; onShow: () => void }) {
  const { t } = useLocale();
  if (files.length === 0) return null;
  const first = files.slice(0, 2).map(basename);
  return (
    <div className="chat-subagent-ending-files">
      {t('sessions.subagentFilesLeft', { count: files.length })}{' '}
      <button
        type="button"
        className="chat-subagent-link"
        onClick={(event) => {
          event.stopPropagation();
          onShow();
        }}
      >
        {t('sessions.subagentShowFiles')}
      </button>
      <span className="chat-subagent-ending-names">
        {[...first, ...(files.length > first.length ? [`+${files.length - first.length}`] : [])].join(' · ')}
      </span>
    </div>
  );
}

/**
 * The folded card's ending, where the live line was while it ran: two lines of what a run that finished
 * handed back, or why one did not, once, and the files it left.
 */
export function SubagentFoldedEnd({ run, onShowFiles }: { run: SubagentEndedRun; onShowFiles: () => void }) {
  const { t } = useLocale();
  const tone = toneOf(run.status);
  if (tone === 'ok') {
    if (!run.resultSummary) return null;
    return (
      <div className="chat-subagent-ending is-ok">
        <div className="chat-subagent-ending-md">
          <MD>{run.resultSummary}</MD>
        </div>
      </div>
    );
  }
  return (
    <div className={`chat-subagent-ending is-${tone}`}>
      <div className="chat-subagent-ending-reason">{t(BECAUSE[run.status as keyof typeof BECAUSE])}</div>
      <FilesLine files={run.changedFiles} onShow={onShowFiles} />
    </div>
  );
}

/** The row's status while waiting in a runner's FIFO slot queue: calm grey `queued` chip + clock glyph. */
export function SubagentQueuedStatus() {
  const { t } = useLocale();
  return (
    <>
      <span className="chat-subagent-end-chip is-queued">{t('sessions.subagentQueued')}</span>
      <ClockCircleOutlined className="chat-tool-status queued" aria-label={t('sessions.subagentQueued')} />
    </>
  );
}

/** `Waiting for a free slot on orbit-ws05`. */
function waitingForSlot(wait: SubagentSlotWait, t: TranslateFn): string {
  const runner = wait.runnerName?.trim();
  return runner ? t('sessions.subagentWaitingForSlotOn', { runner }) : t('sessions.subagentWaitingForSlot');
}

/** The folded wait, in full: `Waiting for a free slot on orbit-ws05 (2/2) · #1 in queue`. */
function queuedLine(wait: SubagentSlotWait, t: TranslateFn): string {
  const slots = wait.limit > 0 ? ` (${wait.active}/${wait.limit})` : '';
  const position = wait.position != null ? ` · ${t('sessions.subagentQueuePosition', { position: String(wait.position) })}` : '';
  return `${waitingForSlot(wait, t)}${slots}${position}`;
}

/** The opened wait's sentence: how the slots are taken, its place, and what happens next. */
function queuedDetail(wait: SubagentSlotWait, t: TranslateFn): string {
  const taken =
    wait.limit > 0
      ? t('sessions.subagentSlotsInUse', { active: String(wait.active), limit: String(wait.limit) })
      : t('sessions.subagentAllSlotsInUse');
  const position = wait.position != null ? ` · ${t('sessions.subagentFifoPosition', { position: String(wait.position) })}` : '';
  return t('sessions.subagentStartsWhenFree', { slots: `${taken}${position}` });
}

/** `waiting 24s`, counting from when the run entered the queue. */
function waited(since: string, now: number, t: TranslateFn): string {
  const at = Date.parse(since);
  const secs = Number.isFinite(at) ? Math.max(0, (now - at) / 1000) : 0;
  return t('sessions.subagentWaited', { duration: spanWords(wikiDuration(secs), t) });
}

/** Folded single-line slot-wait notice with live wait timer. */
export function SubagentQueuedLine({ slotWait }: { slotWait: SubagentSlotWait }) {
  const { t } = useLocale();
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const id = window.setInterval(() => setNow(Date.now()), 1000);
    return () => window.clearInterval(id);
  }, []);
  return (
    <div className="chat-subagent-slot-wait">
      <span className="chat-subagent-slot-wait-text">{queuedLine(slotWait, t)}</span>
      <span className="chat-subagent-slot-wait-age">{waited(slotWait.since, now, t)}</span>
    </div>
  );
}

/** Opened detail block for a queued SubAgent, with live wait info and a Stop button. */
export function SubagentQueuedDetail({ slotWait, runId }: { slotWait: SubagentSlotWait; runId: string | null }) {
  const { t } = useLocale();
  const onStop = useContext(SubagentStopCtx);
  const [stopping, setStopping] = useState(false);
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const id = window.setInterval(() => setNow(Date.now()), 1000);
    return () => window.clearInterval(id);
  }, []);
  return (
    <div className="chat-subagent-slot-detail">
      <div className="chat-subagent-slot-detail-head">
        <span>{waitingForSlot(slotWait, t)}</span>
        {onStop && runId && (
          <button
            type="button"
            className="chat-subagent-stop-btn"
            disabled={stopping}
            onClick={(event) => {
              event.stopPropagation();
              setStopping(true);
              onStop(runId);
            }}
          >
            {stopping ? t('sessions.subagentStopping') : t('sessions.transcriptStop')}
          </button>
        )}
      </div>
      <div className="chat-subagent-slot-detail-body">
        {queuedDetail(slotWait, t)} · {waited(slotWait.since, now, t)}
      </div>
    </div>
  );
}

/** While the end turn waits on the queue: the agent has not read it yet, and it can still be kept back. */
export function SubagentWakeQueued({ onDontSend }: { onDontSend: () => void }) {
  const { t } = useLocale();
  return (
    <div className="chat-subagent-queued">
      {t('sessions.subagentWaitingToRead')}{' '}
      <button
        type="button"
        className="chat-subagent-link"
        onClick={(event) => {
          event.stopPropagation();
          onDontSend();
        }}
      >
        {t('sessions.subagentDontSend')}
      </button>
    </div>
  );
}

/** How many of the files an opened end lists before the reader asks for the rest. */
const FILES_SHOWN = 3;

/**
 * The opened card's foot: how it ended and when, every file it left, what the agent read, and the run.
 */
export function SubagentEndBlock({
  run,
  runId,
  wake,
}: {
  run: SubagentEndedRun;
  runId: string | null;
  wake: SubagentWakeSeen | undefined;
}) {
  const { t } = useLocale();
  const exporting = useContext(ExportCtx) !== null;
  const [allFiles, setAllFiles] = useState(false);
  const tone = toneOf(run.status);
  const head = tone === 'ok' ? null : endHead(run, t);
  const files = run.changedFiles;
  const shown = allFiles || exporting ? files : files.slice(0, FILES_SHOWN);
  const readAt = wake?.readAt ? clock(wake.readAt) : null;
  return (
    <div className={`chat-subagent-end is-${tone}`}>
      {head && <div className="chat-subagent-end-head">{head}</div>}
      {files.length > 0 && (
        <>
          <div className="chat-subagent-end-files-head">{t('sessions.subagentFilesLeftInTree', { count: files.length })}</div>
          <ul className="chat-subagent-end-files">
            {shown.map((file) => (
              <li key={file}>{file}</li>
            ))}
            {shown.length < files.length && (
              <li>
                <button type="button" className="chat-subagent-link" onClick={() => setAllFiles(true)}>
                  {t('sessions.subagentMoreFiles', { count: String(files.length - shown.length) })}
                </button>
              </li>
            )}
          </ul>
        </>
      )}
      {wake && (
        <details className="chat-subagent-end-raw">
          <summary>{t('sessions.transcriptWhatAgentRead')}</summary>
          <pre>{wake.text}</pre>
        </details>
      )}
      {runId && (
        <div className="chat-subagent-end-run">
          {t('sessions.subagentRun', { id: runId })}
          {readAt && ` · ${t('sessions.subagentReadAt', { time: readAt })}`}
        </div>
      )}
    </div>
  );
}

/** `Failed 2m ago: it did not finish its work.`, without the time where nothing says when it ended. */
function endHead(run: SubagentEndedRun, t: TranslateFn): string {
  const when = run.endedAt ? relTime(run.endedAt, t) : '';
  if (run.status === 'STOPPED') return when ? t('sessions.subagentStoppedWhen', { when }) : t(BECAUSE.STOPPED);
  const reason = lowerFirst(t(BECAUSE[run.status as keyof typeof BECAUSE]));
  if (run.status === 'FAILED') return when ? t('sessions.subagentFailedWhen', { when, reason }) : t('sessions.subagentFailedHead', { reason });
  return when ? t('sessions.subagentInterruptedWhen', { when, reason }) : t('sessions.subagentInterruptedHead', { reason });
}

const lowerFirst = (text: string): string => text.charAt(0).toLowerCase() + text.slice(1);

const clock = (iso: string): string =>
  new Date(iso).toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit', hour12: false });
