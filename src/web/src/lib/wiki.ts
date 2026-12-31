/**
 * The Wiki's vocabulary and its derivations: every English sentence its pages say, and every reading
 * of the wire types they say it about.
 *
 * ONE PLACE FOR THE WORDS, because the same vocabulary is used on four surfaces — the list rows, the
 * entry drawer, the Review cards and the home page's cards — and the design's own rule is that a word
 * means one thing everywhere (`docs/wiki-design.md` §12.1, effect 4). `Change`/`Changed` is the
 * anchor's word and never a change's; `Amend` covers an amend and a supersede; `Superseded` is a
 * normal ending for a decision, not a failure. OrbitKit draws the same sentences from
 * `WikiCopy` and the two are held together by a copy-parity test, so a literal written inside a
 * component here would be a sentence iOS cannot see.
 *
 * WHAT THE TYPES ARE. `@orbit/shared` is the authority for the entry, the changeset and the space —
 * those are the write door's own shapes. The four reads T8's pages added (`wiki_topic`,
 * the timeline, the usage window) are declared here, beside the page that reads every field of them,
 * which is how `ProjectOpenItemsView` and `CoordinatorStatus` are declared for their own pages.
 */
import {
  KIND_SPECS,
  WIKI_ENTRY_KINDS,
  WIKI_KINDS,
  WIKI_REJECT_REASON_LABELS,
  WIKI_REJECT_REASONS,
  type WikiChangeset,
  type WikiChangesetOp,
  type WikiDecideAction,
  type WikiEntry,
  type WikiEntryAppliedBy,
  type WikiEntryKind,
  type WikiEntryRevision,
  type WikiKind,
  type WikiOpDecision,
  type WikiRejectReason,
  type WikiReviewMode,
  type WikiSource,
  type WikiSpace,
  type WikiTrust,
} from '@orbit/shared';
import { ApiError } from '../api';
import { encodeId } from './idCodec';
import { currentTranslator, englishTranslator, type Translator } from './localeState';
import { DECIDED_BY_READER, type DecidedBy } from './teamAccount';

type WikiT = Translator['t'];
const enT: WikiT = englishTranslator.t;
const activeT = (): WikiT => currentTranslator().t;

export type {
  WikiAnchor,
  WikiChangeset,
  WikiChangesetOp,
  WikiEntry,
  WikiEntryKind,
  WikiKind,
  WikiSpace,
  WikiSource,
  WikiTrust,
} from '@orbit/shared';

// ── The reads this task added ───────────────────────────────────────────────────────────────────

/** `GET /api/wiki/spaces/:id/topics/:slug` — one topic's page. */
export interface WikiTopicView {
  slug: string;
  /** The name the space declared, or the slug read as words. */
  title: string;
  description: string | null;
  /** Whether the name is the owner's or the slug's. See `WIKI_TOPIC_NAME_DERIVED`. */
  declared: boolean;
  entryCount: number;
  entries: WikiEntry[];
}

/** One change in a space's timeline. `op` and `decision` are the contract's own words. */
export interface WikiTimelineItem {
  opId: string;
  op: string;
  decision: string;
  origin: string;
  at: string;
  entryId: string | null;
  title: string | null;
  kind: string | null;
  status: string | null;
  trust: string | null;
  supersededById: string | null;
  supersededByTitle: string | null;
  reason: string | null;
  /** The review mode that applied the op at once, or null when the owner or the effect policy did. */
  appliedByMode?: 'tiered' | 'automatic' | null;
  /** The person who wrote the revision the op made; null for an op accepted as it was proposed, which keeps nobody. */
  authorUserId?: string | null;
  /** An op the mode applied that is also waiting in Review as a spot check. */
  spotCheck?: boolean;
  /** The changeset the op came in (contract `reviewModes.run.timeline`)… */
  changesetId?: string | null;
  /** …and the review mode that applied any op of it: not null makes it a run, one row of Recently changed. */
  changesetAppliedByMode?: 'tiered' | 'automatic' | null;
}

export interface WikiTimeline {
  items: WikiTimelineItem[];
}

/** One entry's use in the window, as the space's usage read aggregates it. */
export interface WikiUsageEntry {
  entryId: string;
  title: string | null;
  total: number;
  pushed: number;
  searched: number;
  fetched: number;
}

/** `GET /api/wiki/spaces/:id?include=usage` — the rolling window the home page's usage block reads. */
export interface WikiUsage {
  days: number;
  /** Distinct sessions an entry was pushed to — a session shown five entries is still one session. */
  sessionsPushed: number;
  searches: number;
  gets: number;
  entries: WikiUsageEntry[];
}

/** A space with the usage window folded in, which is what the home page reads. */
export interface WikiSpaceWithUsage extends WikiSpace {
  usage?: WikiUsage;
}

/** A space as the list read answers it: the document, plus the proposals waiting in Review. */
export interface WikiSpaceRow extends WikiSpace {
  pendingOps: number;
  /** Its open challenges that are maintenance's and not in `pendingOps`; absent from an older server. */
  maintenanceChallenges?: number;
}

/** One row of `GET /api/wiki/entries/:id?include=exposure`: a session an entry was shown to. */
export interface WikiExposureRow {
  sessionId: string | null;
  entryId: string;
  revision: number;
  channel: string;
  at: string;
}

/**
 * One entry with everything the drawer draws, as `?include=sources,history,exposure` answers it — and
 * where its current revision came from (`WikiEntryAppliedBy`), which the user door always adds.
 */
export interface WikiEntryDetail extends WikiEntry, Partial<WikiEntryAppliedBy> {
  sources?: WikiSource[];
  history?: Array<
    Pick<
      WikiEntryRevision,
      | 'id'
      | 'entryId'
      | 'revision'
      | 'title'
      | 'summary'
      | 'fields'
      | 'topics'
      | 'aliases'
      | 'anchors'
      | 'contentSha256'
      | 'authorKind'
      | 'authorUserId'
      | 'authorSessionId'
      | 'authorToolCallId'
      | 'changesetOpId'
      | 'createdAt'
    >
  >;
  exposure?: WikiExposureRow[];
}

// ── Whether this account has the wiki ───────────────────────────────────────────────────────────

/**
 * The refusal every wiki route answers an account the server has not switched the wiki on for — the
 * apiserver's ORBIT_WIKI (`off`, or a `canary` that does not list the account), contract `refusals`.
 */
export const WIKI_DISABLED = 'WIKI_DISABLED';

/** Whether an error is that answer: a 404 carrying WIKI_DISABLED, which says the wiki is off, not that it failed. */
export function isWikiDisabled(error: unknown): boolean {
  return error instanceof ApiError && error.status === 404 && error.code === WIKI_DISABLED;
}

