import type { OwnerItemKind } from './project-progress';
import { t as englishT } from './i18n/generated/en.js';
import type { createTranslator } from './i18n/generated/keys.js';

type TranslateFn = ReturnType<typeof createTranslator>['t'];

// The Brief: the Projects page's default view (docs/project-integration-line-contract.md §13,
// design board docs/mocks/projects-brief/board.png, revision 3). Every owner-facing item of every
// OPEN project, as rows of equal weight in two groups, longest wait first, one row per project per
// group; then one line for the rest of the projects and one closing line.
//
// One rule for the web, OrbitKit and Android. Every client's tests read `projects-brief.fixture.json`
// beside this file, so the three cannot drift. Nothing here approves anything: each row names the
// existing review surface it opens (`BriefTarget`), and the Brief is project-scoped, never a global
// inbox (src/web/src/waitingOnYouRemoved.test.ts).
//
// The All projects view keeps its own rules (§7.1 V2, src/web/src/lib/projectAttention.ts); nothing
// here changes them.

/**
 * Every owner-facing kind a row can be: a USER-owned project blocker, each of the five owner items
 * (`OwnerItemKind`), and the coordinator's requests to start the project and to record it done.
 */
export type BriefItemKind = 'BLOCKER' | OwnerItemKind | 'START_REQUEST' | 'DONE_REQUEST';

/**
 * The kinds in the order a tie in waiting time is settled: the five owner items in the contract's
 * own order (§7.1 V1), then the done request, then blockers, then the start request. A fixed order,
 * so two items that have waited equally long draw in the same order on every read and every client.
 */
export const BRIEF_ITEM_KINDS: readonly BriefItemKind[] = [
  'PROMOTION_APPROVAL',
  'COORDINATOR_QUESTION',
  'ESCALATED',
  'FUSE_PAUSED',
  'LANDED_WITHOUT_CONFIRMATION',
  'DONE_REQUEST',
  'BLOCKER',
  'START_REQUEST',
];

/** The Brief's two groups. */
export type BriefGroup = 'UNDER_WAY' | 'NOT_STARTED';
export const BRIEF_GROUPS: readonly BriefGroup[] = ['UNDER_WAY', 'NOT_STARTED'];

/** Which group each kind is drawn in. Only a start request is about a project not started yet. */
export const BRIEF_GROUP_OF: Record<BriefItemKind, BriefGroup> = {
  BLOCKER: 'UNDER_WAY',
  COORDINATOR_QUESTION: 'UNDER_WAY',
  ESCALATED: 'UNDER_WAY',
  PROMOTION_APPROVAL: 'UNDER_WAY',
  FUSE_PAUSED: 'UNDER_WAY',
  LANDED_WITHOUT_CONFIRMATION: 'UNDER_WAY',
  DONE_REQUEST: 'UNDER_WAY',
  START_REQUEST: 'NOT_STARTED',
};

export const BRIEF_GROUP_COPY: Record<BriefGroup, { title: string; note: string }> = {
  UNDER_WAY: {
    title: 'Work already under way',
    note: 'blockers, questions, merges and other items on running projects · longest wait first',
  },
  NOT_STARTED: {
    title: 'Not started yet',
    note: 'Start requests · longest wait first',
  },
};

/** Rows one project draws in one group: its oldest item; the rest are counted on that row. */
export const BRIEF_PER_PROJECT_ROWS = 1;
/** Rows a group draws before it says "first 5 shown" and offers Show all (the many state). */
export const BRIEF_GROUP_ROW_LIMIT = 5;
/** Without a write for this long a project is quiet; within it, it moved today. */
export const BRIEF_QUIET_MS = 24 * 60 * 60 * 1000;

export const BRIEF_TAB = 'Brief';
export const BRIEF_ALL_PROJECTS_TAB = 'All projects';
export const BRIEF_RETRY = 'Retry';
export const BRIEF_REPLY_TO_COORDINATOR = 'Reply to coordinator';
export const BRIEF_START_A_COORDINATOR = 'Start a coordinator';
export const BRIEF_FIRST_SHOWN = `first ${BRIEF_GROUP_ROW_LIMIT} shown`;

