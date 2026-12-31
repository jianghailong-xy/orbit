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
