import { COORDINATOR_HANDOFF_PROMPT_HEAD } from '@orbit/shared';
import type { TurnTranslation } from '@orbit/shared';
import type { TurnCards } from '../api';
import { parseBackgroundWake } from './backgroundWake';
import { parseSubagentFinished } from './subagentFinished';

/** A user turn the API accepted but whose durable `user` event has not reached this tab yet.
 *
 *  The cards it is drawn as (`TurnCards`) are held beside its words, as the active snapshot carried
 *  them — read by the same function the runner's echo is read by — so the placeholder painted while
 *  the turn waits is drawn as the card the echo will replace it with: the shape the reader sees does
 *  not change when the echo lands. None on a turn the reader typed, whichever `source` recovered it. */
export interface AcceptedUserTurn extends TurnCards {
  key: string;
  sessionId: string;
  /** Local POST acknowledgements outlive stale REST reads; recovered rows follow active snapshots. */
  source: 'local' | 'activeSnapshot';
  /** Present for send/resume. A new session's lazily seeded opening turn has no id yet. */
  turnId?: string;
  /** The session's opening prompt, as the active snapshot listed it (`ActiveSessionTurn.opening`). */
  opening?: true;
  text: string;
  acceptedAt: string;
  attachments: { id: string; mime?: string; name?: string }[];
  /** Settings › Translation: the turn's translation, carried as the runner's echo will carry it. */
  translation?: TurnTranslation;
  /** Typed and sent, with no answer from the server yet (`sending`) or none that took it (`notSent`):
   *  the bubble stands in the transcript from the press on, so the words leave the composer at
   *  once (docs/mocks/composer-sending-bubble). No turn id yet — the server has not given one — so
   *  `afterSeq`, the transcript's newest seq at the press, is how its echo is recognised instead. A first
   *  message waiting for the free-model card's answer (`held`, board free-model-trial/01) has not been sent at all. */
  pending?: { state: 'sending' | 'notSent' | 'held'; reason?: string; afterSeq: number };
}

/** The `delivery` a pending send's bubble is drawn with (Transcript's UserBubble). */
export const PENDING_SEND_DELIVERY = { sending: 'sending', notSent: 'not_sent', held: 'held' } as const;

/** Every field of `TurnCards`, which the compiler holds this list to: a card added there cannot be
 *  left off the placeholder or the queued row, which carry what `turnCardsOf` picks. */
export const TURN_CARD_FIELDS = {
  openItemDelivery: true,
  ownerAnswer: true,
  coordinatorDelivery: true,
  taskStart: true,
  projectStarted: true,
  confirmationReviewRequest: true,
  confirmationReturn: true,
  confirmationAnswers: true,
  evidenceReview: true,
  evidenceSendBack: true,
  runQuestion: true,
  runNotice: true,
  taskFailure: true,
  sessionMessage: true,
  sessionReplies: true,
  repliedTo: true,
} satisfies Record<keyof TurnCards, true>;

/** The cards a row carries and nothing else of it, under the payload keys the echo stores them by. */
export function turnCardsOf(row: TurnCards): TurnCards {
  return Object.fromEntries(
    (Object.keys(TURN_CARD_FIELDS) as (keyof TurnCards)[])
      .filter((field) => row[field] !== undefined)
      .map((field) => [field, row[field]]),
  ) as TurnCards;
}

export interface UserTurnEvent {
  seq: number;
  type: string;
  payload: unknown;
  turnId?: string | null;
  ts?: string;
}

interface QueuedTurnLike {
  turnId: string;
  placement: 'steer' | 'queued';
  /** For a steer, the executable turn it was written into. */
  targetTurnId?: string;
  delivery?: 'failed' | 'unconfirmed';
  deliveryCode?: string;
  deliveryReason?: string;
  content?: string;
}

const terminalDeliveryForEvent = (event: UserTurnEvent): string | null => {
  if (event.type !== 'user_delivery') return null;
  const payload = event.payload as { delivery?: unknown; turnId?: unknown } | null;
  if (payload?.delivery !== 'failed' && payload?.delivery !== 'unconfirmed') return null;
  const turnId = typeof payload.turnId === 'string' ? payload.turnId : event.turnId;
  return typeof turnId === 'string' ? turnId : null;
};

/** Patch a server-owned terminal receipt onto the matching USER node without allocating a
 * runner event sequence or painting a second tail bubble. The synthetic USER_DELIVERY is appended
 * to the parser input, but it mutates the node indexed by turnId, so the bubble remains at the
 * authored USER's original position even when newer B/C turns follow it. Receipts with no USER
 * stay outside the transcript and are rendered once by the active-tail fallback. */
