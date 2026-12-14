import type { SessionTurnIntent } from '@orbit/shared';

/** Composer default only. The POST always carries this explicit value and placement still comes
 * exclusively from the server's row-locked receipt. While a message already waits for the next
 * turn, a new one joins it there: steering it into the current turn would jump the queue.
 *
 * A turn that is starting — accepted, not yet running (`turnStarting`) — defaults the same as one
 * that runs: a message sent a moment after the one that opens a turn belongs to that turn. The
 * server has no turn to take it into yet and refuses it, so it is re-filed for the next turn and
 * the composer sends it into the turn once that turn runs (`steerWhenStarted`). */
export function defaultSessionTurnIntent(input: {
  live: boolean;
  status: string | null;
  numTurns: number;
  nextTurnQueued?: boolean;
  turnStarting?: boolean;
}): SessionTurnIntent {
  return input.live
    && !input.nextTurnQueued
    && (input.status === 'RUNNING' || (input.status === 'PENDING' && input.numTurns === 0) || !!input.turnStarting)
    ? 'CURRENT_WORK'
    : 'NEXT_TURN';
}
