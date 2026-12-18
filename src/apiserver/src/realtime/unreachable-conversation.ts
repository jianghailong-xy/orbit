import type { Prisma } from '@prisma/client';

import { runnerDrainIsStop, sanitizeRunnerSelfUpdate } from '../common/runner-self-update';
import { runnerIsOnline, type RunnerBeats } from '../runners/runner-presence';

/**
 * A plain conversation whose runner has only gone quiet (project "Runner disconnects keep their work", plan step 3;
 * docs/runner-link-design.md §15.18).
 *
 * The reaper used to finalize any session with a turn in flight once its runner had been silent for
 * RUNNER_REAP_AFTER_MS. For a conversation with no task that is no longer done: like ssh reconnecting to tmux, the turn
 * goes on on the machine, and the session is still there when the runner comes back. While it is away:
 *
 *  - it reads "Runner unreachable" — the session list row's `runnerUnreachable`, derived from the runner's presence
 *    (runners/runner-presence.ts `runnerIsOnline`), on a session with something executing; or "Runner stopped" when
 *    the runner went away by stopping (`runnerAway`, runnerAwayOf below);
 *  - a message queued behind its turn bounces at QUEUED_TURN_BOUNCE_AFTER_MS: answered unrun with outcome FAILED and
 *    RUNNER_UNREACHABLE_BOUNCE_ERROR, and listed to its sender as not delivered;
 *  - the turn in flight keeps its active-turn slot on its own runner (session-tree-sql.ts runnerActiveTurns), which is
 *    where its engine still runs. What frees it: the runner returning and completing the turn; the owner ending the
 *    session (the cancel grace finalizes it without the runner, reaper.service.ts CANCEL_GRACE_MS); the runner signing
 *    off, which is reaped as before.
 *
 * Its SubAgents and background jobs are not ended either (lost-runner-work.ts): they run on the same machine.
 *
 * A session on an Orbit-managed runner whose manager has recorded no stop is kept the same way (owner decision,
 * 2026-12-17): the manager starts a next generation only on a proven stop, so while it records none there is exactly
 * one instance, and the §15.6 concern — a partitioned old pod beside its next generation, two instances on one
 * volume — cannot arise. If the silence was a partition and a stop is recorded later, the session is released as
 * before and the next generation resumes it; the inbox lease then moves to the claiming process in one transaction
 * and the old process's writes are refused from that commit on (realtime/managed-runner-silence.pg.spec.ts).
 *
 * Kept as before: a session bound to a task, and a runner that signed off — a managed one's OFFLINE is its manager's
 * record of a stop — which is no silence.
 */

/**
 * How long a message waits behind a turn whose runner is unreachable before it bounces: from when it was sent, and
 * never before its runner has been silent for RUNNER_REAP_AFTER_MS (the reaper only reads a session as unreachable past
 * that line). Five minutes, the line the whole queue used to be drained at, so nothing waits longer than it did.
 */
export const QUEUED_TURN_BOUNCE_AFTER_MS = 5 * 60_000;

/** The error a bounced turn is answered with, and what its sender is shown. */
export const RUNNER_UNREACHABLE_BOUNCE_ERROR =
  'Not delivered: this session\'s runner was unreachable for 5 minutes after you sent it. '
  + 'Send it again once the runner is back.';

/** The delivery code the queued-turn listing shows a bounced turn with. */
export const RUNNER_UNREACHABLE_BOUNCE_CODE = 'RUNNER_UNREACHABLE';

/**
 * A bounced turn as a filter: a message, `!cmd` or steer turn answered FAILED with the bounce's error, never handed to
 * an engine. The queued-turn listing shows these, and the sender may discard one (SessionsService.cancelQueuedTurn).
 *
 * A steer is one: a message posted with no send intent while a turn runs is filed as a steer with no intent (the legacy
 * placement in SessionsService.createTurn, what the native clients, `orbit session send` and session_send post), and the
 * reaper answers it like a queued message. A CURRENT_WORK steer never matches: its bounce is a delivery receipt
 * (deliveryStatus FAILED, current-work-delivery.ts), with no error on the row, and is listed by that.
 */
