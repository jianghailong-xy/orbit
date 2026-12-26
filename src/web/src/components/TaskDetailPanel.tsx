import { usePanelWidth } from '../lib/usePanelWidth';
import { SidePanel } from './ui/SidePanel';
import { useSideFit } from '../lib/panelLayout';
import { rehypeReferenceGaps } from '../lib/markdownLinks';
import { useIsMobile } from '../lib/useMediaQuery';
import {
  ArrowRightOutlined,
  CheckOutlined,
  CloseOutlined,
  DeleteOutlined,
  EyeOutlined,
  FileMarkdownOutlined,
  GlobalOutlined,
  LeftOutlined,
  LinkOutlined,
  MoreOutlined,
  PlayCircleOutlined,
  PlusOutlined,
  ProjectOutlined,
  RedoOutlined,
  RightOutlined,
  RollbackOutlined,
  SafetyOutlined,
} from '@ant-design/icons';
import { MentionDeliveryNotes } from './MentionDeliveryNotes';
import { GaugeIcon } from './ScheduleCards';
import { WaitingOnYouTaskBadge } from './OwnerRequestCard';
import { TaskInputs } from './TaskInputs';
import { LandTaskStatus, landingBadge, landingIsLive } from './LandTaskStatus';
import { useMutation, useQuery, useQueryClient, type QueryClient } from '@tanstack/react-query';
import {
  ACCEPTANCE_END_MESSAGES,
  AgentProvider,
  ALL_ENGINES,
  ENGINE_CLI_NAMES,
  isEngine,
  taskFailureReason,
  t as englishT,
  taskStatusReasonText,
  type createTranslator,
  type PlainMessageKey,
  type RunnerModelCatalog,
  type TaskAcceptanceRound,
  startWhenWaitingLine,
} from '@orbit/shared';
import { Alert } from './ui/Alert';
import { Avatar } from './ui/Avatar';
import { Button } from './ui/Button';
import { Combobox } from './ui/Combobox';
import { Dialog } from './ui/Dialog';
import { Menu } from './ui/Menu';
import { Segmented } from './ui/Segmented';
import { Select } from './ui/Select';
import { Spinner } from './ui/Spinner';
import { Switch } from './ui/Switch';
import { Textarea } from './ui/Textarea';
import { Input } from './ui/Input';
import { Tooltip } from './ui/Tooltip';
import { Fragment, lazy, type MouseEvent as ReactMouseEvent, type ReactElement, type ReactNode, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { TaskAccountHoldNote, RelaxedRunNote } from './TaskAccountHold';
import { Link, useNavigate } from 'react-router-dom';
import Markdown from './Markdown';
import rehypeHighlight from 'rehype-highlight';
import remarkGfm from 'remark-gfm';
import { api, getShareLink, type ModelHintLevel, type ModelHintOption, type TaskRunRoute } from '../api';
import { copyText } from '../lib/clipboard';
import { webShowsEngine } from '../lib/runnerEngines';
import { mainBranchName } from '../lib/projectStart';
import { newRunRequestToken, runRequestResend } from '../lib/runRequestToken';
import { reportTaskRunConflict, type TaskRunConflictToast } from './TaskRunHandoffNotice';
import { taskRunEntry } from '../lib/taskRunHandoff';
import {
  defaultEngineOf,
  isLoginProvider,
  modelOptionsFor,
  providerEngines,
  sessionEngineOf,
  type ConfiguredProvider,
} from '../lib/workspaceDefaults';
import { currentProviderChoice, engineProviders, engineTitleFor, type ChoiceSources } from '../lib/sessionProviderChoices';
import { BrandMark } from './NewSessionProviderHero';
import { encodeId, routeId } from '../lib/idCodec';
import { revealOwnerConfirmationCard } from './DecisionRail';
import { supersessionNote, taskOutcomeChip } from '../lib/taskOutcome';
import { taskStartOwnedByCompletionDeclaration, type FilterableTask } from '../lib/taskFilters';
import type { ProjectTaskVerificationState } from '../lib/projectDependencyGraph';
import { meQuery, ownerConfirmationQuery, providersQuery, runnersQuery, sessionQuery } from '../lib/queries';
import { poolsAsProviders, providerPoolsQuery } from '../lib/providerPools';
import { sharedPoolAsProviderPool, sharedPoolsQuery } from '../lib/sharedPools';
import { taskPagePath, type TaskPage } from '../lib/taskPages';
import { useToast } from '../lib/toast';
import {
  applyTaskDependencyGraphExpansionLedger,
  buildDirectTaskDependencyGraph,
  reconcileTaskDependencyGraphRefresh,
  taskDependencyGraphStructureKey,
  taskDependencyGraphTruncationState,
  type TaskDependencyBranchAggregate,
  type TaskDependencyGraphExpansionLedgerEntry,
  type TaskDependencyGraphExpansionResponse,
  type TaskDependencyGraphNodesResponse,
  type TaskDependencyGraphResponse,
} from '../lib/taskDependencyGraph';
import {
  isTaskRunGoing,
  sessionReleasedOf,
  sessionRunStateOf,
  sessionWaitingOnOf,
  type SessionRunState,
} from '../lib/sessionState';
import { QUEUED_LABEL } from '../lib/runnerSlots';
import { sessionDisplayState, sessionDisplayText, sessionMarks, sessionReleasedByFailure } from '../lib/sessionDisplay';
import { SessionMarkChips } from './SessionStateDisplay';
import { refreshTaskScheduleViews, scheduledStart } from '../lib/taskSchedule';
import { renderSegments, useLocale } from '../lib/locale';
import { dateLocales, spanWords } from '../lib/timeWords';
import { MD, MarkdownImage, MarkdownLink, transcriptUrlTransform } from './Transcript';
import { ModelOptionName } from './ModelOptionName';
import { TaskAttributionNotice } from './TaskAttributionCard';
import { TaskDependencyList } from './TaskDependencyList';
import { TaskScheduleEditor, type WriteToast } from './TaskScheduleEditor';
import { TaskAcceptance } from '../pages/TaskDetailPage';
import { ShareModal, shareLinkQueryKey } from './ShareModal';
import { TaskFollowedBy } from './WatchRelations';
import { WatchEditorModal } from './WatchEditor';
import { LazyBoundary } from './ErrorBoundary';
import { refreshOwnerConfirmationViews, sendOwnerDecision } from './OwnerConfirmationCard';
import { useMachineName } from '../lib/managedRunner';
import { taskDocumentReach, taskGraphReach, type SessionReachDeclaration } from '../lib/sessionReach';

type TranslateFn = ReturnType<typeof createTranslator>['t'];

// Graph rendering pulls in React Flow + dagre. Keep that weight out of the initial task-list
// bundle; it is fetched only when someone opens a task with dependencies and selects Graph.
const LazyTaskDependencyGraph = lazy(async () => {
  const module = await import('./TaskDependencyGraph');
  return { default: module.TaskDependencyGraph };
});

// The detail panel's width is drag-resizable; persist the choice so it sticks across reloads.
// Until the user resizes, width stays null and the CSS clamp (responsive default) wins.
const TDP_WIDTH_KEY = 'orbit.taskDetailWidth';
const TDP_WIDTH_MIN = 440;
const TDP_WIDTH_MAX = 1000;
const TDP_WIDTH_DEFAULT = 600;

// A run's outcome badge is independent of whether its session is Open, Completed or in Trash.
// Exported for the public task page's Runs, which says it in the same words. Labels are catalog keys.
export const SESSION_STATE_META: Record<SessionRunState, { label: PlainMessageKey; tone: string }> = {
  // This badge is keyed on run state alone and has no queued-gate fields to read, so it says
  // the state rather than guessing at a cause. Capacity is named where it is known (see
  // queuedLabel), not here.
  QUEUED: { label: 'settings.runnerUpdatingQueued', tone: 'muted' },
  RUNNING: { label: 'common.running', tone: 'blue' },
  SUCCEEDED: { label: 'sessions.displayFinished', tone: 'green' },
  FAILED: { label: 'common.statusFailed', tone: 'red' },
  AWAITING_INPUT: { label: 'sessions.displayAwaitingReply', tone: 'amber' },
  INTERRUPTED: { label: 'sessions.displayInterrupted', tone: 'muted' },
  ENDED: { label: 'sessions.displayEnded', tone: 'muted' },
};

// The run's badge reads the same run state as the session header; a queued run the server says is on hold
// (`waitingOn` HOLD) wears the header's word for it.
export const sessionStatusMeta = (session: any, t: TranslateFn = englishT) => {
  // With the facts, the badge says the state from `phase` alone (lib/sessionDisplay): blue while it runs, muted
  // otherwise. The run's marks are drawn beside it. What follows is the reading for an older control plane.
  const shown = sessionDisplayState(session, t);
  if (shown) return { label: shown.word, tone: shown.phase === 'RUNNING' ? 'blue' : 'muted' };
  const state = sessionRunStateOf(session);
  if (state === 'QUEUED' && sessionWaitingOnOf(session) === 'HOLD' && !session.queuedReason) {
    return { label: t('sessions.displayOnHold'), tone: SESSION_STATE_META.QUEUED.tone };
  }
  const meta = SESSION_STATE_META[state];
  return { label: t(meta.label), tone: meta.tone };
};

const fmt = (d?: string | null, locales: string[] = []): string =>
  d
    ? new Date(d).toLocaleString(locales, {
        month: 'short',
        day: 'numeric',
        hour: 'numeric',
        minute: '2-digit',
      })
    : '—';

const initial = (name?: string | null): string => (name ?? '?').trim().charAt(0).toUpperCase();

/** How long something has been going, from `fromIso` to `now`: `<1m`, `7m`, `1h 12m`. */
export function elapsedLabel(fromIso: string | null | undefined, now: number, t: TranslateFn = englishT): string | null {
  if (!fromIso) return null;
  const minutes = Math.floor((now - new Date(fromIso).getTime()) / 60_000);
  if (!Number.isFinite(minutes) || minutes < 0) return null;
  if (minutes < 1) return t('projects.taskElapsedUnderMinute', { sign: '<' });
  if (minutes < 60) return spanWords(`${minutes}m`, t);
  const hours = Math.floor(minutes / 60);
  return spanWords(minutes % 60 ? `${hours}h ${minutes % 60}m` : `${hours}h`, t);
}

/** Which first block the task run sidebar draws (docs/task-run-sidebar-design.md); null draws none. */
export type CompactTaskState = 'FAILED' | 'RUNNING' | 'NEEDS_YOU' | 'DONE';

export function compactTaskState({ status, needsYou, running }: { status: string; needsYou: boolean; running: boolean }): CompactTaskState | null {
  if (status === 'DONE') return 'DONE';
  if (status === 'FAILED') return 'FAILED';
  if (needsYou) return 'NEEDS_YOU';
  if (running) return 'RUNNING';
  return null;
}

/** One row of the sidebar's Done means checklist: ✓ passed, ✕ failed, ○ not settled yet. */
export interface DoneMeansRow {
  key: string;
  text: string;
  code: boolean;
  mark: 'passed' | 'failed' | 'pending';
}

/**
 * Done means as a checklist: the acceptance command, judged by the newest round Orbit ran, then each
 * criterion of the text (its list items, or the text as one row), ticked once the task is accepted.
 * No record says which line of a text criterion holds, so a line is never crossed out on its own.
 */
export function doneMeansChecklist({
  criteria,
  command,
  round,
  status,
  evidenceDecision,
}: {
  criteria: string | null;
  command: string | null;
  round: Pick<TaskAcceptanceRound, 'exitCode' | 'expectedExitCode' | 'endReason'> | null;
  status: string;
  evidenceDecision: string | null;
}): DoneMeansRow[] {
  const rows: DoneMeansRow[] = [];
  if (command) {
    rows.push({
      key: 'command',
      text: command,
      code: true,
      mark: !round || (round.endReason && round.endReason !== 'exited')
        ? 'pending' : round.exitCode === round.expectedExitCode ? 'passed' : 'failed',
    });
  }
  const settled = status === 'DONE' || evidenceDecision === 'CONFIRM';
  const text = criteria?.trim() ?? '';
  const items = text.split('\n').map((line) => line.trim()).filter((line) => /^([-*•]|\d+[.)])\s+/.test(line));
  const lines = items.length >= 1 ? items.map((line) => line.replace(/^([-*•]|\d+[.)])\s+/, '')) : text ? [text.replace(/\s+/g, ' ')] : [];
  lines.forEach((line, i) => rows.push({ key: `criterion-${i}`, text: line, code: false, mark: settled ? 'passed' : 'pending' }));
  return rows;
}

/** A criterion line with its `code` spans drawn as code, as the Markdown it was written in would. */
function inlineCode(text: string): ReactNode {
  const parts = text.split(/\x60([^\x60]+)\x60/); // \x60: a backtick
  return parts.length === 1 ? text : parts.map((part, i) => (i % 2 === 1 ? <code key={i}>{part}</code> : part));
}

const shortDay = (d?: string | null, locales: string[] = []): string | null =>
  d ? new Date(d).toLocaleDateString(locales, { month: 'short', day: 'numeric' }) : null;

const clock = (d?: string | null, locales: string[] = []): string =>
  d ? new Date(d).toLocaleTimeString(locales, { hour: 'numeric', minute: '2-digit' }) : '—';

/** A comment's first line, for the line the Failed block quotes. */
const firstLine = (body?: string | null): string => {
  const line = (body ?? '').split('\n').map((l) => l.trim()).find(Boolean) ?? '';
  return line.length > 160 ? `${line.slice(0, 157)}…` : line;
};

/**
 * The plan in one sentence, beside the graph that shows it: whether anything still blocks the task
 * (only when the blocked notice above it is not already saying so), and which open task waits on it.
 */
export function planSentence({
  dependsOn,
  dependedOnBy,
  blocked,
}: {
  dependsOn: ReadonlyArray<{ dependsOnTask: { status: string } }>;
  dependedOnBy: ReadonlyArray<{ task: { title: string; status: string } }>;
  blocked: boolean;
}, t: TranslateFn = englishT): string {
  const parts: string[] = [];
  if (!blocked) {
    if (dependsOn.length === 0) parts.push(t('projects.taskPlanNothingBlocks'));
    else if (dependsOn.length === 1) parts.push(t('projects.taskPlanPrerequisiteDone'));
    else parts.push(t('projects.taskPlanPrerequisitesDone', { count: dependsOn.length }));
  }
  const waiting = dependedOnBy.filter((d) => !['DONE', 'CANCELLED'].includes(d.task.status));
  if (waiting.length === 1) parts.push(t('projects.taskPlanWaits', { title: waiting[0].task.title }));
  else if (waiting.length > 1) parts.push(t('projects.taskPlanWaitMore', { title: waiting[0].task.title, count: String(waiting.length - 1) }));
  return parts.join(' ');
}

/** One version of a task's completion evidence, as `GET /tasks/:id/evidence` lists it. */
export interface TaskEvidenceRevision {
  revision: string;
  submittedAt: string;
  evidence?: {
    claim?: string;
    gaps?: string[];
    checks?: Array<{ kind: string; ref: string; command?: string; succeeded?: boolean }>;
  } | null;
  decision?: {
    decision: 'CONFIRM' | 'SEND_BACK' | string;
    note?: string | null;
    decidedAt: string;
    decidedByType: 'USER' | 'AGENT' | string;
  } | null;
  /** What each of `checks` cites, index for index; `label` is that row in words. */
  citations?: Array<{ label?: string | null }> | null;
}

/** The evidence card's chip: its decision, or that none has been made yet. */
export function evidenceOutcome(row: TaskEvidenceRevision, t: TranslateFn = englishT): { label: string; tone: 'green' | 'amber' | 'muted' } {
  if (row.decision?.decision === 'CONFIRM') return { label: t('projects.taskEvidenceAccepted'), tone: 'green' };
  if (row.decision?.decision === 'SEND_BACK') return { label: t('projects.taskEvidenceSentBack'), tone: 'amber' };
  return { label: t('projects.taskEvidenceAwaiting'), tone: 'muted' };
}

/** The line beside the chip: which version, and who decided it when, or when it was submitted. */
export function evidenceMeta(row: TaskEvidenceRevision, when: (iso?: string | null) => string, t: TranslateFn = englishT): string {
  const decision = row.decision;
  if (!decision) return t('projects.taskEvidenceMetaSubmitted', { revision: row.revision, time: when(row.submittedAt) });
  const byYou = decision.decidedByType === 'USER';
  const key = decision.decision === 'CONFIRM'
    ? (byYou ? 'projects.taskEvidenceMetaAcceptedYou' : 'projects.taskEvidenceMetaAcceptedAgent')
    : (byYou ? 'projects.taskEvidenceMetaSentBackYou' : 'projects.taskEvidenceMetaSentBackAgent');
  return t(key, { revision: row.revision, time: when(decision.decidedAt) });
}

/** One cited check, in words: the command a tool call ran, else the server's label for the row it cites, else the
 *  kind and its reference. */
export function evidenceCheckText(
  check: { kind: string; ref: string; command?: string }, t: TranslateFn = englishT, label?: string | null,
): string {
  if (check.kind === 'TOOL_CALL' && check.command?.trim()) return check.command.trim();
  if (label?.trim()) return label.trim();
  if (check.kind === 'TOOL_CALL') return t('projects.taskEvidenceToolCall', { ref: check.ref });
  if (check.kind === 'COMMIT') return t('projects.taskEvidenceCommit', { ref: check.ref.slice(0, 9) });
  if (check.kind === 'ARTIFACT') return t('projects.taskEvidenceArtifact', { ref: check.ref });
  if (check.kind === 'FILE') return t('projects.taskEvidenceFile', { ref: check.ref });
  return `${check.kind} ${check.ref}`;
}

/** How much of the evidence card is drawn before Show more. */
const EVIDENCE_FOLD = { checks: 5, gaps: 2, claimChars: 200, claimLines: 4, gapChars: 130 };

/** Whether the evidence card folds. Decided from the text, as the native clients do. */
export function evidenceFolds(row: TaskEvidenceRevision): boolean {
  const claim = row.evidence?.claim?.trim() ?? '';
  const gaps = row.evidence?.gaps ?? [];
  return claim.length > EVIDENCE_FOLD.claimChars
    || claim.split('\n').length > EVIDENCE_FOLD.claimLines
    || (row.evidence?.checks ?? []).some((check, i) => !evidenceCheckShown(check, i, false))
    || gaps.length > EVIDENCE_FOLD.gaps
    || gaps.some((gap) => gap.length > EVIDENCE_FOLD.gapChars);
}

/** Folded, the first checks are drawn, and every failed one. */
export function evidenceCheckShown(check: { succeeded?: boolean }, index: number, open: boolean): boolean {
  return open || index < EVIDENCE_FOLD.checks || check.succeeded === false;
}

/** The signed-in address of a task — what Copy link hands its owner, never the public one. */
export const taskAppUrl = (taskId: string): string => `${window.location.origin}/tasks/${encodeId(taskId)}`;

/** How many runs the Markdown lists one by one before it only counts the rest. */
const MARKDOWN_RUNS = 10;

/**
 * The task as Markdown, for pasting into a chat or a PR (docs/share-links-design.md §8, Copy as
 * Markdown): its title, how it stands and how that is judged, what settles it, its dependencies,
 * its runs in brief, and the signed-in link back to it — in the words this panel uses. It is the
 * owner's own read, for the owner's own use: nothing is made public by copying it.
 */
