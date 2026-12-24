import { ClockCircleOutlined, LoadingOutlined, MessageOutlined } from '@ant-design/icons';
import { SESSION_FAILURE_MARKS, type SessionFailureMark, type SessionFailureMarkIcon } from '@orbit/shared';
import { useId, type CSSProperties, type ReactNode } from 'react';
import {
  SESSION_MARKS,
  sessionCreatedTasksCount,
  sessionCreatedTasksProgress,
  sessionCreatedTasksProgressTip,
  sessionCreatedTasksTip,
  sessionMarkWord,
  sessionRowIconTip,
  type SessionCreatedTasksProgress,
  type SessionCreatedTasksActive,
  type SessionDisplayState,
  type SessionMark,
  type SessionRowIcon,
} from '../lib/sessionDisplay';
import { useLocale } from '../lib/locale';
import { Tooltip, TEXT_TOOLTIP_DELAY_MS } from './ui/Tooltip';

/**
 * How the web draws what lib/sessionDisplay decides (the approved board, docs/mocks/session-display-three-states):
 * the state icon, and the marks as small labelled chips after the state word. Drawing only: neither component decides
 * anything about the session.
 */

const svg = (body: ReactNode, size: number) => (
  <svg
    className="session-mark-svg"
    width={size}
    height={size}
    viewBox="0 0 16 16"
    fill="none"
    stroke="currentColor"
    strokeWidth={1.5}
    strokeLinecap="round"
    strokeLinejoin="round"
    aria-hidden="true"
  >
    {body}
  </svg>
);

/** The state icon: a grey clock for Queued, the blue spinner for Running, a grey speech bubble for Idle. */
export function SessionStateGlyph({ state, size = 16 }: { state: SessionDisplayState; size?: number }) {
  const label = state.word;
  if (state.icon === 'spinner')
    return (
      <Tooltip content={label} delay={TEXT_TOOLTIP_DELAY_MS}>
        <span aria-label={label} className="session-state-glyph" data-state={state.phase}>
          <LoadingOutlined spin style={{ color: 'var(--brand)', fontSize: size }} />
        </span>
      </Tooltip>
    );
  if (state.icon === 'clock')
    return (
      <Tooltip content={label} delay={TEXT_TOOLTIP_DELAY_MS}>
        <span aria-label={label} className="session-state-glyph" data-state={state.phase}>
          <ClockCircleOutlined style={{ color: 'var(--scrollbar-hover)', fontSize: size }} />
        </span>
      </Tooltip>
    );
  return (
    <Tooltip content={label} delay={TEXT_TOOLTIP_DELAY_MS}>
      <span aria-label={label} className="session-state-glyph" data-state={state.phase}>
        <MessageOutlined style={{ color: 'var(--text-3)', fontSize: size }} />
      </span>
    </Tooltip>
  );
}

const CLOCK = (
  <>
    <circle cx="8" cy="8" r="5.5" />
    <path d="M8 5v3.2l2.2 1.3" />
  </>
);

const MARK_ICON: Record<Exclude<SessionMark, SessionFailureMark>, ReactNode> = {
  NEEDS_YOU: (
    <path d="M5.5 8.5V3.8a1 1 0 0 1 2 0V8M7.5 7V2.8a1 1 0 0 1 2 0V8M9.5 7.2V3.8a1 1 0 0 1 2 0v5.4c0 2.6-1.6 4.3-4 4.3-1.7 0-2.6-.8-3.6-2.3L2.6 8.6a1 1 0 0 1 1.6-1.1l1.3 1.5" />
  ),
  FAILED: <path d="M4.5 4.5l7 7M11.5 4.5l-7 7" />,
  RETRYING: <path d="M13 8a5 5 0 1 1-1.6-3.7M13 2.8v2.6h-2.6" />,
  ON_HOLD: <path d="M6 4v8M10 4v8" />,
  // A head and shoulders beside the hold's bars: the account it runs on is paused.
  ACCOUNT_PAUSED: (
    <>
      <circle cx="5.5" cy="5" r="2" />
      <path d="M1.8 13c.4-2.2 1.8-3.4 3.7-3.4s3.3 1.2 3.7 3.4M11.5 5v6M14 5v6" />
    </>
  ),
  // A plug pulled apart: the runner is not answering, the work is still there.
  RUNNER_UNREACHABLE: <path d="M2.5 13.5l2.2-2.2M13.5 2.5l-2.2 2.2M4.2 9.3l2.5 2.5 1.6-1.6-2.5-2.5zM11.8 6.7L9.3 4.2 7.7 5.8l2.5 2.5z" />,
};

