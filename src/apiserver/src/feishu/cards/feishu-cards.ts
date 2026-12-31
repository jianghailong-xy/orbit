import type { ApprovalTranslation, FeishuMessageDetail, MessageKey, OwnerItemPushKind, UiLanguage } from '@orbit/shared';
import { uiTranslator } from '../../common/ui-language';
import type { OwnerItemAlert } from '../../push/owner-item-alert';
import { toolInputPreview } from './tool-input-preview';

/**
 * The cards the Feishu bot sends its owner (docs/feishu-bot-design.md §6.1, §6.2, §6.4), as Feishu card JSON 2.0.
 * Pure: an alert and the app's settings in, the card out. Sending, collapsing and updating are the transport's.
 *
 * WHAT A CARD CARRIES IS THE POINT (§6.4). A card is stored on Feishu's servers, so in TITLES_ONLY mode (FULL is the default)
 * it carries the session's or project's title, the kind of event, a tool's name, and who started a session the owner did
 * not (`startedByLine`), and nothing else: no tool
 * input, recap, failure reason, `notify` text, owner item body or question. FULL adds the third column of §6.1.
 * What anyone wrote (titles, an agent's words) is forwarded as it was, always as plain text, never as markdown.
 * Card chrome and buttons follow `ctx.locale` (`uiLanguage`), while agent prose continues to follow `translationEnabled`.
 */

/** The app's settings a card depends on. */
export interface FeishuCardContext {
  detail: FeishuMessageDetail;
  /** Whether the owner answers approvals on the card (`approvalsInFeishu`, §7.2). Off, only Open in Orbit. */
  approvalsInFeishu: boolean;
  /**
   * "Show Orbit in Feishu" (`showOrbit`, §15.2). Off, the card has no Open in Orbit button and no Orbit link; a card
   * that can be answered only in Orbit says so in one line (ANSWER_IN_ORBIT) instead.
   */
  showOrbit: boolean;
  /** Where Open in Orbit goes: the session, or the project. */
  openUrl: string;
  /** Resolved UI locale for card chrome and buttons; defaults to `'en'`. */
  locale?: UiLanguage;
}

/** One pending approval, as the approval row holds it. */
export interface FeishuApprovalItem {
  id: string;
  toolName: string;
  input: unknown;
  /** What the card shows, in the owner's language (Settings › Translation, reply-translation.ts); absent or null
   *  until translated, and on every card translation is off for. */
  translation?: ApprovalTranslation | null;
}

/** What a card is about: one row of §6.1's table. */
export type FeishuAlert =
  /**
   * One stretch of a session's pending approvals: one card, each approval with its own buttons (§6.2). `startedBy` is
   * `startedByLine`'s words when someone other than the owner started the session, absent for the owner's own.
   */
  | { kind: 'approval'; sessionTitle: string; approvals: FeishuApprovalItem[]; startedBy?: string | null }
  /** `settleAlert`'s answer: `body` is the recap or the failure line. */
  | { kind: 'finished' | 'failed'; sessionTitle: string; body: string }
  /**
   * An agent's `notify`: `message` is what it wrote. `sessionless` when it came from outside any session (a script's
   * `orbit notify`): `sessionTitle` is then the machine's name, and there is no session to reply to.
   */
  | { kind: 'agent-message'; sessionTitle: string; message: string; sessionless?: boolean }
  /** `ownerItemAlert`'s answer, and the project it belongs to. */
  | { kind: 'owner-item'; projectTitle: string | null; alert: OwnerItemAlert }
  /** Any other push: its kind in words, its title, and the body the push carries. */
  | { kind: 'other'; eventKind: string; title: string; body: string };

/** What the buttons send back (`value.action`); F2-1 and F2-2 handle them. */
export const FEISHU_CARD_ACTIONS = {
  allow: 'approval.allow',
  deny: 'approval.deny',
  answer: 'question.answer',
} as const;

/** Feishu refuses a card over 30 KB. */
export const FEISHU_CARD_MAX_BYTES = 30 * 1024;

export const DETAILS_HIDDEN = 'Details hidden by your settings';
export const CUT_NOTE = '(Cut to fit a Feishu card. The rest is in Orbit.)';
export const TOO_LONG_NOTE = 'This alert is too long for a Feishu card. Open it in Orbit to see it.';
export const REPLY_HINT = 'Reply to this message to reply to the session.';
/** In place of Open in Orbit when Show Orbit in Feishu is off (§15.2): the owner alone reads it, so it may name Orbit. */
export const ANSWER_IN_ORBIT = 'Answer this in Orbit.';

