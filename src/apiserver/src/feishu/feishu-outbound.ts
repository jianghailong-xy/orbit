import { createHash } from 'node:crypto';
import { addAbortSignal, type Readable } from 'node:stream';
import { setTimeout as sleep } from 'node:timers/promises';
import { Injectable, Logger } from '@nestjs/common';
import { feishuClient, type FeishuAppCredentials } from './feishu-open-platform';
import { feishuTiming, type FeishuTiming } from './feishu-timing';

/** What Feishu said to one send, reply or update. */
export type FeishuSendResult =
  | { ok: true; messageId: string | null }
  | { ok: false; status: number | null; feishuCode: number | null; feishuMsg: string };

/** What Feishu said to making a group. */
export type FeishuCreateChatResult = { ok: true; chatId: string | null } | Extract<FeishuSendResult, { ok: false }>;

/** One file of a message as Feishu serves it, or the code it refused with (null when it gave none). */
export type FeishuResource =
  | { ok: true; stream: Readable; contentType: string | null }
  | { ok: false; feishuCode: number | null };

/** Whether a person is in the app's availability scope in Feishu (§14.3); UNKNOWN when Feishu could not say. */
export type FeishuAvailability = 'IN_SCOPE' | 'NOT_IN_SCOPE' | 'UNKNOWN';

/** A message's body as Feishu takes it: its type (`text`, `interactive`, …) and its content, a JSON value. */
export interface FeishuMessageBody {
  msgType: string;
  content: unknown;
}

/**
 * Feishu's own de-duplication key for a send or a reply (`uuid` in the request body, at most 50 characters): Feishu
 * delivers one message per uuid within an hour. Derived from why the message is sent — never from the attempt — so the
 * same event processed again, a retry after a timeout whose request got through, and two replicas sending at once all
 * reach the person once (project instruction 15). A hex SHA-256 of the reasons, cut to 32 characters.
 */
export function feishuDedupeUuid(...why: string[]): string {
  return createHash('sha256').update(JSON.stringify(why)).digest('hex').slice(0, 32);
}

/** Retries of one request after a 429: Feishu's suggested wait each time, then the 429 is the answer. */
const RATE_LIMIT_RETRIES = 3;

interface Request {
  method: 'POST' | 'PATCH';
  url: string;
  params?: Record<string, string>;
  data: Record<string, unknown>;
}

/**
 * How long a 429 asks to wait (§6.3): Feishu's `x-ogw-ratelimit-reset` header, in seconds; `retry-after` likewise; its
 * absence the default. Exported for its spec.
 */
export function rateLimitWaitMs(headers: Record<string, unknown> | undefined, timing: FeishuTiming): number {
  for (const name of ['x-ogw-ratelimit-reset', 'retry-after']) {
    const seconds = Number(headers?.[name]);
    if (Number.isFinite(seconds) && seconds >= 0) return Math.max(seconds * 1000, 0);
  }
  return timing.rateLimitDefaultMs;
}

/**
 * The outbound client (docs/feishu-bot-design.md §6.3): send a message, reply to one (in its thread when asked), update
 * a card — as an app, through the SDK with its tenant_access_token, which it fetches and caches per app. Any replica
 * sends. A 429 waits the time Feishu suggests and tries again, a few times, and no cross-process token bucket is kept:
 * one account's volume is far below Feishu's limits. Nothing else is retried here; callers own their retries (the outbox,
 * F2). What is answered and logged carries Feishu's code and message, never a credential or a message's content.
 */
@Injectable()
export class FeishuOutbound {
  private readonly logger = new Logger(FeishuOutbound.name);

  /** The clocks, and how a 429's wait is waited: a spec replaces either. */
  timing: FeishuTiming = feishuTiming();
  wait: (ms: number) => Promise<unknown> = sleep;

  /**
   * `POST /open-apis/im/v1/messages`: to a user (`open_id`) or a chat (`chat_id`). `uuid` (feishuDedupeUuid) makes Feishu
   * deliver it once however often it is sent within an hour.
   */
  send(
    app: FeishuAppCredentials,
    to: { receiveIdType: 'open_id' | 'chat_id'; receiveId: string },
    body: FeishuMessageBody,
    { uuid }: { uuid?: string } = {},
  ): Promise<FeishuSendResult> {
    return this.call(app, {
      method: 'POST',
      url: 'open-apis/im/v1/messages',
      params: { receive_id_type: to.receiveIdType },
      data: { receive_id: to.receiveId, msg_type: body.msgType, content: JSON.stringify(body.content), ...(uuid ? { uuid } : {}) },
    });
  }

