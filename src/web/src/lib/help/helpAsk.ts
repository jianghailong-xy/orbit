import { queryOptions } from '@tanstack/react-query';
import type {
  FeedbackReplyBody, FeedbackUnreadList, GuideActionCard, GuideCard, GuideCheck, GuideCheckCollectBody, GuideFeedbackCard, GuideFeedbackSendBody, GuideReplyCard, GuideReplySendBody, GuideProbeFacts, HelpArticleMeta, HelpAskConversation, HelpAskCreateBody, HelpAskGuideContext, HelpAskList, HelpAskMessage,
  HelpAskPage,
} from '@orbit/shared';
import { api } from '../../api';
import { englishTranslator, type Translator } from '../locale';
import { helpArticleLink, ORBIT_LINK_PREFIX } from './helpContent';

// The help center's Ask on the web (docs/mocks/help-center board 02): asking, Your questions, and how an answer
// reads — its [n] citations, its source list and its link buttons. The server answers on its own DeepSeek key
// (apiserver help/help-ask.ts); the person only sends questions.

/** How often an Ask being answered is read again. */
export const HELP_ASK_POLL_MS = 1_000;
/** How often the answer being written is read again: as often as the server saves it (`HELP_ASK_DRAFT_MS`). */
export const HELP_ASK_DRAFT_POLL_MS = 300;

/** Maximum length of one question sent to the Assistant (matches `apiserver/src/help/help-ask.ts`). */
export const HELP_ASK_QUESTION_CHARS = 4_000;

/** GET /api/help/ask/:id: one Ask, read again while the server is answering it. */
export const helpAskQuery = (id: string) =>
  queryOptions({
    queryKey: ['help', 'ask', 'conversation', id] as const,
    queryFn: () => api<HelpAskConversation>(`/help/ask/${id}`),
    // Read again while the server is answering, and while a machine is collecting checks for it.
    refetchInterval: (q) =>
      q.state.data?.status === 'working' ? HELP_ASK_DRAFT_POLL_MS
        : q.state.data?.checks?.some((check) => check.state === 'collecting') ? HELP_ASK_POLL_MS : false,
    // Its answers are announced by no event; an update on a report it sent is.
    meta: { entities: ['feedback'] },
  });

/** How often the unread updates are read again without an event, in case one was missed. */
const FEEDBACK_UNREAD_POLL_MS = 5 * 60_000;

/** GET /api/help/ask/updates: the person's reports with updates they have not read (guide-in-ask board 11). */
export const feedbackUnreadQuery = () =>
  queryOptions({
    queryKey: ['help', 'ask', 'updates'] as const,
    queryFn: () => api<FeedbackUnreadList>('/help/ask/updates'),
    refetchInterval: FEEDBACK_UNREAD_POLL_MS,
    refetchOnWindowFocus: true,
    meta: { entities: ['feedback'] },
  });

/** How many unread updates there are, over every report. */
export const feedbackUnreadCount = (list: FeedbackUnreadList | undefined): number =>
  (list?.reports ?? []).reduce((sum, report) => sum + report.count, 0);

/** GET /api/help/ask/conversations: /help → Your questions. */
export const helpAskListQuery = () =>
  queryOptions({
    queryKey: ['help', 'ask', 'list'] as const,
    queryFn: () => api<HelpAskList>('/help/ask/conversations'),
    refetchInterval: (q) => (q.state.data?.questions.some((row) => row.outcome === 'working') ? HELP_ASK_POLL_MS * 3 : false),
  });

/** POST /api/help/ask: the first question. */
export const createHelpAsk = (body: HelpAskCreateBody) =>
  api<{ id: string }>('/help/ask', { method: 'POST', body });

/** POST /api/help/ask/:id/messages: a follow-up; answers with the Ask, working. */
export const followUpHelpAsk = (
  id: string,
  content: string,
  attachmentIds: string[] = [],
  guide?: HelpAskGuideContext | null,
) =>
  api<HelpAskConversation>(`/help/ask/${id}/messages`, {
    method: 'POST',
    body: {
      content,
      ...(attachmentIds.length > 0 ? { attachmentIds } : {}),
      ...(guide ? { guide } : {}),
    },
  });

// ── machine checks (docs/mocks/guide-in-ask board 02 ③) ─────────────────────────────────────────────────────────

/** POST /api/help/ask/:id/checks: Collect. The machine runs the named checks and holds the result for the person. */
export const collectGuideChecks = (askId: string, body: GuideCheckCollectBody) =>
  api<GuideCheck>(`/help/ask/${askId}/checks`, { method: 'POST', body });

/** POST /api/help/ask/:id/checks/:checkId/send: Send to the assistant; answers with the Ask, working. */
export const sendGuideChecks = (askId: string, checkId: string) =>
  api<HelpAskConversation>(`/help/ask/${askId}/checks/${checkId}/send`, { method: 'POST' });

