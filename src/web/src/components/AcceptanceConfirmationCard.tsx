import { useCallback, useEffect, useId, useRef, useState, type JSX, type Ref } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { t as englishT, type createTranslator, type UiLanguage } from '@orbit/shared';
import { api } from '../api';
import {
  acceptanceConfirmationKey,
  acceptanceConfirmationQuery,
  confirmAcceptanceCriteria,
  type RecordedStandardSetConfirmation,
  type StandardSetConfirmationStanding,
} from '../lib/acceptanceConfirmation';
import {
  criteriaChangeSummary,
  projectStarted,
  type SettlementQuestion,
} from '../lib/projectStart';
import { CardActionButton, CardActions } from './CardAction';
import { ENTER_HINT, useDecisionCardKeys } from './CardHotkey';
import { ReviewCard } from './ReviewCard';
import { Alert } from './ui/Alert';
import { useLocale } from '../lib/locale';
import { useIsMobile } from '../lib/useMediaQuery';
import { streamPoll } from '../lib/listBudget';
import { receiptMoment, shortSeal } from './CriteriaDecisionCard';
import { SessionCriteriaChangeCard, criteriaChangeHeld } from './CriteriaChangeCard';
import { CriteriaChangeList, criteriaChangeRows } from './CriteriaChangeList';
import { RunSettingsSummary } from './RunSettingsSummary';
import { SessionStartProjectCard } from './StartProjectCard';
import { Tooltip, TEXT_TOOLTIP_DELAY_MS } from './ui/Tooltip';
import { DECIDED_BY_READER, type DecidedBy, useDecidedBy } from '../lib/teamAccount';

type TranslateFn = ReturnType<typeof createTranslator>['t'];

/**
 * The settlement question, asked in the conversation it was delivered to, at the moment it can
 * still change something: are these N conditions what done means for this project?
 *
 * THREE CARDS, ONE QUESTION, AND WHICH ONE IS ASKED IS THE PROJECT'S STATE
 * -----------------------------------------------------------------------
 * A project nobody has started is asked by "Start this project?" (`StartProjectCard.tsx`), and only
 * once its coordinator has asked: the criteria, the plan and how it runs, confirmed and started by
 * one press. A started project whose criteria moved since the owner confirmed them is asked by
 * "Confirm the new criteria?" (`CriteriaChangeCard.tsx`), which lists what moved. This card is the
 * third: a started project whose criteria nobody ever confirmed — the projects that were running
 * before confirming them was how a project started. `SessionAcceptanceConfirmationCard` below is
 * the one mount that draws whichever of the three is asking; "started" is the project's own
 * `startedAt` (`projectStarted`), and nothing else.
 *
 * WHY IT IS A CARD IN THE COORDINATOR CONVERSATION
 * ------------------------------------------------
 * `CONFIRM_ACCEPTANCE_CRITERIA` is HUMAN_ONLY, and on a started project the press confirms and
 * writes nothing else (`project-acceptance.service.ts`). Its door refuses any request that carries
 * an acting session and takes the browser's own credential, so the answer is pressed here, straight
 * at `POST /projects/:id/acceptance/confirmation`, with no agent between the press and the door. This
 * is the browser's half of what iOS and macOS draw as `AcceptanceConfirmationCard`
 * (`ApprovalCards.swift`), and it carries the provenance mark the other two cards Orbit draws into
 * a conversation carry, for their reason: a transcript is where an agent's words appear.
 *
 * WHY IT ARRIVES BEFORE THE WORK AND NOT AFTER IT
 * -----------------------------------------------
 * `settlementHeldOnConfirmation` used to wait until every criterion was met by its work, and that
 * is the moment the question is worth least: answering "no" then annuls work already done, so the
 * card could only ever be agreed with, and 20 of the 28 projects that reached DONE had gone round
 * it entirely. It is asked now at the one moment the answer is cheap — the plan is written and
 * nothing has run — so `satisfied` no longer enters the condition at all: an OPEN project, a set
 * that is not empty, at least one task filed under it, and a standing nobody has confirmed. The
 * criteria are on the card unfolded, because a digest can prove WHICH version was signed and never
 * that it was read. That moment belongs to the start card now; this card keeps the same rule for a
 * started project nobody ever confirmed.
 *
 * The sentences are OrbitKit's `AcceptanceConfirmations`, copied by hand, and
 * `AcceptanceConfirmationCopyParityTests.swift` reads them back out of this file: the two clients
 * share no compiler, so a sentence re-worded at one end only turns nothing else red.
 *
 * DELIVERED ONCE, RE-DERIVED ON EVERY RENDER
 * ------------------------------------------
 * The card appears on the first render the condition holds and stays for as long as this
 * conversation is on screen, the way a native delivered card does: started at another end, it goes
 * stale IN PLACE, with the button disabled and the reason above it, rather than vanishing mid-read.
 * Nothing about the set is kept across renders — the standing and the project are read again each
 * time — and a read that failed is not an answer: the card says it could not be re-read and offers
 * nothing to start, which is OrbitKit's rule for a standing it does not have. Editing any criterion
 * ends the confirmation, and the card comes back for the new version on the same condition.
 *
 * WHAT THE ANSWER LEAVES IS NOT THIS WINDOW'S TO KEEP, NOR THIS CARD'S TO HOLD
 * ---------------------------------------------------------------------------
 * A confirmed set leaves a RECEIPT in the conversation (`AcceptanceConfirmationReceipt`), drawn
 * from the door's own read and not from the window that pressed: who signed it, and which seal —
 * the version standing when it was signed, which is not always the version standing now. DRAWN
 * WHERE IT HAPPENED, by `WorkspaceView`'s `decisionReceipts` off the same read this card asks its
 * question from, and not at the tail of the pane by this card: a record is what happened, and the
 * bottom of a conversation is where the questions that are open NOW are drawn. Held here instead,
 * it sat under every later message for the life of the project — including in a conversation
 * started long after, and after the project was done — which is the state this card was moved out
 * of. A press made here gives the card up; a confirmation made at another end leaves the card
 * beside the record, for the rule above. A line this window remembered would have been the one
 * thing the reload took away, which is what happened before this receipt existed.
 *
 * WHAT THE PINNED STRIP IS TOLD
 * -----------------------------
 * Whether this card is on screen and its question is still unanswered (`onOpenQuestion`), which is
 * what iOS's needs-you bar counts. The card reports it rather than the strip reading the standing
 * again, because being on screen is this card's own state: delivered once, and still there —
 * stale — after the set was confirmed at another end.
 */

