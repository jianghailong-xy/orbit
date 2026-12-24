import { useEffect, useRef, useState, type JSX, type Ref } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import type { DoneRequest, OwnerCardTranslation, ProjectDoneCheck, ProjectDoneFinding, ProjectDoneRecord, ProjectOpenItemRow, SessionWaitingKind, ProjectTextTranslation } from '@orbit/shared';
import { api } from '../api';
import {
  acceptanceConfirmationKey,
  readAcceptanceConfirmation,
  type StandardSetConfirmationStanding,
} from '../lib/acceptanceConfirmation';
import { ENTER_HINT, SHORTCUT_HINT, useCardKeyClaim } from './CardHotkey';
import { PROVENANCE_LABEL, PROVENANCE_TITLE } from './CriteriaDecisionCard';
import {
  DONE_CARD_COORDINATOR_CALL,
  DONE_CARD_SHOW_ALL,
  DONE_CARD_SHOW_LESS,
  DONE_CARD_HEADING,
  DONE_CARD_RECORD_HEADING,
  DONE_CARD_MISSING,
  DONE_CARD_NOT_YET,
  DONE_CARD_NOT_YET_OPTIONAL_LABEL,
  DONE_CARD_NOT_YET_OPTIONAL_PLACEHOLDER,
  DONE_CARD_NOT_YET_ESCALATED_HINT,
  DONE_CARD_KEEP_OPEN,
  DONE_CARD_CANCEL,
  DONE_CARD_LAND_ON_MAIN,
  DONE_CARD_ASK_COORDINATOR_LAND,
  DONE_CARD_REVIEW_AND_ACT,
  DONE_CARD_ORBIT_CHECKED,
  DONE_CARD_RECORD,
  DONE_CARD_REOPEN,
  DONE_CARD_RECEIPT,
  DONE_CARD_SEE_ACCEPTED,
  DONE_CARD_ANYWAY_KEEPS,
  DONE_CARD_FINDINGS_HEADING_ONE,
  DONE_CARD_MOVE_HINT,
  DONE_CARD_MOVE_TO_FOLLOW_UP,
  DONE_CARD_OPEN,
  DONE_CARD_STANDS_IN_WAY,
  DONE_CARD_STANDS_IN_WAY_ONE,
  DONE_CHECK_ON_PROJECT_BRANCH_NO_MERGE,
  CRITERION_CONFIRM,
  CRITERION_CONFIRM_AGAIN,
  PROJECT_DONE_COPY,
  confirmationLine,
  criteriaPhrase,
  criterionForGap,
  declineProjectDone,
  doneCriterionRowState,
  doneFindingLine,
  doneProvenance,
  summarizedWarningLines,
  updateProjectStatus,
  formatDoneDate,
  formatDoneDateTime,
  doneRequestWaiting,
  landingReasonLabel,
  orbitCheckedOpenItemCount,
  projectDoneCardTally,
  criteriaInFlightCount,
  projectDoneReceiptTally,
  projectWhyNotDoneTally,
  whyNotDoneNeedsCallDetail,
  whyNotDoneWaitingDetail,
  type ProjectDerivedDone,
  type ProjectDoneCounts,
  type ProjectDoneDocument,
} from '../lib/projectDone';
import { mainBranchName, projectStarted } from '../lib/projectStart';
import { projectTaskPath } from '../lib/projectTaskRoute';
import { AppLink } from './AppLink';
import { ConfirmCriterionDialog, type ConfirmCriterionSubject } from './ConfirmCriterionDialog';
import { MovedOutLines } from './ProjectAcceptanceCard';
import { MoveCriterionDialog, type MoveCriterionSubject } from './MoveCriterionDialog';
import { RefusedAnswerFoot, useOwnerCardFlip, useOwnerCardTranslation } from './TranslationParts';
import { Alert } from './ui/Alert';
import { answerRefusedUntranslated, criterionTextIn } from '../lib/translation';
import { Dialog } from './ui/Dialog';
import { Textarea } from './ui/Textarea';
import { streamPoll } from '../lib/listBudget';
import { Tooltip, TEXT_TOOLTIP_DELAY_MS } from './ui/Tooltip';

/**
 * WHY this project is not DONE — the projection, rendered.
 *
 * NOT DRAWN IN ANY CONVERSATION SINCE 2026-10-07
 * ----------------------------------------------
 * Everything below belongs to two cards this file used to put in the coordinating conversation:
 * `ProjectSettlementCard` (the rule sentence and the withheld clauses, "Confirm the criteria" and
 * "Ask the coordinator to handle it") and `ProjectWhyNotDoneCard` in its open state (the two groups
 * — Waiting on work, Needs your call — and the same hand-over press). The owner's ruling of
 * 2026-10-07 04:20Z took that question out of the conversation: nothing draws either card now, and
 * `SessionProjectSettlementCard` at the bottom of this file — the only thing that ever did — draws
 * the owner's card, its receipt, or nothing at all. What survives of `ProjectWhyNotDoneCard` is its
 * TERMINAL state, the record Orbit writes itself — the project page's ending, where its progress
 * card was (`pageSettledDoc` in WorkspaceView.tsx); since the owner's ruling of 2026-10-25 no
 * conversation draws that either. The components, their presses and their words stay in the tree
 * as the projection's own unit-tested rendering; removing them is a cleanup of its own.
 *
 * THE QUESTION THIS ASKS, AND THE ONE IT REPLACED
 * -----------------------------------------------
 * `project.status` is not a column somebody writes any more. `project-done-derived.ts` projects it
 * from two committed facts — every stated criterion satisfied AND landed AND counting, under a
 * confirmation naming the set that stands today — and `storeDerivedProjectStatus` stores the answer
 * on three edges (a project write, the standard-set confirmation, every merge receipt). So the
 * question a reader has is never "shall we call this done?", which the server answers by itself,
 * but "it looks finished — what is it waiting for?".
 *
 * Until 2026-09-20 this card asked the first question and offered a press that wrote `status`
 * directly. That press was undone by the next projection, the card's own condition was strictly
 * WEAKER than the one the column is written from (it never looked at `landing` or at the
 * confirmation), and no session ever read as waiting on it, because a card this file draws is not
 * something the server counts (`sessionWaitingKind` counts approvals and pending decisions). The
 * card now reads `derivedDone` off the project document and renders the derivation's own answer.
 *
 * NOTHING HERE RESTATES THE RULE
 * ------------------------------
 * `withheld` is every clause that does not hold, and each criterion carries the clauses IT trips
 * (`DerivedDoneCriterionAnswer.withheld`). This file groups by that field and writes no predicate
 * of its own: a client that decided which criteria have landed would be a second statement of the
 * rule, and the two would drift.
 *
 * TWO PRESSES, AND NEITHER IS "DONE"
 * ----------------------------------
 * `Confirm the criteria` appears only when the set standing today is unconfirmed — the derivation's
 * second input, and the one thing on this card only a person supplies (`POST
 * /projects/:id/acceptance/confirmation`, the same door the start card presses, with the browser's
 * credential and no acting session). Every other clause is work rather than a decision, and the
 * work is not the reader's: `Ask the coordinator to handle it` hands the card's own facts to the
 * conversation that coordinates this project — the conversation this card is drawn in — which is
 * the one place the work can start from.
 *
 * Until 2026-09-25 that second press was `Chat about this`, which put the same facts in the
 * composer and waited for a person to type before anything reached the agent. That is this
 * delivery with a step in front of it, and two labels for one act is a rule a reader has to learn;
 * the composer is still below for anything the card does not carry.
 *
 * THE SETTLED STATE IS DERIVED TOO
 * --------------------------------
 * When the derivation stops withholding, this card says so in place. That state is not a receipt
 * held in memory — it is read back from the same projection, so it survives a reload, another
 * device and another conversation, which the press-shaped receipt it replaced did not.
 */

/** The clauses a project's settlement can be withheld by, as the server names them
 *  (`DerivedDoneWithheld`). Carried whole so a clause this file does not know about is still
 *  reported rather than silently dropped. */
export type SettlementClause =
  | 'NO_CRITERIA_STATED'
  | 'CRITERION_UNSATISFIED'
  | 'CRITERION_UNLANDED'
  | 'CRITERION_AUTHORED_BY_ITS_OWN_EVIDENCE'
  | 'STANDARD_SET_UNCONFIRMED';

export type SettlementLanding = 'LANDED' | 'ON_INTEGRATION_LINE' | 'UNKNOWN';
export type SettlementIndependence = 'INDEPENDENT' | 'AUTHORED_BY_ITS_OWN_EVIDENCE';

/** One session that wrote a criterion AND produced evidence for it. */
export interface SettlementConflict {
  sessionId: string;
  taskId: string;
  taskTitle: string;
}

/** What would make a criterion count again, in the server's own words. */
export interface SettlementRemedy {
  requiredAction: string;
  instruction: string;
}

/** One criterion's answer from the projection, with the clauses it trips. */
export interface SettlementCriterionAnswer {
  definitionId: string;
  satisfied: boolean;
  landing: SettlementLanding;
  independence: SettlementIndependence;
  conflicts: SettlementConflict[];
  remedy: SettlementRemedy | null;
  withheld: SettlementClause[];
  landingReason?: string | null;
}

/** `derivedDone`, as the project document serves it. */
export interface SettlementProjection {
  status: 'OPEN' | 'DONE';
  done: boolean;
  withheld: SettlementClause[];
  criteria: SettlementCriterionAnswer[];
  confirmation: 'UNCONFIRMED' | 'CONFIRMED' | 'STALE';
  counts?: {
    criteria: number;
    met: number;
    landed: number;
    onMain: number;
    byReason: Record<string, number>;
  };
}

/** As much of the project document as this card reads: the words of each criterion, the task tally
 *  it will not interrupt, and the projection that says why the column is what it is. */
export interface SettlementProjectDocument {
  title: string;
  /** Absent from a read that did not say where the project stands, which is not an OPEN one. */
  status?: string;
  acceptanceCriteriaItems?: Array<{ id: string; ordinal: number; text: string }>;
  /** Statuses with no tasks are absent from the server's tally entirely, so an empty object means
   *  "no tasks" rather than "counts unavailable". */
  tasksByStatus?: Record<string, number>;
  /** The projection. Absent from a server that predates it, which draws no card. */
  derivedDone?: SettlementProjection;
  doneBy?: 'OWNER' | 'DERIVED' | null;
  doneAt?: string | null;
  acceptedGaps?: readonly Record<string, unknown>[] | null;
  /** Null while nobody has started the project; absent from a server that predates starts. */
  startedAt?: string | null;
}

/** The card's heading: the question a reader actually has, since the server settles the project
 *  itself and this is the only thing left to explain. */
export const SETTLEMENT_HEADING = 'Why is this project not done?';

/** The rule the card is about to hold up against this project. The count of clauses that do not
 *  hold is appended per render (`settlementExplains`). */
