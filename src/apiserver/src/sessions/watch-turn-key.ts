import { RUN_QUESTION_PREFIX } from './run-question';
import { LANDING_FIX_TURN_KEY_PREFIX } from './landing-fix-turn-key';
import { PULL_REQUEST_FIX_TURN_KEY_PREFIX } from './pull-request-fix-turn';
import { MERGE_QUEUE_TURN_KEY_PREFIX } from './merge-queue-turn';
import { REPLY_FILE_WAKE_TURN_PREFIX } from '../runner-api/reply-file-wake';
import { BadRequestException } from '@nestjs/common';
import { TASK_ACCEPTANCE_CLIENT_TURN_PREFIX } from '../tasks/executable-acceptance-round';

/**
 * The namespace the Watch delivery worker queues its wakes in: `watch:<watchId>:<generation>` for a
 * Match, and `watch:<watchId>:expired` / `:revoked` / `:unresolvable` for a watch that ended unmatched
 * (docs/watch-contract.md §6; the keys themselves are written by watch-delivery.service.ts).
 */
export const WATCH_TURN_KEY_PREFIX = 'watch:';

/**
 * The namespace the platform hands a session request's outcome back in (sessions/session-request.ts,
 * docs/session-request-reply-contract.md §4.2). Spelled here, not imported from there, for the reason
 * the guard below lives here: every door imports this file, and it must not drag the request module in.
 */
export const SESSION_REPLY_TURN_KEY_PREFIX = 'session-reply:';

/**
 * The namespace the auto-retry sweep re-sends a failed message under (sessions/auto-retry.service.ts).
 * A re-send of another session's message keeps its sender, and is the platform's re-send rather than
 * a message that session sent again (docs/session-request-reply-contract.md §2.1). Reserved so that a
 * turn under it is always the platform's own re-send, as a turn under the two prefixes above is always
 * the platform's own delivery.
 */
export const AUTO_RETRY_TURN_KEY_PREFIX = 'auto-retry:';

/**
 * The part of the re-send namespace a re-send of Orbit's own words is written under: the sweep's and the
 * failure card's Retry alike, when the message they re-send is one the control plane wrote (a fact told
 * to a coordinator, a watch's wake, a task run's brief, the opening of a session the platform opened —
 * orbit-message.ts `orbitMessageOf`). Counted by `isOrbitAuthoredTurn`, so the re-send is Orbit's where
 * the message it re-sends was: on the session row (`lastUserFromOrbit`) and on the queue
 * (`authoredByOrbit`). A re-send of the owner's own words stays under the bare prefix above, and is
 * still the owner's (docs/session-list-projects-design.md §3.5). Inside the reserved prefix, so no
 * caller can take it.
 */
export const AUTO_RETRY_ORBIT_TURN_KEY_PREFIX = `${AUTO_RETRY_TURN_KEY_PREFIX}orbit:`;

/**
 * The sweep's key for a re-send of Orbit's words: it names the turn it re-sends (`from:<turnId>:`),
 * so the re-send is drawn as the card that turn was (sessions/turn-cards.ts) instead of as its block.
 * The failure card's Retry names it already (`retry-message:<turnId>`, auto-retry.service.ts).
 */
export function orbitResendTurnKey(sourceTurnId: string | null, nonce: string): string {
  return sourceTurnId
    ? `${AUTO_RETRY_ORBIT_TURN_KEY_PREFIX}from:${sourceTurnId}:${nonce}`
    : `${AUTO_RETRY_ORBIT_TURN_KEY_PREFIX}${nonce}`;
}

/** The turn an Orbit re-send re-sends, by either key that names it; null for every other key. */
export function orbitResendSourceTurnId(clientTurnId: string | null | undefined): string | null {
  if (!clientTurnId?.startsWith(AUTO_RETRY_ORBIT_TURN_KEY_PREFIX)) return null;
  return /^(?:from|retry-message):([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})(?::|$)/i
    .exec(clientTurnId.slice(AUTO_RETRY_ORBIT_TURN_KEY_PREFIX.length))?.[1] ?? null;
}

/**
 * The three namespaces a confirmation request's review is carried in
 * (docs/owner-confirmation-review-contract.md §10 G6, tasks/owner-confirmation-review-turn.ts): the
 * request handed to its reviewer, the reviewer's return handed to the run, and the owner's answers
 * handed back to the reviewer. Each key is derived from the row it carries, so a caller who took one
 * would stand between that row and its only delivery. Spelled here for the reason the reply prefix
 * is.
 */