  /**
   * `POST /open-apis/im/v1/messages/:message_id/reply`; `replyInThread` answers in the message's thread (§8.2), and `uuid`
   * is Feishu's de-duplication key, as for `send`.
   */
  reply(
    app: FeishuAppCredentials,
    messageId: string,
    body: FeishuMessageBody,
    { replyInThread = false, uuid }: { replyInThread?: boolean; uuid?: string } = {},
  ): Promise<FeishuSendResult> {
    return this.call(app, {
      method: 'POST',
      url: `open-apis/im/v1/messages/${encodeURIComponent(messageId)}/reply`,
      data: { msg_type: body.msgType, content: JSON.stringify(body.content), reply_in_thread: replyInThread, ...(uuid ? { uuid } : {}) },
    });
  }

  /**
   * `GET /open-apis/im/v1/chats/:chat_id`: a group's name, and whether it is external (has people from another
   * organization, §8.1). Null when Feishu does not say — the permission not granted, the bot not in the group, Feishu
   * unreachable.
   */
  async chatInfo(app: FeishuAppCredentials, chatId: string): Promise<{ name: string | null; external: boolean } | null> {
    try {
      const answer = (await feishuClient(app).request({
        method: 'GET',
        url: `open-apis/im/v1/chats/${encodeURIComponent(chatId)}`,
      })) as { code?: unknown; data?: { name?: unknown; external?: unknown } } | null;
      if (answer?.code !== 0 || !answer.data) return null;
      const name = typeof answer.data.name === 'string' && answer.data.name.trim() !== '' ? answer.data.name.trim().slice(0, 200) : null;
      return { name, external: answer.data.external === true };
    } catch {
      this.logger.log(`feishu app ${app.appId}: a group's information could not be read`);
      return null;
    }
  }

  /**
   * `POST /open-apis/im/v1/chats`: a private group owned by `ownerOpenId`, who is its only member beside the bot. Needs
   * `im:chat:create` (or `im:chat`). Feishu makes one group per `uuid` and owner within 10 hours, so asking again is safe.
   */
  async createChat(
    app: FeishuAppCredentials, { name, ownerOpenId, uuid }: { name: string; ownerOpenId: string; uuid: string },
  ): Promise<FeishuCreateChatResult> {
    const result = await this.ask(app, {
      method: 'POST',
      url: 'open-apis/im/v1/chats',
      params: { user_id_type: 'open_id', uuid },
      data: { name, owner_id: ownerOpenId, chat_mode: 'group', chat_type: 'private' },
    });
    return result.ok ? { ok: true, chatId: typeof result.data?.chat_id === 'string' ? result.data.chat_id : null } : result;
  }

  /**
   * `GET /open-apis/im/v1/messages/:message_id/resources/:file_key`: a file a person sent, as a stream that fails once
   * `signal` aborts. Needs `im:message:readonly`. Feishu says why it refused in a JSON body, which arrives as a stream too.
   */
  async messageResource(
    app: FeishuAppCredentials, messageId: string, file: { type: 'image' | 'file'; key: string }, signal: AbortSignal,
  ): Promise<FeishuResource> {
    try {
      const answer = (await feishuClient(app).request({
        method: 'GET',
        url: `open-apis/im/v1/messages/${encodeURIComponent(messageId)}/resources/${encodeURIComponent(file.key)}`,
        params: { type: file.type },
        responseType: 'stream',
        $return_headers: true,
        signal,
      } as never)) as unknown as { data: Readable; headers: Record<string, unknown> };
      const type = answer.headers['content-type'];
      return {
        ok: true,
        stream: addAbortSignal(signal, answer.data),
        contentType: typeof type === 'string' ? type.split(';')[0]!.trim().toLowerCase() || null : null,
      };
    } catch (error) {
      const feishuCode = await refusalCode((error as { response?: { data?: unknown } } | null)?.response?.data, signal);
      this.logger.warn(`feishu app ${app.appId}: a message's file could not be downloaded (${feishuCode === null ? 'no answer' : `code ${feishuCode}`})`);
      return { ok: false, feishuCode };
    }
  }

