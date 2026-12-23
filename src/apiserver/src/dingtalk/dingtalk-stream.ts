import { BOT_MESSAGE_TOPIC, MESSAGE_ACK, frameReply, parseObject, readFrame } from './dingtalk-protocol';

/** `ws` as this file uses it. Required rather than imported because the apiserver carries no typings for it. */
interface Socket {
  readyState: number;
  on(event: 'open' | 'pong', listener: () => void): void;
  on(event: 'message', listener: (data: Buffer) => void): void;
  on(event: 'close', listener: (code: number) => void): void;
  on(event: 'error', listener: (error: Error) => void): void;
  send(data: string): void;
  ping(): void;
  close(): void;
  terminate(): void;
}
// eslint-disable-next-line @typescript-eslint/no-require-imports
const WebSocket = require('ws') as { new (url: URL, options: { handshakeTimeout: number }): Socket; OPEN: number };

export interface StreamHandlers {
  onOpen(): void;
  /**
   * A message to the bot: the frame's `data`, parsed. It is acknowledged once this resolves; when it rejects, it is left
   * unacknowledged, which is what makes DingTalk deliver it again (docs/design/dingtalk-bot.md §1, F5).
   */
  onMessage(data: unknown): Promise<void>;
  /** The connection is over, or was never made; said once, with why. */
  onClose(reason: string): void;
}

/**
 * One Stream connection to DingTalk, over `ws` rather than DingTalk's SDK, which swallows failures and logs the secret
 * (docs/design/dingtalk-bot.md §3.2, F12). It answers DingTalk's pings, hands on messages, and pings DingTalk itself so that a
 * connection whose other end is gone is noticed. When DingTalk announces that it is about to disconnect, it sends nothing
 * more on the connection, so what is in hand is finished and the connection closed at once. It never reconnects: its
 * owner does (dingtalk-link.service.ts).
 */
export class DingTalkStream {
  private readonly socket: Socket;
  private readonly inHand = new Set<Promise<void>>();
  private pinger?: ReturnType<typeof setInterval>;
  private alive = true;
  private over = false;
  private failure?: string;

  constructor(url: URL, private readonly handlers: StreamHandlers, timing: { handshakeMs: number; pingMs: number }) {
    this.socket = new WebSocket(url, { handshakeTimeout: timing.handshakeMs });
    this.socket.on('open', () => {
      this.pinger = setInterval(() => this.checkAlive(), timing.pingMs);
      handlers.onOpen();
    });
    this.socket.on('pong', () => { this.alive = true; });
    this.socket.on('message', (data) => {
      this.alive = true;
      this.receive(data.toString('utf8'));
    });
    // `ws` follows every error with a close.
    this.socket.on('error', (error) => { this.failure ??= (error as { code?: string }).code ?? error.message; });
    this.socket.on('close', (code) => this.end(this.failure ?? `closed with code ${code}`));
  }

  /** Close for good, without a word to the owner. */
  close(): void {
    this.over = true;
    clearInterval(this.pinger);
    this.socket.terminate();
  }

  private end(reason: string): void {
    if (this.over) return;
    this.close();
    this.handlers.onClose(reason);
  }

  private checkAlive(): void {
    if (!this.alive) {
      this.end('DingTalk stopped answering');
      return;
    }
    this.alive = false;
    this.socket.ping();
  }

  private reply(messageId: string, code: 200 | 404, data: string): void {
    if (this.socket.readyState === WebSocket.OPEN) this.socket.send(frameReply(messageId, code, data));
  }

  private receive(raw: string): void {
    const frame = readFrame(raw);
    if (!frame) return;
    if (frame.type === 'SYSTEM') {
      if (frame.topic === 'ping') this.reply(frame.messageId, 200, frame.data);
      if (frame.topic === 'disconnect') void Promise.allSettled(this.inHand).then(() => this.end('DingTalk asked to reconnect'));
      return;
    }
    if (frame.type !== 'CALLBACK' || frame.topic !== BOT_MESSAGE_TOPIC) {
      this.reply(frame.messageId, 404, '{}');
      return;
    }
    const work = this.handlers.onMessage(parseObject(frame.data)).then(
      () => this.reply(frame.messageId, 200, MESSAGE_ACK),
      () => undefined,
    );
    this.inHand.add(work);
    void work.finally(() => this.inHand.delete(work));
  }
}