/**
 * Whether the wiki's entry points are drawn at all — the sidebar's Wiki and ⌘K's Wiki group —
 * read off the owner's spaces (`wikiSpacesQuery`, whose `null` is the server's WIKI_DISABLED).
 *
 * Drawn once that read has answered anything but WIKI_DISABLED, and when it failed for any other
 * reason: a read that failed is not the server saying there is no wiki. Not while it is still on its
 * way, so an account the wiki is off for is never offered an entry to press — one appearing a moment
 * late is the gentler of the two.
 */
export function wikiShown(spaces: { data?: unknown; isError: boolean }): boolean {
  return spaces.data !== undefined ? spaces.data !== null : spaces.isError;
}

// ── Routes ──────────────────────────────────────────────────────────────────────────────────────

/** A space is addressed by its slug — `/wiki/orbit` reads as the codebase it is. */
export const WIKI_PATH = '/wiki';
export const wikiHomePath = (): string => WIKI_PATH;
export const wikiSpacePath = (spaceSlug: string): string => `${WIKI_PATH}/${spaceSlug}`;
export const wikiTopicPath = (spaceSlug: string, topicSlug: string): string =>
  `${WIKI_PATH}/${spaceSlug}/t/${topicSlug}`;
export const wikiEntryPath = (spaceSlug: string, entryId: string): string =>
  `${WIKI_PATH}/${spaceSlug}/e/${encodeId(entryId)}`;
/** The space's Activity page (design §12.3.2): what used to stand on the home besides its content. */
export const wikiActivityPath = (spaceSlug: string): string => `${WIKI_PATH}/${spaceSlug}/activity`;

// ── The words ───────────────────────────────────────────────────────────────────────────────────

export const WIKI_TITLE = enT('wiki.title');
export const WIKI_SEARCH_PLACEHOLDER = enT('wiki.searchPlaceholder');
export const WIKI_REVIEW_TITLE = enT('wiki.reviewTitle');

/** The proposals waiting in Review: Activity's first banner, and the home's phone banner. */
export const wikiProposalsToReview = (count: number, t: WikiT = activeT()): string =>
  t('wiki.proposalsToReview', { count });

/**
 * The Activity page and the number waiting on the owner (design §12.3.2–§12.3.4, §12.3.7). The number is
 * every space's proposals and the things each plan waits on the owner for (`wikiWaiting`); the sidebar's
 * Wiki row and the head's Activity badge show it, and say it the way the Projects row says its own.
 */
export const WIKI_ACTIVITY = enT('wiki.activity');
export const wikiWaitingOnYou = (count: number, t: WikiT = activeT()): string =>
  t('wiki.waitingOnYou', { count: String(count) });
/** Beside Recently changed: how many of its rows came after the reader last looked. */
export const wikiNewSinceLastLooked = (count: number, t: WikiT = activeT()): string =>
  t('wiki.newSinceLastLooked', { count: String(count) });
/** After a space's name in the picker, what waits on the owner in it: `wikova · 2 waiting`. */
export const wikiSpaceWaiting = (count: number, t: WikiT = activeT()): string =>
  t('wiki.spaceWaiting', { count: String(count) });
/**
 * Under the spaces of the native picker, the way into Wiki settings (design §12.3.4, mock 31 ④). The web's
 * select has no such item; the word is kept here with the others so OrbitKit's `WikiCopy` says the same.
 */
export const WIKI_MANAGE_SPACES = enT('wiki.manageSpaces');
/** The same count under Review's own title. */
export const wikiProposalsFrom = (count: number, sessions: number, t: WikiT = activeT()): string =>
  t('wiki.proposalsFrom', {
    proposals: t('wiki.proposalCount', { count }),
    sessions: t('wiki.sessionCount', { count: sessions }),
  });
export const wikiOldest = (when: string, t: WikiT = activeT()): string => t('wiki.oldest', { when });
/** A pending op expires 14 days after it was written; Review says when. */
export const WIKI_PENDING_EXPIRES = (when: string, t: WikiT = activeT()): string => t('wiki.pendingExpires', { when });

// The bands' titles: Principles is the home's (design §12.3.1), the other three Activity's, in the order
// both clients draw them.
export const WIKI_PRINCIPLES = enT('wiki.principles');
export const WIKI_RECENT_DECISIONS = enT('wiki.recentDecisions');
export const WIKI_RECENTLY_CHANGED = enT('wiki.recentlyChanged');
export const WIKI_AGENTS_USED = enT('wiki.agentsUsed');
export const WIKI_ALL_DECISIONS = enT('wiki.allDecisions');
/** After the home's first principles, the rest of them (mock 31 ③): `All 6 ›`. */
export const wikiAllPrinciples = (count: number, t: WikiT = activeT()): string =>
  t('wiki.allPrinciples', { count: String(count) });

/** A principle's day at the end of its row on the home (mock 31 ③): `9/6`, in the reader's time zone. */
export function wikiShortDay(iso: string): string | null {
  const at = new Date(iso);
  if (!Number.isFinite(at.getTime())) return null;
  return `${at.getMonth() + 1}/${at.getDate()}`;
}

export const WIKI_PRINCIPLES_HINT = enT('wiki.principlesHint');
export const WIKI_TOPICS_HINT = enT('wiki.topicsHint');
export const WIKI_RECENT_DECISIONS_HINT = enT('wiki.recentDecisionsHint');
export const WIKI_AGENTS_USED_HINT = enT('wiki.agentsUsedHint');
export const WIKI_MOST_USED = enT('wiki.mostUsed');

/** The status line under the title: what the space holds, and how fresh its anchors are. */
export const WIKI_ENTRY_NOUN = (count: number, t: WikiT = activeT()): string => t('wiki.entryNoun', { count });
export const WIKI_TO_REVIEW = enT('wiki.toReview');
export const wikiAnchorsVerified = (ref: string, ago: string, t: WikiT = activeT()): string =>
  ago ? t('wiki.anchorsVerifiedAgo', { ref, ago }) : t('wiki.anchorsVerified', { ref });

/** The two states a page can be in before it has anything to draw. */
export const WIKI_NO_SPACES = enT('wiki.noSpaces');
export const WIKI_NO_SUCH_SPACE = enT('wiki.noSuchSpace');
/** What the Wiki's own page says to an account the server has not switched the wiki on for. */
export const WIKI_DISABLED_NOTE = enT('wiki.disabledNote');
export const WIKI_SPACE_PICKER_HINT = enT('wiki.spacePickerHint');

/** The two numbers of the usage block, and the bar rows under them. */
export const WIKI_SESSIONS_RECEIVED = enT('wiki.sessionsReceived');
export const WIKI_SEARCHES = enT('wiki.searches');

