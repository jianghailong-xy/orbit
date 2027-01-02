import { t } from './i18n/generated/en.js';
import type { SessionPhaseFields } from './session-phase.js';
import type { SessionFailureFields } from './sessionFailureReason.js';

// The help center's article library (docs/help, design: docs/mocks/help-center board 03 "how it reaches clients"):
// the categories, an article's front matter, and the answers of the apiserver's three help doors —
// GET /api/help, GET /api/help/articles/:slug and GET /api/help/search?q=. The library ships with the apiserver,
// so a client reads the help of the server it talks to.

/** The nine categories, in the order the help center lists them (board 03), each with its English name. */
export const HELP_CATEGORIES = [
  { slug: 'get-started', title: 'Get started' },
  { slug: 'workspaces-and-sessions', title: 'Workspaces & sessions' },
  { slug: 'projects-and-tasks', title: 'Projects & tasks' },
  { slug: 'wiki', title: 'Wiki' },
  { slug: 'machines-and-engines', title: 'Machines & engines' },
  { slug: 'models-keys-and-accounts', title: 'Models, keys & accounts' },
  { slug: 'phone-and-desktop-apps', title: 'Phone & desktop apps' },
  { slug: 'integrations-and-api', title: 'Integrations & API' },
  { slug: 'admin-and-self-hosting', title: 'Admin & self-hosting' },
] as const;
export type HelpCategorySlug = (typeof HELP_CATEGORIES)[number]['slug'];

/** The category only administrators are shown: absent from a non-admin's index and search, its articles a 404. */
export const HELP_ADMIN_CATEGORY: HelpCategorySlug = 'admin-and-self-hosting';

export const HELP_PLATFORMS = ['web', 'macos', 'ios', 'android'] as const;
export type HelpPlatform = (typeof HELP_PLATFORMS)[number];

/**
 * The languages the help library is read in. English is the library's source, docs/help/<category>/<slug>.md; every
 * other language ships as a translated copy beside it, docs/help/<language>/<category>/<slug>.md. A code is the one
 * Settings › Translation uses (TRANSLATION_LANGUAGES), so an account's "Your language" can choose the help it reads.
 * A language a server does not ship falls back to English article by article.
 */
export const HELP_LANGUAGES = [
  { code: 'en', name: 'English' },
  { code: 'zh-Hans', name: '简体中文' },
] as const;
export type HelpLanguage = (typeof HELP_LANGUAGES)[number]['code'];

/** The language an article is read in when the reader has chosen none: the library's own. */
export const DEFAULT_HELP_LANGUAGE: HelpLanguage = 'en';

export function isHelpLanguage(value: unknown): value is HelpLanguage {
  return typeof value === 'string' && (HELP_LANGUAGES as readonly { code: string }[]).some((l) => l.code === value);
}

export interface HelpCategory {
  slug: HelpCategorySlug;
  title: string;
}

/** An article's front matter, and its slug (the file's name: docs/help/<category>/<slug>.md). */
export interface HelpArticleMeta {
  slug: string;
  title: string;
  summary: string;
  category: HelpCategorySlug;
  /** The app routes the article is about, such as `/settings/machines/:id`: the drawer's "For this page". */
  routes: string[];
  /** The error slugs, such as `runner.offline`, whose cards link to this article. */
  errors: string[];
  platforms: HelpPlatform[];
  /** Listed under Common problems. */
  common: boolean;
  /** `YYYY-MM-DD`. */
  updated: string;
}

/** GET /api/help: the categories the caller may see, and every one of their articles' front matter (no bodies). */
export interface HelpIndex {
  categories: HelpCategory[];
  articles: HelpArticleMeta[];
}

/** GET /api/help/articles/:slug: the front matter and the Markdown body (after the front matter). */
export interface HelpArticle extends HelpArticleMeta {
  body: string;
}

/** Where a match is, in UTF-16 code units of the text it is in. */
export interface HelpMatch {
  start: number;
  length: number;
}

