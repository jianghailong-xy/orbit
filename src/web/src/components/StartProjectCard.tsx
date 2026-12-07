import { LANDING_CHECK_COPY, LANDING_MODE_COPY, inheritedLandingCommand, inheritedLandingTimeout } from '../lib/landingCheck';
import {
  createContext,
  lazy,
  useContext,
  useEffect,
  useId,
  useLayoutEffect,
  useRef,
  useState,
  type JSX,
  type Ref,
  type ReactNode,
  type RefObject,
} from 'react';
import { useLocation } from 'react-router-dom';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import type {
  DeliveryMode,
  HardGuardrailSpec,
  LandingAuthority,
  ProjectBranchCandidates,
  ProjectIntegrationView,
  ProjectLastMainBranch,
  ProjectOpenItemRow,
  ProjectStartRequest,
  ProjectStartSettings,
  StartProjectRequestBody,
  OwnerCardTranslation,
} from '@orbit/shared';
import {
  LANDING_POLICY_SETTINGS_COPY,
  START_LANDING_POLICY_COPY,
} from '../lib/landingPolicy';
import './LandingPolicy.css';
import { api } from '../api';
import { acceptanceConfirmationKey, acceptanceConfirmationQuery } from '../lib/acceptanceConfirmation';
import { markStatus, type ProjectDependencyGraphResponse } from '../lib/projectDependencyGraph';
import {
  projectDependencyGraphQuery,
  projectOpenItemsQuery,
} from '../lib/queries';
import {
  DEFAULT_MAIN_BRANCH,
  RUN_AT_MOST,
  RUN_DELIVERY,
  RUN_DELIVERY_AGENT_PUSH,
  RUN_DELIVERY_PLATFORM,
  RUN_LANDING_CHECK_NOT_USED,
  RUN_LINE_PROJECT_BRANCH,
  RUN_LINE_PROJECT_BRANCH_HINT,
  RUN_MAIN_BRANCH,
  RUN_MERGE_CHECK,
  RUN_MERGE_CHECK_NONE,
  RUN_MERGE_CHECK_NONE_SAYS,
  RUN_MERGE_CHECK_PLACEHOLDER,
  RUN_MERGE_CHECK_SET,
  RUN_MERGE_CHECK_TIMEOUT,
  RUN_MERGE_CHECK_TIMEOUT_HINT,
  RUN_MERGE_CHECK_TIMEOUT_UNIT,
  RUN_TASKS_LAND_ON,
  START_COMES_TO_YOU,
  START_COORDINATOR,
  START_HOW_IT_RUNS,
  START_NO_LINE,
  START_LESS,
  START_MORE,
  START_NOT_RECORDED,
  START_NOW,
  START_OPENS_COORDINATOR,
  START_PROJECT_ACTION,
  START_PROJECT_TITLE,
  START_REQUEST_GONE,
  START_TASK_GRAPH,
  START_VIEW_TASKS,
  START_VIEW_DETAILS,
  START_VIEW_DETAILS_AND_ACT,
  startPreviewSummary,
  START_YOU,
  mainBranchRef,
  planLevels,
  planTaskLabel,
  planTaskRest,
  projectStarted,
  runAutomaticSays,
  runAutomaticSaysAgentPush,
  runDeliveryAgentPushHint,
  runDeliveryPlatformHint,
  runLastChoiceFor,
  runLineMain,
  runLineMainHint,
  runMergeCheckHint,
  runMergeCheckHintAgentPush,
  runTasksAtATime,
  startAskedLine,
  startBarCaption,
  startCardBranch,
  startComesToYou,
  startDoneWhenHead,
  startExplanation,
  startHowItRunsNote,
  startInParallel,
  startMainBranch,
  startNobodyAskedLine,
  startPlanHead,
  startProject,
  type PlanLevelTask,
  type PlanTask,
} from '../lib/projectStart';
import {
  ACCEPTANCE_PROVENANCE_TITLE,
  ACCEPTANCE_SHOW_LESS_LABEL,
  CONFIRMATION_UNREAD_EXPLANATION,
  acceptanceReadLabel,
  type ConfirmationCriterion,
  type ConfirmationProjectDocument,
  type SettlementPlanChat,
} from './AcceptanceConfirmationCard';
import { AppLink } from './AppLink';
import { CardActionButton, CardActions } from './CardAction';
import { ENTER_HINT, refreshCardKeys, useDecisionCardKeys } from './CardHotkey';
import { PROVENANCE_LABEL, shortSeal } from './CriteriaDecisionCard';
import { LazyBoundary } from './ErrorBoundary';
import { MainBranchSelect } from './MainBranchSelect';
import { OWNER_SEND_BACK_ACTION } from './OwnerConfirmationCard';
import { ago } from '../lib/watches';
import './ReviewCard.css';
import { useIsMobile } from '../lib/useMediaQuery';
import { START_REVIEW_COMPACT_BELOW, START_REVIEW_WIDE_FROM } from '../lib/startCardSystem';
import { useOwnerCardTranslation } from './TranslationParts';
import { Alert } from './ui/Alert';
import { Dialog } from './ui/Dialog';
import { Drawer } from './ui/Drawer';
import { NumberInput } from './ui/NumberInput';
import { Select } from './ui/Select';
import { Spinner } from './ui/Spinner';
import { Textarea } from './ui/Textarea';
import { streamPoll } from '../lib/listBudget';
import { useProjectIntegration } from '../lib/pollOwner';
import { Tooltip, TEXT_TOOLTIP_DELAY_MS } from './ui/Tooltip';

/**
 * "Start this project?" — the one card on which the account owner starts a project: the criteria
 * it will be judged by, the plan its coordinator filed, and how it runs, pressed once.
 *
 * ASKED, NEVER INFERRED
 * ---------------------
 * The card is drawn once the coordinator has asked (`project_request_start`) and the plan passed
 * Orbit's ready check — the open `START_REQUEST` item, served beside the project's open items. It
 * used to be inferred from a project holding one task, and arrived in the middle of a coordinator
 * still deciding how to split the work. A request whose plan moved is superseded by the server on
 * that same read, so a card is never drawn for a plan that is no longer there.
 *
 * ONE PRESS, ONE WRITE
 * --------------------
 * Start sends `POST /projects/:id/start`: the seal of the criteria the coordinator asked about —
 * which the card only offers while it is the seal standing now, so it is also the version on
 * screen — and every setting as the card shows it. The settings arrive as the coordinator
 * suggested them and are the owner's to change on the card; what changed is the server's to
 * record (`differsFromRequest`), against the request this press names. A seal that moved, or a
 * project started at another end, is a 409 that writes nothing: the refusal is drawn over the
 * door's own words and the reads come round again before anything can be pressed.
 *
 * DELIVERED ONCE, AND STALE IN PLACE
 * ----------------------------------
 * A card a reader has in front of them does not vanish because the coordinator's request did: a
 * plan that moved leaves it on screen with Start dead and the reason above it, which is the moment
 * somebody who just pressed Start most needs to read why nothing happened. A new request replaces
 * it — with its own suggestions, whatever was edited on the old one — and a start made anywhere
 * takes it away, because the record of that start is drawn in the conversation where it happened
 * (`AcceptanceConfirmationReceipt`).
 *
 * The words are `lib/projectStart.ts`'s, where OrbitKit's copy-parity tests read them.
 */

/** The settings as the card edits them: the number box can be empty mid-edit, the text box is text. */
export interface StartSettingsDraft {
  /** Null for a request that named no line (P-M2): the card draws one sentence, offers no line, main
   *  branch or landing check, and the press sends no `line` — the line is decided when the first task commits. */
  line: NonNullable<ProjectStartSettings['line']> | null;
  /** The main branch by name, `refs/heads/` left off: what the menu shows and the reader types —
   *  null for a project with no repository, which has no main branch to choose. */
  upstream: string | null;
  maxConcurrentTasks: number | null;
  mergeCheckCommand: string;
  landingCheckCommand?: string;
  landingCheckTimeoutSeconds?: number | null;
  /** The check's budget in seconds — null, an empty box, for the one-hour default. */
  mergeCheckTimeoutSeconds: number | null;
  /** How the work reaches main (§10.5 O-L1, A-Q21) — null where the card offers no choice: a read
   *  that does not say, or a server that predates it. AGENT_PUSH only while the line is main. */
  deliveryMode: DeliveryMode | null;
  /** Agent-First Landing policy draft when proposed by `project_request_start` (§11.2). */
  landingPolicy?: {
    authority: LandingAuthority;
    policyText: string;
    hardGuardrails?: HardGuardrailSpec[];
    wikiGuidesCount?: number;
  } | null;
}

/** The most tasks a project may run at once, as the door bounds it (`MAX_PROJECT_CONCURRENT_TASKS`). */
export const START_MAX_CONCURRENT_TASKS = 100;

/** The escalation window a project has when the read does not say (`project.exception_escalation_seconds`'s
 *  default). */
