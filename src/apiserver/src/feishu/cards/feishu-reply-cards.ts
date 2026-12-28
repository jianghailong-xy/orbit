/**
 * A session's reply as it goes back to its Feishu chain (docs/feishu-bot-design.md §7.5): the turn's last assistant
 * text, as the agent wrote it, in a card's markdown while the card is within 30 KB; past that as plain text, within
 * 150 KB; past that cut, with a note saying so. In a direct chat it carries Open in Orbit; in a group nothing but the
 * words (§8.3). With Show Orbit in Feishu off (§15.2) a direct chat's reply is plain text, the words alone. The note
 * and the button follow the bot owner's resolved UI language while agent prose continues to follow `translationEnabled`.
 */
import type { UiLanguage } from '@orbit/shared';
import { uiTranslator } from '../../common/ui-language';
import type { FeishuMessageBody } from '../feishu-outbound';
import { FEISHU_CARD_MAX_BYTES } from './feishu-cards';

/** The largest plain-text message Feishu takes: its request body's `content`, 150 KB. */
export const FEISHU_TEXT_MAX_BYTES = 150 * 1024;

export const REPLY_CUT_NOTE = '(Cut to fit a Feishu message. The rest is in Orbit.)';
/** The same note in a group, which everyone in it reads: it names no Orbit (§15.1). */
export const REPLY_CUT_NOTE_GROUP = '(Cut to fit a Feishu message.)';

/** How many bytes a message's `content` is as Feishu receives it: the JSON string the request carries. */
const contentBytes = (content: unknown) => Buffer.byteLength(JSON.stringify(content), 'utf8');

/** The card's summary line: what Feishu shows in the chat list, the reply's first line, cut short. */
function summaryOf(text: string): string {
  const line = text.split('\n').find((l) => l.trim() !== '')?.trim() ?? '';
  const points = [...line];
  return points.length > 60 ? `${points.slice(0, 59).join('')}…` : line;
}

function cardOf(text: string, openUrl: string | null, openLabel: string) {
  const elements: Array<Record<string, unknown>> = [{ tag: 'markdown', content: text }];
  if (openUrl) {
    elements.push({
      tag: 'button',
      text: { tag: 'plain_text', content: openLabel },
      type: 'default',
      behaviors: [{ type: 'open_url', default_url: openUrl }],
    });
  }
  return { schema: '2.0', config: { summary: { content: summaryOf(text) } }, body: { direction: 'vertical', elements } };
}

function plainOf(text: string, openUrl: string | null, openLabel: string) {
  return { text: openUrl ? `${text}\n\n${openLabel}: ${openUrl}` : text };
}

/**
 * The reply as Feishu takes it. `openUrl` is the session's address in a direct chat, null in a group. `plainText` is a
 * direct chat with Show Orbit in Feishu off (§15.2): a text message with no link, as any chat message reads; pass it
 * with a null `openUrl`. Pure; exported for its spec.
 */
export function renderSessionReply(
  text: string,
  openUrl: string | null,
  plainText = false,
  locale: UiLanguage = 'en',
): FeishuMessageBody {
  const { t } = uiTranslator(locale);
  const openLabel = t('server.feishuOpenInOrbit');
  const cutNote = t('server.feishuReplyCutNote');
  const cutNoteGroup = t('server.feishuReplyCutNoteGroup');
  // Still the owner's own chat, so the cut note may say where the rest is.
  if (plainText) return renderPlainReply(text, null, cutNote, openLabel);
  const card = cardOf(text, openUrl, openLabel);
  if (contentBytes(card) <= FEISHU_CARD_MAX_BYTES) return { msgType: 'interactive', content: card };
  return renderPlainReply(text, openUrl, openUrl ? cutNote : cutNoteGroup, openLabel);
}

/** The reply as a text message, within 150 KB, cut with a note past that. */
function renderPlainReply(text: string, openUrl: string | null, note: string, openLabel: string): FeishuMessageBody {
  const plain = plainOf(text, openUrl, openLabel);
  if (contentBytes(plain) <= FEISHU_TEXT_MAX_BYTES) return { msgType: 'text', content: plain };
  // The longest head of the text that fits with the note, found by halving over its code points (never splitting one).
  const points = [...text];
  const fits = (n: number) =>
    contentBytes(plainOf(`${points.slice(0, n).join('').trimEnd()}\n\n${note}`, openUrl, openLabel)) <= FEISHU_TEXT_MAX_BYTES;
  let [low, high] = [0, points.length];
  while (low < high) {
    const mid = Math.ceil((low + high) / 2);
    if (fits(mid)) low = mid;
    else high = mid - 1;
  }
  return { msgType: 'text', content: plainOf(`${points.slice(0, low).join('').trimEnd()}\n\n${note}`, openUrl, openLabel) };
}
