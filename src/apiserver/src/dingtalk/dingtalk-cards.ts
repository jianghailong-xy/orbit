import type { UiLanguage } from '@orbit/shared';
import { uiTranslator } from '../common/ui-language';
import { toolInputPreview } from '../feishu/cards/tool-input-preview';
import { approvalClass } from '../feishu/cards/feishu-cards';

/** The buttons of a card, by the name a click on one comes back with. */
export const DINGTALK_CARD_ACTIONS = { allow: 'allow', deny: 'deny' } as const;

/** The most of a tool call a card shows. */
const MAX_INPUT_CHARS = 4_000;

/** The most UTF-8 bytes of a final reply drawn directly into an AI Card; longer replies fall back to a plain message. */
export const MAX_FINAL_CARD_BYTES = 12_000;

/** The A2UI messages that draw a card, or draw it again (`development/message-structure-and-lifecycle`). */
export type CardMessages = Record<string, unknown>[];

const SURFACE = 'approval';
const CATALOG = 'https://dingtalk.com/card/a2ui/catalogs/public/catalog.json';
const message = (body: Record<string, unknown>) => ({ version: 'v1.0', ...body });

/** What a card says of an approval that is answered in Orbit alone. */
export const ANSWER_IN_ORBIT = 'Answer this in Orbit.';
const TOO_LONG = 'This is cut short here, so it can only be answered in Orbit.';

/**
 * An approval as the owner sees it in DingTalk (docs/design/dingtalk-bot.md §4): whose it is, what it asks, and the way to
 * it in Orbit, unless `url` is null ("Show Orbit in DingTalk" is off). Allow once and Deny are drawn for a tool call alone, only while the account answers
 * approvals in DingTalk, and only when the call is shown whole: nobody should allow what they cannot see. The call is drawn as
 * plain text, since its words are the agent's and Markdown could hide or dress some of them.
 */
export function approvalCard(
  approval: { sessionTitle: string; startedBy?: string | null; toolName: string; input: unknown },
  answerHere: boolean,
  url: string | null,
): { summary: string; messages: CardMessages } {
  const kind = approvalClass(approval.toolName);
  const title = approval.sessionTitle.trim() || 'Orbit';
  const asks = kind === 'question' ? 'Asks you a question' : kind === 'orbit' ? 'Waits for your confirmation' : `Wants to use ${approval.toolName}`;
  const input = kind === 'tool' ? toolInputPreview(approval.toolName, approval.input) : null;
  const whole = input === null || input.length <= MAX_INPUT_CHARS;
  const buttons = kind === 'tool' && answerHere && whole;
  const note = answerHere && !whole ? TOO_LONG : ANSWER_IN_ORBIT;
  const button = (id: string, label: string, variant?: 'primary') => [
    { id, component: 'Button', child: `${id}-label`, ...(variant ? { variant } : {}), action: { event: { name: id } } },
    { id: `${id}-label`, component: 'Text', text: label },
  ];
  return {
    summary: `${title}: ${asks.charAt(0).toLowerCase()}${asks.slice(1)}`.slice(0, 200),
    messages: [
      message({ createSurface: { surfaceId: SURFACE, catalogId: CATALOG } }),
      message({
        updateComponents: {
          surfaceId: SURFACE,
          components: [
            { id: 'root', component: 'Column', gap: 8, children: ['title', ...(approval.startedBy ? ['started-by'] : []), 'asks', ...(input === null ? [] : ['input']), 'answer', ...(url === null ? [] : ['open'])] },
            { id: 'title', component: 'CardHeader', title },
            ...(approval.startedBy ? [{ id: 'started-by', component: 'Text', variant: 'caption', text: approval.startedBy }] : []),
            { id: 'asks', component: 'Text', text: asks },
            // A Text shows three lines unless it is told otherwise, and says nothing of the rest.
            ...(input === null ? [] : [{
              id: 'input', component: 'Text', variant: 'caption', maxLine: 1_000, text: whole ? input : `${input.slice(0, MAX_INPUT_CHARS)}…`,
            }]),
            // What a settled approval draws again: everything else on the card stays as it is.
            { id: 'answer', component: 'Column', gap: 8, children: [buttons ? 'buttons' : 'note'] },
            ...(buttons
              ? [
                { id: 'buttons', component: 'Row', gap: 8, children: ['allow', 'deny'] },
                ...button(DINGTALK_CARD_ACTIONS.allow, 'Allow once', 'primary'),
                ...button(DINGTALK_CARD_ACTIONS.deny, 'Deny'),
              ]
              : [{ id: 'note', component: 'Text', variant: 'caption', text: note }]),
            // Not a Link: DingTalk refuses a card on which any `action` is a function call (§7.1).
            ...(url === null ? [] : [{ id: 'open', component: 'Markdown', content: `[Open in Orbit](${url})` }]),
          ],
        },
      }),
    ],
  };
}