/** POST /api/help/ask/:id/checks/:checkId/discard: Discard; what was collected is deleted. */
export const discardGuideChecks = (askId: string, checkId: string) =>
  api<GuideCheck>(`/help/ask/${askId}/checks/${checkId}/discard`, { method: 'POST' });

// ── action cards (docs/mocks/guide-in-ask board 02 ①) ──────────────────────────────────────────────────────────

/** POST /api/help/ask/:id/actions/:actionId/approve: the owner's approval, which carries the card out. Answers the Ask. */
export const approveGuideAction = (askId: string, actionId: string) =>
  api<HelpAskConversation>(`/help/ask/${askId}/actions/${actionId}/approve`, { method: 'POST' });

/** POST /api/help/ask/:id/actions/:actionId/dismiss: the owner's no; nothing is carried out. Answers the Ask. */
export const dismissGuideAction = (askId: string, actionId: string) =>
  api<HelpAskConversation>(`/help/ask/${askId}/actions/${actionId}/dismiss`, { method: 'POST' });

/** POST /api/help/ask/:id/feedback/:feedbackId: Send. The report goes to the admins. Answers the Ask. */
export const sendGuideFeedback = (askId: string, feedbackId: string, body: GuideFeedbackSendBody) =>
  api<HelpAskConversation>(`/help/ask/${askId}/feedback/${feedbackId}`, { method: 'POST', body });

/** POST /api/help/ask/:id/feedback/:feedbackId/replies: the sender's reply, on the report's card. Answers the Ask. */
export const replyToFeedback = (askId: string, feedbackId: string, note: string) =>
  api<HelpAskConversation>(`/help/ask/${askId}/feedback/${feedbackId}/replies`, { method: 'POST', body: { note } satisfies FeedbackReplyBody });

/** POST /api/help/ask/:id/replies/:replyId: Send on a reply the assistant drafted. Answers the Ask it was drafted in. */
export const sendGuideReply = (askId: string, replyId: string, body: GuideReplySendBody) =>
  api<HelpAskConversation>(`/help/ask/${askId}/replies/${replyId}`, { method: 'POST', body });

/** POST …/feedback/:feedbackId/updates/:updateId/read: the person has read the report up to that update. */
export const readFeedbackUpdates = (askId: string, feedbackId: string, updateId: string) =>
  api<void>(`/help/ask/${askId}/feedback/${feedbackId}/updates/${updateId}/read`, { method: 'POST' });

/** A fact's name as words: `signedIn` reads "signed in". */
const factName = (key: string) => key.replace(/([a-z0-9])([A-Z])/gu, '$1 $2').toLowerCase();

/** A check's facts as the person reads them, one `name: value` each: a flag reads yes or no, an unknown one unknown. */
export function guideFactLines(facts: GuideProbeFacts | undefined): string[] {
  return Object.entries(facts ?? {}).map(([key, value]) =>
    `${factName(key)}: ${value === null ? 'unknown' : typeof value === 'boolean' ? (value ? 'yes' : 'no') : value}`);
}

// ── suggested questions (board 02 ①②) ────────────────────────────────────────────────────────────────────────────

const VERBS = new Set(['add', 'connect', 'open', 'run', 'set', 'use', 'create', 'keep', 'turn', 'move', 'pick', 'sign',
  'start', 'share', 'stop', 'install', 'update', 'invite', 'review', 'merge', 'land', 'write', 'find', 'change', 'switch']);

const lowerFirst = (s: string) => s.charAt(0).toLowerCase() + s.slice(1);

/**
 * A page's article as the question somebody asks to get to it, when its title is an instruction ("Add a second
 * machine" asks "How do I add a second machine?"); null for a title that is not ("A machine shows Offline"), which
 * reads as no question a person would type.
 */
export function questionFor(article: Pick<HelpArticleMeta, 'title'>, t: Translator['t'] = englishTranslator.t): string | null {
  const title = article.title.trim().replace(/[.?]$/u, '');
  const first = title.split(/\s+/u)[0]?.toLowerCase() ?? '';
  return VERBS.has(first) ? t('common.helpAskHowDoIQ', { action: lowerFirst(title) }) : null;
}

/** An error's article as a question: what the message on the page means. */
export const errorQuestionFor = (
  article: Pick<HelpArticleMeta, 'title'>,
  t: Translator['t'] = englishTranslator.t,
): string => t('common.helpAskErrorMeanQ', { title: article.title.trim().replace(/[.?]$/u, '') });

const FALLBACK_QUESTION_KEYS = [
  'common.helpAskFallbackQ1',
  'common.helpAskFallbackQ2',
  'common.helpAskFallbackQ3',
] as const;

/**
 * Three questions from the page and its errors: an error the page shows first (an offline machine by its name), then
 * the page's own articles, then the questions anybody starts with.
 */
