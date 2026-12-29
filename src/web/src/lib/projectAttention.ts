import {
  OWNER_ITEM_PUSH_KINDS,
  type CoordinatorLeadKind,
  type OwnerItemKind,
  type OwnerItemPushKind,
  type ProjectListAttention,
  type ProjectListCoordinatorActivity,
  type ProjectListIntegration,
  type ProjectSidebarPause,
  type ProjectSidebarTaskCounts,
} from '@orbit/shared';
import type { ProjectSection, SectionProject } from '../components/ProjectSections';
import type { ProjectPanoramaBuckets } from '../components/ProjectPanoramaHeader';
import { mainBranchName } from './projectStart';
import { t as englishT, type createTranslator, type PlainMessageKey } from '@orbit/shared';
import type { WorkAccess } from './teamAccount';

type TranslateFn = ReturnType<typeof createTranslator>['t'];

/**
 * The projects index is an execution-and-attention router, not a second activity feed.
 *
 * A row first answers whether a canonical obligation requires intervention, then whether work is
 * actively running. When neither applies, the row answers who must act next. Time then decides
 * where it sits among rows that need the same kind of action. This keeps three different signals
 * in their own jobs:
 *
 *   - counts describe scale;
 *   - time describes how long a condition has existed;
 *   - the section describes current execution or the next kind of action.
 *
 * In particular, raw `ready` count never ranks projects. Splitting one unit of work into ten
 * thousand shards must not make the project ten thousand times more important.
 */

export interface AttentionProject {
  /** A final, deterministic tie-breaker after every user-visible key agrees. */
  id: string;
  title: string;
  status: 'OPEN' | 'DONE' | 'CANCELLED';
  createdAt: string;
  _count: { tasks: number };
  buckets: ProjectPanoramaBuckets;
  /** The most recent task write in the project, or null when it has no tasks. */
  lastActivityAt: string | null;
  /** Durable open-blocker ownership aggregated by GET /projects. Optional for older servers. */
  attention?: ProjectAttentionSummary;
  /** Where this project's finished work lands (§7.1 V1). Absent on a server that sends none, and
   *  null on a project that has not decided a line and has not integrated anything yet. */
  integration?: ProjectListIntegration | null;
  coordinatorActivity?: ProjectListCoordinatorActivity | null;
  /** The project's main branch by name, which a merge approval names; null with no repository
   *  bound and absent from an older server, and then it is main. */
  mainBranch?: string | null;
}

/**
 * The blocker summary, declared once for the server that writes it and the client that draws it:
 * `@orbit/shared`'s `ProjectListAttention` (§7.0). The name is this module's — the rows here are
 * what the page reads it through — and the declaration is not.
 */
export type ProjectAttentionSummary = ProjectListAttention;

export type AttentionSectionKey =
  | 'attention'
  | 'running'
  | 'ready'
  | 'waiting'
  | 'definition'
  | 'completed';

export type AttentionReason =
  // The four things a project can be waiting on its OWNER for, each one an item somebody has to
  // act on rather than a count of blockers (§7.1 V2). They are named after the item's own kind, in
  // the same words the phone's banner uses.
  | OwnerItemPushKind
  // The fifth: its coordinator has asked the owner to start it (`project_request_start`), and
  // nobody has. A project whose coordinator has not asked is waiting on nobody, and has no reason.
  | 'ready-to-start'
  // The sixth: its coordinator has asked the owner to record it done (`project_request_done`,
  // `attention.doneRequest`). Not `ready-to-close`, which is this client's own reading of a task
  // tally that nobody asked about.
  | 'done-request'
  // What the project's COORDINATOR is holding, on its way to being handled: it says the project is
  // moving, so it never lands in Needs attention (§7.1 V2).
  | 'coordinator-handling'
  | 'needs-user'
  | 'auto-remediation'
  | 'no-activity-running'
  | 'no-activity-ready'
  | 'ready-to-close';

type MessageKey = PlainMessageKey;