/** The card's heading: what the card is about, not whether it has been answered
 *  (`AcceptanceConfirmations.title`). */
export const ACCEPTANCE_CONFIRMATION_TITLE = englishT('sessions.approvalCriteriaDoneWhen');
/** The primary action for a project that is not running yet. This card is no longer drawn for one
 *  — the start card asks that, with the settings the start writes — and the word stays for a card
 *  delivered over a project whose read says so, and for the native card that shares it. */
export const ACCEPTANCE_START_LABEL = englishT('projects.startProjectAction');
/** …and what the SAME control says when the project is already handing work out. Two different
 *  facts are being answered here, and the verb has to follow the fact: a project already running on
 *  an older version of its plan is not being started by this press, it is being re-confirmed —
 *  saying "start" to it would name an act that is not available and imply a state it is not in
 *  (2026-09-18: seven OPEN projects were handing work out, and the card offered to start every one
 *  of them). Read off `startedAt` like the meta line's own field, and off nothing else. */
export const ACCEPTANCE_CONFIRM_LABEL = englishT('projects.settleConfirmAction');
/** The reading toggle once the criteria are shown whole. */
export const ACCEPTANCE_SHOW_LESS_LABEL = englishT('common.showLess');
/** How a stale standing's first line opens; a confirmation on record adds the seal it named. */
/** Where the project stands, as the meta line's third field says it: read off the project's own
 *  `startedAt` (`projectStarted`) and off nothing else — not off Automatic, which is how a started
 *  project runs rather than whether it does. */
export const ACCEPTANCE_NOT_STARTED = englishT('projects.confirmStateNotStarted');
export const ACCEPTANCE_STARTED = englishT('projects.confirmStateStarted');
/** …and what that field says when the project itself could not be read. A failed read is not an
 *  answer, and guessing "not started" at a project that is handing work out is the one thing this
 *  field was taken off the standing to stop saying. */
export const ACCEPTANCE_START_NOT_READ = englishT('projects.confirmStateStartNotRead');
/** Where the CONFIRMATION stands, as the meta line's fourth field says it. The other question
 *  entirely, and the only one the standing answers: whether anybody has said what done means here,
 *  and whether that is still the plan. */
export const ACCEPTANCE_CONFIRMED = englishT('projects.confirmStateConfirmed');
export const ACCEPTANCE_CHANGED_SINCE_CONFIRMED = englishT('projects.confirmStateChangedSince');
export const ACCEPTANCE_NOBODY_SAID_DONE = englishT('projects.confirmStateNobodySaidDone');
/** What the composer's bar says it is about to talk about, ahead of the project's own title. */
export const ACCEPTANCE_PLAN_CHANGE_PREFIX = englishT('projects.confirmPlanChangePrefix');
/** What the armed composer asks for. A message, not an answer: no door is waiting on it. */
export const ACCEPTANCE_PLAN_CHANGE_PLACEHOLDER = englishT('projects.confirmPlanChangePlaceholder');

/** What the armed composer asks for, by the card that armed it: the start card asks what should
 *  change before the project starts, the change card what should change about the new criteria. */
export function acceptancePlanChangePlaceholder(question?: SettlementQuestion, t: TranslateFn = englishT): string {
  if (question === 'START') return t('projects.startChatPlaceholder');
  if (question === 'CRITERIA_CHANGE') return t('projects.criteriaChangeChatPlaceholder');
  return t('projects.confirmPlanChangePlaceholder');
}

export const CONFIRMATION_UNREAD_EXPLANATION = englishT('projects.confirmUnreadExplanation');
/** What a press the door did not take says, over the door's own message. */
export const CONFIRMATION_NOT_RECORDED = englishT('projects.confirmNotRecorded');
/** What the record of a confirmation is headed: the two words the receipts Orbit already draws into
 *  a conversation use (`CRITERIA_DECISION_RECORDED_HEADING` next door), because it is the same
 *  thing — an answer to a question this conversation asked. */
export const ACCEPTANCE_RECEIPT_HEADING = englishT('sessions.approvalDecisionRecorded');
/** The receipt's row id, in the spelling the native client gives the same record
 *  (`DeliveredDecisionCard.id`), because both ends point at these by id from elsewhere. */
export const ACCEPTANCE_RECEIPT_ID = 'acceptance-confirmation-receipt';

/**
 * What the next send carries ahead of the typed message: the plan as it stands, named by its seal.
 *
 * The other three armed replies answer a call that is blocking on them, so their door already knows
 * what the reply is about. This one starts an ordinary turn at an idle agent, which knows none of
 * it — so the version being discussed rides with the message rather than being looked up, and the
 * seal is in it so a reply about a set that has since moved can be told apart from one about this
 * one.
 */
export function acceptancePlanChangeContext(plan: {
  projectTitle: string;
  criteriaDigest: string;
  criteria: string[];
  question?: SettlementQuestion;
}): string {
  const numbered = plan.criteria.map((text, index) => `${index + 1}. ${text}`).join('\n');
  // A started project's criteria are being worked against while it is asked, so its context does
  // not say that no work has started.
  if (plan.question === 'CRITERIA_CHANGE') {
    return (
      `About the acceptance criteria of “${plan.projectTitle}” — the ${plan.criteria.length} that `
      + `stand now, at seal ${shortSeal(plan.criteriaDigest)}, which changed after the owner `
      + `confirmed them while the project keeps running:\n\n${numbered}`
    );
  }
  return (
    `About the acceptance criteria of “${plan.projectTitle}” — the ${plan.criteria.length} that `
    + `stand now, at seal ${shortSeal(plan.criteriaDigest)}, which nobody has confirmed and which `
    + `no work has started against:\n\n${numbered}`
  );
}