/** The topic page. */
export const WIKI_ENTRIES_LABEL = enT('wiki.entriesLabel');
export const WIKI_GROUP_PRINCIPLES = enT('wiki.groupPrinciples');
export const WIKI_GROUP_DECISIONS = enT('wiki.groupDecisions');
export const WIKI_GROUP_PITFALLS = enT('wiki.groupPitfalls');
export const WIKI_GROUP_RECIPES = enT('wiki.groupRecipes');
export const WIKI_GROUP_CONCEPTS = enT('wiki.groupConcepts');
export const WIKI_GROUP_NOTES: Record<WikiKind, string> = {
  principle: enT('wiki.groupNotePrinciples'),
  convention: enT('wiki.groupNotePrinciples'),
  decision: enT('wiki.groupNoteDecisions'),
  pitfall: enT('wiki.groupNotePitfalls'),
  recipe: enT('wiki.groupNoteRecipes'),
  concept: enT('wiki.groupNoteConcepts'),
};
export const wikiShowMore = (count: number, t: WikiT = activeT()): string => t('wiki.showMore', { count: String(count) });
export const WIKI_SHOW_LESS = enT('wiki.showLess');
export const WIKI_TOPIC_TITLE_FALLBACK = enT('wiki.topicTitleFallback');
export const WIKI_TOPIC_MISSING = enT('wiki.topicMissing');
/** The amber line under a row whose anchor moved: why it is held back until somebody re-checks it. */
export const WIKI_WARN_ANCHOR_CHANGED = enT('wiki.warnAnchorChanged');
export const WIKI_COL_CONFIRMED_BY = enT('wiki.colConfirmedBy');
export const WIKI_COL_ANCHOR = enT('wiki.colAnchor');
export const WIKI_COL_THIS_WEEK = enT('wiki.colThisWeek');
export const wikiUsedThisWeek = (count: number, t: WikiT = activeT()): string =>
  t('wiki.usedThisWeek', { count: String(count) });
export const wikiChangedSinceLastVisit = (count: number, t: WikiT = activeT()): string =>
  t('wiki.changedSinceLastVisit', { count: String(count) });
export const WIKI_SUPERSEDED_BY = enT('wiki.supersededBy');
export const WIKI_NO_LONGER_PUSHED = enT('wiki.noLongerPushed');

/**
 * The topic's name, when the space never declared one: phase 1 writes no `wiki_topic` row, so the
 * slug is the only name in play. The server sends `declared` so a page can say which it got — this is
 * the sentence the drawer's kind line leaves out, not something to apologise for on screen.
 */
export const WIKI_TOPIC_NAME_DERIVED = enT('wiki.topicNameDerived');

/** The entry drawer's sections, in the order both clients draw them. */
export const WIKI_SECTION_DETAILS = enT('wiki.sectionDetails');
export const WIKI_SECTION_SOURCES = enT('wiki.sectionSources');
export const WIKI_SECTION_ANCHORS = enT('wiki.sectionAnchors');
export const WIKI_SECTION_USED = enT('wiki.sectionUsed');
export const WIKI_SECTION_HISTORY = enT('wiki.sectionHistory');
export const WIKI_ANCHORS_NOTE = enT('wiki.anchorsNote');
/** Beside a code anchor learned when no code could be read, until its first check (contract `anchorRules.deferred`). */
export const WIKI_ANCHOR_DEFERRED = enT('wiki.anchorDeferred');
export const wikiPushedTo = (sessions: number, fetched: number, t: WikiT = activeT()): string =>
  t('wiki.pushedTo', { count: sessions, fetched: String(fetched) });
export const WIKI_NO_USE_YET = enT('wiki.noUseYet');

/** The drawer's actions. Retire is the one that takes an entry away from agents. */
export const WIKI_ACTION_EDIT = enT('wiki.actionEdit');
export const WIKI_ACTION_SUPERSEDE = enT('wiki.actionSupersede');
export const WIKI_ACTION_RETIRE = enT('wiki.actionRetire');
export const WIKI_ACTION_COPY_LINK = enT('wiki.actionCopyLink');
export const WIKI_ACTION_OPEN = enT('wiki.actionOpen');
export const WIKI_LINK_COPIED = enT('wiki.linkCopied');

/** The history feed's words, by who wrote the revision. */
/** The tick a source wears when the server found its quote in the record it cites. */
export const WIKI_QUOTE_VERIFIED = enT('wiki.quoteVerified');
/** And what it says when the quote was kept but could not be checked. */
export const WIKI_QUOTE_UNVERIFIED = enT('wiki.quoteUnverified');

export const WIKI_HISTORY_PROPOSED_BY = enT('wiki.historyProposedBy');
export const WIKI_HISTORY_CONFIRMED_BY = enT('wiki.historyConfirmedBy');
export const WIKI_HISTORY_MAINTENANCE = enT('wiki.historyMaintenance');
export const WIKI_HISTORY_SYSTEM = enT('wiki.historySystem');
export const wikiRevision = (revision: number, t: WikiT = activeT()): string =>
  t('wiki.revision', { number: String(revision) });
export const wikiCompareWith = (revision: number, t: WikiT = activeT()): string =>
  t('wiki.compareWith', { number: String(revision) });

/** Review. */
export const WIKI_REVIEW_ACCEPT = enT('wiki.reviewAccept');
export const WIKI_REVIEW_EDIT = enT('wiki.reviewEdit');
export const WIKI_REVIEW_REJECT = enT('wiki.reviewReject');
export const WIKI_REVIEW_KEEP = enT('wiki.reviewKeep');
export const WIKI_REVIEW_RETIRE = enT('wiki.reviewRetire');
/** What the toast says once a Review answer lands: the outcome, in the words of the answer and the
 *  card it was given on, with the entry's title on the line under it. Keep on a retire card is a
 *  rejection on the wire, but the owner kept the entry, so it says Kept; a bare "Decided" said
 *  neither what was decided nor about what. */
export const WIKI_DECIDED_ACCEPTED = enT('wiki.decidedAccepted');
export const WIKI_DECIDED_EDITED = enT('wiki.decidedEdited');
export const WIKI_DECIDED_REJECTED = enT('wiki.decidedRejected');
export const WIKI_DECIDED_RETIRED = enT('wiki.decidedRetired');
export const WIKI_DECIDED_KEPT = enT('wiki.decidedKept');
export const WIKI_DECIDED_AMENDED = enT('wiki.decidedAmended');
/** A challenge's question answered: the answer goes back to maintenance, which continues from what it found. */
export const WIKI_DECIDED_ANSWERED = enT('wiki.decidedAnswered');
export function wikiDecidedToast(op: string, action: WikiDecideAction, t: WikiT = activeT()): string {
  switch (action) {
    case 'edit':
      return t('wiki.decidedEdited');
    case 'reconfirm':
      // A challenge's Keep: the toast says the button's word, so a press meant as Retire reads as what it did.
      return t('wiki.decidedKept');
    case 'amend':
      return t('wiki.decidedAmended');
    case 'retire':
      return t('wiki.decidedRetired');
    case 'reject':
      return op === 'retire' ? t('wiki.decidedKept') : t('wiki.decidedRejected');
    case 'accept':
      return op === 'retire' ? t('wiki.decidedRetired') : t('wiki.decidedAccepted');
    case 'answer':
      return t('wiki.decidedAnswered');
  }
}
/** The space's settings, once written. */
export const WIKI_SETTINGS_SAVED = enT('wiki.settingsSaved');
/** A Review answer the server refused: what failed, with its reason on the line under it. */
export const WIKI_DECIDE_FAILED = enT('wiki.decideFailed');
/** A Review answer the server recorded without applying it (`wikiDecisionRefusal`): the reason said
 *  under WIKI_DECIDE_FAILED, never the answer's own word. Android's sentences, and OrbitKit's. */
