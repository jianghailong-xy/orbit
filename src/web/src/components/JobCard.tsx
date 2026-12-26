import { createContext, useContext, useEffect, useRef, useState, type ReactNode } from 'react';
import {
  CheckCircleFilled,
  CloseCircleFilled,
  ConsoleSqlOutlined,
  DownOutlined,
  LoadingOutlined,
  MinusCircleOutlined,
  RightOutlined,
} from '@ant-design/icons';
import type { BackgroundJobTailResponse, BgShell, createTranslator } from '@orbit/shared';
import { ApiError, getBackgroundJobTail, stopBackgroundJob } from '../api';
import { stripAnsi } from '../lib/ansi';
import {
  elapsedText,
  jobOutput,
  jobState,
  killedByLine,
  lastLines,
  type JobPhase,
  type JobWakeSeen,
} from '../lib/bgJobCard';
import { clock, emptyOutput, endedFoot, liveFoot, outputLines, reportedNote, type TailFailure } from '../lib/jobOutput';
import { useLocale } from '../lib/locale';
import { spanWords } from '../lib/timeWords';
import { PHONE_QUERY, useMediaQuery } from '../lib/useMediaQuery';
import { formatSpan } from '../lib/watches';
import { JobOutput, JobOutputFoot } from './JobOutput';
import { SubagentWakeQueued } from './SubagentCardEnd';
import { ExportCtx, Pre } from './ToolBlocks';
import { Popconfirm } from './ui/Popconfirm';
import { Tooltip } from './ui/Tooltip';

type TranslateFn = ReturnType<typeof createTranslator>['t'];

/**
 * A `bg_run` job as one card from start to end (the owner's job-card board, choices A1 B1 C1 D1 E1 F1, rulings
 * R1-R4 of 2026-11-21). It stands where the call was: the terminal icon, the job's description, its kind and
 * how long it has run; folded, a spinner and the newest output line while it runs, then how it ended and its
 * last lines. Opened: the command, where it ran, the last 40 lines and every time it woke the agent. The turns
 * those wakes opened draw nothing (Transcript): the card says it.
 */

/** Where the card can ask about its job: the session it runs in. Absent on a share link and an export. */
export interface BgJobHost {
  sessionId: string;
  /** GET /sessions/:id/background: the complete list, which alone says whether a job can be stopped. */
  serverShells: readonly BgShell[];
  /** Where the session runs: its workspace, named on an opened card's metadata line. */
  where?: string | null;
}
export const BgJobHostCtx = createContext<BgJobHost | null>(null);

/** The session's bg_run jobs as the Background list holds them, by job id (built by `Transcript`). */
export const JobShellsCtx = createContext<ReadonlyMap<string, BgShell>>(new Map());

/** The wake turns loaded in this transcript, by job id, oldest first (built by `Transcript`). */
export const JobWakesCtx = createContext<ReadonlyMap<string, JobWakeSeen[]>>(new Map());

/** The wake turns still on the queue, by job id: each one's `Don't send`, which takes it off the queue. */
export const JobQueuedWakesCtx = createContext<ReadonlyMap<string, () => void>>(new Map());

/** The pace the tail route documents (sessions.controller `backgroundJobTail`). */
export const TAIL_PACE_MS = 5_000;
export const TAIL_RETRY_MS = 30_000;
/** How many of the output's lines an opened card shows before the reader asks for the rest. */
const OPEN_LINES = 40;

/** Whether `ref` is on screen, kept current. Without an IntersectionObserver it counts as on screen. */
function useOnScreen(ref: React.RefObject<HTMLElement | null>): boolean {
  const [onScreen, setOnScreen] = useState(() => typeof IntersectionObserver === 'undefined');
  useEffect(() => {
    const el = ref.current;
    if (!el || typeof IntersectionObserver === 'undefined') return undefined;
    const io = new IntersectionObserver((entries) => {
      for (const entry of entries) setOnScreen(entry.isIntersecting);
    });
    io.observe(el);
    return () => io.disconnect();
  }, [ref]);
  return onScreen;
}

function useDocumentHidden(): boolean {
  const [hidden, setHidden] = useState(() => typeof document !== 'undefined' && document.hidden);
  useEffect(() => {
    const onChange = () => setHidden(document.hidden);
    document.addEventListener('visibilitychange', onChange);
    return () => document.removeEventListener('visibilitychange', onChange);
  }, []);
  return hidden;
}

/** What reading a job's output has come to. */
export interface JobTail {
  tail: BackgroundJobTailResponse | null;
  /** Why the latest read failed; null once one succeeds. `tail` keeps the lines read before it. */
  failure: TailFailure | null;
  /** The first answer is still to come. */
  reading: boolean;
  /** How long the output has not grown, as far as these reads saw. */
  quietMs: number;
}