/** What a card hands the composer when its reader wants to talk about the plan first: which plan,
 *  by its seal, and which card asked — the start card, the change card, or this one. */
export interface SettlementPlanChat {
  projectId: string;
  criteriaDigest: string;
  projectTitle: string;
  criteria: string[];
  question?: SettlementQuestion;
}

/** One stated criterion, as much of it as this card reads — the narrow view OrbitKit's
 *  `ProjectCriteriaDocument` takes of the same document. `satisfied` is absent when the read
 *  declined to answer, which is not a yes. */
export interface ConfirmationCriterion {
  id: string;
  ordinal: number;
  text: string;
  satisfied?: boolean;
}

/** As much of the project document as this card reads: the stated criteria, the title the meta
 *  line names it by, the status the card's own condition turns on, and whether the project has
 *  been started. */
export interface ConfirmationProjectDocument {
  title?: string;
  status?: string;
  /** When the project was started — the one write of the start card, or the backfill for a
   *  project that was running before starts were recorded — or null for one nobody has started.
   *  What "started" means on all three settlement cards (`projectStarted`). */
  startedAt?: string | null;
  /** How many tasks this project holds, off the same read's own `_count.tasks` — the total the
   *  project list shows, not a second count of this card's. Absent is read as none: this field
   *  GATES an action, and a gate nobody can establish stays shut (`acceptanceConfirmationAnswerable`
   *  above, for the same reason). */
  _count?: { tasks?: number };
  acceptanceCriteriaItems?: ConfirmationCriterion[];
}

/** The reading toggle's label. It carries the count because the count is the thing confirmed: a
 *  person is agreeing that THESE N conditions, together, express the goal. */
export function acceptanceReadLabel(count: number, t: TranslateFn = englishT): string {
  return t('projects.confirmReadAll', { count: String(count) });
}

/** Which project, how many conditions, whether it has been started, whether anybody has said what
 *  done means, and which version of them — in that order. The seal is last because it answers a
 *  question nobody has until they have read the rest: it names the version a press binds, and
 *  proves nothing about having read it.
 *
 *  TWO FIELDS BECAUSE THEY ARE TWO FACTS
 *  -------------------------------------
 *  One field used to answer both, off the standing alone: unconfirmed was printed "not started".
 *  That holds only for a project created since confirming became the press that starts one — for
 *  the projects that were already here it is simply a different question, and on 2026-09-18 seven
 *  OPEN projects were handing work out with no confirmation ever recorded. The card said "not
 *  started" about every one of them. So `started` is read off the project and `asked` off the
 *  standing, and neither is inferred from the other. */
export function acceptanceConfirmationMeta(
  standing: StandardSetConfirmationStanding | null,
  started: boolean | null,
  projectTitle: string,
  t: TranslateFn = englishT,
): string {
  if (!standing) return t('projects.confirmMetaUnread', { project: projectTitle });
  const count = standing.currentVersion.material.length;
  const stands =
    started === null
      ? t('projects.confirmStateStartNotRead')
      : started
        ? t('projects.confirmStateStarted')
        : t('projects.confirmStateNotStarted');
  const asked =
    standing.state === 'CONFIRMED'
      ? t('projects.confirmStateConfirmed')
      : standing.state === 'STALE'
        ? t('projects.confirmStateChangedSince')
        : t('projects.confirmStateNobodySaidDone');
  return t('projects.confirmMeta', {
    project: projectTitle,
    count: String(count),
    stands,
    asked,
    seal: shortSeal(standing.currentVersion.digest, t),
  });
}

/** The one paragraph the card keeps: what a confirmation binds the project to, and what ends it. It
 *  is never dropped — it is the mechanism, and the reason this card is asked before the work rather
 *  than after it. A stale standing says first why it is being asked a second time.
 *
 *  AND A PROJECT ALREADY RUNNING IS TOLD IT IN ITS OWN TENSE. "Once this starts" is the sentence
 *  for the project this card was written for — the plan is written and nothing has run. Said to one
 *  that is already handing work out it describes a beginning that happened some other day, which is
 *  the same defect as offering it a `Start` button: the card would be narrating a state the reader
 *  is not in. Which of the two it says is `started` — the same fact the meta line's third field and
 *  the action's label are read off, so all three agree by construction. */
export function acceptanceStartExplanation(
  count: number,
  standing: StandardSetConfirmationStanding | null,
  started: boolean | null = false,
  t: TranslateFn = englishT,
): string {
  const explains = started === true
    ? t('projects.confirmExplainsRunning', { count: String(count) })
    : t('projects.confirmExplainsStart', { count: String(count) });
  return standing?.state === 'STALE'
    ? t('projects.confirmExplainsAgain', { changed: t('projects.confirmChangedSince'), explains })
    : explains;
}

/** What the primary action says, for the project the card is actually about: `started`, read off
 *  `startedAt`, and never inferred from the standing. A `null` — a project document that
 *  did not answer — keeps the card's own word rather than guessing a tense for a project nobody has
 *  read, which is the rule the meta line's third field is under. */
export function acceptanceActionLabel(started: boolean | null, t: TranslateFn = englishT): string {
  return started === true ? t('projects.settleConfirmAction') : t('projects.startProjectAction');
}

/** Whether the confirm button may be pressed. Both un-confirmed states offer it, and it always
 *  sends the version standing NOW; a standing that could not be read offers nothing, because
 *  nobody can say which version a press would confirm. */
export function acceptanceConfirmationAnswerable(
  standing: StandardSetConfirmationStanding | null,
): boolean {
  return standing !== null && standing.state !== 'CONFIRMED';
}

/** Whether this card is still asking something — OrbitKit's `AcceptanceConfirmations.isOpen`, and
 *  what the pinned line counts. The standing is the whole of it, and deliberately: what is open is
 *  the QUESTION, and only a confirmation answers that. Whether the project has been started is the
 *  other fact the meta line carries, and a project already running has this question open all the
 *  same. A standing that could not be read leaves it open, because a failed read is this device's
 *  problem and not an answer. */
