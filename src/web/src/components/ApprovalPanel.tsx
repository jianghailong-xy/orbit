import { LANDING_CHECK_COPY } from '../lib/landingCheck';
import { Fragment, useRef, useState, type JSX, type ReactNode } from 'react';
import Markdown from './Markdown';
import remarkGfm from 'remark-gfm';
import type { ApprovalInfo, PermissionRule } from '../api';
import { AppApprovalBody, appAsk, isAppAsk } from './AppApprovalBody';
import { BatchGraph } from './BatchGraph';
import { CardActionButton, CardActions } from './CardAction';
import { ReviewCard } from './ReviewCard';
import { useIsMobile } from '../lib/useMediaQuery';
import { ENTER_HINT, SHORTCUT_HINT, useApproveHotkey, useCardKeyClaim } from './CardHotkey';
import { buildBatchGraph, validBatchTasks, type BatchGraph as BatchGraphData } from '../lib/batchGraph';
import { localizedAgo } from '../lib/cardAgo';
import { rehypeCodeWords } from '../lib/codeWords';
import { useLocale } from '../lib/locale';
import { rehypeReferenceGaps } from '../lib/markdownLinks';
import { MarkdownImage, MarkdownLink, transcriptUrlTransform } from './Transcript';
import { markdownToPlainLines } from '../lib/markdownText';
import { mainBranchName } from '../lib/projectStart';
import { runnerOfflineLastSeen } from '../lib/runnerCopy';
import { ago } from '../lib/runnerEngines';
import { REPORT_CLAMP } from './OwnerConfirmationCard';
import {
  agyHooksTrustCard,
  agyHooksTrustCopy,
  bashCommandRules,
  shortSha256,
  t as englishT,
  type AgyHooksTrustCardInput,
  type ApprovalTranslation,
  type PlainMessageKey,
  type createTranslator,
} from '@orbit/shared';
import { shownQuestions } from '../lib/translation';
import type { HeldDecision } from '../lib/approvalDecisions';
import { CardTranslationFoot, UntranslatedDecisionFoot } from './TranslationParts';
import { CONDITION_COPY, startWhenLinesWords, type StartWhenCardLines } from '../lib/conditions';
import { Tooltip } from './ui/Tooltip';
import { ToolCallBody, toolCallHeading, toolCallSummary } from './ToolCallBody';
import { encodeId } from '../lib/idCodec';
import { Link } from 'react-router-dom';
import { AnsweredBy, AnswersTo, answersByTurn, answersToMe, WhereLine, type WorkRef } from './accounts/WorkInCharge';

type TranslateFn = ReturnType<typeof createTranslator>['t'];

/**
 * What the card says once nothing is listening for its answer.
 *
 * A card is `answerable={false}` when the turn that raised it is over — see WorkspaceView, which
 * computes it from the same two committed facts the server filters `listApprovals` on. Nothing was
 * written to the approval when that happened (the engine writes nothing at all when it abandons a
 * call), so the row still says PENDING and always will; what changed is that the poll loop which
 * would have carried a decision back died with the turn.
 *
 * The card stays on screen rather than vanishing. It is the only place the question is written
 * down, and a card that silently disappears mid-read is indistinguishable from one somebody else
 * answered. So it keeps its content, loses every action (`CardAction`'s one rule: an action that
 * cannot succeed is `disabled`) and carries this line.
 *
 * What it offers instead is the one path that still reaches the agent: a new message. It used to
 * say the question would come back, which was only ever true of the completion decision a
 * coordinator turn raised — and since 2026-09-10 that decision is no question at all but Orbit's
 * own card (`EvidenceDecisionCard.tsx`), drawn from the pending read.
 */
export const UNANSWERABLE_NOTE = englishT('sessions.approvalUnanswerable');

/** The line a dead card carries in place of its actions. */
function UnanswerableNote(): JSX.Element {
  const { t } = useLocale();
  return <p className="approval-stale">{t('sessions.approvalUnanswerable')}</p>;
}

/**
 * Declining one of Orbit's own asks.
 *
 * Saying no to a batch of tasks, a create or a restructure is a position, not a misfire: the agent
 * proposed something and the answer is "not this". So the decline hands the composer the same reply
 * a question's "Chat about this" does — the refusal and what to do instead ride back together as
 * one deny+message, rather than the agent learning only that it was refused and guessing.
 *
 * A plain tool-permission Reject keeps its old one-press meaning: refusing a shell command is not a
 * proposal being discussed, and asking for a sentence first would be a tax on saying no. The native
 * half is `Approvals.decliningPrefix` / `declinePlaceholder` (OrbitKit).
 */
export const decliningPrefix = (toolName: string | null | undefined): string =>
  toolName === 'orbit_dag_change'
    ? 'Leaving the graph alone: '
    : toolName === 'orbit_blocker_resolve'
      ? 'Leaving this open: '
      : toolName === 'orbit_integration_skip_merge_check'
        ? 'Checking it after all: '
        : toolName === 'orbit_project_update_integration'
          ? 'Leaving the check as it is: '
          : toolName === 'orbit_runner_delete' || toolName === 'orbit_agent_delete'
            ? 'Keeping it: '
            : toolName === 'orbit_browser_clear_logins'
              ? 'Keeping the saved logins: '
            : toolName === 'orbit_agent_update'
              ? 'Leaving it as it is: '
              : 'Not creating: ';

/** What the empty composer asks for while a decline is armed. */
export const DECLINE_PLACEHOLDER = englishT('sessions.approvalDeclinePlaceholder');

// claude routes plan-mode "exit?" through the same permission tool as any other gated
// call; ExitPlanMode is the one worth a rich render (its input carries the plan).
const isPlan = (a: ApprovalInfo): boolean => a.toolName === 'ExitPlanMode';

// Orbit's own ask, not the engine's permission prompt for a tool call: a batch of dependency
// edits, raised by tasklist_propose_dag with the server-computed impact attached. Rendered richly
// because the ops are not the decision — what results from them is.
const isDagChange = (a: ApprovalInfo): boolean => a.toolName === 'orbit_dag_change';

interface DagPreview {
  listTitle?: string;
  ops?: Array<{
    op: 'add' | 'remove';
    taskTitle?: string;
    dependsOnTitle?: string;
    noop?: boolean;
  }>;
  changes?: Array<{ taskId: string; title?: string; from: string; to: string }>;
  becomingRunnable?: number;
  becomingManual?: number;
  becomingBlocked?: number;
  effectiveCount?: number;
  edgesBefore?: number;
  edgesAfter?: number;
}

/** Orbit's other own ask: a batch of new tasks, which is how a DAG gets built in the first place. */
const isBatch = (a: ApprovalInfo): boolean => a.toolName === 'orbit_task_batch';

interface BatchPreview {
  taskCount?: number;
  startingNow?: number;
  blocked?: number;
  needsManualStart?: number;
  notDispatchable?: number;
  internalEdges?: number;
  externalEdges?: number;
  lists?: Array<{ id: string; title: string }>;
  assignees?: Array<{ id: string; name: string; hasRunner: boolean }>;
  tasks?: Array<{
    title: string;
    dependsOnRefs?: string[];
    dependsOnTaskIds?: string[];
    ref?: string | null;
    /** A task that starts when its condition holds: the card's Starts when, Today and If never lines. */
    startWhen?: StartWhenCardLines;
  }>;
  titlesTruncated?: number;
}

/** A single create's startWhen lines, when the task starts on a condition (condition-triggers ②). */
function startWhenOf(input: CreateInput | null): StartWhenCardLines | null {
  if (!input || input.isProject) return null;
  return input.preview?.tasks?.[0]?.startWhen ?? null;
}

/** Starts when, Today and If never (condition-triggers ②): the condition, how it is checked and its command. */
function StartWhenFacts({ lines: said }: { lines: StartWhenCardLines }): JSX.Element {
  const { t } = useLocale();
  const lines = startWhenLinesWords(said, t);
  const K = CONDITION_COPY.facts;
  return (
    <dl className="sched-card-facts create-start-when" data-start-when-facts="">
      <dt>{t(K.startsWhen)}</dt>
      <dd data-fact="starts-when">
        <b>{lines.startsWhen}</b>
        <div className="sched-card-sub">{lines.checked}</div>
        {lines.awake ? <div className="sched-card-sub" data-fact="awake">{lines.awake}</div> : null}
        <code className="sched-command">{lines.command}</code>
      </dd>
      <dt>{t(K.today)}</dt>
      <dd data-fact="today">{lines.today}</dd>
      <dt>{t(K.ifNever)}</dt>
      <dd data-fact="if-never">{lines.ifNever}</dd>
    </dl>
  );
}

/**
 * Orbit's asks before a single create: one task, or one project. Nothing is created on the owner's
 * behalf without their yes, so the card carries the body the runner is about to send and shows the
 * parts of it a person decides on — what it is, and what would settle it.
 */
const isTaskCreate = (a: ApprovalInfo): boolean => a.toolName === 'orbit_task_create';
const isProjectCreate = (a: ApprovalInfo): boolean => a.toolName === 'orbit_project_create';

/** Whether the tasks a card creates go into a project, which then says who sees them. */
function goesIntoProject(a: ApprovalInfo): boolean {
  const input = (a.input ?? {}) as { projectId?: unknown; tasks?: Array<{ projectId?: unknown } | null> };
  return !isProjectCreate(a) && (!!input.projectId || (Array.isArray(input.tasks) && input.tasks.some((task) => !!task?.projectId)));
}

interface CreateInput {
  isProject: boolean;
  title: string;
  /** A task's description, or a project's goal. */
  prose: string;
  /** A project's stated criteria as a list, or a task's as one Markdown block; markdown either way. */
  criteria: string;
  /**
   * The server's own preview of what the write does, on a task create — the same report the batch
   * card reads: how many run within the minute, how many wait, how many nothing will ever trigger.
   * One task is a batch of one and the server computes it the same way, when it files the card.
   * Absent when that read failed, which costs the card its pill and nothing else.
   */
  preview: BatchPreview | null;
  /** The completion criterion the caller declared; empty on a project, which declares criteria instead. */
  criterion: string;
  brief: string;
  coordinatorLine: string;
}

/** Where a single create lands and how it settles, under the pill. The assignee is deliberately not
 *  named: the create defaults it to the calling agent, so "unassigned" is a claim this card cannot
 *  make from the input — and when nothing can run it, the pill says so instead. */
export function createDetail(input: CreateInput, t: TranslateFn = englishT): string {
  const list = input.preview?.lists?.[0]?.title ?? '';
  return [list && t('sessions.approvalBatchInto', { lists: list }), input.criterion].filter(Boolean).join(' · ');
}

/** The caption over the field the owner is agreeing to. macOS/iOS: `Approvals.createDoneWhen`. */
export const CREATE_DONE_WHEN = englishT('sessions.approvalCreateDoneWhen');

/** Under a new project's criteria: approving the create is not confirming them — the project's
 *  start card asks that, once its coordinator has a plan to start. */
export const CREATE_CRITERIA_CONFIRMED_AT_START = englishT('sessions.approvalCreateCriteriaConfirmedAtStart');

/** The fields a create folds, each with its own two lines: a noun put into a sentence does not translate. */
const CREATE_FOLD_KEYS = {
  goal: { open: 'sessions.approvalCreateFoldGoal', hide: 'sessions.approvalCreateHideGoal' },
  description: { open: 'sessions.approvalCreateFoldDescription', hide: 'sessions.approvalCreateHideDescription' },
  brief: { open: 'sessions.approvalCreateFoldBrief', hide: 'sessions.approvalCreateHideBrief' },
} as const;
type CreateFoldNoun = keyof typeof CREATE_FOLD_KEYS;

/** The fold's own line, carrying its length the way the evidence card's claim fold does: this is the
 *  longest field on the card and the least decisive, and how much of it there is is what decides
 *  whether to open it. macOS/iOS: `Approvals.createFold`. */