export function suggestedQuestions(
  input: {
    errors: readonly string[];
    articles: readonly HelpArticleMeta[];
    pageArticles: readonly HelpArticleMeta[];
    offlineMachine: string | null;
  },
  t: Translator['t'] = englishTranslator.t,
): string[] {
  const out: string[] = [];
  const add = (q: string | null) => {
    if (q && out.length < 3 && !out.includes(q)) out.push(q);
  };
  for (const error of input.errors) {
    // An offline machine is asked about by its name; any other error by what its article calls it.
    if (error === 'runner.offline' && input.offlineMachine) {
      add(t('common.helpAskOfflineMachineQ', { name: input.offlineMachine }));
      continue;
    }
    const article = input.articles.find((a) => a.errors.includes(error));
    if (article) add(errorQuestionFor(article, t));
  }
  for (const article of input.pageArticles) add(questionFor(article, t));
  for (const key of FALLBACK_QUESTION_KEYS) add(t(key));
  return out;
}

// ── an answer (board 02 ②) ───────────────────────────────────────────────────────────────────────────────────────

export interface AskSource {
  n: number;
  title: string;
  /** The article's path on the web, `/help/<category>/<slug>`. */
  path: string;
  slug: string;
}

export interface AskLinkButton {
  label: string;
  /** The `orbit:/…` link as written. */
  href: string;
}

export interface ParsedAnswer {
  /** The answer's Markdown without its source list, `[n]` turned into `[n](cite:n)` links and app links into words. */
  body: string;
  sources: AskSource[];
  buttons: AskLinkButton[];
}

const SOURCES_HEADING = /^\s*(?:#+\s*)?\**(?:sources|参考来源|来源)[:：]?\**\s*$/iu;
const SOURCE_LINE = /^\s*(?:[-*]\s*)?\[(\d{1,2})\]:?\s*\[([^\]]+)\]\((orbit:\/help\/[^)\s]+)\)/u;
const APP_LINK = /\[([^\]]+)\]\((orbit:\/(?!help\/(?!questions(?:\/|\))))[^)\s]*)\)/gu;

/**
 * An Ask's answer as the drawer draws it: the source list after "Sources:" read into rows, `[n]` in the text made
 * chips that open source n, and every in-app `orbit:/…` link collected into the buttons under the answer — its words
 * stay in the sentence.
 */
