import { useEffect, useMemo, useRef, useState, type CSSProperties } from 'react';
import {
  CheckCircleFilled,
  CloseCircleFilled,
  ConsoleSqlOutlined,
  DownOutlined,
  LoadingOutlined,
  MinusCircleOutlined,
  RightOutlined,
  StopOutlined,
} from '@ant-design/icons';
import type { RunEvent } from './Transcript';
import { Pre } from './Transcript';
import type { BgShell, BgShellStatus } from '../lib/backgroundShells';
import { deriveBackgroundShells, mergeBackgroundShells } from '../lib/backgroundShells';
import {
  type createTranslator,
  backgroundRow,
  backgroundRowClearedAt,
  progressTrayLine,
  type BackgroundRowCountPart,
  type BackgroundRowItem,
  type BackgroundRowName,
  type TaskProgress,
} from '@orbit/shared';
import { useLocale } from '../lib/locale';
import { splitRecordedNote } from '../lib/deliveredMessage';
import { parseWatchWake } from '../lib/watches';
import { parseSessionMessage } from '../lib/sessionMessage';
import { EMPTY_LIVE_TASK_PROGRESS, type LiveTaskProgress } from '../lib/liveTaskProgress';
import { killedByLine, jobState } from '../lib/bgJobCard';
import { clock, emptyOutput, endedFoot, liveFoot, outputLines, reportedNote } from '../lib/jobOutput';
import { stripAnsi } from '../lib/ansi';
import { useJobTail } from './JobCard';
import { JobOutput, JobOutputFoot } from './JobOutput';
import { TaskProgressBlock } from './TaskProgressBlock';
import { stopBackgroundJob } from '../api';
import { Popconfirm } from './ui/Popconfirm';
import { Tooltip } from './ui/Tooltip';

type TranslateFn = ReturnType<typeof createTranslator>['t'];

/** The Job card a bg_run job's row scrolls to (JobCard marks it), where it is on the page. */
const jobCardOf = (jobId: string): HTMLElement | null =>
  typeof document === 'undefined'
    ? null
    : (Array.from(document.querySelectorAll<HTMLElement>('[data-bg-job]')).find((card) => card.dataset.bgJob === jobId) ?? null);

/**
 * "Background processes" tray, shown above the composer like the worktree status bar. It
 * surfaces the shell processes the workspace launched with Bash(run_in_background) — which are
 * otherwise invisible (the session looks idle while a build runs in the background).
 *
 * Derived from the session's event stream (see deriveBackgroundShells): the launch + the
 * workspace's Read polls, plus the runner's live output tail (background_output) and the reliable
 * completion signal (background_task, from Claude's <task-notification>) that drives the
 * terminal icon. Nothing toasts when a process ends: the row's icon, on this same screen, already
 * says how it ended, and neither a finish nor a failure needs the reader to act.
 *
 * `serverShells` is the apiserver's authoritative, complete list (GET /sessions/:id/background,
 * derived over ALL persisted events). The loaded event window only holds the most recent launches
 * — so on its own the tray under-counts a long session — while the server list may lag the very
 * latest live output. We merge: the complete set from the server, the freshest tail from the window.
 */