export const SETTLEMENT_RULE =
  'Orbit records a project done by itself — no press, no agent — when every stated criterion is '
  + 'met by work that has landed and counts, under a criteria set you have confirmed.';

/** The one press on this card that is a DECISION. It is the derivation's second input, not a
 *  status write. */
export const SETTLEMENT_CONFIRM_ACTION = 'Confirm the criteria';
/** The card's other press, and the one every withheld clause shares: it hands the card's own facts
 *  to the conversation that coordinates the project — the conversation this card is drawn in. Work
 *  is not a decision, but it is also not the reader's, so it goes where it can be started. */
export const SETTLEMENT_DELEGATE_ACTION = 'Ask the coordinator to handle it';
/** Shown under the actions: what that press does rather than what it says. */
export const SETTLEMENT_DELEGATE_HINT =
  '“Ask the coordinator to handle it” sends the card’s own facts into this conversation — the '
  + 'blocked criteria, what Orbit says each is waiting on, and what would clear them — and the '
  + 'coordinator picks it up from there.';
/** The settled state: the derivation stopped withholding, which is the whole of "done" here. It
 *  is the card's HEADING in that state — the question above it is the state's question, and a card
 *  that has stopped withholding must not go on asking it. */
export const SETTLEMENT_SETTLED_TITLE = 'Orbit recorded this project done.';
export const SETTLEMENT_SETTLED_BODY =
  'Every stated criterion is met by work that has landed and counts, under a criteria set you have '
  + 'confirmed — so nothing here was left to ask.';
export const SETTLEMENT_SETTLED_PROVENANCE =
  'Recorded by the derivation, not by a press. Nothing on this card was pressed, and there is '
  + 'nothing here to press.';
/** The refusal of the one press, when the confirmation door refuses. */
export const SETTLEMENT_NOT_RECORDED = 'The criteria were not confirmed';
export const SETTLEMENT_SHOW_LESS = 'Show less';
/** How many criteria a block lists before folding the rest behind a toggle. */
export const SETTLEMENT_PREVIEW = 3;

/** `N of those do not hold here.`, with the one-clause case reading as a sentence rather than as a
 *  count of one. */
export function settlementExplains(withheld: readonly SettlementClause[]): string {
  const n = withheld.length;
  return `${SETTLEMENT_RULE} ${n === 1 ? 'One of those does not hold here.' : `${n} of those do not hold here.`}`;
}

/** What the meta line says the project is, and the one fact that put this card on screen. */
export function settlementMeta(project: SettlementProjectDocument): string {
  return `${project.title} · every stated criterion has been met by the work filed under it, and `
    + 'Orbit has not recorded it done';
}

/** What the server can say about ONE criterion, in the order the two facts have to be read: what
 *  settled, then whether anything proves it landed. The landing half is never phrased as a finding
 *  about the work — there is no receipt, and that is all it says. */
export function settlementCriterionFacts(criterion: SettlementCriterionAnswer): string {
  const settlement = criterion.satisfied ? 'Settled' : 'Not settled';
  const landing =
    criterion.landing === 'LANDED'
      ? 'Landed'
      : criterion.landing === 'ON_INTEGRATION_LINE'
        ? 'On the integration line'
        : 'No receipt';
  return `${settlement} · ${landing}`;
}

/** The two task statuses that END a task — FAILED is deliberately not one of them, since it is a
 *  run's own report that it stopped short and the work under it is still outstanding. */
const SETTLED_TASK_STATUSES: ReadonlyArray<string> = ['DONE', 'CANCELLED'];

/** How much work is still outstanding under the project, from the tally the document carries. */
function unfinishedTasks(byStatus: Record<string, number>): number {
  return Object.entries(byStatus)
    .filter(([status]) => !SETTLED_TASK_STATUSES.includes(status))
    .reduce((total, [, count]) => total + count, 0);
}

/** The tally under the criteria: the set in numbers, then what is still open under it when there is
 *  anything to say. The second sentence is dropped whole when both of its counts are zero and when
 *  the document carried no tally — a line reading "0 tasks still unsettled, 0 ended FAILED" is a
 *  claim nobody made. */
export function settlementTally(project: SettlementProjectDocument): string {
  const criteria = project.derivedDone?.criteria ?? [];
  const settled = criteria.filter((criterion) => criterion.satisfied).length;
  const noReceipt = criteria.filter((criterion) => criterion.landing === 'UNKNOWN').length;
  const line =
    `${criteria.length} stated criteria · ${settled} settled by the work filed under them · `
    + `${noReceipt} with no merge receipt`;
  if (!project.tasksByStatus) return line;
  const unsettled = unfinishedTasks(project.tasksByStatus);
  const failed = project.tasksByStatus.FAILED ?? 0;
  if (unsettled === 0 && failed === 0) return line;
  return `${line} · ${unsettled} task still unsettled, ${failed} ended FAILED`;
}

/**
 * Whether this project is the one the card is for: it LOOKS finished and the derivation says it is
 * not — OPEN and started, every stated criterion met by the work filed under it, no task under it
 * IN_PROGRESS, and a projection that does not call it done.
 *
 * The first half is what kept the card off every unfinished project ("the work is not done yet"
 * is not news, and a card saying it under every project forever is what the condition is shaped to
 * avoid); the second is what makes it a question rather than a status. Both halves come off the
 * same read, and the projection decides the second one — this file decides nothing about DONE.
 *
 * NOTHING DRAWS IT ANY MORE
 * -------------------------
 * This condition IS the old `asksWhyNotDone`, and since 2026-10-07 nothing asks it: the owner's
 * ruling of that day took the question out of the conversation altogether. It is kept — declared
 * and tested, with no caller — as the plainest statement of what "looks finished" means, which is
 * the state a reader of the ruling comes looking for. A conversation draws nothing in this state
 * (and the native clients answer `.none` for it, `ProjectDone.slot`), which
 * `ProjectDoneConversation.test.tsx` pins.
 */
export function settlementHeldOnProject(
  project: SettlementProjectDocument | null | undefined,
): boolean {
  if (!project || project.status !== 'OPEN' || projectStarted(project) !== true) return false;
  const projection = project.derivedDone;
  if (!projection || projection.done || projection.criteria.length === 0) return false;
  if (!projection.criteria.every((criterion) => criterion.satisfied)) return false;
  // Not while something is running: this is a question about a project that has stopped, and
  // asking it mid-sweep would put it up and take it down again for no reader's benefit.
  return (project.tasksByStatus?.IN_PROGRESS ?? 0) === 0;
}

function plural(n: number, one: string, many: string): string {
  return n === 1 ? one : many;
}

/** What a block is called, per clause. A criterion-side block counts the criteria that trip it. */
export function settlementBlockTitle(clause: SettlementClause, n: number): string {
  switch (clause) {
    case 'NO_CRITERIA_STATED':
      return 'this project states no criteria';
    case 'CRITERION_UNSATISFIED':
      return `${n} ${plural(n, 'criterion has', 'criteria have')} not been met by the work filed `
        + `under ${plural(n, 'it', 'them')}`;
    case 'CRITERION_UNLANDED':
      return `${n} ${plural(n, 'criterion has', 'criteria have')} no merge receipt proving `
        + `${plural(n, 'it', 'they')} landed`;
    case 'CRITERION_AUTHORED_BY_ITS_OWN_EVIDENCE':
      return n === 1
        ? 'one criterion does not count: the conversation that wrote its wording also produced its '
          + 'evidence'
        : `${n} criteria do not count: the conversations that wrote their wording also produced `
          + 'their evidence';
    case 'STANDARD_SET_UNCONFIRMED':
      return 'the criteria on record have not been confirmed in their current wording';
  }
}

/** Why that clause matters, in the reader's terms rather than the derivation's. */
export function settlementBlockExplanation(clause: SettlementClause): string {
  switch (clause) {
    case 'NO_CRITERIA_STATED':
      return 'A project that states no criteria states no goal, so there is nothing for work to '
        + 'meet and nothing for this projection to settle.';
    case 'CRITERION_UNSATISFIED':
      return 'These are the criteria the work filed under them has not met. The card is here '
        + 'because the rest of the set reads met — this is what the derivation is left waiting on.';
    case 'CRITERION_UNLANDED':
      return 'Settling is decided inside each task’s own worktree, so it says nothing about the '
        + 'default branch. Orbit holds no receipt for these — a merge it never saw leaves none '
        + 'behind, so this is the absence of evidence, not a finding about where the work is.';
    case 'CRITERION_AUTHORED_BY_ITS_OWN_EVIDENCE':
      return 'Orbit cannot settle against a set shorter than the one you confirmed, so a criterion '
        + 'that does not count is withheld and named rather than dropped from the total.';
    case 'STANDARD_SET_UNCONFIRMED':
      return 'Orbit settles against the set you confirmed. Editing any criterion moves its digest, '
        + 'so a confirmation of the older wording stops counting — with no flag anybody has to '
        + 'clear. Nothing else on this card asks you for anything; this one does.';
  }
}

/** What would clear it. Null for the clause whose clearing IS the press, and for the one whose
 *  clearing is the server's own remedy text, printed per criterion instead. */
export function settlementClearsIt(clause: SettlementClause): string | null {
  switch (clause) {
    case 'NO_CRITERIA_STATED':
      return 'state what this project is for, as criteria the work can be measured against';
    case 'CRITERION_UNSATISFIED':
      return 'finish the work each criterion is measured by, and let it settle in its own session';
    case 'CRITERION_UNLANDED':
      return 'land the branch, or record the merge with merge_receipt where it happened outside '
        + 'Orbit';
    case 'CRITERION_AUTHORED_BY_ITS_OWN_EVIDENCE':
      // In the server's own words, printed per criterion: `criterionIndependenceRemedy`.
      return null;
    case 'STANDARD_SET_UNCONFIRMED':
      // The press below IS the way through.
      return null;
  }
}

/** The clauses that are about the criteria rather than about the project, and so carry rows. */
export function settlementClauseCriteria(
  projection: SettlementProjection,
  clause: SettlementClause,
): SettlementCriterionAnswer[] {
  return projection.criteria.filter((criterion) => criterion.withheld.includes(clause));
}

/** The reading toggle's label. It carries the count because the count is what the reader is
 *  deciding about: this many rows are folded behind it. */
export function settlementReadLabel(count: number): string {
  return `Show all ${count}`;
}

/**
 * What the next send carries ahead of the typed message: the card's own facts, as the reader is
 * looking at them.
 *
 * "Chat about this" starts an ordinary turn at an idle agent, which knows none of this — so the
 * blocked criteria, the fact beside each and what the server says would clear them ride with the
 * message. Nothing here is a door.
 */
