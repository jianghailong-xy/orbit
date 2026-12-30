import { useState, type JSX, type ReactNode } from 'react';
import { ClockCircleOutlined, DownOutlined, MinusCircleOutlined, RightOutlined } from '@ant-design/icons';
import type {
  ConfirmationNeedsYouItem,
  ConfirmationReviewHeadline,
  ConfirmationReviewItem,
  ConfirmationReviewLists,
  OwnerConfirmationAnswer,
  OwnerConfirmationNotReviewedReason,
  OwnerConfirmationReviewView,
} from '@orbit/shared';
import { t as englishT, type createTranslator, type OwnerCardTranslation } from '@orbit/shared';
import { useLocale } from '../lib/locale';
import { dateLocales } from '../lib/timeWords';
import { useDecidedBy } from '../lib/teamAccount';
import { decisionReceiptTime } from './EvidenceDecisionCard';
import { Textarea } from './ui/Textarea';
import { Tooltip } from './ui/Tooltip';

type TranslateFn = ReturnType<typeof createTranslator>['t'];

/**
 * The review bar of the owner-confirmation card (docs/owner-confirmation-review-contract.md §6–§9).
 *
 * WHO WROTE WHAT
 * --------------
 * A run that declares its work finished is reviewed before its owner is asked: the project's
 * coordinator conversation, or the conversation the task was filed from. What that reviewer hands
 * back is drawn here, between what the agent said and If you confirm, in a box that names it —
 * `REVIEW · <reviewer> · <time>` and the commit it read. Everything inside the box under the first
 * line is the reviewer's own words, as written; the first line is Orbit's, worked out from the
 * reviewer's lists rather than written by it (option B: what is left, before what the reviewer
 * thinks), so a sentence of the reviewer's can never stand where "1 not checked" should.
 *
 * NOTHING HERE LOCKS THE DOOR
 * ---------------------------
 * Under review, not reviewed or out of date, the buttons below are the same buttons. The one thing
 * a review adds to the press is the owner's answers to the questions only they can decide, which
 * ride with Confirm done; the card preselects each recommendation, so a press is never blocked by a
 * review — only by an Other the owner picked and has not written yet (§6 H4).
 *
 * The bar's lines are data before they are elements (`reviewBar`), and that data is proved against
 * `src/shared/src/owner-confirmation-review.fixture.json` here and in OrbitKit, so the browser, the
 * Mac and the phone say the same sentences. `OwnerConfirmationCopyParityTests` reads the words below.
 */

/** What a run's session row, its header and its task's pointer say while its report is still with
 *  its reviewer (§5 N3): the card is there and can be pressed, but nobody is asking the owner yet. */
export const UNDER_REVIEW = englishT('projects.confirmReviewUnder');
/** The review bar's label, ahead of who wrote it: a box key like WHAT THE AGENT SAID. */
export const REVIEW_HEADING = englishT('projects.confirmReviewHeading');
export const REVIEW_WILL_ASK = englishT('projects.confirmReviewWillAsk');
/** Why nobody reviewed it, one sentence per reason (§6 H3); a window that ran out says its length. */
export const SHOW_OLD_REVIEW = englishT('projects.confirmReviewShowOld');
/** The card the return draws in the run's own conversation (§8 B6). */
export const SENT_BACK_BY_REVIEWER = englishT('projects.confirmReviewSentBack');
/** The fold over a question's evidence (§7 Q2). */
export const REVIEW_EVIDENCE = englishT('projects.taskEvidenceTitle');
export const ANSWERS_SENT_WITH_CONFIRM = englishT('projects.confirmReviewAnswersSent');
/** What a receipt lists the owner's answers under (§7 Q5). */
export const YOUR_ANSWERS = englishT('projects.confirmReviewYourAnswers');
export const ANSWER_NOT_SHOWN = englishT('projects.confirmReviewAnswerNotShown');
export const BEFORE_REVIEW = englishT('projects.confirmReviewBefore');
/** The card the reviewer's own conversation draws for the turn that asks it to review (§2 D7). */
export const REVIEW_REQUESTED = englishT('projects.confirmReviewRequested');
/** The card the reviewer's conversation draws for the owner's answers handed to it (§7 Q5). */
export const YOU_CONFIRMED = englishT('projects.confirmReviewYouConfirmed');
export const ANSWERS_SENT_TO_REVIEWER = englishT('projects.confirmReviewAnswersToReviewer');
export const REVIEWER_WAS_TOLD = englishT('projects.confirmReviewerWasTold');