/** The kind of each owner item, in the words its chip uses (§7.6 V12). */
const OWNER_ITEM_KIND_KEYS: Readonly<Record<OwnerItemPushKind, MessageKey>> = {
  'approve-merge-to-main': 'server.feishuOwnerItemApproveMerge',
  'coordinator-question': 'server.feishuOwnerItemCoordinatorQuestion',
  'escalated-to-you': 'server.feishuOwnerItemEscalated',
  'fuse-paused': 'server.feishuOwnerItemFusePaused',
  'landed-without-confirmation': 'server.feishuOwnerItemLandedWithoutConfirmation',
};

/** Orbit's own confirmation cards (§6.1's third approval row), by the tool name the server files them under. */
const ORBIT_CARD_KIND_KEYS: Readonly<Record<string, MessageKey>> = {
  orbit_task_create: 'server.feishuOrbitCardTaskCreate',
  orbit_task_batch: 'server.feishuOrbitCardTaskBatch',
  orbit_project_create: 'server.feishuOrbitCardProjectCreate',
  orbit_agent_create: 'server.feishuOrbitCardAgentCreate',
  orbit_agent_update: 'server.feishuOrbitCardAgentUpdate',
  orbit_agent_delete: 'server.feishuOrbitCardAgentDelete',
  orbit_runner_delete: 'server.feishuOrbitCardRunnerDelete',
  orbit_browser_clear_logins: 'server.feishuOrbitCardBrowserClearLogins',
  orbit_agy_hooks_trust: 'server.feishuOrbitCardAgyHooksTrust',
  orbit_dag_change: 'server.feishuOrbitCardDagChange',
  orbit_blocker_resolve: 'server.feishuOrbitCardBlockerResolve',
  orbit_integration_skip_merge_check: 'server.feishuOrbitCardSkipMergeCheck',
  orbit_project_update_integration: 'server.feishuOrbitCardUpdateIntegration',
  orbit_provider_create: 'server.feishuOrbitCardProviderCreate',
  orbit_provider_update: 'server.feishuOrbitCardProviderUpdate',
  orbit_provider_delete: 'server.feishuOrbitCardProviderDelete',
};

const FEISHU_EVENT_KIND_KEYS: Readonly<Record<string, MessageKey>> = {
  'engine-signed-out': 'server.feishuEventEngineSignedOut',
  'account-needs-action': 'server.feishuEventAccountNeedsAction',
  'claude-region-blocked': 'server.feishuEventClaudeRegionBlocked',
  'runner-updating': 'server.feishuEventRunnerUpdating',
  'runner-offline': 'server.feishuEventRunnerOffline',
  'runner-online': 'server.feishuEventRunnerOnline',
  'confirmation-raised': 'server.feishuEventConfirmationRaised',
  'confirmation-problems': 'server.feishuEventConfirmationProblems',
  'owner-request': 'server.feishuEventOwnerRequest',
  'crossing-request': 'server.feishuEventCrossingRequest',
  'decision-card': 'server.feishuEventDecisionCard',
  'watch-matched': 'server.feishuEventWatchMatched',
  'loop-missed': 'server.feishuEventLoopMissed',
  'wakeup-dropped': 'server.feishuEventWakeupDropped',
  'wiki-review-mode-manual': 'server.feishuEventWikiManual',
  'wiki-review-mode-tiered': 'server.feishuEventWikiTiered',
  'wiki-maintenance-failing': 'server.feishuEventWikiMaintenance',
  'project-orphan': 'server.feishuEventProjectOrphan',
  'held-message': 'server.feishuEventHeldMessage',
  'landing-awaiting-owner': 'server.feishuEventLandingAwaitingOwner',
  'landing-hold': 'server.feishuEventLandingHold',
  schedule: 'server.feishuEventSchedule',
  condition: 'server.feishuEventCondition',
};

/** Localized subtitle for a generic push alert card in Feishu (§6.1's last row). */
export function feishuEventKindLabel(kind: string, locale: UiLanguage = 'en'): string {
  const { t } = uiTranslator(locale);
  const key = FEISHU_EVENT_KIND_KEYS[kind] ?? 'server.feishuEventOrbitAlert';
  return (t as (k: MessageKey) => string)(key);
}