export function taskMarkdown(task: any, link: string, t: TranslateFn = englishT, locales: string[] = []): string {
  const judgedKey = COMPLETION_CRITERION_CHIP[task.completionCriterion ?? ''];
  const judged = judgedKey && t(judgedKey);
  const status = [taskOutcomeChip(task, t).label, judged?.replace(' · ', ' ')].filter(Boolean).join(' · ');
  const supersession = supersessionNote(task, t);
  const out = [`# ${task.title}`, '', t('projects.taskMdStatus', { status })];
  if (supersession) out.push(t('projects.taskMdOutcome', { outcome: supersession }));
  out.push(
    t('projects.taskMdLink', { link }),
    '',
    `## ${t('projects.taskAcceptanceTitle')}`,
    '',
    task.acceptanceCriteria?.trim() || t('projects.taskAcceptanceEmpty'),
  );
  if (task.acceptanceCommand && task.acceptanceExpectedExitCode != null) {
    out.push('', t('projects.taskMdCommand', { command: task.acceptanceCommand, code: String(task.acceptanceExpectedExitCode) }));
  }

  const needs: any[] = (task.dependsOn ?? []).map((d: any) => d.dependsOnTask).filter(Boolean);
  const unblocks: any[] = (task.dependedOnBy ?? []).map((d: any) => d.task).filter(Boolean);
  out.push('', `## ${t('sessions.approvalDagDependencies')}`, '');
  if (needs.length + unblocks.length === 0) out.push(t('projects.taskNoDependencies'));
  for (const need of needs) out.push(`- ${t('projects.taskMdNeeds', { title: need.title, status: taskOutcomeChip(need, t).label })}`);
  for (const next of unblocks) out.push(`- ${t('projects.taskMdUnblocks', { title: next.title, status: taskOutcomeChip(next, t).label })}`);

  // Newest first, as the panel lists them; one in the Trash is not a run anybody should be sent to.
  const runs: any[] = (task.sessions ?? []).filter((s: any) => s.deletedAt == null);
  out.push('', `## ${t('projects.taskRuns')}`, '');
  if (runs.length === 0) out.push(t('projects.taskNoRuns'));
  else out.push(t('projects.taskMdRuns', { count: runs.length }), '');
  for (const s of runs.slice(0, MARKDOWN_RUNS)) {
    // With the facts, the state word and the run's marks, " · " between them (lib/sessionDisplay).
    const runLabel = sessionDisplayText(s, t) ?? sessionStatusMeta(s, t).label;
    out.push(`- ${runLabel} · ${fmt(s.createdAt, locales)}${s.workspace?.name ? ` · ${s.workspace.name}` : ''}`);
  }
  if (runs.length > MARKDOWN_RUNS) out.push(`- ${t('projects.taskMdEarlier', { count: String(runs.length - MARKDOWN_RUNS) })}`);
  return `${out.join('\n')}\n`;
}

const escapeRegExp = (s: string): string => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

// rehype plugin: after the comment markdown is parsed, wrap each standalone
// `@<owned workspace name>` in a text node with a `.tdp-mention` chip. Skips code/pre
// so mentions inside code spans stay literal. `names` is sorted longest-first so
// "@Bot2" wins over "@Bot"; the trailing `(?![\w])` blocks substrings.
const rehypeMentions = (names: string[]) => () => (tree: any) => {
  if (!names.length) return;
  const re = new RegExp(`@(?:${names.map(escapeRegExp).join('|')})(?![\\w])`, 'g');
  const splitText = (value: string): any[] => {
    re.lastIndex = 0;
    const out: any[] = [];
    let last = 0;
    let m: RegExpExecArray | null;
    while ((m = re.exec(value)) !== null) {
      if (m.index > last) out.push({ type: 'text', value: value.slice(last, m.index) });
      out.push({
        type: 'element',
        tagName: 'span',
        properties: { className: ['tdp-mention'] },
        children: [{ type: 'text', value: m[0] }],
      });
      last = m.index + m[0].length;
    }
    if (last < value.length) out.push({ type: 'text', value: value.slice(last) });
    return out.length ? out : [{ type: 'text', value }];
  };
  const walk = (node: any) => {
    if (!Array.isArray(node.children)) return;
    const next: any[] = [];
    for (const child of node.children) {
      if (child.type === 'text') {
        next.push(...splitText(child.value));
      } else {
        if (child.type === 'element' && child.tagName !== 'code' && child.tagName !== 'pre') {
          walk(child);
        }
        next.push(child);
      }
    }
    node.children = next;
  };
  walk(tree);
};

/**
 * What a gate row's header button says instead of Run now, and what its hover hint says per state.
 *
 * The label is ONE statement for every state, because that statement is what the button cannot do:
 * this row has no work of its own, so nothing here starts a run and nothing here can be pressed.
 * It used to be the verifier state, which read as a document the reader was being asked to fetch —
 * "Missing verifier", with a hint telling them to create a verification task, an act no client in
 * this repo can perform. What the check is doing is a fact about the check, and it is said where
 * the check itself is shown: the card below the header.
 *
 * The hints keep that fact, and none of them asks for something the reader cannot do.
 */
export const GATE_ACTION_LABEL = englishT('projects.taskGateAction');

/** As catalog keys. */
export const VERIFICATION_SUBJECT_HINT = {
  MISSING: 'projects.taskGateMissing',
  PENDING: 'projects.taskGatePending',
  RUNNING: 'projects.taskGateRunning',
  BLOCKED: 'projects.taskGateBlocked',
  FAILED: 'projects.taskGateFailed',
  PASSED: 'projects.taskGatePassed',
} as const satisfies Record<ProjectTaskVerificationState, PlainMessageKey>;

/**
 * A DONE subject never reads as still waiting: its passed verifier, a newer one that has not
 * reported yet, or an API too old to send the state all read as passed. A missing, failed, blocked
 * or running verifier still says what it is doing. A state this bundle does not know gets the
 * generic wording.
 */
function verificationSubjectAction(
  status?: string | null,
  verificationState?: ProjectTaskVerificationState | null,
  t: TranslateFn = englishT,
): { label: string; hint: string } {
  const label = t('projects.taskGateAction');
  const passedAndDone = status === 'DONE'
    && (verificationState == null || verificationState === 'PASSED' || verificationState === 'PENDING');
  // A gate row whose check has passed and which is over: it is not waiting for anything any more.
  if (passedAndDone) return { label, hint: t('projects.taskGateDone') };
  return { label, hint: t(VERIFICATION_SUBJECT_HINT[verificationState ?? 'PENDING'] ?? VERIFICATION_SUBJECT_HINT.PENDING) };
}

/**
 * What settles this row, as one chip under its title — the panel's answer to "and who decides
 * whether this is done?", which the row's own status and badges never said.
 *
 * A gate row (see `taskStartOwnedByCompletionDeclaration`) says the thing that is true of it and
 * was nowhere on the page: it has no work of its own, so no run of it can settle it.
 */
export const GATE_CHIP = englishT('projects.taskGateChip');

/**
 * The judgment each completion criterion declares, in the words the chip uses. Keyed on the
 * criterion because that is what the criterion is for: it says who settles the task, which is a
 * different question from whether the task has work to do (`completionPolicy`).
 *
 * A row that declares no criterion gets no chip rather than an invented one: every write door
 * requires an explicit criterion, so those are rows from before that rule, and naming a method
 * nobody declared would be the same kind of guess this panel is being fixed for. As catalog keys.
 */
export const COMPLETION_CRITERION_CHIP: Record<string, PlainMessageKey> = {
  EXECUTABLE: 'sessions.approvalBatchJudgedCommand',
  VERIFICATION: 'sessions.approvalBatchJudgedCheck',
  EVIDENCE_JUDGMENT: 'sessions.approvalBatchJudgedEvidence',
  OWNER_CONFIRMED: 'sessions.approvalBatchJudgedOwner',
};

/** The chip under a row's title, or null on a row that declares no judgment method. */
export function judgmentChip(task: FilterableTask, t: TranslateFn = englishT): { icon: 'gate' | 'judged'; text: string } | null {
  if (taskStartOwnedByCompletionDeclaration(task)) return { icon: 'gate', text: t('projects.taskGateChip') };
  const key = COMPLETION_CRITERION_CHIP[task.completionCriterion ?? ''];
  return key ? { icon: 'judged', text: t(key) } : null;
}

/** The check that settles a row, as the detail read returns it (the same current check the lanes use). */
export interface TaskVerifierRow {
  id: string;
  title: string;
  status: string;
  verdict?: string | null;
}

/**
 * The check's own state in the card's three words. A verdict is the conclusion; a check that has
 * not written one yet reads Open whatever its run is doing, because that is the only thing its
 * reader needs from this badge — whether a conclusion exists.
 */
export function verifierOutcome(
  verifier: TaskVerifierRow,
  t: TranslateFn = englishT,
): { label: string; tone: 'muted' | 'green' | 'red' } {
  if (verifier.verdict === 'PASS') return { label: t('projects.taskVerifierPass'), tone: 'green' };
  if (verifier.verdict === 'FAIL' || verifier.verdict === 'INCONCLUSIVE') {
    return { label: t('projects.taskVerifierFail'), tone: 'red' };
  }
  return { label: t('common.statusOpen'), tone: 'muted' };
}

/** The card heading, and the empty state a row with no check left reads — the same sentence its
 *  header hint carries, so the two cannot send a reader to different places. */
export const VERIFIER_CARD_HEADING = englishT('projects.taskVerifierHeading');
export const VERIFIER_CARD_EMPTY = englishT(VERIFICATION_SUBJECT_HINT.MISSING);
/** How the card gets into the check task — the entry that did not exist at all before. */
export const VERIFIER_CARD_ENTRY = englishT('projects.taskVerifierView');

/**
 * The header's way back from a status already written — the move the project page offers, on the
 * row that has a status of its own.
 *
 * Offered on the three statuses that mean the work has STOPPED, and nowhere else: an open task is
 * already open, and the verb there would be a second name for a state it is in. What the question
 * explains is the half a reader cannot see from the button — reopening does not file a new attempt,
 * it takes THIS one back — and, on a row carrying a supersession, the fact that this is also what
 * makes it runnable again: Run refuses a replaced attempt while the record stands (§13.6 SU6).
 *
 * The write is one PATCH carrying `{status: OPEN}` together with both retirement fields as null,
 * which is what `TasksService.update`'s SU4 guard asks for: it refuses a status write on a retired
 * row that names neither. The same three fields are spelled again at the other doors
 * (`src/runner-go/task_reopen.go` for MCP and the CLI, `OrbitKit`'s `TaskReopen.request` for the
 * native client), because they are three transports onto one server rule rather than three rules.
 */
export const REOPENABLE_STATUSES: readonly string[] = ['DONE', 'CANCELLED', 'FAILED'];
export const REOPEN_ACTION_LABEL = englishT('projects.taskReopenAction');
export const REOPEN_MODAL_TITLE = englishT('projects.taskReopenTitle');
export const REOPEN_MODAL_OK = englishT('sessions.ownerRequestReopen');
export const REOPEN_RECORDED = englishT('projects.taskReopenRecorded');
/** Under the project line when that project was cancelled: its tasks do not start (any door). */
export const PROJECT_CANCELLED_NOTE = englishT('projects.taskProjectCancelledNote');

export const REOPEN_MODAL_BODY = englishT('projects.taskReopenExplain');
export const REOPEN_MODAL_PROJECT = englishT('projects.taskReopenProject');
export const REOPEN_MODAL_RETIRED = englishT('projects.taskReopenRetired');

/**
 * What the question says, in order, for the row it is asked about. Two sentences are conditional
 * because two facts are: a task filed under a project is the one whose reopening can take that
 * project out of DONE, and a row carrying a retirement is the one whose reopening has to clear a
 * record before it can run again. `strong` marks the second — it is the sentence that is the reason
 * the reader is here, not context around it.
 */
export function reopenParagraphs(
  task: { projectId?: string | null; terminalReason?: string | null } | null | undefined,
  t: TranslateFn = englishT,
): Array<{ text: string; strong: boolean }> {
  const out = [{ text: t('projects.taskReopenExplain'), strong: false }];
  if (task?.projectId) out.push({ text: t('projects.taskReopenProject'), strong: false });
  if (task?.terminalReason != null) out.push({ text: t('projects.taskReopenRetired'), strong: true });
  return out;
}

/**
 * The write itself, as an options object, for the reason `runNowMutationOptions` gives: everything
 * here happens after the server answers, behind a button no static render can press.
 *
 * The project is refreshed beside the task because its status is a projection of the work under it:
 * reopening a task that serves one of its criteria takes the project out of DONE, and whatever is
 * drawing that status has to read again.
 */
export function reopenMutationOptions(
  qc: QueryClient,
  message: WriteToast,
  taskId: string,
  projectId: string | null | undefined,
  reopened: () => void,
  t: TranslateFn = englishT,
) {
  return {
    mutationFn: () =>
      api(`/tasks/${taskId}`, {
        method: 'PATCH',
        body: { status: 'OPEN', supersededByTaskId: null, terminalReason: null },
      }),
    onSuccess: () => {
      reopened();
      message.success(t('projects.taskReopenRecorded'));
      qc.invalidateQueries({ queryKey: ['task', taskId] });
      qc.invalidateQueries({ queryKey: ['tasks'] });
      if (projectId) qc.invalidateQueries({ queryKey: ['project', projectId] });
    },
  };
}

/** The statuses an OWNER_CONFIRMED task can still be confirmed from: the door's own two. */
export const OWNER_CONFIRMABLE_STATUSES: readonly string[] = ['OPEN', 'IN_PROGRESS'];

/** Whether this task is settled by its owner's own confirmation rather than by a run or a verdict. */
export function ownerConfirmedTask(
  task: { completionCriterion?: string | null } | null | undefined,
): boolean {
  return task?.completionCriterion === 'OWNER_CONFIRMED';
}

/**
 * What the header's Run now button says on hover, in the order the reasons matter.
 *
 * The first three are the existing gates and are unchanged: each one is a reason the button is
 * also DISABLED, so the tooltip is the only place the reader is told why. They come first because
 * a schedule is irrelevant to a task that cannot start at all.
 *
 * The fourth is not a gate — the task can run, and running it is exactly what the button does. It
 * is here because doing so is destructive in a way the label alone does not admit: the server
 * consumes `runAt` on the first accepted run, so a reader who presses Run now to "see it work"
 * loses the appointment they set. Saying so is cheaper than a confirmation dialog, and it is the
 * same sentence the Start at editor carries, so the two cannot disagree.
 *
 * The fifth is not a gate either: it is the task this button is the only start for. Auto-run never
 * picks up an OPEN task in no project that has no prerequisites — the dependency sweep wants a
 * prerequisite, the independent release a project (independent-task-release.pg.spec.ts (11)) — so
 * it looks ready and waits until somebody presses this. After the schedule, because a schedule does
 * start it by itself.
 *
 * '' means no tooltip at all — the Tooltip renders nothing for empty content, which is right for an
 * unscheduled task with nothing standing in its way.
 *
 * Pure and exported: the hint lives inside a Tooltip, which a static render reduces to an
 * `aria-describedby` pointing at markup that does not exist until the pointer arrives.
 */
export function runNowHint({
  completionOwned,
  status,
  verificationState,
  blocked,
  dependencyState,
  canExecute,
  running,
  scheduledLocal,
  projectId,
  prerequisites,
}: {
  /** This row is owned by a check or an aggregate and has no task_start work of its own. */
  completionOwned?: boolean;
  /** On such a row, which sentence it gets — see `verificationSubjectAction`; on any other, an OPEN
   *  task is one that may be waiting for this press. */
  status?: string | null;
  verificationState?: ProjectTaskVerificationState | null;
  blocked: boolean;
  dependencyState?: string | null;
  canExecute: boolean;
  running: boolean;
  /** The scheduled start in the viewer's own wall clock, absent on an unscheduled task. */
  scheduledLocal?: string | null;
  /** The project the task is filed under; null or absent for a task in no project. */
  projectId?: string | null;
  /** How many prerequisites the task has, satisfied or not. */
  prerequisites?: number;
}, t: TranslateFn = englishT): string {
  if (completionOwned) return verificationSubjectAction(status, verificationState, t).hint;
  if (blocked) {
    return dependencyState === 'BLOCKED_FAILED'
      ? t('projects.taskHintPrerequisiteCancelled')
      : t('projects.taskHintWaiting');
  }
  if (!canExecute) return t('projects.taskHintAssign');
  if (running) return t('projects.taskHintRunning');
  if (scheduledLocal) return t('projects.taskHintScheduled', { time: scheduledLocal });
  if (status === 'OPEN' && !projectId && prerequisites === 0) {
    return t('projects.taskHintNothingStarts');
  }
  return '';
}

/** The detail panel's Run now variables: nothing but the name of the press that submitted it. */
export interface RunNowVars {
  triggerId: string;
}

/**
 * "Run now": tell the task's responsible workspace to start (or continue) a session on it, as
 * options a `useMutation` — or a test's `MutationObserver` — can be handed directly.
 *
 * The backend validates assignee + runner. A run that is accepted also CONSUMES any scheduled
 * start — the server sets `runAt` back to NULL, one-shot by construction — so this refreshes the
 * task's project as well as the task views. Without that a Project row goes on advertising a start
 * that has already been spent.
 *
 * Nothing at all is refreshed when the run is refused: the schedule never moved, and a row
 * redrawn as though it had is the one report that would be wrong. The refresh is RETURNED from
 * `onSuccess`, so the button stays in its loading state until those views have caught up rather
 * than re-enabling itself over the schedule the run just spent.
 *
 * Built as a function for the same reason the schedule's own writes are: everything here happens
 * after the server answers, behind a button no static render can press.
 */
export function runNowMutationOptions(
  qc: QueryClient,
  message: WriteToast & TaskRunConflictToast,
  taskId: string,
  projectId?: string | null,
  t: TranslateFn = englishT,
) {
  return {
    // A press whose ANSWER was lost is resent under the same name — see `runRequestResend`.
    ...runRequestResend,
    // `triggerId` arrives as a VARIABLE, drawn at the click that submitted it: every resend below
    // this line — the 401 refresh-and-retry, a mutation retry — reuses it and is one request, and
    // the next click draws a new one and is a second run. See `newRunRequestToken`.
    mutationFn: ({ triggerId }: RunNowVars) =>
      api(`/tasks/${taskId}/execute`, { method: 'POST', body: { triggerId } }),
    onSuccess: () => {
      message.success(t('projects.taskTriggered'));
      return refreshTaskScheduleViews(qc, taskId, projectId);
    },
    // The task moved on between this panel's fetch and the press. The refusal names the run that
    // has it, so it is reported as that run rather than as the server's sentence about claims.
    onError: (e: Error) => reportTaskRunConflict(message, e, t),
  };
}

/**
 * Smart model selection in the panel (docs/model-routing-design.md §9): the tier suggested for the
 * task, and what each run was routed to and why. A tier is named here only by the work it is for —
 * which model and effort it runs as is the server's answer (`modelHintOptions`), so no tier table
 * is kept on this side.
 */
export const MODEL_HINT_LEVELS: readonly ModelHintLevel[] = ['S', 'M', 'L', 'XL'];
export const NO_SUGGESTION = englishT('projects.taskHintNone');
export const NO_SUGGESTION_DETAIL = englishT('projects.taskHintNoneDetail');
/** As catalog keys. */
export const MODEL_HINT_DETAIL = {
  S: 'projects.taskHintS',
  M: 'projects.taskHintM',
  L: 'projects.taskHintL',
  XL: 'projects.taskHintXL',
} as const satisfies Record<ModelHintLevel, PlainMessageKey>;
/** The Model field's placeholder while the assignee picks a model per task run. */
export const SMART_SELECTION_PLACEHOLDER = englishT('projects.taskSmartSelection');
/** How the Why of a run that a failure moved up a tier ends. */
export const USAGE_LIMIT_NOTE = englishT('projects.taskRouteUsageLimit');

/** A tier as the Suggested picker names it — `M · Sonnet 5.5 · medium` — or the bare tier where the
 *  server could not resolve it to a model. */
export function modelHintLabel(level: ModelHintLevel, options?: ModelHintOption[] | null): string {
  const option = options?.find((o) => o.level === level);
  return [level, option?.label, option?.effort].filter(Boolean).join(' · ');
}