export function projectSettlementContext(project: SettlementProjectDocument): string {
  const projection = project.derivedDone;
  const items = [...(project.acceptanceCriteriaItems ?? [])]
    .sort((a, b) => a.ordinal - b.ordinal)
    .map((item) => `${item.ordinal}. ${item.text}`);
  const blocked = (projection?.criteria ?? []).flatMap((criterion) => {
    if (criterion.withheld.length === 0) return [];
    const words = items.find((line) => line.startsWith(`${ordinalOf(project, criterion)}.`));
    return [
      `- ${words ?? criterion.definitionId} — ${settlementCriterionFacts(criterion)}`
      + ` (blocked by ${criterion.withheld.join(', ')})`,
    ];
  });
  const clears = (projection?.withheld ?? [])
    .map((clause) => settlementClearsIt(clause))
    .filter((line): line is string => line !== null);
  return (
    `About “${project.title}” — Orbit has not recorded it done. ${settlementExplains(
      projection?.withheld ?? [],
    )}\n\nBlocked:\n${blocked.join('\n') || '(no criterion is individually blocked)'}\n\nWhat Orbit says would clear it:\n`
    + (clears.map((line) => `- ${line}`).join('\n') || '(see the card)')
  );
}

/** The ordinal a criterion is stated at, for naming it in the reply. */
function ordinalOf(project: SettlementProjectDocument, criterion: SettlementCriterionAnswer): number {
  return project.acceptanceCriteriaItems?.find((item) => item.id === criterion.definitionId)?.ordinal
    ?? 0;
}

/**
 * The card. Presentational apart from which rows are folded: it issues no request, so a render can
 * assert what each state puts on screen.
 *
 * `Confirm the criteria` appears only when the clause it clears is the one withholding settlement: a
 * button that cannot change anything is worse than no button. `Ask the coordinator to handle it`
 * has no such condition — every withheld clause is work, and the conversation this card is drawn in
 * is where the work starts.
 */
export function ProjectSettlementCard({
  ref,
  project,
  standing,
  settled,
  busy = false,
  error = null,
  keys = false,
  onConfirm,
  onDelegate,
  doneRequest,
  requestId,
  onRecordDone,
  onNotYet,
}: {
  /** The card's own element, which is where its keyboard claim says it is drawn (`CardHotkey.ts`). */
  ref?: Ref<HTMLDivElement>;
  /** The project document, with the projection on it. */
  project: SettlementProjectDocument;
  /** The standard-set standing, read only when the confirmation clause is withholding. */
  standing?: StandardSetConfirmationStanding | null;
  /** Whether the derivation has stopped withholding — read back, not remembered. */
  settled?: boolean;
  busy?: boolean;
  error?: Error | null;
  /** Whether this card holds the keyboard — see `CardHotkey.ts`. A static render never does. */
  keys?: boolean;
  onConfirm?: () => void;
  /** The conversation's own way of handing the card's facts to the agent that owns this project. */
  onDelegate?: () => void;
  /** Current owner-facing card props.  Kept optional for the pre-DONE_REQUEST projection card. */
  doneRequest?: DoneRequest | null;
  requestId?: string | null;
  onRecordDone?: () => void;
  onNotYet?: (note: string) => void;
}): JSX.Element {
  settled = settled ?? project.derivedDone?.done === true;
  // Keep this hook before the modern/legacy branch.  A rolling deploy can briefly serve the old
  // projection shape and then the unified one; changing the number of hooks between those reads
  // would make React reject an otherwise harmless refresh.
  const [openClause, setOpenClause] = useState<SettlementClause | null>(null);
  if (project.derivedDone && 'counts' in project.derivedDone) {
    return (
      <ProjectDoneCard
        ref={ref}
        project={project as unknown as ProjectDoneDocument}
        doneRequest={doneRequest}
        requestId={requestId}
        standing={standing}
        busy={busy}
        error={error}
        keys={keys}
        onRecordDone={onRecordDone}
        onNotYet={onNotYet}
        openItemsCount={0}
        runningCount={0}
      />
    );
  }
  const projection = project.derivedDone;
  const withheld = projection?.withheld ?? [];
  const words = new Map((project.acceptanceCriteriaItems ?? []).map((item) => [item.id, item]));
  const offersConfirmation = withheld.includes('STANDARD_SET_UNCONFIRMED');
  const confirmable = standing != null && standing.state !== 'CONFIRMED';

  return (
    <div ref={ref} className="approval-card project-settlement">
      <div className="approval-head project-settlement-head">
        {/* The heading belongs to the STATE: a card whose projection stopped withholding says so
            in its heading instead of asking a question its own body has already answered. */}
        <span className="project-settlement-heading">
          {settled ? SETTLEMENT_SETTLED_TITLE : SETTLEMENT_HEADING}
        </span>
        <Tooltip content={PROVENANCE_TITLE} align="end" delay={TEXT_TOOLTIP_DELAY_MS}>
          <span className="criteria-provenance">
            {PROVENANCE_LABEL}
          </span>
        </Tooltip>
      </div>
      <div className="approval-body is-questions project-settlement-body">
        {settled ? (
          <>
            <div className="project-settlement-meta">
              {`${project.title} · every stated criterion is met by work that has landed, under the `
                + 'set you confirmed'}
            </div>
            <p className="project-settlement-settled">{SETTLEMENT_SETTLED_BODY}</p>
            <p className="project-settlement-settled-provenance">{SETTLEMENT_SETTLED_PROVENANCE}</p>
          </>
        ) : (
          <>
            <div className="project-settlement-meta">{settlementMeta(project)}</div>
            <p className="project-settlement-rule">{settlementExplains(withheld)}</p>
            {withheld.map((clause) => {
              const rows = settlementClauseCriteria(project.derivedDone!, clause);
              const folded = rows.length > SETTLEMENT_PREVIEW && openClause !== clause;
              const shown = folded ? rows.slice(0, SETTLEMENT_PREVIEW) : rows;
              const clears = settlementClearsIt(clause);
              return (
                <div className="project-settlement-block" key={clause}>
                  <div className="project-settlement-block-title">
                    <span className="project-settlement-block-count">
                      {clause === 'NO_CRITERIA_STATED' || clause === 'STANDARD_SET_UNCONFIRMED'
                        ? '!'
                        : rows.length}
                    </span>
                    <span>{settlementBlockTitle(clause, rows.length)}</span>
                  </div>
                  {shown.length > 0 ? (
                    <ul className="project-settlement-rows">
                      {shown.map((criterion) => {
                        const item = words.get(criterion.definitionId);
                        return (
                          <li key={criterion.definitionId}>
                            <span className="project-settlement-no">{item?.ordinal ?? 0}</span>
                            <span className="project-settlement-text">
                              {item?.text ?? criterion.definitionId}
                            </span>
                            <span className="project-settlement-facts">
                              {settlementCriterionFacts(criterion)}
                            </span>
                          </li>
                        );
                      })}
                    </ul>
                  ) : null}
                  {folded ? (
                    <button
                      type="button"
                      className="project-settlement-read"
                      onClick={() => setOpenClause(clause)}
                    >
                      {settlementReadLabel(rows.length)}
                    </button>
                  ) : null}
                  {rows.some((criterion) => criterion.conflicts.length > 0) ? (
                    <ul className="project-settlement-conflicts">
                      {rows.flatMap((criterion) => criterion.conflicts.map((conflict) => (
                        <li key={`${criterion.definitionId}:${conflict.sessionId}`}>
                          {`written by a session that also ran “${conflict.taskTitle}”`}
                        </li>
                      )))}
                    </ul>
                  ) : null}
                  <p className="project-settlement-why">{settlementBlockExplanation(clause)}</p>
                  {rows.some((criterion) => criterion.remedy !== null) ? (
                    <p className="project-settlement-clears">
                      <b>What clears it: </b>
                      {rows.find((criterion) => criterion.remedy !== null)?.remedy?.instruction}
                    </p>
                  ) : clears !== null ? (
                    <p className="project-settlement-clears">
                      <b>What clears it: </b>
                      {clears}
                    </p>
                  ) : null}
                </div>
              );
            })}
            <p className="project-settlement-tally">{settlementTally(project)}</p>
          </>
        )}
        {error ? (
          <Alert
            className="project-settlement-error"
            type="error"
            title={SETTLEMENT_NOT_RECORDED}
            description={error.message}
          />
        ) : null}
      </div>
      {settled ? null : (
        <div className="approval-actions project-settlement-actions">
          {offersConfirmation ? (
            <button
              type="button"
              className="card-action card-action--primary"
              disabled={busy || !confirmable}
              onClick={onConfirm}
            >
              {SETTLEMENT_CONFIRM_ACTION}
              {/* Each key follows the button it presses rather than the card: this press may be
                  dark — one in flight, or a set nobody has stood behind — while the other answer is
                  still the way out. */}
              {keys && !busy && confirmable && <span className="approval-kbd">{ENTER_HINT}</span>}
            </button>
          ) : null}
          {/* Wears the slot `Chat about this` wore — the same delivery, one step shorter — so the
              chord it carried comes with it. */}
          <button type="button" className="card-action card-action--secondary" onClick={onDelegate}>
            {SETTLEMENT_DELEGATE_ACTION}
            {keys && <span className="approval-kbd">{SHORTCUT_HINT}</span>}
          </button>
          <span className="project-settlement-hint">{SETTLEMENT_DELEGATE_HINT}</span>
        </div>
      )}
    </div>
  );
}

/**
 * The wired card for one conversation: drawn from the project document, which carries the
 * projection, and re-derived on every render.
 *
 * ONE QUESTION OUT OF TWO, AND NOT THE ONE IT USED TO ASK
 * ------------------------------------------------------
 * Until 2026-10-07 this drew "Why is this project not done?" — the grouped projection card while
 * the project looked finished, and the rule-sentence card before it on the older read. The owner's
 * ruling of 2026-10-07 04:20Z took that question out of the conversation altogether: closing a
 * project is request-driven, and a project nobody has asked about and that nobody has recorded
 * draws NOTHING here — no card, no press, no fallback. What is left of the two questions on this
 * file is the ONE that belongs to the owner: "Is this project done?", drawn where the coordinator
 * asked (a DONE_REQUEST), where the row says Record as done…, or where this conversation's own
 * press has just recorded it — and the receipt that press leaves, or the one the document itself
 * carries. Orbit's own DONE draws nothing here either (the owner's ruling of 2026-10-25): the
 * project's ending is drawn once, on its sessions page where the progress card was.
 *
 * The gaps that used to be listed here are not lost: they are the project page's Open items row
 * and the Needs you hint, which is where the ruling puts them and where an owner goes to act.
 *
 * WHERE THE WRITES STILL GO
 * -------------------------
 * Unchanged, and none of them is the conversation's own: `POST /projects/:id/done` for the press
 * (with the seal the request was made about), the request's own decline door for "Not yet…", and
 * the status door for Reopen project. The reads are the project document and its open items, both
 * polled, and the acceptance-confirmation standing, which is read only while a card that needs a
 * seal is up.
 */