export const OWNER_CONFIRMATION_REVIEW_TURN_KEY_PREFIX = 'owner-confirmation-review:v1:';
export const CONFIRMATION_RETURN_TURN_KEY_PREFIX = 'confirmation-return:v1:';
export const OWNER_CONFIRMATION_ANSWERS_TURN_KEY_PREFIX = 'owner-confirmation-answers:v1:';

/**
 * The namespace an evidence revision of a task filed outside any project is handed to the session
 * that dispatched it in, for that session to decide (tasks/evidence-review.ts). Keyed by the evidence
 * row, for the reason the three above are.
 */
export const EVIDENCE_REVIEW_TURN_KEY_PREFIX = 'evidence-review:v1:';

/**
 * The namespace a SEND_BACK decision's note is handed to the run that submitted the decided
 * revision in (tasks/evidence-review.ts `evidenceSendBackTurnId`). Keyed by the decision row, for
 * the reason the review keys are: a caller naming one names a decision by id, and takes the only
 * delivery the note ever gets.
 */
export const EVIDENCE_SEND_BACK_TURN_KEY_PREFIX = 'evidence-send-back:v1:';

/**
 * The namespace a standalone task's failure (outside any project) is handed to the session that
 * created the task in (tasks/task-failure-to-creator.ts). Keyed by failure kind and source row id,
 * so a caller naming one would take that failure's only delivery.
 */
export const TASK_FAILURE_TURN_KEY_PREFIX = 'task-failure:v1:';

/**
 * The namespace an exception item is handed to its coordinator in (projects/project-open-item.ts
 * `openItemTurnId`), and the item is read back off the key wherever the turn is drawn — the card on
 * the queue and on the echo (sessions/turn-cards.ts). A caller naming a key in it names an item by id.
 * Spelled here for the reason the reply prefix is.
 */
export const OPEN_ITEM_TURN_KEY_PREFIX = 'open-item:v1:';

/**
 * The namespace the programs a task run's acceptance command calls, missing on its runner, are told to the
 * conversation coordinating the task in (tasks/acceptance-preflight.ts). Keyed by the run, so a caller naming one
 * would take that run's only delivery.
 */
export const ACCEPTANCE_PREFLIGHT_TURN_KEY_PREFIX = 'acceptance-preflight:v1:';

/** The landing-fix namespace (§12.5 W6), spelled in `landing-fix-turn-key.ts` and reserved here with the rest. */
export { LANDING_FIX_TURN_KEY_PREFIX };

/** Every prefix a caller's own `clientTurnId` may not start with. */
const RESERVED_TURN_KEY_PREFIXES = [
  RUN_QUESTION_PREFIX,
  'run-notify:v1:',
  WATCH_TURN_KEY_PREFIX,
  SESSION_REPLY_TURN_KEY_PREFIX,
  AUTO_RETRY_TURN_KEY_PREFIX,
  OWNER_CONFIRMATION_REVIEW_TURN_KEY_PREFIX,
  CONFIRMATION_RETURN_TURN_KEY_PREFIX,
  OWNER_CONFIRMATION_ANSWERS_TURN_KEY_PREFIX,
  EVIDENCE_REVIEW_TURN_KEY_PREFIX,
  EVIDENCE_SEND_BACK_TURN_KEY_PREFIX,
  TASK_FAILURE_TURN_KEY_PREFIX,
  ACCEPTANCE_PREFLIGHT_TURN_KEY_PREFIX,
  // A shell turn under it is delivered to the runner as the task's EXECUTABLE acceptance command
  // (`taskAcceptance`), which the runner executes itself even where a person's `!` shell is refused
  // (DeepSeek Harness, P5), and whose exit code is judged against the task. Only the server queues one.
  TASK_ACCEPTANCE_CLIENT_TURN_PREFIX,
  OPEN_ITEM_TURN_KEY_PREFIX,
  // Its turn revives a session that ended because its task was done; a caller naming it would buy that.
  LANDING_FIX_TURN_KEY_PREFIX,
  // Its turn's end merges the session again (docs/design/protected-branch-landing.md §4.6, D5); only the server queues one.
  PULL_REQUEST_FIX_TURN_KEY_PREFIX,
  // Keyed by the merge whose result it tells, once (projects/landing-hold-line.service.ts).
  MERGE_QUEUE_TURN_KEY_PREFIX,
  // Its turn is drawn as Orbit's, and a reply is corrected once by its key (runner-api/reply-file-wake.ts).
  REPLY_FILE_WAKE_TURN_PREFIX,
] as const;