/** A model id as a runner's catalogue names it (`claude-opus-5-5` reads "Opus 5.5"), else the id. */
export function catalogModelLabel(
  model: string,
  runners?: Array<{ modelCatalog?: RunnerModelCatalog | null }> | null,
): string {
  for (const runner of runners ?? []) {
    for (const rows of Object.values(runner.modelCatalog ?? {})) {
      const label = rows?.find((row) => row.value === model)?.label;
      if (label) return label;
    }
  }
  return model;
}

/** A routed run's tier tag: `✦ M`, and `✦ L ↑` when the run before it failed and moved it up. */
export const routeTierTag = (route: TaskRunRoute): string =>
  `✦ ${route.level}${route.escalated ? ' ↑' : ''}`;

/** The Why's last line: the policy that decided, and when — from the decision itself. */
export const routeWhyFooter = (route: TaskRunRoute, t: TranslateFn = englishT, locales: string[] = []): string =>
  [
    t('projects.taskRoutePolicy', { version: String(route.policyVersion) }),
    t('projects.taskRouteDecided', { time: fmt(route.decidedAt, locales) }),
    ...(route.escalated ? [t('projects.taskRouteUsageLimit')] : []),
  ].join(' · ');

/** One row of the Suggested picker: '' is No suggestion. */
interface ModelHintPick {
  value: '' | ModelHintLevel;
  label: string;
  detail: string;
}

// The list row passed in for an instant header render before /tasks/:id resolves.
export interface TaskSummary {
  id: string;
  title: string;
  status: string;
  creatorName?: string | null;
  assignee?: { id: string; name: string } | null;
  createdAt?: string;
  dueDate?: string | null;
}

/** What the task's next fresh run starts on, as the server resolves it for dispatch (apiserver
 *  workspaces/start-anchor.ts TaskRunsWith, on the task payload). */
interface TaskRunsWith {
  engine: string | null;
  provider: string | null;
  providerBuiltin: boolean;
  model?: string | null;
  source: 'TASK_PIN' | 'PROJECT_COORDINATOR' | 'WORKSPACE' | 'DEFAULT';
  anchorSessionId: string | null;
  refusal: string | null;
}

interface WorkspaceRow {
  id: string;
  name: string;
  runnerId?: string | null;
  antigravityKeyAvailableByRunner?: Record<string, boolean>;
  /** What a task with no pin of its own inherits: the engine and the provider its project last ran
   *  (workspace-provider.ts). `provider` is the deprecated alias of `lastProvider`. */
  lastEngine?: string | null;
  lastProvider?: string | null;
  provider?: string | null;
  /** Smart model selection: its task runs get a model and effort picked per run. */
  modelRouting?: boolean;
}

/** A run row: a link to its session, or — for the conversation the panel is docked beside — the same row, not a link. */
function SessionRowLink({ here, to, className, children }: { here: boolean; to: string; className: string; children: ReactNode }) {
  if (here) return <div className={`${className} is-here`} aria-current="page">{children}</div>;
  return <Link to={to} className={className}>{children}</Link>;
}