export function SessionProjectSettlementCard({
  projectId,
  coordinator = true,
  waitingKind = null,
  placement = 'tail',
  bare = false,
}: {
  /** Which of the card's two places this one is: `'tail'`, under the conversation, draws the
   *  question while it is asking (and this press's receipt until the document reads it back, or
   *  for good when the record carries no readable `doneAt`); `'record'`, drawn into the transcript
   *  at the project's `doneAt`, draws the owner's recorded DONE. Held at the tail, the receipt sat under every later message for as long as the project
   *  stayed done (owner, 2026-12-14) — the native clients already place it at `doneAt`. */
  placement?: 'tail' | 'record';
  /** The project this session coordinates. Ordinary sessions have none and get no card. */
  projectId: string | null | undefined;
  /** WorkspaceView supplies the membership role; omitted keeps the legacy standalone behavior. */
  coordinator?: boolean;
  /** The server's owner-decision signal, used to distinguish a requested card from D5's reminder. */
  waitingKind?: SessionWaitingKind | null;
  /** Render the card inline without the compact preview + dialog wrapper (for standalone tests). */
  bare?: boolean;
}): JSX.Element | null {
  const qc = useQueryClient();
  const project = projectId ?? '';
  const documentRead = useQuery({
    queryKey: ['project', project],
    meta: { entities: ['project', 'task'] },
    queryFn: () => api<SettlementProjectDocument>(`/projects/${encodeURIComponent(project)}`),
    enabled: Boolean(projectId) && coordinator,
    refetchInterval: streamPoll(20_000),
  });
  const openItemsRead = useQuery({
    queryKey: ['project', project, 'open-items'],
    meta: { entities: ['project', 'task', 'session'] },
    queryFn: () => api<{ doneRequest?: ProjectOpenItemRow | null; recordAsDone?: { escalatedAt: string } | null; startRequest?: ProjectOpenItemRow | null; needsYou?: ProjectOpenItemRow[]; withCoordinator?: ProjectOpenItemRow[] }>(`/projects/${encodeURIComponent(project)}/open-items`),
    enabled: Boolean(projectId) && coordinator,
    refetchInterval: streamPoll(20_000),
  });
  // A read that has not answered yet is not an answer: there is nothing to draw the card from, and
  // nothing is drawn.
  const document = documentRead.data ?? null;
  const doneRequestRow = openItemsRead.data?.doneRequest ?? null;
  const doneRequest = doneRequestRow?.doneRequest ?? null;
  const recordAsDoneEscalated = !doneRequest && (Boolean(openItemsRead.data?.recordAsDone) || waitingKind === 'RECORD_AS_DONE');
  const [doneDelivered, setDoneDelivered] = useState(false);
  const [doneReceipt, setDoneReceipt] = useState<ProjectDoneRecord | null>(null);
  const [reviewOpen, setReviewOpen] = useState(false);
  const previewTrigger = useRef<HTMLButtonElement>(null);
  const hasDoneSignal = waitingKind === 'RECORD_AS_DONE'
    || Boolean(openItemsRead.data?.recordAsDone)
    || (waitingKind === 'DONE_REQUEST' && Boolean(doneRequestRow?.itemId));
  useEffect(() => {
    if (!coordinator) {
      setDoneDelivered(false);
      return;
    }
    if (doneRequestRow?.itemId || hasDoneSignal) {
      setDoneDelivered(true);
    } else if (!doneReceipt) {
      // A request that was answered or superseded must not leave a stale card behind.  Keep the
      // local receipt visible after Record as done, though: it is the acknowledgement the turn
      // promised to leave in place.
      setDoneDelivered(false);
    }
  }, [coordinator, doneRequestRow?.itemId, doneReceipt, hasDoneSignal]);

  // The confirmation standing, read only while a card that needs a seal is up — the same key and
  // door the start card uses.
  const needsStanding = doneDelivered || doneRequest !== null || hasDoneSignal;
  const standingRead = useQuery({
    queryKey: acceptanceConfirmationKey(project),
    meta: { entities: ['project', 'task'] },
    queryFn: () => readAcceptanceConfirmation(project),
    enabled: Boolean(projectId) && needsStanding,
    refetchInterval: needsStanding ? streamPoll(20_000) : false,
  });
  const doneCheckRead = useQuery({
    queryKey: ['project', project, 'done-check'],
    meta: { entities: ['project', 'task', 'session'] },
    queryFn: () => api<ProjectDoneCheck>(`/projects/${encodeURIComponent(project)}/done-check`),
    enabled: Boolean(projectId) && needsStanding && !doneRequest,
    refetchInterval: needsStanding ? streamPoll(20_000) : false,
  });
  const done = useMutation({
    mutationFn: async () => {
      // A request carries the exact criteria seal it was made about.  Answering with that seal
      // lets the owner door reject a stale request atomically; only an unasked owner action uses
      // the current confirmation read.
      const criteriaDigest = doneRequest?.criteriaDigest ?? standingRead.data?.currentVersion.digest;
      if (!criteriaDigest || !document) throw new Error('The criteria version is still loading');
      return api<ProjectDoneRecord>(`/projects/${encodeURIComponent(project)}/done`, {
        method: 'POST',
        body: {
          requestId: doneRequestRow?.itemId ?? null,
          criteriaDigest,
          acceptedGaps: doneRequest?.gaps ?? [],
        },
      });
    },
    onSuccess: async (next) => {
      setDoneReceipt(next);
      setReviewOpen(false);
      await qc.invalidateQueries({ queryKey: ['project', project] });
      await qc.invalidateQueries({ queryKey: ['projects'] });
      await qc.invalidateQueries({ queryKey: ['project', project, 'open-items'] });
      await qc.invalidateQueries({ queryKey: ['sessions'] });
    },
  });
  const decline = useMutation({
    mutationFn: ({ note, sendAsWritten }: { note: string; sendAsWritten?: boolean }) =>
      declineProjectDone(project, {
        requestId: doneRequestRow?.itemId ?? null,
        note,
        ...(sendAsWritten ? { sendAsWritten: true } : {}),
      }),
    onSuccess: async () => {
      setDoneDelivered(false);
      setReviewOpen(false);
      await qc.invalidateQueries({ queryKey: ['project', project, 'open-items'] });
      await qc.invalidateQueries({ queryKey: ['projects'] });
      await qc.invalidateQueries({ queryKey: ['sessions'] });
    },
  });
  const reopen = useMutation({
    mutationFn: () => api<{ id: string }>(`/projects/${encodeURIComponent(project)}`, { method: 'PATCH', body: { status: 'OPEN' } }),
    onSuccess: async () => {
      setDoneReceipt(null);
      await qc.invalidateQueries({ queryKey: ['project', project] });
      await qc.invalidateQueries({ queryKey: ['projects'] });
      await qc.invalidateQueries({ queryKey: ['project', project, 'open-items'] });
    },
  });

  const standing = standingRead.data ?? null;
  const anchor = useRef<HTMLDivElement>(null);

  // The owner's DONE is a durable record on the project document, so its receipt is drawn from
  // that read too — a refresh loses the local receipt and the answered request, not the record.
  const ownerRecordedDone = document?.status === 'DONE' && document.doneBy === 'OWNER';
  // The transcript can place the record only at a `doneAt` it can read. A record without one stays
  // here at the tail, where the native clients put a receipt with no moment of its own (on arrival).
  const recordPlaced = ownerRecordedDone && !Number.isNaN(Date.parse(document?.doneAt ?? ''));
  // Once the document carries a placeable record, the record in the transcript is the receipt: the
  // tail lets go of this press's own, so a Reopen pressed there does not bring it back down here.
  useEffect(() => {
    if (placement === 'tail' && recordPlaced && doneReceipt) setDoneReceipt(null);
  }, [placement, recordPlaced, doneReceipt]);
  const drawn = placement === 'record'
    ? recordPlaced
    : (doneDelivered && !ownerRecordedDone) || (ownerRecordedDone && !recordPlaced);
  if (drawn && document !== null) {
    const doneProject = document as unknown as ProjectDoneDocument;
    const isReceipt = doneReceipt != null || doneProject.status === 'DONE';
    const card = (
      <ProjectDoneCard
        ref={anchor}
        project={doneProject}
        doneRequest={doneRequest}
        escalated={recordAsDoneEscalated}
        translation={doneRequestRow?.translation ?? null}
        requestId={doneRequestRow?.itemId ?? null}
        requestWaitingSince={doneRequestRow?.waitingSince ?? null}
        standing={standing}
        receipt={doneReceipt}
        doneCheck={doneCheckRead.data}
        busy={done.isPending || !(doneRequest?.criteriaDigest ?? standing?.currentVersion.digest) || (!doneRequest && !doneCheckRead.data)}
        error={done.error ?? (answerRefusedUntranslated(decline.error) ? null : decline.error) ?? doneCheckRead.error}
        notYetRefused={answerRefusedUntranslated(decline.error) && decline.variables
          ? (sendAsWritten) => decline.mutateAsync({ note: decline.variables!.note, sendAsWritten })
          : null}
        notYetRefusal={decline.error}
        notYetBusy={decline.isPending}
        openItemsCount={orbitCheckedOpenItemCount(openItemsRead.data)}
        runningCount={criteriaInFlightCount(doneProject.derivedDone)}
        onRecordDone={() => done.mutate()}
        onNotYet={(note) => decline.mutate({ note })}
        onAskCoordinatorToLand={() => decline.mutate({ note: '' })}
        onReopen={() => reopen.mutate()}
      />
    );
    if (bare || isReceipt || placement === 'record') return card;
    const main = mainBranchName(doneProject.integration?.upstreamRef);
    const tally = projectDoneCardTally(doneProject.derivedDone?.counts, main);
    const previewMeta = doneRequest
      ? [PROJECT_DONE_COPY.askedByCoordinator, doneRequestWaiting(doneRequestRow?.waitingSince, Date.now())].filter(Boolean).join(' · ')
      : PROJECT_DONE_COPY.escalatedMeta;
    return (
      <div className="review-card" id="done-settlement-preview">
        <button
          ref={previewTrigger}
          type="button"
          className="review-card-preview approval-card start-card-preview"
          aria-haspopup="dialog"
          aria-expanded={reviewOpen}
          onClick={() => setReviewOpen(true)}
        >
          <span className="review-card-title">{DONE_CARD_HEADING}</span>
          <span className="review-card-summary">{[doneProject.title, tally].filter(Boolean).join(' · ')}</span>
          <span className="review-card-meta">{previewMeta}</span>
          <span className="start-card-preview-open">
            {DONE_CARD_REVIEW_AND_ACT}
            <span aria-hidden="true">›</span>
          </span>
        </button>
        <Dialog open={reviewOpen} title={null} onClose={() => setReviewOpen(false)} width={680} keepMounted returnFocus={previewTrigger} className="project-done-dialog">
          {card}
        </Dialog>
      </div>
    );
  }
  return null;
}

