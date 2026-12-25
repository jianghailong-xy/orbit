import { Injectable, Logger, OnModuleDestroy, OnModuleInit, Optional } from '@nestjs/common';
import { WATCH_LIMITS } from '@orbit/shared';
import { Prisma, TaskStatus } from '@prisma/client';

import { PrismaService } from '../prisma/prisma.service';
import { ControlPlaneLeader } from '../realtime/control-plane-leader';
import { hasPendingWakeSource } from '../sessions/session-request';
import { isParked, TURN_STATE_SELECT } from '../sessions/session-turn-state';
import { SessionNotSendable, SessionsService } from '../sessions/sessions.service';
import { queueDueAcceptanceRetries } from './acceptance-retry';
import { TASK_ACCEPTANCE_CLIENT_TURN_PREFIX } from './executable-acceptance-round';

/**
 * EXECUTABLE acceptance waits until the run has no pending work (acceptance plan T5).
 *
 * `runnerApi.turnComplete` queues no acceptance round while something will still wake the session
 * (`hasPendingWakeSource`). This module is the other half: the round that completion held back is queued once that
 * last wait has ended. A wait that ends by opening a turn needs nothing from here — that turn's completion queues the
 * round. Everything else does, and comes here:
 *
 *   * the event ingest that empties `running_bg_jobs` (a job's terminal report), and the runner heartbeat's corrective
 *     set that empties it (runners/runner-executing-sets.ts), each calling `queueAcceptanceAfterLastWait` at once;
 *   * every other way the last wait ends without a turn — a watch that expires, is cancelled, revoked or cannot be
 *     resolved, a wake-up cancelled or superseded, a request or sandbox closed — swept by `AcceptanceAfterWaitSweep`
 *     every SWEEP_INTERVAL_MS. Those ends have a dozen writers; one sweep of the result is the one place none of them
 *     can be missed from.
 *
 * Exactly once: the round is keyed as turnComplete keys it (`taskAcceptanceClientTurnId` on the newest message turn),
 * so whichever of them gets there first writes the row and the rest find it.
 */

// A normal task starts OPEN and stays there while its run does the work. IN_PROGRESS exists only
// for the retry of a prior FAILED run. Neither is an assertion about completion, so both are valid
// inputs to the same mechanical EXECUTABLE evaluator; no actor has to write an interim status.
export const EXECUTABLE_ACCEPTANCE_PENDING_STATUSES: readonly TaskStatus[] = [
  TaskStatus.OPEN,
  TaskStatus.IN_PROGRESS,
];

export function awaitsExecutableAcceptance(status: TaskStatus): boolean {
  return EXECUTABLE_ACCEPTANCE_PENDING_STATUSES.includes(status);
}

export function taskAcceptanceClientTurnId(
  completedTurnId: string,
  expectedExitCode: number,
): string {
  // The expectation is part of the queued work's identity. If somebody edits it while the shell
  // is running, that old result must not be judged against the new declaration.
  return `${TASK_ACCEPTANCE_CLIENT_TURN_PREFIX}${completedTurnId}:${expectedExitCode}`;
}

/** The refusal under the lock: what was owed when it looked is not owed any more. */
class AcceptanceNoLongerOwed extends Error {}

/**
 * The round owed now, or null: the session is parked with its last turn ANSWERED, that turn is the newest message
 * and nothing was queued after it, its task still awaits EXECUTABLE acceptance, and nothing is left to wake it.
 */
