/**
 * What Orbit relies on in DingTalk's answers and frames (docs/design/dingtalk-bot.md §1), in one place: its addresses, how a
 * refusal, the monthly quota and the IP ban are recognised, and the fields read from a Stream frame. A detail the
 * documentation leaves open, or that a real organization shows to differ (step S0), is changed here. Pure functions.
 *
 * Sources, under https://open.dingtalk.com/document/development/: `how-to-process-api-throttling-on-the-dingtalk-server`
 * and `call-frequency-limit` (quota, limits, ban), `robot-message-type` and `develop-stream-mode-push-server` (20001);
 * and https://open-dingtalk.github.io/developerpedia/docs/learn/stream/protocol/ (Stream).
 */

/** The API's address. A spec points it at the fake DingTalk with this variable, which nothing reads under NODE_ENV=production. */
export const DINGTALK_TEST_API_ENV = 'ORBIT_TEST_DINGTALK_API_URL';
export function dingtalkApiOrigin(): string {
  const fake = process.env.NODE_ENV === 'production' ? undefined : process.env[DINGTALK_TEST_API_ENV]?.trim();
  return fake ? fake.replace(/\/+$/, '') : 'https://api.dingtalk.com';
}

/** The old API's address, which only making a group without a template needs; the fake answers for it too. */
export function dingtalkOldApiOrigin(): string {
  const origin = dingtalkApiOrigin();
  return origin === 'https://api.dingtalk.com' ? 'https://oapi.dingtalk.com' : origin;
}

export const TOKEN_PATH = '/v1.0/oauth2/accessToken';
export const OPEN_CONNECTION_PATH = '/v1.0/gateway/connections/open';
export const SEND_TO_USERS_PATH = '/v1.0/robot/oToMessages/batchSend';
export const SEND_TO_GROUP_PATH = '/v1.0/robot/groupMessages/send';
/** Trade a picture's `downloadCode` for a temporary link (`development/download-the-file-content-of-the-robot-receiving-message`). */
export const DOWNLOAD_FILE_PATH = '/v1.0/robot/messageFiles/download';
export const REPLY_EMOTION_PATH = '/v1.0/robot/emotion/reply';
export const RECALL_EMOTION_PATH = '/v1.0/robot/emotion/recall';
export const CREATE_CARD_PATH = '/v1.0/card/ai/instances/createAndDeliver';
export const UPDATE_CARD_PATH = '/v1.0/card/ai/instances/update';
/** Make a group from a template (`development/create-a-scene-group`), and without one: the old API's, which takes the token in the URL. */
export const CREATE_TEMPLATE_GROUP_PATH = '/v1.0/im/sceneGroup/create';
export const CREATE_GROUP_PATH = '/chat/create';
/** The longest name each gives a group. */
export const TEMPLATE_GROUP_NAME_MAX = 30;
export const GROUP_NAME_MAX = 20;

/** The Stream topics Orbit subscribes to: a message to the bot, and a click on a card of it. */
export const BOT_MESSAGE_TOPIC = '/v1.0/im/bot/messages/get';
export const CARD_CLICK_TOPIC = '/v1.0/card/instances/callback';

type Json = Record<string, unknown>;
const objectOf = (v: unknown): Json | null => (v && typeof v === 'object' && !Array.isArray(v) ? (v as Json) : null);
const text = (v: unknown): string => (typeof v === 'string' ? v : typeof v === 'number' ? String(v) : '');

/** DingTalk's text is kept to this many characters wherever it is repeated. */
const MAX_TEXT = 500;

export function parseObject(raw: string): Json | null {
  try {
    return objectOf(JSON.parse(raw));
  } catch {
    return null;
  }
}

/** What one HTTP answer of DingTalk's means. */
export type Verdict =
  | { kind: 'ok'; body: Json }
  /** This server's address is refused for five minutes, whatever it calls and as whichever app. */
  | { kind: 'banned' }
  /** The organization is over its monthly quota of API calls. */
  | { kind: 'quota'; code: string; message: string }
  /** One of the limits per second: nothing was done, and a second later it may be. */
  | { kind: 'throttled'; code: string; message: string }
  /** The access token is no longer good. */
  | { kind: 'token'; code: string; message: string }
  | { kind: 'refused'; code: string; message: string }
  /** Not an answer DingTalk's API gives. */
  | { kind: 'unreadable'; reason: string };

/** The new API's codes, and the old API's numbers for the same. */
const QUOTA_CODES: ReadonlySet<string> = new Set(['Forbidden.AccessDenied.ApiCountLimitForOrg', '90020']);
const THROTTLE_CODES: ReadonlySet<string> = new Set([
  'Forbidden.AccessDenied.QpsLimitForAppkeyAndApi', '90018', 'Forbidden.AccessDenied.QpsLimitForApi', '90002',
]);
const TOKEN_CODES: ReadonlySet<string> = new Set(['InvalidAuthentication', '40014']);
/**
 * What `development/the-robot-sends-a-group-message` answers when the group is gone or the bot is no longer in it. Nothing
 * else says so: DingTalk has no event for a bot that was removed. The first is what a removed bot was really answered; the
 * document does not list it.
 */
