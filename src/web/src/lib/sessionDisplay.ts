import {
  SESSION_FAILURE_MARKS,
  SESSION_PHASES,
  sessionFailureMark,
  type SessionFailureMark,
  type SessionPhase,
} from '@orbit/shared';
import type { SessionStateSource } from './sessionState';

/**
 * What every web surface draws for a session's state (the approved board, docs/mocks/session-display-three-states,
 * capture/rules.mjs minus its Disconnected mark: the owner's approval of 2026-11-25). Two functions and nothing else:
 *
 * - sessionDisplayState: the state icon and word, from `phase` alone. Exactly three, and "Runner stopped" for a
 *   running session whose runner stopped cleanly (`runnerAway`, docs/runner-link-design.md §15.18).
 * - sessionMarks: everything that is not activity, one mark per fact the server sends, in drawing order.
 *
 * Both answer null for a payload from a control plane too old to send `phase` and `released`: the surface then draws
 * exactly what it drew before (its legacy reading, pinned by legacyBaseline.test.ts). No surface turns the facts back
 * into the seven run states to pick an icon or a word; sessionDisplayGuard.test.ts holds every surface to that.
 */

export type SessionStateIcon = 'clock' | 'spinner' | 'message';

export interface SessionDisplayState {
  phase: SessionPhase;
  word: string;
  icon: SessionStateIcon;
}

const STATES: Record<SessionPhase, { word: string; icon: SessionStateIcon }> = {
  PENDING: { word: 'Queued', icon: 'clock' },
  RUNNING: { word: 'Running', icon: 'spinner' },
  IDLE: { word: 'Idle', icon: 'message' },
};

// Read here rather than through sessionState's readers, which import this module: the same rule (a value this client
// does not know reads as absent, since the contract's lists can grow).
const PHASES: ReadonlySet<string> = new Set(SESSION_PHASES);
const phaseOf = (session: SessionStateSource): SessionPhase | null =>
  typeof session.phase === 'string' && PHASES.has(session.phase) ? (session.phase as SessionPhase) : null;

/** Whether the payload carries the facts (contracts/session-state.contract.json); an older server sends neither. */
const hasFacts = (session: SessionStateSource): boolean =>
  phaseOf(session) !== null && typeof session.released === 'boolean';

/** What a session whose runner stopped cleanly says in place of a running turn: its row's line, and the foot of its
 *  open turn in the conversation. */
export const RUNNER_STOPPED_LINE = 'Runner stopped — resumes when it restarts';

/** The state word of such a session: nothing runs, so neither Running nor its spinner. */
export const RUNNER_STOPPED_WORD = 'Runner stopped';

/** Whether the session's runner stopped cleanly while it was running (the server's `runnerAway`, STOPPED): its process
 *  is gone, and the runner resumes the session when it starts again. Read only beside a RUNNING phase. */
export const sessionRunnerStopped = (session: SessionStateSource): boolean =>
  phaseOf(session) === 'RUNNING' && session.runnerAway === 'STOPPED';

/** What a parked session whose sandboxes are all waiting for room says, as its row's line and its state word: the
 *  Sandboxes strip's clock, not the idle bubble (docs/mocks/sandbox-strip-queued-clock, option A). */
export const SANDBOX_QUEUED_LINE = 'Sandbox waiting for room';

/** Whether the session is parked and its sandboxes are all waiting for room (the server's `sandboxQueued`). Read only
 *  beside an IDLE phase: a session that runs or is queued itself says so instead. */
export const sessionSandboxQueued = (session: SessionStateSource): boolean =>
  phaseOf(session) === 'IDLE' && session.sandboxQueued === true;

/** The state: `phase` alone, except a RUNNING session whose runner stopped cleanly, which is not running and reads
 *  "Runner stopped" with the waiting clock, and an IDLE one whose sandboxes are all waiting for room, which reads
 *  "Sandbox waiting for room" with the same clock. Null from an older control plane. */
export function sessionDisplayState(session: SessionStateSource): SessionDisplayState | null {
  const phase = phaseOf(session);
  if (!phase || !hasFacts(session)) return null;
  if (sessionRunnerStopped(session)) return { phase, word: RUNNER_STOPPED_WORD, icon: 'clock' };
  if (sessionSandboxQueued(session)) return { phase, word: SANDBOX_QUEUED_LINE, icon: 'clock' };
  return { phase, ...STATES[phase] };
}

export type SessionMark =
  | 'NEEDS_YOU'
  | 'FAILED'
  | 'RETRYING'
  | 'ON_HOLD'
  | 'ACCOUNT_PAUSED'
  | 'RUNNER_UNREACHABLE'
  | SessionFailureMark;

/** The only colour a mark may carry: amber = the person has to act, red = a failure nobody is retrying, grey = everything
 *  else. */