  /** `PATCH /open-apis/im/v1/messages/:message_id`: replace a card the bot sent (§6.2). */
  updateCard(app: FeishuAppCredentials, messageId: string, card: unknown): Promise<FeishuSendResult> {
    return this.call(app, {
      method: 'PATCH',
      url: `open-apis/im/v1/messages/${encodeURIComponent(messageId)}`,
      data: { content: JSON.stringify(card) },
    });
  }

  /**
   * `POST /open-apis/interactive/v1/card/update`: replace the card a callback was clicked on, with the callback's own
   * update token (§7.1) — the late answer to a click Orbit could not answer within Feishu's 3 seconds. Feishu takes a
   * token for 30 minutes after the click and at most twice.
   */
  delayedUpdateCard(app: FeishuAppCredentials, token: string, card: unknown): Promise<FeishuSendResult> {
    return this.call(app, { method: 'POST', url: 'open-apis/interactive/v1/card/update', data: { token, card } });
  }

  /**
   * `GET /open-apis/contact/v3/users/:user_id` (open_id): a person's name in the app's tenant, for display (§5.1). Null
   * when Feishu does not say — the permission not granted, the person out of the app's range, Feishu unreachable.
   */
  async userName(app: FeishuAppCredentials, openId: string): Promise<string | null> {
    try {
      const answer = (await feishuClient(app).request({
        method: 'GET',
        url: `open-apis/contact/v3/users/${encodeURIComponent(openId)}`,
        params: { user_id_type: 'open_id' },
      })) as { code?: unknown; data?: { user?: { name?: unknown } } } | null;
      const name = answer?.code === 0 ? answer.data?.user?.name : undefined;
      return typeof name === 'string' && name.trim() !== '' ? name.trim().slice(0, 200) : null;
    } catch {
      this.logger.log(`feishu app ${app.appId}: a user's name could not be read`);
      return null;
    }
  }

  /**
   * `POST /open-apis/application/v6/applications/:app_id/visibility/check_white_black_list` (`user_id_type=open_id`,
   * body `{ user_ids: [openId] }`): whether a person is in the app's availability scope (§14.3), asked of Feishu on every
   * message, never cached. Needs `application:application:self_manage`. Feishu counts a person in when they are on the
   * white list or the paid list and not on the black list. UNKNOWN when Feishu does not say: an HTTP error or a non-zero
   * code (the permission not granted among them), a timeout, Feishu unreachable, or no entry for the person. The caller
   * treats UNKNOWN as NOT_IN_SCOPE.
   */
  async availability(app: FeishuAppCredentials, openId: string): Promise<FeishuAvailability> {
    if (openId === '') return 'UNKNOWN';
    try {
      const answer = (await feishuClient(app).request({
        method: 'POST',
        url: `open-apis/application/v6/applications/${encodeURIComponent(app.appId)}/visibility/check_white_black_list`,
        params: { user_id_type: 'open_id' },
        data: { user_ids: [openId] },
      })) as { code?: unknown; data?: { user_visibility_list?: unknown } } | null;
      if (answer?.code !== 0) {
        this.logger.log(`feishu app ${app.appId}: availability could not be checked (code ${String(answer?.code)})`);
        return 'UNKNOWN';
      }
      const list = Array.isArray(answer.data?.user_visibility_list) ? answer.data.user_visibility_list : [];
      const entry = list.find((item) => (item as { user_id?: unknown } | null)?.user_id === openId) as
        | { in_white_list?: unknown; in_black_list?: unknown; in_paid_list?: unknown }
        | undefined;
      if (!entry) return 'UNKNOWN';
      return (entry.in_white_list === true || entry.in_paid_list === true) && entry.in_black_list !== true ? 'IN_SCOPE' : 'NOT_IN_SCOPE';
    } catch (error) {
      const code = (error as { response?: { data?: { code?: unknown } } } | null)?.response?.data?.code;
      this.logger.log(`feishu app ${app.appId}: availability could not be checked (${code === undefined ? 'no answer' : `code ${String(code)}`})`);
      return 'UNKNOWN';
    }
  }