/** The kind label each row leads with, exactly as drawn. */
export const BRIEF_KIND_LABEL: Record<BriefItemKind, string> = {
  BLOCKER: 'BLOCKER',
  COORDINATOR_QUESTION: 'QUESTION',
  PROMOTION_APPROVAL: 'MERGE',
  ESCALATED: 'ESCALATED',
  FUSE_PAUSED: 'SPEND FUSE',
  LANDED_WITHOUT_CONFIRMATION: 'LANDED',
  DONE_REQUEST: 'DONE',
  START_REQUEST: 'START',
};

/** The row's button, and the shorter word a phone-width row draws in its place. */
export const BRIEF_BUTTON: Record<BriefItemKind, { label: string; compact: string }> = {
  BLOCKER: { label: 'Open blocker ›', compact: 'Open ›' },
  COORDINATOR_QUESTION: { label: 'Answer ›', compact: 'Answer ›' },
  PROMOTION_APPROVAL: { label: 'Review merge ›', compact: 'Review ›' },
  ESCALATED: { label: 'Open item ›', compact: 'Open ›' },
  FUSE_PAUSED: { label: 'Review spend ›', compact: 'Review ›' },
  LANDED_WITHOUT_CONFIRMATION: { label: 'Review landing ›', compact: 'Review ›' },
  DONE_REQUEST: { label: 'Review done ›', compact: 'Review ›' },
  START_REQUEST: { label: 'Review start ›', compact: 'Review ›' },
};

/** The kinds whose row also offers the project's coordinator conversation, for "not yet, because…". */
export const BRIEF_SECONDARY_KINDS: readonly BriefItemKind[] = ['BLOCKER', 'ESCALATED', 'START_REQUEST'];

/** What "+N more … on this project" calls N items of one kind: [one, many]. */
export const BRIEF_KIND_NOUN: Record<BriefItemKind, readonly [string, string]> = {
  BLOCKER: ['blocker', 'blockers'],
  COORDINATOR_QUESTION: ['question', 'questions'],
  PROMOTION_APPROVAL: ['merge approval', 'merge approvals'],
  ESCALATED: ['escalated item', 'escalated items'],
  FUSE_PAUSED: ['spend-fuse pause', 'spend-fuse pauses'],
  LANDED_WITHOUT_CONFIRMATION: ['unconfirmed landing', 'unconfirmed landings'],
  DONE_REQUEST: ['done request', 'done requests'],
  START_REQUEST: ['start request', 'start requests'],
};
/** What it calls them when they are of more than one kind. */
export const BRIEF_MIXED_NOUN = ['item', 'items'] as const;

/** The many state's filter chips, in the order they are drawn after `All <n>`. */
export const BRIEF_CHIP_LABEL: Record<BriefItemKind, string> = {
  BLOCKER: 'Blockers',
  COORDINATOR_QUESTION: 'Questions',
  START_REQUEST: 'Start',
  PROMOTION_APPROVAL: 'Merge',
  ESCALATED: 'Escalated',
  FUSE_PAUSED: 'Spend fuse',
  LANDED_WITHOUT_CONFIRMATION: 'Landed',
  DONE_REQUEST: 'Done',
};
export const BRIEF_CHIP_ORDER: readonly BriefItemKind[] = [
  'BLOCKER',
  'COORDINATOR_QUESTION',
  'START_REQUEST',
  'PROMOTION_APPROVAL',
  'ESCALATED',
  'FUSE_PAUSED',
  'LANDED_WITHOUT_CONFIRMATION',
  'DONE_REQUEST',
];

/** One owner-facing item, cut to the fields the row reads. */
export interface BriefItem {
  kind: BriefItemKind;
  /** The blocker's id for BLOCKER; the open item's `itemId` for every other kind. */
  id: string;
  /** Since when the owner has been asked: for a blocker `coalesce(escalatedAt, firstSeenAt)`, for an
   *  item its `waitingSince`. */
  waitingSince: string;
  /** The server's own words the question line quotes: a blocker's `requiredAction`, a question's
   *  `question.question`, an escalated item's `title`. Unused by the other kinds. */
  text?: string | null;
  /** BLOCKER only. */
  severity?: 'INFO' | 'WARNING' | 'CRITICAL' | null;
  /** START_REQUEST: the tasks its plan files. PROMOTION_APPROVAL: the tasks the candidate includes. */
  taskCount?: number | null;
  /** DONE_REQUEST: the gaps the request declares. */
  gapCount?: number | null;
  /** PROMOTION_APPROVAL: the live Agent-First Landing candidate, when the item is one. */
  landingCandidateId?: string | null;
  /** PROMOTION_APPROVAL: the legacy promotion, when the item is one. */
  promotionId?: string | null;
}