export function reviewingSince(time: string, t: TranslateFn = englishT): string {
  return t('projects.confirmReviewSince', { time });
}

export function reviewNeedsYouLine(text: string, more: number, t: TranslateFn = englishT): string {
  return more > 0
    ? t('projects.confirmReviewNeedsYouMore', { text, count: String(more) })
    : t('projects.confirmReviewNeedsYou', { text });
}

export function reviewNothingNeedsYouLine(notChecked: number, t: TranslateFn = englishT): string {
  return t('projects.confirmReviewNothingNeedsYou', { count: String(notChecked) });
}

/** The first line under a receipt once the reviewer found problems after the confirmation (§9). */
export function problemsFoundLine(problems: number, t: TranslateFn = englishT, name: string | null = null): string {
  if (name) return t('projects.confirmReviewProblemsFoundByMember', { count: problems, name });
  return t('projects.confirmReviewProblemsFound', { count: problems });
}

export function noAnswerWithin(window: string, t: TranslateFn = englishT): string {
  return t('projects.confirmReviewNoAnswer', { window });
}

export function writtenFor(reviewed: string, now: string, t: TranslateFn = englishT): string {
  return t('projects.confirmReviewWrittenFor', { reviewed, now });
}

export function reviewDue(time: string, t: TranslateFn = englishT): string {
  return t('projects.confirmReviewDue', { time });
}

/** The session row's line while its report is with its reviewer (§5 N3). */
export function underReviewLine(reviewerTitle: string | null | undefined, t: TranslateFn = englishT): string {
  return `${t('projects.confirmReviewUnder')} · ${reviewerName(reviewerTitle, t)}`;
}

/** A review window, as `No answer within <window>.` says it: `30 min`, `2 h`, `1 h 30 min`. */
export function reviewWindowWords(seconds: number, t: TranslateFn = englishT): string {
  const minutes = Math.max(1, Math.round(seconds / 60));
  const hours = Math.floor(minutes / 60);
  const rest = minutes % 60;
  if (hours === 0) return t('projects.confirmReviewMinutes', { count: String(rest) });
  return rest === 0
    ? t('projects.confirmReviewHours', { count: String(hours) })
    : t('projects.confirmReviewHoursMinutes', { hours: String(hours), minutes: String(rest) });
}

const NOT_REVIEWED_SENTENCE = {
  REVIEWER_ENDED: 'projects.confirmNotReviewedEnded',
  REVIEWER_STOPPED: 'projects.confirmNotReviewedStopped',
  COORDINATOR_PAUSED: 'projects.confirmNotReviewedPaused',
  AUTOMATIC_OFF: 'projects.confirmNotReviewedAutomaticOff',
  NO_COORDINATOR: 'projects.confirmNotReviewedNoCoordinator',
  UNREACHABLE: 'projects.confirmNotReviewedUnreachable',
} as const satisfies Record<Exclude<OwnerConfirmationNotReviewedReason, 'TIMED_OUT'>, string>;

/** Why nobody reviewed it, then who has checked it. A reason this build does not know says the
 *  second half alone rather than a guess at the first. */
export function notReviewedNote(
  reason: OwnerConfirmationNotReviewedReason | null,
  windowSeconds: number,
  t: TranslateFn = englishT,
): string {
  const why = reason === 'TIMED_OUT'
    ? noAnswerWithin(reviewWindowWords(windowSeconds, t), t)
    : reason && NOT_REVIEWED_SENTENCE[reason] ? t(NOT_REVIEWED_SENTENCE[reason]) : '';
  return `${why}${t('projects.confirmNotReviewedTail')}`.trim();
}

function reviewerName(title: string | null | undefined, t: TranslateFn): string {
  return title?.trim() || t('projects.confirmReviewer');
}

function shortSha(sha: string | null | undefined): string | null {
  return sha ? sha.slice(0, 7) : null;
}

// ── The bar, as data ────────────────────────────────────────────────────────────────────────────