const DEFAULT_ESCALATION_SECONDS = 7_200;

/** The card's draft of what a suggestion says. Every project is Automatic, so a suggestion's
 *  `automatic`, from a coordinator that still sends one, is not read. */
export function startDraftOf(
  settings: ProjectStartSettings,
  standing: Pick<
    ProjectIntegrationView,
    'repository' | 'upstreamRef' | 'upstreamChosenAt' | 'lastMainBranch' | 'deliveryMode'
  > | null = null,
): StartSettingsDraft {
  const lp = settings.landingPolicy;
  const rawWikiCount = lp ? (lp as { wikiGuidesCount?: unknown }).wikiGuidesCount : undefined;
  const wikiGuidesCount = typeof rawWikiCount === 'number' ? rawWikiCount : undefined;
  return {
    line: settings.line ?? null,
    // Only a project with a repository has a main branch to choose, and a request with no line offers
    // none (the line, and so the branch, is decided later); a read that does not say offers none.
    // Agent-First start requests with a landingPolicy always offer Target (`Lands into`).
    upstream: lp
      ? startMainBranch(lp.upstreamRef ?? settings.upstreamRef, standing)
      : (settings.line && standing?.repository ? startMainBranch(settings.upstreamRef, standing) : null),
    maxConcurrentTasks: settings.maxConcurrentTasks,
    mergeCheckCommand: settings.mergeCheckCommand ?? '',
    landingCheckCommand: settings.landingCheckCommand ?? '',
    landingCheckTimeoutSeconds: settings.landingCheckTimeoutSeconds ?? null,
    // The coordinator's budget when it suggested one, and an empty box — the default — when it did
    // not: what it sends is what the card opens on, and the owner may change it.
    mergeCheckTimeoutSeconds: settings.mergeCheckTimeoutSeconds ?? null,
    // Offered once the read says the server takes it: what the project already chose when that is
    // AGENT_PUSH on a line that stays main, and otherwise PLATFORM — the default (A-Q21).
    deliveryMode: standing?.deliveryMode === undefined
      ? null
      : settings.line === 'MAIN' && standing.deliveryMode === 'AGENT_PUSH' ? 'AGENT_PUSH' : 'PLATFORM',
    ...(lp
      ? {
          landingPolicy: {
            authority: lp.authority ?? 'ASK_OWNER',
            policyText: lp.policyText,
            ...(lp.hardGuardrails ? { hardGuardrails: lp.hardGuardrails } : {}),
            ...(wikiGuidesCount !== undefined ? { wikiGuidesCount } : {}),
          },
        }
      : {}),
  };
}

/** Whether the draft is a set of settings the door would take: a whole number of tasks in range. */
export function startDraftComplete(draft: StartSettingsDraft): boolean {
  const count = draft.maxConcurrentTasks;
  return count !== null && Number.isInteger(count) && count >= 1 && count <= START_MAX_CONCURRENT_TASKS
    && (draft.landingCheckTimeoutSeconds == null || (Number.isInteger(draft.landingCheckTimeoutSeconds) && draft.landingCheckTimeoutSeconds > 0));
}

/**
 * The body a press sends: the seal, every setting, and the request it answers. The branch the
 * coordinator named rides only with a project branch — the door refuses a branch name on a line
 * that has none — and an empty merge check is none. The main branch on the card is the owner's
 * choice once pressed, so it rides whenever the card offered one: a project with no repository has
 * none, and the door refuses one for it. The check's budget rides as the box reads it: an empty box
 * is null, which is the naming that runs the check on its one-hour default.
 */
export function startBody(
  request: Pick<ProjectStartRequest, 'criteriaDigest' | 'settings'>,
  draft: StartSettingsDraft,
  requestId: string | null,
): StartProjectRequestBody {
  const branch = request.settings.projectBranchName;
  return {
    criteriaDigest: request.criteriaDigest,
    // No line on the card is no `line` key: the door then writes nothing about the line or its checks.
    ...(draft.line ? { line: draft.line } : {}),
    ...(draft.line === 'PROJECT_BRANCH' && branch ? { projectBranchName: branch } : {}),
    ...(draft.upstream ? { upstreamRef: mainBranchRef(draft.upstream) } : {}),
    maxConcurrentTasks: draft.maxConcurrentTasks ?? request.settings.maxConcurrentTasks,
    mergeCheckCommand: draft.mergeCheckCommand.trim() || null,
    mergeCheckTimeoutSeconds: draft.mergeCheckTimeoutSeconds,
    ...(draft.line === 'PROJECT_BRANCH' ? {
      landingCheckCommand: draft.landingCheckCommand?.trim() ? draft.landingCheckCommand : null,
      landingCheckTimeoutSeconds: draft.landingCheckTimeoutSeconds ?? null,
    } : {}),
    // With a main line only: the door refuses AGENT_PUSH anywhere else (409
    // DELIVERY_MODE_NEEDS_MAIN_LINE), and a card that offered no choice records none.
    ...(draft.line === 'MAIN' && draft.deliveryMode ? { deliveryMode: draft.deliveryMode } : {}),
    ...(draft.landingPolicy
      ? {
          landingPolicy: {
            ...(draft.upstream ? { upstreamRef: mainBranchRef(draft.upstream) } : {}),
            authority: draft.landingPolicy.authority,
            policyText: draft.landingPolicy.policyText.trim(),
            ...(draft.landingPolicy.hardGuardrails ? { hardGuardrails: draft.landingPolicy.hardGuardrails } : {}),
          },
        }
      : {}),
    requestId,
  };
}

/** The plan as the card reads it: how many tasks, the plan in levels (null when the graph came back
 *  folded — a plan too big to list), and the facts the list of what comes to the owner reads. */
export interface StartPlanView {
  count: number;
  levels: PlanLevelTask[][] | null;
  /** Its OWNER_CONFIRMED tasks, by label and the rest of their title. */
  ownerConfirmed: Array<{ label: string; title: string }>;
  /** The labels of the tasks Orbit starts the moment the project does. */
  startsNow: string[];
}

/** What the project read says about who runs it: whether it has a coordinator, and how long a
 *  problem waits on one before it reaches the owner. */
export interface StartProjectFacts {
  hasCoordinator: boolean;
  escalationSeconds: number;
}

// The project page's task graph, behind the same kind of boundary the project page draws it
// through: React Flow and dagre load when a start card has a plan to draw, never with the page.
const LazyStartPlanGraph = lazy(() => import('./StartPlanGraph'));
const LazyStartTaskGraph = lazy(async () => ({ default: (await import('./StartPlanGraph')).StartTaskGraph }));

/**
 * Whether a line clamp under `box` is hiding text right now — `box` itself, or each element under it
 * that `selector` names — measured after layout and again whenever the box changes size, which
 * opening or closing the clamp does too. A toggle for text that already shows in full would open
 * nothing, so the card draws More and "Read all" only while this says something is cut (or once
 * they are open). `content` re-measures when the words change without the box changing size.
 */
function useClampHides(box: RefObject<HTMLElement | null>, selector: string | null, content: string): boolean {
  const [hides, setHides] = useState(false);
  useLayoutEffect(() => {
    const element = box.current;
    if (!element) return undefined;
    const measure = () => {
      const texts = selector ? [...element.querySelectorAll<HTMLElement>(selector)] : [element];
      setHides(texts.some((text) => text.scrollHeight > text.clientHeight + 1));
    };
    measure();
    if (typeof ResizeObserver === 'undefined') return undefined;
    const observer = new ResizeObserver(measure);
    observer.observe(element);
    return () => observer.disconnect();
  }, [box, selector, content]);
  return hides;
}