const SECTIONS: ReadonlyArray<{
  key: AttentionSectionKey;
  title: MessageKey;
  note: MessageKey;
  defaultCollapsed?: boolean;
}> = [
  {
    key: 'attention',
    title: 'projects.projectAttentionNeeds',
    note:
      'projects.projectAttentionNeedsNote',
  },
  {
    key: 'running',
    title: 'projects.projectAttentionRunning',
    note: 'projects.projectAttentionRunningNote',
  },
  {
    key: 'ready',
    title: 'projects.projectAttentionReady',
    note: 'projects.projectAttentionReadyNote',
  },
  {
    key: 'waiting',
    title: 'projects.projectAttentionWaiting',
    note: 'projects.projectAttentionWaitingNote',
  },
  {
    key: 'definition',
    title: 'projects.projectAttentionDefinition',
    note: 'projects.projectAttentionDefinitionNote',
  },
  {
    key: 'completed',
    title: 'projects.projectAttentionCompleted',
    note: 'projects.projectAttentionCompletedNote',
    defaultCollapsed: true,
  },
];

const DAY_MS = 24 * 60 * 60 * 1000;

/** One full day without a task write is an operational exception, not ordinary turn latency. */
export const QUIET_MS = DAY_MS;

function instantRank(at: string | null | undefined): number {
  if (!at) return Number.NEGATIVE_INFINITY;
  const ms = Date.parse(at);
  return Number.isNaN(ms) ? Number.NEGATIVE_INFINITY : ms;
}

function byInstantDesc(leftAt: string | null | undefined, rightAt: string | null | undefined): number {
  const left = instantRank(leftAt);
  const right = instantRank(rightAt);
  if (left === right) return 0;
  return right > left ? 1 : -1;
}

/** Oldest real instant first. Missing/invalid instants are unknown and therefore sort last. */
function byInstantAsc(leftAt: string | null | undefined, rightAt: string | null | undefined): number {
  const left = instantRank(leftAt);
  const right = instantRank(rightAt);
  if (left === right) return 0;
  if (left === Number.NEGATIVE_INFINITY) return 1;
  if (right === Number.NEGATIVE_INFINITY) return -1;
  return left < right ? -1 : 1;
}

function byId(a: AttentionProject, b: AttentionProject): number {
  return a.id.localeCompare(b.id);
}

function autoRemediationBlockerCount(project: AttentionProject): number {
  return (
    (project.attention?.coordinatorBlockers ?? 0) +
    (project.attention?.systemBlockers ?? 0)
  );
}

/** The five owner items in the order a tie between them is settled — the contract's own order
 *  (§7.1 V1). The fifth, work that reached main without the owner's confirmation (§10.7), is counted
 *  like a merge approval or a question (owner 2026-10-28). */
const OWNER_ITEM_KINDS: readonly OwnerItemKind[] = [
  'PROMOTION_APPROVAL',
  'COORDINATOR_QUESTION',
  'ESCALATED',
  'FUSE_PAUSED',
  'LANDED_WITHOUT_CONFIRMATION',
];

/** The four reasons, derived from the one table that maps an item kind to its chip — so a fifth
 *  owner-facing kind reaches this list without anybody remembering to add it here. */
const OWNER_ITEM_REASONS: readonly string[] = Object.values(OWNER_ITEM_PUSH_KINDS);

/** Whether this reason is one of the four items waiting on the owner (§7.1 V2). */
function isOwnerItemReason(reason: AttentionReason | null): reason is OwnerItemPushKind {
  return reason !== null && OWNER_ITEM_REASONS.includes(reason);
}

/** Whether this reason is something the owner is being asked for in person: one of the four items,
 *  or a coordinator's request to start the project or to record it done. One tier, and one lane —
 *  Needs attention. */
function isNeedsYouReason(reason: AttentionReason | null): boolean {
  return reason === 'ready-to-start' || reason === 'done-request' || isOwnerItemReason(reason);
}

/** The coordinator's open request to start this project, when the read carries one. The server
 *  sends it only for a project nobody has started, so its presence is the whole answer. */
function startRequestOf(project: AttentionProject): { waitingSince: string } | null {
  return project.attention?.startRequest ?? null;
}

/** The coordinator's open request to record this project done, when the read carries one. The
 *  server sends it only while the project is OPEN and the request still describes it. */
function doneRequestOf(project: AttentionProject): { waitingSince: string } | null {
  return project.attention?.doneRequest ?? null;
}

type ProjectOwnerItem = NonNullable<ProjectAttentionSummary['ownerItems']>[number];

/**
 * The owner item the row leads with: the one that has waited longest, with a fixed kind order
 * settling a tie.
 *
 * Iterated in that order rather than in whatever order the array arrived, because two items that
 * have waited equally long must produce the same chip on every read — a row whose label flickered
 * between two true statements would make the reader look twice at a fact that had not changed.
 */