/** One OPEN project, as the Brief reads it. Closed projects are not passed in. */
export interface BriefProject {
  id: string;
  title: string;
  /** The project's main branch by name; null reads as `main`. */
  mainBranch?: string | null;
  /** The later of its last task write and its coordinator's last turn; null when neither exists. */
  lastActivityAt: string | null;
  /** Whether a coordinator conversation is bound to the project. */
  hasCoordinator: boolean;
  items: BriefItem[];
}

export interface BriefInput {
  projects: BriefProject[];
  /** The instant ages are measured to. */
  now: string;
  /** When the projects were last read successfully. */
  checkedAt: string;
  /** Whether the latest refresh failed; the projects are then what the last success read. */
  refreshFailed: boolean;
  /** `checkedAt` as the client's short local clock ("18:10"), for the failed state's sentences. */
  checkedClock: string;
}

/** Where a row's press goes: a place on the project page, or the project's coordinator conversation. */
export type BriefTarget =
  | { surface: 'PROJECT_PAGE'; projectId: string; anchor: string }
  | { surface: 'COORDINATOR'; projectId: string; intent: string | null };

export interface BriefRow {
  kind: BriefItemKind;
  projectId: string;
  itemId: string;
  kindLabel: string;
  question: string;
  context: string;
  /** "+N more <noun> on this project", or null when the row is the project's only item here. */
  more: string | null;
  moreCount: number;
  button: string;
  buttonCompact: string;
  target: BriefTarget;
  /** "Reply to coordinator" / "Start a coordinator", or null for kinds that do not offer it. */
  secondary: string | null;
  secondaryTarget: BriefTarget | null;
}

export interface BriefGroupView {
  group: BriefGroup;
  title: string;
  /** The group's note, or "first 5 shown" when it is cut. */
  note: string;
  /** Items in the group, not rows. */
  count: number;
  rows: BriefRow[];
  /** "Show all <count> ›" when the group is cut, else null. */
  showAll: string | null;
}

export interface BriefChip {
  kind: BriefItemKind | 'ALL';
  label: string;
}

export interface BriefView {
  state: 'NORMAL' | 'ZERO' | 'MANY';
  /** The last refresh failed: the rows are what was true at `checkedClock`. */
  stale: boolean;
  banner: { text: string; action: string } | null;
  headline: string;
  subline: string | null;
  chips: BriefChip[] | null;
  groups: BriefGroupView[];
  rest: { movedToday: string | null; quiet: string | null } | null;
  closing: string;
  checked: string;
}

const MINUTE_MS = 60 * 1000;
const HOUR_MS = 60 * MINUTE_MS;
const DAY_MS = 24 * HOUR_MS;

function instant(at: string | null | undefined): number | null {
  if (!at) return null;
  const ms = Date.parse(at);
  return Number.isNaN(ms) ? null : ms;
}

/** How long something has waited: `<1m`, `20m`, `2h`, `3d`; null for a missing or future instant. */
export function briefAge(at: string | null | undefined, now: string, t: TranslateFn = englishT): string | null {
  const from = instant(at);
  const to = instant(now);
  if (from === null || to === null || from > to) return null;
  const waited = to - from;
  if (waited < MINUTE_MS) return `<${t('sessions.ownerRequestSpanMinutes', { count: '1' })}`;
  if (waited < HOUR_MS) return t('sessions.ownerRequestSpanMinutes', { count: String(Math.floor(waited / MINUTE_MS)) });
  if (waited < DAY_MS) return t('sessions.ownerRequestSpanHours', { count: String(Math.floor(waited / HOUR_MS)) });
  return t('sessions.ownerRequestSpanDays', { count: String(Math.floor(waited / DAY_MS)) });
}

