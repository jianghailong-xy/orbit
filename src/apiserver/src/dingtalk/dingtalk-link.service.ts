import { Injectable, Logger, type OnApplicationBootstrap, type OnModuleDestroy } from '@nestjs/common';
import { PrismaService } from '../prisma/prisma.service';
import { decryptSecret } from '../providers/provider-crypto';
import { ControlPlaneLeader } from '../realtime/control-plane-leader';
import { DingTalkAppService } from './dingtalk-app.service';
import { DingTalkClient, describeFailure, type DingTalkCredentials } from './dingtalk-client';
import { DingTalkInboxService } from './dingtalk-inbox.service';
import { DingTalkLimiter } from './dingtalk-limiter';
import { DingTalkOutboxService } from './dingtalk-outbox';
import { DingTalkStream } from './dingtalk-stream';
import { backoffMs, dingtalkTiming, type DingTalkTiming } from './dingtalk-timing';

/** An app the leader should be connected to, as dingtalk_app holds it. */
interface Target extends DingTalkCredentials {
  /** The dingtalk_app row's id: another app, or another account's, is another row. */
  id: string;
  /** What is stored for the secret; a new one starts the connection over. */
  secretEnc: string;
}

/** One app's connection: attempts, backoff, and what the settings page shows of it. */
class Link {
  state: 'CONNECTING' | 'CONNECTED' | 'RETRYING' = 'CONNECTING';
  failures = 0;
  /** Whether the last failure was a refusal that will not fix itself. */
  private lasting = false;
  nextAttemptAt: Date | null = null;
  /** The writes of this link's state, one after the other (DingTalkLinkService.report). */
  writes: Promise<void> = Promise.resolve();
  private stream?: DingTalkStream;
  private timer?: ReturnType<typeof setTimeout>;
  private closed = false;

  constructor(
    readonly target: Target,
    private readonly owner: DingTalkLinkService,
    private readonly client: DingTalkClient,
    private readonly timing: DingTalkTiming,
  ) {}

  /** Try to connect after `wait` ms, and then as soon as it is this link's turn: at once, unless others are connecting too. */
  schedule(wait: number): void {
    clearTimeout(this.timer);
    this.timer = setTimeout(() => {
      this.timer = setTimeout(() => void this.attempt(), this.owner.turn());
    }, wait);
  }

  /** Close for good: no attempt or timer of this link runs again. */
  close(): void {
    this.closed = true;
    clearTimeout(this.timer);
    this.stream?.close();
  }

  private async attempt(): Promise<void> {
    if (this.closed) return;
    this.state = 'CONNECTING';
    this.nextAttemptAt = null;
    void this.owner.report(this);
    try {
      const opened = await this.client.openConnection(this.target);
      if (this.closed) return;
      if (opened.ok) this.connect(opened.url);
      else if (opened.kind === 'banned') this.retry(opened.until.getTime() - Date.now(), describeFailure(opened));
      else this.fail(describeFailure(opened), opened.kind === 'quota' || (opened.kind === 'refused' && !opened.transient));
    } catch (error) {
      if (!this.closed) this.fail(`Orbit could not open the connection: ${(error as Error).message}`);
    }
  }

  private connect(url: URL): void {
    let openedAt: number | null = null;
    this.stream = new DingTalkStream(url, {
      onOpen: () => {
        openedAt = Date.now();
        this.state = 'CONNECTED';
        this.owner.logger.log(`dingtalk app ${this.target.clientId}: connected`);
        void this.owner.report(this, { connected: true });
      },
      onMessage: (data) => this.owner.deliver(this.target, 'message', data),
      onClick: (data) => this.owner.deliver(this.target, 'click', data),
      onClose: (reason) => {
        if (this.closed) return;
        if (openedAt === null) {
          this.fail(`DingTalk did not open the connection: ${reason}`);
        } else if (Date.now() - openedAt < this.timing.stableMs) {
          this.fail(`The connection to DingTalk ended soon after it opened: ${reason}`);
        } else {
          // DingTalk renews connections now and then, and networks drop them: not a failure, so connect again at
          // once. What people send the bot until then is lost.
          this.failures = 0;
          this.owner.logger.log(`dingtalk app ${this.target.clientId}: the connection ended (${reason}); connecting again`);
          this.state = 'CONNECTING';
          void this.owner.report(this);
          this.schedule(0);
        }
      },
    }, this.timing);
  }