export function createFoldLabel(noun: CreateFoldNoun, chars: number, t: TranslateFn = englishT): string {
  return t(CREATE_FOLD_KEYS[noun].open, { chars: String(chars) });
}

/** What the fold's control says once it is open. macOS/iOS: `Approvals.createFoldHide`. */
export function createFoldHideLabel(noun: CreateFoldNoun, t: TranslateFn = englishT): string {
  return t(CREATE_FOLD_KEYS[noun].hide);
}

/** The noun the fold names, so a project's goal is never called a description. */
export const createFoldNoun = (input: CreateInput): CreateFoldNoun => (input.isProject ? 'goal' : 'description');

/**
 * Orbit's ask before an agent ends a project blocker.
 *
 * The one card here that is not about creating something: a blocker is the project saying it needs
 * a person, and `requiredAction` is addressed to the one reading this. So the card leads with what
 * the blocker asked for and puts the agent's argument that it no longer applies underneath — the
 * two sentences the decision is actually between.
 */
const isBlockerResolve = (a: ApprovalInfo): boolean => a.toolName === 'orbit_blocker_resolve';

/**
 * Orbit's ask before one landing runs WITHOUT its merge check (§2.4 J-S5). The fourth of the
 * coordinator's asks, and the one whose subject is a command: what the owner decides is whether that
 * command — shown verbatim — gets to hold up this landing, so the card leads with the command and
 * the red it produced, not with the word "skip".
 */
const isSkipMergeCheck = (a: ApprovalInfo): boolean => a.toolName === 'orbit_integration_skip_merge_check';

interface SkipMergeCheckInput {
  projectTitle: string;
  /** The DONE task whose landing this is. */
  taskTitle: string;
  /** The check command that will NOT run, as the project has it configured. */
  checkCommand: string;
  /** What that check said the last time, in the landing read's own words. */
  failure: string;
  /** Why the coordinator says this red is the check's rather than the delivery's. */
  reason: string;
  /** The project's main branch by name, which every merge into is still checked; main where the
   *  card names none (no repository bound, or a runner that predates it). */
  mainBranch: string;
}

function skipMergeCheckInput(a: ApprovalInfo): SkipMergeCheckInput | null {
  if (!isSkipMergeCheck(a)) return null;
  const obj = (a.input ?? {}) as Record<string, unknown>;
  const text = (v: unknown): string => (typeof v === 'string' ? v : '');
  return {
    projectTitle: text(obj.projectTitle),
    taskTitle: text(obj.taskTitle),
    checkCommand: text(obj.checkCommand),
    failure: text(obj.failure),
    reason: text(obj.reason),
    mainBranch: mainBranchName(text(obj.mainBranch)),
  };
}

/**
 * Orbit's ask before a session changes a project's merge check — the check run on the combined tree
 * before that project's work lands.
 *
 * The one integration setting an agent may propose: where the work LANDS stays the owner's alone
 * and is refused outright, but what is checked before it lands is a judgement the session holding a
 * failing check is the one that can make. So the card leads with the two commands — what the check
 * is now, and what it would become — because that difference is the whole of what is being decided.
 *
 * The server writes the change only against an ALLOWED card whose input reproduces the proposal it
 * is sent (`projects/project-integration-approval.ts`), so a card that misrepresents what would be
 * written does not merely mislead: the write it is attached to is refused.
 */
const isMergeCheckChange = (a: ApprovalInfo): boolean =>
  a.toolName === 'orbit_project_update_integration';

interface MergeCheckChangeInput {
  snapshot: Record<string, unknown>;
  projectTitle: string;
}

function mergeCheckChangeInput(a: ApprovalInfo): MergeCheckChangeInput | null {
  if (!isMergeCheckChange(a)) return null;
  const snapshot = (a.input ?? {}) as Record<string, unknown>;
  return { snapshot, projectTitle: typeof snapshot.projectTitle === 'string' ? snapshot.projectTitle : '' };
}

/**
 * Orbit's asks before a provider write: one of the owner's own providers created, changed or removed.
 * Drawn as the plain card — its body is the provider as it would be written, the key reduced to the
 * fact that one is being set — but, like every ask Orbit raises for itself, never waived by a rule.
 */
const isProviderWrite = (a: ApprovalInfo): boolean =>
  a.toolName === 'orbit_provider_create' ||
  a.toolName === 'orbit_provider_update' ||
  a.toolName === 'orbit_provider_delete';

/** What the endpoint speaks, by the `runtime` a provider is written with. */
const PROVIDER_PROTOCOLS: Record<string, string> = {
  claude: 'Anthropic Messages',
  codex: 'OpenAI Responses',
  kimi: 'Moonshot',
  antigravity: 'Gemini',
  cursor: 'Cursor User API Key',
};

export interface ProviderWriteInput {
  verb: 'add' | 'change' | 'delete';
  /** The label on an add, the slug otherwise: what the provider is called where the owner sees it. */
  name: string;
  /** The fields the write sets, in a fixed order; the key only as being set. */
  fields: Array<{ caption: string; value: string; mono: boolean }>;
  /** The model list it writes, or null when it leaves the list alone. */
  models: Array<{ value: string; label: string; context: string; isDefault: boolean }> | null;
}

/** 65536 → "64K", 1048576 → "1M": how a context window is said everywhere else. */
export function contextSize(tokens: number): string {
  if (tokens >= 1_048_576 && tokens % 1_048_576 === 0) return `${tokens / 1_048_576}M`;
  if (tokens >= 1_000_000) return `${+(tokens / 1_000_000).toFixed(1)}M`;
  if (tokens % 1024 === 0) return `${tokens / 1024}K`;
  if (tokens >= 1000) return `${Math.round(tokens / 1000)}K`;
  return String(tokens);
}

/**
 * A provider write as the card reads it: the fields by name rather than as the JSON the runner sent.
 * The runner files only what the write sets (`providerCard`), so an update shows its changes and
 * nothing it leaves alone.
 */
export function providerWriteInput(a: ApprovalInfo, t: TranslateFn = englishT): ProviderWriteInput | null {
  if (!isProviderWrite(a)) return null;
  const obj = (a.input ?? {}) as Record<string, unknown>;
  const text = (v: unknown): string => (typeof v === 'string' ? v : '');
  const verb = a.toolName === 'orbit_provider_create' ? 'add'
    : a.toolName === 'orbit_provider_update' ? 'change' : 'delete';
  const fields: ProviderWriteInput['fields'] = [];
  const known = new Set(['slug', 'models']);
  const field = (key: string, caption: string, value: string, mono: boolean): void => {
    known.add(key);
    if (key in obj) fields.push({ caption, value, mono });
  };
  // On an add the label is the heading; on a change it is one of the things being written.
  if (verb === 'add') known.add('label');
  else field('label', t('sessions.approvalProviderLabel'), text(obj.label), false);
  const runtime = text(obj.runtime);
  field('runtime', t('sessions.approvalProviderProtocol'), PROVIDER_PROTOCOLS[runtime] ? `${PROVIDER_PROTOCOLS[runtime]} (${runtime})` : runtime, false);
  field('baseUrl', t('sessions.approvalProviderBaseUrl'), text(obj.baseUrl), true);
  field('apiKey', t('sessions.approvalProviderApiKey'), t('sessions.approvalProviderKeySet'), false);
  field('defaultModel', t('sessions.approvalProviderDefaultModel'), text(obj.defaultModel), true);
  // Anything a later runner sends that this card has no name for is still shown, never dropped.
  for (const [key, value] of Object.entries(obj)) {
    if (known.has(key)) continue;
    fields.push({ caption: key, value: typeof value === 'string' ? value : JSON.stringify(value), mono: true });
  }
  const models = Array.isArray(obj.models)
    ? obj.models.map((m) => {
        const row = (m ?? {}) as Record<string, unknown>;
        const value = text(row.value);
        return {
          value,
          label: text(row.label),
          context: typeof row.contextWindow === 'number' ? t('sessions.approvalProviderContext', { size: contextSize(row.contextWindow) }) : '',
          isDefault: value !== '' && value === text(obj.defaultModel),
        };
      })
    : null;
  return { verb, name: verb === 'add' ? text(obj.label) : text(obj.slug), fields, models };
}

/**
 * Orbit's asks before a session deletes one of the account's runners or workspaces (runner_delete,
 * agent_delete). The asker sends only the id: what the card shows is the server's reading of what
 * goes, written when the card was filed (`runner-delete-approval.ts`), so it leads with names the
 * owner knows. The delete goes through only against a card a person answered, so like every ask
 * Orbit raises for itself it is never waived by a rule.
 */
const isRunnerDelete = (a: ApprovalInfo): boolean => a.toolName === 'orbit_runner_delete';
const isWorkspaceDelete = (a: ApprovalInfo): boolean => a.toolName === 'orbit_agent_delete';

interface DeleteInput {
  noun: 'runner' | 'workspace';
  workspaceImpact?: string;
  name: string;
  /** Where it stands: a runner online or last seen, the runner a workspace is on. */
  status: string;
  /** A workspace's folder. */
  workDir: string | null;
  /** The workspaces that go with a runner. */
  workspaces: Array<{ name: string; workDir: string | null }>;
}

function deleteInput(a: ApprovalInfo, now: number, t: TranslateFn): DeleteInput | null {
  const runner = isRunnerDelete(a);
  if (!runner && !isWorkspaceDelete(a)) return null;
  const obj = (a.input ?? {}) as Record<string, unknown>;
  const text = (v: unknown): string => (typeof v === 'string' ? v : '');
  if (runner) {
    const seen = text(obj.lastHeartbeatAt);
    return {
      noun: 'runner',
      workspaceImpact: text(obj.workspaceImpact) || undefined,
      name: text(obj.displayName) || text(obj.name),
      status: obj.online === true
        ? t('settings.runnerOnline')
        : seen ? runnerOfflineLastSeen(localizedAgo(ago(seen, now), t), t) : t('settings.runnerOffline'),
      workDir: null,
      workspaces: (Array.isArray(obj.workspaces) ? obj.workspaces : []).map((w) => {
        const row = (w ?? {}) as Record<string, unknown>;
        return { name: text(row.name), workDir: text(row.workDir) || null };
      }),
    };
  }
  const host = (obj.runner ?? {}) as Record<string, unknown>;
  const hostName = text(host.displayName) || text(host.name);
  return {
    noun: 'workspace',
    name: text(obj.name),
    status: hostName ? t('sessions.approvalOnRunner', { runner: hostName }) : t('sessions.approvalOnNoRunner'),
    workDir: text(obj.workDir) || null,
    workspaces: [],
  };
}

/**
 * Orbit's asks before a session writes what decides a workspace's next session (agent_create and
 * agent_update naming its variables, folder, instructions, runner or worktree setting). The server
 * files the card with its own reading of the workspace, and writes only against a card a person
 * answered (`runner-workspace-approval.ts`), so like every ask Orbit raises for itself it is never
 * waived by a rule. It shows each variable's name and its value in full: the owner decides by reading
 * them, and the server erases the values from the card once it is answered.
 */
const isWorkspaceCreate = (a: ApprovalInfo): boolean => a.toolName === 'orbit_agent_create';
const isWorkspaceUpdate = (a: ApprovalInfo): boolean => a.toolName === 'orbit_agent_update';

/** What the yes reaches, under the facts. macOS/iOS: `Approvals.workspaceWriteNote`; Android: `WorkspaceWriteCards.note`. */
export const WORKSPACE_WRITE_NOTE = englishT('sessions.approvalWorkspaceNote');

