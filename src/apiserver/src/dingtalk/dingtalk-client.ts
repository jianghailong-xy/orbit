import { setTimeout as sleep } from 'node:timers/promises';
import { Injectable, Logger } from '@nestjs/common';
import { PrismaService } from '../prisma/prisma.service';
import { uiTranslator } from '../common/ui-language';
import { DingTalkLimiter } from './dingtalk-limiter';
import {
  BOT_MESSAGE_TOPIC, CARD_CLICK_TOPIC, CREATE_CARD_PATH, CREATE_GROUP_PATH, CREATE_TEMPLATE_GROUP_PATH, DOWNLOAD_FILE_PATH, OPEN_CONNECTION_PATH, RECALL_EMOTION_PATH, REPLY_EMOTION_PATH, SEND_TO_GROUP_PATH, SEND_TO_USERS_PATH, TOKEN_PATH, UPDATE_CARD_PATH,
  dingtalkApiOrigin, dingtalkOldApiOrigin, readAnswer, readCardDelivery, readNewGroup, undeliveredTo,
} from './dingtalk-protocol';

export interface DingTalkCredentials {
  clientId: string;
  clientSecret: string;
}

/** Why a call to DingTalk did not do what was asked. */
export type DingTalkFailure =
  /**
   * DingTalk refused it, for the reason it gave; `transient` when that is a limit per second or an error of its own (5xx),
   * and `unsure` when that error does not prove that nothing was done (a 5xx other than 503).
   */
  | { ok: false; kind: 'refused'; code: string; message: string; transient?: true; unsure?: true }
  /** The organization is over its monthly quota. */
  | { ok: false; kind: 'quota'; code: string; message: string }
  /** DingTalk refuses this server's address until then: found out by this call, or known, in which case it was not made. */
  | { ok: false; kind: 'banned'; until: Date }
  /** This server's own limit was full for too long: the call was not made. */
  | { ok: false; kind: 'busy' }
  /** No usable answer came, so whether DingTalk acted on it is not known; `unsent` when the call itself never left. */
  | { ok: false; kind: 'unknown'; reason: string; unsent?: true };

type Answer = { ok: true; body: Record<string, unknown> } | DingTalkFailure;

export type DingTalkSendResult =
  /** `messageKey` is what a quoted reply names it by: a message's processQueryKey, a card's carrierId (§7.1, answer 2). */
  | { ok: true; messageKey: string | null }
  | DingTalkFailure
  /** DingTalk took the send and did not deliver it to this person (§1, F10). */
  | { ok: false; kind: 'undelivered'; reason: 'INVALID_RECIPIENT' | 'FLOW_CONTROLLED' }
  /** The same for a card, for the reason DingTalk gave. */
  | { ok: false; kind: 'undelivered'; reason: 'CARD'; message: string };

/** Whether a message that failed this way may be in the chat all the same, so that sending it again could repeat it. */
export function mayHaveArrived(failure: Exclude<DingTalkSendResult, { ok: true }>): boolean {
  return (failure.kind === 'unknown' && !failure.unsent) || (failure.kind === 'refused' && failure.unsure === true);
}

/** A failure in words that carry no credential, for a log, `last_error` or a person. */
export function describeFailure(failure: Exclude<DingTalkSendResult, { ok: true }>): string {
  switch (failure.kind) {
    case 'refused':
    case 'quota':
      return `DingTalk error ${failure.code}: ${failure.message || 'no reason given'}`;
    case 'banned':
      return 'DingTalk is refusing every call from this server for now';
    case 'busy':
      return 'This server is making too many calls to DingTalk';
    case 'unknown':
      return `Orbit got no usable answer from DingTalk: ${failure.reason}`;
    case 'undelivered':
      if (failure.reason === 'CARD') return `DingTalk did not deliver the card: ${failure.message || 'no reason given'}`;
      return failure.reason === 'INVALID_RECIPIENT'
        ? 'DingTalk does not know this recipient in the app’s organization'
        : 'DingTalk held the message back: too many were sent to this recipient';
  }
}

/**
 * How long one request may take: a save waits on it, and a DingTalk that does not answer is a failure. Clearly longer than
 * the 10 to 11 seconds `fetch` gives a connection, so one that is never made (its packets are dropped) ends as
 * UND_ERR_CONNECT_TIMEOUT, which proves that nothing was sent, and not as an answer that did not come.
 */
const REQUEST_TIMEOUT_MS = 15_000;
/**
 * Tries after a limit per second, a second apart as DingTalk advises. It did nothing with the refused call. None starts
 * later than REQUEST_TIMEOUT_MS after the first asked for its turn: a send is up to four of these calls, and has to be over
 * well within `outboxLeaseMs`.
 */
