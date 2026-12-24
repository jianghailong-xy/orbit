import { ConflictException, ForbiddenException, NotFoundException } from '@nestjs/common';
import { Prisma, type PrismaClient } from '@prisma/client';
import { RUNNER_DISK_BELOW_FLOOR } from '../common/runner-disk-gate';
import { RUNNER_DISK_BUSY } from '../common/runner-disk-pressure-gate';
import { queuedGateLateral } from './queued-gate';
import { sessionTurnStateSql } from './session-turn-state';

/**
 * Start anyway: a person lets a session that Keep Free holds (queuedReason disk_below_floor) start on its runner's
 * full disk. The waiver is `session.disk_floor_waived_at`; the claim's disk gate (common/runner-disk-gate.ts) skips a
 * session with it set, and since that gate only holds a session's first run, the waiver is spent once that run starts.
 * It lifts nothing else: a full runner, an offline or updating one, or a clone not ready still holds the session, and
 * the list then names that gate instead.
 *
 * People only, as Run now is (run-now.ts): the door refuses a personal access token (@PatForbidden('OWNER_INTERACTIVE'))
 * and a request carrying an acting session, so an agent cannot fill a disk its
 * owner set a floor on.
 */
export const START_ANYWAY_REFUSED = 'START_ANYWAY_REFUSED';
export const START_ANYWAY_OWNER_CHANNEL_ONLY = 'START_ANYWAY_OWNER_CHANNEL_ONLY';

export interface StartAnywayResult {
  ok: true;
  /** True when the session was already waived: a second press changes nothing. */
  alreadyWaived: boolean;
  /** The runner the claim is woken on. */
  runnerId: string;
}

/** A request carrying an acting session is refused before anything is read. */
export function refuseStartAnywayForSession(actingSessionId: string | null): void {
  if (actingSessionId !== null) {
    throw new ForbiddenException({
      code: START_ANYWAY_OWNER_CHANNEL_ONLY,
      message: 'Start anyway is pressed by a person in the app; a request on a session\'s behalf cannot start a session below its runner\'s Keep Free floor.',
    });
  }
}

/**
 * The waiver for session `sessionId` of `ownerId`, or the refusal that says why not, in the caller's transaction,
 * which holds the session row. Wakes nothing: the caller does, after the commit.
 */
export async function grantStartAnyway(
  prisma: PrismaClient | Prisma.TransactionClient,
  ownerId: string,
  sessionId: string,
): Promise<StartAnywayResult> {
  const [row] = await prisma.$queryRaw<Array<{
    turnState: string | null;
    runnerId: string | null;
    startedAt: Date | null;
    waivedAt: Date | null;
    reason: string | null;
  }>>(Prisma.sql`
    SELECT ${sessionTurnStateSql('s')} AS "turnState", s.assigned_runner_id AS "runnerId",
           s.started_at AS "startedAt", s.disk_floor_waived_at AS "waivedAt", q.reason
      FROM session s
      LEFT JOIN runner r ON r.id = s.assigned_runner_id
      LEFT JOIN LATERAL (${queuedGateLateral()}) q ON true
     WHERE s.id = ${sessionId}::uuid AND s.owner_id = ${ownerId}::uuid AND s.deleted_at IS NULL AND s.kind = 'CONVERSATION'
  `);
  if (!row) throw new NotFoundException('session not found');
  // A second press, or one from another device, before the claim took it: the same answer, nothing written.
  if (row.waivedAt && !row.startedAt && row.turnState === 'QUEUED' && row.runnerId) {
    return { ok: true, alreadyWaived: true, runnerId: row.runnerId };
  }
  if (
    row.turnState !== 'QUEUED' ||
    (row.reason !== RUNNER_DISK_BELOW_FLOOR && row.reason !== RUNNER_DISK_BUSY) ||
    !row.runnerId
  ) {
    throw new ConflictException({
      code: START_ANYWAY_REFUSED,
      queuedReason: row.reason ?? null,
      message: 'This session is not waiting for disk space.',
    });
  }
  await prisma.$executeRaw(Prisma.sql`
    UPDATE session SET disk_floor_waived_at = now(), updated_at = now()
     WHERE id = ${sessionId}::uuid AND started_at IS NULL AND disk_floor_waived_at IS NULL
  `);
  return { ok: true, alreadyWaived: false, runnerId: row.runnerId };
}