export function acceptanceConfirmationStillOpen(
  standing: StandardSetConfirmationStanding | null,
): boolean {
  return standing === null || standing.state !== 'CONFIRMED';
}

/** Why the button is dead, or null while it is live: a reader looking at a disabled action is told
 *  which fact made it so. */
export function acceptanceConfirmationStaleExplanation(
  standing: StandardSetConfirmationStanding | null,
  t: TranslateFn = englishT,
): string | null {
  if (!standing) return t('projects.confirmUnreadExplanation');
  if (standing.state !== 'CONFIRMED' || standing.confirmation === null) return null;
  return t('projects.confirmAlreadyConfirmed', { seal: shortSeal(standing.confirmation.criteriaDigest, t) });
}

/** What a START records: how many criteria the project was started on.
 *
 *  Read off the RECORD and never off the version standing now: after an edit the standing names the
 *  new set, and this line still has to name the one somebody actually signed. The seal it locked is
 *  in the fold (`acceptanceReceiptSeal`), where it is proof rather than the headline. One sentence,
 *  whether it is drawn the second the door answers or a week later on another device
 *  (`AcceptanceConfirmationCopyParityTests`). */
export function acceptanceConfirmedLine(confirmation: RecordedStandardSetConfirmation, t: TranslateFn = englishT, decidedBy: DecidedBy = DECIDED_BY_READER): string {
  const name = decidedBy(confirmation.confirmedById);
  const count = String(confirmation.criteriaMaterial.length);
  return name ? t('sessions.approvalReceiptStartedByMember', { name, count }) : t('sessions.approvalReceiptStarted', { count });
}

/** …and what every other confirmation records: the project was running already, and the press
 *  confirmed a version of its criteria rather than starting it — with what that version changed
 *  since the confirmation before it, which the record now keeps (`changes`), so every device and
 *  every reload says the same. A record older than that keeps no changes and says the count alone. */
export function acceptanceReconfirmedLine(confirmation: RecordedStandardSetConfirmation, t: TranslateFn = englishT, decidedBy: DecidedBy = DECIDED_BY_READER): string {
  const name = decidedBy(confirmation.confirmedById);
  const count = String(confirmation.criteriaMaterial.length);
  const line = name ? t('sessions.approvalReceiptConfirmedByMember', { name, count }) : t('sessions.approvalReceiptConfirmed', { count });
  const changes = confirmation.changes;
  if (!changes) return line;
  const moved = criteriaChangeSummary({
    added: changes.added.length,
    stricter: changes.stricter.length,
    revised: changes.revised.length,
    removed: changes.removed.length,
  }, t);
  const unchanged = changes.unchanged.length > 0
    ? t('projects.confirmReceiptUnchanged', { count: String(changes.unchanged.length) })
    : '';
  const summary = [moved, unchanged].filter(Boolean).join(t('sessions.ownerRequestListSeparator'));
  return summary ? `${line} · ${summary}` : line;
}

/** Which of the two a record says: a confirmation that started the project carries what the start
 *  left it with (`startedWith`), and one that started nothing does not. */
export function acceptanceReceiptLine(confirmation: RecordedStandardSetConfirmation, t: TranslateFn = englishT, decidedBy: DecidedBy = DECIDED_BY_READER): string {
  return confirmation.startedWith
    ? acceptanceConfirmedLine(confirmation, t, decidedBy)
    : acceptanceReconfirmedLine(confirmation, t, decidedBy);
}

/** The fold's toggle, closed: what it opens and how much of it there is. */
export function acceptanceReceiptOpenLabel(count: number, t: TranslateFn = englishT): string {
  return t('sessions.approvalReceiptOpen', { count });
}

/** …and, after it, how many of those criteria have changed and lost the words that were confirmed. */
export function acceptanceReceiptWordsGone(n: number, t: TranslateFn = englishT): string {
  return t('sessions.approvalReceiptNotKeptGone', { count: n });
}

/** Under a record whose words were kept, once some of them have moved: which, by number. */
export function acceptanceReceiptMovedNote(ordinals: number[], t: TranslateFn = englishT, name: string | null = null): string {
  const sorted = [...ordinals].sort((a, b) => a - b);
  if (sorted.length === 1) {
    const ordinal = String(sorted[0]);
    return name ? t('sessions.approvalReceiptMovedOneByMember', { name, ordinal }) : t('sessions.approvalReceiptMovedOne', { ordinal });
  }
  const moved = {
    ordinals: sorted.slice(0, -1).join(t('sessions.ownerRequestListSeparator')),
    last: String(sorted[sorted.length - 1]),
  };
  return name ? t('sessions.approvalReceiptMovedManyByMember', { name, ...moved }) : t('sessions.approvalReceiptMovedMany', moved);
}

/** The last line of the fold: the version this record names, as proof. */
export function acceptanceReceiptSeal(confirmation: RecordedStandardSetConfirmation, t: TranslateFn = englishT): string {
  return t('sessions.approvalReceiptSeal', { seal: shortSeal(confirmation.criteriaDigest, t) });
}

/** The note under the fold's list, or null when there is nothing to say. */
export function acceptanceReceiptNote(confirmation: RecordedStandardSetConfirmation, t: TranslateFn = englishT, decidedBy: DecidedBy = DECIDED_BY_READER): string | null {
  const criteria = confirmation.criteria ?? [];
  if (confirmation.wordingRecorded === false) {
    const gone = criteria.filter((item) => item.text === null).length;
    return t('sessions.approvalReceiptNotKept') + (gone > 0 ? acceptanceReceiptWordsGone(gone, t) : '');
  }
  const moved = criteria
    .filter((item) => item.since !== 'UNCHANGED' && item.ordinal !== null)
    .map((item) => item.ordinal as number);
  return moved.length > 0 ? acceptanceReceiptMovedNote(moved, t, decidedBy(confirmation.confirmedById)) : null;
}