/**
 * Refuse a caller-supplied `clientTurnId` that reaches into the wake namespace — or into the one the
 * outcomes of session requests are handed back in, for the same reason: a reply turn coalesces the
 * outcomes that arrive while it is queued by finding the asker's queued turn under that prefix, so a
 * message queued under it would be taken for one, and outcomes filed onto it would be delivered as
 * whatever its author wrote.
 *
 * `clientTurnId` is the caller's own choice at every door onto a session, and `conversation_turn` has
 * UNIQUE (session_id, client_turn_id) — the same uniqueness that makes a redelivered wake collapse onto
 * the turn already queued instead of waking the observer twice. So a client that queues an ordinary
 * message under a key the worker is about to write takes that key: the wake can no longer be queued
 * under it, and its delivery becomes a `WAKE_KEY_TAKEN` dead letter (watch-delivery.service.ts). The
 * observer is never woken, and the message doing it need not be hostile — an agent repeating a key it
 * read out of a transcript is enough.
 *
 * Refused at the door, and refused rather than quietly rewritten: a caller whose idempotency key came
 * back changed could not retry under the key it chose, which is the one thing the key is for.
 *
 * Doors only. The worker reaches `SessionsService.createTurn` directly and must keep writing these keys,
 * so this cannot move down into the service — that would refuse the wakes themselves.
 */
export function assertClientTurnIdNotReserved(clientTurnId: string | undefined | null): void {
  const reserved = RESERVED_TURN_KEY_PREFIXES.find((prefix) => clientTurnId?.startsWith(prefix));
  if (reserved === WATCH_TURN_KEY_PREFIX) {
    throw new BadRequestException(
      `clientTurnId must not start with "${WATCH_TURN_KEY_PREFIX}" — that prefix is reserved for the Watch wakes the server queues itself (docs/watch-contract.md §6). Choose your own key, such as a UUID.`,
    );
  }
  if (reserved === SESSION_REPLY_TURN_KEY_PREFIX) {
    throw new BadRequestException(
      `clientTurnId must not start with "${SESSION_REPLY_TURN_KEY_PREFIX}" — that prefix is reserved for the replies to session requests the server hands back itself (docs/session-request-reply-contract.md §4.2). Choose your own key, such as a UUID.`,
    );
  }
  if (reserved === AUTO_RETRY_TURN_KEY_PREFIX) {
    throw new BadRequestException(
      `clientTurnId must not start with "${AUTO_RETRY_TURN_KEY_PREFIX}" — that prefix is reserved for the messages the server re-sends itself after a failed turn (docs/session-request-reply-contract.md §2.1). Choose your own key, such as a UUID.`,
    );
  }
  if (reserved === TASK_ACCEPTANCE_CLIENT_TURN_PREFIX) {
    throw new BadRequestException(
      `clientTurnId must not start with "${TASK_ACCEPTANCE_CLIENT_TURN_PREFIX}" — that prefix is reserved for the EXECUTABLE acceptance rounds the server queues itself (docs/task-completion-criteria.md). Choose your own key, such as a UUID.`,
    );
  }
  if (reserved === OPEN_ITEM_TURN_KEY_PREFIX) {
    throw new BadRequestException(
      `clientTurnId must not start with "${OPEN_ITEM_TURN_KEY_PREFIX}" — that prefix is reserved for the exception items the server hands to a project's coordinator itself, each read back off its key. Choose your own key, such as a UUID.`,
    );
  }
  if (reserved === LANDING_FIX_TURN_KEY_PREFIX) {
    throw new BadRequestException(
      `clientTurnId must not start with "${LANDING_FIX_TURN_KEY_PREFIX}" — that prefix is reserved for the failed landings the server hands to a task's own work session itself (docs/project-integration-line-contract.md §12.5 W6). Choose your own key, such as a UUID.`,
    );
  }
  if (reserved === REPLY_FILE_WAKE_TURN_PREFIX) {
    throw new BadRequestException(
      `clientTurnId must not start with "${REPLY_FILE_WAKE_TURN_PREFIX}" — that prefix is reserved for the turns the server queues itself when a reply links a file its runner could not attach. Choose your own key, such as a UUID.`,
    );
  }
  if (reserved === TASK_FAILURE_TURN_KEY_PREFIX) {
    throw new BadRequestException(
      `clientTurnId must not start with "${TASK_FAILURE_TURN_KEY_PREFIX}" — that prefix is reserved for the standalone task failures the server hands to the session that created a task itself. Choose your own key, such as a UUID.`,
    );
  }
  if (reserved) {
    throw new BadRequestException(
      `clientTurnId must not start with "${reserved}" — that prefix is reserved for the confirmation and evidence reviews the server delivers itself (docs/owner-confirmation-review-contract.md §10 G6, docs/task-completion-criteria.md). Choose your own key, such as a UUID.`,
    );
  }
}
