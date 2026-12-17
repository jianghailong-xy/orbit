import {
  BRIEF_QUIET_MS,
  type BriefItem,
  type BriefProject,
  type OpenItemAssigneeReason,
  type OwnerItemKind,
  type ProjectListAttention,
  type ProjectListCoordinatorActivity,
  type ProjectOpenItemRow,
  type ProjectOpenItemsView,
} from '@orbit/shared';
import type { ProjectBlocker } from '../components/ProjectBlockers';

/**
 * What the Brief reads off one `GET /projects` row (contract §13.8). Only fields that endpoint's
 * list producer writes (`ProjectsService.loadList`): `mainBranch` and `coordinatorActivity` are on
 * every row it serves, `attention` is never absent.
 */
export interface BriefListProject {
  id: string;
  title: string;
  _count: { tasks: number };
  lastActivityAt: string | null;
  attention?: ProjectListAttention;
  coordinatorActivity?: ProjectListCoordinatorActivity | null;
  mainBranch?: string | null;
}

/**
 * Which of the two wording reads one project needs, from what the list already says it holds:
 * `GET /projects/:id/open-items` for its owner items and its start and done requests, and the
 * detail read's `blockers.open` for its USER-owned blockers. A project the list says nothing about
 * is read for neither.
 */
export function briefReadsFor(project: BriefListProject): { openItems: boolean; blockers: boolean } {
  const attention = project.attention;
  return {
    openItems: (attention?.ownerItems?.length ?? 0) > 0
      || Boolean(attention?.startRequest)
      || Boolean(attention?.doneRequest),
    blockers: (attention?.userBlockers ?? 0) > 0,
  };
}

/** The later of the project's last task write and its coordinator's last turn (§13.6). */
export function briefLastActivityAt(project: BriefListProject): string | null {
  const task = project.lastActivityAt;
  const turn = project.coordinatorActivity?.lastTurnAt ?? null;
  if (!task) return turn;
  if (!turn) return task;
  return Date.parse(turn) > Date.parse(task) ? turn : task;
}

/** The two halves of the Brief's rest line, each a filter on All projects. */
export type BriefRest = 'moved' | 'quiet';

/**
 * Which half of the rest line a project is counted in, or null when it has something for its
 * owner and is drawn in a group instead. The same 24-hour line `briefView` draws.
 */
export function briefRestOf(project: BriefListProject, now: number): BriefRest | null {
  const reads = briefReadsFor(project);
  if (reads.openItems || reads.blockers) return null;
  const at = briefLastActivityAt(project);
  const ms = at ? Date.parse(at) : Number.NaN;
  return !Number.isNaN(ms) && now - ms < BRIEF_QUIET_MS ? 'moved' : 'quiet';
}

/** Every reason an exception ended up with the owner (`OPEN_ITEM_ESCALATION_REASONS`, apiserver). */
const ESCALATION_REASONS: ReadonlySet<OpenItemAssigneeReason> = new Set<OpenItemAssigneeReason>([
  'NO_COORDINATOR',
  'COORDINATOR_ENDED',
  'CHAIN_LIMIT',
  'ESCALATED',
  'HANDED_OVER',
]);

/**
 * Which of the five owner items an open-items row is, or null: the apiserver's `ownerItemKind`
 * (`projects/project-open-item.ts`), the one answer the list's `ownerItems`, the push and Needs you
 * all count by (§13.2), applied to the rows the open-items read serves.
 */
export function briefOwnerKindOf(
  row: Pick<ProjectOpenItemRow, 'kind' | 'assignee' | 'assigneeReason'>,
): OwnerItemKind | null {
  if (row.assignee !== 'OWNER') return null;
  if (row.kind === 'PROMOTION_APPROVAL' || row.kind === 'COORDINATOR_QUESTION'
      || row.kind === 'FUSE_PAUSED' || row.kind === 'LANDED_WITHOUT_CONFIRMATION') {
    return row.kind;
  }
  return ESCALATION_REASONS.has(row.assigneeReason) ? 'ESCALATED' : null;
}

function ownerItemOf(row: ProjectOpenItemRow, kind: OwnerItemKind, view: ProjectOpenItemsView): BriefItem {
  const item: BriefItem = { kind, id: row.itemId, waitingSince: row.waitingSince };
  if (kind === 'COORDINATOR_QUESTION') {
    item.text = row.translation?.question ?? row.question?.question ?? null;
  } else if (kind === 'ESCALATED') {
    item.text = row.title;
  } else if (kind === 'PROMOTION_APPROVAL') {
    item.landingCandidateId = row.landingCandidateId ?? null;
    item.promotionId = row.promotionId;
    const candidate = view.awaitingLandingCandidate;
    item.taskCount = candidate && row.landingCandidateId && candidate.id === row.landingCandidateId
      ? candidate.sourceTaskIds.length
      : null;
  }
  return item;
}

/**
 * One OPEN project as `briefView` reads it, from its list row and the two wording reads.
 * `openItems` / `blockers` are undefined for a project that was not read for them.
 */
export function briefProjectOf(
  project: BriefListProject,
  openItems: ProjectOpenItemsView | undefined,
  blockers: readonly ProjectBlocker[] | undefined,
): BriefProject {
  const items: BriefItem[] = [];
  for (const blocker of blockers ?? []) {
    if (blocker.owner !== 'USER' || blocker.resolvedAt) continue;
    items.push({
      kind: 'BLOCKER',
      id: blocker.id,
      // `coalesce(escalated_at, first_seen_at)`, the list's `attentionSinceAt` expression.
      waitingSince: blocker.escalatedAt ?? blocker.firstSeenAt,
      text: blocker.requiredAction,
      severity: blocker.severity,
    });
  }
  if (openItems) {
    for (const row of openItems.needsYou) {
      const kind = briefOwnerKindOf(row);
      if (kind) items.push(ownerItemOf(row, kind, openItems));
    }
    if (openItems.startRequest) {
      items.push({
        kind: 'START_REQUEST',
        id: openItems.startRequest.itemId,
        waitingSince: openItems.startRequest.waitingSince,
        // A project not started yet: every task it holds is one its plan filed.
        taskCount: project._count.tasks,
      });
    }
    if (openItems.doneRequest) {
      items.push({
        kind: 'DONE_REQUEST',
        id: openItems.doneRequest.itemId,
        waitingSince: openItems.doneRequest.waitingSince,
        gapCount: openItems.doneRequest.doneRequest?.gaps.length ?? null,
      });
    }
  }
  return {
    id: project.id,
    title: project.title,
    mainBranch: openItems?.mainBranch ?? project.mainBranch ?? null,
    lastActivityAt: briefLastActivityAt(project),
    hasCoordinator: Boolean(project.coordinatorActivity),
    items,
  };
}
