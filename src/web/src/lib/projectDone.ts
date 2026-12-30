import { t as englishT, type createTranslator, type UiLanguage, type CriterionLandingReason, type DoneRequest, type ProjectDoneFinding, type ProjectDoneBy, type ProjectOpenItemsView, type ProjectOpenItemRow, type ProjectTextTranslation } from '@orbit/shared';
import { api } from '../api';
import { DEFAULT_MAIN_BRANCH } from './projectStart';
import { spanWords } from './timeWords';
import { formatSpan } from './watches';
import { DECIDED_BY_READER, type DecidedBy } from './teamAccount';

type TranslateFn = ReturnType<typeof createTranslator>['t'];

/** The authenticated owner status door records the Reopen press (0469), not just OPEN. */
export function updateProjectStatus(projectId: string, status: 'DONE' | 'CANCELLED' | 'OPEN'): Promise<{ id: string }> {
  return api<{ id: string }>(`/projects/${encodeURIComponent(projectId)}`, { method: 'PATCH', body: { status } });
}
/**
 * The owner-facing project-settlement copy, in the reader's language. The native word sets read the same keys, so
 * the copy-parity checks compare keys rather than sentences.
 */
export function projectDoneCopy(t: TranslateFn = englishT) {
  return {
    heading: t('projects.doneCardHeading'),
    findingsAccepted: t('projects.doneCardFindingsAccepted'),
    coordinatorCall: t('projects.doneCardCoordinatorCall'),
    doneWhen: t('projects.doneCardDoneWhen'),
    whatOrbitCantProve: t('projects.doneCardWhatOrbitCantProve'),
    coordinatorChecked: t('projects.doneCardCoordinatorChecked'),
    orbitChecked: t('projects.doneCardOrbitChecked'),
    recordAsDone: t('projects.doneCardRecord'),
    recordAsDoneAnyway: t('projects.doneCardRecordAnyway'),
    notYet: t('projects.doneCardNotYet'),
    missingBeforeDone: t('projects.doneCardMissing'),
    receiptPrefix: t('projects.doneCardReceipt'),
    gapsAccepted: t('projects.doneCardGapsAccepted'),
    seeWhatAccepted: t('projects.doneCardSeeAccepted'),
    reopenProject: t('projects.doneCardReopen'),
    readyToClose: t('projects.doneReadyToClose'),
    recordedByYou: t('projects.doneProjectRecordedByYou'),
    recordedByOrbit: t('projects.doneProjectRecordedByOrbit'),
    waitingOnWork: t('projects.doneWhyWaitingOnWork'),
    needsYourCall: t('projects.doneWhyNeedsYourCall'),
    coordinatorIsOnIt: t('projects.doneWhyCoordinatorIsOnIt'),
    reviewDoneRequest: t('projects.doneWhyReview'),
    onProjectBranch: t('projects.doneWhyOnProjectBranch'),
    mergedOutsideOrbit: t('projects.doneWhyMergedOutsideOrbit'),
    nothingToLand: t('projects.doneWhyNothingToLand'),
    thisProjectIsDone: t('projects.doneCardThisProjectIsDone'),
    derivedReopenHint: t('projects.doneCardDerivedReopenHint'),
    openItemsDoneRequest: t('projects.doneProjectCoordinatorAsked'),
    gapsItCouldntProve: t('projects.doneProjectGapsItCouldntProve'),
    notAskedYet: t('projects.doneProjectNotAskedYet'),
    recordAsDoneRow: t('projects.doneProjectRecordAsDoneRow'),
    openItems: t('projects.doneCardOpenItems'),
    askedByCoordinator: t('projects.doneCardAskedByCoordinator'),
    noRequestMeta: t('projects.doneCardNoRequestMeta'),
    escalatedMeta: t('projects.doneCardEscalatedMeta'),
    ownerCheckMeta: t('projects.doneCardOwnerCheckMeta'),
    onProjectBranchNoMerge: t('projects.doneCheckOnProjectBranchNoMerge'),
    recordHeading: t('projects.doneCardRecordHeading'),
    notYetOptionalLabel: t('projects.doneCardNotYetOptionalLabel'),
    notYetOptionalPlaceholder: t('projects.doneCardNotYetOptionalPlaceholder'),
    notYetEscalatedHint: t('projects.doneCardNotYetEscalatedHint'),
    keepProjectOpen: t('projects.doneCardKeepOpen'),
    cancel: t('common.cancel'),
    askCoordinatorLand: t('projects.doneCardAskCoordinatorLand'),
    reviewAndAct: t('projects.doneCardReviewAndAct'),
    recordingExplanation: t('projects.doneCardExplanation'),
    notYetHint: t('projects.doneCardNotYetHint'),
    sendToCoordinator: t('projects.doneCardSendToCoordinator'),
    back: t('common.back'),
    askCoordinator: t('projects.doneWhyAskCoordinator'),
    waitingDetail: t('projects.doneWhyWaitingDetail', { main: DEFAULT_MAIN_BRANCH }),
    needsCallDetail: t('projects.doneWhyNeedsCallDetail', { main: DEFAULT_MAIN_BRANCH }),
    notMetYet: t('projects.doneWhyNotMetYet'),
    notMetDetail: t('projects.doneWhyNotMetDetail'),
    notMet: t('projects.doneWhyNotMet'),
    onMain: t('projects.doneWhyOnMain', { main: DEFAULT_MAIN_BRANCH }),
    whyHeading: t('projects.doneWhyHeading'),
    landedOnMain: t('projects.doneLandedOnMain', { main: DEFAULT_MAIN_BRANCH }),
  };
}