/** Which of §6.1's three approval rows an approval is. A server-filed card is `orbit_<name>`; an engine's MCP prompt is not. */
export type FeishuApprovalClass = 'tool' | 'question' | 'orbit';
/**
 * Who started a session the owner did not start, and where (§6.1): `Started by <name> in <group>` or `Started by <name>
 * in a direct message`. Shown in TITLES_ONLY too: a name and a group's name are what a title is, not what anyone asked.
 */
export const STARTED_BY_SOMEONE = 'a Feishu user';
export const STARTED_BY_SOME_GROUP = 'a group';
export function startedByLine(
  name: string | null,
  place: { group: string | null } | 'direct-message',
  locale: UiLanguage = 'en',
): string {
  const { t } = uiTranslator(locale);
  const who = name?.trim() || t('server.feishuStartedBySomeone');
  if (place === 'direct-message') return t('server.feishuStartedByDirect', { who });
  const group = place.group?.trim() || t('server.feishuStartedBySomeGroup');
  return t('server.feishuStartedByGroup', { who, group });
}

export function approvalClass(toolName: string): FeishuApprovalClass {
  if (toolName === 'AskUserQuestion') return 'question';
  if (/^orbit_[a-z]/.test(toolName)) return 'orbit';
  return 'tool';
}

/** The alert's card: buttons per §6.1's last column. */
export function renderFeishuCard(alert: FeishuAlert, ctx: FeishuCardContext): FeishuCard {
  return fitted(alert, ctx, null);
}

/**
 * The card once its matter is settled elsewhere (§6.2): the same content, the outcome (`Allowed in Feishu · 10:32 UTC`)
 * on top, and no buttons or form at all.
 */
export function renderFeishuTerminalCard(alert: FeishuAlert, ctx: FeishuCardContext, outcome: string): FeishuCard {
  return fitted(alert, ctx, outcome);
}

/**
 * An approval card in place of the one sent for a session its reader no longer sees (docs/team-design.md §7.1): laid out
 * as a settled card, with `line` where the outcome goes and nothing of the session, nor why. `ctx.openUrl` is the app's.
 */
export function renderFeishuWithheldCard(ctx: FeishuCardContext, line: string): FeishuCard {
  const { t } = uiTranslator(ctx.locale ?? 'en');
  const title = t('server.feishuWithheldCardTitle');
  return {
    schema: '2.0',
    config: { update_multi: true, summary: { content: `${title} · ${line}` } },
    header: { title: plain(title), subtitle: plain(''), template: 'grey' },
    body: {
      direction: 'vertical',
      elements: [text(line), ...(ctx.showOrbit ? [{ tag: 'markdown', content: `[${t('server.feishuOpenInOrbit')}](${ctx.openUrl})` }] : [])],
    },
  };
}

// ---------------------------------------------------------------------------------------------------------------

/* eslint-disable @typescript-eslint/no-explicit-any */
type Element = Record<string, any>;
export interface FeishuCard {
  schema: '2.0';
  config: { update_multi: true; summary: { content: string } };
  header: { title: PlainText; subtitle: PlainText; template: string };
  body: { direction: 'vertical'; elements: Element[] };
}
interface PlainText { tag: 'plain_text'; content: string }

const plain = (content: string): PlainText => ({ tag: 'plain_text', content });
const text = (content: string): Element => ({ tag: 'div', text: plain(content) });
const note = (content: string): Element => ({
  tag: 'div', text: { tag: 'plain_text', content, text_size: 'notation', text_color: 'grey' },
});
const hr: Element = { tag: 'hr' };
const callback = (label: string, type: string, value: Record<string, string>): Element => ({
  tag: 'button', text: plain(label), type, behaviors: [{ type: 'callback', value }],
});
const row = (buttons: Element[]): Element => ({
  tag: 'column_set',
  flex_mode: 'flow',
  columns: buttons.map((button) => ({ tag: 'column', width: 'auto', elements: [button] })),
});
const openInOrbit = (url: string, label: string): Element => ({
  tag: 'button', text: plain(label), type: 'default', behaviors: [{ type: 'open_url', default_url: url }],
});