/** Where a review is drawn: on the card that asks, or under the receipt a decision left. */
export type ReviewPlace = 'CARD' | 'RECEIPT';
export type ReviewRowKind = 'CHECKED' | 'NOT_CHECKED' | 'LEFT_OPEN' | 'PROBLEM';

/**
 * One line of the bar, in the order it is drawn. STATUS is a state word with its symbol, NOTE the
 * quieter sentence under it, HEADLINE Orbit's first line, ANSWERS the place the card draws its
 * answer blocks, ROW one of the reviewer's lists (the items it stands for are `keys`), QUOTE the
 * reviewer's own sentence and FOOTER what Orbit says last.
 */
export type ReviewBarLine =
  | { kind: 'STATUS'; icon?: 'CLOCK' | 'DASH'; text: string; warn: boolean }
  | { kind: 'NOTE'; text: string }
  | { kind: 'HEADLINE'; text: string; warn: boolean }
  | { kind: 'ANSWERS'; text: '' }
  | { kind: 'ROW'; row: ReviewRowKind; label: string; text: string; keys: string[] }
  | { kind: 'QUOTE'; text: string }
  | { kind: 'FOOTER'; text: string };

export interface ReviewBar {
  /** The reviewer's name: `REVIEW · <reviewer>`. */
  reviewer: string;
  /** When the record drawn was written; null while there is none. */
  time: string | null;
  /** The commit that record was written for, first 7; null when it named none. */
  sha: string | null;
  /** Struck through: the record no longer describes what is waiting. */
  shaStruck: boolean;
  lines: ReviewBarLine[];
  /** The old review, behind `Show the old review`. */
  folded: ReviewBarLine[];
  /** The bar offers Reopen task, once the task has settled (§9 L4). */
  reopen: boolean;
}

const ROW_LABEL = {
  CHECKED: 'projects.confirmReviewChecked',
  NOT_CHECKED: 'projects.confirmReviewNotChecked',
  LEFT_OPEN: 'projects.confirmReviewLeftOpen',
  PROBLEM: 'projects.confirmReviewProblem',
} as const satisfies Record<ReviewRowKind, string>;

/** Orbit's first line, from the headline the server worked out of the reviewer's lists (§6 H2). */
export function reviewHeadlineLine(headline: ConfirmationReviewHeadline, t: TranslateFn = englishT, confirmer: string | null = null): { text: string; warn: boolean } {
  switch (headline.kind) {
    case 'NEEDS_YOU':
      return { text: reviewNeedsYouLine(headline.text, headline.more, t), warn: true };
    case 'NOTHING_NEEDS_YOU':
      return { text: reviewNothingNeedsYouLine(headline.notChecked, t), warn: false };
    case 'PROBLEMS_AFTER_CONFIRM':
      return { text: problemsFoundLine(headline.problems, t, confirmer), warn: true };
  }
}

/** A REVIEW record's own headline: the server's, unless that one is about problems found later. */
function recordHeadline(review: OwnerConfirmationReviewView): ConfirmationReviewHeadline | null {
  const record = review.review;
  if (!record) return null;
  if (review.headline && review.headline.kind !== 'PROBLEMS_AFTER_CONFIRM') return review.headline;
  const [first] = record.needsYou;
  return first
    ? { kind: 'NEEDS_YOU', text: first.text, more: record.needsYou.length - 1 }
    : { kind: 'NOTHING_NEEDS_YOU', notChecked: record.notChecked.length };
}

/** Checked / Not checked / Left open, each one row of its lines joined; a list with none, no row. */
function listRows(lists: ConfirmationReviewLists, t: TranslateFn): ReviewBarLine[] {
  const rows: Array<[ReviewRowKind, ConfirmationReviewItem[]]> = [
    ['CHECKED', lists.checked],
    ['NOT_CHECKED', lists.notChecked],
    ['LEFT_OPEN', lists.leftOpen],
  ];
  return rows.flatMap(([row, items]) => (items.length === 0
    ? []
    : [{
        kind: 'ROW' as const,
        row,
        label: t(ROW_LABEL[row]),
        text: items.map((item) => item.text).join(' · '),
        keys: items.map((item) => item.key),
      }]));
}

