import { Prisma } from '@prisma/client';
import type { LandingApprovalOutcome } from './landing-owner-review';
import {
  IntegrationCheckResult,
  OpenItemAction,
  OpenItemChat,
  OpenItemChatRefusal,
  OpenItemDeliveryCard,
  OpenItemFacts,
  OpenItemStage,
  OpenItemWorkSession,
  OpenItemWorkSessionReturnReason,
  OwnerAnswerCard,
  OwnerItemKind,
  OwnerWordsTranslation,
  SessionLifecycleState,
  deriveSessionLifecycleState,
  uuidToBase62,
} from '@orbit/shared';

import {
  branchName,
  landingBranchesFor,
  mainBranchOf,
  taskLanding,
  taskLandingSql,
} from './project-criterion-landing';
import {
  releaseWasFailure,
  releaseWasFailureSql,
  sessionHasEnded as releasedSessionHasEnded,
  sessionHeldSql,
} from '../common/session-release';
import { evidenceUndecidedOwed } from './evidence-undecided';
import { IN_FLIGHT_JOB_STATES_SQL } from './in-flight-job-states';
import { LIVE_PROMOTION_STATES } from './project-promotion';
import {
  doorsForOpenItem,
  failureClassForOpenItem,
  openItemActionsFromDoors,
  openItemDoorMessageNames,
  sourceJobForOpenItem,
  type OpenItemDoorInput,
  type OpenItemDoorMessageNames,
} from './open-item-doors';
import type { PrismaService } from '../prisma/prisma.service';
import { LANDING_FIX_TURN_KEY_PREFIX } from '../sessions/landing-fix-turn-key';
import { TURN_STATE_SELECT } from '../sessions/session-turn-state';
import { runLastWords } from './run-last-words';

/** Nest token for the post-commit delivery edge, kept structural to avoid a service import cycle. */
export const PROJECT_OPEN_ITEM_DELIVERY = 'PROJECT_OPEN_ITEM_DELIVERY';
export interface ProjectOpenItemDelivery {
  deliverForTasks(taskIds: ReadonlyArray<string | null | undefined>): Promise<void>;
}

/**
 * Exception items: what a project owes somebody a decision about
 * (`docs/project-integration-line-contract.md` §4).
 *
 * This module is the part that runs INSIDE the transaction that wrote the fact — the task failure
 * (§4.3), and the drain that takes an item's turn off a conversation's queue unrun (§4.4 X-D5). What
 * happens after that transaction commits — delivering an item to the coordinator, handing one to the
 * owner, resolving one whose task moved on — is `project-open-item.service.ts`, because it writes
 * turns and needs services this one deliberately does not import.
 *
 * The closed sets below are the same ones migration 0273 spells as CHECK constraints. They are
 * written out rather than derived from Prisma enums because the columns are `text`: a new kind is a
 * migration, not a deploy that starts writing a value the database has never seen.
 */

/** What an item is about (§4.2), and a coordinator's request to start its project
 *  (`START_REQUEST`, `project-start-request.ts`; migration 0333) or to have it recorded done
 *  (`DONE_REQUEST`, `project-done-request.ts`; migration 0345). `DELIVERY_REVIEW` (0375) is a
 *  finished delivery whose landing somebody has to decide — files outside its declaration, a
 *  branch git refused, or a written reason for keeping a completion criterion Orbit questioned —
 *  put to the coordinator first. `LANDING_LEASE_EXPIRED` (0439) is the owner's: the escalation
 *  clock opens it when a RUNNING job's current claim has been LEASE_EXPIRED for fifteen minutes
 *  (§4.6 X-E5), so that the owner can abandon an attempt whose runner stopped reporting.
 *  `LANDING_UNOBSERVED` (0453) is a finished task's work not yet seen on its line, put to the
 *  coordinator first; `LANDED_WITHOUT_CONFIRMATION` (0453) is the owner's item about work that
 *  reached main without their confirmation (§10.7). `EVIDENCE_UNDECIDED` (1110) was the owner's item
 *  about a task's latest evidence revision left undecided past its project's window. It is retired:
 *  nothing opens one, no reader counts one, and the backstop closes an OPEN one
 *  (`evidence-undecided.ts`). The kind stays for the rows already written. */
export const OPEN_ITEM_KINDS = [
  'INTEGRATION_CONFLICT',
  'INTEGRATION_CHECK_FAILED',
  'INTEGRATION_ERROR',
  'TASK_FAILED',
  'CHECK_UNAVAILABLE',
  'PROMOTION_APPROVAL',
  'COORDINATOR_QUESTION',
  'FUSE_PAUSED',
  'START_REQUEST',
  'DONE_REQUEST',
  'DELIVERY_REVIEW',
  'LANDING_LEASE_EXPIRED',
  'LANDING_UNOBSERVED',
  'LANDED_WITHOUT_CONFIRMATION',
  'EVIDENCE_UNDECIDED',
] as const;
export type OpenItemKind = (typeof OPEN_ITEM_KINDS)[number];

/** Who acts on it: the project's coordinator conversation, or the account owner in person. */
export const OPEN_ITEM_ASSIGNEES = ['COORDINATOR', 'OWNER'] as const;
export type OpenItemAssignee = (typeof OPEN_ITEM_ASSIGNEES)[number];

/** Why it has that assignee — the difference between "this is the ordinary route" and every way an
 *  item ends up with a person: nobody coordinates this project, the conversation ended, the chain
 *  hit its limit, it waited too long, or somebody handed it over. */
export const OPEN_ITEM_ASSIGNEE_REASONS = [
  'DEFAULT',
  'NO_COORDINATOR',
  'COORDINATOR_ENDED',
  'CHAIN_LIMIT',
  'ESCALATED',
  'HANDED_OVER',
] as const;
export type OpenItemAssigneeReason = (typeof OPEN_ITEM_ASSIGNEE_REASONS)[number];

/**
 * Every reason an item ENDED UP with the owner rather than having been theirs all along (§7.1 V1).
 *
 * The four owner-facing kinds are not the seven an item can be about: a merge approval, a question
 * and a pause are the owner's from birth and say so in their own titles, and every exception that
 * reached them — no coordinator, the conversation ended, the chain ran out, the clock took it, or
 * somebody handed it over — is one thing to whoever is being told, "this is yours now".
 */
export const OPEN_ITEM_ESCALATION_REASONS: ReadonlyArray<OpenItemAssigneeReason> = [
  'NO_COORDINATOR',
  'COORDINATOR_ENDED',
  'CHAIN_LIMIT',
  'ESCALATED',
  'HANDED_OVER',
];

/**
 * Exception kinds that belong to the project's coordinator by default (same rule as
 * `EVIDENCE_UNDECIDED`, owner ruling 2026-12-09): always opened for `COORDINATOR`, never
 * auto-escalated to `OWNER` on a clock or unavailable coordinator; only an explicit coordinator
 * `open_item_hand_over` (`HANDED_OVER`) hands one to the owner.
 */
export const COORDINATOR_EXCEPTION_KINDS: ReadonlyArray<OpenItemKind> = [
  'TASK_FAILED',
  'CHECK_UNAVAILABLE',
  'INTEGRATION_CONFLICT',
  'INTEGRATION_CHECK_FAILED',
  'INTEGRATION_ERROR',
  'DELIVERY_REVIEW',
  'LANDING_UNOBSERVED',
];

/** Retired automatic escalation reasons reclaimed back to `COORDINATOR / DEFAULT` by the backstop. */
export const AUTO_ESCALATED_REASONS: ReadonlyArray<OpenItemAssigneeReason> = [
  'ESCALATED',
  'NO_COORDINATOR',
  'COORDINATOR_ENDED',
  'CHAIN_LIMIT',
];

/**
 * Which of the five owner-facing kinds this item is (§7.6 V12/V13), or null when the owner is not
 * the one being asked.
 *
 * The one place that decides it, because three surfaces turn on the same answer and a second
 * derivation of it would be a third: the push that rings a phone, the count the Needs-you banner
 * and the macOS menu bar read, and the chip on the project list. `assignee` is the whole of the
 * negative case — an exception the coordinator is still working on is not the owner's to be told
 * about (owner decision 10), however long it has been open.
 *
 * `LANDED_WITHOUT_CONFIRMATION` is the owner's from birth, like a merge approval: work that reached
 * main without their confirmation is pushed once and counted in Needs-you (owner 2026-10-28, §10.7).
 */
export function ownerItemKind(item: {
  kind: OpenItemKind | string;
  assignee: OpenItemAssignee | string;
  assigneeReason: OpenItemAssigneeReason | string;
}): OwnerItemKind | null {
  if (item.assignee !== 'OWNER') return null;
  if (item.kind === 'PROMOTION_APPROVAL' || item.kind === 'COORDINATOR_QUESTION'
      || item.kind === 'FUSE_PAUSED' || item.kind === 'LANDED_WITHOUT_CONFIRMATION') {
    return item.kind;
  }
  return OPEN_ITEM_ESCALATION_REASONS.includes(item.assigneeReason as OpenItemAssigneeReason)
    ? 'ESCALATED'
    : null;
}

export const OPEN_ITEM_STATES = ['OPEN', 'RESOLVED', 'SUPERSEDED'] as const;
export type OpenItemState = (typeof OPEN_ITEM_STATES)[number];

/** How an item ended. Each one names a fact, not a feeling: every value here is something a reader
 *  can go and check. */
export const OPEN_ITEM_RESOLUTIONS = [
  'LANDED',
  'RETRIED',
  'TASK_DONE',
  'TASK_CLOSED',
  'SUCCESSOR_FILED',
  'PROMOTION_MOVED_ON',
  'HANDLED',
  'APPROVED',
  'DECLINED',
  'ANSWERED',
  'WITHDRAWN',
  'RESUMED',
  /** The claim a `LANDING_LEASE_EXPIRED` item was about moved on: it reported, was released, was
   *  taken over, or its job reached any terminal state (§4.6 X-E5). */
  'JOB_MOVED_ON',
  /** The account owner pressed Accept on a `LANDED_WITHOUT_CONFIRMATION` item (§10.7, 0453). */
  'ACCEPTED',
  /** The task a `LANDING_UNOBSERVED` item was about was declared codeless, with a reason (§10.7,
   *  0453). */
  'CODELESS',
  /** The evidence revision an `EVIDENCE_UNDECIDED` item was about was decided — CONFIRM or SEND_BACK (1110). */
  'DECIDED',
  /** A newer evidence revision replaced the one an `EVIDENCE_UNDECIDED` item was about (1110). */
  'REVISED',
  /** An `EVIDENCE_UNDECIDED` item closed because the owner is no longer asked about undecided evidence (2195). */
  'RETIRED',
] as const;
export type OpenItemResolution = (typeof OPEN_ITEM_RESOLUTIONS)[number];

export const OPEN_ITEM_RESOLVED_BY = ['USER', 'COORDINATOR', 'PLATFORM'] as const;
export type OpenItemResolvedBy = (typeof OPEN_ITEM_RESOLVED_BY)[number];

/** One item's doors, as a reader that has to draw them needs it: the columns the list and the
 *  delivery card both fold into the same answer. */
export interface OpenItemActionsSource {
  kind: OpenItemKind | string;
  assignee: OpenItemAssignee | string;
  taskId: string | null;
  promotionId: string | null;
  fuseEpisodeId: string | null;
  /** Whether this project has a coordinator conversation left to ask again (§4.8) — the one press
   *  that turns on a fact outside the row. */
  askable: boolean;
  /** Optional matrix dimensions carried by newer integration payloads. */
  sourceJob?: string | null;
  failureClass?: string | null;
  phase?: string | null;
  jobKind?: string | null;
  payload?: unknown;
  /** Revision 42 (W9): the item is in its task's own work session's hands (`inWorkSessionHands`). */
  workSession?: boolean;
}

/**
 * The doors that exist for one item today (§4.8): what its kind is decided by, and, for a task's
 * item, who is carrying it. An action nobody can perform is not offered, so the list is derived
 * from the row rather than from the kind alone.
 *
 * One function, because two readers draw it — the project's open-items list and the card recorded
 * beside an item's delivery — and two derivations of one answer are two things free to disagree.
 */
export function openItemActions(source: OpenItemActionsSource): OpenItemAction[] {
  return openItemActionsFromDoors(source);
}

/** One item's "Chat about this", as a reader that has to draw it needs it: the columns that say
 *  where its handling stands, and the project's coordinator conversation. */
export interface OpenItemChatSource {
  assignee: OpenItemAssignee | string;
  /** Whether the coordinator's rerun of it is queued or running (§4.7 H1). */
  handling: boolean;
  /** How the coordinator's handling ended it, on a settled row (§4.7 H2, H3); null on an open one. */
  resolution: 'HANDLED' | 'RETRIED' | null;
  /** The project's coordinator conversation and whether it can be handed a message now, or null
   *  when the project has none. One project's answer, read once for every row of its list. */
  coordinator: { sessionId: string; receiving: boolean } | null;
}

/**
 * "Chat about this" for one item (§4.8): where its handling stands, and whether a message about it
 * can reach the project's coordinator conversation.
 *
 * Not one of `openItemActions`, and on purpose: those are doors that write, each with an owner of
 * its own, and this writes nothing — it is a message the account owner sends to their own
 * conversation. So it is offered on every stage, whoever holds the item, and refused only where the
 * message would have nowhere to go, or would be about an item a newer one has replaced. Who may
 * rerun, merge or close the item is still decided by `openItemActions` and the doors behind it.
 *
 * Whether the conversation can take the message is the same answer every session payload publishes
 * as `canSend`, not `sessionHasEnded`: a conversation that ended and can still be resumed is one a
 * person may write to — a message from its owner is what resumes it — while a platform turn may not.
 */
export function openItemChat(source: OpenItemChatSource): OpenItemChat {
  const stage: OpenItemStage = source.resolution === 'RETRIED' ? 'SUPERSEDED'
    : source.resolution === 'HANDLED' ? 'HANDLED'
      : source.handling ? 'HANDLING'
        : source.assignee === 'OWNER' ? 'WITH_OWNER'
          : 'WITH_COORDINATOR';
  const refusal: OpenItemChatRefusal | null = stage === 'SUPERSEDED' ? 'SUPERSEDED'
    : !source.coordinator ? 'NO_COORDINATOR'
      : !source.coordinator.receiving ? 'COORDINATOR_UNAVAILABLE'
        : null;
  return { sessionId: source.coordinator?.sessionId ?? null, stage, refusal };
}

/**
 * The small row shape needed by the two human-facing next-step projections.
 *
 * It is deliberately wider than `OpenItemActionsSource`: list rows carry state and the tasks
 * filed against them, while a delivery card carries only the immutable item columns.  Keeping
 * those facts optional lets an older reader ask the same pure functions without manufacturing a
 * second, subtly different matrix input.
 */
export interface OpenItemDecisionRow {
  kind?: OpenItemKind | string;
  /** Matrix fixtures sometimes call the same dimension `todoType`. */
  todoType?: OpenItemKind | string;
  assignee: OpenItemAssignee | string;
  taskId?: string | null;
  promotionId?: string | null;
  fuseEpisodeId?: string | null;
  askable?: boolean;
  sourceJob?: string | null;
  failureClass?: string | null;
  phase?: string | null;
  jobKind?: string | null;
  payload?: unknown;
  state?: string | null;
  status?: string | null;
  handledBy?: ReadonlyArray<{ taskId?: string; title?: string; state?: string }>;
  handled_by?: ReadonlyArray<{ taskId?: string; title?: string; state?: string }>;
  handoverNote?: string | null;
  /** Accept the database spelling too: fixtures and raw reads sometimes use snake case. */
  handover_note?: string | null;
  source_job?: string | null;
  failure_class?: string | null;
  /** Revision 42 (W9): the item is in its task's own work session's hands (`inWorkSessionHands`). */
  workSession?: boolean;
  /** The project's main branch by name (`mainBranchOf`), which the next step says a merge reaches;
   *  null or absent with no repository bound, and the sentence then says main. */
  mainBranch?: string | null;
}

function doorInputForRow(row: OpenItemDecisionRow): OpenItemDoorInput {
  return {
    kind: row.kind ?? row.todoType ?? '',
    assignee: row.assignee,
    taskId: row.taskId ?? null,
    promotionId: row.promotionId ?? null,
    fuseEpisodeId: row.fuseEpisodeId ?? null,
    askable: row.askable ?? true,
    sourceJob: row.sourceJob ?? row.source_job,
    failureClass: row.failureClass ?? row.failure_class,
    phase: row.phase,
    jobKind: row.jobKind,
    payload: row.payload,
    workSession: row.workSession,
  };
}

function decisionRowIsClosed(row: OpenItemDecisionRow): boolean {
  const state = row.state ?? row.status;
  return state != null && state !== 'OPEN';
}

function hasLiveFix(row: OpenItemDecisionRow): boolean {
  return [...(row.handledBy ?? []), ...(row.handled_by ?? [])].some((task) => {
    const state = task.state?.toUpperCase();
    return state == null || (state !== 'DONE' && state !== 'CANCELLED');
  });
}

function hasFix(row: OpenItemDecisionRow): boolean {
  return (row.handledBy?.length ?? 0) + (row.handled_by?.length ?? 0) > 0;
}

/**
 * The short reason an owner sees beside an owner item in a session row.
 *
 * Escalated rows intentionally retain their original kind in the open-item query.  Reading that
 * kind here means the signal needs no follow-up query (and does not collapse every exception into
 * the unhelpful word "Escalated").  These are also the words used by the clients for the card kind.
 */
export function ownerItemNeed(kind: OpenItemKind | string): string {
  switch (kind) {
    case 'INTEGRATION_CONFLICT': return 'Merge conflict';
    case 'INTEGRATION_CHECK_FAILED': return 'Checks failed';
    case 'INTEGRATION_ERROR': return 'Integration error';
    case 'TASK_FAILED': return 'Task failed';
    case 'CHECK_UNAVAILABLE': return 'The check could not run';
    case 'PROMOTION_APPROVAL': return 'Approve merge to main';
    case 'COORDINATOR_QUESTION': return 'Question from coordinator';
    case 'FUSE_PAUSED': return 'Paused';
    case 'START_REQUEST': return 'Ready to start';
    case 'DONE_REQUEST': return 'Ready to close';
    case 'DELIVERY_REVIEW': return 'Delivery review';
    case 'LANDING_LEASE_EXPIRED': return 'Runner stopped reporting';
    case 'LANDING_UNOBSERVED': return 'Not on the line yet';
    case 'LANDED_WITHOUT_CONFIRMATION': return 'Landed without your confirmation';
    case 'EVIDENCE_UNDECIDED': return 'Evidence waiting for a decision';
    default: return 'Exception';
  }
}

/** Backwards-friendly alias for callers that name the field rather than the owner surface. */
export const openItemNeed = ownerItemNeed;

function primaryActionPreference(row: OpenItemDecisionRow): OpenItemAction[] {
  const sourceJob = sourceJobForOpenItem(doorInputForRow(row));
  const owner = row.assignee === 'OWNER';
  // §10.8: what this item asks the owner for is the Accept.
  if (row.kind === 'CHECK_UNAVAILABLE') return ['RERUN_CHECK', 'EDIT_CHECK'];
  if (row.kind === 'LANDED_WITHOUT_CONFIRMATION') return ['ACCEPT'];
  // Undecided evidence asks the owner to read it: the Review opens the revision.
  if (row.kind === 'EVIDENCE_UNDECIDED') return ['REVIEW'];
  if (owner) return ['ASK_COORDINATOR_AGAIN', 'OPEN_TASK_SESSION', 'RETRY', 'REVIEW', 'ANSWER', 'RESUME'];
  if (row.kind === 'TASK_FAILED') return ['RETRY', 'OPEN_TASK_SESSION', 'OPEN_COORDINATOR', 'CANCEL_TASK'];
  if (row.kind === 'COORDINATOR_QUESTION') return ['ANSWER'];
  if (row.kind === 'FUSE_PAUSED') return ['RESUME'];
  if (row.kind === 'PROMOTION_APPROVAL') return ['REVIEW'];
  if (row.kind === 'START_REQUEST' || row.kind === 'DONE_REQUEST') return [];
  if (row.kind === 'DELIVERY_REVIEW') return ['OPEN_TASK_SESSION', 'RETRY', 'OPEN_COORDINATOR'];
  if (sourceJob === 'CHECK_PROMOTION' || sourceJob === 'LAND_PROMOTION') {
    return ['RETRY', 'REVIEW', 'OPEN_TASK_SESSION', 'OPEN_COORDINATOR'];
  }
  return ['OPEN_TASK_SESSION', 'RETRY', 'OPEN_COORDINATOR', 'CANCEL_TASK'];
}

/**
 * Pick the first compact action backed by this row's actual door cell.
 *
 * `openItemActions` remains the compatibility projection consumed by older clients.  This helper
 * only chooses its lead, and falls back to a directly named door for rows whose legacy identifiers
 * are absent (for example a synthetic matrix fixture).  It never invents an action.
 */
export function primaryAction(row: OpenItemDecisionRow): OpenItemAction | undefined {
  if (decisionRowIsClosed(row)) return undefined;
  const input = doorInputForRow(row);
  const doors = doorsForOpenItem(input);
  const backed = (action: OpenItemAction): boolean => doors.some((candidate) =>
    candidate.implemented && candidate.holder === (row.assignee === 'OWNER' ? 'OWNER' : 'COORDINATOR')
      && candidate.action === action);
  const projected = openItemActionsFromDoors(input);
  for (const action of primaryActionPreference(row)) {
    if (projected.includes(action) && backed(action)) return action;
  }
  for (const action of projected) {
    if (backed(action)) return action;
  }
  return doors.find((candidate) => candidate.implemented && candidate.action !== undefined)?.action;
}

function ownerOrCoordinator(row: OpenItemDecisionRow): string {
  return row.assignee === 'OWNER' ? 'You' : 'The coordinator';
}

/**
 * One sentence explaining the next decision for an open item.
 *
 * The dimensions are read through the same door matrix as `openItemActions`; the prose therefore
 * cannot describe a retry, hand-back, or review that this particular cell does not hold.  Status
 * and hand-off facts are handled first because they change the question from "what failed?" to
 * "what is already in motion?".
 */
