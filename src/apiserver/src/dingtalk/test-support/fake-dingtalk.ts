import { spawn, type ChildProcess } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { once } from 'node:events';
import http from 'node:http';
import { connect, type AddressInfo, type Socket } from 'node:net';
import { setTimeout as sleep } from 'node:timers/promises';
import { BOT_MESSAGE_TOPIC, CARD_CLICK_TOPIC, CREATE_CARD_PATH, CREATE_GROUP_PATH, CREATE_TEMPLATE_GROUP_PATH, DOWNLOAD_FILE_PATH, OPEN_CONNECTION_PATH, RECALL_EMOTION_PATH, REPLY_EMOTION_PATH, SEND_TO_GROUP_PATH, SEND_TO_USERS_PATH, TOKEN_PATH, UPDATE_CARD_PATH } from '../dingtalk-protocol';

/** `ws` as the fake uses it. Required rather than imported because the apiserver carries no typings for it. */
interface WsSocket {
  on(event: 'message', listener: (data: Buffer) => void): void;
  on(event: 'close', listener: () => void): void;
  send(data: string): void;
  close(): void;
  terminate(): void;
}
interface WsServer {
  handleUpgrade(req: http.IncomingMessage, socket: Socket, head: Buffer, done: (ws: WsSocket) => void): void;
  close(): void;
}
// eslint-disable-next-line @typescript-eslint/no-require-imports
const { WebSocketServer } = require('ws') as { WebSocketServer: new (options: { noServer: true }) => WsServer };

/** A request as it arrived, its body parsed. */
export interface FakeRequest {
  method: string;
  path: string;
  token: string | undefined;
  body: Record<string, unknown>;
  at: number;
}

/** What a client answered one pushed frame with. */
export interface FakeAck {
  code: number;
  message: string;
  headers: { contentType?: string; messageId?: string };
  data: string;
}

export interface FakeConnection {
  id: number;
  clientId: string;
  open: boolean;
  subscriptions: unknown;
}

export interface FakeAnswer {
  status: number;
  contentType?: string;
  location?: string;
  body: string | Buffer;
}
/** Where the fake serves the pictures of messages. */
const FILES_PATH = '/files/';
/** Where the fake takes what a sessionWebhook is posted. */
const WEBHOOK_PATH = '/robot/sendBySession/';
const json = (status: number, body: unknown): FakeAnswer => ({ status, body: JSON.stringify(body) });

/** The token API's refusal of credentials, as `obtain-the-access-token-of-an-internal-app` lists it. */
export const FAKE_BAD_CREDENTIALS = { code: 'invalidClientIdOrSecret', message: 'invalid clientId or clientSecret' } as const;
/** The monthly quota, as `how-to-process-api-throttling-on-the-dingtalk-server` names it. */
export const FAKE_OVER_QUOTA = { code: 'Forbidden.AccessDenied.ApiCountLimitForOrg', message: 'the organization has used its API calls' } as const;
export const FAKE_THROTTLED = { code: 'Forbidden.AccessDenied.QpsLimitForAppkeyAndApi', message: 'too many calls a second' } as const;
/** The two forms of the ban on an address, as the same page shows them. */
export const FAKE_BANS: Readonly<Record<'html' | '1111', FakeAnswer>> = {
  html: { status: 200, contentType: 'text/html', body: '<!DOCTYPE html><html><body>denied</body></html>' },
  '1111': json(200, { status: 1111, wait: 5, source: 'x5', punish: 'deny', uuid: 'fake' }),
};

/**
 * DingTalk for specs, on a port of the spec's own process: what the apiserver is pointed at with ORBIT_TEST_DINGTALK_API_URL
 * (dingtalk-protocol.ts). It knows the internal apps a spec registers and speaks what is documented
 * (docs/design/dingtalk-bot.md §1): the token trade, opening a Stream connection — a `ws://` endpoint on this same server and a
 * ticket that works once — sending to people, and cards. Every request is kept in `requests`, and every token and ticket handed
 * out in `credentials`, so a spec can hold Orbit to never logging or storing one.
 */