const THROTTLE_RETRIES = 2;
/** How a call is made. */
interface CallOptions {
  /** Ends the call sooner than its own timeout. */
  signal?: AbortSignal;
  /** The call can be left out: it waits for no turn (DingTalkLimiter.admitSpare), and one that is refused is not made again. */
  spare?: boolean;
}
/** A cached access token is replaced this long before it runs out. */
const TOKEN_MARGIN_MS = 5 * 60_000;

/**
 * Every HTTP call Orbit makes to DingTalk (docs/design/dingtalk-bot.md §3.2, §6), each after the deployment's limiter let it
 * through (DingTalkLimiter). An answer that says this server's address is refused opens the breaker; one that says the
 * organization is over its quota is written to the app (`quota_exceeded_at`). Access tokens are cached per app, in this
 * process only. Nothing logged or answered here carries a secret, a token, a connection ticket or a message's text.
 */
@Injectable()
export class DingTalkClient {
  private readonly logger = new Logger(DingTalkClient.name);
  private readonly tokens = new Map<string, { secret: string; token: string; expiresAt: number }>();

  constructor(
    private readonly prisma: PrismaService,
    private readonly limiter: DingTalkLimiter,
  ) {}

  /** Trade the credentials for an access token, asking DingTalk whatever is cached: what a save does before it stores them. */
  async checkCredentials(app: DingTalkCredentials): Promise<{ ok: true } | DingTalkFailure> {
    this.tokens.delete(app.clientId);
    const token = await this.accessToken(app);
    return token.ok ? { ok: true } : token;
  }

  /** An address and a ticket for one Stream connection. The ticket works once, for 90 seconds, and is never kept. */
  async openConnection(app: DingTalkCredentials): Promise<{ ok: true; url: URL } | DingTalkFailure> {
    const answer = await this.request(app.clientId, OPEN_CONNECTION_PATH, {
      clientId: app.clientId,
      clientSecret: app.clientSecret,
      subscriptions: [BOT_MESSAGE_TOPIC, CARD_CLICK_TOPIC].map((topic) => ({ type: 'CALLBACK', topic })),
      ua: 'orbit-apiserver/1',
    });
    if (!answer.ok) return answer;
    const { endpoint, ticket } = answer.body;
    if (typeof endpoint !== 'string' || typeof ticket !== 'string' || !URL.canParse(endpoint)) {
      return { ok: false, kind: 'unknown', reason: 'an answer without an endpoint and a ticket' };
    }
    const url = new URL(endpoint);
    url.searchParams.set('ticket', ticket);
    return { ok: true, url };
  }

  /**
   * One message to one person in their chat with the bot. HTTP 200 is not delivery: the person can be on one of the
   * answer's two lists of those it was not delivered to. DingTalk has no de-duplication key for these, so an `unknown`
   * result must not be sent again.
   */
  async sendToUser(
    app: DingTalkCredentials & { robotCode: string | null },
    staffId: string,
    message: { msgKey: string; msgParam: Record<string, unknown> },
  ): Promise<DingTalkSendResult> {
    const answer = await this.withToken(app, SEND_TO_USERS_PATH, {
      robotCode: app.robotCode ?? app.clientId,
      userIds: [staffId],
      msgKey: message.msgKey,
      msgParam: JSON.stringify(message.msgParam),
    });
    if (!answer.ok) return answer;
    await this.tookASend(app.clientId);
    const { invalid, flowControlled } = undeliveredTo(answer.body);
    if (invalid.includes(staffId)) return { ok: false, kind: 'undelivered', reason: 'INVALID_RECIPIENT' };
    if (flowControlled.includes(staffId)) return { ok: false, kind: 'undelivered', reason: 'FLOW_CONTROLLED' };
    const { processQueryKey } = answer.body;
    return { ok: true, messageKey: typeof processQueryKey === 'string' ? processQueryKey : null };
  }

  /** One message to a group the bot is in, by the id its messages name it by. What is said of `sendToUser` holds here too. */
  async sendToGroup(
    app: DingTalkCredentials & { robotCode: string | null },
    conversationId: string,
    message: { msgKey: string; msgParam: Record<string, unknown> },
  ): Promise<DingTalkSendResult> {
    const answer = await this.withToken(app, SEND_TO_GROUP_PATH, {
      robotCode: app.robotCode ?? app.clientId,
      openConversationId: conversationId,
      msgKey: message.msgKey,
      msgParam: JSON.stringify(message.msgParam),
    });
    if (!answer.ok) return answer;
    await this.tookASend(app.clientId);
    const { processQueryKey } = answer.body;
    return { ok: true, messageKey: typeof processQueryKey === 'string' ? processQueryKey : null };
  }