/** One search result. */
export interface HelpSearchHit {
  slug: string;
  title: string;
  category: HelpCategorySlug;
  /** The query's words in the title, for highlighting it. */
  titleMatches: HelpMatch[];
  /** A short plain-text passage around the first match in the body (else the summary), and the matches in it. */
  snippet: { text: string; matches: HelpMatch[] };
}

/** GET /api/help/search?q=: articles holding every word of the query, title hits first. */
export interface HelpSearchResult {
  query: string;
  hits: HelpSearchHit[];
}

// ── Ask (docs/mocks/help-center board 02 §1–§4) ─────────────────────────────────────────────────────────────────
// An Ask is a conversation answered by the server on its own DeepSeek key (apiserver help/help-ask.ts, migration
// 1668): the person only sends questions. The answer draws on the help articles and on what the account reads say
// (machines, sessions, tasks, quota), and changes nothing. Asks are listed under /help → Your questions.
//
// Asks made before 1668 were sessions marked by `session.help_ask` (migration 0850) on one of the person's machines;
// the constants below the next line still describe those, as the runner starts them.

/** The runner capability that says it starts a session-based Ask read-only (runner-go help_ask.go). */
export const HELP_ASK_V1 = 'help-ask/v1';

/**
 * The account state an Ask may read: the server reads it for a DeepSeek Ask, and a session-based one read it through
 * one runner door each (GET /runner/help-ask/<name>). Machine status and heartbeat, session status, task status,
 * account quota.
 */
export const HELP_ASK_READS = ['machines', 'sessions', 'tasks', 'quota'] as const;
export type HelpAskRead = (typeof HELP_ASK_READS)[number];

/** The page the question was asked from (board 02 ① ③): its route, what the chip calls it, and the errors it shows. */
export interface HelpAskPage {
  route: string;
  label: string;
  errors: string[];
}

export const HELP_ASK_GUIDE_FLOWS = ['personal', 'team'] as const;
export type HelpAskGuideFlow = (typeof HELP_ASK_GUIDE_FLOWS)[number];

export const HELP_ASK_GUIDE_STEPS = ['model', 'workspace', 'invite', 'share', 'done'] as const;
export type HelpAskGuideStep = (typeof HELP_ASK_GUIDE_STEPS)[number];

/** Which onboarding flow and step the person currently has open when asking from /guide or /get-started. */
export interface HelpAskGuideContext {
  flow: HelpAskGuideFlow;
  step: HelpAskGuideStep;
}

/** What a session-based Ask's `session.help_ask` holds. `page` is null when the person took the page chip off. */
export interface HelpAskMarker {
  page: HelpAskPage | null;
}

// Use articles available to members even when an admin article also matches.
export const ERROR_ARTICLE = {
  'runner.offline': 'machine-offline',
  'runner.enrollment-failed': 'add-a-machine',
  'runner.outdated': 'add-a-machine',
  'engine.not-installed': 'install-or-update-an-engine',
  'engine.signed-out': 'install-or-update-an-engine',
  'provider.key-invalid': 'api-keys',
  'token.invalid': 'access-tokens',
  'account.quota-exhausted': 'account-out-of-quota',
  'session.waiting-to-resume': 'sessions-that-pause-and-resume',
  'landing.conflict': 'when-a-merge-fails',
  'landing.checks-failed': 'when-a-merge-fails',
  'landing.error': 'when-a-merge-fails',
} as const;

export const GUIDE_OBJECT_KINDS = ['session', 'machine', 'engine', 'account', 'candidate', 'token', 'enrollment'] as const;
export interface GuideFailure {
  objectKind: (typeof GUIDE_OBJECT_KINDS)[number];
  objectId: string | null;
  failureKind: keyof typeof ERROR_ARTICLE | import('./runFailureKind').RunFailureKind | null;
}

export function guideObjectLabel(failure: GuideFailure, translate = t): string {
  const keys = {
    session: 'common.guideObjectSession', machine: 'common.guideObjectMachine', engine: 'common.guideObjectEngine',
    account: 'common.guideObjectAccount', candidate: 'common.guideObjectCandidate', token: 'common.guideObjectToken',
    enrollment: 'common.guideObjectEnrollment',
  } as const;
  return translate(keys[failure.objectKind]) + (failure.objectId ? ' · ' + failure.objectId : '');
}

