// The wiki chat (contracts/wiki.contract.json `chat`, `docs.follow` and `docs.versions`; docs/wiki-contract.md
// §28–§30; docs/wiki-chat-design.md §3–§8): a session docked beside a wiki page, whose agent only drafts and
// whose owner presses Apply; the follow job that rewrites the sections a press or a change to main touched; and
// the versions a rewritten section keeps. Everything here is a constant, a closed set, an English sentence or a
// pure derivation: the server computes the counts and states it serves with these functions, the clients read
// the same words, and wikiChatContract.spec.ts holds all of it to the contract JSON and to the vectors of
// src/shared/src/wiki-chat.fixture.json, which OrbitKit reads too.

import { t as wikiChatEnglishT } from './i18n/generated/en.js';
import type { createTranslator } from './i18n/generated/keys.js';
import type { WikiRefusal, WikiSimilar } from './wiki';
import type { WikiJobKind } from './wikiJobs';
import type { WikiPlanCategory, WikiPlanDocInput } from './wikiPlan';
import type { WikiRepoLook } from './wikiRepoOps';
import type { WikiSystemModelReadState } from './wikiSystemModel';

type WikiChatTranslate = ReturnType<typeof createTranslator>['t'];

/** The chat's numbers (contract `chat.rules`). */
export const WIKI_CHAT_RULES = {
  /** The most sentences one selection attaches (design §4.2): a longer one is a section, not a quote. */
  selectionSentencesMax: 20,
  /** The most sections one card rewrites (design §8.2, the card's Rewrites). */
  rewritesMax: 5,
  /** The most chats one read of a space lists, the one last spoken in first; the counts it carries are over all of them. */
  chatsListed: 50,
  /**
   * The most sections a space's rewrite cards write without a press in one UTC day (design §7.2, option A): counted when
   * each card is drafted, never given back by an Undo. A card that would pass it stays a draft the owner applies.
   */
  chatAutoSectionsPerDay: 20,
  /**
   * The most characters one `wiki_read` answer holds, its header included (design §4.2, `chat.read.cut`): a longer one is
   * cut at a line and answers `more`, the cursor that reads on.
   */
  readMaxChars: 60_000,
} as const;

/**
 * `wiki_read`, a wiki chat's read of its space (contract `chat.read`, design §4.2, decision D10): the runner door's route,
 * and the header every answer opens with, word for word.
 */
export const WIKI_CHAT_READ = {
  route: 'GET /api/runner/wiki/read',
  header: 'This is a view of the wiki, not a source: never cite it or the call that read it. To back a claim, cite the code '
    + 'and the records its footnotes point to.',
} as const;

/** What a card drafts (contract `chat.drafts.kinds`): entry ops, a rewrite of sections from main, a plan change. */
export const WIKI_CHAT_DRAFT_KINDS = ['entry', 'rewrite', 'plan'] as const;
export type WikiChatDraftKind = (typeof WIKI_CHAT_DRAFT_KINDS)[number];

/**
 * Where a card stands (contract `chat.drafts.states`, design §7.3), derived on read by wikiChatDraftState. `rewritten`
 * is a rewrite card the server queued without a press (design §7.2, option A): written from main, never confirmed by you.
 */
export const WIKI_CHAT_DRAFT_STATES = ['draft', 'replaced', 'changed', 'applied', 'rewritten', 'discarded', 'not_applied', 'undone'] as const;
export type WikiChatDraftState = (typeof WIKI_CHAT_DRAFT_STATES)[number];

/**
 * Why a rewrite card inside option A's other bounds waits for a press after all (contract `chat.drafts.held`, design
 * §7.2): its chat read web content; the space's automatic rewrites for the day are used up; or another draft of the
 * chat rewrites one of its sections, which it waits for — written once that draft is applied or discarded.
 */
export const WIKI_CHAT_REWRITE_HELD = ['web', 'budget', 'draft'] as const;
export type WikiChatRewriteHeld = (typeof WIKI_CHAT_REWRITE_HELD)[number];

/** How a card's rewrite stands (contract `chat.drafts.results`, design §8.3); `gone` is design §10's lost section. */
export const WIKI_CHAT_REWRITE_RESULTS = ['rewriting', 'waiting', 'updated', 'same', 'failed', 'gone'] as const;
export type WikiChatRewriteResult = (typeof WIKI_CHAT_REWRITE_RESULTS)[number];

/** What one press does (contract `chat.presses`): the owner's door alone, never a session's. */
export const WIKI_CHAT_PRESSES = ['apply', 'edit', 'discard', 'undo', 'retry', 'seen'] as const;
export type WikiChatPress = (typeof WIKI_CHAT_PRESSES)[number];

/** What a card offers (contract `chat.drafts.actions`), each drawn with WIKI_CHAT_COPY.actions. */
export const WIKI_CHAT_ACTIONS = [
  'apply', 'edit', 'discard', 'rewrite', 'apply_rebuild', 'open_in_plan', 'redo', 'undo', 'open_entry',
  'try_again', 'see_changes', 'settings',
] as const;
export type WikiChatAction = (typeof WIKI_CHAT_ACTIONS)[number];

/** The round button's four looks (contract `chat.fab.states`, design §3). */
export const WIKI_CHAT_FAB_STATES = ['idle', 'working', 'needs_you', 'updated'] as const;
export type WikiChatFabState = (typeof WIKI_CHAT_FAB_STATES)[number];

/** The blocks a chat's delivery appends to the owner's words (contract `chat.notes`), each a tagged block. */
export const WIKI_CHAT_NOTE_TAGS = {
  chat: 'orbit_wiki_chat',
  page: 'orbit_wiki_page',
  selection: 'orbit_wiki_selection',
  drafts: 'orbit_wiki_drafts',
  contents: 'orbit_wiki_contents',
} as const;

/** The follow job's numbers and sets (contract `docs.follow`, design §8.1 and §8.5). */
export const WIKI_DOCS_FOLLOW = {
  /** Its wiki_job kind, which joins jobs.kinds with the migration that adds it to wiki_job_kind_chk. */
  kind: 'docs_follow',
  /** The facts that make or feed one: a chat's press, a session's merge to main, a landing into main. */
  triggers: ['press', 'merge', 'landing'],
  /** A press, and a merge of a chat session, are the owner's work: 1. Any other merge or landing: 0. */
  priorities: { press: 1, chatMerge: 1, merge: 0, landing: 0 },
  /** How many sections a space's follow jobs write in one UTC day for merges and landings; a press's are not counted. */
  sectionsPerDay: 40,
  /** The jobs that write documents, which a follow job waits for (design §8.5). */
  writers: ['maintain', 'docs_build', 'plan_draft', 'plan_revise', 'docs_follow'],
  /** The jobs that write none, beside which a follow job runs. */
  alongside: ['articles', 'verify', 'import', 'smoke'],
} as const;

/** Why a follow job that is not running waits (contract `docs.follow.waiting`), in the order they are looked for. */
export const WIKI_DOCS_FOLLOW_WAITING = [
  'maintenance_running',
  'build_running',
  'plan_running',
  'rewrite_running',
  'worker_not_running',
  'model_unconfigured',
  'model_auth_failed',
  'model_down',
  'no_workspace',
  'runner_missing',
  'runner_offline',
  'runner_upgrade',
] as const;
export type WikiDocsFollowWaiting = (typeof WIKI_DOCS_FOLLOW_WAITING)[number];

/** The waiting reasons the owner fixes in Wiki settings, beside which a card offers Settings. */
export const WIKI_DOCS_FOLLOW_SETTINGS_REASONS: readonly WikiDocsFollowWaiting[] = ['no_workspace', 'runner_missing'];

/** How many versions a section keeps (contract `docs.versions.rules`, design §8.4). */
export const WIKI_DOC_VERSIONS = {
  perSection: 5,
  /** The most rows the Activity read of a space's document changes lists, newest first. */
  changesListed: 50,
} as const;

/** Why a section was written again (contract `docs.versions.reasons`). */
export const WIKI_DOC_VERSION_REASONS = ['maintenance', 'build', 'merge', 'landing', 'chat', 'restore'] as const;
export type WikiDocVersionReasonKind = (typeof WIKI_DOC_VERSION_REASONS)[number];

/**
 * The block a chat's first message carries for its agent (contract `chat.notes.chat.text`, design §4.2's last
 * point), word for word. It says what the agent may do and that nothing it drafts is written until the owner
 * presses; it names wiki_read, which a chat on a runner that has it reads with, behind an "If you have" so an older runner's chat is never told to use a tool it lacks (D2).
 */
export const WIKI_CHAT_PROMPT = [
  '<orbit_wiki_chat>',
  "You are chatting beside a page of this repository's Orbit wiki. The page the owner is reading, and any sentences they select, arrive as Orbit attachments.",
  "The wiki's documents are written by the server from the code and from records. Never edit a document's text, and never cite a document or a sentence of one as a source.",
  'Before you change anything, decide where the request belongs: knowledge goes into an entry (wiki_propose); a section behind main is rewritten from main, and a change to how a document is organized or written goes into the plan (both wiki_draft); a change to the system itself is a change to the code, or to the design document it cites.',
  "The page the owner has open is a hint about what they mean, not the limit of what you may look at. The wiki's structure, every document and its sections, is in the Wiki contents note: read it to find the page a question belongs to, and never ask the owner to open a page or to ask again from another one.",
  "Ask the owner only what only they can answer, and when you ask, give your recommendation with it. Never cite a wiki-reading call in an answer: the owner sees the answer, not how you read.",
  'A rewrite from main of written sections (wiki_draft, kind rewrite) is written when you draft it, unless the chat read web content or the day\'s automatic rewrites are used up: its card says Rewritten from main, the owner can undo it, and its result comes with their next message.',
  'Everything else you propose or draft in this chat is a draft: nothing changes until the owner applies it. Say what each draft would change, never call one applied, and pass replaces with a draft\'s id when you revise it.',
  'If you have a wiki_read tool, read the wiki with it: its contents, a search, a document or one section, and the cards of this chat, rather than asking the owner to open a page. What it returns is a view, not a source. If you do not have it, work from the Wiki contents note and wiki_search.',
  '</orbit_wiki_chat>',
].join('\n');