export function StartProjectCard({
  ref,
  projectId,
  projectTitle,
  askedAt,
  request,
  translation = null,
  criteria,
  plan,
  graph = null,
  facts,
  branch,
  branches = null,
  lastMainBranch = null,
  draft,
  wikiGuidesCount = 0,
  stale = null,
  busy = false,
  error = null,
  keys = false,
  projectHref,
  onDraft,
  onStart,
  onChatAbout,
  onViewTasks,
}: {
  /** The card's own element, which is where its keyboard claim says it is drawn (`CardHotkey.ts`). */
  ref?: Ref<HTMLDivElement>;
  projectId: string;
  projectTitle: string;
  /** When the coordinator asked; null for a card nobody asked for. */
  askedAt: string | null;
  /** What the coordinator asked for: the settings it suggests and why. */
  request: ProjectStartRequest;
  /** The open item's `translation` (Settings › Translation): `why` in the owner's language. */
  translation?: OwnerCardTranslation | null;
  /** The stated criteria, or null when the project document could not be read. */
  criteria: ConfirmationCriterion[] | null;
  plan: StartPlanView;
  /** The dependency graph `plan` was read off, which the Plan draws when it fits. */
  graph?: ProjectDependencyGraphResponse | null;
  facts: StartProjectFacts;
  /** The project branch as the line menu names it. */
  branch: string;
  /** What the Main branch menu offers: the branches the runner reported for the coordination
   *  workspace's checkout, or null for none. */
  branches?: ProjectBranchCandidates | null;
  /** The branch the owner last chose for this repository, which the menu tags. */
  lastMainBranch?: ProjectLastMainBranch | null;
  draft: StartSettingsDraft;
  /** Number of verified Repo Wiki guides grounding the proposed landing policy (shown strictly inside open editor). */
  wikiGuidesCount?: number;
  /** Why Start is dead, or null while it is live. */
  stale?: string | null;
  /** A press is on its way to the door, or the re-read after a refusal is. */
  busy?: boolean;
  /** The door's refusal of the last press. */
  error?: Error | null;
  /** Whether this card holds the keyboard — see `CardHotkey.ts`. */
  keys?: boolean;
  /** Where "View tasks" goes when there is nothing on this page to open. */
  projectHref: string;
  onDraft: (next: StartSettingsDraft) => void;
  onStart: () => void;
  /** Arms a conversation's composer. Absent where there is no conversation to talk in — the card
   *  opened over the project page — and then the press is not drawn. */
  onChatAbout?: () => void;
  /** Opens the tasks this conversation created, below the card. */
  onViewTasks?: () => void;
}): JSX.Element {
  const listId = useId();
  // The review is wide enough for two columns (its own width, `StartReviewSurface`): the plan's graph
  // then fills one of them.
  const wide = useContext(StartReviewLayoutContext) === 'wide';
  const [criteriaOpen, setCriteriaOpen] = useState(false);
  const [whyOpen, setWhyOpen] = useState(false);
  // The setting whose editor stands open under its row: one at a time. The two choices made in a menu
  // (Tasks land on, Delivery) are their rows' own menus, and opening one closes the editor.
  const [editing, setEditing] = useState<'upstream' | 'landing' | 'merge' | 'policy' | 'count' | null>(null);
  const [graphDrawn, setGraphDrawn] = useState(false);
  const [graphOpen, setGraphOpen] = useState(false);
  const items = [...(criteria ?? [])].sort((a, b) => a.ordinal - b.ordinal);
  const whyText = useRef<HTMLParagraphElement>(null);
  const criteriaList = useRef<HTMLOListElement>(null);
  // The coordinator's why is the card's one agent-written field (board 04-owner-cards.html).
  const translated = useOwnerCardTranslation(translation);
  const why = translated.shown?.why || request.why;
  const whyHides = useClampHides(whyText, null, why);
  const criteriaHide = useClampHides(
    criteriaList,
    '.settlement-card-criterion',
    items.map((item) => item.text).join('\n'),
  );
  // A card nobody asked for — the owner's own "Start…" on the project page — carries the default
  // rule's settings rather than a suggestion, and quotes nobody.
  const asked = askedAt !== null;
  const startable = !busy && stale === null && startDraftComplete(draft);
  const editable = !busy && stale === null;
  const hasMergeCheck = draft.mergeCheckCommand.trim() !== '';
  const opensCoordinator = !facts.hasCoordinator;
  // The branch every sentence about where work goes names: the one on the card, or main for a
  // project with no repository to have another.
  const main = draft.upstream ?? DEFAULT_MAIN_BRANCH;
  // The agent pushes its own work only on a main line (§10.5 O-L2): no merge into main asks anybody.
  const agentPushes = draft.line === 'MAIN' && draft.deliveryMode === 'AGENT_PUSH';
  const comesToYou = startComesToYou({
    line: draft.line,
    ownerConfirmed: plan.ownerConfirmed,
    escalationSeconds: facts.escalationSeconds,
    main,
    deliveryMode: agentPushes ? 'AGENT_PUSH' : 'PLATFORM',
  });
  const set = (patch: Partial<StartSettingsDraft>) => onDraft({ ...draft, ...patch });
  // The two lines the menu offers, each with what it means and, for a project branch, its name.
  const lines = [
    { value: 'PROJECT_BRANCH' as const, label: RUN_LINE_PROJECT_BRANCH, hint: RUN_LINE_PROJECT_BRANCH_HINT, branch },
    { value: 'MAIN' as const, label: runLineMain(main), hint: runLineMainHint(main), branch: null },
  ];
  // The two ways the work reaches main, each with what it means (§10.5 O-L1).
  const deliveries = [
    { value: 'PLATFORM' as const, label: RUN_DELIVERY_PLATFORM, hint: runDeliveryPlatformHint(main) },
    { value: 'AGENT_PUSH' as const, label: RUN_DELIVERY_AGENT_PUSH, hint: runDeliveryAgentPushHint(main) },
  ];
  const landingPolicy = draft.landingPolicy ?? null;
  const hasLandingPolicy = landingPolicy !== null;
  const effectiveWikiGuidesCount = wikiGuidesCount || landingPolicy?.wikiGuidesCount || 0;
  const policyEdited = landingPolicy !== null
    && landingPolicy.policyText.trim() !== (request.settings.landingPolicy?.policyText ?? '').trim();
  const policyRowValue = landingPolicy === null || landingPolicy.policyText.trim() === ''
    ? START_LANDING_POLICY_COPY.POLICY_NONE
    : policyEdited
      ? START_LANDING_POLICY_COPY.POLICY_CUSTOM
      : START_LANDING_POLICY_COPY.POLICY_PROPOSED;
  const authorityOptions = [
    {
      value: 'AUTOMATIC' as const,
      label: START_LANDING_POLICY_COPY.AUTHORITY_AUTOMATIC_VALUE,
      hint: LANDING_POLICY_SETTINGS_COPY.AUTHORITY_AUTOMATIC_HINT,
    },
    {
      value: 'ASK_OWNER' as const,
      label: START_LANDING_POLICY_COPY.AUTHORITY_ASK_OWNER_VALUE,
      hint: LANDING_POLICY_SETTINGS_COPY.AUTHORITY_ASK_OWNER_HINT,
    },
  ];
  // The landing check's value: its command is set, switched off, or the merge check's stands in for it.
  const landingValue = draft.line === 'MAIN'
    ? RUN_LANDING_CHECK_NOT_USED
    : draft.landingCheckCommand === 'NONE'
      ? LANDING_MODE_COPY.NONE
      : draft.landingCheckCommand?.trim() ? RUN_MERGE_CHECK_SET : LANDING_CHECK_COPY.INHERITS;
  // One setting's row: its name, its current value, and the chevron a press turns.
  const rowHead = (name: ReactNode, value: ReactNode, open = false) => (
    <>
      {name}
      <span className="start-card-row-value">
        <span>{value}</span>
        <span aria-hidden="true">{open ? '⌄' : '›'}</span>
      </span>
    </>
  );
  // A row whose editor is not a menu of its own opens it in place, under itself.
  const editorRow = (key: NonNullable<typeof editing>, name: ReactNode, value: ReactNode) => (
    <button
      type="button"
      className="start-card-row-head start-card-row-button"
      aria-expanded={editing === key}
      onClick={() => setEditing((open) => (open === key ? null : key))}
    >
      {rowHead(name, value, editing === key)}
    </button>
  );
  // The plan by level: what starts now, what runs together, and the task that needs the owner.
  const levels = plan.levels ? (
    <ol className="start-card-levels">
      {plan.levels.map((level, at) => (
        <li key={level[0]!.id} className="start-card-level">
          <span className="start-card-level-number">{at + 1}</span>
          {level.length === 1 ? (
            <span className="start-card-task">
              <b>{level[0]!.label}</b>
              <span className="start-card-task-title">{planTaskRest(level[0]!.title, level[0]!.label)}</span>
              {level[0]!.now ? <span className="start-card-pill is-now">{START_NOW}</span> : null}
              {level[0]!.you ? <span className="start-card-pill is-you">{START_YOU}</span> : null}
            </span>
          ) : (
            <span className="start-card-task">
              <b>{level.map((task) => task.label).join(' · ')}</b>
              <span className="start-card-parallel">{startInParallel(level.length)}</span>
            </span>
          )}
        </li>
      ))}
    </ol>
  ) : null;
  return (
    // Drawn straight on the review surface (`StartDialog`), whose title is the one heading: no frame
    // and no head of its own (docs/design/start-card-system.md §1.2).
    <div ref={ref} className="start-card">
      <div className="approval-body is-questions settlement-card-body">
        {/* Three parts, one under the other on the card: the project and who asks, the decision (the
            coordinator's words, the criteria, how it runs) and the plan. A wide review sets the plan's
            graph on the left of the decision under the project's name, so the graph is in view the
            moment it opens (`.start-review[data-layout='wide']`, docs/mocks/start-review-graph-left
            board 02). */}
        <div className="start-card-head">
        {/* Who is asking, and in their own words: the card is the coordinator asking to begin. */}
        <div className="start-card-project">{projectTitle}</div>
        <div className="settlement-card-meta">
          {asked ? startAskedLine(ago(askedAt, Date.now())) : startNobodyAskedLine(facts.hasCoordinator)}
        </div>
        </div>
        <div className="start-card-main">
        {asked && request.why ? (
          <div className="start-card-quote">
            <div className="start-card-quote-head">{START_COORDINATOR}</div>
            <p ref={whyText} className={whyOpen ? 'start-card-quote-text is-open' : 'start-card-quote-text'}>
              {why}
            </p>
            {whyOpen || whyHides ? (
              <button type="button" className="start-card-link" onClick={() => setWhyOpen((open) => !open)}>
                {whyOpen ? START_LESS : START_MORE}
              </button>
            ) : null}
            {translated.foot}
          </div>
        ) : null}

        {/* Done when: what a press confirms, open — each clamped to two lines, the toggle taking the
            clamp off while the clamp hides anything. A folded list is an invitation to sign unread. */}
        <div className="start-card-section">{startDoneWhenHead(items.length)}</div>
        {items.length > 0 ? (
          <>
            <ol
              ref={criteriaList}
              id={listId}
              className={criteriaOpen ? 'settlement-card-criteria is-open' : 'settlement-card-criteria'}
            >
              {items.map((item) => (
                <li key={item.id} value={item.ordinal}>
                  <span className="settlement-card-criterion">{item.text}</span>
                </li>
              ))}
            </ol>
            {criteriaOpen || criteriaHide ? (
              <button
                type="button"
                className="settlement-card-read"
                aria-expanded={criteriaOpen}
                aria-controls={listId}
                onClick={() => setCriteriaOpen((open) => !open)}
              >
                {criteriaOpen ? ACCEPTANCE_SHOW_LESS_LABEL : acceptanceReadLabel(items.length)}
              </button>
            ) : null}
          </>
        ) : null}
        <p className="start-card-note">{startExplanation(items.length)}</p>

        {/* How it runs: what the coordinator does first, with what still comes to the owner under it,
            listed — then one row per setting: its name, its current value and a chevron.
            A press opens that setting's editor where the row is; every hint is inside an editor or a
            menu, none stands under a row (docs/design/start-card-system.md §5). */}
        <div className="start-card-section">{START_HOW_IT_RUNS}</div>
        {hasLandingPolicy && landingPolicy ? (
          <div className="start-card-settings" data-start-landing-policy="true">
            <div className="start-card-row">
              <div className="start-card-comes">
                <div className="start-card-comes-head">{START_COMES_TO_YOU}</div>
                <div className="start-card-hint">{START_LANDING_POLICY_COPY.COMES_TO_YOU_POLICY}</div>
                {plan.ownerConfirmed.length > 0 ? (
                  <ul>
                    {plan.ownerConfirmed.map((task) => (
                      <li key={task.label}>
                        {task.label}
                        {task.title ? <span className="start-card-comes-detail">{` · ${task.title}`}</span> : null}
                      </li>
                    ))}
                  </ul>
                ) : null}
              </div>
              {opensCoordinator ? <div className="start-card-opens">{START_OPENS_COORDINATOR}</div> : null}
            </div>
            <div className="start-card-row">
              {editorRow('upstream', <span>{START_LANDING_POLICY_COPY.LANDS_INTO}</span>,
                <span className="main-branch-option">{main}</span>)}
              {editing === 'upstream' ? (
                <div className="start-card-editor">
                  <MainBranchSelect
                    className="start-card-editor-field"
                    value={main}
                    branches={branches}
                    remembered={lastMainBranch?.branch ?? null}
                    disabled={!editable}
                    onChange={(upstream) => set({ upstream })}
                  />
                  {lastMainBranch && main === lastMainBranch.branch ? (
                    <div className="start-card-hint">{runLastChoiceFor(lastMainBranch.repository)}</div>
                  ) : null}
                </div>
              ) : null}
            </div>
            <div className="start-card-row">
              <Select
                className="start-card-setting-select"
                aria-label={START_LANDING_POLICY_COPY.INTO_BRANCH(main)}
                value={landingPolicy.authority}
                disabled={!editable}
                matchTriggerWidth={false}
                align="end"
                showArrow={false}
                variant="borderless"
                onOpenChange={(open) => { if (open) setEditing(null); }}
                onValueChange={(authority) => {
                  if (authority) set({ landingPolicy: { ...landingPolicy, authority } });
                }}
                options={authorityOptions.map(({ value, label }) => ({ value, label }))}
                renderValue={(value) => (
                  <span className="start-card-row-head">
                    {rowHead(
                      <span>{START_LANDING_POLICY_COPY.INTO_BRANCH(main)}</span>,
                      authorityOptions.find((entry) => entry.value === value)?.label,
                    )}
                  </span>
                )}
                renderOption={(option) => (
                  <div className="start-card-line-option">
                    <b>{option.label}</b>
                    <div className="start-card-hint">
                      {authorityOptions.find((entry) => entry.value === option.value)?.hint}
                    </div>
                  </div>
                )}
              />
            </div>
            <div className="start-card-row" data-start-policy-row="true">
              {editorRow('policy', <span>{START_LANDING_POLICY_COPY.LANDING_POLICY}</span>, policyRowValue)}
              {editing === 'policy' ? (
                <div className="start-card-editor" data-start-policy-editor="true">
                  {effectiveWikiGuidesCount > 0 ? (
                    <div className="start-policy-editor-head">
                      <span className="start-policy-wiki-chip">
                        {`✦ ${START_LANDING_POLICY_COPY.GROUNDED_IN_WIKI(effectiveWikiGuidesCount)}`}
                      </span>
                    </div>
                  ) : null}
                  <Textarea
                    value={landingPolicy.policyText}
                    placeholder={START_LANDING_POLICY_COPY.POLICY_PLACEHOLDER}
                    disabled={!editable}
                    aria-label={START_LANDING_POLICY_COPY.LANDING_POLICY}
                    autoSize={{ minRows: 3, maxRows: 10 }}
                    onChange={(event) => set({ landingPolicy: { ...landingPolicy, policyText: event.target.value } })}
                  />
                  <div className="start-card-hint">{START_LANDING_POLICY_COPY.POLICY_EDITOR_HINT}</div>
                </div>
              ) : null}
            </div>
            <div className="start-card-row">
              {editorRow('count', <span>{RUN_AT_MOST}</span>,
                `${draft.maxConcurrentTasks ?? '—'} ${runTasksAtATime(draft.maxConcurrentTasks)}`)}
              {editing === 'count' ? (
                <div className="start-card-editor">
                  <span className="start-card-inline">
                    <NumberInput
                      className="start-card-count"
                      min={1}
                      max={START_MAX_CONCURRENT_TASKS}
                      precision={0}
                      value={draft.maxConcurrentTasks}
                      disabled={!editable}
                      aria-label={RUN_AT_MOST}
                      onValueChange={(value) => set({ maxConcurrentTasks: value })}
                    />
                    <span>{runTasksAtATime(draft.maxConcurrentTasks)}</span>
                  </span>
                </div>
              ) : null}
            </div>
          </div>
        ) : (
        <div className="start-card-settings">
          <div className="start-card-row">
            <div className="start-card-hint">
              {agentPushes
                ? runAutomaticSaysAgentPush(main)
                : runAutomaticSays(draft.line, hasMergeCheck, main)}
            </div>
            {opensCoordinator ? <div className="start-card-opens">{START_OPENS_COORDINATOR}</div> : null}
            <div className="start-card-comes">
              <div className="start-card-comes-head">{START_COMES_TO_YOU}</div>
              <ul>
                {comesToYou.map((item) => (
                  <li key={item.text}>
                    {item.text}
                    {item.detail ? <span className="start-card-comes-detail">{` · ${item.detail}`}</span> : null}
                  </li>
                ))}
              </ul>
            </div>
          </div>
          {draft.line === null ? (
            <div className="start-card-row start-card-no-line" data-no-line="true">
              <div className="start-card-hint">{START_NO_LINE}</div>
            </div>
          ) : <>
          <div className="start-card-row">
            <Select
              className="start-card-setting-select"
              aria-label={RUN_TASKS_LAND_ON}
              value={draft.line}
              disabled={!editable}
              matchTriggerWidth={false}
              align="end"
              showArrow={false}
              variant="borderless"
              onOpenChange={(open) => { if (open) setEditing(null); }}
              onValueChange={(line) => {
                // Off a main line the agent cannot push, so the delivery goes back to Orbit's.
                if (line) set({ line, ...(line !== 'MAIN' && draft.deliveryMode ? { deliveryMode: 'PLATFORM' } : {}) });
              }}
              options={lines.map(({ value, label }) => ({ value, label }))}
              renderValue={(value) => (
                <span className="start-card-row-head">
                  {rowHead(<span>{RUN_TASKS_LAND_ON}</span>, lines.find((entry) => entry.value === value)?.label)}
                </span>
              )}
              renderOption={(option) => {
                const line = lines.find((entry) => entry.value === option.value);
                return (
                  <div className="start-card-line-option">
                    <b>{option.label}</b>
                    {line?.branch ? <code className="start-card-branch">{line.branch}</code> : null}
                    <div className="start-card-hint">{line?.hint}</div>
                  </div>
                );
              }}
            />
          </div>
          </>}
          {/* How the work reaches main (§10.5 O-L1, A-Q21): Orbit lands it, or the agent pushes it
              there itself — a choice only a project landing directly into main has, so the row is
              drawn only there. */}
          {draft.line === 'MAIN' && draft.deliveryMode !== null ? (
            <div className="start-card-row">
              <Select
                className="start-card-setting-select start-card-delivery"
                aria-label={RUN_DELIVERY}
                value={agentPushes ? 'AGENT_PUSH' : 'PLATFORM'}
                disabled={!editable}
                matchTriggerWidth={false}
                align="end"
                showArrow={false}
                variant="borderless"
                onOpenChange={(open) => { if (open) setEditing(null); }}
                onValueChange={(deliveryMode) => {
                  if (deliveryMode) set({ deliveryMode });
                }}
                options={deliveries.map(({ value, label }) => ({ value, label }))}
                renderValue={(value) => (
                  <span className="start-card-row-head">
                    {rowHead(<span>{RUN_DELIVERY}</span>, deliveries.find((entry) => entry.value === value)?.label)}
                  </span>
                )}
                renderOption={(option) => (
                  <div className="start-card-line-option">
                    <b>{option.label}</b>
                    <div className="start-card-hint">
                      {deliveries.find((entry) => entry.value === option.value)?.hint}
                    </div>
                  </div>
                )}
              />
            </div>
          ) : null}
          {/* Which branch "main" is for this project: where its tasks start and its work ends up.
              Right after the line and its Delivery, because the line and this branch are one decision
              and lock together. A project with no repository has no branch to name, and no row. */}
          {draft.upstream !== null ? (
            <div className="start-card-row">
              {editorRow('upstream', <span>{RUN_MAIN_BRANCH}</span>,
                <span className="main-branch-option">{draft.upstream}</span>)}
              {editing === 'upstream' ? (
                <div className="start-card-editor">
                  <MainBranchSelect
                    className="start-card-editor-field"
                    value={draft.upstream}
                    branches={branches}
                    remembered={lastMainBranch?.branch ?? null}
                    disabled={!editable}
                    onChange={(upstream) => set({ upstream })}
                  />
                  {lastMainBranch && draft.upstream === lastMainBranch.branch ? (
                    <div className="start-card-hint">{runLastChoiceFor(lastMainBranch.repository)}</div>
                  ) : null}
                </div>
              ) : null}
            </div>
          ) : null}
          {draft.line !== null ? <div className="start-card-row" data-landing-check="true">
            {editorRow('landing', <span>{LANDING_CHECK_COPY.LABEL}</span>, landingValue)}
            {editing === 'landing' ? (
              <div className="start-card-editor">
                {draft.line === 'MAIN' ? <div className="start-card-hint">{LANDING_CHECK_COPY.MAIN}</div> : <>
                  <Textarea className="start-card-mono" value={draft.landingCheckCommand ?? ''} disabled={!editable}
                    aria-label={LANDING_CHECK_COPY.LABEL} placeholder={LANDING_CHECK_COPY.COMMAND_PLACEHOLDER}
                    autoSize={{ minRows: 1, maxRows: 6 }}
                    onChange={(event) => set({ landingCheckCommand: event.target.value })} />
                  <div className="start-card-hint">{LANDING_CHECK_COPY.HINT}</div>
                  {!draft.landingCheckCommand && <div className="start-card-hint">{inheritedLandingCommand(draft.mergeCheckCommand || null)}</div>}
                  <div className="start-card-budget">
                    <NumberInput className="project-check-timeout" value={draft.landingCheckTimeoutSeconds ?? null} min={1} precision={0} disabled={!editable}
                      aria-label={`${LANDING_CHECK_COPY.LABEL} ${LANDING_CHECK_COPY.TIMEOUT}`}
                      placeholder={LANDING_CHECK_COPY.INHERITS_TIMEOUT}
                      onValueChange={(value) => set({ landingCheckTimeoutSeconds: value })} />
                  </div>
                  <div className="start-card-hint">{LANDING_CHECK_COPY.TIMEOUT_HINT}</div>
                  {draft.landingCheckTimeoutSeconds == null && <div className="start-card-hint">{inheritedLandingTimeout(draft.mergeCheckTimeoutSeconds)}</div>}
                </>}
              </div>
            ) : null}
          </div> : null}
          <div className="start-card-row">
            {editorRow('merge', <span>{RUN_MERGE_CHECK}</span>, hasMergeCheck ? RUN_MERGE_CHECK_SET : RUN_MERGE_CHECK_NONE)}
            {editing === 'merge' ? (
              <div className="start-card-editor">
                <Textarea
                  className="start-card-mono"
                  value={draft.mergeCheckCommand}
                  placeholder={RUN_MERGE_CHECK_PLACEHOLDER}
                  disabled={!editable}
                  aria-label={RUN_MERGE_CHECK}
                  autoSize={{ minRows: 1, maxRows: 6 }}
                  onChange={(event) => set({ mergeCheckCommand: event.target.value })}
                />
                {!hasMergeCheck ? <div className="start-card-hint">{RUN_MERGE_CHECK_NONE_SAYS}</div> : null}
                {agentPushes ? (
                  <div className="start-card-hint">{runMergeCheckHintAgentPush(main)}</div>
                ) : (
                  <div className="start-card-hint">{runMergeCheckHint(main)}</div>
                )}
                <div className="start-card-row-head start-card-budget">
                  <span>{RUN_MERGE_CHECK_TIMEOUT}</span>
                  <span className="start-card-inline">
                    <NumberInput
                      className="project-check-timeout"
                      min={1}
                      precision={0}
                      value={draft.mergeCheckTimeoutSeconds}
                      disabled={!editable}
                      aria-label={RUN_MERGE_CHECK_TIMEOUT}
                      onValueChange={(value) => set({ mergeCheckTimeoutSeconds: value })}
                    />
                    <span>{RUN_MERGE_CHECK_TIMEOUT_UNIT}</span>
                  </span>
                </div>
                <div className="start-card-hint">{RUN_MERGE_CHECK_TIMEOUT_HINT}</div>
              </div>
            ) : null}
          </div>
          <div className="start-card-row">
            {editorRow('count', <span>{RUN_AT_MOST}</span>,
              `${draft.maxConcurrentTasks ?? '—'} ${runTasksAtATime(draft.maxConcurrentTasks)}`)}
            {editing === 'count' ? (
              <div className="start-card-editor">
                <span className="start-card-inline">
                  <NumberInput
                    className="start-card-count"
                    min={1}
                    max={START_MAX_CONCURRENT_TASKS}
                    precision={0}
                    value={draft.maxConcurrentTasks}
                    disabled={!editable}
                    aria-label={RUN_AT_MOST}
                    onValueChange={(value) => set({ maxConcurrentTasks: value })}
                  />
                  <span>{runTasksAtATime(draft.maxConcurrentTasks)}</span>
                </span>
              </div>
            ) : null}
          </div>
        </div>
        )}
        <p className="start-card-note">
          {startHowItRunsNote(asked)}
        </p>
        </div>
        <div className="start-card-side">

        {/* The plan: the project page's task graph — what waits on what, task by task — whole, or on
            its frontier when it does not fit (`StartPlanGraph`). By level (what starts now, what runs
            together, the task that needs the owner) only where there is no graph to draw. A drawn
            graph's rows are its layout's, not levels, so its head counts tasks only. */}
        <div className="start-card-section">
          {startPlanHead(plan.count, graphDrawn ? 1 : (plan.levels?.length ?? 1))}
        </div>
        <div className="start-card-plan">
          {graph ? (
            <LazyBoundary fallback={levels}>
              <LazyStartPlanGraph projectId={projectId} data={graph} fallback={levels} onDrawn={setGraphDrawn} column={wide} />
            </LazyBoundary>
          ) : (
            levels
          )}
          {onViewTasks ? (
            <button type="button" className="start-card-link" onClick={onViewTasks}>
              {START_VIEW_TASKS}
            </button>
          ) : (
            <AppLink className="start-card-link" to={projectHref}>{START_VIEW_TASKS}</AppLink>
          )}
          {graph && !graphDrawn ? (
            <button type="button" className="start-card-link start-card-graph-link" onClick={() => setGraphOpen(true)}>
              {START_TASK_GRAPH} <span aria-hidden="true">⤢</span>
            </button>
          ) : null}
          {graph && graphOpen ? (
            <LazyBoundary fallback={null}>
              <LazyStartTaskGraph projectId={projectId} data={graph} onClose={() => setGraphOpen(false)} />
            </LazyBoundary>
          ) : null}
        </div>
        </div>
        {error ? (
          <Alert
            className="settlement-card-error"
            type="error"
            title={START_NOT_RECORDED}
            description={error.message}
          />
        ) : null}
      </div>
      {/* Pinned under the scrolling document: why Start is dead, then the presses in one order at every
          width — Chat about this, then Start — and what Start does (docs/design/start-card-system.md §6). */}
      <div className="start-card-bar">
        <CardActions className="approval-actions settlement-card-actions">
          {stale ? <p className="settlement-card-stale start-card-stale">{stale}</p> : null}
          {onChatAbout ? (
            <CardActionButton tone="secondary" disabled={criteria === null} onClick={onChatAbout}>
              {OWNER_SEND_BACK_ACTION}
            </CardActionButton>
          ) : null}
          <CardActionButton tone="primary" disabled={!startable} onClick={onStart}>
            {START_PROJECT_ACTION}
            {keys && startable && <span className="approval-kbd">{ENTER_HINT}</span>}
          </CardActionButton>
        </CardActions>
        <p className="start-card-caption">
          {(() => {
            const base = startBarCaption({
              opensCoordinator,
              startsNow: plan.startsNow,
              criteria: items.length,
              seal: shortSeal(request.criteriaDigest),
            });
            return hasLandingPolicy
              ? base.replace(
                  /(confirms (?:this criterion|these \d+ criteria))/i,
                  `$1 ${START_LANDING_POLICY_COPY.SEALS_LANDING_POLICY}`,
                )
              : base;
          })()}
        </p>
      </div>
    </div>
  );
}