export function transcriptEventsWithDurableDeliveryReceipts<T extends QueuedTurnLike>(
  events: readonly UserTurnEvent[],
  receipts: readonly T[],
): UserTurnEvent[] {
  const userTurnIds = new Set(events.flatMap((event) =>
    event.type === 'user' && typeof event.turnId === 'string' ? [event.turnId] : []));
  const terminalTurnIds = new Set(events.flatMap((event) => {
    const turnId = terminalDeliveryForEvent(event);
    return turnId ? [turnId] : [];
  }));
  const patches = receipts.filter((receipt) =>
    receipt.delivery != null
    && userTurnIds.has(receipt.turnId)
    && !terminalTurnIds.has(receipt.turnId));
  if (patches.length === 0) return events as UserTurnEvent[];
  const maxSeq = events.reduce((max, event) => Math.max(max, event.seq), 0);
  return [
    ...events,
    ...patches.map((receipt, index): UserTurnEvent => ({
      seq: maxSeq + (index + 1) / (patches.length + 1),
      type: 'user_delivery',
      turnId: receipt.turnId,
      payload: {
        turnId: receipt.turnId,
        delivery: receipt.delivery,
        ...(receipt.deliveryCode ? { code: receipt.deliveryCode } : {}),
        ...(receipt.deliveryReason ? { reason: receipt.deliveryReason } : {}),
        source: 'durable-receipt',
      },
    })),
  ];
}

/** Whether the server-backed event that replaces this optimistic turn has arrived. */
export function acceptedUserTurnLanded(
  turn: AcceptedUserTurn,
  eventSessionId: string | null,
  events: readonly UserTurnEvent[],
): boolean {
  if (eventSessionId !== turn.sessionId) return false;
  // A pending send has no turn id to match. Its echo is the first user event after the press that
  // carries the same words — which also settles a send whose answer was lost (timed out) but which
  // the server did take: the real bubble replaces the "Not sent" one instead of standing beside it.
  if (turn.pending) {
    const { afterSeq } = turn.pending;
    return events.some((event) => {
      if (event.type !== 'user' || event.seq <= afterSeq) return false;
      const p = event.payload as { text?: unknown; translation?: { original?: unknown } } | null;
      return p?.text === turn.text || p?.translation?.original === turn.text;
    });
  }
  // Only the durable user event replaces the optimistic user bubble. The runner can attach the
  // turn id before it publishes that opening event, so a system/context event with the same id is
  // not sufficient proof and must not make a newly accepted local message flicker away.
  return events.some(
    (event) =>
      event.type === 'user' && (turn.turnId === undefined || event.turnId === turn.turnId),
  );
}

/** Build the transient event Transcript renders until acceptedUserTurnLanded becomes true. */
export function acceptedUserTurnEvent(
  turn: AcceptedUserTurn,
  seq: number,
): UserTurnEvent {
  return {
    seq,
    type: 'user',
    turnId: turn.turnId ?? turn.key,
    ts: turn.acceptedAt,
    payload: {
      text: turn.text,
      ...(turn.attachments.length ? { attachments: turn.attachments } : {}),
      ...(turn.translation ? { translation: turn.translation } : {}),
      ...(turn.pending
        ? {
            delivery: PENDING_SEND_DELIVERY[turn.pending.state],
            ...(turn.pending.reason ? { deliveryReason: turn.pending.reason } : {}),
          }
        : {}),
      // Beside the text, as the control plane records them on the runner's echo (readTurnCards,
      // turn-cards.ts): the words and the cards they are drawn as, one payload either way — so the
      // placeholder is drawn as the card, by the same parser, rather than as a bubble the card
      // replaces. Whoever built the row (`source`) the render is the same.
      ...turnCardsOf(turn),
    },
  };
}

/** What of a row on the queue its event is built from (WorkspaceView's `QueuedTurn`). */
interface QueuedTurnRow extends TurnCards {
  turnId: string;
  content: string;
  shell?: boolean;
  createdAt?: string;
  attachments?: { id: string; mimeType: string; name?: string }[];
  authoredByOrbit?: true;
  /** Settings › Translation: carried onto the event as the runner's echo will carry it. */
  translation?: TurnTranslation;
}