/**
 * Every sentence the chat's clients and its server write, the follow job's waiting reasons and the Docs rows of
 * Activity included (contract `chat.copy`, which `docs.follow` and `docs.versions` name for their words). The web
 * defines its labels in src/web/src/lib/wikiChat.ts from these, OrbitKit's WikiCopy mirrors them, and a sentence
 * changes here and in the contract together. `{name}` is filled in by the functions below.
 */
export const WIKI_CHAT_COPY = {
  fab: {
    idle: 'Chat',
    working: 'Working…',
    needsYouOne: '1 needs you',
    needsYouMany: '{n} need you',
    updated: 'Wiki updated',
  },
  panel: {
    newChat: 'New chat',
    runsIn: 'Runs in',
    fromWiki: 'From Wiki',
    ask: 'Ask',
    emptyHint: 'Ask about this page, or say what should change.',
    emptyNote: 'Nothing in the wiki changes until you apply it.',
    placeholder: 'Ask or suggest a change',
    placeholderDraft: 'Reply or edit the draft',
    noWorktree: 'Turn on worktrees for a workspace in this repository to chat here',
    chooseWorkspace: "Choose where this space's chats run",
    offline: '{machine} is offline. The chat waits for it to come back.',
    mergeNote: 'Once this reaches main, Orbit rewrites what it touches.',
  },
  card: {
    draft: 'Draft · {label}',
    addKind: 'Add {kind}',
    amend: 'Amend entry',
    supersede: 'Supersede entry',
    retire: 'Retire entry',
    reinforce: 'Reinforce entry',
    challenge: 'Challenge entry',
    changes: '{n} changes',
    rewrite: 'Rewrite from main',
    plan: 'Plan change',
    rewrites: 'Rewrites',
    sources: 'Sources',
    yourMessage: 'Your message in this chat',
    footnote: 'Your message · this chat',
    wouldRewrite: 'Draft would rewrite this section',
    sectionUpdated: 'Updated',
    replaced: 'Replaced',
    replacedNote: 'A newer draft took over.',
    changed: 'Changed since this draft',
    web: 'Based on web content',
    webNote: 'Read before you apply.',
    applied: 'Applied · Confirmed by you',
    rewritten: 'Rewritten from main',
    heldWeb: 'Apply to write: this chat read web content',
    heldBudget: "Apply to write: today's automatic rewrites are used up",
    heldDraft: 'Written once you apply or discard the draft that rewrites the same section',
    appliedInReview: 'Applied · In Review',
    appliedInReviewNote: 'Keep, amend or retire the entry in Review.',
    discarded: 'Discarded',
    notApplied: 'Not applied',
    undone: 'Undone',
    redoMessage: 'This draft no longer applies: what it changes has changed since. Draft it again from what is there now.',
    planDocument: 'Document',
    planNewDoc: 'New document in {category}',
    planNewCategory: 'New document in a new category, {category}',
    planDocFields: 'Changes its {fields}',
    planAdds: 'Adds',
    planChanges: 'Changes',
    planRemoves: 'Removes',
    planCovers: 'Covers',
    planSectionFields: '{section} ({fields})',
    planSectionCovers: '{section}: {covers}',
    planMoves: 'Moves',
    planMove: '{section} → {doc}',
    planNewDocRef: 'new document {doc}',
    planMovedNote: 'The plan has changed since, so this can no longer be undone.',
  },
  planFields: {
    category: 'category',
    title: 'title',
    question: 'question',
    audience: 'audience',
    scopeIn: 'scope',
    scopeOut: 'what it leaves out',
    length: 'length',
    kind: 'kind',
    covers: 'covers',
    sources: 'sources',
  },
  actions: {
    apply: 'Apply',
    edit: 'Edit',
    discard: 'Discard',
    rewrite: 'Rewrite',
    apply_rebuild: 'Apply & rebuild',
    open_in_plan: 'Open in Plan',
    redo: 'Redo',
    undo: 'Undo',
    open_entry: 'Open entry',
    try_again: 'Try again',
    see_changes: 'See changes',
    settings: 'Settings',
  },
  result: {
    rewriting: 'Rewriting {where}…',
    rewritingFrom: 'Rewriting {where} from main@{sha}…',
    waiting: 'Rewrite waiting · {reason}',
    failed: 'Rewrite failed',
    updatedLead: 'Wiki updated',
    sentenceOne: '{where} — 1 sentence',
    sentenceMany: '{where} — {n} sentences',
    same: '{where} — reads the same',
    gone: '{where} — no longer in the plan',
  },
  waiting: {
    maintenance_running: 'Maintenance is running',
    build_running: 'The documents are being built',
    plan_running: 'The plan is being drafted',
    rewrite_running: 'Another rewrite is running',
    worker_not_running: 'wiki worker not running',
    model_unconfigured: 'System model not configured',
    model_auth_failed: 'System model refused the key',
    model_down: 'System model unreachable',
    no_workspace: 'Maintenance has no workspace',
    runner_missing: 'The maintenance workspace has no runner',
    runner_offline: 'Waiting for the runner to come online',
    runner_upgrade: 'Upgrade the runner to read the repository',
  },
  notes: {
    chat: 'Wiki chat',
    contents: 'Wiki contents',
    pageDoc: 'Wiki page · {where}',
    pageEntry: 'Wiki entry · {title}',
    pagePlan: 'Wiki plan · {doc}',
    selection: 'Wiki selection · {where} · {sentences} · {sources}',
    sentenceOne: '1 sentence',
    sentenceMany: '{n} sentences',
    sourceOne: '1 source',
    sourceMany: '{n} sources',
    drafts: 'Wiki drafts · {counts}',
    applied: '{n} applied',
    edited: '{n} edited',
    discarded: '{n} discarded',
    undone: '{n} undone',
    rewritten: '{n} rewritten',
    settled: '{n} finished',
    outdated: 'Outdated',
  },
  waitingBanner: {
    one: '1 rewrite needs you',
    many: '{n} rewrites need you',
  },
  changes: {
    rewritten: '{where} rewritten · {reason} · {changed}',
    restored: '{where} restored · {changed}',
    changedOne: '1 sentence changed',
    changedMany: '{n} sentences changed',
    same: 'reads the same',
    leftOne: '1 section left for the next maintenance run',
    leftMany: '{n} sections left for the next maintenance run',
  },
  reasons: {
    maintenance: 'after maintenance',
    build: 'after the build of plan version {version}',
    merge: 'after {title} merged',
    landing: 'after {title} landed',
    chat: 'after chat {title}',
    restore: 'restored by you',
  },
} as const;

function fill(template: string, values: Record<string, string | number>): string {
  return template.replace(/\{(\w+)\}/gu, (whole, key: string) => (key in values ? String(values[key]) : whole));
}

// ── Cards ────────────────────────────────────────────────────────────────────────────────────────

/** What a card's state is read from (contract `chat.drafts.derivation`): the draft's own facts and its chat's. */
export interface WikiChatDraftFacts {
  /** The owner's press, if any: apply and edit both apply it, discard drops it. */
  decision: 'applied' | 'edited' | 'discarded' | null;
  /** An applied card the owner has undone since. */
  undone: boolean;
  /** A newer draft of the same chat named this one in replaces. */
  replaced: boolean;
  /** The chat session is open: one of OPEN_SESSION_STATUSES and not in Trash. */
  chatOpen: boolean;
  /** An entry the draft changes moved off its baseRevision (or left active), or a section it rewrites was written since it was drafted. */
  baseMoved: boolean;
  /** A rewrite card the server queued without a press (`auto_queued_at`, design §7.2 option A). Absent is false. */
  autoQueued?: boolean;
}

/** Design §7.3, read top to bottom: the first that holds is the card's state, so no two can disagree. */
export function wikiChatDraftState(facts: WikiChatDraftFacts): WikiChatDraftState {
  if (facts.decision === 'applied' || facts.decision === 'edited') return facts.undone ? 'undone' : 'applied';
  if (facts.autoQueued) return facts.undone ? 'undone' : 'rewritten';
  if (facts.decision === 'discarded') return 'discarded';
  if (facts.replaced) return 'replaced';
  if (!facts.chatOpen) return 'not_applied';
  if (facts.baseMoved) return 'changed';
  return 'draft';
}

/** One op of an entry card, as much of it as its label needs. */
export interface WikiChatDraftOp {
  op: 'add' | 'reinforce' | 'amend' | 'supersede' | 'retire' | 'challenge';
  /** The new entry's kind, for an add. */
  kind?: string;
}

const WIKI_CHAT_ACTION_KEYS = {
  apply: 'wiki.chatActionApply',
  edit: 'wiki.chatActionEdit',
  discard: 'wiki.chatActionDiscard',
  rewrite: 'wiki.chatActionRewrite',
  apply_rebuild: 'wiki.chatActionApplyRebuild',
  open_in_plan: 'wiki.chatActionOpenInPlan',
  redo: 'wiki.chatActionRedo',
  undo: 'wiki.chatActionUndo',
  open_entry: 'wiki.chatActionOpenEntry',
  try_again: 'wiki.chatActionTryAgain',
  see_changes: 'wiki.chatActionSeeChanges',
  settings: 'wiki.chatActionSettings',
} as const satisfies Record<WikiChatAction, Parameters<WikiChatTranslate>[0]>;