export function BackgroundShellsTray({
  sessionId,
  events,
  live,
  serverShells,
  liveProgress = EMPTY_LIVE_TASK_PROGRESS,
  where,
}: {
  /** The session the list is of: what a job row's Stop asks to stop it in. */
  sessionId?: string;
  events: RunEvent[];
  live?: boolean;
  serverShells?: BgShell[];
  /** The live progress frames of the background agents and workflows, by launching call. */
  liveProgress?: LiveTaskProgress;
  /** Where the session runs: its workspace, named where a job's output is read from. */
  where?: string | null;
}) {
  const { t } = useLocale();
  const shells = useMemo(
    () =>
      mergeBackgroundShells(serverShells ?? [], deriveBackgroundShells(events, { sessionLive: !!live })),
    [events, live, serverShells],
  );
  // The folded row is the shared rule's (src/shared backgroundRow.ts, background-row.fixture.json):
  // what is running on a live session, plus what ended after the later of the person's last message
  // and the start of the agent's latest turn (a wake's turn included).
  const since = useMemo(
    () => backgroundRowClearedAt(lastUserMessageAt(events), lastAgentTurnStartedAt(events)),
    [events],
  );
  const row = useMemo(() => backgroundRow(shells, since, !!live, t), [shells, since, live, t]);
  const [open, setOpen] = useState(false);
  const [expandedId, setExpandedId] = useState<string | null>(null);
  // Held here rather than in the folded name, so opening the list pauses the names, not resets them.
  const rotation = useRotation(row.hidden ? null : row.name, open);

  if (row.hidden) return null;
  const toggle = () => setOpen((o) => !o);
  const spoken = row.countParts.length > 0
    ? countLine(row.countParts, t)
    : row.name.mode === 'rotate' ? row.name.items[0].name : row.name.item.name;

  return (
    <div className={`bg-tray${open ? ' bg-open' : ''}`}>
      <div className="bg-tray-row" onClick={toggle}>
        <ConsoleSqlOutlined className="bg-tray-ico" />
        {open ? (
          // Opened, the head keeps the full name and the count; the names stop rotating.
          <>
            <span className="bg-tray-title">{t('sessions.transcriptBackgroundTitle')}</span>
            {row.countParts.length > 0 && <CountLine parts={row.countParts} />}
          </>
        ) : (
          <>
            <span className="bg-tray-title bg-tray-label">{t('sessions.transcriptToolBackground')}</span>
            <FoldedName name={row.name} rotation={rotation} />
          </>
        )}
        <span className="wt-spacer" />
        {/* Folded, the count and then the mark sit at the right edge, before the arrow, as the
            Agents row draws its status. */}
        {!open && row.countParts.length > 0 && <CountLine parts={row.countParts} />}
        {!open && <BgStatusIcon status={row.name.mode === 'rotate' ? 'running' : row.name.item.mark} />}
        <button
          type="button"
          className="wt-expand"
          onClick={(e) => {
            e.stopPropagation();
            toggle();
          }}
          aria-expanded={open}
          aria-label={open ? t('sessions.transcriptBackgroundHide') : t('sessions.transcriptBackgroundSpoken', { summary: spoken })}
        >
          {open ? '▾' : '▸'}
        </button>
      </div>
      {open && (
        <div className="bg-tray-list">
          {shells.map((s) => (
            <BgShellRow
              key={s.shellId}
              sessionId={sessionId}
              where={where}
              shell={s}
              progress={liveProgress.get(s.toolUseId) ?? s.progress}
              expanded={expandedId === s.shellId}
              onToggle={() => setExpandedId((id) => (id === s.shellId ? null : s.shellId))}
              // An opened job row offers its Job card, when the card is on the page; the click itself
              // opens the row in place (2026-12-17, replacing R1's click-to-scroll).
              onGoToCard={(card) => {
                setOpen(false);
                card.scrollIntoView({ block: 'center', behavior: 'smooth' });
              }}
              onStop={
                sessionId && s.kind === 'job' && s.status === 'running' && s.stoppable
                  ? () => stopBackgroundJob(sessionId, s.shellId)
                  : undefined
              }
            />
          ))}
        </div>
      )}
    </div>
  );
}

/**
 * When the agent's latest turn started: the earliest event of the turn the newest agent event
 * (anything but a `user` event) belongs to, so a wake's turn counts from its recorded note. Null
 * while no agent event carries a turn.
 */
export function lastAgentTurnStartedAt(events: RunEvent[]): string | null {
  let turnId: string | null = null;
  for (let i = events.length - 1; i >= 0; i--) {
    const ev = events[i];
    if (ev.type !== 'user' && ev.turnId && ev.ts) {
      turnId = ev.turnId;
      break;
    }
  }
  if (!turnId) return null;
  let start: string | null = null;
  for (const ev of events) {
    if (ev.turnId === turnId && ev.ts && (start === null || Date.parse(ev.ts) < Date.parse(start))) start = ev.ts;
  }
  return start;
}

/**
 * When the person last wrote: the newest `user` event with words they typed. A turn Orbit opened
 * itself (a background job's or a SubAgent's wake: nothing typed, only the recorded note) or a
 * watch's wake is not their message (the turn it opens is the agent's, see lastAgentTurnStartedAt); nor is a message another
 * Orbit session sent (`sessionMessage` card).
 */
export function lastUserMessageAt(events: RunEvent[]): string | null {
  for (let i = events.length - 1; i >= 0; i--) {
    const ev = events[i];
    if (ev.type !== 'user' || !ev.ts) continue;
    const p = (ev.payload ?? {}) as { text?: unknown };
    if (parseSessionMessage(p)) continue;
    const recorded = splitRecordedNote(p);
    const text = recorded ? recorded.text : typeof p.text === 'string' ? p.text : '';
    if (text.trim() === '' || parseWatchWake(text)) continue;
    return ev.ts;
  }
  return null;
}