/** The same words in English, for a reader with no translator in hand. */
export const PROJECT_DONE_COPY = projectDoneCopy();
export const READY_TO_CLOSE = englishT('projects.doneReadyToClose');

/** Criterion numbers in a sentence: "1, 2" — the last one is joined by the phrase that names them. */
const listed = (values: readonly (string | number)[], t: TranslateFn): string => values.join(t('sessions.ownerRequestListSeparator'));

/** Why one criterion is not on main, in the words of the reason the check found
 *  (`ProjectDoneFinding.reason`): only work Orbit saw no merge of reads "not on main". */
function unlandedLine(finding: ProjectDoneFinding, n: string, main: string, t: TranslateFn): string {
  switch (finding.reason) {
    case 'NO_BRANCH':
      return t('projects.doneCheckNoBranch', {
        n,
        main,
        tasks: finding.tasks.length > 0 ? t('projects.doneCheckTasksCount', { count: finding.tasks.length }) : t('projects.doneCheckItsWork'),
      });
    case 'ON_PROJECT_BRANCH': return t('projects.doneCheckOnProjectBranch', { n, main });
    case 'IN_FLIGHT': return t('projects.doneCheckInFlight', { n, main });
    case 'NOTHING_TO_LAND': return t('projects.doneCheckNothingToLand', { n });
    case 'CODELESS': return t('projects.doneCheckCodeless', { n });
    default: return t('projects.doneCheckUnlanded', { n, main });
  }
}

/** An unmet criterion's line names what holds it: its open tasks, no task at all, or — for a
 *  criterion met by confirmation — the confirmation it waits for. */
function unmetLine(finding: ProjectDoneFinding, n: string, confirmation: boolean, t: TranslateFn): string {
  if (confirmation) return t('projects.doneCheckUnmetUnconfirmed', { n });
  if (finding.tasks.length === 0) return t('projects.doneCheckUnmetNoTask', { n });
  return t('projects.doneCheckUnmetOpenTasks', { n, count: finding.tasks.length });
}

export function doneFindingLine(
  finding: ProjectDoneFinding,
  main: string = DEFAULT_MAIN_BRANCH,
  /** The criterion is met by confirmation, so no task holds it. */
  options: { confirmation?: boolean } = {},
  t: TranslateFn = englishT,
): string {
  const ordinal = String(finding.criterion?.ordinal);
  switch (finding.code) {
    case 'DONE_NO_CRITERIA': return t('projects.doneCheckNoCriteria');
    case 'DONE_CRITERION_UNSATISFIED': return unmetLine(finding, ordinal, options.confirmation === true, t);
    case 'DONE_CRITERION_UNLANDED': return unlandedLine(finding, ordinal, main, t);
    case 'DONE_TASKS_IN_FLIGHT': return t('projects.doneCheckTasksRunning', { count: finding.tasks.length });
    case 'DONE_OWNER_ITEMS_OPEN': return t('projects.doneCheckOwnerItems', { n: String(finding.items.length) });
    case 'DONE_INTEGRATION_IN_FLIGHT': return t('projects.doneCheckLandings', { n: String(finding.jobs.length) });
    case 'DONE_LANDING_DEFERRED': return t('projects.doneCheckDeferredLandings', { n: String(finding.tasks.length) });
    default: return finding.message;
  }
}