async function owedRound(tx: Prisma.TransactionClient, sessionId: string) {
  const session = await tx.session.findUnique({
    where: { id: sessionId },
    select: {
      ...TURN_STATE_SELECT, ownerId: true, taskId: true, cancelRequestedAt: true, deletedAt: true,
      engineTurnActive: true, lastTurnOutcome: true, runningBgJobs: true, retryAt: true,
    },
  });
  if (
    !session?.taskId || !isParked(session) || session.cancelRequestedAt != null || session.deletedAt != null
    || session.engineTurnActive || session.lastTurnOutcome !== 'ANSWERED'
  ) return null;
  const task = await tx.task.findUnique({
    where: { id: session.taskId },
    select: { status: true, completionCriterion: true, acceptanceCommand: true, acceptanceExpectedExitCode: true },
  });
  if (
    !task || !awaitsExecutableAcceptance(task.status) || task.completionCriterion !== 'EXECUTABLE'
    || task.acceptanceCommand == null || task.acceptanceExpectedExitCode == null
  ) return null;
  const newest = await tx.conversationTurn.findFirst({
    where: { sessionId },
    orderBy: { seq: 'desc' },
    select: { id: true, kind: true, status: true },
  });
  if (newest?.kind !== 'message' || newest.status !== 'ANSWERED') return null;
  if (await hasPendingWakeSource(tx, { id: sessionId, runningBgJobs: session.runningBgJobs, retryAt: session.retryAt })) {
    return null;
  }
  return {
    ownerId: session.ownerId,
    clientTurnId: taskAcceptanceClientTurnId(newest.id, task.acceptanceExpectedExitCode),
    command: task.acceptanceCommand,
  };
}

/**
 * Queue the round a completion held back, if it is owed now. Read once for the key, then again under the Session lock
 * (createTurn's `coalesce`), where turnComplete takes its own decision, so a turn queued or a wait started meanwhile
 * refuses it. Best effort: a failure is logged and nothing else is undone. Answers whether a round was written.
 */
export async function queueAcceptanceAfterLastWait(
  deps: { prisma: PrismaService; sessions: SessionsService; logger: Pick<Logger, 'warn'> },
  sessionId: string,
): Promise<boolean> {
  try {
    const round = await owedRound(deps.prisma as unknown as Prisma.TransactionClient, sessionId);
    if (!round) return false;
    await deps.sessions.createTurn(
      round.ownerId,
      sessionId,
      { clientTurnId: round.clientTurnId, kind: 'shell', content: round.command },
      {
        coalesce: async (tx) => {
          const now = await owedRound(tx, sessionId);
          if (now?.clientTurnId !== round.clientTurnId || now.command !== round.command) throw new AcceptanceNoLongerOwed();
          return null;
        },
      },
    );
    return true;
  } catch (error) {
    if (error instanceof AcceptanceNoLongerOwed || error instanceof SessionNotSendable) return false;
    deps.logger.warn(`session ${sessionId}: the acceptance check owed once its last wait ended was not queued: ${
      error instanceof Error ? error.message : String(error)}`);
    return false;
  }
}

const SWEEP_INTERVAL_MS = 30_000;
/** Sessions looked at per sweep; the next one goes on from the last of them (`sweptThrough`). */
const SWEEP_BATCH = 100;
/**
 * How far back a parked run's last answer may be for the sweep to look at it, which keeps it off idle sessions from
 * long ago. The longest wait a run can set is a watch's longest TTL (a request's deadline has the same limit, a wake-up
 * loop runs 30 days at most); the day on top is for the sweep to come round after that wait ends. A watch can be
 * renewed past its first TTL, so a RESUME_SESSION watch written within the same time counts as the answer does.
 */
const SWEEP_LOOKBACK_SECONDS = WATCH_LIMITS.maxTtlSeconds + 86_400;

/**
 * The sweep half: every SWEEP_INTERVAL_MS, on the one apiserver process that runs the singleton sweeps, the parked
 * runs of EXECUTABLE tasks still awaiting acceptance whose newest turn is an answered message with nothing after it
 * and no running job or armed retry, each asked `queueAcceptanceAfterLastWait` — which reads the rest of
 * `hasPendingWakeSource` itself, under the lock.
 */