function leadOwnerItem(project: AttentionProject): ProjectOwnerItem | null {
  const items = project.attention?.ownerItems ?? [];
  let lead: ProjectOwnerItem | null = null;
  for (const kind of OWNER_ITEM_KINDS) {
    const item = items.find((candidate) => candidate.kind === kind);
    if (!item) continue;
    if (!lead || byInstantAsc(item.oldestWaitingSince, lead.oldestWaitingSince) < 0) lead = item;
  }
  return lead;
}

type NeedsYouLead =
  | { reason: OwnerItemPushKind; since: string; item: ProjectOwnerItem }
  | { reason: 'ready-to-start' | 'done-request'; since: string; item: null };

/**
 * What the row leads with among the things the owner is asked for in person: the one that has
 * waited longest — and on a tie the four first, then the start request, then the done request, in
 * that fixed order for the reason `leadOwnerItem` gives.
 */
function needsYouLead(project: AttentionProject): NeedsYouLead | null {
  const item = leadOwnerItem(project);
  let lead: NeedsYouLead | null = item
    ? { reason: OWNER_ITEM_PUSH_KINDS[item.kind], since: item.oldestWaitingSince, item }
    : null;
  const requests = [
    ['ready-to-start', startRequestOf(project)],
    ['done-request', doneRequestOf(project)],
  ] as const;
  for (const [reason, request] of requests) {
    if (request && (!lead || byInstantAsc(request.waitingSince, lead.since) < 0)) {
      lead = { reason, since: request.waitingSince, item: null };
    }
  }
  return lead;
}

/** Since when the owner has been asked for what the row names: the lead's own instant. */
function needsYouSince(project: AttentionProject): string | null {
  return needsYouLead(project)?.since ?? null;
}

/**
 * Current servers report FAILED explicitly. The remainder is retained only as rolling-deploy
 * compatibility with an older server, and still keeps failed work in the denominator.
 */
export function failedTaskCount(project: AttentionProject): number {
  if (project.buckets.failed != null) return project.buckets.failed;
  const { running, ready, blocked, done, cancelled } = project.buckets;
  const awaitingVerification = project.buckets.awaitingVerification ?? 0;
  return Math.max(
    0,
    project._count.tasks - running - ready - blocked - awaitingVerification - done - cancelled,
  );
}

/** Whole quiet days, or null when the timestamp is missing, invalid, future, or still fresh. */
function quietDays(lastActivityAt: string | null, now: number): number | null {
  const rank = instantRank(lastActivityAt);
  if (rank === Number.NEGATIVE_INFINITY) return null;
  const quiet = now - rank;
  return quiet < QUIET_MS ? null : Math.floor(quiet / DAY_MS);
}

/** The queue owns work, even when no task or coordinator session is running. */
function integrationIsActive(project: { integration?: ProjectListIntegration | null }): boolean {
  return (project.integration?.activeJobCount ?? 0) > 0;
}

/**
 * Why an OPEN project needs a visible attention signal.
 *
 * Raw FAILED counts are evidence, never a human-attention rule: a failed task is reported by the
 * row's own status, and it is a durable open blocker — not the tally — that says somebody must act.
 */
export function attentionReasonOf(project: AttentionProject, now: number): AttentionReason | null {
  if (project.status !== 'OPEN') return null;

  // An item sitting on the OWNER outranks everything else the row could say: it is the one fact
  // that names a piece of work a person has to go and do, and the four of them are what mock 1's
  // chips print. Not `attention?.userBlockers` — a blocker is a tag somebody applied, and this is
  // an exception the platform routed to them and is waiting for. A coordinator asking to start the
  // project is the fifth, and asking to record it done the sixth, in the same tier: whichever has
  // waited longest is the one named.
  const lead = needsYouLead(project);
  if (lead) return lead.reason;

  if (autoRemediationBlockerCount(project) > 0) return 'auto-remediation';
  if ((project.attention?.userBlockers ?? 0) > 0) return 'needs-user';

  const platformWorking = integrationIsActive(project) || project.coordinatorActivity?.working === true;
  const quiet = platformWorking ? null : quietDays(project.lastActivityAt, now);
  if (project.buckets.running > 0 && quiet !== null) return 'no-activity-running';
  if (project.buckets.running === 0 && project.buckets.ready > 0 && quiet !== null) {
    return 'no-activity-ready';
  }

  // Task work may be finished while a landing exception is still unresolved. Name the exception
  // before the task tally so an all-DONE project cannot hide failed checks behind settled work.
  if (project.attention?.coordinatorItems) return 'coordinator-handling';

  const { running, ready, blocked, done, cancelled } = project.buckets;
  const awaitingVerification = project.buckets.awaitingVerification ?? 0;
  if (
    !platformWorking
    && running + ready + blocked + awaitingVerification + failedTaskCount(project) === 0
    && done + cancelled > 0
  ) return 'ready-to-close';

  return null;
}