/** One confirmation of a criterion met by confirmation (server `CriterionConfirmationView`). */
export type CriterionConfirmationView = {
  /** The person who confirmed, with `confirmerKind` OWNER. */
  decidedById?: string | null;
  id: string;
  revision: number;
  confirmerKind: 'OWNER' | 'COORDINATOR' | 'AGENT_CHECK';
  outcome: 'PENDING' | 'CONFIRMED' | 'FAILED';
  /** The coordinator conversation that confirmed, or the Agent check's run. */
  sessionId: string | null;
  checkTaskId: string | null;
  note: string | null;
  attachmentIds: string[];
  at: string;
  /** The criterion's wording and verification method at `revision`, kept with the confirmation
   *  (0555); null on an older row. What a stale row's What changed shows. */
  criterionText?: string | null;
  criterionVerificationMethod?: string | null;
};

/** Where one CONFIRMATION criterion stands (server `CriterionConfirmationStanding`). */
export type CriterionConfirmationStanding = {
  state: 'CONFIRMED' | 'CHECK_FAILED' | 'STALE' | 'UNCONFIRMED';
  current: CriterionConfirmationView | null;
  stale: boolean;
  checkRunning: CriterionConfirmationView | null;
};

export type CriterionSatisfiedBy = 'TASKS' | 'CONFIRMATION';

export type ProjectDoneCriterion = {
  definitionId: string;
  satisfiedBy?: CriterionSatisfiedBy;
  confirmation?: CriterionConfirmationStanding | null;
  satisfied: boolean;
  landing: 'LANDED' | 'ON_INTEGRATION_LINE' | 'UNKNOWN';
  landingReason: CriterionLandingReason | null;
  independence?: string;
  withheld?: readonly string[];
  conflicts?: readonly unknown[];
  remedy?: unknown;
};

export type ProjectDoneCounts = {
  criteria: number;
  met: number;
  landed: number;
  onMain: number;
  byReason: Record<CriterionLandingReason, number>;
};

export type ProjectDerivedDone = {
  status: 'OPEN' | 'DONE';
  done: boolean;
  withheld: readonly string[];
  criteria: readonly ProjectDoneCriterion[];
  confirmation: 'UNCONFIRMED' | 'CONFIRMED' | 'STALE';
  counts: ProjectDoneCounts;
};

export type ProjectDoneCriterionItem = {
  id: string;
  ordinal: number;
  text: string;
  key?: string;
  revision?: number;
  verificationMethod?: string | null;
  satisfiedBy?: CriterionSatisfiedBy;
  /** Where the criterion came from, when it was moved here from another project (board 02 I). */
  movedFrom?: CriterionMovedFrom | null;
};

/** Board 02 I: the project a criterion was moved from, and when. Only the owner moves one. */
export type CriterionMovedFrom = {
  fromProjectId: string;
  fromProjectTitle: string;
  movedAt: string;
  /** The person who moved it. */
  movedByUserId?: string | null;
};

/** Board 02 G: one criterion this project moved out to a follow-up. */
export type CriterionMovedOut = {
  criterionKey: string;
  definitionId: string;
  /** Its number on this project's cards when it moved; null on an older record. */
  ordinal: number | null;
  text: string;
  toProjectId: string;
  toProjectTitle: string;
  movedAt: string;
  /** The person who moved it. */
  movedByUserId?: string | null;
};

export type ProjectDoneDocument = {
  id?: string;
  title: string;
  status?: 'OPEN' | 'DONE' | 'CANCELLED' | string;
  acceptanceCriteriaItems?: readonly ProjectDoneCriterionItem[];
  derivedDone?: ProjectDerivedDone;
  doneBy?: ProjectDoneBy | null;
  /** The person who recorded it done, with `doneBy` OWNER. */
  doneById?: string | null;
  doneAt?: string | null;
  acceptedGaps?: readonly Record<string, unknown>[] | null;
  /** `title` and the criteria's text in the owner's language (Settings › Translation). */
  translation?: ProjectTextTranslation | null;
  /** The project's main branch, which the cards' "on main" names. */
  integration?: { upstreamRef?: string | null } | null;
  /** The criteria this project moved out to a follow-up (board 02 G). */
  criteriaMovedOut?: readonly CriterionMovedOut[];
};