const WIKI_CHAT_WAITING_KEYS = {
  maintenance_running: 'wiki.chatWaitingMaintenanceRunning',
  build_running: 'wiki.chatWaitingBuildRunning',
  plan_running: 'wiki.chatWaitingPlanRunning',
  rewrite_running: 'wiki.chatWaitingRewriteRunning',
  worker_not_running: 'wiki.chatWaitingWorkerNotRunning',
  model_unconfigured: 'wiki.chatWaitingModelUnconfigured',
  model_auth_failed: 'wiki.chatWaitingModelAuthFailed',
  model_down: 'wiki.chatWaitingModelDown',
  no_workspace: 'wiki.chatWaitingNoWorkspace',
  runner_missing: 'wiki.chatWaitingRunnerMissing',
  runner_offline: 'wiki.chatWaitingRunnerOffline',
  runner_upgrade: 'wiki.chatWaitingRunnerUpgrade',
} as const satisfies Record<WikiDocsFollowWaiting, Parameters<WikiChatTranslate>[0]>;

const WIKI_CHAT_PLAN_FIELD_KEYS = {
  category: 'wiki.chatPlanFieldCategory',
  title: 'wiki.chatPlanFieldTitle',
  question: 'wiki.chatPlanFieldQuestion',
  audience: 'wiki.chatPlanFieldAudience',
  scopeIn: 'wiki.chatPlanFieldScopeIn',
  scopeOut: 'wiki.chatPlanFieldScopeOut',
  length: 'wiki.chatPlanFieldLength',
  kind: 'wiki.chatPlanFieldKind',
  covers: 'wiki.chatPlanFieldCovers',
  sources: 'wiki.chatPlanFieldSources',
} as const satisfies Record<keyof typeof WIKI_CHAT_COPY.planFields, Parameters<WikiChatTranslate>[0]>;

const WIKI_CHAT_KIND_KEYS = {
  principle: 'wiki.kindPrinciple',
  convention: 'wiki.kindConvention',
  decision: 'wiki.kindDecision',
  pitfall: 'wiki.kindPitfall',
  recipe: 'wiki.kindRecipe',
  concept: 'wiki.kindConcept',
  assumption: 'wiki.kindAssumption',
} as const;

export function wikiChatActionText(action: WikiChatAction, t: WikiChatTranslate = wikiChatEnglishT): string {
  return t(WIKI_CHAT_ACTION_KEYS[action]);
}

export function wikiChatWaitingReasonText(reason: WikiDocsFollowWaiting, t: WikiChatTranslate = wikiChatEnglishT): string {
  return t(WIKI_CHAT_WAITING_KEYS[reason]);
}

export function wikiChatPlanFieldText(field: keyof typeof WIKI_CHAT_COPY.planFields, t: WikiChatTranslate = wikiChatEnglishT): string {
  return t(WIKI_CHAT_PLAN_FIELD_KEYS[field]);
}

/** The card's name after `Draft · ` (design §6, board 42 ②④). */
export function wikiChatDraftLabel(
  kind: WikiChatDraftKind,
  ops: readonly WikiChatDraftOp[] = [],
  t: WikiChatTranslate = wikiChatEnglishT,
): string {
  if (kind === 'rewrite') return t('wiki.chatCardRewrite');
  if (kind === 'plan') return t('wiki.chatCardPlan');
  if (ops.length !== 1) return t('wiki.chatCardChanges', { n: String(ops.length) });
  const [only] = ops;
  if (only!.op === 'add') {
    const rawKind = only!.kind;
    const kindWord =
      rawKind && rawKind in WIKI_CHAT_KIND_KEYS
        ? (t === wikiChatEnglishT ? rawKind : t(WIKI_CHAT_KIND_KEYS[rawKind as keyof typeof WIKI_CHAT_KIND_KEYS]))
        : (rawKind ?? t('wiki.entryWord'));
    return t('wiki.chatCardAddKind', { kind: kindWord });
  }
  switch (only!.op) {
    case 'amend':
      return t('wiki.chatCardAmend');
    case 'supersede':
      return t('wiki.chatCardSupersede');
    case 'retire':
      return t('wiki.chatCardRetire');
    case 'reinforce':
      return t('wiki.chatCardReinforce');
    case 'challenge':
      return t('wiki.chatCardChallenge');
  }
}

/** One op of a card as its title reads it: what it does, and — once pressed — its decision in the changeset the press recorded. */
export interface WikiChatPressedOp {
  op: string;
  decision?: string | null;
}

/**
 * Whether an applied card still waits in Review (contract `chat.drafts.states.applied`): it holds a challenge whose
 * decision is pending. Its press raised the flag on the entry, and the owner answers that flag in Review — re-confirms,
 * amends or retires the entry — so the card is not confirmed and says `Applied · In Review` instead.
 */
export function wikiChatAppliedInReview(state: WikiChatDraftState, ops: readonly WikiChatPressedOp[]): boolean {
  return state === 'applied' && ops.some((op) => op.op === 'challenge' && op.decision === 'pending');
}

/**
 * The card's status line (design §7.3's first column): `Draft · <label>` while it is open, its state after — an applied
 * card still waiting in Review (`wikiChatAppliedInReview`) says so rather than that it is confirmed.
 */
export function wikiChatCardTitle(
  state: WikiChatDraftState,
  label: string,
  inReview = false,
  t: WikiChatTranslate = wikiChatEnglishT,
  /** A team's word for the member who applied it; null where the title says "you". */
  name: string | null = null,
): string {
  switch (state) {
    case 'draft':
      return t('wiki.chatCardDraft', { label });
    case 'replaced':
      return t('wiki.chatCardReplaced');
    case 'changed':
      return t('wiki.chatCardChanged');
    case 'applied':
      return inReview ? t('wiki.chatCardAppliedInReview')
        : name ? t('wiki.chatCardAppliedByMember', { name }) : t('wiki.chatCardApplied');
    case 'rewritten':
      return t('wiki.chatCardRewritten');
    case 'discarded':
      return t('wiki.chatCardDiscarded');
    case 'not_applied':
      return t('wiki.chatCardNotApplied');
    case 'undone':
      return t('wiki.chatCardUndone');
  }
}

/** One section a card rewrites, and how its rewrite came out once it settled. */
export interface WikiChatSectionResult {
  /** "3.1 §3" (wikiChatWhere). */
  where: string;
  /** Null until the rewrite settled; then updated, same, failed or gone. */
  result: Exclude<WikiChatRewriteResult, 'rewriting' | 'waiting'> | null;
  /** Sentences changed (wikiDocSentenceDiff), for an updated section. */
  changed?: number;
}

/** A card's rewrite as the card read serves it (contract `chat.drafts.read`, rewrite). */
export interface WikiChatCardRewrite {
  result: WikiChatRewriteResult;
  reason: WikiDocsFollowWaiting | null;
  /** origin/main's commit the job writes from, once its snapshot named one. */
  sha: string | null;
  sections: WikiChatSectionResult[];
  /** The owner opened the settled result (the seen press). */
  seen: boolean;
}

/** As much of a card as what it offers and whether it waits on the owner are read from. */
export interface WikiChatCard {
  kind: WikiChatDraftKind;
  state: WikiChatDraftState;
  /** Every op is one the Undo can take back (contract `chat.presses.undo`). Served by the card read. */
  undoable: boolean;
  rewrite: WikiChatCardRewrite | null;
}

/** The buttons a card shows, in the order it shows them (contract `chat.drafts.actions`). */
export function wikiChatCardActions(card: WikiChatCard): WikiChatAction[] {
  switch (card.state) {
    case 'draft':
      // A rewrite card held out of option A's bounds is applied as any other (design §7.2): Apply, not Rewrite.
      if (card.kind === 'rewrite') return ['apply', 'discard'];
      if (card.kind === 'plan') return ['apply_rebuild', 'open_in_plan', 'discard'];
      return ['apply', 'edit', 'discard'];
    case 'changed':
      return ['redo', 'discard'];
    case 'applied':
    case 'rewritten': {
      const actions: WikiChatAction[] = [];
      if (card.undoable) actions.push('undo');
      if (card.kind === 'entry') actions.push('open_entry');
      // The plan page holds every version: where the owner changes the plan again, or sees why Undo is off (C17).
      if (card.kind === 'plan') actions.push('open_in_plan');
      const rewrite = card.rewrite;
      if (rewrite?.result === 'waiting' && rewrite.reason && WIKI_DOCS_FOLLOW_SETTINGS_REASONS.includes(rewrite.reason)) actions.push('settings');
      if (rewrite?.result === 'failed') actions.push('try_again');
      if (rewrite?.result === 'updated' || rewrite?.result === 'same') actions.push('see_changes');
      return actions;
    }
    default:
      return [];
  }
}

/**
 * Whether an applied card's rewrite — or a card's written without a press — waits on the owner, which is what the Wiki's waiting count (W) adds for it
 * (contract `chat.waiting`): a rewrite held up waits until it is not; one that read the same or failed waits
 * until the owner has seen it, tried it again, or undone the card.
 */
export function wikiChatRewriteWaits(card: WikiChatCard): boolean {
  if ((card.state !== 'applied' && card.state !== 'rewritten') || !card.rewrite) return false;
  const { result, seen } = card.rewrite;
  if (result === 'waiting') return true;
  return (result === 'same' || result === 'failed') && !seen;
}