export const WIKI_DECIDE_CONFLICT = enT('wiki.decideConflict');
export const WIKI_DECIDE_INACTIVE = enT('wiki.decideInactive');
export const WIKI_DECIDE_WITHDRAWN = enT('wiki.decideWithdrawn');
/** What the server recorded for the op a decide answered: the answer is the changeset, every op with
 *  its `decision`. Null when the answer does not hold the op. */
export function wikiRecordedDecision(answer: WikiChangeset | null | undefined, opId: string): WikiOpDecision | null {
  return answer?.ops?.find((one) => one.id === opId)?.decision ?? null;
}
/**
 * A decide the server answered 200 but recorded as applying nothing, as the reason to say in place of
 * the answer's toast; null when the answer did what was asked. `conflict` is an amend, supersede or
 * retire whose entry moved past the revision it was written against — or, for a challenge, an entry no
 * longer active — and `withdrawn` a proposal that went with its entry. Except a challenge's Retire: the
 * retire takes every op still waiting on the entry with it, the challenge it answers included, so
 * `withdrawn` there is the answer done.
 */
export function wikiDecisionRefusal(decision: WikiOpDecision | null, op: string, action: WikiDecideAction, t: WikiT = activeT()): string | null {
  switch (decision) {
    case 'conflict':
      return op === 'challenge' ? t('wiki.decideInactive') : t('wiki.decideConflict');
    case 'withdrawn':
      return op === 'challenge' && action === 'retire' ? null : t('wiki.decideWithdrawn');
    default:
      return null;
  }
}
export const WIKI_ACCEPT_NOTE = enT('wiki.acceptNote');
/**
 * A spot check (contract `reviewModes.spotChecks`): an add or an amend the space's review mode already applied,
 * drawn into Review for the owner to check. Its effect stands until they answer, and stays if they never do.
 * Reject undoes it (`spotChecks.answers.reject`): an add's entry is taken out, an amend's put back as it was.
 */
export const WIKI_SPOT_CHECK_LABEL = enT('wiki.spotCheckLabel');
export const wikiSpotCheckNote = (op: string, t: WikiT = activeT()): string =>
  op === 'amend' ? t('wiki.spotCheckNoteAmend') : t('wiki.spotCheckNoteAdd');
export const WIKI_WEB_DERIVED_NOTE = enT('wiki.webDerivedNote');
export const WIKI_REJECT_REASON_FOOT = enT('wiki.rejectReasonFoot');
export const WIKI_SIMILAR_NONE = enT('wiki.similarNone');
export const wikiComparedWith = (count: number, t: WikiT = activeT()): string =>
  t('wiki.comparedWith', { count: String(count) });
export const WIKI_SIMILAR_ENTRIES = enT('wiki.similarEntries');
export const WIKI_AFTER_RETIRE = enT('wiki.afterRetire');
/** Retire…'s dialog, on an entry's page and on a challenge's card: what retiring does. */
export const WIKI_RETIRE_NOTE = enT('wiki.retireNote');
export const WIKI_RETIRE_REASON_PLACEHOLDER = enT('wiki.reasonPlaceholder');
export const WIKI_WEB_DERIVED = enT('wiki.webDerived');
/**
 * What the amber warning says. No page count: how many pages a session read is not on the wire — the
 * op carries the FACT that it is web-derived (`tainted`), not a tally — and a number invented here
 * would be the one thing on the card a reader could not check.
 */
export const WIKI_WEB_DERIVED_WARNING = enT('wiki.webDerivedWarning');
export const wikiWebDerivedWarning = (t: WikiT = activeT()): string => t('wiki.webDerivedWarning');
export const WIKI_SHOW_THE_PAGES = enT('wiki.showThePages');

/** What waits for the owner without asking. */
export const WIKI_AUTO_ACCEPT = enT('wiki.autoAccept');
export const WIKI_AUTO_ACCEPT_HINT = enT('wiki.autoAcceptHint');
export const WIKI_REINFORCE = enT('wiki.reinforce');
export const WIKI_REINFORCE_NOTE = enT('wiki.reinforceNote');
export const WIKI_CHALLENGE = enT('wiki.challenge');
export const WIKI_CHALLENGE_NOTE = enT('wiki.challengeNote');
export const WIKI_ALWAYS_ASKS = enT('wiki.alwaysAsks');
export const WIKI_ALWAYS_ASKS_NOTE = enT('wiki.alwaysAsksNote');
/** What still asks in an Automatic space, where the System model decides the rest (contract `reviewModes.floors`). */
export const WIKI_ALWAYS_ASKS_NOTE_AUTOMATIC = enT('wiki.alwaysAsksNoteAutomatic');
/** The panel's note for the space's review mode. */
export const wikiAlwaysAsksNote = (mode: WikiReviewMode, t: WikiT = activeT()): string =>
  mode === 'automatic' ? t('wiki.alwaysAsksNoteAutomatic') : t('wiki.alwaysAsksNote');

/** The phone's card pager (mock 09): one card at a time, with the position and two plain buttons. */
export const WIKI_PREVIOUS = enT('wiki.previous');
export const WIKI_NEXT = enT('wiki.next');
export const wikiOfCount = (at: number, total: number, t: WikiT = activeT()): string =>
  t('wiki.ofCount', { at: String(at), total: String(total) });

/** The tabs' words. `Amend` covers an amend and a supersede; `Change` stays the anchor's word. */
export const WIKI_TAB_ALL = enT('wiki.tabAll');
export const WIKI_TAB_ADD = enT('wiki.tabAdd');
export const WIKI_TAB_AMEND = enT('wiki.tabAmend');
export const WIKI_TAB_RETIRE = enT('wiki.tabRetire');

/** Empty states, and the two reads a phase-1 wiki cannot fill yet. */
export const WIKI_NO_ENTRIES = enT('wiki.noEntries');
export const WIKI_NO_REVIEW = enT('wiki.noReview');
/** The challenges that are maintenance's, under what waits for the owner: one line that opens them. */
export const wikiHandledChallenges = (count: number, t: WikiT = activeT()): string =>
  t('wiki.handledChallenges', { count });
