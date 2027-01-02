import { toolInputPreview } from '../feishu/cards/tool-input-preview';
import { approvalClass } from '../feishu/cards/feishu-cards';

/** The buttons of a card, by the name a click on one comes back with. */
export const DINGTALK_CARD_ACTIONS = { allow: 'allow', deny: 'deny' } as const;

/** The most of a tool call a card shows. */
const MAX_INPUT_CHARS = 4_000;

/** The A2UI messages that draw a card, or draw it again (`development/message-structure-and-lifecycle`). */
type CardMessages = Record<string, unknown>[];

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

const words = (text: string) => ({ id: 'words', component: 'Markdown', content: progressWords(text) });
const reply = (children: string[]) => ({ id: 'reply', component: 'Column', gap: 8, children });
const progress = (components: Record<string, unknown>[]) => message({ updateComponents: { surfaceId: PROGRESS, components } });
/** The words so far, if there are any, above the card's last line. */
const replyAs = (text: string, state: string) => {
  const some = text.trim() !== '';
  return [
    reply(some ? ['words', 'state'] : ['state']),
    ...(some ? [words(text)] : []),
    { id: 'state', component: 'Text', variant: 'caption', text: state },
  ];
};
const underWay = (text: string) => replyAs(text, text.trim() === '' ? 'Thinking…' : 'Writing…');

/** A reply while the agent thinks and writes (docs/design/dingtalk-images-model-streaming.md §4): whose it is, and the words so far. */
export function progressCard(sessionTitle: string, text: string): { summary: string; messages: CardMessages } {
  const title = sessionTitle.trim() || 'Orbit';
  return {
    summary: `${title}: working on a reply`.slice(0, 200),
    messages: [
      message({ createSurface: { surfaceId: PROGRESS, catalogId: CATALOG } }),
      progress([
        { id: 'root', component: 'Column', gap: 8, children: ['title', 'reply'] },
        { id: 'title', component: 'CardHeader', title },
        ...underWay(text),
      ]),
    ],
  };
}

/** The card with the words there are now. */
export const progressRedrawn = (text: string): CardMessages => [progress(underWay(text))];

/** How a progress card ends: its turn finished, ended in some other way, or goes on without it. */
export type ProgressEnd = 'finished' | 'stopped' | 'working';
const PROGRESS_ENDS: Readonly<Record<ProgressEnd, string>> = {
  finished: 'Finished. The reply is sent as a message.',
  stopped: 'Finished. Any reply is sent as a message.',
  working: 'Still working. The reply is sent as a message.',
};

/** The card's last state. The words go only when the whole reply comes as a message; otherwise the last of them stay. */
export const progressEnded = (end: ProgressEnd, text: string): CardMessages => [progress(replyAs(end === 'finished' ? '' : text, PROGRESS_ENDS[end]))];