function join(parts: Array<string | null | undefined | false>): string {
  return parts.filter((part): part is string => typeof part === 'string' && part.length > 0).join(' · ');
}

function requested(at: string, now: string, t: TranslateFn): string | null {
  const from = instant(at);
  const to = instant(now);
  if (from === null || to === null || from > to) return null;
  if (to - from < MINUTE_MS) return t('projects.briefRequestedJustNow');
  const age = briefAge(at, now, t);
  return age ? t('projects.briefRequestedAgo', { age }) : null;
}

const BRIEF_KIND_LABEL_KEY = {
  BLOCKER: 'projects.briefKindBlocker',
  COORDINATOR_QUESTION: 'projects.briefKindQuestion',
  PROMOTION_APPROVAL: 'projects.briefKindMerge',
  ESCALATED: 'projects.briefKindEscalated',
  FUSE_PAUSED: 'projects.briefKindSpendFuse',
  LANDED_WITHOUT_CONFIRMATION: 'projects.briefKindLanded',
  DONE_REQUEST: 'projects.briefKindDone',
  START_REQUEST: 'projects.briefKindStart',
} as const satisfies Record<BriefItemKind, Parameters<TranslateFn>[0]>;

const BRIEF_BUTTON_KEY = {
  BLOCKER: { label: 'projects.briefButtonBlocker', compact: 'projects.briefButtonBlockerCompact' },
  COORDINATOR_QUESTION: { label: 'projects.briefButtonQuestion', compact: 'projects.briefButtonQuestionCompact' },
  PROMOTION_APPROVAL: { label: 'projects.briefButtonMerge', compact: 'projects.briefButtonMergeCompact' },
  ESCALATED: { label: 'projects.briefButtonEscalated', compact: 'projects.briefButtonEscalatedCompact' },
  FUSE_PAUSED: { label: 'projects.briefButtonSpendFuse', compact: 'projects.briefButtonSpendFuseCompact' },
  LANDED_WITHOUT_CONFIRMATION: { label: 'projects.briefButtonLanded', compact: 'projects.briefButtonLandedCompact' },
  DONE_REQUEST: { label: 'projects.briefButtonDone', compact: 'projects.briefButtonDoneCompact' },
  START_REQUEST: { label: 'projects.briefButtonStart', compact: 'projects.briefButtonStartCompact' },
} as const;

const BRIEF_MORE_KEY = {
  BLOCKER: 'projects.briefMoreBlocker',
  COORDINATOR_QUESTION: 'projects.briefMoreQuestion',
  PROMOTION_APPROVAL: 'projects.briefMoreMerge',
  ESCALATED: 'projects.briefMoreEscalated',
  FUSE_PAUSED: 'projects.briefMoreSpendFuse',
  LANDED_WITHOUT_CONFIRMATION: 'projects.briefMoreLanded',
  DONE_REQUEST: 'projects.briefMoreDone',
  START_REQUEST: 'projects.briefMoreStart',
} as const;

const BRIEF_CHIP_KEY = {
  BLOCKER: 'projects.briefChipBlockers',
  COORDINATOR_QUESTION: 'projects.briefChipQuestions',
  START_REQUEST: 'projects.briefChipStart',
  PROMOTION_APPROVAL: 'projects.briefChipMerge',
  ESCALATED: 'projects.briefChipEscalated',
  FUSE_PAUSED: 'projects.briefChipSpendFuse',
  LANDED_WITHOUT_CONFIRMATION: 'projects.briefChipLanded',
  DONE_REQUEST: 'projects.briefChipDone',
} as const;

const BRIEF_SEVERITY_KEY = {
  CRITICAL: 'projects.briefSeverityCritical',
  WARNING: 'projects.briefSeverityWarning',
  INFO: 'projects.briefSeverityInfo',
} as const;

export function briefGroupNote(group: BriefGroup, cut: boolean, t: TranslateFn = englishT): string {
  if (cut) return t('projects.briefFirstShown', { limit: String(BRIEF_GROUP_ROW_LIMIT) });
  return t(group === 'UNDER_WAY' ? 'projects.briefGroupUnderWayNote' : 'projects.briefGroupNotStartedNote');
}