function tailFailure(err: unknown): TailFailure {
  if (!(err instanceof ApiError)) return 'error';
  if (err.status === 404) return 'gone';
  if (err.status === 409) return 'old';
  return err.code === 'RUNNER_OFFLINE' || err.code === 'RUNNER_DID_NOT_ANSWER' ? 'offline' : 'error';
}

/**
 * The job's newest lines, read while its card is on screen and the job runs (R2), at the route's pace: at once,
 * then 5 s after each answer, one request at a time; 30 s after a 503/504; never again after a 404/409 (a runner
 * too old to read it, or output that is gone). Once the job ends it is read once more, for its final lines.
 * `running` may stay true for a job that has ended, to read its output once: an answer that says so stops it.
 */
export function useJobTail(
  sessionId: string | null,
  jobId: string | null,
  running: boolean,
  ref: React.RefObject<HTMLElement | null>,
): JobTail {
  const onScreen = useOnScreen(ref);
  const hidden = useDocumentHidden();
  const [tail, setTail] = useState<BackgroundJobTailResponse | null>(null);
  const [failure, setFailure] = useState<TailFailure | null>(null);
  const [quietMs, setQuietMs] = useState(0);
  const grew = useRef({ bytes: -1, at: 0 });
  const gone = failure === 'gone' || failure === 'old';
  const polled = useRef(false);
  const lastStatus = useRef<string | null>(null);
  const active = !!sessionId && !!jobId && running && onScreen && !hidden && !gone;
  useEffect(() => {
    if (!active || !sessionId || !jobId) return undefined;
    let cancelled = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const read = async () => {
      let wait = TAIL_PACE_MS;
      try {
        const answer = await getBackgroundJobTail(sessionId, jobId);
        if (cancelled) return;
        polled.current = true;
        lastStatus.current = answer.status;
        if (answer.outputBytes !== grew.current.bytes) grew.current = { bytes: answer.outputBytes, at: Date.now() };
        setQuietMs(Date.now() - grew.current.at);
        setFailure(null);
        setTail(answer);
        if (answer.status !== 'running') return;
      } catch (err) {
        if (cancelled) return;
        const why = tailFailure(err);
        setFailure(why);
        if (why === 'gone' || why === 'old') return;
        wait = TAIL_RETRY_MS;
      }
      timer = setTimeout(() => void read(), wait);
    };
    void read();
    return () => {
      cancelled = true;
      clearTimeout(timer);
    };
  }, [active, sessionId, jobId]);
  // The job's end arrived from elsewhere (its report, its wake): one more read for the lines it ended on.
  const wasRunning = useRef(running);
  useEffect(() => {
    const ended = wasRunning.current && !running;
    wasRunning.current = running;
    if (!ended || !polled.current || gone || !sessionId || !jobId || lastStatus.current !== 'running') return;
    lastStatus.current = null;
    getBackgroundJobTail(sessionId, jobId).then(setTail, () => undefined);
  }, [running, gone, sessionId, jobId]);
  return { tail, failure, reading: !!sessionId && !!jobId && running && !tail && !failure, quietMs };
}

/** Now, every second while `ticking`. */
function useNow(ticking: boolean): number {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    if (!ticking) return undefined;
    const timer = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(timer);
  }, [ticking]);
  return now;
}

const ms = (iso: string | null | undefined): number | null => {
  const t = iso ? new Date(iso).getTime() : NaN;
  return Number.isFinite(t) ? t : null;
};

/** The row's mark: a spinner while it runs, then how it ended. */
function JobMark({ phase }: { phase: JobPhase }) {
  const { t } = useLocale();
  if (phase === 'running') return <LoadingOutlined className="chat-tool-status running" spin aria-label={t('sessions.projectStateRunning')} />;
  if (phase === 'done') return <CheckCircleFilled className="chat-tool-status ok" aria-label={t('sessions.subagentDone')} />;
  if (phase === 'failed') return <CloseCircleFilled className="chat-tool-status err" aria-label={t('sessions.subagentFailed')} />;
  if (phase === 'killed') return <span className="chat-tool-status stopped" role="img" aria-label={t('sessions.transcriptJobKilled')} />;
  return <MinusCircleOutlined className="chat-tool-status pending" />;
}

/** The Stop control, behind the app's confirm (R3). */
function StopJob({ onStop, className }: { onStop: () => Promise<unknown>; className: string }) {
  const { t } = useLocale();
  return (
    <span className={className} onClick={(event) => event.stopPropagation()}>
      <Popconfirm
        title={t('sessions.transcriptJobStopTitle')}
        confirmText={t('sessions.transcriptStop')}
        danger
        onConfirm={onStop}
        trigger={
          <button type="button" className="chat-subagent-link chat-job-stop-btn">
            {t('sessions.transcriptStop')}
          </button>
        }
      />
    </span>
  );
}