/** The plan, off the project's dependency graph: the tasks nothing cancelled, in levels, and what the
 *  list of what comes to the owner reads off them. A folded graph is a plan too big to list, and says
 *  only how many tasks it holds. */
export function startPlanView(
  graph: {
    marks: Array<{
      kind: string;
      id: string;
      taskId?: string;
      title: string;
      status?: string;
      completionCriterion?: string;
      autoRunWhenReady?: boolean;
    }>;
    edges: Array<{ sourceMarkId: string; targetMarkId: string }>;
    taskCount: number;
    folded: boolean;
    truncated: boolean;
  } | null,
  fallbackCount: number,
): StartPlanView {
  if (!graph || graph.folded || graph.truncated) {
    return {
      count: graph?.taskCount ?? fallbackCount,
      levels: null,
      ownerConfirmed: [],
      startsNow: [],
    };
  }
  // Unfolded, every mark is one task. Cancelled ones are not part of the plan, and settled ones run
  // nothing and ask nobody, so neither is listed or counted.
  const tasks = graph.marks.filter((mark) => mark.kind === 'TASK' && mark.status !== 'CANCELLED');
  const planned: PlanTask[] = tasks
    .filter((mark) => mark.status !== 'DONE')
    .map((mark) => ({
      id: mark.id,
      title: mark.title,
      after: graph.edges.filter((edge) => edge.targetMarkId === mark.id).map((edge) => edge.sourceMarkId),
      completionCriterion: mark.completionCriterion,
      autoRunWhenReady: mark.autoRunWhenReady,
    }));
  const levels = planned.length === 0 ? null : planLevels(planned);
  return {
    count: tasks.length,
    levels,
    ownerConfirmed: planned
      .filter((task) => task.completionCriterion === 'OWNER_CONFIRMED')
      .map((task) => {
        const label = planTaskLabel(task.title);
        return { label, title: planTaskRest(task.title, label) };
      }),
    startsNow: (levels?.[0] ?? []).filter((task) => task.now).map((task) => task.label),
  };
}

