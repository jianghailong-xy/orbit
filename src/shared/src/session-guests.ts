/**
 * Session guests (docs/session-guests-design.md): the owner of a session invites other Orbit accounts by email to
 * reply in it, and each guest's messages are turns of the owner's own session, sent as external sender ORBIT_GUEST.
 */

import type { SessionHoldReason, SessionPhase, SessionTurnOutcome, SessionWaitingOn } from './session-phase';
import type { SessionFailureReason } from './sessionFailureReason';
import type { ExternalMessageFrom } from './session-message';
import type { SessionActivity } from './task-run-reason';
import type { TurnTranslation } from './translation';

/** One person who can reply, as the owner's `GET /sessions/:id/guests` lists them. */
export interface SessionGuestPerson {
  userId: string;
  name: string;
  email: string;
  addedAt: string;
  /** The guest's messages to this session since midnight UTC. */
  messagesToday: number;
  /** Whether the guest has opened the session at least once. */
  opened: boolean;
  /** When the invitation email to this person for this session was sent; null while unsent, or never sent. */
  emailSentAt: string | null;
}

/**
 * Someone the owner has invited before, to any of their sessions, as `GET /sessions/:id/guests/suggestions` offers
 * them to the email field of People who can reply (board docs/mocks/share-links/14-guest-suggestions).
 */
export interface SessionGuestSuggestion {
  name: string;
  email: string;
  /** The owner's latest invitation of this person, to any session. */
  lastInvitedAt: string;
}

/**
 * What the guest page's root (`GET /guest-sessions/:id`) and its following read (`GET /guest-sessions/:id/events?after=`)
 * say of the owner's limits, for the guest composer's one read-only line (project 3504qZwKVUy7ccEQYo3HR, D3): the
 * session's permission mode, the same value the owner's session carries (`default`, `acceptEdits`, `auto`, `plan`,
 * ...), which the client says in words. Never the model, account, provider or cost. Absent from an older server.
 */
export interface GuestSessionLimits {
  permissionMode?: string | null;
}

/** One row of the guest's Shared with me (`GET /guest-sessions`). */
export interface GuestSessionSummary {
  id: string;
  title: string;
  ownerName: string;
  status: string;
  sessionState: string;
  lifecycleState: string;
  /** What the session is doing beyond its status (SessionActivity); absent from an older server. */
  activity?: SessionActivity | null;
  /** The three-state field and the facts beside it (session-phase.ts, contracts/session-state.contract.json).
   *  Absent from an older control plane. */
  phase?: SessionPhase;
  released?: boolean;
  lastTurnOutcome?: SessionTurnOutcome | null;
  waitingOn?: SessionWaitingOn | null;
  holdReason?: SessionHoldReason | null;
  endReason?: string | null;
  workFinished?: boolean;
  /** The failure the session's row carries (sessionFailureReason): its class, code, the provider's words and whether
   *  a retry is offered; null when it carries none. Absent from an older control plane. */
  failureReason?: SessionFailureReason | null;
  /** Runner-hosted jobs and shells still running, the other input of the Background mark (SessionBackgroundFields);
   *  absent from an older server. */
  runningBgCount?: number;
  addedAt: string;
  lastTurnAt: string | null;
}

/**
 * A message waiting to be delivered, as the guest door lists it beside the transcript (`queued` on
 * `GET /guest-sessions/:id`, its `events?after=` answer and its stream's `head` frames): until a runner takes it
 * there is no transcript event to show, and a session whose opening is still queued would otherwise open blank.
 * Only words someone sent: the owner's, or an outsider's other than a guest (`externalSender`). Nothing Orbit wrote,
 * no `!` command, no message still being translated and no delivery that failed. A public link lists none. No
 * guest's message is listed: until it is delivered it is that guest's alone (they read it from their own list,
 * `GuestQueuedTurn`), and the head is the same for every guest.
 */
export interface GuestQueuedMessage {
  /** The id the runner's echo will carry: the message leaves the list once that echo is in the transcript. */
  turnId: string;
  content: string;
  createdAt: string;
  attachments: Array<{ id: string; mimeType: string }>;
  /** Who sent it when the owner did not, as the echo's `externalSender` will say. */
  externalSender?: ExternalMessageFrom;
  /** The owner's message as translated for the agent (DONE or SENT_AS_WRITTEN only), as the echo carries it. */
  translation?: TurnTranslation;
}

/**
 * One of the caller's own messages to a session they are a guest of, not delivered yet, as
 * `GET /guest-sessions/:id/turns` lists them: queued (PENDING) or held for its translation (HELD), oldest first. The
 * fields are those of the owner's queue (`GET /sessions/:id/turns`) for the same row. Only the calling guest's own
 * messages are listed: the owner's, another guest's and a link's visitor's never are.
 */
export interface GuestQueuedTurn {
  turnId: string;
  /** A message waiting its turn, or one on its way into the turn running now. */
  kind: 'message' | 'steer';
  /** What the agent will be given: the translation once there is one, otherwise what the guest typed. */
  content: string;
  /** The guest's own images on the message, served by `GET /guest-sessions/:id/attachments/:attachmentId`. */
  attachments: { id: string; mimeType: string }[];
  /** Present when the message is or was translated. TRANSLATING or FAILED means it is held, not delivered, and
   *  FAILED is what Retry (`POST …/turns/:turnId/translation/retry`) and Send as written
   *  (`POST …/turns/:turnId/translation/send-as-written`) act on. */
  translation?: TurnTranslation;
  createdAt: string;
}

/**
 * The frame the guest's stream (`GET /guest-sessions/:id/stream`) sends when the caller's own list
 * (`GET /guest-sessions/:id/turns`) has changed: `{ seq: 0, type: 'guest_turns_changed', payload: {} }`. It carries
 * nothing; the guest page reads its list again. Only a stream whose own list changed is sent it: another guest's
 * stream is not, and a link's stream never is. Read the list once the stream has opened (after its first `head`),
 * and again on each of these.
 */
export const GUEST_TURNS_CHANGED_FRAME = 'guest_turns_changed';