/**
 * The card the owner gets in their direct chat with the bot after sending `@<bot> connect` in a group (§8.1, §15.1):
 * one button, to the confirm page. Sent to the owner alone, never into the group, so the group reads no link and no
 * name but the bot's own.
 */
export const CONNECT_GROUP_TITLE = 'Connect this group';
export const CONNECT_GROUP_BUTTON = 'Choose settings';
export const CONNECT_GROUP_BODY =
  'Choose the workspace, the permission mode, who in this group can start sessions, and the limits. '
  + 'Nothing runs from this group until you confirm.';

/** `Connect <group name>`, or `Connect this group` when Feishu gave no name. A group that follows a session is connected already. */
export function connectGroupTitle(chatName: string | null, locale: UiLanguage = 'en', follows = false): string {
  const { t } = uiTranslator(locale);
  if (follows) return chatName ? t('server.feishuFollowGroupNamedTitle', { chatName }) : t('server.feishuFollowGroupTitle');
  return chatName ? t('server.feishuConnectGroupNamedTitle', { chatName }) : t('server.feishuConnectGroupTitle');
}

export function renderConnectGroupCard(
  chatName: string | null,
  confirmUrl: string,
  ttlMinutes: number,
  locale: UiLanguage = 'en',
  /** The group follows one session (§8.5): only who may instruct it is chosen. */
  follows = false,
): FeishuCard {
  const { t } = uiTranslator(locale);
  const title = connectGroupTitle(chatName, locale, follows);
  return {
    schema: '2.0',
    config: { update_multi: true, summary: { content: title } },
    header: { title: plain(title), subtitle: plain(''), template: 'blue' },
    body: {
      direction: 'vertical',
      elements: [
        text(t(follows ? 'server.feishuFollowGroupBody' : 'server.feishuConnectGroupBody')),
        note(t('server.feishuConnectGroupExpiry', { minutes: ttlMinutes })),
        row([{ tag: 'button', text: plain(t('server.feishuConnectGroupButton')), type: 'primary', behaviors: [{ type: 'open_url', default_url: confirmUrl }] }]),
      ],
    },
  };
}

/**
 * A card within FEISHU_CARD_MAX_BYTES. Only what FULL adds can be long, so a card over the limit is drawn again with
 * every detail text cut shorter, each cut one saying so. A card that is still too long with none left (a stretch of
 * very many approvals) says so and keeps its title and Open in Orbit (only the title when Show Orbit is off).
 */
function fitted(alert: FeishuAlert, ctx: FeishuCardContext, outcome: string | null): FeishuCard {
  const locale = ctx.locale ?? 'en';
  const { t } = uiTranslator(locale);
  let limit = Number.POSITIVE_INFINITY;
  for (let attempt = 0; attempt < 12; attempt++) {
    const card = build(alert, ctx, outcome, limit);
    const bytes = Buffer.byteLength(JSON.stringify(card), 'utf8');
    if (bytes <= FEISHU_CARD_MAX_BYTES) return card;
    const longest = Number.isFinite(limit) ? limit : longestDetail(alert, ctx);
    if (longest <= 0) break;
    limit = Math.floor(longest * (FEISHU_CARD_MAX_BYTES / bytes) * 0.8);
  }
  const bare = build(alert, ctx, outcome, 0);
  return {
    ...bare,
    body: {
      direction: 'vertical',
      elements: [
        text(t('server.feishuTooLongNote')),
        ...(outcome === null && ctx.showOrbit ? [openInOrbit(ctx.openUrl, t('server.feishuOpenInOrbit'))] : []),
      ],
    },
  };
}

/** The longest detail text the alert has, as `cut` counts it. */
function longestDetail(alert: FeishuAlert, ctx: FeishuCardContext): number {
  let longest = 0;
  build(alert, ctx, null, Number.POSITIVE_INFINITY, (length) => { longest = Math.max(longest, length); });
  return longest;
}

