import { readRunQuestionCard } from './run-question';
import { readRunNoticeCard } from './run-notify';
import { readSessionOpeningCard } from './session-opening-card';
import { orbitResendSourceTurnId } from './watch-turn-key';
import type { Prisma, SessionRunSource } from '@prisma/client';
import type {
  ConfirmationAnswersCard,
  EvidenceReviewCard,
  EvidenceSendBackCard,
  RunNoticeCard,
  RunQuestionCard,
  SessionOpeningCard,
  ConfirmationReturnCard,
  ConfirmationReviewRequestCard,
  CoordinatorDeliveryCard,
  ExternalMessageFrom,
  OpenItemDeliveryCard,
  OwnerAnswerCard,
  ProjectStartedCard,
  ScheduledRunCard,
  SessionMessageCard,
  SessionReplyCard,
  TaskFailureCard,
  TaskStartCard,
} from '@orbit/shared';

import { readCoordinatorDeliveryCards } from '../projects/coordinator-delivery-card';
import {
  openItemIdOfTurn,
  ownerAnswerCardOfTurn,
  readOpenItemDeliveryCard,
  readOwnerAnswerCard,
} from '../projects/project-open-item';
import { projectStartOfTurn, readProjectStartedCard } from '../projects/project-started';
import {
  readConfirmationAnswersCard,
  readConfirmationReturnCard,
  readConfirmationReviewRequestCard,
} from '../tasks/owner-confirmation-review-turn';
import { readEvidenceReviewCard, readEvidenceSendBackCard } from '../tasks/evidence-review';
import { readTaskFailureCard } from '../tasks/task-failure-to-creator';
import { readTaskStartCard } from '../tasks/task-start-card';
import { readScheduledRunCard } from '../schedules/scheduled-run-card';
import { externalSenderOf, readSessionMessageCard } from './session-message';
import { readSessionReplyCards, readTurnRequestIds } from './session-request';

/**
 * The cards a user turn is drawn as, under the names the runner's echo stores them by: each field is
 * the key of the `user` event's payload that carries it (runner-api/control-plane-note.ts), and is
 * absent — not empty — on every turn that is not that card.
 *
 * A turn the control plane opened is drawn as a card rather than as the owner's own message: an
 * exception item's delivery, the owner's answer handed to the coordinator, a fact the coordinator is
 * told and the answer to a session's criteria proposal, a task run's brief, a project's start, a
 * confirmation request handed to its reviewer, a reviewer's return handed to the run and the owner's
 * answers handed to the reviewer, another
 * Orbit session's message, and the outcomes of this session's own requests handed back to it. It is
 * drawn twice — while it waits
 * (`SessionsService.listQueuedTurns`, both views) and once the runner echoes it (the event ingest,
 * runner-api.controller.ts) — and both read it here, so a card cannot be on one and missing from the
 * other. Each new kind of card used to be added to the echo first and to the queue later, and a
 * client drew the queued turn as the owner's bubble until it was: `sessionReplies` was missing from
 * the queue that way, and `taskStart` was never on it at all.
 */
export interface TurnCards {
  runQuestion?: RunQuestionCard;
  runNotice?: RunNoticeCard;
  evidenceReview?: EvidenceReviewCard;
  evidenceSendBack?: EvidenceSendBackCard;
  taskFailure?: TaskFailureCard;
  sessionOpening?: SessionOpeningCard;
  openItemDelivery?: OpenItemDeliveryCard;
  ownerAnswer?: OwnerAnswerCard;
  coordinatorDelivery?: CoordinatorDeliveryCard;
  taskStart?: TaskStartCard;
  /** A scheduled run's opening turn: its `<scheduled-run>` block, read as a card (schedules/scheduled-run-card.ts). */
  scheduledRun?: ScheduledRunCard;
  projectStarted?: ProjectStartedCard;
  confirmationReviewRequest?: ConfirmationReviewRequestCard;
  confirmationReturn?: ConfirmationReturnCard;
  confirmationAnswers?: ConfirmationAnswersCard;
  sessionMessage?: SessionMessageCard;
  sessionReplies?: SessionReplyCard[];
  /** Somebody outside Orbit sent the turn (a Feishu group's member, migration 0502): who, never their open_id. */
  externalSender?: ExternalMessageFrom;
  /** The start of the message a Feishu reply was made to (`conversation_turn.quoted_message`): drawn over the words. */
  repliedTo?: string;
}