/* -------------------------------------------------------------------------------------------------
 * Owner-facing DONE_REQUEST card
 * -------------------------------------------------------------------------------------------------
 *
 * This is intentionally kept beside the older projection card above.  A few long-lived clients
 * still receive the pre-DONE_REQUEST projection and the old card remains their safe fallback; a
 * current server sends `open-items.doneRequest` and takes this path.  The new path never computes
 * a count from tasks or rows: every number is read from `project.derivedDone.counts`.
 */

export interface ProjectDoneCardProps {
  ref?: Ref<HTMLDivElement>;
  project: ProjectDoneDocument;
  doneRequest?: DoneRequest | null;
  requestId?: string | null;
  /** The DONE_REQUEST row's `waitingSince`: since when the coordinator has been asking. */
  requestWaitingSince?: string | null;
  /** The clock the request's wait is read against. */
  now?: number;
  /** The server's acceptance read, used for the criteria digest and confirmation date. */
  standing?: StandardSetConfirmationStanding | null;
  receipt?: ProjectDoneRecord | null;
  busy?: boolean;
  error?: Error | null;
  keys?: boolean;
  notYetBusy?: boolean;
  /** The DONE_REQUEST row's `translation` (Settings › Translation): `judgment` and `gaps` in the owner's language. */
  translation?: OwnerCardTranslation | null;
  /** The Not yet note the server refused 422 TRANSLATION_FAILED, so nothing was sent: posts it again,
   *  with `sendAsWritten: true` for Send as written. Null when nothing was refused. */
  notYetRefused?: ((sendAsWritten: boolean) => Promise<unknown>) | null;
  /** That refusal itself, whose failureReason/httpStatus the line says why with (policy board frame 5). */
  notYetRefusal?: unknown;
  onRecordDone?: () => void;
  onNotYet?: (note: string) => void;
  onAskCoordinatorToLand?: () => void;
  onCancel?: () => void;
  onReopen?: () => void;
  /** Orbit escalated this project (`RECORD_AS_DONE`), with no open coordinator `DONE_REQUEST`. */
  escalated?: boolean;
  /** True when the project's coordinator conversation has ended or none is bound. */
  coordinatorEnded?: boolean;
  /** A page opened without a coordinator request. */
  ownerInitiated?: boolean;
  doneCheck?: ProjectDoneCheck | null;
  /** The open-item read is used only for the sentence in the Orbit checked row. */
  openItemsCount?: number;
  runningCount?: number;
}

function doneCriterionText(project: ProjectDoneDocument, key: string, words?: ProjectTextTranslation): string {
  const item = criterionForGap(project, key);
  return item ? criterionTextIn(words, item.id, item.text) : key;
}

function doneCriterionOrdinal(project: ProjectDoneDocument, key: string): number | null {
  return criterionForGap(project, key)?.ordinal ?? null;
}

function orbitCheckedText(
  project: ProjectDoneDocument,
  standing: StandardSetConfirmationStanding | null | undefined,
  openItemsCount: number,
  runningCount: number,
): string {
  const counts = project.derivedDone?.counts;
  const allMet = counts != null && counts.met === counts.criteria;
  const lead = allMet
    ? 'every criterion is met by its work'
    : `${counts?.met ?? 0} of ${counts?.criteria ?? 0} criteria are met by their work`;
  const running = runningCount === 0 ? 'nothing running' : `${runningCount} item${runningCount === 1 ? '' : 's'} running`;
  const open = openItemsCount === 0 ? 'no open items' : `${openItemsCount} open item${openItemsCount === 1 ? '' : 's'}`;
  const confirmedAt = formatDoneDate(standing?.confirmation?.confirmedAt);
  return `${DONE_CARD_ORBIT_CHECKED}: ${lead} · ${running} · ${open}`
    + (confirmedAt ? ` · criteria confirmed by you on ${confirmedAt}` : '');
}

function DoneGaps({
  project,
  gaps,
  words,
  showNoMergeNotice = false,
}: {
  project: ProjectDoneDocument;
  /** The project's translation while the card is drawn translated. */
  words?: ProjectTextTranslation;
  showNoMergeNotice?: boolean;
  gaps: readonly {
    criterionKey: string;
    title?: string;
    whyNotProven?: string;
    coordinatorChecked?: string;
    evidenceRefs?: string[];
    finding?: { reason?: string | null };
    reason?: string | null;
  }[];
}) {
  const [expanded, setExpanded] = useState(false);
  const shown = expanded ? gaps : gaps.slice(0, 3);
  const hasOnProjectBranch = showNoMergeNotice && gaps.some(
    (gap) => gap.finding?.reason === 'ON_PROJECT_BRANCH' || gap.reason === 'ON_PROJECT_BRANCH',
  );
  return (
    <div className="project-done-gaps">
      <div className="project-done-section-title">
        {PROJECT_DONE_COPY.whatOrbitCantProve} · {gaps.length}
      </div>
      {gaps.length === 0 ? (
        <p className="project-done-empty">Orbit has no gaps to report.</p>
      ) : (
        <ul className="project-done-gap-list">
          {shown.map((gap, index) => {
            const ordinal = doneCriterionOrdinal(project, gap.criterionKey);
            return (
              <li className="project-done-gap" key={`${gap.criterionKey}:${index}`}>
                <span className="project-done-gap-number">{ordinal ?? index + 1}</span>
                <div className="project-done-gap-body">
                  <div className="project-done-gap-title">{gap.title ?? doneCriterionText(project, gap.criterionKey, words)}</div>
                  {gap.whyNotProven ? <div className="project-done-gap-why">{gap.whyNotProven}</div> : null}
                  {gap.coordinatorChecked ? (
                    <div className="project-done-gap-checked">
                      <b>✓ {PROJECT_DONE_COPY.coordinatorChecked}:</b>{' '}
                      {gap.coordinatorChecked}
                      {gap.evidenceRefs?.length ? ` · evidence ${gap.evidenceRefs.join(', ')}` : ''}
                    </div>
                  ) : null}
                </div>
              </li>
            );
          })}
        </ul>
      )}
      {!expanded && gaps.length > shown.length ? (
        <button type="button" className="project-done-show-all" onClick={() => setExpanded(true)}>
          {DONE_CARD_SHOW_ALL} {gaps.length}
        </button>
      ) : null}
      {hasOnProjectBranch ? <p className="project-done-no-merge">{DONE_CHECK_ON_PROJECT_BRANCH_NO_MERGE}</p> : null}
    </div>
  );
}

/** How many criteria the Done when list shows open before it folds behind Show all. */
const DONE_WHEN_OPEN_UP_TO = 12;

function DoneWhenSummary({
  project,
  counts,
  words,
  onConfirm,
}: {
  project: ProjectDoneDocument;
  counts: ProjectDoneCounts | undefined;
  /** The project's translation while the card is drawn translated. */
  words?: ProjectTextTranslation;
  /** Opens the Confirm sheet for an unmet criterion met by confirmation. */
  onConfirm?: (definitionId: string) => void;
}): JSX.Element {
  const criteria = project.derivedDone?.criteria ?? [];
  const criteriaCount = counts?.criteria ?? criteria.length;
  const [expanded, setExpanded] = useState(criteriaCount <= DONE_WHEN_OPEN_UP_TO);
  const labels = new Map((project.acceptanceCriteriaItems ?? []).map((item) => [item.id, item]));
  const main = mainBranchName(project.integration?.upstreamRef);
  const waitingConfirmation = criteria.filter((criterion) => criterion.satisfiedBy === 'CONFIRMATION' && !criterion.satisfied).length;
  return (
    <div className="project-done-when">
      <div className="project-done-section-title">
        {PROJECT_DONE_COPY.doneWhen} · {criteriaCount} criteria
      </div>
      <div className="project-done-tally">{projectDoneCardTally(counts, main, { waitingConfirmation })}</div>
      {criteriaCount > DONE_WHEN_OPEN_UP_TO ? (
        <button
          type="button"
          className="project-done-show-all"
          aria-expanded={expanded}
          onClick={() => setExpanded((value) => !value)}
        >
          {expanded ? DONE_CARD_SHOW_LESS : `${DONE_CARD_SHOW_ALL} ${criteriaCount}`}
        </button>
      ) : null}
      {expanded ? (
        <ul className="project-done-criteria-list">
          {criteria.map((criterion, index) => {
            const item = labels.get(criterion.definitionId);
            const state = doneCriterionRowState(criterion, { main });
            const confirmed = criterion.satisfiedBy === 'CONFIRMATION' && criterion.satisfied
              ? confirmationLine(criterion.confirmation?.current)
              : null;
            const canConfirm = criterion.satisfiedBy === 'CONFIRMATION' && !criterion.satisfied && onConfirm;
            return (
              <li key={criterion.definitionId}>
                <span className="project-done-gap-number">{item?.ordinal ?? index + 1}</span>
                <span className="project-done-criterion-text">
                  {item ? criterionTextIn(words, item.id, item.text) : criterion.definitionId}
                  {confirmed ? <span className="project-done-criterion-confirmed">{confirmed}</span> : null}
                </span>
                <span className={`project-done-criterion-state${criterion.satisfied ? ' is-met' : ' is-unmet'}${state.warn ? ' is-warn' : ''}`}>
                  {state.text}
                  {canConfirm ? (
                    <button type="button" className="card-action card-action--secondary project-done-confirm" onClick={() => onConfirm(criterion.definitionId)}>
                      {criterion.confirmation?.state === 'STALE' ? CRITERION_CONFIRM_AGAIN : CRITERION_CONFIRM}
                    </button>
                  ) : null}
                </span>
              </li>
            );
          })}
        </ul>
      ) : null}
      {project.criteriaMovedOut?.length ? (
        <MovedOutLines movedOut={project.criteriaMovedOut} className="project-done-moved-out" />
      ) : null}
    </div>
  );
}

/**
 * What the done check found, grouped the way the decided board ③ draws it: everything that stands
 * in the way (the unmet criteria by ordinal, each naming its open tasks with Open, and Move to a
 * follow-up…; then the other refusals), and apart from it what Orbit cannot prove about where work
 * landed. An unmet criterion is never also reported unlanded (the server's rule).
 */