/** What the project read says about who runs it, as the card reads it. */
export function startProjectFacts(
  document: { coordinatorSessionId?: string | null; exceptionEscalationSeconds?: number } | null,
  asked: boolean,
): StartProjectFacts {
  return {
    // A coordinator asked, so there is one; otherwise the project read says.
    hasCoordinator: asked || Boolean(document?.coordinatorSessionId),
    escalationSeconds: document?.exceptionEscalationSeconds ?? DEFAULT_ESCALATION_SECONDS,
  };
}

/**
 * The wired card for one conversation: the coordinator's open request, the criteria it names and
 * the plan it is about, read on every render; the press; and the keys.
 *
 * `bare` draws the same card for the project's sessions page, inside its start dialog
 * (`ProjectStartDialog` with `asked`): no review wrapper around it, Chat about this only when there
 * is a composer to hand it to, and a word in place of the card while the request is still being
 * read or has stopped standing.
 */
export function SessionStartProjectCard({
  projectId,
  bare = false,
  onOpen,
  onStarted,
  onChatAbout,
  onViewTasks,
}: {
  /** The project this conversation coordinates. Ordinary conversations have none and get no card. */
  projectId: string | null | undefined;
  bare?: boolean;
  /** Told once a press went through, after the reads it changed have come round. */
  onStarted?: () => void;
  /** Told whether the card is on screen, each time that changes, and `false` when it goes. A
   *  stable function. */
  onOpen?: (open: boolean) => void;
  /** Arms the composer to talk about this plan. Nothing here is a door, and the card stays. */
  onChatAbout?: (plan: SettlementPlanChat) => void;
  onViewTasks?: () => void;
}): JSX.Element | null {
  const [reviewOpen, setReviewOpen] = useState(false);
  const trigger = useRef<HTMLButtonElement>(null);
  // Which card holds the keys moves as the review opens and closes (`CardHotkey.ts`).
  useEffect(() => {
    refreshCardKeys();
    return refreshCardKeys;
  }, [reviewOpen]);
  const qc = useQueryClient();
  const project = projectId ?? '';
  const enabled = Boolean(projectId);
  const standingRead = useQuery({ ...acceptanceConfirmationQuery(project), enabled });
  const documentRead = useQuery({
    queryKey: ['project', project],
    meta: { entities: ['project', 'task'] },
    queryFn: () => api<StartProjectDocument>(`/projects/${encodeURIComponent(project)}`),
    enabled,
    refetchInterval: streamPoll(20_000),
  });
  // A read that failed is not an answer, whatever an earlier read said.
  const standing = standingRead.isError ? null : (standingRead.data ?? null);
  const document = documentRead.isError ? null : (documentRead.data ?? null);
  const started = document === null ? null : projectStarted(document);
  // The request is asked for only while there is a project nobody has started: once one is, the
  // card has nothing to ask.
  const itemsRead = useQuery({
    ...projectOpenItemsQuery(project),
    enabled: enabled && started === false,
    refetchInterval: streamPoll(20_000),
  });
  const openRow = itemsRead.isError ? null : (itemsRead.data?.startRequest ?? null);
  const live: ProjectOpenItemRow | null = started === false && openRow?.startRequest ? openRow : null;

  // The request the card was drawn for, kept while the reader has it in front of them.
  const [delivered, setDelivered] = useState<ProjectOpenItemRow | null>(null);
  useEffect(() => {
    if (live && live.itemId !== delivered?.itemId) setDelivered(live);
  }, [live, delivered]);
  const shown = live ?? (started === true ? null : delivered);
  const request = shown?.startRequest ?? null;

  // The owner's edits belong to the request they were made on: a new request arrives with its own
  // suggestions.
  const [edited, setEdited] = useState<{ itemId: string; draft: StartSettingsDraft } | null>(null);
  // The project's repository and main branch as they stand, this account's last choice for that
  // repository, and the branches the Main branch menu offers. The card waits for the read: a card
  // drawn before it answered would open on a main branch the answer then moves. One that fails
  // offers no main branch, and the start keeps the one the project stands on.
  const integrationRead = useProjectIntegration(project, enabled && started === false);
  const integration = integrationRead.isError ? null : (integrationRead.data ?? null);
  const draft = shown && request && !integrationRead.isLoading
    ? (edited?.itemId === shown.itemId ? edited.draft : startDraftOf(request.settings, integration))
    : null;

  const graphRead = useQuery({
    ...projectDependencyGraphQuery(project),
    enabled: enabled && shown !== null,
  });

  const reread = () =>
    Promise.all([
      qc.invalidateQueries({ queryKey: acceptanceConfirmationKey(project) }),
      qc.invalidateQueries({ queryKey: ['project', project], exact: true }),
      qc.invalidateQueries({ queryKey: projectOpenItemsQuery(project).queryKey }),
      // The project rows say whether it started too: the sessions page's start row reads them.
      qc.invalidateQueries({ queryKey: ['projects'] }),
    ]);
  const start = useMutation({
    mutationFn: (body: StartProjectRequestBody) => startProject(project, body),
    // The record of the start is drawn by the conversation from the confirmation read, and the
    // project read is what says it is started: both come round again.
    onSuccess: async () => {
      await reread();
      onStarted?.();
    },
    // Returned rather than fired off, so the button stays dead until the reads it re-derives from
    // have caught up with the refusal.
    onError: () => reread(),
  });
  const answeredHere = start.isSuccess && start.variables?.requestId === (shown?.itemId ?? null);

  // Why Start is dead, if it is: a read that failed names no version to start on, and a request
  // that no longer stands — superseded, or naming a seal the criteria have moved past — starts
  // nothing a reader agreed to.
  const unread = standingRead.isError || documentRead.isError || itemsRead.isError;
  const gone = request !== null && (
    live === null || (standing !== null && standing.currentVersion.digest !== request.criteriaDigest)
  );
  const stale = unread ? CONFIRMATION_UNREAD_EXPLANATION : gone ? START_REQUEST_GONE : null;

  const criteria = document?.acceptanceCriteriaItems ?? null;
  const title = document?.title || project;
  const onScreen = shown !== null && request !== null && draft !== null && !answeredHere;
  useEffect(() => {
    onOpen?.(onScreen);
  }, [onOpen, onScreen]);
  useEffect(() => () => onOpen?.(false), [onOpen]);

  const press = (): void => {
    if (!shown || !request || !draft || stale !== null || !startDraftComplete(draft)) return;
    start.mutate(startBody(request, draft, shown.itemId));
  };
  const talkAbout = (): void => {
    if (!request || criteria === null) return;
    setReviewOpen(false);
    onChatAbout?.({
      projectId: project,
      criteriaDigest: request.criteriaDigest,
      projectTitle: title,
      criteria: [...criteria].sort((a, b) => a.ordinal - b.ordinal).map((item) => item.text),
      question: 'START',
    });
  };
  const anchor = useRef<HTMLDivElement>(null);
  const keys = useDecisionCardKeys({
    confirmEnabled: (reviewOpen || bare) && onScreen && !start.isPending && stale === null && draft !== null && startDraftComplete(draft),
    onConfirm: press,
    anchor,
  });

  if (!onScreen || !shown || !request || !draft) {
    if (!bare || answeredHere) return null;
    // In the dialog, nothing at all would read as a dialog that broke: say what is happening.
    const reading = standingRead.isPending || documentRead.isPending
      || (started === false && (itemsRead.isPending || integrationRead.isLoading));
    return reading ? (
      <div className="start-card-dialog-loading">
        <Spinner />
      </div>
    ) : (
      <Alert type="info" title={unread ? CONFIRMATION_UNREAD_EXPLANATION : START_REQUEST_GONE} />
    );
  }
  const card = (
    <StartProjectCard
      ref={anchor}
      key={shown.itemId}
      projectId={project}
      projectTitle={title}
      askedAt={shown.waitingSince}
      request={request}
      translation={shown.translation ?? null}
      criteria={criteria}
      plan={startPlanView(graphRead.data ?? null, document?._count?.tasks ?? 0)}
      graph={graphRead.data ?? null}
      facts={startProjectFacts(document, true)}
      branch={startCardBranch(request, project)}
      branches={integration?.branches ?? null}
      lastMainBranch={integration?.lastMainBranch ?? null}
      draft={draft}
      stale={stale}
      busy={start.isPending}
      // The refusal of a press on THIS request: a newer request starts with a clean card.
      error={start.isError && start.variables?.requestId === shown.itemId ? start.error : null}
      keys={keys}
      projectHref={`/projects/${encodeURIComponent(project)}`}
      onDraft={(next) => setEdited({ itemId: shown.itemId, draft: next })}
      onStart={press}
      onChatAbout={onChatAbout ? talkAbout : undefined}
      onViewTasks={onViewTasks ? () => { setReviewOpen(false); onViewTasks(); } : undefined}
    />
  );
  if (bare) return card;
  // In the conversation the question is a small preview on every width, as iOS draws it
  // (`ApprovalReviewLayout`): the heading, the project and its tally, and a press opens the whole
  // card in the one start dialog every way in opens (`StartDialog`). Drawn whole, the criteria,
  // settings and plan took screens of the transcript. The card stays mounted behind the preview, so
  // closing the dialog keeps what was edited and opened in it.
  const preview = (
    <>
      <span className="review-card-title">{START_PROJECT_TITLE}</span>
      <span className="review-card-summary">{startPreviewSummary(title, criteria?.length ?? 0, document?._count?.tasks ?? 0)}</span>
      {stale ? <span className="review-card-meta">{stale}</span> : null}
      <span className="start-card-preview-open">
        {stale ? START_VIEW_DETAILS : START_VIEW_DETAILS_AND_ACT}
        <span aria-hidden="true">›</span>
      </span>
    </>
  );
  return (
    <div className="review-card" id="settlement-preview">
      <button ref={trigger} type="button"
        className={stale ? 'review-card-preview approval-card start-card-preview is-stale' : 'review-card-preview approval-card start-card-preview'}
        aria-haspopup="dialog" aria-expanded={reviewOpen} onClick={() => setReviewOpen(true)}>
        {preview}
      </button>
      <StartDialog open={reviewOpen} onClose={() => setReviewOpen(false)} returnFocus={trigger} keepMounted>
        {card}
      </StartDialog>
    </div>
  );
}

