import {
  ControlBackgroundTask,
  ControlEvent,
  ControlEventType,
  ControlSessionError,
  RunEventType,
} from '@orbit/shared';
import { isHiddenRow, isRow, without } from '../auth/work-redaction';
import type { WorkSeen } from '../auth/work-visibility';

/**
 * Pure mapping helpers for the user-scoped control-plane stream (GET /api/events). Kept free
 * of Prisma/RxJS so the run-event → control-event translation is unit-testable on its own.
 * The DB-augmented parts (session summary, pending-approval count, owner resolution) live in
 * RealtimeService. See docs/realtime-control-plane-stream.md.
 */

/**
 * The coarse subset of per-session run events the control plane forwards, and the control-event
 * type each maps to. Everything else (transcript bodies: text/thinking deltas, assistant,
 * tool_use/output/result, background_output, ...) returns null and is dropped before the (async) owner
 * resolution, keeping the always-on connection cheap.
 */
export function controlTypeFor(t: RunEventType): ControlEventType | null {
  switch (t) {
    case RunEventType.SESSION_CREATED:
      return ControlEventType.SESSION_CREATED;
    case RunEventType.SESSION_ENDED:
      return ControlEventType.SESSION_ENDED;
    case RunEventType.STATUS:
    case RunEventType.TURN_END:
      return ControlEventType.SESSION_UPDATED;
    case RunEventType.ERROR:
      return ControlEventType.SESSION_ERROR;
    case RunEventType.APPROVAL_REQUEST:
      return ControlEventType.APPROVAL_REQUESTED;
    case RunEventType.APPROVAL_RESOLVED:
      return ControlEventType.APPROVAL_RESOLVED;
    case RunEventType.BACKGROUND_TASK:
      return ControlEventType.BACKGROUND_TASK;
    case RunEventType.TASK_CHANGED:
      return ControlEventType.TASK_CHANGED;
    case RunEventType.AGENT_CHANGED:
      return ControlEventType.AGENT_CHANGED;
    case RunEventType.SESSION_UPDATED:
      return ControlEventType.SESSION_UPDATED;
    case RunEventType.QUEUED_TURNS_CHANGED:
      // A turn was queued or withdrawn. Forwarded as a plain session update because that is what
      // it is to a list: the row's status and preview line both change with it. Nothing else
      // announces a send to the owner's OTHER clients — a queued turn has no transcript event
      // until the runner leases it — so without this a message sent on web reached the phone's
      // list only when the runner got round to its first event, which for a message queued behind
      // a running turn is the far side of that whole turn.
      return ControlEventType.SESSION_UPDATED;
    case RunEventType.TASK_LIST_CHANGED:
      return ControlEventType.TASK_LIST_CHANGED;
    case RunEventType.TAG_CHANGED:
      return ControlEventType.TAG_CHANGED;
    case RunEventType.FOLDER_CHANGED:
      return ControlEventType.FOLDER_CHANGED;
    case RunEventType.PROVIDER_CHANGED:
      return ControlEventType.PROVIDER_CHANGED;
    case RunEventType.PROJECT_CRITERIA_DECISIONS_CHANGED:
      return ControlEventType.PROJECT_CRITERIA_DECISIONS_CHANGED;
    case RunEventType.PROJECT_CHANGED:
      return ControlEventType.PROJECT_CHANGED;
    case RunEventType.WATCH_CHANGED:
      return ControlEventType.WATCH_CHANGED;
    case RunEventType.WIKI_CHANGED:
      return ControlEventType.WIKI_CHANGED;
    case RunEventType.TRANSLATION_STATUS_CHANGED:
      return ControlEventType.TRANSLATION_STATUS_CHANGED;
    case RunEventType.DRIVE_CHANGED:
      return ControlEventType.DRIVE_CHANGED;
    case RunEventType.DRIVE_SYNC:
      return ControlEventType.DRIVE_SYNC;
    case RunEventType.SCHEDULE_CARDS_CHANGED:
      return ControlEventType.SCHEDULE_CARDS_CHANGED;
    case RunEventType.PREFERENCES_CHANGED:
      return ControlEventType.PREFERENCES_CHANGED;
    case RunEventType.FEEDBACK_UPDATES_CHANGED:
      return ControlEventType.FEEDBACK_UPDATES_CHANGED;
    default:
      return null;
  }
}

/** The user-scoped events — the owner's libraries, a project's pending criteria decisions, whether
 *  a project moves, the owner's watches, and the owner's wiki: they carry no session, so
 *  `toControlEvent` routes them by owner id and ships an empty `sessionId` (see the ControlEvent
 *  doc comment). A watch belongs to its owner and not to the session observing it: a NOTIFY_USER
 *  watch has no observer session at all. A wiki space belongs to the account — the session that
 *  proposed into it is one writer among many, and the owner's own writes in Review come from no
 *  session at all. */