/** The row's question line. */
export function briefQuestion(
  item: BriefItem,
  project: Pick<BriefProject, 'title' | 'mainBranch'>,
  t: TranslateFn = englishT,
): string {
  const main = project.mainBranch || 'main';
  switch (item.kind) {
    case 'BLOCKER':
      return item.text?.trim() || t('projects.briefFallbackBlocker');
    case 'COORDINATOR_QUESTION':
      return item.text?.trim() || t('projects.briefFallbackQuestion');
    case 'ESCALATED':
      return t('projects.briefQuestionEscalated', { text: item.text?.trim() || t('projects.briefFallbackEscalated') });
    case 'PROMOTION_APPROVAL':
      return t('projects.briefQuestionMerge', { title: project.title, main });
    case 'FUSE_PAUSED':
      return t('projects.briefQuestionSpendFuse');
    case 'LANDED_WITHOUT_CONFIRMATION':
      return t('projects.briefQuestionLanded', { main });
    case 'DONE_REQUEST': {
      if (item.gapCount == null) return t('projects.briefQuestionDone', { title: project.title });
      if (item.gapCount === 0) return t('projects.briefQuestionDoneNoGaps', { title: project.title });
      return t('projects.briefQuestionDoneWithGaps', { title: project.title, count: item.gapCount });
    }
    case 'START_REQUEST':
      return t('projects.briefQuestionStart', { title: project.title });
  }
}

/** The row's context line, before "+N more …". */
export function briefContext(
  item: BriefItem,
  project: Pick<BriefProject, 'title'>,
  now: string,
  t: TranslateFn = englishT,
): string {
  const age = briefAge(item.waitingSince, now, t);
  switch (item.kind) {
    case 'BLOCKER':
      return join([project.title, item.severity ? t(BRIEF_SEVERITY_KEY[item.severity]) : null, age]);
    case 'COORDINATOR_QUESTION':
      return join([project.title, t('projects.briefContextFromCoordinator'), age]);
    case 'PROMOTION_APPROVAL':
      return join([
        t('projects.briefContextLandingPolicyAskMe'),
        item.taskCount != null ? t('projects.briefContextCandidateTasks', { count: item.taskCount }) : null,
        age,
      ]);
    case 'ESCALATED':
    case 'FUSE_PAUSED':
    case 'LANDED_WITHOUT_CONFIRMATION':
      return join([project.title, age]);
    case 'DONE_REQUEST':
      return join([requested(item.waitingSince, now, t)]);
    case 'START_REQUEST':
      return join([
        item.taskCount != null ? t('projects.briefContextTasks', { count: item.taskCount }) : null,
        requested(item.waitingSince, now, t),
      ]);
  }
}

/** "+N more <noun> on this project", naming the kind when all N share one. */
export function briefMore(rest: readonly BriefItemKind[], t: TranslateFn = englishT): string | null {
  if (rest.length === 0) return null;
  const kinds = new Set(rest);
  const key = kinds.size === 1 ? BRIEF_MORE_KEY[rest[0]!] : 'projects.briefMoreMixed';
  return t(key, { count: rest.length });
}

/** Where the row's button goes (contract §13.5). */
export function briefTarget(item: BriefItem, projectId: string): BriefTarget {
  const page = (anchor: string): BriefTarget => ({ surface: 'PROJECT_PAGE', projectId, anchor });
  switch (item.kind) {
    case 'BLOCKER':
      return page(`blocker-${item.id}`);
    case 'COORDINATOR_QUESTION':
      return page(`question-${item.id}`);
    case 'PROMOTION_APPROVAL':
      if (item.landingCandidateId) return page('promotion');
      return page(item.promotionId ? `promotion-${item.promotionId}` : `open-item-${item.id}`);
    case 'ESCALATED':
    case 'LANDED_WITHOUT_CONFIRMATION':
      return page(`open-item-${item.id}`);
    case 'FUSE_PAUSED':
      return page(`fuse-${item.id}`);
    case 'DONE_REQUEST':
      return page('done-request');
    case 'START_REQUEST':
      return { surface: 'COORDINATOR', projectId, intent: 'start-project' };
  }
}

interface Entry {
  item: BriefItem;
  project: BriefProject;
}