  /**
   * Make a group whose owner and only member is `staffId`: from the template, whose bots join with it, or without one, in which
   * case the bot is not in it. Only a template's takes a `uuid` to be made once by, so an `unknown` result must not be asked for again.
   */
  async createGroup(
    app: DingTalkCredentials, group: { name: string; staffId: string; templateId: string | null; uuid: string },
  ): Promise<{ ok: true; conversationId: string } | DingTalkFailure> {
    const { name, staffId, templateId, uuid } = group;
    const answer = templateId === null
      ? await this.withToken(app, (token) => `${dingtalkOldApiOrigin()}${CREATE_GROUP_PATH}?access_token=${encodeURIComponent(token)}`, { name, owner: staffId, useridlist: [staffId] })
      : await this.withToken(app, CREATE_TEMPLATE_GROUP_PATH, { title: name, template_id: templateId, owner_user_id: staffId, user_ids: [staffId], uuid });
    if (!answer.ok) return answer;
    const conversationId = readNewGroup(answer.body);
    return conversationId === null ? { ok: false, kind: 'unknown', reason: 'an answer without the group’s id' } : { ok: true, conversationId };
  }

  /**
   * One JSON card to one person in their chat with the bot, or to a group the bot is in, whose clicks come back over the
   * app's connection. A create sent again delivers a second card (§1, F10), so an `unknown` result must not be. `messages`
   * are the A2UI messages that draw it; `summary` stands for it in the chat list and in the phone's banner. One that is
   * `quiet` has no banner, and is a call that can be left out.
   */
  async sendCard(
    app: DingTalkCredentials & { robotCode: string | null },
    target: string | { groupConversationId: string },
    card: { outTrackId: string; summary: string; messages: Record<string, unknown>[]; quiet?: boolean },
  ): Promise<DingTalkSendResult> {
    const robotCode = app.robotCode ?? app.clientId;
    const spaceModel = {
      supportForward: false,
      lastMessageI18n: { ZH_CN: card.summary, EN_US: card.summary },
      notification: { alertContent: card.summary, notificationOff: card.quiet === true },
    };
    const destination = typeof target === 'string'
      ? {
        openSpaceId: `dtv1.card//im_robot.${target}`,
        imRobotOpenSpaceModel: spaceModel,
        imRobotOpenDeliverModel: { robotCode },
      }
      : {
        openSpaceId: `dtv1.card//im_group.${target.groupConversationId}`,
        imGroupOpenSpaceModel: spaceModel,
        imGroupOpenDeliverModel: { robotCode },
      };
    const answer = await this.withToken(app, CREATE_CARD_PATH, {
      outTrackId: card.outTrackId,
      ...destination,
      protocolVersion: '1.0',
      flowStatus: 'PROCESSING',
      callbackType: 'STREAM',
      userIdType: 1,
      summary: card.summary,
      a2uiMessages: card.messages.map((message) => JSON.stringify(message)),
    }, 'POST', { spare: card.quiet });
    if (!answer.ok) return answer;
    await this.tookASend(app.clientId);
    const delivery = readCardDelivery(answer.body);
    return delivery.ok
      ? { ok: true, messageKey: delivery.carrierId }
      : { ok: false, kind: 'undelivered', reason: 'CARD', message: delivery.reason };
  }

  /** Attach DingTalk's built-in thinking status badge (`2659900`) to an inbound message. Best-effort spare call. */
  async replyEmotion(
    app: DingTalkCredentials & { robotCode: string | null },
    conversationId: string,
    msgId: string,
  ): Promise<{ ok: true } | DingTalkFailure> {
    return this.emotion(app, REPLY_EMOTION_PATH, conversationId, msgId, { spare: true });
  }

  /** Remove the thinking status badge previously attached to an inbound message. */
  async recallEmotion(
    app: DingTalkCredentials & { robotCode: string | null },
    conversationId: string,
    msgId: string,
  ): Promise<{ ok: true } | DingTalkFailure> {
    return this.emotion(app, RECALL_EMOTION_PATH, conversationId, msgId);
  }

