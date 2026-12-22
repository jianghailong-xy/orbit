import { Prisma } from '@prisma/client';
import type { RunnerDrainWaiting } from '@orbit/shared';
import { seenSql, type WorkReader } from '../auth/work-visibility';
import type { PrismaService } from '../prisma/prisma.service';
import { type RunnerBeats, runnerIsOnline } from '../runners/runner-presence';
import { sessionTurnStateSql } from '../sessions/session-turn-state';
import { runnerDrainIsStop, sanitizeRunnerSelfUpdate } from './runner-self-update';
import { sessionHeldSql } from './session-release';

/**
 * What of the reader's waits on a runner's drain for a self-update (docs/runner-update-drain-design.md
 * §3.4, D3): the web's update indicator and the native attention item say it. Nothing is pushed for it: the owner
 * found a push per drain too loud (docs/mocks/runner-update-indicator).
 *
 * Counted while the runner's heartbeat says draining (PENDING is the turn state QUEUED, read through
 * sessions/session-turn-state.ts; held is `finished_at IS NULL`, through session_runner_held_idx):
 *   - a session: one PENDING on the runner that never ran a turn;
 *   - a message: a message turn still PENDING on one of its sessions — queued behind a running turn, a follow-up the
 *     runner holds for the update (holdFollowUpForUpdate) or one a drain-scoped claim took (both leave the turn
 *     undelivered: the runner's waitActive holds the inbox), or the message of a session waiting PENDING; and a
 *     session PENDING after earlier turns whose message is no such turn.
 */
function waitingSql(runnerId: Prisma.Sql, reader: WorkReader): Prisma.Sql {
  const queued = Prisma.sql`${sessionTurnStateSql('s')} IS NOT DISTINCT FROM 'QUEUED'`;
  return Prisma.sql`
    SELECT count(*) FILTER (WHERE ${queued} AND s.num_turns = 0)::int AS sessions,
           (COALESCE(sum(m.turns) FILTER (WHERE NOT (${queued} AND s.num_turns = 0)), 0)
            + count(*) FILTER (WHERE ${queued} AND s.num_turns > 0 AND m.turns = 0))::int AS messages
      FROM "session" s
      CROSS JOIN LATERAL (
        SELECT count(*)::int AS turns FROM "conversation_turn" t
         WHERE t.session_id = s.id AND t.status = 'PENDING' AND t.kind = 'message'
      ) m
     WHERE s.assigned_runner_id = ${runnerId}
       AND ${seenSql(reader, 'session', 's')}
       AND ${sessionHeldSql('s')}
       AND s.cancel_requested_at IS NULL
       AND s.deleted_at IS NULL`;
}

/** Each draining runner's waiting work that the reader sees, by runner id; runners with nothing waiting are left out. */
export async function drainWaitingOf(
  prisma: PrismaService,
  reader: WorkReader,
  runners: Array<{
    id: string;
    heartbeatDraining: boolean | null;
    selfUpdate: unknown;
    status?: string;
  } & RunnerBeats>,
  now: number = Date.now(),
): Promise<Map<string, RunnerDrainWaiting>> {
  // An offline runner's last beat may keep `heartbeat_draining = true` (read by `runnerAwayOf` as STOPPED
  // after a clean stop or managed sleep), so a runner that is no longer online is not draining.
  const drainingRunners = runners.filter(
    (r) => r.heartbeatDraining === true
      && (r.status === undefined || runnerIsOnline({ status: r.status, lastHeartbeatAt: r.lastHeartbeatAt, presence: r.presence }, now)),
  );
  const draining = drainingRunners.map((r) => r.id);
  // A drain that is not an update's is the runner's process stopping (docs/mocks/runner-stopping).
  const stopping = new Map(drainingRunners.map((r) => [r.id, runnerDrainIsStop(sanitizeRunnerSelfUpdate(r.selfUpdate))]));
  const waiting = new Map<string, RunnerDrainWaiting>();
  if (draining.length === 0) return waiting;
  const rows = await prisma.$queryRaw<Array<{ runnerId: string; sessions: number; messages: number }>>(Prisma.sql`
    SELECT r.id AS "runnerId", w.sessions, w.messages
      FROM unnest(${draining}::uuid[]) AS r(id)
      CROSS JOIN LATERAL (${waitingSql(Prisma.sql`r.id`, reader)}) w
     WHERE w.sessions + w.messages > 0`);
  for (const row of rows) {
    waiting.set(row.runnerId, { sessions: row.sessions, messages: row.messages, stopping: stopping.get(row.runnerId) ?? false });
  }
  return waiting;
}