interface WorkspaceWriteInput {
  creating: boolean;
  name: string;
  /** The runner it is on, or a new one goes on. */
  status: string;
  /** Its folder as it stands. */
  workDir: string | null;
  /** The variables it would hold, by name: null when the write leaves them alone. */
  env: Array<{ name: string; value: string }> | null;
  /** The variables on it now that the write takes away, since it replaces the whole map. */
  envRemoved: string[];
  /** The rest of the write, in the order a person decides in. */
  fields: Array<{ caption: string; value: string }>;
}

function workspaceWriteInput(a: ApprovalInfo, t: TranslateFn): WorkspaceWriteInput | null {
  const creating = isWorkspaceCreate(a);
  if (!creating && !isWorkspaceUpdate(a)) return null;
  const obj = (a.input ?? {}) as Record<string, unknown>;
  // A server that predates this card files what the asker sent: the plain card shows all of that.
  if (obj.changes === null || typeof obj.changes !== 'object') return null;
  const changes = obj.changes as Record<string, unknown>;
  const text = (v: unknown): string => (typeof v === 'string' ? v : '');
  const runnerName = (v: unknown): string => {
    const row = (v ?? {}) as Record<string, unknown>;
    return text(row.displayName) || text(row.name);
  };
  const host = runnerName(obj.runner);
  // An empty string is a field being cleared, which a blank block on a card would not say.
  const written = (v: unknown): string => text(v) || t('sessions.approvalWorkspaceCleared');
  const fields: WorkspaceWriteInput['fields'] = [];
  if (changes.workDir !== undefined) fields.push({ caption: t('sessions.approvalWorkspaceDirectory'), value: written(changes.workDir) });
  if (changes.systemPrompt !== undefined) fields.push({ caption: t('sessions.approvalWorkspaceBaseInstructions'), value: written(changes.systemPrompt) });
  if (changes.appendSystemPrompt !== undefined) fields.push({ caption: t('sessions.approvalWorkspaceRuntimeInstructions'), value: written(changes.appendSystemPrompt) });
  if (changes.runner !== undefined) fields.push({ caption: t('sessions.approvalWorkspaceRunner'), value: runnerName(changes.runner) });
  if (changes.enableWorktree !== undefined) {
    fields.push({
      caption: t('sessions.approvalWorkspaceWorktree'),
      value: t(changes.enableWorktree === true ? 'sessions.approvalWorkspaceWorktreeOn' : 'sessions.approvalWorkspaceWorktreeOff'),
    });
  }
  if (!creating && changes.name !== undefined) fields.push({ caption: t('sessions.approvalWorkspaceName'), value: written(changes.name) });
  if (changes.description !== undefined) fields.push({ caption: t('sessions.approvalWorkspaceDescription'), value: written(changes.description) });
  if (changes.defaultMergeTarget !== undefined) fields.push({ caption: t('sessions.approvalWorkspaceMergeTarget'), value: written(changes.defaultMergeTarget) });
  const env = changes.env;
  return {
    creating,
    name: text(obj.name),
    status: host ? t('sessions.approvalOnRunner', { runner: host }) : t('sessions.approvalOnNoRunner'),
    workDir: text(obj.workDir) || null,
    env: env !== null && typeof env === 'object'
      ? Object.entries(env as Record<string, unknown>)
          .map(([name, value]) => ({ name, value: text(value) }))
          .sort((x, y) => (x.name < y.name ? -1 : x.name > y.name ? 1 : 0))
      : null,
    envRemoved: Array.isArray(obj.envRemoved) ? obj.envRemoved.map(text) : [],
    fields,
  };
}

interface BlockerResolveInput {
  projectTitle: string;
  /** What the blocker asks for — the sentence written for a person to act on. */
  requiredAction: string;
  /** Why the agent says it no longer blocks. */
  reason: string;
  kind: string;
  /** The task it is about, when it is about one. */
  subjectTitle: string;
}

function blockerResolveInput(a: ApprovalInfo, shown?: ApprovalTranslation): BlockerResolveInput | null {
  if (!isBlockerResolve(a)) return null;
  const obj = (a.input ?? {}) as Record<string, unknown>;
  const blocker = (obj.blocker ?? {}) as Record<string, unknown>;
  const text = (v: unknown): string => (typeof v === 'string' ? v : '');
  return {
    projectTitle: text(obj.projectTitle),
    requiredAction: text(blocker.requiredAction),
    reason: shown?.reason || text(obj.reason),
    kind: text(blocker.kind),
    subjectTitle: text(blocker.subjectTitle),
  };
}

/** `shown`: the card's translation (orbitCardTranslation) while it is drawn translated; each field it
 *  lacks is the original's. */
function createInput(a: ApprovalInfo, shown?: ApprovalTranslation, t: TranslateFn = englishT): CreateInput | null {
  const project = isProjectCreate(a);
  if (!project && !isTaskCreate(a)) return null;
  const obj = (a.input ?? {}) as Record<string, unknown>;
  const text = (v: unknown): string => (typeof v === 'string' ? v : '');
  const items = Array.isArray(obj.acceptanceCriteriaItems) ? obj.acceptanceCriteriaItems : [];
  const coordinator = project && obj.coordinator && typeof obj.coordinator === 'object'
    ? obj.coordinator as { mode?: unknown; currentProject?: { title?: unknown } | null; workspace?: { name?: unknown } | null }
    : null;
  const projectTitle = text(coordinator?.currentProject?.title);
  const workspaceName = text(coordinator?.workspace?.name);
  const coordinatorLine = coordinator?.mode === 'bind'
    ? t('sessions.approvalCreateCoordinatorBind')
    : coordinator?.mode === 'new'
      ? [
          projectTitle && t('sessions.approvalCreateCoordinatorStays', { project: projectTitle }),
          workspaceName
            ? t('sessions.approvalCreateCoordinatorNewIn', { workspace: workspaceName })
            : t('sessions.approvalCreateCoordinatorNew'),
        ].filter(Boolean).join(' ')
      : '';
  return {
    isProject: project,
    title: shown?.title || text(obj.title),
    prose: (project ? shown?.goal : shown?.description) || text(project ? obj.goal : obj.description),
    criteria: project
      ? items
          .map((c, i) => shown?.acceptanceCriteriaItems?.[i]?.text || text((c as { text?: unknown } | null)?.text))
          .filter(Boolean)
          .map((line) => `- ${line}`)
          .join('\n')
      : shown?.acceptanceCriteria || text(obj.acceptanceCriteria),
    // The same key the batch card reads, for the same reason: the counts are the decision and the
    // body is not. A project create has no dispatch to report, so it carries none.
    preview: project ? null : (obj.preview as BatchPreview | undefined) ?? null,
    criterion: text(obj.completionCriterion),
    brief: project ? text(obj.brief) : '',
    coordinatorLine,
  };
}

/** `shown`: the card's translation while it is drawn translated; `shown.tasks[i]` is `preview.tasks[i]`. */
function batchPreview(input: unknown, shown?: ApprovalTranslation): BatchPreview {
  const obj = (input ?? {}) as { preview?: BatchPreview };
  const preview = obj.preview ?? {};
  if (!shown?.tasks || !preview.tasks) return preview;
  return {
    ...preview,
    tasks: preview.tasks.map((t, i) =>
      t && typeof t === 'object' ? { ...t, title: shown.tasks?.[i]?.title || t.title } : t,
    ),
  };
}

function dagInput(input: unknown, shown?: ApprovalTranslation): { preview: DagPreview; note: string } {
  const obj = (input ?? {}) as { preview?: DagPreview; note?: unknown };
  return {
    preview: obj.preview ?? {},
    note: shown?.note || (typeof obj.note === 'string' ? obj.note : ''),
  };
}

/**
 * Settings › Translation on Orbit's own cards (board docs/mocks/session-translation/04-owner-cards.html,
 * part 2): the card's translation when it carries a field this card draws. Undefined when there is
 * none, it failed (the card is drawn as the agent wrote it), or the card is not one of these five.
 * macOS/iOS and Android draw the same fields.
 */
export function orbitCardTranslation(a: ApprovalInfo): ApprovalTranslation | undefined {
  const t = a.translation;
  if (!t || t.failed) return undefined;
  const has = isTaskCreate(a)
    ? Boolean(t.title || t.description || t.acceptanceCriteria)
    : isProjectCreate(a)
      ? Boolean(t.title || t.goal || t.acceptanceCriteriaItems?.some((c) => c.text))
      : isBatch(a)
        ? Boolean(t.tasks?.some((task) => task.title))
        : isBlockerResolve(a)
          ? Boolean(t.reason)
          : isDagChange(a)
            ? Boolean(t.note)
            : false;
  return has ? t : undefined;
}

function planText(input: unknown): string {
  if (input && typeof input === 'object' && 'plan' in input) {
    const p = (input as { plan?: unknown }).plan;
    if (typeof p === 'string') return p;
  }
  return '';
}

// Derive the rules for "always allow", or [] when none apply: questions/plans aren't
// repeatable. A Bash line yields one rule per distinct sub-command prefix (so `cd x && git
// add …` remembers both, not just the leading `cd`); other tools get a single tool-wide rule
// (no ruleContent).
export function rememberRulesFor(a: ApprovalInfo): PermissionRule[] {
  // A DAG change joins questions and plans in having no repeatable form. "Always allow
  // restructuring this campaign's dependencies" is not a rule anyone means to write, and the
  // whole point of the card is that each batch releases a different set of tasks.
  if (a.toolName === 'AskUserQuestion' || isPlan(a) || isDagChange(a) || isBatch(a)) return [];
  // Nor does a single create: a standing yes would be the owner's rule switched off. Nor ending a
  // blocker — "always let this session clear whatever stops its project" is the one rule that would
  // make every card after it a formality. Nor a provider write, which would be a standing yes to
  // whatever endpoint and key the next one names.
  // Nor a skip: "always let this conversation land past the check" is every later landing unchecked,
  // which is the project's setting and not a rule this card may leave behind.
  //
  // Nor a merge check, and this one has teeth on BOTH sides: the server writes a session's merge
  // check only against a card a PERSON answered (an auto-allowed row does not count), so a standing
  // rule would be a switch that turns the change into a refusal the agent cannot read — the owner
  // believing they had allowed it, and every later proposal coming back as a 403 telling the agent
  // to ask for a card that is already answered.
  //
  // Nor a delete, for the same reason: the server deletes only on a card a person answered, so a
  // standing yes would answer nothing — and each delete is a different runner or workspace anyway.
  // Nor a workspace write, which the server takes on the same terms, and each one writes other values.
  // Nor clearing the browser's saved logins (browser_clear_logins): the server clears only on a card a person answered.
  // Nor anything asked of a hosted app: the server takes each one only on a card a person answered.
  // Nor trusting a hooks.json: the server records trust only on a card a person answered, for that file's bytes.
  if (agyHooksTrustCard(a.toolName, a.input)) return [];
  if (isTaskCreate(a) || isProjectCreate(a) || isBlockerResolve(a) || isProviderWrite(a)
    || isSkipMergeCheck(a) || isMergeCheckChange(a) || isRunnerDelete(a) || isWorkspaceDelete(a)
    || isWorkspaceCreate(a) || isWorkspaceUpdate(a) || a.toolName === 'orbit_browser_clear_logins' || isAppAsk(a)) {
    return [];
  }
  if (a.toolName === 'Bash') {
    const cmd =
      a.input && typeof a.input === 'object'
        ? (a.input as { command?: unknown }).command
        : undefined;
    if ((a.input as { orbitScheduleCheckOnly?: boolean })?.orbitScheduleCheckOnly === true) {
      return typeof cmd === 'string' && cmd.trim() ? [{ toolName: 'Bash', ruleContent: cmd }] : [];
    }
    return typeof cmd === 'string' ? bashCommandRules(cmd) : [];
  }
  return [{ toolName: a.toolName }];
}

/** Maximum individual rule chips shown inline in the footer before collapsing the rest into "+N more". */
const MAX_SHOWN_RULES = 6;