export function openItemRequiredAction(row: OpenItemDecisionRow): string {
  if (decisionRowIsClosed(row)) return 'This item is already settled — no action is required.';
  if (hasLiveFix(row)) {
    return 'A repair task is already handling this item — let it finish or open the task to see what it needs.';
  }
  if (hasFix(row)) {
    return 'A repair task is linked to this item — inspect its result, then use the available door if the item still needs a decision.';
  }
  const handover = (row.handoverNote ?? row.handover_note ?? '').trim();
  if (handover) {
    return `The coordinator handed this item over with this note: “${handover}” — follow it, then use the available door.`;
  }

  const input = doorInputForRow(row);
  const sourceJob = sourceJobForOpenItem(input);
  const failureClass = failureClassForOpenItem(input);
  const actor = ownerOrCoordinator(row);
  const main = row.mainBranch ?? 'main';
  // §10.5 O-L8: a TASK_BRANCH candidate's failure is about that task's branch, and a MAIN line has no
  // other. Only the owner's cell can ask the coordinator, so the coordinator's own next door is the fix.
  const taskBranch = taskBranchSourceOf(row.payload);
  const subject = taskBranch ? 'This task’s branch' : 'The project branch';
  // The owner's sentence names the coordinator only while this row's own projection holds the press
  // that asks it (`ASK_COORDINATOR_AGAIN`): with no conversation to ask, the card draws no such door,
  // and a sentence offering it would promise a way out the card does not have. The same projection
  // the doors are drawn from, so the two cannot disagree.
  const ownerCannotAsk = row.assignee === 'OWNER'
    && !openItemActionsFromDoors(input).includes('ASK_COORDINATOR_AGAIN');
  const orAsk = (clause: string): string => (ownerCannotAsk ? '' : ` or ${clause}`);
  const orFix = taskBranch && row.assignee !== 'OWNER' ? ' or file a fix task' : orAsk('ask the coordinator to fix it');

  // A check that timed out did not fail on merit, so it falls through to its own sentence below,
  // the owner's as much as the coordinator's.
  // This is the copy approved in the project effect and is intentionally byte-for-byte stable:
  // the three clients render this field, they do not translate it. Its main is the project's main
  // branch by name, so a project on main reads every sentence as it always did.
  if (row.assignee === 'OWNER' && row.kind === 'INTEGRATION_CHECK_FAILED'
      && (sourceJob === 'CHECK_PROMOTION' || sourceJob === 'LAND_PROMOTION')
      && failureClass !== 'CONFLICT' && failureClass !== 'CHECK_TIMED_OUT') {
    return `Nothing on ${taskBranch ? 'this task’s branch' : 'the project branch'} reaches ${main} until this check passes — re-run it${orAsk('ask the coordinator to fix it')}.`;
  }

  if (row.kind === 'COORDINATOR_QUESTION') {
    return row.assignee === 'OWNER'
      ? 'The coordinator is waiting for your answer — choose an option or reply to the question.'
      : 'The coordinator must answer this open question — choose an option or reply to the question.';
  }
  if (row.kind === 'FUSE_PAUSED') return 'The coordinator is paused — resume the project when you are ready.';
  if (row.kind === 'START_REQUEST') return 'The project is ready to start — approve or decline the start request.';
  if (row.kind === 'DONE_REQUEST') return 'The project may be finished — review the work and record it done or send it back.';
  if (row.kind === 'PROMOTION_APPROVAL') {
    return `${actor} must decide whether this promotion reaches ${main} — review it, then approve, decline, or cancel it.`;
  }
  if (row.kind === 'CHECK_UNAVAILABLE') return 'Fix the environment or edit the check, then run the check again.';
  if (row.kind === 'TASK_FAILED') {
    return `${actor} must get this task past its failure — retry it, file a repair task, or close it.`;
  }
  if (row.kind === 'DELIVERY_REVIEW') {
    return `This delivery needs a landing decision — ${actor === 'You' ? 'review it and' : 'review it, then'} retry, repair, or close it.`;
  }
  // §4.6 X-E5's card: the one sentence the contract spells for this kind, byte for byte.
  if (row.kind === 'LANDING_LEASE_EXPIRED') {
    return 'The runner stopped reporting; abandon this landing, or wait for the runner to come back.';
  }
  // §10.7: the branch is the one the item's title names — its line, from the payload it was opened
  // with — and the doors are the ones both holders' cells have.
  if (row.kind === 'LANDING_UNOBSERVED') {
    return `This task’s work is not on ${landingLineOf(row.payload) ?? main} yet — record the commit that carries it, `
      + 'or send the task back to push it.';
  }
  if (row.kind === 'EVIDENCE_UNDECIDED') {
    // No ask-again: the coordinator already had this evidence, and the cell draws no such door.
    return 'The coordinator has not decided this evidence — review it, then confirm it or send it back.';
  }
  if (row.kind === 'LANDED_WITHOUT_CONFIRMATION') {
    // The card's title already says where the work went and that nobody confirmed it: this line is
    // only the decision.
    return 'Accept to keep the change and close this item. To undo the change, use Chat about this to '
      + 'have the coordinator file a revert task.';
  }
  // §10.6 O-J4 · §10.8: the project's observations failing — about its line, not a task — and the door
  // both holders' cells have is the observation itself.
  if (sourceJob === 'OBSERVE_LANDING') {
    const targetRef = filled((row.payload as { targetRef?: unknown } | null | undefined)?.targetRef);
    return `Finished work is not recorded as landed until an observation of ${targetRef ? branchName(targetRef) : main} `
      + 'succeeds — let a runner reach the repository, then look again.';
  }
  if (sourceJob === 'MAIN_SYNC' && failureClass === 'CONFLICT') {
    return 'The project branch cannot move until this sync conflict is repaired — record the fix and reopen the task.';
  }
  if (sourceJob === 'CHECK_PROMOTION' || sourceJob === 'LAND_PROMOTION') {
    if (failureClass === 'CONFLICT') {
      if (taskBranch) {
        return `This task’s branch cannot reach ${main} until this conflict is repaired — file a task that puts its work on ${main}`
          + `${row.assignee === 'OWNER' && !ownerCannotAsk ? ', or ask the coordinator to do it' : ''}.`;
      }
      return `The project branch cannot reach ${main} until this promotion conflict is repaired — create a sync task${orAsk('ask the coordinator to fix it')}.`;
    }
    if (failureClass === 'CHECK_TIMED_OUT') {
      return `${subject} cannot reach ${main} until this check finishes — re-run it with a reason${orFix}.`;
    }
    const outdatedRunner = outdatedRunnerOf(row.payload);
    if (outdatedRunner) return `Update runner ${outdatedRunner}, then run this check again.`;
    if (filled((row.payload as IntegrationItemPayload | null | undefined)?.errorCode) === 'CHECK_KILLED') {
      return `The merge check was killed (likely out of memory) and automatic retries are exhausted — free memory on the runner or re-run it${orFix}.`;
    }
    return `${subject} cannot reach ${main} until this integration is repaired — re-run it${orFix}.`;
  }
  if (failureClass === 'CONFLICT') {
    return `This task cannot reach the project branch until its merge conflict is repaired — fix the task branch${orAsk('ask the coordinator to do it')}.`;
  }
  if (failureClass === 'CHECK_FAILED' || failureClass === 'CHECK_TIMED_OUT') {
    return `This task cannot reach the project branch until its landing check passes — re-run it${orAsk('ask the coordinator to fix it')}.`;
  }
  if (failureClass === 'ERROR') {
    if (filled((row.payload as IntegrationItemPayload | null | undefined)?.errorCode) === 'CHECK_KILLED') {
      return `The landing check was killed (likely out of memory) and automatic retries are exhausted — free memory on the runner or retry it${orAsk('ask the coordinator to fix it')}.`;
    }
    return `This task cannot reach the project branch until the integration error is repaired — retry it${orAsk('ask the coordinator to fix it')}.`;
  }
  return `${actor} must use the available door to move this exception forward.`;
}

/**
 * How a task came to fail (§4.3). Every door that writes `task.status = FAILED`, plus the two the
 * reaper takes a run back through without writing FAILED at all — an attempt that was lost is a
 * failure of the attempt, and the task sitting in the pool again is not somebody having decided so.
 */
export const TASK_FAILURE_HOWS = [
  'ACCEPTANCE_EXIT_MISMATCH',
  'RUN_FAILED',
  'RUNNER_FINALIZED_FAILED',
  'REAPED_API_ERROR',
  'ATTEMPT_LOST_RUNNER_OFFLINE',
  'ATTEMPT_LOST_RUNTIME_NOT_INITIALIZED',
  'ATTEMPT_LOST_CHECKOUT_NOT_PREPARED',
  'REPORTED_FAILED',
] as const;
export type TaskFailureHow = (typeof TASK_FAILURE_HOWS)[number];

/**
 * How many failures one chain of attempts gets before the item goes to the owner instead of the
 * coordinator (§4.5 X-C3). The third failure is the first one no rule allows: the spend fuse permits
 * two retries of a chain, so a third failure is the coordinator having spent what it may spend on
 * this piece of work and still not having it.
 */
export const TASK_FAILURE_CHAIN_LIMIT = 3;

/** Hops the chain walk takes in each direction, the same bound the dependency tail walk uses. */
const MAX_CHAIN_HOPS = 256;

/** Longest error text an item carries. The message built from it is a turn, and a turn has a size. */
const MAX_ERROR_CHARS = 2_000;

/** Every item turn's client id starts here, which is how a drain recognises one on a queue. */
export const OPEN_ITEM_TURN_PREFIX = 'open-item:v1:';

/**
 * The key an item's turn is queued under (§0.3 G6): the item, and the moment its assignee was last
 * decided. A reassignment is a different key, so an item handed back to the coordinator is delivered
 * again rather than replaying the turn its previous assignee had.
 */
export function openItemTurnId(itemId: string, assignedAt: Date): string {
  return `${OPEN_ITEM_TURN_PREFIX}${itemId}:${assignedAt.getTime()}`;
}

/**
 * The item a delivery turn is about, read back off the turn's own key — or null for any other turn.
 *
 * The key is the item's id and the moment its assignee was last decided, which is exactly what a
 * reader of the turn needs to find the row it was built from. Nothing is minted and nothing is
 * looked up: the one write that makes a turn an item's delivery is the same one that names it here.
 */
export function openItemIdOfTurn(clientTurnId: string | null | undefined): string | null {
  // Every reader that is not an item turn answers null here, and a caller reading a column is one
  // of them: this runs on the event-ingest path, where a throw costs a batch of somebody's
  // transcript, and "this turn is not one of ours" is not a fault.
  if (typeof clientTurnId !== 'string' || !clientTurnId.startsWith(OPEN_ITEM_TURN_PREFIX)) return null;
  const rest = clientTurnId.slice(OPEN_ITEM_TURN_PREFIX.length);
  const cut = rest.lastIndexOf(':');
  return cut > 0 ? rest.slice(0, cut) : null;
}

/** Every owner answer's client id starts here (§5.2 R10). */
export const OWNER_ANSWER_TURN_PREFIX = 'owner-answer:v1:';

/**
 * The key an owner's answer is queued under: the question, and the conversation it is being told to.
 *
 * The conversation rather than a moment, because that is what §5.2 R11 counts: a project that
 * rotates its coordinator owes the answer to the new one as well, and one generation reads it once.
 */