/** One row per problem: each is a thing to fix, not one of a list. */
function problemRows(problems: ConfirmationReviewItem[], t: TranslateFn): ReviewBarLine[] {
  return problems.map((item) => ({
    kind: 'ROW' as const,
    row: 'PROBLEM' as const,
    label: t('projects.confirmReviewProblem'),
    text: item.text,
    keys: [item.key],
  }));
}

/** The record's lines in their order: Orbit's first line, the card's answers, the lists, the quote. */
function recordLines(review: OwnerConfirmationReviewView, answers: boolean, t: TranslateFn): ReviewBarLine[] {
  const record = review.review;
  if (!record) return [];
  const headline = recordHeadline(review);
  return [
    ...(headline ? [{ kind: 'HEADLINE' as const, ...reviewHeadlineLine(headline, t) }] : []),
    ...(answers && record.needsYou.length > 0 ? [{ kind: 'ANSWERS' as const, text: '' as const }] : []),
    ...listRows(record, t),
    ...(record.judgment.trim() !== '' ? [{ kind: 'QUOTE' as const, text: record.judgment }] : []),
  ];
}

/**
 * What the bar draws for one review, where it is drawn (§6 H3, §8 B6, §9 L3). `clock` writes an
 * instant as the card writes its times; it answers null for one it cannot read.
 */
export function reviewBar(
  review: OwnerConfirmationReviewView,
  place: ReviewPlace,
  clock: (iso: string) => string | null,
  t: TranslateFn = englishT,
  confirmer: string | null = null,
): ReviewBar {
  const bar = (time: string | null, sha: string | null, lines: ReviewBarLine[], more: Partial<ReviewBar> = {}): ReviewBar => ({
    reviewer: reviewerName(review.reviewer.title, t),
    time,
    sha: shortSha(sha),
    shaStruck: false,
    lines,
    folded: [],
    reopen: false,
    ...more,
  });
  // Under a receipt, problems the reviewer found after the confirmation outrank whatever state the
  // review is in: they are what the owner has to act on, and Reopen task is how.
  if (place === 'RECEIPT' && review.problems) {
    const found = review.problems;
    return bar(clock(found.recordedAt), found.reviewedSha, [
      { kind: 'HEADLINE', text: problemsFoundLine(found.problems.length, t, confirmer), warn: true },
      ...problemRows(found.problems, t),
    ], { reopen: true });
  }
  switch (review.state) {
    case 'UNDER_REVIEW': {
      const since = clock(review.since);
      return bar(null, null, [
        { kind: 'STATUS', icon: 'CLOCK', text: since ? reviewingSince(since, t) : t('projects.confirmReviewUnder'), warn: false },
        { kind: 'NOTE', text: place === 'CARD' ? t('projects.confirmReviewWillAsk') : t('projects.confirmReviewWillShow') },
      ]);
    }
    case 'NOT_REVIEWED':
      return bar(null, null, [
        { kind: 'STATUS', icon: 'DASH', text: t('projects.confirmNotReviewed'), warn: false },
        { kind: 'NOTE', text: notReviewedNote(review.notReviewedReason, review.windowSeconds, t) },
      ]);
    case 'RETURNED': {
      const returned = review.returned;
      return bar(returned ? clock(returned.recordedAt) : null, returned?.reviewedSha ?? null, [
        { kind: 'STATUS', text: t('projects.confirmReviewReturned'), warn: false },
        ...(returned && returned.reason.trim() !== '' ? [{ kind: 'QUOTE' as const, text: returned.reason }] : []),
        ...problemRows(returned?.problems ?? [], t),
        { kind: 'FOOTER', text: t('projects.confirmReviewReturnedFooter') },
      ]);
    }
    case 'OUTDATED': {
      const record = review.review;
      const outdated = review.outdated;
      const note = outdated?.cause === 'NEWER_REPORT'
        ? t('projects.confirmReviewEarlierReport')
        : record?.reviewedSha && outdated?.branchSha
          ? writtenFor(shortSha(record.reviewedSha)!, shortSha(outdated.branchSha)!, t)
          : null;
      return bar(record ? clock(record.recordedAt) : null, record?.reviewedSha ?? null, [
        { kind: 'STATUS', text: t('projects.confirmReviewOutdated'), warn: true },
        ...(note ? [{ kind: 'NOTE' as const, text: note }] : []),
      ], { shaStruck: true, folded: recordLines(review, false, t) });
    }
    case 'REVIEWED': {
      const record = review.review;
      return bar(record ? clock(record.recordedAt) : null, record?.reviewedSha ?? null,
        recordLines(review, place === 'CARD', t));
    }
  }
}

