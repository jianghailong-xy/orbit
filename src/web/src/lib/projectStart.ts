import { t as englishT } from '@orbit/shared';
import type {
  createTranslator,
  DeliveryMode,
  ProjectIntegrationView,
  ProjectOpenItemRow,
  ProjectOpenItemsView,
  ProjectStartRequest,
  ProjectStartSettingKey,
  ProjectStartSettings,
  StartProjectRequestBody,
  StartProjectResponse,
} from '@orbit/shared';
import { api } from '../api';

type TranslateFn = ReturnType<typeof createTranslator>['t'];

/**
 * Starting a project, as the browser draws and presses it: the words of the "Start this project?"
 * card (`StartProjectCard.tsx`), of the "Confirm the new criteria?" card (`CriteriaChangeCard.tsx`),
 * of the settings a start leaves behind (the receipt, `ProjectStartedCard.tsx`), and the one write,
 * `POST /projects/:id/start`.
 *
 * The words themselves are in the catalog (`projects.start…`, `projects.criteriaChange…`), which the
 * native cards read by the same keys. A sentence with something in it is a function here that takes
 * the reader's translator last, in English when there is none; the constants are the English words.
 */

// ── The words: the start card ────────────────────────────────────────────────────────────────

/** The card's question, and the heading of the open item that asks it. */
export const START_PROJECT_TITLE = englishT('projects.startProjectTitle');
/** What a session row, its header and the pinned strip say while the card is waiting. */
export const READY_TO_START = englishT('projects.startReadyToStart');
/** The project page's status tag for a project nobody has started. */
export const NOT_STARTED = englishT('projects.startNotStarted');
export const START_HOW_IT_RUNS = englishT('projects.startHowItRuns');

/** The one line a start request with no line draws in place of the line and the landing check (ruling D1). */
export const START_NO_LINE = englishT('projects.startNoLine');
/** The link under the plan, to the tasks it names. */
export const START_VIEW_TASKS = englishT('projects.startViewTasks');
/** Beside it, while the plan is drawn as levels: the project page's task graph, full screen. */
export const START_TASK_GRAPH = englishT('projects.startTaskGraph');
/** Along the foot of the one-column preview of a plan too big to draw whole, which is one press. */
export const START_OPEN_WHOLE_GRAPH = englishT('projects.startOpenWholeGraph');
export const START_PROJECT_ACTION = englishT('projects.startProjectAction');
/** The conversation's preview of the card, in iOS's words (`ApprovalReviewLayout`): the project
 *  and its tally, and the press that opens the whole card — only to look, once Start is dead. */
export function startPreviewSummary(title: string, criteria: number, tasks: number, t: TranslateFn = englishT): string {
  return t('projects.startPreviewSummary', { title, criteria: String(criteria), tasks: String(tasks) });
}
/** What the armed composer asks for, once "Chat about this" has handed the reply to it. */
export const START_CHAT_PLACEHOLDER = englishT('projects.startChatPlaceholder');
/** What a press the door did not take says, over the door's own message. */
export const START_NOT_RECORDED = englishT('projects.startNotRecorded');
/** Why Start is dead on a card whose request no longer stands. */
export const START_REQUEST_GONE = englishT('projects.startRequestGone');

/** The sections' own heads, with how many there are: "Done when · 4 criteria", "Plan · 12 tasks in 7
 *  levels" — the levels said only when there are more than one, and only when the plan was drawn in
 *  them (a folded graph is just "Plan · N tasks"). */
export function startDoneWhenHead(count: number, t: TranslateFn = englishT): string {
  return t('projects.startDoneWhenHead', { count });
}

export function startPlanHead(count: number, levels = 1, t: TranslateFn = englishT): string {
  return levels > 1
    ? t('projects.startPlanHeadLevels', { count, levels: String(levels) })
    : t('projects.startPlanHead', { count });
}

export function startAskedLine(ago: string, t: TranslateFn = englishT): string {
  return t('projects.startAskedLine', { ago });
}

/** The header line of a card nobody asked for: "Nobody asked yet", and "· no coordinator yet" when
 *  there is not one to ask. */
export function startNobodyAskedLine(hasCoordinator: boolean, t: TranslateFn = englishT): string {
  const nobody = t('projects.startNobodyAsked');
  return hasCoordinator ? nobody : `${nobody} · ${t('projects.startNoCoordinatorYet')}`;
}

/** The one paragraph the card keeps: what starting binds the project to, and what happens when the
 *  criteria move later — it asks again, and nothing stops. */
