import { AGY_HOOKS_TRUST_TOOL_NAME, RUNNER_RESTART_INTERRUPT_REASON, RUNNER_UPDATE_INTERRUPT_REASON } from '@orbit/shared';
import type { PrismaService } from '../prisma/prisma.service';

/** The interrupt reasons a runner stop writes: its turns wait for the runner to come back, not for an engine. */
const RUNNER_STOP_REASONS = [RUNNER_RESTART_INTERRUPT_REASON, RUNNER_UPDATE_INTERRUPT_REASON];

/** What the clock reads: the session's own activity clock, and the newest runner-stop cut of a turn still unanswered. */
export interface RuntimeStartupFacts {
  lastTurnAt: Date | null;
  /** The cut's interrupt event, when it was received, and its turn's latest delivery. */
  cut: { at: Date; turnDeliveredAt: Date | null } | null;
  /**
   * The session's current turn of work (the earliest message or shell turn not yet answered): its status and when
   * the runner last fetched it. Null with no such turn; absent where a caller reads only the cut.
   */
  turn?: { status: string; deliveredAt: Date | null } | null;
  /** The session's newest hooks trust card (sessions/agy-hook-trust.ts). Null or absent with none. */
  trustCard?: { status: string; decidedAt: Date | null } | null;
}

/**
 * The instant the reaper's "runtime not initialized" watchdog counts from, or null while it must not
 * count at all (task 34wNtnf94bNWNz0bmcieV).
 *
 * The watchdog measures a RUNNING session whose dynamic runtime never reported its id from
 * `lastTurnAt`. A turn a runner restart or the owner's Update Now cut (interrupt `runner_restart` /
 * `runner_update`) waits for the runner to come back, which can take minutes, and nothing moves
 * `lastTurnAt` meanwhile: counted that way the downtime alone would fail the run. So:
 *  - cut and not delivered since: the turn waits for its runner. No clock. A runner that never
 *    comes back is the offline branch's (RUNNER_REAP_AFTER_MS), which runs before this one.
 *  - re-delivered after the cut: the clock starts at that delivery, as a fresh start would.
 *  - no such cut: `lastTurnAt`, as before.
 */
export function runtimeStartupClock(facts: RuntimeStartupFacts): number | null {
  const last = facts.lastTurnAt?.getTime() ?? 0;
  if (!facts.cut) return last;
  const delivered = facts.cut.turnDeliveredAt?.getTime();
  if (delivered === undefined || delivered <= facts.cut.at.getTime()) return null;
  return Math.max(last, delivered);
}

/**
 * What the watchdog is waiting for, and since when, or null while it must not count at all.
 *
 * A runner prepares the session's checkout before it fetches the turn, and an engine that is started
 * with its first message (OpenCode, Antigravity, ...) cannot report an id before that fetch. So the
 * engine's start-up is counted only from the turn's delivery, the later of it and the runtimeStartupClock:
 *  - `checkout`: the current turn has not been handed to the runner. The runner is still preparing
 *    the checkout and no engine has been started; counted from the claim (`lastTurnAt`).
 *  - `engine`: the turn was delivered (or there is no turn to wait for, as before) and the engine's
 *    id has still not come. A turn held on a hooks trust card (runner-go antigravity_acp_trust.go) has
 *    no engine until its owner answers: no clock while the card waits, and a fresh start from the answer.
 */
export function runtimeStartupStage(facts: RuntimeStartupFacts): { stage: 'checkout' | 'engine'; from: number } | null {
  const from = runtimeStartupClock(facts);
  if (from === null) return null;
  const turn = facts.turn;
  if (!turn) return { stage: 'engine', from };
  if (turn.status !== 'IN_FLIGHT' || !turn.deliveredAt) return { stage: 'checkout', from };
  if (facts.trustCard?.status === 'PENDING') return null;
  return { stage: 'engine', from: Math.max(from, turn.deliveredAt.getTime(), facts.trustCard?.decidedAt?.getTime() ?? 0) };
}

/** Read RuntimeStartupFacts for one session: up to four indexed lookups, made only once its grace has run out. */
export async function readRuntimeStartupFacts(
  prisma: Pick<PrismaService, 'runEvent' | 'conversationTurn' | 'approval'>,
  sessionId: string,
  lastTurnAt: Date | null,
): Promise<RuntimeStartupFacts> {
  const cuts = await prisma.runEvent.findMany({
    where: {
      sessionId,
      type: 'interrupt',
      turnId: { not: null },
      OR: RUNNER_STOP_REASONS.map((reason) => ({ payload: { path: ['reason'], equals: reason } })),
    },
    orderBy: { seq: 'desc' },
    take: 1,
    select: { turnId: true, createdAt: true, ingestedAt: true },
  });
  const current = await prisma.conversationTurn.findFirst({
    where: { sessionId, kind: { in: ['message', 'shell'] }, status: { in: ['PENDING', 'IN_FLIGHT'] } },
    orderBy: { seq: 'asc' },
    select: { status: true, deliveredAt: true },
  });
  // Asked only of a turn the runner has, as no other can be held on one. A card whose turn ended is no longer PENDING
  // (sessions/abandoned-approvals.ts), and an answer to an earlier turn's is older than this turn's delivery.
  const trustCard = current?.deliveredAt
    ? await prisma.approval.findFirst({
        where: { sessionId, toolName: AGY_HOOKS_TRUST_TOOL_NAME },
        orderBy: { createdAt: 'desc' },
        select: { status: true, decidedAt: true },
      })
    : null;
  const cut = cuts[0];
  if (!cut?.turnId) return { lastTurnAt, cut: null, turn: current, trustCard };
  const turn = await prisma.conversationTurn.findUnique({
    where: { id: cut.turnId },
    select: { answeredAt: true, deliveredAt: true },
  });
  // A cut turn that has since been answered is history: the run in flight now is another one.
  if (!turn || turn.answeredAt) return { lastTurnAt, cut: null, turn: current, trustCard };
  // The receive time, on the database's clock as delivered_at is; a historical row has only the runner's.
  return { lastTurnAt, cut: { at: cut.ingestedAt ?? cut.createdAt, turnDeliveredAt: turn.deliveredAt }, turn: current, trustCard };
}