const TOOL_HEADING_KEYS: readonly PlainMessageKey[] = [
  'sessions.approvalToolRunCommand',
  'sessions.approvalToolEditFile',
  'sessions.approvalToolWriteFile',
  'sessions.approvalToolReadFile',
  'sessions.approvalToolEditNotebook',
  'sessions.approvalToolFetchPage',
  'sessions.approvalToolSearchWeb',
  'sessions.approvalToolSearchFiles',
  'sessions.approvalToolCall',
];

/** The plain card's question (`toolCallHeading`) in the UI language. */
export function toolHeading(toolName: string | null | undefined, input: unknown, t: TranslateFn = englishT): string {
  const heading = toolCallHeading(toolName, input);
  const key = TOOL_HEADING_KEYS.find((k) => englishT(k) === heading);
  return key ? t(key) : heading;
}

/** Compact monochrome icon for a plain tool call's header. */
function ToolCallIcon({ toolName, hasCommand }: { toolName: string | null | undefined; hasCommand: boolean }): JSX.Element {
  if (toolName === 'Bash' || (hasCommand && !['Edit', 'MultiEdit', 'Write'].includes(toolName ?? ''))) {
    return (
      <svg className="approval-head-icon" viewBox="0 0 16 16" fill="none" aria-hidden="true">
        <rect x="1.5" y="2.5" width="13" height="11" rx="2" stroke="currentColor" strokeWidth="1.4" />
        <path d="M4.5 6.25L6.75 8.25L4.5 10.25M8.25 10.25H11.25" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" strokeLinejoin="round" />
      </svg>
    );
  }
  if (toolName === 'Edit' || toolName === 'MultiEdit' || toolName === 'Write' || toolName === 'NotebookEdit') {
    return (
      <svg className="approval-head-icon" viewBox="0 0 16 16" fill="none" aria-hidden="true">
        <path d="M11.2 2.4a1.6 1.6 0 0 1 2.26 2.26L6.1 12.02l-3.1.84.84-3.1 7.36-7.36Z" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" strokeLinejoin="round" />
      </svg>
    );
  }
  if (toolName === 'Read') {
    return (
      <svg className="approval-head-icon" viewBox="0 0 16 16" fill="none" aria-hidden="true">
        <path d="M4 2.25h5.25L12.5 5.5v8.25a.75.75 0 0 1-.75.75H4a.75.75 0 0 1-.75-.75V3a.75.75 0 0 1 .75-.75Z" stroke="currentColor" strokeWidth="1.4" strokeLinejoin="round" />
        <path d="M9.25 2.25V5.5h3.25" stroke="currentColor" strokeWidth="1.4" strokeLinejoin="round" />
      </svg>
    );
  }
  if (toolName === 'WebFetch' || toolName === 'WebSearch') {
    return (
      <svg className="approval-head-icon" viewBox="0 0 16 16" fill="none" aria-hidden="true">
        <circle cx="8" cy="8" r="5.75" stroke="currentColor" strokeWidth="1.4" />
        <path d="M2.5 8h11M8 2.25c1.6 1.55 2.4 3.55 2.4 5.75S9.6 12.2 8 13.75C6.4 12.2 5.6 10.2 5.6 8S6.4 3.8 8 2.25Z" stroke="currentColor" strokeWidth="1.3" />
      </svg>
    );
  }
  if (toolName === 'Grep' || toolName === 'Glob') {
    return (
      <svg className="approval-head-icon" viewBox="0 0 16 16" fill="none" aria-hidden="true">
        <circle cx="7.25" cy="7.25" r="4.5" stroke="currentColor" strokeWidth="1.4" />
        <path d="M10.7 10.7l2.8 2.8" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" />
      </svg>
    );
  }
  return (
    <svg className="approval-head-icon" viewBox="0 0 16 16" fill="none" aria-hidden="true">
      <path d="M9.8 2.5a3.5 3.5 0 0 0-4.3 4.3L2.6 9.7a1.4 1.4 0 1 0 2 2l2.9-2.9a3.5 3.5 0 0 0 4.3-4.3L10 6.3 8.7 5l1.1-2.5Z" stroke="currentColor" strokeWidth="1.35" strokeLinecap="round" strokeLinejoin="round" />
    </svg>
  );
}

// The command prefixes (or tool name for non-Bash) behind a set of remember rules.
function ruleNames(rules: PermissionRule[]): string[] {
  return rules.map((r) =>
    r.toolName === 'Bash' && r.ruleContent ? r.ruleContent.replace(/:\*$/, '') : r.toolName,
  );
}

type OnDecide = (
  id: string,
  behavior: 'allow' | 'deny',
  answers?: Record<string, string[]>,
  message?: string,
  rememberRules?: PermissionRule[],
  /** The single-task card's Create and start (`CREATE_AND_START`); every other press leaves it out. */
  startAfterCreate?: boolean,
  /** Settings › Translation's Send as written, after the decision was refused 422 TRANSLATION_FAILED. */
  sendAsWritten?: boolean,
  /** The hooks trust card's Use Bypass for this session, on a deny; every other press leaves it out. */
  useBypass?: boolean,
) => unknown;

/**
 * Antigravity found a `.agents/hooks.json` in the session's folder and holds the message until the owner answers
 * (docs/antigravity-runtime-contract.md §3.7). The card is the server's reading of the file: each hook's whole command
 * line and which tool calls it runs before, and the programs pinned with the file. Trusting it is one press and has no
 * shortcut and no standing rule; Open file shows the bytes the SHA-256 is of.
 */
function HooksTrustCard({
  approval,
  input,
  onDecide,
  answerable,
  waiting,
  answersTo,
}: {
  approval: ApprovalInfo;
  input: AgyHooksTrustCardInput;
  onDecide: OnDecide;
  answerable: boolean;
  waiting: boolean;
  answersTo: ReactNode;
}): JSX.Element {
  const { t } = useLocale();
  const [fileOpen, setFileOpen] = useState(false);
  const copy = agyHooksTrustCopy(t);
  const executables = Array.isArray(input.executables) ? input.executables : [];
  return (
    <div className="approval-card">
      {approval.childSession && (
        <div className="approval-subagent">
          Session · <Link to={`/sessions/${encodeId(approval.childSession.id)}`}>{approval.childSession.title}</Link>
        </div>
      )}
      <div className="approval-head">{copy.title}</div>
      <div className="approval-body is-plan">
        <div className="dag-approval">
          <p className="dag-approval-note">{copy.lead(input.path)}</p>
          {input.hooks.map((hook, i) => (
            <Fragment key={i}>
              <p className="dag-approval-caption is-verbatim">
                {copy.before(hook.matcher)}
                {typeof hook.timeoutSeconds === 'number' ? ` · ${copy.timeout(hook.timeoutSeconds)}` : ''}
              </p>
              <pre className="approval-input">{hook.command}</pre>
            </Fragment>
          ))}
          {executables.length > 0 && (
            <>
              <p className="dag-approval-caption">{copy.pinned}</p>
              <ul className="dag-approval-ops">
                {executables.map((exe) => (
                  <li key={exe.path} className="dag-op">
                    <span className="dag-op-text">{exe.path}</span>
                    <span className="dag-op-noop">sha256 {shortSha256(exe.sha256)}</span>
                  </li>
                ))}
              </ul>
            </>
          )}
          {fileOpen && (
            <>
              <p className="dag-approval-caption is-verbatim">{input.path} · sha256 {shortSha256(input.sha256)}</p>
              <pre className="approval-input">{input.content}</pre>
            </>
          )}
          <p className="create-criteria-note">{copy.footnote}</p>
        </div>
      </div>
      {answersTo}
      {!waiting && <UnanswerableNote />}
      <CardActions className="approval-actions">
        <CardActionButton tone="primary" disabled={!answerable} onClick={() => onDecide(approval.id, 'allow')}>
          {copy.trust}
        </CardActionButton>
        <CardActionButton tone="secondary" onClick={() => setFileOpen((open) => !open)}>
          {fileOpen ? copy.hideFile : copy.openFile}
        </CardActionButton>
        <CardActionButton
          tone="secondary"
          disabled={!answerable || input.bypassUnavailable === true}
          title={input.bypassUnavailable ? copy.bypassUnavailable : copy.useBypassHint}
          onClick={() => onDecide(approval.id, 'deny', undefined, undefined, undefined, undefined, undefined, true)}
        >
          {approval.childSession ? copy.useBypassThere : copy.useBypass}
        </CardActionButton>
      </CardActions>
      {answerable && (
        <p className="dag-approval-foot">
          {copy.waiting}
          {input.bypassUnavailable ? ` · ${copy.bypassUnavailable}` : ''}
        </p>
      )}
    </div>
  );
}

/** "Couldn't translate, so it wasn't sent · Retry · Send as written" under a card whose decision the
 *  server refused 422 TRANSLATION_FAILED, its first sentence saying why when the refusal did (frame 5):
 *  each press posts the held decision again. */
function UntranslatedFoot({ id, held, onDecide }: { id: string; held: HeldDecision; onDecide: OnDecide }) {
  const post = (sendAsWritten: boolean) => async () =>
    onDecide(id, held.behavior, held.answers, held.message, held.rememberRules, held.startAfterCreate, sendAsWritten || undefined);
  return (
    <div className="approval-untranslated-row">
      <UntranslatedDecisionFoot
        onRetry={post(false)}
        onSendAsWritten={post(true)}
        failureReason={held.failureReason}
        httpStatus={held.httpStatus}
      />
    </div>
  );
}

/** A question form's picks and typed answers seeded from a held decision's answers, so the card
 *  that comes back after a 422 TRANSLATION_FAILED still shows what the owner answered. */
function seededAnswers(questions: QItem[], held: HeldDecision | undefined) {
  const sel: Record<string, string[]> = {};
  const custom: Record<string, string> = {};
  if (!held?.answers) return { sel, custom };
  for (const qq of questions) {
    const q = qq.question ?? '';
    const given = held.answers[q];
    if (!given) continue;
    const labels = new Set((qq.options ?? []).map((o) => o?.label ?? ''));
    sel[q] = given.filter((a) => labels.has(a));
    const typed = given.filter((a) => !labels.has(a));
    if (typed.length) custom[q] = typed.join(', ');
  }
  return { sel, custom };
}

/** An inline card for a pending tool-permission request: an interactive multiple-choice
 *  form for AskUserQuestion, otherwise a plain allow/deny (with a rich render for plans). */
interface ApprovalPanelProps {
  approval: ApprovalInfo;
  /** In a team, the work this card's conversation goes by: who sees what it creates, and what an admin may put
   *  somebody else in charge of. */
  work?: WorkRef | null;
  /** Somebody else was put in charge from here: the card is read again. */
  onHandedOver?: () => void;
  /** For a card a SubAgent asked: its delegate call's description, '' when unknown. Drawn as a grey line above the
   *  card (docs/subagent-design.md §5.3). Null for a card the session asked itself. */
  subagent?: string | null;
  onDecide: OnDecide;
  /** The decision last pressed here, refused 422 TRANSLATION_FAILED (`useApprovalDecisions`). */
  untranslated?: HeldDecision;
  /** Whether this session's runtime honours remember rules (`approvalRememberOffered`). False
   *  drops "Always allow" and its shortcut: the card is Approve / Reject only. */
  rememberable?: boolean;
  active?: boolean;
  /** Whether an answer to this card can still reach anybody — see UNANSWERABLE_NOTE. */
  answerable?: boolean;
  onChatAbout?: (id: string, question: string, about: string) => void;
  /** Arm the composer to decline one of Orbit's own asks with the reason beside it; absent, the
   *  press falls back to denying where it stands. See `decliningPrefix`. */
  onDecline?: (id: string, toolName: string, subject: string) => void;
  /** False where this person does not see the conversation that asked: there is nowhere to talk about it. */
  talkable?: boolean;
}