function build(
  alert: FeishuAlert,
  ctx: FeishuCardContext,
  outcome: string | null,
  limit: number,
  measure?: (length: number) => void,
): FeishuCard {
  const locale = ctx.locale ?? 'en';
  const { t } = uiTranslator(locale);
  const full = ctx.detail === 'FULL';
  const live = outcome === null;
  const cutNote = t('server.feishuCutNote');
  /** A detail text, cut to `limit` characters. */
  const cut = (value: string): string => {
    const chars = [...value];
    measure?.(chars.length);
    if (chars.length <= limit) return value;
    return `${chars.slice(0, Math.max(0, limit)).join('').trimEnd()}…\n${cutNote}`;
  };
  const elements: Element[] = [];
  if (outcome !== null) elements.push(text(outcome));
  let title: string;
  let subtitle: string;
  let template: string;

  switch (alert.kind) {
    case 'approval': {
      title = sessionTitle(alert.sessionTitle, locale);
      const single = alert.approvals.length === 1;
      // A settled card asks nothing: it names the tool, not that it needs a reply.
      subtitle = single ? approvalLine(alert.approvals[0], live, locale)
        : live
          ? t('server.feishuApprovalsNeedReply', { count: alert.approvals.length })
          : t('server.feishuApprovalsCount', { count: alert.approvals.length });
      template = 'orange';
      if (alert.startedBy) elements.push(note(alert.startedBy));
      alert.approvals.forEach((approval, index) => {
        if (index > 0) elements.push(hr);
        // One approval's line is the subtitle already; several each keep theirs, to tell them apart.
        elements.push(...approvalSection(approval, index, ctx, full, live, cut, !single, locale));
      });
      break;
    }
    case 'finished':
    case 'failed': {
      title = sessionTitle(alert.sessionTitle, locale);
      subtitle = alert.kind === 'finished' ? t('server.feishuStatusFinished') : t('server.feishuStatusFailed');
      const canonicalSubtitle = alert.kind === 'finished' ? 'Finished' : 'Failed';
      template = alert.kind === 'finished' ? 'green' : 'red';
      if (full && alert.body.trim() !== '' && alert.body !== subtitle && alert.body !== canonicalSubtitle) {
        elements.push(text(cut(alert.body)));
      }
      if (live) elements.push(note(t('server.feishuReplyHint')));
      break;
    }
    case 'agent-message': {
      title = sessionTitle(alert.sessionTitle, locale);
      subtitle = t('server.feishuAgentSentMessage');
      template = 'blue';
      if (full) elements.push(text(cut(alert.message)));
      if (live && !alert.sessionless) elements.push(note(t('server.feishuReplyHint')));
      break;
    }
    case 'owner-item': {
      title = alert.projectTitle?.trim() || 'Orbit';
      subtitle = (t as (k: MessageKey) => string)(OWNER_ITEM_KIND_KEYS[alert.alert.kind]);
      const canonicalSubtitle = (uiTranslator('en').t as (k: MessageKey) => string)(OWNER_ITEM_KIND_KEYS[alert.alert.kind]);
      template = 'purple';
      if (full) {
        if (alert.alert.title !== subtitle && alert.alert.title !== canonicalSubtitle) elements.push(text(cut(alert.alert.title)));
        elements.push(text(cut(alert.alert.body)));
      }
      break;
    }
    case 'other': {
      title = alert.title.trim() || 'Orbit';
      subtitle = alert.eventKind;
      template = 'wathet';
      if (full && alert.body.trim() !== '') elements.push(text(cut(alert.body)));
      break;
    }
  }

  const openLabel = t('server.feishuOpenInOrbit');
  if (ctx.showOrbit) {
    if (live) elements.push(row([openInOrbit(ctx.openUrl, openLabel)]));
    else elements.push({ tag: 'markdown', content: `[${openLabel}](${ctx.openUrl})` });
  } else if (live && answeredOnlyInOrbit(alert, ctx)) {
    elements.push(note(t('server.feishuAnswerInOrbit')));
  }
  return {
    schema: '2.0',
    config: { update_multi: true, summary: { content: live ? `${title} · ${subtitle}` : `${title} · ${outcome}` } },
    header: { title: plain(title), subtitle: plain(subtitle), template: live ? template : 'grey' },
    body: { direction: 'vertical', elements },
  };
}

/**
 * Whether the live card asks for something the card itself cannot answer (§15.2): an owner item, Orbit's own
 * confirmation, a question without its form, or a tool approval while approvals are answered in Orbit.
 */