/** POST /api/help/ask: the first question, and the page it was asked from. */
export interface HelpAskCreateBody {
  content: string;
  page?: HelpAskPage | null;
  /** Present when asked from an embedded onboarding guide (/guide or /get-started). */
  guide?: HelpAskGuideContext | null;
  /** A tagged card supplies its own object. Other entrances derive their origin from the attached page. */
  surface?: 'drawer' | 'article' | 'help-center' | 'failure-card';
  failure?: GuideFailure;
  /** Images to go with the question (POST /attachments), at most HELP_ASK_IMAGES. The model is given them. */
  attachmentIds?: string[];
}

/** How many images one question may carry. */
export const HELP_ASK_IMAGES = 4;

/** POST /api/help/ask/:id/messages: a follow-up. */
export interface HelpAskFollowUpBody {
  content: string;
  attachmentIds?: string[];
  /** Present when following up from an embedded onboarding guide (/guide or /get-started). */
  guide?: HelpAskGuideContext | null;
}

/** Where an Ask stands: the server is waiting on DeepSeek, it answered, or the last question got no answer. */
export type HelpAskStatus = 'working' | 'answered' | 'failed';

/** One message of an Ask, in the order said. An assistant message with `error` is a question that got no answer. */
export interface HelpAskMessage {
  role: 'user' | 'assistant';
  /** Set on answers written after Ask stopped including upstream diagnostics in its context. */
  classifiedContext?: true;
  text: string;
  at: string;
  error?: string;
  /** On a question: the images it carries. */
  attachmentIds?: string[];
  /** On a question asked from an embedded onboarding page: which step was open on screen. */
  guide?: HelpAskGuideContext;
  /** The one action this answer proposes, written by the server (GuideCard). */
  card?: GuideCard;
  /**
   * On a question: it was asked with an access token or on a session's behalf, so its answer proposes no card and
   * carries links and explanations only.
   */
  noCards?: true;
}

/** GET /api/help/ask/:id: one Ask, as the drawer and /help/questions/:id draw it. */
export interface HelpAskConversation {
  failure?: GuideFailure;
  id: string;
  /** The first question. */
  title: string;
  page: HelpAskPage | null;
  status: HelpAskStatus;
  messages: HelpAskMessage[];
  /** While `working`: the answer's Markdown as far as it is written. Absent before its first words. */
  draft?: string;
  createdAt: string;
  /** The machine checks collected in this Ask, oldest first; a discarded one keeps no output. */
  checks: GuideCheck[];
  /** The action cards this Ask filed for the owner's approval, oldest first. */
  actions: GuideActionCard[];
  /** The Send feedback cards this Ask offered, oldest first. */
  feedback: GuideFeedbackCard[];
  /** The replies to a report this Ask drafted, oldest first. */
  replies: GuideReplyCard[];
}

/** `with-admin`: the person pressed Still stuck → Ask your admin, and an admin has the question as a task. */
export type HelpAskOutcome = 'working' | 'answered' | 'failed' | 'with-admin';

/** One row of /help → Your questions (board 02 ④). */
export interface HelpAskRow {
  id: string;
  /** The first question. */
  title: string;
  /** What the page chip called the page it was asked from, or null. */
  origin: string | null;
  outcome: HelpAskOutcome;
  createdAt: string;
  /** The admin this question was sent to (Still stuck → Ask your admin), or null. */
  sentTo: string | null;
}

/** GET /api/help/ask/conversations. */
export interface HelpAskList {
  questions: HelpAskRow[];
}

// ── Still stuck (board 02 ② right frame, side note 5) ───────────────────────────────────────────────────────────

/** Orbit's own repository on GitHub, as `owner/repo`. */
export const ORBIT_RELEASE_REPOSITORY_DEFAULT = 'jianghailong-xy/orbit';