export class FakeDingTalk {
  private readonly server = http.createServer((req, res) => void this.handle(req, res));
  private readonly wss = new WebSocketServer({ noServer: true });
  private readonly sockets = new Map<number, WsSocket>();
  private readonly pending = new Map<string, (ack: FakeAck) => void>();
  private readonly tokens = new Map<string, string>();
  private readonly tickets = new Map<string, { clientId: string; subscriptions: unknown }>();
  private readonly secrets = new Map<string, string>();
  readonly requests: FakeRequest[] = [];
  readonly credentials: string[] = [];
  /** Every connection ever opened, in order. */
  readonly connections: FakeConnection[] = [];
  /** The most connections one app had open at a moment. */
  mostAtOnce = 0;
  /** Set, it answers every request, as the ban on an address does. */
  everything: FakeAnswer | null = null;
  /** Set, it takes every request and answers none: each is held open until the client gives up. */
  hanging = false;
  /**
   * Apps whose connections fail: the request to open one gets no answer, or an error of DingTalk's own; the handshake is
   * dropped; or the connection ends as soon as it is open.
   */
  readonly failing = new Map<string, 'no answer' | '503' | 'handshake' | 'ends'>();
  /** Sends answered with these before DingTalk takes one, in order; `null` is a request that is never answered. */
  readonly nextSends: (FakeAnswer | null)[] = [];
  /** The same for sends to a group. */
  readonly nextGroupSends: (FakeAnswer | null)[] = [];
  /** The same for making a group, with a template or without. */
  readonly nextGroups: (FakeAnswer | null)[] = [];
  /** The same for creating a card, updating one, and attaching/recalling a message emotion. */
  readonly nextCards: (FakeAnswer | null)[] = [];
  readonly nextUpdates: (FakeAnswer | null)[] = [];
  readonly nextEmotions: (FakeAnswer | null)[] = [];
  /** The outTrackIds of the cards it delivered. */
  readonly cards = new Set<string>();
  /** Pictures people sent, by download code: what fetching one is answered with, or the link given for it. A code that is not here has expired. */
  readonly files = new Map<string, FakeAnswer | { link: string }>();
  /** The same for answers posted to a sessionWebhook. */
  readonly nextWebhooks: (FakeAnswer | null)[] = [];
  /** This many requests for a token get no answer: the connection is cut. */
  failTokens = 0;
  /** Beside the processQueryKey of a send DingTalk took. */
  sendLists: { invalidStaffIdList?: string[]; flowControlledStaffIdList?: string[] } = {};
  private port = 0;
  /** What holds its address while packets to it are dropped (dropPackets). */
  private hole: { child: ChildProcess; queued: Socket[] } | null = null;

  constructor() {
    this.server.on('upgrade', (req, socket, head) => this.upgrade(req, socket as Socket, head));
  }

  /** Make an app known, or change its secret. */
  addApp(clientId: string, clientSecret: string): void {
    this.secrets.set(clientId, clientSecret);
  }

  /** Every token handed out stops working. */
  expireTokens(): void {
    this.tokens.clear();
  }

  async start(): Promise<string> {
    await this.listen();
    this.port = (this.server.address() as AddressInfo).port;
    return `http://127.0.0.1:${this.port}`;
  }

  /** Listen, on the port it had before if it had one. */
  async listen(): Promise<void> {
    await this.closeHole();
    return new Promise((resolve, reject) => {
      this.server.once('error', reject);
      this.server.listen(this.port, '127.0.0.1', () => {
        this.server.off('error', reject);
        resolve();
      });
    });
  }