/** "Criterion 4 moved to" — the words before the destination's linked name. */
export function movedOutLead(moved: Pick<CriterionMovedOut, 'ordinal'>, t: TranslateFn = englishT): string {
  return moved.ordinal ? t('projects.criteriaMovedOutCriterion', { n: String(moved.ordinal) }) : t('projects.criteriaMovedOutUnnumbered');
}

/** "by you · Nov 11, 19:40" — the words after the linked name, on both sides of a move. `when` is the moment, written. */
export function movedByLine(when: string | null, t: TranslateFn = englishT, name: string | null = null): string {
  const by = name ? t('projects.criteriaMovedByMember', { name }) : t('projects.criteriaMovedByYou');
  return when ? `${by} · ${when}` : by;
}

/** "1 screenshot", "2 screenshots" — or null for none. */
export function screenshotCount(count: number, t: TranslateFn = englishT): string | null {
  return count <= 0 ? null : t('projects.criteriaScreenshots', { count });
}

export type DoneRequestRow = {
  itemId: string;
  waitingSince?: string;
  doneRequest?: DoneRequest | null;
  detailLine?: string;
};

const REASON_ORDER: readonly CriterionLandingReason[] = [
  'IN_FLIGHT',
  'ON_PROJECT_BRANCH',
  'NO_RECEIPT',
  'NO_BRANCH',
  'NOTHING_TO_LAND',
  'CODELESS',
];

/** How many criteria are where a reason puts them. */
const REASON_COUNTS = {
  IN_FLIGHT: 'projects.doneCountInFlight',
  ON_PROJECT_BRANCH: 'projects.doneCountOnProjectBranch',
  NOTHING_TO_LAND: 'projects.doneCountNothingToLand',
  NO_RECEIPT: 'projects.doneCountMergedOutside',
  NO_BRANCH: 'projects.doneCountNoBranch',
  CODELESS: 'projects.doneCountNoCode',
} as const satisfies Record<CriterionLandingReason, string>;

function reasonParts(counts: Pick<ProjectDoneCounts, 'byReason'>, t: TranslateFn): string[] {
  return REASON_ORDER.flatMap((reason) => {
    const count = counts.byReason?.[reason] ?? 0;
    return count > 0 ? [t(REASON_COUNTS[reason], { count: String(count) })] : [];
  });
}

function nothingToLandCount(counts: ProjectDoneCounts): number {
  // CODELESS has the same user-facing outcome as a zero-commit task: there is no branch or
  // receipt to land. Keep the server's two reasons distinct in the read model, but present the
  // three compact card counts from the wording in the effect. NO_BRANCH is not counted: work that
  // ran without a branch may have changed code, and Orbit cannot see whether it reached main.
  return (counts.byReason?.NOTHING_TO_LAND ?? 0) + (counts.byReason?.CODELESS ?? 0);
}

/** How many criteria are not met. The server tallies only met criteria by where their work is
 *  (`onMain`, `byReason`), so an unmet one is counted here and never under a landing reason. */
function notMetCount(counts: ProjectDoneCounts): number {
  return Math.max(0, counts.criteria - counts.met);
}

/** How many criteria are landing right now, met or not: the "N items running" of the done card.
 *  Read off the criteria, since `counts.byReason` tallies met criteria only. */
export function criteriaInFlightCount(derivedDone: Pick<ProjectDerivedDone, 'criteria'> | undefined): number {
  return derivedDone?.criteria.filter((criterion) => criterion.landingReason === 'IN_FLIGHT').length ?? 0;
}

/** Counts are deliberately read from `derivedDone.counts`; this function never inspects tasks. The
 *  tallies say where met work landed on `main`, the project's main branch by name, and count the
 *  unmet criteria apart. */
export function projectDoneTally(counts: ProjectDoneCounts | undefined, main: string = DEFAULT_MAIN_BRANCH, t: TranslateFn = englishT): string {
  if (!counts) return '';
  const notMet = notMetCount(counts);
  return [
    t('projects.doneCountCriteria', { count: String(counts.criteria) }),
    t('projects.doneCountMet', { count: String(counts.met) }),
    t('projects.doneCountLandedOn', { count: String(counts.onMain), main }),
    ...reasonParts(counts, t),
    ...(notMet > 0 ? [t('projects.doneCountNotMet', { count: String(notMet) })] : []),
  ].join(' · ');
}