export function startExplanation(count: number, t: TranslateFn = englishT): string {
  return t('projects.startExplanation', { count: String(count) });
}

/**
 * What pressing Start does, said under the button: who it opens, what starts at once, and what it
 * confirms — "Starts P1a now · confirms these 7 criteria · seal 3f2a…". A start that opens the
 * project's first coordinator says that first and leaves the seal out, so the line still fits.
 */
export function startBarCaption(input: {
  opensCoordinator: boolean;
  /** The labels of the tasks Orbit starts the moment the project starts. */
  startsNow: readonly string[];
  criteria: number;
  seal: string;
  /** The press seals a landing policy too. */
  policy?: boolean;
}, t: TranslateFn = englishT): string {
  const parts = [
    ...(input.opensCoordinator ? [t('projects.startBarOpensCoordinator')] : []),
    ...(input.startsNow.length > 0 ? [t('projects.startBarStartsNow', { tasks: joinAnd(input.startsNow, t) })] : []),
    t(input.policy ? 'projects.startBarConfirmsPolicy' : 'projects.startBarConfirms', { count: input.criteria }),
    ...(input.opensCoordinator ? [] : [t('projects.startBarSeal', { seal: input.seal })]),
  ];
  const line = parts.join(' · ');
  return line.charAt(0).toUpperCase() + line.slice(1);
}

/**
 * Whether the project has been started — its `started_at`, off the project read — or null for a
 * read that does not say. Started is the one fact the three settlement cards turn on: an unstarted
 * project is asked by the start card, a started one by the confirmation cards.
 */
export function projectStarted(project: { startedAt?: string | null }): boolean | null {
  return project.startedAt === undefined ? null : project.startedAt !== null;
}

/** The start's row on a page about the project: the coordinator's open request, or the owner's own
 *  Start… while nobody has asked. */
export type StartPageRow = { kind: 'asked'; row: ProjectOpenItemRow } | { kind: 'own' };

/**
 * Which start row a page draws — the project page's Open items and the project's sessions page alike
 * (OrbitKit `StartProject.pageRow`). Only a project nobody has started draws one: a read that does not
 * say whether it started is not a project waiting to be started. And the owner's own Start… only once
 * the open-items read has answered: a request still on its way is not a project nobody asked about.
 */
export function startPageRow(
  started: boolean | null | undefined,
  items: Pick<ProjectOpenItemsView, 'startRequest'> | undefined,
): StartPageRow | null {
  if (started !== false || items === undefined) return null;
  return items.startRequest ? { kind: 'asked', row: items.startRequest } : { kind: 'own' };
}

/**
 * Which of the three questions a coordinator conversation's settlement card is asking: start this
 * project, confirm the criteria that changed since it started, or — for a started project nobody
 * ever confirmed — confirm them at all.
 */
export type SettlementQuestion = 'START' | 'CRITERIA_CHANGE' | 'CONFIRMATION';

// ── The words: How it runs ───────────────────────────────────────────────────────────────────

export const RUN_LINE_PROJECT_BRANCH_HINT = englishT('projects.startRunLineProjectBranchHint');
/**
 * The main branch: the branch a project's tasks start from and its finished work ends up on
 * (`project_codebase.upstream_ref`). `main` until the owner chooses another — never probed, never
 * `master` by guess (contract L6) — and every sentence here that says where work goes names the
 * project's own, so a project on `master` reads "Directly into master" and one on `main` reads
 * exactly as it always did. Each such sentence is a function of the branch, beside the constant
 * that says it of main: the constants are the words the native copy-parity tests read, and
 * `projectStart.mainBranch.test.ts` holds every function, at main, to its constant word for word.
 */