  /** Nothing listens at its address any more, so connecting is refused; what was connected is cut. `listen` ends it. */
  async refuseConnections(): Promise<void> {
    for (const socket of this.sockets.values()) socket.terminate();
    const closed = new Promise<void>((resolve) => this.server.close(() => resolve()));
    this.server.closeAllConnections();
    await closed;
  }

  /**
   * Packets to its address are dropped, so a connection is neither made nor refused; what was connected is cut. `listen`
   * ends it. A process that listens there and never accepts has its queue filled, after which Linux drops every SYN.
   */
  async dropPackets(): Promise<void> {
    await this.refuseConnections();
    const child = spawn(process.execPath, ['-e', `require('node:net').createServer().listen({ port: ${this.port}, host: '127.0.0.1', backlog: 1 }, () => {
      require('node:fs').writeSync(1, 'listening');
      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0);
    })`], { stdio: ['ignore', 'pipe', 'inherit'] });
    this.hole = { child, queued: [] };
    await once(child.stdout!, 'data');
    for (let made = true; made;) {
      const socket = connect(this.port, '127.0.0.1').on('error', () => undefined);
      this.hole.queued.push(socket);
      made = await Promise.race([once(socket, 'connect').then(() => true), sleep(500, false)]);
    }
  }

  private async closeHole(): Promise<void> {
    if (!this.hole) return;
    const { child, queued } = this.hole;
    this.hole = null;
    for (const socket of queued) socket.destroy();
    const gone = once(child, 'exit');
    child.kill('SIGKILL');
    await gone;
  }

  async stop(): Promise<void> {
    await this.closeHole();
    await this.refuseConnections();
    this.wss.close();
  }

  /** A sessionWebhook as a message carries it; `chat` is any name that is safe in a URL. */
  webhook(chat: string): string {
    return `http://127.0.0.1:${this.port}${WEBHOOK_PATH}${chat}`;
  }

  /** What was said back in a chat, through its sessionWebhook. */
  answersIn(chat: string): string[] {
    return this.requestsTo(`${WEBHOOK_PATH}${chat}`).map((r) => (r.body.text as { content: string }).content);
  }

  requestsTo(path: string, clientId?: string): FakeRequest[] {
    return this.requests.filter((r) => r.path === path && (clientId === undefined || r.body.clientId === clientId || r.body.appKey === clientId));
  }

  open(clientId?: string): FakeConnection[] {
    return this.connections.filter((c) => c.open && (clientId === undefined || c.clientId === clientId));
  }

  /** The network drops an app's connections. */
  drop(clientId: string): void {
    for (const c of this.open(clientId)) {
      c.open = false;
      this.sockets.get(c.id)?.terminate();
    }
  }

  /** Push a message to the bot: `data` as DingTalk writes it, under a new `headers.messageId` each time. */
  message(connection: FakeConnection, data: unknown, timeoutMs = 10_000): Promise<FakeAck> {
    return this.push(connection, 'CALLBACK', BOT_MESSAGE_TOPIC, data, timeoutMs);
  }

  /** Push a click on a card: `data` as DingTalk writes it. */
  click(connection: FakeConnection, data: unknown): Promise<FakeAck> {
    return this.push(connection, 'CALLBACK', CARD_CLICK_TOPIC, data);
  }