/**
 * Every project lands in exactly one lane. A routed control-plane repair is stronger than fresh
 * execution; otherwise attention takes priority once a run has gone quiet or no work is active.
 */
export function attentionSectionOf(project: AttentionProject, now: number): AttentionSectionKey {
  if (project.status !== 'OPEN') return 'completed';
  const reason = attentionReasonOf(project, now);

  // These blockers are not passive metadata: they are canonical work Orbit has already routed to
  // its coordinator/system. Keeping the row in Running would hide the broken control loop behind
  // unrelated fresh activity in the same project.
  if (reason === 'auto-remediation') return 'attention';

  // Nor is an item waiting on a person passive metadata, and it is stronger still: mock 1 keeps a
  // project with four tasks in flight in Needs attention while its branch waits to be merged.
  // Fresh activity is ordinary by comparison — somebody is asking the reader for something.
  if (isNeedsYouReason(reason)) return 'attention';

  if (integrationIsActive(project) || project.coordinatorActivity?.working === true) return 'running';

  const quietRunning = project.buckets.running > 0
    && quietDays(project.lastActivityAt, now) !== null;
  if (project.buckets.running > 0 && !quietRunning) return 'running';

  // A coordinator working an exception is the project moving; it earns the lane its activity
  // earns, which is where mock 1 draws it — brand chip, Running section (§7.1 V2).
  if (reason && reason !== 'coordinator-handling') return 'attention';
  if (reason === 'coordinator-handling' && project.buckets.ready === 0) return 'waiting';
  if (project._count.tasks === 0) return 'definition';
  if (project.buckets.ready > 0) return 'ready';
  if (project.buckets.blocked > 0 || (project.buckets.awaitingVerification ?? 0) > 0) {
    return 'waiting';
  }
  // A normal failure is waiting on its automatic continuation, not waiting on the owner.
  if (failedTaskCount(project) > 0) return 'waiting';

  // Current payloads are exhaustive, so reaching this fallback means an inconsistent or mixed-
  // version payload. It is safer to ask for definition than to claim work is running or waiting
  // when neither fact exists.
  return 'definition';
}

const ATTENTION_REASON_RANK: Record<AttentionReason, number> = {
  // One tier, not five: which of the four items — or a request to start — an owner is asked about
  // is a fact about the project, and the reader's queue is that they are asked at all. Inside the
  // tier the longest wait goes first, which is what the chip beside it prints.
  'approve-merge-to-main': 1,
  'coordinator-question': 1,
  'escalated-to-you': 1,
  'fuse-paused': 1,
  'landed-without-confirmation': 1,
  'ready-to-start': 1,
  'done-request': 1,
  'needs-user': 2,
  'auto-remediation': 3,
  'no-activity-running': 4,
  'no-activity-ready': 5,
  'ready-to-close': 6,
  // Never drawn in this lane — a coordinator's exception does not move a row — so this number
  // orders nothing. It is here because the `Record` is what makes a new reason a compile error
  // rather than a row that sorts as if it had no reason at all.
  'coordinator-handling': 7,
};

const ATTENTION_SEVERITY_RANK: Record<NonNullable<ProjectAttentionSummary['maxSeverity']>, number> = {
  CRITICAL: 0,
  WARNING: 1,
  INFO: 2,
};

const ATTENTION_SEVERITY_LABEL = {
  CRITICAL: 'projects.projectSeverityCritical',
  WARNING: 'projects.projectSeverityWarning',
  INFO: 'projects.projectSeverityInfo',
} as const satisfies Record<NonNullable<ProjectAttentionSummary['maxSeverity']>, MessageKey>;