export const WIKI_HANDLED_HINT = enT('wiki.handledHint');
export const WIKI_HANDLED_WAITS = enT('wiki.handledWaits');
export const WIKI_HANDLED_NO_ANSWER = enT('wiki.handledNoAnswer');
/** A finding of research's earlier method (an escalation among them), which the next run investigates again. */
export const WIKI_HANDLED_AGAIN = enT('wiki.handledAgain');
export const wikiHandledSuggests = (verdict: string, t: WikiT = activeT()): string =>
  t('wiki.handledSuggests', { verdict });
/** A conclusion the run had no room to apply (the breaker): the next run applies it. */
export const wikiHandledDeferred = (verdict: string, t: WikiT = activeT()): string =>
  t('wiki.handledDeferred', { verdict });
/** The owner answered the question maintenance asked: it continues from what it found. */
export const wikiHandledAnswered = (answer: string, t: WikiT = activeT(), name: string | null = null): string =>
  t(name ? 'wiki.handledAnsweredByMember' : 'wiki.handledAnswered', { answer });

/**
 * A challenge's question for the owner (contract `reviewModes.challenge.question`): asked where the investigation needs
 * them, with what it found, the answer it suggests first and why. Any answer, picked or typed, goes back to maintenance.
 */
export const WIKI_QUESTION_HEAD = enT('wiki.questionHead');
export const WIKI_QUESTION_FOUND = enT('wiki.questionFound');
export const wikiQuestionSuggests = (label: string, t: WikiT = activeT()): string =>
  t('wiki.questionSuggests', { label });
export const WIKI_QUESTION_SUGGESTED = enT('wiki.questionSuggested');
export const WIKI_QUESTION_OWN = enT('wiki.questionOwn');
export const WIKI_QUESTION_SEND = enT('wiki.questionSend');
export const WIKI_QUESTION_AFTER = enT('wiki.questionAfter');
export const WIKI_QUESTION_ANSWERED = enT('wiki.questionAnswered');
export const WIKI_QUESTION_WENT_BACK = enT('wiki.questionWentBack');
/** The answer to a challenge's question as its card says it: the answer picked, the owner's own words, or both. */
export function wikiQuestionReply(question: { answers: Array<{ label: string }>; reply?: { text: string; picked: number | null } }): string {
  const reply = question.reply;
  if (!reply) return '';
  const picked = reply.picked === null ? undefined : question.answers[reply.picked]?.label;
  return picked ? (reply.text && reply.text !== picked ? `${picked}: ${reply.text}` : picked) : reply.text;
}
export const WIKI_HANDLED_FAILED = enT('wiki.handledFailed');
export const WIKI_NO_CHANGES = enT('wiki.noChanges');
export const WIKI_NO_DECISIONS = enT('wiki.noDecisions');
export const WIKI_NO_AGENTS_YET = enT('wiki.noAgentsYet');
export const WIKI_NO_ENTRY_SELECTED = enT('wiki.noEntrySelected');
/** §12.1's generated Summary is phase 2: the page says so rather than drawing an empty box. */
export const WIKI_SUMMARY_PHASE_2 = enT('wiki.summaryPhase2');

// ── Trust, kind, op and anchor marks: one vocabulary on every surface ───────────────────────────

export const WIKI_TRUST_LABELS: Record<WikiTrust, string> = {
  owner: enT('wiki.trustOwner'),
  confirmed: enT('wiki.trustConfirmed'),
  auto: enT('wiki.trustAuto'),
  unreviewed: enT('wiki.trustUnreviewed'),
  proposed: enT('wiki.trustProposed'),
  external: enT('wiki.trustExternal'),
};

export function wikiTrustLabel(trust: WikiTrust, t: WikiT = activeT()): string {
  switch (trust) {
    case 'owner': return t('wiki.trustOwner');
    case 'confirmed': return t('wiki.trustConfirmed');
    case 'auto': return t('wiki.trustAuto');
    case 'unreviewed': return t('wiki.trustUnreviewed');
    case 'proposed': return t('wiki.trustProposed');
    case 'external': return t('wiki.trustExternal');
  }
}

/** A trust's tone on the shared `.tdp-badge`, and the dot colour the lists draw beside it. */
export type WikiTone = 'owner' | 'blue' | 'muted' | 'green' | 'amber' | 'red';

export const WIKI_TRUST_TONE: Record<WikiTrust, WikiTone> = {
  owner: 'owner',
  confirmed: 'blue',
  auto: 'green',
  unreviewed: 'muted',
  proposed: 'muted',
  external: 'amber',
};

/** A kind's own word, where a page names it in prose. */
export function wikiKindWord(kind: string, t: WikiT = activeT()): string {
  switch (kind) {
    case 'principle': return t('wiki.kindPrinciple');
    case 'convention': return t('wiki.kindConvention');
    case 'decision': return t('wiki.kindDecision');
    case 'pitfall': return t('wiki.kindPitfall');
    case 'recipe': return t('wiki.kindRecipe');
    case 'concept': return t('wiki.kindConcept');
    case 'assumption': return t('wiki.kindAssumption');
    default: return kind;
  }
}

export const WIKI_KIND_LABELS: Record<WikiEntryKind, string> = {
  principle: enT('wiki.kindPrinciple'),
  convention: enT('wiki.kindConvention'),
  decision: enT('wiki.kindDecision'),
  pitfall: enT('wiki.kindPitfall'),
  recipe: enT('wiki.kindRecipe'),
  concept: enT('wiki.kindConcept'),
  assumption: enT('wiki.kindAssumption'),
};

/** The op words Review's chips and the timeline's verbs are built from. */
export const WIKI_OP_LABELS: Record<string, string> = {
  add: enT('wiki.opAdd'),
  amend: enT('wiki.opAmend'),
  supersede: enT('wiki.opSupersede'),
  retire: enT('wiki.opRetire'),
  reinforce: enT('wiki.opReinforce'),
  challenge: enT('wiki.opChallenge'),
};

export function wikiOpLabel(op: string, t: WikiT = activeT()): string {
  switch (op) {
    case 'add': return t('wiki.opAdd');
    case 'amend': return t('wiki.opAmend');
    case 'supersede': return t('wiki.opSupersede');
    case 'retire': return t('wiki.opRetire');
    case 'reinforce': return t('wiki.opReinforce');
    case 'challenge': return t('wiki.opChallenge');
    default: return op;
  }
}

/** A status word, where an entry's own status is the thing being said (a decision log's rows). */
export const WIKI_STATUS_LABELS: Record<string, string> = {
  active: enT('wiki.statusActive'),
  proposed: enT('wiki.statusProposed'),
  superseded: enT('wiki.statusSuperseded'),
  retired: enT('wiki.statusRetired'),
  rejected: enT('wiki.statusRejected'),
};

export function wikiStatusLabel(status: string, t: WikiT = activeT()): string {
  switch (status) {
    case 'active': return t('wiki.statusActive');
    case 'proposed': return t('wiki.statusProposed');
    case 'superseded': return t('wiki.statusSuperseded');
    case 'retired': return t('wiki.statusRetired');
    case 'rejected': return t('wiki.statusRejected');
    default: return status;
  }
}