export const BOUNCED_TURN_WHERE = {
  kind: { in: ['message', 'shell', 'steer'] },
  status: 'ANSWERED',
  outcome: 'FAILED',
  deliveredAt: null,
  error: RUNNER_UNREACHABLE_BOUNCE_ERROR,
} as const satisfies Prisma.ConversationTurnWhereInput;

/** Whether one turn row is a bounced one (BOUNCED_TURN_WHERE, for a row already read). */
export function isBouncedTurn(turn: {
  kind: string; status: string; outcome?: string | null; deliveredAt?: Date | null; error?: string | null;
}): boolean {
  return (turn.kind === 'message' || turn.kind === 'shell' || turn.kind === 'steer') && turn.status === 'ANSWERED'
    && turn.outcome === 'FAILED' && turn.deliveredAt == null && turn.error === RUNNER_UNREACHABLE_BOUNCE_ERROR;
}

/** The runner facts the reaper decides "keep it through the silence" by. */
interface KeptRunner {
  status: string;
  managedRunner?: { id: string } | null;
}

/**
 * Whether the reaper keeps this session through its runner's silence instead of finalizing it: no task, a runner that
 * is there, and no stop on the record — a self-hosted runner's OFFLINE is its own sign-off, said on its way out; a
 * managed runner's OFFLINE is its manager's record of a proven stop, and the next generation resumes on the same
 * volume. A managed runner only silent is kept like any other: no stop recorded, no next generation issued.
 */
export function keptThroughRunnerSilence(session: { taskId: string | null; assignedRunner: KeptRunner | null | undefined }): boolean {
  const runner = session.assignedRunner;
  return session.taskId == null && !!runner && runner.status !== 'OFFLINE';
}

/**
 * Why a session's runner is away, beside `runnerUnreachable` on the session payloads (docs/runner-link-design.md §15.18):
 *
 *  - STOPPED: the runner stopped cleanly (a SIGTERM, `systemctl stop orbit-runner`). Its last beat said it was draining
 *    for a stop (`heartbeat_draining`, with no update phase: common/runner-self-update.ts runnerDrainIsStop, the
 *    "Runner stopping" rule), it released its leases and closed its link, and it has been silent since. Its process
 *    is gone, so nothing runs; its conversation is kept, and the runner resumes it when it starts again.
 *  - UNREACHABLE: any other silence. The runner may be running its turn on a machine the server cannot hear.
 *
 * The record is the one draining already writes, read with the runner's presence: no column of its own. A runner's
 * last beat is the one before it stopped, so its draining flag stands while it is away, and the stop's time is when it
 * was last present (runnerPresentAt). The next process's first heartbeat writes draining false, and a Welcome or a beat
 * makes the runner present again, either of which ends it. A runner that said OFFLINE itself signed off (its sessions
 * are reaped, keptThroughRunnerSilence), and one whose drain was for an update reads as before.
 */
export type RunnerAway = 'UNREACHABLE' | 'STOPPED';

/** The runner facts runnerAwayOf reads: its presence, its status, and what its last beat said of its drain. */
export interface AwayRunner extends RunnerBeats {
  status: string;
  heartbeatDraining?: boolean | null;
  selfUpdate?: unknown;
}

/** Whether the runner's last beat said it was draining for a stop (not an update), and it has not signed off. */
export function runnerDrainedForStop(runner: Pick<AwayRunner, 'status' | 'heartbeatDraining' | 'selfUpdate'>): boolean {
  return runner.status !== 'OFFLINE' && runner.heartbeatDraining === true
    && runnerDrainIsStop(sanitizeRunnerSelfUpdate(runner.selfUpdate));
}

/** Why the runner is away: null while it is online (runnerIsOnline), STOPPED after a clean stop, else UNREACHABLE. */
export function runnerAwayOf(runner: AwayRunner | null | undefined, now: number = Date.now()): RunnerAway | null {
  if (!runner || runnerIsOnline(runner, now)) return null;
  return runnerDrainedForStop(runner) ? 'STOPPED' : 'UNREACHABLE';
}