export const DEFAULT_MAIN_BRANCH = 'main';
export const RUN_MAIN_BRANCH = englishT('projects.startRunMainBranch');
export const RUN_MAIN_BRANCH_HINT = englishT('projects.startRunMainBranchHint');
/** Under the start card's row while it shows the branch remembered for this repository. */
export function runLastChoiceFor(repository: string, t: TranslateFn = englishT): string {
  return t('projects.startRunLastChoiceFor', { repository });
}
/** How it runs: what a save there also decides. */
export function runMainBranchRemembers(repository: string, t: TranslateFn = englishT): string {
  return t('projects.startRunMainBranchRemembers', { repository });
}
/** The remembered branch's tag in the menu. */
export const RUN_LAST_CHOSEN = englishT('projects.startRunLastChosen');
/** The menu's head: whose branches it lists, or that there is no list to pick from. */
export function runBranchesIn(workspace: string, t: TranslateFn = englishT): string {
  return t('projects.startRunBranchesIn', { workspace });
}
export const RUN_TYPE_A_BRANCH = englishT('projects.startRunTypeABranch');
/** A typed name the runner never reported, offered as itself. */
export function runUseBranch(name: string, t: TranslateFn = englishT): string {
  return t('projects.startRunUseBranch', { name });
}
/** A main branch as the doors take it, and as a sentence names it. */
export function mainBranchRef(name: string): string {
  return `refs/heads/${name}`;
}
export function mainBranchName(ref: string | null | undefined): string {
  return ref ? ref.replace(/^refs\/heads\//u, '') : DEFAULT_MAIN_BRANCH;
}
/**
 * The main branch a start opens with, by name: the first of the one this project's owner already
 * chose for it, the one they chose last for its repository, the one the coordinator suggests, and
 * main (contract L6). An earlier choice of the owner's outranks a suggestion.
 */
export function startMainBranch(
  suggested: string | undefined,
  standing: Pick<ProjectIntegrationView, 'upstreamRef' | 'upstreamChosenAt' | 'lastMainBranch'> | null,
): string {
  return mainBranchName(
    (standing?.upstreamChosenAt ? standing.upstreamRef : null)
      ?? standing?.lastMainBranch?.branch
      ?? suggested,
  );
}

export const RUN_LINE_MAIN = englishT('projects.startRunLineMain', { main: DEFAULT_MAIN_BRANCH });
export const RUN_LINE_MAIN_HINT = englishT('projects.startRunLineMainHint', { main: DEFAULT_MAIN_BRANCH });
/** The two above, said of the project's main branch. */
export function runLineMain(main: string = DEFAULT_MAIN_BRANCH, t: TranslateFn = englishT): string {
  return t('projects.startRunLineMain', { main });
}
export function runLineMainHint(main: string = DEFAULT_MAIN_BRANCH, t: TranslateFn = englishT): string {
  return t('projects.startRunLineMainHint', { main });
}
/** How it runs' Delivery row, by id: the merge card's "Let the agent push instead…" brings the reader
 *  there — on the project page directly, and from anywhere else by the URL's hash. */
export const RUN_DELIVERY_ANCHOR = 'project-run-delivery';
/** Brings the Delivery row into view and gives it focus; false where the page draws none. */
export function revealRunDelivery(): boolean {
  const row = document.getElementById(RUN_DELIVERY_ANCHOR);
  if (!row) return false;
  row.scrollIntoView?.({ block: 'center', behavior: 'smooth' });
  row.focus({ preventScroll: true });
  return true;
}
export function runDeliveryPlatformHint(main: string = DEFAULT_MAIN_BRANCH, t: TranslateFn = englishT): string {
  return t('projects.startRunDeliveryPlatformHint', { main });
}
export function runDeliveryAgentPushHint(main: string = DEFAULT_MAIN_BRANCH, t: TranslateFn = englishT): string {
  return t('projects.startRunDeliveryAgentPushHint', { main });
}
/**
 * The question asked before the agent takes over a project that has a merge waiting on the owner
 * (owner decision 2026-11-10): the switch changes what later tasks do, and the waiting card stays.
 */
export function runAgentPushConfirmTitle(main: string = DEFAULT_MAIN_BRANCH, t: TranslateFn = englishT): string {
  return t('projects.startRunAgentPushConfirmTitle', { main });
}
export function runAgentPushConfirmBody(main: string = DEFAULT_MAIN_BRANCH, t: TranslateFn = englishT): string {
  return t('projects.startRunAgentPushConfirmBody', { main });
}
export const RUN_AGENT_PUSH_CONFIRM = englishT('projects.startRunAgentPushConfirm');
export const RUN_AGENT_PUSH_CANCEL = englishT('common.cancel');
/** Why the agent may not push here: the project lands on a project branch, or no line is decided. */
export function runDeliveryNeedsMainLine(main: string = DEFAULT_MAIN_BRANCH, t: TranslateFn = englishT): string {
  return t('projects.startRunDeliveryNeedsMainLine', { main });
}
/** Directly into main's hint once the agent pushes there: no merge into main asks anybody (O-L2). */
export function runLineMainHintAgentPush(main: string = DEFAULT_MAIN_BRANCH, t: TranslateFn = englishT): string {
  return t('projects.startRunLineMainHintAgentPush', { main });
}
/** How it runs' row for the coordinator: every project is Automatic, so the row has no switch, only
 *  the sentence under it — the one place the page says what the coordinator does. */
export const RUN_COORDINATOR = englishT('projects.startRunCoordinator');
/** How it runs' summary headline for a project with no repository: its work lands nowhere. */
export const RUN_NOT_CODE = englishT('projects.startRunNotCode');
/** What the coordinator does, on a project branch: it runs the project, merges included. */
export const RUN_AUTOMATIC_HINT_PROJECT_BRANCH = englishT('projects.startRunAutomaticHintProjectBranch', { main: DEFAULT_MAIN_BRANCH });
/** …and directly into main, where the merging half is the one thing it never does by itself — and
 *  the way to skip that card is the Delivery row (owner decision 2026-11-10). */
export const RUN_AUTOMATIC_HINT_MAIN = englishT('projects.startRunAutomaticHintMain', { main: DEFAULT_MAIN_BRANCH });
export const RUN_AT_MOST = englishT('projects.startRunAtMost');

/** The coordinator's sentence for the line chosen: the merge half follows the line, and names the
 *  project's main branch — the two constants above, for a project on main. */
export function runAutomaticHint(
  line: ProjectStartSettings['line'],
  main: string = DEFAULT_MAIN_BRANCH,
  t: TranslateFn = englishT,
): string {
  return t(line === 'MAIN' ? 'projects.startRunAutomaticHintMain' : 'projects.startRunAutomaticHintProjectBranch', { main });
}
/** The same sentence as it read before Delivery, for a server that reports no delivery mode: there
 *  is no Delivery row to point to. */
export function runAutomaticHintMainNoDelivery(main: string = DEFAULT_MAIN_BRANCH, t: TranslateFn = englishT): string {
  return t('projects.startRunAutomaticHintMainNoDelivery', { main });
}

/** The start card's sentence its How it runs opens with: who decides what, for the line and merge
 *  check chosen. What still comes to the owner is the list beneath it (`startComesToYou`). */
export const RUN_AUTOMATIC_ON_CHECKED = englishT('projects.startRunAutomaticOnChecked', { main: DEFAULT_MAIN_BRANCH });
export const RUN_AUTOMATIC_ON_UNCHECKED = englishT('projects.startRunAutomaticOnUnchecked', { main: DEFAULT_MAIN_BRANCH });
export const RUN_AUTOMATIC_ON_MAIN = englishT('projects.startRunAutomaticOnMain', { main: DEFAULT_MAIN_BRANCH });

/** The four above, said of the project's main branch. */
export function runAutomaticSays(
  /** `null`: the request named no line, so nothing is decided about where work lands and no sentence names a branch. */
  line: ProjectStartSettings['line'] | null,
  hasMergeCheck: boolean,
  main: string = DEFAULT_MAIN_BRANCH,
  t: TranslateFn = englishT,
): string {
  if (line === null) return t('projects.startRunAutomaticOnNoLine');
  if (line === 'MAIN') return t('projects.startRunAutomaticOnMain', { main });
  return t(hasMergeCheck ? 'projects.startRunAutomaticOnChecked' : 'projects.startRunAutomaticOnUnchecked', { main });
}

/** The start card's sentence for a project whose agent pushes its own work (§10.5 O-L2): no merge
 *  into main asks anybody, because Orbit merges nothing there. */
export function runAutomaticSaysAgentPush(main: string = DEFAULT_MAIN_BRANCH, t: TranslateFn = englishT): string {
  return t('projects.startRunAutomaticOnAgentPush', { main });
}

/** How it runs' Coordinator sentence for the same project: the merging half is the agent's. */
export function runAutomaticHintAgentPush(main: string = DEFAULT_MAIN_BRANCH, t: TranslateFn = englishT): string {
  return t('projects.startRunAutomaticHintAgentPush', { main });
}

/** Said under the start card's opening sentence when the project has no coordinator to run it yet:
 *  the start opens one (`POST /projects/:id/start`). */
export const START_OPENS_COORDINATOR = englishT('projects.startOpensCoordinator');

// ── The words: what still comes to the owner ─────────────────────────────────────────────────

export const START_EACH_MERGE_INTO_MAIN = englishT('projects.startEachMergeInto', { main: DEFAULT_MAIN_BRANCH });
/** The one above, said of the project's main branch. */
export function startEachMergeInto(main: string = DEFAULT_MAIN_BRANCH, t: TranslateFn = englishT): string {
  return t('projects.startEachMergeInto', { main });
}

/** More tasks the owner confirms than one list should name. */
export function startTasksYouConfirm(count: number, t: TranslateFn = englishT): string {
  return t('projects.startTasksYouConfirm', { count: String(count) });
}

/** "Problems it can’t resolve within 2 h": what reaches the owner, after the project's escalation
 *  window. */
export function startProblemsUnresolved(within: string, t: TranslateFn = englishT): string {
  return t('projects.startProblemsUnresolved', { within });
}

/** An escalation window as the list says it: "30 min", "2 h". */
export function startWithin(seconds: number, t: TranslateFn = englishT): string {
  return seconds < 3600
    ? t('projects.startWithinMinutes', { count: String(Math.max(1, Math.round(seconds / 60))) })
    : t('projects.startWithinHours', { count: String(Math.round(seconds / 3600)) });
}

/** One line of the list: what comes to the owner, and a few words after it. */
export interface StartComesToYouItem {
  text: string;
  detail: string | null;
}

/**
 * What still comes to the owner once the project starts with these settings, listed rather than
 * described.
 *
 * Read off the settings and the plan's own tasks, by the rules the server runs: an OWNER_CONFIRMED
 * task is always the owner's to confirm; a project that lands directly on main never merges by
 * itself; a problem reaches the owner only after the project's escalation window. Criteria are
 * always the owner's.
 */
export function startComesToYou(input: {
  line: ProjectStartSettings['line'] | null;
  /** The plan's OWNER_CONFIRMED tasks, by the order line's label and their title. */
  ownerConfirmed: ReadonlyArray<{ label: string; title: string }>;
  escalationSeconds: number;
  /** The project's main branch, as the list names it. */
  main?: string;
  /** How its work reaches main (§10.5 O-L1); absent is PLATFORM. */
  deliveryMode?: DeliveryMode;
}, t: TranslateFn = englishT): StartComesToYouItem[] {
  const confirms: StartComesToYouItem[] = input.ownerConfirmed.length > 3
    ? [{ text: startTasksYouConfirm(input.ownerConfirmed.length, t), detail: null }]
    : input.ownerConfirmed.map((task) => ({ text: `${task.label} · ${task.title}`, detail: t('projects.startYouConfirm') }));
  // Only a main line's merges ask the owner. An agent that pushes its own work to main asks nobody
  // to merge it (O-L2), and a request with no line decides nothing about merging.
  const merges: StartComesToYouItem[] = input.line === 'MAIN' && input.deliveryMode !== 'AGENT_PUSH'
    ? [{ text: startEachMergeInto(input.main, t), detail: null }]
    : [];
  return [
    ...confirms,
    ...merges,
    { text: t('projects.startCriteriaChanges'), detail: null },
    { text: startProblemsUnresolved(startWithin(input.escalationSeconds, t), t), detail: null },
  ];
}

// ── The words: the footnote under How it runs ────────────────────────────────────────────────

/** Whose settings these are, and that they can change: the coordinator's suggestion when one asked. */
export function startHowItRunsNote(asked: boolean, t: TranslateFn = englishT): string {
  return t(asked ? 'projects.startSettingsSuggestedNote' : 'projects.startChangeLater');
}

/** The words after the number box: "At most [3] tasks at a time". */
export function runTasksAtATime(count: number | null, t: TranslateFn = englishT): string {
  return t('projects.startRunTasksAtATime', { count: count ?? 0 });
}

// ── The words: the project page ──────────────────────────────────────────────────────────────

export const START_ROW_OWN = englishT('projects.startRowOwn');
export const START_ROW_NOT_ASKED = englishT('projects.startRowNotAsked');

/** Why a reader arrives in the coordinator conversation from "Review" (`?intent=start-project`): to
 *  find the start card, which the conversation scrolls to once it is drawn. */
export const START_PROJECT_INTENT = 'start-project';

/** A line as a sentence names it, mid-sentence: "a project branch", "directly into main". It takes a
 *  line that was named: a request with none names none (`START_NO_LINE`), never "a project branch". */
export function runLineInSentence(
  line: NonNullable<ProjectStartSettings['line']>,
  main: string = DEFAULT_MAIN_BRANCH,
  t: TranslateFn = englishT,
): string {
  return line === 'MAIN' ? t('projects.startRunLineInSentenceMain', { main }) : t('projects.startRunLineInSentenceBranch');
}

/** The request's row under its title: who asked, and what it suggests — "The coordinator asked · a
 *  project branch · at most 3 at a time". Directly into the main branch the start
 *  opens with (`startMainBranch`), which a page holding no integration read takes from the
 *  suggestion alone. A request that names no line says so in the start card's own sentence:
 *  "The coordinator asked · Lands on the project’s branch when a task commits · …". */
export function startRequestSummary(
  settings: ProjectStartSettings,
  main: string = mainBranchName(settings.upstreamRef),
  t: TranslateFn = englishT,
): string {
  return [
    t('projects.startRowAsked'),
    settings.line ? runLineInSentence(settings.line, main, t) : t('projects.startNoLine'),
    t('projects.startRunAtMostAtATime', { count: String(settings.maxConcurrentTasks) }),
  ].join(' · ');
}

/** "How it runs", once the project is started: the settings the start card set, in one block. */
export const RUN_APPLIES_FROM_NEXT_TASK = englishT('projects.startRunAppliesFromNextTask');
export const RUN_SAVE = englishT('common.save');
/** What a Save the doors did not take says, over the door's own message. */
export const RUN_NOT_SAVED = englishT('projects.startRunNotSaved');
export const RUN_PAUSE = englishT('projects.startRunPause');
export const RUN_PAUSE_HINT = englishT('projects.startRunPauseHint', { main: DEFAULT_MAIN_BRANCH });
export function runPauseHint(main: string = DEFAULT_MAIN_BRANCH, t: TranslateFn = englishT): string {
  return t('projects.startRunPauseHint', { main });
}
export const RUN_RESUME = englishT('projects.startRunResume');

/** Why Tasks land on is read-only: the line started integrating — `since` is "2h ago" — and moving
 *  it would orphan what already landed on it. */
export function runLineLocked(since: string | null, t: TranslateFn = englishT): string {
  return since ? t('projects.startRunLineLockedSince', { since }) : t('projects.startRunLineLocked');
}

/** The same, said under Main branch on a project that has one to show: the line and its main branch
 *  lock together, and the branch it merges into is the project's own. */
export function runMainBranchLocked(since: string | null, main: string = DEFAULT_MAIN_BRANCH, t: TranslateFn = englishT): string {
  return since
    ? t('projects.startRunMainBranchLockedSince', { since, main })
    : t('projects.startRunMainBranchLocked', { main });
}

/** What a paused project says before what pausing does: since when — "Paused 2h ago." */
export function runPausedSince(since: string, t: TranslateFn = englishT): string {
  return t('projects.startRunPausedSince', { since });
}

// ── The settings a start left behind, in one line ────────────────────────────────────────────

/** What a setting that is not what the coordinator suggested says when it is pointed at. */
export const RUN_SETTING_DIFFERS = englishT('projects.startRunSettingDiffers');

/** A project branch as a line names it: without `refs/heads/`. A readable name
 *  (`project/<title slug>-<8 characters>`) is shown whole; only the old bare-id form,
 *  `project/<public id>`, is cut down to the first five characters of the id, which is how a reader
 *  tells two of those apart. */
export function shortBranch(ref: string): string {
  const name = ref.replace(/^refs\/heads\//u, '');
  const project = /^project\/([0-9A-Za-z]{20,})$/u.exec(name);
  return project ? `project/${project[1]!.slice(0, 5)}…` : name;
}

/** The project branch a start card names, without `refs/heads/`: the one the request names, else
 *  the server's default for the project (`defaultProjectBranchName`), else — from a server that
 *  predates that field — `project/<project id>`, the name such a server gave it. */
export function startCardBranch(
  request: Pick<ProjectStartRequest, 'settings' | 'defaultProjectBranchName'>,
  projectId: string,
): string {
  const ref = request.settings.projectBranchName
    ?? request.defaultProjectBranchName
    ?? `refs/heads/project/${projectId}`;
  return ref.replace(/^refs\/heads\//u, '');
}

/** One setting of the one-line summary, and whether it is not what the start was asked for. */
export interface RunSettingsPart {
  key: ProjectStartSettingKey;
  text: string;
  differs: boolean;
}

/** The settings a start left the project with, in card order: the line, concurrency and the merge
 *  check — "project/34Wvw… · 3 tasks at a time · merge check set". Directly into the main branch the
 *  start recorded, main when it recorded none. A record from before every project was Automatic may
 *  still say `automatic`; it is not drawn. */
export function runSettingsParts(
  settings: ProjectStartSettings,
  differs: readonly ProjectStartSettingKey[] = [],
  t: TranslateFn = englishT,
): RunSettingsPart[] {
  const tasks = settings.maxConcurrentTasks;
  const parts: Array<Omit<RunSettingsPart, 'differs'>> = [
    {
      key: 'line',
      text: settings.line === 'MAIN'
        ? runLineMain(mainBranchName(settings.upstreamRef), t)
        : settings.projectBranchName
          ? shortBranch(settings.projectBranchName)
          : t('projects.startRunLineProjectBranch'),
    },
    { key: 'maxConcurrentTasks', text: t('projects.startRunCountAtATime', { count: tasks }) },
    {
      key: 'mergeCheckCommand',
      text: settings.mergeCheckCommand ? t('projects.startRunSummaryMergeCheckSet') : t('projects.startRunSummaryNoMergeCheck'),
    },
  ];
  return parts.map((part) => ({ ...part, differs: differs.includes(part.key) }));
}

export function runSettingsLine(settings: ProjectStartSettings, t: TranslateFn = englishT): string {
  return runSettingsParts(settings, [], t).map((part) => part.text).join(' · ');
}

// ── The plan, by level ───────────────────────────────────────────────────────────────────────

/** One task of the plan. `after` names its prerequisites by id; the two settlement facts are what the
 *  card marks it by (Now, You) and counts in what comes to the owner. */
export interface PlanTask {
  id: string;
  title: string;
  after: readonly string[];
  completionCriterion?: string;
  autoRunWhenReady?: boolean;
}

/**
 * What the plan calls a task: the marker its title opens with — "A · …", "① 服务端 · …", "3) …",
 * "B：…", "P1 Web：…", "P1a · …" — and otherwise the title itself, cut short. A plan is written with
 * those markers when its tasks are meant to be named by them, and a title with none is named whole.
 */
export function planTaskLabel(title: string): string {
  const text = title.trim();
  const circled = /^([①-⑳❶-❿])/u.exec(text);
  if (circled) return circled[1]!;
  const marked = /^([A-Za-z]|\d{1,2})(?:[.):：]|\s+[·\-–—:：|](?:\s|$))/u.exec(text);
  if (marked) return marked[1]!;
  // A capital, one or two digits and at most one small letter — "P1", "D12", "P1a" — is a code
  // rather than a word, so a space after it is separator enough.
  const coded = /^([A-Z]\d{1,2}[a-z]?)(?:[.):：]|\s)/u.exec(text);
  if (coded) return coded[1]!;
  return [...text].length > 24 ? `${[...text].slice(0, 23).join('')}…` : text;
}

function joinAnd(words: readonly string[], t: TranslateFn): string {
  return words.length <= 1
    ? (words[0] ?? '')
    : `${words.slice(0, -1).join(t('sessions.ownerRequestListSeparator'))}${t('sessions.ownerRequestListLast')}${words[words.length - 1]}`;
}

/** One task as a level of the plan lists it. */
export interface PlanLevelTask {
  id: string;
  label: string;
  title: string;
  /** Orbit starts it the moment the project does: first level, and not set to start by hand. */
  now: boolean;
  /** The owner confirms it (OWNER_CONFIRMED). */
  you: boolean;
}

/**
 * The plan in levels — the batch-create review's rule (`buildBatchGraph`, OrbitKit `batchLevels`): a
 * task sits one level after the deepest of what it waits on, and tasks on one level do not wait on
 * each other. Tasks are given oldest first, which is the order within a level; an edge to a task
 * outside `tasks` (settled work, another project) waits on nothing here, and a cycle the server would
 * never have allowed is cut rather than followed.
 */
export function planLevels(tasks: readonly PlanTask[]): PlanLevelTask[][] {
  const index = new Map(tasks.map((task, at) => [task.id, at]));
  const prerequisites = new Map(
    tasks.map((task) => [
      task.id,
      [...new Set(task.after)].filter((id) => index.has(id) && id !== task.id),
    ]),
  );
  const level = new Map<string, number>();
  const depth = (id: string, seen: Set<string>): number => {
    const known = level.get(id);
    if (known !== undefined) return known;
    if (seen.has(id)) return 0;
    seen.add(id);
    const after = prerequisites.get(id) ?? [];
    const at = after.length === 0 ? 0 : 1 + Math.max(...after.map((each) => depth(each, seen)));
    level.set(id, at);
    return at;
  };
  const levels: PlanLevelTask[][] = [];
  for (const task of tasks) {
    const at = depth(task.id, new Set());
    (levels[at] ??= []).push({
      id: task.id,
      label: planTaskLabel(task.title),
      title: task.title,
      now: at === 0 && task.autoRunWhenReady !== false,
      you: task.completionCriterion === 'OWNER_CONFIRMED',
    });
  }
  return levels.filter((each) => each !== undefined);
}

/** "5 in parallel": a level of more than one task. */
export function startInParallel(count: number, t: TranslateFn = englishT): string {
  return t('projects.startInParallel', { count: String(count) });
}

/** A task's title without the label the plan already calls it by: "P1a · wiki-worker …" is listed
 *  as "P1a" and "wiki-worker …". */
export function planTaskRest(title: string, label: string): string {
  const text = title.trim();
  if (label === text || !text.startsWith(label)) return text;
  return text.slice(label.length).replace(/^\s*[.):：·\-–—|]?\s*/u, '') || text;
}