function DoneFindings({
  project,
  findings,
  onMove,
  onAskCoordinatorToLand,
  busy = false,
}: {
  project: ProjectDoneDocument;
  findings: readonly ProjectDoneFinding[];
  onMove?: (finding: ProjectDoneFinding) => void;
  onAskCoordinatorToLand?: () => void;
  busy?: boolean;
}): JSX.Element {
  const main = mainBranchName(project.integration?.upstreamRef);
  const byKey = new Map((project.acceptanceCriteriaItems ?? []).map((item) => [item.key ?? item.id, item]));
  const modeOf = new Map((project.derivedDone?.criteria ?? []).map((criterion) => [criterion.definitionId, criterion.satisfiedBy]));
  const confirmationMode = (finding: ProjectDoneFinding) => {
    const item = finding.criterion ? byKey.get(finding.criterion.key) ?? criterionForGap(project, finding.criterion.key) : undefined;
    return item ? modeOf.get(item.id) === 'CONFIRMATION' : false;
  };
  const unmet = findings
    .filter((finding) => finding.code === 'DONE_CRITERION_UNSATISFIED')
    .slice()
    .sort((a, b) => (a.criterion?.ordinal ?? 0) - (b.criterion?.ordinal ?? 0));
  const otherRefusals = findings.filter((finding) => finding.severity === 'REFUSE' && finding.code !== 'DONE_CRITERION_UNSATISFIED');
  const warnings = findings.filter((finding) => finding.severity === 'WARN');
  const summarizedWarnings = summarizedWarningLines(warnings, main);
  const blocking = [...unmet, ...otherRefusals];
  const projectId = project.id ?? '';
  return (
    <>
      {blocking.length > 0 ? (
        <div className="project-done-blockers" role="note">
          <b>{blocking.length === 1 ? DONE_CARD_STANDS_IN_WAY_ONE : DONE_CARD_STANDS_IN_WAY.replace('{n}', String(blocking.length))}</b>
          <ul>
            {unmet.map((finding) => (
              <li key={`unmet:${finding.criterion?.key}`} className="project-done-blocker">
                <div className="project-done-blocker-line">
                  <span className="project-done-gap-number">{finding.criterion?.ordinal}</span>
                  {doneFindingLine(finding, main, { confirmation: confirmationMode(finding) })}
                </div>
                {finding.tasks.map((task) => (
                  <div key={task.taskId} className="project-done-blocker-task">
                    <span className="project-done-blocker-dot" aria-hidden="true">●</span>
                    <span className="project-done-blocker-task-title">{task.title}</span>
                    {projectId ? (
                      <AppLink className="card-action card-action--secondary project-done-open" to={projectTaskPath(projectId, task.taskId)}>
                        {DONE_CARD_OPEN}
                      </AppLink>
                    ) : null}
                  </div>
                ))}
                {onMove && finding.criterion ? (
                  <div className="project-done-blocker-move">
                    <button type="button" className="card-action card-action--secondary" onClick={() => onMove(finding)}>
                      {DONE_CARD_MOVE_TO_FOLLOW_UP}
                    </button>
                    <span className="project-done-blocker-hint">{DONE_CARD_MOVE_HINT.replace('{n}', String(finding.criterion.ordinal))}</span>
                  </div>
                ) : null}
              </li>
            ))}
            {otherRefusals.map((finding, index) => (
              <li key={`refuse:${index}`} className="project-done-blocker">
                <div className="project-done-blocker-line">{doneFindingLine(finding, main)}</div>
              </li>
            ))}
          </ul>
        </div>
      ) : null}
      {warnings.length > 0 ? (
        <div className="project-done-findings" role="note">
          <b>{warnings.length === 1 ? DONE_CARD_FINDINGS_HEADING_ONE : PROJECT_DONE_COPY.findingsHeading.replace('{n}', String(warnings.length))}</b>
          <ul>{summarizedWarnings.lines.map((line, index) => <li key={index}>{line}</li>)}</ul>
          {summarizedWarnings.hasOnProjectBranch ? (
            <p className="project-done-no-merge">{DONE_CHECK_ON_PROJECT_BRANCH_NO_MERGE}</p>
          ) : null}
          {summarizedWarnings.hasOnProjectBranch && onAskCoordinatorToLand ? (
            <button
              type="button"
              className="project-done-land-action"
              disabled={busy}
              onClick={onAskCoordinatorToLand}
            >
              <span>{DONE_CARD_LAND_ON_MAIN.replace('{main}', main)}</span>
              <span className="project-done-land-go">{DONE_CARD_ASK_COORDINATOR_LAND} ›</span>
            </button>
          ) : null}
        </div>
      ) : null}
      <p className="project-done-explanation">
        {unmet.length > 0
          ? DONE_CARD_ANYWAY_KEEPS.replace('{criteria}', criteriaPhrase(unmet.map((finding) => finding.criterion?.ordinal ?? 0)))
          : PROJECT_DONE_COPY.findingsAccepted}
      </p>
    </>
  );
}

/** The shared visual used in the coordinator transcript and in the project-page review modal. */
export function ProjectDoneCard({
  ref,
  project,
  doneRequest = null,
  requestId = null,
  requestWaitingSince = null,
  now = Date.now(),
  standing = null,
  receipt = null,
  busy = false,
  error = null,
  keys = false,
  notYetBusy = false,
  translation = null,
  notYetRefused = null,
  notYetRefusal,
  onRecordDone,
  onNotYet,
  onAskCoordinatorToLand,
  onCancel,
  onReopen,
  escalated = false,
  coordinatorEnded = false,
  ownerInitiated = false,
  doneCheck = null,
  openItemsCount = 0,
  runningCount = 0,
}: ProjectDoneCardProps): JSX.Element {
  const [notYetOpen, setNotYetOpen] = useState(false);
  const [note, setNote] = useState('');
  const [moving, setMoving] = useState<MoveCriterionSubject | null>(null);
  const [confirming, setConfirming] = useState<ConfirmCriterionSubject | null>(null);
  // The card's agent-written words (board 04-owner-cards.html): the coordinator's judgment and gaps, and the
  // project's title and criteria, flipped together by one toggle. The receipt draws no judgment.
  const recorded = receipt != null || project.status === 'DONE';
  const requestTranslation = doneRequest && !recorded ? translation : null;
  const flip = useOwnerCardFlip(requestTranslation, project.translation);
  const t = flip.pick(requestTranslation);
  const words = flip.pick(project.translation);
  const title = words?.title || project.title;
  const gaps = (doneRequest?.gaps ?? []).map((gap, i) => {
    const tg = t?.gaps?.[i];
    if (!tg) return gap;
    return {
      ...gap,
      ...(gap.title ? { title: tg.title || gap.title } : {}),
      ...(gap.whyNotProven ? { whyNotProven: tg.whyNotProven || gap.whyNotProven } : {}),
      ...(gap.coordinatorChecked ? { coordinatorChecked: tg.coordinatorChecked || gap.coordinatorChecked } : {}),
    };
  });
  const items = project.acceptanceCriteriaItems ?? [];
  const startMove = (finding: ProjectDoneFinding) => {
    const key = finding.criterion!.key;
    const item = items.find((candidate) => candidate.key === key || candidate.id === key);
    const others = (project.derivedDone?.criteria ?? []).filter((criterion) => criterion.definitionId !== item?.id);
    setMoving({
      projectId: project.id ?? '',
      projectTitle: project.title,
      criterionKey: key,
      ordinal: finding.criterion!.ordinal,
      text: finding.criterion!.text,
      openTasks: finding.tasks,
      keeps: others.length,
      keepsAllMet: others.every((criterion) => criterion.satisfied),
    });
  };
  const startConfirm = (definitionId: string) => {
    const item = items.find((candidate) => candidate.id === definitionId);
    if (!item || !project.id) return;
    setConfirming({
      projectId: project.id,
      criterionId: item.id,
      ordinal: item.ordinal,
      text: item.text,
      verificationMethod: item.verificationMethod ?? null,
      revision: item.revision,
    });
  };
  const counts = project.derivedDone?.counts;
  const receiptDate = formatDoneDate(receipt?.doneAt ?? project.doneAt);
  const accepted = receipt?.acceptedGaps ?? project.acceptedGaps ?? [];
  const receiptDateTime = formatDoneDateTime(receipt?.doneAt ?? project.doneAt);
  // `doneBy` outlives a reopen on the document, so it is the owner's record only while the
  // project is DONE; the receipt is the answer this card's own press just got.
  const ownerRecorded = receipt != null || (project.status === 'DONE' && project.doneBy === 'OWNER');
  const canRecord = Boolean(onRecordDone) && !busy;

  // The receipt is the project's status, not its derived read: an OPEN project is asked the
  // question even while `derivedDone` says done or a leftover `doneBy` lingers.
  if (recorded) {
    return (
      <div ref={ref} className="approval-card project-settlement project-done-card is-receipt">
        <div className="approval-head project-settlement-head">
          <span className="project-settlement-heading">{PROJECT_DONE_COPY.thisProjectIsDone}</span>
          <span className="criteria-provenance">FROM ORBIT</span>
        </div>
        <div className="approval-body is-questions project-settlement-body">
          <div className="project-settlement-meta">
            {title} · {doneProvenance({ doneBy: receipt?.doneBy ?? project.doneBy, acceptedGaps: accepted })}
            {receiptDate ? ` · ${receiptDate}` : ''}
          </div>
          <p className="project-done-receipt-line">
            {ownerRecorded
              ? `${DONE_CARD_RECEIPT}${receiptDateTime ? ` · ${receiptDateTime}` : ''}`
              : `${PROJECT_DONE_COPY.thisProjectIsDone} · ${PROJECT_DONE_COPY.recordedByOrbit}`}
          </p>
          <p className="project-done-tally">
            {projectDoneReceiptTally(counts, accepted.length, mainBranchName(project.integration?.upstreamRef))}
          </p>
          {accepted.length > 0 ? (
            <details className="project-done-accepted">
              <summary>{DONE_CARD_SEE_ACCEPTED}</summary>
              <DoneGaps project={project} gaps={accepted as typeof gaps} words={words} />
            </details>
          ) : null}
          {flip.foot}
        </div>
        <div className="approval-actions project-settlement-actions">
          <button type="button" className="card-action card-action--secondary" onClick={onReopen} disabled={!onReopen}>
            {DONE_CARD_REOPEN}
          </button>
        </div>
      </div>
    );
  }

  const isOverride = Boolean(
    (counts && counts.met < counts.criteria)
    // Owner-initiated / escalated, the press is "anyway" only while the check found something: with
    // every criterion met and nothing found, it is plainly Record as done (board 02 ⑤ H).
    || (!doneRequest && (!counts || !doneCheck || doneCheck.findings.length > 0)),
  );
  const recordLabel = isOverride ? PROJECT_DONE_COPY.recordAsDoneAnyway : DONE_CARD_RECORD;
  const canNotYet = Boolean(doneRequest) || (escalated && Boolean(onNotYet));
  const noteRequired = Boolean(doneRequest);
  const notYetSubmitLabel = !doneRequest && coordinatorEnded
    ? DONE_CARD_KEEP_OPEN
    : PROJECT_DONE_COPY.sendToCoordinator;
  const manualMode = !doneRequest && !escalated && ownerInitiated;
  const cardHeading = manualMode ? DONE_CARD_RECORD_HEADING : DONE_CARD_HEADING;
  const metaTail = doneRequest
    ? [PROJECT_DONE_COPY.askedByCoordinator, doneRequestWaiting(requestWaitingSince, now)].filter(Boolean).join(' · ')
    : escalated
      ? PROJECT_DONE_COPY.escalatedMeta
      : ownerInitiated
        ? PROJECT_DONE_COPY.ownerCheckMeta
        : PROJECT_DONE_COPY.noRequestMeta;

  return (
    <div ref={ref} className="approval-card project-settlement project-done-card">
      <div className="approval-head project-settlement-head">
        <span className="project-settlement-heading">{cardHeading}</span>
        <Tooltip content={PROVENANCE_TITLE} align="end" delay={TEXT_TOOLTIP_DELAY_MS}>
          <span className="criteria-provenance">FROM ORBIT</span>
        </Tooltip>
      </div>
      <div className="approval-body is-questions project-settlement-body">
        <div className="project-settlement-meta">
          {title} · {metaTail}
        </div>
        {doneRequest ? (
          <div className="project-done-call">
            <div className="project-done-section-title">{DONE_CARD_COORDINATOR_CALL}</div>
            <p>{t?.judgment || doneRequest.judgment}</p>
          </div>
        ) : null}
        <DoneWhenSummary project={project} counts={counts} words={words} onConfirm={project.id ? startConfirm : undefined} />
        {doneRequest ? <DoneGaps project={project} gaps={gaps} words={words} showNoMergeNotice /> : null}
        {flip.foot}
        <div className="project-done-orbit-checked">
          <span aria-hidden="true">✓</span>{' '}
          {orbitCheckedText(project, standing, openItemsCount, runningCount)}
        </div>
        {!doneRequest && doneCheck && doneCheck.findings.length > 0 ? (
          <DoneFindings
            project={project}
            findings={doneCheck.findings}
            onMove={project.id ? startMove : undefined}
            onAskCoordinatorToLand={!coordinatorEnded ? onAskCoordinatorToLand : undefined}
            busy={notYetBusy}
          />
        ) : doneRequest ? <p className="project-done-explanation">{PROJECT_DONE_COPY.recordingExplanation}</p> : null}
        {error ? <Alert className="project-settlement-error" type="error" title="Project was not recorded done" description={error.message} /> : null}
        {notYetOpen ? (
          <div className="project-done-not-yet">
            {!noteRequired ? (
              <label className="project-done-not-yet-label" htmlFor="project-done-not-yet-note">
                {DONE_CARD_NOT_YET_OPTIONAL_LABEL}
              </label>
            ) : null}
            <Textarea
              id="project-done-not-yet-note"
              aria-label={noteRequired ? DONE_CARD_MISSING : DONE_CARD_NOT_YET_OPTIONAL_LABEL}
              placeholder={noteRequired ? DONE_CARD_MISSING : DONE_CARD_NOT_YET_OPTIONAL_PLACEHOLDER}
              value={note}
              onChange={(event) => setNote(event.target.value)}
              autoSize={{ minRows: 2, maxRows: 5 }}
              disabled={notYetBusy}
            />
            <p>{noteRequired ? PROJECT_DONE_COPY.notYetHint : DONE_CARD_NOT_YET_ESCALATED_HINT}</p>
            {notYetRefused ? <RefusedAnswerFoot resend={notYetRefused} error={notYetRefusal} /> : null}
            <div className="project-done-not-yet-actions">
              <button
                type="button"
                className="card-action card-action--primary"
                disabled={notYetBusy || (noteRequired && !note.trim())}
                onClick={() => onNotYet?.(note.trim())}
              >
                {notYetSubmitLabel}
              </button>
              <button type="button" className="card-action card-action--secondary" onClick={() => setNotYetOpen(false)} disabled={notYetBusy}>
                {PROJECT_DONE_COPY.back}
              </button>
            </div>
          </div>
        ) : null}
      </div>
      {!notYetOpen ? (
        <div className="approval-actions project-settlement-actions">
          {escalated && isOverride && canNotYet ? (
            <>
              <button type="button" className="card-action card-action--primary" disabled={busy || notYetBusy} onClick={() => setNotYetOpen(true)}>
                {DONE_CARD_NOT_YET}
              </button>
              <button type="button" className="card-action card-action--override" disabled={!canRecord} onClick={onRecordDone}>
                {recordLabel}
              </button>
            </>
          ) : (
            <>
              {manualMode && onCancel ? (
                <button type="button" className="card-action card-action--secondary" disabled={busy} onClick={onCancel}>
                  {DONE_CARD_CANCEL}
                </button>
              ) : null}
              <button
                type="button"
                className={`card-action ${isOverride ? 'card-action--override' : 'card-action--primary'}`}
                disabled={!canRecord}
                onClick={onRecordDone}
              >
                {recordLabel}
                {keys && canRecord && !isOverride ? <span className="approval-kbd">{ENTER_HINT}</span> : null}
              </button>
              {canNotYet ? (
                <button type="button" className="card-action card-action--secondary" disabled={busy || notYetBusy} onClick={() => setNotYetOpen(true)}>
                  {DONE_CARD_NOT_YET}
                  {keys ? <span className="approval-kbd">{SHORTCUT_HINT}</span> : null}
                </button>
              ) : null}
            </>
          )}
        </div>
      ) : null}
      {moving ? <MoveCriterionDialog subject={moving} open onClose={() => setMoving(null)} /> : null}
      {confirming ? <ConfirmCriterionDialog subject={confirming} open onClose={() => setConfirming(null)} /> : null}
    </div>
  );
}