  private fail(reason: string, lasting = false): void {
    // Failures of the other kind do not count: the first refusal after an outage does not wait as if it were the tenth.
    this.failures = lasting === this.lasting ? this.failures + 1 : 1;
    this.lasting = lasting;
    this.retry(backoffMs(this.failures, lasting ? this.timing.backoffCapMs : this.timing.transientCapMs, this.timing), reason);
  }

  private retry(wait: number, reason: string): void {
    // Nothing here is given the secret to say; cut it out all the same, should DingTalk's own words ever repeat it.
    const error = reason.split(this.target.clientSecret).join('[redacted]').slice(0, 500);
    this.state = 'RETRYING';
    this.nextAttemptAt = new Date(Date.now() + wait);
    this.owner.logger.warn(`dingtalk app ${this.target.clientId}: ${error}. Trying again in ${Math.round(wait / 1000)}s.`);
    void this.owner.report(this, { error });
    this.schedule(wait);
  }
}

/**
 * Every app's Stream connection, held by one process: the one that is the control-plane leader (docs/design/dingtalk-bot.md
 * §3.2), because DingTalk serves one Stream service per Client ID (F4). A process that stops being the leader closes its
 * connections within `leaderCheckMs`; the next leader opens them again, each in its turn.
 *
 * What people send an app while it has no connection is lost: DingTalk never pushes it, and shows the sender no error (§7.1,
 * answer 6). So every gap is kept short. What DingTalk does push again, once and after a minute, is a message that a
 * connection received and did not acknowledge; the inbox's key tells it apart. It was not tested whether DingTalk still does
 * when that connection has ended meanwhile, as an old leader's has.
 *
 * While it leads, `reconcile` compares the connections with dingtalk_app: an app that is on, readable and allowed is
 * connected; one switched off, removed, replaced or no longer allowed is disconnected; one whose secret changed starts
 * over. A failure backs off, with DingTalk's own reason in `dingtalk_app.last_error`: up to 15 minutes when DingTalk refuses
 * the app, and up to half a minute for anything that may be over at any moment.
 */
@Injectable()
export class DingTalkLinkService implements OnApplicationBootstrap, OnModuleDestroy {
  readonly logger = new Logger('DingTalkLink');
  private readonly timing: DingTalkTiming = dingtalkTiming();
  /** By the dingtalk_app row's id. */
  private readonly links = new Map<string, Link>();
  private timer?: ReturnType<typeof setInterval>;
  private pass?: Promise<void>;
  private stopped = false;
  /** When the next connection may be started (`turn`). */
  private nextTurn = 0;
  /** When each of the leader's jobs last ran; 0 makes a new leader run all of them at once. */
  private last = { reconcile: 0, heartbeat: 0, purge: 0 };

  constructor(
    private readonly prisma: PrismaService,
    private readonly apps: DingTalkAppService,
    private readonly client: DingTalkClient,
    private readonly inbox: DingTalkInboxService,
    private readonly outbox: DingTalkOutboxService,
    private readonly limiter: DingTalkLimiter,
    private readonly leader: ControlPlaneLeader,
  ) {}

  onApplicationBootstrap(): void {
    this.timer = setInterval(() => this.tick(), this.timing.leaderCheckMs);
    this.timer.unref();
  }

  async onModuleDestroy(): Promise<void> {
    this.stopped = true;
    clearInterval(this.timer);
    this.closeAll();
    await this.pass;
    await this.prisma.dingTalkLink.deleteMany({ where: { holderId: this.leader.processId } }).catch(() => undefined);
  }

  private closeAll(): void {
    for (const link of this.links.values()) link.close();
    this.links.clear();
    this.nextTurn = 0;
  }

  private tick(): void {
    if (!this.leader.leads()) {
      if (this.links.size > 0) {
        this.logger.log(`this process no longer leads; closing ${this.links.size} DingTalk connection(s)`);
        this.closeAll();
      }
      this.last = { reconcile: 0, heartbeat: 0, purge: 0 };
      return;
    }
    if (this.pass) return;
    this.pass = this.lead()
      .catch((error) => this.logger.warn(`keeping the DingTalk connections failed; trying again: ${(error as Error).message}`))
      .finally(() => {
        this.pass = undefined;
      });
  }

  private due(job: keyof DingTalkLinkService['last'], every: number): boolean {
    if (Date.now() - this.last[job] < every) return false;
    this.last[job] = Date.now();
    return true;
  }

