import { LANDING_CHECK_COPY, baselineTitle } from '../lib/landingCheck';
import { useCallback, useId, useState, useSyncExternalStore, type JSX, type ReactNode } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { ArrowRightOutlined, CheckOutlined, MergeOutlined, MessageOutlined, UserOutlined } from '@ant-design/icons';
import { useMutation, useQuery, useQueryClient, type QueryClient } from '@tanstack/react-query';
import type {
  CoordinatorFuseUsage,
  CoordinatorWakeups,
  IntegrationCheckResult,
  OpenItemAction,
  OpenItemFacts,
  OpenItemHandling,
  OpenItemKind,
  OwnerCardTranslation,
  ProjectIntegrationView,
  ProjectOpenItemRow,
  ProjectOpenItemsView,
  ProjectAccountWait,
  ProjectSignInWait,
} from '@orbit/shared';
import { SessionLifecycleState } from '@orbit/shared';
import { api } from '../api';
import { stripAnsi } from '../lib/ansi';
import { checkDuration } from '../lib/checkDuration';
import {
  CHAT_ABOUT_THIS,
  CHAT_REFUSAL_LABEL,
  EXCEPTION_CHAT_PREFIX,
  PAUSE_CHAT_PREFIX,
  coordinatorChatPath,
  itemChat,
  type CoordinatorChatSubject,
} from '../lib/coordinatorChat';
import { JOB_PHASES, jobPhases, landingClockTime, landingRoundClause } from './ProjectPanoramaHeader';
import { decisionReceiptAnchor, type ReceiptPlacement } from '../lib/decisionReceipt';
import { encodeId } from '../lib/idCodec';
import { LANDING_FIX_COPY, heldByItsSession, openItemFixLine, openItemFixTitle } from '../lib/landingFix';
import { abandonJob } from '../lib/projectMerge';
import {
  projectCoordinatorStatusQuery,
  projectDetailsQuery,
  projectOpenItemsQuery,
  projectPromotionQuery,
  workspacesQuery,
} from '../lib/queries';
import { CHANGE_COPY, COORDINATOR_FIX_LABEL } from '../lib/coordinatorWorkspace';
import { CoordinatorChangeDialog, newCoordinatorPath } from './CoordinatorChange';
import { ReplaceCoordinatorDialog } from './ReplaceCoordinatorDialog';
import type { CoordinatorStatus } from './ProjectCoordinatorCard';
import { pollWhileInFlight, promotionInFlight, streamPoll } from '../lib/listBudget';
import { newRunRequestToken, runRequestResend } from '../lib/runRequestToken';
import {
  DEFAULT_MAIN_BRANCH,
  START_PROJECT_TITLE,
  START_ROW_NOT_ASKED,
  START_ROW_OWN,
  mainBranchName,
  startMainBranch,
  startPageRow,
  startRequestSummary,
} from '../lib/projectStart';
import { PROJECT_DONE_COPY } from '../lib/projectDone';
import { refreshTaskScheduleViews } from '../lib/taskSchedule';
import { readTaskRunConflict } from '../lib/taskRunHandoff';
import { ago, formatSpan } from '../lib/watches';
import { TaskRunHandoffNotice } from './TaskRunHandoffNotice';
import { useOwnerCardTranslation, useOwnerLanguageTranslation } from './TranslationParts';
import { Alert } from './ui/Alert';
import { Button } from './ui/Button';
import { signInHref } from './TaskSignInHold';
import { Dialog } from './ui/Dialog';
import { Textarea } from './ui/Textarea';
import { useProjectIntegration } from '../lib/pollOwner';
import { Tooltip, TEXT_TOOLTIP_DELAY_MS } from './ui/Tooltip';

/**
 * What a project still owes somebody, and what its coordinator has left to spend
 * (`docs/project-integration-line-contract.md` §7.2 V5 / V7, §7.5; mocks 2 ②③, 5 and 6 ①).
 *
 * WHY THE PAGE NEEDED THIS AT ALL. A project that had stopped moving said so nowhere. The work
 * overview counted tasks, the coordinator card said "Idle", and the reason — a merge conflict
 * nobody had picked up, a question waiting on the owner, a fuse that had paused the conversation
 * two hours ago — lived in rows no page read. So "why is this not moving" could only be answered by
 * asking the coordinator, which is how 54 coordinator conversations came to be driven by hand.
 * Every row here is one of those rows, with the two facts that make it actionable: WHO has it, and
 * HOW LONG they have had it.
 *
 * TWO SHAPES, ONE READ. The project page wants a list — the owner is catching up on a project and
 * needs the whole of it, oldest first. The coordinator's own conversation wants cards — it is a
 * transcript, and a card is how everything else the platform files there is drawn. Both are this
 * module against `GET /projects/:id/open-items`, so what the two say cannot drift: one component
 * renders an item, and the hosts decide whether it is a row or a card.
 *
 * WHAT IS DRAWN IS WHAT THE SERVER SERVES. `detailLine` is the server's own sentence about the
 * fact that opened the item, `actions` is the set of presses that have a door on the other side
 * today (§4.8), and `facts` is the item's own payload read into fields — the files a merge
 * conflicted on, the check that disagreed, the branch it left alone. None of the three is
 * re-derived here: a card that composed its own sentence from a payload would be a second rendering
 * of one fact, free to disagree with the row beside it, and a button this file invented would be
 * one the reader presses to no effect. The fact block (§7.5) is not a second rendering either:
 * every VALUE in it is a field of that reading, and every WORD around those values — the labels,
 * and the sentences a value is read in — is this file's copy, taken from mock 5.
 *
 * ONE PRESS IS NOT ON THAT LIST, and it is named rather than left to be noticed: "Mark as handled",
 * the owner's ending for an exception they dealt with themselves (§4.7). Its door is real —
 * `POST /projects/:id/open-items/:itemId/resolve` — and it landed without adding itself to the
 * server's `actions`, so a project whose work was landed by hand carried items no press could
 * answer. It is drawn from the item's KIND, which is the same fact the service's own door decides
 * on, and it is drawn only where the owner is the one who has it — see `HAND_CLOSABLE_KINDS`.
 */

/** §7.5's mark: Orbit filed this, an agent turn did not write it. The wording the criteria and
 *  question cards already carry, so the three read as one family. */
export const FROM_ORBIT = 'FROM ORBIT';
export const FROM_ORBIT_TITLE =
  'Orbit filed this from the fact that opened it. It is not something an agent turn wrote into this page.';

export const OPEN_ITEMS_HEADING = 'Open items';
export const NEEDS_YOU_GROUP = 'Needs you';

/**
 * The word an exception card wears for where the coordinator's handling of it stands (§4.7 H1–H5).
 *
 * `Handling` while the rerun the coordinator asked for is still queued or running — the item is
 * open, and nothing about it is settled yet: it wears the blue the project list's "Coordinator ·
 * handling" chip wears, and never the word "handled". `Handled` once the rerun landed or passed, or
 * the coordinator closed the item with a reason; `Superseded` once the rerun failed again and a new
 * card took this one's place. What is the owner's says so in its heading (`escalationHeading`), as it
 * always has.
 */
export const HANDLING_TAG = 'Handling';
export const HANDLED_TAG = 'Handled';
export const SUPERSEDED_TAG = 'Superseded';
/** The tag an item wears while a repair task filed for it is still live (board card-ui-polish D1). */
export const FIXING_TAG = 'Fixing';
export const BEING_FIXED_IN = 'Being fixed in';
export const FIXING_NOTHING_FOR_YOU = 'In progress · nothing for you to do unless it fails.';

/** The repair tasks still working on an item: any not DONE or CANCELLED, the server's own test
 *  (`openItemRequiredAction`'s `hasLiveFix`), so the card and the sentence it replaces agree. */
export function liveRepairs(row: Pick<ProjectOpenItemRow, 'handledBy'>): NonNullable<ProjectOpenItemRow['handledBy']> {
  return (row.handledBy ?? []).filter((task) => task.state !== 'DONE' && task.state !== 'CANCELLED');
}

/**
 * What each exception card is called, by kind (§7.5, from mock 5).
 *
 * The kind's own line and nothing else: WHAT the item is about — the task, the branch, the check —
 * is a row of the fact block below it, so the two never arrive as one run-on sentence about both.
 * This is the card's copy rather than the item's `title`, which is the server's one-line name for
 * the item and what the Open items ROW shows (§7.2 V5).
 */
const ITEM_HEADING: Partial<Record<OpenItemKind, string>> = {
  INTEGRATION_CONFLICT: 'Merge conflict — needs a fix on the task branch',
  INTEGRATION_CHECK_FAILED: 'Checks failed on the combined tree',
  INTEGRATION_ERROR: 'Integration error',
  TASK_FAILED: 'Task failed',
  CHECK_UNAVAILABLE: 'The check could not run',
};

const REVIEW_HEADING: Readonly<Record<string, string>> = {
  CRITERION_EXEMPTION_ARGUED: 'Kept the judgment method Orbit questioned',
  OUTSIDE_DECLARED_SCOPE: 'Changed files it didn’t declare',
  MERGE_REFUSED_BY_GIT: 'Git refused to merge it',
};

/** The kinds whose card is headed by the item's own title, as §10.7 writes it — `Not on <branch> yet:
 *  <task>` and `Reached <branch> without your confirmation: <task>` — because the title is the whole
 *  of what they are about: no fact rows follow it. */
const TITLED_KINDS: ReadonlySet<OpenItemKind> = new Set<OpenItemKind>([
  'LANDING_UNOBSERVED',
  'LANDED_WITHOUT_CONFIRMATION',
]);