/** This card says itself whose answer it waits for, so the conversation around it does not. */
export function ApprovalPanel(props: ApprovalPanelProps): JSX.Element {
  return <AnsweredBy work={props.work}><ApprovalCard {...props} /></AnsweredBy>;
}

function ApprovalCard({
  approval,
  onDecide,
  active = false,
  answerable = true,
  onChatAbout,
  onDecline,
  rememberable = true,
  subagent = null,
  untranslated,
  work = null,
  onHandedOver,
  talkable = true,
}: ApprovalPanelProps): JSX.Element {
  const { t } = useLocale();
  const isQuestion = approval.toolName === 'AskUserQuestion';
  const hooksTrust = agyHooksTrustCard(approval.toolName, approval.input);
  // Whether it still waits for an answer, and whether that answer is this person's to give: in a team a card is its
  // own person's, and everybody else sees it with its buttons off.
  const waiting = answerable;
  answerable = waiting && answersToMe(approval);
  const answersTo = waiting && approval.decider
    ? <AnswersTo decider={approval.decider} work={work} byTurn={answersByTurn(approval.toolName)} onHandedOver={onHandedOver} />
    : null;
  const narrow = useIsMobile();
  const [reviewOpen, setReviewOpen] = useState(false);
  // One flip for the whole card (board 04-owner-cards, mark A), never persisted.
  const cardTranslation = orbitCardTranslation(approval);
  const [cardOriginal, setCardOriginal] = useState(false);
  const cardShown = cardOriginal ? undefined : cardTranslation;
  const compact = isPlan(approval) || isProjectCreate(approval);
  // A dead card owns no hotkey and shows no shortcut hint: the caller already skips it when
  // choosing the active card, and this holds even when something else calls it directly.
  const armed = active && answerable && (!narrow || !compact || reviewOpen);
  // "Always allow" — the running session stops asking (claude's engine matches future calls),
  // and the rule is kept on this session's workspace so its other sessions start with it too.
  // Empty for questions/plans and Bash commands with no clean prefix; a compound Bash line
  // yields one rule per distinct sub-command.
  const rules = isQuestion || !rememberable ? [] : rememberRulesFor(approval);
  // One claim for the card, so that the two triggers below are one card asking rather than two.
  // The keys are the card's only while it is the highest card asking: a question card above it on
  // the screen holds them first, and this one holds them over every card below it (`CardHotkey.ts`)
  // — the hint goes with the keys, because it and the keys are one fact.
  const anchor = useRef<HTMLDivElement>(null);
  // Nor does trusting a hooks.json: a yes to code that runs before every tool call is pressed, not typed past.
  const keys = useCardKeyClaim(armed && !isQuestion && !hooksTrust, anchor);
  // Plain card: Enter approves; ⌘/Ctrl + Enter always-allows (only when that option exists).
  // Questions have no submit hotkey — they submit only via the Submit button.
  useApproveHotkey(keys, () => onDecide(approval.id, 'allow'), {
    requireMod: false,
    anchor,
  });
  useApproveHotkey(keys && rules.length > 0, () => {
    if (rules.length) onDecide(approval.id, 'allow', undefined, undefined, rules);
  }, { anchor });
  if (approval.status === 'ALLOWED' && isProjectCreate(approval) && approval.createdProject) {
    const { id, coordinatorSessionId } = approval.createdProject;
    const title = (approval.input as { title?: string } | null)?.title;
    return (
      <div className="approval-card evidence-decision-receipt">
        <div className="evidence-decision-receipt-main">
          <div className="evidence-decision-receipt-top">
            <span className="evidence-decision-receipt-mark" aria-hidden="true">✓</span>
            <span className="evidence-decision-receipt-verdict">{t('sessions.approvalCreatedProject')}</span>
            {title && <span className="evidence-decision-receipt-meta">· {title}</span>}
            <span className="evidence-decision-receipt-right">
              <Link
                className="evidence-decision-receipt-title"
                to={coordinatorSessionId ? `/sessions/${encodeId(coordinatorSessionId)}` : `/projects/${encodeId(id)}`}
              >
                {t(coordinatorSessionId ? 'sessions.approvalCreatedOpenCoordinator' : 'sessions.approvalCreatedOpenProject')}
                <span className="evidence-decision-receipt-ext" aria-hidden="true">↗</span>
              </Link>
            </span>
          </div>
        </div>
      </div>
    );
  }
  if (isQuestion) {
    // A form over options, whatever the options say. The completion decision is Orbit's own card
    // (`EvidenceDecisionCard.tsx`), drawn from the pending read; a question offering the same two
    // answers is still only a question.
    return (
      <QuestionForm
        approval={approval}
        onDecide={onDecide}
        answerable={answerable}
        waiting={waiting}
        answersTo={answersTo}
        onChatAbout={onChatAbout}
        untranslated={untranslated}
      />
    );
  }
  if (hooksTrust) {
    return (
      <HooksTrustCard
        approval={approval}
        input={hooksTrust}
        onDecide={onDecide}
        answerable={answerable}
        waiting={waiting}
        answersTo={answersTo}
      />
    );
  }
  // Settings › Translation (3A): the plan and a tool card's description as the owner reads them.
  const shown = approval.translation && !approval.translation.failed ? approval.translation : undefined;
  const plan = isPlan(approval) ? (shown?.plan || planText(approval.input)) : '';
  const translatedDescription = shown?.description;
  const dag = isDagChange(approval) ? dagInput(approval.input, cardShown) : null;
  const batch = isBatch(approval) ? batchPreview(approval.input, cardShown) : null;
  const create = createInput(approval, cardShown, t);
  const blocker = blockerResolveInput(approval, cardShown);
  const skipCheck = skipMergeCheckInput(approval);
  const mergeCheck = mergeCheckChangeInput(approval);
  const deleting = deleteInput(approval, Date.now(), t);
  const writing = workspaceWriteInput(approval, t);
  const provider = providerWriteInput(approval, t);
  const app = appAsk(approval);
  // What the composer's bar would name as the thing not being done: the proposal's own subject, and
  // never the tool's name, which says nothing about what is not being created. Null for everything
  // that is not one of Orbit's own asks — a plan, a tool call — which keeps its one-press Reject.
  // English whatever the UI is in: it rides back to the agent with the refusal.
  const declineSubject: string | null = dag
    ? (dag.preview.listTitle ?? 'this list')
    : batch
      ? `${batch.taskCount ?? 0} new task${batch.taskCount === 1 ? '' : 's'}`
      : create
        // The agent reads this: the title as it wrote it, whichever language the card is in.
        ? (createInput(approval)?.title ?? create.title)
        : blocker
          ? (blocker.subjectTitle || blocker.kind || 'this blocker')
          : skipCheck
            ? (skipCheck.taskTitle || 'this landing')
          : mergeCheck
            ? `${mergeCheck.projectTitle || 'this project'}'s merge check`
          : deleting
            ? (deleting.name || `this ${deleting.noun}`)
          : writing
            ? (writing.name || 'this workspace')
            : null;
  // A plain tool call: none of the shapes above, so the card reads the call itself (ToolCallBody).
  const plainCall = !isPlan(approval) && !dag && !batch && !create && !blocker && !skipCheck && !mergeCheck
    && !deleting && !writing && !provider && !app;
  const heading = isPlan(approval)
          ? t('sessions.approvalPlanConfirm')
          : dag
            ? t('sessions.approvalDagConfirm', { list: dag.preview.listTitle ?? t('sessions.approvalThisList') })
            : batch
              ? t('sessions.approvalBatchConfirm', { count: batch.taskCount ?? 0 })
              : create
                ? create.isProject
                  ? t('sessions.approvalCreateProjectConfirm', { title: create.title })
                  // A task's own name is the card's first row, where it can wrap to as many lines
                  // as it needs; the header carries the count, exactly as the batch card's does.
                  : startWhenOf(create)
                    ? t(CONDITION_COPY.createTaskHeading)
                    : t('sessions.approvalCreateTaskConfirm')
                : blocker
                  ? t('sessions.approvalBlockerConfirm', { project: blocker.projectTitle || t('sessions.approvalBlockerTheProject') })
                  : skipCheck
                    ? t('sessions.approvalSkipConfirm', { task: skipCheck.taskTitle || t('sessions.approvalSkipThisTask') })
                    : mergeCheck
                      ? t('projects.landingCheckConfirmTitle')
                      : deleting
                        ? deleting.noun === 'runner'
                          ? t('sessions.approvalDeleteRunnerConfirm', { name: deleting.name || t('sessions.approvalThisRunner') })
                          : t('sessions.approvalDeleteWorkspaceConfirm', { name: deleting.name || t('sessions.approvalThisWorkspace') })
                        : writing
                          ? t(writing.creating ? 'sessions.approvalWorkspaceCreateConfirm' : 'sessions.approvalWorkspaceChangeConfirm', {
                              name: writing.name || t('sessions.approvalThisWorkspace'),
                            })
                          : provider
                            ? provider.name
                              ? t(PROVIDER_WORDS[provider.verb].confirmNamed, { name: provider.name })
                              : t(PROVIDER_WORDS[provider.verb].confirm)
                            : app ? app.heading
                            : toolHeading(approval.toolName, approval.input, t);
  const allRuleNames = ruleNames(rules);
  const shownRuleNames = allRuleNames.slice(0, MAX_SHOWN_RULES);
  const hiddenRuleNames = allRuleNames.slice(MAX_SHOWN_RULES);
  const hasCommand = Boolean(
    approval.input && typeof approval.input === 'object' && typeof (approval.input as { command?: unknown }).command === 'string' && (approval.input as { command: string }).command.trim(),
  );
  return (
    <ReviewCard enabled={compact} title={heading}
      summary={plainCall ? toolCallSummary(approval.toolName, approval.input) : markdownToPlainLines(plan || create?.prose || '')}
      meta={!waiting ? t('sessions.approvalNoLongerWaiting') : undefined}
      open={reviewOpen} onOpenChange={setReviewOpen}>
    <div ref={anchor} className={plainCall ? 'approval-card is-tool-call' : 'approval-card'}>
      {subagent !== null && (
        <div className="approval-subagent">{subagent ? t('sessions.approvalAgentNamed', { name: subagent }) : t('sessions.approvalAgent')}</div>
      )}
      <div className="approval-head">
        {plainCall ? (
          <>
            <ToolCallIcon toolName={approval.toolName} hasCommand={hasCommand} />
            <span className="approval-head-title">{heading}</span>
          </>
        ) : (
          heading
        )}
        {plainCall && approval.toolName && <span className="approval-tool-chip">{approval.toolName}</span>}
      </div>
      {/* A create is read top to bottom like a plan, so it grows instead of scrolling. */}
      <div className={`approval-body${plan || create || blocker || skipCheck || mergeCheck || deleting || writing || provider || app || plainCall ? ' is-plan' : ''}`}>
        {plan ? (
          <Markdown
            remarkPlugins={[remarkGfm]}
            rehypePlugins={[rehypeCodeWords, rehypeReferenceGaps]}
            urlTransform={transcriptUrlTransform}
            components={{ a: MarkdownLink, img: MarkdownImage }}
          >
            {plan}
          </Markdown>
        ) : dag ? (
          <DagChangeBody note={dag.note} preview={dag.preview} />
        ) : batch ? (
          <BatchCreateBody preview={batch} />
        ) : create ? (
          <CreateBody input={create} />
        ) : blocker ? (
          <BlockerResolveBody input={blocker} />
        ) : skipCheck ? (
          <SkipMergeCheckBody input={skipCheck} />
        ) : mergeCheck ? (
          <MergeCheckChangeBody input={mergeCheck} />
        ) : deleting ? (
          <DeleteBody input={deleting} />
        ) : writing ? (
          <WorkspaceWriteBody input={writing} />
        ) : provider ? (
          <ProviderWriteBody input={provider} />
        ) : app ? (
          <AppApprovalBody ask={app} />
        ) : (
          <ToolCallBody toolName={approval.toolName} input={approval.input} translatedDescription={translatedDescription} />
        )}
        {cardTranslation && (
          <CardTranslationFoot flipped={cardOriginal} onFlip={() => setCardOriginal((v) => !v)} />
        )}
      </div>
      {waiting && (batch || create) && (
        <WhereLine
          visibility={work?.visibility}
          project={goesIntoProject(approval)}
          decider={approval.decider}
        />
      )}
      {answersTo}
      {!waiting && <UnanswerableNote />}
      {untranslated && answerable && <UntranslatedFoot id={approval.id} held={untranslated} onDecide={onDecide} />}
      <CardActions className={rules.length > 0 ? 'approval-actions has-remember-scope' : 'approval-actions'}>
        <CardActionButton
          tone="primary"
          disabled={!answerable}
          onClick={() => onDecide(approval.id, 'allow')}
        >
          {isPlan(approval)
            ? t('sessions.approvalPlanApprove')
            : dag
              ? t('sessions.approvalDagApply')
              : batch
                ? // The count, not "them": the question above it scrolls away on a long batch. The
                  // native card says the same (`Approvals.batchCreateAction`).
                  t('sessions.approvalBatchCreate', { count: batch.taskCount ?? 0 })
                : create
                  ? t('sessions.approvalCreateIt')
                  : blocker
                    ? t('sessions.approvalBlockerResolve')
                    : skipCheck
                      ? t('sessions.approvalSkipAction')
                      : mergeCheck
                        ? t('common.confirm')
                        : deleting
                          ? t('sessions.approvalDeleteIt')
                          : writing
                            ? t(writing.creating ? 'sessions.approvalCreateIt' : 'sessions.approvalSaveChanges')
                            : provider
                              ? t(PROVIDER_WORDS[provider.verb].action)
                              : app ? app.confirm
                              : t('sessions.approvalApprove')}
          {keys && <span className="approval-kbd">{ENTER_HINT}</span>}
        </CardActionButton>
        {rules.length > 0 && (
          <CardActionButton
            tone="accent"
            disabled={!answerable}
            title={t('sessions.approvalAlwaysAllowHint', { rules: allRuleNames.join(', ') })}
            onClick={() => onDecide(approval.id, 'allow', undefined, undefined, rules)}
          >
            {t('sessions.approvalAlwaysAllow')}
            {keys && <span className="approval-kbd">{SHORTCUT_HINT}</span>}
          </CardActionButton>
        )}
        <CardActionButton
          tone="secondary"
          disabled={!answerable}
          onClick={() => {
            // One of Orbit's own proposals: the press is "not this, and here is what instead",
            // so it arms the composer and the refusal rides back with the next send. Everything
            // else — a plan, a tool call — is denied where it stands.
            if (declineSubject !== null && onDecline) {
              setReviewOpen(false);
              onDecline(approval.id, approval.toolName ?? '', declineSubject);
            } else {
              onDecide(approval.id, 'deny');
            }
          }}
        >
          {/* Orbit's own asks say what the question card says, because the press does what the
              question card's press does. A plan and a plain tool call keep their own words: both
              are refused where they stand, with nothing to discuss. */}
          {app ? 'Decline' : t(isPlan(approval)
            ? 'sessions.approvalPlanKeep'
            : declineSubject !== null && talkable ? 'sessions.approvalChatEmoji' : 'sessions.approvalReject')}
        </CardActionButton>
      </CardActions>
      {rules.length > 0 && (
        <div className={`approval-remember-scope${answerable ? '' : ' is-disabled'}`}>
          <span className="approval-remember-label">{t('sessions.approvalAlwaysAllowRemembers')}</span>
          {shownRuleNames.map((name, idx) => (
            <code key={`${name}-${idx}`} className="approval-rule">{name}</code>
          ))}
          {hiddenRuleNames.length > 0 && (
            <Tooltip content={hiddenRuleNames.join(', ')} mono>
              <span className="approval-rule-more">{t('sessions.approvalMore', { count: String(hiddenRuleNames.length) })}</span>
            </Tooltip>
          )}
        </div>
      )}
    </div>
    </ReviewCard>
  );
}