/** POST /api/help/ask/:id/stuck: which way out of Still stuck the person took. */
export interface HelpAskStuckBody {
  choice: 'retry';
}

/** GET /api/help/ask/:id/stuck: what the Still stuck card offers for this Ask. */
export interface HelpAskStuck {
  /** The admin Ask your admin sends to; null when the caller is an admin, or the instance has no other admin. */
  admin: { name: string } | null;
  /** Already sent: to whom, and when. */
  sentToAdmin: { adminName: string; at: string } | null;
}

/** POST /api/help/ask/:id/admin: the conversation, as the person saw it. */
export interface HelpAskAdminBody {
  exchanges: { question: string; answer: string }[];
}

/** POST /api/help/ask/:id/admin's answer: the admin's task. */
export interface HelpAskAdminResult {
  taskId: string;
  adminName: string;
  at: string;
}

// ── Did this help? / Did this answer it? (board 03 decision 3: counts only, no text) ─────────────────────────────

/** What a Yes / No is about: an article (by its slug) or one Ask answer (by `<Ask id>:<message index>`). */
export const HELP_FEEDBACK_KINDS = ['article', 'answer'] as const;
export type HelpFeedbackKind = (typeof HELP_FEEDBACK_KINDS)[number];

/** POST /api/help/feedback: one person's Yes / No on one item. A second vote on the same item replaces the first. */
export interface HelpFeedbackBody {
  kind: HelpFeedbackKind;
  id: string;
  helpful: boolean;
}

/** One article's counts on Admin → Help feedback. */
export interface HelpFeedbackArticle {
  slug: string;
  /** The article's title, or null for a slug the library no longer has. */
  title: string | null;
  category: HelpCategorySlug | null;
  yes: number;
  no: number;
}

/** GET /api/admin/help-feedback: per-article counts, most No first, and the Ask answers' totals. Nothing else. */
export interface HelpFeedbackSummary {
  articles: HelpFeedbackArticle[];
  answers: { yes: number; no: number };
}

// ── The guide's machine checks (docs/guide-in-ask-design.md §4.4, board docs/mocks/guide-in-ask 02 ③) ───────────
// A machine collects a few named, read-only checks, redacts them itself and hands them to the server, which shows them
// to the person; they reach the guide's model only once the person sends them. No check takes a path, and no model
// runs on the machine.

/** What a runner declares when it collects the guide's checks (runner-go guide_probe.go). One that does not is never asked. */
export const GUIDE_PROBE_CAPABILITY = 'guide-probe/v1';

/** The checks, by name. This is the whole list: a runner and the server each refuse any other name. */
export const GUIDE_PROBES = ['runner-log', 'engine', 'workspace'] as const;
export type GuideProbeName = (typeof GUIDE_PROBES)[number];

/** The redaction a runner applies before a check's output leaves it, named in its answer. */
export const GUIDE_PROBE_REDACTION = 'guide-redact/v1';

/** The most checks one collection asks for, the most lines a log check answers with, and the longest line. */
export const GUIDE_PROBE_MAX_ITEMS = 8;
export const GUIDE_PROBE_LOG_LINES = 200;
export const GUIDE_PROBE_LINE_CHARS = 300;

/** One check: its name and, for an engine or a workspace folder, which one. Never a path, a file or a command. */
export interface GuideProbeItem {
  name: GuideProbeName;
  /** `engine`: the engine's id, such as `claude`. */
  engine?: string;
  /** `workspace`: the workspace whose folder on this machine is looked at. */
  workspaceId?: string;
}

/** Control plane → runner, on one heartbeat: the checks one collection asks for. Handed over once. */
export interface GuideProbeCommand {
  /** The collection, echoed back as RunnerGuideProbeResult.id. */
  id: string;
  probes: GuideProbeItem[];
  requestedAt?: string;
}

/** A check's facts: words, numbers and flags, never a file's contents. */
export type GuideProbeFacts = Record<string, string | number | boolean | null>;