export function ownerAnswerTurnId(itemId: string, sessionId: string): string {
  return `${OWNER_ANSWER_TURN_PREFIX}${itemId}:${sessionId}`;
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/**
 * The answer a turn tells, read back off the turn's own key — the item and the conversation
 * `ownerAnswerTurnId` minted it for — or null for any other turn.
 *
 * The same reading `openItemIdOfTurn` makes of an item's delivery, with one difference: a caller may
 * name its own turn under this prefix (no door reserves it), so both halves must be ids before
 * anything reads a row by them. A key that is not two uuids is not one of ours, and on the
 * event-ingest path a lookup by it would throw where "not ours" is all it should say.
 */
export function ownerAnswerCardOfTurn(
  clientTurnId: string | null | undefined,
): { itemId: string; sessionId: string } | null {
  if (typeof clientTurnId !== 'string' || !clientTurnId.startsWith(OWNER_ANSWER_TURN_PREFIX)) return null;
  const rest = clientTurnId.slice(OWNER_ANSWER_TURN_PREFIX.length);
  const cut = rest.lastIndexOf(':');
  if (cut <= 0) return null;
  const itemId = rest.slice(0, cut);
  const sessionId = rest.slice(cut + 1);
  return UUID.test(itemId) && UUID.test(sessionId) ? { itemId, sessionId } : null;
}

/**
 * The answer's turn as a CARD (`OwnerAnswerCard`): which item was answered, and when THIS
 * conversation was handed the answer — the moment its own ANSWER delivery row was written, in the
 * turn's transaction (`acknowledgeAnswer`, `acknowledgeDoneRequestDecline`). Not the moment the owner
 * answered: a coordinator rotated in later is told then (§5.2 R11), and its line says when it was.
 *
 * Read off the delivery row because that row is what makes the turn the platform's: a turn under
 * the key with no row to say it was delivered — a caller's own message, or a delivery whose
 * transaction never committed — is drawn as what it is, the words, as every answer was before this.
 * The row is keyed by the conversation, which the caller has checked is the turn's own.
 */
export async function readOwnerAnswerCard(
  db: Pick<Prisma.TransactionClient, 'projectOpenItemDelivery'>,
  itemId: string,
  sessionId: string,
): Promise<OwnerAnswerCard | null> {
  const delivery = await db.projectOpenItemDelivery.findUnique({
    where: { itemId_sessionId_purpose: { itemId, sessionId, purpose: 'ANSWER' } },
    select: { createdAt: true, item: { select: { id: true, kind: true } } },
  });
  if (!delivery) return null;
  const kind = delivery.item.kind;
  if (kind !== 'COORDINATOR_QUESTION' && kind !== 'DONE_REQUEST') return null;
  return { itemId: delivery.item.id, kind, sessionId, deliveredAt: delivery.createdAt.toISOString() };
}

/** What `ask_owner` files, and what the card renders (§5.2 R7, §4.2). */
export interface CoordinatorQuestion {
  question: string;
  options: Array<{ label: string; description?: string }>;
  /** Index into `options`; null when the coordinator recommended nothing. */
  recommendedOption: number | null;
  blocksTaskIds: string[];
  /** What happens if nobody answers, in the asker's own words. */
  ifUnanswered: string | null;
}

/** How the owner answered: an option, free text, or both. */
export interface OwnerAnswer {
  option?: number;
  /** The owner's words, as they typed them: what every card shows. */
  text?: string;
  /** `text` in the agent language, when Settings › Translation translated it: what the coordinator is told. */
  translation?: OwnerWordsTranslation;
  answeredByUserId: string;
  /** What the answer did to the landing candidate its question was bound to (`landing-owner-review.ts`). */
  landing?: LandingApprovalOutcome;
}

/** Longest question a card shows and a turn carries (§5.2 R7). */
export const MAX_QUESTION_CHARS = 2_000;
/**
 * Longest reason a hand-closing carries (§4.7's "标记已处理").
 *
 * The same bound as a question, and for a comparable reason: this sentence is what somebody reads
 * where the platform could not decide for itself, so it should be a sentence. Longer than that is a
 * report, and a report's home is a task comment or the conversation, not a column on a card.
 */
export const MAX_OPEN_ITEM_RESOLUTION_NOTE = 2_000;
/** A choice is between alternatives; more than four is a conversation, not a card. */
const MAX_OPTIONS = 4;

/** A question as the caller asked it, before it is a row. */
export interface AskedQuestion {
  forRunQuestion?: string;
  question: string;
  options?: Array<{ label: string; description?: string }>;
  recommendedOption?: number;
  blocksTaskIds?: string[];
  ifUnanswered?: string;
}

/** Refused at the door, in the words the caller reads. Thrown as a 400 by the service. */
export class QuestionNotAskable extends Error {}

/**
 * The question, normalized to the five fields every reader of the payload can count on.
 *
 * Every optional field becomes an explicit empty or null rather than an absent key: the card reads
 * this, the turn is built from it, and "the coordinator recommended nothing" is a different fact
 * from "an older build did not record recommendations".
 */
export function coordinatorQuestion(asked: AskedQuestion): CoordinatorQuestion {
  const question = (asked.question ?? '').trim();
  if (!question) throw new QuestionNotAskable('question is required');
  if (question.length > MAX_QUESTION_CHARS) {
    throw new QuestionNotAskable(`question must be at most ${MAX_QUESTION_CHARS} characters`);
  }
  const options = (asked.options ?? []).map((option) => ({
    label: (option?.label ?? '').trim(),
    ...(option?.description?.trim() ? { description: option.description.trim() } : {}),
  }));
  if (options.some((option) => !option.label)) {
    throw new QuestionNotAskable('every option needs a label');
  }
  // Nothing to choose between is a free answer; one option is not a choice at all.
  if (options.length === 1 || options.length > MAX_OPTIONS) {
    throw new QuestionNotAskable(`options must be 0 or 2 to ${MAX_OPTIONS} entries`);
  }
  const recommended = asked.recommendedOption;
  if (recommended !== undefined && recommended !== null) {
    if (!Number.isInteger(recommended) || recommended < 0 || recommended >= options.length) {
      throw new QuestionNotAskable('recommendedOption must name one of the options');
    }
  }
  return {
    question,
    options,
    recommendedOption: recommended ?? null,
    blocksTaskIds: [...new Set(asked.blocksTaskIds ?? [])],
    ifUnanswered: asked.ifUnanswered?.trim() || null,
  };
}

/** The one line under a question's title: what it blocks, and what happens if nobody answers. */
export function questionDetailLine(question: CoordinatorQuestion): string {
  const blocks = question.blocksTaskIds.length > 0
    ? `Blocks ${question.blocksTaskIds.length} task${question.blocksTaskIds.length > 1 ? 's' : ''}`
    : '';
  const unanswered = question.ifUnanswered ? `If you don’t answer: ${question.ifUnanswered}` : '';
  return [blocks, unanswered].filter(Boolean).join(' · ');
}

/** The answer in the words it is shown and told in: the option chosen, the text given, or both. */
export function answerInWords(question: CoordinatorQuestion, answer: OwnerAnswer): string {
  const chosen = answer.option !== undefined ? question.options[answer.option]?.label : undefined;
  return [chosen, answer.text?.trim()].filter(Boolean).join(' — ') || '(no answer given)';
}

/**
 * What the coordinator is told when the owner has answered (§5.2 R10).
 *
 * Built only from rows that no longer change — the question as it was asked, the answer as it was
 * given, the moment it was answered — because a replay under the same key compares the content byte
 * for byte, and a conversation that already read it must not be told a second, differently worded
 * version of the same answer.
 *
 * `redelivered` is set when the conversation told is not the one that asked (§5.2 R11): "you asked"
 * would be false there, and the new coordinator needs to know which work the answer still holds up,
 * named, so it can act on it without a read first. Which tasks still block is read at delivery, once
 * per conversation; the asker's words never carry it.
 */
export function ownerAnswerMessage(
  question: CoordinatorQuestion,
  answer: OwnerAnswer,
  answeredAt: Date,
  redelivered?: { stillBlocks: ReadonlyArray<{ title: string; status: string }> },
): string {
  const asked = redelivered ? 'a previous coordinator of this project asked' : 'you asked';
  // The owner's words as the agent reads them: their translation into the agent language when one was made.
  const words = answer.translation?.text ? { ...answer, text: answer.translation.text } : answer;
  const told = `From Orbit · owner answer: ${asked} "${question.question}". `
    + `The owner answered: ${answerInWords(question, words)} (${answeredAt.toISOString()}).`
    + landingAnswerInWords(answer.landing);
  if (!redelivered) return told;
  const blocking = redelivered.stillBlocks;
  if (blocking.length === 0) return told + ' That question no longer blocks any unfinished task.';
  const named = blocking.slice(0, BLOCKING_TASKS_NAMED).map((task) => `"${task.title}" (${task.status})`);
  const more = blocking.length > BLOCKING_TASKS_NAMED ? ` and ${blocking.length - BLOCKING_TASKS_NAMED} more` : '';
  return told + ` That question still blocks unfinished tasks: ${named.join(', ')}${more}.`;
}

/** What a bound answer did to its landing candidate, as one more sentence of the answer's message. */
function landingAnswerInWords(landing: LandingApprovalOutcome | undefined): string {
  if (!landing) return '';
  const candidate = uuidToBase62(landing.candidateId);
  if (landing.outcome === 'LANDING') {
    return ` That is the owner's approval of landing candidate ${candidate}: Orbit is landing it now (job `
      + `${uuidToBase62(landing.landJobId)}).`;
  }
  if (landing.outcome === 'QUEUED') {
    return ` That is the owner's approval of landing candidate ${candidate}. Another landing holds the line to the `
      + 'same branch, so Orbit recorded the approval and lands this candidate as soon as that landing finishes.';
  }
  if (landing.outcome === 'STALE') {
    return ` The owner picked the option that approves landing candidate ${candidate}, but the candidate's tree or `
      + `the landing policy revision changed after you asked (${landing.code}), so nothing landed. Ask again about `
      + 'the candidate as it stands now.';
  }
  return ` The owner did not pick the option that approves landing candidate ${candidate}, so nothing landed; it `
    + 'stays with you to act on their answer.';
}

/** How many still-blocked tasks a redelivered answer names before counting the rest. */
const BLOCKING_TASKS_NAMED = 5;

/** The columns "has this conversation ended" is decided from. */
export const SESSION_ENDING_SELECT = {
  ...TURN_STATE_SELECT,
  endReason: true,
  lastTurnOutcome: true,
  completedAt: true,
  archivedAt: true,
  deletedAt: true,
  cancelRequestedAt: true,
} as const;

export interface SessionEnding {
  finishedAt: Date | null;
  /** Read through turnStateOf (sessions/session-turn-state.ts). */
  turnState: string | null;
  endReason: string | null;
  lastTurnOutcome: string | null;
  completedAt: Date | null;
  archivedAt: Date | null;
  deletedAt: Date | null;
  cancelRequestedAt: Date | null;
}

/**
 * Whether a conversation is over, for the purposes of §0.3 G6: a platform turn is never what revives
 * one. Wider than `createTurn`'s own refusal on purpose — it also refuses a session filed as
 * Completed and an INTERRUPTED one whose end was recorded, both of which `createTurn` would queue
 * onto, because from the outside those are conversations somebody closed.
 */
export function sessionHasEnded(session: SessionEnding): boolean {
  return Boolean(session.cancelRequestedAt) || releasedSessionHasEnded(session);
}

/** Read whether the chat can send now and whether Ask again can queue on this conversation. */
export async function readCoordinatorReach(
  sessions: { receiveBlockedReasonFor(ownerId: string, sessionId: string): Promise<string | null> },
  ownerId: string,
  project: { coordinatorSessionId: string | null; coordinatorSession: (SessionEnding & { retryAt?: Date | null }) | null },
): Promise<{ askable: boolean; coordinator: { sessionId: string; receiving: boolean } | null }> {
  const blocked = project.coordinatorSessionId
    ? await sessions.receiveBlockedReasonFor(ownerId, project.coordinatorSessionId)
    : null;
  const coordinator = project.coordinatorSessionId && blocked !== 'SESSION_GONE'
    ? { sessionId: project.coordinatorSessionId, receiving: blocked == null }
    : null;
  const session = project.coordinatorSession;
  const askable = coordinator != null && session != null && !conversationIsOver(session)
    && (coordinator.receiving || conversationIsDown(session) || session.retryAt != null);
  return { askable, coordinator };
}

/** Whether neither of the owner's coordinator actions is available. */
export function coordinatorUnreachable(reach: { askable: boolean; coordinator: { receiving: boolean } | null }): boolean {
  return !reach.askable && !reach.coordinator?.receiving;
}

/**
 * Whether a conversation that cannot take a turn right now is only DOWN rather than over: its run
 * FAILED — the provider turned a turn away (a 429, an overload), its sign-in expired, its runner went
 * away — and nobody closed it. No end is recorded and it is still Open, so a retry, the owner's or
 * the auto-retry sweep's, brings the same conversation back.
 *
 * `sessionHasEnded` says yes to it, and is right to for what it guards: a platform turn does not
 * revive a conversation, and `createTurn` refuses a FAILED one anyway. Who an exception item waits
 * for is a different question. Handing every item opened during an outage straight to the owner
 * made them the coordinator's errand-runner for something it recovers from on the next retry
 * (2026-10-02: a merge conflict opened while the coordinator sat FAILED on 429s went to the owner,
 * who had to revive the coordinator and then press "Ask the coordinator again"). So an item stays
 * the coordinator's while it is down, is delivered when its next turn ends (§4.4 X-D4 3), and goes
 * to the owner by the clock if it is not back within the window (§4.6 X-E1).
 *
 * `cancelRequestedAt` is not read: a failed turn and the reaper both write it beside FAILED, to have
 * the runner tear the process down, and neither is anybody ending the conversation.
 */
export function conversationIsDown(session: SessionEnding): boolean {
  // Released by a failure (common/session-release.ts), which already asks that no end was recorded.
  return releaseWasFailure(session)
    && deriveSessionLifecycleState(session) === SessionLifecycleState.OPEN;
}

/** Whether an exception item has no conversation left to wait for: it ended, and is not merely
 *  down (`conversationIsDown`). This, not `sessionHasEnded`, is what hands an item to the owner. */
export function conversationIsOver(session: SessionEnding): boolean {
  return sessionHasEnded(session) && !conversationIsDown(session);
}

/** A task failure, as the door that wrote it knows it. */
export interface TaskFailure {
  taskId: string;
  /** The attempt that failed, when there was one. */
  sessionId: string | null;
  how: TaskFailureHow;
  exitCode?: number;
  expectedExitCode?: number;
  error?: string | null;
}

/** What the caller needs after the commit to deliver the item it just opened. */
export interface RecordedOpenItem {
  itemId: string;
  projectId: string;
  /**
   * The task it is about, when it is about one. A promotion job names no task (§3.4 writes
   * `task_id` NULL deliberately), so an item it opens has none — and the caller has to deliver that
   * one by the item id it is holding, because no read can find it by a task it does not have.
   */
  taskId: string | null;
  assignee: OpenItemAssignee;
}

/** The item kinds an integration job's failure opens (§4.2). One family, because they share every
 *  terminal fact: the task landing, the task going away, or somebody deciding they are handled. */
export const INTEGRATION_ITEM_KINDS: readonly OpenItemKind[] = [
  'INTEGRATION_CONFLICT',
  'INTEGRATION_CHECK_FAILED',
  'INTEGRATION_ERROR',
];

/** The current assignment starts its window only when its ITEM turn reaches the engine.
 * waiting_since moves on "Ask the coordinator again", so an older delivery cannot start it. */
export function openItemDeliveredAt(alias: string): Prisma.Sql {
  const item = Prisma.raw(`"${alias}"`);
  return Prisma.sql`(
    SELECT min(turn."delivered_at")
      FROM "project_open_item_delivery" delivery
      JOIN "conversation_turn" turn
        ON turn."session_id" = delivery."session_id"
       AND turn."client_turn_id" = delivery."client_turn_id"
     WHERE delivery."item_id" = ${item}."id"
       AND delivery."purpose" = 'ITEM'
       AND turn."kind" = 'message'
       AND turn."delivered_at" >= ${item}."waiting_since"
  )`;
}

/**
 * Whether the project's coordinator conversation can still take this item's ITEM turn: it is
 * not filed, trashed or completed, and either live or FAILED with an auto-retry pending. Only then does an undelivered item wait for its receipt with no deadline.
 *
 * A coordinator that is down with no retry coming (`conversationIsDown`, nobody scheduled one) never
 * takes the turn. Without this, its item had no deadline and no owner card for ever, and an
 * INTEGRATION_CONFLICT held every later landing of its lane by M2 with nobody told (production,
 * 2026-11-13 to 11-18: a landing QUEUED 98 h). Such an item goes to the owner by the clock, one
 * window after it opened.
 */
export function openItemCoordinatorCanTake(alias: string): Prisma.Sql {
  const item = Prisma.raw(`"${alias}"`);
  return projectCoordinatorCanTake(Prisma.sql`${item}."project_id"`);
}

/**
 * `openItemCoordinatorCanTake`'s rule for any project, named by the SQL expression `projectId`: its
 * coordinator conversation is not filed, trashed or completed, and live or released by a failure with
 * an auto-retry pending. Parameter-free when `projectId` is. Live is the release column
 * (plan step 4.3) and the failure the release module's question (common/session-release.ts, design §12.3).
 */
export function projectCoordinatorCanTake(projectId: Prisma.Sql): Prisma.Sql {
  return Prisma.sql`EXISTS (
    SELECT 1
      FROM "project" taker_project
      JOIN "session" taker ON taker."id" = taker_project."coordinator_session_id"
     WHERE taker_project."id" = ${projectId}
       AND taker."deleted_at" IS NULL
       AND taker."completed_at" IS NULL
       AND taker."archived_at" IS NULL
       AND (${sessionHeldSql('taker')}
            OR (${releaseWasFailureSql('taker')} AND taker."retry_at" IS NOT NULL)))`;
}

/** Owner-facing lists omit coordinator items still waiting in the queue of a conversation that can
 *  take them (`openItemCoordinatorCanTake`). */
export function openItemVisible(alias: string): Prisma.Sql {
  const item = Prisma.raw(`"${alias}"`);
  return Prisma.sql`(${item}."assignee" <> 'COORDINATOR' OR ${openItemDeliveredAt(alias)} IS NOT NULL
    OR NOT ${openItemCoordinatorCanTake(alias)})`;
}

/**
 * Whether an OPEN item is still owed — whether what it is about can still be put right by whoever it
 * is in front of — as SQL over the `project_open_item` row aliased `alias`. The one definition every
 * reader that shows or counts open items asks, and the one the escalation tick's backstop closes by
 * (`ProjectOpenItemEscalationService.reconcile`).
 *
 * An item is closed by the transaction that moves what it is about: the task landing, the task going
 * away, a candidate leaving the live states (§4.2). That is one edge per fact, written at each door,
 * and a door that misses its edge leaves an item open about something that is gone — escalated to the
 * owner on the clock, pushed to their phone, counted on the badge and, for an integration item, held
 * against every later candidate of the project by M-T11 (2026-10-02: a failed check about a superseded
 * candidate stayed open, with the owner, hours after the project's branch was on main). So the readers
 * do not take OPEN for owed; they ask this, and an edge missed tomorrow leaves nothing in front of
 * anybody.
 *
 * By what the item names:
 *  - a merge card (`PROMOTION_APPROVAL`) is owed while its candidate is READY, the one state the
 *    owner's Merge acts on (`promotionConfirmRefusal`);
 *  - a `LANDING_LEASE_EXPIRED` item, while its job is still RUNNING under the claim generation its
 *    dedupe key names: the fact is that ONE claim's lease, so the first accepted report, a release,
 *    a takeover (which moves the generation) or any terminal state answers it;
 *  - an INTEGRATION_* item about a candidate, while the candidate is live (`LIVE_PROMOTION_STATES`,
 *    BLOCKED among them: a blocked candidate is what such an item waits on somebody to fix);
 *  - an INTEGRATION_* item about a task's landing, while the task is neither cancelled nor replaced —
 *    the two facts `resolveByFact` answers it with. A task that LANDED is deliberately not among
 *    them: the item is about landing on this project's line, and that the work reached some other
 *    branch instead is in no row, so such an item stays owed and the backstop only reports it;
 *    `handling_job_id` does not change this answer while H1 is in flight. H2/H3 are the terminal
 *    edges for a handled item; until one commits, M-T11 and the readers that use this predicate
 *    still count the OPEN item, including an owner-held item under H4;
 *  - a task's failure, while the task still stands where the failure left it: not DONE, not
 *    cancelled, not replaced, and no attempt at it in flight. An attempt is in flight when a live
 *    work session holds the task other than the one the failure came from, or when that same
 *    session was resumed after the item opened — a new message turn on it is a new run at the
 *    task, which is what an auto-retry, a coordinator continuing the conversation and the failed
 *    session card's Retry all are. That is the exact complement of the four facts `resolveByFact`'s first
 *    statement answers a failure with — `TASK_DONE`, `SUCCESSOR_FILED`, `TASK_CLOSED`, `RETRIED` —
 *    read off the same rows, so a failure whose task moved on is owed by nobody and an edge that
 *    missed it leaves nothing in front of anybody;
 *  - a `LANDING_UNOBSERVED` (§10.7), while its task is still DONE, not replaced, not declared
 *    codeless and still NOT_KNOWN (§1.4, `taskLandingSql`): the complement of the endings
 *    `resolveByFact` and the landing edge write — `SUCCESSOR_FILED`, `TASK_CLOSED`, `RETRIED`,
 *    `CODELESS`, `LANDED`;
 *  - an `EVIDENCE_UNDECIDED` (1110), never: the owner is no longer asked about undecided evidence
 *    (`evidenceUndecidedOwed`), so an OPEN one is nobody's and the backstop closes it `RETIRED`;
 *  - a `LANDED_WITHOUT_CONFIRMATION` (§10.7), always — until the owner presses Accept — unless its
 *    task was cancelled or replaced, the two facts `resolveByFact` answers it with;
 *  - anything else — a question, a pause, a request — while it is open: what answers those is a
 *    person, or a fact this predicate has no row for.
 *
 * Parameter-free, like `escalatesAt`: it splices into a statement without moving that statement's
 * placeholders, and its text is the text `scripts/project-liveness-audit.sql` spells, which has no
 * TypeScript to call.
 */
export function openItemOwed(alias: string): Prisma.Sql {
  const item = Prisma.raw(`"${alias}"`);
  const integration = Prisma.raw(INTEGRATION_ITEM_KINDS.map((kind) => `'${kind}'`).join(', '));
  const live = Prisma.raw(LIVE_PROMOTION_STATES.map((state) => `'${state}'`).join(', '));
  const notKnown = Prisma.raw(`(${taskLandingSql('owed_task')}) = 'NOT_KNOWN'`);
  return Prisma.sql`(CASE
      WHEN ${item}."kind" = 'INTEGRATION_CHECK_FAILED' AND ${item}."dedupe_key" LIKE 'ICB:%' THEN true
      WHEN ${item}."kind" = 'LANDING_UNOBSERVED' THEN EXISTS (
        SELECT 1 FROM "task" owed_task
         WHERE owed_task."id" = ${item}."task_id"
           AND owed_task."status" = 'DONE'
           AND owed_task."superseded_by_task_id" IS NULL
           AND owed_task."codeless" = false
           AND ${notKnown})
      WHEN ${item}."kind" = 'LANDED_WITHOUT_CONFIRMATION' THEN (${item}."task_id" IS NULL OR EXISTS (
        SELECT 1 FROM "task" owed_task
         WHERE owed_task."id" = ${item}."task_id"
           AND owed_task."status" <> 'CANCELLED'
           AND owed_task."superseded_by_task_id" IS NULL))
      WHEN ${item}."kind" = 'EVIDENCE_UNDECIDED' THEN ${evidenceUndecidedOwed()}
      WHEN ${item}."kind" = 'LANDING_LEASE_EXPIRED' THEN EXISTS (
        SELECT 1 FROM "project_integration_job" owed_job
         WHERE owed_job."id" = ${item}."integration_job_id"
           AND owed_job."state" = 'RUNNING'
           AND ${item}."dedupe_key" = 'LE:' || owed_job."id"::text || ':' || owed_job."claim_generation"::text)
      WHEN ${item}."promotion_id" IS NOT NULL AND ${item}."kind" = 'PROMOTION_APPROVAL' THEN EXISTS (
        SELECT 1 FROM "project_promotion" owed_promotion
         WHERE owed_promotion."id" = ${item}."promotion_id"
           AND owed_promotion."state" = 'READY')
      WHEN ${item}."promotion_id" IS NOT NULL AND ${item}."kind" IN (${integration}) THEN EXISTS (
        SELECT 1 FROM "project_promotion" owed_promotion
         WHERE owed_promotion."id" = ${item}."promotion_id"
           AND owed_promotion."state" IN (${live}))
      WHEN ${item}."task_id" IS NOT NULL AND ${item}."kind" IN (${integration}) THEN EXISTS (
        SELECT 1 FROM "task" owed_task
         WHERE owed_task."id" = ${item}."task_id"
           AND owed_task."status" <> 'CANCELLED'
           AND owed_task."superseded_by_task_id" IS NULL)
      WHEN ${item}."task_id" IS NOT NULL AND ${item}."kind" = 'DELIVERY_REVIEW' THEN EXISTS (
        SELECT 1 FROM "task" owed_task
         WHERE owed_task."id" = ${item}."task_id"
           AND owed_task."status" = 'DONE'
           AND owed_task."superseded_by_task_id" IS NULL)
      WHEN ${item}."kind" = 'CHECK_UNAVAILABLE' THEN EXISTS (
        SELECT 1 FROM "task" owed_task
         WHERE owed_task."id" = ${item}."task_id"
           AND owed_task."status" IN ('OPEN', 'IN_PROGRESS')
           AND owed_task."completion_criterion" = 'EXECUTABLE'
           AND owed_task."superseded_by_task_id" IS NULL)
      WHEN ${item}."task_id" IS NOT NULL AND ${item}."kind" = 'TASK_FAILED' THEN EXISTS (
        SELECT 1 FROM "task" owed_task
         WHERE owed_task."id" = ${item}."task_id"
           AND owed_task."status" NOT IN ('DONE', 'CANCELLED')
           AND owed_task."superseded_by_task_id" IS NULL
           AND NOT EXISTS (
             SELECT 1 FROM "session" owed_session
              WHERE owed_session."task_id" = owed_task."id"
                AND owed_session."starts_task_work"
                AND ${sessionHeldSql('owed_session')}
                AND (owed_session."id" IS DISTINCT FROM ${item}."session_id"
                     OR EXISTS (
                       SELECT 1 FROM "conversation_turn" resumed_turn
                        WHERE resumed_turn."session_id" = owed_session."id"
                          AND resumed_turn."kind" = 'message'
                          AND resumed_turn."created_at" > (${item}."waiting_since" AT TIME ZONE 'UTC')))))
      ELSE true
    END)`;
}

/**
 * Which of these items nobody owes any more (`openItemOwed`), for a reader that found them through
 * Prisma and so has no statement to splice the predicate into. One query whatever the number of ids,
 * and none for an empty list.
 */
export async function openItemsNoLongerOwed(
  db: Prisma.TransactionClient,
  itemIds: readonly string[],
): Promise<Set<string>> {
  if (itemIds.length === 0) return new Set();
  const rows = await db.$queryRaw<Array<{ id: string }>>(Prisma.sql`
    SELECT item."id"
      FROM "project_open_item" item
     WHERE item."id" IN (${Prisma.join(itemIds.map((id) => Prisma.sql`${id}::uuid`))})
       AND NOT ${openItemOwed('item')}`);
  return new Set(rows.map((row) => row.id));
}

interface ChainReading {
  rootTaskId: string;
  /** TASK_FAILED items already on this chain, since its last DONE. */
  failures: number;
  /** TASK_FAILED items on THIS task that no attempt is behind, which number the next such key. */
  writes: number;
}

/**
 * Open the item for a task that failed, in the transaction that wrote the failure (§4.3).
 *
 * Returns null when there is nothing to open: a task no project owns (nobody is responsible for work
 * that is under no goal), or a failure already recorded — the partial unique index over OPEN items
 * means one fact opens one item however many times the door is replayed.
 *
 * The assignee is decided here, from rows this transaction can see: the chain's failure count first
 * (§4.5), then whether this project has a coordinator conversation that can still read anything — a
 * conversation that is only down will, once it is retried (`conversationIsOver`). A delivery that
 * later finds the conversation over hands the item to the owner (§4.4 X-D6); this is the same
 * decision made earlier, when it can be made without waiting for the commit.
 */
export async function recordTaskFailure(
  tx: Prisma.TransactionClient,
  failure: TaskFailure,
): Promise<RecordedOpenItem | null> {
  const task = await tx.task.findUnique({
    where: { id: failure.taskId },
    select: { ownerId: true, projectId: true, title: true },
  });
  if (!task?.projectId) return null;
  const project = await tx.project.findUnique({
    where: { id: task.projectId },
    select: { id: true },
  });
  if (!project) return null;

  const chain = await readChain(tx, failure.taskId);
  const failuresInChain = chain.failures + 1;
  const dedupeKey = failure.sessionId
    ? `TF:${failure.taskId}:${failure.sessionId}`
    : `TF:${failure.taskId}:write:${chain.writes + 1}`;
  const assignee: OpenItemAssignee = 'COORDINATOR';
  const assigneeReason: OpenItemAssigneeReason = 'DEFAULT';
  const now = new Date();
  const payload = {
    how: failure.how,
    ...(failure.exitCode !== undefined ? { exitCode: failure.exitCode } : {}),
    ...(failure.expectedExitCode !== undefined ? { expectedExitCode: failure.expectedExitCode } : {}),
    ...(failure.error ? { error: clip(failure.error) } : {}),
    chain: {
      rootTaskId: chain.rootTaskId,
      failuresInChain,
      limit: TASK_FAILURE_CHAIN_LIMIT,
    },
  };
  const [created] = await tx.projectOpenItem.createManyAndReturn({
    data: [{
      projectId: task.projectId,
      ownerId: task.ownerId,
      kind: 'TASK_FAILED' satisfies OpenItemKind,
      state: 'OPEN' satisfies OpenItemState,
      assignee,
      assigneeReason,
      taskId: failure.taskId,
      sessionId: failure.sessionId,
      dedupeKey,
      title: `Task failed: ${task.title}`,
      payload: payload as unknown as Prisma.InputJsonValue,
      waitingSince: now,
      assignedAt: now,
      escalateAt: null,
    }],
    skipDuplicates: true,
    select: { id: true },
  });
  // A second failure of the same task is the first one having been retried, whatever the retry came
  // to. Said here, in the same transaction, because this is where the fact that says so is written.
  await tx.projectOpenItem.updateMany({
    where: {
      taskId: failure.taskId,
      kind: 'TASK_FAILED',
      state: 'OPEN',
      dedupeKey: { not: dedupeKey },
    },
    data: {
      state: 'RESOLVED' satisfies OpenItemState,
      resolution: 'RETRIED' satisfies OpenItemResolution,
      resolvedAt: now,
      resolvedBy: 'PLATFORM' satisfies OpenItemResolvedBy,
    },
  });
  if (!created) return null;
  return { itemId: created.id, projectId: task.projectId, taskId: failure.taskId, assignee };
}

/**
 * Revision 42 (§12.4, W5): the item is in its task's own work session's hands — offered to it and not
 * handed back. While it is, it is delivered to no coordinator (X-D4), carries no escalation time, and
 * the coordinator's resolve and retry doors refuse it (W9, 409 OPEN_ITEM_WITH_WORK_SESSION).
 */
export function inWorkSessionHands(item: {
  workSessionOfferedAt: Date | null;
  workSessionReturnedAt: Date | null;
}): boolean {
  return item.workSessionOfferedAt !== null && item.workSessionReturnedAt === null;
}

/** `inWorkSessionHands` as SQL over the `project_open_item` row aliased `alias`: offered to its task's own work
 *  session and not handed back. Parameter-free. */
export function openItemInWorkSessionHands(alias: string): Prisma.Sql {
  const item = Prisma.raw(`"${alias}"`);
  return Prisma.sql`(${item}."work_session_offered_at" IS NOT NULL AND ${item}."work_session_returned_at" IS NULL)`;
}

/** The newest open work session of the task `item` is about — for an item being redone, the run redoing it. */
export function openItemRedoSession(alias: string): Prisma.Sql {
  const item = Prisma.raw(`"${alias}"`);
  return Prisma.sql`(SELECT redo."id" FROM "session" redo
    WHERE redo."task_id" = ${item}."task_id" AND redo."starts_task_work" AND ${sessionHeldSql('redo')}
    ORDER BY redo."created_at" DESC, redo."id" DESC LIMIT 1)`;
}

/**
 * Whether the landing failure `alias` names is being redone: its task was sent back while its own work session held
 * the item (W7, TASK_MOVED_ON), and the landing that answers it is still on its way. The item stays OPEN and owed
 * (`openItemOwed`: it still holds its lane), but there is nothing for the coordinator or the owner to do about it, so
 * no reader puts it in front of either. Without this the orphan sweep reported it as nobody's, and the coordinator,
 * refused the hand-close (O-X1), could only hand the owner an item with nothing in it to decide (2026-12-23).
 *
 * On its way means one of: a work session of the task is open, or has an auto-retry pending; the new landing is
 * queued or running (H1); or the task has not finished and no run of it has stopped since the send-back — it waits
 * for its run to start, which the task itself answers for. A run that ended `task_done` finished rather than stopped.
 * Otherwise — the task FAILED, or its run stopped short — the item is its assignee's again. Parameter-free.
 */
export function openItemBeingRedone(alias: string): Prisma.Sql {
  const item = Prisma.raw(`"${alias}"`);
  return Prisma.sql`(${item}."work_session_return_reason" IS NOT DISTINCT FROM 'TASK_MOVED_ON' AND EXISTS (
    SELECT 1 FROM "task" redone
     WHERE redone."id" = ${item}."task_id"
       AND redone."status" NOT IN ('CANCELLED', 'FAILED')
       AND redone."superseded_by_task_id" IS NULL
       AND (EXISTS (
              SELECT 1 FROM "session" redo
               WHERE redo."task_id" = redone."id" AND redo."starts_task_work"
                 AND (${sessionHeldSql('redo')} OR redo."retry_at" IS NOT NULL))
            OR EXISTS (
              SELECT 1 FROM "project_integration_job" relanding
               WHERE relanding."id" = ${item}."handling_job_id" AND relanding."state" IN ${IN_FLIGHT_JOB_STATES_SQL})
            OR (redone."status" <> 'DONE' AND NOT EXISTS (
              SELECT 1 FROM "session" stopped
               WHERE stopped."task_id" = redone."id" AND stopped."starts_task_work"
                 AND stopped."finished_at" > (${item}."work_session_returned_at" AT TIME ZONE 'UTC')
                 AND stopped."end_reason" IS DISTINCT FROM 'task_done')))))`;
}

/** Which of these items are being redone (`openItemBeingRedone`), each with the run redoing it, or null while none is
 *  open. For a reader that found its items through Prisma; no query for an empty list. */
export async function openItemsBeingRedone(
  db: Pick<Prisma.TransactionClient, '$queryRaw'>,
  itemIds: readonly string[],
): Promise<Map<string, string | null>> {
  if (itemIds.length === 0) return new Map();
  const rows = await db.$queryRaw<Array<{ id: string; redoSessionId: string | null }>>(Prisma.sql`
    SELECT item."id", ${openItemRedoSession('item')} AS "redoSessionId"
      FROM "project_open_item" item
     WHERE item."id" IN (${Prisma.join(itemIds.map((id) => Prisma.sql`${id}::uuid`))})
       AND ${openItemBeingRedone('item')}`);
  return new Map(rows.map((row) => [row.id, row.redoSessionId]));
}

/** The `work_session_*` columns, and what the item is about, an item's `workSession` is read from (§12.7). */
export interface WorkSessionColumns {
  id: string;
  integrationJobId: string | null;
  payload: unknown;
  workSessionId: string | null;
  workSessionOfferedAt: Date | null;
  workSessionReturnedAt: Date | null;
  workSessionReturnReason: string | null;
}

/**
 * Revision 42 (§12.7): the `workSession` each item offered to its task's own work session is read with — the session,
 * when it was offered and returned, why, and the rounds W8 counts. A handed-back item's rounds are the ones its
 * hand-back wrote on the payload (`landingFixHandBackOf`, frozen with the reason); one still in the session's hands
 * counts them now, the same way: the jobs of the failed job's landing segment that session asked for. Items never
 * offered are absent from the map. One read for every item still held, whatever their number.
 */
export async function readOpenItemWorkSessions(
  prisma: Pick<Prisma.TransactionClient, '$queryRaw'>,
  items: readonly WorkSessionColumns[],
): Promise<Map<string, OpenItemWorkSession<Date>>> {
  const out = new Map<string, OpenItemWorkSession<Date>>();
  const offered = items.filter((item) => item.workSessionId && item.workSessionOfferedAt);
  const held = offered.filter((item) => item.workSessionReturnedAt === null);
  const counted = held.length > 0
    ? await prisma.$queryRaw<Array<{ id: string; rounds: number }>>(Prisma.sql`
        SELECT item."id", (
                 SELECT count(*)::int FROM "project_integration_job" asked
                  WHERE asked."retry_requested_by_session_id" = item."work_session_id"
                    AND (failed."landing_id" IS NULL OR asked."landing_id" = failed."landing_id")
               ) AS "rounds"
          FROM "project_open_item" item
          LEFT JOIN "project_integration_job" failed ON failed."id" = item."integration_job_id"
         WHERE item."id" IN (${Prisma.join(held.map((item) => Prisma.sql`${item.id}::uuid`))})`)
    : [];
  const rounds = new Map(counted.map((row) => [row.id, row.rounds]));
  for (const item of offered) {
    const returned = item.workSessionReturnedAt;
    const hand = (item.payload as { workSession?: Partial<LandingFixHandBack> } | null)?.workSession;
    const frozen = hand?.rounds;
    const last = hand?.lastMessage;
    out.set(item.id, {
      sessionId: item.workSessionId!,
      offeredAt: item.workSessionOfferedAt!,
      ...(returned ? { returnedAt: returned } : {}),
      ...(returned && item.workSessionReturnReason
        ? { returnReason: item.workSessionReturnReason as OpenItemWorkSessionReturnReason }
        : {}),
      rounds: returned ? (typeof frozen === 'number' ? frozen : 0) : rounds.get(item.id) ?? 0,
      ...(returned ? { lastMessage: typeof last === 'string' && last !== '' ? last : null } : {}),
    });
  }
  return out;
}

/** W9's refusal: two sessions fixing the same failure at once have no winner. */
export const OPEN_ITEM_WITH_WORK_SESSION = 'OPEN_ITEM_WITH_WORK_SESSION';
export const OPEN_ITEM_WITH_WORK_SESSION_MESSAGE =
  "this item is in the hands of its task's own work session, which is fixing it on its branch. "
  + 'Orbit lands the fix by itself, or hands the item back to the coordinator if the session cannot fix it; '
  + 'until then it cannot be resolved or retried.';

/** An integration that stopped, as the transaction that finished the job knows it (§2.6). */
export interface IntegrationFailure {
  projectId: string;
  ownerId: string;
  jobId: string;
  taskId: string | null;
  sessionId: string | null;
  /** The job's terminal state, which decides the kind: CONFLICT, CHECK_FAILED or ERROR. */
  state: 'CONFLICT' | 'CHECK_FAILED' | 'ERROR';
  /** The promotion this failure was part of, when the job was checking or landing one (M-T3, M-T9). */
  promotionId?: string | null;
  title: string;
  dedupeKey: string;
  payload: Record<string, unknown>;
  /**
   * The account owner's hold on the failure this one repeats, when the coordinator's rerun failed
   * again after the item it was handling had reached the owner (§4.7 H4): the new item stays theirs,
   * with the reason and the wait it already had, rather than going back to the coordinator.
   */
  heldByOwner?: OwnerHeldItem | null;
  /**
   * Revision 42 (§12.5 W5): the task's own work session this failure is handed to first, when W4 holds
   * (`landingFixWorkSession`). The item is opened in its hands: `work_session_id` and
   * `work_session_offered_at` written, no `escalate_at`, and no coordinator delivery (X-D4) until it is
   * handed back (W7).
   */
  workSessionId?: string | null;
  /**
   * W8 (§12.5, W-T4): the task's own work session W4 would hand this failure to, but whose rounds are used up
   * (`landingFixWorkSession`). The item opens already handed back — `work_session_return_reason = ROUNDS_EXHAUSTED`,
   * the coordinator's from the start — so it is delivered and its clock runs from the moment it opens.
   */
  roundsExhausted?: LandingFixHandBack | null;
  /**
   * docs/design/project-line-upstream-sync.md §4.1 / §4.5 L-T2: set for the line-sync item (`IMS:<serial_key>`). When
   * that item is already OPEN, this conflict adds to it rather than opening a second one: the attempt is appended,
   * the held task too (when there is one), and the item is delivered to its holder again (`assigned_at` moves;
   * `waiting_since` and `escalate_at` stay, because the line has been held since the first conflict).
   */
  lineSync?: { heldTaskId: string | null; attempt: Record<string, unknown> } | null;
}

/** Why an item leaves its task's own work session's hands (§12.4 `work_session_return_reason`). */
export type LandingFixReturnReason = 'NO_NEW_COMMIT' | 'TURN_FAILED' | 'SESSION_ENDED' | 'ROUNDS_EXHAUSTED' | 'TASK_MOVED_ON';

/** What a handed-back item's payload says of the work session it comes back from (§12.5 W7, `workSession`). */
export interface LandingFixHandBack {
  sessionId: string;
  /** The landing generations this work session asked for in the task segment (W8). */
  rounds: number;
  /** What the session said last in its landing-fix round, as revision 32's TASK_RUN_STOPPED takes it; null when it
   *  had no such round or said nothing. */
  lastMessage: string | null;
}

/**
 * The `workSession` a handed-back item carries (§12.5 W7): the session, the rounds W8 counts — the jobs of the failed
 * job's task segment that this session asked for, from committed rows — and its last words when it had a landing-fix
 * round. A session that never got that turn said nothing about this failure, so its words from the work before it are
 * not quoted.
 */
export async function landingFixHandBackOf(
  tx: Prisma.TransactionClient,
  input: { sessionId: string; integrationJobId: string | null; landingId?: string | null; candidateId?: string | null },
): Promise<LandingFixHandBack> {
  const failed = input.landingId === undefined && input.integrationJobId
    ? await tx.projectIntegrationJob.findUnique({ where: { id: input.integrationJobId }, select: { landingId: true } })
    : null;
  const landingId = input.landingId !== undefined ? input.landingId : failed?.landingId ?? null;
  const rounds = await tx.projectIntegrationJob.count({
    where: { retryRequestedBySessionId: input.sessionId, ...(landingId ? { landingId } : {}) },
  });
  const turnKeySubject = input.integrationJobId ?? input.candidateId ?? null;
  const turn = turnKeySubject
    ? await tx.conversationTurn.findUnique({
        where: {
          sessionId_clientTurnId: {
            sessionId: input.sessionId, clientTurnId: `${LANDING_FIX_TURN_KEY_PREFIX}${turnKeySubject}`,
          },
        },
        select: { session: { select: { lastAssistantText: true } } },
      })
    : null;
  return { sessionId: input.sessionId, rounds, lastMessage: turn ? runLastWords(turn.session.lastAssistantText) : null };
}

/**
 * W7's hand-back (§12.5, W-T5), in the transaction that holds the fact it is about: an item still in its task's own
 * work session's hands leaves them — `work_session_returned_at` and the reason written, and the payload's `workSession`
 * (`landingFixHandBackOf`). From this moment it is the coordinator's as any item is (§4.4 X-D4): `waiting_since` and
 * `assigned_at` move to now, and `escalate_at` is counted from now by the project's window. TASK_MOVED_ON is the one
 * that is delivered to nobody and gets no clock: the task was reopened, cancelled or replaced, and §4.2's facts answer
 * the item (`deliver` sends it nowhere).
 *
 * One compare-and-set UPDATE of the item (rank 60) on OPEN and still in the session's hands, so a second hand-back, or
 * one racing the landing that closes it, writes nothing. Returns whether it wrote.
 */
export async function handBackLandingFix(
  tx: Prisma.TransactionClient,
  input: { itemId: string; reason: LandingFixReturnReason; now?: Date },
): Promise<boolean> {
  const item = await tx.projectOpenItem.findUnique({
    where: { id: input.itemId },
    select: {
      state: true, assignee: true, workSessionId: true, workSessionOfferedAt: true, workSessionReturnedAt: true,
      integrationJobId: true, payload: true, project: { select: { owner: { select: { preferences: true } } } },
    },
  });
  if (!item || item.state !== 'OPEN' || !item.workSessionId || !item.workSessionOfferedAt
    || item.workSessionReturnedAt) return false;
  const rawCandidateId = item.payload && typeof item.payload === 'object' && !Array.isArray(item.payload)
    ? (item.payload as { candidateId?: unknown }).candidateId
    : null;
  const candidateId = typeof rawCandidateId === 'string' ? rawCandidateId : null;
  const handBack = await landingFixHandBackOf(tx, {
    sessionId: item.workSessionId, integrationJobId: item.integrationJobId, candidateId,
  });
  const now = input.now ?? new Date();
  const escalateAt = null;
  const written = await tx.$executeRaw(Prisma.sql`
    UPDATE "project_open_item"
       SET "work_session_returned_at" = ${now},
           "work_session_return_reason" = ${input.reason},
           "waiting_since" = ${now},
           "assigned_at" = ${now},
           "escalate_at" = ${escalateAt},
           "payload" = COALESCE("payload", '{}'::jsonb) || jsonb_build_object('workSession', ${JSON.stringify(handBack)}::jsonb),
           "updated_at" = now()
     WHERE "id" = ${input.itemId}::uuid
       AND "state" = 'OPEN'
       AND "work_session_offered_at" IS NOT NULL
       AND "work_session_returned_at" IS NULL`);
  return written > 0;
}

/**
 * W7 for every item a task's own work sessions hold in its project, in the transaction that moved the task on
 * (`tasks.service#update`: reopened, cancelled, failed, replaced or moved out of the project — J-T8's facts). Plain
 * reads of the task's work sessions and of the project's OPEN items (`project_open_item_project_state_idx`), then
 * `handBackLandingFix` for each, in id order.
 */
export async function handBackLandingFixesOfTask(
  tx: Prisma.TransactionClient,
  input: { taskId: string; projectId: string; reason: LandingFixReturnReason },
): Promise<void> {
  const sessions = await tx.session.findMany({
    where: { taskId: input.taskId, startsTaskWork: true },
    select: { id: true },
  });
  if (sessions.length === 0) return;
  const items = await tx.projectOpenItem.findMany({
    where: {
      projectId: input.projectId, state: 'OPEN', workSessionId: { in: sessions.map((session) => session.id) },
      workSessionOfferedAt: { not: null }, workSessionReturnedAt: null,
    },
    select: { id: true },
    orderBy: { id: 'asc' },
  });
  for (const item of items) await handBackLandingFix(tx, { itemId: item.id, reason: input.reason });
}

/**
 * W7 for every item one work session holds, in the transaction that ended it some way its finish cannot decide (Trash,
 * `sessions.transitionEnd`). By its task's project's OPEN items, as `project_open_item_project_state_idx` reads them.
 */
export async function handBackLandingFixesOfSession(
  tx: Prisma.TransactionClient,
  sessionId: string,
  reason: LandingFixReturnReason,
): Promise<void> {
  const session = await tx.session.findUnique({
    where: { id: sessionId }, select: { task: { select: { projectId: true } } },
  });
  const projectId = session?.task?.projectId;
  if (!projectId) return;
  const items = await tx.projectOpenItem.findMany({
    where: {
      projectId, state: 'OPEN', workSessionId: sessionId, workSessionOfferedAt: { not: null }, workSessionReturnedAt: null,
    },
    select: { id: true },
    orderBy: { id: 'asc' },
  });
  for (const item of items) await handBackLandingFix(tx, { itemId: item.id, reason });
}

/** An item the account owner holds, as the item that repeats its failure inherits it (§4.7 H4). */
export interface OwnerHeldItem {
  assigneeReason: OpenItemAssigneeReason;
  waitingSince: Date;
  escalatedAt: Date | null;
}

/**
 * Open the item for an integration that did not land, in the transaction that wrote the job's
 * terminal state (§2.6, §4.2).
 *
 * Except for K5 baseline holds, the platform does not retry a conflict or red check (J5): this item IS the retry
 * mechanism: it names somebody, and what they decide is what happens next. Never escalated past the
 * coordinator by this function — a conflict has no chain limit, because there is no chain: one
 * failed job is one generation, and a second generation only exists because somebody asked.
 *
 * Returns null when the partial unique index already holds this key, which is how a result the
 * runner reported twice opens one item.
 */
export async function recordIntegrationFailure(
  tx: Prisma.TransactionClient,
  failure: IntegrationFailure,
): Promise<RecordedOpenItem | null> {
  const project = await tx.project.findUnique({
    where: { id: failure.projectId },
    select: { id: true },
  });
  if (!project) return null;

  const now = new Date();
  // §4.7 H4: a rerun's failure stays with the owner only when the coordinator explicitly handed it
  // over (`HANDED_OVER`); otherwise coordinator exception items stay with `COORDINATOR / DEFAULT`.
  const held = failure.heldByOwner?.assigneeReason === 'HANDED_OVER' ? failure.heldByOwner : null;
  const workSessionId = failure.workSessionId ?? null;
  const exhausted = workSessionId ? null : failure.roundsExhausted ?? null;
  const [holder, holderBecause]: [OpenItemAssignee, OpenItemAssigneeReason] =
    held ? ['OWNER', held.assigneeReason] : ['COORDINATOR', 'DEFAULT'];
  const [created] = await tx.projectOpenItem.createManyAndReturn({
    data: [{
      projectId: failure.projectId,
      ownerId: failure.ownerId,
      kind: (failure.state === 'CONFLICT' ? 'INTEGRATION_CONFLICT'
        : failure.state === 'CHECK_FAILED' ? 'INTEGRATION_CHECK_FAILED'
          : 'INTEGRATION_ERROR') satisfies OpenItemKind,
      state: 'OPEN' satisfies OpenItemState,
      assignee: holder,
      assigneeReason: holderBecause,
      taskId: failure.taskId,
      sessionId: failure.sessionId,
      integrationJobId: failure.jobId,
      promotionId: failure.promotionId ?? null,
      dedupeKey: failure.dedupeKey,
      title: failure.title,
      payload: (exhausted ? { ...failure.payload, workSession: exhausted } : failure.payload) as unknown as Prisma.InputJsonValue,
      // The owner's wait goes on rather than starting over: it is the same failure, and the card that
      // says how long they have had it would otherwise reset on every rerun.
      waitingSince: held?.waitingSince ?? now,
      assignedAt: now,
      escalatedAt: held?.escalatedAt ?? null,
      escalateAt: null,
      // W8: handed back the moment it opens, when the work session's rounds are used up.
      workSessionId: workSessionId ?? exhausted?.sessionId ?? null,
      workSessionOfferedAt: workSessionId || exhausted ? now : null,
      workSessionReturnedAt: exhausted ? now : null,
      workSessionReturnReason: exhausted ? ('ROUNDS_EXHAUSTED' satisfies LandingFixReturnReason) : null,
    }],
    skipDuplicates: true,
    select: { id: true },
  });
  if (!created && failure.lineSync) {
    const heldTaskIds = JSON.stringify(failure.lineSync.heldTaskId ? [failure.lineSync.heldTaskId] : []);
    const [item] = await tx.$queryRaw<Array<{ id: string; assignee: OpenItemAssignee }>>(Prisma.sql`
      UPDATE "project_open_item"
         SET "payload" = jsonb_set(jsonb_set("payload", '{heldTaskIds}',
               COALESCE("payload"->'heldTaskIds', '[]'::jsonb) ||
               CASE WHEN COALESCE("payload"->'heldTaskIds', '[]'::jsonb) @> ${heldTaskIds}::jsonb
                    THEN '[]'::jsonb ELSE ${heldTaskIds}::jsonb END),
               '{attempts}',
               COALESCE("payload"->'attempts', '[]'::jsonb) || jsonb_build_array(${JSON.stringify(failure.lineSync.attempt)}::jsonb)),
             "assigned_at" = CASE WHEN "assignee" = 'COORDINATOR' THEN now() ELSE "assigned_at" END
       WHERE "project_id" = ${failure.projectId}::uuid AND "dedupe_key" = ${failure.dedupeKey}
         AND "state" = 'OPEN'
       RETURNING "id", "assignee"`);
    return item ? { itemId: item.id, projectId: failure.projectId, taskId: null, assignee: item.assignee } : null;
  }
  if (!created && failure.dedupeKey.startsWith('ICB:') && failure.taskId) {
    // K5 follow-up: the task filed to fix this item is exempt from its hold, so it is not added to `heldTaskIds`;
    // its red landing puts the item in front of the coordinator again under a new key instead.
    const [fixed] = await tx.$queryRaw<Array<{ id: string; assignee: OpenItemAssignee }>>(Prisma.sql`
      UPDATE "project_open_item" i
         SET "assigned_at" = CASE WHEN i."assignee" = 'COORDINATOR' THEN now() ELSE i."assigned_at" END
        FROM "task" t
       WHERE i."project_id" = ${failure.projectId}::uuid AND i."dedupe_key" = ${failure.dedupeKey}
         AND i."state" = 'OPEN' AND t."id" = ${failure.taskId}::uuid AND t."fixes_open_item_id" = i."id"
       RETURNING i."id", i."assignee"`);
    if (fixed) return { itemId: fixed.id, projectId: failure.projectId, taskId: failure.taskId, assignee: fixed.assignee };
    const [held] = await tx.$queryRaw<Array<{ id: string; assignee: OpenItemAssignee }>>(Prisma.sql`
      UPDATE "project_open_item"
         SET "payload" = jsonb_set("payload", '{heldTaskIds}',
           COALESCE("payload"->'heldTaskIds', '[]'::jsonb) ||
           CASE WHEN COALESCE("payload"->'heldTaskIds', '[]'::jsonb) @> ${JSON.stringify([failure.taskId])}::jsonb
                THEN '[]'::jsonb ELSE ${JSON.stringify([failure.taskId])}::jsonb END)
       WHERE "project_id" = ${failure.projectId}::uuid AND "dedupe_key" = ${failure.dedupeKey}
         AND "state" = 'OPEN'
       RETURNING "id", "assignee"`);
    return held ? { itemId: held.id, projectId: failure.projectId, taskId: failure.taskId, assignee: held.assignee } : null;
  }
  if (!created) return null;
  return {
    itemId: created.id,
    projectId: failure.projectId,
    taskId: failure.taskId,
    assignee: holder,
  };
}

/**
 * §2.2 J-T5: the task's landing answers what was open about landing it.
 *
 * Called in the transaction that wrote the job's `LANDED` / `ALREADY_LANDED`, beside the receipt —
 * the item exists because this task's work is not on the integration line, and the receipt is the
 * fact that says it now is. Keyed by TASK rather than by the job that landed: the item still open
 * is the one an earlier generation left (§4.2 gives a conflict exactly one answer per fact, and the
 * one it gets here is the landing, whenever it comes).
 *
 * The three kinds are the ones a job's failure opens. `TASK_FAILED` is deliberately not among them:
 * a landing does not change the task's own status, and what answers that item is the status.
 */
export async function resolveIntegrationItemsOnLanding(
  tx: Prisma.TransactionClient,
  taskId: string,
): Promise<void> {
  await tx.projectOpenItem.updateMany({
    where: { taskId, kind: { in: [...INTEGRATION_ITEM_KINDS] }, state: 'OPEN', NOT: { dedupeKey: { startsWith: 'ICB:' } } },
    data: {
      state: 'RESOLVED' satisfies OpenItemState,
      resolution: 'LANDED' satisfies OpenItemResolution,
      resolvedAt: new Date(),
      resolvedBy: 'PLATFORM' satisfies OpenItemResolvedBy,
    },
  });
}

/**
 * §4.4 X-D4 (5), revision 13: a task filed to fix an exception has landed, so that exception goes
 * back in front of the coordinator, which closes it or reruns what it is about. K5 baseline items
 * are resolved LANDED instead when the fix lands on the failed job's serial key.
 *
 * Called in the transaction that wrote the fix's landing receipt. The item is about ANOTHER task's
 * work, and whether that work reached the line with the fix is a question about commits this server
 * cannot answer (it has no git), so nothing here closes it. It is re-keyed instead, the way X-D5
 * re-keys a drained turn — `assigned_at` moves, `waiting_since` and `escalate_at` stay — and the
 * caller delivers it after the commit, worded with what landed (`openItemMessage`). Only an item
 * still the coordinator's and not a candidate's: a candidate's failure is closed by the candidate
 * the landing opens, and an item the owner holds is delivered to no conversation (X-D7).
 */
export async function rearmItemFixedBy(
  tx: Prisma.TransactionClient,
  taskId: string,
  serialKey?: string,
): Promise<string | null> {
  const fix = await tx.task.findUnique({ where: { id: taskId }, select: { fixesOpenItemId: true } });
  if (!fix?.fixesOpenItemId) return null;
  if (serialKey) {
    const closed = await tx.$executeRaw(Prisma.sql`
      UPDATE "project_open_item" i SET "state" = 'RESOLVED', "resolution" = 'LANDED',
             "resolved_by" = 'PLATFORM', "resolved_at" = now()
        FROM "project_integration_job" f
       WHERE i."id" = ${fix.fixesOpenItemId}::uuid AND i."state" = 'OPEN'
         AND i."kind" = 'INTEGRATION_CHECK_FAILED' AND f."id" = i."integration_job_id"
         AND f."baseline_red" = true AND f."serial_key" = ${serialKey}`);
    if (closed > 0) return null;
  }
  const rearmed = await tx.projectOpenItem.updateMany({
    where: { id: fix.fixesOpenItemId, state: 'OPEN', assignee: 'COORDINATOR', promotionId: null },
    data: { assignedAt: new Date() },
  });
  return rearmed.count > 0 ? fix.fixesOpenItemId : null;
}

/** What a finished delivery whose landing somebody has to decide is filed under (0375). */
export const DELIVERY_REVIEW_KIND = 'DELIVERY_REVIEW' satisfies OpenItemKind;

/** The owner's item about a claim whose runner stopped reporting (§4.6 X-E5, 0439). */
export const LANDING_LEASE_EXPIRED_KIND = 'LANDING_LEASE_EXPIRED' satisfies OpenItemKind;

/**
 * One item per claim of one job (§4.2's dedupe key for `LANDING_LEASE_EXPIRED`): the lease that
 * expired is that generation's, so a takeover opens a second item rather than refreshing this one,
 * and every edge that ends one generation can name the row it ends.
 */
export function leaseExpiredDedupeKey(
  jobId: string,
  claimGeneration: bigint | number | string,
): string {
  return `LE:${jobId}:${claimGeneration.toString()}`;
}

/**
 * The edge §4.6 X-E5 writes: the claim an item was opened about moved on — it reported again, it
 * was released, a takeover took it, or the job reached any terminal state — so nobody owes the
 * owner a decision about it any more. Called in the transaction that wrote that fact, for every
 * open lease item of the job; a row already ended is left alone by the terminal guard.
 *
 * `by` is the party that moved it: the platform for a report, a release or a result, and for the
 * abandon doors the person (`USER` with their id) or the coordinator (with its conversation), so
 * the ending records who acted exactly as every other hand-ended row does.
 */
export async function resolveLeaseExpiredItems(
  tx: Pick<Prisma.TransactionClient, 'projectOpenItem'>,
  jobId: string,
  by: { resolvedBy: OpenItemResolvedBy; resolvedByUserId?: string | null; resolvedBySessionId?: string | null }
    = { resolvedBy: 'PLATFORM' },
): Promise<number> {
  const closed = await tx.projectOpenItem.updateMany({
    where: { integrationJobId: jobId, kind: LANDING_LEASE_EXPIRED_KIND, state: 'OPEN' },
    data: {
      state: 'RESOLVED',
      resolution: 'JOB_MOVED_ON',
      resolvedBy: by.resolvedBy,
      resolvedByUserId: by.resolvedByUserId ?? null,
      resolvedBySessionId: by.resolvedBySessionId ?? null,
      resolvedAt: new Date(),
    },
  });
  return closed.count;
}

/** The three readings answered by the bounded task-landing decision. */
export type DeliveryReviewReason =
  | 'CRITERION_EXEMPTION_ARGUED'
  | 'OUTSIDE_DECLARED_SCOPE'
  | 'MERGE_REFUSED_BY_GIT';

/** A finished delivery the platform could not settle, with the observations shown to its reviewer. */
export interface DeliveryReview {
  projectId: string;
  taskId: string;
  sessionId: string | null;
  reason: DeliveryReviewReason;
  paths: readonly string[];
  declaredPaths: readonly string[];
  criterionKey: string | null;
  /** The task's written reason for keeping its completion criterion, for an argued exemption. */
  argument?: string | null;
}

const DELIVERY_REVIEW_TITLE: Readonly<Record<DeliveryReviewReason, string>> = {
  CRITERION_EXEMPTION_ARGUED: 'Kept the judgment method Orbit questioned',
  OUTSIDE_DECLARED_SCOPE: 'Changed files it didn’t declare',
  MERGE_REFUSED_BY_GIT: 'Git refused to merge it',
};

/** One open question per task and reading. */
export function deliveryReviewKey(reason: DeliveryReviewReason, taskId: string): string {
  return `DR:${reason}:${taskId}`;
}

/** File a landing decision and assign it using the same coordinator-first rule as integrations. */
export async function recordDeliveryReview(
  tx: Prisma.TransactionClient,
  review: DeliveryReview,
): Promise<RecordedOpenItem | null> {
  const task = await tx.task.findUnique({
    where: { id: review.taskId },
    select: { ownerId: true, projectId: true, title: true },
  });
  if (!task || task.projectId !== review.projectId) return null;
  const project = await tx.project.findUnique({
    where: { id: review.projectId },
    select: { id: true },
  });
  if (!project) return null;

  const assignee: OpenItemAssignee = 'COORDINATOR';
  const assigneeReason: OpenItemAssigneeReason = 'DEFAULT';
  const now = new Date();
  const [created] = await tx.projectOpenItem.createManyAndReturn({
    data: [{
      projectId: review.projectId,
      ownerId: task.ownerId,
      kind: DELIVERY_REVIEW_KIND,
      state: 'OPEN' satisfies OpenItemState,
      assignee,
      assigneeReason,
      taskId: review.taskId,
      sessionId: review.sessionId,
      dedupeKey: deliveryReviewKey(review.reason, review.taskId),
      title: `${DELIVERY_REVIEW_TITLE[review.reason]}: ${task.title}`,
      payload: {
        reason: review.reason,
        paths: [...review.paths],
        declaredPaths: [...review.declaredPaths],
        criterionKey: review.criterionKey,
        ...(review.argument ? { argument: review.argument } : {}),
      },
      waitingSince: now,
      assignedAt: now,
      escalateAt: null,
    }],
    skipDuplicates: true,
    select: { id: true },
  });
  if (!created) return null;
  return { itemId: created.id, projectId: review.projectId, taskId: review.taskId, assignee };
}

/** A finished task's work not yet seen on its line (§10.7, 0453). */
export const LANDING_UNOBSERVED_KIND = 'LANDING_UNOBSERVED' satisfies OpenItemKind;

/** Work that reached main without the owner's confirmation (§10.7, 0453). */
export const LANDED_WITHOUT_CONFIRMATION_KIND = 'LANDED_WITHOUT_CONFIRMATION' satisfies OpenItemKind;

/**
 * Why a `LANDING_UNOBSERVED` was opened (§10.7's payload `reason`): the observation did not see the
 * delivered commit on the line (O-R4, `NOT_ON_LINE`), or saw its changes there as other commits
 * (`APPLIED_AS_OTHER_COMMITS`); the branch carried no commits of its own while a session reported
 * work (O-L7, `WORK_ELSEWHERE`); or the delivered identity could not be frozen (O-T1,
 * `IDENTITY_UNKNOWN`).
 */
export const LANDING_UNOBSERVED_REASONS = [
  'NOT_ON_LINE',
  'APPLIED_AS_OTHER_COMMITS',
  'WORK_ELSEWHERE',
  'IDENTITY_UNKNOWN',
] as const;
export type LandingUnobservedReason = (typeof LANDING_UNOBSERVED_REASONS)[number];

/** What the transaction that saw a finished task's work missing from its line knows about it. */
export interface LandingUnobserved {
  taskId: string;
  reason: LandingUnobservedReason;
  /** The delivered commit (`task.delivered_sha`); null only when the identity is unknown, which
   *  keys the item by `identity` instead. */
  deliveredSha: string | null;
  /** Its fork point (`delivered_base_sha`). */
  baseSha?: string | null;
  /** The branch the work ended on (`delivered_branch`). */
  branch?: string | null;
  /** The work session the identity was taken from; the task's `delivered_session_id` when omitted. */
  sessionId?: string | null;
  /** The two tips the observation read (`upstream_sha`, `target_sha_before`), and when. */
  observedUpstreamSha?: string | null;
  observedLineSha?: string | null;
  observedAt?: Date | null;
  /** The OBSERVE_LANDING job whose result opened it, when one did. */
  jobId?: string | null;
}

/** One item per delivered commit of a task (§10.7): `LU:<taskId>:<deliveredSha>`, or
 *  `LU:<taskId>:identity` while there is no commit to name. */
export function landingUnobservedKey(taskId: string, deliveredSha: string | null): string {
  return `LU:${taskId}:${deliveredSha ?? 'identity'}`;
}

/** The line a `LANDING_UNOBSERVED` names, by its short name: its payload's integration ref. */
export function landingLineOf(payload: unknown): string | null {
  const ref = filled((payload as { integrationRef?: unknown } | null | undefined)?.integrationRef);
  return ref ? branchName(ref) : null;
}

/**
 * Open the item for a finished task whose work is not on its line, in the transaction that found it
 * so (§10.7): the observation's result (O-R4, O-R2 / O-L7) or the DONE that could not freeze the
 * identity (O-T1).
 *
 * Its assignee is `DELIVERY_REVIEW`'s rule: the coordinator, when the project has a conversation that
 * is not over (`conversationIsOver` — one that is only down keeps it); otherwise the owner, from birth. A coordinator's item escalates on the project's window like every other; the
 * caller delivers it after the commit (`ProjectOpenItemService.deliverForTasks`), which is also what
 * tells the owner when it is theirs.
 *
 * Its title names the line by its short name — the integration line, which is upstream on a `MAIN`
 * line — and its payload is §10.7's, every key written. Returns null when the partial unique index
 * already holds the key (the same delivered commit seen again), and when there is nothing to open:
 * a task no project owns, or a project with no line for work to be on.
 */
export async function recordLandingUnobserved(
  tx: Prisma.TransactionClient,
  input: LandingUnobserved,
): Promise<RecordedOpenItem | null> {
  const task = await tx.task.findUnique({
    where: { id: input.taskId },
    select: { ownerId: true, projectId: true, title: true, deliveredSessionId: true },
  });
  if (!task?.projectId) return null;
  const project = await tx.project.findUnique({
    where: { id: task.projectId },
    select: { id: true },
  });
  const codebase = await tx.projectCodebase.findFirst({
    where: { projectId: task.projectId, slot: 'primary' },
    select: { upstreamRef: true, integrationRef: true },
  });
  if (!project || !codebase) return null;

  const assignee: OpenItemAssignee = 'COORDINATOR';
  const assigneeReason: OpenItemAssigneeReason = 'DEFAULT';
  const now = new Date();
  const [created] = await tx.projectOpenItem.createManyAndReturn({
    data: [{
      projectId: task.projectId,
      ownerId: task.ownerId,
      kind: LANDING_UNOBSERVED_KIND,
      state: 'OPEN' satisfies OpenItemState,
      assignee,
      assigneeReason,
      taskId: input.taskId,
      sessionId: input.sessionId ?? task.deliveredSessionId ?? null,
      dedupeKey: landingUnobservedKey(input.taskId, input.deliveredSha),
      title: `Not on ${branchName(codebase.integrationRef)} yet: ${task.title}`,
      payload: {
        reason: input.reason,
        deliveredSha: input.deliveredSha,
        baseSha: input.baseSha ?? null,
        branch: input.branch ?? null,
        upstreamRef: codebase.upstreamRef,
        integrationRef: codebase.integrationRef,
        observedUpstreamSha: input.observedUpstreamSha ?? null,
        observedLineSha: input.observedLineSha ?? null,
        observedAt: input.observedAt?.toISOString() ?? null,
        jobId: input.jobId ?? null,
      },
      waitingSince: now,
      assignedAt: now,
      escalateAt: null,
    }],
    skipDuplicates: true,
    select: { id: true },
  });
  if (!created) return null;
  return { itemId: created.id, projectId: task.projectId, taskId: input.taskId, assignee };
}

/**
 * §10.7 O-R1's ending for `LANDING_UNOBSERVED`: these tasks now have a landing receipt, so what was
 * open about their work not being on the line is answered — RESOLVED / LANDED, by the platform, in
 * the transaction that wrote the receipt.
 *
 * Called by every writer of a receipt (`MergeReceiptService`: the agent's and the owner's
 * `merge_receipt`, the Merge button's result, and the platform's landing, which is J-T5's), after
 * the receipt. Only an item whose task's landing is now known (§1.4, `taskLandingSql`) is closed: a
 * receipt on some branch that is not this project's line says nothing about it, and the item stays.
 * Returns how many it closed.
 */
export async function resolveLandingUnobservedOnLanding(
  tx: Pick<Prisma.TransactionClient, '$executeRaw'>,
  taskIds: ReadonlyArray<string | null | undefined>,
): Promise<number> {
  const ids = [...new Set(taskIds.filter((id): id is string => !!id))];
  if (ids.length === 0) return 0;
  return tx.$executeRaw(Prisma.sql`
    UPDATE "project_open_item" item
       SET "state" = 'RESOLVED',
           "resolution" = 'LANDED',
           "resolved_at" = now(),
           "resolved_by" = 'PLATFORM',
           "updated_at" = now()
      FROM "task" landed_task
     WHERE item."task_id" = landed_task."id"
       AND item."kind" = ${LANDING_UNOBSERVED_KIND}
       AND item."state" = 'OPEN'
       AND landed_task."id" IN (${Prisma.join(ids.map((id) => Prisma.sql`${id}::uuid`))})
       AND (${Prisma.raw(taskLandingSql('landed_task'))}) <> 'NOT_KNOWN'`);
}

/** The receipt a `LANDED_WITHOUT_CONFIRMATION` is about (§10.6 O-R3). */
export interface LandedWithoutConfirmation {
  taskId: string;
  receiptId: string;
}

/**
 * The deploy-time pass's one item per project (§10.9): the receipts its observation round recorded on a
 * PLATFORM project's main that O-R3 would each have opened an item about, put to the owner together.
 */
export interface LandedWithoutConfirmationBackfill {
  projectId: string;
  /** The observation whose result recorded them. */
  jobId: string;
  receipts: ReadonlyArray<LandedWithoutConfirmation>;
}

/** One item per receipt of a task (§10.7): `UL:<taskId>:<receiptId>`. */
export function landedWithoutConfirmationKey(taskId: string, receiptId: string): string {
  return `UL:${taskId}:${receiptId}`;
}

/** The deploy-time pass's one item per project (§10.9): `UL:backfill:<projectId>`. */
export function landedWithoutConfirmationBackfillKey(projectId: string): string {
  return `UL:backfill:${projectId}`;
}

/**
 * Open the owner's item about work that reached main without their confirmation, in the transaction
 * that recorded it (§10.6 O-R3, §10.5 O-L6): which receipts qualify is the caller's to judge. The one
 * door every opening goes through — an observation's O-R3, a check that answered ALREADY_LANDED (O-L6),
 * an agent's receipt, a Merge pressed from a session, and the deploy-time pass's round — so the item it
 * returns is what the caller's commit hands to `MergeReceiptService.deliverProjectFactsAfterCommit`,
 * which pushes it once (§7.6 V12).
 *
 * The owner's from birth (`assignee_reason = DEFAULT`), like a merge card and for the same reason —
 * it is a question of authority, and no conversation can answer it for them — so it has no clock
 * (`escalate_at`, `remind_at` NULL) and is never delivered to a coordinator. It is one of the five
 * things the owner's phone, badge and project list count (§7.6 V12/V13, `ownerItemKind`; owner
 * 2026-10-28), drawn among their open items, where Accept ends it
 * (`ProjectOpenItemService.acceptOpenItem`).
 *
 * Its payload is that receipt's facts (§10.7), its title the branch the receipt landed on. Returns
 * null when the key is already held, and when the receipt is not this task's or the task is in no
 * project.
 *
 * Given the deploy-time pass's receipts instead (`LandedWithoutConfirmationBackfill`), one item for the
 * project: `UL:backfill:<projectId>`, about no single task (`task_id` NULL, so it is owed until the owner
 * presses Accept), titled by how many tasks it names, its payload every receipt's facts beside its task.
 * Opened once per project: null when an item under that key exists in any state.
 */
export async function recordLandedWithoutConfirmation(
  tx: Prisma.TransactionClient,
  input: LandedWithoutConfirmation | LandedWithoutConfirmationBackfill,
): Promise<RecordedOpenItem | null> {
  if ('receipts' in input) return recordLandedWithoutConfirmationBackfill(tx, input);
  const receipt = await tx.sessionMergeReceipt.findUnique({
    where: { id: input.receiptId },
    select: { taskId: true, sessionId: true, recordedBy: true, targetBranch: true, sourceSha: true, detail: true },
  });
  const task = await tx.task.findUnique({
    where: { id: input.taskId },
    select: { ownerId: true, projectId: true, title: true },
  });
  if (!receipt || receipt.taskId !== input.taskId || !task?.projectId) return null;
  const now = new Date();
  const [created] = await tx.projectOpenItem.createManyAndReturn({
    data: [{
      projectId: task.projectId,
      ownerId: task.ownerId,
      kind: LANDED_WITHOUT_CONFIRMATION_KIND,
      state: 'OPEN' satisfies OpenItemState,
      assignee: 'OWNER' satisfies OpenItemAssignee,
      assigneeReason: 'DEFAULT' satisfies OpenItemAssigneeReason,
      taskId: input.taskId,
      sessionId: receipt.sessionId,
      dedupeKey: landedWithoutConfirmationKey(input.taskId, input.receiptId),
      title: `Reached ${branchName(receipt.targetBranch)} without your confirmation: ${task.title}`,
      payload: landedReceiptPayload(input.receiptId, receipt),
      waitingSince: now,
      assignedAt: now,
      escalateAt: null,
    }],
    skipDuplicates: true,
    select: { id: true },
  });
  if (!created) return null;
  return { itemId: created.id, projectId: task.projectId, taskId: input.taskId, assignee: 'OWNER' };
}

/** §10.7's payload for one receipt: what it says, and whether an observation is how Orbit knows. */
function landedReceiptPayload(
  receiptId: string,
  receipt: { recordedBy: string; targetBranch: string; sourceSha: string; detail: unknown },
): { receiptId: string; recordedBy: string; targetBranch: string; sourceSha: string; observed: boolean } {
  const detail = receipt.detail && typeof receipt.detail === 'object' && !Array.isArray(receipt.detail)
    ? receipt.detail as { observed?: unknown }
    : {};
  return {
    receiptId,
    recordedBy: receipt.recordedBy,
    targetBranch: receipt.targetBranch,
    sourceSha: receipt.sourceSha,
    observed: detail.observed === true,
  };
}

/** `recordLandedWithoutConfirmation` for the deploy-time pass's round (§10.9): one item per project. */
async function recordLandedWithoutConfirmationBackfill(
  tx: Prisma.TransactionClient,
  input: LandedWithoutConfirmationBackfill,
): Promise<RecordedOpenItem | null> {
  if (input.receipts.length === 0) return null;
  const dedupeKey = landedWithoutConfirmationBackfillKey(input.projectId);
  const project = await tx.project.findUnique({ where: { id: input.projectId }, select: { ownerId: true } });
  if (!project) return null;
  // Once per project, whatever became of the first: the round is the deploy's, and it ran once.
  if (await tx.projectOpenItem.count({ where: { projectId: input.projectId, dedupeKey } }) > 0) return null;
  const receiptIds = input.receipts.map((entry) => entry.receiptId);
  const receipts = await tx.sessionMergeReceipt.findMany({
    where: { id: { in: receiptIds }, projectId: input.projectId },
    select: {
      id: true, taskId: true, recordedBy: true, targetBranch: true, sourceSha: true, detail: true,
      task: { select: { title: true } },
    },
  });
  const byId = new Map(receipts.map((receipt) => [receipt.id, receipt]));
  const listed = input.receipts.flatMap((entry) => {
    const receipt = byId.get(entry.receiptId);
    return receipt && receipt.taskId === entry.taskId
      ? [{ taskId: entry.taskId, title: receipt.task?.title ?? null, ...landedReceiptPayload(receipt.id, receipt) }]
      : [];
  });
  if (listed.length === 0) return null;
  const targetBranch = listed[0]!.targetBranch;
  const now = new Date();
  const [created] = await tx.projectOpenItem.createManyAndReturn({
    data: [{
      projectId: input.projectId,
      ownerId: project.ownerId,
      kind: LANDED_WITHOUT_CONFIRMATION_KIND,
      state: 'OPEN' satisfies OpenItemState,
      assignee: 'OWNER' satisfies OpenItemAssignee,
      assigneeReason: 'DEFAULT' satisfies OpenItemAssigneeReason,
      taskId: null,
      sessionId: null,
      dedupeKey,
      title: `Reached ${branchName(targetBranch)} without your confirmation: `
        + `${listed.length} ${listed.length === 1 ? 'task' : 'tasks'}`,
      payload: { backfill: true, jobId: input.jobId, targetBranch, receipts: listed },
      waitingSince: now,
      assignedAt: now,
      escalateAt: null,
    }],
    skipDuplicates: true,
    select: { id: true },
  });
  if (!created) return null;
  return { itemId: created.id, projectId: input.projectId, taskId: null, assignee: 'OWNER' };
}

/** What the coordinator's rerun of a failure carries onto the items it is handling (§4.7 H1). */
export interface OpenItemHandlingStart {
  /** The job the rerun queued: the task's next LAND_TASK, or the candidate's next CHECK_PROMOTION. */
  jobId: string;
  /** The coordinator conversation that asked for it, or null for an owner press. */
  sessionId?: string | null;
  /** The account owner that asked for it, or null for a coordinator press. */
  userId?: string | null;
  reason: string;
}

/**
 * §4.7 H1: the coordinator asked for a failure to be run again, so the items it holds about that
 * failure are now being HANDLED — written in the transaction that queued the rerun, beside the job.
 *
 * They are not closed. The rerun can land, or fail the same way, and which of the two it will be is
 * the one thing nobody knows at this moment: an item closed now is a card saying the failure was
 * dealt with while it may be about to happen again. So the item stays OPEN, naming the job that will
 * answer it, who asked and why, and that job's terminal state is what ends it (H2, H3).
 *
 * Only the coordinator's own items: the decision that let the rerun through refused it outright when
 * any item about the failure was the account owner's (`decideIntegrationRetry`,
 * `decidePromotionRetry`).
 */
export async function markOpenItemsHandling(
  tx: Prisma.TransactionClient,
  itemIds: readonly string[],
  handling: OpenItemHandlingStart,
): Promise<void> {
  if (itemIds.length === 0) return;
  const owner = handling.userId != null;
  await tx.projectOpenItem.updateMany({
    where: {
      id: { in: [...itemIds] },
      state: 'OPEN',
      assignee: owner ? 'OWNER' : 'COORDINATOR',
    },
    data: {
      handlingJobId: handling.jobId,
      handlingSessionId: owner ? null : (handling.sessionId ?? null),
      handlingUserId: owner ? handling.userId : null,
      handlingReason: handling.reason,
      handlingStartedAt: new Date(),
    },
  });
}

/**
 * §4.7 H2: the coordinator's rerun succeeded — a task's landing LANDED or ALREADY_LANDED on the line,
 * or a blocked candidate's check came back READY — so the items it was handling are HANDLED, in the
 * transaction that wrote the job's terminal state.
 *
 * Every column of the ending is a fact somebody can check: the coordinator or owner (`resolved_by`),
 * the conversation or account that asked for the rerun, the reason it gave, and the job that answered
 * it — beside the task or the candidate the item was always about. Only the items still the
 * coordinator's, plus an item explicitly handled by its owner, are closed as HANDLED. One the clock
 * handed to the account owner while a coordinator rerun ran is left to the owner (§4.6), and a task
 * landing answers it as LANDED by the platform instead.
 *
 * Returns the items it closed.
 */
export async function resolveHandledItems(
  tx: Prisma.TransactionClient,
  jobId: string,
): Promise<string[]> {
  const rows = await tx.$queryRaw<Array<{ id: string }>>(Prisma.sql`
    UPDATE "project_open_item" item
       SET "state" = 'RESOLVED',
           "resolution" = 'HANDLED',
           "resolved_at" = now(),
           "resolved_by" = CASE
             WHEN item."handling_user_id" IS NOT NULL THEN 'USER'
             ELSE 'COORDINATOR' END,
           "resolved_by_user_id" = item."handling_user_id",
           "resolved_by_session_id" = item."handling_session_id",
           "resolution_note" = "handling_reason",
           "resolved_by_job_id" = "handling_job_id",
           "updated_at" = now()
      FROM "project_integration_job" job
     WHERE item."handling_job_id" = ${jobId}::uuid
       AND item."handling_job_id" = job."id"
       AND item."state" = 'OPEN'
       AND (item."assignee" = 'COORDINATOR'
         OR (item."assignee" = 'OWNER' AND item."handling_user_id" IS NOT NULL))
    RETURNING item."id"`);
  return rows.map((row) => row.id);
}

/**
 * The account owner's hold on an item a rerun was handling — one the clock handed to them while the
 * rerun ran — as the item about the rerun's own failure inherits it (§4.7 H4); or null when every
 * item it was handling is still the coordinator's.
 */
export async function ownerHoldOnHandledItems(
  tx: Prisma.TransactionClient,
  jobId: string,
): Promise<OwnerHeldItem | null> {
  const held = await tx.projectOpenItem.findFirst({
    where: { handlingJobId: jobId, state: 'OPEN', assignee: 'OWNER' },
    orderBy: [{ waitingSince: 'asc' }, { id: 'asc' }],
    select: { assigneeReason: true, waitingSince: true, escalatedAt: true },
  });
  return held
    ? {
        assigneeReason: held.assigneeReason as OpenItemAssigneeReason,
        waitingSince: held.waitingSince,
        escalatedAt: held.escalatedAt,
      }
    : null;
}

/**
 * §4.7 H3: the coordinator's rerun failed again. The items it was handling are SUPERSEDED / RETRIED by
 * the item this failure just opened — in the transaction that wrote the job's terminal state and
 * opened that item — and never merely closed: the failure is real, and the new item is where it stands
 * in front of somebody. `superseded_by_item_id` is the thread from one to the other, written now
 * because a closed item is never rewritten (`project_open_item_terminal_guard`).
 *
 * Whoever holds them: an item the clock handed to the owner while the rerun ran is superseded as well,
 * by an item that stays theirs (`heldByOwner`), so the owner is never left holding a card about a
 * failure that has since happened again.
 */
export async function supersedeHandledItems(
  tx: Prisma.TransactionClient,
  jobId: string,
  byItemId: string,
): Promise<string[]> {
  const rows = await tx.$queryRaw<Array<{ id: string }>>(Prisma.sql`
    UPDATE "project_open_item" item
       SET "state" = 'SUPERSEDED',
           "resolution" = 'RETRIED',
           "resolved_at" = now(),
           "resolved_by" = CASE
             WHEN item."handling_user_id" IS NOT NULL THEN 'USER'
             ELSE 'COORDINATOR' END,
           "resolved_by_user_id" = item."handling_user_id",
           "resolved_by_session_id" = item."handling_session_id",
           "resolution_note" = "handling_reason",
           "resolved_by_job_id" = "handling_job_id",
           "superseded_by_item_id" = ${byItemId}::uuid,
           "updated_at" = now()
      FROM "project_integration_job" job
     WHERE item."handling_job_id" = ${jobId}::uuid
       AND item."handling_job_id" = job."id"
       AND item."state" = 'OPEN'
       AND item."id" <> ${byItemId}::uuid
    RETURNING item."id"`);
  return rows.map((row) => row.id);
}

/**
 * The chain this task is one attempt in (§4.5 X-C1), and what has already failed on it.
 *
 * Both directions of `superseded_by_task_id`: the attempts this one replaced, and — for a task that
 * was itself replaced — the ones that replaced it. The count is every TASK_FAILED item on those
 * tasks since the last one of them was DONE, because a chain that succeeded and was reopened is not
 * a chain that has been failing all along.
 */
async function readChain(tx: Prisma.TransactionClient, taskId: string): Promise<ChainReading> {
  const [row] = await tx.$queryRaw<Array<{
    rootTaskId: string | null;
    failures: number;
    writes: number;
  }>>(Prisma.sql`
    WITH RECURSIVE "earlier" ("id", "depth") AS (
      SELECT ${taskId}::uuid, 0
      UNION ALL
      SELECT t."id", e."depth" + 1
        FROM "task" t JOIN "earlier" e ON t."superseded_by_task_id" = e."id"
       WHERE e."depth" < ${MAX_CHAIN_HOPS}
    ), "later" ("id", "depth") AS (
      SELECT ${taskId}::uuid, 0
      UNION ALL
      SELECT t."superseded_by_task_id", l."depth" + 1
        FROM "task" t JOIN "later" l ON t."id" = l."id"
       WHERE t."superseded_by_task_id" IS NOT NULL AND l."depth" < ${MAX_CHAIN_HOPS}
    ), "chain" AS (
      SELECT "id" FROM "earlier" UNION SELECT "id" FROM "later"
    ), "since" AS (
      SELECT max(i."resolved_at") AS "at"
        FROM "project_open_item" i
       WHERE i."task_id" IN (SELECT "id" FROM "chain") AND i."resolution" = 'TASK_DONE'
    )
    SELECT
      (SELECT e."id" FROM "earlier" e ORDER BY e."depth" DESC, e."id" LIMIT 1) AS "rootTaskId",
      (SELECT count(*)::int FROM "project_open_item" i, "since" s
        WHERE i."kind" = 'TASK_FAILED'
          AND i."task_id" IN (SELECT "id" FROM "chain")
          AND (s."at" IS NULL OR i."created_at" > s."at")) AS "failures",
      (SELECT count(*)::int FROM "project_open_item" i
        WHERE i."kind" = 'TASK_FAILED' AND i."task_id" = ${taskId}::uuid
          AND i."session_id" IS NULL) AS "writes"`);
  return {
    rootTaskId: row?.rootTaskId ?? taskId,
    failures: Number(row?.failures ?? 0),
    writes: Number(row?.writes ?? 0),
  };
}

/** What took an item's turn off a conversation's queue before a runner took it (§4.4 X-D5). */
export type UnrunOpenItemTurn =
  /** The conversation's run ended, and the drain that emptied its queue took this with it. */
  | { code: 'SESSION_ENDED'; ending: true }
  /** It was interrupted, and an interrupt drops what is queued behind the turn it stops. */
  | { code: 'TURN_INTERRUPTED' }
  /** One queued turn was withdrawn. */
  | { code: 'TURN_WITHDRAWN'; turnId: string };

/**
 * Take back an item's queued turn, in the transaction that takes it off the queue (§4.4 X-D5).
 *
 * "Delivered" is a turn a runner took, so a turn drained or deleted before that was never a delivery
 * and the item is still owed to somebody. Which somebody depends on what happened to the
 * conversation: an ENDING drain leaves nobody to read it, so the item becomes the owner's in this
 * same transaction; an interrupt or a withdrawal leaves the conversation alive, so the item stays
 * with the coordinator and is delivered again when its next turn ends (§4.4 X-D4).
 *
 * An ending drain whose run FAILED is the exception: the conversation is down, not over
 * (`conversationIsDown`), so the item stays the coordinator's too. A failed turn, the runner's
 * finalize and the reaper write that FAILED before they drain, which is what the read below sees;
 * an end somebody asked for drains before its status is written, and goes to the owner as before.
 * The drained turn is retired in place and keeps its key, which would make the next delivery a
 * replay of a turn nobody ran — so the assignment is re-made, same assignee and same clock, and
 * that delivery is a turn of its own.
 *
 * Called from every drain and delete that `deadLetterQueuedWatchWakes` is called from, immediately
 * beside it and for the same reason: nothing else would ever say the wake did not arrive.
 *
 * The read is the same shape as the statement that takes the turns off the queue, and a session with
 * nothing queued for it writes nothing. Lock order: the caller holds the Session row (rank 30); this
 * writes only delivery and item rows of that session's own items.
 */
export async function returnQueuedTurns(
  tx: Prisma.TransactionClient,
  sessionId: string,
  unrun: UnrunOpenItemTurn,
): Promise<void> {
  const queued = await tx.conversationTurn.findMany({
    where: {
      sessionId,
      ...('turnId' in unrun ? { id: unrun.turnId } : {}),
      status: 'PENDING',
      clientTurnId: { startsWith: OPEN_ITEM_TURN_PREFIX },
    },
    select: { clientTurnId: true },
  });
  if (queued.length === 0) return;
  const sent = await tx.projectOpenItemDelivery.findMany({
    where: {
      sessionId,
      purpose: 'ITEM',
      returnedAt: null,
      clientTurnId: { in: queued.map((turn) => turn.clientTurnId) },
    },
    select: { id: true, itemId: true },
  });
  if (sent.length === 0) return;
  const now = new Date();
  await tx.projectOpenItemDelivery.updateMany({
    where: { id: { in: sent.map((delivery) => delivery.id) }, returnedAt: null },
    data: { returnedAt: now, returnCode: unrun.code },
  });
  if (!('ending' in unrun)) return;
  // Keep every item assigned to COORDINATOR when its coordinator session ends, fails, or is
  // deleted (owner ruling 2026-12-09): moving `assignedAt` gives the next available coordinator
  // a fresh delivery key so it receives the waiting item once revived or replaced.
  await tx.projectOpenItem.updateMany({
    where: {
      id: { in: sent.map((delivery) => delivery.itemId) },
      state: 'OPEN',
      assignee: 'COORDINATOR',
    },
    data: { assignedAt: now },
  });
}

/** The item as the message below is built from it: columns that never change after it was opened. */
export interface OpenItemMessageSource {
  id: string;
  kind: string;
  title: string;
  projectId: string;
  taskId: string | null;
  /** The candidate a promotion's failure is about; absent or null for every other item. */
  promotionId?: string | null;
  payload: unknown;
  /** The fixes of this item whose landing is in (§4.4 X-D4 5); absent or empty before any has. */
  landedFixes?: readonly LandedFix[];
  /** The commit the item's own failed landing was handed (its job's `source_sha`), when it has one. */
  failedSourceSha?: string | null;
  /** Revision 42 (W9): the item is in its task's own work session's hands, so its cell holds no
   *  coordinator door and the text names none. */
  workSession?: boolean;
  /** Revision 42 (W7): why the item came back from its task's own work session, when it did. */
  workSessionReturnReason?: string | null;
}

/**
 * One fix of an item whose landing is in, as its re-keyed delivery words it (§4.4 X-D4 5). Only
 * what no longer changes — the task's id and its finished landing job, never the task's title — so
 * the same key words the same text (G6).
 */
export interface LandedFix {
  taskId: string;
  jobId: string;
  state: string;
  targetRef: string;
  landedSha: string | null;
}

/** The payload fields an integration item carries (§4.2's payload column), all of them optional
 *  because the message is also built for items an older build opened. */
interface IntegrationItemPayload {
  jobKind?: string;
  phase?: string;
  targetRef?: string;
  targetSha?: string;
  files?: string[];
  nothingLanded?: boolean;
  branchUnchanged?: boolean;
  check?: {
    name?: string;
    command?: string;
    exitCode?: number;
    expectedExitCode?: number;
    outputTail?: string;
    /** Set by the runner on a check it stopped at its budget. */
    timedOut?: boolean;
    durationMs?: number;
    /** The budget the check was stopped at, recorded with a timed-out check's failure. */
    timeoutSeconds?: number;
  } | null;
  errorCode?: string;
  errorDetail?: unknown;
  /**
   * J-T13: the commits that moved the upstream under a LAND_PROMOTION (contract §4.2's payload
   * note), at the top level and never inside `errorDetail`. Deliberately not read by
   * `integrationItemFacts` or `failureClassLines`: the delivery text is replayed byte for byte
   * (G6), and a field added for a person reading the payload must not move it.
   */
  upstreamMovedCommits?: unknown;
  /** What the failure was of (`landingFailureClass`), and which generation of the landing it was. */
  failureClass?: string | null;
  generation?: number;
  /** Present on a generation the coordinator asked for through `integration_retry` (J-T1b). */
  retry?: {
    retryOfJobId?: string;
    failureClass?: string | null;
    reason?: string | null;
    requestedBySessionId?: string | null;
    requestedByUserId?: string | null;
  } | null;
  /**
   * The landing session this attempt belongs to (§2.9 LS1), at the top level like
   * `upstreamMovedCommits` and for the same reason (G6): the delivery text is replayed byte for
   * byte, and this field is read by the item's card, never by its message.
   */
  landingSessionId?: string | null;
  /** The round inside the claim that failed, from 1, as the v2 reports named it (§2.2 J-T4). Its own
   *  top-level field, not read by the delivery text. */
  round?: number | null;
  /**
   * §10.5 O-L8: the runner whose check of a task's branch answered SOURCE_BRANCH_MISSING without
   * declaring integration-observe/v1, by the name its owner knows it by. The delivery text DOES read
   * this one, and the replay stays byte for byte (G6): an item is written once, and one opened before
   * this field has none.
   */
  outdatedRunner?: string;
  /**
   * §10.5 O-L8: the source of the candidate this item is about, written only when it is one task's
   * branch. The delivery text reads this one too, and the replay stays byte for byte (G6): a project
   * branch's payload never has it, and neither has one opened before this field.
   */
  sourceKind?: string;
}

/** §10.5 O-L8: whether an item's payload says its candidate is one task's branch. */
function taskBranchSourceOf(payload: unknown): boolean {
  if (!payload || typeof payload !== 'object' || Array.isArray(payload)) return false;
  return (payload as { sourceKind?: unknown }).sourceKind === 'TASK_BRANCH';
}

/** §10.5 O-L8: the out-of-date runner an item's payload names, or null for every other item. */
export function outdatedRunnerOf(payload: unknown): string | null {
  if (!payload || typeof payload !== 'object' || Array.isArray(payload)) return null;
  return filled((payload as { outdatedRunner?: unknown }).outdatedRunner);
}

/**
 * The landing session an item's payload records (§2.9 LS1), or null when it records none — a
 * payload an older build wrote, a promotion's item that predates the field, a kind that lands
 * nothing.
 */
export function landingSessionIdOf(payload: unknown): string | null {
  if (!payload || typeof payload !== 'object' || Array.isArray(payload)) return null;
  const value = (payload as { landingSessionId?: unknown }).landingSessionId;
  return typeof value === 'string' && value !== '' ? value : null;
}

/**
 * The claim an X-E5 item's payload names (§4.6 X-E5, revision 23), as its card reads it.
 *
 * The heading's "<N>m" counts from the last report; J12's two facts (the claim's protocol and
 * whether it ever recorded a push) decide the Abandon sentence; and the card's three rows are drawn
 * from the rest — the landing's generation, the runner with its last report and the lease's expiry,
 * and the step with the claim and round. Null for a payload that names none of them, which is what
 * an older build wrote; the card then says the cautious half of J12 ("it may have been pushed") and
 * leaves the heading's number out, rather than claiming a push that never happened. Every field
 * beyond the three the first build wrote is optional: an item opened before it draws what it has.
 */
export function leaseFactsOf(
  payload: unknown,
): {
  lastReportAt: string | null;
  leaseExpiredAt: string | null;
  jobKind: string | null;
  generation: number | null;
  phase: string | null;
  step: string | null;
  claimGeneration: number | null;
  round: number | null;
  checkCount: number | null;
  runner: string | null;
  progressProtocol: string | null;
  pushReported: boolean;
} | null {
  if (!payload || typeof payload !== 'object' || Array.isArray(payload)) return null;
  const row = payload as {
    lastReportAt?: unknown; leaseExpiredAt?: unknown; jobKind?: unknown; generation?: unknown;
    phase?: unknown; step?: unknown; claimGeneration?: unknown; round?: unknown; checkCount?: unknown;
    runner?: unknown; progressProtocol?: unknown; pushReported?: unknown;
  };
  const text = (value: unknown): string | null =>
    typeof value === 'string' && value !== '' ? value : null;
  const count = (value: unknown): number | null => {
    const n = typeof value === 'string' ? Number(value) : value;
    return typeof n === 'number' && Number.isInteger(n) ? n : null;
  };
  const lastReportAt = text(row.lastReportAt);
  const jobKind = text(row.jobKind);
  const progressProtocol = text(row.progressProtocol);
  if (lastReportAt === null && jobKind === null && progressProtocol === null && row.pushReported === undefined) {
    return null;
  }
  return {
    lastReportAt,
    leaseExpiredAt: text(row.leaseExpiredAt),
    jobKind,
    // Which generation of the work this claim was on, and the claim's own numbers: the card's
    // "generation N", "claim N · round N of M".
    generation: count(row.generation),
    phase: text(row.phase),
    step: text(row.step),
    claimGeneration: count(row.claimGeneration),
    round: count(row.round),
    checkCount: count(row.checkCount),
    runner: text(row.runner),
    progressProtocol,
    pushReported: row.pushReported === true,
  };
}

/** Longest tail of a check's output a turn carries. The payload holds 16 KiB; a turn is not a log. */
const MAX_CHECK_TAIL_IN_MESSAGE = 1_200;

/**
 * What the payload knows, in the words a reader acts on (§4.4 X-D2): which files conflicted, which
 * check disagreed and what it returned, which error code came back. Every value here is a column of
 * the item's own payload, which is why it is safe for the byte-for-byte replay `createTurn` does.
 */
function integrationItemFacts(kind: string, payload: IntegrationItemPayload): string[] {
  if (kind === 'INTEGRATION_CONFLICT') {
    const files = payload.files ?? [];
    return [
      `Merge conflict (${payload.phase ?? 'phase not recorded'}); the target branch ${payload.targetRef ?? '(not recorded)'} did not move.`,
      files.length > 0
        ? `Conflicting files (${files.length}):\n${files.map((file) => `- ${file}`).join('\n')}`
        : 'This conflict reported no file names.',
    ];
  }
  if (kind === 'INTEGRATION_CHECK_FAILED') {
    const check = payload.check;
    if (!check?.name) return ['A check on the merged tree did not pass, and this item did not record which one.'];
    const tail = typeof check.outputTail === 'string' ? check.outputTail : '';
    if (stoppedAtItsLimit(payload)) {
      return [
        `Check ${check.name} did not finish: the platform stopped it ${limitAndRunTime(check)}, so it reached no verdict; `
          + 'the target branch did not move.',
        ...(check.command ? [`It ran: ${check.command}`] : []),
        ...(tail ? [`The end of its output:\n${clip(tail.slice(-MAX_CHECK_TAIL_IN_MESSAGE))}`] : []),
      ];
    }
    return [
      `Check ${check.name} exited with code ${check.exitCode} (its declaration expects ${check.expectedExitCode}); `
        + 'the target branch did not move.',
      ...(check.command ? [`It ran: ${check.command}`] : []),
      ...(tail ? [`The end of its output:\n${clip(tail.slice(-MAX_CHECK_TAIL_IN_MESSAGE))}`] : []),
    ];
  }
  const detail = payload.errorDetail == null ? null : JSON.stringify(payload.errorDetail);
  const outdatedRunner = outdatedRunnerOf(payload);
  return [
    `The integration job ended with an error: ${payload.errorCode ?? 'no error code recorded'}.`,
    ...(payload.errorCode === 'CHECK_KILLED'
      ? ['The check process was killed by the operating system (likely out of memory) rather than failing on its own; '
        + 'automatic retries are exhausted, and this is not a red baseline. The target branch did not move.']
      : []),
    // §10.5 O-L8: the code alone reads as "this task has nothing to land", which it does not say.
    ...(outdatedRunner
      ? [`Runner ${outdatedRunner} does not declare integration-observe/v1, so it looked for this task's branch on the remote by name. `
        + 'That says nothing about whether the task has work to land. '
        + 'Update the runner, then run integration_retry on this candidate.']
      : []),
    ...(detail ? [`Error detail: ${clip(detail)}`] : []),
  ];
}

/** Whether the item's check was stopped by the platform at its time limit rather than ending on its own. */
function stoppedAtItsLimit(payload: IntegrationItemPayload): boolean {
  return payload.check?.timedOut === true || payload.failureClass === 'CHECK_TIMED_OUT';
}

/** A span of time as a reader states it: "4h 0m", "12m 5s", "40s". */
function spanOf(ms: number): string {
  const total = Math.round(ms / 1_000);
  const hours = Math.floor(total / 3_600);
  const minutes = Math.floor((total % 3_600) / 60);
  if (hours > 0) return `${hours}h ${minutes}m`;
  if (minutes > 0) return `${minutes}m ${total % 60}s`;
  return `${total}s`;
}

/** A limit in seconds: "4h" or "10m" when it is a round one, else the span it is. */
function limitOf(seconds: number): string {
  if (seconds >= 3_600 && seconds % 3_600 === 0) return `${seconds / 3_600}h`;
  if (seconds < 3_600 && seconds % 60 === 0) return `${seconds / 60}m`;
  return spanOf(seconds * 1_000);
}

/**
 * "at its 4h limit after running 4h 0m", from the check's own record: an item written before the
 * limit was recorded says it does not know it, and a run time that was not reported is left out.
 */
function limitAndRunTime(check: NonNullable<IntegrationItemPayload['check']>): string {
  const limit = typeof check.timeoutSeconds === 'number' && check.timeoutSeconds > 0
    ? `at its ${limitOf(check.timeoutSeconds)} limit`
    : 'at its time limit (this item did not record the limit)';
  const ran = typeof check.durationMs === 'number' && check.durationMs > 0 ? ` after running ${spanOf(check.durationMs)}` : '';
  return `${limit}${ran}`;
}

/**
 * The next step of a check the platform stopped at its time limit, for a landing and a candidate alike.
 *
 * The same check on the same tree takes about as long again, so a rerun is advised only beside a
 * reason the next run can be shorter; a check whose usual run is near its limit is a question for the
 * account owner — the limit, the command, or a fix for the slow part — and not a rerun at all. Each
 * half is written only where the cell holds its door.
 */
function timedOutNextStep(rerunWith: string | null, askOwnerMcp: string | null): string | null {
  const rerun = rerunWith == null ? null
    : 'The check ran out of time rather than failing. Run again as it stands, the same check on the same tree takes about as long and stops at the same limit, '
      + 'so rerun it once only when you can name why the next run will be shorter — the machine was under unusual load, the output above shows a one-off hang '
      + '(a stuck network call or lock, for example), or a fix for the slow part has landed since — and give that reason: '
      + rerunWith;
  const ask = askOwnerMcp == null ? null
    : 'If this check usually takes close to its limit or longer, a rerun will time out again: do not rerun it, '
      + `ask the account owner with ${askOwnerMcp} instead, offering options such as raising the check’s time limit, `
      + 'changing the merge-check command (to a faster one, or a subset of it), or filing a fix task for the slow part, '
      + 'with your recommended option and its reason.';
  return lines(rerun, ask) || null;
}

/** What each failure class means, in the sentence a coordinator decides the next step from. */
const FAILURE_CLASS_MEANING: Readonly<Record<string, string>> = {
  CONFLICT: 'both sides changed the same place, and git cannot merge them',
  CHECK_FAILED: 'the check ran to the end, and its exit code disagrees with its declaration',
  CHECK_TIMED_OUT: 'a check was still running when its time budget ran out, and the platform stopped it before it '
    + 'reached a verdict',
  ERROR: 'the integration job itself went wrong; this is not a check’s verdict',
};

/**
 * The failure's class, and — for a generation the coordinator asked for through `integration_retry`
 * — what it reran and why (J-T1b). Empty for a payload an older build wrote, which says neither.
 */
function failureClassLines(payload: IntegrationItemPayload, aboutTask: boolean): string[] {
  const lines: string[] = [];
  if (payload.failureClass) {
    const meaning = FAILURE_CLASS_MEANING[payload.failureClass];
    lines.push(`Failure class: ${payload.failureClass}${meaning ? ` (${meaning})` : ''}.`);
  }
  const retry = payload.retry;
  if (retry?.retryOfJobId) {
    lines.push(
      (aboutTask
        ? `This is generation ${payload.generation ?? '?'} of this task’s landing, rerun at the coordinator session’s request: the previous generation`
        : `This is check ${payload.generation ?? '?'} of this candidate for merging into main, rerun at the coordinator session’s request: the previous check`)
      + ` (job ${uuidToBase62(retry.retryOfJobId)}) failed with class ${retry.failureClass ?? 'not recorded'}, `
      + `and the reason given for the rerun was “${retry.reason ?? ''}”. The same failure has happened again: do not rerun it as it stands.`,
    );
  }
  return lines;
}

/**
 * The parts of a message this cell can write, in order: a part that would name a door the cell does
 * not hold is null, and is left out rather than written with a literal name the server would refuse
 * (`openItemDoorMessageNames`).
 */
function lines(...parts: Array<string | null>): string {
  return parts.filter((part): part is string => part != null && part !== '').join('\n');
}

/** The same parts, joined as the sentences they are: one after another, a space between them. */
function composed(...parts: Array<string | null>): string {
  return parts.filter((part): part is string => part != null && part !== '').join(' ');
}

/**
 * What an integration item says about the owner (§4.6 and §4.7, revision 13): once the coordinator
 * has taken it up it stays the coordinator's — no clock hands it over — so what the owner has to
 * decide is ASKED, and the item is handed over only when the owner has to act on it themselves.
 *
 * Each half is written only where this cell holds that door: a cell with no ask-owner door says
 * nothing about asking, and one with no hand-over door says nothing about handing over.
 */
function askOwnerFirst(
  projectId: string,
  itemId: string,
  doors: Pick<OpenItemDoorMessageNames, 'askOwnerMcp' | 'handOverMcp'>,
): string | null {
  const ask = doors.askOwnerMcp == null ? null
    : `If handling it runs into a trade-off only the account owner can decide (skipping or changing the merge check, for example), ask with ${doors.askOwnerMcp}`
      + ' (with a recommended option and your reason): the item stays with you, and the answer comes back to this session as a turn; '
      + 'once you have taken it up, the platform does not hand it to the account owner because time ran out.';
  const handOver = doors.handOverMcp == null ? null
    : `Only what the account owner must handle in person (their device, account or keys) is handed to them, with ${doors.handOverMcp}`
      + ` (projectId: ${projectId}, itemId: ${itemId}, note: why).`;
  return composed(ask, handOver) || null;
}

/**
 * The next step a LAND_TASK's failure leaves its coordinator, by the class it failed of (J-T1b).
 *
 * The task is already DONE — a landing is what follows a DONE — so no sentence here sends the
 * coordinator to run the task again: a fresh run starts on a new branch and never queues another
 * landing of the work it finished, which is how three DONE tasks of 34Y7My8sqhKLWtmCQYv1l stopped at
 * their first landing on 2026-10-01 with nothing able to move them. It is said without naming
 * `task_start`: this cell holds no such door, and the message names only doors the cell really has.
 */
function landingNextStep(
  projectId: string,
  itemId: string,
  taskId: string,
  payload: IntegrationItemPayload,
  doors: OpenItemDoorMessageNames,
): string {
  const read = `Read the task first (${doors.taskGetMcp}, taskId: ${taskId}; its comments and its session are there). The task itself is already DONE, `
    + 'and a failed landing does not change its status; starting the task again runs it on a new branch and does not queue this landing again.\n';
  const rework = `send the task back for rework with ${doors.taskReopenMcp}, or cancel it (${doors.taskUpdateMcp} to CANCELLED)`;
  const repair = `if you judge it a code or delivery problem, file a fix task with ${doors.taskCreateMcp} and attach it to this item with fixesOpenItemId: ${itemId}`
    + '; that is repair work, not a rewrite of a task that is already DONE.';
  const handOver = askOwnerFirst(projectId, itemId, doors);
  if (payload.phase === 'MAIN_SYNC') return read + mainSyncNextStep(payload, doors);
  if (payload.failureClass === 'CONFLICT' || (payload.files?.length ?? 0) > 0) {
    // No rerun is offered in a conflict's cell, so this sentence names none: the landing rerun is
    // what a conflict is refused, and the two doors that answer it are named instead.
    return read + lines(
      'Only a branch that changed can resolve a conflict: rerunning the landing as it stands would conflict again. '
        + `Instead, ${rework}; ${repair}`,
      handOver,
    );
  }
  // The rerun paragraph is written only where the cell really holds that door — the classes that
  // reach here are the ones a rerun answers, and the matrix gives them the door.
  const queues = 'it queues the next generation of this task’s landing; if that lands, the work goes into the project branch and on to the merge checks after it, and if it does not, a new item comes to you. '
    + 'Whether such a landing goes ahead is yours to judge, not a question for the account owner.';
  const retryArgs = ` (projectId: ${projectId}, taskId: ${taskId}, reason: why this time will be different): `;
  const rerun = stoppedAtItsLimit(payload)
    ? timedOutNextStep(doors.retryMcp == null ? null : `queue the landing once more with ${doors.retryMcp}${retryArgs}${queues}`, doors.askOwnerMcp)
    : doors.retryMcp == null ? null
      : `If it is not the delivery’s problem — the merge check’s baseline was repaired since, the integration machinery failed — queue the landing once more with ${doors.retryMcp}`
        + retryArgs + queues;
  return read + lines(
    'First work out whose red it is. If the delivery itself is the problem, ' + `${rework}; ${repair}`,
    rerun,
    handOver,
  );
}

/**
 * The next step a MAIN_SYNC conflict leaves its coordinator (§3.1 M3).
 *
 * The line conflicted while absorbing the upstream into the project branch, before it looked at the
 * task's branch, so the conflict is the line's and not the task's work. The general advice — send the
 * task back to rework — was followed on 2026-10-03 (task 34ZNP0XRLAnAreGEOvKuw) and its next landing
 * stopped in the same place. What resolves it is a source branch that already contains that absorb:
 * J-S2 then leaves the project branch's tip alone and J-S4 lands the source by MERGE.
 */
function mainSyncNextStep(
  payload: IntegrationItemPayload,
  doors: Pick<OpenItemDoorMessageNames, 'taskCommentMcp' | 'taskReopenMcp'>,
): string {
  const line = payload.targetRef ? `the project branch ${payload.targetRef}` : 'the project branch';
  // The recipe's third step is the one that names doors, and it is written from the cell: the real
  // MAIN_SYNC conflict cell holds both, and a cell that holds only the re-open still gets the step.
  const stepThree = doors.taskReopenMcp == null ? null
    : `3. The merge commit is put into the source branch by this task’s own session: ${doors.taskCommentMcp == null
        ? `send it back with ${doors.taskReopenMcp}, saying in that round that it does step 1 only`
        : `first write on the task with ${doors.taskCommentMcp} that this round does step 1 only, then send it back with ${doors.taskReopenMcp}`}. `
      + 'When it is DONE again, its next landing is queued.';
  return `This conflict stopped at MAIN_SYNC: the platform first merges the upstream (integration.upstreamRef in project_get) into the tip of ${line}, `
    + 'and the conflict happened there, before it looked at this task’s commits. The conflict is between the project line and the upstream, not in this task’s work: '
    + 'rerunning the landing as it stands would conflict again, and merely having the task redo its own work does not resolve it, '
    + 'because the next landing stops here first just the same.\n'
    + 'Absorb the upstream on the project line and resolve the conflict first, then land:\n'
    + `1. On this task’s source branch, merge in the tip of ${line} and the tip of the upstream, resolve the conflicts in the files above, `
    + 'and commit that merge commit. The task’s original work stays; it does not need redoing.\n'
    + '2. With both tips in the source branch, its next landing no longer merges the upstream first but lands in J-S4’s MERGE mode, '
    + 'and the tree that goes into the project branch is the source branch’s tree. If either tip moves on again while it lands, what happens '
    + 'depends on which one it is: if the PROJECT BRANCH tip moves, the source branch lacks its new tip, the landing stops at MAIN_SYNC as before, '
    + 'and that tip has to be merged in once more; if only the UPSTREAM moves, the landing merges the new upstream into this very source branch '
    + 'and, when that merge is clean, lands by MERGE with nothing more to do — only an upstream commit that really touches the resolved lines '
    + 'conflicts again.\n'
    + lines(stepThree == null ? null : `${stepThree}\n`, 'While this item is open, the landings of the other tasks on the same integration line wait (M2); only this task’s own next landing does not wait. '
      + 'Once it lands in the project branch, the platform closes this item, and the queued landings move on.');
}

/**
 * What a TASK_BRANCH candidate's failure says about a task filed to answer it (§10.5 O-L8). A MAIN line
 * has no branch for that task to change: its branch is its own candidate (M-F2), and a merge into main
 * from a MAIN line always asks (`automaticAuthorizationRefusal`). Nothing about it reaches this
 * candidate, which only a merge recorded for this same branch retires (M-T13), or this item, which
 * `rearmItemFixedBy` does not deliver again because a candidate's item is not a task landing's.
 */
function fixOfATaskBranch(doors: Pick<OpenItemDoorMessageNames, 'resolveMcp'>): string {
  return 'When that task is DONE its branch becomes a candidate of its own, with its own check and its own card for the account owner. '
    + 'Its landing leaves this candidate and this item as they are and does not bring this item back to you: '
    + `once this task’s work is on the project’s main branch, close this item with ${doors.resolveMcp}. `
    + 'Closing the last item about this candidate ends the candidate too, and its card leaves the account owner’s page (M-T14).';
}

/**
 * M-T13 said to the coordinator of a task branch's failed candidate: work it already put on the
 * upstream as other commits — a cherry-pick, a rebase or a squash by hand — is answered by the receipt
 * that names the commit carrying it. Without that receipt nothing can see the work landed: the commit
 * is a different one, the card stays in front of the owner, and the task reads as not landed
 * (2026-11-13, orbit/task-ai-c49d3a).
 */
function workAlreadyOnUpstream(doors: Pick<OpenItemDoorMessageNames, 'mergeReceiptMcp'>): string | null {
  if (doors.mergeReceiptMcp == null) return null;
  return 'If this task’s work is already on the project’s main branch as other commits — cherry-picked, rebased or squashed there by hand — '
    + `there is nothing to resolve: record the commit there that carries it with ${doors.mergeReceiptMcp} (result: ALREADY_MERGED, `
    + 'sessionId: the task’s work session, sourceBranch: this task’s branch, sourceSha: that commit, targetBranch: the project’s main branch). '
    + 'The receipt ends this candidate, its card and this item, and the task reads as landed. Do this whenever you put a task’s work on '
    + 'that branch by hand, before anything fails: a card that is still asking ends the same way.';
}

/**
 * The next step a blocked candidate's failure leaves its coordinator (§4.7 H1) — the item a promotion's
 * check or landing opens, which names no task.
 *
 * The same judgement a task's landing asks for, about a merge into main: a conflict is answered only
 * by a project branch that changed, and a red that is not the work's is checked again through
 * `integration_retry` with the candidate's id. What that door brings back is the QUESTION — a
 * candidate that passed its checks — and never the answer: the merge stays the account owner's card,
 * or the platform's own rule over a clean result, exactly as it was before the red.
 *
 * That is a PROJECT_BRANCH candidate. A TASK_BRANCH one, on a MAIN line, is said differently once its
 * payload names that source (§10.5 O-L8): no project branch can change there, and its merge always asks.
 */
function promotionNextStep(
  projectId: string,
  promotionId: string | null,
  itemId: string,
  payload: IntegrationItemPayload,
  doors: OpenItemDoorMessageNames,
): string {
  const taskBranch = taskBranchSourceOf(payload);
  const about = taskBranch
    ? 'A task stands behind this item, the one its title names: the job that failed was checking or landing that task’s branch, on its way to the project’s main branch. '
      + 'The failure does not change the task’s status.\n'
    : 'No task stands behind this item: it comes from the job of a promotion (merging the project branch into main), and such a job does no work for any single '
      + 'task.\n';
  if (payload.failureClass === 'CONFLICT' || (payload.files?.length ?? 0) > 0) {
    // The re-check is not named here: a conflict's cell holds no such door, and the sync task below
    // is the one that answers it.
    return about + lines(
      taskBranch ? workAlreadyOnUpstream(doors) : null,
      // A task's branch lands by a rebase (M6), so the project branch's recipe would fail here: a
      // resolution in a merge commit is dropped by the replay, which then meets the same conflict.
      taskBranch
        ? 'Rerunning the check as it stands would conflict again, and more commits on this task’s branch do not change this candidate: it is one commit of that branch, replayed onto the tip of the project’s main branch. '
          + `What answers this conflict is a new task: file one with ${doors.taskCreateMcp} that puts this task’s work on that tip, resolving the conflict in ordinary commits, and attach it to this item with fixesOpenItemId: ${itemId}. `
          + 'Do not resolve it in a merge commit: a task’s branch lands by a rebase, which drops merge commits and meets the same conflict again. '
          + fixOfATaskBranch(doors)
        : 'Only a project branch that changed can resolve a conflict: rerunning the check as it stands would conflict again. '
          + `File a sync task with ${doors.taskCreateMcp} that starts from the project branch tip and merges the upstream tip into its source branch, resolving the conflict and committing it; `
          + `attach it to this item with fixesOpenItemId: ${itemId}. `
          + 'Once that task lands, the platform opens a new candidate for the new branch tip and checks it again, '
          + 'and closes this candidate and this item with it.',
      askOwnerFirst(projectId, itemId, doors),
    );
  }
  const candidate = promotionId ? uuidToBase62(promotionId) : 'this candidate’s id';
  const retry = ` (projectId: ${projectId}, promotionId: ${candidate}, reason: why this time will be different)`;
  const afterPass = 'Once the check passes, the merge is still confirmed by the account owner on the card, '
    + (taskBranch ? 'as every merge into main from a MAIN line is' : 'or done by the platform itself under its usual rule')
    + ': this door only brings the candidate back to a state where it can be merged, and merges nothing for anybody.';
  const timedOut = stoppedAtItsLimit(payload);
  const rerun = timedOut
    ? timedOutNextStep(doors.retryMcp == null ? null : `rerun this candidate’s check once with ${doors.retryMcp}${retry}. ${afterPass}`, doors.askOwnerMcp)
    : doors.retryMcp == null ? null
      : `If it is not the work’s problem — the merge check’s baseline was repaired since, the integration machinery failed — rerun this candidate’s check once with ${doors.retryMcp}`
        + `${retry}. ${afterPass}`;
  // A timed-out check's paragraph above already puts the limit and the command to the account owner.
  const tradeOff = doors.askOwnerMcp == null || timedOut ? null
    : `If the merge-check command or its time limit has to change, or there is another trade-off only the account owner can decide, ask with ${doors.askOwnerMcp}`
      + ', giving at least two options, with the reason in the recommended one.';
  return about + lines(
    taskBranch ? workAlreadyOnUpstream(doors) : null,
    taskBranch
      ? `First work out whose red it is. If it is a code problem on this task’s branch, file a fix task with ${doors.taskCreateMcp} and attach it to this item with fixesOpenItemId: ${itemId}. `
        + 'A fix does not change this candidate: it runs on a branch of its own, so it has to carry this task’s work with it. '
        + fixOfATaskBranch(doors)
      : 'First work out whose red it is. If it is a code problem on the project branch, file a fix task with ' + `${doors.taskCreateMcp}`
        + ` and attach it to this item with fixesOpenItemId: ${itemId}; once it lands, the platform opens a new candidate.`,
    rerun,
    tradeOff,
    askOwnerFirst(projectId, itemId, doors),
  );
}

/**
 * The same payload again, this time as the ROWS an item's card draws (§7.5, mock 5).
 *
 * `integrationItemFacts` above is the same information written as prose for an agent, and this is
 * it as fields for a person's card. Both read one payload — neither is derived from the other —
 * which is why a card cannot come to disagree with the message the coordinator was handed.
 *
 * A key the payload does not carry reads as null (or as false, for the two booleans), so a payload
 * an older build wrote leaves a row the card skips rather than a hole it falls into. `failure` is
 * the one part read by KIND rather than by key: `how` and `chain` are a failed task's, and an
 * integration job's payload has neither, so reading them off one would invent a retry count no
 * failure ever had.
 *
 * `task` is a column of the item rather than of its payload — a conflict is about the task whose
 * branch would not land, and the card's first row names it.
 *
 * Null for the kinds whose card has no such rows (a question is its own card and a pause writes its
 * own sentence) and for a payload that is not an object at all.
 */
export function openItemFacts(
  kind: string,
  payload: unknown,
  task: { id: string; title: string } | null,
  mainBranch: string | null = null,
): OpenItemFacts | null {
  if (!(INTEGRATION_ITEM_KINDS as readonly string[]).includes(kind) && kind !== 'TASK_FAILED'
      && kind !== DELIVERY_REVIEW_KIND && kind !== 'LANDING_LEASE_EXPIRED') {
    return null;
  }
  if (!payload || typeof payload !== 'object' || Array.isArray(payload)) return null;
  const row = payload as IntegrationItemPayload & DeliveryReviewPayload & {
    how?: string;
    exitCode?: number;
    expectedExitCode?: number;
    chain?: { failuresInChain?: number; limit?: number };
  };
  const review = kind === DELIVERY_REVIEW_KIND ? deliveryReviewOf(row) : null;
  return {
    task,
    targetRef: filled(row.targetRef),
    targetSha: filled(row.targetSha),
    files: review ? review.paths : paths(row.files),
    nothingLanded: row.nothingLanded === true,
    check: checkResult(row.check),
    branchUnchanged: row.branchUnchanged === true,
    branchLine: row.branchUnchanged === true ? branchLineOf(row, mainBranch ?? 'main') : null,
    errorCode: filled(row.errorCode),
    failure: kind === 'TASK_FAILED'
      ? {
          how: filled(row.how),
          exitCode: typeof row.exitCode === 'number' ? row.exitCode : null,
          expectedExitCode: typeof row.expectedExitCode === 'number' ? row.expectedExitCode : null,
          attempt: typeof row.chain?.failuresInChain === 'number' ? row.chain.failuresInChain : 1,
          limit: typeof row.chain?.limit === 'number' ? row.chain.limit : TASK_FAILURE_CHAIN_LIMIT,
        }
      : null,
    review: review
      ? {
          reason: review.reason,
          declaredPaths: review.declaredPaths,
          ...(review.argument ? { argument: review.argument } : {}),
        }
      : null,
  };
}

/** A failed LAND_TASK check's Branch row, and the one any payload that names no promotion keeps. */
export const TASK_BRANCH_UNCHANGED_LINE =
  'unchanged — the task passed on its own branch; it fails only on the combined tree';

/**
 * What a failed check's Branch row says, by the job it failed in. A task's landing checks the task
 * branch merged onto the project's line, so the task had passed alone. A promotion checks the project
 * branch (or, on a MAIN line, one task's branch) merged with main: the payload records no run of that
 * branch on its own, only that the job moved nothing, so that is all these two sentences say.
 */
function branchLineOf(row: IntegrationItemPayload, main: string): string {
  if (row.jobKind !== 'CHECK_PROMOTION' && row.jobKind !== 'LAND_PROMOTION') return TASK_BRANCH_UNCHANGED_LINE;
  return taskBranchSourceOf(row)
    ? `unchanged — this task’s branch did not move, and nothing on it reached ${main}`
    : `unchanged — the project branch did not move, and nothing reached ${main}`;
}

function filled(value: unknown): string | null {
  return typeof value === 'string' && value !== '' ? value : null;
}

function paths(value: unknown): string[] {
  return Array.isArray(value)
    ? value.filter((file): file is string => typeof file === 'string' && file !== '')
    : [];
}

interface DeliveryReviewPayload {
  reason?: string;
  paths?: unknown;
  declaredPaths?: unknown;
  criterionKey?: string | null;
  argument?: unknown;
}

function deliveryReviewOf(row: DeliveryReviewPayload): {
  reason: DeliveryReviewReason;
  paths: string[];
  declaredPaths: string[];
  argument: string | null;
} | null {
  if (row.reason !== 'CRITERION_EXEMPTION_ARGUED' && row.reason !== 'OUTSIDE_DECLARED_SCOPE'
      && row.reason !== 'MERGE_REFUSED_BY_GIT') return null;
  return {
    reason: row.reason,
    paths: paths(row.paths),
    declaredPaths: paths(row.declaredPaths),
    argument: filled(row.argument),
  };
}

/** The check that disagreed, complete enough to draw: a payload that names no command is not one. */
function checkResult(value: IntegrationItemPayload['check']): IntegrationCheckResult | null {
  if (!value || typeof value !== 'object') return null;
  const check = value as Record<string, unknown>;
  if (typeof check.name !== 'string' || check.name === '') return null;
  if (typeof check.command !== 'string' || check.command === '') return null;
  return {
    name: check.name as IntegrationCheckResult['name'],
    command: check.command,
    expectedExitCode: typeof check.expectedExitCode === 'number' ? check.expectedExitCode : 0,
    exitCode: typeof check.exitCode === 'number' ? check.exitCode : null,
    timedOut: check.timedOut === true,
    durationMs: typeof check.durationMs === 'number' ? check.durationMs : 0,
    outputTail: typeof check.outputTail === 'string' ? check.outputTail : '',
  };
}

/**
 * What the coordinator is told (§0.3 G6). Derived only from columns that do not change, because a
 * replay of the same key compares the content byte for byte.
 *
 * It says what happened, that this item is theirs, and which decisions the platform will NOT make on
 * its own — a failed task is retried, replaced or cancelled by somebody who looked at it. The one
 * verb it does offer is the door §4.7 adds: an item the platform cannot close for itself — because
 * what ended it is not a fact it can read, work that landed by hand being the case that made this a
 * hole — is closed by its assignee, through `open_item_resolve`, with a reason.
 *
 * An integration item says what the payload knows — the files it conflicted on, the check that
 * disagreed and what it returned, the error code — because the reader's first question is which of
 * the two branches moved, and the answer is a column of this row. A promotion's failure names no
 * task, so it does not pretend to.
 *
 * Re-keyed because a fix of it landed (§4.4 X-D4 5), it opens with what landed — the reason it is in
 * front of the coordinator again — and then says everything it said the first time.
 */
export function openItemMessage(item: OpenItemMessageSource): string {
  // Revision 42 (W5, W9): an item its task's own work session holds is not the coordinator's to act on
  // yet, and its cell holds no coordinator door, so the text names none. `deliver` does not send it.
  if (item.workSession) return workSessionItemMessage(item);
  const prefaces = [handedBackPreface(item), landedFixPreface(item)].filter((text): text is string => text !== null);
  return [...prefaces, openItemBody(item)].join('\n\n');
}

/**
 * The coordinator's NEEDS_OWNER item (owner ruling 2026-12-12, `landing-owner-review.ts`): the Policy
 * Gate wants a person's decision, and the coordinator works on it first. Derived from the frozen payload
 * alone, so a replay of the same key words the same text (G6). It names what the coordinator may do and,
 * as plainly, what it may not: approve or decline, which stay the owner's.
 */
function needsOwnerCandidateMessage(
  item: OpenItemMessageSource,
  projectId: string,
  payload: { candidateId: string; detail?: string; upstreamRef?: string },
  receiptLines: readonly string[],
  tasksLine: string,
  notice: string,
): string {
  const candidateId = uuidToBase62(payload.candidateId);
  const target = (payload.upstreamRef ?? 'refs/heads/main').replace(/^refs\/heads\//, '');
  const summary = payload.detail?.trim()
    ? `Policy Gate summary:\n${payload.detail.split('\n').map((line) => `> ${line}`).join('\n')}\n`
    : '';
  return `From Orbit · exception item: ${item.title}\n\n`
    + `The Policy Gate signed NEEDS_OWNER on landing candidate ${candidateId} (targeting ${target}) in project `
    + `${projectId}: it wants a person's decision before this lands. The candidate is AWAITING_OWNER, and it is `
    + 'yours to handle first: no approval card is in front of the account owner while you hold it.\n'
    + summary
    + tasksLine
    + (receiptLines.length > 0 ? `\nStep receipts (look for NEEDS_OWNER and INCONCLUSIVE):\n${receiptLines.join('\n')}\n` : '')
    + '\nDo one of these:\n'
    + '1. Resolve it yourself. If the plan or the work is what needs changing, fix it and submit a new candidate '
    + 'with landing_submit_candidate, which replaces this one. If the landing policy itself is the blocker — for '
    + 'example two of its rules contradict each other, so no candidate can pass — propose a change with '
    + 'landing_policy_propose_change.\n'
    + '2. Ask the account owner one question with ask_owner, with a recommended default, and bind it to this '
    + `candidate: pass landingCandidateId: ${candidateId} and approveOption, the index of the option that means `
    + '"land it". If the owner picks that option, Orbit lands exactly this candidate, and only while its tree and '
    + 'the landing policy revision are still the ones you asked about; if either has moved, the answer lands '
    + 'nothing and you have to ask again. Orbit opens that option\'s description with "Merges tree <sha> into '
    + '<branch> now." so the owner sees which option merges; no other option may say "merges tree", or the '
    + 'question is refused.\n\n'
    + 'You cannot approve or decline this candidate yourself; both stay the account owner\'s. If you neither ask '
    + 'the owner nor replace the candidate within this project\'s exceptionEscalationSeconds — or if you close or '
    + `hand over this item without doing either — the candidate goes to the account owner's approval card as it is.\n\n${notice}`;
}

/** What each hand-back reason says happened (§12.4 `work_session_return_reason`). */
const HANDED_BACK_BECAUSE: Readonly<Record<string, string>> = {
  NO_NEW_COMMIT: 'its work settled without a new commit, so there is nothing new to land',
  TURN_FAILED: 'its fix turn failed or was interrupted, or the session could not get its runner',
  SESSION_ENDED: 'the session was ended or deleted by a person, or could not be revived',
  ROUNDS_EXHAUSTED: 'it has already used its rounds of fixes for this landing, and this one failed again',
  TASK_MOVED_ON: 'the task was reopened, cancelled or moved',
};

/**
 * What a handed-back item says first (revision 42, §12.5 W7): that the task's own work session had it, why it came
 * back, the rounds it used and its last words. Read from the payload's `workSession` and the item's return reason, both
 * written once at the hand-back, so a replay of the same key words the same text (G6).
 */
function handedBackPreface(item: OpenItemMessageSource): string | null {
  const workSession = (item.payload as { workSession?: Partial<LandingFixHandBack> } | null)?.workSession;
  if (!workSession || typeof workSession.sessionId !== 'string') return null;
  const reason = item.workSessionReturnReason ?? null;
  const because = reason ? HANDED_BACK_BECAUSE[reason] ?? null : null;
  const rounds = typeof workSession.rounds === 'number' ? workSession.rounds : 0;
  const words = typeof workSession.lastMessage === 'string' && workSession.lastMessage !== ''
    ? `Its last words: "${workSession.lastMessage}"`
    : 'It said nothing about it.';
  return lines(
    `From Orbit · handed back: this failure went first to the task's own work session `
      + `(session ${uuidToBase62(workSession.sessionId)}), which could not land it`
      + `${because ? `: ${because}` : ''}${reason ? ` (${reason})` : ''}. `
      + `It asked for ${rounds} ${rounds === 1 ? 'round' : 'rounds'} of landing.`,
    words,
    'It is yours from here, as below.',
  );
}

/** What an item in its task's own work session's hands says (revision 42, §12.5 W9): where it is, and
 *  that nothing is asked of the reader until it is handed back. */
function workSessionItemMessage(item: OpenItemMessageSource): string {
  const task = item.taskId ? ` of task ${uuidToBase62(item.taskId)}` : '';
  return [
    `From Orbit · exception item: ${item.title}`,
    '',
    `This failure is in the hands of the work session${task}, which is fixing it on its own branch. `
      + 'Nothing is asked of you: Orbit lands the new commit and runs the checks again by itself, and if '
      + 'the session cannot fix it, the item is handed back to the coordinator with the reason.',
    '',
    `Item id: ${uuidToBase62(item.id)}.`,
  ].join('\n');
}

/**
 * What a re-keyed item says first once a fix of it has landed (§4.4 X-D4 5).
 *
 * It says what landed and leaves the judgement where it was. The item is about ANOTHER task's work,
 * and whether that work went in with the fix is a question about commits, which this server cannot
 * ask — so the coordinator is handed the two commits to ask it of, and the door for each answer.
 */
function landedFixPreface(item: OpenItemMessageSource): string | null {
  const fixes = item.landedFixes ?? [];
  if (fixes.length === 0) return null;
  const payload = (item.payload ?? {}) as IntegrationItemPayload;
  const doors = openItemDoorMessageNames({
    kind: item.kind,
    assignee: 'COORDINATOR',
    taskId: item.taskId,
    promotionId: item.promotionId ?? null,
    payload,
    phase: payload.phase ?? null,
    jobKind: payload.jobKind ?? null,
    failureClass: payload.failureClass ?? null,
    workSession: item.workSession,
  });
  const projectId = uuidToBase62(item.projectId);
  const resolve = `${doors.resolveMcp} (projectId: ${projectId}, itemId: ${uuidToBase62(item.id)})`;
  // Both of these name a door, so both are written only where the item's own cell holds it.
  const ask = doors.askOwnerMcp == null ? null
    : `Anything that needs the account owner’s decision is asked with ${doors.askOwnerMcp}, and the item stays with you.`;
  const landedLines = fixes.map((fix) => {
    const target = fix.targetRef.startsWith('refs/heads/') ? fix.targetRef.slice('refs/heads/'.length) : fix.targetRef;
    const result = fix.state === 'NOTHING_TO_LAND'
      ? 'result NOTHING_TO_LAND (it had no commits of its own to land)'
      : `result ${fix.state}, on ${target}${fix.landedSha ? ` at ${fix.landedSha.slice(0, 12)}` : ''}`;
    return `- Fix task ${uuidToBase62(fix.taskId)}: ${result} (job ${uuidToBase62(fix.jobId)}).`;
  });
  const head = `From Orbit · fix landed: ${fixes.length === 1 ? 'the fix task attached to this item has' : 'the fix tasks attached to this item have'} landed:\n${landedLines.join('\n')}\n`;
  const aboutTask = item.taskId ? uuidToBase62(item.taskId) : null;
  if (!aboutTask || !(INTEGRATION_ITEM_KINDS as readonly string[]).includes(item.kind)) {
    // An item whose cell has no hand-close ends by its own door: the observation failures' (§10.6
    // O-J4) by an observation that succeeds.
    const ending = doors.resolveMcp == null && doors.observeMcp != null
      ? `if it has, look again with ${doors.observeMcp} (projectId: ${projectId}, reason: the fix has landed) — the item closes by itself when that observation succeeds`
      : `if it has, close it with ${resolve}, giving your reason`;
    return head + lines(
      'The platform does not close this item just because a fix landed. It is yours to judge whether the fix has answered it: '
        + `${ending}; if it has not, handle it as its original content below says.`
        + (ask == null ? '' : ` ${ask}`),
      'Below is this item’s original content.',
    );
  }
  const landedTip = [...fixes].reverse().find((fix) => fix.landedSha)?.landedSha ?? null;
  const check = item.failedSourceSha && landedTip
    ? `for example git merge-base --is-ancestor ${item.failedSourceSha} ${landedTip}`
    : 'against the target branch’s current tip';
  const requeue = doors.retryMcp == null ? null
    : `- If they are not (the fix only repaired the baseline), requeue its landing with ${doors.retryMcp} (projectId: ${projectId}, taskId: ${aboutTask}, `
      + 'reason: the fix has landed);';
  return head + lines(
    `The platform does not close this item just because a fix landed: it is about task ${aboutTask}’s own landing, `
      + 'and the server cannot tell whether that work went live together with the fix. Finishing it is yours:',
    `- First check whether the commits task ${aboutTask} delivered are already on the target branch (${check});`,
    `- If they are, close the item with ${resolve}, giving your reason;`,
    requeue,
    ask == null ? null : `- ${ask}`,
    'Below is this item’s original content.',
  );
}

/**
 * §10.6 O-J4: the project's observation failed three times in a row. It names only the doors the
 * item's cell holds (`openItemDoorMessageNames`): the observation that ends it (`integration_observe`,
 * §10.8), a fix task, the question to the owner and the hand-over — no hand-close, which the cell does
 * not hold — and says what closes it without anybody: the next observation that succeeds.
 */
function observationFailureMessage(
  item: OpenItemMessageSource,
  projectId: string,
  payload: IntegrationItemPayload & { failures?: unknown },
  notice: string,
  doorNames: ReturnType<typeof openItemDoorMessageNames>,
): string {
  const failures = typeof payload.failures === 'number' ? payload.failures : null;
  const observe = doorNames.observeMcp == null ? null
    : `Once a runner can reach the repository again, look again with ${doorNames.observeMcp} (projectId: ${projectId}, `
      + 'reason: what you changed): the item closes by itself when that observation succeeds.';
  const fix = doorNames.taskCreateMcp == null ? null
    : `If the repository needs work before it can be fetched, file it with ${doorNames.taskCreateMcp}.`;
  const ask = doorNames.askOwnerMcp == null ? null
    : `If the account owner has to decide something first, ask with ${doorNames.askOwnerMcp}; the item stays with you.`;
  const handOver = doorNames.handOverMcp == null ? null
    : `If only the account owner can give a runner access (their account or keys), hand the item to them with ${doorNames.handOverMcp} `
      + `(projectId: ${projectId}, itemId: ${uuidToBase62(item.id)}, note: why).`;
  return `From Orbit · exception item: ${item.title}\n\n`
    + `The observation that looks for project ${projectId}'s finished work on its integration line `
    + `${failures == null ? 'keeps failing' : `has failed ${failures} times in a row`}:\n`
    + `${integrationItemFacts(item.kind, payload).join('\n')}\n\n`
    + 'Until one succeeds, work an agent pushed to the line itself is not recorded as landed, and the tasks that '
    + 'depend on it wait. This item is yours. Usually the cause is access: no runner that declares '
    + 'integration-observe/v1 has a checkout of this repository it can fetch from. The platform looks again at the '
    + 'next fact that may have moved the line — a work session’s turn, a recorded receipt — and closes this item '
    + 'by itself when an observation succeeds.\n'
    + [observe, fix, ask, handOver].filter((line): line is string => line !== null).join('\n')
    + `\n\n${notice}`;
}

/**
 * The line-sync item's message (docs/design/project-line-upstream-sync.md §4.1): the project branch could not absorb
 * the upstream. It says that no task caused it and none needs reopening, that the line's landings wait and then go by
 * themselves, and how one sync task resolves it. Every door it names is its cell's (`openItemDoorMessageNames`).
 *
 * Read from the payload the item was opened with, plus the attempts appended to it. An attempt is appended in the same
 * statement that moves `assigned_at` (L-T2), which is the delivery key, so a replay of one key words the same text
 * (G6). The tasks it holds are not named here: that list grows without a new key, and the card reads it.
 */
function lineSyncMessage(
  item: OpenItemMessageSource,
  projectId: string,
  payload: IntegrationItemPayload & { upstreamRef?: string; upstreamSha?: string | null; attempts?: unknown },
  notice: string,
  doors: OpenItemDoorMessageNames,
): string {
  const short = (ref: string | undefined, fallback: string): string => ref ? ref.replace(/^refs\/heads\//, '') : fallback;
  const line = short(payload.targetRef, 'the project branch');
  const upstream = short(payload.upstreamRef, 'the upstream');
  const at = (sha: string | null | undefined): string => (sha ? ` at ${sha.slice(0, 7)}` : '');
  const files = payload.files ?? [];
  const itemId = uuidToBase62(item.id);
  const attempts = Array.isArray(payload.attempts)
    ? payload.attempts as Array<{ taskId?: string | null; sourceSha?: string | null }>
    : [];
  // A conflict reported after the first one, while the item was open, is a sync task's (only its landing is let
  // through): its commit holds a resolution that main moved past.
  const lastSync = attempts.length > 1 ? attempts[attempts.length - 1] : null;
  const fileText = files.length > 0 ? ` in ${files.join(', ')}` : '';
  const create = doors.taskCreateMcp == null ? null
    : `To resolve it, file one sync task with ${doors.taskCreateMcp}, fixesOpenItemId: ${itemId}. It starts from the tip of ${line}, `
      + `merges ${upstream} into its branch, resolves the conflicts in the files above, and commits that merge and nothing else. `
      + 'Its evidence says how each file was resolved. Its landing is the only one allowed through while this item is open; '
      + 'when it lands, this item closes and the waiting landings go ahead.'
      + (lastSync?.sourceSha
        ? ` A sync task already tried and its landing conflicted again, because ${upstream} moved on: start the new one by merging `
          + `${lastSync.sourceSha.slice(0, 7)}, the earlier sync task's commit, which already holds a resolution, and file it with `
          + 'supersedesTaskId naming the earlier sync task.'
        : '');
  const close = doors.resolveMcp == null ? null
    : `If ${upstream} is about to change these files itself, you can close this item instead (${doors.resolveMcp}, projectId: ${projectId}, `
      + `itemId: ${itemId}, with your reason). The next waiting landing then tries the sync again, and if it still conflicts, this item comes back.`;
  return `From Orbit · exception item: ${item.title}\n\n`
    + `The project branch ${line} could not absorb ${upstream}${at(payload.upstreamSha)}: merging ${upstream} into its tip`
    + `${at(payload.targetSha)} conflicted${fileText}.\n\n`
    + `The conflict is between the project branch and ${upstream}. No task's work caused it, and no task needs reopening or rework: `
    + 'every DONE task stays as it was judged. The landings queued on this line wait until the project branch has absorbed '
    + `${upstream}. Then they go ahead by themselves, in order.\n\n`
    + lines(create, close, askOwnerFirst(projectId, itemId, doors))
    + `\n\n${notice}`;
}

function openItemBody(item: OpenItemMessageSource): string {
  const projectId = uuidToBase62(item.projectId);
  const payload = (item.payload ?? {}) as {
    how?: string;
    exitCode?: number;
    expectedExitCode?: number;
    error?: string;
    chain?: { failuresInChain?: number; limit?: number };
  } & IntegrationItemPayload;
  const doorNames = openItemDoorMessageNames({
    kind: item.kind,
    assignee: 'COORDINATOR',
    taskId: item.taskId,
    promotionId: item.promotionId ?? null,
    payload,
    phase: payload.phase ?? null,
    jobKind: payload.jobKind ?? null,
    failureClass: payload.failureClass ?? null,
    workSession: item.workSession,
  });
  const notice = `Item id: ${uuidToBase62(item.id)}. This is a notice, not an interruption: the turn you were running was not interrupted by it, `
    + 'and you are reading it only after that turn ended, so go by the database state you have just read yourself.';
  // The one ending the platform cannot produce for itself, and the only place a coordinator is told
  // the door exists: work that landed by HAND — a replay of the branch that the platform never saw —
  // leaves the item saying "this did not land" for ever, because the branch tip is not an ancestor of
  // anything and no job will ever report a landing for it again.
  const handClose = 'Where the platform cannot close it by itself — the work is already on the target branch some other way, or you have dealt with it separately — '
    + `close it with ${doorNames.resolveMcp}, giving your reason: it is marked handled (HANDLED), and your session and reason stay on the item.`;
  if ((INTEGRATION_ITEM_KINDS as readonly string[]).includes(item.kind) && payload.jobKind === 'OBSERVE_LANDING') {
    return observationFailureMessage(item, projectId, payload, notice, doorNames);
  }
  if (item.kind === 'INTEGRATION_CONFLICT' && !item.taskId && !item.promotionId && payload.phase === 'MAIN_SYNC') {
    return lineSyncMessage(item, projectId, payload, notice, doorNames);
  }
  if ((INTEGRATION_ITEM_KINDS as readonly string[]).includes(item.kind) && typeof (payload as { candidateId?: unknown }).candidateId === 'string') {
    const candidatePayload = payload as {
      candidateId: string;
      failureCode?: string;
      failureMode?: string;
      detail?: string;
      upstreamRef?: string;
      sourceTaskIds?: string[];
      conflicts?: string[];
      stepReceipts?: Array<{
        stageIndex?: number;
        kind?: string;
        name?: string;
        status?: string;
        exitCode?: number | null;
        summary?: string | null;
        outputTail?: string | null;
        evidenceFileIds?: string[];
      }>;
    };
    const receiptLines: string[] = [];
    for (const step of candidatePayload.stepReceipts ?? []) {
      const exitPart = step.exitCode != null ? `, exit ${step.exitCode}` : '';
      const evPart = Array.isArray(step.evidenceFileIds) && step.evidenceFileIds.length > 0
        ? `, evidence: ${step.evidenceFileIds.join(', ')}`
        : '';
      receiptLines.push(
        `- Stage ${step.stageIndex ?? 0} [${step.kind ?? 'STEP'}] ${step.name ?? 'step'}: ${step.status ?? 'UNKNOWN'}${exitPart}${evPart}`
        + (step.summary ? ` — ${step.summary}` : ''),
      );
      if (step.outputTail) {
        receiptLines.push(`  Output tail: ${step.outputTail.slice(-600)}`);
      }
    }
    const conflictLine = Array.isArray(candidatePayload.conflicts) && candidatePayload.conflicts.length > 0
      ? `Conflicts: ${candidatePayload.conflicts.join(', ')}\n`
      : '';
    const tasksLine = Array.isArray(candidatePayload.sourceTaskIds) && candidatePayload.sourceTaskIds.length > 0
      ? `Source tasks: ${candidatePayload.sourceTaskIds.map((id) => uuidToBase62(id)).join(', ')}\n`
      : '';
    if (candidatePayload.failureCode === 'NEEDS_OWNER') {
      return needsOwnerCandidateMessage(item, projectId, candidatePayload, receiptLines, tasksLine, notice);
    }
    return `From Orbit · exception item: ${item.title}\n\n`
      + `Landing candidate ${uuidToBase62(candidatePayload.candidateId)} in project ${projectId} failed`
      + `${candidatePayload.failureCode ? ` (${candidatePayload.failureCode})` : ''}.\n`
      + (candidatePayload.detail ? `${candidatePayload.detail}\n` : '')
      + tasksLine
      + conflictLine
      + (receiptLines.length > 0 ? `\nStep receipts:\n${receiptLines.join('\n')}\n` : '')
      + (candidatePayload.failureCode === 'VERIFICATION_INCOMPLETE'
        ? '\nThe owner was not asked: Orbit puts a landing in front of the owner only once every check has finished. '
          + 'Fix the check that failed (or the red already on the target branch), then submit the work again with '
          + 'landing_submit_candidate; the checks that never ran run on the new candidate.\n'
        : '')
      + `\nThis item is yours. Spawn a fix task, adjust the batch, or close it with ${doorNames.resolveMcp} once handled.\n\n${notice}`;
  }
  if ((INTEGRATION_ITEM_KINDS as readonly string[]).includes(item.kind)) {
    const taskId = item.taskId ? uuidToBase62(item.taskId) : null;
    // §4.7 H1–H3, said once for both scopes: a rerun does not close this item, its result does.
    // Written only where this cell holds the rerun door — a conflict's item is not put into
    // "being handled" by any press, and its message names none.
    const handling = (what: string, success: string): string => doorNames.retryMcp == null ? ''
      : `After you ${what} with ${doorNames.retryMcp}, this item shows as `
        + `being handled and stays open until the rerun job has a result: if ${success}, it is marked handled (HANDLED) automatically, with your session `
        + 'and reason recorded; if it fails again, it is marked superseded (RETRIED), and the new failure opens an item of its own.';
    return `From Orbit · exception item: ${item.title}\n\n`
      + `An integration in project ${projectId} did not put the work on the integration line:\n`
      + `${[...integrationItemFacts(item.kind, payload), ...failureClassLines(payload, taskId !== null)].join('\n')}\n\n`
      + 'This item is yours. The platform does not by itself retry an integration that did not land, so no second job will appear on its own; '
      + 'what you have to judge is the next step.\n'
      + (taskId
        ? `${landingNextStep(projectId, uuidToBase62(item.id), taskId, payload, doorNames)}\n`
          + 'When the task lands, is cancelled or is superseded, the platform closes this item itself; the landing of a fix task attached to it does not count: '
          + `the platform then delivers this item again, for you to check and then close or requeue. `
          + composed(handling('requeue its landing', 'it lands'), `You do not need to report back. ${handClose}`) + '\n'
        : `${promotionNextStep(projectId, item.promotionId ?? null, uuidToBase62(item.id), payload, doorNames)}\n`
          + (taskBranchSourceOf(payload)
            ? 'When this candidate is merged or declined, or a merge of this task’s branch onto the project’s main branch is recorded, the platform closes this item itself. '
            : 'When this candidate is superseded by a new landing, declined or merged, the platform closes this item itself. ')
          + composed(handling('rerun the check', 'the check passes'), `You do not need to report back. ${handClose}`) + '\n')
      + `\n${notice}`;
  }
  if (item.kind === DELIVERY_REVIEW_KIND && item.taskId) {
    return deliveryReviewMessage(item, projectId, payload, notice, doorNames);
  }
  if (item.kind === LANDING_UNOBSERVED_KIND && item.taskId) {
    return landingUnobservedMessage(item, projectId, payload, notice, doorNames);
  }
  if (item.kind === 'CHECK_UNAVAILABLE' && item.taskId) {
    const why = (item.payload as { message?: string })?.message ?? 'The check could not run.';
    return `${item.title} (task ${uuidToBase62(item.taskId)}). ${why} The task is still pending. `
      + 'Fix the environment or edit the check with task_update, then run the check again.\n\n' + notice;
  }
  if (item.kind !== 'TASK_FAILED' || !item.taskId) {
    return `From Orbit · exception item: ${item.title}\n\n`
      + `Project ${projectId} has an exception for you to handle. Item id: ${uuidToBase62(item.id)}.\n\n`
      + 'This is a notice, not an interruption: you are reading it only after your previous turn ended, so go by the database state you read yourself.';
  }
  const taskId = uuidToBase62(item.taskId);
  const attempt = payload.chain?.failuresInChain ?? 1;
  const detail = [
    payload.exitCode !== undefined
      ? `The acceptance command exited with code ${payload.exitCode}; its declaration expects ${payload.expectedExitCode ?? 0}.`
      : null,
    payload.error ? `Failure message:\n${payload.error}` : null,
  ].filter((line): line is string => !!line);
  return `From Orbit · exception item: ${item.title}\n\n`
    + `Task ${taskId} in project ${projectId} failed: ${howInWords(payload.how)}.\n`
    + (detail.length > 0 ? `${detail.join('\n')}\n` : '')
    + `This is failure ${attempt} on this chain of attempts.\n\n`
    + `This item is yours, and what you have to judge is the next step: run it again (${doorNames.taskStartMcp}), file a task that supersedes it `
    + `(${doorNames.taskCreateMcp} with supersedesTaskId), or cancel it (${doorNames.taskUpdateMcp} to CANCELLED). `
    + `For why it failed, first read the task’s comments and its session with ${doorNames.taskGetMcp} (taskId: ${taskId}); do not guess from this message.\n`
    + 'When the task runs again, is superseded, is cancelled or is done, the platform closes this item itself; you do not need to report back. '
    + `${handClose}\n\n`
    + notice;
}

/** What each reading of a `LANDING_UNOBSERVED` says happened (§10.7's `reason`). */
const LANDING_UNOBSERVED_READING: Readonly<Record<LandingUnobservedReason, string>> = {
  NOT_ON_LINE: 'Orbit looked at the line and did not find the commit it delivered there.',
  APPLIED_AS_OTHER_COMMITS: 'Orbit looked at the line and did not find the commit it delivered, but every change '
    + 'that commit makes is already there: the work went in as other commits (rebased, squashed or cherry-picked).',
  WORK_ELSEWHERE: 'The branch it delivered carries no commits of its own, yet a session of it reported work: '
    + 'the work is somewhere other than that branch.',
  IDENTITY_UNKNOWN: 'Orbit could not tell which commit it delivered: the session it finished in did not report '
    + 'the tip of the branch the work ended on.',
};

/**
 * What the coordinator is told about a finished task's work that is not on its line (§10.7, §10.8).
 *
 * It says what was seen, and that the item ends with a fact about the task rather than by hand. Every
 * executable it names is one of this cell's own doors, read from the table like the rest of the prose:
 * the receipt that names the commit carrying the work, the send-back, the codeless declaration, the
 * cancel and the supersession, and the hand-over and the question to the owner. Read only from columns
 * that never change, so the same key words the same text (G6).
 */
function landingUnobservedMessage(
  item: OpenItemMessageSource,
  projectId: string,
  payload: unknown,
  notice: string,
  doors: OpenItemDoorMessageNames,
): string {
  const row = (payload ?? {}) as {
    reason?: string; deliveredSha?: string | null; baseSha?: string | null; branch?: string | null;
    upstreamRef?: string | null; observedUpstreamSha?: string | null; observedLineSha?: string | null;
    observedAt?: string | null;
  };
  const taskId = uuidToBase62(item.taskId!);
  const line = landingLineOf(payload) ?? 'the line';
  const upstream = filled(row.upstreamRef) ? branchName(row.upstreamRef!) : null;
  const reading = LANDING_UNOBSERVED_READING[row.reason as LandingUnobservedReason]
    ?? 'Orbit has not seen its work on the line.';
  const delivered = filled(row.deliveredSha)
    ? `It delivered ${row.deliveredSha}${filled(row.baseSha) ? ` (forked from ${row.baseSha})` : ''}`
      + `${filled(row.branch) ? ` on ${row.branch}` : ''}.`
    : null;
  const tips = [
    upstream && upstream !== line && filled(row.observedUpstreamSha) ? `${upstream} at ${row.observedUpstreamSha!.slice(0, 12)}` : null,
    filled(row.observedLineSha) ? `${line} at ${row.observedLineSha!.slice(0, 12)}` : null,
  ].filter((tip): tip is string => tip != null);
  const observed = filled(row.observedAt) && tips.length > 0
    ? `When Orbit looked (${row.observedAt}), it saw ${tips.join(' and ')}.`
    : null;
  const answers = [
    doors.mergeReceiptMcp == null ? null
      : `The work is on ${line} as other commits: record the commit on ${line} that carries it with ${doors.mergeReceiptMcp} `
        + `(result: ALREADY_MERGED, sessionId: the task’s work session, sourceSha: that commit, targetBranch: ${line}). `
        + 'The item closes as landed, and the tasks waiting on it start.',
    doors.observeMcp == null ? null
      : `The commit may have reached ${line} since Orbit looked — pushed after the task finished, or carried there by a later task: `
        + `look again with ${doors.observeMcp} (projectId: ${projectId}, reason: why it may be there now). The item reads as being `
        + 'handled until that observation reports; if it sees the commit, the item closes as landed and the tasks waiting on it start.',
    doors.taskReopenMcp == null ? null
      : `The work never reached ${line}: send the task back with ${doors.taskReopenMcp} (taskId: ${taskId}), saying `
        + (row.reason === 'WORK_ELSEWHERE'
          ? 'its work has to be committed on the branch it delivers'
          : `it has to push its commits to ${line}`)
        + '. The item closes, and the next DONE freezes the work again and looks for it.',
    doors.taskUpdateMcp == null ? null
      : `The task produces no code after all: declare it codeless with ${doors.taskUpdateMcp} (codeless: true, `
        + 'codelessReason: why). A task with commits of its own is refused, and its commits land the ordinary way.',
    doors.taskUpdateMcp == null || doors.taskCreateMcp == null ? null
      : `The work should not land: cancel the task (${doors.taskUpdateMcp} to CANCELLED), or file a task that supersedes it `
        + `(${doors.taskCreateMcp} with supersedesTaskId).`,
  ].filter((answer): answer is string => answer != null);
  return `From Orbit · exception item: ${item.title}\n\n`
    + `Task ${taskId} in project ${projectId} is DONE, but its work is not on ${line} yet. ${reading}\n`
    + lines(delivered, observed)
    + `${delivered || observed ? '\n' : ''}`
    + `Tasks that depend on it do not start until its landing is recorded.\n\n`
    + 'This item is yours. It ends with a fact about the task, never by hand: the platform refuses to close it as handled '
    + `while the work is not on the line.${doors.taskGetMcp == null ? '' : ` Read the task first (${doors.taskGetMcp}, taskId: ${taskId}).`} `
    + 'Then choose one:\n'
    + `${answers.map((answer) => `- ${answer}`).join('\n')}\n`
    + `${askOwnerFirst(projectId, uuidToBase62(item.id), doors) ?? ''}\n\n`
    + notice;
}

const MAX_REVIEW_PATHS_IN_MESSAGE = 40;
const MAX_REVIEW_ARGUMENT_IN_LINE = 160;

/** The list-card summary for a delivery review. */
export function deliveryReviewDetailLine(payload: unknown): string {
  const review = deliveryReviewOf((payload ?? {}) as DeliveryReviewPayload);
  if (!review) return '';
  if (review.reason === 'CRITERION_EXEMPTION_ARGUED') {
    if (!review.argument) return '';
    const line = review.argument.replace(/\s+/g, ' ');
    return line.length > MAX_REVIEW_ARGUMENT_IN_LINE
      ? `Its reason: ${line.slice(0, MAX_REVIEW_ARGUMENT_IN_LINE)}…`
      : `Its reason: ${line}`;
  }
  const count = review.paths.length;
  const files = `${count} file${count === 1 ? '' : 's'}`;
  const first = review.paths[0];
  const rest = count > 1 ? ` · +${count - 1}` : '';
  const named = first ? ` · ${first}${rest}` : '';
  return review.reason === 'MERGE_REFUSED_BY_GIT'
    ? `Git refused ${files}${named}`
    : `${files} outside its declaration${named}`;
}

/**
 * Explain the mechanical observation and the bounded coordinator choices.
 *
 * Every executable it names is one of this cell's own doors, read from the table like the rest of
 * the prose: a review's send-back is `task_comment` + `task_reopen`, its supersession
 * `task_update` + `task_create`, and its rerun the landing's own door. The one thing it says about
 * the account owner is that this is NOT their question, so it names no owner door at all.
 */
function deliveryReviewMessage(
  item: OpenItemMessageSource,
  projectId: string,
  payload: unknown,
  notice: string,
  doors: OpenItemDoorMessageNames,
): string {
  const review = deliveryReviewOf((payload ?? {}) as DeliveryReviewPayload);
  const taskId = uuidToBase62(item.taskId!);
  const itemId = uuidToBase62(item.id);
  const listed = (label: string, all: readonly string[]): string => {
    if (all.length === 0) return `${label}: none\n`;
    const shown = all.slice(0, MAX_REVIEW_PATHS_IN_MESSAGE).map((file) => `- ${file}`).join('\n');
    const more = all.length > MAX_REVIEW_PATHS_IN_MESSAGE
      ? `\n- … and ${all.length - MAX_REVIEW_PATHS_IN_MESSAGE} more`
      : '';
    return `${label} (${all.length}):\n${shown}${more}\n`;
  };
  const resolve = `${doors.resolveMcp} (projectId: ${projectId}, itemId: ${itemId})`;
  const retry = `${doors.retryMcp} (projectId: ${projectId}, taskId: ${taskId}, `
    + 'reason: why this time will be different)';
  const conflict = review?.reason === 'MERGE_REFUSED_BY_GIT';
  const exemption = review?.reason === 'CRITERION_EXEMPTION_ARGUED';
  const observed = conflict
    ? `Task ${taskId} in project ${projectId} has a merge receipt saying git refused the merge.\n`
      + listed('Files git reported as conflicting', review?.paths ?? [])
    : exemption
      ? `Task ${taskId} in project ${projectId} keeps the completion criterion it declared although Orbit questioned it `
        + 'when the task was filed — its acceptance wording read like another way of judging it — and whoever filed it '
        + 'wrote down why. The platform only notices that this reason exists and does not judge whether it holds.\n'
        + `The reason, as written:\n“${review?.argument ?? ''}”\n`
      : `The delivery of task ${taskId} in project ${projectId} changed files its own declaration does not mention. `
        + 'This is a mechanical scope warning: the platform only compares the paths written in the task’s title, description and acceptance criteria with the files '
        + 'this delivery actually changed, and does not judge whether those changes are right.\n'
        + listed('Paths the declaration names', review?.declaredPaths ?? [])
        + listed('Files changed outside the declaration', review?.paths ?? []);
  const answers = conflict
    ? [
        `Send it back: write with ${doors.taskCommentMcp} where the conflict is, then ${doors.taskReopenMcp} (taskId: ${taskId}), so that it is resolved on the task branch;`,
        `Supersede it: ${doors.taskUpdateMcp} to CANCELLED, then ${doors.taskCreateMcp} with supersedesTaskId, filing a task that can be merged;`,
        `Already resolved and merged by hand: record that merge with merge_receipt (this item closes by itself once the work lands), or use ${resolve} to say how you dealt with it;`,
        'Do not rerun it as it stands: merging the same commits again would conflict again, and the landing rerun does not accept a conflict either.',
      ]
    : exemption
      ? [
          `Accept the reason: the acceptance criterion this task serves really is judged the way the task declared, and the evidence it was judged on shows it is met — use ${resolve} to state your judgment, and the reason stays on the item. Accepting only records the judgment and merges nothing by itself;`,
          `Send it back: the reason does not hold, so the work has not been checked the way its acceptance criterion needs — write with ${doors.taskCommentMcp} what still has to be shown and how, then ${doors.taskReopenMcp} (taskId: ${taskId}) so that it is redone as the original task;`,
          `Supersede it: the task should have declared a different completion criterion — ${doors.taskUpdateMcp} to CANCELLED, then ${doors.taskCreateMcp} with supersedesTaskId, the new task declaring the one its acceptance criterion needs;`,
        ]
      : [
          `Accept the scope: these files belong to what this delivery had to do — use ${resolve} to state your judgment, and the reason stays on the item. Accepting only records the judgment and merges nothing by itself;`,
          `Send it back: the delivery changed something it should not have — write with ${doors.taskCommentMcp} which changes to withdraw or split out, then ${doors.taskReopenMcp} (taskId: ${taskId}) so that it is redone as the original task;`,
          `Supersede it: the task’s scope itself was written wrong — ${doors.taskUpdateMcp} to CANCELLED, then ${doors.taskCreateMcp} with supersedesTaskId, the new task’s declaration naming the paths it has to change;`,
          `Rerun the landing: the delivery is fine, and the landing check failed, timed out or hit an integration error — requeue the landing once with ${retry}; a conflict cannot be rerun.`,
        ];
  return `From Orbit · exception item: ${item.title}\n\n`
    + `${observed}\n`
    + 'Whether this delivery lands is yours to judge, and it does not go to the account owner first. '
    + `Read the task’s declaration (${doors.taskGetMcp}, taskId: ${taskId}), the criterion it serves (acceptanceCriteriaItems in `
    + `project_get) and ${exemption ? 'the evidence it was judged on' : 'its actual changes'}, then choose one:\n`
    + `${answers.map((line) => `- ${line}`).join('\n')}\n`
    + `When the task is sent back, cancelled or superseded${exemption ? ', or its work lands' : ''}, the platform closes this item itself; once you take it up it stays yours, `
    + 'and the platform does not hand it to the account owner because time ran out.\n'
    + 'This is not a question about the acceptance criteria, so do not put it to the account owner as one: changing the acceptance criteria and confirming the set of criteria are still only the account owner’s to decide, '
    + 'and a criterion that changed after the work started is the account owner’s blocker.'
    + (exemption
      ? ' If the reason in fact argues that the acceptance criterion this task serves should not apply or should say something else, do not accept it: that would be changing the acceptance criteria. File that change with project_update, and the account owner answers it on a card.'
      : '')
    + '\n\n'
    + notice;
}

/**
 * The same item as a CARD: the fields the message above turns into prose, kept as fields
 * (`OpenItemDeliveryCard`, §4.4 X-D2).
 *
 * WHY IT IS READ HERE AND NOT WRITTEN AT DELIVERY TIME. What a client draws is a `user` event —
 * the runner's echo of the turn — so the only place a structured reading can live is beside that
 * echo, which is stored when the runner posts it and not when the turn was queued. Everything the
 * card says is re-derived from committed rows at that moment: the item's own columns, and the
 * landing, read live from the merge receipts of the task the item is about (the fold in
 * `project-criterion-landing`, so the card cannot say a different thing about landing than the
 * project read does).
 *
 * Nothing here decides anything: it is a reading, taken once, of a row that already exists. An item
 * that has since been resolved or handed to the owner still reads — the card is about the delivery
 * that was made, and a reader looking at it later is looking at what was handed over.
 */
export async function readOpenItemDeliveryCard(
  prisma: Pick<PrismaService, 'projectOpenItem' | 'projectCodebase' | 'task'>,
  itemId: string,
  /** The owner of the session the turn is on: an item of anybody else's is no card of this turn's. */
  ownerId: string,
): Promise<OpenItemDeliveryCard | null> {
  const item = await prisma.projectOpenItem.findFirst({
    where: { id: itemId, ownerId },
    select: {
      id: true,
      kind: true,
      title: true,
      payload: true,
      taskId: true,
      sessionId: true,
      projectId: true,
      assignee: true,
      state: true,
      handoverNote: true,
      promotionId: true,
      fuseEpisodeId: true,
    },
  });
  if (!item) return null;
  const payload = (item.payload ?? {}) as IntegrationItemPayload & {
    how?: string;
    exitCode?: number;
    expectedExitCode?: number;
    chain?: { failuresInChain?: number; limit?: number };
  };
  const task = item.taskId
    ? await prisma.task.findUnique({
        where: { id: item.taskId },
        select: {
          id: true,
          title: true,
          mergeReceipts: { select: { result: true, targetBranch: true } },
        },
      })
    : null;
  // The binding, read once: the branches the landing is judged against, and the main branch the next
  // step names (main with no repository bound).
  const codebase = await prisma.projectCodebase.findFirst({
    where: { projectId: item.projectId, slot: 'primary' },
    select: { upstreamRef: true, integrationRef: true },
  });
  const branches = landingBranchesFor(codebase);
  const receipts = task?.mergeReceipts ?? [];
  return {
    itemId: item.id,
    kind: item.kind as OpenItemKind,
    title: item.title,
    task: task ? { id: task.id, title: task.title, sessionId: item.sessionId } : null,
    files: item.kind === 'INTEGRATION_CONFLICT'
      ? payload.files ?? []
      : item.kind === DELIVERY_REVIEW_KIND
        ? deliveryReviewOf(payload as DeliveryReviewPayload)?.paths ?? []
        : [],
    targetRef: payload.targetRef ?? null,
    check: payload.check?.name
      ? {
          name: payload.check.name,
          exitCode: payload.check.exitCode ?? null,
          expectedExitCode: payload.check.expectedExitCode ?? null,
        }
      : null,
    errorCode: item.kind === 'INTEGRATION_ERROR' ? payload.errorCode ?? null : null,
    failure: item.kind === 'TASK_FAILED'
      ? {
          how: payload.how ?? null,
          exitCode: payload.exitCode ?? null,
          expectedExitCode: payload.expectedExitCode ?? null,
          attempt: payload.chain?.failuresInChain ?? 1,
          limit: payload.chain?.limit ?? TASK_FAILURE_CHAIN_LIMIT,
        }
      : null,
    // The same derivation the project's list draws its presses from. `askable` is asked of a
    // project this read does not load: the one press that turns on it is offered only to an item
    // that has ALREADY been handed to its owner, and this card is recorded for a delivery to the
    // coordinator — a row that moved after the delivery reads with one press too few rather than
    // one nobody can make.
    actions: openItemActions({
      kind: item.kind,
      assignee: item.assignee,
      taskId: item.taskId,
      promotionId: item.promotionId,
      fuseEpisodeId: item.fuseEpisodeId,
      askable: false,
      payload: item.payload,
    }),
    requiredAction: openItemRequiredAction({
      kind: item.kind,
      assignee: item.assignee,
      taskId: item.taskId,
      promotionId: item.promotionId,
      fuseEpisodeId: item.fuseEpisodeId,
      askable: false,
      payload: item.payload,
      state: item.state,
      handoverNote: item.handoverNote,
      mainBranch: mainBranchOf(codebase),
    }),
    primaryAction: primaryAction({
      kind: item.kind,
      assignee: item.assignee,
      taskId: item.taskId,
      promotionId: item.promotionId,
      fuseEpisodeId: item.fuseEpisodeId,
      askable: false,
      payload: item.payload,
      state: item.state,
      handoverNote: item.handoverNote,
    }),
    landing: {
      receipts: receipts.length,
      state: taskLanding(receipts, branches),
      upstream: branches.upstream[0]!,
      integration: branches.integration[0]!,
    },
    // The landing the failure came from, when its payload recorded one: the transcript card's
    // "Open the landing ↗" and the row's `OPEN_LANDING` both reach it.
    landingSessionId: landingSessionIdOf(item.payload),
  };
}

function howInWords(how: string | undefined): string {
  switch (how) {
    case 'ACCEPTANCE_EXIT_MISMATCH':
      return 'the acceptance command’s exit code disagreed with its declaration';
    case 'RUN_FAILED':
      return 'a turn of its run session ended in failure';
    case 'RUNNER_FINALIZED_FAILED':
      return 'the runner finished this run as failed';
    case 'REAPED_API_ERROR':
      return 'this run stopped on an API or sign-in error and was reclaimed by the platform';
    case 'ATTEMPT_LOST_RUNNER_OFFLINE':
      return 'the runner executing it lost contact, so this run was taken back and the task returned to waiting to start';
    case 'ATTEMPT_LOST_RUNTIME_NOT_INITIALIZED':
      return 'the run session’s runtime never came up, so this run was taken back and the task returned to waiting to start';
    case 'ATTEMPT_LOST_CHECKOUT_NOT_PREPARED':
      return 'the runner did not finish preparing the checkout in time, so the engine never started; this run was taken back and the task returned to waiting to start';
    case 'REPORTED_FAILED':
      return 'somebody set it to FAILED';
    default:
      return 'the run failed';
  }
}

/** PostgreSQL's `jsonb` holds no NUL, and a turn has a size; both are the caller's text, not ours. */
function clip(text: string): string {
  const clean = text.replace(/ /g, '');
  return clean.length > MAX_ERROR_CHARS ? `${clean.slice(0, MAX_ERROR_CHARS)}…` : clean;
}


/** What the owner is being asked to merge (§3.3 M-T2, §4.2). */
export interface PromotionApproval {
  projectId: string;
  ownerId: string;
  promotionId: string;
  jobId: string;
  taskId: string | null;
  sessionId: string | null;
  title: string;
  dedupeKey: string;
  payload: Record<string, unknown>;
}

/**
 * Open the owner's "merge this into main?" card, in the transaction that recorded the passing check
 * (§3.3 M-T2).
 *
 * OWNER, always, and with no escalation clock. The other kinds in this table go to the project's
 * coordinator first and reach a person when that does not work; this one starts and ends with the
 * account owner, because what it is asking for is authority and no amount of waiting moves that to
 * somebody else. `escalateAt` is therefore null rather than two hours out: there is nobody above the
 * owner to escalate to, and a timer that can only fire into a void is a timer that will one day be
 * read as "this was ignored".
 *
 * Producing this row IS the event the push §3.3 names. Nothing here sends one: the four owner
 * pushes are the client task's (criterion 13), and they read this table.
 *
 * Returns null when the partial unique index already holds this key, which is how a check result the
 * runner reported twice opens one card.
 */
export async function recordPromotionApproval(
  tx: Prisma.TransactionClient,
  approval: PromotionApproval,
): Promise<string | null> {
  const now = new Date();
  const [created] = await tx.projectOpenItem.createManyAndReturn({
    data: [{
      projectId: approval.projectId,
      ownerId: approval.ownerId,
      kind: 'PROMOTION_APPROVAL' satisfies OpenItemKind,
      state: 'OPEN' satisfies OpenItemState,
      assignee: 'OWNER' satisfies OpenItemAssignee,
      assigneeReason: 'DEFAULT' satisfies OpenItemAssigneeReason,
      taskId: approval.taskId,
      sessionId: approval.sessionId,
      integrationJobId: approval.jobId,
      promotionId: approval.promotionId,
      dedupeKey: approval.dedupeKey,
      title: approval.title,
      payload: approval.payload as unknown as Prisma.InputJsonValue,
      waitingSince: now,
      assignedAt: now,
      escalateAt: null,
    }],
    skipDuplicates: true,
    select: { id: true },
  });
  return created?.id ?? null;
}