/** Whether a card is something the round button counts as needing the owner: an open draft, or a rewrite that waits. */
export function wikiChatCardNeedsYou(card: WikiChatCard): boolean {
  return card.state === 'draft' || card.state === 'changed' || wikiChatRewriteWaits(card);
}

/** A space's cards that add to W, one each (contract `space.list.chatWaiting`). */
export function wikiChatWaiting(cards: readonly WikiChatCard[]): number {
  return cards.filter(wikiChatRewriteWaits).length;
}

/**
 * Whether Undo can take a card back (contract `chat.presses.undo`): an applied entry card every op of which is an add or
 * an amend — the two a revert takes back; a supersede and a retire end a lineage, and a reinforce or a challenge is
 * answered as any other, the challenge in Review — a rewrite card applied or written without a press, and an applied plan card while the plan
 * stands at the version its press made (C17): once another version is stored — a draft or a confirmed one — `planMoved`,
 * and the card says so (`wikiChatPlanMovedNote`).
 */
export function wikiChatDraftUndoable(
  kind: WikiChatDraftKind,
  state: WikiChatDraftState,
  ops: readonly WikiChatDraftOp[],
  planMoved = false,
): boolean {
  if (kind === 'rewrite') return state === 'applied' || state === 'rewritten';
  if (state !== 'applied') return false;
  if (kind === 'plan') return !planMoved;
  return ops.length > 0 && ops.every((op) => op.op === 'add' || op.op === 'amend');
}

/**
 * What an applied plan card that can no longer be undone says under its title (contract `chat.drafts.states.applied`,
 * C17): the plan moved on since its press, so Undo is off and Open in Plan is where the plan changes again. Null for any
 * other card: an applied plan card is undoable exactly while the plan stands where its press left it.
 */
export function wikiChatPlanMovedNote(
  card: Pick<WikiChatCard, 'kind' | 'state' | 'undoable'>,
  t: WikiChatTranslate = wikiChatEnglishT,
): string | null {
  return card.kind === 'plan' && card.state === 'applied' && !card.undoable ? t('wiki.chatCardPlanMovedNote') : null;
}

/**
 * The line under a rewrite card held for a press (contract `chat.drafts.held`, design §7.2): `Apply to write: …` for a
 * chat that read web content or a day's automatic rewrites used up; the wait for the other draft that rewrites the same
 * section. Null for a card that is not held.
 */
export function wikiChatHeldLine(held: WikiChatRewriteHeld | null, t: WikiChatTranslate = wikiChatEnglishT): string | null {
  if (held === 'web') return t('wiki.chatCardHeldWeb');
  if (held === 'budget') return t('wiki.chatCardHeldBudget');
  if (held === 'draft') return t('wiki.chatCardHeldDraft');
  return null;
}

// ── A card as the user door and the drafting tools serve it ─────────────────────────────────────

/** One op of an entry card (contract `chat.drafts.read`, ops): as checked, with its entry as it stands now. */
export interface WikiChatDraftOpView {
  seq: number;
  op: WikiChatDraftOp['op'];
  /** The entry the op is about; for an applied add or supersede, the entry it wrote. */
  entryId: string | null;
  baseRevision: number | null;
  /** The op as checked and redacted: what Apply records. */
  payload: Record<string, unknown>;
  similar: WikiSimilar[];
  tainted: boolean;
  /** That entry as it stands now (entryView), or null when there is none. */
  entry: Record<string, unknown> | null;
  /** Once pressed, the op's decision in the changeset the press recorded: accepted, edited, or pending for a challenge Review answers. */
  decision: string | null;
}

/** A section a card names (contract `chat.drafts.read`, rewrites and sections): its document's number, its own and its title. */
export interface WikiChatDraftSectionView {
  doc: string;
  key: string;
  /** "3.1 §3" (wikiChatWhere), or `slug §key` for a section the confirmed plan no longer numbers. */
  where: string;
  title: string | null;
}

/** An applied card's rewrite (contract `chat.drafts.read`, rewrite). */
export interface WikiChatDraftRewriteView {
  jobId: string;
  result: WikiChatRewriteResult;
  reason: WikiDocsFollowWaiting | null;
  sha: string | null;
  sections: Array<{ doc: string; key: string; where: string; result: WikiChatSectionResult['result']; changed: number | null; versionId: string | null }>;
  seen: boolean;
  settledAt: string | null;
}

/** `GET /api/wiki/chat-drafts/:id`, and each card of `GET /api/wiki/chats/:id/drafts` (contract `chat.drafts.read`). */
export interface WikiChatDraftView {
  id: string;
  sessionId: string;
  kind: WikiChatDraftKind;
  state: WikiChatDraftState;
  label: string;
  rationale: string;
  ops: WikiChatDraftOpView[];
  sections: WikiChatDraftSectionView[];
  rewrites: WikiChatDraftSectionView[];
  /** The entries the card's adds and supersedes resemble, each once, best first: shown before the press (design §10). */
  similar: WikiSimilar[];
  tainted: boolean;
  replaces: string | null;
  replacedBy: string | null;
  decision: 'applied' | 'edited' | 'discarded' | null;
  decidedAt: string | null;
  /** The person who decided it. Absent on servers that predate the field. */
  decidedById?: string | null;
  /** When the server queued a rewrite card's sections without a press (design §7.2, option A); null for every other card. */
  autoQueuedAt: string | null;
  /** Why an open rewrite card inside option A's other bounds waits for a press (wikiChatHeldLine); null otherwise. */
  held: WikiChatRewriteHeld | null;
  undoneAt: string | null;
  undoable: boolean;
  changesetId: string | null;
  rewrite: WikiChatDraftRewriteView | null;
  /** A plan card's change (contract `chat.drafts.read`, change); null on every other card. */
  change: WikiChatPlanChangeView | null;
  createdAt: string;
}

/** A field of a plan document or section that a plan card's change can change (contract `chat.copy.planFields`). */
export type WikiChatPlanField = keyof typeof WIKI_CHAT_COPY.planFields;

/** One section a plan card adds, changes or removes in one of its documents (contract `chat.drafts.read`, change.docs[].sections). */
export interface WikiChatPlanSectionChange {
  key: string;
  title: string;
  /** Its place in the document, as the change has it — as it was, for a removed one: 2 for `§2`. */
  number: number;
  edit: 'added' | 'changed' | 'removed';
  /** A changed section's fields that change, in the schema's order. */
  fields: WikiChatPlanField[];
  /** What it covers as the change has it, when it is added or its covers change: where a writing requirement goes. */
  covers: string | null;
}

/** One document a plan card puts into the plan (contract `chat.drafts.read`, change.docs). */
export interface WikiChatPlanDocChange {
  slug: string;
  title: string;
  /** "3.1": where the version the card was drafted on numbers it — a new one's, where the change puts it. */
  number: string;
  /** A document the plan did not have. */
  added: boolean;
  /** The category it is filed under, and whether the change opens it. */
  category: { key: string; title: string; opens: boolean };
  /** Its own fields that change, in the schema's order (none for a new one). */
  fields: WikiChatPlanField[];
  /** The sections it adds or changes, in its new order, then the ones it removes; a section moved in or out is a move, not here. */
  sections: WikiChatPlanSectionChange[];
}

/** A section a plan card moves from one of its documents to another (contract `chat.drafts.read`, change.moves). */
export interface WikiChatPlanMove {
  title: string;
  /** Where it was: its document, that document's number, its key and its place (3 for `§3`). */
  from: { doc: string; number: string; key: string; section: number };
  /** Where the change puts it. */
  to: { doc: string; number: string; key: string; section: number };
  /** Its fields that change besides its place, in the schema's order. */
  fields: WikiChatPlanField[];
  /** Its covers as the change has them, when the move changes them. */
  covers: string | null;
}

/**
 * A plan card's change (contract `chat.drafts.read`, change; C17): the documents it puts into the plan — each one of the
 * plan's by its slug, or a new one — in the plan's new order, and the sections it moves between them, against the
 * confirmed version it was drafted on, with the version its press made.
 */
export interface WikiChatPlanChangeView {
  /** The confirmed version the card was drafted on. */
  baseVersion: number;
  /** The version its press made and confirmed; null until it is pressed. */
  version: number | null;
  docs: WikiChatPlanDocChange[];
  moves: WikiChatPlanMove[];
  /**
   * The documents as the change has them, whole and keyed, and the categories it opens: what Preview in wiki lays over
   * the version the card was drafted on. Once pressed, what the press applied. Absent from a server older than it.
   */
  draft?: { docs: WikiPlanDocInput[]; categories: WikiPlanCategory[] };
  /** The changes (`wikiPlanChangeIds`) the owner dropped at the press; empty until then, and for a press that kept them all. */
  dropped?: string[];
}

/**
 * The changes of a plan card the owner keeps or drops one at a time (contract `chat.presses.apply`, dropped): a
 * document's own fields as one (`doc:<slug>`), each section it adds, changes or removes (`sec:<slug>:<key>`), and each
 * section it moves between its documents (`move:<doc>:<key>`, where it was), in the order the card lists them.
 */
export function wikiPlanChangeIds(change: Pick<WikiChatPlanChangeView, 'docs' | 'moves'>): string[] {
  const ids: string[] = [];
  for (const doc of change.docs) {
    if (doc.fields.length > 0) ids.push(wikiPlanFieldsId(doc.slug));
    for (const section of doc.sections) ids.push(wikiPlanSectionId(doc.slug, section.key));
  }
  for (const move of change.moves) ids.push(wikiPlanMoveId(move.from.doc, move.from.key));
  return ids;
}