/** One check's answer, already redacted on the runner. */
export interface GuideProbeOutput extends GuideProbeItem {
  /** Why the runner did not run it. */
  refused?: string;
  /** `runner-log`: the runner's newest log lines, oldest first. */
  lines?: string[];
  /** `engine` and `workspace`: what the runner found. */
  facts?: GuideProbeFacts;
}

/** Runner → control plane: POST /runner/guide-probe-result. */
export interface RunnerGuideProbeResult {
  id: string;
  outputs: GuideProbeOutput[];
  /** GUIDE_PROBE_REDACTION. An answer that does not name it is not stored. */
  redaction: string;
}

/** One check as the guide's panel lists it: what it is called and what it reads, in the server's words. */
export interface GuideCheckItem extends GuideProbeItem {
  label: string;
  note: string;
  /** Ticked when the offer opens. */
  selected: boolean;
}

/** Why a machine cannot collect checks right now. */
export type GuideCheckUnavailable = 'offline' | 'outdated';

/** The checks the guide offers to collect on one machine. Nothing is collected until the person presses Collect. */
export interface GuideCheckOffer {
  machineId: string;
  machine: string;
  items: GuideCheckItem[];
  unavailable: GuideCheckUnavailable | null;
}

/** POST /api/help/ask/:id/checks: the checks the person chose to collect on one machine. */
export interface GuideCheckCollectBody {
  machineId: string;
  probes: GuideProbeItem[];
}

/**
 * Where a collection stands. `collecting`: the machine has not answered yet. `collected`: the person can read it, and
 * nothing was sent. `sent`: the person sent it to the guide. `discarded`: dropped, its output deleted.
 */
export type GuideCheckState = 'collecting' | 'collected' | 'sent' | 'discarded';

/** One collected check, as the person reads it before sending. */
export interface GuideCheckResult extends GuideProbeOutput {
  label: string;
}

/** One collection of an Ask. */
export interface GuideCheck {
  id: string;
  machineId: string;
  machine: string;
  state: GuideCheckState;
  askedAt: string;
  collectedAt: string | null;
  /** Empty until collected, and again once discarded. */
  results: GuideCheckResult[];
}

// ── The guide's action cards (docs/guide-in-ask-design.md §4.3, board docs/mocks/guide-in-ask 02 ①) ─────────────
// An answer may propose one named action. The model names a kind and an object; the server checks both and writes the
// card. A card that changes anything is an owner request with an Ask origin, carried out only when the owner approves
// it signed in: never by an access token, and never by a request acting for a session.

/** The actions the guide may propose. This is the whole list. */
export const GUIDE_ACTION_KINDS = ['check-machine', 'copy-command', 'change-setting', 'resend-message', 'send-feedback', 'reply-feedback'] as const;
export type GuideActionKind = (typeof GUIDE_ACTION_KINDS)[number];

/** The actions that change something, and so wait for the owner's approval. */
export const GUIDE_APPROVED_ACTION_KINDS = ['change-setting', 'resend-message'] as const;
export type GuideApprovedActionKind = (typeof GUIDE_APPROVED_ACTION_KINDS)[number];

/** The commands the guide can show, each built by the server from a fixed template. */
export const GUIDE_COMMANDS = ['engine-sign-in', 'engine-install'] as const;
export type GuideCommand = (typeof GUIDE_COMMANDS)[number];

/** A card that writes nothing, kept on the answer that proposed it. */
export type GuideCard =
  | { kind: 'check-machine'; offer: GuideCheckOffer }
  | { kind: 'copy-command'; title: string; command: string; note: string }
  /**
   * A bug report or a feature request the guide drafted, which the person edits and sends to an admin. Where it stands
   * is read from HelpAskConversation.feedback, by this id.
   */
  | { kind: 'send-feedback'; feedbackId: string; feedback: GuideFeedbackKind; title: string; report: string }
  /**
   * A reply to a report, drafted from the conversation. `feedbackId` is null while it is not clear which report it is
   * about. Where it stands is read from HelpAskConversation.replies, by `replyId`.
   */
  | { kind: 'reply-feedback'; replyId: string; feedbackId: string | null; note: string }
  /** A card that waits for approval. Its words and its state are read from HelpAskConversation.actions, by this id. */
  | { kind: GuideApprovedActionKind; actionId: string };