/** Compact age for the human-attention chip. Future/invalid instants make no age claim. */
function elapsedDayLabel(at: string | null | undefined, now: number, t: TranslateFn = englishT): string | null {
  const rank = instantRank(at);
  if (rank === Number.NEGATIVE_INFINITY || rank > now) return null;
  const days = Math.floor((now - rank) / DAY_MS);
  return days === 0 ? `<${t('sessions.ownerRequestSpanDays', { count: String(1) })}` : t('sessions.ownerRequestSpanDays', { count: String(days) });
}

const MINUTE_MS = 60 * 1000;
const HOUR_MS = 60 * MINUTE_MS;

/**
 * How long an item has been waiting, for the chips that name one: `20m`, `2h`, `3d`.
 *
 * Finer than `elapsedDayLabel` because of what it is attached to. A day is the right resolution for
 * "this project has gone quiet" — nothing about it changed at 4pm — while a merge approval or a
 * question is an errand, and the owner reads a half-hour wait and an eighteen-hour one differently.
 * Past a day the two agree, and both say `<n>d`.
 */
export function elapsedLabel(at: string | null | undefined, now: number, t: TranslateFn = englishT): string | null {
  const rank = instantRank(at);
  if (rank === Number.NEGATIVE_INFINITY || rank > now) return null;
  const waited = now - rank;
  if (waited < MINUTE_MS) return `<${t('sessions.ownerRequestSpanMinutes', { count: String(1) })}`;
  if (waited < HOUR_MS) return t('sessions.ownerRequestSpanMinutes', { count: String(Math.floor(waited / MINUTE_MS)) });
  if (waited < DAY_MS) return t('sessions.ownerRequestSpanHours', { count: String(Math.floor(waited / HOUR_MS)) });
  return t('sessions.ownerRequestSpanDays', { count: String(Math.floor(waited / DAY_MS)) });
}

/** What the coordinator is doing with the item it holds, by the item's kind (§7.1 V2). Work not seen
 *  on its line (§10.7) is said in the words its `need` uses — "Not on the line yet" — which R29-10
 *  settled as the final phrase for both lists (`SESSION_PROJECT_COORDINATOR_COPY`). */
export const COORDINATOR_LEAD_COPY = {
  INTEGRATION_CONFLICT: 'projects.projectLeadConflict',
  INTEGRATION_CHECK_FAILED: 'projects.projectLeadCheckFailed',
  INTEGRATION_ERROR: 'projects.projectLeadIntegrationError',
  TASK_FAILED: 'projects.projectLeadTaskFailed',
  CHECK_UNAVAILABLE: 'projects.projectLeadCheckUnavailable',
  DELIVERY_REVIEW: 'projects.projectLeadDeliveryReview',
  LANDING_UNOBSERVED: 'projects.projectLeadUnobserved',
} as const satisfies Record<CoordinatorLeadKind, MessageKey>;

/**
 * What the row says the owner must do, by the item's kind — the words the waiting time is appended
 * to (§7.1 V2).
 *
 * A `Record` over a closed set, like `ATTENTION_REASON_RANK`: a fifth owner-facing kind is a
 * sentence somebody has to write, and it should say so at the compiler rather than draw an empty
 * chip nobody looks at twice.
 */
const OWNER_ITEM_SAYS: Record<OwnerItemKind, (item: ProjectOwnerItem, main: string, t: TranslateFn) => string> = {
  PROMOTION_APPROVAL: (_item, main, t) => t('projects.projectNeedsMergeApproval', { main }),
  COORDINATOR_QUESTION: (item, _main, t) => t('projects.projectNeedsAnswer', { count: item.count }),
  ESCALATED: (item, _main, t) => t('projects.projectNeedsEscalated', { count: String(item.count) }),
  FUSE_PAUSED: (_item, _main, t) => t('projects.projectFusePaused'),
  LANDED_WITHOUT_CONFIRMATION: (_item, _main, t) => t('projects.projectNeedsLandedUnconfirmed'),
};

/** The fifth, in the words the coordinator's session row and its pinned strip say it
 *  (`READY_TO_START`, lib/projectStart.ts): its coordinator has asked to start the project. */
const readyToStartSays = (t: TranslateFn = englishT) => t('projects.projectNeedsStart'); export const READY_TO_START_SAYS = readyToStartSays();

/** The sixth, in the words the coordinator's session row and the project page say it
 *  (`READY_TO_CLOSE`, lib/projectDone.ts): its coordinator has asked to record the project done. */