export function TaskDetailPanel({
  taskId,
  summary,
  onOpenTask,
  onClose,
  onDelete,
  deleting,
  docked = false,
  floating = false,
  compact = false,
  hereSessionId = null,
  backTo = null,
}: {
  taskId: string;
  summary?: TaskSummary;
  onOpenTask: (taskId: string) => void;
  onClose: () => void;
  /** The list owns the delete, so the row selection and the open panel are cleared in one place. */
  onDelete: () => void;
  deleting: boolean;
  /** A column of fixed width beside the conversation it was opened from (docs/mocks/session-task-column):
   *  no drag handle, and the width the Tasks page stores is not applied. */
  docked?: boolean;
  floating?: boolean;
  /** The task run sidebar's arrangement of the same panel (docs/task-run-sidebar-design.md): its blocks in the
   *  board's order, the rest one press away. TaskOverPagePanel asks for it while docked. */
  compact?: boolean;
  /** The conversation the panel sits beside: its run row says so instead of linking to itself. */
  hereSessionId?: string | null;
  /** The project column the docked panel stands in for (docs/mocks/right-panel-stack): its head leads back
   *  to it. */
  backTo?: { label: string; onBack: () => void } | null;
}) {
  const { t, segments, resolved } = useLocale();
  const locales = dateLocales(resolved);
  const when = (d?: string | null): string => fmt(d, locales);
  const qc = useQueryClient();
  const message = useToast();
  const [draft, setDraft] = useState('');
  const [reopening, setReopening] = useState(false);
  // The ⋯ menu, and the Share dialog it opens. Whether a public link is open is read when the menu
  // opens, under the dialog's own key — so the panel itself asks nothing more on the way in.
  const [menuOpen, setMenuOpen] = useState(false);
  const [shareOpen, setShareOpen] = useState(false);
  const moreButton = useRef<HTMLButtonElement>(null);
  const shareQ = useQuery({
    queryKey: shareLinkQueryKey('TASK', taskId),
    queryFn: () => getShareLink('TASK', taskId),
    enabled: menuOpen,
  });
  const liveLink = shareQ.data?.link != null && shareQ.data.link.state !== 'ENDED';
  const asideRef = useRef<HTMLElement>(null);
  const { width, customized, resizing, handleProps } = usePanelWidth({
    key: TDP_WIDTH_KEY, initial: TDP_WIDTH_DEFAULT, min: TDP_WIDTH_MIN, max: TDP_WIDTH_MAX, edge: 'left',
    measure: () => asideRef.current?.getBoundingClientRect().width,
  });
  const [row, setRow] = useState<HTMLElement | null>(null);
  const attachPanel = useCallback((el: HTMLElement | null) => {
    asideRef.current = el;
    setRow(el?.parentElement ?? null);
  }, []);
  const fit = useSideFit(row, { width, keepMain: 360 });
  const phone = useIsMobile();
  const mode = phone ? 'phone' : floating ? 'over' : docked ? 'docked' : fit;
  // The folds and dialogs of the reorganised page: the envelope's fields, the brief, the plan's
  // graph, ⋯ → Add a prerequisite, ⋯ → Delete task, ⋯ → Follow task, and whom the composer writes to.
  const [envelopeOpen, setEnvelopeOpen] = useState(false);
  const [briefOpen, setBriefOpen] = useState(false);
  /** The evidence version drawn whole: another task, or a newer version, starts folded. */
  const [evidenceOpenKey, setEvidenceOpenKey] = useState<string | null>(null);
  const [briefOverflows, setBriefOverflows] = useState(false);
  const briefRef = useRef<HTMLDivElement>(null);
  const [planOpen, setPlanOpen] = useState(false);
  const [addingPrereq, setAddingPrereq] = useState(false);
  const [confirmDelete, setConfirmDelete] = useState(false);
  const [followOpen, setFollowOpen] = useState(false);
  const [composeTo, setComposeTo] = useState<'run' | 'comment' | null>(null);
  useEffect(() => {
    setEnvelopeOpen(false);
    setBriefOpen(false);
    setPlanOpen(false);
    setAddingPrereq(false);
    setComposeTo(null);
  }, [taskId]);

  // /tasks/:id carries the full detail (description, comments, sessions) that the
  // list row lacks; show `summary` meanwhile so the header doesn't flash.
  const q = useQuery({
    queryKey: ['task', taskId],
    // The document carries the task's sessions, which is what the header's Run/Queued state, the
    // busy-session poll below and the panel's session rows are read from. A run starting or ending
    // need not write the task row at all — the control plane's `task.changed` fires only when it is
    // created or updated — so `task` alone would leave the panel showing a run that is over.
    //
    // One cache entry with ProjectTaskPanel's and TaskRoute's reads of the same key; all three
    // declare the same entities so whichever observer sets the entry's options last says the same
    // thing.
    meta: { entities: ['task', 'session'], sessionReach: taskDocumentReach(taskId ?? '') satisfies SessionReachDeclaration },
    queryFn: () => api<any>(`/tasks/${taskId}`),
    // While the task has a busy (queued/running) session, poll so the 开始执行 button
    // leaves its running state once the run ends; stay idle otherwise.
    // Poll while anything on this task is still moving. Three things can be:
    //
    //   a busy session — so the 开始执行 button leaves its running state when the run ends;
    //   a mention delivery that has not settled (§13.8). Its state changes on a background sweep
    //     with no request behind it, so without this the panel shows PENDING or BLOCKED for ever
    //     and a status nobody watches change is barely better than the log line it replaced.
    //   its landing (§2.7a), which goes on after the task's own session has finished: as often as a
    //     busy session while it runs, and more slowly while it waits, which can take hours.
    refetchInterval: (query) => {
      const data = query.state.data as any;
      const busy = (data?.sessions ?? []).some((session: any) => isTaskRunGoing(session));
      // Only the states that are actively MOVING. BLOCKED can last hours — a runner is down, a
      // provider is signed out — and polling it every four seconds is a hot loop whose only output
      // is load. Those refresh on the task.changed the sweep publishes when the state does change,
      // and otherwise on the panel's next ordinary fetch.
      const moving = (data?.comments ?? []).some((comment: any) =>
        (comment.deliveries ?? []).some((delivery: any) =>
          ['PENDING', 'DELIVERING', 'SESSION_CREATED', 'QUEUED'].includes(delivery.status)));
      const landingLive = landingIsLive(data?.integration);
      if (busy || moving || landingLive === 'RUNNING') return 4000;
      return landingLive === 'QUEUED' ? 15_000 : false;
    },
  });
  const task = q.data ?? summary;
  // The task's completion evidence, newest last. Under ['task', taskId] so whatever refreshes the
  // task refreshes this too.
  const evidenceQ = useQuery({
    queryKey: ['task', taskId, 'evidence'],
    meta: { entities: ['task'] },
    queryFn: () => api<TaskEvidenceRevision[]>(`/tasks/${taskId}/evidence`),
    enabled: !!q.data,
  });
  const evidenceRows = evidenceQ.data ?? [];
  const latestEvidence = evidenceRows.length > 0 ? evidenceRows[evidenceRows.length - 1] : null;
  const evidenceKey = `${taskId}#${latestEvidence?.revision}`;
  const evidenceOpen = evidenceOpenKey === evidenceKey;

  // A task detail only carries adjacent dependency edges. The dedicated graph snapshot follows
  // the DAG in both directions so opening a root prerequisite or a middle task still shows the
  // complete pipeline. Keeping the key under ['task', taskId] lets existing realtime
  // invalidation refresh both the detail and graph together.
  //
  // maxNodes is asked for explicitly at the server's ceiling rather than left to its default of
  // 100. A fan-in task — "LevelDB 校验（300 shard）" gates on all 300 of its shards — is exactly
  // the shape a graph is worth drawing for, and at the default it draws 100 of 301 and silently
  // calls the rest truncated. The edge budget scales with it (4 per node, capped at 2000), so a
  // wide single-depth fan-in fits whole.
  const dependencyGraphQ = useQuery({
    queryKey: ['task', taskId, 'dependency-graph'],
    // The graph's nodes carry live run state (`running` / `queued`) from their sessions; a run
    // starting or ending writes no task row. So a run of one of its tasks reads it (lib/sessionReach).
    meta: { entities: ['task', 'session'], sessionReach: taskGraphReach satisfies SessionReachDeclaration },
    queryFn: () =>
      api<TaskDependencyGraphResponse>(
        `/tasks/${taskId}/dependency-graph?direction=both&pairUnary=true&maxNodes=500`,
      ),
    enabled:
      !!q.data &&
      ((q.data.dependsOn?.length ?? 0) > 0 || (q.data.dependedOnBy?.length ?? 0) > 0),
  });
  const dependencyGraphBaseStructureKey = useMemo(
    () =>
      dependencyGraphQ.data
        ? taskDependencyGraphStructureKey(dependencyGraphQ.data)
        : null,
    [dependencyGraphQ.data],
  );
  const [dependencyExpansionLedger, setDependencyExpansionLedger] = useState<{
    focusTaskId: string;
    baseStructureKey: string | null;
    entries: TaskDependencyGraphExpansionLedgerEntry[];
  }>(() => ({ focusTaskId: taskId, baseStructureKey: null, entries: [] }));
  const activeDependencyExpansionEntries =
    dependencyExpansionLedger.focusTaskId === taskId &&
    dependencyExpansionLedger.baseStructureKey === dependencyGraphBaseStructureKey
      ? dependencyExpansionLedger.entries
      : [];
  const replayedDependencyGraphData = useMemo(
    () =>
      dependencyGraphQ.data
        ? applyTaskDependencyGraphExpansionLedger(
            dependencyGraphQ.data,
            activeDependencyExpansionEntries,
          )
        : undefined,
    [activeDependencyExpansionEntries, dependencyGraphQ.data],
  );
  const dependencyGraphKnownTaskIds = useMemo(
    () => replayedDependencyGraphData?.nodes.map((node) => node.id).sort() ?? [],
    [replayedDependencyGraphData],
  );
  const dependencyGraphNodesQ = useQuery({
    queryKey: ['task', taskId, 'dependency-graph-nodes', dependencyGraphKnownTaskIds],
    // Same nodes, same live run state, read again for the expanded branches.
    meta: { entities: ['task', 'session'], sessionReach: taskGraphReach satisfies SessionReachDeclaration },
    queryFn: () =>
      api<TaskDependencyGraphNodesResponse>(`/tasks/${taskId}/dependency-graph/nodes`, {
        method: 'POST',
        body: { taskIds: dependencyGraphKnownTaskIds },
      }),
    enabled:
      activeDependencyExpansionEntries.length > 0 && dependencyGraphKnownTaskIds.length > 0,
  });
  const expandedDependencyGraphData = useMemo(() => {
    if (
      !replayedDependencyGraphData ||
      activeDependencyExpansionEntries.length === 0 ||
      !dependencyGraphNodesQ.isSuccess ||
      dependencyGraphNodesQ.isFetching ||
      !dependencyGraphNodesQ.data
    ) {
      return replayedDependencyGraphData;
    }
    return reconcileTaskDependencyGraphRefresh(
      replayedDependencyGraphData,
      dependencyGraphNodesQ.data,
      dependencyGraphQ.data,
    );
  }, [
    activeDependencyExpansionEntries.length,
    dependencyGraphNodesQ.data,
    dependencyGraphNodesQ.isFetching,
    dependencyGraphNodesQ.isSuccess,
    dependencyGraphQ.data,
    replayedDependencyGraphData,
  ]);
  useEffect(() => {
    setDependencyExpansionLedger((previous) => {
      if (
        previous.focusTaskId === taskId &&
        previous.baseStructureKey === dependencyGraphBaseStructureKey
      ) {
        return previous;
      }
      return {
        focusTaskId: taskId,
        baseStructureKey: dependencyGraphBaseStructureKey,
        entries: [],
      };
    });
  }, [dependencyGraphBaseStructureKey, taskId]);
  const [dependencyViewOverride, setDependencyViewOverride] = useState<'graph' | 'list' | null>(null);
  useEffect(() => setDependencyViewOverride(null), [taskId]);

  // Owner's workspaces, for @-mention autocomplete and to label/trigger mentions.
  const workspacesQ = useQuery({
    queryKey: ['workspaces'],
    meta: { entities: ['workspace', 'checkout'] },
    queryFn: () => api<WorkspaceRow[]>('/workspaces'),
  });
  const workspaceList = useMemo(() => workspacesQ.data ?? [], [workspacesQ.data]);

  // Owner's task lists, to move this task into a list (or detach it to 未分组).
  const taskListsQ = useQuery({
    queryKey: ['task-lists'],
    meta: { entities: ['task'] },
    queryFn: () => api<{ id: string; title: string }[]>('/task-lists'),
  });

  // The engine/provider/model pins below need the same sources the New Session pickers use: the
  // owner's keys and account pools — the shared pools they are in first, as the composer lists them —
  // and the model catalogue the assignee's runner reported — model ids are per-machine, so they come
  // from that runner.
  const providersQ = useQuery(providersQuery());
  const accountPoolsQ = useQuery(providerPoolsQuery());
  const sharedPoolsQ = useQuery(sharedPoolsQuery());
  const runnersQ = useQuery(runnersQuery());
  const accountPools = useMemo(
    () => [...(sharedPoolsQ.data ?? []).map((p) => sharedPoolAsProviderPool(p)), ...(accountPoolsQ.data ?? [])],
    [sharedPoolsQ.data, accountPoolsQ.data],
  );
  const configuredProviders: ConfiguredProvider[] = useMemo(
    () => [...(providersQ.data ?? []), ...poolsAsProviders(accountPools)],
    [providersQ.data, accountPools],
  );
  const assigneeWorkspace = workspaceList.find((a) => a.id === task?.assignee?.id);
  const assigneeRunner = (runnersQ.data ?? []).find((r) => r.id === assigneeWorkspace?.runnerId);
  const machineNameOf = useMachineName();
  const navigate = useNavigate();
  // What an unpinned task runs on: the server's `runsWith`, the resolution its dispatch makes (its
  // project's coordinator session, else the workspace's newest person-opened session). Under a pin it
  // is the pin, which the pins below already say; an older server sends none, and the assignee's
  // lastEngine/lastProvider stand in.
  const unpinnedRuns: TaskRunsWith | null = q.data?.runsWith?.source && q.data.runsWith.source !== 'TASK_PIN'
    ? q.data.runsWith
    : null;
  const assigneeProvider =
    unpinnedRuns?.provider ?? assigneeWorkspace?.lastProvider ?? assigneeWorkspace?.provider ?? AgentProvider.CLAUDE;
  const assigneeEngine = sessionEngineOf(
    unpinnedRuns ? unpinnedRuns.engine : assigneeWorkspace?.lastEngine,
    assigneeProvider,
    configuredProviders,
  );
  // The task's own pins (docs/provider-engine-contract.md §1.2): an engine, a credential it runs, a
  // model. A provider pinned alone — by an older client — runs on its default engine.
  const pinnedProvider: string | null = q.data?.provider ?? null;
  const pinnedEngine: AgentProvider | null = isEngine(q.data?.engine) ? q.data.engine : null;
  const inheritedModel: string | null =
    !pinnedEngine && !pinnedProvider && unpinnedRuns?.model ? unpinnedRuns.model : null;
  const runEngine: AgentProvider =
    pinnedEngine ?? (pinnedProvider ? (defaultEngineOf(pinnedProvider, configuredProviders) ?? assigneeEngine) : assigneeEngine);
  // This panel judges no engine health (it has none to), only what the assignee's runner says about
  // DeepSeek Harness and Antigravity — the two the server admits on the runner's own word.
  const choiceSources: ChoiceSources = {
    configured: configuredProviders,
    modelCatalog: assigneeRunner?.modelCatalog,
    runtimeDefaultModels: assigneeRunner?.runtimeDefaultModels,
    pools: accountPools,
    antigravity: assigneeRunner?.antigravity,
    antigravityKeyAvailable: assigneeWorkspace
      ? assigneeWorkspace.antigravityKeyAvailableByRunner?.[assigneeRunner?.id] === true
      : assigneeRunner?.antigravity?.envKeyAvailable === true,
    dshRunner: assigneeRunner,
    t,
  };
  // Past the engine's default credential — its own sign-in on the runner, OpenCode's own configuration,
  // DeepSeek Harness's first DeepSeek key, which "Engine default" stands for — the account pools and
  // the keys the engine runs. A pinned provider it does not list is kept on top, so the box still says
  // what is pinned.
  const engineDefaultKey = engineProviders(AgentProvider.DSH, choiceSources).find((c) => c.kind === 'key') ?? null;
  const pinCredentials = engineProviders(runEngine, choiceSources).filter((c) => c.kind === 'pool' || c.kind === 'key');
  const pinnedOffList =
    pinnedProvider && !pinCredentials.some((c) => c.slug === pinnedProvider)
      ? currentProviderChoice(runEngine, pinnedProvider, pinCredentials, choiceSources)
      : null;
  const assigneeRunnerName = assigneeRunner ? machineNameOf(assigneeRunner) || undefined : undefined;
  /** What "Engine default" runs a task on (§3.2, only an engine named): the runner's own sign-in, OpenCode's own configuration, the first DeepSeek key, Pi's first key (else its own config). */
  const engineDefaultLabel =
    runEngine === AgentProvider.DSH
      ? (engineDefaultKey?.label ?? t('projects.taskFirstDeepSeekKey'))
      : runEngine === AgentProvider.OPENCODE
        ? t('projects.taskOpenCodeSignIn')
        : runEngine === AgentProvider.PI
          ? (engineProviders(AgentProvider.PI, choiceSources).find((c) => c.kind === 'key')?.label ?? t('projects.taskPiConfig'))
          : assigneeRunnerName
            ? t('projects.taskSignInOn', { runner: assigneeRunnerName })
            : t('projects.taskRunnerSignIn');
  // What a pool's row risks (ProviderChoice.notice: a Codex pool of one's own under Claude Code), said once
  // under the list, as the session picker says it under its pools.
  const pinNotices = [
    ...new Set([...pinCredentials, ...(pinnedOffList ? [pinnedOffList] : [])].flatMap((c) => (c.kind === 'pool' && c.notice ? [c.notice] : []))),
  ];
  const pinLabelOf = (slug: string): string => {
    const pin = pinCredentials.find((c) => c.slug === slug) ?? pinnedOffList;
    if (pin?.kind === 'login' || isLoginProvider(slug)) return assigneeRunnerName ? t('projects.taskSignInOnCapital', { runner: assigneeRunnerName }) : t('projects.taskRunnerSignInCapital');
    if (pin?.kind === 'opencode' || pin?.kind === 'pi') return pin.label;
    return pin?.label ?? slug;
  };
  // The credential whose model space the Model picker lists: the task's own pin, the engine's default
  // credential under an engine pinned alone, else the assignee's.
  const runProvider: string =
    pinnedProvider ??
    (pinnedEngine
      ? pinnedEngine === AgentProvider.DSH
        ? (engineDefaultKey?.slug ?? AgentProvider.DSH)
        : pinnedEngine
      : assigneeProvider);
  const modelOptions = useMemo(
    () => modelOptionsFor(runEngine, runProvider, assigneeRunner?.modelCatalog, configuredProviders),
    [runEngine, runProvider, assigneeRunner?.modelCatalog, configuredProviders],
  );
  // The account's switch for smart model selection. Off (the default), none of it is drawn here:
  // no Suggested, no ✦ placeholder, and runs read as they did before routing.
  const me = useQuery(meQuery());
  const smartSelection = me.data?.preferences?.modelRouting !== false;
  // Each tier with the model and effort it runs as for this task, as the server resolved them on the
  // assignee's runner, and the work it is for.
  const modelHintOptions: ModelHintOption[] | null = q.data?.modelHintOptions ?? null;
  const modelHintPicks = useMemo<ModelHintPick[]>(
    () => [
      { value: '', label: t('projects.taskHintNone'), detail: t('projects.taskHintNoneDetail') },
      ...MODEL_HINT_LEVELS.map((level) => ({
        value: level,
        label: modelHintLabel(level, modelHintOptions),
        detail: t(MODEL_HINT_DETAIL[level]),
      })),
    ],
    [modelHintOptions, t],
  );
  // The engine the suggested tier's model runs on: two engines can offer the same model.
  const hintEngine = modelHintOptions?.find((o) => o.level === q.data?.modelHint)?.engine;
  // A run's model by the name the catalogues give it — the picker's own tiers first.
  const modelLabel = (model: string): string =>
    modelHintOptions?.find((o) => o.model === model)?.label ?? catalogModelLabel(model, runnersQ.data);
  // What a routed run was (or would have been) put on: `Opus 5.5 · high`.
  const routePick = (route: TaskRunRoute): string =>
    [route.model ? modelLabel(route.model) : route.provider, route.effort].filter(Boolean).join(' · ');
  // The run whose Why is open, if any.
  const [whyOpen, setWhyOpen] = useState<string | null>(null);

  // Esc closes the overlay panel; docked in the right sidebar it does not respond to Esc.
  useEffect(() => {
    if (docked || mode === 'over') return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [docked, mode, onClose]);

  // Tell the user which mentioned workspaces got triggered (those bound to a runner can
  // actually run; the rest are recorded on the comment but not started).
  const notifyMentions = (ids: string[]) => {
    if (!ids.length) return;
    const picked = workspaceList.filter((a) => ids.includes(a.id));
    const triggerable = picked.filter((a) => a.runnerId);
    const noRunner = picked.filter((a) => !a.runnerId);
    const parts: string[] = [];
    if (triggerable.length) parts.push(t('projects.taskMentionTriggered', { names: triggerable.map((a) => a.name).join(', ') }));
    if (noRunner.length)
      parts.push(t('projects.taskMentionNoRunner', { names: noRunner.map((a) => a.name).join(', ') }));
    if (parts.length) message.info(parts.join('; '));
  };

  // Reassign (or clear, when null) the task's responsible workspace. Refresh both the
  // open detail and the list row that shows the assignee.
  const updateAssignee = useMutation({
    mutationFn: (assigneeId: string | null) =>
      api(`/tasks/${taskId}`, { method: 'PATCH', body: { assigneeId } }),
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ['task', taskId] });
      qc.invalidateQueries({ queryKey: ['tasks'] });
    },
    onError: (e: Error) => message.error(t('projects.taskChangeAssigneeFailed'), e.message),
  });

  // Pin (or clear, when null) the engine/provider/model this task's runs use instead of the assignee
  // workspace's. Moving either clears the model with it: a model id only means anything inside one
  // engine and provider's model space, so leaving it behind would pin a stale id.
  const updateRunTarget = useMutation({
    mutationFn: (body: { engine?: string | null; provider?: string | null; model?: string | null }) =>
      api(`/tasks/${taskId}`, { method: 'PATCH', body }),
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ['task', taskId] });
      qc.invalidateQueries({ queryKey: ['tasks'] });
    },
    // Each field's write says which it was: the Engine field's carries `engine`, the Provider field's
    // `provider` alone, the Model field's `model` alone.
    onError: (e: Error, body) =>
      message.error(
        'engine' in body ? t('projects.taskChangeEngineFailed') : 'provider' in body ? t('projects.taskChangeProviderFailed') : t('projects.taskChangeModelFailed'),
        e.message,
      ),
  });
  // A pinned credential the new engine does not run gives way to that engine's default, and a model
  // never survives the move (board 6 ③). Back on the assignee's, nothing stays pinned.
  const pinEngine = (engine: AgentProvider | null): void => {
    if (engine === pinnedEngine) return;
    if (!engine) {
      updateRunTarget.mutate({ engine: null, provider: null, model: null });
      return;
    }
    const keep = !!pinnedProvider && providerEngines(pinnedProvider, configuredProviders).includes(engine);
    updateRunTarget.mutate({ engine, ...(pinnedProvider && !keep ? { provider: null } : {}), model: null });
  };
  // A credential is pinned with the engine it runs on — the shown one — so a task names the pair
  // (§3.5); "Engine default" takes the credential pin back.
  const pinProvider = (slug: string | null): void => {
    if (!slug) {
      if (pinnedProvider) updateRunTarget.mutate({ provider: null, model: null });
      return;
    }
    const choice = pinCredentials.find((row) => row.slug === slug);
    if (choice?.unavailable) {
      navigate(choice.fixHref ?? `/settings/machines/${encodeId(assigneeRunner?.id ?? '')}?engine=${choice.fixEngine ?? runEngine}`);
      return;
    }
    if (slug !== pinnedProvider) updateRunTarget.mutate({ engine: runEngine, provider: slug, model: null });
  };

  // The tier this task's runs are routed at (model routing §3.1). A pick here is the person's own,
  // so it clears the coordinator's reason along with the tier that reason argued for; No suggestion
  // clears both, as `--clear-model-hint` does.
  const updateModelHint = useMutation({
    mutationFn: (modelHint: ModelHintLevel | null) =>
      api(`/tasks/${taskId}`, { method: 'PATCH', body: { modelHint, modelHintReason: null } }),
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ['task', taskId] });
      qc.invalidateQueries({ queryKey: ['tasks'] });
    },
    onError: (e: Error) => message.error(t('projects.taskChangeTierFailed'), e.message),
  });

  // Take a stopped task back to Open, in place (see REOPENABLE_STATUSES). Nothing is toasted on a
  // refusal: the server's sentence is the QUESTION's answer, and it is shown inside the modal the
  // press came from rather than in a toast that scrolls away with it.
  const reopen = useMutation(
    reopenMutationOptions(qc, message, taskId, q.data?.projectId, () => setReopening(false), t),
  );

  // Move the task into a list (string) or detach it to 未分组 (null). Refresh the panel,
  // the list rows, and the sidebar's per-list / 未分组 counts.
  const updateList = useMutation({
    mutationFn: (listId: string | null) =>
      api(`/tasks/${taskId}`, { method: 'PATCH', body: { listId } }),
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ['task', taskId] });
      qc.invalidateQueries({ queryKey: ['tasks'] });
      qc.invalidateQueries({ queryKey: ['task-lists'] });
    },
    onError: (e: Error) => message.error(t('projects.taskChangeListFailed'), e.message),
  });

  const execute = useMutation(runNowMutationOptions(qc, message, taskId, q.data?.projectId, t));

  // Search prerequisite candidates server-side. Loading every task made this picker and
  // the surrounding panel unusable for large task sets; the first 50 recent matches are
  // enough for browsing and typing narrows across the owner's full task history.
  const [dependencyQuery, setDependencyQuery] = useState('');
  const dependencyTasksQ = useQuery({
    queryKey: ['tasks', 'dependency-search', dependencyQuery],
    meta: { entities: ['task'] },
    // Only the options list is read, and this refires on every keystroke — skip the counts.
    queryFn: () => api<TaskPage>(taskPagePath({ limit: 50, q: dependencyQuery, counts: 'none' })),
  });

  // After any dependency/auto-run/mark-done change, refresh this panel and the list (its
  // lock indicators and the picker's task statuses both derive from the same data).
  const refreshTaskViews = () => {
    return Promise.all([
      qc.invalidateQueries({ queryKey: ['task', taskId] }),
      qc.invalidateQueries({ queryKey: ['tasks'] }),
    ]);
  };

  const addDependency = useMutation({
    mutationFn: (dependsOnTaskId: string) =>
      api(`/tasks/${taskId}/dependencies`, { method: 'POST', body: { dependsOnTaskId } }),
    onSuccess: refreshTaskViews,
    onError: (e: Error) => message.error(t('projects.taskAddPrerequisiteFailed'), e.message),
  });

  const removeDependency = useMutation({
    mutationFn: (dependsOnTaskId: string) =>
      api(`/tasks/${taskId}/dependencies/${dependsOnTaskId}`, { method: 'DELETE' }),
    onSuccess: refreshTaskViews,
    onError: (e: Error) => message.error(t('projects.taskRemovePrerequisiteFailed'), e.message),
  });

  const expandDependencyBranch = useMutation({
    mutationFn: ({
      aggregate,
      focusTaskId,
    }: {
      aggregate: TaskDependencyBranchAggregate;
      focusTaskId: string;
      baseStructureKey: string | null;
    }) => {
      const current = expandedDependencyGraphData;
      if (!current) throw new Error(t('projects.taskGraphStillLoading'));
      const loadedNeighborTaskIds = current.edges.flatMap((edge) => {
        if (aggregate.direction === 'prerequisites' && edge.targetTaskId === aggregate.parentTaskId) {
          return [edge.sourceTaskId];
        }
        if (aggregate.direction === 'dependents' && edge.sourceTaskId === aggregate.parentTaskId) {
          return [edge.targetTaskId];
        }
        return [];
      });
      return api<TaskDependencyGraphExpansionResponse>(`/tasks/${focusTaskId}/dependency-graph/expand`, {
        method: 'POST',
        body: {
          anchorTaskId: aggregate.parentTaskId,
          direction: aggregate.direction,
          knownTaskIds: current.nodes.map((node) => node.id),
          loadedNeighborTaskIds,
          limit: aggregate.nextBatchCount,
          cursor: aggregate.cursor,
        },
      });
    },
    onSuccess: (expansion, request) => {
      setDependencyExpansionLedger((previous) => {
        if (
          previous.focusTaskId !== request.focusTaskId ||
          previous.baseStructureKey !== request.baseStructureKey
        ) {
          return previous;
        }
        return {
          ...previous,
          entries: [
            ...previous.entries,
            {
              expansion,
              requestedGroup: {
                anchorTaskId: request.aggregate.parentTaskId,
                direction: request.aggregate.direction,
              },
            },
          ],
        };
      });
    },
    onError: (e: Error) => message.error(t('projects.taskExpandFailed'), e.message),
  });

  const setAutoRun = useMutation({
    mutationFn: (autoRunWhenReady: boolean) =>
      api(`/tasks/${taskId}`, { method: 'PATCH', body: { autoRunWhenReady } }),
    onSuccess: refreshTaskViews,
    onError: (e: Error, autoRunWhenReady) =>
      message.error(autoRunWhenReady ? t('projects.taskAutoRunOnFailed') : t('projects.taskAutoRunOffFailed'), e.message),
  });

  const addComment = useMutation({
    // `toRun` is the composer's own: the run is reached by mentioning its workspace, which the
    // mention delivery puts into that workspace's live run on this task.
    mutationFn: ({ body, mentions }: { body: string; mentions: string[]; toRun?: string }) =>
      api(`/tasks/${taskId}/comments`, { method: 'POST', body: { body, mentions } }),
    onSuccess: (_data, vars) => {
      setDraft('');
      setCaret(0);
      qc.invalidateQueries({ queryKey: ['task', taskId] });
      if (vars.toRun) message.success(t('projects.taskSentToRun'));
      notifyMentions(vars.mentions.filter((id) => id !== vars.toRun));
    },
    onError: (e: Error) => message.error(t('projects.taskCommentFailed'), e.message),
  });

  // A workspace is mentioned when `@<name>` appears as a standalone token in the body.
  const mentionTokenRe = (name: string) => new RegExp(`(?:^|\\s)@${escapeRegExp(name)}(?![\\w])`);
  const submit = () => {
    const body = draft.trim();
    if (!body) return;
    const mentions = workspaceList.filter((a) => mentionTokenRe(a.name).test(body)).map((a) => a.id);
    const toRun = composeTarget === 'run' && runTarget ? runTarget : undefined;
    addComment.mutate({ body, mentions: toRun && !mentions.includes(toRun) ? [...mentions, toRun] : mentions, toRun });
  };

  // ── `@` mention autocomplete ───────────────────────────────────────────────
  // Mirrors the composer's `/` command menu (WorkspaceView): while the caret sits right
  // after an `@token`, show owned workspaces; picking one inserts `@<name> ` (the trailing
  // space drops the token regex, so the menu auto-hides).
  const taRef = useRef<HTMLTextAreaElement>(null);
  const [caret, setCaret] = useState(0);
  const [mentionIndex, setMentionIndex] = useState(0);
  const [mentionDismissed, setMentionDismissed] = useState(false);
  const mentionToken = useMemo(() => {
    const before = draft.slice(0, caret);
    const m = /(?:^|\s)@([^\s@]*)$/.exec(before);
    return m ? m[1] : null;
  }, [draft, caret]);
  const mentionMatches = useMemo(() => {
    if (mentionToken === null) return [];
    const query = mentionToken.toLowerCase();
    return workspaceList
      .filter((a) => a.name.toLowerCase().includes(query))
      .sort((a, b) => {
        const pa = a.name.toLowerCase().startsWith(query) ? 0 : 1;
        const pb = b.name.toLowerCase().startsWith(query) ? 0 : 1;
        return pa - pb || a.name.localeCompare(b.name);
      })
      .slice(0, 8);
  }, [workspaceList, mentionToken]);
  useEffect(() => {
    setMentionIndex(0);
    setMentionDismissed(false);
  }, [mentionToken]);
  const showMention = mentionToken !== null && !mentionDismissed && mentionMatches.length > 0;
  const mentionIdx = mentionMatches.length ? Math.min(mentionIndex, mentionMatches.length - 1) : 0;

  const pickMention = (workspace: WorkspaceRow) => {
    const before = draft.slice(0, caret).replace(/(^|\s)@([^\s@]*)$/, `$1@${workspace.name} `);
    const next = before + draft.slice(caret);
    setDraft(next);
    setMentionDismissed(false);
    setTimeout(() => {
      const ta = taRef.current;
      if (ta) {
        ta.focus();
        ta.setSelectionRange(before.length, before.length);
      }
      setCaret(before.length);
    }, 0);
  };

  // Wrap each standalone `@<owned workspace name>` in the body with a mention chip. Longer
  // names first so "@Bot2" wins over "@Bot"; the trailing `(?![\w])` blocks substrings.
  const mentionNames = useMemo(
    () => workspaceList.map((a) => a.name).filter(Boolean).sort((a, b) => b.length - a.length),
    [workspaceList],
  );
  const mentionPlugin = useMemo(() => rehypeMentions(mentionNames), [mentionNames]);

  // §13.6: the chip says how the task ENDED, not only what its status column holds. A cancelled
  // attempt that was re-run reads as Superseded, in amber, because the work is still happening.
  const status = taskOutcomeChip(task, t);
  // Named by the project's main branch, which the task read carries beside its landing.
  const mainBranch = mainBranchName(q.data?.integration?.mainBranch);
  const landing = landingBadge(q.data?.integration, mainBranch, t);
  // The landing session of the task's newest generation (§2.9 LS6), which its Landing section opens.
  const supersession = supersessionNote(task, t);
  const comments = q.data?.comments ?? [];
  const sessions = q.data?.sessions ?? [];

  // ── Dependencies ───────────────────────────────────────────────────────────
  const dependsOn = q.data?.dependsOn ?? []; // edges: this task's prerequisites
  const dependedOnBy = q.data?.dependedOnBy ?? []; // edges: tasks waiting on this one
  const dependencyState: string = q.data?.dependencyState ?? 'NONE';
  const blocked = dependencyState === 'BLOCKED' || dependencyState === 'BLOCKED_FAILED';
  const prereqIds = new Set(dependsOn.map((d: any) => d.dependsOnTask.id));
  const completedDirectPrerequisites = dependsOn.filter(
    (d: any) => d.dependsOnTask.status === 'DONE',
  ).length;
  const failedDirectPrerequisites = dependsOn.filter((d: any) =>
    ['FAILED', 'CANCELLED'].includes(d.dependsOnTask.status),
  ).length;
  const hasDependencyRelations = dependsOn.length > 0 || dependedOnBy.length > 0;
  const fallbackDependencyGraph = buildDirectTaskDependencyGraph(
    taskId,
    {
      id: taskId,
      title: task?.title ?? t('projects.taskCurrentTask'),
      status: task?.status ?? 'OPEN',
      depth: 0,
    },
    dependsOn.map((d: any) => ({
      id: d.dependsOnTask.id,
      title: d.dependsOnTask.title,
      status: d.dependsOnTask.status,
      depth: 1,
      isDirect: true,
    })),
    dependedOnBy.map((d: any) => ({
      id: d.task.id,
      title: d.task.title,
      status: d.task.status,
      depth: 1,
    })),
  );
  const dependencyGraph = expandedDependencyGraphData ?? fallbackDependencyGraph;
  const dependencyTruncationState = taskDependencyGraphTruncationState(dependencyGraph);
  const dependencyView = dependencyViewOverride ?? (dependencyGraph.edges.length > 0 ? 'graph' : 'list');
  // Expansion deltas add real nodes without replacing the initial aggregate counts.
  // Derive this display count from the merged snapshot so it advances after every batch.
  const connectedCount = Math.max(dependencyGraph.nodes.length - 1, 0);
  const upstreamCount = dependencyGraph.counts?.upstream ?? dependsOn.length;
  const downstreamCount = dependencyGraph.counts?.downstream ?? dependedOnBy.length;
  // Candidate prerequisites: every other task not already a prerequisite of this one.
  const dependencyOptions = (dependencyTasksQ.data?.items ?? [])
    .filter((other: any) => other.id !== taskId && !prereqIds.has(other.id))
    .map((other: any) => ({ value: other.id, label: other.title }));
  // Need a responsible workspace to execute; the runner check is enforced by the backend.
  const canExecute = !!task?.assignee;
  // A gate row — VERIFICATION_PASSED with no verifier of its own — is an outcome row, not
  // executable work. The API execute gate is authoritative; this direct declaration check keeps the
  // button honest during a rolling deployment and before any verifier result arrives.
  const completionOwned = taskStartOwnedByCompletionDeclaration(q.data ?? {});
  // The chip under the title, and the check that settles this row. Both read the detail payload:
  // `verifier` is the same current check the work lanes and the project page's graph read, so the
  // card cannot name a different check than the one that decides the row.
  const judgment = judgmentChip(q.data ?? {}, t);
  // The work has stopped: this is the row Reopen is for.
  const reopenable = REOPENABLE_STATUSES.includes(String(task?.status ?? ''));
  const verifier: TaskVerifierRow | null = q.data?.verifier ?? null;
  // A gate row without a check still gets the card, because that is where its empty state belongs:
  // the row is settled by a check and there is none, which is worth saying in place rather than
  // nowhere. An ordinary row that is no gate and has no check gets no card at all.
  const showVerifierCard = completionOwned || verifier != null;
  // "Running" = the trigger request is in flight, or the task has a busy (queued/running)
  // session. The button shows this state and stays disabled throughout — which also
  // debounces it against repeated clicks (no second trigger until the current run ends).
  const running = execute.isPending || sessions.some((s: any) => isTaskRunGoing(s));
  // What this header offers to press. A task with a run going points AT that run: this panel holds
  // the task's sessions, so unlike a list row it can say which one and link straight to it —
  // which is what "Running", a disabled button naming a state, never did. Read off the sessions
  // rather than `status`, which lags behind a re-dispatch by however long this copy is old.
  const entry = taskRunEntry({ status: q.data?.status ?? '', sessions }, t);
  // Blocked tasks can't run until prerequisites clear; mirror the backend's execute gate.
  const executeDisabled = completionOwned || !canExecute || running || blocked;
  // The schedule the server holds, if any — read here as well as in the editor below, because
  // pressing Run now is how a reader loses one and the button is where they need to be told.
  const scheduled = scheduledStart(q.data?.runAt, resolved);
  const executeHint = runNowHint({
    completionOwned,
    status: q.data?.status,
    verificationState: q.data?.verificationState,
    blocked,
    dependencyState,
    canExecute,
    running,
    scheduledLocal: scheduled?.local,
    projectId: q.data?.projectId,
    prerequisites: dependsOn.length,
  }, t);
  // OWNER_CONFIRMED: the account owner settles this task, and it has one place to do that at a
  // time. While a run of it is waiting on them, that place is the confirmation card in the run's own
  // session, so the header only points there. With no run waiting — above all a task that never
  // ran and is only a record — Confirm done is here instead.
  const ownerConfirmed = ownerConfirmedTask(q.data);
  const ownerRead = useQuery({ ...ownerConfirmationQuery(taskId), enabled: ownerConfirmed });
  const ownerWaiting = ownerRead.data?.waiting ?? null;
  const confirmHere = ownerConfirmed
    && OWNER_CONFIRMABLE_STATUSES.includes(q.data?.status)
    && ownerWaiting === null
    && (ownerRead.data != null || sessions.length === 0);
  const confirmDone = useMutation({
    mutationFn: () => sendOwnerDecision(taskId, null, 'CONFIRM'),
    onSuccess: () => {
      message.success(t('projects.taskConfirmedDone'));
      return refreshOwnerConfirmationViews(qc, taskId);
    },
    onError: (e: Error) => message.error(t('projects.taskConfirmFailed'), e.message),
  });

  // The run going now, if any, and what it last reported (task_progress_report).
  const liveRun: any = sessions.find((s: any) => isTaskRunGoing(s)) ?? null;
  // With the facts, the run going now is Running or Queued by `phase` alone (lib/sessionDisplay), and its marks are
  // drawn beside the Now card's line; from an older control plane, the run state as before.
  const liveShown = liveRun != null ? sessionDisplayState(liveRun, t) : null;
  const liveRunning = liveRun != null && (liveShown ? liveShown.phase === 'RUNNING' : sessionRunStateOf(liveRun) === 'RUNNING');
  const progress = q.data?.progress?.revision > 0 ? q.data.progress : null;
  const progressStep = progress?.current != null
    ? progress.total != null
      ? t('projects.taskStepOf', { current: String(progress.current), total: String(progress.total) })
      : t('projects.taskStep', { current: String(progress.current) })
    : null;
  const progressPercent = progress?.current != null && progress?.total
    ? Math.round((Math.min(progress.current, progress.total) / progress.total) * 100)
    : null;
  // One status, not two: an open task with a run going reads as Running, as its own node in the graph
  // already did, rather than as Open beside a run that says otherwise.
  const headline = liveRunning && ['OPEN', 'IN_PROGRESS'].includes(String(task?.status ?? ''))
    ? { label: [t('common.running'), elapsedLabel(liveRun.createdAt, Date.now(), t)].filter(Boolean).join(' · '), tone: 'blue' }
    : status;
  // The run that holds the task on another engine than the one pinned since. A run keeps its engine for life, and a
  // new one is refused until it ends (the server's pinConflict).
  const otherEngineRun: any = pinnedEngine
    ? sessions.find((s: any) =>
        s.deletedAt == null && s.startsTaskWork === true && !sessionReleasedOf(s) && isEngine(s.engine) && s.engine !== pinnedEngine) ?? null
    : null;
  // Paused: nothing is running, and nothing will wake it.
  const otherEngineRunPaused = otherEngineRun != null
    && !isTaskRunGoing(otherEngineRun) && otherEngineRun.waitingOn !== 'WAKE' && !otherEngineRun.runningBgCount;
  const latestModel: string | null = sessions.find((s: any) => s.model)?.model ?? null;
  // A stopped task offers no Run in its header: Reopen and Run again are in ⋯.
  const stopped = ['DONE', 'CANCELLED'].includes(String(task?.status ?? '')) && !completionOwned;
  // Whom the composer writes to: the run, when one is going and has a workspace to mention.
  const runTarget: string | null = liveRun && task?.assignee?.id ? task.assignee.id : null;
  const composeTarget = runTarget ? (composeTo ?? 'run') : 'comment';
  const planSentenceText = planSentence({ dependsOn, dependedOnBy, blocked }, t);
  const listTitle = (taskListsQ.data ?? []).find((l) => l.id === q.data?.listId)?.title ?? null;
  const capital = (text: string): string => text.charAt(0).toUpperCase() + text.slice(1);
  const envelopeChips: Array<{ label: string; value: string }> = [
    { label: t('sessions.approvalAgent'), value: task?.assignee?.name ?? t('sessions.orbitLinkUnassigned') },
    ...(smartSelection && q.data?.modelHint ? [{ label: t('settings.modelRoutingColTier'), value: modelHintLabel(q.data.modelHint, modelHintOptions) }] : []),
    { label: t('sessions.listEngine'), value: ENGINE_CLI_NAMES[runEngine] },
    {
      label: t('sessions.pickerProvider'),
      // Unpinned on a key or a pool (runsWith), that credential; on an engine's own sign-in, as before.
      value: pinnedProvider
        ? pinLabelOf(pinnedProvider)
        : !pinnedEngine && unpinnedRuns?.provider && !unpinnedRuns.providerBuiltin
          ? pinLabelOf(unpinnedRuns.provider)
          : capital(engineDefaultLabel),
    },
    {
      label: t('sessions.pickerModel'),
      value: q.data?.model
        ? modelLabel(q.data.model)
        : smartSelection
          ? t('projects.taskSmartSelection')
          : inheritedModel
            ? modelLabel(inheritedModel)
            : t('projects.taskProviderDefault'),
    },
  ];
  const inputCount = (q.data?.attachments ?? []).length;
  const envelopeNote = [
    listTitle ? t('projects.taskListNamed', { title: listTitle }) : t('projects.taskNoList'),
    scheduled ? t('projects.taskStartsAt', { time: scheduled.local }) : null,
    inputCount ? t('projects.taskInputFiles', { count: inputCount }) : t('projects.taskNoInputFiles'),
  ]
    .filter(Boolean)
    .join(' · ');
  // The brief folds only when it is long enough to need it.
  useEffect(() => {
    const el = briefRef.current;
    if (el && !briefOpen) setBriefOverflows(el.scrollHeight > el.clientHeight + 4);
  }, [q.data?.description, briefOpen]);

  const runRow = (s: any) => {
    // With the facts, the row's dot is the state (`phase`) and a failure is its red mark (lib/sessionDisplay); from
    // an older control plane, the run state as before.
    const shown = sessionDisplayState(s, t);
    const marks = sessionMarks(s);
    const dot = shown ? shown.phase : sessionRunStateOf(s);
    const failed = marks
      ? sessionReleasedByFailure(s) && !marks.includes('RETRYING')
      : sessionRunStateOf(s) === 'FAILED';
    const meta = sessionStatusMeta(s, t);
    // The decision behind this run, when it named a tier (model routing §9). Applied,
    // the run is on its pick; not, the run kept the Agent's own model and the pick is
    // what smart selection would have made. With the account's switch off, there is none.
    const route: TaskRunRoute | null = smartSelection && s.route?.level ? s.route : null;
    const applied = route?.applied === true;
    // What the run ran on: its own row, or the pick for a run not claimed yet.
    const ranOn: string | null = s.model || (applied ? route?.model : null) || null;
    const ranAt: string | null = s.effort || (applied ? route?.effort : null) || null;
    const whyShown = route != null && whyOpen === s.id;
    // The conversation this panel is docked beside: the row names it, and is not a link to the page already open.
    const here = hereSessionId != null && encodeId(s.id) === encodeId(hereSessionId);
    // The row is the way into the run; its tier answers why instead.
    const toggleWhy = (e: ReactMouseEvent) => {
      e.preventDefault();
      e.stopPropagation();
      setWhyOpen(whyShown ? null : s.id);
    };
    return (
      <Fragment key={s.id}>
        <SessionRowLink
          here={here}
          to={`/sessions/${encodeId(s.id)}`}
          className={`tdp-session${failed ? ' is-failed' : ''}`}
        >
          <span className={`tdp-dot ${dot}`} />
          <div className="tdp-session-main">
            {/* Workspace leads — it's what tells two runs of the same task apart; the
                system-generated title just repeats the task name. */}
            <div className="tdp-session-title">
              {here ? t('projects.taskThisConversation') : s.workspace?.name || s.title || t('sessions.listUntitled')}
            </div>
            <div className="tdp-session-sub">
              {when(s.createdAt)}
              {ranOn && ` · ${modelLabel(ranOn)} · ${ranAt ?? t('projects.taskDefaultEffort')}`}
              {route && applied && (
                <button
                  type="button"
                  className={`tdp-route-tag${route.escalated ? ' is-up' : ''}`}
                  aria-expanded={whyShown}
                  onClick={toggleWhy}
                >
                  {routeTierTag(route)}
                </button>
              )}
            </div>
            {route && !applied && (
              <button
                type="button"
                className="tdp-route-would"
                aria-expanded={whyShown}
                onClick={toggleWhy}
              >
                {t('projects.taskRouteWould', { pick: routePick(route), level: route.level ?? '' })}
              </button>
            )}
          </div>
          <span className={`tdp-badge tone-${meta.tone}`}>{meta.label}</span>
          <SessionMarkChips marks={marks} />
        </SessionRowLink>
        {s.route?.relaxedRun && <RelaxedRunNote sentence={s.route.relaxedRun} />}
        {route && whyShown && (
          <div className="tdp-route-why">
            <div className="tdp-route-why-title">{t('projects.taskRouteWhy', { pick: routePick(route) })}</div>
            <ul>
              {route.reasons.map((reason, i) => {
                const source = reason.match(/^\[(coordinator|rule|default|escalate|explore|not-routed|classifier)\]\s*/);
                return (
                  <li key={i}>
                    {source ? <><span className="tdp-route-source">[{source[1]}]</span>{' '}{reason.slice(source[0].length)}</> : reason}
                  </li>
                );
              })}
            </ul>
            <div className="tdp-route-why-foot">{routeWhyFooter(route, t, locales)}</div>
          </div>
        )}
      </Fragment>
    );
  };

  const commentRow = (c: any) => (
    <div key={c.id} className="tdp-comment">
      <Avatar
        size={24}
        style={{ background: 'var(--brand-tint-hover)', color: 'var(--brand)', fontSize: 11, flex: 'none' }}
      >
        {initial(c.authorName)}
      </Avatar>
      <div className="tdp-comment-body">
        <div className="tdp-comment-head">
          <span className="tdp-comment-author">{c.authorName ?? t('projects.taskUnknownAuthor')}</span>
          <span className="tdp-comment-time">{when(c.createdAt)}</span>
        </div>
        <div className="tdp-comment-text md">
          <Markdown
            remarkPlugins={[remarkGfm]}
            rehypePlugins={[rehypeHighlight, mentionPlugin, rehypeReferenceGaps]}
            urlTransform={transcriptUrlTransform}
            components={{ a: MarkdownLink, img: MarkdownImage }}
          >
            {c.body}
          </Markdown>
        </div>
        <MentionDeliveryNotes
          deliveries={c.deliveries}
          mentions={c.mentions}
          agents={workspaceList}
        />
      </div>
    </div>
  );

  // The Activity timeline, oldest first. Each entry keeps the markup its old section drew.
  const activity: Array<{ key: string; at: number; node: ReactElement }> = [];
  const at = (iso?: string | null): number => (iso ? new Date(iso).getTime() : 0);
  if (task?.createdAt) {
    activity.push({
      key: 'filed',
      at: at(task.createdAt),
      node: (
        <div className="tdp-activity-row">
          <span className="tdp-activity-time">{when(task.createdAt)}</span>
          <span>
            {renderSegments(
              q.data?.creatorSession
                ? summary?.creatorName
                  ? segments('projects.taskFiledByFrom', { name: summary.creatorName, session: q.data.creatorSession.title || t('sessions.listUntitled') })
                  : segments('projects.taskFiledFrom', { session: q.data.creatorSession.title || t('sessions.listUntitled') })
                : summary?.creatorName
                  ? segments('projects.taskFiledBy', { name: summary.creatorName })
                  : segments('projects.taskFiled'),
              {
                0: (children) => <strong>{children}</strong>,
                1: (children) => (
                  <Tooltip content={t('projects.taskFiledFromHint')}>
                    <Link to={`/sessions/${encodeId(q.data.creatorSession.id)}`} className="tdp-field-link">
                      {children}
                    </Link>
                  </Tooltip>
                ),
              },
            )}
          </span>
        </div>
      ),
    });
  }
  for (const s of sessions) activity.push({ key: `run-${s.id}`, at: at(s.createdAt), node: runRow(s) });
  for (const row of evidenceRows) {
    activity.push({
      key: `evidence-${row.revision}`,
      at: at(row.submittedAt),
      node: (
        <div className="tdp-activity-row">
          <span className="tdp-activity-time">{when(row.submittedAt)}</span>
          <span><strong>{t('projects.taskActivitySubmitted', { revision: row.revision })}</strong></span>
        </div>
      ),
    });
    if (row.decision) {
      activity.push({
        key: `decision-${row.revision}`,
        at: at(row.decision.decidedAt),
        node: (
          <div className="tdp-activity-row">
            <span className="tdp-activity-time">{when(row.decision.decidedAt)}</span>
            <span>
              {renderSegments(
                segments(
                  row.decision.decision === 'CONFIRM'
                    ? (row.decision.decidedByType === 'USER' ? 'projects.taskActivityAcceptedYou' : 'projects.taskActivityAcceptedAgent')
                    : (row.decision.decidedByType === 'USER' ? 'projects.taskActivitySentBackYou' : 'projects.taskActivitySentBackAgent'),
                  { revision: row.revision },
                ),
                { 0: (children) => <strong>{children}</strong> },
              )}
            </span>
          </div>
        ),
      });
    }
  }
  for (const c of comments) activity.push({ key: `comment-${c.id}`, at: at(c.createdAt), node: commentRow(c) });
  activity.sort((a, b) => a.at - b.at);

  // Pieces both arrangements draw: the ⋯ menu, the Now card, Done means in full, and Runs with.
  const moreMenu = (
        <Menu
          open={menuOpen}
          onOpenChange={setMenuOpen}
          popupClassName="tdp-more-menu"
          items={[
              // Reopen and Run again: the presses a stopped task's header no longer draws.
              ...(reopenable
                ? [{
                    key: 'reopen',
                    icon: <RollbackOutlined />,
                    label: t('projects.taskReopenAction'),
                    onSelect: () => {
                      setMenuOpen(false);
                      setReopening(true);
                    },
                  }]
                : []),
              ...(stopped
                ? [{
                    key: 'run-again',
                    icon: <RedoOutlined />,
                    label: t('projects.taskRunAgain'),
                    disabled: executeDisabled,
                    onSelect: () => {
                      setMenuOpen(false);
                      execute.mutate({ triggerId: newRunRequestToken() });
                    },
                  }]
                : []),
              {
                key: 'follow',
                icon: <EyeOutlined />,
                label: t('projects.taskFollow'),
                onSelect: () => {
                  setMenuOpen(false);
                  setFollowOpen(true);
                },
              },
              ...(hasDependencyRelations
                ? []
                : [{
                    key: 'add-prerequisite',
                    icon: <PlusOutlined />,
                    label: t('projects.taskAddPrerequisite'),
                    disabled: !q.data,
                    onSelect: () => {
                      setMenuOpen(false);
                      setAddingPrereq(true);
                    },
                  }]),
              { type: 'separator', key: 'sep-copy' },
              {
                key: 'copy-link',
                icon: <LinkOutlined />,
                label: t('settings.sharedLinksCopyLink'),
                onSelect: () => {
                  setMenuOpen(false);
                  void copyText(taskAppUrl(taskId)).then((ok) =>
                    ok ? message.success(t('settings.sharedLinksLinkCopied')) : message.error(t('settings.sharedLinksCopyFailed')),
                  );
                },
              },
              {
                key: 'share',
                icon: <GlobalOutlined className={liveLink ? 'session-share-icon-live' : undefined} />,
                textValue: t('projects.taskShare'),
                label: liveLink ? (
                  <span className="scope-menu-row">
                    {t('projects.taskShare')}<span className="scope-menu-value">{t('settings.shareLiveLink')}</span>
                  </span>
                ) : (
                  t('projects.taskShare')
                ),
                onSelect: () => {
                  setMenuOpen(false);
                  setShareOpen(true);
                },
              },
              {
                key: 'copy-markdown',
                icon: <FileMarkdownOutlined />,
                label: t('settings.shareCopyAsMarkdown'),
                disabled: !q.data,
                onSelect: () => {
                  setMenuOpen(false);
                  if (!q.data) return;
                  void copyText(taskMarkdown(q.data, taskAppUrl(taskId), t, locales)).then((ok) =>
                    ok ? message.success(t('settings.shareMarkdownCopied')) : message.error(t('projects.taskMarkdownFailed')),
                  );
                },
              },
              { type: 'separator', key: 'sep-delete' },
              // The row's trash is hover-only, so on a touch screen this is the way to delete.
              {
                key: 'delete',
                icon: <DeleteOutlined />,
                label: t('projects.taskDeleteMenu'),
                danger: true,
                onSelect: () => {
                  setMenuOpen(false);
                  setConfirmDelete(true);
                },
              },
          ]}
          trigger={<Button ref={moreButton} variant="text" icon={<MoreOutlined />} aria-label={t('sessions.listMoreActions')} />}
        />
  );
  const nowSection = liveRun ? (
            <section className="tdp-section" aria-label={t('projects.taskNow')}>
              <div className="tdp-section-title">{t('projects.taskNow')}</div>
              <div className="tdp-now">
                <div className="tdp-now-head">
                  <Avatar size={24} style={{ background: 'var(--brand-tint-hover)', color: 'var(--brand)', fontSize: 11, flex: 'none' }}>
                    {initial(liveRun.workspace?.name ?? task?.assignee?.name)}
                  </Avatar>
                  <div className="tdp-now-who">
                    <div className="tdp-now-title">
                      {liveRunning
                        ? (liveRun.workspace?.name ?? task?.assignee?.name) != null
                          ? t('projects.taskAgentWorking', { name: liveRun.workspace?.name ?? task?.assignee?.name })
                          : t('projects.taskTheAgentWorking')
                        : liveShown
                          ? liveShown.word
                          : sessionRunStateOf(liveRun) === 'QUEUED'
                            ? sessionStatusMeta(liveRun, t).label
                            : t('settings.runnerUpdatingQueued')}
                      <SessionMarkChips marks={sessionMarks(liveRun)} />
                    </div>
                    <div className="tdp-now-sub">
                      {[
                        t('projects.taskStartedAt', { time: when(liveRun.createdAt) }),
                        liveRun.model ? modelLabel(liveRun.model) : null,
                      ]
                        .filter(Boolean)
                        .join(' · ')}
                    </div>
                  </div>
                </div>
                {progressStep || progress?.phase || progress?.message ? (
                  <div className="tdp-now-progress">
                    <div className="tdp-now-step">
                      {progressStep && <strong>{progressStep}</strong>}
                      {progress?.phase && <span>{progress.phase}</span>}
                    </div>
                    {progressPercent != null && (
                      <div className="tdp-now-bar" role="progressbar" aria-valuenow={progressPercent} aria-valuemin={0} aria-valuemax={100}>
                        <i style={{ width: `${progressPercent}%` }} />
                      </div>
                    )}
                    {progress?.message && <div className="tdp-now-message">{progress.message}</div>}
                    {progress?.lastProgressAt && (
                      <div className="tdp-now-when">{t('projects.taskLastProgress', { time: when(progress.lastProgressAt) })}</div>
                    )}
                  </div>
                ) : null}
              </div>
            </section>
  ) : null;
  const doneMeansDetail = (
    <>
            <TaskAcceptance taskId={taskId} task={q.data} projectId={q.data?.projectId} />
            {q.data?.description && (
              <div className="tdp-brief">
                <div className="tdp-acceptance-head">
                  <span className="tdp-acceptance-label">{t('projects.taskBrief')}</span>
                  {(briefOverflows || briefOpen) && (
                    <button type="button" className="tdp-link-button" aria-expanded={briefOpen} onClick={() => setBriefOpen(!briefOpen)}>
                      {briefOpen ? t('common.showLess') : t('sessions.approvalShowAll')}
                    </button>
                  )}
                </div>
                {/* Written as workspace-ready prompts — headings, lists, fenced code — so rendered as
                    Markdown, with `breaks` because they are hand-laid-out text. */}
                <div ref={briefRef} className={`tdp-prose${briefOpen ? '' : ' is-folded'}`}>
                  <MD breaks>{q.data.description}</MD>
                </div>
              </div>
            )}
    </>
  );
  const runsWithSection = (
          <section className="tdp-section">
            <div className="tdp-dependency-head">
              <div className="tdp-section-title">{t('projects.taskRunsWith')}</div>
              <button type="button" className="tdp-link-button" aria-expanded={envelopeOpen} onClick={() => setEnvelopeOpen(!envelopeOpen)}>
                {envelopeOpen ? t('common.done') : t('common.edit')}
              </button>
            </div>
            {envelopeOpen ? (
              <>
                <div className="tdp-field">
                  <span className="tdp-field-label">{t('projects.taskAssignee')}</span>
                  <Combobox
                    className="tdp-assignee-select"
                    variant="borderless"
                    value={task?.assignee?.id ?? null}
                    placeholder={t('sessions.orbitLinkUnassigned')}
                    clearable
                    loading={workspacesQ.isLoading || updateAssignee.isPending}
                    disabled={updateAssignee.isPending}
                    matchTriggerWidth={false}
                    options={workspaceList.map((a) => ({ value: a.id, label: a.name }))}
                    onValueChange={(val) => updateAssignee.mutate(val)}
                  />
                </div>
                {/* The tier the coordinator suggested (model routing §3.1), with the model and effort it
                    runs as and the reason it was given under it. A suggestion, not a pin: a failed run
                    still moves the next one up, and a model picked below wins over both. */}
                {smartSelection && (
                  <div className="tdp-field">
                    <span className="tdp-field-label">{t('projects.taskSuggested')}</span>
                    <div className="tdp-field-stack">
                      <Select<ModelHintPick['value']>
                        className="tdp-assignee-select"
                        popupClassName="tdp-hint-popup"
                        variant="borderless"
                        value={q.data?.modelHint ?? null}
                        placeholder={t('projects.taskHintNone')}
                        loading={updateModelHint.isPending}
                        disabled={updateModelHint.isPending}
                        matchTriggerWidth={false}
                        options={modelHintPicks}
                        renderValue={(value, option) => (
                          <span className="tdp-hint-value">
                            <span className={`tdp-hint-dot is-${String(value).toLowerCase()}`} />
                            {option?.label ?? value}
                          </span>
                        )}
                        renderOption={(option) => {
                          const pick = modelHintPicks.find((row) => row.value === option.value)!;
                          return (
                            <div className={`tdp-hint-option${pick.value ? '' : ' is-none'}`}>
                              {pick.value && <span className={`tdp-hint-dot is-${pick.value.toLowerCase()}`} />}
                              <div>
                                <div className="tdp-hint-option-name">{pick.label}</div>
                                <div className="tdp-hint-option-detail">{pick.detail}</div>
                              </div>
                            </div>
                          );
                        }}
                        onValueChange={(next) => {
                          const level = next || null;
                          if (level !== (q.data?.modelHint ?? null)) updateModelHint.mutate(level);
                        }}
                      />
                      {isEngine(hintEngine) && (
                        <span className="tdp-field-note is-engine">{t('projects.taskHintRunsOn', { engine: ENGINE_CLI_NAMES[hintEngine] })}</span>
                      )}
                      {q.data?.modelHint && q.data.modelHintReason && (
                        <span className="tdp-field-note">{t('projects.taskCoordinatorReason', { reason: q.data.modelHintReason })}</span>
                      )}
                    </div>
                  </div>
                )}
                <div className="tdp-field">
                  <span className="tdp-field-label">{t('sessions.listEngine')}</span>
                  <div className="tdp-field-stack">
                    <Combobox
                      className="tdp-assignee-select"
                      variant="borderless"
                      value={pinnedEngine as string | null}
                      // Unpinned is the normal case, so say what it actually does rather than "None": the
                      // assignee's engine — or, under a provider an older client pinned alone, that provider's.
                      placeholder={pinnedProvider ? ENGINE_CLI_NAMES[runEngine] : t('projects.taskAssigneeEngine', { engine: ENGINE_CLI_NAMES[assigneeEngine] })}
                      clearable
                      loading={updateRunTarget.isPending}
                      disabled={updateRunTarget.isPending}
                      matchTriggerWidth={false}
                      options={[
                        { value: '', label: t('projects.taskAssigneeOwn') },
                        {
                          label: '',
                          // Cursor CLI once a runner of the account knows it (webShowsEngine).
                          options: ALL_ENGINES.filter((engine) => webShowsEngine(engine, runnersQ.data)).map((engine) => ({
                            value: engine,
                            label: ENGINE_CLI_NAMES[engine],
                          })),
                        },
                      ]}
                      renderOption={(option) =>
                        option.value ? (
                          <span className="tdp-pin-option">
                            <BrandMark choice={engineTitleFor(option.value as AgentProvider)} size={16} />
                            {option.label}
                          </span>
                        ) : (
                          <span className="tdp-pin-option">
                            {option.label}
                            <span className="tdp-pin-detail">{ENGINE_CLI_NAMES[assigneeEngine]}</span>
                          </span>
                        )
                      }
                      renderValue={(value, option) => (
                        <span className="tdp-pin-option">
                          {isEngine(value) && <BrandMark choice={engineTitleFor(value)} size={16} />}
                          {option?.label ?? value}
                        </span>
                      )}
                      onValueChange={(val) => pinEngine(isEngine(val) ? val : null)}
                    />
                    {otherEngineRun && pinnedEngine && (
                      <span className="tdp-field-note is-engine">
                        {t(otherEngineRunPaused ? 'projects.taskRunPausedOnEngine' : 'projects.taskRunStaysOnEngine', {
                          runNumber: String(sessions.length - sessions.indexOf(otherEngineRun)),
                          currentEngine: ENGINE_CLI_NAMES[otherEngineRun.engine as AgentProvider],
                          targetEngine: ENGINE_CLI_NAMES[pinnedEngine],
                        })}
                      </span>
                    )}
                  </div>
                </div>
                <div className="tdp-field">
                  <span className="tdp-field-label">{t('sessions.pickerProvider')}</span>
                  <Combobox
                    className="tdp-assignee-select"
                    variant="borderless"
                    value={pinnedProvider}
                    placeholder={t('projects.taskEngineDefaultOf', { provider: engineDefaultLabel })}
                    clearable
                    loading={providersQ.isLoading || updateRunTarget.isPending}
                    disabled={updateRunTarget.isPending}
                    matchTriggerWidth={false}
                    // Only what the engine runs (board 6 ②): "Engine default" first, then its pools and keys.
                    options={[
                      { value: '', label: t('sessions.approvalSettingsEngineDefault') },
                      ...(pinnedOffList ? [{ value: pinnedOffList.slug, label: pinLabelOf(pinnedOffList.slug) }] : []),
                      ...[
                        { label: t('settings.pageAccountPools'), rows: pinCredentials.filter((c) => c.kind === 'pool') },
                        { label: runEngine === AgentProvider.DSH ? t('projects.taskYourDeepSeekKeys') : t('projects.taskYourKeys'), rows: pinCredentials.filter((c) => c.kind === 'key') },
                      ]
                        .filter((group) => group.rows.length > 0)
                        .map((group) => ({ label: group.label, options: group.rows.map((c) => ({ value: c.slug, label: c.label })) })),
                    ]}
                    renderOption={(option) => {
                      if (!option.value) {
                        return (
                          <span className="tdp-pin-option">
                            {option.label}
                            <span className="tdp-pin-detail">
                              {runEngine === AgentProvider.DSH ? t('projects.taskFirstDeepSeekKey') : runEngine === AgentProvider.OPENCODE ? t('projects.taskOwnSignIn') : t('projects.taskRunnerSignIn')}
                            </span>
                          </span>
                        );
                      }
                      const choice = pinCredentials.find((row) => row.slug === option.value) ?? pinnedOffList;
                      return (
                        <span className="tdp-pin-option">
                          {choice && (choice.kind === 'pool' || choice.kind === 'key') && <BrandMark choice={choice} size={16} />}
                          {option.label}
                          {choice?.labelDetail && <small className="np-label-detail">{choice.labelDetail}</small>}
                          {choice?.unavailable && <span className="tdp-pin-detail">{choice.unavailable} →</span>}
                        </span>
                      );
                    }}
                    renderValue={(value) => {
                      const choice = pinCredentials.find((row) => row.slug === value) ?? pinnedOffList;
                      return (
                        <span className="tdp-pin-option">
                          {choice && (choice.kind === 'pool' || choice.kind === 'key') && <BrandMark choice={choice} size={16} />}
                          {pinLabelOf(value)}
                          {choice?.labelDetail && <small className="np-label-detail">{choice.labelDetail}</small>}
                        </span>
                      );
                    }}
                    footer={
                      pinNotices.length > 0 ? (
                        <div className="tdp-pin-foot">
                          {pinNotices.map((notice) => (
                            <p key={notice}>{notice}</p>
                          ))}
                        </div>
                      ) : undefined
                    }
                    onValueChange={(val) => pinProvider(val || null)}
                  />
                </div>
                <div className="tdp-field">
                  <span className="tdp-field-label">{t('sessions.pickerModel')}</span>
                  <Combobox
                    className="tdp-assignee-select"
                    variant="borderless"
                    value={q.data?.model ?? null}
                    // Unpinned on an assignee with smart selection on, each run's model is picked for it.
                    // Otherwise a task in a coordinated project inherits its coordinator's model by default.
                    placeholder={
                      smartSelection
                        ? t('projects.taskSmartSelection')
                        : inheritedModel
                          ? t('projects.taskCoordinatorModel', { model: modelLabel(inheritedModel) })
                          : t('projects.taskProviderDefault')
                    }
                    clearable
                    loading={runnersQ.isLoading || updateRunTarget.isPending}
                    disabled={updateRunTarget.isPending}
                    matchTriggerWidth={false}
                    // A model the catalogue doesn't name (an id pinned by a workspace or the API) still
                    // has to render as itself rather than vanish from the box.
                    options={
                      q.data?.model && !modelOptions.some((o) => o.value === q.data.model)
                        ? [...modelOptions, { value: q.data.model, label: q.data.model }]
                        : modelOptions
                    }
                    renderOption={(picked) => (
                      <ModelOptionName option={modelOptions.find((o) => o.value === picked.value) ?? picked} />
                    )}
                    onValueChange={(val) => updateRunTarget.mutate({ model: val })}
                  />
                </div>
                <div className="tdp-field">
                  <span className="tdp-field-label">{t('projects.taskListLabel')}</span>
                  <Combobox
                    className="tdp-assignee-select"
                    variant="borderless"
                    value={q.data?.listId ?? null}
                    placeholder={t('projects.taskNoList')}
                    clearable
                    loading={taskListsQ.isLoading || updateList.isPending}
                    disabled={updateList.isPending}
                    matchTriggerWidth={false}
                    options={(taskListsQ.data ?? []).map((l) => ({ value: l.id, label: l.title }))}
                    onValueChange={(val) => updateList.mutate(val)}
                  />
                </div>
                {/* Last of the fields that can be changed, before the read-only provenance below.
                    Reads the server's own answer rather than the list-row summary, like every other
                    editable field here: the summary carries neither a schedule nor a project. */}
                <TaskScheduleEditor taskId={taskId} runAt={q.data?.runAt} projectId={q.data?.projectId} />
                {sessions.some((s: any) => isTaskRunGoing(s)) && (
                  <div className="tdp-envelope-note">{t('projects.taskChangesNextRun')}</div>
                )}
              </>
            ) : (
              <>
                <div className="tdp-envelope">
                  {envelopeChips.map((chip) => (
                    <span key={chip.label} className="tdp-envelope-chip">
                      <span className="tdp-envelope-chip-label">{chip.label}</span>
                      {chip.value}
                    </span>
                  ))}
                </div>
                <div className="tdp-envelope-note">{envelopeNote}</div>
              </>
            )}
          </section>
  );

  // ── The task run sidebar (docs/task-run-sidebar-design.md) ───────────────────────────────────
  // Docked beside a conversation, the same panel in a compact arrangement: head, what it is now and
  // what it needs, Branch, Done means as a checklist, Runs, then Runs with and Activity on a line each.
  // The full arrangement above stays the Tasks and project pages' panel and the full task page.
  const hereRun: any = hereSessionId != null
    ? sessions.find((s: any) => encodeId(s.id) === encodeId(hereSessionId)) ?? null
    : null;
  // The run this column speaks for: the conversation it sits beside, else the newest.
  const currentRun: any = hereRun ?? sessions[0] ?? null;
  const compactState = compactTaskState({
    status: String(task?.status ?? ''),
    needsYou: ownerWaiting != null || confirmHere,
    running: liveRun != null,
  });
  const failure = compactState === 'FAILED' ? taskFailureReason(currentRun) : null;
  const pill = compactState === 'FAILED'
    ? { label: failure ? t('projects.taskPillFailed', { reason: taskStatusReasonText(failure, t) }) : t('common.statusFailed'), tone: 'red' }
    : compactState === 'NEEDS_YOU'
      ? { label: latestEvidence ? t('projects.taskPillNeedsYouEvidence', { revision: latestEvidence.revision }) : t('common.needsYou'), tone: 'amber' }
      : headline;
  // The panel shows no money: a running task's pill already carries its elapsed time.
  const compactMeta = compactState === 'RUNNING' ? null : (currentRun ? shortDay(currentRun.createdAt, locales) : null);
  // This run's acceptance rounds, newest first (migration 1672); the newest across runs judges the command row.
  const rounds: TaskAcceptanceRound[] = currentRun?.acceptanceRounds ?? [];
  const newestRound: TaskAcceptanceRound | null = rounds[0]
    ?? sessions.flatMap((s: any) => (s.acceptanceRounds ?? []) as TaskAcceptanceRound[])
      .sort((a: TaskAcceptanceRound, b: TaskAcceptanceRound) => b.finishedAt.localeCompare(a.finishedAt))[0]
    ?? null;
  const executable = q.data?.completionCriterion === 'EXECUTABLE' && Boolean(q.data?.acceptanceCommand);
  const newestComment: any = comments.length > 0 ? comments[comments.length - 1] : null;
  const [doneMeansShown, setDoneMeansShown] = useState(false);
  const [activityShown, setActivityShown] = useState(false);
  const [noteShown, setNoteShown] = useState(false);
  const [outputShown, setOutputShown] = useState<string | null>(null);
  useEffect(() => {
    setDoneMeansShown(false);
    setActivityShown(false);
    setNoteShown(false);
    setOutputShown(null);
  }, [taskId]);
  // The branch the conversation works on: its own detail, the read the session page already holds.
  const branchQ = useQuery({ ...sessionQuery(hereRun ? routeId(hereSessionId) : null), enabled: compact && hereRun != null });
  const branchSession: any = branchQ.data ?? null;
  const rerunCheck = useMutation({
    mutationFn: () => api(`/tasks/${encodeURIComponent(taskId)}/rerun-check`, { method: 'POST' }),
    onSuccess: () => {
      message.success(t('projects.taskCheckRunsAgain'));
      return qc.invalidateQueries({ queryKey: ['task', taskId] });
    },
    onError: (e: Error) => message.error(t('projects.taskRerunFailed'), e.message),
  });
  const closeNotNeeded = useMutation({
    mutationFn: () => api(`/tasks/${encodeURIComponent(taskId)}`, { method: 'PATCH', body: { status: 'CANCELLED' } }),
    onSuccess: () => {
      message.success(t('projects.taskClosedNotNeeded'));
      return Promise.all([
        qc.invalidateQueries({ queryKey: ['task', taskId] }),
        qc.invalidateQueries({ queryKey: ['tasks'] }),
      ]);
    },
    onError: (e: Error) => message.error(t('projects.taskCloseFailed'), e.message),
  });
  // Accept answers the run waiting on you from here when nothing else has to be answered with it; a report
  // under review has questions of its own, which its card in the conversation asks.
  const acceptHere = useMutation({
    mutationFn: () => sendOwnerDecision(taskId, ownerWaiting?.requestId ?? null, 'CONFIRM', undefined, { reviewRecordId: null, answers: [] }),
    onSuccess: () => {
      message.success(t('projects.taskConfirmedDone'));
      return refreshOwnerConfirmationViews(qc, taskId);
    },
    onError: (e: Error) => message.error(t('projects.taskConfirmFailed'), e.message),
  });
  const openConfirmationCard = () => {
    if (ownerWaiting && (!hereRun || encodeId(ownerWaiting.sessionId) !== encodeId(hereRun.id))) {
      navigate(`/sessions/${encodeId(ownerWaiting.sessionId)}`, { state: { revealOwnerConfirmation: true } });
      return;
    }
    revealOwnerConfirmationCard();
  };
  const accept = () => {
    if (confirmHere) confirmDone.mutate();
    else if (ownerWaiting && !ownerWaiting.review) acceptHere.mutate();
    else openConfirmationCard();
  };
  // Output scrolls the conversation to the round's shell turn; a turn not drawn on this page shows its tail here.
  const showOutput = (round: TaskAcceptanceRound) => {
    const turn = document.querySelector<HTMLElement>(`[data-turn-id="${CSS.escape(round.turnId)}"]`);
    if (turn) {
      turn.scrollIntoView({ block: 'center', behavior: 'smooth' });
      return;
    }
    setOutputShown(outputShown === round.id ? null : round.id);
  };
  const roundFacts = (round: TaskAcceptanceRound) => ({
    code: String(round.exitCode ?? t('projects.taskRoundNone')),
    expected: String(round.expectedExitCode),
    time: clock(round.finishedAt, locales),
  });
  const doneMeansRows = doneMeansChecklist({
    criteria: q.data?.acceptanceCriteria ?? null,
    command: executable ? q.data.acceptanceCommand : null,
    round: newestRound,
    status: String(task?.status ?? ''),
    evidenceDecision: latestEvidence?.decision?.decision ?? null,
  });
  const branchCommits: any[] = branchSession?.branchCommits ?? [];
  const landingLine = landing?.label
    ?? (branchSession?.mergeStatus === 'merged' ? t('projects.taskMergedInto', { branch: branchSession.mergeTarget ?? mainBranch }) : null)
    ?? (compactState === 'DONE' || compactState === 'FAILED' ? t('projects.taskNotLanded')
      : compactState === 'NEEDS_YOU' ? t('projects.taskLandsAfterAccept') : t('projects.taskLandsAfterDone'));
  const runsWithLine = [
    task?.assignee?.name ?? t('sessions.orbitLinkUnassigned'),
    q.data?.model
      ? modelLabel(q.data.model)
      : latestModel
        ? modelLabel(latestModel)
        : !smartSelection && inheritedModel
          ? modelLabel(inheritedModel)
          : null,
    ENGINE_CLI_NAMES[runEngine],
  ].filter(Boolean).join(' · ');

  const compactHead = (
    <div className="tdp-compact-head">
      <div className="tdp-compact-bar">
        {backTo ? (
          <button type="button" className="tdp-compact-kicker tdp-compact-back" onClick={backTo.onBack}
            aria-label={t('projects.taskBackTo', { label: backTo.label })}>
            <LeftOutlined aria-hidden />
            <span className="tdp-compact-back-text">{backTo.label}</span>
          </button>
        ) : (
          <span className="tdp-compact-kicker">{t('sessions.ownerRequestTask')}</span>
        )}
        {moreMenu}
        <Button variant="text" icon={<CloseOutlined />} onClick={onClose} aria-label={t('common.close')} />
      </div>
      <div className="tdp-title tdp-compact-title">{task?.title ?? t('common.loading')}</div>
      <div className="tdp-meta">
        <span className={`tdp-badge tone-${pill.tone}`} data-status-pill="">{pill.label}</span>
        {compactState === 'DONE' && landing && (
          <span className={`tdp-badge tone-${landing.tone}`} data-landing-badge="">{landing.label}</span>
        )}
        {compactMeta && <span className="tdp-meta-item muted">{compactMeta}</span>}
      </div>
    </div>
  );

  const acceptanceEndMessage = (reason: string): string => {
    switch (reason) {
      case 'runner_stopped': return t('projects.taskAcceptanceEndRunnerStopped');
      case 'killed_memory': return t('projects.taskAcceptanceEndKilledMemory');
      case 'killed_signal': return t('projects.taskAcceptanceEndKilledSignal');
      case 'start_failed': return t('projects.taskAcceptanceEndStartFailed');
      case 'budget': return t('projects.taskAcceptanceEndBudget');
      case 'tool_missing': return t('projects.taskAcceptanceEndToolMissing');
      default: return ACCEPTANCE_END_MESSAGES[reason as keyof typeof ACCEPTANCE_END_MESSAGES] ?? reason;
    }
  };

  const blockedCheck = executable && newestRound?.needsAction && (task?.status === 'OPEN' || task?.status === 'IN_PROGRESS') ? (
    <section className="tdp-section" aria-label={t('projects.projectItemCheckUnavailable')}>
      <div className="tdp-section-title">{t('projects.projectItemCheckUnavailable')}</div>
      {newestRound.endReason && newestRound.endReason !== 'exited' && <p>{acceptanceEndMessage(newestRound.endReason)}</p>}
      <EditUnavailableCheck key={newestRound.id} taskId={taskId} command={q.data.acceptanceCommand}
        timeout={q.data.acceptanceTimeoutSeconds} expected={q.data.acceptanceExpectedExitCode} />
      <Button variant="primary" loading={rerunCheck.isPending} onClick={() => rerunCheck.mutate()}>{t('projects.projectActionRunCheckAgain')}</Button>
    </section>
  ) : null;

  const compactStateBlock =
    compactState === 'RUNNING' ? (
      <div className="tdp-state is-running" data-block="state">{nowSection}</div>
    ) : compactState === 'NEEDS_YOU' ? (
      <section className="tdp-state is-needs-you" data-block="state" aria-label={t('projects.taskReviewEvidence')}>
        <div className="tdp-state-title">{t('projects.taskReviewEvidence')}</div>
        {latestEvidence?.evidence?.claim?.trim() ? (
          <div className="tdp-state-claim">{latestEvidence.evidence.claim.trim()}</div>
        ) : null}
        {(latestEvidence?.evidence?.checks ?? []).length > 0 && (
          <ul className="tdp-checklist">
            {(latestEvidence?.evidence?.checks ?? []).map((check, i) => (
              <li key={`${check.kind}-${check.ref}-${i}`} className={check.succeeded === false ? 'is-failed' : 'is-passed'}>
                <span className="tdp-check-mark">{check.succeeded === false ? '✕' : '✓'}</span>
                <span>{evidenceCheckText(check, t, latestEvidence?.citations?.[i]?.label)}</span>
              </li>
            ))}
          </ul>
        )}
        <div className="tdp-state-actions">
          <Button variant="primary" loading={acceptHere.isPending || confirmDone.isPending} onClick={accept}>{t('sessions.approvalAccept')}</Button>
          <Button onClick={openConfirmationCard}>{t('projects.evidenceDecisionSendBack')}</Button>
        </div>
      </section>
    ) : compactState === 'DONE' ? (
      <section className="tdp-state is-done" data-block="state" aria-label={t('projects.taskDelivered')}>
        <div className="tdp-state-title">{t('projects.taskDelivered')}</div>
        <ul className="tdp-checklist">
          <li className="is-passed">
            <span className="tdp-check-mark">✓</span>
            <span>
              {latestEvidence?.decision?.decision === 'CONFIRM'
                ? t('projects.taskEvidenceAcceptedAt', { revision: latestEvidence.revision, time: clock(latestEvidence.decision.decidedAt, locales) })
                : newestRound && newestRound.exitCode === newestRound.expectedExitCode
                  ? t('projects.taskCheckExitedAt', { code: String(newestRound.exitCode), time: clock(newestRound.finishedAt, locales) })
                  : t('common.statusDone')}
            </span>
          </li>
          <li className={landing && landing.tone === 'green' ? 'is-passed' : 'is-pending'}>
            <span className="tdp-check-mark">{landing && landing.tone === 'green' ? '✓' : '○'}</span>
            <span>
              {landingLine}
            </span>
          </li>
        </ul>
      </section>
    ) : compactState === 'FAILED' ? (
      <section className="tdp-state is-failed" data-block="state" aria-label={t('projects.taskWhyFailed')}>
        <div className="tdp-state-title">{t('projects.taskWhyFailed')}</div>
        {rounds.length > 0 ? (
          <ul className="tdp-checklist tdp-rounds">
            {rounds.map((round) => {
              const problem = round.endReason && round.endReason !== 'exited' ? acceptanceEndMessage(round.endReason) : null;
              const passed = round.exitCode === round.expectedExitCode;
              return (
                <li key={round.id} className={problem ? 'is-pending' : passed ? 'is-passed' : 'is-failed'}>
                  <span className="tdp-check-mark">{problem ? '–' : passed ? '✓' : '✕'}</span>
                  <span>
                    {problem
                      ? round.branchSha
                        ? renderSegments(
                            segments('projects.taskRoundProblemOn', { problem, time: clock(round.finishedAt, locales), sha: round.branchSha.slice(0, 7) }),
                            { 0: (children) => <code>{children}</code> },
                          )
                        : t('projects.taskRoundProblem', { problem, time: clock(round.finishedAt, locales) })
                      : round.branchSha
                        ? renderSegments(
                            segments('projects.taskRoundOn', { ...roundFacts(round), sha: round.branchSha.slice(0, 7) }),
                            { 0: (children) => <code>{children}</code> },
                          )
                        : t('projects.taskRound', roundFacts(round))}
                    {' · '}
                    <button type="button" className="tdp-link-button" onClick={() => showOutput(round)}>{t('sessions.transcriptOutput')}</button>
                    {outputShown === round.id && (
                      <pre className="tdp-round-output">{round.outputTail || t('projects.taskRoundNoOutput')}</pre>
                    )}
                  </span>
                </li>
              );
            })}
          </ul>
        ) : currentRun?.error ? (
          <div className="tdp-state-claim">{currentRun.error}</div>
        ) : null}
        {newestComment && (
          <div className="tdp-state-note">
            <span className="tdp-state-note-mark">↳</span>
            <span>
              {t('projects.taskLatestNote', {
                author: newestComment.authorName ?? t('projects.taskUnknownAuthor'),
                date: shortDay(newestComment.createdAt, locales) ?? '',
              })}
              {noteShown ? (
                <span className="tdp-comment-text md"><MD breaks>{newestComment.body}</MD></span>
              ) : (
                firstLine(newestComment.body)
              )}
              {' '}
              <button type="button" className="tdp-link-button" aria-expanded={noteShown} onClick={() => setNoteShown(!noteShown)}>
                {noteShown ? t('common.showLess') : t('projects.taskReadNote')}
              </button>
            </span>
          </div>
        )}
        <div className="tdp-state-actions">
          {executable && (
            <Button variant="primary" loading={rerunCheck.isPending} onClick={() => rerunCheck.mutate()}>{t('projects.taskRerunCheck')}</Button>
          )}
          <Button
            variant={executable ? undefined : 'primary'}
            loading={execute.isPending}
            disabled={executeDisabled}
            onClick={() => execute.mutate({ triggerId: newRunRequestToken() })}
          >
            {t('projects.taskRetry')}
          </Button>
          <Button loading={closeNotNeeded.isPending} onClick={() => closeNotNeeded.mutate()}>{t('projects.taskCloseNotNeeded')}</Button>
        </div>
      </section>
    ) : null;

  const compactBody = (
    <div className="tdp-body tdp-compact-body">
      {blockedCheck ?? compactStateBlock}
      {branchSession?.branch ? (
        <section className="tdp-section" data-block="branch" aria-label={t('sessions.approvalMergeBranch')}>
          <div className="tdp-section-title">{t('sessions.approvalMergeBranch')}</div>
          <dl className="tdp-kv">
            <dt>{t('sessions.approvalMergeBranch')}</dt>
            <dd><code className="tdp-kv-mono">{branchSession.branch}</code></dd>
            <dt>{t('projects.taskVsMain', { branch: mainBranch })}</dt>
            <dd>{branchSession.branchMerged ? t('projects.taskInMain', { branch: mainBranch }) : t('projects.taskAhead', { count: String(branchCommits.length) })}</dd>
            {branchCommits.length > 0 && !branchSession.branchMerged ? (
              <>
                <dt>{t('projects.taskCommitsLeft')}</dt>
                <dd>
                  {branchCommits.slice(0, 3).map((c: any) => (
                    <div key={c.sha} className="tdp-kv-commit"><code>{c.sha.slice(0, 7)}</code> {c.subject}</div>
                  ))}
                  {branchCommits.length > 3 && <div className="tdp-muted">{t('projects.taskMoreCommits', { count: String(branchCommits.length - 3) })}</div>}
                </dd>
              </>
            ) : null}
            <dt>{t('sessions.projectJobLanding')}</dt>
            <dd>{landingLine}</dd>
          </dl>
        </section>
      ) : null}
      <section className="tdp-section" data-block="done-means" aria-label={t('projects.taskDoneMeans')}>
        <div className="tdp-section-title">{t('projects.taskDoneMeans')}</div>
        <ul className="tdp-checklist">
          {doneMeansRows.map((row) => (
            <li key={row.key} className={`is-${row.mark}`}>
              <span className="tdp-check-mark">{row.mark === 'passed' ? '✓' : row.mark === 'failed' ? '✕' : '○'}</span>
              {row.code ? <code>{row.text}</code> : <span>{inlineCode(row.text)}</span>}
            </li>
          ))}
        </ul>
        <div className="tdp-line-row">
          <span className="tdp-muted">{t('projects.taskCriteriaAndBrief')}</span>
          <button type="button" className="tdp-link-button" aria-expanded={doneMeansShown} onClick={() => setDoneMeansShown(!doneMeansShown)}>
            {doneMeansShown ? t('sessions.optimizerHide') : t('sessions.optimizerShow')}
          </button>
        </div>
        {doneMeansShown && doneMeansDetail}
      </section>
      {sessions.length > 0 && (
        <section className="tdp-section" data-block="runs" aria-label={t('projects.taskRuns')}>
          <div className="tdp-section-title">{t('projects.taskRuns')}</div>
          {sessions.map((s: any, i: number) => {
            const here = hereRun != null && s.id === hereRun.id;
            const sub = shortDay(s.createdAt, locales);
            const row = (
              <>
                <span className={`tdp-dot ${sessionDisplayState(s, t)?.phase ?? sessionRunStateOf(s)}`} />
                <span>
                  <strong>{t('projects.taskRunNumber', { number: String(sessions.length - i) })}</strong>
                  {sub && ` · ${sub}`}
                  {here && <span className="tdp-muted">{t('projects.taskHereSuffix')}</span>}
                </span>
              </>
            );
            return here ? (
              <div key={s.id} className="tdp-compact-run is-here" aria-current="page">{row}</div>
            ) : (
              <Link key={s.id} className="tdp-compact-run" to={`/sessions/${encodeId(s.id)}`}>{row}</Link>
            );
          })}
        </section>
      )}
      <section className="tdp-section" data-block="runs-with" aria-label={t('projects.taskRunsWith')}>
        {envelopeOpen ? (
          runsWithSection
        ) : (
          <div className="tdp-line-row">
            <span className="tdp-muted">{runsWithLine}</span>
            <button type="button" className="tdp-link-button" aria-expanded={false} onClick={() => setEnvelopeOpen(true)}>{t('common.edit')}</button>
          </div>
        )}
      </section>
      <section className="tdp-section" data-block="activity" aria-label={t('projects.taskActivity')}>
        <button type="button" className="tdp-line-row tdp-line-button" data-row-focus aria-expanded={activityShown} onClick={() => setActivityShown(!activityShown)}>
          <span className="tdp-muted">
            {q.data?.creatorSession
              ? t('projects.taskActivityFiledFrom', {
                  count: String(activity.length),
                  session: q.data.creatorSession.title || t('sessions.listUntitled'),
                })
              : t('projects.taskActivityCount', { count: String(activity.length) })}
          </span>
          <RightOutlined className={activityShown ? 'is-open' : undefined} aria-hidden />
        </button>
        {activityShown && activity.map((item) => <Fragment key={item.key}>{item.node}</Fragment>)}
      </section>
    </div>
  );

  return (
    <SidePanel
      ref={attachPanel}
      mode={mode}
      label={t('projects.taskDetailsLabel')}
      onClose={onClose}
      className={`task-detail-panel${docked ? ' is-docked' : ''}${compact ? ' is-compact' : ''}`}
      width={customized && !docked && !phone ? width : undefined}
      resize={docked ? undefined : { handleProps: {
        ...handleProps, 'aria-label': t('projects.taskDetailsResize'), className: `tdp-resizer${resizing ? ' resizing' : ''}`,
      } }}
    >
      {compact ? compactHead : (
      <div className="tdp-head has-toolbar">
        {/* The header's first row: the project on the left, the presses on the right. The title is
            the row below it and has the panel's whole width, which beside a conversation (420px)
            beside the presses was ~180px and split identifiers mid-word (docs/mocks/task-panel-header). */}
        <div className="tdp-toolbar">
          {/* The project it is filed under. Its tasks are not listed on the Tasks page, so a task
              opened from a link names the project, and says so when the project was cancelled. */}
          {q.data?.project && (
            <div className="tdp-project-line">
              <ProjectOutlined />
              <Link to={`/projects/${q.data.project.id}`}>{q.data.project.title}</Link>
              {q.data.project.status === 'CANCELLED' && (
                <span className="tdp-badge tone-muted">{t('common.statusCancelled')}</span>
              )}
            </div>
          )}
          <div className="tdp-head-actions">
            {ownerWaiting ? (
              // A run is waiting on the owner: its card in that session is where this is answered,
              // so the panel only takes the reader there. While its report is still with its reviewer
              // the pointer says so, in the quieter tone, as the session's row does (contract §5 N3).
              <Link
                className={`tdp-owner-confirmation-pointer${
                  ownerWaiting.review?.state === 'UNDER_REVIEW' ? ' is-under-review' : ''}`}
                to={`/sessions/${encodeId(ownerWaiting.sessionId)}`}
                state={{ revealOwnerConfirmation: true }}
              >
                {ownerWaiting.review?.state === 'UNDER_REVIEW' ? t('projects.taskUnderReview') : t('projects.taskWaitingConfirmation')}
              </Link>
            ) : confirmHere ? (
              <Button loading={confirmDone.isPending} onClick={() => confirmDone.mutate()}>
                {t('sessions.cardsBusinessConfirmDone')}
              </Button>
            ) : null}
            {/* A run of this task is going and this panel knows which one, so the header's press is
                the way into it. It replaces a disabled button reading "Running" — true, and the one
                thing a reader who wants to see it cannot act on. */}
            {entry.kind === 'OPEN_RUN' && entry.href ? (
              <Tooltip content={entry.hint}>
                <Link to={entry.href}>
                  <Button icon={<ArrowRightOutlined />} variant="primary">
                    {entry.label}
                  </Button>
                </Link>
              </Tooltip>
            ) : stopped ? null : (
              <Tooltip content={executeHint}>
                <span style={{ display: 'inline-flex' }}>
                  <Button
                    variant="primary"
                    icon={<PlayCircleOutlined />}
                    loading={running}
                    disabled={executeDisabled}
                    onClick={() => execute.mutate({ triggerId: newRunRequestToken() })}
                    style={executeDisabled ? { pointerEvents: 'none' } : undefined}
                  >
                    {running
                      ? t('common.running')
                      : completionOwned
                        ? verificationSubjectAction(q.data?.status, q.data?.verificationState, t).label
                        : entry.kind === 'RETRY'
                          ? entry.label
                          : t('sessions.transcriptCapacityRunNow')}
                  </Button>
                </span>
              </Tooltip>
            )}
          </div>
          {/* The panel's own two window buttons, siblings of the actions rather than part of them, so
              they stay at the row's right end when a long action label wraps the actions.
              The row's trash is hover-only, so without this a touch screen has no way to delete. */}
          {/* Two words for two links (docs/share-links-design.md §8): Copy link is the signed-in
              address, for yourself; Share… is the public one. Copy as Markdown needs neither. */}
          {moreMenu}
          <Button variant="text" icon={<CloseOutlined />} onClick={onClose} aria-label={t('common.close')} />
        </div>
        <div className="tdp-head-main">
          {q.data?.project?.status === 'CANCELLED' && (
            <div className="tdp-project-note">{t('projects.taskProjectCancelledNote')}</div>
          )}
          <div className="tdp-title">{task?.title ?? t('common.loading')}</div>
          <div className="tdp-meta">
            <span className={`tdp-badge tone-${headline.tone}`}>{headline.label}</span>
            {/* DONE is not landed: the landing gets its own badge beside the status, never in it. */}
            {landing && (
              <span className={`tdp-badge tone-${landing.tone}`} data-landing-badge="">{landing.label}</span>
            )}
            {task?.id && <WaitingOnYouTaskBadge taskId={task.id} />}
            {supersession && <span className="tdp-meta-item muted">· {supersession}</span>}
            {task?.assignee && (
              <span className="tdp-meta-item">
                <Avatar size={18} style={{ background: 'var(--brand-tint-hover)', color: 'var(--brand)', fontSize: 10 }}>
                  {initial(task.assignee.name)}
                </Avatar>
                {task.assignee.name}
              </span>
            )}
            {latestModel && <span className="tdp-meta-item muted">{modelLabel(latestModel)}</span>}
          </div>
          {/* A task forked from a session says where its checkout came from, in the server's own
              words (docs/task-fork-from-session-design.md §2.3). Absent on an older server. */}
          {q.data?.forkSource && <div className="tdp-fork-source">{q.data.forkSource}</div>}
          {/* No account that could run it can run now (§7.5): the provider's words, the next try, and where to look. */}
          {q.data?.accountHold && <div className="tdp-account-hold"><TaskAccountHoldNote hold={q.data.accountHold} /></div>}
          {/* A task that starts when its condition holds says what it waits for (condition-triggers design §6.2):
              "Waiting for: 3 or more OSDs are in", while the condition has not fired. */}
          {q.data?.startWhen?.waitingLine && (
            <div className="tdp-start-when" data-start-when="">
              <GaugeIcon />
              <span>{startWhenWaitingLine(q.data.startWhen.text, t)}</span>
            </div>
          )}
          {/* How this row is judged, which nothing else on the page said: a row whose completion
              is owned by a check has no work of its own, and every other row names the method
              that settles it. */}
          {judgment && (
            <div className={`tdp-judgment is-${judgment.icon}`}>
              {judgment.icon === 'gate' ? <SafetyOutlined /> : <CheckOutlined />}
              <span>{judgment.text}</span>
            </div>
          )}
        </div>
      </div>
      )}

      {q.isLoading ? (
        <div className="tdp-loading">
          <Spinner />
        </div>
      ) : q.isError ? (
        <div className="tdp-empty">{t('projects.taskLoadFailed')}</div>
      ) : compact ? (
        compactBody
      ) : (
        <div className="tdp-body">
          {showVerifierCard && (
            <section className="tdp-verifier">
              <div className="tdp-verifier-head">{t('projects.taskVerifierHeading')}</div>
              {verifier ? (
                <div className="tdp-verifier-row">
                  <span className="tdp-verifier-title">{verifier.title}</span>
                  <span className={`tdp-badge tone-${verifierOutcome(verifier, t).tone}`}>
                    {verifierOutcome(verifier, t).label}
                  </span>
                  <Button size="small" onClick={() => onOpenTask(verifier.id)}>
                    {t('projects.taskVerifierView')}
                  </Button>
                </div>
              ) : (
                <div className="tdp-verifier-empty">{t(VERIFICATION_SUBJECT_HINT.MISSING)}</div>
              )}
            </section>
          )}
          {/* What the agent is doing now: the run that is going, and the position it last reported
              (task_progress_report). A run that never reported shows its first line alone. */}
          {blockedCheck ?? nowSection}
          {/* What the work delivered, and on what grounds: the newest evidence version and its
              decision. The header's "Judged by · submitted evidence" points here. */}
          {latestEvidence && (
            <section className="tdp-section" aria-label={t('projects.taskEvidenceTitle')}>
              <div className="tdp-section-title">{q.data?.status === 'DONE' ? t('projects.taskDelivered') : t('projects.taskEvidenceTitle')}</div>
              <div className={`tdp-evidence tone-${evidenceOutcome(latestEvidence, t).tone}`}>
                <div className="tdp-evidence-head">
                  <span className={`tdp-badge tone-${evidenceOutcome(latestEvidence, t).tone}`}>
                    {evidenceOutcome(latestEvidence, t).label}
                  </span>
                  <span className="tdp-evidence-meta">{evidenceMeta(latestEvidence, when, t)}</span>
                </div>
                {latestEvidence.evidence?.claim?.trim() ? (
                  <div className={`tdp-evidence-claim${evidenceOpen ? '' : ' is-folded'}`}>{latestEvidence.evidence.claim.trim()}</div>
                ) : null}
                {(latestEvidence.evidence?.checks ?? []).length > 0 && (
                  <ul className="tdp-evidence-checks">
                    {(latestEvidence.evidence?.checks ?? []).map((check, i) => evidenceCheckShown(check, i, evidenceOpen) && (
                      <li key={`${check.kind}-${check.ref}-${i}`}>
                        <span className={`tdp-evidence-mark${check.succeeded === false ? ' is-failed' : ''}`}>
                          {check.succeeded === false ? '✕' : check.succeeded === true ? '✓' : '•'}
                        </span>
                        <span>{evidenceCheckText(check, t, latestEvidence.citations?.[i]?.label)}</span>
                      </li>
                    ))}
                  </ul>
                )}
                {(latestEvidence.evidence?.gaps ?? []).length > 0 && (
                  <div className="tdp-evidence-gaps">
                    <div className="tdp-evidence-gaps-title">{t('projects.taskNotCovered')}</div>
                    <ul>
                      {(latestEvidence.evidence?.gaps ?? []).slice(0, evidenceOpen ? undefined : EVIDENCE_FOLD.gaps).map((gap, i) => (
                        <li key={i}><span className={evidenceOpen ? undefined : 'is-folded'}>{gap}</span></li>
                      ))}
                    </ul>
                  </div>
                )}
                {evidenceFolds(latestEvidence) && (
                  <button type="button" className="tdp-link-button tdp-evidence-more" aria-expanded={evidenceOpen}
                    onClick={() => setEvidenceOpenKey(evidenceOpen ? null : evidenceKey)}>
                    {evidenceOpen ? t('common.showLess') : t('sessions.messageShowMore')}
                  </button>
                )}
                {latestEvidence.decision?.decision === 'SEND_BACK' && latestEvidence.decision.note ? (
                  <div className="tdp-evidence-note">{latestEvidence.decision.note}</div>
                ) : null}
              </div>
            </section>
          )}
          {landing ? (
            <section className="tdp-section" aria-label={t('projects.taskLandingLabel')}>
              <div className="tdp-section-title">{t('sessions.projectJobLanding')}</div>
              <LandTaskStatus integration={q.data.integration} taskStatus={q.data.status} main={mainBranch} />
            </section>
          ) : null}
          {/* The contract first: what done means and who decides it, then the instructions the agent
              was given, folded — they are written for the agent, and they are long. */}
          <section className="tdp-section">
            <div className="tdp-section-title">{t('projects.taskDoneMeans')}</div>
            {doneMeansDetail}
          </section>

          {/* Where the task sits in the plan: a sentence first, the graph on demand. A task with no
              relations has no section; ⋯ → Add a prerequisite opens it. */}
          {(hasDependencyRelations || addingPrereq) && (
            <section className="tdp-section">
              <div className="tdp-dependency-head">
                <div className="tdp-section-title">{t('projects.taskInPlan')}</div>
                {hasDependencyRelations && (
                  <span className="tdp-dependency-summary">
                    {t(dependencyGraph.truncated ? 'projects.taskConnectedLoaded' : 'projects.taskSharedConnected', {
                      connected: String(connectedCount),
                      upstream: String(upstreamCount),
                      downstream: String(downstreamCount),
                    })}
                  </span>
                )}
                {hasDependencyRelations && (
                  <button type="button" className="tdp-link-button" aria-expanded={planOpen} onClick={() => setPlanOpen(!planOpen)}>
                    {planOpen ? t('projects.taskHideGraph') : t('projects.taskShowGraph')}
                  </button>
                )}
              </div>
              {blocked && (
                <div className={`tdp-dependency-notice${dependencyState === 'BLOCKED_FAILED' ? ' is-failed' : ''}`}>
                  {dependencyState === 'BLOCKED_FAILED'
                    ? t('projects.taskPrerequisiteFailed', { count: failedDirectPrerequisites })
                    : t('projects.taskPrerequisitesComplete', {
                        done: String(completedDirectPrerequisites),
                        total: String(dependsOn.length),
                      })}
                </div>
              )}

              {hasDependencyRelations && planSentenceText && <div className="tdp-plan-say">{planSentenceText}</div>}
              {planOpen && (
                <>
                  <Segmented<'graph' | 'list'>
                    size="small"
                    className="tdp-dependency-view"
                    value={dependencyView}
                    options={[
                      { label: t('projects.taskViewGraph'), value: 'graph' },
                      { label: t('projects.taskListLabel'), value: 'list' },
                    ]}
                    onValueChange={setDependencyViewOverride}
                    aria-label={t('projects.taskDependencyView')}
                  />

                  {dependencyGraphQ.isError && hasDependencyRelations && (
                    <div className="tdp-dependency-graph-error" role="alert">
                      {t('projects.taskGraphPartial')}
                    </div>
                  )}
                  {!hasDependencyRelations ? (
                    <div className="tdp-muted">{t('projects.taskNoDependencies')}</div>
                  ) : dependencyView === 'graph' ? (
                    dependencyGraphQ.isLoading ? (
                      <div className="tdp-dependency-graph-loading"><Spinner size="small" /></div>
                    ) : (
                      <LazyBoundary fallback={<div className="tdp-dependency-graph-loading"><Spinner size="small" /></div>} failed={null}>
                        <LazyTaskDependencyGraph
                          graph={dependencyGraph}
                          title={task?.title ?? t('projects.taskCurrentTask')}
                          onOpenTask={onOpenTask}
                          onRemoveDependency={(id) => removeDependency.mutate(id)}
                          onExpandBranch={async (aggregate) => {
                            await expandDependencyBranch.mutateAsync({
                              aggregate,
                              focusTaskId: taskId,
                              baseStructureKey: dependencyGraphBaseStructureKey,
                            });
                          }}
                          expandingBranchKey={
                            expandDependencyBranch.isPending
                              ? expandDependencyBranch.variables?.aggregate.branchKey ?? null
                              : null
                          }
                          removingTaskId={removeDependency.isPending ? removeDependency.variables : null}
                        />
                      </LazyBoundary>
                    )
                  ) : (
                    <TaskDependencyList
                      graph={dependencyGraph}
                      onOpenTask={onOpenTask}
                      onRemoveDependency={(id) => removeDependency.mutate(id)}
                      removingTaskId={removeDependency.isPending ? removeDependency.variables : null}
                    />
                  )}
                  {dependencyTruncationState && (
                    <div className="tdp-dependency-truncated">
                      {dependencyTruncationState === 'expandable'
                        ? dependencyGraph.limits?.maxEdges
                          ? t('projects.taskGraphLimitedEdges', {
                              depth: String(dependencyGraph.limits.maxDepth ?? 8),
                              nodes: String(dependencyGraph.limits.maxNodes ?? 100),
                              edges: String(dependencyGraph.limits.maxEdges),
                            })
                          : t('projects.taskGraphLimited', {
                              depth: String(dependencyGraph.limits?.maxDepth ?? 8),
                              nodes: String(dependencyGraph.limits?.maxNodes ?? 100),
                            })
                        : t('projects.taskGraphLimitReached')}
                    </div>
                  )}

                </>
              )}
              {(planOpen || addingPrereq) && (
                <>
                  <Combobox
                    style={{ width: '100%', marginTop: 8 }}
                    placeholder={t('projects.taskAddPrerequisitePlaceholder')}
                    value={null}
                    filter={false}
                    onSearch={setDependencyQuery}
                    loading={dependencyTasksQ.isLoading || addDependency.isPending}
                    matchTriggerWidth={false}
                    options={dependencyOptions}
                    onValueChange={(val) => {
                      if (val) addDependency.mutate(val);
                      setDependencyQuery('');
                    }}
                  />

                </>
              )}
              {dependsOn.length > 0 && (
                <div
                  style={{ display: 'flex', alignItems: 'center', gap: 8, marginTop: 10, fontSize: 13 }}
                >
                  <Switch
                    size="small"
                    checked={task?.autoRunWhenReady ?? true}
                    loading={setAutoRun.isPending}
                    onCheckedChange={(v) => setAutoRun.mutate(v)}
                  />
                  <span>{t('projects.taskAutoRunLabel')}</span>
                </div>
              )}
            </section>
          )}

          {/* The envelope a person sets once: who runs the task and on what. One line at rest; Edit
              opens every field it had before. */}
          {runsWithSection}

          {/* The files the WORK needs. Shown when there are some, or while the envelope is open. */}
          {(envelopeOpen || (q.data?.attachments ?? []).length > 0) && (
            <TaskInputs taskId={taskId} inputs={q.data?.attachments ?? []} />
          )}

          {/* Unit L7, only when it says something the header does not: a crossing, a blocker, or work
              counting towards another project. */}
          <TaskAttributionNotice taskId={taskId} projectId={q.data?.projectId} />

          {/* Who is waiting on this task, when anything is. Follow task is in ⋯. */}
          <TaskFollowedBy taskId={taskId} hideWhenEmpty />

          {/* One timeline: when the task was filed, its runs, its evidence and decisions, and the
              comments — oldest first, so the newest sits above the composer. */}
          <section className="tdp-section">
            <div className="tdp-section-title">{t('projects.taskActivity')}</div>
            {activity.map((item) => (
              <Fragment key={item.key}>{item.node}</Fragment>
            ))}
          </section>
        </div>
      )}

      {/* Docked beside a conversation, the conversation's own composer is the one to write in. */}
      {!compact && (
      <div className="tdp-compose">
        {showMention && (
          <div className="tdp-mention-menu">
            {mentionMatches.map((a, i) => (
              <div
                key={a.id}
                className={`tdp-mention-item ${i === mentionIdx ? 'active' : ''}`}
                onMouseDown={(e) => {
                  e.preventDefault();
                  pickMention(a);
                }}
                onMouseEnter={() => setMentionIndex(i)}
              >
                <Avatar
                  size={18}
                  style={{ background: 'var(--brand-tint-hover)', color: 'var(--brand)', fontSize: 10, flex: 'none' }}
                >
                  {initial(a.name)}
                </Avatar>
                <span className="tdp-mention-name">{a.name}</span>
                {!a.runnerId && <span className="tdp-mention-norunner">{t('projects.taskNoRunner')}</span>}
              </div>
            ))}
          </div>
        )}
        {runTarget && (
          <Segmented<'run' | 'comment'>
            size="small"
            className="tdp-compose-target"
            value={composeTarget}
            options={[
              { label: t('projects.taskToTheRun'), value: 'run' },
              { label: t('projects.taskComment'), value: 'comment' },
            ]}
            onValueChange={setComposeTo}
            aria-label={t('projects.taskSendTo')}
          />
        )}
        <Textarea
          ref={taRef}
          value={draft}
          onChange={(e) => {
            setDraft(e.target.value);
            setCaret(e.target.selectionStart ?? e.target.value.length);
          }}
          onSelect={(e) => setCaret((e.target as HTMLTextAreaElement).selectionStart ?? 0)}
          placeholder={
            composeTarget === 'run'
              ? task?.assignee?.name != null
                ? t('projects.taskMessageAgent', { name: task.assignee.name })
                : t('projects.taskMessageTheAgent')
              : t('projects.taskCommentPlaceholder')
          }
          autoSize={{ minRows: 1, maxRows: 4 }}
          onKeyDown={(e) => {
            if (showMention) {
              if (e.key === 'ArrowDown') {
                e.preventDefault();
                setMentionIndex((i) => (i + 1) % mentionMatches.length);
                return;
              }
              if (e.key === 'ArrowUp') {
                e.preventDefault();
                setMentionIndex((i) => (i - 1 + mentionMatches.length) % mentionMatches.length);
                return;
              }
              if (e.key === 'Enter' && !e.metaKey && !e.ctrlKey) {
                e.preventDefault();
                pickMention(mentionMatches[mentionIdx]);
                return;
              }
              if (e.key === 'Escape') {
                e.preventDefault();
                setMentionDismissed(true);
                return;
              }
            }
            if ((e.metaKey || e.ctrlKey) && e.key === 'Enter') {
              e.preventDefault();
              submit();
            }
          }}
        />
        <Button variant="primary" onClick={submit} loading={addComment.isPending} disabled={!draft.trim()}>
          {t('sessions.composerSend')}
        </Button>
      </div>
      )}

      <Dialog
        open={reopening}
        title={t('projects.taskReopenTitle')}
        className="tdp-reopen-dialog"
        onClose={() => {
          reopen.reset();
          setReopening(false);
        }}
        footer={
          <>
            <Button
              onClick={() => {
                reopen.reset();
                setReopening(false);
              }}
            >
              {t('common.back')}
            </Button>
            <Button variant="primary" loading={reopen.isPending} onClick={() => reopen.mutate()}>
              {t('sessions.ownerRequestReopen')}
            </Button>
          </>
        }
      >
        {reopenParagraphs(task, t).map((paragraph) => (
          <p key={paragraph.text} className={`tdp-reopen-paragraph${paragraph.strong ? ' is-strong' : ''}`}>
            {paragraph.strong ? <strong>{paragraph.text}</strong> : paragraph.text}
          </p>
        ))}
        {/* The server's own sentence, where the press earned one. Kept inside the question rather
            than behind it: the reader is still deciding, and a refusal is part of what they are
            deciding with. */}
        {reopen.error ? (
          <Alert type="error" title={t('projects.taskReopenRefused')} description={(reopen.error as Error).message} />
        ) : null}
      </Dialog>
      <Dialog
        open={confirmDelete}
        title={t('projects.taskDeleteTitle')}
        onClose={() => setConfirmDelete(false)}
        footer={
          <>
            <Button onClick={() => setConfirmDelete(false)}>{t('common.cancel')}</Button>
            <Button
              variant="primary"
              danger
              loading={deleting}
              onClick={() => {
                setConfirmDelete(false);
                onDelete();
              }}
            >
              {t('common.delete')}
            </Button>
          </>
        }
      >
        <p>{t('projects.taskDeleteBody')}</p>
      </Dialog>
      {followOpen && (
        <WatchEditorModal
          targets={[{ kind: 'TASK', id: taskId }]}
          onClose={() => setFollowOpen(false)}
        />
      )}
      <ShareModal
        open={shareOpen}
        onClose={() => setShareOpen(false)}
        kind="TASK"
        rootId={taskId}
        returnFocus={moreButton}
      />
    </SidePanel>
  );
}