/** The row's count in the interface's language, off the number its English text (`2 running`) starts with. */
const countLine = (parts: BackgroundRowCountPart[], t: TranslateFn): string =>
  parts.map((part) => t('sessions.displayCountRunning', { count: String(parseInt(part.text, 10)) })).join(' · ');

function CountLine({ parts }: { parts: BackgroundRowCountPart[] }) {
  const { t } = useLocale();
  return <span className="bg-tray-count">{countLine(parts, t)}</span>;
}

const reducedMotion = (): boolean =>
  typeof window !== 'undefined' && !!window.matchMedia?.('(prefers-reduced-motion: reduce)').matches;

/** Whether the tab is in the background (document.hidden), kept current. */
function useDocumentHidden(): boolean {
  const [hidden, setHidden] = useState(() => typeof document !== 'undefined' && document.hidden);
  useEffect(() => {
    const onChange = () => setHidden(document.hidden);
    document.addEventListener('visibilitychange', onChange);
    return () => document.removeEventListener('visibilitychange', onChange);
  }, []);
  return hidden;
}

export interface Rotation {
  step: number;
  changing: boolean;
}

/**
 * Which rotating name shows: the step advances every perNameMs, and `changing` holds for changeMs
 * after each advance while the old name leaves. It holds while `paused` (the list is open) or the
 * tab is hidden, and starts again from the newest when the running set changes.
 */
export function useRotation(name: BackgroundRowName | null, paused: boolean): Rotation {
  const hidden = useDocumentHidden();
  const rotate = name?.mode === 'rotate' ? name : null;
  const key = rotate?.items.map((i) => i.id).join('\n') ?? '';
  const [state, setState] = useState<Rotation>({ step: 0, changing: false });
  useEffect(() => setState({ step: 0, changing: false }), [key]);
  const perNameMs = rotate?.perNameMs ?? 0;
  const changeMs = rotate?.changeMs ?? 0;
  const active = !!rotate && !paused && !hidden;
  useEffect(() => {
    if (!active) return;
    let settle: ReturnType<typeof setTimeout> | undefined;
    const tick = setInterval(() => {
      setState((s) => ({ step: s.step + 1, changing: true }));
      clearTimeout(settle);
      settle = setTimeout(() => setState((s) => ({ ...s, changing: false })), changeMs);
    }, perNameMs);
    return () => {
      clearInterval(tick);
      clearTimeout(settle);
      setState((s) => (s.changing ? { ...s, changing: false } : s));
    };
  }, [active, key, perNameMs, changeMs]);
  return state;
}

/**
 * The folded row's name: one still name, or the running names in turn. A change
 * pushes the old name up and the new one in from below (translateY); under prefers-reduced-motion
 * the two crossfade in place. The rotating text is aria-hidden: the toggle's label says the count.
 */
export function FoldedName({ name, rotation }: { name: BackgroundRowName; rotation: Rotation }) {
  if (name.mode !== 'rotate') return <RowName item={name.item} className="bg-tray-name" />;
  const { items, changeMs } = name;
  const { step, changing } = rotation;
  const at = (n: number) => items[((n % items.length) + items.length) % items.length];
  const style = { '--bg-rot-change': `${changeMs}ms` } as CSSProperties;
  return (
    <span className={`bg-rot ${reducedMotion() ? 'is-fade' : 'is-push'}`} style={style} aria-hidden="true">
      {changing && <RowName key={`out-${step}`} item={at(step - 1)} className="bg-rot-name bg-rot-out" />}
      <RowName key={`in-${step}`} item={at(step)} className={`bg-rot-name${changing ? ' bg-rot-in' : ''}`} />
    </span>
  );
}

/**
 * A name in the folded row. A description gives way at its tail (CSS ellipsis); a command keeps
 * its end and gives way in the middle ("npm run build … tee build.log").
 */
function RowName({ item, className }: { item: BackgroundRowItem; className: string }) {
  if (item.truncate === 'tail') {
    return (
      <Tooltip content={item.name} truncatedOnly>
        <span className={className} data-truncate="tail">
          {item.name}
        </span>
      </Tooltip>
    );
  }
  const keep = Math.min(16, Math.floor(item.name.length / 2));
  return (
    <Tooltip content={item.name} truncatedOnly mono>
      <span className={`${className} bg-name-mid`} data-truncate="middle">
        <span className="bg-name-head">{item.name.slice(0, item.name.length - keep)}</span>
        <span className="bg-name-tail">{item.name.slice(item.name.length - keep)}</span>
      </span>
    </Tooltip>
  );
}