  /**
   * `GET /open-apis/im/v1/chats/:chat_id/members` (open_id): the people in a group, by name, for the confirm page's
   * allowed-senders picker (§8.1). At most 1000 of them, 100 a page. Null when Feishu does not say
   * (the permission not granted, the bot not in the group, Feishu unreachable).
   */
  async chatMembers(app: FeishuAppCredentials, chatId: string): Promise<Array<{ openId: string; name: string | null }> | null> {
    const members: Array<{ openId: string; name: string | null }> = [];
    let pageToken: string | undefined;
    try {
      for (let page = 0; page < 10; page++) {
        const answer = (await feishuClient(app).request({
          method: 'GET',
          url: `open-apis/im/v1/chats/${encodeURIComponent(chatId)}/members`,
          params: { member_id_type: 'open_id', page_size: '100', ...(pageToken ? { page_token: pageToken } : {}) },
        })) as { code?: unknown; data?: { items?: unknown; has_more?: unknown; page_token?: unknown } } | null;
        if (answer?.code !== 0 || !answer.data) return null;
        for (const item of Array.isArray(answer.data.items) ? answer.data.items : []) {
          const { member_id: openId, name } = (item ?? {}) as { member_id?: unknown; name?: unknown };
          if (typeof openId !== 'string' || openId === '') continue;
          members.push({ openId, name: typeof name === 'string' && name.trim() !== '' ? name.trim().slice(0, 200) : null });
        }
        pageToken = typeof answer.data.page_token === 'string' && answer.data.page_token !== '' ? answer.data.page_token : undefined;
        if (answer.data.has_more !== true || !pageToken) break;
      }
      return members;
    } catch {
      this.logger.log(`feishu app ${app.appId}: a group's members could not be read`);
      return null;
    }
  }

  private async call(app: FeishuAppCredentials, request: Request): Promise<FeishuSendResult> {
    const result = await this.ask(app, request);
    return result.ok ? { ok: true, messageId: typeof result.data?.message_id === 'string' ? result.data.message_id : null } : result;
  }

  private async ask(
    app: FeishuAppCredentials, request: Request,
  ): Promise<{ ok: true; data?: { message_id?: unknown; chat_id?: unknown } } | Extract<FeishuSendResult, { ok: false }>> {
    const client = feishuClient(app);
    for (let attempt = 0; ; attempt++) {
      let status: number | null = 200;
      let headers: Record<string, unknown> | undefined;
      let answer: unknown;
      try {
        answer = await client.request(request);
      } catch (error) {
        const response = (error as { response?: { status?: unknown; data?: unknown; headers?: Record<string, unknown> } } | null)?.response;
        if (!response) {
          const code = (error as { code?: unknown } | null)?.code;
          return { ok: false, status: null, feishuCode: null, feishuMsg: typeof code === 'string' ? code : 'no answer' };
        }
        status = typeof response.status === 'number' ? response.status : null;
        headers = response.headers;
        answer = response.data;
      }
      const { code, msg, data } = (answer && typeof answer === 'object' ? answer : {}) as { code?: unknown; msg?: unknown; data?: { message_id?: unknown; chat_id?: unknown } };
      if (status === 429 || code === 99991400) {
        const waitMs = rateLimitWaitMs(headers, this.timing);
        if (attempt < RATE_LIMIT_RETRIES && waitMs <= this.timing.rateLimitCapMs) {
          this.logger.log(`feishu app ${app.appId}: rate limited; trying again in ${waitMs}ms`);
          await this.wait(waitMs);
          continue;
        }
      }
      const feishuMsg = typeof msg === 'string' ? msg.slice(0, 500) : '';
      if (code === 0 && status !== null && status < 300) {
        return { ok: true, data };
      }
      return { ok: false, status, feishuCode: typeof code === 'number' ? code : null, feishuMsg };
    }
  }
}

/** The `code` of a refusal whose body is still a stream; null when it is not Feishu's JSON. */
async function refusalCode(body: unknown, signal: AbortSignal): Promise<number | null> {
  try {
    let text = '';
    for await (const chunk of addAbortSignal(signal, body as Readable)) {
      text += String(chunk);
      if (text.length > 64 * 1024) return null;
    }
    const code = (JSON.parse(text) as { code?: unknown } | null)?.code;
    return typeof code === 'number' ? code : null;
  } catch {
    return null;
  }
}