@Injectable()
export class AcceptanceAfterWaitSweep implements OnModuleInit, OnModuleDestroy {
  private readonly logger = new Logger('AcceptanceAfterWait');
  private timer?: ReturnType<typeof setInterval>;
  private retryTimer?: ReturnType<typeof setInterval>;
  private retrying = false;
  /**
   * The last session id the previous sweep looked at, or null to start from the first. A session that is not owed a
   * round keeps matching the sweep's filter, so sweeps that always started from the first would never get past a
   * full batch of those. In memory only: a restart or a new leader starts from the first again.
   */
  private sweptThrough: string | null = null;

  constructor(
    private readonly prisma: PrismaService,
    private readonly sessions: SessionsService,
    /** `@Optional()` for the specs that build this directly, which sweep whenever they ask. */
    @Optional() private readonly leader?: ControlPlaneLeader,
  ) {}

  onModuleInit(): void {
    this.timer = setInterval(() => void this.tick(), SWEEP_INTERVAL_MS);
    this.timer.unref();
    // The indexed due queue needs a finer clock than the last-wait scan.
    this.retryTimer = setInterval(() => {
      if (this.retrying || (this.leader && !this.leader.leads())) return;
      this.retrying = true;
      void queueDueAcceptanceRetries(this.prisma, this.sessions, this.logger)
        .catch((error) => this.logger.error(`Acceptance retry sweep failed: ${String(error)}`))
        .finally(() => { this.retrying = false; });
    }, 1_000);
    this.retryTimer.unref();
  }

  onModuleDestroy(): void {
    if (this.timer) clearInterval(this.timer);
    if (this.retryTimer) clearInterval(this.retryTimer);
  }

  /** Never rejects. */
  tick(): Promise<number> {
    if (this.leader && !this.leader.leads()) return Promise.resolve(0);
    return this.sweep().catch((error) => {
      this.logger.error(`sweep failed: ${error instanceof Error ? error.message : String(error)}`);
      return 0;
    });
  }

  /** The next batch of the matching sessions, by id; answers how many rounds it queued. `batch` is lowered by the spec. */
  async sweep(batch = SWEEP_BATCH): Promise<number> {
    const candidates = await this.prisma.$queryRaw<Array<{ id: string }>>`
      SELECT s.id::text AS id
        FROM "task" t
        JOIN "session" s ON s."task_id" = t.id
       WHERE t."completion_criterion" = 'EXECUTABLE'
         AND t."status" IN ('OPEN', 'IN_PROGRESS')
         AND t."acceptance_command" IS NOT NULL
         AND s."finished_at" IS NULL
         AND s."turn_state" IS NULL
         AND s."deleted_at" IS NULL
         AND s."cancel_requested_at" IS NULL
         AND s."engine_turn_active" = false
         AND s."last_turn_outcome" = 'ANSWERED'
         AND s."retry_at" IS NULL
         AND cardinality(s."running_bg_jobs") = 0
         AND (${this.sweptThrough}::uuid IS NULL OR s.id > ${this.sweptThrough}::uuid)
         AND EXISTS (
           SELECT 1 FROM "conversation_turn" n
            WHERE n."session_id" = s.id
              AND n."kind" = 'message'
              AND n."status" = 'ANSWERED'
              AND (n."answered_at" > now() - (${SWEEP_LOOKBACK_SECONDS} * interval '1 second')
                   OR EXISTS (SELECT 1 FROM "watch" w
                               WHERE w."observer_session_id" = s.id AND w."action" = 'RESUME_SESSION'
                                 AND w."updated_at" > now() - (${SWEEP_LOOKBACK_SECONDS} * interval '1 second')))
              AND NOT EXISTS (SELECT 1 FROM "conversation_turn" later
                               WHERE later."session_id" = s.id AND later."seq" > n."seq"))
       ORDER BY s.id
       LIMIT ${batch}`;
    // A short page reached the end: the next sweep starts from the first again.
    this.sweptThrough = candidates.length < batch ? null : candidates[candidates.length - 1].id;
    let queued = 0;
    for (const { id } of candidates) {
      if (await queueAcceptanceAfterLastWait({ prisma: this.prisma, sessions: this.sessions, logger: this.logger }, id)) queued += 1;
    }
    return queued;
  }
}