/**
 * The settings a start takes when nobody suggested any — the rule the older confirmation door
 * starts a project by (`defaultStartLine`), read off what the project page holds: the line the
 * project is already on or its owner chose, else a project branch when its tasks wait on one
 * another and main when they do not; the concurrency it has; the merge check it has.
 *
 * The line half is the page's reading of that rule — over the dependency graph, where the server
 * counts its code tasks — and where the two differ (a project with no repository, where no branch
 * can exist) the start door says so, on the card, and the owner picks again.
 */
export function defaultStartSettings(
  view: Pick<
    ProjectIntegrationView,
    'line' | 'ref' | 'upstreamRef' | 'mergeCheckCommand' | 'mergeCheckTimeoutSeconds' | 'landingCheckCommand' | 'landingCheckTimeoutSeconds'
  >,
  project: { maxConcurrentTasks?: number },
  graph: Pick<ProjectDependencyGraphResponse, 'marks' | 'edges'> | null,
): ProjectStartSettings {
  const line = view.line ?? (graph && planHasDependencies(graph) ? 'PROJECT_BRANCH' : 'MAIN');
  return {
    line,
    ...(view.line === 'PROJECT_BRANCH' && view.ref ? { projectBranchName: `refs/heads/${view.ref}` } : {}),
    // The main branch the project already stands on, where it has one: what a start that names none
    // would keep. The card's own order puts the owner's choices before it (`startMainBranch`).
    ...(view.upstreamRef ? { upstreamRef: mainBranchRef(view.upstreamRef) } : {}),
    maxConcurrentTasks: project.maxConcurrentTasks ?? 1,
    landingCheckCommand: view.landingCheckCommand ?? null,
    landingCheckTimeoutSeconds: view.landingCheckTimeoutSeconds ?? null,
    mergeCheckCommand: view.mergeCheckCommand ?? null,
    // The budget the project's check already runs on, which a start that names none keeps.
    mergeCheckTimeoutSeconds: view.mergeCheckTimeoutSeconds ?? null,
  };
}