/**
 * The cards each of these turns of one session carries, by turn id — for the turns that are a card,
 * and nothing at all for a batch of ordinary messages.
 *
 * Each card is read by the function that owns it, and each is read only for the turns it can be:
 * the turn's own key, or its sender column, says which those are, so an ordinary message costs one
 * indexed read (the reply cards, whose turn is whichever one the outcomes ride on) and no other.
 *
 * The reading is taken at each moment the turn is drawn, by design: a card is a snapshot of what the
 * platform knows, and the one way the queued card and the echo's can differ is the rows having moved
 * between the two — never two derivations of the same fields drifting apart.
 */
export async function readTurnCards(
  db: Prisma.TransactionClient,
  session: { id: string; ownerId: string; taskId: string | null; runSource: SessionRunSource | null; promptByOrbit?: boolean },
  turns: ReadonlyArray<{
    id: string;
    clientTurnId: string;
    content: string | null;
    createdAt?: Date;
    senderSessionId: string | null;
    externalSenderSource?: string | null;
    externalSenderName?: string | null;
    quotedMessage?: string | null;
  }>,
): Promise<Map<string, TurnCards>> {
  const cards = new Map<string, TurnCards>();
  const add = (turnId: string, card: TurnCards) => cards.set(turnId, { ...cards.get(turnId), ...card });
  // The turns the control plane opened for an exception item, and the card each was drawn from
  // (project-open-item.ts `readOpenItemDeliveryCard`). Which turns those are is the turn's own key —
  // `open-item:v1:` is the prefix `openItemTurnId` mints — so this reads the item's columns and the
  // task's merge receipts for exactly the deliveries that have a card.
  for (const turn of turns) {
    const itemId = openItemIdOfTurn(turn.clientTurnId);
    if (!itemId) continue;
    const openItemDelivery = await readOpenItemDeliveryCard(db, itemId, session.ownerId);
    if (openItemDelivery) add(turn.id, { openItemDelivery });
  }
  // The turns telling a coordinator what the owner answered — a question it asked, or its request to
  // record the project done — by the same kind of key (`owner-answer:v1:`, project-open-item.ts
  // `ownerAnswerTurnId`). The key names the conversation the answer was told to, which has to be this
  // one, and the card is read off that conversation's own delivery row (`readOwnerAnswerCard`).
  for (const turn of turns) {
    const answer = ownerAnswerCardOfTurn(turn.clientTurnId);
    if (!answer || answer.sessionId !== session.id) continue;
    const ownerAnswer = await readOwnerAnswerCard(db, answer.itemId, session.id);
    if (ownerAnswer) add(turn.id, { ownerAnswer });
  }
  // The turns telling a session about a committed fact — a project's coordinator told of one
  // (coordinator-delivery.service.ts), a session told the owner's answer to its criteria proposal
  // (criteria-decision-reply.ts). Both are keyed by `derivedUuid`, which no client mints, and each card
  // is read off the row that makes the turn the platform's: the wake whose delivery names it in this
  // conversation, or the decision on a proposal this conversation filed (coordinator-delivery-card.ts).
  const deliveries = await readCoordinatorDeliveryCards(db, session.id, turns);
  for (const [turnId, coordinatorDelivery] of deliveries) add(turnId, { coordinatorDelivery });
  // The turn that hands a task's run its brief, and the task it was built from (tasks/task-start-card.ts).
  // Read only for a task run's opening or resume turn.
  for (const turn of turns) {
    const taskStart = await readTaskStartCard(db, session, turn);
    if (taskStart) add(turn.id, { taskStart });
  }
  // The turn that opens a scheduled run (schedules/scheduled-run-card.ts). Read only in a run's session.
  for (const turn of turns) {
    const scheduledRun = await readScheduledRunCard(db, session, turn);
    if (scheduledRun) add(turn.id, { scheduledRun });
  }
  // The turns telling a coordinator its project was started, by the same kind of key
  // (`project-started:v1:`, project-started.ts).
  for (const turn of turns) {
    const start = projectStartOfTurn(turn.clientTurnId);
    if (!start) continue;
    const projectStarted = await readProjectStartedCard(db, session.ownerId, start);
    if (projectStarted) add(turn.id, { projectStarted });
  }
  // A confirmation request handed to its reviewer, a reviewer's return handed to the run, and the
  // owner's answers handed to the reviewer (docs/owner-confirmation-review-contract.md D7, B3, Q5),
  // by the turn's own key.
  for (const turn of turns) {
    const confirmationReviewRequest = await readConfirmationReviewRequestCard(db, turn.clientTurnId);
    if (confirmationReviewRequest) add(turn.id, { confirmationReviewRequest });
    const confirmationReturn = await readConfirmationReturnCard(db, turn.clientTurnId);
    if (confirmationReturn) add(turn.id, { confirmationReturn });
    const confirmationAnswers = await readConfirmationAnswersCard(db, turn.clientTurnId);
    if (confirmationAnswers) add(turn.id, { confirmationAnswers });
  }
  // The turns another Orbit session sent (`session_send` / `project_send`), and who sent each — read
  // off the turn's sender column (session-message.ts, contract §2.3). A message that asked for a reply
  // names its request on the card (session-request.ts), and a client reads the request's state from
  // there: the card is stored once and the state moves.
  const signed = turns.filter((turn) => turn.senderSessionId);
  const requestOfTurn = await readTurnRequestIds(db, session.id, signed.map((turn) => turn.id));
  for (const turn of signed) {
    const sessionMessage = await readSessionMessageCard(
      db, session.ownerId, turn.senderSessionId!, requestOfTurn.get(turn.id), session.id,
    );
    if (sessionMessage) add(turn.id, { sessionMessage });
  }
  // The turns somebody outside Orbit sent — a connected Feishu group's member (docs/feishu-bot-design.md §8.2) — read
  // off the turn's own columns: no other row is named, so this costs nothing.
  for (const turn of turns) {
    const externalSender = externalSenderOf(turn);
    if (externalSender) add(turn.id, { externalSender });
    if (turn.quotedMessage) add(turn.id, { repliedTo: turn.quotedMessage });
  }
  // The outcomes of this session's own requests that a turn hands back (contract §4.2), read off the
  // request rows by the key of the turn they ride on. That is not only a reply turn: an outcome held
  // for the session joins whichever of its turns is handed out next (`appendSessionRepliesContext`).
  const replies = await readSessionReplyCards(db, session.id, turns.map((turn) => turn.clientTurnId));
  for (const turn of turns) {
    const sessionReplies = replies.get(turn.clientTurnId);
    if (sessionReplies) add(turn.id, { sessionReplies });
  }
  for (const turn of turns) {
    const runQuestion = await readRunQuestionCard(db, turn.clientTurnId);
    if (runQuestion) add(turn.id, { runQuestion });
    const runNotice = await readRunNoticeCard(db, session.id, turn.clientTurnId);
    if (runNotice) add(turn.id, { runNotice });
  }
  // A revision handed to the session that dispatched its task, a send-back's note handed to the
  // run that submitted it (tasks/evidence-review.ts), and a standalone task failure handed to the
  // session that created it (tasks/task-failure-to-creator.ts), each by the turn's own key.
  for (const turn of turns) {
    const evidenceReview = await readEvidenceReviewCard(db, turn.clientTurnId);
    if (evidenceReview) add(turn.id, { evidenceReview });
    const evidenceSendBack = await readEvidenceSendBackCard(db, turn);
    if (evidenceSendBack) add(turn.id, { evidenceSendBack });
    const taskFailure = await readTaskFailureCard(db, session.ownerId, turn);
    if (taskFailure) add(turn.id, { taskFailure });
  }
  // The opening of a session Orbit opened with a prompt of its own (session-opening-card.ts).
  for (const turn of turns) {
    const sessionOpening = await readSessionOpeningCard(db, session, turn);
    if (sessionOpening) add(turn.id, { sessionOpening });
  }
  // A re-send of Orbit's words after a failed turn is drawn as the card the turn it re-sends was: its
  // key names that turn (`orbitResendSourceTurnId`), which is read here — through any re-sends of
  // re-sends — and its cards read as if it were this turn. The re-send's own key reads none.
  for (const turn of turns) {
    let sourceId = orbitResendSourceTurnId(turn.clientTurnId);
    let source: (typeof turns)[number] | null = null;
    for (let hop = 0; sourceId && hop < 8; hop += 1) {
      const row = await db.conversationTurn.findFirst({
        where: { id: sourceId, sessionId: session.id },
        select: { id: true, clientTurnId: true, content: true, senderSessionId: true },
      });
      if (!row) break;
      source = row;
      sourceId = orbitResendSourceTurnId(row.clientTurnId);
    }
    if (!source || orbitResendSourceTurnId(source.clientTurnId)) continue;
    const resent = (await readTurnCards(db, session, [source])).get(source.id);
    if (resent) add(turn.id, resent);
  }
  return cards;
}
