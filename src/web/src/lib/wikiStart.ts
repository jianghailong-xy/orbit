/**
 * The Wiki while it has nothing to read (design §12.3.1, mock 41): one card of three steps — connect the
 * repository, confirm the plan, write the documents — that says what happens next, and at most one thing
 * to press.
 *
 * ONE CARD FOR EVERY EMPTY STATE. With no wiki at all it is the first step, whose button makes the wiki;
 * with a wiki it reads the same plan state Activity's Plan card reads (`wikiPlanLook`) and says where that
 * state stands on the way to something to read. It keeps nothing of its own: whether it is drawn, and what
 * it says, is worked out from the reads every time (`wikiStartShown`, `wikiStartCard`).
 *
 * THE STEPS' COLOURS ARE THE WIKI'S: amber waits on the owner, blue is the server at work, a tick is done,
 * grey has not come yet.
 *
 * RULES OVER THE READS, not over a page, because OrbitKit and Android draw the same card: the three
 * clients are held to the cases of `src/shared/src/wiki-start.fixture.json`.
 */
import { WIKI_DEFAULT_MAINTENANCE_SETTINGS, type WikiDocsDirectory, type WikiPlanState } from '@orbit/shared';
import { currentTranslator, englishTranslator, type Translator } from './localeState';
import { wikiCount } from './wikiArticles';
import { wikiAgo } from './wikiHealth';
import {
  wikiPlanBuildJob,
  wikiPlanCard,
  wikiPlanFailedBuild,
  wikiPlanHeld,
  wikiPlanHeldText,
  wikiPlanJobCard,
  wikiPlanLook,
  wikiPlanOpenJob,
} from './wikiPlan';
import { wikiMonthDay, wikiRunsADay } from './wikiReviewMode';

type WikiT = Translator['t'];
const enT: WikiT = englishTranslator.t;
const activeT = (): WikiT => currentTranslator().t;

// ── The words ───────────────────────────────────────────────────────────────────────────────────

export const WIKI_START_TITLE = enT('wiki.startTitle');
export const WIKI_START_FIRST_TITLE = enT('wiki.startFirstTitle');
export const WIKI_START_LEAD = enT('wiki.startLead');
export const WIKI_START_FIRST_LEAD = enT('wiki.startFirstLead');
export const WIKI_START_CONNECT = enT('wiki.startConnect');
export const WIKI_START_CONNECT_FIRST = enT('wiki.startConnectFirst');
export const WIKI_START_CONFIRM = enT('wiki.startConfirm');
export const WIKI_START_WRITE = enT('wiki.startWrite');
export const WIKI_START_CONNECT_TEXT = enT('wiki.startConnectText');
export const WIKI_START_CONNECT_FIRST_TEXT = enT('wiki.startConnectFirstText');
export const WIKI_START_NO_REPOSITORY = enT('wiki.startNoRepository');
export const WIKI_START_CONFIRM_TODO = enT('wiki.startConfirmTodo');
export const WIKI_START_WRITE_TODO = enT('wiki.startWriteTodo');
export const WIKI_START_CONNECTED = enT('wiki.startConnected');
export const WIKI_START_DRAFTING_NOTE = enT('wiki.startDraftingNote');
export const WIKI_START_NO_PLAN = enT('wiki.startNoPlan');
export const WIKI_START_NOT_WRITTEN = enT('wiki.startNotWritten');
export const WIKI_CREATE = enT('wiki.createWiki');
export const WIKI_CREATE_OPEN = enT('wiki.createWikiOpen');
export const WIKI_CREATE_NOTE = enT('wiki.createNote');
export const WIKI_WORKSPACE_OFFLINE = enT('wiki.workspaceOffline');
/** The way to another wiki (docs/wiki-explicit-creation-design.md §3.4): the Wiki group's last row and the head picker's last item. */
export const WIKI_NEW = enT('wiki.newWiki');
/** On a repository in the Create wiki form that already has a wiki in use: one repository, one wiki. */
export const WIKI_HAS_A_WIKI = enT('wiki.hasAWiki');