// ── The words: the change card, and the receipts ─────────────────────────────────────────────

export const CRITERIA_CHANGE_TITLE = englishT('projects.criteriaChangeTitle');
/** The list of changes, as a screen reader is told it; drawn as the list itself. */
export const CRITERIA_CHANGE_WHAT_CHANGED = englishT('projects.criteriaChangeWhatChanged');
export const CRITERIA_CHANGE_EXPLAINS = englishT('projects.criteriaChangeExplains');
export const CRITERIA_CHANGE_CHAT_PLACEHOLDER = englishT('projects.criteriaChangeChatPlaceholder');

/** The check a stricter criterion replaced, under the one it has now. */
export function criteriaChangeWas(method: string, t: TranslateFn = englishT): string {
  return t('projects.criteriaChangeWas', { method });
}

/** "5 · New", "2 · Stricter check": which criterion, and what happened to it. */
export function criteriaChangeKind(ordinal: number, kind: string): string {
  return `${ordinal} · ${kind}`;
}

/** Which project, that it is running, how many criteria before and now, and the seal a press
 *  confirms. */
export function criteriaChangeMeta(
  projectTitle: string,
  confirmedCount: number,
  count: number,
  seal: string,
  t: TranslateFn = englishT,
): string {
  return t('projects.criteriaChangeMeta', { title: projectTitle, before: String(confirmedCount), count: String(count), seal });
}