/**
 * The review as the card draws it in the owner's language (board 04-owner-cards.html): the REVIEW
 * record's judgment and needsYou lines and options, and the PROBLEMS record's reason and problems,
 * translated index for index. Keys and option indexes stay the original's, so answers go by them.
 * `t` gives a record's translation while the card is drawn translated, undefined otherwise.
 */
export function shownConfirmationReview(
  review: OwnerConfirmationReviewView,
  t: (record: OwnerCardTranslation | undefined) => OwnerCardTranslation | undefined,
): OwnerConfirmationReviewView {
  const rt = review.review ? t(review.review.translation) : undefined;
  const pt = review.problems ? t(review.problems.translation) : undefined;
  if (!rt && !pt) return review;
  const firstAsked = rt?.needsYou?.[0]?.text;
  return {
    ...review,
    // The server's headline quotes the first needsYou line as written: it reads the translated one.
    headline: review.headline?.kind === 'NEEDS_YOU' && firstAsked ? { ...review.headline, text: firstAsked } : review.headline,
    review: review.review && rt
      ? {
          ...review.review,
          judgment: rt.judgment || review.review.judgment,
          needsYou: review.review.needsYou.map((item, i) => {
            const ti = rt.needsYou?.[i];
            if (!ti) return item;
            return {
              ...item,
              text: ti.text || item.text,
              options: item.options.map((o, j) => {
                const to = ti.options?.[j];
                if (!to) return o;
                return { ...o, label: to.label || o.label, ...(o.description !== undefined ? { description: to.description || o.description } : {}) };
              }),
            };
          }),
        }
      : review.review,
    problems: review.problems && pt
      ? {
          ...review.problems,
          reason: pt.reason || review.problems.reason,
          problems: review.problems.problems.map((item, i) => ({ ...item, text: pt.problems?.[i]?.text || item.text })),
        }
      : review.problems,
  };
}

/** Every item the bar's rows can name, by key: the review's lists and the problems of either kind. */
function itemsByKey(review: OwnerConfirmationReviewView): Map<string, ConfirmationReviewItem> {
  const record = review.review;
  const items = [
    ...(record ? [...record.checked, ...record.notChecked, ...record.needsYou, ...record.leftOpen] : []),
    ...(review.returned?.problems ?? []),
    ...(review.problems?.problems ?? []),
  ];
  return new Map(items.map((item) => [item.key, item]));
}

// ── The owner's answers (§7) ────────────────────────────────────────────────────────────────────

/** One question's answer on the card: an option's index, or the owner's own words. */
export type ReviewChoice = number | { other: string };
export type ReviewChoices = Readonly<Record<string, ReviewChoice>>;

/** One answer as the door takes it (§7 Q3). */
export interface OwnerAnswerBody {
  key: string;
  option?: number;
  text?: string;
}

/** The questions the card asks: those of a review it draws as REVIEWED. An outdated review's old
 *  questions are not answerable (§6 H3), and nothing else has any. */
export function reviewQuestions(review: OwnerConfirmationReviewView | null | undefined): ConfirmationNeedsYouItem[] {
  return review?.state === 'REVIEWED' ? review.review?.needsYou ?? [] : [];
}

/** What a question is answered with now: the owner's choice, or its recommendation untouched. */
export function reviewChoiceOf(item: ConfirmationNeedsYouItem, choices: ReviewChoices): ReviewChoice {
  return choices[item.key] ?? item.recommendedOption;
}

/**
 * What a confirmation from the card says about the review it drew (§7 Q3): the record it showed
 * (null when it showed none) and an answer to each of that record's questions.
 */
export function reviewAnswered(
  review: OwnerConfirmationReviewView | null | undefined,
  choices: ReviewChoices,
): { reviewRecordId: string | null; answers: OwnerAnswerBody[] } {
  if (!review || (review.state !== 'REVIEWED' && review.state !== 'OUTDATED')) {
    return { reviewRecordId: null, answers: [] };
  }
  return {
    reviewRecordId: review.review?.recordId ?? null,
    answers: reviewQuestions(review).map((item) => {
      const choice = reviewChoiceOf(item, choices);
      return typeof choice === 'number' ? { key: item.key, option: choice } : { key: item.key, text: choice.other.trim() };
    }),
  };
}