export type SessionMarkTone = 'amber' | 'red' | 'grey';

export const SESSION_MARKS: Record<SessionMark, { word: string; tone: SessionMarkTone }> = {
  NEEDS_YOU: { word: 'Needs you', tone: 'amber' },
  FAILED: { word: 'Failed', tone: 'red' },
  RETRYING: { word: 'Retrying', tone: 'grey' },
  ON_HOLD: { word: 'On hold', tone: 'grey' },
  // Held by the account it runs on, paused by hand: amber, because only the person can move it or resume the account.
  ACCOUNT_PAUSED: { word: 'Account paused', tone: 'amber' },
  RUNNER_UNREACHABLE: { word: 'Runner unreachable', tone: 'grey' },
  // A failure's class, in place of Failed (the shared copy table, sessionFailureCopy.ts).
  ...SESSION_FAILURE_MARKS,
};

/** The word a session held by its paused account says where a held one says On hold. */
export const ACCOUNT_PAUSED_WORD = SESSION_MARKS.ACCOUNT_PAUSED.word;

/** The fields beside the six facts that a mark reads: the approvals count, and the background work the server counts
 *  (read by sessionRowIcons). */
export type SessionMarkSource = SessionStateSource & {
  pendingApprovals?: number | null;
  runningBgCount?: number | null;
  /** Something executes for the session and its runner is offline by presence: the list row's server-built fact. A
   *  plain conversation is kept through its runner's silence, and reads this until the runner is back. */
  runnerUnreachable?: boolean | null;
};

/** Released by a move to another workspace (`endReason` moved): the server let it go so its runner could commit what it
 *  left, which the person who moved it is not told about. Every surface draws it as a held idle session: no Ended mark,
 *  its idle word and icon, no ended banner; sending to it still resumes it (board docs/mocks/session-move-released). */
export const sessionReleasedByMove = (session: SessionStateSource): boolean =>
  session.released === true && session.endReason === 'moved';

/** A release the server counts as a failure (decision D9): released, the last turn failed, and nobody asked for an end. */
export const sessionReleasedByFailure = (session: SessionStateSource): boolean =>
  session.released === true && !session.endReason && session.lastTurnOutcome === 'FAILED';

/**
 * The marks of one session, in the order they are drawn after the state word. Each reads one fact as the server sent
 * it. A released failure is its class's mark (docs/mocks/session-failure-cards), red Failed when the server names none
 * this build knows, whatever its error says (no client matches error text); one the server will retry (`waitingOn`
 * WAKE) is grey Retrying instead. Null from an older control plane.
 */
export function sessionMarks(session: SessionMarkSource): SessionMark[] | null {
  if (!hasFacts(session)) return null;
  const waitingOn = session.waitingOn;
  const failure = sessionReleasedByFailure(session);
  const out: SessionMark[] = [];
  if (waitingOn === 'PERSON' || (session.pendingApprovals ?? 0) > 0) out.push('NEEDS_YOU');
  if (failure) out.push(waitingOn === 'WAKE' ? 'RETRYING' : (sessionFailureMark(session.failureReason) ?? 'FAILED'));
  if (waitingOn === 'HOLD') out.push(session.holdReason === 'ACCOUNT_PAUSED' ? 'ACCOUNT_PAUSED' : 'ON_HOLD');
  // A runner that stopped cleanly is said by the state word instead ("Runner stopped").
  if (session.runnerUnreachable === true && !sessionRunnerStopped(session)) out.push('RUNNER_UNREACHABLE');
  return out;
}

/** A fact a list row draws as an icon on its title line instead of a chip (the owner, 2026-11-27): a held queued turn
 *  (On hold), which every other surface still draws as a mark; background work still running and a wake (a watch, a
 *  scheduled wake-up or an armed retry) that will resume a held session, which no other surface draws. Failed and
 *  Retrying are a project row's alone: a session row says a failure as a chip (docs/mocks/session-failure-cards). */
export type SessionRowIcon = 'FAILED' | 'RETRYING' | 'ON_HOLD' | 'BACKGROUND' | 'WILL_RESUME';

export const SESSION_ROW_ICON_TIPS: Record<SessionRowIcon, string> = {
  FAILED: 'Failed',
  RETRYING: 'Retrying',
  ON_HOLD: 'On hold',
  BACKGROUND: 'Background work running',
  WILL_RESUME: 'Will resume',
};

/** The tasks a session created that are running or queued now, as its list row carries them (`createdTasksActive`). */
export interface SessionCreatedTasksActive {
  running: number;
  queued: number;
  /** The session's Tasks strip tallies over every task it created; an older control plane omits them. */
  done?: number;
  failed?: number;
  total?: number;
}