function kindRank(kind: BriefItemKind): number {
  return BRIEF_ITEM_KINDS.indexOf(kind);
}

function codeUnitOrder(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

/**
 * Longest wait first: the earlier `waitingSince` first (an unreadable one last), then the kind order
 * above, then project title, project id and item id, compared by code unit so every client agrees.
 */
export function compareBriefItems(a: Entry, b: Entry): number {
  const at = instant(a.item.waitingSince) ?? Number.POSITIVE_INFINITY;
  const bt = instant(b.item.waitingSince) ?? Number.POSITIVE_INFINITY;
  if (at !== bt) return at < bt ? -1 : 1;
  return (
    kindRank(a.item.kind) - kindRank(b.item.kind)
    || codeUnitOrder(a.project.title, b.project.title)
    || codeUnitOrder(a.project.id, b.project.id)
    || codeUnitOrder(a.item.id, b.item.id)
  );
}

function entriesOf(projects: readonly BriefProject[], group: BriefGroup): Entry[] {
  return projects
    .flatMap((project) => project.items.map((item) => ({ item, project })))
    .filter((entry) => BRIEF_GROUP_OF[entry.item.kind] === group)
    .sort(compareBriefItems);
}

function rowOf(entry: Entry, rest: readonly BriefItemKind[], now: string, t: TranslateFn): BriefRow {
  const { item, project } = entry;
  const offersCoordinator = BRIEF_SECONDARY_KINDS.includes(item.kind);
  return {
    kind: item.kind,
    projectId: project.id,
    itemId: item.id,
    kindLabel: t(BRIEF_KIND_LABEL_KEY[item.kind]),
    question: briefQuestion(item, project, t),
    context: briefContext(item, project, now, t),
    more: briefMore(rest, t),
    moreCount: rest.length,
    button: t(BRIEF_BUTTON_KEY[item.kind].label),
    buttonCompact: t(BRIEF_BUTTON_KEY[item.kind].compact),
    target: briefTarget(item, project.id),
    secondary: offersCoordinator
      ? t(project.hasCoordinator ? 'projects.briefReplyToCoordinator' : 'projects.briefStartACoordinator')
      : null,
    secondaryTarget: offersCoordinator ? { surface: 'COORDINATOR', projectId: project.id, intent: null } : null,
  };
}

/** A group's rows with the per-project cap: each project's oldest item, the rest counted on it. */
export function briefRows(
  projects: readonly BriefProject[],
  group: BriefGroup,
  now: string,
  t: TranslateFn = englishT,
): BriefRow[] {
  const entries = entriesOf(projects, group);
  const leads: Entry[] = [];
  const rest = new Map<string, BriefItemKind[]>();
  for (const entry of entries) {
    const held = rest.get(entry.project.id);
    if (held === undefined) {
      leads.push(entry);
      rest.set(entry.project.id, []);
    } else {
      held.push(entry.item.kind);
    }
  }
  return leads.map((entry) => rowOf(entry, rest.get(entry.project.id) ?? [], now, t));
}

/** Every item of a group as its own row, oldest first: what Show all and "+N more" expand to. */
export function briefRowsUncapped(
  projects: readonly BriefProject[],
  group: BriefGroup,
  now: string,
  t: TranslateFn = englishT,
): BriefRow[] {
  return entriesOf(projects, group).map((entry) => rowOf(entry, [], now, t));
}

/** The headline. Past tense once a refresh failed: it is what was true then. */
export function briefHeadline(
  items: number,
  projects: number,
  stale: boolean,
  t: TranslateFn = englishT,
): string {
  if (items === 0) return t(stale ? 'projects.briefHeadlineZeroStale' : 'projects.briefHeadlineZero');
  return t(stale ? 'projects.briefHeadlineStale' : 'projects.briefHeadlineLive', { items, projects });
}

/** The line under the headline: the other projects that moved today, or null when none did. */
export function briefSubline(
  movedToday: number,
  anyItems: boolean,
  t: TranslateFn = englishT,
): string | null {
  if (movedToday === 0) return null;
  return t(anyItems ? 'projects.briefSublineOtherMoved' : 'projects.briefSublineMoved', { count: movedToday });
}

/** "Checked <age> ago", to the second while it is under a minute. */
export function briefChecked(checkedAt: string, now: string, t: TranslateFn = englishT): string {
  const from = instant(checkedAt);
  const to = instant(now);
  if (from === null || to === null) return t('projects.briefChecked');
  const ago = Math.max(0, to - from);
  if (ago < 5000) return t('projects.briefCheckedJustNow');
  if (ago < MINUTE_MS) return t('projects.briefCheckedSecondsAgo', { seconds: String(Math.floor(ago / 1000)) });
  return t('projects.briefCheckedAgo', { age: briefAge(checkedAt, now, t) ?? '' });
}

export function briefClosing(anyItems: boolean, stale: boolean, t: TranslateFn = englishT): string {
  if (stale) return t('projects.briefClosingStale');
  return t(anyItems ? 'projects.briefClosingOther' : 'projects.briefClosingNone');
}

export function briefBanner(checkedClock: string, t: TranslateFn = englishT): string {
  return t('projects.briefBanner', { clock: checkedClock });
}

/** The whole Brief, from the OPEN projects and when they were read. */
export function briefView(input: BriefInput, t: TranslateFn = englishT): BriefView {
  const { projects, now, refreshFailed: stale } = input;
  const items = projects.reduce((sum, project) => sum + project.items.length, 0);
  const asking = projects.filter((project) => project.items.length > 0).length;
  const nowMs = instant(now);
  let moved = 0;
  let quiet = 0;
  for (const project of projects) {
    if (project.items.length > 0) continue;
    const at = instant(project.lastActivityAt);
    if (at !== null && nowMs !== null && nowMs - at < BRIEF_QUIET_MS) moved += 1;
    else quiet += 1;
  }

  const grouped = BRIEF_GROUPS.map((group) => ({
    group,
    rows: briefRows(projects, group, now, t),
    count: entriesOf(projects, group).length,
  })).filter((g) => g.count > 0);
  const many = grouped.some((g) => g.rows.length > BRIEF_GROUP_ROW_LIMIT);

  const groups: BriefGroupView[] = grouped.map(({ group, rows, count }) => {
    const cut = rows.length > BRIEF_GROUP_ROW_LIMIT;
    return {
      group,
      title: t(group === 'UNDER_WAY' ? 'projects.briefGroupUnderWayTitle' : 'projects.briefGroupNotStartedTitle'),
      note: briefGroupNote(group, cut, t),
      count,
      rows: cut ? rows.slice(0, BRIEF_GROUP_ROW_LIMIT) : rows,
      showAll: cut ? t('projects.briefShowAll', { count: String(count) }) : null,
    };
  });

  let chips: BriefChip[] | null = null;
  if (many) {
    const byKind = new Map<BriefItemKind, number>();
    for (const project of projects) {
      for (const item of project.items) byKind.set(item.kind, (byKind.get(item.kind) ?? 0) + 1);
    }
    chips = [
      { kind: 'ALL', label: t('projects.briefChipAll', { count: String(items) }) },
      ...BRIEF_CHIP_ORDER.filter((kind) => (byKind.get(kind) ?? 0) > 0).map((kind) => ({
        kind,
        label: t(BRIEF_CHIP_KEY[kind], { count: String(byKind.get(kind)) }),
      })),
    ];
  }

  const rest = stale || (moved === 0 && quiet === 0)
    ? null
    : {
        movedToday: moved > 0 ? t('projects.briefRestMoved', { count: String(moved) }) : null,
        quiet: quiet > 0 ? t('projects.briefRestQuiet', { count: String(quiet) }) : null,
      };

  return {
    state: items === 0 ? 'ZERO' : many ? 'MANY' : 'NORMAL',
    stale,
    banner: stale ? { text: briefBanner(input.checkedClock, t), action: t('common.retry') } : null,
    headline: briefHeadline(items, asking, stale, t),
    subline: stale ? null : briefSubline(moved, items > 0, t),
    chips,
    groups,
    rest,
    closing: briefClosing(items > 0, stale, t),
    checked: stale ? t('projects.briefLastChecked', { clock: input.checkedClock }) : briefChecked(input.checkedAt, now, t),
  };
}