/** Whether every question has an answer the door would take: an Other with no words has none, and
 *  Confirm done is disabled while one stands (§6 H4). */
export function reviewAnswersComplete(
  review: OwnerConfirmationReviewView | null | undefined,
  choices: ReviewChoices,
): boolean {
  return reviewQuestions(review).every((item) => {
    const choice = reviewChoiceOf(item, choices);
    return typeof choice === 'number' || choice.other.trim() !== '';
  });
}

/** A decision as its receipt reads it here. */
export interface ReviewedDecision {
  decidedAt: string;
  /** The person who decided. Absent on servers that predate the field. */
  decidedById?: string | null;
  review?: OwnerConfirmationReviewView | null;
  answers?: OwnerConfirmationAnswer[];
}

/** The receipt's `Your answers`: each question, then what was chosen or said (§7 Q5). */
export function ownerAnswerLines(decided: ReviewedDecision): Array<{ text: string; notShown: boolean }> {
  const questions = new Map((decided.review?.review?.needsYou ?? []).map((item) => [item.key, item]));
  return (decided.answers ?? []).map((answer) => {
    const question = questions.get(answer.key);
    const said = answer.option !== null && answer.option !== undefined
      ? question?.options[answer.option]?.label ?? String(answer.option + 1)
      : answer.text ?? '';
    return { text: `${question?.text ?? answer.key} — ${said}`, notShown: answer.source === 'NOT_SHOWN' };
  });
}

/** Whether the review's first record came in after the decision: `Before the review came in`. */
export function reviewCameInAfter(decided: ReviewedDecision): boolean {
  const review = decided.review;
  if (!review) return false;
  const moments = [review.review?.recordedAt, review.returned?.recordedAt, review.problems?.recordedAt]
    .flatMap((at) => (at ? [Date.parse(at)] : []))
    .filter((at) => !Number.isNaN(at));
  if (moments.length === 0) return false;
  return Math.min(...moments) > Date.parse(decided.decidedAt);
}

// ── The bar, drawn ──────────────────────────────────────────────────────────────────────────────

/**
 * The review bar: in the card between what the agent said and If you confirm, and under a receipt.
 * On the card it carries the answer blocks for the reviewer's questions; under a receipt it offers
 * `reopen`, the control for Reopen task, once the reviewer found problems after the confirmation.
 */
export function OwnerConfirmationReviewBar({
  review,
  place,
  choices = {},
  onChoose,
  reopen,
  confirmer,
}: {
  review: OwnerConfirmationReviewView;
  place: ReviewPlace;
  choices?: ReviewChoices;
  onChoose?: (key: string, choice: ReviewChoice) => void;
  /** Drawn when the bar offers Reopen task; the host decides whether the task can be reopened. */
  reopen?: ReactNode;
  /** Under a receipt in a team, the member who confirmed; null where that was the reader. */
  confirmer?: string | null;
}): JSX.Element {
  const { t, resolved } = useLocale();
  const bar = reviewBar(review, place, (iso) => decisionReceiptTime(iso, undefined, dateLocales(resolved)), t, confirmer);
  const items = itemsByKey(review);
  const [oldOpen, setOldOpen] = useState(false);
  const draw = (line: ReviewBarLine, index: number): ReactNode => (
    <ReviewLine
      key={`${line.kind}:${index}`}
      line={line}
      items={items}
      questions={reviewQuestions(review)}
      recordId={review.review?.recordId ?? review.reviewId}
      choices={choices}
      onChoose={onChoose}
    />
  );
  return (
    <div className="owner-confirmation-review" data-review-state={review.state}>
      <div className="owner-confirmation-review-head">
        <span className="owner-confirmation-review-who">
          <span className="owner-confirmation-key">{`${t('projects.confirmReviewHeading')} · `}</span>
          <Tooltip content={bar.reviewer} truncatedOnly>
            <span className="owner-confirmation-review-name">{bar.reviewer}</span>
          </Tooltip>
          {bar.time ? <span className="owner-confirmation-key">{` · ${bar.time}`}</span> : null}
        </span>
        {bar.sha ? (
          <span className={`owner-confirmation-review-sha${bar.shaStruck ? ' is-struck' : ''}`}>{bar.sha}</span>
        ) : null}
      </div>
      {bar.lines.map(draw)}
      {bar.folded.length > 0 ? (
        <>
          <button
            type="button"
            className="decision-ask-toggle owner-confirmation-review-old"
            aria-expanded={oldOpen}
            onClick={() => setOldOpen(!oldOpen)}
          >
            {t('projects.confirmReviewShowOld')}
            {oldOpen ? <DownOutlined /> : <RightOutlined />}
          </button>
          {oldOpen ? <div className="owner-confirmation-review-old-body">{bar.folded.map(draw)}</div> : null}
        </>
      ) : null}
      {bar.reopen && reopen ? <div className="owner-confirmation-review-reopen">{reopen}</div> : null}
    </div>
  );
}