/**
 * What is being ended, and what the agent says has changed.
 *
 * Two sentences, in the order the decision is made in: what this blocker asked a person to do, then
 * the argument that it is no longer needed. The agent's reason is second and marked as the agent's,
 * because it is a claim being judged rather than a fact being reported — and it is the text that
 * stays on the row afterwards as the resolution note.
 */
function BlockerResolveBody({ input }: { input: BlockerResolveInput }): JSX.Element {
  const { t } = useLocale();
  // What this wait is about, in one line: the task when it is about one, and otherwise the kind —
  // a blocker about a provider or the project itself has no task to name, and a card that then
  // said nothing at all above the sentence would read as though it came from nowhere.
  const about = input.subjectTitle ? t('sessions.approvalBlockerAbout', { subject: input.subjectTitle }) : input.kind;
  return (
    <div className="dag-approval">
      {about && <p className="dag-approval-caption">{about}</p>}
      <Markdown
        remarkPlugins={[remarkGfm]}
        rehypePlugins={[rehypeCodeWords, rehypeReferenceGaps]}
        urlTransform={transcriptUrlTransform}
        components={{ a: MarkdownLink, img: MarkdownImage }}
      >
        {input.requiredAction}
      </Markdown>
      <p className="dag-approval-caption">{t('sessions.approvalBlockerReason')}</p>
      <Markdown
        remarkPlugins={[remarkGfm]}
        rehypePlugins={[rehypeCodeWords, rehypeReferenceGaps]}
        urlTransform={transcriptUrlTransform}
        components={{ a: MarkdownLink, img: MarkdownImage }}
      >
        {input.reason}
      </Markdown>
    </div>
  );
}

/**
 * What is being skipped, and what the coordinator says is the matter with it.
 *
 * Three sentences in the order the decision is made in: what this is about (the landing, named by the
 * task it delivers), the command that would not run — verbatim, on its own line, because the whole
 * question is whether THAT command should hold up THAT landing — and then the agent's claim that the
 * red is the check's rather than the work's, marked as the agent's for the same reason the blocker
 * card marks its own. The command is shown and not run: nothing here proves it would fail.
 *
 * Its neighbour below is the other half of that question — changing the command rather than going
 * past it — and the two cards are deliberately separate: an owner who lets this landing through has
 * not agreed to run something else next time.
 */
function SkipMergeCheckBody({ input }: { input: SkipMergeCheckInput }): JSX.Element {
  const { t } = useLocale();
  return (
    <div className="dag-approval">
      {input.projectTitle && <p className="dag-approval-caption">{t('sessions.approvalSkipIn', { project: input.projectTitle })}</p>}
      <p className="dag-approval-caption">{t('sessions.approvalSkipCommand')}</p>
      <pre className="approval-input">{input.checkCommand}</pre>
      {input.failure && <p className="dag-approval-foot">{input.failure}</p>}
      <p className="dag-approval-caption">{t('sessions.approvalSkipReason')}</p>
      <Markdown
        remarkPlugins={[remarkGfm]}
        rehypePlugins={[rehypeCodeWords, rehypeReferenceGaps]}
        urlTransform={transcriptUrlTransform}
        components={{ a: MarkdownLink, img: MarkdownImage }}
      >
        {input.reason}
      </Markdown>
      <p className="create-criteria-note">
        {t('sessions.approvalSkipNote', { branch: input.mainBranch })}
      </p>
    </div>
  );
}

/**
 * What goes, in the server's words: where it stands, then — for a runner — every workspace deleted
 * with it, by name, since those are what the owner may not have had in mind. Then what deleting
 * means, in the words the runner page's own Delete uses.
 */
function DeleteBody({ input }: { input: DeleteInput }): JSX.Element {
  const { t } = useLocale();
  return (
    <div className="dag-approval">
      <p className="dag-approval-note">{input.status}</p>
      {input.workDir && <pre className="approval-input">{input.workDir}</pre>}
      {input.noun === 'runner' && (input.workspaces.length > 0 ? (
        <>
          <p className="dag-approval-caption">{t('sessions.approvalDeleteGoesWith')}</p>
          <ul className="dag-approval-ops">
            {input.workspaces.map((w, i) => (
              <li key={i} className="dag-op dag-op--remove">
                <span className="dag-op-verb">−</span>
                <span className="dag-op-text">{w.name}</span>
                {w.workDir && <span className="dag-op-noop">{w.workDir}</span>}
              </li>
            ))}
          </ul>
        </>
      ) : (
        !input.workspaceImpact && <p className="dag-approval-foot">{t('sessions.approvalDeleteNoWorkspaces')}</p>
      ))}
      <p className="create-criteria-note">
        {input.noun === 'runner'
          ? input.workspaceImpact ?? t('sessions.approvalDeleteRunnerNote')
          : t('sessions.approvalDeleteWorkspaceNote')}
      </p>
    </div>
  );
}

/**
 * What a workspace write does, in the server's words: which workspace and where it stands, each
 * variable by name and value, what a write of the variables takes away, then the rest of what changes.
 * A value is on its own line in full: a value cut short would be a yes to something nobody read.
 */
function WorkspaceWriteBody({ input }: { input: WorkspaceWriteInput }): JSX.Element {
  const { t } = useLocale();
  return (
    <div className="dag-approval">
      <p className="dag-approval-note">{input.status}</p>
      {input.workDir && <pre className="approval-input">{input.workDir}</pre>}
      {input.env && (
        <>
          <p className="dag-approval-caption">{t('sessions.approvalWorkspaceVariables')}</p>
          {input.env.length > 0
            ? input.env.map(({ name, value }) => (
                <pre key={name} className="approval-input">{`${name}=${value}`}</pre>
              ))
            : <p className="dag-approval-foot">{t('sessions.approvalWorkspaceNoVariables')}</p>}
        </>
      )}
      {input.envRemoved.length > 0 && (
        <>
          <p className="dag-approval-caption">{t('sessions.approvalWorkspaceVariablesRemoved')}</p>
          <pre className="approval-input">{input.envRemoved.join('\n')}</pre>
        </>
      )}
      {input.fields.map(({ caption, value }) => (
        <Command key={caption} label={caption} command={value} />
      ))}
      <p className="create-criteria-note">{t('sessions.approvalWorkspaceNote')}</p>
    </div>
  );
}

/**
 * What the merge check is now, and what it would become.
 *
 * Two commands and nothing else, because their difference IS the decision: everything else about
 * this project's integration line — which branch the work lands on — is not being asked about and
 * could not be given away here. The current value comes from the project read rather than from the
 * agent's recollection of it, which is the thing a person is here to check.
 *
 * A check that is being REMOVED says so in words: an empty line on the right reads as a loading
 * state, not as "no check at all".
 */
function MergeCheckChangeBody({ input }: { input: MergeCheckChangeInput }): JSX.Element {
  const { t } = useLocale();
  const raw = input.snapshot;
  const command = (value: unknown): string | null => typeof value === 'string' ? value : null;
  const seconds = (value: unknown): number | null => typeof value === 'number' ? value : null;
  const value = (key: string, after: boolean): unknown =>
    after && Object.prototype.hasOwnProperty.call(raw, key) ? raw[key] : raw[`current${key[0].toUpperCase()}${key.slice(1)}`];
  return (
    <div className="dag-approval">
      {input.projectTitle && <p className="dag-approval-note">{input.projectTitle}</p>}
      <div className="landing-check-confirmation">
        {(['landing', 'merge'] as const).map((layer) => (
          <section key={layer}>
            <h4>{layer === 'landing' ? t('projects.landingCheckLabel') : t('sessions.approvalMergeCheck')}</h4>
            {[false, true].map((after) => {
              const check = command(value(`${layer}CheckCommand`, after));
              const timeout = seconds(value(`${layer}CheckTimeoutSeconds`, after));
              return <div key={String(after)}>
                <Command label={t(after ? 'sessions.approvalMergeCheckAfter' : 'sessions.approvalMergeCheckNow')} command={check ?? t('sessions.approvalMergeCheckNone')} />
                {timeout !== null ? <p className="dag-approval-caption">{t('sessions.approvalMergeCheckSeconds', { count: String(timeout) })}</p> : null}
              </div>;
            })}
          </section>
        ))}
      </div>
      <p className="dag-approval-caption">{t('projects.landingCheckApplies')}</p>
    </div>
  );
}