/** The card with a line where its buttons were: how its approval ended, for one. */
export function noteCard(note: string): CardMessages {
  return [message({
    updateComponents: {
      surfaceId: SURFACE,
      components: [
        { id: 'answer', component: 'Column', gap: 8, children: ['outcome'] },
        { id: 'outcome', component: 'Text', text: note },
      ],
    },
  })];
}

/** What a card says of an approval nobody waits for and nobody answered. */
export const NOT_WAITING = 'No longer waiting for an answer';

/** What became of an approval, and where; null for one that is gone. Orbit does not know the owner's time zone, so it names its own. */
export function approvalOutcome(
  approval: { toolName: string; status: string; decidedAt: Date | null; decidedCredentialKind: string | null } | null,
): string {
  if (!approval || (approval.status !== 'ALLOWED' && approval.status !== 'DENIED')) return NOT_WAITING;
  const what = approval.status === 'DENIED' ? 'Denied' : approvalClass(approval.toolName) === 'question' ? 'Answered' : 'Allowed';
  const where = { DINGTALK: 'in DingTalk', FEISHU: 'in Feishu' }[approval.decidedCredentialKind ?? ''] ?? 'in Orbit';
  return `${what} ${where}${approval.decidedAt ? ` · ${approval.decidedAt.toISOString().slice(11, 16)} UTC` : ''}`;
}