function ReviewLine({
  line,
  items,
  questions,
  recordId,
  choices,
  onChoose,
}: {
  line: ReviewBarLine;
  items: Map<string, ConfirmationReviewItem>;
  questions: ConfirmationNeedsYouItem[];
  recordId: string;
  choices: ReviewChoices;
  onChoose?: (key: string, choice: ReviewChoice) => void;
}): JSX.Element | null {
  switch (line.kind) {
    case 'STATUS':
      return (
        <div className={`owner-confirmation-review-status${line.warn ? ' is-warn' : ''}`}>
          {line.icon === 'CLOCK' ? <ClockCircleOutlined /> : line.icon === 'DASH' ? <MinusCircleOutlined /> : null}
          <span>{line.text}</span>
        </div>
      );
    case 'NOTE':
      return <div className="owner-confirmation-review-note">{line.text}</div>;
    case 'HEADLINE':
      return (
        <Tooltip content={line.text} truncatedOnly>
          <div className={`owner-confirmation-review-headline${line.warn ? ' is-warn' : ''}`}>
            {line.text}
          </div>
        </Tooltip>
      );
    case 'ANSWERS':
      return onChoose ? (
        <ReviewAnswerBlocks questions={questions} recordId={recordId} choices={choices} onChoose={onChoose} />
      ) : null;
    case 'ROW':
      return <ReviewRow line={line} items={line.keys.flatMap((key) => items.get(key) ?? [])} />;
    case 'QUOTE':
      return <div className="owner-confirmation-review-quote">{`“${line.text}”`}</div>;
    case 'FOOTER':
      return <div className="owner-confirmation-review-note">{line.text}</div>;
  }
}

/** One of the reviewer's lists: its lines joined, two lines at most, opening in place to each line
 *  with what it rests on (§6 H3). */
function ReviewRow({
  line,
  items,
}: {
  line: Extract<ReviewBarLine, { kind: 'ROW' }>;
  items: ConfirmationReviewItem[];
}): JSX.Element {
  const [open, setOpen] = useState(false);
  const toggle = (): void => setOpen(!open);
  return (
    <div
      className={`owner-confirmation-review-row is-${line.row.toLowerCase().replace('_', '-')}`}
      data-row-focus=""
      role="button"
      tabIndex={0}
      aria-expanded={open}
      onClick={toggle}
      onKeyDown={(event) => {
        if (event.key !== 'Enter' && event.key !== ' ') return;
        event.preventDefault();
        toggle();
      }}
    >
      <span className="owner-confirmation-review-row-label">{line.label}</span>
      {open ? (
        <ul className="owner-confirmation-review-items">
          {items.map((item) => (
            <li key={item.key}>
              <div>{item.text}</div>
              {item.whyNotProven ? <div className="owner-confirmation-review-why">{item.whyNotProven}</div> : null}
              {item.coordinatorChecked ? (
                <div className="owner-confirmation-review-why">{item.coordinatorChecked}</div>
              ) : null}
              {(item.evidenceRefs ?? []).map((ref) => (
                <div key={ref} className="owner-confirmation-review-ref">{ref}</div>
              ))}
            </li>
          ))}
        </ul>
      ) : (
        <span className="owner-confirmation-review-row-text">{line.text}</span>
      )}
    </div>
  );
}