export const GROUP_GONE_CODES: ReadonlySet<string> = new Set([
  'resource.not.found', 'group.disbanded', 'bot.stopped', 'resource.unavailable', 'invalid.openConversationId',
]);

/**
 * Read an HTTP answer. The ban is documented both as an HTML page and as `{"status":1111,…}`, with no HTTP status given,
 * so either counts whatever the status is; an API answer is never HTML. A refusal is `{code, message}`, or
 * `{errcode, errmsg}` from the old API, where 0 is success.
 */
export function readAnswer(status: number, contentType: string, raw: string): Verdict {
  const body = parseObject(raw);
  if (!body) {
    const html = /^\s*<(!doctype\s+html|html)\b/i.test(raw) || /^text\/html\b/i.test(contentType);
    return html ? { kind: 'banned' } : { kind: 'unreadable', reason: `HTTP ${status} with something that is not JSON` };
  }
  if (text(body.status) === '1111') return { kind: 'banned' };
  const errcode = text(body.errcode);
  const code = text(body.code) || (errcode === '0' ? '' : errcode);
  const ok = status >= 200 && status < 300;
  if (ok && code === '') return { kind: 'ok', body };
  const refusal = { code: (code || `HTTP ${status}`).slice(0, 200), message: (text(body.message) || text(body.errmsg)).slice(0, MAX_TEXT) };
  if (QUOTA_CODES.has(code)) return { kind: 'quota', ...refusal };
  if (THROTTLE_CODES.has(code)) return { kind: 'throttled', ...refusal };
  if (TOKEN_CODES.has(code)) return { kind: 'token', ...refusal };
  return { kind: 'refused', ...refusal };
}

/** One frame DingTalk pushes down a Stream connection. */
export interface StreamFrame {
  type: string;
  topic: string;
  messageId: string;
  /** The payload as it came, a JSON string. */
  data: string;
}

export function readFrame(raw: string): StreamFrame | null {
  const frame = parseObject(raw);
  const headers = objectOf(frame?.headers);
  if (!frame || !headers) return null;
  return { type: text(frame.type), topic: text(headers.topic), messageId: text(headers.messageId), data: text(frame.data) };
}

/** The answer to a frame. */
export function frameReply(messageId: string, code: 200 | 404, data: string): string {
  return JSON.stringify({ code, headers: { contentType: 'application/json', messageId }, message: code === 200 ? 'OK' : 'topic not found', data });
}
/** What a bot message and a click are acknowledged with. */
export const MESSAGE_ACK = '{"response": null}';

/** What Orbit reads of a message to the bot as it arrives. */
export interface InboundFacts {
  /** `data.msgId`: the same on a redelivery, unlike the frame's `headers.messageId`. Null when there is none to go by. */
  msgId: string | null;
  robotCode: string | null;
  /**
   * The organization is over its quota, so the message came without its text: error code 20001. The two pages that
   * describe it name the field differently (`errCode`, `errorCode`), so either counts.
   */
  overQuota: boolean;
  chat: 'DIRECT' | 'GROUP' | 'OTHER';
}

export function readInbound(data: unknown): InboundFacts {
  const d = objectOf(data) ?? {};
  const msgId = text(d.msgId).trim();
  const robotCode = text(d.robotCode).trim();
  const conversation = text(d.conversationType);
  return {
    msgId: msgId !== '' && msgId.length <= 256 ? msgId : null,
    robotCode: robotCode !== '' && robotCode.length <= 200 ? robotCode : null,
    overQuota: [d.errCode, d.errorCode].some((code) => text(code) === '20001'),
    chat: conversation === '1' ? 'DIRECT' : conversation === '2' ? 'GROUP' : 'OTHER',
  };
}

/** A quote as a message carries it: `key` is the processQueryKey of the message quoted, when DingTalk gave one (§1, F6). */
export interface InboundQuote {
  key: string | null;
}

/** What the router reads of a message, beyond what `readInbound` keeps on the app. */
export interface InboundMessage {
  conversationId: string | null;
  /** The group's name; a direct message has none. */
  chatName: string | null;
  /** The sender's userId in the app's organization. Empty until the app is published and for people outside it (F11). */
  staffId: string | null;
  corpId: string | null;
  nick: string | null;
  /** When it was sent, by DingTalk's clock. */
  createAt: Date | null;
  /** The words of a text or rich text message, trimmed; empty for a picture alone, null for a message of any other type. */
  text: string | null;
  /** The download codes of its pictures, in order. */
  images: string[];
  quote: InboundQuote | null;
  /** Where one answer may be posted without a message id coming back, while it is still good. */
  webhook: string | null;
}

/**
 * The message, field by field. A message quotes another when anything on it says so, whether or not a usable id came
 * with it. The quoted message's own fields (`originalMsgId`, `text.repliedMsg`) name nothing Orbit has (§5, rule 2), so
 * they are read for that alone.
 */