function doneRequestFromView(view: { doneRequest?: ProjectOpenItemRow | null } | undefined): ProjectOpenItemRow | null {
  return view?.doneRequest ?? null;
}

export interface ProjectDoneDialogProps {
  projectId: string;
  open: boolean;
  onClose: () => void;
  /** Optional data lets the coordinator transcript avoid a second open-items request. */
  project?: ProjectDoneDocument | null;
  doneRequestRow?: ProjectOpenItemRow | null;
  onRecorded?: (record: ProjectDoneRecord) => void;
}

/** Modal host for the project page. It deliberately renders `ProjectDoneCard`, so Review and
 * Record as done… have one visual and one mutation contract. */
export function ProjectDoneDialog({
  projectId,
  open,
  onClose,
  project: suppliedProject,
  doneRequestRow: suppliedRow,
  onRecorded,
}: ProjectDoneDialogProps): JSX.Element {
  const qc = useQueryClient();
  const projectRead = useQuery({
    queryKey: ['project', projectId],
    meta: { entities: ['project', 'task'] },
    queryFn: () => api<ProjectDoneDocument>(`/projects/${encodeURIComponent(projectId)}`),
    enabled: open && Boolean(projectId) && suppliedProject == null,
  });
  const openItemsRead = useQuery({
    queryKey: ['project', projectId, 'open-items'],
    meta: { entities: ['project', 'task', 'session'] },
    queryFn: () => api<{ doneRequest?: ProjectOpenItemRow | null; recordAsDone?: { escalatedAt: string } | null; startRequest?: ProjectOpenItemRow | null; needsYou?: ProjectOpenItemRow[]; withCoordinator?: ProjectOpenItemRow[] }>(`/projects/${encodeURIComponent(projectId)}/open-items`),
    enabled: open && Boolean(projectId) && suppliedRow === undefined,
    refetchInterval: open ? streamPoll(20_000) : false,
  });
  const standingRead = useQuery({
    queryKey: acceptanceConfirmationKey(projectId),
    meta: { entities: ['project', 'task'] },
    queryFn: () => readAcceptanceConfirmation(projectId),
    enabled: open && Boolean(projectId),
    refetchInterval: open ? streamPoll(20_000) : false,
  });
  const doneCheckRead = useQuery({
    queryKey: ['project', projectId, 'done-check'],
    meta: { entities: ['project', 'task', 'session'] },
    queryFn: () => api<ProjectDoneCheck>(`/projects/${encodeURIComponent(projectId)}/done-check`),
    enabled: open && Boolean(projectId) && !(suppliedRow ?? openItemsRead.data?.doneRequest)?.doneRequest,
    refetchInterval: open ? streamPoll(20_000) : false,
  });
  const [receipt, setReceipt] = useState<ProjectDoneRecord | null>(null);
  const [declineError, setDeclineError] = useState<Error | null>(null);
  const record = useMutation({
    mutationFn: async ({ requestId, criteriaDigest, acceptedGaps }: { requestId: string | null; criteriaDigest: string; acceptedGaps: Record<string, unknown>[] }) =>
      api<ProjectDoneRecord>(`/projects/${encodeURIComponent(projectId)}/done`, {
        method: 'POST',
        body: { requestId, criteriaDigest, acceptedGaps },
      }),
    onSuccess: async (next) => {
      setReceipt(next);
      onRecorded?.(next);
      await qc.invalidateQueries({ queryKey: ['project', projectId] });
      await qc.invalidateQueries({ queryKey: ['projects'] });
      await qc.invalidateQueries({ queryKey: ['project', projectId, 'open-items'] });
    },
  });
  const decline = useMutation({
    mutationFn: (input: { itemId: string | null; note: string; sendAsWritten?: boolean }) =>
      declineProjectDone(projectId, {
        requestId: input.itemId,
        note: input.note,
        ...(input.sendAsWritten ? { sendAsWritten: true } : {}),
      }),
    onSuccess: async () => {
      await qc.invalidateQueries({ queryKey: ['project', projectId, 'open-items'] });
      await qc.invalidateQueries({ queryKey: ['projects'] });
      await qc.invalidateQueries({ queryKey: ['sessions'] });
      onClose();
    },
    onError: (error) => setDeclineError(error instanceof Error ? error : new Error(String(error))),
  });
  const reopen = useMutation({
    mutationFn: () => api<{ id: string }>(`/projects/${encodeURIComponent(projectId)}`, { method: 'PATCH', body: { status: 'OPEN' } }),
    onSuccess: async () => {
      setReceipt(null);
      await qc.invalidateQueries({ queryKey: ['project', projectId] });
      await qc.invalidateQueries({ queryKey: ['projects'] });
      await qc.invalidateQueries({ queryKey: ['project', projectId, 'open-items'] });
    },
  });
  const project = suppliedProject ?? projectRead.data ?? null;
  const row = suppliedRow !== undefined ? suppliedRow : doneRequestFromView(openItemsRead.data);
  const request = row?.doneRequest ?? null;
  const escalated = !request && Boolean(openItemsRead.data?.recordAsDone);
  const standing = standingRead.data ?? null;
  const criteriaDigest = request?.criteriaDigest ?? standing?.currentVersion.digest;
  const runningCount = criteriaInFlightCount(project?.derivedDone);
  const openItemsCount = orbitCheckedOpenItemCount(openItemsRead.data);
  const submit = (): void => {
    if (!project || !criteriaDigest || record.isPending) return;
    record.mutate({ requestId: row?.itemId ?? null, criteriaDigest, acceptedGaps: (request?.gaps ?? []) as Record<string, unknown>[] });
  };
  const submitNotYet = (note: string): void => {
    if (row?.itemId) {
      if (note.trim()) decline.mutate({ itemId: row.itemId, note });
    } else {
      decline.mutate({ itemId: null, note });
    }
  };
  return (
    // Kept mounted once open, as before: a note half-typed under Not yet is still there when the
    // dialog comes back. It has no title of its own; the card's head is its heading.
    <Dialog open={open} title={null} onClose={onClose} width={680} keepMounted className="project-done-dialog">
      {project ? (
        <ProjectDoneCard
          project={project}
          doneRequest={request}
          escalated={escalated}
          translation={row?.translation ?? null}
          requestId={row?.itemId ?? null}
          requestWaitingSince={row?.waitingSince ?? null}
          standing={standing}
          receipt={receipt}
          busy={record.isPending || !criteriaDigest || (!request && !doneCheckRead.data)}
          error={record.error ?? (answerRefusedUntranslated(declineError) ? null : declineError) ?? doneCheckRead.error}
          notYetRefused={answerRefusedUntranslated(declineError) && decline.variables
            ? (sendAsWritten) => decline.mutateAsync({ ...decline.variables!, sendAsWritten })
            : null}
          notYetRefusal={declineError}
          notYetBusy={decline.isPending}
          doneCheck={doneCheckRead.data}
          ownerInitiated={!request}
          openItemsCount={openItemsCount}
          runningCount={runningCount}
          onRecordDone={submit}
          onNotYet={submitNotYet}
          onAskCoordinatorToLand={() => decline.mutate({ itemId: row?.itemId ?? null, note: '' })}
          onCancel={onClose}
          onReopen={() => reopen.mutate()}
        />
      ) : projectRead.isError ? <Alert type="error" title="Project could not be loaded" description={projectRead.error.message} /> : null}
    </Dialog>
  );
}