function answeredOnlyInOrbit(alert: FeishuAlert, ctx: FeishuCardContext): boolean {
  if (alert.kind === 'owner-item') return true;
  if (alert.kind !== 'approval') return false;
  return alert.approvals.some((approval) => {
    switch (approvalClass(approval.toolName)) {
      case 'tool':
        return !ctx.approvalsInFeishu;
      case 'orbit':
        return true;
      case 'question':
        return !(ctx.approvalsInFeishu && ctx.detail === 'FULL' && questionsOf(approval.input).length > 0);
    }
  });
}

function sessionTitle(title: string, locale: UiLanguage): string {
  return title.trim() || uiTranslator(locale).t('server.feishuUntitledSession');
}

/**
 * An approval in one line: what kind of ask it is, and a tool's name. Never anything the call carries. Once settled
 * (`live` false) a tool's is its name alone: the card no longer waits on a reply.
 */
function approvalLine(approval: FeishuApprovalItem, live: boolean, locale: UiLanguage): string {
  const { t } = uiTranslator(locale);
  switch (approvalClass(approval.toolName)) {
    case 'tool':
      return live ? t('server.feishuNeedsYourReplyTool', { tool: approval.toolName }) : approval.toolName;
    case 'question':
      return t('server.feishuAgentAskedQuestion');
    case 'orbit': {
      const kindKey = ORBIT_CARD_KIND_KEYS[approval.toolName] ?? 'server.feishuOrbitCardFallback';
      const kind = (t as (k: MessageKey) => string)(kindKey);
      return t('server.feishuConfirmPrefix', { kind });
    }
  }
}

export interface FeishuQuestion {
  question: string;
  header: string;
  multiSelect: boolean;
  options: { label: string; description: string }[];
}

/**
 * AskUserQuestion's questions, as much of them as is well formed. The answer form numbers them and their options in
 * this order, so a submitted form is read back against the approval's own input with this same function
 * (feishu-card-actions.ts): what reaches the runner is the labels as the agent wrote them, never the card's text.
 */
export function questionsOf(input: unknown): FeishuQuestion[] {
  const raw = (input as { questions?: unknown } | null)?.questions;
  if (!Array.isArray(raw)) return [];
  return raw.flatMap((q): FeishuQuestion[] => {
    if (!q || typeof q !== 'object' || typeof (q as { question?: unknown }).question !== 'string') return [];
    const item = q as { question: string; header?: unknown; multiSelect?: unknown; options?: unknown };
    const options = Array.isArray(item.options)
      ? item.options.flatMap((o) =>
        o && typeof o === 'object' && typeof (o as { label?: unknown }).label === 'string'
          ? [{
            label: (o as { label: string }).label,
            description: typeof (o as { description?: unknown }).description === 'string' ? (o as { description: string }).description : '',
          }]
          : [])
      : [];
    return [{
      question: item.question,
      header: typeof item.header === 'string' ? item.header : '',
      multiSelect: item.multiSelect === true,
      options,
    }];
  });
}

/**
 * The questions as the card shows them: `questionsOf(input)` with each question's words, header and options in the
 * owner's language when the approval carries a translation of them (`approval.translation.questions`, index for index
 * with the input's). A failed translation, or one that does not line up with the input, shows the original. Only the
 * words change: an option's place in the list, which is what the form sends back, is the input's.
 */
export function shownQuestionsOf(input: unknown, translation: ApprovalTranslation | null | undefined): FeishuQuestion[] {
  const questions = questionsOf(input);
  const raw = (input as { questions?: unknown } | null)?.questions;
  const translated = translation && translation.failed !== true ? translation.questions : undefined;
  if (!translated || !Array.isArray(raw) || translated.length !== raw.length || questions.length !== raw.length) return questions;
  return questions.map((q, index) => {
    const t = translated[index];
    const rawOptions = (raw[index] as { options?: unknown } | null)?.options;
    const rawCount = Array.isArray(rawOptions) ? rawOptions.length : 0;
    if (!t || !Array.isArray(t.options) || t.options.length !== q.options.length || rawCount !== q.options.length) return q;
    return {
      ...q,
      question: t.question || q.question,
      header: q.header ? t.header || q.header : '',
      options: q.options.map((o, at) => ({
        label: t.options[at]?.label || o.label,
        description: o.description ? t.options[at]?.description || o.description : '',
      })),
    };
  });
}

/**
 * The answer form's field names (§7.2's "answer the agent's question"). Feishu wants a component's name unique within
 * the card, and one card can hold several questions' forms, so each name carries the approval's place on the card;
 * a submission carries only its own form's fields, so the handler reads them by their suffix alone.
 */