/** A done first step: where maintenance reads the repository from. */
export const wikiStartReadsFrom = (workspace: string | null, t: WikiT = activeT()): string =>
  workspace ? t('wiki.startReadsFrom', { workspace }) : t('wiki.startConnected');
/** A done second step: `v1 confirmed Nov 2 · 34 documents`. */
export const wikiStartConfirmed = (version: number, day: string | null, documents: number, t: WikiT = activeT()): string => {
  const docs = t('wiki.documentCount', { count: documents, formatted: wikiCount(documents) });
  return day
    ? t('wiki.startConfirmedOn', { version: String(version), day, docs })
    : t('wiki.startConfirmed', { version: String(version), docs });
};
/** Under the workspace in the form that makes a wiki: what the wiki will be about, and how it gets there. */
export const wikiCreateRepositoryNote = (repository: string, t: WikiT = activeT()): string =>
  t('wiki.createRepositoryNote', { repository });
/** The same, of a workspace with no repository. */
export const wikiCreateFolderNote = (t: WikiT = activeT()): string => t('wiki.createFolderNote');

// ── Whether it is drawn ─────────────────────────────────────────────────────────────────────────

/**
 * Whether the home has nothing to read: no document of the confirmed plan written, and no topic article
 * listed in its place. The first document, or the first article, takes the card away.
 */
export const wikiStartShown = (written: number, topics: number): boolean => written === 0 && topics === 0;

// ── What it says ────────────────────────────────────────────────────────────────────────────────

export type WikiStartStepState = 'done' | 'wait' | 'run' | 'todo';
/** What a step's button does: the two forms on the spot, a draft on the spot, or the page that takes it on. */
export type WikiStartActionTo = 'create' | 'setUp' | 'draft' | 'plan' | 'runners';

export interface WikiStartStep {
  state: WikiStartStepState;
  title: string;
  text: string;
  note: string | null;
  /** Writing: how far, and the document being written now. */
  progress: { done: number; total: number; now: string | null } | null;
  action: { label: string; to: WikiStartActionTo; primary: boolean } | null;
}

export interface WikiStartCard {
  title: string;
  lead: string;
  steps: [WikiStartStep, WikiStartStep, WikiStartStep];
}

export interface WikiStartContext {
  now: number;
  /** Whether the space's maintenance is on. */
  maintenance: boolean;
  /** The workspace it reads the repository from, as `wikiWorkspaceLabel` names it; null while that is not known. */
  readsFrom: string | null;
  runnerOnline: boolean | null;
  /** The confirmed plan's documents, for the writing's count and the document being written. */
  directory?: WikiDocsDirectory | null;
}

const step = (over: Partial<WikiStartStep> & Pick<WikiStartStep, 'state' | 'title' | 'text'>): WikiStartStep => ({
  note: null,
  progress: null,
  action: null,
  ...over,
});

const openPlan = (primary: boolean, t: WikiT): WikiStartStep['action'] => ({ label: t('wiki.planOpen'), to: 'plan', primary });
const viewRunners = (t: WikiT): WikiStartStep['action'] => ({ label: t('wiki.planViewRunners'), to: 'runners', primary: true });
const confirmTodo = (t: WikiT): WikiStartStep => step({ state: 'todo', title: t('wiki.startConfirm'), text: t('wiki.startConfirmTodo') });
const writeTodo = (t: WikiT): WikiStartStep => step({ state: 'todo', title: t('wiki.startWrite'), text: t('wiki.startWriteTodo') });