/** Whether the queue listed this turn with the block it will be delivered with rather than with
 *  words of its own (apiserver `isPlatformContentTurn`). Never another session's message, whatever
 *  its words look like: they are that session's. A reply or a review turn says so by the card it
 *  carries on a turn Orbit wrote — outcomes can also ride on a message somebody typed — and a wake by
 *  its block, which is all its row carries. */
function listedWithItsBlock(turn: QueuedTurnRow): boolean {
  if (turn.sessionMessage) return false;
  if (
    turn.authoredByOrbit
    && (turn.sessionReplies || turn.confirmationReviewRequest || turn.confirmationReturn
      || turn.evidenceReview || turn.runQuestion || turn.runNotice)
  ) {
    return true;
  }
  return parseBackgroundWake(turn.content) !== null || parseSubagentFinished(turn.content) !== null;
}

/**
 * The `user` event a row still on the queue is drawn from: the event its echo will be, so the
 * queued tail draws each turn by the transcript's own dispatch (Transcript `QueuedUserTurn`) and a
 * turn keeps its card when a runner takes it.
 *
 * Built like the placeholder above, less what the queue's own line says (QueuedTurnMeta): no `steer`
 * and no `delivery`, because how far the turn has got is that line's to say, and the same state drawn
 * inside the card as well would say it twice. Its seq places it nowhere — the row is drawn after the
 * transcript and is no event for ⌘F to land on, so none is stamped on it.
 *
 * A turn the control plane opened to hand over a block has no words of its own: the queue lists it
 * with that block, and the echo records all of it as the control plane's note, so it is the note here
 * too. A `!cmd` has no echo at all — the runner runs it as a Bash card — so it says it is one, and is
 * drawn as the command it will run.
 */
export function queuedTurnEvent(turn: QueuedTurnRow): UserTurnEvent {
  return {
    seq: 0,
    type: 'user',
    turnId: turn.turnId,
    ts: turn.createdAt,
    payload: {
      text: turn.content,
      ...(turn.attachments?.length
        ? { attachments: turn.attachments.map(({ id, mimeType, name }) => ({ id, mime: mimeType, ...(name ? { name } : {}) })) }
        : {}),
      ...(listedWithItsBlock(turn) ? { controlPlaneNote: turn.content } : {}),
      ...(turn.shell ? { shell: true } : {}),
      ...(turn.translation ? { translation: turn.translation } : {}),
      // That Orbit wrote it, as its echo will say (apiserver runner-api ingest `authoredByOrbit`).
      ...(turn.authoredByOrbit ? { authoredByOrbit: true } : {}),
      ...turnCardsOf(turn),
    },
  };
}

/**
 * Reconcile one successful `view=active` snapshot into the optimistic accepted-turn list.
 *
 * The snapshot may remove only rows recovered from an earlier active snapshot that already
 * existed when this request began. Local POST acknowledgements remain until
 * their matching durable user event or terminal boundary arrives: the API can observe that event
 * before this tab's SSE does, and an empty response must not cause a visible gap.
 *
 * The opening prompt this tab sent with the session has no turn id (`initial:<session>`). The server
 * lists the opening as the accepted head until the runner echoes it, so a snapshot carrying a row is
 * that same message under its id (`opening`), and the id-less copy gives way to it: one bubble, not
 * two. A server that does not list the opening returns nothing for it, and the local copy stays.
 * An opening held for its translation is listed as queued, not accepted (`openingQueued`): the queued
 * row draws it with its chip, so the id-less copy gives way to that row just the same.
 */
export function reconcileAcceptedUserTurnSnapshot(
  snapshot: readonly AcceptedUserTurn[],
  current: readonly AcceptedUserTurn[],
  sessionId: string,
  knownBefore: ReadonlySet<string>,
  openingQueued = false,
): AcceptedUserTurn[] {
  const next = current.filter((turn) => turn.sessionId !== sessionId);
  const included = new Set<string>();
  const localByKey = new Map(
    current
      .filter((turn) => turn.sessionId === sessionId && turn.source === 'local')
      .map((turn) => [turn.key, turn]),
  );

  for (const turn of snapshot) {
    if (included.has(turn.key)) continue;
    // A server copy must not downgrade a local acknowledgement into a snapshot-owned entry. The
    // API can observe the durable user event before this tab receives its SSE; if the following
    // snapshot then omits the row, the local bubble still has to bridge that last network gap.
    // While the snapshot lists the turn, its translation is what the bubble shows.
    const local = localByKey.get(turn.key);
    next.push(local ? { ...local, translation: turn.translation } : turn);
    included.add(turn.key);
  }

  const openingListed = openingQueued || snapshot.some((turn) => turn.opening);
  for (const turn of current) {
    if (turn.sessionId !== sessionId || included.has(turn.key)) continue;
    if (openingListed && turn.source === 'local' && turn.turnId === undefined && !turn.pending) continue;
    // The initial create turn is outside the active snapshot's contract, so REST absence says
    // nothing about it. An id-backed entry that was known before the request is absent from an
    // authoritative response and is therefore no longer active.
    if (
      turn.turnId !== undefined &&
      turn.source === 'activeSnapshot' &&
      knownBefore.has(turn.key)
    )
      continue;
    next.push(turn);
    included.add(turn.key);
  }

  return next.slice(-32);
}

