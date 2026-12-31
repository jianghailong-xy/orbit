import { setTimeout as sleep } from 'node:timers/promises';
import { Injectable, Logger } from '@nestjs/common';
import { PrismaService } from '../prisma/prisma.service';
import { dingtalkTiming } from './dingtalk-timing';

/**
 * The most calls a second the whole deployment makes: 2,000 in 20 s, a fifth of the 10,000 after which DingTalk refuses an
 * address for 5 minutes (docs/design/dingtalk-bot.md §1, F3), which leaves room for whatever else shares the address.
 */
export const DEPLOYMENT_CALLS_PER_SECOND = 100;
/** The most one app makes, half of the 20 a second DingTalk allows it per API: no account can use up the deployment's share. */
export const APP_CALLS_PER_SECOND = 10;
/** How long a call waits for its turn before it is given up on. */
const MAX_WAIT_MS = 10_000;

/** The deployment's scope in dingtalk_call_limit; every other scope is a Client ID. */
const DEPLOYMENT = '*';

export type Admission = { kind: 'go' } | { kind: 'busy' } | { kind: 'banned'; until: Date };

/**
 * The deployment's limiter and breaker for calls to DingTalk (docs/design/dingtalk-bot.md §6). DingTalk counts calls by the
 * address they come from and refuses every account's when there are too many, so both are kept in PostgreSQL
 * (`dingtalk_call_limit`), shared by every apiserver: the calls of the current second, per app and together, and until
 * when nothing may call at all. DingTalkClient asks `admit` before every request and reports a ban with `ban`.
 */
@Injectable()
export class DingTalkLimiter {
  private readonly logger = new Logger(DingTalkLimiter.name);
  private readonly timing = dingtalkTiming();

  constructor(private readonly prisma: PrismaService) {}

  /** Wait for a turn to call DingTalk as `clientId`; refused at once while the breaker is open. */
  async admit(clientId: string): Promise<Admission> {
    const deadline = Date.now() + MAX_WAIT_MS;
    for (;;) {
      if (await this.take(clientId, APP_CALLS_PER_SECOND)) {
        if (await this.take(DEPLOYMENT, DEPLOYMENT_CALLS_PER_SECOND)) return { kind: 'go' };
      }
      const until = await this.pausedUntil();
      if (until) return { kind: 'banned', until };
      // The next second's window, at a random point in it, so those waiting do not all ask at once.
      const wait = 1_000 - (Date.now() % 1_000) + Math.random() * 500;
      if (Date.now() + wait > deadline) return { kind: 'busy' };
      await sleep(wait);
    }
  }

  /**
   * A turn for a call that can be left out, given at once or not at all: only while less than half of what the app and the
   * deployment may call in this second is used, so that whatever has to be said keeps the other half.
   */
  async admitSpare(clientId: string): Promise<Admission> {
    const free = (await this.take(clientId, APP_CALLS_PER_SECOND / 2)) && (await this.take(DEPLOYMENT, DEPLOYMENT_CALLS_PER_SECOND / 2));
    return { kind: free ? 'go' : 'busy' };
  }

  /** Count one call against a scope's current second; false when it is full, or the scope is blocked. */
  private async take(scope: string, limit: number): Promise<boolean> {
    const counted = await this.prisma.$executeRaw`
      INSERT INTO "dingtalk_call_limit" AS l ("scope", "window_start", "calls")
      VALUES (${scope}, date_trunc('second', clock_timestamp()), 1)
      ON CONFLICT ("scope") DO UPDATE
      SET "calls" = CASE WHEN l."window_start" < EXCLUDED."window_start" THEN 1 ELSE l."calls" + 1 END,
          "window_start" = GREATEST(l."window_start", EXCLUDED."window_start")
      WHERE (l."window_start" < EXCLUDED."window_start" OR l."calls" < ${limit}::int)
        AND (l."blocked_until" IS NULL OR l."blocked_until" <= clock_timestamp())`;
    return counted > 0;
  }

  /** DingTalk refuses this server's address: nothing calls it, from any apiserver or as any app, for the breaker's period. */
  async ban(): Promise<Date> {
    const [row] = await this.prisma.$queryRaw<Array<{ until: Date }>>`
      INSERT INTO "dingtalk_call_limit" AS l ("scope", "window_start", "calls", "blocked_until")
      VALUES (${DEPLOYMENT}, date_trunc('second', clock_timestamp()), 0, clock_timestamp() + ${this.timing.banMs}::int * interval '1 millisecond')
      ON CONFLICT ("scope") DO UPDATE
      SET "blocked_until" = GREATEST(COALESCE(l."blocked_until", EXCLUDED."blocked_until"), EXCLUDED."blocked_until")
      RETURNING "blocked_until" AS "until"`;
    this.logger.warn(`DingTalk refuses calls from this server's address; nothing calls it until ${row.until.toISOString()}`);
    return row.until;
  }

  /** Until when the breaker is open; null while it is closed. */
  async pausedUntil(): Promise<Date | null> {
    const [row] = await this.prisma.$queryRaw<Array<{ until: Date }>>`
      SELECT "blocked_until" AS "until" FROM "dingtalk_call_limit"
      WHERE "scope" = ${DEPLOYMENT} AND "blocked_until" > clock_timestamp()`;
    return row?.until ?? null;
  }

  /** Forget the counters of apps that called nothing for an hour. */
  async purge(): Promise<number> {
    return this.prisma.$executeRaw`
      DELETE FROM "dingtalk_call_limit" WHERE "scope" <> ${DEPLOYMENT} AND "window_start" < now() - interval '1 hour'`;
  }
}