  private async lead(): Promise<void> {
    if (this.due('reconcile', this.timing.reconcileMs)) await this.reconcile();
    if (this.due('heartbeat', this.timing.heartbeatMs)) for (const link of this.links.values()) await this.report(link);
    if (this.due('purge', this.timing.purgeMs)) {
      await this.inbox.purge();
      await this.outbox.purge();
      await this.limiter.purge();
    }
  }

  /** Connect what should be, disconnect what should not. */
  private async reconcile(): Promise<void> {
    const rows = (await this.apps.allowed())
      ? await this.prisma.dingTalkApp.findMany({ where: { enabled: true }, select: { id: true, clientId: true, clientSecretEnc: true } })
      : [];
    if (this.stopped || !this.leader.leads()) return;
    const wanted = new Map(rows.map((row) => [row.id, row]));
    for (const [id, link] of this.links) {
      const row = wanted.get(id);
      if (row?.clientSecretEnc === link.target.secretEnc) continue;
      link.close();
      this.links.delete(id);
      this.logger.log(`dingtalk app ${link.target.clientId}: disconnected (${row ? 'its secret changed' : 'it is off, removed or not allowed'})`);
      await this.prisma.dingTalkLink.deleteMany({ where: { appId: id, holderId: this.leader.processId } });
    }
    const fresh: Link[] = [];
    for (const row of rows) {
      if (this.links.has(row.id)) continue;
      let clientSecret: string;
      try {
        clientSecret = decryptSecret(row.clientSecretEnc);
      } catch {
        continue; // secretUnreadable: nothing to connect with until the owner enters it again.
      }
      fresh.push(new Link({ id: row.id, clientId: row.clientId, clientSecret, secretEnc: row.clientSecretEnc }, this, this.client, this.timing));
    }
    // Leadership may have gone while the rows above were written.
    if (this.stopped || !this.leader.leads()) return;
    for (const link of fresh) {
      this.links.set(link.target.id, link);
      link.schedule(0);
    }
  }

  /** Take the next turn to connect, and say how long it is until then: 0 for one alone, and `turnMs` apart when many ask at once. */
  turn(): number {
    const now = Date.now();
    const at = Math.max(now, this.nextTurn);
    this.nextTurn = at + this.timing.turnMs;
    return at - now;
  }

  /** A message or a click, handed to the inbox; resolves when it may be acknowledged. */
  async deliver(target: Target, what: 'message' | 'click', data: unknown): Promise<void> {
    try {
      await (what === 'click' ? this.inbox.recordClick(target, data) : this.inbox.record(target, data));
    } catch (error) {
      this.logger.warn(`dingtalk app ${target.clientId}: a ${what} could not be stored and is left unacknowledged: ${(error as Error).message}`);
      throw error;
    }
  }

  /**
   * Write a link's state to its dingtalk_link row, and to the app that it connected or why it did not. One write after the
   * other, each of the state as it is by then, so an earlier state is never written over a later one.
   */
  report(link: Link, change: { connected?: boolean; error?: string } = {}): Promise<void> {
    link.writes = link.writes.then(() => this.write(link, change));
    return link.writes;
  }

  private async write(link: Link, change: { connected?: boolean; error?: string }): Promise<void> {
    const { id, clientId } = link.target;
    // Not a link closed or replaced meanwhile, nor one of a process that no longer leads: the row is another's by then.
    if (this.links.get(id) !== link || !this.leader.leads()) return;
    const row = { holderId: this.leader.processId, state: link.state, failures: link.failures, nextAttemptAt: link.nextAttemptAt, heartbeatAt: new Date() };
    try {
      if (change.connected) {
        await this.prisma.$executeRaw`UPDATE "dingtalk_app" SET "last_connected_at" = now(), "last_error" = NULL WHERE "id" = ${id}::uuid`;
      } else if (change.error !== undefined) {
        await this.prisma.$executeRaw`UPDATE "dingtalk_app" SET "last_error" = ${change.error} WHERE "id" = ${id}::uuid`;
      }
      // After the app, so whoever reads CONNECTED or RETRYING here also reads since when, or why.
      await this.prisma.dingTalkLink.upsert({ where: { appId: id }, create: { appId: id, ...row }, update: row });
    } catch (error) {
      // Removed meanwhile, or the database is away: the next heartbeat writes the state again.
      this.logger.debug(`dingtalk app ${clientId}: its state was not written: ${(error as Error).message}`);
    }
  }
}