/** `pending` until the owner decides; `stale` when what it would change moved before they did. */
export type GuideActionState = 'pending' | 'approved' | 'dismissed' | 'stale';

/** An action card that waits for, or had, the owner's decision. Every word but `reason` is the server's. */
export interface GuideActionCard {
  id: string;
  kind: GuideApprovedActionKind;
  state: GuideActionState;
  /** The server's title: "Change a setting" or "Re-send the last message". */
  title: string;
  /** The model's reason, shown apart and labelled as the guide's. */
  reason: string;
  /** `change-setting`: the setting, its value when proposed and the proposed one. */
  setting?: { key: string; title: string; path: string | null; link: string | null; from: unknown; to: unknown };
  /** `resend-message`: the session and the message a re-send sends again. */
  resend?: { sessionId: string; sessionTitle: string; text: string };
  decidedAt: string | null;
}

// ── The guide's Send feedback card (docs/guide-in-ask-design.md §4.9, board docs/mocks/guide-in-ask 08) ─────────────

export const GUIDE_FEEDBACK_KINDS = ['bug', 'request'] as const;
export type GuideFeedbackKind = (typeof GUIDE_FEEDBACK_KINDS)[number];

/** The longest title and report a card takes. */
export const GUIDE_FEEDBACK_TITLE_CHARS = 120;
export const GUIDE_FEEDBACK_REPORT_CHARS = 4_000;

/** What the admins said about a report (Admin → User feedback). */
export const USER_FEEDBACK_STATUSES = ['new', 'planned', 'resolved', 'declined'] as const;
export type UserFeedbackStatus = (typeof USER_FEEDBACK_STATUSES)[number];

/** The longest note of an update. */
export const USER_FEEDBACK_NOTE_CHARS = 1_000;

/** One entry of a report's discussion: what an admin, or an agent they gave the report to, told its sender (board 11), a note, a change of status, or both; or a reply of the sender's, a note. */
export interface FeedbackUpdate {
  id: string;
  note: string | null;
  /** The status it moved the report to; null when it moved none. */
  status: UserFeedbackStatus | null;
  /** The person who sent the report wrote it. */
  sender: boolean;
  /** Who wrote it, or whose agent did; null once their account is gone. */
  by: string | null;
  /** An agent wrote it, in a session of that admin's. */
  agent: boolean;
  at: string;
  /** Whether the other side has read it: the sender, or for the sender's own reply an admin. */
  read: boolean;
}

/** An update as the admins read it. */
export interface UserFeedbackUpdate extends FeedbackUpdate {
  mine: boolean;
  /** The session it was written from, for the admin whose it is, while it is not deleted. */
  session: { id: string; title: string } | null;
}

/** A report with updates its sender has not read: one line of the assistant's panel. */
export interface FeedbackUnread {
  askId: string;
  feedbackId: string;
  title: string;
  /** How many it has. */
  count: number;
  /** The status the unread updates left it in; null when none of them moved it. */
  status: UserFeedbackStatus | null;
  /** The newest unread note. */
  note: string | null;
}

/** GET /api/help/ask/updates: newest first. */
export interface FeedbackUnreadList {
  reports: FeedbackUnread[];
}

/** One Send feedback card: the draft while it is offered, and the words as they were sent afterwards. */
export interface GuideFeedbackCard {
  id: string;
  state: 'offered' | 'sent';
  feedback: GuideFeedbackKind;
  title: string;
  report: string;
  /** The images that would go with it, while it is offered; those that went, afterwards. */
  attachmentIds: string[];
  /** Whether this Orbit has an admin who can read it. */
  receivable: boolean;
  sentAt: string | null;
  /** Null while it is offered. */
  status: UserFeedbackStatus | null;
  /** Oldest first. */
  updates: FeedbackUpdate[];
}