const readyToCloseSays = (t: TranslateFn = englishT) => t('projects.projectNeedsClose'); export const READY_TO_CLOSE_SAYS = readyToCloseSays();

/** Returns a new array; the React Query cache's array is never sorted in place. */
export function orderWithinSection<T extends AttentionProject>(
  key: AttentionSectionKey,
  projects: readonly T[],
  now: number,
): T[] {
  return [...projects].sort((a, b) => {
    if (key === 'attention') {
      const left = attentionReasonOf(a, now);
      const right = attentionReasonOf(b, now);
      const byReason = (left ? ATTENTION_REASON_RANK[left] : Number.MAX_SAFE_INTEGER)
        - (right ? ATTENTION_REASON_RANK[right] : Number.MAX_SAFE_INTEGER);
      if (byReason) return byReason;
      if (isNeedsYouReason(left) && isNeedsYouReason(right)) {
        const byWait = byInstantAsc(needsYouSince(a), needsYouSince(b));
        if (byWait) return byWait;
      }
      if (
        (left === 'needs-user' && right === 'needs-user') ||
        (left === 'auto-remediation' && right === 'auto-remediation')
      ) {
        const leftSeverity = a.attention?.maxSeverity;
        const rightSeverity = b.attention?.maxSeverity;
        const bySeverity = (leftSeverity ? ATTENTION_SEVERITY_RANK[leftSeverity] : Number.MAX_SAFE_INTEGER)
          - (rightSeverity ? ATTENTION_SEVERITY_RANK[rightSeverity] : Number.MAX_SAFE_INTEGER);
        if (bySeverity) return bySeverity;
        const byAttentionAge = byInstantAsc(
          a.attention?.attentionSinceAt,
          b.attention?.attentionSinceAt,
        );
        if (byAttentionAge) return byAttentionAge;
      }
      return byInstantAsc(a.lastActivityAt, b.lastActivityAt) || byId(a, b);
    }
    if (key === 'running' || key === 'completed') {
      return byInstantDesc(a.lastActivityAt, b.lastActivityAt) || byId(a, b);
    }
    if (key === 'definition') {
      return a.title.localeCompare(b.title) || byId(a, b);
    }
    return byInstantAsc(a.lastActivityAt, b.lastActivityAt) || byId(a, b);
  });
}

/** The complete index contract: fixed lanes, total classification, and a visible order per lane. */
export function projectAttentionSections<T extends AttentionProject & SectionProject>(
  all: readonly T[],
  now: number, t: TranslateFn = englishT,
): ProjectSection<T>[] {
  return SECTIONS.map((section) => ({
    ...section,
    title: t(section.title),
    note: t(section.note),
    projects: orderWithinSection(
      section.key,
      all.filter((project) => attentionSectionOf(project, now) === section.key),
      now,
    ),
  }));
}

export type AttentionChipTone = 'warning' | 'brand';

export interface AttentionChip {
  tone: AttentionChipTone;
  text: string;
}