/** A failure's mark by what its class asks (sessionFailureCopy): the x, the hand, or a clock for one that is a wait. */
const FAILURE_ICON: Record<SessionFailureMarkIcon, ReactNode> = {
  x: MARK_ICON.FAILED,
  hand: MARK_ICON.NEEDS_YOU,
  clock: CLOCK,
};
const markIcon = (mark: SessionMark): ReactNode =>
  mark in SESSION_FAILURE_MARKS
    ? FAILURE_ICON[SESSION_FAILURE_MARKS[mark as SessionFailureMark].icon]
    : MARK_ICON[mark as keyof typeof MARK_ICON];

const ROW_ICON: Record<SessionRowIcon, ReactNode> = {
  FAILED: MARK_ICON.FAILED,
  RETRYING: MARK_ICON.RETRYING,
  ON_HOLD: MARK_ICON.ON_HOLD,
  BACKGROUND: (
    <>
      <rect x="1.75" y="2.75" width="12.5" height="10.5" rx="1.5" />
      <path d="M4.5 6.2l2 1.8-2 1.8M8 10h3.5" />
    </>
  ),
  WILL_RESUME: (
    <>
      <path d="M1.5 8s2.4-4.5 6.5-4.5S14.5 8 14.5 8s-2.4 4.5-6.5 4.5S1.5 8 1.5 8z" />
      <circle cx="8" cy="8" r="1.9" />
    </>
  ),
};

/** A list row's title-line icons (lib/sessionDisplay sessionRowIcons), beside the guests icon: each a glyph whose tip
 *  says what it means, red for Failed (a failure nobody is retrying) and grey otherwise. */
export function SessionRowIcons({ icons }: { icons: readonly SessionRowIcon[] }) {
  const { t } = useLocale();
  return (
    <>
      {icons.map((icon) => (
        <Tooltip key={icon} content={sessionRowIconTip(icon, t)} align="end" delay={TEXT_TOOLTIP_DELAY_MS}>
          <span
            className={`session-row-icon${icon === 'FAILED' ? ' tone-red' : ''}`}
            data-icon={icon}
            aria-label={sessionRowIconTip(icon, t)}
          >
            {svg(ROW_ICON[icon], 12)}
          </span>
        </Tooltip>
      ))}
    </>
  );
}

/** A list row's badge for the tasks its session created, while any is running, queued or still open: a progress ring
 *  and `done/total` (sessionCreatedTasksProgress; docs/mocks/session-row-task-progress), in the running blue while a
 *  task is in flight and grey while none is (docs/mocks/session-row-task-idle), its tip saying how many are done,
 *  run, wait, are open and failed. From a control plane that sends no tallies, the Tasks strip's checkbox and the
 *  in-flight count (docs/mocks/session-row-running-tasks). Nothing once every task has finished. */
export function SessionCreatedTasksIcon({ active }: { active: SessionCreatedTasksActive | null | undefined }) {
  const { t } = useLocale();
  const count = sessionCreatedTasksCount(active);
  const progress = sessionCreatedTasksProgress(active);
  if (!active || (progress === null && count === null)) return null;
  const tip = progress ? sessionCreatedTasksProgressTip(active, progress, t) : sessionCreatedTasksTip(active, t);
  // Grey while nothing runs or waits in the queue: blue keeps meaning work in flight (docs/mocks/session-row-task-idle, D2).
  const idle = progress !== null && progress.inFlight === 0;
  return (
    <Tooltip content={tip} align="end" delay={TEXT_TOOLTIP_DELAY_MS}>
      <span className={`session-row-icon session-created-tasks${idle ? ' is-idle' : ''}`} data-icon="CREATED_TASKS" aria-label={tip}>
        {progress ? (
          <>
            <CreatedTasksRing progress={progress} running={active.running > 0} />
            <span className="session-created-tasks-count" aria-hidden="true">
              {progress.done}
              <span className="session-created-tasks-total">/{progress.total}</span>
            </span>
          </>
        ) : (
          <>
            {svg(<><rect x="2" y="2" width="12" height="12" rx="2.4" /><path d="M5 8.2l2.1 2.1L11 6" /></>, 12)}
            <span className="session-created-tasks-count" aria-hidden="true">{count}</span>
          </>
        )}
      </span>
    </Tooltip>
  );
}

