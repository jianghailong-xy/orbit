import { useEffect, useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { t as englishT, type createTranslator, type EvidenceGapClause, type EvidenceTranslation, type ProjectOpenItemRow } from '@orbit/shared';
import type { SettlementQuestion } from '../lib/projectStart';
import type { PendingCriteriaDecisionQueue, PendingCriteriaDecisionRow } from './CriteriaDecisionCard';
import type { EvidenceTestReport } from '../lib/evidenceFiles';
import { useLocale } from '../lib/locale';
import { pendingCriteriaDecisionsQuery, pendingDecisionsQuery } from '../lib/queries';
import { spanWords } from '../lib/timeWords';
import { PHONE_QUERY, useMediaQuery } from '../lib/useMediaQuery';
import './ui/Typography.css';
import { streamPoll } from '../lib/listBudget';
import type { CrossingPointer } from './CrossingDecisionCard';
import { canonicalTimelineMarkerId } from '../lib/decisionReceipt';
import { EvidenceRestartAction, RESTART_TASK_OWNER_ACTION } from './EvidenceRestartAction';
import { NeedsYouWord } from './SessionStateDisplay';
import { Tooltip } from './ui/Tooltip';

type TranslateFn = ReturnType<typeof createTranslator>['t'];

/**
 * What is TRUE right now about this session's open questions, pinned under the header.
 *
 * STATE IS PINNED; WHAT HAPPENED STAYS IN THE TRANSCRIPT
 * ------------------------------------------------------
 * The transcript is a record of what happened. This is not that: it is recomputed from the ledger
 * on every read, and a row leaves it because a decision now exists, not because a frame arrived.
 * Putting it in the vertical flow of the transcript put a thing that changes every turn between
 * two things that never change again, with no boundary of its own — it read as a message nobody
 * sent. So the two kinds of content are separated by kind: what is true now is pinned here and
 * does not scroll, and what HAPPENED scrolls with the conversation it happened in.
 *
 * NOTHING IS WRITTEN INTO THAT RECORD FROM HERE
 * ---------------------------------------------
 * Not by this file and not by the view that mounts it. A decision is pressed on the evidence card
 * (`EvidenceDecisionCard.tsx`), which posts straight to the decision door and keeps the door's own
 * receipt on itself. A line written into the transcript as well would be a second copy of that
 * receipt, in the record of what the conversation did, about something no turn of the conversation
 * took part in.
 *
 * ONE DECISION SURFACE, AND THIS IS NOT IT
 * ----------------------------------------
 * This strip used to carry `Confirm completion` and `Send back` and post them itself. That made
 * two surfaces for one fact, neither knowing about the other, and the account paid for it on
 * 2026-09-09: a coordinator recording a judgment came back `EVIDENCE_JUDGMENT_ALREADY_DECIDED`
 * because the same evidence had been answered from the other one first. Whoever got there first
 * won, and the loser found out from an error.
 *
 * So the buttons are gone and no request is written from this file at all — a decision is made on
 * the evidence card Orbit draws into the conversation (`EvidenceDecisionCard.tsx`), and nowhere
 * else. Until 2026-09-10 that card was an `AskUserQuestion` a coordinator turn raised; it is drawn
 * from the same read as these rows now, and no question an agent asks is taken for it. What is kept
 * here is the one thing the card cannot do: stay pinned while the conversation scrolls, and say at
 * a glance how many are waiting. The line is a POINTER. Pressing it takes the reader to a card,
 * which is a navigation and not an answer, and `DecisionRail.test.tsx` asserts over the rendered
 * output that nothing here answers anything — absence, not `disabled`, because a disabled button is
 * still a second door with a lock somebody can take off.
 *
 * A QUESTION IS COUNTED WHERE ITS CARD IS
 * ---------------------------------------
 * A pointer is only worth having if it arrives somewhere. The card is drawn from the same read as
 * these rows and waits on no turn, so what a waiting row can lack is a card in THIS conversation:
 * one is drawn only in the coordinator session of the project the row's task is filed under — or,
 * for a task a session dispatched outside any project, in the one conversation the row's
 * `ownerCard` names (that session, or the task's run once it is in Trash). An ordinary session
 * draws none of the rest, and a coordinator draws none for another project's task. The caller
 * answers it with the card's own filter over the read it already holds (`evidenceDecisionCardRows`
 * in `EvidenceDecisionCard.tsx`): is there a card for this row on screen.
 *
 * A row without one is not counted here. It used to be listed, as text saying where its card was
 * drawn instead, and every coordinator in the account then led with the same number about other
 * projects' tasks — a count this conversation could clear none of. The row is still open, and the
 * strip of the conversation that draws its card counts it.
 *
 * ONE LINE, AND PRESSING IT IS THE WAY THROUGH
 * --------------------------------------------
 * The line is the signal and pressing it goes to the card: the judgment the iOS Needs-you banner was
 * settled on, one signal and one way through to the thing, never a cascade of badges saying the
 * same fact in four places. A phone had it first (project instruction #8); every screen has it now.
 * It blocks no turn, so it must not look like the approval card, which does.
 *
 * With several questions no list opens under it, and the line does not lead with a bare number
 * either (the owner's calls, 2026-09-12). The cards already are that list, drawn together in the
 * conversation, and a second copy pinned above them was one more thing to read before reaching the
 * one to answer; a count said how many without saying what. So the line names ONE question in its
 * card's own words — the oldest, with weakenings ahead of evidence and the settlement question last —
 * with how long it has waited and where it stands among the rest. Each press goes to the next card
 * and the line names the one it went to, back to the first after the last. Where it went is kept as
 * that card's key rather than as an index, so a card answered in between is simply not there any
 * more, and the line names the first again. The count itself is said to a screen reader.
 *
 * What only a sentence can carry — the resubmission a WAITING ON YOU row asks its submitter for —
 * stays on the wider screens, where it has room, as the one fold left. A phone has no line for it.
 *
 * THE CARDS THE OWNER PRESSES ARE ON THE LINE TOO
 * -----------------------------------------------
 * An exception that became the owner's and the pause only they can lift are not questions — each is
 * answered by pressing a door on its card — and they are not drawn at the foot with the questions
 * either, but INTO the conversation at the moment each became the owner's (`exceptionCardRows`). So
 * one that had scrolled away had nothing pointing at it: the header said "Escalated to you" over a
 * conversation whose card was hours of messages up, while the phone's bar pointed at that same card
 * (the account owner's report, 2026-10-02). They are on the line now, ahead of the questions because
 * that is where they are in the conversation, each named as its session row names it. And because
 * one of these can sit ABOVE the reader, the caret says which way the press goes.
 *
 * NOTHING IS SHOWN TO SOMEBODY WHO CANNOT ACT ON IT
 * ------------------------------------------------
 * The line counts questions THIS session may answer and nothing else. The server already scopes its
 * read that way; the filter here is the second half of the same rule rather than a second opinion
 * about it — it reads `independence.independent`, which is the decision door's own answer carried on
 * the row, and it is what keeps the count and the cards a press reaches from ever disagreeing. A
 * number that says DECIDE over a question the reader may not answer is the same broken promise this
 * card was fixed for once already.
 *
 * TWO GROUPS, BECAUSE THE DOOR HAS TWO ANSWERS
 * --------------------------------------------
 * A card that says DECISION REQUIRED and whose primary action is refused every time it is pressed
 * is worse than no card: it teaches the reader that the screen does not know what the server will
 * do. That is what this rail was doing to evidence quoting no live stated criterion — the queue
 * listed it and the decision door refused it, both correctly and neither knowing about the other.
 * The server hands those rows over separately and only to the run that can clear them:
 * `waitingOnYou`, where this session filed the submission, so the sentence about what the next
 * revision must quote is an instruction to the reader rather than news about somebody else. No
 * other session is sent them at all. A greyed group repeating the same stall on every open window
 * was the same broadcast one heading further down — being able to see a stall is not the same as
 * being told one, and the stalled population belongs in the report that exists for it.
 *
 * NOTHING IS DELIVERED HERE
 * -------------------------
 * The rows come from `GET /tasks/evidence-decisions/pending`, which re-derives them from the
 * ledger on every read. That is why this can be a plain query with no local list to reconcile: a
 * question answered in another window is gone from the next read, rather than lingering as a card
 * whose answer arrived on a live-only frame this tab never heard.
 *
 * NOT `Mark complete`. Nothing here writes anything at all — not a status, and since the decision
 * moved to the card, not a decision either.
 */

export interface PendingDecisionCitation {
  kind: string;
  ref: string;
  resolved: boolean;
  reason: string | null;
  /** The cited row in words, when the server has better than the ref: the tool's name and the
   *  command it ran. Null for a citation that did not resolve — nothing was found to describe —
   *  and for the kinds whose ref is already readable. */
  label: string | null;
  /** What a FILE citation of a test report says. Read off the row, so it outlives the file. */
  testReport?: EvidenceTestReport;
}

export interface PendingDecisionIndependence {
  independent: boolean;
  disqualification: string | null;
  requiredAction: string | null;
}

/** Whether the decision door would record ANY answer about this row — independent of who asks. */
export interface PendingDecisionDecidability {
  decidable: boolean;
  refusal: string | null;
  requiredAction: string | null;
  /** Who can clear an undecidable row now: its live run, the project's coordinator, or the owner.
   *  Null when decidable; absent from a server older than evidence-always-has-an-addressee §3. */
  addressee?: 'RUN' | 'COORDINATOR' | 'OWNER' | null;
}

/**
 * Where the owner's card for a row of a task a session dispatched outside any project is drawn, and
 * the session its decision is recorded as — the `decidingSessionId` a press posts, which is not the
 * conversation it is pressed in when the card has moved to the task's run (the run did the work, and
 * the door refuses it).
 */
export interface PendingDecisionOwnerCard {
  sessionId: string;
  decidingSessionId: string;
}

export interface PendingDecisionRow {
  taskId: string;
  title: string;
  /** The project the task is filed under, or null for a task in none. A conversation draws an
   *  evidence card for its own project's rows, and for the rows whose `ownerCard` names it
   *  (`EvidenceDecisionCard.tsx`). */
  projectId: string | null;
  /** Set on a row of a task a session dispatched outside any project; null or absent on every
   *  other row, and from a server older than that rule. */
  ownerCard?: PendingDecisionOwnerCard | null;
  criterion: { key: string; text: string } | null;
  evidenceRevision: string;
  /** When this version was submitted (ISO): the time a version waiting for its coordinator shows.
   *  Optional because the cards that drew from `ageSeconds` alone never needed it. */
  submittedAt?: string;
  ageSeconds: number;
  claim: string;
  gaps: string[];
  /** Which gaps leave a clause of the standard unproven, and the follow-up task for each
   *  (`EvidenceGapClause`). Absent from an older server. */
  gapClauses?: EvidenceGapClause[];
  citations: PendingDecisionCitation[];
  decidability: PendingDecisionDecidability;
  independence: PendingDecisionIndependence;
  /** The action the owner can take on an undecidable row nobody else can move: `RESTART_TASK`
   *  (`EvidenceRestartAction.tsx`). Null or absent on every other row, and from an older server. */
  ownerAction?: typeof RESTART_TASK_OWNER_ACTION | null;
  /** `claim` and `gaps` in the owner's language (Settings › Translation); absent until translated,
   *  on every revision translation is off for, and from an older server. */
  translation?: EvidenceTranslation | null;
}

export interface PendingDecisionQueue {
  decidingSessionId: string;
  /** How many rows this session is asked to decide — `pending` only, never the groups summed.
   *  On the wire, and not what the strip renders: every number on screen is read off what it
   *  counts, so the two can never come apart. */
  count: number;
  oldestAgeSeconds: number | null;
  pending: PendingDecisionRow[];
  /** Rows waiting on a revision THIS session is the one to file. */
  waitingOnYou?: PendingDecisionRow[];
  /** What THIS session has already decided, oldest first — the receipts its conversation keeps.
   *  Absent from a server older than the receipts. */
  decided?: RecordedDecisionRow[];
  /** Versions of the project THIS session coordinates that are waiting for it — it is paused, or
   *  has not been handed them yet — oldest submission first, each shaped as a `pending` row. Not a
   *  question this reader is asked, so nothing counts them: the conversation draws each as a folded
   *  card its owner may still open and decide (`EvidenceDecisionCard.tsx`). Absent from a server
   *  older than the queue, and read as empty. */
  waitingOnCoordinator?: PendingDecisionRow[];
  /** Versions that waited and have since been handed to THIS session, which still holds them —
   *  neither decided nor replaced by a later revision. Earliest delivery first; absent from a
   *  server older than the queue, and read as empty. */
  sentToCoordinator?: SentToCoordinatorRow[];
}

/** One version that waited for its coordinator and was then delivered to it. */
export interface SentToCoordinatorRow {
  taskId: string;
  title: string;
  projectId: string | null;
  /** The revision delivered, in the decimal spelling a pending row uses. */
  evidenceRevision: string;
  /** When it was delivered: the moment the coordinator's hold runs from. */
  deliveredAt: string;
}

/** One decision recorded from the reading session, as `readPendingEvidenceJudgments` returns it. */
export interface RecordedDecisionRow {
  taskId: string;
  title: string;
  projectId: string | null;
  evidenceRevision: string;
  decision: 'CONFIRM' | 'SEND_BACK';
  note: string | null;
  decidedAt: string;
  /** USER when the owner pressed the card; AGENT when a run of this session called the door. */
  decidedByType: string;
  /** Who that was, under USER. */
  decidedById?: string | null;
}

/** The strip's own name, for the reader of a screen reader and for a test asking "is it there". */
export const STRIP_LABEL = englishT('sessions.decisionRailOpenQuestions');
/** The group this reader is the one to clear, by submitting another revision. */
export const WAITING_ON_YOU_LABEL = englishT('sessions.decisionRailWaitingOnYou');

/**
 * Take the reader to the settlement card: the third kind of question the line counts.
 *
 * Whether this project's criteria, together, are what "done" means is the question Orbit draws into
 * the coordinator conversation (`AcceptanceConfirmationCard.tsx`) — as "Start this project?" once its
 * coordinator asks to start it, and as "Confirm the new criteria?" once a started project's criteria
 * move. The card stays where it was drawn while the conversation goes on, and nothing pinned said it
 * was there; the line names it by which of those it is (`settlementPointer`).
 *
 * It is counted while that card is on screen and still asking, which is how iOS's needs-you bar
 * counts it (`openQuestionRowIDs`,
 * `AcceptanceConfirmations.isOpen`) — and the card is what says so. Neither half can be read back off
 * the standing: a delivered card stays when the criteria move, and a project started at another end
 * leaves it on screen with nothing left to press. So nothing here decides when that card is drawn;
 * the page passes on what the card reported. Starting binds a version of the set and is pressed on
 * the card with that set readable above the button, so a press here reveals its details and asks
 * the server nothing.
 *
 * A conversation draws at most one; prefer its visible preview when the full card is in a dialog.
 * Returns whether it arrived, as
 * `revealDecisionCard` does.
 */
export function revealSettlementCard(scope: ParentNode = document): boolean {
  return revealCard(findSettlementCard(scope));
}
function findSettlementCard(scope: ParentNode = document): HTMLElement | null {
  return scope.querySelector<HTMLElement>('#settlement-preview, .settlement-card');
}

/**
 * What the line calls the settlement question, by which card is asking it: a project waiting to be
 * started says what the session row and its header say — "Ready to start" — and the other two say
 * their card's own heading. `true` is a card that said only that it was there, which is the older
 * confirmation card's question.
 */
export function settlementPointer(question: true | SettlementQuestion, t: TranslateFn = englishT): string {
  if (question === 'START') return t('sessions.decisionRailReadyToStart');
  if (question === 'CRITERIA_CHANGE') return t('sessions.approvalCriteriaConfirmNew');
  return t('sessions.approvalCriteriaDoneWhen');
}

/** Take the reader to a held weakening's card, which carries its intent in its id. Returns whether
 *  it arrived, as `revealDecisionCard` does. */
export function revealCriteriaCard(intentId: string, scope: Document = document): boolean {
  return revealCard(scope.getElementById(`criteria-decision-${intentId}`));
}

/**
 * What the line says for an OWNER_CONFIRMED task whose run is waiting on its owner: the card's own
 * words and the task it is about, never a number first.
 */
export function ownerConfirmationPointer(title: string, t: TranslateFn = englishT): string {
  return t('sessions.decisionRailConfirmDone', { title });
}

/**
 * Take the reader to the owner-confirmation card (`OwnerConfirmationCard.tsx`). A conversation draws
 * at most one — it is the task session whose run is waiting — so its attribute is the handle.
 * Returns whether it arrived, as `revealDecisionCard` does.
 */
export function revealOwnerConfirmationCard(scope: ParentNode = document): boolean {
  return revealCard(findOwnerConfirmationCard(scope));
}
function findOwnerConfirmationCard(scope: ParentNode = document): HTMLElement | null {
  return scope.querySelector<HTMLElement>('#owner-confirmation-preview, [data-owner-confirmation]');
}

/** One card the owner answers by pressing rather than by replying, as the page draws it. */
export interface ExceptionCardPointer {
  row: Pick<ProjectOpenItemRow, 'itemId' | 'title' | 'assigneeReason'>
    & {
      assignee?: string;
      kind?: string;
      landingCandidateId?: string | null;
      requiredAction?: string;
      escalatedAt?: string | null;
      waitingSince?: string | null;
      need?: string | null;
    };
  /** The short server-derived need when the host keeps it beside (rather than inside) the row. */
  need?: string | null;
  /** How long it has been the owner's: since the moment its card is drawn at. */
  ageSeconds?: number | null;
  /** Whether the card sits wholly above what the reader can see, which is the way a press goes. */
  above: boolean;
}

/**
 * What the line says for one of those cards: an exception that became the owner's leads with the
 * word its session row and the header use for it (`OWNER_ITEM_ESCALATED`), then which item it is;
 * one the owner had from the start — the pause — says its own title, which is its card's heading.
 */
export function exceptionPointer(
  row: Pick<ProjectOpenItemRow, 'title' | 'assigneeReason'> & {
    kind?: string;
    landingCandidateId?: string | null;
    need?: string | null;
    requiredAction?: string;
  },
  need?: string | null,
  t: TranslateFn = englishT,
): string {
  const isAwaitingCandidate = row.kind === 'PROMOTION_APPROVAL' && Boolean(row.landingCandidateId);
  const label = isAwaitingCandidate
    ? (need ?? row.need ?? row.title ?? row.requiredAction ?? '')
    : (need ?? row.need ?? row.requiredAction ?? row.title);
  return row.assigneeReason === 'DEFAULT' ? label : `${t('sessions.lineEscalated')} · ${label}`;
}

/**
 * A question the project's coordinator put to the owner (`ask_owner`), still open, whose card this
 * conversation draws at its foot (`CoordinatorQuestions`). The header and the session row already
 * said "Question from coordinator" while the line said nothing, and the card that answers it could
 * be a long scroll away (the account owner's report, 2026-11-16; docs/mocks/coordinator-question-jump).
 */
/** A request this conversation filed for its owner (`request_owner_action`), still waiting on its
 *  card in the transcript: named by the card's own title (docs/mocks/owner-request-strip-jump). */
export interface OwnerRequestCardPointer {
  id: string;
  title: string;
  ageSeconds: number | null;
  /** Whether its card is scrolled wholly above the reader, as the page measured it. */
  above?: boolean;
}

/** A schedule card this conversation drew (`schedule_create`, or a change that grows what a schedule may do), still
 *  waiting on Create or Allow: named by what it asks and the schedule's title. */
export interface ScheduleCardStripPointer {
  id: string;
  label: string;
  ageSeconds: number | null;
  /** Whether its card is scrolled wholly above the reader, as the page measured it. */
  above?: boolean;
}

export interface QuestionCardPointer {
  itemId: string;
  /** What was asked, in the coordinator's words. */
  question: string;
  ageSeconds: number | null;
}

/** The word the header and the session row say for it (`OWNER_ITEM_COORDINATOR_QUESTION`), then
 *  which question it is — the shape `Escalated to you · …` has. */
export const COORDINATOR_QUESTION_POINTER = englishT('sessions.lineCoordinatorQuestion');

export function questionPointer(question: string, t: TranslateFn = englishT): string {
  return `${t('sessions.lineCoordinatorQuestion')} · ${question}`;
}

/** Take the reader to a question's card, which `ReviewCard` draws under `question-<itemId>`. */
export function revealQuestionCard(itemId: string, scope: Document = document): boolean {
  return revealCard(scope.getElementById(`question-${itemId}`));
}

/**
 * Take the reader to an exception card, which carries its item as `data-open-item` (`ItemCard` in
 * `ProjectProgressStatus.tsx`). Returns whether it arrived, as `revealDecisionCard` does. `behavior`
 * is `auto` where the transcript is still landing under the card, which cancels a smooth scroll.
 */
export function revealOpenItemCard(
  itemId: string,
  scope: ParentNode = document,
  behavior: ScrollBehavior = 'smooth',
): boolean {
  const card = scope.querySelector<HTMLElement>(`[data-open-item="${itemId}"]`);
  return revealCard(card, 'center', true, behavior);
}

/** Reveal an owner item, including the fuse pause's intentionally prefixed card id and
 *  Agent-First Landing `AWAITING_OWNER` candidate cards (`[data-owner-item-id]`). */
export function revealOwnerItemCard(itemId: string, scope: ParentNode = document): boolean {
  return revealCard(findOwnerItemCard(itemId, scope));
}
export function findOwnerItemCard(itemId: string, scope: ParentNode = document): HTMLElement | null {
  return scope.querySelector<HTMLElement>(`#fuse-${itemId}`)
    ?? scope.querySelector<HTMLElement>(`[data-open-item="${itemId}"]`)
    ?? scope.querySelector<HTMLElement>(`[data-owner-item-id="${itemId}"]`);
}

/** Build the `?around=` target for an owner-exception pointer when its card lies outside the loaded window. */
export function exceptionAroundTarget(
  row: ExceptionCardPointer['row'],
): string {
  if (row.kind === 'PROMOTION_APPROVAL' && Boolean(row.landingCandidateId)) {
    return row.escalatedAt ?? row.waitingSince ?? canonicalTimelineMarkerId('open_item', row.itemId);
  }
  return canonicalTimelineMarkerId('open_item', row.itemId);
}

/** A transcript pauses following its tail before a pinned bar opens one of its previews. */
export const REVIEW_CARD_REVEALED = 'orbit-review-card-revealed';

/** Navigate to a card, opening its existing preview trigger when it has one. Never press an answer. */
export function revealCard(
  card: HTMLElement | null | undefined,
  block: ScrollLogicalPosition = 'center',
  highlight = true,
  behavior: ScrollBehavior = 'smooth',
): boolean {
  if (!card) return false;
  const preview = card.matches('.review-card-preview')
    ? card as HTMLButtonElement
    : card.querySelector<HTMLButtonElement>('.review-card-preview');
  const target = preview?.closest<HTMLElement>('.review-card') ?? card;
  // The transcript stops following its tail first, for every card: a scroll no hand made, in a
  // conversation still growing, otherwise reads as still pinned and is pulled back down mid-way.
  // With a preview, positioning also finishes before the dialog locks scrolling; its return focus
  // stays at this preview.
  target.dispatchEvent(new Event(REVIEW_CARD_REVEALED, { bubbles: true }));
  target.scrollIntoView({ block, behavior: preview ? 'instant' : behavior });
  if (highlight) markReached(target, block);
  if (preview?.getAttribute('aria-expanded') === 'false') preview.click();
  return true;
}

/** How long the mark takes to fade once the card it is on has stopped moving. */
const REACHED_FADE_MS = 1400;
/** Frames the card must hold still after it has moved to count as arrived; frames it may sit
 *  unmoved before that counts as "it was there already"; and the most a press waits for either. */
const REST_FRAMES = 6;
const UNMOVED_FRAMES = 30;
const MAX_REST_WAIT_FRAMES = 300;

/**
 * Mark the card a press took the reader to: a ring held while the conversation scrolls to it, which
 * fades once the card has arrived.
 *
 * The cards are drawn together at the foot of the conversation, so the scroll alone often does not
 * say which one a press meant: the last of them cannot be centred, and the next one is usually on
 * screen already. A mark that began fading at the press was gone by the time a long scroll landed,
 * so it is held until the card stops moving — and a smooth scroll can take several frames to start,
 * so a card that has not moved yet is not taken to have arrived until it has sat still for longer.
 * It is an animation of its own rather than a class, so it touches nothing React renders and starts
 * over cleanly when the same card is reached again.
 */
function markReached(card: HTMLElement, block: ScrollLogicalPosition = 'center'): void {
  if (typeof card.animate !== 'function') return;
  // Rows that grew above the card while the scroll ran (a card's read landing, a translation) leave
  // a smooth scroll short of it, so where it comes to rest it is put in place once more — unless the
  // reader's own hand has taken the page meanwhile.
  let readerMoved = false;
  const onReader = () => { readerMoved = true; };
  const readerEvents = ['wheel', 'touchmove', 'pointerdown', 'keydown'] as const;
  for (const type of readerEvents) window.addEventListener(type, onReader, { capture: true, passive: true });
  const settle = () => {
    for (const type of readerEvents) window.removeEventListener(type, onReader, { capture: true });
    if (!readerMoved && card.getBoundingClientRect().height > 0) card.scrollIntoView({ block, behavior: 'instant' });
    ring.play();
  };
  const accent = getComputedStyle(card).getPropertyValue('--accent').trim() || '#3b82f6';
  const ring = card.animate(
    [{ boxShadow: `0 0 0 2px ${accent}` }, { boxShadow: '0 0 0 2px transparent' }],
    { duration: REACHED_FADE_MS, easing: 'ease-out' },
  );
  ring.pause();
  let lastTop = card.getBoundingClientRect().top;
  let moved = false;
  let still = 0;
  let frames = 0;
  const waitForRest = () => {
    const top = card.getBoundingClientRect().top;
    // A shift of a pixel or two is the page settling around the card — the line above re-laid out
    // with another question's words — and not the scroll.
    if (Math.abs(top - lastTop) <= 2) {
      still += 1;
    } else {
      moved = true;
      still = 0;
    }
    lastTop = top;
    frames += 1;
    const arrived = still >= (moved ? REST_FRAMES : UNMOVED_FRAMES);
    if (arrived || frames >= MAX_REST_WAIT_FRAMES) settle();
    else requestAnimationFrame(waitForRest);
  };
  requestAnimationFrame(waitForRest);
}


/** What the line says: how many questions a press can reach, and how many submissions wait on the
 *  reader's own revision. */
export function needsDecisionCount(rows: number, t: TranslateFn = englishT): string {
  return t('sessions.decisionRailNeedsDecision', { count: String(rows) });
}
export function waitingOnYouCount(rows: number, t: TranslateFn = englishT): string {
  return t('sessions.decisionRailWaitingCount', { count: String(rows) });
}
/** Which of several cards the last press went to, in the order the conversation draws them. */
export function wayPosition(at: number, of: number, t: TranslateFn = englishT): string {
  return t('sessions.transcriptFindCountOf', { shown: String(at), total: String(of) });
}
/** What pressing the line does, said as the destination rather than as the act. */
/** One half of the strip, for a page that draws them apart (`DecisionStrip`'s `part`). */
export type StripPart = 'line' | 'fold';

export const GO_TO_CARD_HINT = englishT('sessions.decisionRailGoToCard');
export const GO_TO_NEXT_CARD_HINT = englishT('sessions.decisionRailGoToNext');
/** The capsule's press, in words, so it says where it goes (owner 2026-12-03, needs-you-capsule-stronger board). */
export const GO_TO_CARD = englishT('sessions.transcriptGoToCard');

/**
 * How a row here and a card over there name the same thing.
 *
 * Task AND revision, because a decision is a compare-and-set against one version of the evidence:
 * a card raised about rev 1 is not somewhere to send a reader holding a row that says rev 2, and a
 * key of task alone would send them there anyway. When the two disagree the row simply has no
 * target, which is the conservative direction — it says so instead of pointing at the wrong card.
 */
export function decisionRowKey(row: Pick<PendingDecisionRow, 'taskId' | 'evidenceRevision'>): string {
  return `${row.taskId}@${row.evidenceRevision}`;
}

/**
 * What has to happen before this row becomes answerable, addressed to the party who can do it.
 *
 * There is one such party and this row is only ever shown to it: nothing the reader can press
 * changes it, because the decision door checks the criterion before it looks at which decision was
 * asked for, so a send-back is refused here exactly as a confirmation is. Saying "send it back"
 * would be a fourth version of the bug this card was fixed for.
 */
export const WAITING_ON_YOU_ACTION = englishT('sessions.decisionRailWaitingAction');

/**
 * Take the reader to the card this row is about.
 *
 * The card publishes `data-decision-row` from `decisionRowKey`, so the handle is a pure function
 * of the row and there is no map between the two to keep in step. Returns whether it arrived: the
 * line only counts a row the card's own filter says has a card, and a `false` here means that answer
 * went stale between the render and the press.
 */
export function revealDecisionCard(
  row: Pick<PendingDecisionRow, 'taskId' | 'evidenceRevision'>,
  scope: ParentNode = document,
): boolean {
  return revealCard(findDecisionCard(row, scope));
}
function findDecisionCard(
  row: Pick<PendingDecisionRow, 'taskId' | 'evidenceRevision'>,
  scope: ParentNode = document,
): HTMLElement | null {
  return scope.querySelector<HTMLElement>(`[data-decision-row="${decisionRowKey(row)}"]`);
}

/** Where a card is from what the reader sees: above it, below it, or on screen. */
type CardSide = 'above' | 'below' | 'here';
/** How much of a card has to show for the line to call it on screen. */
const ON_SCREEN_MIN_PX = 48;
/**
 * Where `card` sits against the transcript scroller holding it, or null where that cannot be
 * measured — no card, no scroller, or a layout that has no size (a static or headless render).
 */
export function cardSide(card: HTMLElement | null): CardSide | null {
  const scroller = card?.closest<HTMLElement>('.workspace-sessions');
  if (!card || !scroller) return null;
  const view = scroller.getBoundingClientRect();
  if (view.height <= 0) return null;
  const box = card.getBoundingClientRect();
  const shown = Math.min(box.bottom, view.bottom) - Math.max(box.top, view.top);
  if (shown >= Math.min(ON_SCREEN_MIN_PX, box.height / 2)) return 'here';
  return box.top < view.top ? 'above' : 'below';
}

/** `cardSide` of the card `locate` finds, kept current as the reader scrolls and the page moves. */
function useCardSide(locate: (() => HTMLElement | null) | undefined, key: string | undefined): CardSide | null {
  const [side, setSide] = useState<CardSide | null>(null);
  useEffect(() => {
    if (!locate || typeof window === 'undefined') {
      setSide(null);
      return undefined;
    }
    let frame = 0;
    const measure = (): void => {
      frame = 0;
      setSide(cardSide(locate()));
    };
    const schedule = (): void => {
      if (!frame) frame = window.requestAnimationFrame(measure);
    };
    measure();
    // Capture: the transcript scrolls in its own element, whose scroll events do not bubble.
    document.addEventListener('scroll', schedule, true);
    window.addEventListener('resize', schedule);
    // A streaming reply or a card landing moves the card without a scroll.
    const tick = window.setInterval(schedule, 1000);
    return () => {
      document.removeEventListener('scroll', schedule, true);
      window.removeEventListener('resize', schedule);
      window.clearInterval(tick);
      if (frame) window.cancelAnimationFrame(frame);
    };
  // `key` names the card; `locate` is a new function every render.
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key]);
  return side;
}

/** Age as a reader reads it. Whole units only: a queue is not a stopwatch. */
export function formatAge(seconds: number): string {
  if (seconds < 60) return 'just now';
  const minutes = Math.floor(seconds / 60);
  if (minutes < 60) return `${minutes}m`;
  const hours = Math.floor(minutes / 60);
  if (hours < 24) return minutes % 60 === 0 ? `${hours}h` : `${hours}h ${minutes % 60}m`;
  const days = Math.floor(hours / 24);
  return hours % 24 === 0 ? `${days}d` : `${days}d ${hours % 24}h`;
}

/** `formatAge` in the interface's language. */
const ageWords = (seconds: number, t: TranslateFn): string =>
  seconds < 60 ? t('sessions.ownerRequestJustNow') : spanWords(formatAge(seconds), t);

/** The four facts a row leads with. */
function RowFacts({ row }: { row: PendingDecisionRow }) {
  const { t } = useLocale();
  return (
    <>
      <span className="decision-rail-task">{row.title}</span>
      <span className="decision-rail-criterion">
        {row.criterion ? row.criterion.key : t('sessions.decisionRailNoCriterion')}
      </span>
      <span className="decision-rail-rev">{t('sessions.decisionRailRevision', { revision: row.evidenceRevision })}</span>
      <span className="decision-rail-age">{ageWords(row.ageSeconds, t)}</span>
    </>
  );
}

/**
 * Whether the line can take the reader to this row's card: both halves of the door's own answer,
 * and then whether the card exists. A row the door would refuse has nowhere to go by construction —
 * no card is ever drawn for one — so this says the same thing twice on purpose: the line counts a
 * row only if it could be answered by this reader on a card that is on screen.
 */
function pointsAtCard(
  row: PendingDecisionRow,
  hasCard: (row: PendingDecisionRow) => boolean,
): boolean {
  return hasCard(row) && row.decidability.decidable && row.independence.independent;
}

/**
 * The rows waiting on this reader's own resubmission: the facts, and the sentence saying what clears
 * them. Not a control. No card is drawn for one of these anywhere, and a control that goes nowhere
 * is worse than none.
 *
 * The one exception is a row that carries `ownerAction`: nobody else can move it, and what the
 * reader can do is Restart the task, which is a Run press and not a decision.
 */
function DecisionRows({ group, sessionId }: { group: PendingDecisionRow[]; sessionId: string }) {
  const { t } = useLocale();
  return (
    <ul className="decision-rail-list">
      {group.map((row) => (
        <li className="decision-rail-row" key={row.taskId}>
          <div className="decision-rail-summary decision-rail-inert">
            <RowFacts row={row} />
          </div>
          <div className="decision-rail-why">
            <span className="orbit-typography orbit-typography-warning">
              {row.decidability.refusal
                ?? t('sessions.decisionRailNoDecision')}
            </span>
            {row.ownerAction === RESTART_TASK_OWNER_ACTION ? (
              <EvidenceRestartAction key={decisionRowKey(row)} row={row} sessionId={sessionId} />
            ) : (
              <div>
                <span className="orbit-typography">{t('sessions.decisionRailWaitingAction')}</span>
              </div>
            )}
          </div>
        </li>
      ))}
    </ul>
  );
}

/**
 * The held weakenings a reader at this screen could actually answer: the second kind of question the
 * line counts.
 *
 * A proposal to make this project's ruler LOOSER is answered by the account owner and nobody else.
 * Its card is delivered into the conversation and can be missed — the reader is asleep, the engine
 * abandons the turn, the tab was closed — and none of that writes anything, so the question is
 * still there on the next read. The count comes from the same derived read the card does
 * (`readPendingCriteriaDecisions`), so the two can never disagree about what is pending.
 *
 * A proposal whose base seal has moved is undecidable for everybody: the door refuses every answer
 * to it, and what clears it is the PROPOSER refiling against the ruler in force. Counting it under a
 * line that says DECIDE would be the exact bug this card was fixed for once already — so it is not
 * counted, and the explanation of why lives on its card, where the reader met the question.
 */
export function decidableCriteriaRows(
  criteria: PendingCriteriaDecisionQueue | null | undefined,
): PendingCriteriaDecisionRow[] {
  return (criteria?.pending ?? []).filter((row) => row.decidability.decidable);
}


/** Oldest first: the order the line names questions in, within each kind. */
function oldestFirst<T extends { ageSeconds: number }>(rows: T[]): T[] {
  return [...rows].sort((a, b) => b.ageSeconds - a.ageSeconds);
}

function orderedOwnerExceptions(rows: ReadonlyArray<ExceptionCardPointer>): ExceptionCardPointer[] {
  return [...rows].sort((a, b) => {
    const pauseA = a.row.kind === 'FUSE_PAUSED' ? 0 : 1;
    const pauseB = b.row.kind === 'FUSE_PAUSED' ? 0 : 1;
    if (pauseA !== pauseB) return pauseA - pauseB;
    const at = (row: ExceptionCardPointer['row']) =>
      Date.parse(row.escalatedAt ?? row.waitingSince ?? '') || Number.MAX_SAFE_INTEGER;
    return at(a.row) - at(b.row);
  });
}

function exceptionAge(row: ExceptionCardPointer, deriveFromAnchor = false): number | null {
  if (!deriveFromAnchor && row.ageSeconds != null) return row.ageSeconds;
  const at = Date.parse(row.row.escalatedAt ?? row.row.waitingSince ?? '');
  return Number.isFinite(at) ? Math.max(0, Math.floor((Date.now() - at) / 1000)) : null;
}

/** The needsYou prop is the open-items read, not the whole owner-items list: questions and legacy
 *  merge approvals have cards of their own (questions come in as `questions`), whereas synthesized
 *  Agent-First `AWAITING_OWNER` landing candidates (`landingCandidateId != null`) point to
 *  `[data-owner-item-id="<candidate.id>"]` in the conversation. An item without a placement stamp
 *  cannot be reached by this strip. Keep the filter here as well as in the host so a direct caller
 *  cannot promise a pointer to a card it did not draw. */
function drawableOwnerExceptions(
  rows: ReadonlyArray<ExceptionCardPointer>,
): ExceptionCardPointer[] {
  return rows.filter(({ row }) => (
    row.assignee == null || row.assignee === 'OWNER'
  ) && row.kind !== 'COORDINATOR_QUESTION'
    && (row.kind !== 'PROMOTION_APPROVAL' || Boolean(row.landingCandidateId))
    && Number.isFinite(Date.parse(row.escalatedAt ?? row.waitingSince ?? '')));
}

/**
 * The strip itself: presentational, pinned, and one line that goes to the cards.
 *
 * It takes the whole payload as a prop and issues no request, so a static render can assert what
 * each state puts on screen — including the states that are about absence. The one thing it keeps
 * is which card the last press went to, so the line can name it and the next press can go on.
 *
 * The line names one question — the oldest, until a press has gone somewhere — and its count is the
 * length of the array of cards a press can reach, and of nothing else: the questions this session
 * may answer on a card in this conversation. One array, so the number cannot promise more than the
 * presses deliver — and a question this reader may not answer, or may answer only in another
 * conversation, is never counted or named.
 */
export function DecisionStrip({
  queue,
  criteria = null,
  confirmation = false,
  ownerConfirmation = null,
  exceptions = [],
  needsYou,
  open,
  phone = false,
  hasCard = () => false,
  onToggle,
  onReveal = () => {},
  onOpenCriteria,
  crossings = [],
  onRevealCrossing = () => {},
  onRevealConfirmation = () => {},
  onRevealOwnerConfirmation = () => {},
  onRevealException = () => {},
  questions = [],
  onRevealQuestion = () => {},
  ownerRequests = [],
  onRevealOwnerRequest = () => {},
  scheduleCards = [],
  onRevealScheduleCard = () => {},
  part,
  onWaiting,
}: {
  queue: PendingDecisionQueue;
  /** The held criteria proposals of the project this session coordinates, when it coordinates one.
   *  Null for every ordinary session, which has no ruler of its own to move. */
  criteria?: PendingCriteriaDecisionQueue | null;
  /** Which settlement question this conversation's card is asking, while it is on screen and still
   *  asking — the card's own report, passed on by the page; `true` for a card that said only that
   *  it was there. False wherever no such card is drawn. */
  confirmation?: boolean | SettlementQuestion | null;
  /** The OWNER_CONFIRMED task whose run in this session is waiting on its owner, when the page draws
   *  its confirmation card here: the task's title and how long the run has waited. */
  ownerConfirmation?: { title: string; ageSeconds: number | null } | null;
  /** Where the reader goes to confirm it: its card. */
  onRevealOwnerConfirmation?: () => void;
  /** The cards this conversation draws that the owner answers by pressing — an exception that
   *  became theirs, the pause only they can lift — in the order they are drawn. */
  exceptions?: ReadonlyArray<ExceptionCardPointer>;
  /** Where the reader goes to press one: its card. */
  onRevealException?: (row: ExceptionCardPointer['row']) => void;
  /** Owner exceptions under the server's needsYou name. Takes precedence over `exceptions`. */
  needsYou?: ReadonlyArray<ExceptionCardPointer>;
  /** Whether the WAITING ON YOU rows are unfolded: the one fold left, and a deliberate act. */
  open: boolean;
  /** A phone, which has no line for the WAITING ON YOU sentence (ONE LINE, above). */
  phone?: boolean;
  /** Whether this row's decision card is on screen and could still be answered. The default is
   *  the honest one for a caller that does not know: the row is not counted. */
  hasCard?: (row: PendingDecisionRow) => boolean;
  onToggle: (open: boolean) => void;
  onReveal?: (row: PendingDecisionRow) => void;
  /** Where the reader goes to answer a proposal: its card, in the conversation it was sent to. */
  onOpenCriteria?: (row: PendingCriteriaDecisionRow) => void;
  /** Batches of cross-project requests into this conversation's project, still waiting on their
   *  card here — named by the card's own question. */
  crossings?: ReadonlyArray<CrossingPointer>;
  /** Where the reader goes to answer a batch: its card, by its id. */
  onRevealCrossing?: (id: string) => void;
  /** Where the reader goes to start the project on the plan it states: its card. */
  onRevealConfirmation?: () => void;
  /** The coordinator's open questions to the owner whose cards this conversation draws. */
  questions?: ReadonlyArray<QuestionCardPointer>;
  /** Where the reader goes to answer one: its card, by its item. */
  onRevealQuestion?: (itemId: string) => void;
  /** The owner requests this conversation filed whose cards it draws, still pending. */
  ownerRequests?: ReadonlyArray<OwnerRequestCardPointer>;
  /** Where the reader goes to answer one: its card, by the request's id. */
  onRevealOwnerRequest?: (id: string) => void;
  /** The schedule cards this conversation drew, still waiting on Create or Allow. */
  scheduleCards?: ReadonlyArray<ScheduleCardStripPointer>;
  /** Where the reader goes to press one: its card, by the request's id. */
  onRevealScheduleCard?: (id: string) => void;
  /** One half of the strip: `line`, the one line that goes to the cards, drawn as a segment of the
   *  conversation's top capsule; `fold`, the WAITING ON YOU fold, drawn as a bar of its own.
   *  Both when unset. */
  part?: StripPart;
  /** Told whether the line has anything to go to, as that changes, and false once it is gone. */
  onWaiting?: (waiting: boolean) => void;
}) {
  const { t } = useLocale();
  const [at, setAt] = useState<string | null>(null);
  const hasNeedsYou = needsYou !== undefined;
  const ownerExceptions = orderedOwnerExceptions(
    hasNeedsYou ? drawableOwnerExceptions(needsYou ?? []) : exceptions,
  );
  // The door's own answer, carried on the row and read here rather than re-derived: a row this
  // session may not answer is not a question put to this session. Nor is one whose card another
  // conversation draws: that coordinator's strip counts it, and this one could clear none of it.
  // Nor is a version waiting for this conversation's coordinator (`waitingOnCoordinator`), even
  // once its owner opens it to decide: it is not in `pending`, and nobody is being asked it yet.
  const decisions = queue.pending.filter((row) => pointsAtCard(row, hasCard));
  const yours = phone ? [] : (queue.waitingOnYou ?? []);
  // Every card a press can reach, oldest first within each kind, each named in the words its card
  // uses and kept under a key that outlives a re-read of the queue. The cards the owner presses come
  // first, in the order they are drawn: each sits where it became the owner's, above every question,
  // which waits at the foot. Then weakenings: a held one is a question about the ruler everything else
  // is measured with, and deciding evidence against a ruler about to move is the one order of reading
  // that can go wrong. The settlement question has no age to give, and comes last, as its card does.
  // Only a card drawn among the messages can be above the reader (`above`); a question never is.
  const ways: Array<{
    key: string;
    label: string;
    ageSeconds: number | null;
    above?: boolean;
    go: () => void;
    /** The card a press goes to, where the page can find it: what the caret measures. */
    locate?: () => HTMLElement | null;
  }> = [
    ...ownerExceptions.map(({ row, need, ageSeconds, above }) => ({
      key: `exception:${row.itemId}`,
      label: exceptionPointer(row, need, t),
      ageSeconds: exceptionAge({ row, ageSeconds, above }, hasNeedsYou),
      above,
      go: () => onRevealException(row),
      locate: () => findOwnerItemCard(row.itemId),
    })),
    // The requests this conversation filed for its owner: the owner's alone, like the exceptions,
    // and each holds the conversation up until it is ended — after the exceptions, which already
    // stop a project, and before the coordinator's questions (owner 2026-11-23). Oldest first; a
    // card drawn among the messages can be above the reader.
    ...[...ownerRequests]
      .sort((a, b) => (b.ageSeconds ?? -1) - (a.ageSeconds ?? -1))
      .map((request) => ({
        key: `owner-request:${request.id}`,
        label: request.title,
        ageSeconds: request.ageSeconds,
        above: request.above,
        go: () => onRevealOwnerRequest(request.id),
        locate: () => document.getElementById(`owner-request-${request.id}`),
      })),
    // The schedule cards this conversation put up: nothing is created or widened until the owner presses, so they
    // light the row in Needs you like a request does, and come right after the requests. Drawn among the messages,
    // so a card can be above the reader.
    ...[...scheduleCards]
      .sort((a, b) => (b.ageSeconds ?? -1) - (a.ageSeconds ?? -1))
      .map((card) => ({
        key: `schedule-card:${card.id}`,
        label: card.label,
        ageSeconds: card.ageSeconds,
        above: card.above,
        go: () => onRevealScheduleCard(card.id),
        locate: () => document.getElementById(`schedule-card-${card.id}`),
      })),
    // The coordinator's questions next: like the exceptions they are the owner's alone, and each
    // holds the coordinator up until it is answered — ahead of evidence, which waits on nobody's
    // work. Their cards are at the foot, so never above the reader.
    ...[...questions]
      .sort((a, b) => (b.ageSeconds ?? -1) - (a.ageSeconds ?? -1))
      .map((question) => ({
        key: `question:${question.itemId}`,
        label: questionPointer(question.question, t),
        ageSeconds: question.ageSeconds,
        go: () => onRevealQuestion(question.itemId),
        locate: () => document.getElementById(`question-${question.itemId}`),
      })),
    ...(onOpenCriteria
      ? oldestFirst(decidableCriteriaRows(criteria)).map((row) => ({
        key: `weakening:${row.intentId}`,
        label: t('sessions.decisionRailWeakening'),
        ageSeconds: row.ageSeconds,
        go: () => onOpenCriteria(row),
        locate: () => document.getElementById(`criteria-decision-${row.intentId}`),
      }))
      : []),
    // Cross-project requests into this project, one card per batch: after the weakenings, which are
    // questions about the ruler itself, and before evidence measured against it.
    ...[...crossings]
      .sort((a, b) => (b.ageSeconds ?? 0) - (a.ageSeconds ?? 0))
      .map((pointer) => ({
        key: `crossing:${pointer.id}`,
        label: pointer.label,
        ageSeconds: pointer.ageSeconds,
        ...(pointer.above !== undefined ? { above: pointer.above } : {}),
        go: () => onRevealCrossing(pointer.id),
        locate: () => document.getElementById(pointer.id),
      })),
    ...oldestFirst(decisions).map((row) => ({
      key: `evidence:${decisionRowKey(row)}`,
      label: row.title,
      ageSeconds: row.ageSeconds,
      go: () => onReveal(row),
      locate: () => findDecisionCard(row),
    })),
    // An OWNER_CONFIRMED task's run waiting on its owner: at most one per conversation, and only in
    // the task's own session, where its card is drawn.
    ...(ownerConfirmation
      ? [{
        key: 'owner-confirmation',
        label: ownerConfirmationPointer(ownerConfirmation.title, t),
        ageSeconds: ownerConfirmation.ageSeconds,
        go: onRevealOwnerConfirmation,
        locate: () => findOwnerConfirmationCard(),
      }]
      : []),
    ...(confirmation
      ? [{
        key: 'settlement',
        label: settlementPointer(confirmation, t),
        ageSeconds: null,
        go: onRevealConfirmation,
        locate: () => findSettlementCard(),
      }]
      : []),
  ];
  // Where the last press went, while that card is still one to go to. Until a press has gone
  // anywhere the line names the first, which is where the first press goes.
  const here = ways.findIndex((way) => way.key === at);
  const shown = ways[Math.max(here, 0)] as (typeof ways)[number] | undefined;
  // Where the next press goes: the first, until a press has gone anywhere.
  const next = ways.length > 0 ? ways[(here + 1) % ways.length] : undefined;
  // The caret says where the card the line NAMES is, so the words and the arrow are about one card:
  // measured where the page is drawn, and nothing once that card is on screen. Where it cannot be
  // measured, a card among the messages says the side the page measured, and every other card is at
  // the conversation's foot, below.
  const side = useCardSide(shown?.locate, shown?.key);
  const caret = side === 'here' ? null : (side ?? (shown?.above ? 'above' : 'below')) === 'above' ? '↑' : '↓';
  const waiting = ways.length > 0;
  useEffect(() => {
    onWaiting?.(waiting);
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [waiting]);
  // eslint-disable-next-line react-hooks/exhaustive-deps
  useEffect(() => () => onWaiting?.(false), []);
  if (ways.length === 0 && yours.length === 0) return null;
  if (part === 'line' && shown === undefined) return null;
  if (part === 'fold' && yours.length === 0) return null;
  const asked = ownerExceptions.length + ownerRequests.length + scheduleCards.length + questions.length;
  const Wrap = part === 'line' ? 'span' : 'div';
  const step = () => {
    if (!next) return;
    next.go();
    setAt(next.key);
  };

  return (
    <Wrap className="decision-strip" aria-label={t('sessions.decisionRailOpenQuestions')}>
      {/* The whole of what the questions get: the one the line is on, how long it has waited, where
          it stands among the rest, and the way to its card — with no control that answers anything.
          The count is said to a screen reader, which cannot glance down at the cards. */}
      {shown === undefined || part === 'fold' ? null : (
        <Tooltip content={here < 0 || ways.length < 2 ? t('sessions.decisionRailGoToCard') : t('sessions.decisionRailGoToNext')}>
          <button
            className="decision-strip-line"
            type="button"
            aria-label={t('sessions.lineSaid', {
              sender: asked > 0 ? t('sessions.lineWaitingCount', { count: String(asked) }) : needsDecisionCount(ways.length, t),
              text: shown.label,
            })}
            onClick={step}
          >
            {/* The list row's own amber "Needs you", so the capsule and the row say the same fact in the same
                colour: amber is the person's to act on (sessionDisplay.ts). */}
            <NeedsYouWord className="decision-strip-needs" />
            <span className="decision-strip-title">{shown.label}</span>
            {shown.ageSeconds === null ? null : (
              <span className="decision-strip-quiet">{ageWords(shown.ageSeconds, t)}</span>
            )}
            {ways.length < 2 ? null : (
              <span className="decision-strip-pos">{wayPosition(Math.max(here, 0) + 1, ways.length, t)}</span>
            )}
            {/* Where the press goes, as a button inside the capsule: in words where there is room, the arrow
                alone on a phone, and the words alone once the card is on screen. */}
            {phone && caret === null ? null : (
              <span className="decision-strip-go" aria-hidden="true">
                {phone ? null : t('sessions.transcriptGoToCard')}
                {caret === null ? null : <span className="decision-strip-caret" aria-hidden="true">{caret}</span>}
              </span>
            )}
          </button>
        </Tooltip>
      )}

      {/* The submissions this session is the one to fix, and the only undecidable rows that reach
          any session at all. No card anywhere to go to, so they get the one fold left and the
          sentence saying what clears them — not greyed, because that sentence is an instruction to
          the reader rather than news about somebody else. */}
      {yours.length === 0 || part === 'line' ? null : (
        <button
          className="decision-strip-line"
          type="button"
          aria-expanded={open}
          onClick={() => onToggle(!open)}
        >
          <span className="decision-strip-count decision-strip-quiet">
            {waitingOnYouCount(yours.length, t)}
          </span>
          <span className="decision-strip-caret" aria-hidden="true">{open ? '▴' : '▾'}</span>
        </button>
      )}
      {yours.length === 0 || !open || part === 'line' ? null : (
        <div className="decision-strip-body">
          <section className="decision-rail-group decision-rail-mine" aria-label={t('sessions.decisionRailWaitingOnYou')}>
            <div className="decision-rail-head">
              <span className="decision-rail-label">{t('sessions.decisionRailWaitingOnYou')}</span>
              <span className="decision-rail-count">{t('sessions.decisionRailResubmit', { count: String(yours.length) })}</span>
            </div>
            <DecisionRows group={yours} sessionId={queue.decidingSessionId} />
          </section>
        </div>
      )}
    </Wrap>
  );
}

/**
 * The wired strip: the reads, the line that goes to the cards, and the one fold left.
 *
 * There is no mutation. The only thing this component can do to the server is read from it, which
 * is the whole of what this round was about: `decideEvidence` and the two buttons that called it
 * were deleted rather than disabled, so there is no second decision door left to unlock.
 */
export function SessionDecisionStrip({
  sessionId,
  projectId,
  cards,
  confirmation = false,
  ownerConfirmation = null,
  exceptions = [],
  needsYou,
  onOpenCriteria,
  crossings = [],
  questions = [],
  ownerRequests = [],
  scheduleCards = [],
  onJumpAround,
  part,
  onWaiting,
}: {
  sessionId: string;
  /** The project this session coordinates, when it coordinates one. Its held criteria proposals
   *  are the strip's second kind of question; an ordinary session reads nothing extra. */
  projectId?: string | null;
  /** The rows whose evidence card this conversation draws, by `decisionRowKey`. Computed by the
   *  page, which mounts that card beside this strip, with the card's own filter. */
  cards?: ReadonlySet<string>;
  /** Which settlement question this conversation's card is asking while it is on screen, as the
   *  card reported it to the page that mounts both (`SessionAcceptanceConfirmationCard`). */
  confirmation?: boolean | SettlementQuestion | null;
  /** The OWNER_CONFIRMED task whose run in this session is waiting on its owner, as the page that
   *  draws its confirmation card read it. Null wherever no such card is drawn. */
  ownerConfirmation?: { title: string; ageSeconds: number | null } | null;
  /** The exception cards this conversation draws for the owner to press, as the page placed them
   *  and measured them against the reader's viewport. */
  exceptions?: ReadonlyArray<ExceptionCardPointer>;
  needsYou?: ReadonlyArray<ExceptionCardPointer>;
  onOpenCriteria?: (row: PendingCriteriaDecisionRow) => void;
  /** The batches of cross-project requests still waiting on a card in this conversation
   *  (`useCrossingDecisionCards`). */
  crossings?: ReadonlyArray<CrossingPointer>;
  /** The coordinator's open questions whose cards this conversation draws. */
  questions?: ReadonlyArray<QuestionCardPointer>;
  /** The pending owner requests whose cards this conversation draws. */
  ownerRequests?: ReadonlyArray<OwnerRequestCardPointer>;
  /** The schedule cards this conversation draws, still waiting on Create or Allow. */
  scheduleCards?: ReadonlyArray<ScheduleCardStripPointer>;
  /** Open the transcript window around `<markerId|timestamp>` when a pressed card sits outside the loaded window. */
  onJumpAround?: (aroundTarget: string, reveal: () => boolean) => void;
  /** Which half to draw, as `DecisionStrip` takes it. */
  part?: StripPart;
  /** As `DecisionStrip` takes it; a queue that could not be read counts as something to say. */
  onWaiting?: (waiting: boolean) => void;
}) {
  const { t } = useLocale();
  const [open, setOpen] = useState(false);
  const phone = useMediaQuery(PHONE_QUERY);
  const pending = useQuery({
    ...pendingDecisionsQuery(sessionId),
    enabled: Boolean(sessionId),
    refetchInterval: streamPoll(20_000),
  });
  // The same read the card in the transcript uses, through the same factory, so the floor and the
  // card cannot be looking at two different moments.
  const criteria = useQuery({
    ...pendingCriteriaDecisionsQuery(projectId ?? ''),
    enabled: Boolean(projectId),
    refetchInterval: streamPoll(20_000),
  });

  // A read that failed is not "nothing is waiting". Saying so in one muted line is the smallest
  // thing that keeps a reader from mistaking a broken query for an empty queue; the strip is
  // otherwise silent while the first read is in flight, so it never flashes.
  const ownerExceptions = needsYou ?? exceptions;
  if (pending.isError && ownerExceptions.length === 0 && crossings.length === 0 && questions.length === 0
    && ownerRequests.length === 0 && scheduleCards.length === 0) {
    if (part === 'fold') return null;
    return part === 'line'
      ? <UnreadSegment onWaiting={onWaiting} />
      : (
        <div className="decision-strip decision-strip-unread" role="status">
          {t('sessions.decisionRailUnread')}
        </div>
      );
  }
  if (!pending.data && ownerExceptions.length === 0 && crossings.length === 0 && questions.length === 0
    && ownerRequests.length === 0 && scheduleCards.length === 0) return null;
  const queue: PendingDecisionQueue = pending.data ?? {
    decidingSessionId: sessionId,
    count: 0,
    oldestAgeSeconds: null,
    pending: [],
  };
  return (
    <DecisionStrip
      queue={queue}
      criteria={criteria.data ?? null}
      confirmation={confirmation}
      onOpenCriteria={onOpenCriteria}
      crossings={crossings}
      onRevealCrossing={(id) => {
        const go = () => revealCard(document.getElementById(id));
        if (!go()) onJumpAround?.(canonicalTimelineMarkerId('crossing_batch', id), go);
      }}
      open={open}
      phone={phone}
      hasCard={(row) => cards?.has(decisionRowKey(row)) ?? false}
      onToggle={setOpen}
      onReveal={(row) => revealDecisionCard(row)}
      onRevealConfirmation={() => revealSettlementCard()}
      ownerConfirmation={ownerConfirmation}
      onRevealOwnerConfirmation={() => revealOwnerConfirmationCard()}
      needsYou={ownerExceptions}
      onRevealException={(row) => {
        const go = () => revealOwnerItemCard(row.itemId);
        if (!go()) onJumpAround?.(exceptionAroundTarget(row), go);
      }}
      questions={questions}
      onRevealQuestion={(itemId) => revealQuestionCard(itemId)}
      ownerRequests={ownerRequests}
      onRevealOwnerRequest={(id) => {
        const go = () => revealCard(document.getElementById(`owner-request-${id}`));
        if (!go()) onJumpAround?.(canonicalTimelineMarkerId('owner_request', id), go);
      }}
      scheduleCards={scheduleCards}
      onRevealScheduleCard={(id) => {
        const go = () => revealCard(document.getElementById(`schedule-card-${id}`));
        if (!go()) onJumpAround?.(canonicalTimelineMarkerId('schedule_card', id), go);
      }}
      part={part}
      onWaiting={onWaiting}
    />
  );
}

/** The read that failed, as a grey segment of the capsule: there is something to say, so the
 *  capsule shows while it is there. */
function UnreadSegment({ onWaiting }: { onWaiting?: (waiting: boolean) => void }) {
  const { t } = useLocale();
  useEffect(() => {
    onWaiting?.(true);
    return () => onWaiting?.(false);
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  return (
    <span className="decision-strip decision-strip-unread" role="status">
      {t('sessions.decisionRailUnread')}
    </span>
  );
}