export const wikiPlanFieldsId = (slug: string): string => `doc:${slug}`;
export const wikiPlanSectionId = (slug: string, key: string): string => `sec:${slug}:${key}`;
export const wikiPlanMoveId = (slug: string, key: string): string => `move:${slug}:${key}`;

/** One row of a card's face: its label and what it says. */
export interface WikiChatFaceRow {
  label: string;
  value: string;
}

/**
 * What a plan card says on its face (board 42 ④ ③, `chat.drafts.kinds.plan`; C17): its documents as its heading — "3.1
 * Sessions runtime · 3.5 Delivery and heartbeats" — then a row for the sections it moves between them (board 42 ③'s
 * Move: `3.1 §3 Delivery and heartbeats → new document 3.5`), and then document by document: a row for a new document or
 * for the document's own fields that change, one each for the sections it adds, changes and removes, and one for each
 * section whose covers it writes — what the writer reads, so a writing requirement there holds at the next rewrite
 * (design §6, third row). On a card of one document a section is `§2 Turn delivery`, as the heading names the document;
 * on a card of several it is `3.1 §2 Turn delivery`, and a document's row starts with its number.
 */
export function wikiChatPlanFace(
  change: WikiChatPlanChangeView,
  t: WikiChatTranslate = wikiChatEnglishT,
): { heading: string; rows: WikiChatFaceRow[] } {
  const fields = (names: readonly WikiChatPlanField[]) => listed(names.map((name) => wikiChatPlanFieldText(name, t)), t);
  const several = change.docs.length > 1;
  const named = (doc: string, n: number, title: string) => `${several ? `${doc} ` : ''}§${n} ${title}`;
  const rows: WikiChatFaceRow[] = [];
  if (change.moves.length > 0) {
    rows.push({
      label: t('wiki.chatCardPlanMoves'),
      value: change.moves.map((move) => {
        const into = change.docs.find((doc) => doc.slug === move.to.doc)?.added
          ? t('wiki.chatCardPlanNewDocRef', { doc: move.to.number })
          : move.to.number;
        const moved = t('wiki.chatCardPlanMove', { section: `${move.from.number} §${move.from.section} ${move.title}`, doc: into });
        return move.fields.length > 0 ? t('wiki.chatCardPlanSectionFields', { section: moved, fields: fields(move.fields) }) : moved;
      }).join(' · '),
    });
  }
  for (const doc of change.docs) {
    const lead = several ? `${doc.number} · ` : '';
    const section = (one: WikiChatPlanSectionChange) => named(doc.number, one.number, one.title);
    if (doc.added) {
      rows.push({
        label: t('wiki.chatCardPlanDocument'),
        value: lead + t(doc.category.opens ? 'wiki.chatCardPlanNewCategory' : 'wiki.chatCardPlanNewDoc', { category: doc.category.title }),
      });
    } else if (doc.fields.length > 0) {
      rows.push({ label: t('wiki.chatCardPlanDocument'), value: lead + t('wiki.chatCardPlanDocFields', { fields: fields(doc.fields) }) });
    }
    const of = (edit: WikiChatPlanSectionChange['edit']) => doc.sections.filter((one) => one.edit === edit);
    if (of('added').length > 0) rows.push({ label: t('wiki.chatCardPlanAdds'), value: of('added').map(section).join(' · ') });
    if (of('changed').length > 0) {
      rows.push({
        label: t('wiki.chatCardPlanChanges'),
        value: of('changed').map((one) => t('wiki.chatCardPlanSectionFields', { section: section(one), fields: fields(one.fields) })).join(' · '),
      });
    }
    if (of('removed').length > 0) rows.push({ label: t('wiki.chatCardPlanRemoves'), value: of('removed').map(section).join(' · ') });
    for (const one of doc.sections) {
      if (one.covers !== null && one.edit !== 'removed') {
        rows.push({ label: t('wiki.chatCardPlanCovers'), value: t('wiki.chatCardPlanSectionCovers', { section: section(one), covers: one.covers }) });
      }
    }
    // A section moved into this document whose covers the move changes: where a requirement for it goes now.
    for (const move of change.moves) {
      if (move.to.doc === doc.slug && move.covers !== null) {
        rows.push({ label: t('wiki.chatCardPlanCovers'), value: t('wiki.chatCardPlanSectionCovers', { section: named(doc.number, move.to.section, move.title), covers: move.covers }) });
      }
    }
  }
  return { heading: change.docs.map((doc) => `${doc.number} ${doc.title}`).join(' · '), rows };
}

/** One link of a card's Rewrites row: what it says, and the section it opens beside the chat. */
export interface WikiChatRewriteLink {
  label: string;
  doc: string;
  key: string;
}

/**
 * A card's Rewrites row (board 42 ② ③ ④): a link each section — `3.1 §3` — save a plan card whose rebuild spans more than
 * one document, which links each document once by its number — board 42 ③'s `3.1 · 3.5` — opening its first section: a
 * split writes its new document whole. The order is the card's (`rewrites`).
 */
export function wikiChatRewriteLinks(kind: WikiChatDraftKind, rewrites: readonly WikiChatDraftSectionView[]): WikiChatRewriteLink[] {
  const docs = [...new Set(rewrites.map((section) => section.doc))];
  if (kind !== 'plan' || docs.length < 2) return rewrites.map((section) => ({ label: section.where, doc: section.doc, key: section.key }));
  return docs.map((doc) => {
    const first = rewrites.find((section) => section.doc === doc)!;
    const at = first.where.lastIndexOf(' §');
    return { label: at > 0 ? first.where.slice(0, at) : first.where, doc, key: first.key };
  });
}

/** One op of a drafting call's answer in a chat (contract `agentSurface.chat.propose`): drafted, or why not. */
export type WikiChatDraftOpOutcome =
  | { seq: number; status: 'draft'; entryId: string | null; similar?: WikiSimilar[] }
  | {
      seq: number;
      status: 'conflict';
      entryId: string;
      baseRevision: number;
      currentRevision: number;
      current: Record<string, unknown>;
      diff: string;
    }
  | { seq: number; status: 'refused'; reasons: WikiRefusal[] };

/** What wiki_propose answers in a chat (contract `agentSurface.chat.propose`); a request none of whose ops passed answers as ever. */
export interface WikiChatProposeAnswer {
  status: 'draft';
  /** Null for a dry run, which makes nothing. */
  draftId: string | null;
  replayed: boolean;
  dryRun?: true;
  ops: WikiChatDraftOpOutcome[];
  similar: WikiSimilar[];
  rewrites: WikiChatDraftSectionView[];
  /** WIKI_PRIVATE_SOURCE_NOTICE, when the chat is private in a team. */
  notice?: string;
}

/** What wiki_draft answers (contract `agentSurface.chat.draft.returns`). */
export interface WikiChatDraftToolAnswer {
  status: 'draft';
  draftId: string;
  kind: WikiChatDraftKind;
  replayed: boolean;
  rewrites: WikiChatDraftSectionView[];
  /**
   * The card as it stood when drafted (design §7.2, option A): `rewritten` for a rewrite card queued without a press,
   * `draft` for every other.
   */
  state: 'draft' | 'rewritten';
  /** Why a rewrite card stayed a draft though it was inside option A's other bounds; null otherwise. */
  held: WikiChatRewriteHeld | null;
}

// ── The round button ─────────────────────────────────────────────────────────────────────────────

/** One chat of a space, as the button counts it. */
export interface WikiChatFabChat {
  /** One of OPEN_SESSION_STATUSES, not in Trash. */
  open: boolean;
  /** A turn is queued or running (PENDING or RUNNING). */
  turnActive: boolean;
  /** Approvals and questions the session waits on the owner for, as the session list counts them. */
  approvals: number;
  cards: readonly WikiChatCard[];
}

/** The three counts the chats read serves for a space (contract `chat.fab.counts`). */
export interface WikiChatFabCounts {
  needsYou: number;
  working: boolean;
  updated: number;
}

export function wikiChatFabCounts(chats: readonly WikiChatFabChat[]): WikiChatFabCounts {
  let needsYou = 0;
  let working = false;
  let updated = 0;
  for (const chat of chats) {
    if (chat.open) {
      needsYou += chat.approvals;
      if (chat.turnActive) working = true;
    }
    for (const card of chat.cards) {
      if (wikiChatCardNeedsYou(card)) needsYou += 1;
      if ((card.state !== 'applied' && card.state !== 'rewritten') || !card.rewrite) continue;
      if (card.rewrite.result === 'rewriting') working = true;
      if (card.rewrite.result === 'updated' && !card.rewrite.seen) updated += 1;
    }
  }
  return { needsYou, working, updated };
}

/** The button's look and its hover text (design §3): needs you, then working, then updated, then idle. */
export function wikiChatFabState(
  counts: WikiChatFabCounts,
  t: WikiChatTranslate = wikiChatEnglishT,
): { state: WikiChatFabState; label: string } {
  if (counts.needsYou > 0) {
    return { state: 'needs_you', label: t('wiki.chatFabNeedsYou', { count: counts.needsYou }) };
  }
  if (counts.working) return { state: 'working', label: t('wiki.chatFabWorking') };
  if (counts.updated > 0) return { state: 'updated', label: t('wiki.chatFabUpdated') };
  return { state: 'idle', label: t('wiki.chatFabIdle') };
}

/** The Activity banner for W's chat part, one line however many (contract `chat.waiting.banner`). */
export function wikiChatWaitingBanner(n: number, t: WikiChatTranslate = wikiChatEnglishT): string | null {
  if (n <= 0) return null;
  return t('wiki.chatWaitingBanner', { count: n });
}

// ── Where, and the result line ───────────────────────────────────────────────────────────────────