/** The criteria that read as they were confirmed, by number — and the confirmed ones that are gone,
 *  counted, because no text of theirs is left to show. */
export function criteriaChangeUnchanged(ordinals: readonly number[], removed: number, t: TranslateFn = englishT): string {
  const same = ordinals.length === 0
    ? ''
    : t('projects.criteriaChangeUnchanged', { ordinals: ordinals.join(t('sessions.ownerRequestListSeparator')) });
  const gone = removed === 0 ? '' : t('projects.criteriaChangeRemoved', { count: String(removed) });
  return [same, gone].filter(Boolean).join(' · ');
}

export function criteriaChangeShowAll(count: number, t: TranslateFn = englishT): string {
  return t('projects.doneCardShowAll', { count: String(count) });
}

export function criteriaChangeConfirmLabel(count: number, t: TranslateFn = englishT): string {
  return t('projects.criteriaChangeConfirmLabel', { count });
}

/** What a re-confirmation's receipt adds after the seal: what the new version changed, counted. */
export function criteriaChangeSummary(changes: {
  added: number;
  stricter: number;
  revised: number;
  removed: number;
}, t: TranslateFn = englishT): string {
  return [
    changes.added > 0 ? t('projects.criteriaChangeCountNew', { count: String(changes.added) }) : '',
    changes.stricter > 0 ? t('projects.criteriaChangeCountStricter', { count: String(changes.stricter) }) : '',
    changes.revised > 0 ? t('projects.criteriaChangeCountRevised', { count: String(changes.revised) }) : '',
    changes.removed > 0 ? t('projects.criteriaChangeRemoved', { count: String(changes.removed) }) : '',
  ].filter(Boolean).join(t('sessions.ownerRequestListSeparator'));
}

// ── The write ────────────────────────────────────────────────────────────────────────────────

/**
 * `POST /projects/:id/start` — the owner's own, one write: the criteria confirmed by the seal they
 * read, and the settings on the card. A seal that moved, or a project already started, is a 409
 * and nothing is written.
 */
export const startProject = (
  projectId: string,
  body: StartProjectRequestBody,
): Promise<StartProjectResponse> =>
  api<StartProjectResponse>(`/projects/${encodeURIComponent(projectId)}/start`, {
    method: 'POST',
    body,
  });