/** The ring's radius in its 16-unit box, and its length. */
const RING_R = 5;
const RING_LENGTH = 2 * Math.PI * RING_R;
/** The light segment that runs along the in-flight arc while a task runs, in the same units. */
const FLOW_LENGTH = 3.4;

/** A 12px ring on a grey track: an arc each for done (green), failed (red) and in flight (blue), clockwise from the
 *  top in that order; what is left of the track is the tasks not started. While a task is running, a light segment
 *  runs along the blue arc, masked to it, so only the work in progress moves (docs/mocks/session-row-task-motion,
 *  option A); a batch whose only in-flight tasks are queued stays still. */
function CreatedTasksRing({ progress, running }: { progress: SessionCreatedTasksProgress; running: boolean }) {
  const maskId = `session-created-tasks-flow${useId().replace(/[^A-Za-z0-9_-]/g, '')}`;
  let at = 0;
  let flight: { at: number; drawn: number } | null = null;
  const arcs = (['done', 'failed', 'inFlight'] as const).flatMap((part) => {
    const n = progress[part];
    if (n === 0) return [];
    const length = (n / progress.total) * RING_LENGTH;
    // A hairline gap between arcs, so 1/2 reads as two halves; none on a ring that is one arc.
    const drawn = n === progress.total ? length : Math.max(length - 0.9, 0.01);
    const arc = (
      <circle
        key={part}
        className={`session-created-tasks-arc is-${part}`}
        cx="8" cy="8" r={RING_R}
        strokeDasharray={`${drawn} ${RING_LENGTH}`}
        strokeDashoffset={-at}
        transform="rotate(-90 8 8)"
      />
    );
    if (part === 'inFlight') flight = { at, drawn };
    at += length;
    return [arc];
  });
  const flow = running ? (flight as { at: number; drawn: number } | null) : null;
  return (
    <svg className="session-created-tasks-ring" width="12" height="12" viewBox="0 0 16 16" aria-hidden="true">
      <circle className="session-created-tasks-track" cx="8" cy="8" r={RING_R} />
      {arcs}
      {flow && (
        <>
          <mask id={maskId} maskUnits="userSpaceOnUse" x="0" y="0" width="16" height="16">
            <circle
              cx="8" cy="8" r={RING_R} stroke="#fff"
              strokeDasharray={`${flow.drawn} ${RING_LENGTH}`}
              strokeDashoffset={-flow.at}
              transform="rotate(-90 8 8)"
            />
          </mask>
          <g mask={`url(#${maskId})`}>
            <circle
              className="session-created-tasks-flow"
              cx="8" cy="8" r={RING_R}
              strokeDasharray={`${FLOW_LENGTH} ${RING_LENGTH}`}
              transform="rotate(-90 8 8)"
              // From just before the blue arc's start to its end, each cycle (index.css session-created-tasks-flow).
              style={{ '--flow-from': -(flow.at - FLOW_LENGTH), '--flow-to': -(flow.at + flow.drawn) } as CSSProperties}
            />
          </g>
        </>
      )}
    </svg>
  );
}

/** The list row's "Needs you" — its hand and its word — for the conversation's top capsule, which says the same fact. */
export function NeedsYouWord({ className }: { className: string }) {
  const { t } = useLocale();
  return (
    <span className={className}>
      {svg(MARK_ICON.NEEDS_YOU, 14)}
      {sessionMarkWord('NEEDS_YOU', t)}
    </span>
  );
}

/** The marks after the state word, in the order given. `max` (a narrow row) draws the first ones and "+N" for the rest. */
export function SessionMarkChips({ marks, max }: { marks: readonly SessionMark[] | null; max?: number }) {
  const { t } = useLocale();
  if (!marks || marks.length === 0) return null;
  const shown = max ? marks.slice(0, max) : marks;
  const more = max && marks.length > max ? marks.length - max : 0;
  return (
    <span className="session-marks">
      {shown.map((mark) => (
        <span key={mark} className={`session-mark tone-${SESSION_MARKS[mark].tone}`} data-mark={mark}>
          {svg(markIcon(mark), 11)}
          <span className="session-mark-word">{sessionMarkWord(mark, t)}</span>
        </span>
      ))}
      {more > 0 && <span className="session-mark is-more">+{more}</span>}
    </span>
  );
}