const PROGRESS = 'progress';
/** The most of a reply its card shows while it is written: the end of it, where the new words are. */
const MAX_PROGRESS_CHARS = 4_000;
const fences = (text: string): number => text.match(/^\s*```/gm)?.length ?? 0;

/** The words so far, as the card shows them: when they are too many, from the start of a line on, and still as code if they were. */
export function progressWords(text: string): string {
  const from = text.length <= MAX_PROGRESS_CHARS ? 0 : text.indexOf('\n', text.length - MAX_PROGRESS_CHARS) + 1 || text.length - MAX_PROGRESS_CHARS;
  return from === 0 ? text : `…\n\n${fences(text.slice(0, from)) % 2 === 1 ? '```\n' : ''}${text.slice(from)}`;
}

/** Desensitized tool categories: classified strictly from toolName so no tool arguments or file paths ever leak. */
export type DingTalkStepKind = 'read' | 'list' | 'search' | 'shell' | 'edit' | 'write' | 'webSearch' | 'fetch' | 'plan' | 'tools';

const STEP_ORDER: readonly DingTalkStepKind[] = ['read', 'list', 'search', 'shell', 'edit', 'write', 'webSearch', 'fetch', 'plan', 'tools'];

export function classifyToolStep(toolName: string): DingTalkStepKind {
  const normalized = toolName.trim().toLowerCase();
  if (normalized === 'bash' || normalized === 'run_command' || normalized === 'shell' || normalized === 'exec_command'
      || normalized === 'write_stdin' || /(?:^|__)orbit[_]+bg_run$/.test(normalized)) return 'shell';
  if (normalized === 'read' || normalized === 'read_file' || normalized === 'view_file' || normalized === 'view_code_item') return 'read';
  if (normalized === 'ls' || normalized === 'glob' || normalized === 'list_dir' || normalized === 'find_by_name' || normalized === 'list_files') return 'list';
  if (normalized === 'grep' || normalized === 'grep_search' || normalized === 'codebase_search' || normalized === 'toolsearch'
      || normalized === 'search_files' || /(?:^|__)orbit[_]+wiki_search$/.test(normalized)) return 'search';
  if (normalized === 'edit' || normalized === 'multiedit' || normalized === 'edit_file' || normalized === 'notebookedit'
      || normalized === 'apply_patch' || normalized === 'replace_file_content' || normalized === 'multi_replace_file_content') return 'edit';
  if (normalized === 'write' || normalized === 'write_file' || normalized === 'create_file') return 'write';
  if (normalized === 'websearch' || normalized === 'search_web' || normalized === 'web_search') return 'webSearch';
  if (normalized === 'webfetch' || normalized === 'read_url_content' || normalized === 'fetch_url') return 'fetch';
  if (normalized === 'todowrite' || normalized === 'exitplanmode' || normalized === 'enterplanmode'
      || normalized === 'update_steps' || normalized === 'update_plan') return 'plan';
  return 'tools';
}

export interface LiveTurnStatus {
  isGroup: boolean;
  locale: UiLanguage;
  /** Session URL in Orbit; null in groups and whenever Show Orbit in DingTalk is off. */
  url: string | null;
  elapsedSeconds: number;
  thinkingSeconds: number;
  isThinking: boolean;
  waitingApproval: boolean;
  steps: Partial<Record<DingTalkStepKind, number>>;
  lastStep: DingTalkStepKind | null;
  text: string;
}

function formatDuration(seconds: number, locale: UiLanguage): string {
  const { t } = uiTranslator(locale);
  const whole = Math.max(1, Math.floor(seconds));
  if (whole < 60) return t('server.dingtalkSpanSeconds', { seconds: String(whole) });
  return t('sessions.transcriptSpanMinutesSeconds', { minutes: String(Math.floor(whole / 60)), seconds: String(whole % 60) });
}

function formatSteps(steps: Partial<Record<DingTalkStepKind, number>>, locale: UiLanguage): string {
  const { t } = uiTranslator(locale);
  const parts: string[] = [];
  for (const kind of STEP_ORDER) {
    const count = steps[kind] ?? 0;
    if (count <= 0) continue;
    switch (kind) {
      case 'read': parts.push(t('sessions.transcriptStepRead', { count })); break;
      case 'list': parts.push(t('sessions.transcriptStepListed', { count })); break;
      case 'search': parts.push(t('sessions.transcriptStepSearched', { count })); break;
      case 'shell': parts.push(t('sessions.transcriptStepRan', { count })); break;
      case 'edit': parts.push(t('sessions.transcriptStepEdited', { count })); break;
      case 'write': parts.push(t('sessions.transcriptStepWrote', { count })); break;
      case 'webSearch': parts.push(t('sessions.transcriptStepWebSearched', { count })); break;
      case 'fetch': parts.push(t('sessions.transcriptStepFetched', { count })); break;
      case 'plan': parts.push(t('sessions.transcriptStepPlan')); break;
      case 'tools': parts.push(t('sessions.transcriptStepTools', { count })); break;
    }
  }
  return parts.join(t('sessions.transcriptListSeparator'));
}

function formatCurrentStep(step: DingTalkStepKind, locale: UiLanguage): string {
  const { t } = uiTranslator(locale);
  const map: Record<DingTalkStepKind, string> = {
    shell: t('server.dingtalkStepNowShell'),
    read: t('server.dingtalkStepNowRead'),
    list: t('server.dingtalkStepNowList'),
    search: t('server.dingtalkStepNowSearch'),
    edit: t('server.dingtalkStepNowEdit'),
    write: t('server.dingtalkStepNowWrite'),
    webSearch: t('server.dingtalkStepNowWebSearch'),
    fetch: t('server.dingtalkStepNowFetch'),
    plan: t('server.dingtalkStepNowPlan'),
    tools: t('server.dingtalkStepNowTool'),
  };
  return t('server.dingtalkCardCurrentStep', { step: map[step] });
}

/** Format the desensitized status caption shown on a live DingTalk AI Card. */
export function describeLiveStatus(status: LiveTurnStatus): string {
  const { t } = uiTranslator(status.locale);
  const stepsLine = formatSteps(status.steps, status.locale);
  const approvalLine = status.isGroup
    ? t('server.dingtalkCardWaitingApprovalGroup')
    : t('server.dingtalkCardWaitingApprovalDirect');
  if (status.text.trim() !== '') {
    return [status.waitingApproval ? approvalLine : t('server.dingtalkCardWriting'), stepsLine].filter(Boolean).join(' · ');
  }
  if (status.waitingApproval) {
    return [approvalLine, stepsLine].filter(Boolean).join('\n');
  }
  const working = status.elapsedSeconds >= 5
    ? t('sessions.transcriptWorkingFor', { duration: formatDuration(status.elapsedSeconds, status.locale) })
    : (status.isThinking && !stepsLine ? t('sessions.transcriptThinking') : t('sessions.transcriptWorking'));
  const thought = status.thinkingSeconds >= 2
    ? t('sessions.transcriptThoughtFor', { duration: formatDuration(status.thinkingSeconds, status.locale) })
    : (status.isThinking && (status.elapsedSeconds >= 5 || stepsLine !== '') ? t('sessions.transcriptThinking') : '');
  const head = [working, thought].filter(Boolean).join(' · ');
  const current = !status.isGroup && status.lastStep !== null ? formatCurrentStep(status.lastStep, status.locale) : '';
  return [head, stepsLine, current].filter(Boolean).join('\n');
}

const words = (text: string) => ({ id: 'words', component: 'Markdown', content: progressWords(text) });
const openLink = (url: string, locale: UiLanguage) => ({
  id: 'open', component: 'Markdown', content: `[${uiTranslator(locale).t('server.feishuOpenInOrbit')}](${url})`,
});
const reply = (children: string[]) => ({ id: 'reply', component: 'Column', gap: 8, children });
const progress = (components: Record<string, unknown>[]) => message({ updateComponents: { surfaceId: PROGRESS, components } });

function liveReplyComponents(status: LiveTurnStatus): Record<string, unknown>[] {
  const hasWords = status.text.trim() !== '';
  const open = !status.isGroup && status.url !== null ? status.url : null;
  const children = [...(hasWords ? ['words'] : []), 'state', ...(open !== null ? ['open'] : [])];
  return [
    reply(children),
    ...(hasWords ? [words(status.text)] : []),
    { id: 'state', component: 'Text', variant: 'caption', maxLine: 20, text: describeLiveStatus(status) },
    ...(open !== null ? [openLink(open, status.locale)] : []),
  ];
}

const cardHeading = (sessionTitle: string, isGroup: boolean): string =>
  sessionTitle.replace(/[\s*#`]+/g, ' ').trim() || (isGroup ? 'Reply' : 'Orbit');