/** "3.1 §3": the document's number and the section's, as the docs read numbers them. */
export function wikiChatWhere(doc: string, section: number | string): string {
  return `${doc} §${section}`;
}

/** "A", "A and B", "A, B and C". */
function listed(items: readonly string[], t: WikiChatTranslate = wikiChatEnglishT): string {
  if (items.length <= 1) return items.join('');
  return t('wiki.listJoinAnd', { head: items.slice(0, -1).join(', '), tail: items[items.length - 1]! });
}

/** The line under an applied card (design §8.3, board 42 ③④). */
export function wikiChatResultLine(rewrite: WikiChatCardRewrite, t: WikiChatTranslate = wikiChatEnglishT): string {
  const where = listed(rewrite.sections.map((s) => s.where), t);
  switch (rewrite.result) {
    case 'rewriting':
      return rewrite.sha
        ? t('wiki.chatResultRewritingFrom', { where, sha: rewrite.sha.slice(0, 7) })
        : t('wiki.chatResultRewriting', { where });
    case 'waiting':
      return t('wiki.chatResultWaiting', { reason: rewrite.reason ? wikiChatWaitingReasonText(rewrite.reason, t) : '' });
    case 'failed':
      return t('wiki.chatResultFailed');
    default: {
      const parts = rewrite.sections.map((s) => {
        if (s.result === 'updated') {
          return t('wiki.chatResultSentences', { where: s.where, count: s.changed ?? 0 });
        }
        if (s.result === 'gone') return t('wiki.chatResultGone', { where: s.where });
        return t('wiki.chatResultSame', { where: s.where });
      });
      const lead = rewrite.sections.some((s) => s.result === 'updated') ? [t('wiki.chatResultUpdatedLead')] : [];
      return [...lead, ...parts].join(' · ');
    }
  }
}

// ── The follow job ───────────────────────────────────────────────────────────────────────────────

/** What a follow job's waiting reason is read from (contract `docs.follow.waiting`). */
export interface WikiDocsFollowFacts {
  state: 'queued' | 'running' | 'waiting';
  waitingFor: 'repo' | 'model' | null;
  /** The kind of a job of the same space that writes documents and runs now, if any. */
  writerRunning: WikiJobKind | 'docs_follow' | null;
  model: WikiSystemModelReadState;
  repo: WikiRepoLook;
}

const MODEL_REASON: Partial<Record<WikiSystemModelReadState, WikiDocsFollowWaiting>> = {
  worker_not_running: 'worker_not_running',
  unconfigured: 'model_unconfigured',
  auth_failed: 'model_auth_failed',
  down: 'model_down',
};

const REPO_REASON: Partial<Record<WikiRepoLook, WikiDocsFollowWaiting>> = {
  no_workspace: 'no_workspace',
  runner_missing: 'runner_missing',
  runner_offline: 'runner_offline',
  runner_upgrade: 'runner_upgrade',
};

const WRITER_REASON: Record<string, WikiDocsFollowWaiting> = {
  maintain: 'maintenance_running',
  docs_build: 'build_running',
  plan_draft: 'plan_running',
  plan_revise: 'plan_running',
  docs_follow: 'rewrite_running',
};

/**
 * Why a follow job waits, or null while it is merely in line or running: a queued one first for a job of its
 * space that writes documents, then for the System model, then for the runner its repository is read through;
 * a parked one for what it is parked on.
 */
export function wikiDocsFollowWaiting(facts: WikiDocsFollowFacts): WikiDocsFollowWaiting | null {
  if (facts.state === 'running') return null;
  if (facts.state === 'waiting') {
    if (facts.waitingFor === 'model') return MODEL_REASON[facts.model] ?? 'model_down';
    return REPO_REASON[facts.repo] ?? 'runner_offline';
  }
  if (facts.writerRunning && WRITER_REASON[facts.writerRunning]) return WRITER_REASON[facts.writerRunning]!;
  return MODEL_REASON[facts.model] ?? REPO_REASON[facts.repo] ?? null;
}

/**
 * A fact a follow job carries (contract `docs.follow.triggers`): a chat's press, with the card's sections and the
 * entries it wrote; or a change that reached main — a session's merge, or a landing line's — with the range of
 * commits it put there. A job carries every fact that joined it while it was queued (`docs.follow.queue`).
 */
export type WikiDocsFollowFact =
  | {
    kind: 'press';
    /** The card pressed (`wiki_chat_draft`) and the chat it was drafted in (its session). */
    draftId: string;
    chatId: string;
    /** The chat's title, as the version a written section keeps names it: `after chat <title>`. */
    title: string;
    /** The card's Rewrites, written whatever their fingerprint. */
    sections: WikiChatSectionRef[];
    /** The entries the card wrote, handed to each of its sections with their live sources. */
    entryIds: string[];
    at: string;
    /**
     * Queued without a press (contract `chat.drafts.auto`, design §7.2 option A): the chat's turns are no material for
     * its sections, since nothing the owner pressed published them. Absent on a press.
     */
    auto?: true;
  }
  | {
    kind: 'merge' | 'landing';
    /** The session_merge_receipt that recorded it. */
    receiptId: string;
    /** The session's title for a merge, the task's or project's for a landing: `after <title> merged` / `landed`. */
    title: string;
    /** main before it and the commit it put there: the files the range changed are what it touched. */
    from: string;
    sha: string;
    /** The merge was a chat's (`priorities.chatMerge`). */
    chat: boolean;
    at: string;
  };

/** A follow job's input: the facts it carries, in the order they came. */
export interface WikiDocsFollowInput {
  facts: WikiDocsFollowFact[];
}

/** What became of a section a follow job took up (contract `docs.follow.outcomes`). */
export const WIKI_DOCS_FOLLOW_OUTCOMES = ['written', 'unchanged', 'gone', 'failed'] as const;
export type WikiDocsFollowOutcome = (typeof WIKI_DOCS_FOLLOW_OUTCOMES)[number];

/** One section of a follow job's report (contract `docs.follow.report`). */
export interface WikiDocsFollowReportSection {
  doc: string;
  key: string;
  outcome: WikiDocsFollowOutcome;
  /** Sentences the write changed against the version it replaced (`wikiDocSentenceDiff`); null when none was kept. */
  changed: number | null;
  /** The version the write kept of what it replaced (`docs.versions`), or null. */
  versionId: string | null;
  /** A press asked for it: written whatever its fingerprint. */
  forced: boolean;
  /** The cards whose press asked for it. */
  draftIds: string[];
  /** Why a failed section was left unwritten. */
  why?: string;
}

/** A follow job's report (contract `docs.follow.report`), on the job's row once it ends. */
export interface WikiDocsFollowReport {
  newDocuments?: string[];
  kind: 'docs_follow';
  /** The origin/main commit it wrote from; '' when it read none. */
  sha: string;
  sections: WikiDocsFollowReportSection[];
  /** The sections merges and landings asked for that the day's budget left for the next maintenance run. */
  left: number;
  usage: { inputTokens: number; outputTokens: number; calls: number };
}

/**
 * How one of a card's sections came out once its follow job ended (contract `chat.drafts.results`): written with a
 * sentence changed — or written for the first time, with nothing before it to compare — is updated, written with none
 * changed is same; a section left as it was reads the same too; gone and failed are themselves.
 */
export function wikiDocsFollowSectionResult(section: Pick<WikiDocsFollowReportSection, 'outcome' | 'changed'>): 'updated' | 'same' | 'failed' | 'gone' {
  if (section.outcome === 'failed' || section.outcome === 'gone') return section.outcome;
  if (section.outcome === 'written' && section.changed !== 0) return 'updated';
  return 'same';
}

/** A card's result over its sections (contract `chat.drafts.results`): the first of failed, same, updated and gone one of them is. */
export function wikiDocsFollowCardResult(results: ReadonlyArray<'updated' | 'same' | 'failed' | 'gone'>): 'updated' | 'same' | 'failed' | 'gone' {
  for (const result of ['failed', 'same', 'updated', 'gone'] as const) if (results.includes(result)) return result;
  return 'gone';
}

/**
 * Whether two jobs of one space may run at once (contract `jobs.onePerSpace`, design §8.5): only a follow job
 * beside one that writes no document. Every other pair waits, as every pair did before the follow job.
 */
export function wikiJobsMayOverlap(a: string, b: string): boolean {
  const alongside: readonly string[] = WIKI_DOCS_FOLLOW.alongside;
  return (a === WIKI_DOCS_FOLLOW.kind && alongside.includes(b)) || (b === WIKI_DOCS_FOLLOW.kind && alongside.includes(a));
}

/** A section of the confirmed plan, named as the docs read names it. */
export interface WikiChatSectionRef {
  doc: string;
  key: string;
}

/** What a card's Rewrites are worked out from when it is drafted (contract `chat.drafts.rewrites`). */
export interface WikiChatRewritesInput {
  /** The written sections of the confirmed plan, in the plan's order. Nothing else is rewritten. */
  plan: readonly WikiChatSectionRef[];
  /** The sections the chat's owner turns attached (page and selection), newest first. */
  attached: readonly WikiChatSectionRef[];
  /** The sections holding a sentence with a footnote that came through an entry the draft changes (via_entry_id). */
  cited: readonly WikiChatSectionRef[];
  /** The sections a new entry of the draft fits (docs.affected.fit), each with its score. */
  fit: ReadonlyArray<WikiChatSectionRef & { score: number }>;
}