/** The second step before a version is confirmed: the draft, wherever it has got to. */
function confirmStep(state: WikiPlanState, context: WikiStartContext, t: WikiT): WikiStartStep {
  const title = t('wiki.startConfirm');
  const open = wikiPlanOpenJob(state);
  const look = wikiPlanLook(state, { runnerOnline: context.runnerOnline });
  const wait = (text: string, action: WikiStartStep['action'], note: string | null = null) => step({ state: 'wait', title, text, note, action });
  if (look === 'held' && open) return wait(wikiPlanHeldText(open, 'runner_offline', t), viewRunners(t));
  // What a draft that waits for the owner says is the Plan card's: how it went, and how many things to look at.
  if (look === 'draftFailed' || look === 'draftReady') {
    const card = wikiPlanCard(look, state, { now: context.now, docs: null, runnerOnline: context.runnerOnline }, t);
    return wait(card.text!, openPlan(true, t), card.note);
  }
  if (look === 'queued') return step({ state: 'run', title, text: t('wiki.startDraftQueued', { text: t('wiki.planQueuedText') }), action: openPlan(false, t) });
  if (look === 'drafting' && open) {
    const text = open.startedAt
      ? t('wiki.startDraftingAttempt', { attempt: String(open.attempt ?? 1), max: String(open.attemptsMax), ago: wikiAgo(open.startedAt, context.now, t) })
      : t('wiki.startDraftingSoon', { text: t('wiki.planWritingSoon') });
    return step({ state: 'run', title, text, note: t('wiki.startDraftingNote'), action: openPlan(false, t) });
  }
  return wait(t('wiki.startNoPlan'), { label: t('wiki.planDraft'), to: 'draft', primary: true }, t('wiki.planNoteServer'));
}

/** The third step, once a version is confirmed: its documents' writing, or that it stopped. */
function writeStep(state: WikiPlanState, context: WikiStartContext, t: WikiT): WikiStartStep {
  const title = t('wiki.startWrite');
  const build = wikiPlanBuildJob(state);
  if (build && wikiPlanHeld(build, context.runnerOnline)) {
    return step({ state: 'wait', title, text: wikiPlanHeldText(build, 'runner_offline', t), action: viewRunners(t) });
  }
  const card = wikiPlanJobCard(build ?? wikiPlanFailedBuild(state), {
    now: context.now,
    runnerOnline: context.runnerOnline,
    inForce: true,
    directory: context.directory ?? null,
  }, t);
  if (card?.look === 'failed') return step({ state: 'wait', title, text: `${card.title} · ${card.text}`, action: openPlan(true, t) });
  if (card) return step({ state: 'run', title, text: `${card.title} · ${card.text}`, progress: card.progress, action: openPlan(false, t) });
  return step({ state: 'wait', title, text: t('wiki.startNotWritten'), action: openPlan(true, t) });
}

/**
 * The card of a wiki with nothing to read. The first step waits while there is no workspace to read the
 * repository through: a job held for one, or no plan, no job and maintenance not on. With a version confirmed
 * the second step is done whatever the first says, so a workspace lost later reads as what it is.
 */
export function wikiStartCard(state: WikiPlanState, context: WikiStartContext, t: WikiT = activeT()): WikiStartCard {
  const held = wikiPlanHeld(wikiPlanOpenJob(state) ?? wikiPlanBuildJob(state), context.runnerOnline);
  const noPlan = wikiPlanLook(state, { runnerOnline: context.runnerOnline }) === 'noPlan';
  const connect = (held !== null && held !== 'runner_offline') || (noPlan && !context.maintenance);
  const confirmed = state.confirmed;
  const first = connect
    ? step({ state: 'wait', title: t('wiki.startConnect'), text: t('wiki.startConnectText'), action: { label: t('wiki.setUp'), to: 'setUp', primary: true } })
    : step({ state: 'done', title: t('wiki.startConnect'), text: wikiStartReadsFrom(context.readsFrom, t) });
  const second = confirmed
    ? step({ state: 'done', title: t('wiki.startConfirm'), text: wikiStartConfirmed(confirmed.version, wikiMonthDay(confirmed.confirmedAt ?? ''), confirmed.docs.length, t) })
    : connect
      ? confirmTodo(t)
      : confirmStep(state, context, t);
  const third = confirmed && !connect ? writeStep(state, context, t) : writeTodo(t);
  return { title: t('wiki.startTitle'), lead: t('wiki.startLead'), steps: [first, second, third] };
}

/**
 * The card of an account with no wiki: the same three steps, the first of which makes one — or, with no
 * workspace to make one from, says so and offers nothing to press.
 */