export function wikiRejectReasonLabel(reason: WikiRejectReason, t: WikiT = activeT()): string {
  switch (reason) {
    case 'not_true': return t('wiki.rejectNotTrue');
    case 'not_useful': return t('wiki.rejectNotUseful');
    case 'duplicate': return t('wiki.rejectDuplicate');
    case 'too_specific': return t('wiki.rejectTooSpecific');
  }
}

/** The four rejection reasons, in the order Review's menu lists them. */
export const WIKI_REJECT_MENU: Array<{ reason: WikiRejectReason; label: string }> =
  WIKI_REJECT_REASONS.map((reason) => ({ reason, label: WIKI_REJECT_REASON_LABELS[reason] }));

export function wikiRejectMenu(t: WikiT = activeT()): Array<{ reason: WikiRejectReason; label: string }> {
  return WIKI_REJECT_REASONS.map((reason) => ({ reason, label: wikiRejectReasonLabel(reason, t) }));
}

// ── Derivations ─────────────────────────────────────────────────────────────────────────────────

/**
 * How much this entry has been used, as the entry's own `stats` aggregate it.
 *
 * `stats` is phase 1's column with no writer yet, so every entry is level on it today; the reading is
 * here rather than at the call site because it is the same sum the server ranks search results by
 * (`usageOf` in `wiki-retrieval.ts`), and two spellings of it would drift.
 */
export function wikiUsageOf(stats: unknown): number {
  const row = (stats ?? {}) as Record<string, unknown>;
  const count = (key: string): number => {
    const value = row[key];
    return typeof value === 'number' && Number.isFinite(value) ? value : 0;
  };
  return count('searchHits') + count('gets');
}

/** The entries of one kind, newest change first. */
export function wikiEntriesOfKind(entries: readonly WikiEntry[], kind: WikiEntryKind): WikiEntry[] {
  return entries.filter((entry) => entry.kind === kind).sort(byChangedAtDesc);
}

/** Newest change first: what an entry says became true, which is what a reader wants ordered. */
export function byChangedAtDesc(a: WikiEntry, b: WikiEntry): number {
  const at = Date.parse(b.validFrom) - Date.parse(a.validFrom);
  return at !== 0 ? at : a.id < b.id ? 1 : a.id > b.id ? -1 : 0;
}

/**
 * The groups a topic page draws, in the design's order, with the kinds that are empty left out.
 *
 * Principles and conventions share one group (they are what a task starts from, and the design's own
 * index groups them); the rest are one kind each.
 */
export const WIKI_TOPIC_GROUPS: ReadonlyArray<{ kinds: WikiKind[]; title: string; note: string }> = [
  { kinds: ['principle', 'convention'], title: WIKI_GROUP_PRINCIPLES, note: WIKI_GROUP_NOTES.principle },
  { kinds: ['decision'], title: WIKI_GROUP_DECISIONS, note: WIKI_GROUP_NOTES.decision },
  { kinds: ['pitfall'], title: WIKI_GROUP_PITFALLS, note: WIKI_GROUP_NOTES.pitfall },
  { kinds: ['recipe'], title: WIKI_GROUP_RECIPES, note: WIKI_GROUP_NOTES.recipe },
  { kinds: ['concept'], title: WIKI_GROUP_CONCEPTS, note: WIKI_GROUP_NOTES.concept },
];

export function wikiTopicGroups(t: WikiT = activeT()): Array<{ kinds: WikiKind[]; title: string; note: string }> {
  return [
    { kinds: ['principle', 'convention'], title: t('wiki.groupPrinciples'), note: t('wiki.groupNotePrinciples') },
    { kinds: ['decision'], title: t('wiki.groupDecisions'), note: t('wiki.groupNoteDecisions') },
    { kinds: ['pitfall'], title: t('wiki.groupPitfalls'), note: t('wiki.groupNotePitfalls') },
    { kinds: ['recipe'], title: t('wiki.groupRecipes'), note: t('wiki.groupNoteRecipes') },
    { kinds: ['concept'], title: t('wiki.groupConcepts'), note: t('wiki.groupNoteConcepts') },
  ];
}

/** The entries of one group, newest first, each group's kinds merged. */
export function wikiGroupEntries(entries: readonly WikiEntry[], kinds: readonly WikiKind[]): WikiEntry[] {
  return entries.filter((entry) => kinds.includes(entry.kind as WikiKind)).sort(byChangedAtDesc);
}

/** What a decision's badge says: it is superseded, or it is in force. */
export function wikiDecisionWord(entry: WikiEntry, t: WikiT = activeT()): string {
  return wikiStatusLabel(entry.status, t);
}

/** `Confirmed by you`, or by the team's member who did. */
export const wikiConfirmedBy = (name: string | null, t: WikiT = activeT()): string =>
  name ? t('wiki.historyConfirmedByMember', { name }) : t('wiki.historyConfirmedBy');

/**
 * The word a timeline row leads with, from what actually happened to the op.
 *
 * Read off the op and its decision rather than off the entry's trust, because the two say different
 * things: the trust is what an entry IS, and this is what somebody did to it — the design keeps
 * `Added` / `Confirmed` / `Amended` / `Retired` as one vocabulary across the timeline, the topic
 * grid and the Review cards, and `Change` stays the anchor's word alone.
 */
export function wikiChangeVerb(item: Pick<WikiTimelineItem, 'op' | 'decision' | 'origin' | 'appliedByMode' | 'authorUserId'>, t: WikiT = activeT(), decidedBy: DecidedBy = DECIDED_BY_READER): string {
  const name = decidedBy(item.authorUserId);
  if (item.decision === 'accepted') return wikiConfirmedBy(name, t);
  if (item.decision === 'edited') return name ? t('wiki.changeEditedByMember', { name }) : t('wiki.changeEditedByYou');
  switch (item.op) {
    case 'retire':
      return t('wiki.changeRetired');
    case 'supersede':
      return t('wiki.changeSuperseded');
    case 'reinforce':
      return t('wiki.changeReinforced');
    case 'challenge':
      return t('wiki.changeChallenged');
    case 'add':
      // What a review mode applied is in the wiki already — `Added`, and its mark says by whom.
      return item.origin === 'owner' ? (name ? t('wiki.changeAddedByMember', { name }) : t('wiki.changeAddedByYou')) : item.appliedByMode ? t('wiki.changeAdded') : t('wiki.changeProposed');
    default:
      return item.origin === 'owner' ? (name ? t('wiki.changeAmendedByMember', { name }) : t('wiki.changeAmendedByYou')) : t('wiki.changeAmended');
  }
}