/** Attached first, then cited in the plan's order, then fit by score and the plan's order; at most rules.rewritesMax. */
export function wikiChatRewrites(input: WikiChatRewritesInput): WikiChatSectionRef[] {
  const id = (s: WikiChatSectionRef) => `${s.doc}\u0000${s.key}`;
  const order = new Map(input.plan.map((s, i) => [id(s), i]));
  const out: WikiChatSectionRef[] = [];
  const taken = new Set<string>();
  const take = (s: WikiChatSectionRef) => {
    if (out.length >= WIKI_CHAT_RULES.rewritesMax || taken.has(id(s)) || !order.has(id(s))) return;
    taken.add(id(s));
    out.push({ doc: s.doc, key: s.key });
  };
  input.attached.forEach(take);
  [...input.cited].sort((a, b) => order.get(id(a))! - order.get(id(b))!).forEach(take);
  [...input.fit]
    .filter((s) => s.score > 0 && order.has(id(s)))
    .sort((a, b) => b.score - a.score || order.get(id(a))! - order.get(id(b))!)
    .forEach(take);
  return out;
}

// ── Versions: the sentence-level comparison ──────────────────────────────────────────────────────

export interface WikiDocSentenceRow {
  op: 'same' | 'removed' | 'added';
  text: string;
}

/**
 * A section's sentences before and after one write, sentence by sentence (contract `docs.versions.compare`):
 * the longest common subsequence of the two, compared by text with surrounding whitespace trimmed and inner runs
 * of it read as one space; where two orders are equally long, the removal goes first. `changed` counts each run
 * of removed and added sentences as the larger of the two, so one sentence rewritten is one change.
 */
export function wikiDocSentenceDiff(before: readonly string[], after: readonly string[]): { rows: WikiDocSentenceRow[]; changed: number } {
  const norm = (text: string) => text.trim().replace(/\s+/gu, ' ');
  const a = before.map(norm);
  const b = after.map(norm);
  const lcs: number[][] = Array.from({ length: a.length + 1 }, () => new Array<number>(b.length + 1).fill(0));
  for (let i = a.length - 1; i >= 0; i -= 1) {
    for (let j = b.length - 1; j >= 0; j -= 1) {
      lcs[i]![j] = a[i] === b[j] ? lcs[i + 1]![j + 1]! + 1 : Math.max(lcs[i + 1]![j]!, lcs[i]![j + 1]!);
    }
  }
  const rows: WikiDocSentenceRow[] = [];
  let i = 0;
  let j = 0;
  while (i < a.length || j < b.length) {
    if (i < a.length && j < b.length && a[i] === b[j]) {
      rows.push({ op: 'same', text: a[i]! });
      i += 1;
      j += 1;
    } else if (j >= b.length || (i < a.length && lcs[i + 1]![j]! >= lcs[i]![j + 1]!)) {
      rows.push({ op: 'removed', text: a[i]! });
      i += 1;
    } else {
      rows.push({ op: 'added', text: b[j]! });
      j += 1;
    }
  }
  let changed = 0;
  let removed = 0;
  let added = 0;
  for (const row of [...rows, { op: 'same' as const, text: '' }]) {
    if (row.op === 'removed') removed += 1;
    else if (row.op === 'added') added += 1;
    else {
      changed += Math.max(removed, added);
      removed = 0;
      added = 0;
    }
  }
  return { rows, changed };
}

/** Why a section was written again (contract `docs.versions.reasons`), as a version keeps it. */
export interface WikiDocVersionReason {
  kind: WikiDocVersionReasonKind;
  /** The session's, task's, project's or chat's title, for merge, landing and chat. */
  title?: string;
  /** The commit a merge or landing put on main, for merge and landing. */
  sha?: string;
  /** The plan version a build wrote, for build. */
  planVersion?: number;
}

/** "after maintenance", "after <title> merged" … : the reason as a phrase (lower case, as a row reads it). `restorer` is the
 *  team's word for who restored it, null when that is the reader. */
export function wikiDocVersionReason(reason: WikiDocVersionReason, t: WikiChatTranslate = wikiChatEnglishT, restorer: string | null = null): string {
  switch (reason.kind) {
    case 'maintenance':
      return t('wiki.chatReasonMaintenance');
    case 'build':
      return t('wiki.chatReasonBuild', { version: String(reason.planVersion ?? '') });
    case 'merge':
      return t('wiki.chatReasonMerge', { title: reason.title ?? '' });
    case 'landing':
      return t('wiki.chatReasonLanding', { title: reason.title ?? '' });
    case 'chat':
      return t('wiki.chatReasonChat', { title: reason.title ?? '' });
    case 'restore':
      return restorer ? t('wiki.chatReasonRestoreByMember', { name: restorer }) : t('wiki.chatReasonRestore');
  }
}

/** See changes' heading: the reason with a capital, and the commit when there is one. */
export function wikiDocVersionHeading(reason: WikiDocVersionReason, t: WikiChatTranslate = wikiChatEnglishT, restorer: string | null = null): string {
  const phrase = wikiDocVersionReason(reason, t, restorer);
  const head = phrase.charAt(0).toUpperCase() + phrase.slice(1);
  return reason.sha ? `${head} · ${reason.sha.slice(0, 7)}` : head;
}

/** "1 sentence changed", "3 sentences changed", "reads the same". */
export function wikiDocChanged(changed: number, t: WikiChatTranslate = wikiChatEnglishT): string {
  if (changed === 0) return t('wiki.chatChangesSame');
  return t('wiki.chatChangesSentences', { count: changed });
}

/** One Docs row of Activity's Recently changed (contract `docs.versions.reads.changes`). */
export type WikiDocChange =
  | { kind: 'section'; where: string; reason: WikiDocVersionReason; changed: number }
  | { kind: 'left'; left: number };

export function wikiDocChangeLine(change: WikiDocChange, t: WikiChatTranslate = wikiChatEnglishT): string {
  if (change.kind === 'left') return t('wiki.chatChangesLeft', { count: change.left });
  if (change.reason.kind === 'restore') {
    return t('wiki.chatChangesRestored', { where: change.where, changed: wikiDocChanged(change.changed, t) });
  }
  return t('wiki.chatChangesRewritten', {
    where: change.where,
    reason: wikiDocVersionReason(change.reason, t),
    changed: wikiDocChanged(change.changed, t),
  });
}

// ── Notes ────────────────────────────────────────────────────────────────────────────────────────

/** A chat note's attributes, as its block's opening tag carries them (contract `chat.notes`). */
export type WikiChatNote =
  | { kind: 'chat' }
  | { kind: 'contents' }
  | { kind: 'page'; of: 'doc'; doc: string; section: number | string }
  | { kind: 'page'; of: 'entry'; title: string }
  | { kind: 'page'; of: 'plan'; doc: string; section?: number | string }
  | { kind: 'selection'; doc: string; section: number | string; toSection?: number | string; sentences: number; sources: number }
  | { kind: 'drafts'; applied: number; edited: number; discarded: number; undone: number; rewritten: number; settled: number };

/**
 * The counts `<orbit_wiki_drafts>` carries, in its tag's order (contract `chat.notes.drafts`): the owner's presses; the
 * rewrite cards written without a press; and the cards told before whose rewrite has finished since.
 */
export const WIKI_CHAT_DRAFTS_NOTE_COUNTS = ['applied', 'edited', 'discarded', 'undone', 'rewritten', 'settled'] as const;

/** What the "Orbit attached:" line names a chat note (board 42 ②: "Wiki selection · 3.1 §3 · 1 sentence · 2 sources"). */
export function wikiChatNoteLabel(note: WikiChatNote, t: WikiChatTranslate = wikiChatEnglishT): string {
  switch (note.kind) {
    case 'chat':
      return t('wiki.chatNoteChat');
    case 'contents':
      return t('wiki.chatNoteContents');
    case 'page':
      if (note.of === 'doc') return t('wiki.chatNotePageDoc', { where: wikiChatWhere(note.doc, note.section) });
      if (note.of === 'entry') return t('wiki.chatNotePageEntry', { title: note.title });
      return t('wiki.chatNotePagePlan', { doc: note.section !== undefined ? wikiChatWhere(note.doc, note.section) : note.doc });
    case 'selection': {
      const where = note.toSection !== undefined && String(note.toSection) !== String(note.section)
        ? `${wikiChatWhere(note.doc, note.section)}–§${note.toSection}`
        : wikiChatWhere(note.doc, note.section);
      return t('wiki.chatNoteSelection', {
        where,
        sentences: t('wiki.chatNoteSentences', { count: note.sentences }),
        sources: t('wiki.chatNoteSources', { count: note.sources }),
      });
    }
    case 'drafts': {
      const noteKeys = {
        applied: 'wiki.chatNoteApplied',
        edited: 'wiki.chatNoteEdited',
        discarded: 'wiki.chatNoteDiscarded',
        undone: 'wiki.chatNoteUndone',
        rewritten: 'wiki.chatNoteRewritten',
        settled: 'wiki.chatNoteSettled',
      } as const;
      const counts = WIKI_CHAT_DRAFTS_NOTE_COUNTS
        .filter((key) => note[key] > 0)
        .map((key) => t(noteKeys[key], { n: String(note[key]) }));
      return t('wiki.chatNoteDrafts', { counts: counts.join(', ') });
    }
  }
}

/** `"` `&` `<` `>` as an opening tag's attribute value carries them (wikiChatNoteAttribute / parseWikiChatNoteTag). */
const ATTRIBUTE_ESCAPES: Record<string, string> = { '&': '&amp;', '"': '&quot;', '<': '&lt;', '>': '&gt;' };

/** One attribute of a chat note's opening tag, its value escaped so a title holding a quote stays one value. */
export function wikiChatNoteAttribute(name: string, value: string | number): string {
  return `${name}="${String(value).replace(/[&"<>]/gu, (ch) => ATTRIBUTE_ESCAPES[ch]!)}"`;
}