export function isUserScopedType(t: ControlEventType): boolean {
  return (
    t === ControlEventType.TASK_LIST_CHANGED ||
    t === ControlEventType.TAG_CHANGED ||
    t === ControlEventType.FOLDER_CHANGED ||
    t === ControlEventType.PROVIDER_CHANGED ||
    t === ControlEventType.PROJECT_CRITERIA_DECISIONS_CHANGED ||
    t === ControlEventType.PROJECT_CHANGED ||
    t === ControlEventType.WATCH_CHANGED ||
    t === ControlEventType.WIKI_CHANGED ||
    t === ControlEventType.TRANSLATION_STATUS_CHANGED ||
    t === ControlEventType.DRIVE_CHANGED ||
    t === ControlEventType.DRIVE_SYNC ||
    t === ControlEventType.SCHEDULE_CARDS_CHANGED ||
    t === ControlEventType.PREFERENCES_CHANGED ||
    t === ControlEventType.FEEDBACK_UPDATES_CHANGED
  );
}

/** The two families told by whichever session made the change, about something else: a task, or a workspace. */
const TOLD_BY_ANY_SESSION: ReadonlySet<ControlEventType> = new Set([ControlEventType.TASK_CHANGED, ControlEventType.AGENT_CHANGED]);

/**
 * `event` as a member of a team is sent it (docs/team-design.md §7.1), or null when it is about work they do not see.
 * `work` is what the ids in it are, and which of them they see. A session's event goes to whoever sees the session; one
 * that lists what changed names the rows they see, and is not sent when that is none of them. The tasks a session created
 * are counted for the whole account, so the count is left out, which a client reads as unchanged: its own list has theirs.
 */
export function eventAsSeen(event: ControlEvent, work: ReadonlyMap<string, WorkSeen>): ControlEvent | null {
  const hidden = new Set([...work].filter(([, { visible }]) => !visible).map(([id]) => id));
  const sees = event.sessionId === '' || work.get(event.sessionId)?.visible === true;
  if (!sees && !TOLD_BY_ANY_SESSION.has(event.type)) return null;
  if (!isRow(event.data) || isHiddenRow(event.data, hidden)) return null;
  const { taskId, createdTasksActive: _whole, ...data } = without(event.data, hidden) as Record<string, unknown>;
  for (const [field, listed] of Object.entries(event.data)) {
    const left = data[field];
    if (!Array.isArray(listed) || !Array.isArray(left)) continue;
    if (/^(task|cardSession)Ids$/.test(field) && listed.length > 0 && left.length === 0 && event.data.resync !== true) return null;
  }
  return {
    ...event,
    sessionId: sees ? event.sessionId : '',
    data: { ...data, ...(taskId !== undefined && !hidden.has(String(taskId)) ? { taskId } : {}) },
  } as ControlEvent;
}

// ── `sessions.list_changed` ──
/*
 * `sessions.list_changed` is the one control event that never rides the hub: no write publishes it,
 * so `controlTypeFor` maps no run event to it and `isUserScopedType` leaves it out. `OpenListHints`
 * (open-list-hints.ts) derives it from the Open list's own counters and clock thresholds, and
 * `streamForUser` merges it only into a stream that declared `hints=list_changed` — a shipped client
 * re-reads everything on a type it does not know, so to an undeclared stream it would be a full
 * re-read every second. `data` is `{ version }`; it is a hint to make a conditional
 * `GET /sessions?view=open&since=` read, never a change to apply. A new stream is told the current
 * version about a second after it connects; after that it is told only a version that differs from
 * the one it holds, at most once a second.
 */

/** `data` for `session.error`. Decision Q3: errors carry their own event. `recoverable` is only
 *  true when the runner explicitly flags a mid-turn (non-fatal) error; default false. */
export function errorPayloadOf(payload: Record<string, unknown>): ControlSessionError {
  const message = payload.message ?? payload.error ?? payload.text ?? 'run error';
  return { message: String(message), recoverable: payload.recoverable === true };
}

/** `data` for `background.task`. The runner's BACKGROUND_TASK payload names the process via
 *  `command` (see the transcript reducer); fall back to `name`. `toolUseId` and `kind` ride along when
 *  the runner sent them: a runner-hosted job re-reports itself `running` once a minute (runner-go
 *  heartbeatJobs), and only those two say whether a report is a job starting or the same job again, and
 *  whether it is a `service`, which no tally counts. */
export function backgroundPayloadOf(payload: Record<string, unknown>): ControlBackgroundTask {
  const exit = payload.exitCode ?? payload.exit_code;
  const { toolUseId, kind } = payload;
  return {
    name: String(payload.command ?? payload.name ?? 'background task'),
    status: String(payload.status ?? 'unknown'),
    ...(typeof exit === 'number' ? { exitCode: exit } : {}),
    ...(typeof toolUseId === 'string' && toolUseId ? { toolUseId } : {}),
    ...(typeof kind === 'string' && kind ? { kind } : {}),
  };
}

/** The decided approval's id, from an APPROVAL_REQUEST/RESOLVED payload (`payload.id`). */
export function approvalIdOf(payload: Record<string, unknown>): string {
  return String(payload.id ?? payload.approvalId ?? '');
}