function BgShellRow({
  sessionId,
  where,
  shell,
  progress,
  expanded,
  onToggle,
  onGoToCard,
  onStop,
}: {
  sessionId?: string;
  where?: string | null;
  shell: BgShell;
  progress?: TaskProgress;
  expanded: boolean;
  onToggle: () => void;
  onGoToCard: (card: HTMLElement) => void;
  /** A running bg_run job its runner can stop (R3); unset for anything else. */
  onStop?: () => Promise<unknown>;
}) {
  const { t } = useLocale();
  const title = shell.description || shell.command;
  const task = shell.kind === 'agent' || shell.kind === 'workflow';
  // Where a running workflow is, or what a running agent is on — the second line of its row.
  const line = task && shell.status === 'running' && progress ? progressTrayLine(progress, t) : null;
  const card = expanded && shell.kind === 'job' ? jobCardOf(shell.shellId) : null;
  return (
    <div className={`bg-shell bg-shell-${shell.status}${expanded ? ' bg-shell-open' : ''}`}>
      <div className="bg-shell-head" onClick={onToggle}>
        <BgStatusIcon status={shell.status} />
        {task && <span className="bg-shell-kind">{t(shell.kind === 'workflow' ? 'sessions.transcriptToolWorkflow' : 'sessions.approvalAgent')}</span>}
        {/* The title's own words, only when cut off (docs/mocks/web-tooltips-c ①, ③); the command is in the details. */}
        <Tooltip content={title} truncatedOnly mono align="start">
          <span className="bg-shell-cmd">
            {title}
          </span>
        </Tooltip>
        {shell.kind === 'job' && shell.status === 'failed' && shell.exitCode != null && (
          <span className="chat-subagent-end-chip is-failed">{t('sessions.transcriptJobExit', { code: String(shell.exitCode) })}</span>
        )}
        {shell.kind === 'job' && shell.status === 'killed' && <span className="chat-subagent-end-chip is-stopped">{t('sessions.transcriptJobKilled')}</span>}
        {/* On a phone a process's id is with its command, in the details; a task's has no other place. */}
        <span className={`bg-shell-id${task ? '' : ' is-in-details'}`}>{shell.shellId}</span>
        {shell.startedTs && <span className="bg-shell-age">{relAge(shell.startedTs, t)}</span>}
        {onStop && (
          <span className="bg-shell-stop" onClick={(event) => event.stopPropagation()}>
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
        )}
        <span className="bg-shell-caret">{expanded ? <DownOutlined /> : <RightOutlined />}</span>
      </div>
      {line && <div className="bg-shell-sub">{line}</div>}
      {expanded && task && (
        <div className="bg-shell-detail">
          {progress ? (
            <TaskProgressBlock progress={progress} />
          ) : (
            <div className="bg-shell-empty">{t('sessions.transcriptNoProgress')}</div>
          )}
        </div>
      )}
      {expanded && !task && (
        <ShellDetail sessionId={sessionId} where={where} shell={shell} onGoToCard={card ? () => onGoToCard(card) : undefined} />
      )}
    </div>
  );
}

/**
 * An opened row: its command on one line, its newest output, and how fresh that is or how it ended. A bg_run job's
 * output is on its runner and in no event, so it is read from there as its Job card reads it (useJobTail); a plain
 * shell's is what the session's events carried.
 */