/** The note under a timeline row's title: why it was retired, or what the amend changed. */
export function wikiChangeNote(item: Pick<WikiTimelineItem, 'op' | 'reason' | 'supersededByTitle'>, t: WikiT = activeT()): string | null {
  if (item.op === 'retire') {
    return item.supersededByTitle ? t('wiki.changeReplacedBy', { title: item.supersededByTitle }) : item.reason;
  }
  if (item.op === 'supersede' && item.supersededByTitle) return t('wiki.changeReplaces', { title: item.supersededByTitle });
  return null;
}

/** The anchor's three states as the lists say them, and the tone each carries. */
export type WikiAnchorMark = { word: string; tone: WikiTone };

/**
 * What the anchor column says for one entry.
 *
 * A verified anchor shows the ref it was checked at (`✓ 4db4f9f`), which is why this takes the entry
 * rather than a state alone. `unchecked` says nothing: an entry nothing has re-checked yet has not
 * "changed", and dressing that up as a warning would put every freshly written entry in amber.
 */
export function wikiAnchorMark(entry: Pick<WikiEntry, 'anchorState' | 'anchorCheckedRef'>, t: WikiT = activeT()): WikiAnchorMark | null {
  switch (entry.anchorState) {
    case 'verified':
      return { word: entry.anchorCheckedRef ? shortSha(entry.anchorCheckedRef) : t('wiki.anchorChecked'), tone: 'green' };
    case 'changed':
      return { word: t('wiki.anchorChanged'), tone: 'amber' };
    case 'missing':
      return { word: t('wiki.anchorMissing'), tone: 'red' };
    default:
      return null;
  }
}

export function shortSha(ref: string): string {
  return /^[0-9a-f]{40}$/u.test(ref) ? ref.slice(0, 7) : ref;
}

/** One anchor's own line: the path (with its symbol, when it has one), or the commit it names. */
export function wikiAnchorLabel(anchor: { type?: unknown; path?: unknown; symbol?: unknown; sha?: unknown; command?: unknown; ref?: unknown }): string {
  const path = typeof anchor.path === 'string' ? anchor.path : null;
  const symbol = typeof anchor.symbol === 'string' ? anchor.symbol : null;
  if (path) return symbol ? `${path} · ${symbol}` : path;
  if (typeof anchor.sha === 'string') return shortSha(anchor.sha);
  if (typeof anchor.command === 'string') return anchor.command;
  if (typeof anchor.ref === 'string') return anchor.ref;
  return '—';
}

/** A code anchor marked deferred and not checked on any tree since (contract `anchorRules.deferred`). */
export function wikiAnchorDeferred(anchor: { deferred?: unknown; check?: unknown }): boolean {
  return anchor.deferred === true && anchor.check == null;
}

/** One anchor's state, in the same three words the entry's own mark uses. */
export function wikiAnchorStateOf(anchor: { check?: { state?: unknown; ref?: unknown } }, t: WikiT = activeT()): WikiAnchorMark {
  const state = anchor.check?.state;
  const ref = typeof anchor.check?.ref === 'string' ? anchor.check.ref : null;
  if (state === 'verified') return { word: ref ? shortSha(ref) : t('wiki.anchorChecked'), tone: 'green' };
  if (state === 'changed') return { word: t('wiki.anchorChanged'), tone: 'amber' };
  if (state === 'missing') return { word: t('wiki.anchorMissing'), tone: 'red' };
  return { word: t('wiki.anchorUnchecked'), tone: 'muted' };
}

// ── The entry's own fields, as the drawer draws them ────────────────────────────────────────────

export interface WikiFieldRow {
  label: string;
  /** A sentence, a list, or one entry's key–value pairs. */
  value: string | string[];
}

/** `whyRejected` reads as "Rejected" on a decision's card — the word the design's mock uses. */
const FIELD_LABEL_KEYS: Record<string, Parameters<WikiT>[0]> = {
  whyRejected: 'wiki.fieldWhyRejected',
  alternatives: 'wiki.fieldAlternatives',
  decidedAt: 'wiki.fieldDecidedAt',
  notToConfuseWith: 'wiki.fieldNotToConfuseWith',
  expectedExit: 'wiki.fieldExpectedExit',
  errorSignature: 'wiki.fieldErrorSignature',
  statement: 'wiki.fieldStatement',
  rule: 'wiki.fieldRule',
  decision: 'wiki.fieldDecision',
  symptom: 'wiki.fieldSymptom',
  steps: 'wiki.fieldSteps',
  definition: 'wiki.fieldDefinition',
  rationale: 'wiki.fieldRationale',
  cause: 'wiki.fieldCause',
  fix: 'wiki.fieldFix',
  check: 'wiki.fieldCheck',
  summary: 'wiki.fieldSummary',
  title: 'wiki.fieldTitle',
  context: 'wiki.fieldContext',
  consequences: 'wiki.fieldConsequences',
  scope: 'wiki.fieldScope',
  when: 'wiki.fieldWhen',
  example: 'wiki.fieldExample',
};

function labelOf(key: string, t: WikiT = activeT()): string {
  const catalogKey = FIELD_LABEL_KEYS[key];
  if (catalogKey) return t(catalogKey as 'wiki.fieldTitle');
  return key.charAt(0).toUpperCase() + key.slice(1).replace(/([A-Z])/gu, ' $1').toLowerCase();
}

/**
 * The rows the drawer's Details section draws for one entry: the kind's schema, in the schema's own
 * order, with the values it actually carries.
 *
 * WALKED FROM `KIND_SPECS` rather than hand-listed per kind: the shared registry is what the write
 * door validates against, so a kind that grows a field shows it here without a second list to keep in
 * step — which is the failure mode a hand-written table has, and the one the contract's `kinds` block
 * exists to prevent on the server side.
 */
export function wikiFieldRows(kind: WikiEntryKind, fields: unknown, t: WikiT = activeT()): WikiFieldRow[] {
  const spec = (KIND_SPECS as Record<string, { fields: Record<string, unknown> } | undefined>)[kind];
  const row = (fields ?? {}) as Record<string, unknown>;
  if (!spec) return Object.entries(row).flatMap(([key, value]) => rowFor(key, labelOf(key, t), value, t));
  return Object.keys(spec.fields).flatMap((key) => rowFor(key, labelOf(key, t), row[key], t));
}

function rowFor(key: string, label: string, value: unknown, t: WikiT): WikiFieldRow[] {
  // A decision's alternatives read as the design writes them — the option and why it lost, one line
  // each — rather than as a pair of key–value lines per alternative.
  if (key === 'alternatives' && Array.isArray(value)) {
    const lines = value.flatMap((item) => {
      const row = (item ?? {}) as Record<string, unknown>;
      const option = typeof row.option === 'string' ? row.option : null;
      const why = typeof row.whyRejected === 'string' ? row.whyRejected : null;
      if (option && why) return [`${option} — ${why}`];
      return option ? [option] : why ? [why] : [];
    });
    return lines.length > 0 ? [{ label, value: lines }] : [];
  }
  if (value === undefined || value === null) return [];
  if (typeof value === 'string') return value.trim() ? [{ label, value }] : [];
  if (typeof value === 'number') return [{ label, value: String(value) }];
  if (Array.isArray(value)) {
    const lines = value.flatMap((item) => scalarLines(item, t));
    return lines.length > 0 ? [{ label, value: lines }] : [];
  }
  if (typeof value === 'object') {
    const lines = Object.entries(value as Record<string, unknown>).flatMap(([k, inner]) =>
      scalarLines(inner, t).map((line) => `${labelOf(k, t)}: ${line}`),
    );
    return lines.length > 0 ? [{ label, value: lines }] : [];
  }
  return [];
}