/** Who made it and when, under that line — the stamp the other receipts carry (`by you at 09:15`),
 *  from the same clock. The door this card is pressed at takes the browser's own credential and
 *  refuses any request carrying an acting session, so an agent is never between the press and the
 *  record; in a team the record names the member who pressed to everybody but them. */
export function acceptanceReceiptStamp(
  confirmation: RecordedStandardSetConfirmation,
  t: TranslateFn = englishT,
  language: UiLanguage = 'en',
  decidedBy: DecidedBy = DECIDED_BY_READER,
): string {
  const name = decidedBy(confirmation.confirmedById);
  const time = receiptMoment(confirmation.confirmedAt, language);
  return name ? t('projects.confirmReceiptByMemberAt', { name, time }) : t('projects.confirmReceiptByYouAt', { time });
}

/**
 * Whether this card asks its question: a STARTED project running on a plan nobody has confirmed,
 * read off the confirmation standing and the project document — null for either one that could not
 * be read.
 *
 * The facts: the project is OPEN and started, it states criteria, it holds at least one task, the
 * set standing now has not been confirmed — and the change card is not the one asking. `satisfied`
 * is deliberately absent: waiting for every criterion to be met put the question at the moment it
 * could only be agreed with. No quiet period is needed either side of a write:
 * `project_update(acceptanceCriteriaItems)` replaces the whole set in one statement
 * (`criteria-pending-decisions.ts`), so a read never catches a plan half-written.
 *
 * A PROJECT NOBODY HAS STARTED IS NOT ASKED HERE. It used to be, as soon as it held one task — the
 * count was this condition's guess at when a plan was ready, and it put `Start the project` in
 * front of a coordinator still deciding how to split the work. It is asked by the start card now,
 * and only once its coordinator says the plan is ready (`project_request_start`). What is left for
 * this card is the started project nobody ever confirmed — the ones that were running before
 * confirming was how a project started — and a set that moved when the server could not say how,
 * which the change card cannot list.
 */
export function settlementHeldOnConfirmation(
  standing: StandardSetConfirmationStanding | null,
  project: ConfirmationProjectDocument | null,
): boolean {
  if (!acceptanceConfirmationAnswerable(standing)) return false;
  if (project === null || project.status !== 'OPEN') return false;
  if ((project.acceptanceCriteriaItems ?? []).length === 0) return false;
  if ((project._count?.tasks ?? 0) === 0) return false;
  if (projectStarted(project) !== true) return false;
  return !criteriaChangeHeld(standing, project);
}

/**
 * The card. Presentational apart from whether its criteria are shown whole: it issues no request,
 * so a render can assert what each standing puts on screen.
 *
 * TWO ACTIONS, AND THE READING TOGGLE IS NEITHER OF THEM
 * -----------------------------------------------------
 * Start, and talk about it first. Both are `CardAction`'s, at its sizes, under its one rule — an
 * action that cannot succeed is `disabled` rather than lit-and-refused — and neither carries a
 * subtitle, which is what once made one of these buttons two lines tall beside a one-line
 * neighbour. The criteria are on the card already, so opening them whole is a reading control and
 * sits with the text it unfolds rather than in the action row; it writes nothing and is never
 * disabled, as on the native card.
 */
export function AcceptanceConfirmationCard({
  ref,
  standing,
  criteria,
  projectTitle,
  started,
  busy = false,
  error = null,
  keys = false,
  onStart,
  onChatAbout,
}: {
  /** The card's own element, which is where its keyboard claim says it is drawn (`CardHotkey.ts`). */
  ref?: Ref<HTMLDivElement>;
  /** The confirmation standing, or null when it could not be read. */
  standing: StandardSetConfirmationStanding | null;
  /** The stated criteria, or null when the project document could not be read. */
  criteria: ConfirmationCriterion[] | null;
  /** What the meta line calls the project this plan belongs to. */
  projectTitle: string;
  /** Whether the project is handing its tasks out, or null when the project document could not be
   *  read. Not derived from `standing`: that is the whole point of this field. */
  started: boolean | null;
  /** A press from this card is on its way to the door, or the re-read after a refusal is. */
  busy?: boolean;
  /** The door's refusal of the last press, when it refused. */
  error?: Error | null;
  /** Whether this card holds the keyboard — see `CardHotkey.ts`. A static render never does. */
  keys?: boolean;
  onStart: () => void;
  /** Hands the reply to the bottom composer. The card stays and `onStart` stays live. */
  onChatAbout: () => void;
}): JSX.Element {
  const { t } = useLocale();
  const listId = useId();
  const [criteriaOpen, setCriteriaOpen] = useState(false);
  const answerable = acceptanceConfirmationAnswerable(standing);
  // Why the button is dead, when it is. A press made HERE never meets this: the card gives way to
  // its receipt the moment the door records the answer, so the one reading of its own answer this
  // card can be sure is wrong — "confirmed at another end" — is not a state it can be drawn in.
  const stale = acceptanceConfirmationStaleExplanation(standing, t);
  const items = [...(criteria ?? [])].sort((a, b) => a.ordinal - b.ordinal);
  return (
    <div ref={ref} className="approval-card settlement-card">
      <div className="approval-head settlement-card-head">
        <span className="settlement-card-heading">{t('sessions.approvalCriteriaDoneWhen')}</span>
        <Tooltip content={t('projects.confirmProvenanceTitle')} align="end" delay={TEXT_TOOLTIP_DELAY_MS}>
          <span className="criteria-provenance">
            {t('projects.doneFromOrbit')}
          </span>
        </Tooltip>
      </div>
      <div className="approval-body is-questions settlement-card-body">
        <div className="settlement-card-meta">
          {acceptanceConfirmationMeta(standing, started, projectTitle, t)}
        </div>
        {stale ? <p className="settlement-card-stale">{stale}</p> : null}
        {/* The set itself, open. Load-bearing rather than decorative: a folded list is an
            invitation to sign what was never opened, and the version digest proves only WHICH
            wording was signed. Each condition is clamped to two lines so N of them stay one
            card; the toggle under them takes the clamp off. */}
        {items.length > 0 ? (
          <>
            <ol
              id={listId}
              className={criteriaOpen ? 'settlement-card-criteria is-open' : 'settlement-card-criteria'}
            >
              {items.map((item) => (
                <li key={item.id} value={item.ordinal}>
                  <span className="settlement-card-criterion">{item.text}</span>
                </li>
              ))}
            </ol>
            <button
              type="button"
              className="settlement-card-read"
              aria-expanded={criteriaOpen}
              aria-controls={listId}
              onClick={() => setCriteriaOpen((open) => !open)}
            >
              {criteriaOpen ? t('common.showLess') : acceptanceReadLabel(items.length, t)}
            </button>
          </>
        ) : null}
        <p className="settlement-card-explains">
          {acceptanceStartExplanation(items.length, standing, started, t)}
        </p>
        {error ? (
          <Alert
            className="settlement-card-error"
            type="error"
            title={t('projects.confirmNotRecorded')}
            description={error.message}
          />
        ) : null}
      </div>
      <CardActions className="approval-actions settlement-card-actions">
        {/* The verb follows the project: a project this card is about to start, or one that is
            already handing work out and is being re-confirmed (`acceptanceActionLabel`). */}
        <CardActionButton tone="primary" disabled={busy || !answerable} onClick={onStart}>
          {acceptanceActionLabel(started, t)}
          {/* The hint follows the confirmation button's own disabled state. */}
          {keys && !(busy || !answerable) && <span className="approval-kbd">{ENTER_HINT}</span>}
        </CardActionButton>
        {/* The same control, and the same word for it, as the other three cards that hand a
            reply to the composer. Dead only where there is no version to talk about: a standing
            that could not be read names none. */}
        <CardActionButton tone="secondary" disabled={standing === null} onClick={onChatAbout}>
          {t('sessions.ownerRequestChat')}
        </CardActionButton>
      </CardActions>
    </div>
  );
}