/**
 * One block per question only the owner can decide (§7 Q2): its options with the recommendation
 * chosen and marked, then a row for the owner's own words. The first question's words are the bar's
 * first line already, so its block starts at its options. The answers ride with Confirm done.
 */
function ReviewAnswerBlocks({
  questions,
  recordId,
  choices,
  onChoose,
}: {
  questions: ConfirmationNeedsYouItem[];
  recordId: string;
  choices: ReviewChoices;
  onChoose: (key: string, choice: ReviewChoice) => void;
}): JSX.Element {
  const { t } = useLocale();
  return (
    <div className="owner-confirmation-review-answers">
      {questions.map((item, index) => {
        const choice = reviewChoiceOf(item, choices);
        const name = `review-${recordId}-${item.key}`;
        return (
          <div key={item.key} className="owner-confirmation-review-question">
            {index > 0 ? <div className="owner-confirmation-review-question-text">{item.text}</div> : null}
            <ReviewEvidence refs={item.evidenceRefs ?? []} />
            {item.options.map((option, optionIndex) => (
              <label
                key={`${optionIndex}-${option.label}`}
                className={`coordinator-question-option${choice === optionIndex ? ' is-chosen' : ''}`}
              >
                <input
                  type="radio"
                  name={name}
                  checked={choice === optionIndex}
                  onChange={() => onChoose(item.key, optionIndex)}
                />
                <span className="coordinator-question-option-text">
                  {option.label}
                  {optionIndex === item.recommendedOption ? (
                    <span className="coordinator-question-recommended">{t('sessions.ownerRequestRecommended')}</span>
                  ) : null}
                  {option.description ? (
                    <span className="coordinator-question-option-why">{option.description}</span>
                  ) : null}
                </span>
              </label>
            ))}
            <label className={`coordinator-question-option${typeof choice === 'number' ? '' : ' is-chosen'}`}>
              <input
                type="radio"
                name={name}
                checked={typeof choice !== 'number'}
                onChange={() => onChoose(item.key, { other: typeof choice === 'number' ? '' : choice.other })}
              />
              <span className="coordinator-question-option-text">{t('sessions.approvalCoordinatorOther')}</span>
            </label>
            {typeof choice === 'number' ? null : (
              <Textarea
                className="coordinator-question-free"
                value={choice.other}
                maxLength={2000}
                autoSize={{ minRows: 2, maxRows: 8 }}
                aria-label={item.text}
                onChange={(event) => onChoose(item.key, { other: event.target.value })}
              />
            )}
          </div>
        );
      })}
      <div className="owner-confirmation-review-note">{t('projects.confirmReviewAnswersSent')}</div>
    </div>
  );
}

/** A question's evidence, folded under it. */
function ReviewEvidence({ refs }: { refs: string[] }): JSX.Element | null {
  const { t } = useLocale();
  const [open, setOpen] = useState(false);
  if (refs.length === 0) return null;
  return (
    <div className="owner-confirmation-review-evidence">
      <button type="button" className="decision-ask-toggle" aria-expanded={open} onClick={() => setOpen(!open)}>
        {t('projects.taskEvidenceTitle')}
        {open ? <DownOutlined /> : <RightOutlined />}
      </button>
      {open ? refs.map((ref) => <div key={ref} className="owner-confirmation-review-ref">{ref}</div>) : null}
    </div>
  );
}

/** The receipt's `Your answers`, when the decision recorded any (§7 Q5, §9 L3). */
export function OwnerAnswers({ decided }: { decided: ReviewedDecision }): JSX.Element | null {
  const { t } = useLocale();
  const name = useDecidedBy()(decided.decidedById);
  const lines = ownerAnswerLines(decided);
  if (lines.length === 0) return null;
  return (
    <div className="owner-confirmation-answers">
      <div className="owner-confirmation-answers-head">{name ? t('projects.confirmReviewMemberAnswers', { name }) : t('projects.confirmReviewYourAnswers')}</div>
      {lines.map((line, index) => (
        <div key={index} className="owner-confirmation-answer">
          <div>{line.text}</div>
          {line.notShown ? <div className="owner-confirmation-review-note">{name ? t('projects.confirmReviewAnswerNotShownToMember', { name }) : t('projects.confirmReviewAnswerNotShown')}</div> : null}
        </div>
      ))}
    </div>
  );
}