  private async emotion(
    app: DingTalkCredentials & { robotCode: string | null },
    path: string,
    openConversationId: string,
    openMsgId: string,
    how?: CallOptions,
  ): Promise<{ ok: true } | DingTalkFailure> {
    const emotionName = uiTranslator('zh-Hans').t('server.dingtalkEmotionThinking');
    const answer = await this.withToken(app, path, {
      robotCode: app.robotCode ?? app.clientId,
      openConversationId,
      openMsgId,
      emotionType: 2,
      emotionName,
      textEmotion: {
        emotionId: '2659900',
        emotionName,
        text: emotionName,
        backgroundId: 'im_bg_1',
      },
    }, 'POST', how);
    return answer.ok ? { ok: true } : answer;
  }

  /** Draw a card that is in the chat for the last time. Safe to repeat: DingTalk applies one `outUpdateId` once (§1, F10). */
  async finishCard(app: DingTalkCredentials, outTrackId: string, outUpdateId: string, messages: Record<string, unknown>[]): Promise<{ ok: true } | DingTalkFailure> {
    return this.updateCard(app, { outTrackId, outUpdateId, flowStatus: 'FINISH' }, messages);
  }

  /** The same for a card that will be drawn again: a call that can be left out. */
  async redrawCard(app: DingTalkCredentials, outTrackId: string, outUpdateId: string, messages: Record<string, unknown>[]): Promise<{ ok: true } | DingTalkFailure> {
    return this.updateCard(app, { outTrackId, outUpdateId, flowStatus: 'INPUTTING' }, messages, { spare: true });
  }

  private async updateCard(app: DingTalkCredentials, update: Record<string, unknown>, messages: Record<string, unknown>[], how?: CallOptions): Promise<{ ok: true } | DingTalkFailure> {
    const answer = await this.withToken(app, UPDATE_CARD_PATH, { ...update, a2uiMessages: messages.map((message) => JSON.stringify(message)) }, 'PUT', how);
    return answer.ok ? { ok: true } : answer;
  }

  /** Where a picture of a message may be fetched from, for a while: a link that needs no token, and is itself a credential. */
  async fileLink(app: DingTalkCredentials & { robotCode: string | null }, downloadCode: string, signal: AbortSignal): Promise<{ ok: true; link: string } | DingTalkFailure> {
    const answer = await this.withToken(app, DOWNLOAD_FILE_PATH, { downloadCode, robotCode: app.robotCode ?? app.clientId }, 'POST', { signal });
    if (!answer.ok) return answer;
    const { downloadUrl } = answer.body;
    return typeof downloadUrl === 'string' ? { ok: true, link: downloadUrl } : { ok: false, kind: 'unknown', reason: 'an answer without a link' };
  }

  /** DingTalk took a send, so the organization is not over its quota. */
  private async tookASend(clientId: string): Promise<void> {
    await this.prisma.$executeRaw`
      UPDATE "dingtalk_app" SET "quota_exceeded_at" = NULL WHERE "client_id" = ${clientId} AND "quota_exceeded_at" IS NOT NULL`;
  }

  /**
   * One line back into the chat a message came from, through the `sessionWebhook` that message carried (readMessage). It
   * is not counted against the quota (§7.1, answer 5), and it returns no id, so nothing a person may quote goes this way.
   */
  async answerByWebhook(clientId: string, webhook: string, content: string): Promise<{ ok: true } | DingTalkFailure> {
    const answer = await this.request(clientId, webhook, { msgtype: 'text', text: { content } });
    return answer.ok ? { ok: true } : answer;
  }

  private async accessToken(app: DingTalkCredentials, how?: CallOptions): Promise<{ ok: true; token: string } | DingTalkFailure> {
    const cached = this.tokens.get(app.clientId);
    if (cached && cached.secret === app.clientSecret && cached.expiresAt > Date.now()) return { ok: true, token: cached.token };
    const answer = await this.request(app.clientId, TOKEN_PATH, { appKey: app.clientId, appSecret: app.clientSecret }, undefined, how);
    if (!answer.ok) return answer;
    const { accessToken: token, expireIn } = answer.body;
    if (typeof token !== 'string' || token === '') return { ok: false, kind: 'unknown', reason: 'an answer without an access token' };
    const lifeMs = typeof expireIn === 'number' ? expireIn * 1_000 - TOKEN_MARGIN_MS : 0;
    this.tokens.set(app.clientId, { secret: app.clientSecret, token, expiresAt: Date.now() + lifeMs });
    return { ok: true, token };
  }