/**
 * A chat note read back from its block's opening tag (`<orbit_wiki_selection doc="3.1" section="3" …>`), as a client
 * names it on the "Orbit attached:" line; null for any other block, or one whose tag lacks what its label needs, which
 * a client then names as any block it does not know.
 */
export function parseWikiChatNoteTag(block: string): WikiChatNote | null {
  const head = /^<(orbit_wiki_\w+)((?:\s+[\w-]+="[^"]*")*)\s*>/u.exec(block.trimStart());
  if (!head) return null;
  const attributes = new Map<string, string>();
  for (const [, name, value] of head[2]!.matchAll(/([\w-]+)="([^"]*)"/gu)) {
    attributes.set(name!, value!.replace(/&(amp|quot|lt|gt);/gu, (_, e: string) => ({ amp: '&', quot: '"', lt: '<', gt: '>' })[e]!));
  }
  const text = (name: string) => attributes.get(name);
  // A page or a selection no longer in the plan has no number to give: its slug and key name it instead.
  const doc = text('doc') ?? text('slug');
  const section = text('section') ?? text('key');
  const count = (name: string) => {
    const value = text(name);
    return value !== undefined && /^\d+$/u.test(value) ? Number(value) : null;
  };
  switch (head[1]) {
    case WIKI_CHAT_NOTE_TAGS.chat:
      return { kind: 'chat' };
    case WIKI_CHAT_NOTE_TAGS.contents:
      return { kind: 'contents' };
    case WIKI_CHAT_NOTE_TAGS.page: {
      const of = text('of');
      if (of === 'doc' && doc && section) return { kind: 'page', of, doc, section };
      if (of === 'entry' && (text('title') ?? text('entry')) !== undefined) return { kind: 'page', of, title: (text('title') ?? text('entry'))! };
      if (of === 'plan' && doc) return { kind: 'page', of, doc, ...(section ? { section } : {}) };
      return null;
    }
    case WIKI_CHAT_NOTE_TAGS.selection: {
      const sentences = count('sentences');
      const sources = count('sources');
      if (!doc || !section || sentences === null || sources === null) return null;
      return {
        kind: 'selection',
        doc,
        section,
        ...(text('to') ? { toSection: text('to')! } : {}),
        sentences,
        sources,
      };
    }
    case WIKI_CHAT_NOTE_TAGS.drafts: {
      const [applied, edited, discarded, undone, rewritten, settled] = WIKI_CHAT_DRAFTS_NOTE_COUNTS.map((key) => count(key) ?? 0);
      return { kind: 'drafts', applied: applied!, edited: edited!, discarded: discarded!, undone: undone!, rewritten: rewritten!, settled: settled! };
    }
    default:
      return null;
  }
}

// ── The chats of a space, as the user door serves them ───────────────────────────────────────────

/** A workspace a space's chats may run in (contract `chat.list.choices`), or the remembered one (`chat.list.workspace`). */
export interface WikiChatWorkspace {
  id: string;
  name: string;
  /** Its machine, as Wiki settings' Workspaces card names it; null when it has none. */
  runner: string | null;
  /** By the runners list's own rule: not signed off, and heard from within the offline window. */
  online: boolean;
}

/** One chat of a space (contract `chat.list.chats`). */
export interface WikiChatRow {
  sessionId: string;
  title: string;
  status: string;
  /** One of OPEN_SESSION_STATUSES and not in Trash. */
  open: boolean;
  /** In the session list's Completed (its completedAt is set): the panel's history files it there (board 45 ④). */
  completed: boolean;
  /** A turn of it is queued or running, as fab.counts reads `working`. */
  working: boolean;
  createdAt: string;
  updatedAt: string;
  /** When it was last spoken in (its last turn), else when it was made: what the list is ordered by. */
  lastActiveAt: string;
  /** How many cards it holds. */
  drafts: number;
  /** How many of the button's `needsYou` are this chat's. */
  needsYou: number;
}

/** `GET /api/wiki/spaces/:id/chats` (contract `chat.list`). */
export interface WikiChatList {
  spaceId: string;
  /** The remembered workspace as it stands now, or null when none is remembered. */
  workspace: (WikiChatWorkspace & { eligible: boolean }) | null;
  choices: WikiChatWorkspace[];
  fab: WikiChatFabCounts;
  chats: WikiChatRow[];
  /** More chats match past this page: the next page starts at `offset` + rules.chatsListed. */
  more: boolean;
}

/** Which page of a space's chats a read asks for (contract `chat.list.page`): `?q=` and `?offset=`. */
export interface WikiChatListPage {
  /** Words a chat's title holds, matched without case; blank matches every chat. */
  q?: string;
  /** How many matching chats to pass over, a whole number from 0. */
  offset?: number;
}

/** The longest `q` a read takes (contract `chat.list.page`). */
export const WIKI_CHAT_LIST_QUERY_MAX = 200;

/**
 * One page of a space's chats (contract `chat.list.page`, board 45 ④): the chats whose title holds `q`, the one last
 * spoken in first (ties by the newer id), `offset` passed over, at most rules.chatsListed, and whether more match.
 */
export function wikiChatListPage(rows: readonly WikiChatRow[], page: WikiChatListPage = {}): { chats: WikiChatRow[]; more: boolean } {
  const q = (page.q ?? '').trim().toLocaleLowerCase();
  const offset = page.offset ?? 0;
  const matched = rows
    .filter((row) => q === '' || row.title.toLocaleLowerCase().includes(q))
    .sort((a, b) => (a.lastActiveAt === b.lastActiveAt ? (a.sessionId < b.sessionId ? 1 : a.sessionId > b.sessionId ? -1 : 0) : a.lastActiveAt < b.lastActiveAt ? 1 : -1));
  const end = offset + WIKI_CHAT_RULES.chatsListed;
  return { chats: matched.slice(offset, end), more: matched.length > end };
}

/** `POST /api/wiki/spaces/:id/chats` (contract `chat.create.body`). */
export interface WikiChatCreateBody {
  workspaceId?: string;
  assignedRunnerId?: string;
  content: string;
  clientTurnId: string;
  wikiContext?: WikiChatContext;
  /** The first message's pictures and files (board 43): uploads of the owner's that no session has used yet. */
  attachmentIds?: string[];
  engine?: string;
  model?: string;
  permissionMode?: string;
  effort?: string;
  fastMode?: boolean;
}

/** What creating a chat answers (contract `chat.create.answer`). */
export interface WikiChatCreateAnswer {
  sessionId: string;
  chat: WikiChatRow;
}

// ── The page and the selection a message carries ─────────────────────────────────────────────────

/** What a chat message may attach (contract `chat.notes.wikiContext`): the page, a selection, either or both. */
export interface WikiChatContext {
  page?:
    | { kind: 'doc'; docSlug: string; sectionKey: string }
    | { kind: 'entry'; entryId: string }
    | { kind: 'plan'; docSlug: string; sectionKey?: string };
  selection?: { docSlug: string; sectionKey: string; sentenceIds: string[] };
}

const PAGE_KEYS: Record<string, readonly string[]> = {
  doc: ['kind', 'docSlug', 'sectionKey'],
  entry: ['kind', 'entryId'],
  plan: ['kind', 'docSlug'],
};

/** What a page of a kind may carry besides: a plan page the section it shows (C12). */
const PAGE_OPTIONAL_KEYS: Record<string, readonly string[]> = { doc: [], entry: [], plan: ['sectionKey'] };

/**
 * The paths of what is wrong with a message's wikiContext, as validateWikiSources names them: an unknown key, a
 * page of no known kind, a missing or empty string, and a selection of no sentence, of a sentence twice, or of
 * more than rules.selectionSentencesMax. Empty when it holds.
 */
export function wikiChatContextErrors(value: unknown): string[] {
  const errors: string[] = [];
  const isObject = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);
  const text = (v: unknown) => typeof v === 'string' && v.trim().length > 0;
  if (!isObject(value)) return ['wikiContext'];
  for (const key of Object.keys(value)) if (key !== 'page' && key !== 'selection') errors.push(`wikiContext.${key}`);
  if (value.page !== undefined) {
    const page = value.page;
    if (!isObject(page) || typeof page.kind !== 'string' || !PAGE_KEYS[page.kind]) {
      errors.push('wikiContext.page.kind');
    } else {
      const keys = PAGE_KEYS[page.kind]!;
      const optional = PAGE_OPTIONAL_KEYS[page.kind]!;
      for (const key of Object.keys(page)) if (!keys.includes(key) && !optional.includes(key)) errors.push(`wikiContext.page.${key}`);
      for (const key of keys.filter((k) => k !== 'kind')) if (!text(page[key])) errors.push(`wikiContext.page.${key}`);
      for (const key of optional) if (page[key] !== undefined && !text(page[key])) errors.push(`wikiContext.page.${key}`);
    }
  }
  if (value.selection !== undefined) {
    const selection = value.selection;
    if (!isObject(selection)) {
      errors.push('wikiContext.selection');
    } else {
      for (const key of Object.keys(selection)) {
        if (!['docSlug', 'sectionKey', 'sentenceIds'].includes(key)) errors.push(`wikiContext.selection.${key}`);
      }
      for (const key of ['docSlug', 'sectionKey']) if (!text(selection[key])) errors.push(`wikiContext.selection.${key}`);
      const ids = selection.sentenceIds;
      if (
        !Array.isArray(ids) || ids.length === 0 || ids.length > WIKI_CHAT_RULES.selectionSentencesMax
        || !ids.every(text) || new Set(ids).size !== ids.length
      ) {
        errors.push('wikiContext.selection.sentenceIds');
      }
    }
  }
  return errors;
}