/** The compact tally in the request card: the heading already states the number of criteria. */
export function projectDoneCardTally(
  counts: ProjectDoneCounts | undefined,
  main: string = DEFAULT_MAIN_BRANCH,
  options: { waitingConfirmation?: number } = {},
  t: TranslateFn = englishT,
): string {
  if (!counts) return '';
  const waiting = options.waitingConfirmation ?? 0;
  const waitPart = waiting > 0 ? [t('projects.doneCardWaitConfirmation', { n: String(waiting) })] : [];
  const onProjectBranch = counts.byReason?.ON_PROJECT_BRANCH ?? 0;
  const noBranch = counts.byReason?.NO_BRANCH ?? 0;
  const nothing = nothingToLandCount(counts);
  // The unmet criteria, apart from any landing reason; those waiting for a confirmation are said by
  // their own part, so they are not counted twice.
  const notMet = Math.max(0, notMetCount(counts) - waiting);
  return [
    t('projects.doneCountMet', { count: String(counts.met) }),
    t('projects.doneCountLandedOn', { count: String(counts.onMain), main }),
    ...(onProjectBranch > 0 ? [t('projects.doneCountOnProjectBranch', { count: String(onProjectBranch) })] : []),
    ...(noBranch > 0 ? [t('projects.doneCountNoBranch', { count: String(noBranch) })] : []),
    ...(nothing > 0 ? [t('projects.doneCountNothingToLand', { count: String(nothing) })] : []),
    ...(notMet > 0 ? [t('projects.doneCountNotMet', { count: String(notMet) })] : []),
    ...waitPart,
  ].join(' · ');
}

/** The receipt's first phrase says how many criteria were met, rather than repeating the heading. */
export function projectDoneReceiptTally(
  counts: ProjectDoneCounts | undefined,
  acceptedGaps: number,
  main: string = DEFAULT_MAIN_BRANCH,
  t: TranslateFn = englishT,
): string {
  const gaps = t('projects.doneCountGapsAccepted', { count: String(acceptedGaps) });
  if (!counts) return gaps;
  return [
    t('projects.doneCountCriteriaMet', { count: String(counts.criteria) }),
    t('projects.doneCountLandedOn', { count: String(counts.onMain), main }),
    t('projects.doneCountNothingToLand', { count: String(nothingToLandCount(counts)) }),
    gaps,
  ].join(' · ');
}

/**
 * The Why-not-done tally: the criteria, then where each one stands, in parts that add up to them.
 * A met criterion is counted where its work is — the mock's shorter "on main", or the reason it is
 * not (`REASON_COUNTS`). An unmet one is counted as not met and never by its landing lane, which for
 * work still to do describes nothing that happened (no receipt, no code to land). Read off the
 * criteria's own answers in the unified read (`satisfied`, `landingReason`); never off tasks.
 */
export function projectWhyNotDoneTally(
  derivedDone: Pick<ProjectDerivedDone, 'criteria'> | undefined,
  main: string = DEFAULT_MAIN_BRANCH,
  t: TranslateFn = englishT,
): string {
  if (!derivedDone) return '';
  const met = derivedDone.criteria.filter((criterion) => criterion.satisfied);
  const notMet = derivedDone.criteria.length - met.length;
  const byReason = Object.fromEntries(REASON_ORDER.map((reason) => [
    reason,
    met.filter((criterion) => criterion.landingReason === reason).length,
  ])) as Record<CriterionLandingReason, number>;
  return [
    t('projects.doneCountCriteria', { count: String(derivedDone.criteria.length) }),
    t('projects.doneCountOn', { count: String(met.filter((criterion) => criterion.landingReason == null).length), main }),
    ...reasonParts({ byReason }, t),
    ...(notMet > 0 ? [t('projects.doneCountNotMet', { count: String(notMet) })] : []),
  ].join(' · ');
}

export function criterionForGap(
  project: ProjectDoneDocument,
  criterionKey: string,
): ProjectDoneCriterionItem | undefined {
  return project.acceptanceCriteriaItems?.find(
    (item) => item.id === criterionKey || item.key === criterionKey,
  );
}

export function criterionOrdinal(
  project: ProjectDoneDocument,
  criterionKey: string,
): number | null {
  return criterionForGap(project, criterionKey)?.ordinal ?? null;
}

/** The locale the settlement dates are written in: `en-US` in English, as the native clients write them. */
const doneLocale = (language: UiLanguage): string => (language === 'en' ? 'en-US' : language);

export function formatDoneDate(value: string | null | undefined, language: UiLanguage = 'en'): string | null {
  if (!value) return null;
  const date = new Date(value);
  if (Number.isNaN(date.valueOf())) return null;
  return date.toLocaleDateString(doneLocale(language), { month: 'short', day: 'numeric' });
}