/**
 * The record of a confirmation, drawn in the conversation it was made in — the fourth receipt,
 * beside the criteria decision's, the evidence decision's and the owner confirmation's, and for
 * the same reason each of those exists: the question leaves the conversation the moment it is
 * answered, and a window that kept the answer for as long as it remembered the press took the
 * decision out of the conversation the moment the page was reloaded.
 *
 * DRAWN FROM THE READ, NOT FROM THE WINDOW THAT PRESSED. `confirmation` is the newest record
 * `GET /projects/:id/acceptance/confirmation` publishes, so this is here on a device that never saw
 * the card, after a reload, and with the door's clock and seal on it rather than the pressing
 * page's. What it says is what was signed: the count and what it changed, who, and when — and,
 * folded, the criteria in the words confirmed and the seal it locked. Nothing on it is an action:
 * it is a record, and the question it answers is not on it; the fold only opens.
 *
 * A STALE SET DRAWS BOTH OF THEM: this, naming the version somebody signed, and the card asking
 * about the version standing now. They are two different facts — what was agreed, and what nobody
 * has agreed to yet — and only the second is a question.
 *
 * WHERE IT IS DRAWN IS THE CALLER'S, AND IT IS NOT THE TAIL. `afterSeq`-anchored into the
 * transcript at the door's own clock (`decisionReceiptAnchor`, `WorkspaceView`'s
 * `decisionReceipts`), like the criteria, evidence and owner receipts beside it, and like this
 * record on the native clients (`AcceptanceConfirmations.receipt` +
 * `ReceiptAnchor.after(items:at:)`) — a moment older than every loaded event is a record about a
 * conversation this one is not — it leads at the HEAD of the window instead, above the first row
 * and above the load-earlier control (`decisionReceiptAnchor`), which is where the native clients
 * draw it too (`ReceiptAnchor.Placement.beforeWindow`).
 */
export function AcceptanceConfirmationReceipt({
  confirmation,
}: {
  /** The newest confirmation on record, as the standing read publishes it. */
  confirmation: RecordedStandardSetConfirmation;
}): JSX.Element {
  const { t, resolved } = useLocale();
  const decidedBy = useDecidedBy();
  const started = confirmation.startedWith ?? null;
  return (
    <div className="approval-card settlement-receipt" id={ACCEPTANCE_RECEIPT_ID}>
      <div className="approval-head settlement-card-head">
        <span className="settlement-card-heading">{t('sessions.approvalDecisionRecorded')}</span>
        <Tooltip content={t('projects.confirmProvenanceTitle')} align="end" delay={TEXT_TOOLTIP_DELAY_MS}>
          <span className="criteria-provenance">
            {t('projects.doneFromOrbit')}
          </span>
        </Tooltip>
      </div>
      <div className="approval-body settlement-receipt-body">
        <p className="settlement-receipt-line">{acceptanceReceiptLine(confirmation, t, decidedBy)}</p>
        {/* A start's record says what the project was started WITH — the settings the owner
            pressed, as the start recorded them, and which of them the owner changed from the
            coordinator's suggestion. Off the record, not off today's settings. */}
        {started ? (
          <RunSettingsSummary
            className="settlement-receipt-settings"
            settings={started.settings}
            differs={started.differsFromRequest}
          />
        ) : null}
        <p className="settlement-receipt-stamp">{acceptanceReceiptStamp(confirmation, t, resolved, decidedBy)}</p>
        <AcceptanceReceiptFold confirmation={confirmation} />
      </div>
    </div>
  );
}

/**
 * WHAT THE CONFIRMATION WAS ABOUT, folded under its record (docs/mocks/acceptance-receipt-fold).
 *
 * Pressing the button used to be the moment the criteria became unreadable: the card had them, and
 * the receipt that replaced it had a count and a seal (the account owner, 2026-11-19). So the
 * receipt carries the confirmed set, closed by default — its job is to say the answer was recorded,
 * and what it was about is the question a reader asks second. `<details>` rather than state, as on
 * the criteria decision's receipt: a record drawn from the read keeps nothing across renders.
 *
 * In order: what changed, in the change card's own rows; the set, numbered, in the words that were
 * confirmed; a note when some of it has moved or its words were never kept; and the seal.
 */
