/**
 * The session's three activity states and the facts beside them, as every session payload carries them
 * (docs/session-three-state-design.md §4, §11.5; plan step 5.1). The server decides each one in one place
 * (apiserver `sessions/session-phase.ts`), and contracts/session-state.contract.json lists them per
 * payload kind. They ride beside the legacy fields (`status`, `runStatus`, `runState`, `sessionState`,
 * `filingState`), which are sent unchanged.
 *
 * No client reads them yet. A client that does must read a value it does not know as absent: the lists
 * below can grow.
 */

import type { SessionActivity } from './task-run-reason';

/**
 * What the session is doing (`phase`; the name `activity` is taken by `SessionActivity`):
 *   - `RUNNING`: something is executing for it — a dispatched turn, a turn the engine started for itself,
 *     a sub-agent or a runner-hosted background job;
 *   - `PENDING`: nothing is executing, and a turn is queued or an armed retry will re-send it, held or released
 *     (the owner, 2026-11-26: waiting for retry is PENDING). A retry's PENDING waits on `WAKE`, a queued turn's never;
 *   - `IDLE`: neither. A released session is IDLE unless an armed retry will re-send it.
 */
export const SESSION_PHASES = ['PENDING', 'RUNNING', 'IDLE'] as const;
export type SessionPhase = (typeof SESSION_PHASES)[number];

/**
 * What the session is waiting on (`waitingOn`), or null for nothing:
 *   - `PERSON`: somebody owes it an answer it asked for, an approval card or an owner decision. In any
 *     phase: a RUNNING turn blocked on a permission prompt waits on a person;
 *   - `HOLD`: a queued turn that something nobody asked for keeps from starting — the dispatch pause,
 *     its runner offline or updating, or a hold notice on the row (a paused account, an unavailable
 *     provider, the region check);
 *   - `WAKE`: nothing executes, and something will give it a turn without a message — a watch it
 *     observes, a scheduled wake-up (IDLE), an armed auto-retry (PENDING).
 * A parked conversation that asked for nothing is null: it waits for its next message, which nobody owes.
 */
export const SESSION_WAITING_ON = ['PERSON', 'HOLD', 'WAKE'] as const;
export type SessionWaitingOn = (typeof SESSION_WAITING_ON)[number];

/**
 * Why a held session is held (`holdReason`), beside `waitingOn: 'HOLD'`, or null when it is not held or the hold has
 * no reason a client words on its own:
 *   - `ACCOUNT_PAUSED`: the account it runs on was paused by hand; switching the session to another account, or
 *     resuming that one, lets it start.
 *   - `NO_TEAM_KEY`: on the Team Cloud Machine, which uses only the team's keys, the team has no key for its engine yet;
 *     adding a team key starts it by itself.
 * The list can grow; a client reads a value it does not know as null and says the generic On hold.
 */
export const SESSION_HOLD_REASONS = ['ACCOUNT_PAUSED', 'NO_TEAM_KEY'] as const;
export type SessionHoldReason = (typeof SESSION_HOLD_REASONS)[number];

/** How the session's last turn ended (`session.last_turn_outcome`), or null before any turn recorded one. */
export const SESSION_TURN_OUTCOMES = ['ANSWERED', 'FAILED', 'INTERRUPTED', 'CANCELLED'] as const;
export type SessionTurnOutcome = (typeof SESSION_TURN_OUTCOMES)[number];

/** The fields, as each session payload kind carries them. Optional on the wire types: an older
 *  control plane omits them. */
export interface SessionPhaseFields {
  phase: SessionPhase;
  /** No runner holds the session (`session.finished_at` is set): the next message must be claimed again. */
  released: boolean;
  lastTurnOutcome: SessionTurnOutcome | null;
  waitingOn: SessionWaitingOn | null;
  /** Why a held session is held (SESSION_HOLD_REASONS); null unless `waitingOn` is HOLD. */
  holdReason: SessionHoldReason | null;
  /** Why an end was asked for (`session.end_reason`, a SessionEndReason value or a legacy one), or null when
   *  none was. Read from the row; a value a client does not know reads as an end it cannot name. */
  endReason: string | null;
  /** Released having finished its work: its task ended DONE (`endReason` task_done) or, as a landing
   *  container, it settled. The server decides it (common/session-release.ts releaseFinishedTheWork), so a
   *  client words "Finished" from this and never from the session kind. */
  workFinished: boolean;
}

/** The field names, in the order the contract lists them. */
export const SESSION_PHASE_FIELD_NAMES = [
  'phase', 'released', 'lastTurnOutcome', 'waitingOn', 'holdReason', 'endReason', 'workFinished',
] as const;

/** What the Background mark reads beside the six facts, as the list row has always carried it: `activity`
 *  (`sessionActivitySql`, apiserver `sessions/task-work-carrier.ts`) and `runningBgCount`, the runner-hosted jobs
 *  and shells still running (`cardinality(session.running_bg_shells)`). Optional on the wire types: an older control
 *  plane omits them. */
export interface SessionBackgroundFields {
  activity: SessionActivity | null;
  runningBgCount: number;
}

/** The tasks a session created that are being worked on now, as its list row carries them
 *  (`createdTasksActive`; docs/mocks/session-row-running-tasks): `running` and `queued` count the tasks some work
 *  session carries (apiserver `sessions/task-work-carrier.ts` `readCreatedTasksActive`), a task once. The row
 *  carries null when both are none; an older control plane omits the key.
 *
 *  `done`, `failed` and `total` are the session's Tasks strip tallies over every task it created
 *  (docs/mocks/session-row-task-progress), which the row draws as progress, `done/total`. An older control plane
 *  omits them. */
export interface SessionCreatedTasksActive {
  running: number;
  queued: number;
  done?: number;
  failed?: number;
  total?: number;
}

/** Their names, in the order the contract lists them. */
export const SESSION_BACKGROUND_FIELD_NAMES = ['activity', 'runningBgCount'] as const;