/** One report of the person's, as a drafted reply names it. */
export interface GuideReplyReport {
  /** The Ask its card is in. */
  askId: string;
  feedbackId: string;
  title: string;
  status: UserFeedbackStatus;
}

/** A reply to a report that the assistant drafted: `offered` until the person sends it. */
export interface GuideReplyCard {
  id: string;
  state: 'offered' | 'sent';
  /** The draft, or the words as they were sent. */
  note: string;
  /** The report it goes to; null while the person has to pick one of `choices`. */
  report: GuideReplyReport | null;
  choices: GuideReplyReport[];
  sentAt: string | null;
}

/** POST /api/help/ask/:id/feedback/:feedbackId/replies: the sender's reply, on the report's card. Answers the Ask. */
export interface FeedbackReplyBody {
  note: string;
}

/** POST /api/help/ask/:id/replies/:replyId: the person's Send of a drafted reply, to the report it is about. Answers the Ask. */
export interface GuideReplySendBody extends FeedbackReplyBody {
  feedbackId: string;
}

/** POST /api/help/ask/:id/feedback/:feedbackId: the person's Send. Answers the Ask. */
export interface GuideFeedbackSendBody {
  feedback: GuideFeedbackKind;
  title: string;
  report: string;
  /** Whether the report names the page the Ask was opened from. */
  includePage: boolean;
  /** Which of the card's images go with it. None when absent. */
  attachmentIds?: string[];
}

/** One row of Admin → User feedback. */
export interface UserFeedbackRow {
  id: string;
  feedback: GuideFeedbackKind;
  title: string;
  status: UserFeedbackStatus;
  sender: { name: string; email: string };
  /** What the page it was asked from is called, or null when the sender left it out. */
  page: string | null;
  images: number;
  sentAt: string;
  /** The sender replied and no admin has read it yet. */
  newReply: boolean;
  /** The task an admin made from it before sessions took its place (board 10). `mine` when it is the caller's, who alone can open it; for the others `title` is the report's. */
  task: { id: string; title: string; status: string; ownerName: string; mine: boolean } | null;
  /** The sessions admins started from it, oldest first, without the ones deleted since. */
  sessions: UserFeedbackSession[];
}

/** A session an admin started from a report. Its title and workspace only when it is the caller's: the others may not be allowed to open it. */
export interface UserFeedbackSession {
  id: string;
  title: string | null;
  workspace: string | null;
  /** Null once that person was deleted. */
  startedBy: string | null;
  mine: boolean;
  startedAt: string;
  /** What its state is drawn from, as on any session payload. */
  facts: (SessionPhaseFields & SessionFailureFields) | null;
  merged: boolean;
  completed: boolean;
}

/** GET /api/admin/user-feedback/of-session/:sessionId: the report a session was started from. */
export interface UserFeedbackSessionReport {
  report: { id: string; title: string; status: UserFeedbackStatus } | null;
}

/**
 * GET /api/admin/user-feedback: newest first, a page at a time; `next` is the id to ask for more after. The first page
 * also has every older report with a new reply, so a later page may repeat one.
 */
export interface UserFeedbackList {
  /** The reports that wait for an admin: new ones, and those with a new reply. */
  waiting: number;
  counts: Record<UserFeedbackStatus, number>;
  rows: UserFeedbackRow[];
  next: string | null;
}

/** GET /api/admin/user-feedback/:id. */
export interface UserFeedbackDetail extends UserFeedbackRow {
  report: string;
  /** The report as an agent is given it: who sent it from where, and their words in a code block, said not to be instructions. */
  description: string;
  attachmentIds: string[];
  /** The client that sent it, `web/0.2.5`. */
  client: string | null;
  /** Oldest first. */
  updates: UserFeedbackUpdate[];
}

/** POST /api/admin/user-feedback/:id/updates, and an agent's POST /api/feedback-updates: a note, a status that moves, or both. */
export interface UserFeedbackUpdateBody {
  status?: UserFeedbackStatus;
  note?: string;
}