  /** A call as the app; a cached token DingTalk no longer takes is replaced, once. */
  private async withToken(app: DingTalkCredentials, path: string | ((token: string) => string), body: Record<string, unknown>, method: 'POST' | 'PUT' = 'POST', how?: CallOptions): Promise<Answer> {
    for (let attempt = 0; ; attempt++) {
      const token = await this.accessToken(app, how);
      // Without a token the call was never made, whatever became of the token's own.
      if (!token.ok) return notMade(token);
      let stale = false;
      const answer = await this.request(app.clientId, typeof path === 'string' ? path : path(token.token), body, { method, token: token.token, onStaleToken: () => { stale = true; } }, how);
      if (!stale || attempt > 0) return answer;
      this.tokens.delete(app.clientId);
    }
  }

  private async request(
    clientId: string,
    path: string,
    body: Record<string, unknown>,
    auth?: { method: 'POST' | 'PUT'; token: string; onStaleToken: () => void },
    how: CallOptions = {},
  ): Promise<Answer> {
    const asked = Date.now();
    for (let attempt = 0; ; attempt++) {
      const admission = await (how.spare ? this.limiter.admitSpare(clientId) : this.limiter.admit(clientId));
      if (admission.kind === 'banned') return { ok: false, kind: 'banned', until: admission.until };
      if (admission.kind === 'busy') return { ok: false, kind: 'busy' };
      let response: Response;
      let raw: string;
      try {
        response = await fetch(new URL(path, dingtalkApiOrigin()), {
          method: auth?.method ?? 'POST',
          headers: {
            'content-type': 'application/json',
            // Without it the gateway answers XML.
            accept: 'application/json',
            ...(auth ? { 'x-acs-dingtalk-access-token': auth.token } : {}),
          },
          body: JSON.stringify(body),
          signal: AbortSignal.any([AbortSignal.timeout(REQUEST_TIMEOUT_MS), ...(how.signal ? [how.signal] : [])]),
        });
        raw = await response.text();
      } catch (error) {
        const reason = transportReason(error);
        return { ok: false, kind: 'unknown', reason, ...(NOT_CONNECTED.has(reason) ? { unsent: true as const } : {}) };
      }
      const verdict = readAnswer(response.status, response.headers.get('content-type') ?? '', raw);
      switch (verdict.kind) {
        case 'ok':
          return { ok: true, body: verdict.body };
        case 'banned':
          return { ok: false, kind: 'banned', until: await this.limiter.ban() };
        case 'quota':
          this.logger.warn(`dingtalk app ${clientId}: its organization is over DingTalk's monthly quota of API calls (${verdict.code})`);
          await this.prisma.$executeRaw`UPDATE "dingtalk_app" SET "quota_exceeded_at" = now() WHERE "client_id" = ${clientId}`;
          return { ok: false, kind: 'quota', code: verdict.code, message: verdict.message };
        case 'throttled':
          if (!how.spare && attempt < THROTTLE_RETRIES && Date.now() - asked < REQUEST_TIMEOUT_MS) {
            await sleep(1_000 + Math.random() * 250);
            continue;
          }
          return { ok: false, kind: 'refused', code: verdict.code, message: verdict.message, transient: true };
        case 'token':
          auth?.onStaleToken();
          return { ok: false, kind: 'refused', code: verdict.code, message: verdict.message };
        case 'refused':
          return {
            ok: false, kind: 'refused', code: verdict.code, message: verdict.message,
            ...(response.status >= 500 ? { transient: true as const } : {}),
            ...(response.status >= 500 && response.status !== 503 ? { unsure: true as const } : {}),
          };
        case 'unreadable':
          return { ok: false, kind: 'unknown', reason: verdict.reason };
      }
    }
  }
}

/**
 * The transport's codes for a connection that was never made, so nothing was sent on it. `fetch` tries every address of the
 * host and answers one of these when none connects. ETIMEDOUT is not one: a connection that was made can end with it too.
 */
const NOT_CONNECTED: ReadonlySet<string> = new Set([
  'ECONNREFUSED', 'ENOTFOUND', 'EAI_AGAIN', 'EHOSTUNREACH', 'ENETUNREACH', 'UND_ERR_CONNECT_TIMEOUT',
]);

function notMade(failure: DingTalkFailure): DingTalkFailure {
  if (failure.kind === 'unknown') return { ...failure, unsent: true };
  if (failure.kind === 'refused') return { ...failure, unsure: undefined };
  return failure;
}

/** Why no answer came: the transport's own code (ECONNREFUSED, ENOTFOUND, …) or a timeout. Never the request. */
function transportReason(error: unknown): string {
  const e = error as { name?: unknown; cause?: { code?: unknown } } | null;
  if (e?.name === 'TimeoutError') return `no answer within ${REQUEST_TIMEOUT_MS / 1_000}s`;
  return typeof e?.cause?.code === 'string' ? e.cause.code : 'no answer';
}