/** The yes on a provider write's card. The native card says the same (`ProviderWritePreview.action`). */
const PROVIDER_WORDS = {
  add: {
    confirm: 'sessions.approvalProviderAddConfirm',
    confirmNamed: 'sessions.approvalProviderAddNamedConfirm',
    action: 'sessions.approvalProviderAdd',
  },
  change: {
    confirm: 'sessions.approvalProviderChangeConfirm',
    confirmNamed: 'sessions.approvalProviderChangeNamedConfirm',
    action: 'sessions.approvalSaveChanges',
  },
  delete: {
    confirm: 'sessions.approvalProviderDeleteConfirm',
    confirmNamed: 'sessions.approvalProviderDeleteNamedConfirm',
    action: 'sessions.approvalDeleteIt',
  },
} as const;
export const PROVIDER_CHANGE_NOTE = englishT('sessions.approvalProviderChangeNote');
export const PROVIDER_DELETE_NOTE = englishT('sessions.approvalProviderDeleteNote');
export const PROVIDER_MODELS_REPLACE = englishT('sessions.approvalProviderModelsReplace');

/** A provider as it would be written: the fields by name, then the model list one model a row. */
function ProviderWriteBody({ input }: { input: ProviderWriteInput }): JSX.Element {
  const { t } = useLocale();
  return (
    <div className="dag-approval">
      {input.fields.length > 0 && (
        <dl className="provider-write-fields">
          {input.fields.map(({ caption, value, mono }) => (
            <div key={caption}>
              <dt>{caption}</dt>
              <dd>{mono ? <code>{value}</code> : value}</dd>
            </div>
          ))}
        </dl>
      )}
      {input.models && (
        <>
          <p className="dag-approval-caption">
            {t(input.verb === 'change' ? 'sessions.approvalProviderModelsReplace' : 'sessions.approvalProviderModels')}
          </p>
          <ul className="dag-approval-changes provider-write-models">
            {input.models.map((m) => (
              <li key={m.value}>
                <span>
                  <code>{m.value}</code>
                  {m.isDefault && <span className="provider-write-default">{t('sessions.approvalProviderDefault')}</span>}
                </span>
                <span className="provider-write-model">{[m.label, m.context].filter(Boolean).join(' · ')}</span>
              </li>
            ))}
          </ul>
        </>
      )}
      {input.verb === 'change' && <p className="dag-approval-foot">{t('sessions.approvalProviderChangeNote')}</p>}
      {input.verb === 'delete' && <p className="dag-approval-note">{t('sessions.approvalProviderDeleteNote')}</p>}
    </div>
  );
}

/** One command on the card: the label above it, the command as it would be run below. */
function Command({ label, command }: { label: string; command: string }): JSX.Element {
  return (
    <>
      <p className="dag-approval-caption">{label}</p>
      <pre className="approval-input">{command}</pre>
    </>
  );
}

/** What a single create would write. The batch card's skeleton, one size down: the consequence
 *  first, then where it lands and the name — and the two fields that used to be the whole card,
 *  folded. */
function CreateBody({ input }: { input: CreateInput }): JSX.Element {
  const { t } = useLocale();
  const [descriptionOpen, setDescriptionOpen] = useState(false);
  const [criteriaOpen, setCriteriaOpen] = useState(false);
  const [briefOpen, setBriefOpen] = useState(false);
  const noun = createFoldNoun(input);
  const detail = createDetail(input, t);
  const startWhen = startWhenOf(input);
  // A task's criteria is one prose block written as a prompt for the agent that will run it — the
  // field that turns into a wall. Its marks taken off, its lines kept, and folded at the ceiling the
  // owner-confirmation card folds a run's report at, which is the same kind of field read by the
  // same person. A project's criteria are a declared list of assertions, and the list is what
  // makes them readable.
  const said = markdownToPlainLines(input.criteria);
  const long = said.length > REPORT_CLAMP;
  return (
    <div className="dag-approval">
      <ImpactPills preview={input.preview} withZeroStarting={false} />
      {detail && <p className="dag-approval-foot">{detail}</p>}
      {input.coordinatorLine && <p className="dag-approval-foot">{input.coordinatorLine}</p>}
      {input.brief && <details className="create-fold" open={briefOpen} onToggle={(e) => setBriefOpen(e.currentTarget.open)}>
        <summary>{briefOpen ? createFoldHideLabel('brief', t) : createFoldLabel('brief', input.brief.length, t)}</summary>
        <Markdown remarkPlugins={[remarkGfm]} rehypePlugins={[rehypeCodeWords, rehypeReferenceGaps]} urlTransform={transcriptUrlTransform} components={{ a: MarkdownLink, img: MarkdownImage }}>{input.brief}</Markdown>
      </details>}
      {!input.isProject && input.title && <p className="create-title">{input.title}</p>}
      {startWhen && <StartWhenFacts lines={startWhen} />}
      {input.prose && (
        <details
          className="create-fold"
          open={descriptionOpen}
          onToggle={(e) => setDescriptionOpen((e.currentTarget as HTMLDetailsElement).open)}
        >
          <summary>
            {descriptionOpen
              ? createFoldHideLabel(noun, t)
              : createFoldLabel(noun, input.prose.length, t)}
          </summary>
          <Markdown
            remarkPlugins={[remarkGfm]}
            rehypePlugins={[rehypeCodeWords, rehypeReferenceGaps]}
            urlTransform={transcriptUrlTransform}
            components={{ a: MarkdownLink, img: MarkdownImage }}
          >
            {input.prose}
          </Markdown>
        </details>
      )}
      {input.criteria && (
        <>
          <p className="dag-approval-caption">{t('sessions.approvalCreateDoneWhen')}</p>
          {input.isProject ? (
            <>
              <Markdown
                remarkPlugins={[remarkGfm]}
                rehypePlugins={[rehypeCodeWords, rehypeReferenceGaps]}
                urlTransform={transcriptUrlTransform}
                components={{ a: MarkdownLink, img: MarkdownImage }}
              >
                {input.criteria}
              </Markdown>
              <p className="create-criteria-note">{t('sessions.approvalCreateCriteriaConfirmedAtStart')}</p>
            </>
          ) : (
            <>
              <p className="dag-approval-criteria">
                {long && !criteriaOpen ? `${said.slice(0, REPORT_CLAMP).trimEnd()}…` : said}
              </p>
              {long && (
                <button
                  type="button"
                  className="decision-ask-toggle"
                  aria-expanded={criteriaOpen}
                  onClick={() => setCriteriaOpen(!criteriaOpen)}
                >
                  {t(criteriaOpen ? 'common.showLess' : 'sessions.approvalShowAll')}
                </button>
              )}
            </>
          )}
        </>
      )}
    </div>
  );
}

/**
 * The consequence lines a card leads with, in the order a person decides in. The batch card has led
 * with these since it was written; a single create reads the same lines, because one task is a batch
 * of one and the two cards saying the same kind of thing first is what makes one family of them.
 *
 * `withZeroStarting` is the one place the two differ: a batch states its running count even when it
 * is zero — the card is about counts, and "0" is an answer — where a single task that starts nothing
 * says nothing, since the pill it would get ("0 start running within the minute") reads as "nothing
 * will happen" on a card where the other lines are not there to qualify it.
 */
function impactLines(
  preview: BatchPreview,
  { withZeroStarting, t = englishT }: { withZeroStarting: boolean; t?: TranslateFn },
): Array<{ tone: '' | 'run' | 'block'; text: string }> {
  const starting = preview.startingNow ?? 0;
  const blocked = preview.blocked ?? 0;
  const manual = preview.needsManualStart ?? 0;
  const inert = preview.notDispatchable ?? 0;
  const lines: Array<{ tone: '' | 'run' | 'block'; text: string }> = [];
  if (starting > 0 || withZeroStarting) {
    lines.push({
      tone: starting > 0 ? 'run' : '',
      text: t('sessions.approvalImpactStarting', { count: starting }),
    });
  }
  if (blocked > 0) {
    lines.push({ tone: '', text: t('sessions.approvalImpactWaiting', { count: blocked }) });
  }
  if (manual > 0) {
    // Every root of a fresh DAG. Auto-run starts a task when a prerequisite finishes, so one
    // with no prerequisites is never picked up however unblocked it looks — saying "will
    // start" here is what this card got wrong before it was ever used.
    lines.push({
      tone: '',
      text: t('sessions.approvalImpactManual', { count: manual }),
    });
  }
  if (inert > 0) {
    // Not the same as blocked: nothing finishing will release these. They sit until a person
    // assigns them, so a batch that is silently all of these did nothing at all.
    lines.push({
      tone: 'block',
      text: t('sessions.approvalImpactCannotRun', { count: String(inert) }),
    });
  }
  return lines;
}

/** Those lines as the card draws them: tinted, at the top, before anything else. */
function ImpactPills({ preview, withZeroStarting }: {
  preview: BatchPreview | null;
  withZeroStarting: boolean;
}): JSX.Element | null {
  const { t } = useLocale();
  if (!preview) return null;
  const lines = impactLines(preview, { withZeroStarting, t });
  if (lines.length === 0) return null;
  return (
    <div className="dag-approval-impact">
      {lines.map((l, i) => (
        <span key={i} className={`dag-impact${l.tone ? ` dag-impact--${l.tone}` : ''}`}>
          {l.text}
        </span>
      ))}
    </div>
  );
}

/** The batch's shape in words: `describeShape` (lib/batchGraph) in the UI language. */
export function batchShape(g: BatchGraphData, t: TranslateFn = englishT): string {
  const count = String(g.nodes.length);
  const width = String(g.width);
  if (g.nodes.length === 0) return '';
  if (g.edges.length === 0) {
    return g.nodes.length === 1 ? t('sessions.approvalBatchShapeSingle') : t('sessions.approvalBatchShapeIndependent', { count });
  }
  if (g.width === 1) return t('sessions.approvalBatchShapeChain', { count });
  if (g.depth === 2 && g.nodes.filter((n) => n.layer === 0).length === 1) {
    return t('sessions.approvalBatchShapeAfterOne', { width });
  }
  return t('sessions.approvalBatchShapeLevels', { depth: String(g.depth), width });
}

/**
 * What a batch would create, led by how much of it starts running.
 *
 * The titles are the least useful part and the most eye-catching, so they come last and only a
 * window of them. The decision is the counts: fifty tasks of which forty-eight wait on each other
 * costs two runs, and fifty independent ones costs fifty.
 */