/** `quiet 8m`: how long a running job has said nothing. */
const quietFor = (quietMs: number, t: TranslateFn): string =>
  t('sessions.transcriptJobQuiet', { span: spanWords(formatSpan(quietMs), t) });

/** One time the job woke its agent: when, what it said, when the agent read it, and what it read. */
function WakeRow({ wake }: { wake: JobWakeSeen }) {
  const { t } = useLocale();
  const { job } = wake;
  const what = job.stall
    ? quietFor(job.stall.quietForMs ?? 0, t)
    : !job.ended
      ? t('sessions.transcriptJobNewOutput')
      : job.status === 'killed'
        ? t('sessions.transcriptJobKilled')
        : job.exitCode !== null
          ? t('sessions.transcriptJobExit', { code: String(job.exitCode) })
          : job.status;
  const parts = [wake.ts ? clock(wake.ts) : null, what, wake.readAt ? t('sessions.subagentReadAt', { time: clock(wake.readAt) }) : null];
  return (
    <li className="chat-job-wake">
      <div>{parts.filter(Boolean).join(' · ')}</div>
      <details className="chat-subagent-end-raw">
        <summary>{t('sessions.transcriptWhatAgentRead')}</summary>
        <pre>{wake.text}</pre>
      </details>
    </li>
  );
}