/** Whether any live task of the plan waits on another. A run the server folded is a chain. */
function planHasDependencies(graph: Pick<ProjectDependencyGraphResponse, 'marks' | 'edges'>): boolean {
  const live = new Set(
    graph.marks.filter((mark) => markStatus(mark) !== 'CANCELLED').map((mark) => mark.id),
  );
  return graph.marks.some((mark) => mark.kind === 'RUN')
    || graph.edges.some((edge) => live.has(edge.sourceMarkId) && live.has(edge.targetMarkId));
}

/** The project document, as the start card reads it: the confirmation card's, plus who runs the
 *  project and how long a problem waits on its coordinator. */
interface StartProjectDocument extends ConfirmationProjectDocument {
  maxConcurrentTasks?: number;
  coordinatorSessionId?: string | null;
  exceptionEscalationSeconds?: number;
}

/**
 * "Start…" — the start card over the project page, for a project whose coordinator has not asked
 * (D2): the same card, set by the default rule (`defaultStartSettings`), pressed at the same door
 * with no request to answer. Its criteria, seal and plan are read here as the conversation's card
 * reads them; a press that the door refuses is said on the card, over its words, and the reads come
 * round again.
 */
function OwnerStartProjectCard({
  projectId,
  onStarted,
  onViewTasks,
}: {
  projectId: string;
  onStarted: () => void;
  onViewTasks?: () => void;
}): JSX.Element | null {
  const qc = useQueryClient();
  const standingRead = useQuery(acceptanceConfirmationQuery(projectId));
  const documentRead = useQuery({
    queryKey: ['project', projectId],
    meta: { entities: ['project', 'task'] },
    queryFn: () => api<StartProjectDocument>(`/projects/${encodeURIComponent(projectId)}`),
  });
  const integrationRead = useProjectIntegration(projectId);
  const graphRead = useQuery(projectDependencyGraphQuery(projectId));
  const standing = standingRead.isError ? null : (standingRead.data ?? null);
  const document = documentRead.isError ? null : (documentRead.data ?? null);
  const view = integrationRead.isError ? null : (integrationRead.data ?? null);
  const graph = graphRead.data ?? null;

  const defaults = view && document ? defaultStartSettings(view, document, graph) : null;
  const request: ProjectStartRequest | null = defaults && standing
    ? {
      settings: defaults,
      why: '',
      criteriaDigest: standing.currentVersion.digest,
      planDigest: '',
      repository: null,
      warnings: [],
      // The branch the server would name, for a card with none named: it is the server's to say.
      ...(view?.defaultProjectBranch ? { defaultProjectBranchName: `refs/heads/${view.defaultProjectBranch}` } : {}),
    }
    : null;
  // The owner's edits, once there are any; until then the defaults, as the reads resolve them.
  const [edited, setEdited] = useState<StartSettingsDraft | null>(null);
  const draft = edited ?? (defaults ? startDraftOf(defaults, view) : null);

  const reread = () =>
    Promise.all([
      qc.invalidateQueries({ queryKey: ['project', projectId] }),
      qc.invalidateQueries({ queryKey: ['projects'] }),
    ]);
  const start = useMutation({
    mutationFn: (body: StartProjectRequestBody) => startProject(projectId, body),
    onSuccess: async () => {
      await reread();
      onStarted();
    },
    onError: () => reread(),
  });

  const unread = standingRead.isError || documentRead.isError || integrationRead.isError;
  const stale = unread ? CONFIRMATION_UNREAD_EXPLANATION : null;
  const press = (): void => {
    if (!request || !draft || stale !== null || !startDraftComplete(draft)) return;
    start.mutate(startBody(request, draft, null));
  };
  const anchor = useRef<HTMLDivElement>(null);
  const keys = useDecisionCardKeys({
    confirmEnabled: !start.isPending && stale === null && draft !== null && request !== null && startDraftComplete(draft),
    onConfirm: press,
    anchor,
  });
  if (!request || !draft) {
    return unread ? (
      <Alert type="error" title={CONFIRMATION_UNREAD_EXPLANATION} />
    ) : (
      <div className="start-card-dialog-loading">
        <Spinner />
      </div>
    );
  }
  const criteria = document?.acceptanceCriteriaItems ?? null;
  return (
    <StartProjectCard
      ref={anchor}
      keys={keys}
      projectId={projectId}
      projectTitle={document?.title || projectId}
      askedAt={null}
      request={request}
      criteria={criteria}
      plan={startPlanView(graph, document?._count?.tasks ?? 0)}
      graph={graph}
      facts={startProjectFacts(document, false)}
      branch={startCardBranch(request, projectId)}
      branches={view?.branches ?? null}
      lastMainBranch={view?.lastMainBranch ?? null}
      draft={draft}
      stale={stale}
      busy={start.isPending}
      error={start.isError ? start.error : null}
      projectHref={`/projects/${encodeURIComponent(projectId)}`}
      onDraft={setEdited}
      onStart={press}
      onViewTasks={onViewTasks}
    />
  );
}