export function formatDoneDateTime(value: string | null | undefined, language: UiLanguage = 'en'): string | null {
  if (!value) return null;
  const date = new Date(value);
  if (Number.isNaN(date.valueOf())) return null;
  return date.toLocaleString(doneLocale(language), {
    month: 'short',
    day: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
    hour12: false,
  });
}

/** Who recorded a DONE project done, and with what gaps accepted. */
export function doneRecordedBy(t: TranslateFn, name: string | null): string {
  return name ? t('projects.doneProjectRecordedByMember', { name }) : t('projects.doneProjectRecordedByYou');
}

export function doneProvenance(project: Pick<ProjectDoneDocument, 'doneBy' | 'doneById' | 'acceptedGaps'>, t: TranslateFn = englishT, decidedBy: DecidedBy = DECIDED_BY_READER): string {
  if (project.doneBy === 'OWNER') {
    const n = project.acceptedGaps?.length ?? 0;
    return `${doneRecordedBy(t, decidedBy(project.doneById))} · ${t('projects.doneCountGapsAccepted', { count: String(n) })}`;
  }
  return t('projects.doneProjectRecordedByOrbit');
}

/**
 * The open items the card's Orbit checked row counts: every row the open-items read holds — the
 * START_REQUEST kept beside the groups included — except the DONE_REQUEST the card is itself
 * reviewing. Without a DONE_REQUEST (the owner opened it) nothing is left out.
 */
export function orbitCheckedOpenItemCount(view: {
  needsYou?: readonly Pick<ProjectOpenItemRow, 'itemId'>[];
  withCoordinator?: readonly Pick<ProjectOpenItemRow, 'itemId'>[];
  startRequest?: Pick<ProjectOpenItemRow, 'itemId'> | null;
  doneRequest?: Pick<ProjectOpenItemRow, 'itemId'> | null;
} | null | undefined): number {
  const reviewing = view?.doneRequest?.itemId ?? null;
  return [...(view?.needsYou ?? []), ...(view?.withCoordinator ?? []), ...(view?.startRequest ? [view.startRequest] : [])]
    .filter((row) => reviewing === null || row.itemId !== reviewing).length;
}

/** How long the coordinator's request has waited, from its own `waitingSince`. */
export function doneRequestWaiting(waitingSince: string | null | undefined, now: number, t: TranslateFn = englishT): string | null {
  const at = waitingSince ? Date.parse(waitingSince) : Number.NaN;
  return Number.isNaN(at) ? null : t('projects.doneWaiting', { span: spanWords(formatSpan(now - at), t) });
}

/** A stable reason label, used by the Why-not-done card and its compact project-page row. Work with
 *  no reason not to be there landed on `main`, the project's main branch by name. */
export function landingReasonLabel(reason: CriterionLandingReason | null, main: string = DEFAULT_MAIN_BRANCH, t: TranslateFn = englishT): string {
  switch (reason) {
    case 'IN_FLIGHT': return t('projects.doneLandingInFlight');
    case 'ON_PROJECT_BRANCH': return t('projects.doneWhyOnProjectBranch');
    case 'NO_RECEIPT': return t('projects.doneWhyMergedOutsideOrbit');
    case 'NOTHING_TO_LAND': return t('projects.doneWhyNothingToLand');
    case 'NO_BRANCH': return t('projects.doneLandingRanWithoutBranch');
    case 'CODELESS': return t('projects.doneLandingNoCodeToLand');
    default: return t('projects.doneLandingLandedOn', { main });
  }
}

/** A criterion's landing half-sentence on the project page (decision D2 A): the Done card's words for
 *  its `landingReason`, and none for a criterion its work has not met — that work has not landed
 *  anywhere yet, whatever the landing lane says (src/shared/src/project-page-labels.fixture.json). */
export function criterionLandingHalfSentence(
  criterion: { satisfied?: boolean; landingReason: CriterionLandingReason | null },
  main: string = DEFAULT_MAIN_BRANCH,
  t: TranslateFn = englishT,
): string | null {
  return criterion.satisfied ? landingReasonLabel(criterion.landingReason, main, t) : null;
}

export function isWaitingOnWork(reason: CriterionLandingReason | null): boolean {
  return reason === 'IN_FLIGHT' || reason === 'ON_PROJECT_BRANCH';
}

export function isNeedsYourCall(reason: CriterionLandingReason | null): boolean {
  return reason === 'NO_RECEIPT';
}