function EditUnavailableCheck({ taskId, command, timeout, expected }: {
  taskId: string; command: string; timeout: number | null; expected: number;
}) {
  const qc = useQueryClient();
  const [text, setText] = useState(command);
  const [seconds, setSeconds] = useState(String(timeout ?? ''));
  const limit = seconds ? Number(seconds) : null;
  const validLimit = limit == null || (Number.isInteger(limit) && limit >= 1 && limit <= 86400);
  const save = useMutation({
    mutationFn: () => api(`/tasks/${encodeURIComponent(taskId)}`, {
      method: 'PATCH',
      body: { acceptanceCommand: text, acceptanceExpectedExitCode: expected, acceptanceTimeoutSeconds: limit },
    }),
    onSuccess: () => qc.invalidateQueries({ queryKey: ['task', taskId] }),
  });
  return (
    <details id="edit-check" open={typeof window !== 'undefined' && window.location.hash === '#edit-check'}>
      <summary>Edit check</summary>
      <label>Command (expected exit {expected})
        <Textarea value={text} onChange={(e) => setText(e.target.value)} />
      </label>
      <label>Time limit in seconds (1 to 86400)
        <Input type="number" min={1} max={86400} placeholder="3600" invalid={!validLimit} value={seconds} onChange={(e) => setSeconds(e.target.value)} />
      </label>
      <Button loading={save.isPending} disabled={!text.trim() || !validLimit} onClick={() => save.mutate()}>Save check</Button>
      {save.isError && <Alert type="error" title="Could not save the check" description={save.error.message} />}
      {save.isSuccess && <span>Check saved</span>}
    </details>
  );
}
