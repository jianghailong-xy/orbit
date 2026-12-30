import { BOT_MESSAGE_TOPIC, CARD_CLICK_TOPIC, MESSAGE_ACK, frameReply, parseObject, readFrame } from './dingtalk-protocol';
import type { DingTalkTiming } from './dingtalk-timing';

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
   * unacknowledged, and DingTalk pushes it once more after a minute (docs/design/dingtalk-bot.md §1, F5). It does so only
   * for a message a connection received: one sent while none was open is never pushed.
   */
  onMessage(data: unknown): Promise<void>;
  /** A click on a card of the bot's, in the same way. DingTalk waits 2 seconds for its acknowledgement (§1, F9). */
  onClick(data: unknown): Promise<void>;
  /** The connection brings no more messages, or was never made; said once, with why. The next one may be opened at once. */
  onClose(reason: string): void;
}

/**
 * One Stream connection to DingTalk, over `ws` rather than DingTalk's SDK, which swallows failures and logs the secret
 * (docs/design/dingtalk-bot.md §3.2, F12). It answers DingTalk's pings, hands on messages, and pings DingTalk itself so that a
 * connection whose other end is gone is noticed. It never reconnects: its owner does (dingtalk-link.service.ts).
 *
 * DingTalk ends connections now and then, and says so first with a `disconnect` frame. From then on it pushes nothing more
 * down the connection, which can still answer what it received, and closes it 10 s later; the client is to open a new one
 * (`direction/stream-mode-protocol-access-description` in DingTalk's docs). So the owner is told at once, not when the
 * messages in hand are finished, and the two connections overlap only while this one, which receives nothing, finishes them.
 */
export class DingTalkStream {
  private readonly socket: Socket;
  private readonly inHand = new Set<Promise<void>>();
  private pinger?: ReturnType<typeof setInterval>;
  private alive = true;
  private over = false;
  private failure?: string;

  constructor(url: URL, private readonly handlers: StreamHandlers, private readonly timing: Pick<DingTalkTiming, 'handshakeMs' | 'pingMs' | 'drainMs'>) {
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

  /** DingTalk pushes nothing more here: say so, and close once what is in hand is acknowledged. */
  private drain(): void {
    if (this.over) return;
    this.over = true;
    clearInterval(this.pinger);
    const timer = setTimeout(() => this.close(), this.timing.drainMs);
    void Promise.allSettled(this.inHand).then(() => {
      clearTimeout(timer);
      this.close();
    });
    this.handlers.onClose('DingTalk asked to reconnect');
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
      if (frame.topic === 'disconnect') this.drain();
      return;
    }
    if (frame.type !== 'CALLBACK' || (frame.topic !== BOT_MESSAGE_TOPIC && frame.topic !== CARD_CLICK_TOPIC)) {
      this.reply(frame.messageId, 404, '{}');
      return;
    }
    const data = parseObject(frame.data);
    const taken = frame.topic === CARD_CLICK_TOPIC ? this.handlers.onClick(data) : this.handlers.onMessage(data);
    const work = taken.then(
      () => this.reply(frame.messageId, 200, MESSAGE_ACK),
      () => undefined,
    );
    this.inHand.add(work);
    void work.finally(() => this.inHand.delete(work));
  }
}