export function AcceptanceReceiptFold({
  confirmation,
}: {
  confirmation: RecordedStandardSetConfirmation;
}): JSX.Element | null {
  const { t } = useLocale();
  const criteria = confirmation.criteria ?? [];
  if (criteria.length === 0) return null;
  const added = new Set((confirmation.changes?.added ?? []).map((change) => change.key));
  const note = acceptanceReceiptNote(confirmation, t, useDecidedBy());
  return (
    <details className="settlement-receipt-fold">
      <summary className="settlement-card-read">
        <span className="settlement-receipt-when-closed">
          {acceptanceReceiptOpenLabel(confirmation.criteriaMaterial.length, t)}
        </span>
        <span className="settlement-receipt-when-open">{t('sessions.approvalReceiptHide')}</span>
      </summary>
      {confirmation.changes ? <CriteriaChangeList rows={criteriaChangeRows(confirmation.changes, t)} /> : null}
      <ol className="settlement-card-criteria is-open">
        {criteria.map((item) => (
          <li
            key={item.key}
            value={item.ordinal ?? undefined}
            className={item.ordinal === null ? 'settlement-receipt-unnumbered' : undefined}
          >
            <span className="settlement-card-criterion">
              {item.text === null
                ? <span className="settlement-receipt-gone">{t('sessions.approvalReceiptWordsGone')}</span>
                : item.text}
              {added.has(item.key)
                ? <span className="settlement-receipt-tag is-new">{t('sessions.approvalReceiptTagNew')}</span>
                : null}
              {item.since === 'EDITED'
                ? <span className="settlement-receipt-tag is-moved">{t('sessions.approvalReceiptTagEdited')}</span>
                : null}
              {item.since === 'REMOVED'
                ? <span className="settlement-receipt-tag is-moved">{t('sessions.approvalReceiptTagRemoved')}</span>
                : null}
            </span>
          </li>
        ))}
      </ol>
      {note ? <p className="settlement-card-explains">{note}</p> : null}
      <p className="settlement-receipt-seal">{acceptanceReceiptSeal(confirmation, t)}</p>
    </details>
  );
}

/**
 * The settlement card for one conversation: whichever of the three is asking — "Start this
 * project?", "Confirm the new criteria?", or this card — mounted as one, so the conversation and
 * the strip pinned over it hear about exactly one question.
 *
 * Each card reads, delivers and answers its own question, and their conditions are exclusive by
 * construction: an unstarted project is the start card's alone, and a started one is the change
 * card's while the server can say what changed and this card's otherwise. What comes back up is
 * which of them is on screen and still asking (`onOpenQuestion`), which is what the strip names.
 */
export function SessionAcceptanceConfirmationCard({
  projectId,
  onOpenQuestion,
  onChatAbout,
  onViewTasks,
}: {
  /** The project this session coordinates. Ordinary sessions have none and get no card. */
  projectId: string | null | undefined;
  /** Told which question is on screen and still asking — or null — each time that changes, and
   *  null when the cards go: what the pinned strip points at (`DecisionRail.tsx`). A stable
   *  function. */
  onOpenQuestion?: (question: SettlementQuestion | null) => void;
  /** Arms the bottom composer to talk about the plan, given what the next send should carry. */
  onChatAbout?: (plan: SettlementPlanChat) => void;
  /** Opens the tasks this conversation created, for the start card's "View tasks". */
  onViewTasks?: () => void;
}): JSX.Element {
  const [open, setOpen] = useState<Record<SettlementQuestion, boolean>>({
    START: false,
    CRITERIA_CHANGE: false,
    CONFIRMATION: false,
  });
  const report = useCallback((question: SettlementQuestion, isOpen: boolean) => {
    setOpen((previous) => (previous[question] === isOpen ? previous : { ...previous, [question]: isOpen }));
  }, []);
  const onStartOpen = useCallback((isOpen: boolean) => report('START', isOpen), [report]);
  const onChangeOpen = useCallback((isOpen: boolean) => report('CRITERIA_CHANGE', isOpen), [report]);
  const onConfirmationOpen = useCallback((isOpen: boolean) => report('CONFIRMATION', isOpen), [report]);
  const asking: SettlementQuestion | null = open.START
    ? 'START'
    : open.CRITERIA_CHANGE
      ? 'CRITERIA_CHANGE'
      : open.CONFIRMATION
        ? 'CONFIRMATION'
        : null;
  useEffect(() => {
    onOpenQuestion?.(asking);
  }, [onOpenQuestion, asking]);
  useEffect(() => () => onOpenQuestion?.(null), [onOpenQuestion]);
  return (
    <>
      <SessionStartProjectCard
        projectId={projectId}
        onOpen={onStartOpen}
        onChatAbout={onChatAbout}
        onViewTasks={onViewTasks}
      />
      <SessionCriteriaChangeCard projectId={projectId} onOpen={onChangeOpen} onChatAbout={onChatAbout} />
      <SessionCriteriaConfirmationCard
        projectId={projectId}
        onOpen={onConfirmationOpen}
        onChatAbout={onChatAbout}
      />
    </>
  );
}

/**
 * This card, wired: at most one, delivered the first time a started project runs on a plan nobody
 * has confirmed, and re-derived from both reads on every render after that.
 *
 * The standing is read under `acceptanceConfirmationQuery` — the same query the conversation draws
 * the record from — and the project under the project page's own `['project', id]`. A press sends
 * `currentVersion.digest` from the read the card is drawn from; the door refuses a version that
 * moved in between, and the answer to that refusal is to read the set again — so a refusal
 * re-reads, and the card stays busy until that read has landed.
 *
 * One thing puts the card down, and it is the answer: a press the door took takes the question away
 * and the record of it is drawn by the conversation, where it happened. No action does. A third
 * action used to, while the question was asked at the end of a project, where
 * putting it down meant "let me answer once the work settles"; asked before anything has run it
 * would mean waiting for nothing, so the way past this card is to start the project or to say what
 * should change first.
 */