export function parseAnswer(text: string): ParsedAnswer {
  const lines = text.replace(/\r\n/gu, '\n').split('\n');
  const sources: AskSource[] = [];
  let end = lines.length;
  const heading = lines.findIndex((line) => SOURCES_HEADING.test(line));
  const sourceLines = heading >= 0 ? lines.slice(heading + 1) : [];
  if (heading >= 0) end = heading;
  // A list written with no heading still reads as one when it closes the answer.
  if (heading < 0) {
    let i = lines.length - 1;
    while (i >= 0 && (lines[i].trim() === '' || SOURCE_LINE.test(lines[i]))) i -= 1;
    if (i < lines.length - 1 && lines.slice(i + 1).some((l) => SOURCE_LINE.test(l))) {
      sourceLines.push(...lines.slice(i + 1));
      end = i + 1;
    }
  }
  for (const line of sourceLines) {
    const m = line.match(SOURCE_LINE);
    if (!m) continue;
    const path = helpArticleLink(m[3]);
    if (!path) continue;
    sources.push({ n: Number(m[1]), title: m[2].trim(), path, slug: path.split('/').pop() ?? '' });
  }
  const buttons: AskLinkButton[] = [];
  // A line that is nothing but in-app links is said by the buttons below the answer, so it leaves the body.
  const linksAlone = (line: string) => APP_LINK.test(line) && line.replace(APP_LINK, '').replace(/[\s·•|,-]/gu, '') === '';
  let body = lines
    .slice(0, end)
    .flatMap((line) => {
      APP_LINK.lastIndex = 0;
      if (!linksAlone(line)) return [line];
      for (const [, label, href] of line.matchAll(APP_LINK)) {
        if (!buttons.some((b) => b.href === href)) buttons.push({ label: label.trim(), href });
      }
      return [];
    })
    .join('\n')
    .replace(/\n{3,}/gu, '\n\n')
    .trimEnd();
  APP_LINK.lastIndex = 0;
  body = body.replace(APP_LINK, (_all, label: string, href: string) => {
    if (!buttons.some((b) => b.href === href)) buttons.push({ label: label.trim(), href });
    return label;
  });
  const known = new Set(sources.map((s) => s.n));
  // `[1][2]` is two citations, not a reference-style link: set them apart so each becomes a chip.
  body = body.replace(/\[(\d{1,2})\](?=\[\d{1,2}\])/gu, '[$1] ');
  // `[n]` not already a link or a reference definition: a chip, when the list names n.
  body = body.replace(/\[(\d{1,2})\](?![(:[])/gu, (all, n: string) => (known.has(Number(n)) ? `[${n}](cite:${n})` : all));
  return { body, sources, buttons };
}

/** A last line that may still become the "Sources:" heading or a source under it. */
const SOURCE_STARTED = /^\s*(?:[-*]\s*)?\[\d{1,2}\]:?\s*(?:\[.*)?$/u;
const headingStarted = (line: string) => {
  const words = line.replace(/^[\s#*]+/u, '').toLowerCase();
  return line.trim() !== '' && ('sources:'.startsWith(words) || /^(?:参|参考|参考来|参考来源|来|来源)[:：]?$/u.test(words));
};
/** A link, or a citation, the text ends inside of. */
const LINK_STARTED = /\[[^\]\n]*(?:\](?:\([^)\n]*)?)?$/u;

/**
 * An answer still being written, as Markdown: parseAnswer's body without what is only half there — a link, the source
 * list — and with every `[n]` a chip already, since the list that names its source comes last. Sources and buttons
 * wait for the whole answer.
 */
export function parseDraft(text: string): ParsedAnswer {
  const cut = text.lastIndexOf('\n') + 1;
  const last = text.slice(cut);
  const shown = SOURCE_STARTED.test(last) || headingStarted(last) ? text.slice(0, cut) : text.replace(LINK_STARTED, '');
  const body = parseAnswer(shown).body.replace(/\[(\d{1,2})\](?![(:[])/gu, '[$1](cite:$1)');
  return { body, sources: [], buttons: [] };
}

/** Whether a Markdown link is a citation chip made by parseAnswer. */
export const citationOf = (href: string | undefined): number | null =>
  href?.startsWith('cite:') ? Number(href.slice('cite:'.length)) || null : null;

export const isOrbitLink = (href: string | undefined): boolean => !!href?.startsWith(ORBIT_LINK_PREFIX);

// ── one exchange of the conversation ─────────────────────────────────────────────────────────────────────────────

export interface AskExchange {
  question: string;
  /** The images the question carries. */
  images: readonly string[];
  /** The question's place in the Ask's messages: what an answer's Yes / No is counted under. */
  index: number;
  /** When the question was asked: what happened in the Ask before the next question is drawn under this one. */
  at: string;
  answer: string;
  error: string | null;
  /** The one action the answer proposes, written by the server. */
  card: GuideCard | null;
}

/** The conversation as exchanges: each question, and the answer it got or why there is none. */
export function askExchanges(messages: readonly HelpAskMessage[]): AskExchange[] {
  const out: AskExchange[] = [];
  messages.forEach((m, index) => {
    if (m.role === 'user') {
      out.push({ question: m.text, images: m.attachmentIds ?? [], index, at: m.at, answer: '', error: null, card: null });
      return;
    }
    const current = out[out.length - 1];
    if (!current) return;
    if (m.error) current.error = m.error;
    else current.answer = m.text;
    current.card = m.card ?? null;
  });
  return out;
}

/** The card an answer proposed that waits for, or had, the owner's decision: the one its `card` names. */
export function actionUnder(actions: readonly GuideActionCard[], exchange: AskExchange): GuideActionCard | null {
  const card = exchange.card;
  if (!card || !('actionId' in card)) return null;
  return actions.find((action) => action.id === card.actionId) ?? null;
}

/** The Send feedback card an answer offered, and where it stands. */
export function feedbackUnder(feedback: readonly GuideFeedbackCard[], exchange: AskExchange): GuideFeedbackCard | null {
  const card = exchange.card;
  return card?.kind === 'send-feedback' ? feedback.find((f) => f.id === card.feedbackId) ?? null : null;
}

/** The reply to a report an answer drafted, and where it stands. */
export function replyUnder(replies: readonly GuideReplyCard[], exchange: AskExchange): GuideReplyCard | null {
  const card = exchange.card;
  return card?.kind === 'reply-feedback' ? replies.find((reply) => reply.id === card.replyId) ?? null : null;
}

/**
 * The collections drawn under an exchange: those asked for after its question and before the next one. A discarded
 * collection is not drawn: its output is gone.
 */
export function checksUnder(checks: readonly GuideCheck[], exchanges: readonly AskExchange[], i: number): GuideCheck[] {
  const from = exchanges[i].at;
  const until = exchanges[i + 1]?.at;
  return checks.filter((check) => check.state !== 'discarded' && check.askedAt >= from && (until === undefined || check.askedAt < until));
}

/** The page chip: where the person is, by what the board calls it ("Settings → Machines"). */
export function askPage(pathname: string, label: string, errors: readonly string[]): HelpAskPage {
  return { route: pathname, label, errors: [...errors].slice(0, 10) };
}