/** Initial live AI Card posted when a DingTalk turn starts (direct chat or group). */
export function liveStatusCard(sessionTitle: string, status: LiveTurnStatus): { summary: string; messages: CardMessages } {
  const { t } = uiTranslator(status.locale);
  const title = cardHeading(sessionTitle, status.isGroup);
  const summaryKey = status.text.trim() !== '' ? 'server.dingtalkCardSummaryWriting' : 'server.dingtalkCardSummaryWorking';
  return {
    summary: t(summaryKey, { title }).slice(0, 200),
    messages: [
      message({ createSurface: { surfaceId: PROGRESS, catalogId: CATALOG } }),
      progress([
        { id: 'root', component: 'Column', gap: 8, children: ['title', 'reply'] },
        { id: 'title', component: 'CardHeader', title },
        ...liveReplyComponents(status),
      ]),
    ],
  };
}

/** In-flight redraw of a live AI Card as thinking, tool counts, approval waits, or streamed words move. */
export function liveStatusRedrawn(status: LiveTurnStatus): CardMessages {
  return [progress(liveReplyComponents(status))];
}

/** Finalize a live AI Card in place so the card itself becomes the finished reply (Option A). */
export function liveFinalCard(
  sessionTitle: string,
  finalText: string,
  o: { isGroup: boolean; url: string | null; locale: UiLanguage },
): CardMessages {
  const title = cardHeading(sessionTitle, o.isGroup);
  const open = !o.isGroup && o.url !== null ? o.url : null;
  return [progress([
    { id: 'title', component: 'CardHeader', title },
    reply(['words', ...(open !== null ? ['open'] : [])]),
    { id: 'words', component: 'Markdown', content: finalText.trim() },
    ...(open !== null ? [openLink(open, o.locale)] : []),
  ])];
}

/** How a live card closes when the turn does not finish on the card itself (stopped, idle timeout, or oversized fallback). */
export type LiveFallbackEnd = 'stopped' | 'working' | 'overflow';

export function liveFallbackEnded(end: LiveFallbackEnd, partialText: string, locale: UiLanguage): CardMessages {
  const { t } = uiTranslator(locale);
  const line = end === 'overflow'
    ? t('server.dingtalkCardOverflowNote')
    : end === 'working'
    ? t('server.dingtalkCardStillWorking')
    : t('server.dingtalkCardStopped');
  const keepWords = end !== 'overflow' && partialText.trim() !== '';
  return [progress([
    reply(keepWords ? ['words', 'state'] : ['state']),
    ...(keepWords ? [words(partialText)] : []),
    { id: 'state', component: 'Text', variant: 'caption', maxLine: 10, text: line },
  ])];
}