/** The row-level explanation for why a project leads the page. */
export function attentionChipOf(project: AttentionProject, now: number, t: TranslateFn = englishT): AttentionChip | null {
  const reason = attentionReasonOf(project, now);
  if (!reason) return null;

  // The coordinator asked to start the project, and has been waiting this long for the owner to.
  if (reason === 'ready-to-start') {
    const age = elapsedLabel(startRequestOf(project)?.waitingSince, now, t);
    return { tone: 'warning', text: [readyToStartSays(t), age].filter(Boolean).join(' · ') };
  }

  // The coordinator asked to record the project done, and has been waiting this long.
  if (reason === 'done-request') {
    const age = elapsedLabel(doneRequestOf(project)?.waitingSince, now, t);
    return { tone: 'warning', text: [readyToCloseSays(t), age].filter(Boolean).join(' · ') };
  }

  // What the owner has to go and do, and how long it has been waiting for them. The four are one
  // sentence with the kind's own words in it, so the chip and the phone's banner and the card that
  // opens behind the tap all name the same thing (§7.6 V12).
  if (isOwnerItemReason(reason)) {
    const item = leadOwnerItem(project);
    if (!item) return null;
    const age = elapsedLabel(item.oldestWaitingSince, now, t);
    const says = OWNER_ITEM_SAYS[item.kind](item, mainBranchName(project.mainBranch), t);
    return { tone: 'warning', text: [says, age].filter(Boolean).join(' · ') };
  }

  if (reason === 'coordinator-handling') {
    const held = project.attention?.coordinatorItems;
    if (!held) return null;
    const age = elapsedLabel(held.oldestWaitingSince, now, t);
    return {
      tone: 'brand',
      text: [t('projects.projectCoordinator'), t(COORDINATOR_LEAD_COPY[held.leadKind]), age].filter(Boolean).join(' · '),
    };
  }

  if (reason === 'needs-user') {
    const blockers = project.attention?.userBlockers ?? 0;
    const severity = project.attention?.maxSeverity;
    const age = elapsedDayLabel(project.attention?.attentionSinceAt, now, t);
    return {
      tone: 'warning',
      text: [
        t('common.needsYou'),
        severity ? t(ATTENTION_SEVERITY_LABEL[severity]) : null,
        age,
        t('projects.projectBlockerCount', { count: blockers }),
      ].filter(Boolean).join(' · '),
    };
  }

  if (reason === 'auto-remediation') {
    const blockers = autoRemediationBlockerCount(project);
    const userBlockers = project.attention?.userBlockers ?? 0;
    const severity = project.attention?.maxSeverity;
    const age = elapsedDayLabel(project.attention?.attentionSinceAt, now, t);
    return {
      tone: 'warning',
      text: [
        t('projects.projectAutoRemediation'),
        t('projects.projectCoordinatorOwned'),
        severity ? t(ATTENTION_SEVERITY_LABEL[severity]) : null,
        age,
        t('projects.projectBlockerCount', { count: blockers }),
        userBlockers > 0 ? t('projects.projectNeedYou', { count: String(userBlockers) }) : null,
      ].filter(Boolean).join(' · '),
    };
  }

  if (reason === 'ready-to-close') {
    const { running, ready, blocked, done, cancelled } = project.buckets;
    const awaitingVerification = project.buckets.awaitingVerification ?? 0;
    const failed = failedTaskCount(project);
    const settled = done + cancelled;
    return {
      tone: 'brand',
      text: t('projects.projectSettledStillOpen', { settled: String(settled), total: String(running + ready + blocked + awaitingVerification + failed + settled) }),
    };
  }

  const days = quietDays(project.lastActivityAt, now);
  if (days === null) return null;
  if (reason === 'no-activity-running') {
    return { tone: 'warning', text: t('projects.projectQuietRunning', { days: String(days) }) };
  }
  return { tone: 'warning', text: t('projects.projectQuietReady', { days: String(days) }) };
}

/** Where a project's finished work lands, as the row states it beside the title. */
export interface IntegrationChip {
  /** The branch's name. On a `MAIN` line it is the upstream the project merges into. */
  text: string;
  /** Whether to draw the branch mark: a project branch is a branch, `main` is where everything
   *  ends up, and the mock marks only the first. */
  branch: boolean;
}

/**
 * The line a row lands on (§7.1 V1/V2): `project/bg-jobs` for a project branch, `main` for a project
 * that merges straight into it.
 *
 * Stated in the branch's own name rather than as the word "main" always: a project whose upstream
 * is called `master` or `develop` would otherwise be told a branch it does not merge into. Nothing
 * at all when no line has been decided and nothing has integrated — a project that has not chosen
 * is not one that chose main.
 */
export function integrationChipOf(project: AttentionProject): IntegrationChip | null {
  const integration = project.integration;
  if (!integration) return null;
  return { text: integration.ref, branch: integration.line === 'PROJECT_BRANCH' };
}

// ── The sidebar's Projects group ─────────────────────────────────────────────────────────────

/**
 * A project as the sidebar's Projects group reads it off `GET /projects?status=OPEN`: which ones it
 * lists, in what order, and with which marks — the iPhone drawer's rows (OrbitKit
 * `ProjectAttention.drawerProjects` / `drawerMark`), so the two rails agree about one project.
 */