export function readMessage(data: unknown, now: Date = new Date()): InboundMessage {
  const d = objectOf(data) ?? {};
  // A text message's fields are under `text`, a picture's and a rich text's under `content`.
  const body = objectOf(d.text) ?? objectOf(d.content) ?? {};
  const field = (v: unknown, max = 512): string | null => {
    const value = text(v).trim();
    return value !== '' && value.length <= max ? value : null;
  };
  const key = field(d.originalProcessQueryKey);
  const quoted = body.isReplyMsg === true || objectOf(body.repliedMsg) !== null || key !== null || field(d.originalMsgId) !== null;
  const createAt = Number(d.createAt);
  const expires = Number(d.sessionWebhookExpiredTime);
  const usable = !Number.isFinite(expires) || expires > now.getTime();
  return {
    conversationId: field(d.conversationId),
    chatName: field(d.conversationTitle, 200),
    staffId: field(d.senderStaffId, 200),
    corpId: field(d.senderCorpId, 200),
    nick: field(d.senderNick, 200),
    createAt: Number.isFinite(createAt) && createAt > 0 && createAt < 8.64e15 ? new Date(createAt) : null,
    ...readContent(text(d.msgtype), body, text(d.conversationType) === '2'),
    quote: quoted ? { key } : null,
    webhook: usable ? webhookUrl(d.sessionWebhook) : null,
  };
}

/**
 * The words and the pictures of a message. A rich text is a list of items, each with words or a picture. In a group its first
 * item is the mention that brought it here ("@" and the bot's name), which DingTalk takes off a text message only.
 */
function readContent(msgtype: string, body: Json, inGroup: boolean): Pick<InboundMessage, 'text' | 'images'> {
  if (msgtype === 'text') return { text: text(body.content).trim(), images: [] };
  if (msgtype === 'picture') return { text: '', images: [text(body.downloadCode)] };
  const items = msgtype === 'richText' && Array.isArray(body.richText) ? body.richText.map((item) => objectOf(item) ?? {}) : [];
  const words = items.map((item, i) => (inGroup && i === 0 ? text(item.text).trim().replace(/^@\S+/, '') : text(item.text)).trim()).filter((word) => word !== '').join(' ');
  const images = items.filter((item) => item.type === 'picture').map((item) => text(item.downloadCode));
  return { text: words === '' && images.length === 0 ? null : words, images };
}

/** A sessionWebhook as DingTalk gives it: https at one of its own hosts, or the fake's address in a spec. */
function webhookUrl(value: unknown): string | null {
  const raw = text(value);
  if (!URL.canParse(raw)) return null;
  const url = new URL(raw);
  const dingtalks = url.protocol === 'https:' && url.port === '' && url.hostname.endsWith('.dingtalk.com');
  return dingtalks || url.origin === new URL(dingtalkApiOrigin()).origin ? url.href : null;
}

/** The people a send named whom DingTalk did not deliver it to, though it answered 200 (§1, F10). */
export function undeliveredTo(body: Json): { invalid: string[]; flowControlled: string[] } {
  const ids = (v: unknown) => (Array.isArray(v) ? v.map(text).filter((id) => id !== '') : []);
  return { invalid: ids(body.invalidStaffIdList), flowControlled: ids(body.flowControlledStaffIdList) };
}

/** The id of a group just made, as its messages will name it. The two APIs spell the field differently. */
export function readNewGroup(body: Json): string | null {
  return text(body.open_conversation_id) || text(body.openConversationId) || null;
}

/** Whether DingTalk took a card for the one person it was for: `success` on top does not say so (§7.1, answer 4). */
export function readCardDelivery(body: Json): { ok: true; carrierId: string | null } | { ok: false; reason: string } {
  const result = objectOf(body.result);
  const [delivery] = Array.isArray(result?.deliverResults) ? result.deliverResults.map(objectOf) : [];
  if (delivery?.success === true) return { ok: true, carrierId: text(delivery.carrierId) || null };
  return { ok: false, reason: text(delivery?.errorMsg).slice(0, MAX_TEXT) };
}

/** A click on a card, read. */
export interface CardClick {
  /** The card, by the outTrackId Orbit gave it. */
  outTrackId: string | null;
  /** Who clicked, and in which organization: the callback's outer fields, which DingTalk writes. */
  staffId: string | null;
  corpId: string | null;
  /** The button's name. */
  action: string | null;
  /** Everything the button itself sent, unread: what it carries beside its name is never followed. */
  sent: unknown;
}

/**
 * A click as it arrives (§7.1, answer 1). `value` and `content` are what the card sent, so nothing about who clicked is
 * read from them. A clicker's id of another kind than the owner was bound by (`userIdType` 1) names nobody.
 */
export function readClick(data: unknown): CardClick {
  const d = objectOf(data) ?? {};
  const id = (v: unknown): string | null => {
    const value = text(v).trim();
    return value !== '' && value.length <= 200 ? value : null;
  };
  const value = parseObject(text(d.value));
  const action = objectOf(objectOf(value?.a2uiEvent)?.action);
  return {
    outTrackId: id(d.outTrackId),
    staffId: text(d.userIdType) === '1' ? id(d.userId) : null,
    corpId: id(d.corpId),
    action: id(action?.name),
    sent: [value, parseObject(text(d.content))],
  };
}