export function SessionCriteriaConfirmationCard({
  projectId,
  onOpen,
  onChatAbout,
}: {
  /** The project this session coordinates. Ordinary sessions have none and get no card. */
  projectId: string | null | undefined;
  /** Told whether this card is on screen and its question still open each time that changes, and
   *  `false` when the card goes. A stable function. */
  onOpen?: (open: boolean) => void;
  /** Arms the bottom composer to talk about this plan, given what the next send should carry as
   *  context. Nothing here is a door, and the card stays put. Called from a press only, so unlike
   *  `onOpen` it need not be stable. */
  onChatAbout?: (plan: SettlementPlanChat) => void;
}): JSX.Element | null {
  const { t } = useLocale();
  const [reviewOpen, setReviewOpen] = useState(false);
  const narrow = useIsMobile();
  const qc = useQueryClient();
  const project = projectId ?? '';
  const [delivered, setDelivered] = useState(false);
  const standingRead = useQuery({
    ...acceptanceConfirmationQuery(project),
    enabled: Boolean(projectId),
  });
  const documentRead = useQuery({
    queryKey: ['project', project],
    meta: { entities: ['project', 'task'] },
    queryFn: () =>
      api<ConfirmationProjectDocument>(`/projects/${encodeURIComponent(project)}`),
    enabled: Boolean(projectId),
    refetchInterval: streamPoll(20_000),
  });
  // A read that failed is not an answer, whatever an earlier read said.
  const standing = standingRead.isError ? null : (standingRead.data ?? null);
  const document = documentRead.isError ? null : (documentRead.data ?? null);
  const criteria = document?.acceptanceCriteriaItems ?? null;
  const held = settlementHeldOnConfirmation(standing, document);
  useEffect(() => {
    if (held) setDelivered(true);
  }, [held]);
  // On screen and still asking: the delivered card iOS's needs-you bar counts while
  // `AcceptanceConfirmations.isOpen`. `shown` is exactly what the render below draws, so the strip
  // is told about the card a reader can reach and not about the reads behind it.
  const shown = delivered || held;
  const openHere = shown && acceptanceConfirmationStillOpen(standing);
  useEffect(() => {
    onOpen?.(openHere);
  }, [onOpen, openHere]);
  useEffect(() => () => onOpen?.(false), [onOpen]);

  const confirm = useMutation({
    mutationFn: (criteriaDigest: string) => confirmAcceptanceCriteria(project, criteriaDigest),
    // The door returns the standing it just wrote: every surface on this key redraws from that.
    onSuccess: (next) => {
      qc.setQueryData(acceptanceConfirmationKey(project), next);
    },
    // Returned rather than fired off, so the button stays disabled until the read it re-derives
    // from has caught up with the refusal.
    onError: () => qc.invalidateQueries({ queryKey: acceptanceConfirmationKey(project) }),
  });

  // The record of the newest confirmation is NOT drawn here, and what this card keeps of a press
  // is nothing: the record belongs where it happened, which is the conversation's flow rather than
  // a card that exists for as long as a QUESTION does (`AcceptanceConfirmationReceipt`, inserted by
  // `WorkspaceView`'s `decisionReceipts` off this same read). A card that carried it stayed at the
  // bottom of the pane for the life of the project, drawn in a stack reserved for what is true now.
  //
  // A press made HERE gives the card up: the question is answered. A confirmation made at ANOTHER
  // end does not — that card stays where it is, going stale in place, because a reader halfway
  // through it must not watch it vanish while somebody else answers (`shown`).
  //
  // The press answers the version it signed and no other. The set can move after it — the owner's
  // own yes to a held proposal moves it — and the version standing then asks again; keyed to the
  // press alone, the card stayed gone while the session's row read "Waiting for approval". Only a
  // standing that names a different version brings it back: one this page could not read is not
  // news about the set.
  const answeredHere =
    confirm.isSuccess && (standing === null || standing.currentVersion.digest === confirm.variables);
  const title = document?.title || project;

  // Enter confirms the same standing as the button. Chat about this needs only a version to discuss.
  const start = (): void => {
    if (standing === null || !acceptanceConfirmationAnswerable(standing)) return;
    confirm.mutate(standing.currentVersion.digest);
  };
  const talkAbout = (): void => {
    if (standing === null) return;
    setReviewOpen(false);
    onChatAbout?.({
      projectId: project,
      criteriaDigest: standing.currentVersion.digest,
      projectTitle: title,
      criteria: [...(criteria ?? [])]
        .sort((a, b) => a.ordinal - b.ordinal)
        .map((item) => item.text),
      question: 'CONFIRMATION',
    });
  };
  // A press in flight, or one the door has taken, holds no confirmation key.
  const asking = shown && !answeredHere;
  const anchor = useRef<HTMLDivElement>(null);
  const keys = useDecisionCardKeys({
    confirmEnabled: (!narrow || reviewOpen) && asking && !confirm.isPending && acceptanceConfirmationAnswerable(standing),
    onConfirm: start,
    anchor,
  });

  if (!shown || answeredHere) return null;
  // The preview is what stays in place, so it says why the card went stale — as the start card's
  // does — rather than leaving that reason to a review nobody has cause to open.
  return (
    <ReviewCard id="settlement-preview" title={t('sessions.approvalCriteriaDoneWhen')} summary={title}
      meta={acceptanceConfirmationStaleExplanation(standing, t) ?? t('projects.doneCountCriteria', { count: String(criteria?.length ?? 0) })}
      open={reviewOpen} onOpenChange={setReviewOpen}>
    <AcceptanceConfirmationCard
      ref={anchor}
      standing={standing}
      criteria={criteria}
      projectTitle={title}
      // Straight off the project read, absent-or-unread meaning neither yes nor no.
      started={document === null ? null : projectStarted(document)}
      busy={confirm.isPending}
      error={confirm.isError ? confirm.error : null}
      keys={keys}
      onStart={start}
      onChatAbout={talkAbout}
    />
    </ReviewCard>
  );
}