export interface SidebarProject extends ProjectSidebarPause, WorkAccess {
  id: string;
  title: string;
  status: 'OPEN' | 'DONE' | 'CANCELLED';
  createdAt: string;
  /** Null for a project nobody has started; absent from a server that predates it. */
  startedAt?: string | null;
  lastActivityAt: string | null;
  buckets: Pick<ProjectPanoramaBuckets, 'running'>;
  /** Absent on a server that predates sidebar task progress. */
  taskCounts?: ProjectSidebarTaskCounts;
  attention?: Pick<ProjectAttentionSummary, 'ownerItems' | 'startRequest'> &
    Partial<Pick<ProjectAttentionSummary, 'doneRequest'>> &
    Partial<Pick<ProjectAttentionSummary, 'coordinatorItems'>> | null;
  /** Absent from a server that predates it; null on a project with no coordinator bound. */
  coordinatorActivity?: ProjectListCoordinatorActivity | null;
  /** The workspace its coordinator runs in, which lists the project; null with none, absent from an older server. */
  coordinatorWorkspaceId?: string | null;
  integration?: ProjectListIntegration | null;
  /** The project's main branch by name, which its landing line names; null with no repository
   *  bound and absent from an older server, and then it is main. */
  mainBranch?: string | null;
}

/** The five owner items this project is waiting on the reader for, of the kinds this build names. */
function waitingOwnerItems(project: SidebarProject) {
  if (project.status !== 'OPEN') return [];
  return (project.attention?.ownerItems ?? []).filter(
    (item) => OWNER_ITEM_KINDS.includes(item.kind) && item.count > 0,
  );
}

/** The coordinator's request to start this project, while it is open and waiting on the reader. */
function waitingStartRequest(project: SidebarProject): { waitingSince: string } | null {
  if (project.status !== 'OPEN') return null;
  return project.attention?.startRequest ?? null;
}

/** The coordinator's request to record this project done, while it is open and waiting on the reader. */
function waitingDoneRequest(project: SidebarProject): { waitingSince: string } | null {
  if (project.status !== 'OPEN') return null;
  return project.attention?.doneRequest ?? null;
}

/**
 * How many items wait on the reader in this project — a merge to approve, a question, an
 * escalation, a pause, and a coordinator asking to start it or to record it done — together: the
 * row's amber count. A project that merely went quiet counts nothing; that is not something the
 * reader was asked for.
 */
export function projectNeedsYouCount(project: SidebarProject): number {
  return waitingOwnerItems(project).reduce((sum, item) => sum + item.count, 0)
    + (waitingStartRequest(project) ? 1 : 0)
    + (waitingDoneRequest(project) ? 1 : 0);
}

/** Work in flight: a task, the coordinator, or a queued/running integration job. */
export function projectIsWorking(
  project: Pick<SidebarProject, 'buckets' | 'coordinatorActivity' | 'integration'>,
): boolean {
  return project.buckets.running > 0 || project.coordinatorActivity?.working === true
    || integrationIsActive(project);
}

/** The project's newest activity: its latest task write, or its coordinator's latest turn. */
function latestActivity(project: SidebarProject): string | null {
  const turn = project.coordinatorActivity?.lastTurnAt ?? null;
  return instantRank(turn) > instantRank(project.lastActivityAt) ? turn : project.lastActivityAt;
}

/** When the reader was first asked — the oldest of the items waiting on them. */
function oldestWait(project: SidebarProject): string | null {
  let oldest: string | null = null;
  const waits = [
    waitingStartRequest(project)?.waitingSince,
    waitingDoneRequest(project)?.waitingSince,
    ...waitingOwnerItems(project).map((item) => item.oldestWaitingSince),
  ];
  for (const since of waits) {
    if (since == null) continue;
    if (oldest === null || byInstantAsc(since, oldest) < 0) oldest = since;
  }
  return oldest;
}

/**
 * The group's rows: open projects only; the ones waiting on the reader first, longest wait first;
 * then by the newest activity; then the newest project. Returns a new array.
 */
export function sidebarProjects<T extends SidebarProject>(all: readonly T[]): T[] {
  return all
    .filter((project) => project.status === 'OPEN')
    .sort((a, b) => {
      const aNeeds = projectNeedsYouCount(a) > 0;
      const bNeeds = projectNeedsYouCount(b) > 0;
      if (aNeeds !== bNeeds) return aNeeds ? -1 : 1;
      if (aNeeds) {
        const byWait = byInstantAsc(oldestWait(a), oldestWait(b));
        if (byWait !== 0) return byWait;
      }
      const byActivity = byInstantDesc(latestActivity(a), latestActivity(b));
      if (byActivity !== 0) return byActivity;
      const byCreated = byInstantDesc(a.createdAt, b.createdAt);
      if (byCreated !== 0) return byCreated;
      return a.id.localeCompare(b.id);
    });
}