  /** Push any frame, and resolve with its answer; rejects when none comes in time. */
  push(connection: FakeConnection, type: string, topic: string, data: unknown, timeoutMs = 10_000): Promise<FakeAck> {
    const messageId = `frame-${randomBytes(8).toString('hex')}`;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(messageId);
        reject(new Error(`no answer to ${topic} within ${timeoutMs}ms`));
      }, timeoutMs);
      this.pending.set(messageId, (ack) => {
        clearTimeout(timer);
        this.pending.delete(messageId);
        resolve(ack);
      });
      this.sockets.get(connection.id)!.send(JSON.stringify({
        specVersion: '1.0',
        type,
        headers: { topic, messageId, contentType: 'application/json', time: String(Date.now()) },
        data: JSON.stringify(data),
      }));
    });
  }

  private async handle(req: http.IncomingMessage, res: http.ServerResponse): Promise<void> {
    const chunks: Buffer[] = [];
    for await (const chunk of req) chunks.push(chunk as Buffer);
    const request: FakeRequest = {
      method: req.method ?? '',
      path: req.url ?? '',
      token: req.headers['x-acs-dingtalk-access-token'] as string | undefined,
      body: JSON.parse(Buffer.concat(chunks).toString('utf8') || '{}') as Record<string, unknown>,
      at: Date.now(),
    };
    this.requests.push(request);
    if (this.hanging) return;
    const failing = request.path === OPEN_CONNECTION_PATH ? this.failing.get(String(request.body.clientId)) : undefined;
    if (failing === 'no answer' || (request.path === TOKEN_PATH && this.failTokens > 0 && this.failTokens-- > 0)) {
      req.socket.destroy();
      return;
    }
    const answer = this.everything ?? (failing === '503' ? json(503, { code: 'ServiceUnavailable', message: 'try later' }) : this.answer(request));
    if (answer === null) return;
    res.writeHead(answer.status, { 'content-type': answer.contentType ?? 'application/json', ...(answer.location ? { location: answer.location } : {}) });
    res.end(answer.body);
  }

  private answer({ method, path, token, body }: FakeRequest): FakeAnswer | null {
    const known = (id: unknown, secret: unknown) => typeof id === 'string' && this.secrets.has(id) && this.secrets.get(id) === secret;
    const issue = () => {
      const value = randomBytes(16).toString('hex');
      this.credentials.push(value);
      return value;
    };
    if (path === TOKEN_PATH) {
      if (!known(body.appKey, body.appSecret)) return json(400, FAKE_BAD_CREDENTIALS);
      const accessToken = issue();
      this.tokens.set(accessToken, body.appKey as string);
      return json(200, { accessToken, expireIn: 7200 });
    }
    if (path === OPEN_CONNECTION_PATH) {
      if (!known(body.clientId, body.clientSecret)) return json(400, FAKE_BAD_CREDENTIALS);
      const ticket = issue();
      this.tickets.set(ticket, { clientId: body.clientId as string, subscriptions: body.subscriptions });
      return json(200, { endpoint: `ws://127.0.0.1:${this.port}/connect`, ticket });
    }
    if (path === SEND_TO_USERS_PATH || path === SEND_TO_GROUP_PATH) {
      if (!token || !this.tokens.has(token)) return json(400, { code: 'InvalidAuthentication', message: 'the access token is not valid' });
      const next = path === SEND_TO_USERS_PATH ? this.nextSends : this.nextGroupSends;
      if (next.length > 0) return next.shift()!;
      return json(200, { processQueryKey: `sent-${randomBytes(4).toString('hex')}`, ...(path === SEND_TO_USERS_PATH ? this.sendLists : {}) });
    }
    if (path === DOWNLOAD_FILE_PATH) {
      if (!token || !this.tokens.has(token)) return json(400, { code: 'InvalidAuthentication', message: 'the access token is not valid' });
      const file = this.files.get(String(body.downloadCode));
      if (!file) return json(400, { code: 'invalidParameter.robotCode.downloadCode', message: 'the download code is wrong or has expired' });
      return json(200, { downloadUrl: 'link' in file ? file.link : `http://127.0.0.1:${this.port}${FILES_PATH}${String(body.downloadCode)}?Signature=${issue()}` });
    }
    if (path.startsWith(FILES_PATH)) {
      const file = this.files.get(path.slice(FILES_PATH.length).split('?')[0]);
      return file && 'body' in file ? file : json(404, {});
    }
    // The old API takes the token in the URL, and answers 200 whatever it did.
    const old = path.startsWith(`${CREATE_GROUP_PATH}?`) ? new URL(path, 'http://fake').searchParams.get('access_token') ?? '' : null;
    if (old !== null || path === CREATE_TEMPLATE_GROUP_PATH) {
      if (!this.tokens.has(old ?? token ?? '')) return old === null ? json(400, { code: 'InvalidAuthentication', message: 'the access token is not valid' }) : json(200, { errcode: 40014, errmsg: 'invalid access_token' });
      if (this.nextGroups.length > 0) return this.nextGroups.shift()!;
      const id = `cid-${randomBytes(8).toString('hex')}==`;
      return old === null ? json(200, { open_conversation_id: id, chat_id: `chat-${id}` }) : json(200, { errcode: 0, errmsg: 'ok', openConversationId: id, chatid: `chat-${id}` });
    }
    if ((path === CREATE_CARD_PATH && method === 'POST') || (path === UPDATE_CARD_PATH && method === 'PUT')) {
      if (!token || !this.tokens.has(token)) return json(400, { code: 'InvalidAuthentication', message: 'the access token is not valid' });
      const next = path === CREATE_CARD_PATH ? this.nextCards : this.nextUpdates;
      if (next.length > 0) return next.shift()!;
      // Whatever is wrong with a card, this is all DingTalk says of it. A function call as an `action` is (§7.1).
      if (/"action":\{"functionCall"/.test((body.a2uiMessages as string[]).join())) return json(400, { code: 'param.invalid', message: 'param.invalid' });
      const id = String(body.outTrackId);
      if (path === UPDATE_CARD_PATH) {
        return this.cards.has(id) ? json(200, { success: true, result: true }) : json(400, { code: 'param.cardNotExist', message: 'no such card' });
      }
      this.cards.add(id);
      const spaceType = String(body.openSpaceId ?? '').includes('im_group') ? 'IM_GROUP' : 'IM_ROBOT';
      return json(200, {
        success: true, result: { outTrackId: id, deliverResults: [{ spaceType, success: true, carrierId: `card-${randomBytes(4).toString('hex')}` }] },
      });
    }
    if ((path === REPLY_EMOTION_PATH || path === RECALL_EMOTION_PATH) && method === 'POST') {
      if (!token || !this.tokens.has(token)) return json(400, { code: 'InvalidAuthentication', message: 'the access token is not valid' });
      if (this.nextEmotions.length > 0) return this.nextEmotions.shift()!;
      return json(200, { success: true });
    }
    if (path.startsWith(WEBHOOK_PATH)) {
      // No id comes back (docs/design/dingtalk-bot.md §7.1, answer 2).
      return this.nextWebhooks.length > 0 ? this.nextWebhooks.shift()! : json(200, { errcode: 0, errmsg: 'ok' });
    }
    return json(404, { code: 'NotFound', message: path });
  }

  private upgrade(req: http.IncomingMessage, socket: Socket, head: Buffer): void {
    const ticket = new URL(req.url ?? '', 'http://fake').searchParams.get('ticket') ?? '';
    const holder = this.tickets.get(ticket);
    this.tickets.delete(ticket);
    if (!holder) {
      socket.end('HTTP/1.1 401 Unauthorized\r\n\r\n');
      return;
    }
    if (this.failing.get(holder.clientId) === 'handshake') {
      socket.destroy();
      return;
    }
    this.wss.handleUpgrade(req, socket, head, (ws) => {
      const connection: FakeConnection = { id: this.connections.length + 1, open: true, ...holder };
      this.connections.push(connection);
      this.sockets.set(connection.id, ws);
      this.mostAtOnce = Math.max(this.mostAtOnce, this.open(connection.clientId).length);
      ws.on('message', (data) => {
        const ack = JSON.parse(data.toString('utf8')) as FakeAck;
        this.pending.get(ack.headers.messageId ?? '')?.(ack);
      });
      ws.on('close', () => { connection.open = false; });
      if (this.failing.get(connection.clientId) === 'ends') ws.close();
    });
  }
}