export function wikiStartFirstCard(workspaces: boolean, t: WikiT = activeT()): WikiStartCard {
  return {
    title: t('wiki.startFirstTitle'),
    lead: t('wiki.startFirstLead'),
    steps: [
      workspaces
        ? step({ state: 'wait', title: t('wiki.startConnectFirst'), text: t('wiki.startConnectFirstText'), action: { label: t('wiki.createWikiOpen'), to: 'create', primary: true } })
        : step({ state: 'wait', title: t('wiki.startConnectFirst'), text: t('wiki.startNoRepository') }),
      confirmTodo(t),
      writeTodo(t),
    ],
  };
}

// ── The workspaces the two forms offer ──────────────────────────────────────────────────────────

/**
 * A repository as a wiki space names it (`normalizeRepoUrl` on the server, design §2.1): no scheme, user,
 * trailing `/` or `.git`, the scp form read as a path and the host in lower case, so every spelling of one
 * remote is one repository. Null when nothing is left. `wikiStart.test.ts` holds it to the server's answers.
 */
export function wikiRepositoryName(raw: string | null | undefined): string | null {
  let url = (raw ?? '').trim();
  const scp = /^(?:[^@/\s]+@)?([^:/\s]+):(?!\/)(\S+)$/u.exec(url);
  if (scp && !/^[a-z][a-z0-9+.-]*:\/\//iu.test(url)) url = `ssh://${scp[1]}/${scp[2]}`;
  const remote = /^[a-z][a-z0-9+.-]*:\/\/(?:[^@/]*@)?([^/]*)(.*)$/iu.exec(url);
  if (remote) url = `${remote[1]!.toLowerCase()}${remote[2]}`;
  for (;;) {
    const trimmed = url.replace(/\/+$/u, '').replace(/\.git$/u, '');
    if (trimmed === url) return url === '' ? null : url;
    url = trimmed;
  }
}

/** What a wiki is called when it is made: its repository's last segment. */
export const wikiRepositoryTitle = (repository: string): string => repository.split('/').filter(Boolean).at(-1) ?? repository;

/** One workspace as the forms offer it. */
export interface WikiWorkspaceChoice {
  id: string;
  label: string;
  /** The workspace's own name, without its machine: what a wiki for one with no repository is called. */
  name?: string;
  /** Its repository (`wikiRepositoryName`), and the URL as the workspace records it. */
  repository: string | null;
  repoUrl: string | null;
  /** False when its runner is known to be offline. */
  online: boolean;
}

/** The choices in the order they are offered: every one a draft could start on first, then by name. */
export function wikiWorkspaceChoicesInOrder(choices: readonly WikiWorkspaceChoice[]): WikiWorkspaceChoice[] {
  const key = (choice: WikiWorkspaceChoice): string => choice.label.toLowerCase();
  return [...choices].sort((a, b) => Number(b.online) - Number(a.online) || (key(a) < key(b) ? -1 : key(a) > key(b) ? 1 : 0));
}

/** A repository the form that makes a wiki offers, with its workspaces; one that has a wiki already is greyed, not offered. */
export interface WikiRepositoryGroup {
  repository: string;
  choices: WikiWorkspaceChoice[];
  hasWiki: boolean;
}

/**
 * The repositories the form that makes a wiki groups its workspaces under, by name. A workspace with none is left out.
 * `wikis` are the repositories of the wikis in use (`repoUrlNorm`, not Trash's): their groups are `hasWiki`, since a
 * repository has one wiki (design §3.4) and the server refuses a second with 409 WIKI_SPACE_EXISTS.
 */
export function wikiRepositoryGroups(
  choices: readonly WikiWorkspaceChoice[],
  wikis: readonly (string | null | undefined)[] = [],
): WikiRepositoryGroup[] {
  const groups = new Map<string, WikiWorkspaceChoice[]>();
  for (const choice of wikiWorkspaceChoicesInOrder(choices)) {
    if (choice.repository) groups.set(choice.repository, [...(groups.get(choice.repository) ?? []), choice]);
  }
  const made = new Set(wikis.filter((repository): repository is string => Boolean(repository)));
  return [...groups.entries()]
    .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
    .map(([repository, rows]) => ({ repository, choices: rows, hasWiki: made.has(repository) }));
}

/**
 * The workspaces with no repository — a folder that is not a git repository, or one with no remote — each of which can
 * have a wiki of its own. `inWiki` are the workspaces already in a wiki in use, greyed for the server's same refusal.
 */
export function wikiFolderChoices(
  choices: readonly WikiWorkspaceChoice[],
  inWiki: ReadonlySet<string> = new Set(),
): Array<{ choice: WikiWorkspaceChoice; hasWiki: boolean }> {
  return wikiWorkspaceChoicesInOrder(choices)
    .filter((choice) => choice.repository === null)
    .map((choice) => ({ choice, hasWiki: inWiki.has(choice.id) }));
}

/** The workspaces the form that makes a wiki lets one pick: those of the repositories with no wiki yet. */
export const wikiCreateOffered = (groups: readonly WikiRepositoryGroup[]): WikiWorkspaceChoice[] =>
  groups.filter((group) => !group.hasWiki).flatMap((group) => group.choices);

/**
 * The workspace a form opens on: the one maintenance already reads from; else the one the reader came
 * from, when its runner is not offline; else the first offered whose runner is not; else the first, since
 * a draft that waits for its runner says so on the card.
 */
export function wikiWorkspaceDefault(
  choices: readonly WikiWorkspaceChoice[],
  context: { current: string | null; from: string | null },
): string | null {
  if (context.current) return context.current;
  const offered = wikiWorkspaceChoicesInOrder(choices);
  const from = offered.find((choice) => choice.id === context.from && choice.online);
  return from?.id ?? offered.find((choice) => choice.online)?.id ?? offered[0]?.id ?? null;
}

// ── The card an agent files for a wiki (WIKI_CREATE, design §3.6) ───────────────────────────────

export const WIKI_CREATE_REPOSITORY = enT('wiki.createRepository');
export const WIKI_CREATE_READS_FROM = enT('wiki.createReadsFrom');
export const WIKI_CREATE_MAINTENANCE = enT('wiki.createMaintenance');
export const WIKI_CREATE_CHANGE_SETTINGS = enT('wiki.createChangeSettings');
export const WIKI_CREATE_NOT_HERE = enT('wiki.createNotHere');
/** The maintenance a wiki made from the card starts with: the Create wiki form's defaults, on. */
export const WIKI_CREATE_MAINTENANCE_TEXT = enT('wiki.createMaintenanceText', {
  runs: wikiRunsADay(WIKI_DEFAULT_MAINTENANCE_SETTINGS.dailyRunLimit, enT),
  days: String(WIKI_DEFAULT_MAINTENANCE_SETTINGS.lookbackDays),
});

export function wikiCreateMaintenanceText(t: WikiT = activeT()): string {
  return t('wiki.createMaintenanceText', {
    runs: wikiRunsADay(WIKI_DEFAULT_MAINTENANCE_SETTINGS.dailyRunLimit, t),
    days: String(WIKI_DEFAULT_MAINTENANCE_SETTINGS.lookbackDays),
  });
}

/** What a WIKI_CREATE card says it will make: the repository, the workspace it reads it from, and the maintenance. */
export interface WikiCreateCardFacts {
  repository: string | null;
  /** The filing session's workspace as the forms name it; null when it is not among the workspaces read. */
  readsFrom: string | null;
  offline: boolean;
  maintenance: string;
}

export function wikiCreateCardFacts(
  request: { repoUrlNorm?: string | null; workspaceId?: string | null },
  choices: readonly WikiWorkspaceChoice[],
  t: WikiT = activeT(),
): WikiCreateCardFacts {
  const workspace = request.workspaceId ? choices.find((choice) => choice.id === request.workspaceId) : undefined;
  return {
    repository: request.repoUrlNorm ?? null,
    readsFrom: workspace?.label ?? null,
    offline: workspace ? !workspace.online : false,
    maintenance: wikiCreateMaintenanceText(t),
  };
}