function scalarLines(value: unknown, t: WikiT = activeT()): string[] {
  if (typeof value === 'string') return value.trim() ? [value] : [];
  if (typeof value === 'number') return [String(value)];
  if (Array.isArray(value)) return value.flatMap((item) => scalarLines(item, t));
  if (value && typeof value === 'object') {
    return Object.entries(value as Record<string, unknown>).flatMap(([key, inner]) =>
      scalarLines(inner, t).map((line) => `${labelOf(key, t)}: ${line}`),
    );
  }
  return [];
}

// ── "since last visit": the blue dots, and the line that explains them ──────────────────────────

/**
 * When the reader last had this page open, kept per space and topic in the browser.
 *
 * A LOCAL FACT, not a server one: what a reader has already seen is about them and their browser, and
 * the wiki itself has no idea who is looking at it. The design's own rule for the mark (`§12.1` mock
 * 01 §4) is a blue dot meaning "changed since you were last here", so where the reader has been has
 * to be written down somewhere — this is that, and nothing else reads it.
 */
export function wikiSeenKey(spaceSlug: string, scope: string): string {
  return `orbit:wiki:seen:${spaceSlug}:${scope}`;
}

export function readWikiSeen(key: string): number {
  try {
    const raw = localStorage.getItem(key);
    const value = raw === null ? 0 : Number(raw);
    return Number.isFinite(value) ? value : 0;
  } catch {
    return 0;
  }
}

export function writeWikiSeen(key: string, at: number = Date.now()): void {
  try {
    localStorage.setItem(key, String(at));
  } catch {
    // A browser with storage turned off loses the dots and nothing else; there is no fallback worth
    // building for a decoration.
  }
}

/** What each stamp said before this tab last moved it, and when this tab moved it. */
const seenBefore = new Map<string, number>();
const movedAt = new Map<string, number>();

/**
 * Move a stamp to now, keeping what it said for the next page of the same visit.
 *
 * The space's stamp (`wikiSeenKey(space, 'home')`) is read by two pages: the home moves it as it opens,
 * and Activity — which a reader reaches from the home — marks what changed since the reader last
 * looked. Read after the home has moved it, the stamp would say "just now" and Activity would mark
 * nothing; `readWikiSeenBefore` reads what it said before.
 *
 * A second move within a second of the first is the same page opening — React runs an effect twice in
 * development — and keeps what the stamp said before the first.
 */
export function moveWikiSeen(key: string, at: number = Date.now()): void {
  const last = movedAt.get(key);
  if (last === undefined || at - last >= 1_000) seenBefore.set(key, readWikiSeen(key));
  movedAt.set(key, at);
  writeWikiSeen(key, at);
}

/** A stamp as it stood before this tab last moved it — or as it stands, when this tab has not. */
export function readWikiSeenBefore(key: string): number {
  return seenBefore.get(key) ?? readWikiSeen(key);
}

/** The entries that changed after `since`. Nothing seen before means everything is new. */
export function wikiChangedSince(entries: readonly WikiEntry[], since: number): WikiEntry[] {
  if (since <= 0) return [...entries];
  return entries.filter((entry) => Date.parse(entry.validFrom) > since);
}

// ── The red/green diff a pending amendment is shown as ──────────────────────────────────────────

export interface WikiDiffLine {
  sign: ' ' | '-' | '+';
  text: string;
}

export interface WikiDiffHunk {
  /** What changed, by the field's own label. */
  label: string;
  lines: WikiDiffLine[];
}

/**
 * What an amendment would change, as the red/green lines Review draws.
 *
 * EVERY LINE OF THE OLD VALUE IS REMOVED AND EVERY LINE OF THE NEW ONE ADDED, rather than a
 * line-matched diff: these are one-line summaries and short lists, the copy is what a reader is
 * checking rather than the punctuation, and a real diff algorithm over two paragraphs of prose
 * produces a wall of noise for a one-word change. `chat-diff` in `index.css` is the conversation's
 * own renderer, and this hands it the lines it already knows how to draw.
 *
 * A key the op does not name is not shown at all: an omitted key carries over from the base revision
 * (`mergeChanges` on the server), so drawing it would be a diff of "nothing changed here".
 */
export function wikiChangesDiff(
  before: Record<string, unknown>,
  changes: Record<string, unknown> | undefined,
  t: WikiT = activeT(),
): WikiDiffHunk[] {
  if (!changes) return [];
  return Object.entries(changes).flatMap(([key, value]) => {
    const after = scalarLines(value, t);
    const was = scalarLines(before[key], t);
    if (after.length === 0 && was.length === 0) return [];
    return [
      {
        label: labelOf(key, t),
        lines: [
          ...was.map((text): WikiDiffLine => ({ sign: '-', text })),
          ...after.map((text): WikiDiffLine => ({ sign: '+', text })),
        ],
      },
    ];
  });
}

/** The one line a list row shows under its title, whatever the kind. */
export function wikiRowSummary(entry: WikiEntry): string {
  return entry.summary?.trim() ? entry.summary : '';
}

/** Every phase-1 kind, in the order the new-entry picker and the group titles list them. */
export const WIKI_PHASE_1_KINDS: readonly WikiKind[] = WIKI_KINDS;

/** Whether a kind a stored entry carries is one this phase draws with its own view. */
export function wikiKindIsKnown(kind: string): kind is WikiKind {
  return (WIKI_ENTRY_KINDS as readonly string[]).includes(kind) && (WIKI_KINDS as readonly string[]).includes(kind);
}

/** The changes an op would make, as Review's cards and diff draw them. */
export function wikiOpPayload(op: WikiChangesetOp): Record<string, unknown> {
  return (op.payload ?? {}) as Record<string, unknown>;
}

/** A changeset's op count by the tab it falls under. See {@link WIKI_TAB_AMEND}. */
export function wikiTabOf(op: string): 'add' | 'amend' | 'retire' | 'other' {
  if (op === 'add') return 'add';
  if (op === 'amend' || op === 'supersede') return 'amend';
  if (op === 'retire') return 'retire';
  return 'other';
}

/** Whether the changeset a Review card draws still has an op waiting for the owner. */
export function wikiPendingOps(changeset: WikiChangeset): WikiChangesetOp[] {
  return changeset.ops.filter((op) => op.decision === 'pending');
}