export function staleDoneRequest(
  view: Pick<ProjectOpenItemsView, 'doneRequest' | 'latestDoneRequestSuperseded' | 'latestDoneRequestDecline'> | null | undefined,
  t: TranslateFn = englishT,
): string | null {
  const stale = view?.latestDoneRequestSuperseded;
  if (view?.doneRequest || !stale) return null;
  const declined = view?.latestDoneRequestDecline;
  if (declined && Date.parse(declined.declinedAt) >= Date.parse(stale.supersededAt)) return null;
  return t('projects.doneRequestStaleLine', { reason: stale.reason.replace(/[.\s]+$/, ''), detail: t('projects.doneRequestStaleDetail') });
}

/**
 * One criterion's state on the done card's rows: met or not, then — for a criterion met by
 * confirmation — who confirmed it, or — for a criterion met by its tasks in a project that reads
 * landing — where its work is. An unmet criterion is "not met" and nothing more: its landing lane
 * describes work still to do.
 */
export function doneCriterionRowState(
  criterion: ProjectDoneCriterion,
  options: { main?: string } = {},
  t: TranslateFn = englishT,
  decidedBy: DecidedBy = DECIDED_BY_READER,
): { text: string; warn: boolean } {
  const met = criterion.satisfied ? t('projects.doneRowMet') : t('projects.doneRowNotMet');
  if (criterion.satisfiedBy === 'CONFIRMATION') {
    const standing = criterion.confirmation;
    if (criterion.satisfied) {
      const kind = standing?.current?.confirmerKind;
      const name = decidedBy(standing?.current?.decidedById);
      const by = kind === 'COORDINATOR'
        ? t('projects.doneRowByCoordinator')
        : kind === 'AGENT_CHECK' ? t('projects.doneRowCheckPass')
          : name ? t('projects.doneRowByMember', { name }) : t('projects.doneRowByYou');
      return { text: `${met} · ${by}`, warn: false };
    }
    const why = standing?.checkRunning
      ? t('projects.doneRowChecking')
      : standing?.state === 'CHECK_FAILED'
        ? t('projects.doneRowCheckFailed')
        : standing?.state === 'STALE' ? t('projects.doneRowStale') : t('projects.doneRowWaits');
    return { text: `${met} · ${why}`, warn: standing?.state === 'STALE' };
  }
  if (!criterion.satisfied) return { text: met, warn: false };
  return {
    text: `${met} · ${landingReasonLabel(criterion.landingReason, options.main, t)}`,
    warn: criterion.landingReason === 'NO_BRANCH'
      || criterion.landingReason === 'ON_PROJECT_BRANCH'
      || criterion.landingReason === 'NO_RECEIPT',
  };
}

/** The line under a confirmed criterion's row: who confirmed it, when, and what they said. */
export function confirmationLine(
  view: CriterionConfirmationView | null | undefined,
  t: TranslateFn = englishT,
  language: UiLanguage = 'en',
  decidedBy: DecidedBy = DECIDED_BY_READER,
): string | null {
  if (!view) return null;
  const name = decidedBy(view.decidedById);
  const who = view.confirmerKind === 'COORDINATOR'
    ? t('projects.doneRowConfirmedByCoordinator')
    : view.confirmerKind === 'AGENT_CHECK' ? t('projects.doneRowConfirmedByCheck')
      : name ? t('projects.doneRowConfirmedByMember', { name }) : t('projects.doneRowConfirmedByYou');
  return [who, formatDoneDate(view.at, language), view.note ? `“${view.note}”` : null, screenshotCount(view.attachmentIds?.length ?? 0, t)]
    .filter(Boolean).join(' · ');
}

/** "criterion 4", "criteria 3 and 4", "criteria 2, 3 and 4". */
export function criteriaPhrase(ordinals: readonly number[], t: TranslateFn = englishT): string {
  if (ordinals.length === 1) return t('projects.donePhraseOne', { n: String(ordinals[0]) });
  return t('projects.donePhraseMany', { head: listed(ordinals.slice(0, -1), t), last: String(ordinals[ordinals.length - 1]) });
}