/** The sessions page uses the same standing confirmation and owner Reopen door as the project page. */
export function ProjectSessionsDoneCard({ projectId, project }: { projectId: string; project: ProjectDoneDocument }): JSX.Element {
  const qc = useQueryClient();
  const standing = useQuery({
    queryKey: acceptanceConfirmationKey(projectId),
    meta: { entities: ['project', 'task'] },
    queryFn: () => readAcceptanceConfirmation(projectId),
    enabled: project.doneBy === 'DERIVED',
  });
  const reopen = useMutation({
    mutationFn: () => updateProjectStatus(projectId, 'OPEN'),
    onSuccess: async () => {
      await qc.invalidateQueries({ queryKey: ['project', projectId] });
      await qc.invalidateQueries({ queryKey: ['projects'] });
    },
  });
  return <ProjectWhyNotDoneCard project={project} confirmedAt={standing.data?.confirmation?.confirmedAt}
    onReopen={() => reopen.mutate()} reopenBusy={reopen.isPending} reopenError={reopen.error} />;
}

export interface ProjectWhyNotDoneCardProps {
  project: ProjectDoneDocument;
  openItems?: { withCoordinator?: readonly ProjectOpenItemRow[]; doneRequest?: ProjectOpenItemRow | null };
  onReview?: () => void;
  onAskCoordinator?: () => void;
  confirmedAt?: string | null;
  onReopen?: () => void;
  reopenBusy?: boolean;
  reopenError?: Error | null;
  /** The clock the request's wait is read against. */
  now?: number;
}

/**
 * The compact explanation card used where a project is visible outside the coordinator transcript.
 * It consumes the criterion answers on `derivedDone` themselves — its tally included
 * (`projectWhyNotDoneTally`); it never turns task statuses or merge receipts into a second
 * client-side count.
 *
 * Only its settled branch — a project that IS done, "This project is done · recorded by Orbit" —
 * is drawn anywhere any more: the project's sessions page, where its progress card was (owner,
 * 2026-10-10). The conversation drew it too, for a DONE Orbit recorded itself, until the owner's
 * ruling of 2026-10-25. The open branch above it is the card the 2026-10-07 ruling took out of the
 * conversation and is kept, tested, unrendered: see this file's header.
 */
export function ProjectWhyNotDoneCard({
  project,
  openItems,
  onReview,
  onAskCoordinator,
  confirmedAt,
  onReopen,
  reopenBusy,
  reopenError,
  now = Date.now(),
}: ProjectWhyNotDoneCardProps): JSX.Element {
  const confirmedDate = formatDoneDate(confirmedAt);
  const criteria = project.derivedDone?.criteria ?? [];
  const byKey = new Map((project.acceptanceCriteriaItems ?? []).map((item) => [item.id, item]));
  const main = mainBranchName(project.integration?.upstreamRef);
  // An unmet criterion is still work even when its landing lane says CODELESS or
  // NOTHING_TO_LAND.  Those two reasons are excluded only once the criterion itself is met: a
  // zero-commit task is then a harmless "nothing to land" outcome, not an item to hand back as a
  // fake merge repair.  A satisfied criterion with NO_RECEIPT is the genuine owner judgment lane.
  const waiting = criteria.filter((criterion) => (
    !criterion.satisfied
      || criterion.landingReason === 'IN_FLIGHT'
      || criterion.landingReason === 'ON_PROJECT_BRANCH'
  ));
  const needsCall = criteria.filter((criterion) => criterion.satisfied && criterion.landingReason === 'NO_RECEIPT');
  // An in-flight landing already has an owner in the integration lane. Even when the open-items
  // poll has not caught up, asking the reader to “Ask the coordinator” would be a duplicate door.
  const onlyInFlight = waiting.length > 0 && waiting.every((criterion) => criterion.landingReason === 'IN_FLIGHT');
  const coordinatorOnIt = onlyInFlight || (openItems?.withCoordinator?.length ?? 0) > 0;
  const hasGaps = waiting.length > 0 || needsCall.length > 0;
  // Only the criterion rows below carry the project's words: the settled card draws none.
  const translated = useOwnerCardTranslation(project.status !== 'DONE' && hasGaps ? project.translation : null);
  // A DONE project is done whatever its criteria still say: nothing is left to ask "why not".
  if (project.status === 'DONE' || (!hasGaps && project.derivedDone?.done === true)) {
    return (
      <div className={`approval-card project-settlement project-why-not-done is-settled${project.doneBy === 'DERIVED' ? ' is-derived' : ''}`}>
        <div className="approval-head project-settlement-head">
          <span className="project-settlement-heading">{PROJECT_DONE_COPY.thisProjectIsDone}</span>
          <span className="criteria-provenance">{project.doneBy === 'OWNER' ? PROJECT_DONE_COPY.recordedByYou : PROJECT_DONE_COPY.recordedByOrbit}</span>
        </div>
        <div className="approval-body is-questions project-settlement-body">
          <p className="project-done-tally">{projectWhyNotDoneTally(project.derivedDone, main)}</p>
          {project.doneBy === 'DERIVED' && confirmedDate ? <p className="project-done-derived-line">{PROJECT_DONE_COPY.derivedFrom} {confirmedDate}. {PROJECT_DONE_COPY.derivedReopenHint}</p> : null}
          {project.doneBy === 'DERIVED' && onReopen ? (
            <button type="button" className="card-action project-done-derived-reopen" disabled={reopenBusy} onClick={onReopen}>{PROJECT_DONE_COPY.reopenProject}</button>
          ) : null}
          {reopenError ? <Alert type="error" title="The project was not reopened" description={reopenError.message} /> : null}
        </div>
      </div>
    );
  }
  const group = (title: string, rows: readonly typeof criteria[number][], waitingGroup: boolean) => rows.length === 0 ? null : (
    <div className="project-why-group" key={title}>
      <div className="project-why-group-head">
        <span>{title}</span>
        {waitingGroup && coordinatorOnIt ? <span className="project-why-who">● {PROJECT_DONE_COPY.coordinatorIsOnIt}</span> : null}
        {!waitingGroup && openItems?.doneRequest ? (
          <span className="project-why-who">
            {[PROJECT_DONE_COPY.openItemsDoneRequest.toLowerCase(), doneRequestWaiting(openItems.doneRequest.waitingSince, now)].filter(Boolean).join(' · ')}
          </span>
        ) : null}
      </div>
      <ul className="project-why-list">
        {rows.map((criterion) => {
          const item = byKey.get(criterion.definitionId);
          return (
            <li key={criterion.definitionId} className="project-why-item">
              <span className="project-done-gap-number">{item?.ordinal ?? '•'}</span>
              <div>
                <div className="project-why-item-title">
                  {item ? criterionTextIn(translated.shown, item.id, item.text) : criterion.definitionId}
                </div>
                {/* An unmet criterion is work still to do: its landing lane (no receipt, no code)
                    describes work that has not happened yet, not work that finished elsewhere. */}
                <div className="project-why-item-state">
                  {criterion.satisfied ? landingReasonLabel(criterion.landingReason, main) : PROJECT_DONE_COPY.notMetYet}
                </div>
                <div className="project-why-item-detail">
                  {!criterion.satisfied
                    ? PROJECT_DONE_COPY.notMetDetail
                    : waitingGroup ? whyNotDoneWaitingDetail(main) : whyNotDoneNeedsCallDetail(main)}
                </div>
              </div>
            </li>
          );
        })}
      </ul>
    </div>
  );
  return (
    <div className="approval-card project-settlement project-why-not-done">
      <div className="approval-head project-settlement-head">
        <span className="project-settlement-heading">{PROJECT_DONE_COPY.whyHeading}</span>
        <span className="criteria-provenance">FROM ORBIT</span>
      </div>
      <div className="approval-body is-questions project-settlement-body">
        {group(PROJECT_DONE_COPY.waitingOnWork, waiting, true)}
        {group(PROJECT_DONE_COPY.needsYourCall, needsCall, false)}
        {translated.foot}
        <p className="project-done-tally">{projectWhyNotDoneTally(project.derivedDone, main)}</p>
      </div>
      <div className="approval-actions project-settlement-actions">
        {openItems?.doneRequest && onReview ? (
          <button type="button" className="card-action card-action--primary" onClick={onReview}>{PROJECT_DONE_COPY.reviewDoneRequest}</button>
        ) : waiting.length > 0 && !coordinatorOnIt && onAskCoordinator ? (
          <button type="button" className="card-action card-action--secondary" onClick={onAskCoordinator}>{PROJECT_DONE_COPY.askCoordinator}</button>
        ) : null}
        {waiting.length > 0 && coordinatorOnIt ? <span className="project-why-status">{PROJECT_DONE_COPY.coordinatorIsOnIt}</span> : null}
      </div>
    </div>
  );
}