function itemHeading(row: ProjectOpenItemRow): string {
  if (row.baseline) return baselineTitle(row.facts?.targetRef?.replace(/^refs\/heads\//u, '') ?? 'the project branch');
  if (row.kind === 'DELIVERY_REVIEW') {
    const reason = row.facts?.review?.reason;
    return (reason ? REVIEW_HEADING[reason] : undefined) ?? row.title;
  }
  return ITEM_HEADING[row.kind] ?? row.title;
}

/** An escalated item's heading while its coordinator cannot be reached (`owner-item-alert.ts` sends
 *  the same words). */
export const ESCALATED_UNREACHABLE_HEADING = 'Now yours — the coordinator can’t take messages';
/** The same item while its coordinator can be asked again: the clock moved it, and the heading says
 *  so without a number — the card's one clock is the total wait at its top right (board
 *  owner-exception-who-fixes, D3 = A), and how long the coordinator had it is in Details. */
export const ESCALATED_REACHABLE_HEADING = 'Now yours — the coordinator didn’t get to it';
export const COORDINATOR_ENDED_HEADING = 'Now yours — the coordinator conversation ended';
export const HANDED_OVER_HEADING = 'Now yours — the coordinator handed it over';
export const NO_COORDINATOR_HEADING = 'Now yours — this project has no coordinator';

/** The two words each group's rows use for who has the item. */
const WHO = { OWNER: 'You', COORDINATOR: 'Coordinator' } as const;

/**
 * §7.5's heading for an item that BECAME the owner's, one per way it happened.
 *
 * Each says the thing the owner has to know before deciding anything: nobody acted, the
 * conversation that had it is over, the chain ran out of attempts, or somebody put it here on
 * purpose. `DEFAULT` is absent because an item assigned to the owner from the start — a question,
 * a merge approval, a pause — is not an escalation and says so in its own title.
 */
function escalationHeading(row: ProjectOpenItemRow, now: number): string | null {
  // §4.6 X-E5 (revision 23): the item is escalated at birth, so `waitedBeforeEscalation` would only
  // ever say "1s". Its heading is the fact it is about — how long the claim has been silent,
  // counted from the last report the runner made and the moment the clock opened the item.
  if (row.kind === 'LANDING_LEASE_EXPIRED') {
    const silent = leaseSilentMinutes(row);
    return silent === null
      ? 'Now yours — no report from the runner'
      : `Now yours — no report from the runner for ${silent}m`;
  }
  switch (row.assigneeReason) {
    case 'ESCALATED':
      // The clock moved it, but with no coordinator to ask or message (the doors below already say
      // so) "no one acted" would point the owner at somebody who cannot act. The server's reading.
      return row.coordinatorUnreachable ? ESCALATED_UNREACHABLE_HEADING : ESCALATED_REACHABLE_HEADING;
    case 'COORDINATOR_ENDED':
      return COORDINATOR_ENDED_HEADING;
    case 'CHAIN_LIMIT':
      return 'Now yours — the 3rd failure in this chain';
    case 'HANDED_OVER':
      return HANDED_OVER_HEADING;
    case 'NO_COORDINATOR':
      return NO_COORDINATOR_HEADING;
    default:
      return null;
  }
}

function waitedMs(row: Pick<ProjectOpenItemRow, 'waitingSince'>, now: number): number {
  return now - Date.parse(row.waitingSince);
}

/** The minutes the claim had been silent when the item was opened — the server's own count, off
 *  the two instants the row carries (`owner-item-alert.ts#silentMinutes` is its other half). Null
 *  when the row predates the facts. */
function leaseSilentMinutes(row: Pick<ProjectOpenItemRow, 'lease' | 'escalatedAt' | 'waitingSince'>): number | null {
  const reported = Date.parse(row.lease?.lastReportAt ?? '');
  const opened = Date.parse(row.escalatedAt ?? row.waitingSince);
  if (!Number.isFinite(reported) || !Number.isFinite(opened)) return null;
  return Math.max(1, Math.floor((opened - reported) / 60_000));
}

/** How long the coordinator had it before the clock took it away — the window the project set, read
 *  off the two instants rather than off the setting, so a window that was changed afterwards cannot
 *  make this sentence lie about what happened. */
function waitedBeforeEscalation(row: ProjectOpenItemRow): string {
  if (row.escalatedAt == null) return 'a while';
  return formatSpan(Date.parse(row.escalatedAt) - Date.parse(row.waitingSince));
}

/**
 * The time under an item, in the words its group uses (§7.2 V5).
 *
 * The coordinator's items are the ones with two numbers on them, and both matter: how long it has
 * had it, and how long before it stops being its problem. The owner's items have one — except an
 * escalated one, where WHEN it arrived is what the reader is orienting by.
 */
export function waitingLabel(row: ProjectOpenItemRow, now: number): string {
  const waited = formatSpan(waitedMs(row, now));
  if (row.assignee === 'COORDINATOR') {
    if (row.escalateAt == null) return `waiting ${waited}`;
    const left = Date.parse(row.escalateAt) - now;
    return left > 0 ? `${waited} · goes to you in ${formatSpan(left)}` : `${waited} · due to come to you`;
  }
  if (row.escalatedAt != null) return `escalated ${ago(row.escalatedAt, now)}`;
  return `waiting ${waited}`;
}

/** §7.5's footer: who has it, how long, and when it stops being theirs. */
export function ownerLine(row: ProjectOpenItemRow, now: number): string {
  const waited = `waiting ${formatSpan(waitedMs(row, now))}`;
  if (row.assignee === 'OWNER') {
    // §4.6 X-E5 is escalated at birth: there is no window it waited the coordinator through, so
    // the footer says the wait alone — the heading above it says the fact the item is about.
    if (row.kind === 'LANDING_LEASE_EXPIRED') return `Owner: you · ${waited}`;
    // An item a clock already moved says WHEN it moved, in the words the coordinator's own footer
    // uses for the same instant — it is the fact the escalation heading above it is about, and
    // without it the line said only that the item had been waiting, which the heading already said.
    return row.escalatedAt == null
      ? `Owner: you · ${waited}`
      : `Owner: you · ${waited} · came to the owner at ${waitedBeforeEscalation(row)}`;
  }
  const left = row.escalateAt == null ? null : Date.parse(row.escalateAt) - now;
  return left != null && left > 0
    ? `Owner: coordinator · ${waited} · goes to the owner in ${formatSpan(left)}`
    : `Owner: coordinator · ${waited}`;
}

/** The label each door wears. A row draws the ways in; a card draws those AND the three that write.
 *  An action this map has no label for is not drawn at all, which is what stops a name the server
 *  has not listed from becoming a press nobody can answer. */
export const ACTION_LABEL: Partial<Record<OpenItemAction, string>> = {
  RERUN_CHECK: 'Run check again',
  EDIT_CHECK: 'Edit check',
  REVIEW: 'Review',
  ANSWER: 'Answer',
  RESUME: 'Resume',
  OPEN_COORDINATOR: 'Open coordinator',
  OPEN_TASK_SESSION: 'Open task session',
  RETRY: 'Retry',
  CANCEL_TASK: 'Cancel task',
  ASK_COORDINATOR_AGAIN: 'Ask the coordinator again',
  ABANDON: 'Abandon',
  ACCEPT: 'Accept',
  OBSERVE: 'Observe again',
};

/** Exported names keep the web/native copy contract readable while ACTION_LABEL stays literal for
 * parity readers that extract the action table from this source. */
export const REVIEW_ACTION_LABEL = ACTION_LABEL.REVIEW!;
export const RETRY_ACTION_LABEL = ACTION_LABEL.RETRY!;
export const RERUN_CHECK_ACTION_LABEL = 'Re-run the check';
/** What Review does on an `EVIDENCE_UNDECIDED` item (1110): it opens the task's evidence, not a merge card. */
export const EVIDENCE_REVIEW_CONSEQUENCE = 'Open the task’s evidence to confirm it or send it back.';
export const REQUIRED_ACTION_FALLBACK = 'Review what needs to happen next.';
export const RETRY_REASON_FALLBACK = 'Retry the integration after the failed check.';
export const PROMOTION_RETRY_CONSEQUENCE = 'The current candidate is checked again with your reason.';
/** What a RETRY on a `TASK_FAILED` row does — the run-again door, not an integration rerun: the
 *  task starts a new run and the item closes with that fact (`taskFailureDoors`, §4.7). */
export const TASK_RUN_AGAIN_CONSEQUENCE = 'The task runs again and this item closes with it.';
/** What the card says when that press was refused — the browser's spelling of the console's own
 *  headline for the same door (`OwnerItemCards.notRunAgain`). */
export const TASK_RUN_AGAIN_ERROR = 'The task was not run again';

/** Shared action copy. Swift parity tests read this source, so keep every user-facing action
 * consequence in one exported map rather than scattering variants through card branches. */
export const ACTION_CONSEQUENCES: Readonly<Record<string, string>> = {
  RERUN_CHECK: 'Only the check runs again in the same session.',
  EDIT_CHECK: 'Change the command or its time limit.',
  REVIEW: 'Open the current merge card.',
  ANSWER: 'Record your answer on the coordinator question.',
  RESUME: 'The coordinator resumes and held work can continue.',
  OPEN_COORDINATOR: 'Open the coordinator conversation.',
  OPEN_TASK_SESSION: 'Open the task session to repair the branch.',
  RETRY: 'A new integration attempt is queued with your reason.',
  CANCEL_TASK: 'The task is cancelled and its open item closes.',
  ASK_COORDINATOR_AGAIN: 'It goes back to the coordinator with a fresh escalation clock.',
  ABANDON: 'Ends this attempt. Nothing was pushed, and nothing is queued again.',
  ACCEPT: 'You accept the work as it landed, and this item closes.',
  OBSERVE: 'An observation of the line is queued with your reason.',
  MARK_HANDLED: 'Only if you dealt with it yourself. Your reason goes on the record.',
};

/** J12's other half, for a claim Orbit cannot prove never pushed (a legacy claim, a v2 one that
 *  recorded a push, or a row that predates the facts). Never the softer sentence: the owner is
 *  deciding whether work may already be on the branch. */
export const ABANDON_MAY_HAVE_PUSHED =
  'Ends this attempt. It may have been pushed, and nothing is queued again.';
// Descriptive aliases keep the mapping discoverable to native-parity tooling and callers.
export const OPEN_ITEM_ACTION_CONSEQUENCES = ACTION_CONSEQUENCES;
export const ACTION_CONSEQUENCE = ACTION_CONSEQUENCES;

function actionLabel(row: Pick<ProjectOpenItemRow, 'promotionId'>, action: OpenItemAction): string {
  return action === 'RETRY' && row.promotionId != null
    ? RERUN_CHECK_ACTION_LABEL
    : ACTION_LABEL[action] ?? action;
}

function actionConsequence(
  row: Pick<ProjectOpenItemRow, 'promotionId' | 'kind' | 'lease'>,
  action: OpenItemAction,
): string {
  if (action === 'REVIEW' && row.kind === 'EVIDENCE_UNDECIDED') return EVIDENCE_REVIEW_CONSEQUENCE;
  if (action === 'RETRY') {
    // Three doors under one name, each wearing the words for what it actually re-runs: a
    // candidate's check, a task's landing, or — on a failed task — the task itself
    // (`taskFailureDoors`).
    if (row.promotionId != null) return PROMOTION_RETRY_CONSEQUENCE;
    if (row.kind === 'TASK_FAILED') return TASK_RUN_AGAIN_CONSEQUENCE;
  }
  // J12 decides the push half of the sentence, from the claim's own two facts — a check never
  // pushes, and a v2 claim that recorded no push proves nothing was pushed. Everything else may
  // have been, and the card says so rather than the softer sentence.
  if (action === 'ABANDON') {
    return pushIsImpossible(row.lease) ? ACTION_CONSEQUENCES.ABANDON : ABANDON_MAY_HAVE_PUSHED;
  }
  return ACTION_CONSEQUENCES[action] ?? '';
}

/** J12's rule, read off the claim's own record (§4.6 revision 23 E1): a `CHECK_PROMOTION` never
 *  pushes, and a v2 claim that never recorded a PUSH proves none happened. A legacy claim reports
 *  only between steps, so its silence proves nothing — and so does a row without the facts. */
function pushIsImpossible(lease: ProjectOpenItemRow['lease']): boolean {
  if (lease?.jobKind === 'CHECK_PROMOTION') return true;
  return lease?.progressProtocol === 'v2' && lease.pushReported === false;
}

/** The presses that WRITE, and the only ones. Two things turn on the same answer: that a card draws
 *  them only where this row carries what they would need, and that a ROW leaves them out — a row is
 *  a way in (§7.2 V5), and the one press it offers is a reading door.
 *
 *  It is NOT what decides a card's weights any more (mock 7): a card leads with the next step for its
 *  KIND, and for a conflict that step is `Open task session` — a door that writes nothing. */
const WRITE_ACTIONS: ReadonlySet<OpenItemAction> = new Set<OpenItemAction>([
  'RERUN_CHECK',
  'RETRY',
  'CANCEL_TASK',
  'ASK_COORDINATOR_AGAIN',
  'ABANDON',
  'ACCEPT',
  'OBSERVE',
]);

/** Whether this row carries what a writing press would need, in the same shape `actionHref` answers
 *  for the links: the third is about the item itself, which every row carries. RETRY is three doors
 *  under one name (§4.7, `open-item-doors.ts` integration-retry-task / -promotion / task-start) —
 *  the landing rerun a TASK answers, the re-check of the merge a CANDIDATE answers, and the run
 *  again a FAILED task answers — so it is drawn when the row carries either address, and `RetryPress`
 *  sends it through the door its kind and its `promotionId` decide. */
function writeTarget(row: ProjectOpenItemRow, action: OpenItemAction): string | null {
  // Accept answers the item itself (§10.8). Observe again is the project's door — it looks at the
  // line, which the card's project names — so it needs nothing from the row but the row.
  if (action === 'ASK_COORDINATOR_AGAIN' || action === 'ACCEPT' || action === 'OBSERVE') return row.itemId;
  if (action === 'RETRY') return row.taskId ?? row.promotionId ?? null;
  // The one job this item is about; a row that names none draws no Abandon.
  if (action === 'ABANDON') return row.integrationJobId ?? null;
  return row.taskId;
}

/** Where a press goes, or null when this row does not carry the address it would need. */
function actionHref(
  row: ProjectOpenItemRow,
  action: OpenItemAction,
  currentPromotionId?: string | null,
): string | null {
  switch (action) {
    case 'EDIT_CHECK':
      return row.taskId ? `/tasks/${encodeURIComponent(encodeId(row.taskId))}#edit-check` : null;
    case 'REVIEW':
      // 1110: undecided evidence is reviewed on its task, whose Evidence section shows the revision.
      if (row.kind === 'EVIDENCE_UNDECIDED') {
        return row.taskId ? `/tasks/${encodeURIComponent(encodeId(row.taskId))}` : null;
      }
      // Agent-First Landing AWAITING_OWNER candidate: jump straight to the single-slot #promotion card.
      if (row.landingCandidateId != null) {
        return '#promotion';
      }
      // The merge card, mounted beside this list by both hosts — the same anchor the question's
      // press uses, and for the same reason: one merge, confirmed in one place (§7.5).
      return row.promotionId != null
        && (currentPromotionId === undefined || row.promotionId === currentPromotionId)
        ? `#promotion-${row.promotionId}`
        : null;
    case 'ANSWER':
      // The question's own card, already on this page and in the coordinator's conversation. An
      // anchor rather than a second copy of the card: one question, answered in one place.
      return `#question-${row.itemId}`;
    case 'OPEN_COORDINATOR':
      return row.delivery.sessionId
        ? `/sessions/${encodeURIComponent(encodeId(row.delivery.sessionId))}`
        : null;
    case 'OPEN_TASK_SESSION':
      return row.sessionId
        ? `/sessions/${encodeURIComponent(encodeId(row.sessionId))}`
        : row.taskId
          ? `/tasks/${encodeURIComponent(encodeId(row.taskId))}`
          : null;
    default:
      return null;
  }
}

/** The presses a ROW offers: the server's own list, minus the ones that write, in its order. */
function drawableActions(row: ProjectOpenItemRow, currentPromotionId?: string | null): OpenItemAction[] {
  return row.actions.filter(
    (action) =>
      ACTION_LABEL[action] != null
      && !WRITE_ACTIONS.has(action)
      && (action === 'RESUME' || actionHref(row, action, currentPromotionId) != null),
  );
}

/** The presses a CARD offers: the same list, with the writing presses drawn as the buttons they
 *  are — each one only where this row carries what it would need. Never more than the server
 *  listed, so a card cannot come to offer something no door answers. */
function cardActions(row: ProjectOpenItemRow, currentPromotionId?: string | null): OpenItemAction[] {
  return row.actions.filter(
    (action) =>
      ACTION_LABEL[action] != null
      && (WRITE_ACTIONS.has(action)
        ? writeTarget(row, action) != null
        : action === 'RESUME' || actionHref(row, action, currentPromotionId) != null),
  );
}

/** The doors a card may LEAD with: go onto the work, run the task again, hand the item back. The
 *  rest of an item's list is a way to LOOK (`Open coordinator`) or to STOP (`Cancel task`), which
 *  the mock demotes to text links — both are still there, they just no longer compete with the press
 *  the card is asking for (mock 7's rule 2). */
const LEADING_ACTIONS: ReadonlySet<OpenItemAction> = new Set<OpenItemAction>([
  'RERUN_CHECK',
  'OPEN_TASK_SESSION',
  'RETRY',
  'ASK_COORDINATOR_AGAIN',
]);

/** What the next step is for a kind of exception, where the design names one (mock 7 ①②③).
 *
 *  A conflict and a failed combined-tree check both want the branch fixed, so the way onto that
 *  branch leads. A whole new run is the way to take the same step differently where the server
 *  offers one — a failed check's cell does, a conflict's does not (the rerun is refused for a
 *  conflict), and the card draws what the server listed rather than inventing the pair. A task that
 *  failed wants another run, so `Retry` leads and the run is the alternative. A kind this map has no
 *  answer for — an integration error, which the mock does not draw — keeps the server's own order
 *  rather than being handed a step nobody asked for. */
const KIND_NEXT_STEP: Partial<Record<OpenItemKind, OpenItemAction>> = {
  INTEGRATION_CONFLICT: 'OPEN_TASK_SESSION',
  INTEGRATION_CHECK_FAILED: 'OPEN_TASK_SESSION',
  TASK_FAILED: 'RETRY',
  DELIVERY_REVIEW: 'OPEN_TASK_SESSION',
};

/** The presses a card leads with, in the order it draws them: the step this kind of exception is
 *  asking for, then the same step taken another way.
 *
 *  Both come from the server's own list, so a card never offers a door that is not there: a kind
 *  whose next step the server does not list leads with whatever the server put first, and a card
 *  whose pair is missing a door draws the one it has. */
function leadingDoors(
  row: ProjectOpenItemRow,
  actions: OpenItemAction[],
): OpenItemAction[] {
  const leading = actions.filter((action) => LEADING_ACTIONS.has(action));
  // §4.6 X-E5 is escalated at birth with ABANDON as its lead: a server that sends no primaryAction
  // (an older build) still leads with the one press that ends the attempt, and with nothing else.
  if (row.kind === 'LANDING_LEASE_EXPIRED') {
    const ending = actions.filter((action) => action === 'ABANDON');
    if (ending.length) return [...ending, ...actions.filter((action) => action !== 'ABANDON')];
  }
  // T9's primaryAction is the server's decision about the first door. Keep the old kind fallback
  // only for rows from an older server that did not send it.
  if (row.primaryAction && actions.includes(row.primaryAction)) {
    return [row.primaryAction, ...actions.filter((action) => action !== row.primaryAction)];
  }
  // An item that has become the owner's leads with the way back to the coordinator that should have
  // had it (§4.7): the work is not the owner's to run again, and the server lists no RETRY for one.
  const next = row.assignee === 'OWNER' ? 'ASK_COORDINATOR_AGAIN' : KIND_NEXT_STEP[row.kind];
  if (next == null || !leading.includes(next)) return leading;
  return [next, ...leading.filter((action) => action !== next)];
}

function ItemLink({
  row,
  action,
  primary,
  quiet,
  currentPromotionId,
}: {
  row: ProjectOpenItemRow;
  action: OpenItemAction;
  /** The press the reader is expected to make. Only the owner's own rows have one: what the
   *  coordinator is handling is offered to be looked at, not to be acted on. */
  primary?: boolean;
  /** The CARD's quiet weight for the doors it is not asking for (mock 7, 方案 B): a text link rather
   *  than the boxed way-in a row draws, so the press beside it is what the eye lands on. */
  quiet?: boolean;
  currentPromotionId?: string | null;
}): JSX.Element {
  const href = actionHref(row, action, currentPromotionId) ?? '#';
  const label = actionLabel(row, action);
  const className = quiet
    ? 'project-open-item-quiet'
    : `project-open-item-action${primary ? ' is-primary' : ''}`;
  // An in-page anchor is an anchor; a route is a Link, so it does not reload the app.
  return href.startsWith('#') ? (
    <a className={className} href={href}>
      {label}
    </a>
  ) : (
    <Link className={className} to={href}>
      {label}
    </Link>
  );
}

/** `POST /projects/:id/fuse/:episodeId/resume` — the owner's alone (§6.3 F-T4). An empty body
 *  resumes without raising anything, which is what the plain press means. */
export function resumeFuse(projectId: string, episodeId: string): Promise<unknown> {
  return api(
    `/projects/${encodeURIComponent(projectId)}/fuse/${encodeURIComponent(episodeId)}/resume`,
    { method: 'POST', body: {} },
  );
}

/**
 * The pause card (mock 6 ①): why the coordinator stopped, what it cost, what is still running
 * without it, and the one press that starts it again.
 *
 * Its own component because it is the one card here with a WRITE behind it. Everything the reader
 * needs to weigh the resume is in the server's sentence — the pause writes its own `detailLine`
 * rather than borrowing the failure wording, for exactly that reason (§6.2).
 */
export function FusePauseCard({
  projectId,
  row,
  now,
  onChat,
}: {
  projectId: string;
  row: ProjectOpenItemRow;
  now: number;
  onChat?: (subject: CoordinatorChatSubject) => void;
}): JSX.Element {
  const qc = useQueryClient();
  const resume = useMutation({
    mutationFn: () => resumeFuse(projectId, row.fuseEpisodeId!),
    // Resumed or refused, the items are re-read: the card goes when the episode closes, and a
    // second pause — a new episode, never this row again (§6.2) — arrives as its own card.
    onSettled: () => {
      void qc.invalidateQueries({ queryKey: projectOpenItemsQuery(projectId).queryKey });
      void qc.invalidateQueries({ queryKey: ['project', projectId] });
    },
  });
  return (
    <ItemCard
      row={row}
      heading={row.title}
      tone="owner"
      now={now}
      id={`fuse-${row.itemId}`}
      onChat={onChat}
    >
      <div className="project-open-item-door">
        <Button
          variant="primary"
          size="small"
          loading={resume.isPending}
          disabled={row.fuseEpisodeId == null}
          onClick={() => resume.mutate()}
        >
          Resume
        </Button>
        <span className="project-open-item-consequence">{ACTION_CONSEQUENCES.RESUME}</span>
      </div>
      {resume.isError ? (
        <Alert
          type="error"
          className="project-open-item-error"
          title="The coordinator was not resumed"
          description={(resume.error as Error).message}
        />
      ) : null}
    </ItemCard>
  );
}

/**
 * What a write made from a card makes stale.
 *
 * The item list it was drawn from, always — that is the card's own read. And for the two presses
 * that act on a task, every view of that task through the boundary every other Run press uses
 * (`refreshTaskScheduleViews`), which an accepted run makes stale whether or not this card is the
 * thing that started it: a run consumes the task's one-shot `runAt` and moves its status.
 */
function refreshItemWriteViews(qc: QueryClient, projectId: string, taskId?: string): Promise<void> {
  return Promise.all([
    qc.invalidateQueries({ queryKey: projectOpenItemsQuery(projectId).queryKey }),
    qc.invalidateQueries({ queryKey: ['project', projectId] }),
    ...(taskId ? [refreshTaskScheduleViews(qc, taskId, projectId)] : []),
  ]).then(() => undefined);
}

/** Retry a task through T5's owner-owned integration door. */
export function retryTaskMutationOptions(qc: QueryClient, projectId: string, taskId: string) {
  return {
    mutationFn: ({ reason }: { reason: string }) =>
      api(
        `/projects/${encodeURIComponent(projectId)}/tasks/${encodeURIComponent(taskId)}/integration/retry`,
        { method: 'POST', body: { reason } },
      ),
    onSuccess: () => refreshItemWriteViews(qc, projectId, taskId),
  };
}

/** Re-run the current promotion candidate through T5's promotion integration door. */
export function retryPromotionMutationOptions(
  qc: QueryClient,
  projectId: string,
  promotionId: string,
) {
  return {
    mutationFn: ({ reason }: { reason: string }) =>
      api(
        `/projects/${encodeURIComponent(projectId)}/promotions/${encodeURIComponent(promotionId)}/integration/retry`,
        { method: 'POST', body: { reason } },
      ),
    onSuccess: () => Promise.all([
      refreshItemWriteViews(qc, projectId),
      qc.invalidateQueries({ queryKey: projectPromotionQuery(projectId).queryKey }),
    ]).then(() => undefined),
  };
}

/**
 * Run a failed task again through the owner's own door — the press its `TASK_FAILED` card's Retry
 * makes (`taskFailureDoors` names this route, §4.7): `POST /tasks/:id/execute`, the very route Run
 * now presses, which clears the failure and starts a new run.
 *
 * An integration retry cannot stand in for it: a landing delivers a finished task's work, and this
 * task is the one that failed, so that door answers 409 by design (J-T1b). The token names the
 * press exactly as every other Run press names its own (`newRunRequestToken`), so a lost answer is
 * resent as the same request rather than as a second run.
 */
export function runTaskAgainMutationOptions(qc: QueryClient, projectId: string, taskId: string) {
  return {
    ...runRequestResend,
    mutationFn: ({ triggerId }: { triggerId: string }) =>
      api(`/tasks/${encodeURIComponent(taskId)}/execute`, {
        method: 'POST',
        body: { triggerId },
      }),
    onSuccess: () => refreshItemWriteViews(qc, projectId, taskId),
  };
}

/**
 * Cancel task: the attempt stops here and the exceptions it opened close with it (§4.2:
 * `TASK_CLOSED`). No run is stopped by it — a task with a live run is a task that is not FAILED —
 * so the press is about the record, and its confirm says exactly that.
 */
export function cancelTaskMutationOptions(qc: QueryClient, projectId: string, taskId: string) {
  return {
    mutationFn: () =>
      api(`/tasks/${encodeURIComponent(taskId)}`, {
        method: 'PATCH',
        body: { status: 'CANCELLED' },
      }),
    onSuccess: () => refreshItemWriteViews(qc, projectId, taskId),
  };
}

/**
 * Ask the coordinator again: an escalated item goes back to the conversation that coordinates the
 * project, with the clock the project set for it restarted (§4.7).
 *
 * Nothing is retried and nothing ends here — what the coordinator does about it is the
 * coordinator's, which is the whole reason the press exists rather than a second Retry. The server
 * refuses it when there is no live coordinator conversation to hand it to.
 */
export function askCoordinatorAgainMutationOptions(
  qc: QueryClient,
  projectId: string,
  itemId: string,
) {
  return {
    mutationFn: () =>
      api(
        `/projects/${encodeURIComponent(projectId)}/open-items/${encodeURIComponent(itemId)}`
        + '/return-to-coordinator',
        { method: 'POST', body: {} },
      ),
    onSuccess: () => refreshItemWriteViews(qc, projectId),
  };
}

/**
 * Mark as handled: the owner ends an exception they dealt with themselves (§4.7's "标记已处理").
 *
 * The ending every other press on this card leaves to a fact — a task that moved on, a landing that
 * happened — is the one a person sometimes has and the platform never will: work landed by hand
 * leaves no row to read, and the item goes on saying "this did not land" until somebody says
 * otherwise. The reason travels in the body because it is required (`ResolveOpenItemDto`: a note of
 * at least one character, trimmed and checked again in the service), and it is the whole of what the
 * record gains. Nothing is retried and nothing is reopened.
 *
 * The items are re-read rather than patched: which rows this project still owes somebody is the
 * server's answer, and the same re-read moves the project's own counts.
 */
export function markItemHandledMutationOptions(qc: QueryClient, projectId: string, itemId: string) {
  return {
    mutationFn: (note: string) =>
      api(
        `/projects/${encodeURIComponent(projectId)}/open-items/${encodeURIComponent(itemId)}/resolve`,
        { method: 'POST', body: { note } },
      ),
    onSuccess: () => refreshItemWriteViews(qc, projectId),
  };
}

/**
 * Accept (§10.8): the owner's answer to work that reached main without their confirmation — it
 * stays where it landed, and the item ends ACCEPTED. The door takes no body; undoing the work is
 * not a door but a task the coordinator files when "Chat about this" asks it to.
 */
export function acceptItemMutationOptions(qc: QueryClient, projectId: string, itemId: string) {
  return {
    mutationFn: () =>
      api(
        `/projects/${encodeURIComponent(projectId)}/open-items/${encodeURIComponent(itemId)}/accept`,
        { method: 'POST' },
      ),
    onSuccess: () => refreshItemWriteViews(qc, projectId),
  };
}

/**
 * Observe again (§10.8, O-T5): the owner's door to look at the project's line once more. It queues
 * an observation — or joins the one already queued — and the item stays open until that observation
 * sees the work: no item is closed by the press itself. The reason is required (blank or over 2000
 * characters is 400 `INTEGRATION_OBSERVE_REASON_REQUIRED`), so the press asks for one first.
 */
export function observeIntegrationMutationOptions(qc: QueryClient, projectId: string) {
  return {
    mutationFn: (reason: string) =>
      api(`/projects/${encodeURIComponent(projectId)}/integration/observe`, {
        method: 'POST',
        body: { reason },
      }),
    onSuccess: () => refreshItemWriteViews(qc, projectId),
  };
}

export const CANCEL_TASK_MODAL_TITLE = 'Cancel this task?';
export const CANCEL_TASK_MODAL_OK = 'Cancel task';
/** What the confirm says, in the two facts a reader weighing it needs: what it stops, and what it
 *  does not touch. A cancelled task is a record, not a deletion — its branch, its history and its
 *  page stay, and reopening it later is the same press that reopens any other stopped attempt. */
export const CANCEL_TASK_MODAL_BODY =
  'It is recorded as cancelled: no further run starts on it, and the failed-attempt notices it '
  + 'opened close with it. Its branch and history stay where they are.';

/** The label the press wears and its dialog's confirm repeats, as the cancel press does. */
export const MARK_HANDLED = 'Mark as handled';
export const MARK_HANDLED_MODAL_TITLE = 'Mark this item as handled?';
/** What the confirm says, in the two facts a reader weighing it needs: what it ends, and what it
 *  does not touch. Nothing read this ending off a row — that is the whole reason the press exists —
 *  so the reason is what the record gains. */
export const MARK_HANDLED_MODAL_BODY =
  'It stops being something this project owes anyone. The reason is what the record gains, because '
  + 'nothing on the line could verify the ending for itself — the task, its branch and its history '
  + 'stay where they are.';

/** Observe again's dialog (§10.8): the door requires a reason, so the press asks for it, as Mark as
 *  handled does, and says what the observation does before anything is sent. */
export const OBSERVE_MODAL_TITLE = 'Look at the line again?';
export const OBSERVE_MODAL_BODY =
  'A runner fetches the line and looks for each finished task’s commit on it. Whatever it finds is '
  + 'recorded as landed, and the tasks waiting on that work start. Your reason goes on the record.';
export const OBSERVE_REASON_LABEL = 'Why look again?';
/** What a refused Observe again says above the server's own words. */
export const OBSERVE_FAILED = 'No observation was queued';
/** What a refused Accept says above the server's own words. */
export const ACCEPT_FAILED = 'The work was not accepted';

/**
 * The line a card says while an observation it asked for is in flight (§10.8): "Observing main…".
 * Its own words rather than the rerun's — an observation lands nothing and re-runs nothing, it only
 * looks. The native clients say the same sentence.
 */
export function observingLine(branch: string): string {
  return `Observing ${branch}…`;
}

/**
 * The kinds an owner closes by hand (§4.7's "标记已处理"): the exceptions, which are the ones a person
 * sometimes answers in a way the platform cannot read. A question is the owner's to ANSWER rather
 * than to close, and a merge approval and a paused project each have a press of their own — the
 * server's own door refuses all three (`HAND_CLOSABLE_RESOLUTIONS`, which names the same set).
 */
const HAND_CLOSABLE_KINDS: ReadonlySet<OpenItemKind> = new Set<OpenItemKind>([
  'INTEGRATION_CONFLICT',
  'INTEGRATION_CHECK_FAILED',
  'INTEGRATION_ERROR',
  'TASK_FAILED',
  'DELIVERY_REVIEW',
  // §4.6 X-E5: the owner's own ending for a claim whose job may already be gone — the silence is
  // theirs to judge as dealt with, and the server's `HAND_CLOSABLE_RESOLUTIONS` takes the same kind.
  'LANDING_LEASE_EXPIRED',
]);

/**
 * The three weights a card's presses are drawn in (mock 7, 方案 B): the press this kind of exception
 * is asking for, the other way to take that step, and — for the two doors that only LOOK or only
 * STOP — a quiet text link. A link is a weight and not an element: the presses drawn in it are the
 * link-flavoured button, so an ending the eye is meant to pass over is still one a keyboard reaches.
 */
type PressTier = 'primary' | 'secondary' | 'link';

/** One press, one button — in the weight the card gave it. */
function PressButton({
  label,
  tier,
  danger,
  pending,
  size = 'small',
  onClick,
}: {
  label: string;
  tier: PressTier;
  danger?: boolean;
  pending?: boolean;
  size?: 'small' | 'middle';
  onClick: () => void;
}): JSX.Element {
  if (tier === 'link') {
    return (
      <Button
        className={`project-open-item-quiet${danger ? ' is-danger' : ''}`}
        variant="link"
        size="small"
        loading={pending}
        onClick={onClick}
      >
        {label}
      </Button>
    );
  }
  return (
    <Button
      size={size}
      variant={tier === 'primary' ? 'primary' : 'default'}
      danger={danger}
      loading={pending}
      onClick={onClick}
    >
      {label}
    </Button>
  );
}

/** The card's one sentence about a press that was refused, in the shape the pause card uses. */
function PressError({ headline, error }: { headline: string; error: Error }): JSX.Element {
  return (
    <Alert
      type="error"
      className="project-open-item-error"
      title={headline}
      description={error.message}
    />
  );
}

function RerunCheckPress({ taskId, projectId, tier }: { taskId: string; projectId: string; tier: PressTier }) {
  const qc = useQueryClient();
  const rerun = useMutation({
    mutationFn: () => api(`/tasks/${encodeURIComponent(taskId)}/rerun-check`, { method: 'POST' }),
    onSuccess: () => refreshItemWriteViews(qc, projectId, taskId),
  });
  return (
    <>
      <PressButton label={ACTION_LABEL.RERUN_CHECK!} tier={tier} pending={rerun.isPending} onClick={() => rerun.mutate()} />
      {rerun.error instanceof Error && <PressError headline="Could not run the check" error={rerun.error} />}
    </>
  );
}

function RetryPress({
  row,
  projectId,
  tier,
}: {
  row: ProjectOpenItemRow;
  projectId: string;
  tier: PressTier;
}): JSX.Element {
  const qc = useQueryClient();
  // A failed task's Retry is the run-again door the row's holder owns (`taskFailureDoors`, §4.7):
  // the task starts a new run through the owner's own route, never the integration retry, which
  // refuses every task that is not DONE. Everything else keeps the two integration reruns, chosen
  // by the candidate the row names.
  const runAgain = row.kind === 'TASK_FAILED';
  const integration = useMutation(
    row.promotionId != null
      ? retryPromotionMutationOptions(qc, projectId, row.promotionId)
      : retryTaskMutationOptions(qc, projectId, row.taskId ?? ''),
  );
  const runTask = useMutation(runTaskAgainMutationOptions(qc, projectId, row.taskId ?? ''));
  const failure = runAgain ? runTask : integration;
  const error = failure.error instanceof Error ? failure.error : null;
  const conflict = error ? readTaskRunConflict(error) : null;
  const label = actionLabel(row, 'RETRY');
  const reason = row.requiredAction?.trim() || RETRY_REASON_FALLBACK;
  return (
    <>
      <PressButton
        label={label}
        tier={tier}
        pending={runAgain ? runTask.isPending : integration.isPending}
        onClick={() =>
          runAgain
            ? runTask.mutate({ triggerId: newRunRequestToken() })
            : integration.mutate({ reason })
        }
      />
      {conflict?.sessionId ? (
        <TaskRunHandoffNotice conflict={conflict} className="project-open-item-error" />
      ) : error ? (
        <PressError
          headline={
            runAgain
              ? TASK_RUN_AGAIN_ERROR
              : row.promotionId != null
                ? 'The check was not re-run'
                : 'The task integration was not retried'
          }
          error={error}
        />
      ) : null}
    </>
  );
}

/**
 * Open task session: the way onto the work an exception is about — the attempt that opened it, or
 * the task when that attempt has no session left.
 *
 * Drawn as a press where the card leads with it (mock 7's rule 1: what a conflict is asking for is
 * somebody to go and fix the branch, which is a different step from running it again) rather than as
 * the way in a row draws. The same address either way, and a route, so it does not reload the app.
 */
function OpenTaskSessionPress({
  row,
  tier,
  label = ACTION_LABEL.OPEN_TASK_SESSION!,
}: {
  row: ProjectOpenItemRow;
  tier: PressTier;
  /** The owner exception card's name for the same door: "Fix it myself". */
  label?: string;
}): JSX.Element {
  const navigate = useNavigate();
  // `cardActions` draws this action only where the row carries the address it reaches.
  const href = actionHref(row, 'OPEN_TASK_SESSION') as string;
  return (
    <PressButton label={label} tier={tier} onClick={() => navigate(href)} />
  );
}

/**
 * Cancel task: the attempt stops here and the exceptions it opened close with it (§4.2:
 * `TASK_CLOSED`). No run is stopped by it — a task with a live run is a task that is not FAILED —
 * so the press is about the record, and its confirm says exactly that.
 *
 * Drawn in the QUIET weight wherever it appears (mock 7's rule 2): stopping a task is one of the two
 * things a reader does rarest and last, so it never takes the weight of the press the card is
 * asking for — and it still asks before it writes.
 */
function CancelTaskPress({
  row,
  projectId,
}: {
  row: ProjectOpenItemRow;
  projectId: string;
}): JSX.Element {
  const qc = useQueryClient();
  const [confirming, setConfirming] = useState(false);
  const cancel = useMutation(cancelTaskMutationOptions(qc, projectId, row.taskId ?? ''));
  return (
    <>
      <PressButton
        label={ACTION_LABEL.CANCEL_TASK!}
        tier="link"
        danger
        pending={cancel.isPending}
        onClick={() => setConfirming(true)}
      />
      <Dialog
        className="project-open-item-dialog"
        open={confirming}
        title={CANCEL_TASK_MODAL_TITLE}
        // A refusal leaves the dialog open over the row it was about: the reader gets to read what
        // the server said and decide again, rather than losing the question with the answer.
        onClose={() => {
          cancel.reset();
          setConfirming(false);
        }}
        footer={
          <>
            <Button
              onClick={() => {
                cancel.reset();
                setConfirming(false);
              }}
            >
              Back
            </Button>
            <Button
              variant="primary"
              danger
              loading={cancel.isPending}
              onClick={() => cancel.mutate(undefined, { onSuccess: () => setConfirming(false) })}
            >
              {CANCEL_TASK_MODAL_OK}
            </Button>
          </>
        }
      >
        <p>{CANCEL_TASK_MODAL_BODY}</p>
        {cancel.isError ? (
          <PressError headline="The task was not cancelled" error={cancel.error as Error} />
        ) : null}
      </Dialog>
    </>
  );
}

function AskCoordinatorAgainPress({
  row,
  projectId,
  tier,
}: {
  row: ProjectOpenItemRow;
  projectId: string;
  tier: PressTier;
}): JSX.Element {
  const qc = useQueryClient();
  const ask = useMutation(askCoordinatorAgainMutationOptions(qc, projectId, row.itemId));
  return (
    <>
      <PressButton
        label={ACTION_LABEL.ASK_COORDINATOR_AGAIN!}
        tier={tier}
        pending={ask.isPending}
        onClick={() => ask.mutate()}
      />
      {ask.isError ? (
        <PressError headline="The item was not handed back" error={ask.error as Error} />
      ) : null}
    </>
  );
}

/**
 * The owner closing an exception themselves. Like the cancel press, the press asks first — the
 * reason is required, and a reader who has typed nothing yet is asked for it rather than sent off to
 * be refused — and a refusal leaves the dialog open over the item it was about.
 *
 * It is drawn in the QUIET weight at the end of the row (mock 7, 方案 B) rather than as a third
 * button: it is the ending for an exception nobody has to act on at all, offered to the one reader
 * who already knows that, so it is the last thing in the row and the lightest.
 */
function MarkHandledPress({
  row,
  projectId,
}: {
  row: ProjectOpenItemRow;
  projectId: string;
}): JSX.Element {
  const qc = useQueryClient();
  const fieldId = useId();
  const [asking, setAsking] = useState(false);
  const [note, setNote] = useState('');
  const mark = useMutation(markItemHandledMutationOptions(qc, projectId, row.itemId));
  const trimmed = note.trim();
  const close = () => {
    if (mark.isPending) return;
    mark.reset();
    setNote('');
    setAsking(false);
  };
  return (
    <>
      <PressButton
        label={MARK_HANDLED}
        tier="link"
        pending={mark.isPending}
        onClick={() => setAsking(true)}
      />
      <Dialog
        className="project-open-item-dialog"
        open={asking}
        title={MARK_HANDLED_MODAL_TITLE}
        onClose={close}
        footer={
          <>
            <Button onClick={close}>Back</Button>
            {/* Empty is not a press: the server requires the reason, so the confirm waits for one.
                The handler holds the same line, because a disabled button is not a rule about what
                is sent. */}
            <Button
              variant="primary"
              disabled={trimmed === ''}
              loading={mark.isPending}
              onClick={() => {
                if (trimmed === '') return;
                mark.mutate(trimmed, {
                  onSuccess: () => {
                    setNote('');
                    setAsking(false);
                  },
                });
              }}
            >
              {MARK_HANDLED}
            </Button>
          </>
        }
      >
        <p>{MARK_HANDLED_MODAL_BODY}</p>
        <label className="project-open-item-reason-label" htmlFor={fieldId}>
          Why is it no longer open?
        </label>
        <Textarea
          id={fieldId}
          value={note}
          maxLength={2000}
          autoSize={{ minRows: 2, maxRows: 8 }}
          onChange={(event) => setNote(event.target.value)}
        />
        {mark.isError ? (
          <PressError headline="The item was not closed" error={mark.error as Error} />
        ) : null}
      </Dialog>
    </>
  );
}

/**
 * Accept: the owner's one door on work that reached main without their confirmation (§10.8). No
 * second confirmation — nothing is reverted or re-run, and the consequence line beside the press
 * says what it records.
 */
function AcceptPress({
  row,
  projectId,
  tier,
  size,
}: {
  row: ProjectOpenItemRow;
  projectId: string;
  tier: PressTier;
  size?: 'small' | 'middle';
}): JSX.Element {
  const qc = useQueryClient();
  const accept = useMutation(acceptItemMutationOptions(qc, projectId, row.itemId));
  return (
    <>
      <PressButton
        label={ACTION_LABEL.ACCEPT!}
        tier={tier}
        size={size}
        pending={accept.isPending}
        onClick={() => accept.mutate()}
      />
      {accept.isError ? <PressError headline={ACCEPT_FAILED} error={accept.error as Error} /> : null}
    </>
  );
}

/**
 * Observe again: look at the project's line once more (§10.8, O-T5) — the press on a work-not-seen
 * card and on the card a project's failing observations open. It asks for the reason the door
 * requires, as Mark as handled does, and a refusal (no repository bound, a reason the server will
 * not take) leaves the dialog open over the server's own words.
 */
function ObservePress({
  projectId,
  tier,
}: {
  projectId: string;
  tier: PressTier;
}): JSX.Element {
  const qc = useQueryClient();
  const fieldId = useId();
  const [asking, setAsking] = useState(false);
  const [reason, setReason] = useState('');
  const observe = useMutation(observeIntegrationMutationOptions(qc, projectId));
  const trimmed = reason.trim();
  const close = () => {
    if (observe.isPending) return;
    observe.reset();
    setReason('');
    setAsking(false);
  };
  return (
    <>
      <PressButton
        label={ACTION_LABEL.OBSERVE!}
        tier={tier}
        pending={observe.isPending}
        onClick={() => setAsking(true)}
      />
      <Dialog
        className="project-open-item-dialog"
        open={asking}
        title={OBSERVE_MODAL_TITLE}
        onClose={close}
        footer={
          <>
            <Button onClick={close}>Back</Button>
            {/* The server requires the reason, so the confirm waits for one — and the handler holds
                the same line, because a disabled button is not a rule about what is sent. */}
            <Button
              variant="primary"
              disabled={trimmed === ''}
              loading={observe.isPending}
              onClick={() => {
                if (trimmed === '') return;
                observe.mutate(trimmed, {
                  onSuccess: () => {
                    setReason('');
                    setAsking(false);
                  },
                });
              }}
            >
              {ACTION_LABEL.OBSERVE}
            </Button>
          </>
        }
      >
        <p>{OBSERVE_MODAL_BODY}</p>
        <label className="project-open-item-reason-label" htmlFor={fieldId}>
          {OBSERVE_REASON_LABEL}
        </label>
        <Textarea
          id={fieldId}
          value={reason}
          maxLength={2000}
          autoSize={{ minRows: 2, maxRows: 8 }}
          onChange={(event) => setReason(event.target.value)}
        />
        {observe.isError ? <PressError headline={OBSERVE_FAILED} error={observe.error as Error} /> : null}
      </Dialog>
    </>
  );
}

/** One press of a card, by the action the server named, in the weight the card gave it. An action
 *  that writes and has no press here is one this build cannot make — and `cardActions` has already
 *  left it undrawn. */
function ItemPress({
  row,
  action,
  projectId,
  tier,
}: {
  row: ProjectOpenItemRow;
  action: OpenItemAction;
  projectId: string;
  tier: PressTier;
}): JSX.Element | null {
  switch (action) {
    case 'RERUN_CHECK':
      return row.taskId ? <RerunCheckPress taskId={row.taskId} projectId={projectId} tier={tier} /> : null;
    case 'RETRY':
      return <RetryPress row={row} projectId={projectId} tier={tier} />;
    case 'OPEN_TASK_SESSION':
      return <OpenTaskSessionPress row={row} tier={tier} />;
    // Cancel task takes no weight: it is the one door drawn quiet wherever it lands (see its own
    // press), so the card's three weights never reach it.
    case 'CANCEL_TASK':
      return <CancelTaskPress row={row} projectId={projectId} />;
    case 'ASK_COORDINATOR_AGAIN':
      return <AskCoordinatorAgainPress row={row} projectId={projectId} tier={tier} />;
    case 'ABANDON':
      return <AbandonPress row={row} projectId={projectId} tier={tier} />;
    case 'ACCEPT':
      return <AcceptPress row={row} projectId={projectId} tier={tier} />;
    case 'OBSERVE':
      return <ObservePress projectId={projectId} tier={tier} />;
    default:
      return null;
  }
}

/**
 * Abandon: the owner's one press that ends a running job whose runner stopped reporting (§4.7,
 * J-T10; X-E5's lead door). It ends and re-queues nothing — the candidate goes back to its owner
 * where the round was a merge — and the sentence beside it says whether a push can be ruled out
 * (J12). No second confirmation: the consequence line above the press IS the question, and the
 * server's own gate (the claim's expired lease) is what makes the door exist at all.
 */
function AbandonPress({
  row,
  projectId,
  tier,
}: {
  row: ProjectOpenItemRow;
  projectId: string;
  tier: PressTier;
}): JSX.Element {
  const qc = useQueryClient();
  const abandon = useMutation({
    mutationFn: (jobId: string) => abandonJob(projectId, jobId),
    onSuccess: () => refreshItemWriteViews(qc, projectId, row.taskId ?? undefined),
  });
  const error = abandon.error instanceof Error ? abandon.error : null;
  return (
    <>
      <PressButton
        label={ACTION_LABEL.ABANDON!}
        tier={tier}
        danger
        pending={abandon.isPending}
        onClick={() => { if (row.integrationJobId) abandon.mutate(row.integrationJobId); }}
      />
      {error ? <PressError headline={ABANDON_FAILED} error={error} /> : null}
    </>
  );
}

/** What a refused Abandon says above the server's own words. */
export const ABANDON_FAILED = 'The attempt was not ended';

/**
 * An exception the coordinator is handling: a conflict, a failed combined-tree check, an
 * integration error, or a task that failed (mock 5, left column).
 *
 * One component for four kinds, because the card is the same card: what happened, who has it, how
 * long they have had it, and when it stops being theirs. What differs between the four is the kind's
 * heading and what its payload has to say, and both arrive already written — see `ItemFactRows`.
 */
export function OpenItemCard({
  projectId,
  row,
  now,
  currentPromotionId,
  onChat,
  main = DEFAULT_MAIN_BRANCH,
}: {
  projectId: string;
  row: ProjectOpenItemRow;
  now: number;
  currentPromotionId?: string | null;
  onChat?: (subject: CoordinatorChatSubject) => void;
  /** The project's main branch by name, which a rerun of a merge check names. */
  main?: string;
}): JSX.Element {
  return (
    <ItemCard
      row={row}
      heading={itemHeading(row)}
      // An item that is the owner's from birth (§10.7's work that reached main without their
      // confirmation) asks the owner, and wears the owner's amber like every card that does.
      tone={row.assignee === 'OWNER' ? 'owner' : 'coordinator'}
      now={now}
      onChat={onChat}
      main={main}
    >
      {cardActions(row, currentPromotionId).length > 0 || (row.assignee === 'OWNER' && HAND_CLOSABLE_KINDS.has(row.kind))
        ? (
          <CardActions
            projectId={projectId}
            row={row}
            currentPromotionId={currentPromotionId}
            quiet={liveRepairs(row).length > 0}
          />
        ) : null}
    </ItemCard>
  );
}

/**
 * One row of a card's fact block (§7.5). A fixed-width key column, so four rows read as a table —
 * the same two classes the merge confirmation card's own rows use, which is what makes the two
 * cards' blocks look like one thing.
 */
function FactRow({ label, children }: { label: string; children: ReactNode }): JSX.Element {
  return (
    <div className="criteria-decision-kv project-open-item-fact">
      <span className="criteria-decision-k">{label}</span>
      <span className="criteria-decision-v">{children}</span>
    </div>
  );
}

/** A row's paths: the first few, and the rest one press away — a delivery can name hundreds, and
 *  unfolded they push everything after the card out of sight. */
function PathList({ paths }: { paths: readonly string[] }): JSX.Element {
  const [open, setOpen] = useState(false);
  const hidden = Math.max(0, paths.length - DETAIL_FILES_SHOWN);
  const shown = open || hidden === 0 ? paths : paths.slice(0, DETAIL_FILES_SHOWN);
  return (
    <>
      <span className="project-open-item-mono">{shown.join(' · ')}</span>
      {hidden > 0 ? (
        <>
          {' '}
          <button className="chat-more" onClick={() => setOpen((o) => !o)}>
            {open ? 'Show less' : `Show ${hidden} more`}
          </button>
        </>
      ) : null}
    </>
  );
}

/** How many lines of a failed check's output stay out of the fold. The rest are one press away. */
const CHECK_TAIL_LINES = 6;

/**
 * The tail of what a failed check printed.
 *
 * `Pre` is the app's block for a command's output, and it folds past a few lines by keeping the
 * FIRST ones — which is right for output that grows downwards from its start and exactly wrong for
 * a tail, whose whole reason to be shown is the failure at its end. So this keeps the last lines
 * folded and offers the rest, in the same shape the reader has met everywhere else.
 */
function CheckOutputTail({ text }: { text: string }): JSX.Element {
  const [open, setOpen] = useState(false);
  const lines = stripAnsi(text).split('\n');
  const hidden = Math.max(0, lines.length - CHECK_TAIL_LINES);
  const shown = open || hidden === 0 ? lines.join('\n') : lines.slice(hidden).join('\n');
  return (
    <div className="project-open-item-log">
      <pre className="chat-pre">{shown}</pre>
      {hidden > 0 ? (
        <button className="chat-more" onClick={() => setOpen((o) => !o)}>
          {open ? 'Show less' : `Show ${hidden} more lines`}
        </button>
      ) : null}
    </div>
  );
}

/** How a check ended, in the words the mock uses for it (§7.5): the code it returned, or that its
 *  budget ran out while it was still running. */
function checkVerdict(check: IntegrationCheckResult): string {
  if (check.exitCode != null) return `exit ${check.exitCode}`;
  return check.timedOut ? 'timed out' : 'no exit code';
}

/** `3rd`, `1st`, `12th` — the mock counts the failure that stops being the coordinator's. */
function ordinal(n: number): string {
  const teens = n % 100;
  if (teens >= 11 && teens <= 13) return `${n}th`;
  return `${n}${['th', 'st', 'nd', 'rd'][n % 10] ?? 'th'}`;
}

/** Why an attempt failed and where its chain stands (§4.3, §4.5), in the two rows mock 5 draws. */
function howFailed(failure: NonNullable<OpenItemFacts['failure']>): string {
  const how: Record<string, string> = {
    ACCEPTANCE_EXIT_MISMATCH: 'the acceptance command exited',
    RUN_FAILED: 'a turn of the run failed',
    RUNNER_FINALIZED_FAILED: 'the runner finished the run as failed',
    REAPED_API_ERROR: 'the run stopped on an API or sign-in error and was reaped',
    ATTEMPT_LOST_RUNNER_OFFLINE: 'its runner went offline and the attempt was taken back',
    ATTEMPT_LOST_RUNTIME_NOT_INITIALIZED: 'its runtime never started and the attempt was taken back',
    ATTEMPT_LOST_CHECKOUT_NOT_PREPARED: 'its checkout was not ready in time, so the engine never started and the attempt was taken back',
    REPORTED_FAILED: 'somebody filed it as failed',
  };
  const said = how[failure.how ?? ''] ?? 'the task failed';
  return failure.exitCode == null
    ? said
    : `${said} ${failure.exitCode} (expected ${failure.expectedExitCode ?? 0})`;
}

function chainStanding(failure: NonNullable<OpenItemFacts['failure']>): string {
  const standing = `attempt ${failure.attempt} of ${failure.limit} in this chain`;
  return failure.attempt >= failure.limit
    ? `${standing} — this one is the owner's`
    : `${standing} — the ${ordinal(failure.limit)} failure goes straight to the owner`;
}

/**
 * The card's fact block (§7.5, mock 5): what the item's payload holds, in the rows the mock draws.
 *
 * Every row is drawn only where the payload has something to say, because an item whose payload
 * predates this build still has to read as the card it was rather than as a card with blanks in it.
 * A payload this build cannot read at all is not a blank card either: it keeps the one line the
 * card had before the rows existed — the server's own sentence about the fact.
 */
function ItemFactRows({
  row,
  heading,
  folded,
}: {
  row: ProjectOpenItemRow;
  heading: string;
  /** Drawn inside the owner exception card's Details (board owner-exception-who-fixes ② 4): the
   *  task is already on the subline, the branch is the project's by name, the files stop at five,
   *  and "After a fix" gives way to the card's own line about how the item ends. */
  folded?: { projectName: string | null };
}): JSX.Element | null {
  const facts = row.facts;
  if (row.baseline) return <div className="project-open-item-facts" data-baseline-card="true">
    <p>{LANDING_CHECK_COPY.BASELINE_BODY}</p>
    <FactRow label={LANDING_CHECK_COPY.HELD}>{row.heldTaskIds?.length ?? 0}</FactRow>
    <FactRow label={LANDING_CHECK_COPY.UPSTREAM}>{row.baseline.upstreamSha}</FactRow>
    <FactRow label={LANDING_CHECK_COPY.TIP}>{row.baseline.targetSha}</FactRow>
    <FactRow label={LANDING_CHECK_COPY.BASELINE}>{row.baseline.mergeTreeSha}</FactRow>
    <FactRow label={LANDING_CHECK_COPY.LABEL}>{row.baseline.check.command}</FactRow>
    <details><summary>{LANDING_CHECK_COPY.VIEW_HELD}</summary>{row.heldTaskIds?.map((id) =>
      <div key={id}><Link to={`/tasks/${encodeId(id)}`}>{id}</Link></div>)}</details>
    <p>{LANDING_CHECK_COPY.RESUMES}</p>
  </div>;
  // §4.6 X-E5's card draws the claim it is about in three rows (board v4 06 c): which landing, on
  // which runner and since when, and where the runner had got to. An item an older build opened
  // carries none of it and keeps the sentence it always did.
  if (row.kind === 'LANDING_LEASE_EXPIRED' && row.lease) {
    return <LeaseFacts lease={row.lease} taskTitle={facts?.task?.title ?? null} />;
  }
  if (!facts) {
    // §10.7's two kinds have no fact rows: their title names the work and the branch ("Not on main
    // yet: <task>"), and the server's detail line says what was seen — the reason and the delivered
    // commit, or the receipt. A card whose heading tells how the item became the owner's keeps that
    // title as its first line, so it still says which work it is about.
    const subject = TITLED_KINDS.has(row.kind) && heading !== row.title ? row.title : null;
    if (!subject) {
      return row.detailLine ? <p className="project-open-item-detail">{row.detailLine}</p> : null;
    }
    return (
      <>
        <p className="project-open-item-detail project-open-item-subject">{subject}</p>
        {row.detailLine ? <p className="project-open-item-detail">{row.detailLine}</p> : null}
      </>
    );
  }
  const check = facts.check;
  return (
    <div className="project-open-item-facts">
      {facts.task && !folded ? <FactRow label="Task">{facts.task.title}</FactRow> : null}
      {facts.targetRef ? (
        <FactRow label="Into">
          {folded?.projectName ? `${folded.projectName}’s branch ` : null}
          <span className="project-open-item-mono">
            {folded ? shortRef(facts.targetRef) : facts.targetRef.replace(/^refs\/heads\//u, '')}
          </span>
          {facts.targetSha ? ` at ${facts.targetSha.slice(0, 7)}` : null}
          {facts.nothingLanded ? ' · nothing landed' : null}
        </FactRow>
      ) : null}
      {facts.files.length > 0 ? (
        folded ? (
          <FactRow label={`Files (${facts.files.length})`}>
            <span className="project-open-item-mono">
              {facts.files.slice(0, DETAIL_FILES_SHOWN).join(' · ')}
            </span>
            {facts.files.length > DETAIL_FILES_SHOWN
              ? ` and ${facts.files.length - DETAIL_FILES_SHOWN} more`
              : null}
          </FactRow>
        ) : (
          <FactRow label={facts.files.length > DETAIL_FILES_SHOWN ? `Files (${facts.files.length})` : 'Files'}>
            <PathList paths={facts.files} />
          </FactRow>
        )
      ) : null}
      {/* Only where the item is about a task: the press this sentence describes is a push to that
          task's branch, and a promotion's failure has no task branch to push to. */}
      {facts.review?.reason === 'CRITERION_EXEMPTION_ARGUED' ? (
        <FactRow label="Its reason">{facts.review.argument ?? ''}</FactRow>
      ) : facts.review ? (
        <FactRow label="Declared">
          {facts.review.declaredPaths.length > 0
            ? <PathList paths={facts.review.declaredPaths} />
            : <span className="project-open-item-mono">no paths</span>}
        </FactRow>
      ) : null}
      {facts.task && facts.files.length > 0 && !facts.review && !folded ? (
        <FactRow label="After a fix">
          push to the task branch — Orbit re-integrates and re-checks on its own
        </FactRow>
      ) : null}
      {check ? (
        <>
          <FactRow label="Check">
            <span className="project-open-item-mono">{check.command}</span>
            {' · '}
            <span className="project-open-item-bad">{checkVerdict(check)}</span>
            {` after ${checkDuration(check.durationMs)}`}
          </FactRow>
          {check.outputTail.trim() !== '' ? <CheckOutputTail text={check.outputTail} /> : null}
        </>
      ) : null}
      {facts.branchUnchanged ? <FactRow label="Branch">{branchLine(facts)}</FactRow> : null}
      {facts.failure ? (
        <>
          <FactRow label="How">{howFailed(facts.failure)}</FactRow>
          <FactRow label="Retries">{chainStanding(facts.failure)}</FactRow>
        </>
      ) : null}
      {facts.errorCode ? (
        <FactRow label="Error">
          <span className="project-open-item-mono">{facts.errorCode}</span>
        </FactRow>
      ) : null}
    </div>
  );
}

/**
 * The three rows X-E5's card is drawn from (§4.6, board v4 06 c): the landing that stopped and its
 * generation, the runner with its last report and the lease's expiry — both on the reader's own
 * clock, as every instant on these cards is — and the step, the claim and the round it was on.
 *
 * A field the row does not carry is left out rather than filled in: an item opened before the
 * payload had it draws the rows it can, and one word in the wrong place would claim a fact the
 * platform never recorded.
 */
function LeaseFacts({
  lease,
  taskTitle,
}: {
  lease: NonNullable<ProjectOpenItemRow['lease']>;
  taskTitle: string | null;
}): JSX.Element {
  const generation = lease.generation != null ? `generation ${lease.generation}` : null;
  const landing = [taskTitle, generation].filter(Boolean).join(' · ');
  const reported = lease.lastReportAt ? landingClockTime(lease.lastReportAt) : null;
  const expired = lease.leaseExpiredAt ? landingClockTime(lease.leaseExpiredAt) : null;
  const runner = [
    lease.runner ?? 'The runner',
    reported ? `last report ${reported}` : null,
    expired ? `lease expired ${expired}` : null,
  ].filter(Boolean).join(' · ');
  const step = lease.phase ? jobPhases()[lease.phase as keyof typeof JOB_PHASES] ?? lease.step : lease.step;
  const round = lease.round != null ? landingRoundClause(lease.round, lease.jobKind) : null;
  const stepRow = [step, lease.claimGeneration != null ? `claim ${lease.claimGeneration}` : null, round]
    .filter(Boolean).join(' · ');
  return (
    <div className="project-open-item-facts">
      {landing ? <FactRow label="Landing">{landing}</FactRow> : null}
      {runner ? <FactRow label="Runner">{runner}</FactRow> : null}
      {stepRow ? <FactRow label="Step">{stepRow}</FactRow> : null}
    </div>
  );
}

/** What the coordinator's rerun is, in the card's words: a task's landing, or a candidate's check —
 *  of the merge into `main`, the project's main branch by name. */
function rerunOf(
  row: Pick<ProjectOpenItemRow, 'promotionId'>,
  jobKind: OpenItemHandling['jobKind'] | undefined,
  main: string,
): string {
  const check = jobKind ? jobKind === 'CHECK_PROMOTION' : row.promotionId != null;
  return check ? `the re-check of the merge into ${main}` : 'the rerun of the landing';
}

/** §4.7 H1, in one line: which rerun, which generation, where it is, and since when it was asked.
 *  An observation (§10.8) is no rerun and its generation is the project's count of looks, so it says
 *  its own words: "Observing main… — queued · asked 2m ago". It only ever handles a work-not-seen
 *  item, whose line is the project's main branch (AGENT_PUSH lands nowhere else). */
function handlingLine(row: ProjectOpenItemRow, handling: OpenItemHandling, now: number, main: string): string {
  if (handling.jobKind === 'OBSERVE_LANDING') {
    return `${observingLine(main)} — ${handling.state === 'RUNNING' ? 'running' : 'queued'} · asked `
      + `${ago(handling.startedAt, now)}`;
  }
  const where = handling.state === 'RUNNING' ? 'is running' : 'is queued';
  return `${rerunOf(row, handling.jobKind, main)} — generation ${handling.generation} ${where} · asked `
    + `${ago(handling.startedAt, now)}`;
}

/** §4.7 H2/H3, in one line: how the coordinator's handling of an item ended. */
function outcomeLine(row: ProjectOpenItemRow, main: string): string | null {
  const outcome = row.outcome;
  if (!outcome) return null;
  if (outcome.resolution === 'RETRIED') {
    return `${rerunOf(row, undefined, main)} failed again — a new item took its place`;
  }
  if (outcome.jobId == null) return 'closed by the coordinator, with its reason';
  return row.promotionId != null
    ? `the re-check of the merge into ${main} passed`
    : 'the rerun of the landing landed';
}

/**
 * The card's rows about the coordinator's handling (§4.7): the rerun while it runs, or how it
 * ended — each with the reason the coordinator gave, which is the one part of the record nobody
 * else wrote. Nothing at all for an item nobody has handled.
 */
function ItemHandlingRows({
  row,
  now,
  main,
}: {
  row: ProjectOpenItemRow;
  now: number;
  main: string;
}): JSX.Element | null {
  const handling = row.handling ?? null;
  const outcome = row.outcome ?? null;
  if (!handling && !outcome) return null;
  const said = outcome ? outcomeLine(row, main) : null;
  const reason = outcome ? outcome.note : handling?.reason ?? null;
  return (
    <div className="project-open-item-facts project-open-item-handling">
      {handling ? <FactRow label={HANDLING_TAG}>{handlingLine(row, handling, now, main)}</FactRow> : null}
      {outcome && said ? (
        <FactRow label={outcome.resolution === 'RETRIED' ? SUPERSEDED_TAG : HANDLED_TAG}>
          {said}
          {outcome.supersededByItemId ? (
            <>
              {' · '}
              <a
                className="project-open-item-quiet"
                href={`#open-item-${outcome.supersededByItemId}`}
              >
                see the new item
              </a>
            </>
          ) : null}
        </FactRow>
      ) : null}
      {reason ? <FactRow label="Reason">{reason}</FactRow> : null}
    </div>
  );
}

/** The Branch row a server older than `facts.branchLine` leaves the card to write: a task's landing. */
export const BRANCH_UNCHANGED_LINE =
  'unchanged — the task passed on its own branch; it fails only on the combined tree';

/** What a failed check's Branch row says. The server writes it by the job the check failed in (a
 *  task's landing, or a promotion of the project branch or of one task's branch to main), so a
 *  promotion's card no longer claims a task passed on its own branch. */
function branchLine(facts: OpenItemFacts): string {
  return facts.branchLine ?? BRANCH_UNCHANGED_LINE;
}

/** The card's fact block in words, for a chat about the item: the same rows `ItemFactRows` draws,
 *  minus the check's output — a coordinator that wants it reads the item. */
function itemFactLines(row: ProjectOpenItemRow): string[] {
  const facts = row.facts;
  if (!facts) return [];
  const lines: string[] = [];
  if (facts.task) lines.push(`Task: ${facts.task.title}`);
  if (facts.targetRef) {
    const sha = facts.targetSha ? ` at ${facts.targetSha.slice(0, 7)}` : '';
    lines.push(`Into: ${facts.targetRef}${sha}${facts.nothingLanded ? ' · nothing landed' : ''}`);
  }
  if (facts.files.length > 0) lines.push(`Files: ${facts.files.join(' · ')}`);
  if (facts.review?.reason === 'CRITERION_EXEMPTION_ARGUED') {
    lines.push(`Its reason: ${facts.review.argument ?? ''}`);
  } else if (facts.review) {
    const declared = facts.review.declaredPaths;
    lines.push(`Declared: ${declared.length > 0 ? declared.join(' · ') : 'no paths'}`);
  }
  if (facts.check) {
    lines.push(`Check: ${facts.check.command} · ${checkVerdict(facts.check)} after `
      + `${checkDuration(facts.check.durationMs)}`);
  }
  if (facts.branchUnchanged) lines.push(`Branch: ${branchLine(facts)}`);
  if (facts.failure) {
    lines.push(`How: ${howFailed(facts.failure)}`);
    lines.push(`Retries: ${chainStanding(facts.failure)}`);
  }
  if (facts.errorCode) lines.push(`Error: ${facts.errorCode}`);
  return lines;
}

/** How an item that is the owner's became theirs, as the clause a chat about it carries — the
 *  escalation heading's story, told about the item rather than to the reader. */
function ownerClause(row: ProjectOpenItemRow, now: number): string {
  switch (row.assigneeReason) {
    case 'ESCALATED':
      return `the owner’s now — no one acted on it for ${waitedBeforeEscalation(row)}`;
    case 'COORDINATOR_ENDED':
      return 'the owner’s now — the coordinator conversation ended';
    case 'CHAIN_LIMIT':
      return 'the owner’s now — the 3rd failure in this chain';
    case 'HANDED_OVER':
      return 'the owner’s now — the coordinator handed it over';
    case 'NO_COORDINATOR':
      return 'the owner’s — the project had no coordinator when it opened';
    default:
      return `waiting on the owner for ${formatSpan(waitedMs(row, now))}`;
  }
}

/** Who asked for the rerun an item's handling is, or was: the owner's own door (0380), or the
 *  coordinator's. A settled row says it in `resolvedBy`, an open one in `handling.userId`. */
function handledByOwner(row: ProjectOpenItemRow): boolean {
  return row.outcome ? row.outcome.resolvedBy === 'USER' : row.handling?.userId != null;
}

/**
 * Where an item's handling stands (§4.7), as the line a chat about it carries: whose move it is,
 * since when, and what is in flight. The stage is the server's (`ProjectOpenItemRow.chat`). `main` is
 * the project's main branch by name, which a rerun of a merge check names.
 */
export function itemStandingLine(row: ProjectOpenItemRow, now: number, main: string = DEFAULT_MAIN_BRANCH): string {
  if (row.kind === 'FUSE_PAUSED') {
    return 'the coordinator stopped itself, and only the owner can lift it';
  }
  const handling = row.handling ?? null;
  switch (itemChat(row).stage) {
    case 'HANDLING': {
      const rerun = handling
        ? `being handled — ${handlingLine(row, handling, now, main)}`
        : 'being handled by the coordinator';
      // The clock can hand an item to the owner while its rerun still runs (§4.7 H4): both are true,
      // and whose move it is next is the second half.
      return row.assignee === 'OWNER' ? `${rerun}; ${ownerClause(row, now)}` : rerun;
    }
    case 'WITH_COORDINATOR': {
      const left = row.escalateAt == null ? null : Date.parse(row.escalateAt) - now;
      return `waiting on the coordinator for ${formatSpan(waitedMs(row, now))}`
        + (left != null && left > 0 ? ` — it goes to the owner in ${formatSpan(left)}` : '');
    }
    case 'WITH_OWNER':
      return ownerClause(row, now);
    case 'HANDLED': {
      const owner = handledByOwner(row);
      // The card's `outcomeLine` names the coordinator for a close with no job; the owner's own
      // "Mark as handled" is one too, and the chat says whose it was.
      const how = owner && row.outcome?.jobId == null ? 'closed by hand, with its reason' : outcomeLine(row, main);
      return `handled by ${owner ? 'the owner' : 'the coordinator'} ${ago(row.outcome?.resolvedAt, now)}`
        + `${how ? ` — ${how}` : ''}`;
    }
    case 'SUPERSEDED':
      return `superseded — ${handledByOwner(row) ? 'the owner’s' : 'the coordinator’s'} rerun failed `
        + 'again, and a new item took its place';
  }
}

/** What the composer's bar says once "Chat about this" armed it for this item. */
export function openItemChatBanner(row: ProjectOpenItemRow): string {
  return (row.kind === 'FUSE_PAUSED' ? PAUSE_CHAT_PREFIX : EXCEPTION_CHAT_PREFIX) + row.title;
}

/**
 * What "Chat about this" carries ahead of the reader's message (§4.8): the project, the item and
 * what failed, and where its handling stands — because the conversation it is read in may not have
 * this item in front of it any more: it is a row of the project's list, not a turn of that
 * transcript. The ids ride along so an answer about an item that has since moved can be told apart
 * from one about this one (the native ends' `ExceptionCards.chatContext` does the same).
 *
 * It describes; it authorizes nothing. A rerun, a merge or a close is still a door somebody presses.
 */
export function openItemChatContext({
  projectTitle,
  projectId,
  row,
  now,
  main = DEFAULT_MAIN_BRANCH,
}: {
  projectTitle: string | null;
  projectId: string;
  row: ProjectOpenItemRow;
  now: number;
  /** The project's main branch by name, which a re-check of the merge into main names. */
  main?: string;
}): string {
  const what = row.kind === 'FUSE_PAUSED' ? 'pause' : 'exception';
  const reason = row.handling?.reason || row.outcome?.note || null;
  const ids = [
    `project ${projectId}`,
    `open item ${row.itemId}`,
    ...(row.taskId ? [`task ${row.taskId}`] : []),
    ...(row.promotionId ? [`promotion ${row.promotionId}`] : []),
    `waiting since ${row.waitingSince}`,
  ];
  return [
    `About the ${what}${projectTitle ? ` in “${projectTitle}”` : ''}:`,
    '',
    row.title,
    ...(row.detailLine ? [row.detailLine] : []),
    ...itemFactLines(row),
    `Where it stands: ${itemStandingLine(row, now, main)}`,
    ...(reason ? [`${handledByOwner(row) ? 'The owner’s' : 'The coordinator’s'} reason: ${reason}`] : []),
    '',
    `(${ids.join(' · ')})`,
  ].join('\n');
}

/** The state word a card's head wears (§4.7), or null for an item nobody is handling. */
function handlingTag(
  row: ProjectOpenItemRow,
): { text: string; tone: 'handling' | 'handled' | 'superseded' } | null {
  if (row.outcome) {
    return row.outcome.resolution === 'RETRIED'
      ? { text: SUPERSEDED_TAG, tone: 'superseded' }
      : { text: HANDLED_TAG, tone: 'handled' };
  }
  return row.handling ? { text: HANDLING_TAG, tone: 'handling' } : null;
}

/** A card's presses, in the weights the mock gives them (mock 7, 方案 B): the step this kind of
 *  exception is asking for, the other way to take that step, and — behind both — the doors that only
 *  look and only stop, drawn as quiet links so they stop competing with the press.
 *
 *  The pair comes from `leadingDoors`, which reads the server's own list: a card never leads with a
 *  press the server did not offer, and `cardActions` has already left undrawn anything this row
 *  carries no address for. The pair is drawn first and the rest after it in the server's own order,
 *  so a card reads left to right as what to do, what else would do it, and the ways in and out.
 *
 *  "Mark as handled" is drawn after them and never as one of the pair: it is the ending for an
 *  exception nobody has to act on at all — the work is already where it was going — so it is offered
 *  last, to the one reader who knows that (方案 B: a link at the end of the row, not a third button).
 *  It is not on the server's `actions` list (see this module's head), which is why it is drawn from
 *  the kind rather than from the row's own list. */
function CardActions({
  projectId,
  row,
  currentPromotionId,
  quiet = false,
}: {
  projectId: string;
  row: ProjectOpenItemRow;
  currentPromotionId?: string | null;
  /** A repair task is already on it: nothing here is the reader's next step, so every door is a
   *  quiet link with no consequence line (board card-ui-polish D1 = A). */
  quiet?: boolean;
}): JSX.Element {
  const actions = cardActions(row, currentPromotionId);
  // The pair in its own order — the step this kind is asking for, then the alternative beside it —
  // and the rest of the server's list after it: a card reads left to right as what to do, what else
  // would do it, and the ways in and out.
  const leading = leadingDoors(row, actions);
  const [primary, secondary] = leading;
  const tierOf = (action: OpenItemAction): PressTier =>
    quiet ? 'link' : action === primary ? 'primary' : action === secondary ? 'secondary' : 'link';
  const ordered = [...leading, ...actions.filter((action) => !leading.includes(action))];
  const handClosable = row.assignee === 'OWNER' && HAND_CLOSABLE_KINDS.has(row.kind);
  const door = (action: OpenItemAction): JSX.Element => (
    <div className="project-open-item-door" key={action}>
      {LEADING_ACTIONS.has(action) || WRITE_ACTIONS.has(action) ? (
        <ItemPress
          row={row}
          action={action}
          projectId={projectId}
          tier={tierOf(action)}
        />
      ) : (
        <ItemLink
          row={row}
          action={action}
          primary={!quiet && action === primary}
          quiet={quiet || action !== primary}
          currentPromotionId={currentPromotionId}
        />
      )}
      {quiet ? null : <span className="project-open-item-consequence">{actionConsequence(row, action)}</span>}
    </div>
  );
  return (
    <>
      {ordered.map(door)}
      {handClosable ? (
        <div className="project-open-item-door" key="MARK_HANDLED">
          <MarkHandledPress row={row} projectId={projectId} />
          {quiet ? null : <span className="project-open-item-consequence">{ACTION_CONSEQUENCES.MARK_HANDLED}</span>}
        </div>
      ) : null}
    </>
  );
}

/**
 * The same exception once it is the owner's (mock 5, right column): the heading says how it got
 * here, because that is the fact the reader is missing — an item that arrived by a clock, by a
 * conversation ending, by a chain running out or by a hand-over each ask for something different.
 *
 * What it is about is not in that heading and not in a bare line under it either: it is the first
 * row of the fact block, the same row the card wears while the coordinator has it.
 */
export function EscalatedItemCard({
  projectId,
  row,
  now,
  currentPromotionId,
  onChat,
  main = DEFAULT_MAIN_BRANCH,
}: {
  projectId: string;
  row: ProjectOpenItemRow;
  now: number;
  currentPromotionId?: string | null;
  onChat?: (subject: CoordinatorChatSubject) => void;
  /** The project's main branch by name, which a rerun of a merge check names. */
  main?: string;
}): JSX.Element {
  if (whoFixesIt(row)) {
    return (
      <WhoFixesItCard
        projectId={projectId}
        row={row}
        now={now}
        currentPromotionId={currentPromotionId}
        onChat={onChat}
        main={main}
      />
    );
  }
  // A baseline item is named by what it is about, whoever has it: the branch whose checks fail.
  const heading = row.baseline ? itemHeading(row) : escalationHeading(row, now) ?? itemHeading(row);
  return (
    <ItemCard row={row} heading={heading} tone="owner" now={now} onChat={onChat} main={main}>
      {cardActions(row, currentPromotionId).length > 0 || (row.assignee === 'OWNER' && HAND_CLOSABLE_KINDS.has(row.kind))
        ? (
          <CardActions
            projectId={projectId}
            row={row}
            currentPromotionId={currentPromotionId}
            quiet={liveRepairs(row).length > 0}
          />
        ) : null}
    </ItemCard>
  );
}

/**
 * An exception the coordinator's handling has ended (§4.7 H5): handled — its rerun landed or
 * passed, or it closed the item with a reason — or superseded by the card its failed rerun opened.
 * The same card, at the same place in the conversation, with no door left on it: what it was about,
 * how it ended, and the coordinator's reason. What it still has is the conversation — about how a
 * handled one was handled; a superseded one says the chat belongs to the item that replaced it.
 */
export function SettledItemCard({
  row,
  now,
  onChat,
  main = DEFAULT_MAIN_BRANCH,
}: {
  row: ProjectOpenItemRow;
  now: number;
  onChat?: (subject: CoordinatorChatSubject) => void;
  /** The project's main branch by name, which a rerun of a merge check names. */
  main?: string;
}): JSX.Element {
  return (
    <ItemCard row={row} heading={itemHeading(row)} tone="settled" now={now} onChat={onChat} main={main} />
  );
}

/** A settled card's footer: who ended it and when — the coordinator, in both endings. */
function settledLine(row: ProjectOpenItemRow, now: number): string {
  const when = ago(row.outcome?.resolvedAt, now);
  return row.outcome?.resolution === 'RETRIED'
    ? `Superseded after the coordinator’s rerun · ${when}`
    : `Handled by the coordinator · ${when}`;
}

/**
 * "Chat about this" (§4.8): a message to the project's coordinator conversation about this item,
 * carrying what the card says (`openItemChatContext`). Its own row under the doors, because it is
 * not one of them — it presses nothing on the item, so it is drawn on every card, whoever holds the
 * item and however its handling ended — and a refusal is said beside it, in the server's terms,
 * rather than leaving a grey button to explain itself.
 *
 * In the coordinator's conversation the host arms its composer (`onChat`); anywhere else the press
 * opens that conversation, which arms it on arrival (`coordinatorChatPath`).
 */
function ItemChatRow({
  row,
  onChat,
  size = 'small',
  icon,
}: {
  row: ProjectOpenItemRow;
  onChat?: (subject: CoordinatorChatSubject) => void;
  size?: 'small' | 'middle';
  icon?: ReactNode;
}): JSX.Element {
  const navigate = useNavigate();
  const chat = itemChat(row);
  // A host with a composer of its own can always take the message; one without has to know where
  // the conversation is.
  const refusal = chat.refusal ?? (!onChat && !chat.sessionId ? 'NO_COORDINATOR' : null);
  const subject: CoordinatorChatSubject = { kind: 'item', row };
  return (
    <div className="project-open-item-chat">
      <Button
        size={size}
        icon={icon}
        disabled={refusal != null}
        onClick={() => {
          if (refusal != null) return;
          if (onChat) onChat(subject);
          else if (chat.sessionId) navigate(coordinatorChatPath(chat.sessionId, subject));
        }}
      >
        {CHAT_ABOUT_THIS}
      </Button>
      {refusal != null ? (
        <span className="project-open-item-chat-refusal">{CHAT_REFUSAL_LABEL[refusal]}</span>
      ) : null}
    </div>
  );
}

/** The chrome all three share: the head with its provenance mark, the fact block, the actions, the
 *  chat, and the footer that says who owes an answer and by when. */
function ItemCard({
  row,
  heading,
  tone,
  now,
  id,
  onChat,
  main = DEFAULT_MAIN_BRANCH,
  children,
}: {
  row: ProjectOpenItemRow;
  heading: string;
  /** Amber for what the owner has to act on, neutral for what the coordinator is handling — the
   *  same two colours the project page's two groups use, so a card and its row agree at a glance —
   *  and a quieter neutral for one whose handling has ended (§4.7 H5). */
  tone: 'owner' | 'coordinator' | 'settled';
  now: number;
  id?: string;
  /** The host's composer, when the card is drawn in the conversation a chat about it goes to. */
  onChat?: (subject: CoordinatorChatSubject) => void;
  /** The project's main branch by name, which a rerun of a merge check names. */
  main?: string;
  children?: ReactNode;
}): JSX.Element {
  const repairs = liveRepairs(row);
  const fixing = repairs.length > 0;
  const tag = handlingTag(row) ?? (fixing ? { text: FIXING_TAG, tone: 'handling' as const } : null);
  // While a repair is live the server's sentence only says so, and the line below says it with a
  // link to the task — one of the two is enough.
  const requiredAction = fixing ? null : row.requiredAction?.trim() || row.detailLine?.trim()
    || (row.baseline ? null : REQUIRED_ACTION_FALLBACK);
  return (
    <div
      className={`approval-card project-open-item-card is-${tone}`}
      id={id ?? `open-item-${row.itemId}`}
      data-kind={row.kind}
      // One handle for all three cards, whichever id each is drawn under: what the conversation's
      // pinned line scrolls to, and measures to say which way that is (`revealOpenItemCard`).
      data-open-item={row.itemId}
      data-handling={tag?.tone}
    >
      <div className="approval-head project-open-item-head">
        <span className="project-open-item-heading">{heading}</span>
        {tag ? <span className={`project-open-item-state is-${tag.tone}`}>{tag.text}</span> : null}
        <Tooltip content={FROM_ORBIT_TITLE} align="end" delay={TEXT_TOOLTIP_DELAY_MS}>
          <span
            className={`criteria-provenance${tone === 'owner' ? '' : ' prov-neutral'}`}
          >
            {FROM_ORBIT}
          </span>
        </Tooltip>
      </div>
      <div className="approval-body is-plan project-open-item-body">
        {fixing ? (
          <div className="project-open-item-fixing">
            <span className="project-open-item-fixing-spin" aria-hidden="true" />
            <div>
              <div>
                {BEING_FIXED_IN}{' '}
                {repairs.map((task, index) => (
                  <span key={task.taskId}>
                    {index > 0 ? ' · ' : ''}
                    <Link to={`/tasks/${encodeURIComponent(encodeId(task.taskId))}`}>{task.title} ↗</Link>
                  </span>
                ))}
              </div>
              <div className="project-open-item-fixing-sub">{FIXING_NOTHING_FOR_YOU}</div>
            </div>
          </div>
        ) : null}
        {!fixing && (requiredAction || row.handledBy?.length || children) ? <div className="project-open-item-next">
          {requiredAction ? <p className="project-open-item-required-action">{requiredAction}</p> : null}
          {row.handledBy?.length ? (
            <p className="project-open-item-handled-by">
              {row.handledBy.map((task, index) => (
                <span key={task.taskId}>
                  {index > 0 ? ' · ' : ''}
                  {`The coordinator is fixing this in ${task.title}.`}
                </span>
              ))}
            </p>
          ) : null}
          {children ? <div className="project-open-item-actions">{children}</div> : null}
        </div> : null}
        <ItemFactRows row={row} heading={heading} />
        <ItemHandlingRows row={row} now={now} main={main} />
        {fixing ? (
          <div className="project-open-item-actions project-open-item-quiet-row">
            {children}
            <ItemChatRow row={row} onChat={onChat} />
          </div>
        ) : <ItemChatRow row={row} onChat={onChat} />}
      </div>
      <div className="project-open-item-foot">
        {tone === 'settled' ? settledLine(row, now) : ownerLine(row, now)}
      </div>
    </div>
  );
}

/* ── "Who fixes it?" (board docs/mocks/owner-exception-who-fixes, D1–D4 = A) ────────────────────
 *
 * The owner exception card organised around the owner's first question rather than around the
 * mechanism: the heading is the live cause, a subline says what it is, then WHO FIXES IT? — the
 * coordinator (why it can or cannot, and the one press that brings it back or hands this to it) and
 * you (the task session) — then how it ends, the facts folded into Details, and after a divider the
 * two ways to end it without fixing it. One clock: the total wait at the top right.
 *
 * The heading and the coordinator row are one live reading (board part 6, `readCoordinatorCause`):
 * the server's reach (`ASK_COORDINATOR_AGAIN` drawn = askable, `coordinatorUnreachable`), the
 * coordinator status the project page reads (`GET /projects/:id/coordinator/status`), and
 * `assigneeReason` only where the coordinator can be asked (a hand-over says so on purpose).
 *
 * D1 = A: a repair press only repairs the coordinator. Once it is back the item reads askable, the
 * card turns into the reachable card where it is, and Ask again is pressed on its own.
 */

/** Labels and sentences the card wears. The native ends copy these (OrbitKit `ExceptionCards`,
 *  Android `ExceptionCards`), and their parity tests read them here. */
export const WHO_FIXES_IT = 'Who fixes it?';
export const WHO_FIXES_COORDINATOR = 'The coordinator';
export const WHO_FIXES_YOU = 'You';
export const FIX_IT_MYSELF = 'Fix it myself';
export const START_NEW_COORDINATOR = 'Start a new coordinator';
export const SET_UP_COORDINATOR = 'Set up a coordinator…';
export const CHAT_FIRST_LINK = 'or Chat about this first';
export const ASK_AGAIN_ONCE_BACK =
  'Once it’s back, Ask the coordinator again hands this to it with a fresh clock.';
export const RUNNER_DOWN_SENTENCE = 'Its runner is offline. Ask again comes back here as soon as it is.';
export const COORDINATOR_ENDED_SENTENCE = 'Its conversation was completed.';
export const NO_COORDINATOR_SENTENCE = 'This project isn’t coordinated.';
export const HANDED_OVER_SENTENCE = 'It handed this to you on purpose.';
/** The caption over the coordinator's hand-over note (`row.handoverNote`), in the coordinator row. */
export const HANDOVER_NOTE_CAPTION = 'Why the coordinator handed it over';
export const CLOSES_BY_ITSELF =
  'Closes by itself once this work lands — push a fix to the task branch and you’re done.';
export const ALREADY_SETTLED = 'Already settled?';
export const MARK_HANDLED_SETTLED_CONSEQUENCE = 'The work landed another way. Your reason goes on the record.';
export const CANCEL_TASK_SETTLED_CONSEQUENCE = 'Stops the task. This item closes with it.';
export const DETAILS_LABEL = 'Details';
/** How many files Details lists before "and N more". */
export const DETAIL_FILES_SHOWN = 5;

/** The subline's word for what kind of exception this is. */
export const WHO_FIXES_KIND: Readonly<Record<string, string>> = {
  INTEGRATION_CONFLICT: 'Merge conflict',
  INTEGRATION_CHECK_FAILED: 'Checks failed',
  INTEGRATION_ERROR: 'Integration error',
  TASK_FAILED: 'Task failed',
  CHECK_UNAVAILABLE: 'The check could not run',
  DELIVERY_REVIEW: 'Delivery review',
};

/** What "Fix it myself" opens and what the owner does there, by kind. */
export const FIX_IT_MYSELF_CONSEQUENCE: Readonly<Record<string, string>> = {
  INTEGRATION_CONFLICT: 'Opens the task session. Fix the conflict there and push to the task branch.',
  INTEGRATION_CHECK_FAILED: 'Opens the task session. Fix the check there and push to the task branch.',
  DEFAULT: 'Opens the task session.',
};

/** Why the coordinator can or cannot take this item right now (board part 6's rows). */
export type CoordinatorCause =
  | 'WORKSPACE_DISABLED'
  | 'WORKSPACE_TRASHED'
  | 'WORKSPACE_UNBOUND'
  | 'RUNNER_DOWN'
  | 'COORDINATOR_ENDED'
  | 'NO_COORDINATOR'
  | 'ESCALATED'
  | 'HANDED_OVER';

export interface CoordinatorReading {
  cause: CoordinatorCause;
  workspaceId: string | null;
  workspaceName: string | null;
}

/** The two facts of the coordinator's workspace a LIVE status does not carry (a live coordinator
 *  in a workspace disabled underneath it still reads LIVE), from the workspace list. */
export interface CoordinatorWorkspaceFacts {
  enabled?: boolean;
  runnerId?: string | null;
}

/** The kinds the "Who fixes it?" card draws, once they are the owner's by escalation, a hand-over, an
 *  ended or missing coordinator. A failed chain's 3rd failure and a silent landing claim keep cards
 *  of their own, and so does a baseline item (`row.baseline`): it is about the project branch with
 *  main, not one task's branch, so its heading, facts, held tasks and resume line are the card. */
const WHO_FIXES_KINDS: ReadonlySet<OpenItemKind> = new Set<OpenItemKind>([
  'INTEGRATION_CONFLICT',
  'INTEGRATION_CHECK_FAILED',
  'INTEGRATION_ERROR',
  'TASK_FAILED',
  'DELIVERY_REVIEW',
]);

export function whoFixesIt(row: ProjectOpenItemRow): boolean {
  return row.assignee === 'OWNER'
    && !row.baseline
    && WHO_FIXES_KINDS.has(row.kind)
    && row.assigneeReason !== 'CHAIN_LIMIT'
    && row.assigneeReason !== 'DEFAULT';
}

/**
 * The live cause, board part 6. Askable first: the server drew Ask again, so the coordinator can
 * take it — and a hand-over says it gave it back on purpose. Otherwise what the coordinator status
 * says is wrong: the bound workspace (UNAVAILABLE's refusal detail, or for a LIVE conversation the
 * workspace list), no coordinator ever, a conversation that ended — and, when nothing else is wrong,
 * its run is down. Without a status read yet, the row's own reading decides.
 */
export function readCoordinatorCause(
  row: ProjectOpenItemRow,
  status?: CoordinatorStatus | null,
  workspace?: CoordinatorWorkspaceFacts | null,
): CoordinatorReading {
  const read = (cause: CoordinatorCause): CoordinatorReading => ({
    cause,
    workspaceId: status?.coordination.workspaceId ?? null,
    workspaceName: status?.coordination.workspaceName ?? null,
  });
  if (row.actions.includes('ASK_COORDINATOR_AGAIN')) {
    return read(row.assigneeReason === 'HANDED_OVER' ? 'HANDED_OVER' : 'ESCALATED');
  }
  if (status) {
    if (status.state === 'UNAVAILABLE') {
      const detail = status.openability.refusalDetail;
      return read(
        detail === 'WORKSPACE_DISABLED' || detail === 'WORKSPACE_TRASHED' || detail === 'WORKSPACE_UNBOUND'
          ? detail
          : 'COORDINATOR_ENDED',
      );
    }
    if (status.state === 'NEVER_OPENED') return read('NO_COORDINATOR');
    if (status.state === 'TRASHED') return read('COORDINATOR_ENDED');
    if (status.coordination.session?.lifecycleState === SessionLifecycleState.COMPLETED) {
      return read('COORDINATOR_ENDED');
    }
    // It takes a message but cannot be asked: the conversation is over (`readCoordinatorReach`).
    if (row.coordinatorUnreachable === false) return read('COORDINATOR_ENDED');
    if (workspace?.enabled === false) return read('WORKSPACE_DISABLED');
    if (workspace && workspace.runnerId === null) return read('WORKSPACE_UNBOUND');
    return read('RUNNER_DOWN');
  }
  if (row.assigneeReason === 'NO_COORDINATOR' || itemChat(row).refusal === 'NO_COORDINATOR') {
    return read('NO_COORDINATOR');
  }
  if (row.coordinatorUnreachable === false || row.assigneeReason === 'COORDINATOR_ENDED') {
    return read('COORDINATOR_ENDED');
  }
  return read('RUNNER_DOWN');
}

/** The card's heading for each cause (board part 6, first column). */
export function whoFixesHeading(cause: CoordinatorCause): string {
  switch (cause) {
    case 'COORDINATOR_ENDED':
      return COORDINATOR_ENDED_HEADING;
    case 'NO_COORDINATOR':
      return NO_COORDINATOR_HEADING;
    case 'ESCALATED':
      return ESCALATED_REACHABLE_HEADING;
    case 'HANDED_OVER':
      return HANDED_OVER_HEADING;
    default:
      return ESCALATED_UNREACHABLE_HEADING;
  }
}

/** The coordinator row's status sentence (board part 6, second column). */
export function coordinatorRowSentence(row: ProjectOpenItemRow, reading: CoordinatorReading): string {
  const its = reading.workspaceName ? `Its workspace ${reading.workspaceName}` : 'Its workspace';
  switch (reading.cause) {
    case 'WORKSPACE_DISABLED':
      return `${its} is disabled, so it can’t take messages.`;
    case 'WORKSPACE_TRASHED':
      return `${its} is in Trash, so it can’t take messages.`;
    case 'WORKSPACE_UNBOUND':
      return `${its} isn’t bound to a runner.`;
    case 'RUNNER_DOWN':
      return RUNNER_DOWN_SENTENCE;
    case 'COORDINATOR_ENDED':
      return COORDINATOR_ENDED_SENTENCE;
    case 'NO_COORDINATOR':
      return NO_COORDINATOR_SENTENCE;
    case 'ESCALATED':
      return `Reachable. It had this for ${waitedBeforeEscalation(row)} and didn’t get to it.`;
    case 'HANDED_OVER':
      // The coordinator's own note is drawn under its caption (`handoverNoteShown`), not in here.
      return HANDED_OVER_SENTENCE;
  }
}

/**
 * The coordinator's hand-over note as the coordinator row draws it under HANDOVER_NOTE_CAPTION: its
 * translation while the card is drawn translated (`translated`, the card's flip), the note as written
 * otherwise, and null when the item was not handed over or carries no note.
 */
export function handoverNoteShown(
  row: ProjectOpenItemRow,
  reading: CoordinatorReading,
  translated: OwnerCardTranslation | undefined,
): string | null {
  if (reading.cause !== 'HANDED_OVER') return null;
  const note = row.handoverNote?.trim();
  if (!note) return null;
  return translated?.handoverNote?.trim() || note;
}

/** The coordinator row's presses (board part 6, third column), in order, with their weight. */
export type CoordinatorRowPress =
  | { kind: 'ASK_AGAIN'; tier: 'primary' | 'secondary' }
  | { kind: 'CHAT_FIRST' }
  | { kind: 'FIX'; label: string; detail: 'WORKSPACE_DISABLED' | 'WORKSPACE_TRASHED' | 'WORKSPACE_UNBOUND' }
  | { kind: 'CHANGE_WORKSPACE'; tier: 'secondary' | 'link' }
  | { kind: 'START_NEW_COORDINATOR' }
  | { kind: 'SET_UP_COORDINATOR' };

export function coordinatorRowPresses(reading: CoordinatorReading): CoordinatorRowPress[] {
  switch (reading.cause) {
    case 'WORKSPACE_DISABLED':
    case 'WORKSPACE_TRASHED':
    case 'WORKSPACE_UNBOUND':
      return reading.workspaceName
        ? [
            { kind: 'FIX', label: COORDINATOR_FIX_LABEL[reading.cause](reading.workspaceName), detail: reading.cause },
            { kind: 'CHANGE_WORKSPACE', tier: 'link' },
          ]
        : [{ kind: 'CHANGE_WORKSPACE', tier: 'secondary' }];
    case 'RUNNER_DOWN':
      return [{ kind: 'CHANGE_WORKSPACE', tier: 'secondary' }];
    case 'COORDINATOR_ENDED':
      return [{ kind: 'START_NEW_COORDINATOR' }];
    case 'NO_COORDINATOR':
      return [{ kind: 'SET_UP_COORDINATOR' }];
    case 'ESCALATED':
      return [{ kind: 'ASK_AGAIN', tier: 'primary' }, { kind: 'CHAT_FIRST' }];
    case 'HANDED_OVER':
      // D4 = A: the owner was handed this on purpose, so "Fix it myself" leads and Ask again is
      // the second weight.
      return [{ kind: 'ASK_AGAIN', tier: 'secondary' }, { kind: 'CHAT_FIRST' }];
  }
}

/** What Ask again does, with the project's own window when the project document says it: "It goes
 *  back to the coordinator with a fresh 2h clock." (board ②). */
export function askAgainFreshClock(escalationSeconds: number): string {
  return `It goes back to the coordinator with a fresh ${formatSpan(escalationSeconds * 1000)} clock.`;
}

/** The line under the coordinator row's presses. `escalationSeconds` is the project's window
 *  (`exceptionEscalationSeconds` on the project document); without it, the sentence the door has
 *  always worn. */
export function coordinatorRowNote(
  row: ProjectOpenItemRow,
  reading: CoordinatorReading,
  escalationSeconds?: number | null,
): string | null {
  switch (reading.cause) {
    case 'ESCALATED':
    case 'HANDED_OVER':
      return escalationSeconds != null && escalationSeconds > 0
        ? askAgainFreshClock(escalationSeconds)
        : actionConsequence(row, 'ASK_COORDINATOR_AGAIN');
    case 'RUNNER_DOWN':
      return null;
    default:
      return ASK_AGAIN_ONCE_BACK;
  }
}

/** D4 = A: a hand-over leads with the owner's own row; everything else with the coordinator's. */
export function youLead(reading: CoordinatorReading): boolean {
  return reading.cause === 'HANDED_OVER';
}

/** "Fix it myself" is the primary press where nothing in the coordinator row is: a hand-over, and a
 *  run that is only down (board part 6, "You 行在视觉上成为主门"). */
function fixItMyselfLeads(reading: CoordinatorReading): boolean {
  return reading.cause === 'HANDED_OVER' || reading.cause === 'RUNNER_DOWN';
}

/** The green line: an integration item with a task branch closes by itself once a fix lands there
 *  (`resolveIntegrationItemsOnLanding`). A candidate's failed check has no task branch to push to. */
export function closesByItself(row: ProjectOpenItemRow): boolean {
  return (row.kind === 'INTEGRATION_CONFLICT'
    || row.kind === 'INTEGRATION_CHECK_FAILED'
    || row.kind === 'INTEGRATION_ERROR')
    && row.taskId != null
    && row.promotionId == null;
}

/** "<kind> · <task title> → <project name>", from what the row carries. */
export function whoFixesSubline(row: ProjectOpenItemRow, projectName: string | null): string {
  const kind = row.kind === 'DELIVERY_REVIEW' ? itemHeading(row) : WHO_FIXES_KIND[row.kind] ?? row.title;
  const task = row.facts?.task?.title ?? null;
  if (!task) return kind;
  return projectName ? `${kind} · ${task} → ${projectName}` : `${kind} · ${task}`;
}

export function detailsSummary(row: ProjectOpenItemRow): string {
  const files = row.facts?.files.length ?? 0;
  return [
    DETAILS_LABEL,
    files > 0 ? `${files} file${files === 1 ? '' : 's'}` : null,
  ].filter(Boolean).join(' · ');
}

/** The "Came to you" fact: how long the coordinator had it, which the heading no longer says. */
export function cameToYouLine(row: ProjectOpenItemRow): string | null {
  return row.escalatedAt == null ? null : `after ${waitedBeforeEscalation(row)} with the coordinator`;
}

/** A target ref as Details draws it: the branch name, its long id cut short. */
function shortRef(ref: string): string {
  const name = ref.replace(/^refs\/heads\//, '');
  return name.length > 18 ? `${name.slice(0, 16)}…` : name;
}

/** The card's one clock (D3 = A): the total wait, from `waitingSince`. */
export function whoFixesClock(row: ProjectOpenItemRow, now: number): string {
  return `waiting ${formatSpan(waitedMs(row, now))}`;
}

/** The status sentence with the workspace's name in bold, as the coordinator card draws it. */
function BoldWorkspace({ sentence, name }: { sentence: string; name: string | null }): JSX.Element {
  const at = name ? sentence.indexOf(` ${name} `) : -1;
  if (!name || at < 0) return <>{sentence}</>;
  return (
    <>
      {sentence.slice(0, at + 1)}
      <b>{name}</b>
      {sentence.slice(at + 1 + name.length)}
    </>
  );
}

/** "or Chat about this first" — only where a message can go (D2 = A): the unreachable card has no
 *  greyed chat, because the coordinator row already says why. */
function ChatFirstLink({
  row,
  onChat,
}: {
  row: ProjectOpenItemRow;
  onChat?: (subject: CoordinatorChatSubject) => void;
}): JSX.Element | null {
  const navigate = useNavigate();
  const chat = itemChat(row);
  const refusal = chat.refusal ?? (!onChat && !chat.sessionId ? 'NO_COORDINATOR' : null);
  if (refusal != null) return null;
  const subject: CoordinatorChatSubject = { kind: 'item', row };
  return (
    <Button
      className="project-open-item-chat-first"
      variant="link"
      size="small"
      onClick={() => {
        if (onChat) onChat(subject);
        else if (chat.sessionId) navigate(coordinatorChatPath(chat.sessionId, subject));
      }}
    >
      {CHAT_FIRST_LINK}
    </Button>
  );
}

/** The coordinator row's repair presses. Each repairs the coordinator and nothing else (D1 = A):
 *  the workspace fixes go where the workspace is configured, as the project page's own card does;
 *  Change workspace… is the project page's picker; a new coordinator is the project page's replace,
 *  without leaving this card. */
function CoordinatorRepairPress({
  projectId,
  press,
  reading,
  status,
}: {
  projectId: string;
  press: Extract<CoordinatorRowPress, { kind: 'FIX' | 'CHANGE_WORKSPACE' | 'START_NEW_COORDINATOR' | 'SET_UP_COORDINATOR' }>;
  reading: CoordinatorReading;
  status: CoordinatorStatus | null;
}): JSX.Element | null {
  const navigate = useNavigate();
  const qc = useQueryClient();
  const project = useQuery({ ...projectDetailsQuery(projectId), enabled: false });
  const [changing, setChanging] = useState(false);
  const [replacing, setReplacing] = useState(false);
  switch (press.kind) {
    case 'FIX':
      return reading.workspaceId ? (
        <PressButton
          label={press.label}
          tier="primary"
          onClick={() => navigate(`/workspaces/${encodeURIComponent(encodeId(reading.workspaceId as string))}`)}
        />
      ) : null;
    case 'START_NEW_COORDINATOR':
      return (
        <>
          <PressButton
            label={START_NEW_COORDINATOR}
            tier="primary"
            onClick={() => {
              // The New Session page, as this project's next coordinator; the dialog only where no workspace is known.
              const workspaceId = status?.coordination.workspaceId ?? reading.workspaceId ?? null;
              if (workspaceId) navigate(newCoordinatorPath(workspaceId, projectId));
              else setReplacing(true);
            }}
          />
          {replacing ? (
            // What the new one runs on is asked first: the last one may have stopped on its model.
            <ReplaceCoordinatorDialog
              projectId={projectId}
              workspaceId={status?.coordination.workspaceId ?? reading.workspaceId ?? null}
              sessionId={
                status?.coordination.session && !status.coordination.session.deletedAt
                  ? status.coordination.session.id
                  : null
              }
              outgoingOpen={
                !!status?.coordination.session
                && !status.coordination.session.deletedAt
                && status.coordination.session.lifecycleState !== SessionLifecycleState.COMPLETED
              }
              onClose={() => setReplacing(false)}
              onReplaced={() => {
                setReplacing(false);
                qc.invalidateQueries({ queryKey: ['project', projectId] });
              }}
            />
          ) : null}
        </>
      );
    case 'SET_UP_COORDINATOR':
      return (
        <PressButton
          label={SET_UP_COORDINATOR}
          tier="primary"
          onClick={() => navigate(`/projects/${encodeURIComponent(encodeId(projectId))}`)}
        />
      );
    case 'CHANGE_WORKSPACE': {
      if (!status) return null;
      const session = status.coordination.session;
      return (
        <>
          <PressButton label={CHANGE_COPY.button} tier={press.tier} onClick={() => setChanging(true)} />
          {changing ? (
            <CoordinatorChangeDialog
              projectId={projectId}
              projectTitle={project.data?.title ?? 'This project'}
              coordinator={{
                sessionId: session && !session.deletedAt ? session.id : null,
                outgoing: !session || session.deletedAt
                  ? 'none'
                  : session.lifecycleState === SessionLifecycleState.COMPLETED ? 'completed' : 'open',
                workspaceId: status.coordination.workspaceId,
                workspaceName: status.coordination.workspaceName ?? null,
              }}
              onClose={() => setChanging(false)}
            />
          ) : null}
        </>
      );
    }
  }
}

/** Details, folded (board ② 4): the facts, how long the coordinator had it, and the landing. */
function WhoFixesDetails({
  row,
  heading,
  projectName,
}: {
  row: ProjectOpenItemRow;
  heading: string;
  projectName: string | null;
}): JSX.Element {
  const [open, setOpen] = useState(false);
  const came = cameToYouLine(row);
  return (
    <div className={`project-open-item-details${open ? ' is-open' : ''}`}>
      <button
        type="button"
        className="project-open-item-details-toggle"
        aria-expanded={open}
        onClick={() => setOpen((o) => !o)}
      >
        <span aria-hidden="true" className="project-open-item-details-caret">{open ? '▾' : '▸'}</span>
        {open ? DETAILS_LABEL : detailsSummary(row)}
      </button>
      {open ? (
        <div className="project-open-item-details-body">
          <ItemFactRows row={row} heading={heading} folded={{ projectName }} />
          {came ? <FactRow label="Came to you">{came}</FactRow> : null}
        </div>
      ) : null}
    </div>
  );
}

/**
 * The owner exception card, organised around "Who fixes it?" (board owner-exception-who-fixes ②).
 */
export function WhoFixesItCard({
  projectId,
  row,
  now,
  currentPromotionId,
  onChat,
  main = DEFAULT_MAIN_BRANCH,
}: {
  projectId: string;
  row: ProjectOpenItemRow;
  now: number;
  currentPromotionId?: string | null;
  onChat?: (subject: CoordinatorChatSubject) => void;
  main?: string;
}): JSX.Element {
  const askable = row.actions.includes('ASK_COORDINATOR_AGAIN');
  const status = useQuery({ ...projectCoordinatorStatusQuery(projectId), enabled: !askable });
  const live = !askable && status.data?.state === 'LIVE';
  const workspaces = useQuery({ ...workspacesQuery(), enabled: live });
  // The project's name, from the project document both hosts already hold (the project page and
  // the coordinator conversation read it under the same key): read from the cache, never fetched.
  const project = useQuery({ ...projectDetailsQuery(projectId), enabled: false });
  const name = project.data?.title ?? null;
  const escalationSeconds = (project.data as { exceptionEscalationSeconds?: number } | undefined)
    ?.exceptionEscalationSeconds ?? null;
  const statusData = askable ? null : (status.data ?? null);
  const workspaceId = statusData?.coordination.workspaceId ?? null;
  const workspace = live && workspaceId
    ? ((workspaces.data ?? []) as Array<{ id: string } & CoordinatorWorkspaceFacts>)
      .find((w) => w.id === workspaceId) ?? null
    : null;
  const reading = readCoordinatorCause(row, statusData, workspace);
  const heading = whoFixesHeading(reading.cause);
  const actions = cardActions(row, currentPromotionId);
  const presses = coordinatorRowPresses(reading);
  const note = coordinatorRowNote(row, reading, escalationSeconds);
  // The coordinator's hand-over note is agent text: drawn translated with the card's one flip.
  const translated = useOwnerCardTranslation(row.translation?.handoverNote ? row.translation : null);
  const handover = handoverNoteShown(row, reading, translated.shown);
  const fixMyself = actions.includes('OPEN_TASK_SESSION');
  // The owner's other ways onto the work the server listed (a failed task's Retry, say): drawn in the
  // You row after "Fix it myself", in the second weight.
  const youDoors = actions.filter(
    (action) => !['ASK_COORDINATOR_AGAIN', 'OPEN_TASK_SESSION', 'CANCEL_TASK', 'OPEN_LANDING', 'OPEN_COORDINATOR']
      .includes(action),
  );
  const handClosable = HAND_CLOSABLE_KINDS.has(row.kind);
  const cancellable = actions.includes('CANCEL_TASK');

  const coordinatorRow = (
    <div className="project-open-item-who-row" data-who="coordinator" key="coordinator">
      <span className="project-open-item-who-name">{WHO_FIXES_COORDINATOR}</span>
      <div className="project-open-item-who-body">
        <p className="project-open-item-who-status">
          <BoldWorkspace sentence={coordinatorRowSentence(row, reading)} name={reading.workspaceName} />
        </p>
        {handover ? (
          <div className="project-open-item-handover">
            <span className="project-open-item-handover-caption">{HANDOVER_NOTE_CAPTION}</span>
            <p className="project-open-item-handover-note">{handover}</p>
            {translated.foot}
          </div>
        ) : null}
        <div className="project-open-item-actions project-open-item-who-presses">
          {presses.map((press) =>
            press.kind === 'ASK_AGAIN' ? (
              <AskCoordinatorAgainPress key="ask" row={row} projectId={projectId} tier={press.tier} />
            ) : press.kind === 'CHAT_FIRST' ? (
              <ChatFirstLink key="chat" row={row} onChat={onChat} />
            ) : (
              <CoordinatorRepairPress
                key={press.kind}
                projectId={projectId}
                press={press}
                reading={reading}
                status={statusData}
              />
            ),
          )}
        </div>
        {note ? <p className="project-open-item-consequence">{note}</p> : null}
      </div>
    </div>
  );
  const youRow = fixMyself || youDoors.length > 0 ? (
    <div className="project-open-item-who-row" data-who="you" key="you">
      <span className="project-open-item-who-name">{WHO_FIXES_YOU}</span>
      <div className="project-open-item-who-body">
        <div className="project-open-item-actions project-open-item-who-presses">
          {fixMyself ? (
            <OpenTaskSessionPress
              row={row}
              tier={fixItMyselfLeads(reading) ? 'primary' : 'secondary'}
              label={FIX_IT_MYSELF}
            />
          ) : null}
          {youDoors.map((action) =>
            LEADING_ACTIONS.has(action) || WRITE_ACTIONS.has(action) ? (
              <ItemPress key={action} row={row} action={action} projectId={projectId} tier="secondary" />
            ) : (
              <ItemLink key={action} row={row} action={action} quiet currentPromotionId={currentPromotionId} />
            ),
          )}
        </div>
        {fixMyself ? (
          <p className="project-open-item-consequence">
            {FIX_IT_MYSELF_CONSEQUENCE[row.kind] ?? FIX_IT_MYSELF_CONSEQUENCE.DEFAULT}
          </p>
        ) : null}
        {youDoors.map((action) => (
          <p className="project-open-item-consequence" key={`${action}-why`}>
            {actionConsequence(row, action)}
          </p>
        ))}
      </div>
    </div>
  ) : null;

  return (
    <div
      className="approval-card project-open-item-card is-owner is-who-fixes"
      id={`open-item-${row.itemId}`}
      data-kind={row.kind}
      data-open-item={row.itemId}
      data-cause={reading.cause}
    >
      <div className="approval-head project-open-item-head">
        <span className="project-open-item-heading">{heading}</span>
        <span className="project-open-item-clock">{whoFixesClock(row, now)}</span>
        <Tooltip content={FROM_ORBIT_TITLE} align="end" delay={TEXT_TOOLTIP_DELAY_MS}>
          <span className="criteria-provenance">
            {FROM_ORBIT}
          </span>
        </Tooltip>
      </div>
      <div className="approval-body is-plan project-open-item-body">
        <p className="project-open-item-subline">{whoFixesSubline(row, name)}</p>
        {row.handledBy?.length ? (
          <p className="project-open-item-handled-by">
            {row.handledBy.map((task, index) => (
              <span key={task.taskId}>
                {index > 0 ? ' · ' : ''}
                {`The coordinator is fixing this in ${task.title}.`}
              </span>
            ))}
          </p>
        ) : null}
        <div className="project-open-item-whofixes">
          <div className="project-open-item-who-label">{WHO_FIXES_IT}</div>
          {youLead(reading) ? [youRow, coordinatorRow] : [coordinatorRow, youRow]}
        </div>
        {closesByItself(row) ? (
          <p className="project-open-item-closes">
            <span aria-hidden="true">✓ </span>
            {CLOSES_BY_ITSELF}
          </p>
        ) : null}
        <ItemHandlingRows row={row} now={now} main={main} />
        <WhoFixesDetails row={row} heading={heading} projectName={name} />
        {handClosable || cancellable ? (
          <div className="project-open-item-settled">
            <div className="project-open-item-settled-label">{ALREADY_SETTLED}</div>
            <div className="project-open-item-actions">
              {handClosable ? (
                <div className="project-open-item-door">
                  <MarkHandledPress row={row} projectId={projectId} />
                  <span className="project-open-item-consequence">{MARK_HANDLED_SETTLED_CONSEQUENCE}</span>
                </div>
              ) : null}
              {cancellable ? (
                <div className="project-open-item-door">
                  <CancelTaskPress row={row} projectId={projectId} />
                  <span className="project-open-item-consequence">{CANCEL_TASK_SETTLED_CONSEQUENCE}</span>
                </div>
              ) : null}
            </div>
          </div>
        ) : null}
      </div>
    </div>
  );
}

/** The status line of a work-landed card when its title does not read as the server writes it. */
export const LANDED_STATUS_FALLBACK = 'Landed without your confirmation';

/** A `LANDED_WITHOUT_CONFIRMATION` title — `Reached <branch> without your confirmation: <work>` —
 *  as the card's two lines: the status, and the work it is about. */
export function landedTitleParts(title: string): { status: string; subject: string } {
  const match = /^(Reached .+? without your confirmation): (.+)$/su.exec(title);
  return match
    ? { status: match[1]!, subject: match[2]! }
    : { status: LANDED_STATUS_FALLBACK, subject: title };
}

/**
 * Work that reached the branch without the owner's confirmation (§10.7), while it waits on them:
 * a neutral card rather than the exception chrome, because nothing failed. What landed comes
 * first — the status, the work's name, the commit and a way into its session — and after one
 * hairline the decision: Accept beside Chat about this, which is how a revert is asked for.
 */
function LandedItemCard({
  projectId,
  row,
  now,
  onChat,
}: {
  projectId: string;
  row: ProjectOpenItemRow;
  now: number;
  onChat?: (subject: CoordinatorChatSubject) => void;
}): JSX.Element {
  const { status, subject } = landedTitleParts(row.title);
  const actions = cardActions(row);
  const sessionHref = actions.includes('OPEN_TASK_SESSION') ? actionHref(row, 'OPEN_TASK_SESSION') : null;
  const requiredAction = row.requiredAction?.trim() || row.detailLine?.trim() || REQUIRED_ACTION_FALLBACK;
  return (
    <div
      className="landed-card"
      id={`open-item-${row.itemId}`}
      data-kind={row.kind}
      data-open-item={row.itemId}
    >
      <div className="landed-card-head">
        <span className="landed-card-status">
          <MergeOutlined aria-hidden="true" />
          {status}
        </span>
        <Tooltip content={FROM_ORBIT_TITLE} align="end" delay={TEXT_TOOLTIP_DELAY_MS}>
          <span className="landed-card-provenance">{FROM_ORBIT}</span>
        </Tooltip>
      </div>
      <h3 className="landed-card-title">{subject}</h3>
      {row.detailLine || sessionHref ? (
        <div className="landed-card-facts">
          {row.detailLine ? <p className="project-open-item-detail">{row.detailLine}</p> : null}
          {sessionHref ? (
            <Link className="landed-card-session" to={sessionHref}>
              {ACTION_LABEL.OPEN_TASK_SESSION}
              <ArrowRightOutlined aria-hidden="true" />
            </Link>
          ) : null}
        </div>
      ) : null}
      <p className="landed-card-decision project-open-item-required-action">{requiredAction}</p>
      <div className="landed-card-foot">
        <div className="landed-card-actions">
          {actions.includes('ACCEPT')
            ? <AcceptPress row={row} projectId={projectId} tier="primary" size="middle" />
            : null}
          <ItemChatRow row={row} onChat={onChat} size="middle" icon={<MessageOutlined />} />
        </div>
        <span className="project-open-item-foot">{ownerLine(row, now)}</span>
      </div>
    </div>
  );
}

/** Which card an item is drawn as. The pause is its own because it writes; an item that became the
 *  owner's is its own because its heading is the story of how; everything else is the plain one.
 *  Exported for the conversation's host, which draws one per row it inserts (`exceptionCardRows`). */
export function ItemAsCard({
  projectId,
  row,
  now,
  currentPromotionId,
  onChat,
  main = DEFAULT_MAIN_BRANCH,
}: {
  projectId: string;
  row: ProjectOpenItemRow;
  now: number;
  currentPromotionId?: string | null;
  /** "Chat about this" into the host's own composer — given by the coordinator conversation, which
   *  is where the chat is held (`ItemChatRow`). */
  onChat?: (subject: CoordinatorChatSubject) => void;
  /** The project's main branch by name, which a rerun of a merge check names: the host's to give,
   *  off a read it holds. */
  main?: string;
}): JSX.Element | null {
  if (row.kind === 'FUSE_PAUSED') {
    return <FusePauseCard projectId={projectId} row={row} now={now} onChat={onChat} />;
  }
  // Ended by the coordinator's handling (§4.7 H5): the card stays where it was, saying how it ended.
  if (row.outcome) return <SettledItemCard row={row} now={now} onChat={onChat} main={main} />;
  // A question has its own card, mounted beside this one by both hosts — drawing it again here
  // would be two cards answering one question, and only one of them could win. A merge approval is
  // the same: `ProjectPromotionCard` draws it from the candidate itself, which is where what would
  // land and what the checks came to actually live.
  if (hasCardOfItsOwn(row)) return null;
  if (row.kind === 'LANDED_WITHOUT_CONFIRMATION' && row.assignee === 'OWNER' && liveRepairs(row).length === 0) {
    return <LandedItemCard projectId={projectId} row={row} now={now} onChat={onChat} />;
  }
  return escalationHeading(row, now) != null ? (
    <EscalatedItemCard
      projectId={projectId}
      row={row}
      now={now}
      currentPromotionId={currentPromotionId}
      onChat={onChat}
      main={main}
    />
  ) : (
    <OpenItemCard
      projectId={projectId}
      row={row}
      now={now}
      currentPromotionId={currentPromotionId}
      onChat={onChat}
      main={main}
    />
  );
}

/** The two kinds `ItemAsCard` draws nothing for, because each has a card of its own. */
function hasCardOfItsOwn(row: Pick<ProjectOpenItemRow, 'kind'>): boolean {
  return row.kind === 'COORDINATOR_QUESTION' || row.kind === 'PROMOTION_APPROVAL';
}

/**
 * Whether a row is drawn as a card the OWNER answers by pressing a door rather than by replying — an
 * exception that became theirs, or the pause only they can lift. The conversation's pinned line
 * points at these as well as at its questions (`DecisionStrip`), so one that has scrolled away still
 * has something pointing at it. The native clients count the same rows (`ExceptionCards.cards`).
 */
export function isOwnerExceptionCard(row: ProjectOpenItemRow): boolean {
  // A card whose handling has ended asks nobody anything, whoever held it last.
  return row.assignee === 'OWNER' && !row.outcome && !hasCardOfItsOwn(row);
}

/**
 * The owner’s exceptions for this project, as cards, wherever a transcript wants them: the project's
 * coordinator conversation draws these INTO its own turns, at the moment each one happened, and the
 * project page expands the same components (§7.5).
 *
 * That placement is the whole of this function: the rows, each with the anchor its card is drawn
 * at. It used to be a component that rendered them as a block under the transcript, which is where
 * a card with no moment of its own belongs and the one place a card WITH one must not go — an
 * exception that became the owner's thirty-four minutes ago sat under the newest message in the
 * conversation, reading `waiting 34m` while sitting as if it had just happened. The moment is
 * `escalatedAt`, the instant the clock handed the item over and what the card's own heading counts
 * from, and `waitingSince` where the read does not say (an item that was never the coordinator's
 * has no escalation instant). Both native clients place these two cards by the same field
 * (`DeliveryAnchor.exception` → `ReceiptAnchor.place`), so the ends cannot disagree about where the
 * same exception happened.
 *
 * Drawn in `ordered`'s order, which the transcript preserves for rows sharing an anchor (the pause
 * still leads). A stamp no clock can parse gives a null anchor, which the host drops — the same
 * three answers `decisionReceiptAnchor` gives everywhere else.
 */
export function exceptionCardRows(
  items: ProjectOpenItemsView | undefined,
  events: ReadonlyArray<{ seq: number; ts?: string }>,
): Array<{ row: ProjectOpenItemRow; anchor: ReceiptPlacement | null }> {
  return ordered(items).map((row) => ({
    row,
    anchor: decisionReceiptAnchor(events, row.escalatedAt ?? row.waitingSince),
  }));
}

/**
 * The pause first, then everything else oldest first (§7.2 V5, mock 6 ①).
 *
 * The pause is pinned because it is the only item that is ABOUT the coordinator rather than about
 * a piece of work: while it holds, every other item on this list is waiting on a conversation that
 * has stopped, and a reader who resolved them one by one without seeing it would be working around
 * the thing that stopped the project.
 */
function ordered(items: ProjectOpenItemsView | undefined): ProjectOpenItemRow[] {
  // Keep settled cards for items the owner could see before they ended.
  const all = [...(items?.needsYou ?? []), ...(items?.settled ?? [])]
    .filter((row) => row.assignee === 'OWNER');
  const paused = all.filter((row) => row.kind === 'FUSE_PAUSED');
  const rest = all
    .filter((row) => row.kind !== 'FUSE_PAUSED')
    .sort((a, b) => Date.parse(a.waitingSince) - Date.parse(b.waitingSince));
  return [...paused, ...rest];
}

function OpenItemRowView({
  row,
  now,
  currentPromotionId,
  main,
}: {
  row: ProjectOpenItemRow;
  now: number;
  currentPromotionId?: string | null;
  main: string;
}): JSX.Element {
  const actions = drawableActions(row, currentPromotionId);
  const firstAction = row.primaryAction && actions.includes(row.primaryAction)
    ? row.primaryAction
    : actions[0];
  // The server's translated title and detail line while a usable translation exists; the row has no
  // flip of its own, the card it opens offers Show original.
  const translated = useOwnerLanguageTranslation(row.translation);
  const title = translated?.title ?? row.title;
  const detailLine = translated?.detailLine ?? row.detailLine;
  return (
    <li className={`project-open-item-row is-${row.assignee === 'OWNER' ? 'owner' : 'coordinator'}`}>
      <span className="project-open-item-dot" aria-hidden="true" />
      <div className="project-open-item-main">
        <Tooltip content={title} truncatedOnly>
          <div className="project-open-item-title">
            {title}
          </div>
        </Tooltip>
        {detailLine ? (
          <Tooltip content={detailLine} truncatedOnly>
            <div className="project-open-item-line">
              {detailLine}
            </div>
          </Tooltip>
        ) : null}
        {/* §4.7 H1: the coordinator's rerun of it, while it runs — the row is still open, and says
            so rather than "handled". */}
        {row.handling ? (
          <Tooltip content={row.handling.reason} delay={TEXT_TOOLTIP_DELAY_MS}>
            <div className="project-open-item-line is-handling">
              <span className="project-open-item-state is-handling">{HANDLING_TAG}</span>
              {` ${handlingLine(row, row.handling, now, main)}`}
            </div>
          </Tooltip>
        ) : null}
      </div>
      <div className="project-open-item-who">
        <span>{WHO[row.assignee]}</span>
        <time className="project-open-item-age" dateTime={row.waitingSince}>
          {waitingLabel(row, now)}
        </time>
      </div>
      <div className="project-open-item-press">
        {/* The first door the server listed is the primary one; the rest are reachable from the
            card this row expands to. A row with none says so by drawing none. */}
        {firstAction ? (
          <ItemLink
            row={row}
            action={firstAction}
            primary={row.assignee === 'OWNER'}
            currentPromotionId={currentPromotionId}
          />
        ) : null}
      </div>
    </li>
  );
}

/**
 * The coordinator's request to start the project, as the Needs you group's row (mock board3 ②):
 * "Start this project?", what it suggests, and Review — which goes to the one place the request is
 * answered, the card in the coordinator conversation, rather than drawing a second copy of it here.
 * The server lists no door for it (`actions` is empty for this kind), so the press is the page's.
 */
function StartRequestRowView({
  row,
  now,
  onReview,
  reviewing,
  standing,
}: {
  row: ProjectOpenItemRow;
  now: number;
  onReview?: () => void;
  reviewing?: boolean;
  /** The project's integration read, for the main branch the start card opens with. */
  standing: ProjectIntegrationView | null;
}): JSX.Element {
  const settings = row.startRequest?.settings ?? null;
  const line = settings ? startRequestSummary(settings, startMainBranch(settings.upstreamRef, standing)) : row.detailLine;
  return (
    <li className="project-open-item-row is-owner" data-kind="START_REQUEST">
      <span className="project-open-item-dot" aria-hidden="true" />
      <div className="project-open-item-main">
        <Tooltip content={START_PROJECT_TITLE} truncatedOnly>
          <div className="project-open-item-title">
            {START_PROJECT_TITLE}
          </div>
        </Tooltip>
        {line ? (
          <Tooltip content={line} truncatedOnly>
            <div className="project-open-item-line">
              {line}
            </div>
          </Tooltip>
        ) : null}
      </div>
      <div className="project-open-item-who">
        <span>{WHO.OWNER}</span>
        <time className="project-open-item-age" dateTime={row.waitingSince}>
          {waitingLabel(row, now)}
        </time>
      </div>
      <div className="project-open-item-press">
        {onReview ? (
          <button
            type="button"
            className="project-open-item-action is-primary"
            disabled={reviewing}
            onClick={onReview}
          >
            {ACTION_LABEL.REVIEW}
          </button>
        ) : null}
      </div>
    </li>
  );
}

/** The same row while no coordinator has asked: the owner's own way to start the project, quiet,
 *  because nobody is waiting on it — and it opens the same card, set by the default rule. */
function OwnStartRowView({ onStart }: { onStart: () => void }): JSX.Element {
  return (
    <li className="project-open-item-row is-owner is-own-start" data-kind="START">
      <span className="project-open-item-dot" aria-hidden="true" />
      <div className="project-open-item-main">
        <button type="button" className="project-open-item-title project-open-item-start" onClick={onStart}>
          {START_ROW_OWN}
        </button>
        <div className="project-open-item-line">{START_ROW_NOT_ASKED}</div>
      </div>
      <div className="project-open-item-who" />
      <div className="project-open-item-press" />
    </li>
  );
}

/**
 * One sign-in the project's held tasks wait for (`signIns`): "2 tasks wait for a sign-in", which engine on
 * which machine, and Sign in into that machine's sign-in. Derived by the server on each read, so it goes
 * once the engine is signed in.
 */
export function SignInWaitRowView({ wait }: { wait: ProjectSignInWait }): JSX.Element {
  return (
    <li className="project-open-item-row is-owner" data-kind="SIGN_IN_WAIT">
      <span className="project-open-item-dot" aria-hidden="true" />
      <div className="project-open-item-main">
        <Tooltip content={wait.title} truncatedOnly>
          <div className="project-open-item-title">{wait.title}</div>
        </Tooltip>
        <Tooltip content={wait.detailLine} truncatedOnly>
          <div className="project-open-item-line">{wait.detailLine}</div>
        </Tooltip>
      </div>
      <div className="project-open-item-who">
        <span>{WHO.OWNER}</span>
      </div>
      <div className="project-open-item-press">
        <Link className="project-open-item-action is-primary" to={signInHref(wait)}>
          Sign in
        </Link>
      </div>
    </li>
  );
}

/**
 * The project's held tasks (`accountWait`): "2 tasks wait for an account", the provider's words and the next try, and a
 * link to the account rows where Check again is. Tasks that all wait for a model tier get no link: no account's page
 * answers that. Derived on each read, so it goes once they can run.
 */
export function AccountWaitRowView({ wait }: { wait: ProjectAccountWait }): JSX.Element {
  return (
    <li className="project-open-item-row is-owner" data-kind="ACCOUNT_WAIT">
      <span className="project-open-item-dot" aria-hidden="true" />
      <div className="project-open-item-main">
        <Tooltip content={wait.title} truncatedOnly>
          <div className="project-open-item-title">{wait.title}</div>
        </Tooltip>
        <Tooltip content={wait.detailLine} truncatedOnly>
          <div className="project-open-item-line">{wait.detailLine}</div>
        </Tooltip>
      </div>
      <div className="project-open-item-who">
        <span>{WHO.OWNER}</span>
      </div>
      <div className="project-open-item-press">
        {wait.kind === 'MODEL_TIER_UNAVAILABLE' ? null : (
          <Link className="project-open-item-action is-primary" to="/settings/machines">
            Open accounts
          </Link>
        )}
      </div>
    </li>
  );
}

/** The owner-facing DONE_REQUEST row opens the same settlement card as the transcript. */
function DoneRequestRowView({
  row,
  now,
  onReview,
  reviewing,
}: {
  row: ProjectOpenItemRow;
  now: number;
  onReview?: () => void;
  reviewing?: boolean;
}): JSX.Element {
  const detail = row.doneRequest
    ? `${PROJECT_DONE_COPY.openItemsDoneRequest} · ${row.doneRequest.gaps.length} ${PROJECT_DONE_COPY.gapsItCouldntProve}`
    : row.detailLine;
  return (
    <li className="project-open-item-row is-owner project-open-item-done-request" data-kind="DONE_REQUEST">
      <span className="project-open-item-dot" aria-hidden="true" />
      <div className="project-open-item-main">
        <div className="project-open-item-state is-ready-to-close">{PROJECT_DONE_COPY.readyToClose}</div>
        <Tooltip content={PROJECT_DONE_COPY.heading} truncatedOnly>
          <div className="project-open-item-title">{PROJECT_DONE_COPY.heading}</div>
        </Tooltip>
        {detail ? (
          <Tooltip content={detail} truncatedOnly>
            <div className="project-open-item-line">{detail}</div>
          </Tooltip>
        ) : null}
      </div>
      <div className="project-open-item-who">
        <span>{WHO.OWNER}</span>
        <time className="project-open-item-age" dateTime={row.waitingSince}>{waitingLabel(row, now)}</time>
      </div>
      <div className="project-open-item-press">
        {onReview ? (
          <button type="button" className="project-open-item-action is-primary" disabled={reviewing} onClick={onReview}>
            {ACTION_LABEL.REVIEW}
          </button>
        ) : null}
      </div>
    </li>
  );
}

/** The owner's own "Record as done…" while no coordinator has asked: a grey hint, because nobody is
 *  waiting on it — so it is not counted with what needs them. */
function OwnDoneRowView({ onRecord }: { onRecord: () => void }): JSX.Element {
  return (
    <li className="project-open-item-row is-owner is-own-start is-hint project-open-item-done-own" data-kind="DONE">
      <span className="project-open-item-dot" aria-hidden="true" />
      <div className="project-open-item-main">
        <button type="button" className="project-open-item-title project-open-item-start" onClick={onRecord}>
          {PROJECT_DONE_COPY.recordAsDoneRow}
        </button>
        <div className="project-open-item-line">{PROJECT_DONE_COPY.notAskedYet}</div>
      </div>
      <div className="project-open-item-who" />
      <div className="project-open-item-press" />
    </li>
  );
}

/**
 * The coordinator's open DONE_REQUEST, as the open-items entry `ProjectOpenItems` polls holds it, or
 * null. A passive read of that one cache line: it starts no request and adds no entry of its own.
 */
export function useOpenDoneRequest(projectId: string | null | undefined): ProjectOpenItemRow | null {
  const qc = useQueryClient();
  const subscribe = useCallback((onChange: () => void) => qc.getQueryCache().subscribe(onChange), [qc]);
  const read = (): ProjectOpenItemRow | null => (
    projectId
      ? (qc.getQueryData(projectOpenItemsQuery(projectId).queryKey)?.doneRequest ?? null)
      : null
  );
  return useSyncExternalStore(subscribe, read, read);
}

/**
 * The project page's Open items card (mock 2 ②): what is waiting, in the two groups that say who is
 * expected to act, oldest first in both.
 *
 * The two groups are the whole point of the card. "Three things need you and two are being handled"
 * is a different project from "five things are stuck", and before this the page could not tell the
 * reader which one they were looking at.
 *
 * A project nobody has started leads its Needs you group with the start (mock board3 ②): the
 * coordinator's request when there is one — served beside the items rather than among them
 * (`startRequest`) — and otherwise the owner's own "Start…".
 */
export function ProjectOpenItems({
  projectId,
  now = Date.now(),
  started,
  onReviewStart,
  reviewingStart,
  onStartProject,
  onReviewDone,
  reviewingDone,
  onRecordDone,
  sayWhenEmpty = false,
}: {
  projectId: string | null | undefined;
  now?: number;
  /** Whether the project has been started, from the document the page holds. Only `false` draws
   *  the start's row: a read that does not say is not a project waiting to be started. */
  started?: boolean | null;
  /** Review on the coordinator's request: into its conversation, onto the card. */
  onReviewStart?: () => void;
  reviewingStart?: boolean;
  /** Start… while nobody has asked: the same card, over the page. */
  onStartProject?: () => void;
  onReviewDone?: () => void;
  reviewingDone?: boolean;
  onRecordDone?: () => void;
  /** The project page's “Nothing needs you”: said only after a read that succeeded and found nothing,
   *  and replaced by a retry when the read failed — never claimed while the page cannot know. */
  sayWhenEmpty?: boolean;
}): JSX.Element | null {
  const items = useQuery({
    ...projectOpenItemsQuery(projectId ?? ''),
    enabled: Boolean(projectId),
    refetchInterval: streamPoll(20_000),
  });
  // The candidate mounted beside this list, for the Review press a row may offer: `?` is the read
  // still on its way, which keeps the old drawable set until it answers.
  const currentPromotion = useQuery({
    ...projectPromotionQuery(projectId ?? ''),
    enabled: Boolean(projectId),
    refetchInterval: pollWhileInFlight(20_000, (query) => promotionInFlight(query.state.data)),
  });
  const currentPromotionId = currentPromotion.isFetched
    ? currentPromotion.data?.promotionId ?? null
    : undefined;
  // The integration read the page's integration row holds (one query key): the project's main
  // branch, which a rerun of a merge check names, and the one the start card opens with.
  const integration = useProjectIntegration(projectId ?? '');
  const standing = integration.data ?? null;
  const main = mainBranchName(standing?.upstreamRef);
  // The pause is drawn as a card above the groups and counted in neither: it is not something
  // waiting on a person the way the rows are, it is the reason some of them are waiting.
  const paused = (items.data?.needsYou ?? []).filter((row) => row.kind === 'FUSE_PAUSED');
  const start = startPageRow(started, items.data);
  const startRequest = start?.kind === 'asked' ? start.row : null;
  const doneRequest = items.data?.doneRequest ?? null;
  const needsYou = [
    ...(startRequest ? [startRequest] : []),
    ...(doneRequest ? [doneRequest] : []),
    ...(items.data?.needsYou ?? []).filter((row) => row.kind !== 'FUSE_PAUSED' && row.kind !== 'DONE_REQUEST'),
  ];
  const signIns = items.data?.signIns ?? [];
  const accountWait = items.data?.accountWait ?? null;
  // Landing failures their task's own session is fixing (revision 42, §12.7; web d ①): listed apart, and waiting on
  // nobody — not counted in Needs you.
  const fixing = (items.data?.withWorkSession ?? []).filter(heldByItsSession);
  const ownStart = start?.kind === 'own' && onStartProject ? onStartProject : null;
  const ownDone = items.data !== undefined && !doneRequest && onRecordDone ? onRecordDone : null;
  const empty = paused.length + needsYou.length + signIns.length + (accountWait ? 1 : 0) + fixing.length === 0 && !ownStart && !ownDone;
  if (!projectId) return null;
  if (sayWhenEmpty && items.isError) {
    return (
      <section className="project-open-items-calm is-error" aria-label={OPEN_ITEMS_HEADING} role="status">
        <span>Couldn't check what needs you.</span>
        <Button size="small" variant="link" onClick={() => items.refetch()}>Retry</Button>
      </section>
    );
  }
  if (empty) {
    return sayWhenEmpty && items.isSuccess ? (
      <section className="project-open-items-calm" aria-label={OPEN_ITEMS_HEADING} role="status">
        <CheckOutlined aria-hidden="true" />
        <span>Nothing needs you.</span>
      </section>
    ) : null;
  }

  return (
    <section className="project-open-items" aria-label={OPEN_ITEMS_HEADING}>
      <header className="project-open-items-head">
        <span className="project-open-items-title">{OPEN_ITEMS_HEADING}</span>
        <span className="project-open-items-hint">
          {`${needsYou.length + signIns.length + (accountWait ? 1 : 0)} need you · oldest first`}
        </span>
      </header>
      {paused.map((row) => (
        <FusePauseCard key={row.itemId} projectId={projectId} row={row} now={now} />
      ))}
      {needsYou.length > 0 || signIns.length > 0 || accountWait || ownStart || ownDone ? (
        <>
          <div className="project-open-items-group">{NEEDS_YOU_GROUP}</div>
          <ul className="project-open-items-list">
            {ownStart ? <OwnStartRowView onStart={ownStart} /> : null}
            {ownDone ? <OwnDoneRowView onRecord={ownDone} /> : null}
            {signIns.map((wait) => (
              <SignInWaitRowView key={`${wait.runnerId}:${wait.engine}`} wait={wait} />
            ))}
            {accountWait ? <AccountWaitRowView wait={accountWait} /> : null}
            {needsYou.map((row) =>
              row === startRequest ? (
                <StartRequestRowView
                  key={row.itemId}
                  row={row}
                  now={now}
                  onReview={onReviewStart}
                  reviewing={reviewingStart}
                  standing={standing}
                />
              ) : row === doneRequest ? (
                <DoneRequestRowView
                  key={row.itemId}
                  row={row}
                  now={now}
                  onReview={onReviewDone}
                  reviewing={reviewingDone}
                />
              ) : (
                <OpenItemRowView
                  key={row.itemId}
                  row={row}
                  now={now}
                  currentPromotionId={currentPromotionId}
                  main={main}
                />
              ),
            )}
          </ul>
        </>
      ) : null}
      {fixing.length > 0 ? (
        <>
          <div className="project-open-items-group is-fixing">{`${LANDING_FIX_COPY.GROUP} · ${fixing.length}`}</div>
          <ul className="project-open-items-list">
            {fixing.map((row) => <LandingFixItemRowView key={row.itemId} row={row} now={now} />)}
          </ul>
        </>
      ) : null}
    </section>
  );
}

/**
 * One failure its task's own session is fixing (web d ①): a person for the mark, `Landing conflict · <task>`, how long
 * the session has had it and which round, and the one door the board gives it — into that session.
 */
function LandingFixItemRowView({ row, now }: { row: ProjectOpenItemRow; now: number }): JSX.Element {
  const sessionId = row.workSession?.sessionId ?? null;
  return (
    <li className="project-open-item-row is-fixing" data-kind={row.kind} data-landing-fix-item={row.itemId}>
      <span className="project-open-item-fix-mark" aria-hidden="true"><UserOutlined /></span>
      <div className="project-open-item-main">
        <div className="project-open-item-title">{openItemFixTitle(row)}</div>
        <div className="project-open-item-line">{openItemFixLine(row, now)}</div>
      </div>
      <div className="project-open-item-who" />
      <div className="project-open-item-press">
        {sessionId ? (
          <Link className="landing-fix-link" to={`/sessions/${encodeURIComponent(encodeId(sessionId))}`}>
            {`${LANDING_FIX_COPY.OPEN_SESSION_LINK} ›`}
          </Link>
        ) : null}
      </div>
    </li>
  );
}

/** §7.2 V7's four states for the last thing the platform sent the coordinator. `RETURNED` is the
 *  one drawn in amber: it is the only one of the four where a delivery did NOT happen. */
const WAKEUP_WORD: Record<CoordinatorWakeups['state'], string> = {
  DELIVERED: 'delivered',
  QUEUED: 'queued',
  RETURNED: 'returned',
  NONE: 'none yet',
};

/**
 * The two rows the coordinator card gained (§7.2 V7, mock 2 ③): whether the platform's last word
 * reached this conversation, and how much of today's own initiative it has left.
 *
 * Presentational, like the card that hosts it — it is handed the payload's own two objects and
 * reports nothing back. Kept here rather than in `ProjectCoordinatorCard` because both facts belong
 * to this contract and move with it, and because the card is already the longest file on the page.
 */
export function CoordinatorProgressRows({
  wakeups,
  fuse,
  now = Date.now(),
}: {
  wakeups: CoordinatorWakeups;
  fuse: CoordinatorFuseUsage;
  now?: number;
}): JSX.Element {
  const word = WAKEUP_WORD[wakeups.state] ?? wakeups.state;
  const when = wakeups.at == null
    ? null
    : wakeups.state === 'DELIVERED'
      ? `last ${ago(wakeups.at, now)}`
      : ago(wakeups.at, now);
  // Bounded at the limit: a coordinator 31 turns into a 30 limit has a full bar, not one and a
  // tenth, and the numbers beside it are what say by how much it went over.
  const filled = fuse.limit != null && fuse.limit > 0
    ? Math.min(100, Math.round((fuse.selfStartedToday / fuse.limit) * 100))
    : null;
  return (
    <>
      <div className="project-coordinator-progress" aria-label="Wake-ups">
        <span className="project-coordinator-progress-label">Wake-ups</span>
        <span className="project-coordinator-progress-value">
          <span className={wakeups.state === 'RETURNED' ? 'is-returned' : 'is-carried'}>{word}</span>
          {when ? ` · ${when}` : null}
        </span>
      </div>
      <div className="project-coordinator-progress is-stacked" aria-label="Self-started today">
        <div className="project-coordinator-progress-line">
          <span className="project-coordinator-progress-label">Self-started today</span>
          <span className="project-coordinator-progress-value">
            {fuse.limit == null
              ? `${fuse.selfStartedToday} · no limit`
              : `${fuse.selfStartedToday} of ${fuse.limit}`}
            {fuse.paused ? <span className="is-paused">{' · paused'}</span> : null}
          </span>
        </div>
        {filled !== null ? (
          <div className="project-coordinator-meter">
            <i className={fuse.paused ? 'is-paused' : undefined} style={{ width: `${filled}%` }} />
          </div>
        ) : null}
      </div>
    </>
  );
}