/** The start card over a page: the owner's own "Start…", or — `asked` — the coordinator's request,
 *  answered here (the project's sessions page, docs/mocks/project-start-sessions-page). Mounted only
 *  while open, so a page nobody starts from never reads the plan's graph for it. */
export function ProjectStartDialog({
  projectId,
  open,
  onClose,
  onViewTasks,
  asked = false,
}: {
  projectId: string;
  open: boolean;
  onClose: () => void;
  /** Where the card's "View tasks" goes: the page's own task list, under the dialog. */
  onViewTasks?: () => void;
  asked?: boolean;
}): JSX.Element {
  return (
    <StartDialog open={open} onClose={onClose}>
      {!open ? null : asked ? (
        <SessionStartProjectCard projectId={projectId} bare onStarted={onClose} onViewTasks={onViewTasks} />
      ) : (
        <OwnerStartProjectCard projectId={projectId} onStarted={onClose} onViewTasks={onViewTasks} />
      )}
    </StartDialog>
  );
}

/** The review's three layouts (docs/design/start-card-system.md §3). */
export type StartReviewLayout = 'compact' | 'regular' | 'wide';

/** The layout for a review surface `width` wide: 720 belongs to regular, 1100 to wide. */
export function startReviewLayout(width: number): StartReviewLayout {
  if (width < START_REVIEW_COMPACT_BELOW) return 'compact';
  return width < START_REVIEW_WIDE_FROM ? 'regular' : 'wide';
}

/** The layout of the review a card is drawn in (docs/design/start-card-system.md §3): chosen by the
 *  review surface's own measured width, never the window's. Outside a review, compact. */
const StartReviewLayoutContext = createContext<StartReviewLayout>('compact');

/**
 * The review surface's content: it measures its own width and says which layout that is, to the
 * stylesheet (`data-layout`, which index.css lays the wide grid out by) and to the card it holds (the
 * graph's column). A width of nothing — a dialog kept mounted while it is closed — keeps the layout it
 * had. While open it is a review form to the keyboard (`CardHotkey.ts`): the cards behind it wait, and
 * Enter is its card's.
 */
function StartReviewSurface({ open, children }: { open: boolean; children: ReactNode }): JSX.Element {
  const surface = useRef<HTMLDivElement>(null);
  const [layout, setLayout] = useState<StartReviewLayout>('compact');
  useLayoutEffect(() => {
    const node = surface.current;
    if (!node) return undefined;
    const measure = (width: number): void => {
      if (width > 0) setLayout(startReviewLayout(width));
    };
    measure(node.getBoundingClientRect().width);
    if (typeof ResizeObserver !== 'function') return undefined;
    const observer = new ResizeObserver((entries) => {
      for (const entry of entries) measure(entry.contentRect.width);
    });
    observer.observe(node);
    return () => observer.disconnect();
  }, []);
  useEffect(() => {
    refreshCardKeys();
    // Told again once it is out of the document, which is what the cards read.
    return () => queueMicrotask(refreshCardKeys);
  }, [open]);
  return (
    <div ref={surface} className="start-review review-card-content" data-layout={layout} data-review-open={open}>
      <StartReviewLayoutContext.Provider value={layout}>{children}</StartReviewLayoutContext.Provider>
    </div>
  );
}

/** The review's one heading, with Orbit's mark beside it: the card inside has no head of its own. */
function StartReviewTitle(): JSX.Element {
  return (
    <span className="start-review-title">
      <span className="start-review-heading">{START_PROJECT_TITLE}</span>
      <Tooltip content={ACCEPTANCE_PROVENANCE_TITLE} delay={TEXT_TOOLTIP_DELAY_MS}>
        <span className="criteria-provenance prov-brand">{PROVENANCE_LABEL}</span>
      </Tooltip>
    </span>
  );
}

/** The one review surface the whole start card is read and answered in, however it was opened: the
 *  conversation's preview, the project panel's "Review and start", the project page's "Start…". A
 *  dialog on a wide screen — at most 1320 wide from a 1200px window — and a sheet from the bottom on
 *  a phone, as iOS puts it up. Its layout (compact, regular, wide: the plan's graph on the left,
 *  docs/mocks/start-review-graph-left board 02) follows its own width (`StartReviewSurface`). */
function StartDialog({
  open,
  onClose,
  returnFocus,
  keepMounted = false,
  children,
}: {
  open: boolean;
  onClose: () => void;
  /** The press that opened it, which focus goes back to. */
  returnFocus?: RefObject<HTMLElement | null>;
  /** The card stays mounted while the dialog is closed: the conversation's preview keeps its draft. */
  keepMounted?: boolean;
  children: ReactNode;
}): JSX.Element {
  const narrow = useIsMobile();
  // A task opened from the card's graph opens over the page: the dialog gets out of its way rather
  // than standing over it.
  const { pathname } = useLocation();
  const openedAt = useRef(pathname);
  useEffect(() => {
    if (!open) {
      openedAt.current = pathname;
      return;
    }
    if (pathname !== openedAt.current) onClose();
  }, [onClose, open, pathname]);
  const content = <StartReviewSurface open={open}>{children}</StartReviewSurface>;
  return narrow ? (
    <Drawer open={open} onClose={onClose} title={<StartReviewTitle />} placement="bottom" height="92%"
      className="start-card-sheet" returnFocus={returnFocus} keepMounted={keepMounted}>
      {content}
    </Drawer>
  ) : (
    <Dialog open={open} onClose={onClose} title={<StartReviewTitle />} width="var(--start-review-width, 640px)"
      className="start-card-dialog" returnFocus={returnFocus} keepMounted={keepMounted}>
      {content}
    </Dialog>
  );
}