/** Remove the optimistic bubble for the turn whose durable terminal boundary just arrived. */
export function clearAcceptedUserTurnsForTurn(
  current: AcceptedUserTurn[],
  sessionId: string,
  turnId?: string | null,
): AcceptedUserTurn[] {
  if (!turnId) return current;
  const next = current.filter(
    (turn) => turn.sessionId !== sessionId || turn.turnId !== turnId,
  );
  return next.length === current.length ? current : next;
}

/** A final session signal means no accepted turn in that session can still be in flight. */
export function clearAcceptedUserTurnsForSession(
  current: AcceptedUserTurn[],
  sessionId: string,
): AcceptedUserTurn[] {
  const next = current.filter((turn) => turn.sessionId !== sessionId);
  return next.length === current.length ? current : next;
}

/** Do not paint a pending-queue copy of a turn already represented by Transcript. This makes the
 *  POST acknowledgement, queued-turn REST refresh, and durable SSE safe in every arrival order. */
export function queuedTurnsOutsideTranscript<T extends QueuedTurnLike>(
  queued: readonly T[],
  events: readonly UserTurnEvent[],
): T[] {
  const renderedTurnIds = new Set(
    events.flatMap((event) =>
      event.type === 'user' && typeof event.turnId === 'string' ? [event.turnId] : [],
    ),
  );
  const renderedTerminalDeliveryIds = new Set(events.flatMap((event) => {
    const turnId = terminalDeliveryForEvent(event);
    return turnId ? [turnId] : [];
  }));
  return queued.filter((turn) => {
    // The platform's ask for a coordinator's handoff note is drawn only as the handoff's own row
    // (board 02 ②), as Transcript leaves out its echo: never a queued card, not even an empty one
    // with the queue's line and a Cancel. The listing carries no turn key, so its first line tells it.
    if (turn.content?.startsWith(COORDINATOR_HANDOFF_PROMPT_HEAD)) return false;
    // A live steer has its own authored USER event and must never disappear merely because the
    // target event was already in the transcript before it was sent.
    // A durable terminal receipt sharing a USER's turnId is merged into that existing bubble by
    // transcriptEventsWithDurableDeliveryReceipts. Never paint a second copy at the tail. With no
    // USER at all the receipt remains the one fallback bubble.
    if (turn.delivery != null) {
      return !renderedTerminalDeliveryIds.has(turn.turnId)
        && !renderedTurnIds.has(turn.turnId);
    }
    return !renderedTurnIds.has(turn.turnId);
  });
}

/** Reconcile a REST queue snapshot without letting an older in-flight fetch erase turns that were
 *  accepted locally after that fetch began. `representedTurnIds` includes accepted head rows that
 *  deliberately do not belong in the queued tail but still supersede a local queued copy. */
export function reconcileQueuedTurnSnapshot<T extends QueuedTurnLike>(
  snapshot: readonly T[],
  current: readonly T[],
  knownBefore: ReadonlySet<string>,
  representedTurnIds: ReadonlySet<string> = new Set(snapshot.map((turn) => turn.turnId)),
): T[] {
  const next = [...snapshot];
  const included = new Set(snapshot.map((turn) => turn.turnId));
  for (const turn of current) {
    // A successful active snapshot is authoritative. Startup/steer rows that were already known
    // and are now absent have either landed or reached a durable terminal receipt; preserving
    // them unconditionally would resurrect a ghost after transcript tail reseeding.
    if (
      knownBefore.has(turn.turnId) ||
      representedTurnIds.has(turn.turnId) ||
      included.has(turn.turnId)
    )
      continue;
    next.push(turn);
    included.add(turn.turnId);
  }
  return next;
}