function ShellDetail({ sessionId, where, shell, onGoToCard }: {
  sessionId?: string;
  where?: string | null;
  shell: BgShell;
  onGoToCard?: () => void;
}) {
  const { t } = useLocale();
  const ref = useRef<HTMLDivElement>(null);
  const [showCommand, setShowCommand] = useState(false);
  const job = shell.kind === 'job';
  // Always wanted: a job that ended answers once, and its answer stops the reading.
  const { tail, failure, reading, quietMs } = useJobTail(sessionId ?? null, job ? shell.shellId : null, job, ref);
  const live = shell.status === 'running';
  const state = jobState({ shell, wakes: [], tail, live });
  const running = state.phase === 'running';
  const reported = outputLines(stripAnsi(shell.latestOutput ?? ''));
  const fromRunner = !!tail && tail.lines.length > 0;
  const lines = fromRunner ? tail.lines : reported;
  const ms = (iso: string | null | undefined) => (iso ? Date.parse(iso) : null);
  const killedBy = state.phase === 'killed' ? killedByLine(state.reason, t) : null;
  const ended = endedFoot({ phase: state.phase, reason: state.reason, exitCode: state.exitCode, startedAt: ms(shell.startedTs), endedAt: ms(state.endedAt) }, t);
  const foot = ended
    ? { text: ended, warn: false }
    : job
      ? running ? liveFoot({ read: tail?.readAt ?? null, failure, quietMs, where }, t) : null
      : shell.latestOutputTs ? { text: t('sessions.jobOutputUpdated', { ago: relAge(shell.latestOutputTs, t) }), warn: false } : null;
  return (
    <div className="bg-shell-detail" ref={ref}>
      {showCommand ? (
        <div>
          <Pre text={shell.command} prompt />
          <div className="chat-job-meta">
            {[
              shell.shellId,
              shell.kind,
              shell.startedTs ? t('sessions.transcriptJobStarted', { time: clock(shell.startedTs) }) : null,
              where ? t('sessions.transcriptOnPlace', { place: where }) : null,
              shell.outputPath || null,
            ]
              .filter(Boolean)
              .join(' · ')}
          </div>
          <button type="button" className="chat-subagent-link bg-shell-command-less" onClick={() => setShowCommand(false)}>
            {t('common.showLess')}
          </button>
        </div>
      ) : (
        <button type="button" className="bg-shell-command" aria-label={t('sessions.jobOutputWholeCommand')} onClick={() => setShowCommand(true)}>
          <span className="chat-cmd-prompt">$</span>
          <span className="bg-shell-command-text">{shell.command}</span>
          <RightOutlined />
        </button>
      )}
      {/* The foot says who stopped it, but for a reason that takes a sentence (a runner's restart). */}
      {killedBy && !['requested', 'stopped_by_owner', 'stop'].includes(state.reason ?? '') && (
        <div className="job-out-why">{killedBy}</div>
      )}
      <JobOutput
        lines={lines}
        counts={fromRunner ? tail.lineCounts : undefined}
        empty={
          job
            ? emptyOutput({ reading, failure, where, running }, t)
            : t('sessions.transcriptBackgroundNoOutput')
        }
        note={fromRunner ? null : reportedNote(failure, where, t)}
        earlier={fromRunner && tail.truncated}
      />
      <JobOutputFoot text={foot?.text} warn={foot?.warn}>
        {onGoToCard && (
          <button type="button" className="chat-subagent-link bg-shell-goto" onClick={onGoToCard}>
            {t('sessions.transcriptGoToCard')}
          </button>
        )}
      </JobOutputFoot>
    </div>
  );
}

// Mirrors Transcript's ToolStatus icon family so background-process state reads the same as
// every other tool: spinner while running, neutral dot once the session ends (best-effort),
// check once a reliable completion signal lands (phase 2).
function BgStatusIcon({ status }: { status: BgShellStatus }) {
  if (status === 'running') return <LoadingOutlined spin className="chat-tool-status running" />;
  if (status === 'done') return <CheckCircleFilled className="chat-tool-status ok" />;
  if (status === 'failed') return <CloseCircleFilled className="chat-tool-status err" />;
  if (status === 'killed') return <StopOutlined className="chat-tool-status pending" />;
  return <MinusCircleOutlined className="chat-tool-status pending" />;
}

// Short relative age ("just now", "5m ago", "3h ago", "2d ago") for a launch / last-read time.
function relAge(iso: string, t: TranslateFn): string {
  const at = new Date(iso).getTime();
  if (!Number.isFinite(at)) return '';
  const diff = Date.now() - at;
  const min = 60_000;
  const hour = 60 * min;
  const day = 24 * hour;
  const ago = (span: string) => t('sessions.ownerRequestAgo', { span });
  if (diff < min) return t('sessions.ownerRequestJustNow');
  if (diff < hour) return ago(t('sessions.ownerRequestSpanMinutes', { count: String(Math.floor(diff / min)) }));
  if (diff < day) return ago(t('sessions.ownerRequestSpanHours', { count: String(Math.floor(diff / hour)) }));
  return ago(t('sessions.ownerRequestSpanDays', { count: String(Math.floor(diff / day)) }));
}