export function JobCard({
  seq,
  input,
  jobId,
  startedAt,
  live,
}: {
  seq: number;
  /** The bg_run call's own input: what to run, what it is called, and what kind of process it is. */
  input: { command?: unknown; description?: unknown; kind?: unknown } | undefined;
  /** The job the call started, once its receipt names it. */
  jobId: string | null;
  startedAt: string | null;
  live?: boolean;
}) {
  const { t } = useLocale();
  const exp = useContext(ExportCtx);
  const host = useContext(BgJobHostCtx);
  const shell = useContext(JobShellsCtx).get(jobId ?? '');
  const wakes = useContext(JobWakesCtx).get(jobId ?? '') ?? NO_WAKES;
  const dontSend = useContext(JobQueuedWakesCtx).get(jobId ?? '');
  const phone = useMediaQuery(PHONE_QUERY);
  const ref = useRef<HTMLDivElement>(null);
  const [manualOpen, setManualOpen] = useState<boolean | null>(null);
  const [allLines, setAllLines] = useState(false);
  const open = manualOpen ?? !!exp;

  const command = typeof input?.command === 'string' ? input.command : '';
  const description = typeof input?.description === 'string' ? input.description.trim() : '';
  const kind = typeof input?.kind === 'string' && input.kind ? input.kind : 'job';
  const title = description || command;

  // A first guess without the tail read, so the read itself knows whether the job runs.
  const known = jobState({ shell, wakes, live: !!live });
  // An ended job is asked for its lines only when opened with none known: its end's wake carries them otherwise.
  const wanted = known.phase === 'running' || (open && !exp && jobOutput({ phase: known.phase, shell, wakes }).trim() === '');
  const { tail, failure, reading, quietMs } = useJobTail(host?.sessionId ?? null, jobId, wanted, ref);
  const state = tail ? jobState({ shell, wakes, tail, live: !!live }) : known;
  const { phase } = state;
  const running = phase === 'running';
  const output = stripAnsi(jobOutput({ phase, shell, wakes, tail }));

  const now = useNow(running);
  const start = ms(startedAt) ?? ms(shell?.startedTs);
  const end = running ? now : ms(state.endedAt);
  const elapsed = start !== null && end !== null ? spanWords(elapsedText(end - start), t) : null;

  const stoppable = running && !!host && !!shell?.stoppable && !!jobId;
  const stop = () => stopBackgroundJob(host!.sessionId, jobId!);
  const killedBy = phase === 'killed' ? killedByLine(state.reason, t) : null;
  const ended = phase === 'done' || phase === 'failed' || phase === 'killed';

  // Folded: the newest line while it runs; the last two once it ended.
  const folded = lastLines(output, running ? 1 : 2);
  const lines = outputLines(output);
  const shown = allLines || exp ? lines : lines.slice(-OPEN_LINES);
  const fromRunner = !!tail && output === tail.lines.join('\n');
  // `lines` is the answer's without its trailing blank ones, so its counts stand at the same places.
  const counts = fromRunner ? tail.lineCounts?.slice(lines.length - shown.length, lines.length) : undefined;
  const foot = running
    ? host && liveFoot({ read: tail?.readAt ?? null, failure, quietMs, where: host.where }, t)
    : { text: endedFoot({ phase, reason: state.reason, exitCode: state.exitCode, startedAt: start, endedAt: end }, t), warn: false };

  const kindChip = <span className="chat-tool-tag chat-job-kind">{kind}</span>;
  const elapsedChip = elapsed && <span className="chat-tool-meta chat-job-elapsed">{elapsed}</span>;
  const quietChip = running && state.quietMs !== null && (
    <span className="chat-subagent-end-chip chat-job-chip is-quiet">{quietFor(state.quietMs, t)}</span>
  );
  const endChip =
    phase === 'failed' && state.exitCode !== null ? (
      <span className="chat-subagent-end-chip is-failed">{t('sessions.transcriptJobExit', { code: String(state.exitCode) })}</span>
    ) : phase === 'killed' ? (
      <span className="chat-subagent-end-chip is-stopped">{t('sessions.transcriptJobKilled')}</span>
    ) : null;
  const showFull = (
    <button type="button" className="chat-subagent-link" onClick={(event) => { event.stopPropagation(); setManualOpen(true); }}>
      {t('sessions.transcriptJobShowFull')}
    </button>
  );
  const toggle = () => setManualOpen((prev) => !(prev ?? !!exp));

  let foldedBody: ReactNode = null;
  if (running && folded.length > 0) {
    foldedBody = <div className="chat-tool-live chat-job-line">{folded[0]}</div>;
  } else if (phase === 'killed') {
    foldedBody = killedBy && <div className="chat-job-ending is-stopped">{killedBy}</div>;
  } else if (ended && folded.length > 0) {
    foldedBody = (
      <div className={`chat-job-ending is-${phase}`}>
        <pre className="chat-job-tail">{folded.join('\n')}</pre>
        {showFull}
      </div>
    );
  }

  return (
    <div
      ref={ref}
      data-seq={seq}
      // Where the Background list finds the card a job row scrolls to (BackgroundShellsTray).
      data-bg-job={jobId ?? undefined}
      className={`chat-tool-card chat-tone-exec chat-job-card is-${phase}${open ? ' is-open' : ''}`}
    >
      <div className="chat-tool-row" onClick={toggle}>
        <span className="chat-tool-caret">{open ? <DownOutlined /> : <RightOutlined />}</span>
        <span className="chat-tool-icon">
          <ConsoleSqlOutlined />
        </span>
        <Tooltip content={title} truncatedOnly>
          <span className="chat-tool-summary chat-job-title">
            {title}
          </span>
        </Tooltip>
        {!phone && kindChip}
        {!phone && elapsedChip}
        {quietChip}
        {endChip}
        {stoppable && !open && <StopJob onStop={stop} className="chat-job-stop is-hover" />}
        <JobMark phase={phase} />
      </div>
      {phone && (
        <div className="chat-job-sub">
          {kindChip}
          {elapsedChip}
        </div>
      )}
      {!open && foldedBody}
      {open && (
        <div className="chat-tool-detail">
          <div className="chat-tool-body chat-job-detail">
          {command && <Pre text={command} prompt />}
          <div className="chat-job-meta">
            {[
              jobId,
              kind,
              start !== null ? t('sessions.transcriptJobStarted', { time: clock(start) }) : null,
              host?.where ? t('sessions.transcriptOnPlace', { place: host.where }) : null,
            ]
              .filter(Boolean)
              .join(' · ')}
          </div>
          {killedBy && <div className="chat-job-ending is-stopped">{killedBy}</div>}
          {(shown.length > 0 || !!host) && (
            <div className="chat-job-output">
              <JobOutput
                lines={shown}
                counts={counts}
                empty={emptyOutput({ reading, failure, where: host?.where, running }, t)}
                note={fromRunner ? null : reportedNote(failure, host?.where, t)}
                earlier={fromRunner && tail.truncated}
                tall
              />
              {shown.length < lines.length && (
                <button type="button" className="chat-subagent-link" onClick={() => setAllLines(true)}>
                  {t('sessions.transcriptJobShowAll', { count: String(lines.length) })}
                </button>
              )}
            </div>
          )}
          <JobOutputFoot text={foot?.text} warn={foot?.warn}>
            {stoppable && <StopJob onStop={stop} className="chat-job-stop" />}
          </JobOutputFoot>
          {wakes.length > 0 && (
            <div className="chat-subagent-end chat-job-wakes">
              <div className="chat-subagent-end-head">
                {t('sessions.transcriptJobWoke', { count: wakes.length })}
              </div>
              <ul className="chat-job-wake-list">
                {wakes.map((wake, i) => (
                  <WakeRow key={`${wake.ts ?? ''}:${i}`} wake={wake} />
                ))}
              </ul>
            </div>
          )}
          </div>
        </div>
      )}
      {/* Its wake still on the queue: the agent has not read it, and the reader can keep it back (E1). */}
      {dontSend && <SubagentWakeQueued onDontSend={dontSend} />}
    </div>
  );
}

const NO_WAKES: JobWakeSeen[] = [];
