import { IsString, MaxLength, MinLength } from 'class-validator';

/**
 * Waking a session to fix a reply whose files the person cannot open.
 *
 * A reply links the files it means the person to see, and the runner attaches each one it may read
 * (runner-go reply_attachments.go). One it may not — outside the session's working directory and
 * uploads directory, or not there at all — stays a path no client can open, and until now the agent
 * learned so only at the start of its next turn: the person had to send another message to see the
 * picture. So the runner asks for this turn before it reports the reply's turn complete, and the
 * completion finds it queued: the session stays RUNNING and the same engine reads it next.
 *
 * The turn's words are the runner's, which alone knows which links it left and which directories
 * work. They are nobody's message: the key is in a namespace only this door writes
 * (sessions/orbit-authored-turn.ts), so every client draws the turn as Orbit's.
 *
 * Keyed by the turn whose reply it corrects, `reply-file-wake:v1:<turn id>`: a reply is corrected
 * once however often the request is sent, and the turn that answers a correction is never corrected
 * in turn ({@link isReplyFileWakeTurn} at the door), so an agent that links a second file it cannot
 * attach ends its turn with the line the runner wrote under it rather than waking itself again.
 */
export const REPLY_FILE_WAKE_TURN_PREFIX = 'reply-file-wake:v1:';

export function isReplyFileWakeTurn(clientTurnId: string | null | undefined): boolean {
  return typeof clientTurnId === 'string' && clientTurnId.startsWith(REPLY_FILE_WAKE_TURN_PREFIX);
}

export function replyFileWakeTurnId(turnId: string): string {
  return `${REPLY_FILE_WAKE_TURN_PREFIX}${turnId}`;
}

/** One request, as the runner sends it (runner-go `Transport.replyFileWake`). */
export class ReplyFileWakeDto {
  /**
   * The turn whose reply linked the files: the one the runner is about to report complete, by the public id the
   * inbox handed it out under. The door decodes it (`PublicIdPipe.forFields`), after this is validated.
   */
  @IsString()
  @MinLength(1)
  @MaxLength(64)
  turnId!: string;

  /** What the agent is told: which links were left as written, and where a file has to be for a reply to carry it. */
  @IsString()
  @MinLength(1)
  @MaxLength(8_000)
  message!: string;
}

/**
 * What the control plane did with the request: queued the turn (ENQUEUED), or nothing (DROPPED) —
 * the session has ended, the turn named is not one of its turns, or it is itself a correction.
 * Neither is retried; after DROPPED the runner tells the agent at its next turn, as it always has.
 */
export interface ReplyFileWakeReceipt {
  outcome: 'ENQUEUED' | 'DROPPED';
  turnId?: string;
}