export const questionField = (section: number, question: number): string => `a${section}_q${question}`;
export const questionOtherField = (section: number, question: number): string => `${questionField(section, question)}_other`;
/** A submitted field's question and whether it is the typed answer: `a0_q1` is (1, false), `a0_q1_other` is (1, true). */
export function parseQuestionField(name: string): { question: number; other: boolean } | null {
  const m = /^a\d+_q(\d+)(_other)?$/.exec(name);
  return m ? { question: Number(m[1]), other: m[2] !== undefined } : null;
}

function approvalSection(
  approval: FeishuApprovalItem,
  section: number,
  ctx: FeishuCardContext,
  full: boolean,
  live: boolean,
  cut: (value: string) => string,
  withLine: boolean,
  locale: UiLanguage,
): Element[] {
  const { t } = uiTranslator(locale);
  const kind = approvalClass(approval.toolName);
  const out: Element[] = withLine ? [text(approvalLine(approval, live, locale))] : [];
  if (kind === 'tool') {
    out.push(full ? text(cut(toolInputPreview(approval.toolName, approval.input))) : note(t('server.feishuDetailsHidden')));
    if (live && ctx.approvalsInFeishu) {
      out.push(row([
        callback(t('server.feishuAllowOnce'), 'primary', { action: FEISHU_CARD_ACTIONS.allow, approvalId: approval.id }),
        callback(t('server.feishuDeny'), 'danger', { action: FEISHU_CARD_ACTIONS.deny, approvalId: approval.id }),
      ]));
    }
    return out;
  }
  if (kind === 'orbit') {
    if (full) {
      out.push(text(cut(toolInputPreview(approval.toolName, approval.input))));
      if (approval.toolName === 'orbit_project_create') {
        const coordinator = (approval.input as { coordinator?: { mode?: string; currentProject?: { title?: string } | null; workspace?: { name?: string } | null } } | null)?.coordinator;
        if (coordinator?.mode === 'bind') out.push(text(t('server.feishuProjectCreateBind')));
        if (coordinator?.mode === 'new') {
          const current = coordinator.currentProject?.title;
          const workspace = coordinator.workspace?.name;
          const line = current && workspace
            ? t('server.feishuProjectCreateNewWithCurrentInWorkspace', { current, workspace })
            : current
              ? t('server.feishuProjectCreateNewWithCurrent', { current })
              : workspace
                ? t('server.feishuProjectCreateNewInWorkspace', { workspace })
                : t('server.feishuProjectCreateNew');
          out.push(text(cut(line)));
        }
      }
    }
    return out;
  }
  if (!full) return out;
  const questions = shownQuestionsOf(approval.input, approval.translation);
  questions.forEach((q) => {
    const options = q.options.map((o) => `• ${o.label}${o.description ? ` — ${o.description}` : ''}`).join('\n');
    out.push(text(cut([q.header ? `${q.header}: ${q.question}` : q.question, options].filter(Boolean).join('\n'))));
  });
  if (live && ctx.approvalsInFeishu && questions.length > 0) {
    out.push({
      tag: 'form',
      name: `answer_${section}`,
      elements: [
        // Per question: which one it is, its options (one, or one or more), and a box for an answer of the owner's
        // own, as the web app's form offers. An option's value is its place in the agent's list.
        ...questions.flatMap((q, index) => [
          text(cut(q.header || q.question)),
          ...(q.options.length > 0
            ? [{
              tag: q.multiSelect ? 'multi_select_static' : 'select_static',
              name: questionField(section, index),
              placeholder: plain(q.multiSelect ? t('server.feishuChooseOneOrMore') : t('server.feishuChooseOne')),
              options: q.options.map((o, value) => ({ text: plain(cut(o.label)), value: String(value) })),
            }]
            : []),
          { tag: 'input', name: questionOtherField(section, index), placeholder: plain(t('server.feishuOrTypeOwnAnswer')) },
        ]),
        {
          tag: 'button',
          text: plain(t('server.feishuSubmit')),
          type: 'primary',
          name: `answer_${section}_submit`,
          form_action_type: 'submit',
          behaviors: [{ type: 'callback', value: { action: FEISHU_CARD_ACTIONS.answer, approvalId: approval.id } }],
        },
      ],
    });
  }
  return out;
}