function BatchCreateBody({ preview }: { preview: BatchPreview }): JSX.Element {
  const { t } = useLocale();
  const edges = (preview.internalEdges ?? 0) + (preview.externalEdges ?? 0);
  const tasks = validBatchTasks(preview.tasks);
  // Described from the window the card draws, not the whole batch — so the sentence says what the
  // picture shows, and the "+N more" below says what it does not.
  const graph = buildBatchGraph(tasks);
  const shape = batchShape(graph, t);
  return (
    <div className="dag-approval">
      <ImpactPills preview={preview} withZeroStarting />
      {(preview.lists?.length ?? 0) > 0 && (
        <p className="dag-approval-foot">
          {t('sessions.approvalBatchInto', { lists: preview.lists!.map((l) => l.title).join(', ') })}
          {edges > 0 && ` · ${t('sessions.approvalBatchEdges', { count: edges })}`}
        </p>
      )}
      <p className="dag-approval-caption">
        {shape ? t('sessions.approvalBatchTasksShape', { shape }) : t('sessions.approvalBatchTasks')}
      </p>
      {/* The picture — the project page's own canvas, drawn top to bottom on a card — or, when
          there is no shape to draw or none that fits this width, the titles. A chain of ten and ten
          unrelated tasks produce the same list and behave completely differently, and that is
          exactly what a picture shows and a list cannot. */}
      <BatchGraph
        tasks={tasks}
        fallback={
          <ul className="dag-approval-ops">
            {tasks.map((task, i) => (
              <li key={i} className="dag-op">
                <span className="dag-op-verb">+</span>
                <span className="dag-op-text">{task.title}</span>
                {((task.dependsOnRefs?.length ?? 0) + (task.dependsOnTaskIds?.length ?? 0)) > 0 && (
                  <span className="dag-op-noop">
                    {t('sessions.approvalBatchWaitsOn', {
                      count: String((task.dependsOnRefs?.length ?? 0) + (task.dependsOnTaskIds?.length ?? 0)),
                    })}
                  </span>
                )}
              </li>
            ))}
          </ul>
        }
      />
      {(preview.titlesTruncated ?? 0) > 0 && (
        <p className="dag-approval-foot">{t('sessions.approvalMore', { count: String(preview.titlesTruncated) })}</p>
      )}
    </div>
  );
}

/**
 * What a dependency restructure would do, in the order a person decides in.
 *
 * The consequence leads, because it is the part that is not visible in the ops. A batch reading
 * "remove 4 edges" is unremarkable until you know it releases 40 tasks, and the sweep collects
 * those within the minute — the edges are what is written, the released tasks are what happens.
 */
function DagChangeBody({ note, preview }: { note: string; preview: DagPreview }): JSX.Element {
  const { t } = useLocale();
  const runnable = preview.becomingRunnable ?? 0;
  const manual = preview.becomingManual ?? 0;
  const blocked = preview.becomingBlocked ?? 0;
  const ops = preview.ops ?? [];
  return (
    <div className="dag-approval">
      {note && <p className="dag-approval-note">{note}</p>}
      <div className="dag-approval-impact">
        {runnable > 0 && (
          <span className="dag-impact dag-impact--run">
            {t('sessions.approvalDagRunnable', { count: runnable })}
          </span>
        )}
        {blocked > 0 && (
          <span className="dag-impact dag-impact--block">
            {t('sessions.approvalDagStops', { count: blocked })}
          </span>
        )}
        {manual > 0 && (
          // Freed from waiting and still not going anywhere: losing your last prerequisite means
          // nothing is left to trigger you.
          <span className="dag-impact">
            {t('sessions.approvalDagManual', { count: manual })}
          </span>
        )}
        {runnable === 0 && blocked === 0 && manual === 0 && (
          <span className="dag-impact">{t('sessions.approvalDagNoChange')}</span>
        )}
      </div>
      {ops.length > 0 && <p className="dag-approval-caption">{t('sessions.approvalDagEdgesWritten')}</p>}
      <ul className="dag-approval-ops">
        {ops.map((o, i) => (
          <li key={i} className={`dag-op dag-op--${o.op}${o.noop ? ' is-noop' : ''}`}>
            <span className="dag-op-verb">{o.op === 'add' ? '+' : '−'}</span>
            <span className="dag-op-text">
              {t(o.op === 'add' ? 'sessions.approvalDagWaitsOn' : 'sessions.approvalDagNoLongerWaitsOn', {
                task: o.taskTitle ?? '',
                dependency: o.dependsOnTitle ?? '',
              })}
            </span>
            {o.noop && <span className="dag-op-noop">{t('sessions.approvalDagAlreadySo')}</span>}
          </li>
        ))}
      </ul>
      {(preview.changes?.length ?? 0) > 0 && (
        <>
        <p className="dag-approval-caption">{t('sessions.approvalDagChanges')}</p>
        <ul className="dag-approval-changes">
          {preview.changes!.map((c) => (
            <li key={c.taskId}>
              <span className="dag-change-title">{c.title ?? c.taskId}</span>
              <span className="dag-change-move">
                {c.from} → {c.to}
              </span>
            </li>
          ))}
        </ul>
        </>
      )}
      <p className="dag-approval-foot">
        {t('sessions.approvalDagEdges', { before: String(preview.edgesBefore ?? ''), after: String(preview.edgesAfter ?? '') })}
      </p>
    </div>
  );
}

type QOption = { label?: string; description?: string };
type QItem = { question?: string; header?: string; options?: QOption[]; multiSelect?: boolean };

function questionsOf(input: unknown): QItem[] {
  if (input && typeof input === 'object' && Array.isArray((input as { questions?: unknown }).questions)) {
    return (input as { questions: QItem[] }).questions;
  }
  return [];
}

/** What a chat reply to a question card answers, for ✦ Optimize (`replyingTo`): each question as the
 *  card shows it, with its options. */
export function questionReplyContext(questions: QItem[]): string {
  return questions
    .map((q) => {
      const title = [q.header, q.question].filter(Boolean).join(': ');
      const options = (q.options ?? [])
        .filter((o) => o.label)
        .map((o) => `- ${o.label}${o.description ? `: ${o.description}` : ''}`);
      return [title + (q.multiSelect ? ' (pick any)' : ''), ...options].join('\n');
    })
    .join('\n\n');
}

/** AskUserQuestion: pick option(s) per question and submit, like Claude's TUI. The picks
 *  ride back to claude as `answers` (question text → labels) on an `allow`. */
function QuestionForm({
  approval,
  onDecide,
  answerable,
  waiting,
  answersTo,
  onChatAbout,
  untranslated,
}: {
  approval: ApprovalInfo;
  onDecide: OnDecide;
  /** Whether this person's answer reaches anybody. */
  answerable: boolean;
  /** Whether anybody's does. */
  waiting: boolean;
  /** Whose it is, when it is somebody else's. */
  answersTo: ReactNode;
  onChatAbout?: (id: string, question: string, about: string) => void;
  untranslated?: HeldDecision;
}): JSX.Element {
  const { t } = useLocale();
  const [reviewOpen, setReviewOpen] = useState(false);
  // Shown in the owner's language once the server has translated the card (Settings › Translation, 3A).
  // Answers are keyed by what is shown; the server maps them back to the English the engine asked in.
  const questions = shownQuestions(questionsOf(approval.input), approval.translation);
  // A card back after its answer could not be translated starts from that answer (1A).
  const [seed] = useState(() => seededAnswers(questions, untranslated));
  const [sel, setSel] = useState<Record<string, string[]>>(seed.sel);
  // Free-text answers, keyed by question text — claude's AskUserQuestion always lets
  // the user type their own answer instead of picking a listed option.
  const [custom, setCustom] = useState<Record<string, string>>(seed.custom);
  // "Chat about this": rather than picking an option, the user replies conversationally
  // in the main composer (handled by WorkspaceView via onChatAbout). The reply still rides back
  // as a `deny` message so claude reads it as in-turn feedback instead of a forced option.
  const chatLabel = questions[0]?.header || questions[0]?.question || '';

  const toggle = (q: string, label: string, multi: boolean) => {
    setSel((prev) => {
      const cur = prev[q] ?? [];
      if (multi) {
        return { ...prev, [q]: cur.includes(label) ? cur.filter((l) => l !== label) : [...cur, label] };
      }
      return { ...prev, [q]: cur.includes(label) ? [] : [label] };
    });
    // Single-select: a listed option and free text are mutually exclusive.
    if (!multi) setCustom((prev) => (prev[q] ? { ...prev, [q]: '' } : prev));
  };

  const onCustom = (q: string, value: string, multi: boolean) => {
    setCustom((prev) => ({ ...prev, [q]: value }));
    // Single-select: typing a custom answer clears any picked option.
    if (!multi && value.trim()) setSel((prev) => (prev[q]?.length ? { ...prev, [q]: [] } : prev));
  };

  // A question is answered once it has a picked option or non-empty typed text.
  const answered = (qq: QItem): boolean => {
    const q = qq.question ?? '';
    return (sel[q]?.length ?? 0) > 0 || (custom[q]?.trim().length ?? 0) > 0;
  };
  const complete = questions.length > 0 && questions.every(answered);

  const submit = () => {
    if (!complete) return;
    const answers: Record<string, string[]> = {};
    for (const qq of questions) {
      const q = qq.question ?? '';
      const picks = [...(sel[q] ?? [])];
      const typed = custom[q]?.trim();
      if (typed) picks.push(typed);
      if (q && picks.length) answers[q] = picks;
    }
    onDecide(approval.id, 'allow', answers);
  };

  return (
    <ReviewCard title={t('sessions.approvalQuestionTitle')}
      summary={questions.map((question) => question.question ?? '').join(' · ')}
      meta={!waiting ? t('sessions.approvalNoLongerWaiting') : t('sessions.approvalQuestionCount', { count: questions.length })}
      open={reviewOpen} onOpenChange={setReviewOpen}>
    <div className="approval-card">
      <div className="approval-head">{t('sessions.approvalQuestionHead')}</div>
      <div className="approval-body is-questions">
        <div className="chat-questions">
          {questions.map((qq, k) => {
            const q = qq.question ?? '';
            const multi = !!qq.multiSelect;
            const picked = sel[q] ?? [];
            return (
              <div className="chat-q" key={k}>
                {qq.header && <div className="chat-q-header">{qq.header}</div>}
                {q && <div className="chat-q-text">{q}</div>}
                <div className="chat-q-opts">
                  {(qq.options ?? []).map((o, j) => {
                    const label = o?.label ?? '';
                    const on = picked.includes(label);
                    return (
                      <button
                        type="button"
                        className={`chat-q-opt chat-q-opt-btn${on ? ' is-picked' : ''}`}
                        key={j}
                        disabled={!answerable}
                        onClick={() => toggle(q, label, multi)}
                      >
                        <span className="chat-q-opt-label">{label}</span>
                        {o?.description && <span className="chat-q-opt-desc">{o.description}</span>}
                      </button>
                    );
                  })}
                </div>
                <input
                  type="text"
                  className="chat-q-custom"
                  placeholder={t('sessions.ownerRequestOwnAnswer')}
                  value={custom[q] ?? ''}
                  disabled={!answerable}
                  onChange={(e) => onCustom(q, e.target.value, multi)}
                />
                {multi && <div className="chat-q-multi">{t('sessions.approvalQuestionMultiple')}</div>}
              </div>
            );
          })}
        </div>
      </div>
      {answersTo}
      {!waiting && <UnanswerableNote />}
      {untranslated && answerable && <UntranslatedFoot id={approval.id} held={untranslated} onDecide={onDecide} />}
      <CardActions className="approval-actions">
        {/* Unanswered questions cannot be submitted, so the control that would submit them is not
            pressable — the same rule the decision card's Confirm is under. */}
        <CardActionButton tone="primary" disabled={!answerable || !complete} onClick={submit}>
          {t('sessions.approvalQuestionSubmit')}
        </CardActionButton>
        {/* Chatting about it is not a way around a dead card: the reply rides back as a `deny` on
            this same approval, through the same poll loop that is no longer there to read it. */}
        <CardActionButton
          tone="outline"
          disabled={!answerable}
          onClick={() => { setReviewOpen(false); onChatAbout?.(approval.id, chatLabel, questionReplyContext(questions)); }}
        >
          {t('sessions.approvalChatEmoji')}
        </CardActionButton>
      </CardActions>
    </div>
    </ReviewCard>
  );
}