/**
 * The count a list row draws beside its title for the tasks its session created that are being worked on now
 * (docs/mocks/session-row-running-tasks, the owner's choices 2026-11-28): running and queued together, null when none
 * or from an older control plane. Drawn whatever the session itself is doing, Completed rows included: the session
 * may be done while its tasks still run. Failed tasks and tasks waiting on you are not counted.
 */
export function sessionCreatedTasksCount(active: SessionCreatedTasksActive | null | undefined): number | null {
  const count = (active?.running ?? 0) + (active?.queued ?? 0);
  return count > 0 ? count : null;
}

/** The count's tip: `2 tasks running · 1 queued`, `1 task queued`, leaving out what is none. */
export function sessionCreatedTasksTip(active: SessionCreatedTasksActive): string {
  const running = active.running > 0 ? `${active.running} ${active.running === 1 ? 'task' : 'tasks'} running` : '';
  if (!active.queued) return running;
  return running ? `${running} · ${active.queued} queued` : `${active.queued} ${active.queued === 1 ? 'task' : 'tasks'} queued`;
}

/** What the badge draws as progress (docs/mocks/session-row-task-progress, the owner's choices 2026-11-29):
 *  `done` of `total`, the Tasks strip's tallies, with `failed` and the tasks in flight (running and queued) as the
 *  ring's other arcs. Null when nothing is in flight and nothing is left open (the badge is not drawn), or from a
 *  control plane that sends no tallies, which draws the in-flight count instead. */
export interface SessionCreatedTasksProgress {
  done: number;
  failed: number;
  inFlight: number;
  total: number;
}

export function sessionCreatedTasksProgress(
  active: SessionCreatedTasksActive | null | undefined,
): SessionCreatedTasksProgress | null {
  if (!active || active.total === undefined) return null;
  const inFlight = sessionCreatedTasksCount(active) ?? 0;
  const done = active.done ?? 0;
  const failed = active.failed ?? 0;
  // With nothing in flight the ring still shows while a task is open (docs/mocks/session-row-task-idle, choice A),
  // and goes once every task has finished, failures included (D3). The server sends no such row; this is the rule.
  if (inFlight === 0 && active.total - done - failed <= 0) return null;
  // The tallies and the in-flight count are two reads; never draw more arcs than the ring holds.
  return { done, failed, inFlight, total: Math.max(active.total, done + failed + inFlight) };
}

/** The progress tip: `1 of 2 tasks done · 1 running`, then `N queued`, `N open` (not started, or started and not
 *  running now) and `N failed`, leaving out what is none. */
export function sessionCreatedTasksProgressTip(active: SessionCreatedTasksActive, progress: SessionCreatedTasksProgress): string {
  const parts = [`${progress.done} of ${progress.total} ${progress.total === 1 ? 'task' : 'tasks'} done`];
  if (active.running > 0) parts.push(`${active.running} running`);
  if (active.queued > 0) parts.push(`${active.queued} queued`);
  const open = progress.total - progress.done - progress.failed - progress.inFlight;
  if (open > 0) parts.push(`${open} open`);
  if (progress.failed > 0) parts.push(`${progress.failed} failed`);
  return parts.join(' · ');
}

/** The marks a list row draws as icons rather than chips. */
const ROW_ICON_MARKS: ReadonlySet<SessionMark> = new Set<SessionMark>(['ON_HOLD']);

/** The chips a list row draws after its line: the marks less On hold, its title-line icon.
 *  Null from an older control plane. */
export function sessionRowMarks(session: SessionMarkSource): SessionMark[] | null {
  return sessionMarks(session)?.filter((mark) => !ROW_ICON_MARKS.has(mark)) ?? null;
}

/** The title-line icons of a list row, in drawing order: On hold (the mark of that name), then Background and Will
 *  resume for a held session. Interrupted, Finished and Ended are not drawn at all. */
export function sessionRowIcons(session: SessionMarkSource): SessionRowIcon[] {
  const out: SessionRowIcon[] = (sessionMarks(session) ?? []).filter((mark): mark is SessionRowIcon & SessionMark =>
    ROW_ICON_MARKS.has(mark));
  if (!hasFacts(session) || session.released === true) return out;
  if (session.activity === 'BACKGROUND_JOB' || (session.runningBgCount ?? 0) > 0) out.push('BACKGROUND');
  if (session.waitingOn === 'WAKE') out.push('WILL_RESUME');
  return out;
}

/** The state word and the marks as one line of text, separated by " · " (the board's Markdown form: `Idle · Needs you`).
 *  Null from an older control plane. */
export function sessionDisplayText(session: SessionMarkSource): string | null {
  const state = sessionDisplayState(session);
  const marks = sessionMarks(session);
  if (!state || !marks) return null;
  return [state.word, ...marks.map((m) => SESSION_MARKS[m].word)].join(' · ');
}