/** Capitalized range phrase for grouped warnings: "Criteria 1–5", "Criteria 1 and 3", "Criteria 1, 2 and 4". */
export function criteriaRangePhrase(ordinals: readonly number[], t: TranslateFn = englishT): string {
  const sorted = [...new Set(ordinals.filter((n) => n > 0))].sort((a, b) => a - b);
  if (sorted.length === 0) return t('projects.donePhraseNone');
  if (sorted.length === 1) return t('projects.donePhraseCapitalOne', { n: String(sorted[0]) });
  const contiguous = sorted.every((n, i) => i === 0 || n === sorted[i - 1]! + 1);
  const last = String(sorted[sorted.length - 1]);
  if (contiguous && sorted.length >= 3) return t('projects.donePhraseCapitalRange', { first: String(sorted[0]), last });
  return t('projects.donePhraseCapitalMany', { head: listed(sorted.slice(0, -1), t), last });
}

/** Collapse 2+ ON_PROJECT_BRANCH warnings into one summary line while preserving other warnings verbatim. */
export function summarizedWarningLines(
  warnings: readonly ProjectDoneFinding[],
  main: string = DEFAULT_MAIN_BRANCH,
  t: TranslateFn = englishT,
): { lines: string[]; hasOnProjectBranch: boolean } {
  const onBranch = warnings.filter(
    (finding) => finding.code === 'DONE_CRITERION_UNLANDED' && finding.reason === 'ON_PROJECT_BRANCH',
  );
  const others = warnings.filter(
    (finding) => !(finding.code === 'DONE_CRITERION_UNLANDED' && finding.reason === 'ON_PROJECT_BRANCH'),
  );
  const lines: string[] = [];
  if (onBranch.length >= 2) {
    const ordinals = onBranch.map((f) => f.criterion?.ordinal ?? 0).filter((n) => n > 0);
    lines.push(t('projects.doneCheckOnProjectBranchGroup', { criteria: criteriaRangePhrase(ordinals, t), main }));
  } else {
    for (const finding of onBranch) lines.push(doneFindingLine(finding, main, {}, t));
  }
  for (const finding of others) lines.push(doneFindingLine(finding, main, {}, t));
  return { lines, hasOnProjectBranch: onBranch.length > 0 };
}

/** Unified owner "Not yet…" door: uses the item's decline route for a named DONE_REQUEST (for
 *  rolling-upgrade compatibility) and `POST /projects/:id/done/decline` when `requestId` is null. */
export function declineProjectDone(
  projectId: string,
  body: { requestId?: string | null; note?: string; sendAsWritten?: boolean },
): Promise<unknown> {
  if (body.requestId) {
    return api(
      `/projects/${encodeURIComponent(projectId)}/done-requests/${encodeURIComponent(body.requestId)}/decline`,
      { method: 'POST', body: { note: body.note ?? '', ...(body.sendAsWritten ? { sendAsWritten: true } : {}) } },
    );
  }
  return api(`/projects/${encodeURIComponent(projectId)}/done/decline`, {
    method: 'POST',
    body: {
      requestId: null,
      note: body.note ?? '',
      ...(body.sendAsWritten ? { sendAsWritten: true } : {}),
    },
  });
}

export type MoveCriterionResult = {
  fromProjectId: string;
  toProjectId: string;
  createdProject: boolean;
  criterionKey: string;
  movedTaskIds: string[];
  keptTaskIds: string[];
};

/** `POST /projects/:id/criteria/:criterionKey/move` — the owner's alone. */
export function moveCriterion(
  projectId: string,
  criterionKey: string,
  body: { toProjectId: string } | { newProject: { title: string; goal?: string | null } },
): Promise<MoveCriterionResult> {
  return api<MoveCriterionResult>(
    `/projects/${encodeURIComponent(projectId)}/criteria/${encodeURIComponent(criterionKey)}/move`,
    { method: 'POST', body },
  );
}

/** The owner's three doors on a criterion met by confirmation. */
export function confirmCriterion(
  projectId: string,
  criterionId: string,
  body: { note?: string; revision?: number; attachmentIds?: string[] },
): Promise<unknown> {
  return api(`/projects/${encodeURIComponent(projectId)}/criteria/${encodeURIComponent(criterionId)}/confirmations`, { method: 'POST', body });
}
export function withdrawCriterionConfirmation(projectId: string, criterionId: string): Promise<unknown> {
  return api(`/projects/${encodeURIComponent(projectId)}/criteria/${encodeURIComponent(criterionId)}/confirmations/withdraw`, { method: 'POST' });
}
export function startCriterionCheck(projectId: string, criterionId: string): Promise<unknown> {
  return api(`/projects/${encodeURIComponent(projectId)}/criteria/${encodeURIComponent(criterionId)}/checks`, { method: 'POST', body: {} });
}
