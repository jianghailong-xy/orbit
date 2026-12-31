import { randomUUID } from 'node:crypto';
import type { IncomingHttpHeaders, IncomingMessage } from 'node:http';
import { Agent as HttpsAgent } from 'node:https';
import { StringDecoder } from 'node:string_decoder';
import { setTimeout as sleep } from 'node:timers/promises';
import { Inject, Injectable, Logger } from '@nestjs/common';
import type { Request, Response } from 'express';
import {
  ORBIT_MODEL_PRICES, ORBIT_MODELS, ORBIT_MODELS_FREE_REFUSALS, ORBIT_MODELS_STOP_MESSAGES, ORBIT_MODELS_TOO_LITTLE_LEFT, orbitModel,
  type OrbitModelsCurrency,
} from '@orbit/shared';
import { ACCOUNT_DISABLED, ACCOUNT_STATE, accountOff } from '../auth/disabled-accounts';
import { askerInSession } from '../auth/work-people';
import { sha256 } from '../common/crypto.util';
import { loggedRetry, withTransactionRetry } from '../common/transaction-retry';
import { lockSandboxAccount } from '../managed-runners/managed-sandbox-capacity';
import { PrismaService } from '../prisma/prisma.service';
import { anthropicError, toSse } from './anthropic-gateway';
import {
  answerFailure,
  anthropicGatewayPath,
  COUNT_TOKENS,
  earlyFailure,
  refuseAnthropic,
  servesTurns,
  type FirstWord,
  type GatewayFailure,
} from './anthropic-gateway.service';
import { runsSubagentOnOrbitModels, servesKeptSubagent } from './kept-subagent-gateway';
import {
  ORBIT_MODEL_TOKEN_PREFIX,
  ORBIT_MODELS_GATEWAY_PATH,
  ORBIT_MODELS_KEY_ENV,
  ORBIT_MODELS_PROVIDER_SLUG,
  orbitModelsKey,
} from './orbit-models';
import {
  balanceFunds, continuesOnOrbitModels, freeCreditFunds, freeUseOnDay, lockFreeUse, orbitModelsFreeDailyLimit, paysForOrbitModels,
} from './orbit-models-credit';
import { estimateOrbitModelsInput, ORBIT_MODELS_MAX_TOKENS, orbitModelsRequest } from './orbit-models-request';
import {
  availabilityOf,
  isDeepSeekPeakRequest,
  maxOutputTokensThatFit,
  ORBIT_MODELS_ACCOUNT_LOCK_NS,
  ORBIT_MODELS_FREE_CONCURRENCY,
  ORBIT_MODELS_HOLD_RENEW_MS,
  ORBIT_MODELS_HOLD_TTL_MS,
  ORBIT_MODELS_MAX_REQUEST_MS,
  ORBIT_MODELS_MIN_MAX_TOKENS,
  ORBIT_MODELS_PAID_CONCURRENCY,
  PAID_FROM_BALANCE,
  PAID_FROM_CREDIT,
  tokensCostMicros,
  toStoredPrice,
  type OrbitModelsFundsReader,
  type OrbitModelStoredPrice,
} from './orbit-models-usage';
import { exchangeUpstream, parseJson, rateLimitWait, readAll, readBody, relayHead } from './pool-gateway.service';

/**
 * Where the gateway sends every request: DeepSeek's Anthropic endpoint. Fixed here, so that no request, row, setting
 * or environment variable can point Orbit's key anywhere else. Provided under ORBIT_MODELS_UPSTREAM so a spec can
 * stand a recorder in its place.
 */
export const DEEPSEEK_ANTHROPIC_BASE = 'https://api.deepseek.com/anthropic';
export const ORBIT_MODELS_UPSTREAM = 'ORBIT_MODELS_UPSTREAM';

/** What a token authenticates: one session, of one person, in one account. All of it was read live at the request. */
export interface OrbitModelsCaller {
  sessionId: string;
  userId: string;
  accountId: string;
  /** The account's random id at DeepSeek; null until its first request. */
  upstreamUserId: string | null;
}

export interface OrbitModelsHold {
  usageId: string;
  sessionId: string;
  userId: string;
  model: string;
  currency: OrbitModelsCurrency;
  storedPrice: OrbitModelStoredPrice;
  heldMaxTokens: number;
  heldAmount: bigint;
  sentAt: Date;
}

export type OrbitModelsSettleOutcome =
  | { kind: 'RELEASED' }
  | { kind: 'SETTLED'; cachedInputTokens: bigint; inputTokens: bigint; outputTokens: bigint };

type HoldResult =
  | { ok: true; hold: OrbitModelsHold }
  | { ok: false; failure: OrbitModelsFailure; reason: string };

/**
 * The /api/gw/models gateway (docs/orbit-models-design.md §5.2, §5.3): a session on Orbit models sends Anthropic Messages
 * here with an `orbit-gwm-` token, and this holds funds under the account's lock, sends the request on to DeepSeek with
 * Orbit's key for a model on Orbit's list and no other, and settles once when the stream ends. The relay is the other
 * gateways' (pool-gateway.service.ts, anthropic-gateway.service.ts).
 *
 * Nothing a person or an engine wrote is logged or stored, and nothing DeepSeek says in an error is passed on or
 * logged but its kind: its message could name Orbit's key or repeat the prompt.
 */
@Injectable()
export class OrbitModelsGatewayService {
  private readonly log = new Logger('OrbitModelsGateway');
  private readonly agent = new HttpsAgent({ keepAlive: true, maxSockets: 2_500 });
  /** Reads what pays first: the free credit. What it does not cover the balance may, where an owner turned that on (§6.2). */
  funds: OrbitModelsFundsReader = freeCreditFunds;
  /** Price table read when placing a new hold; stored verbatim on the usage row so later changes alter no old row. */
  prices: typeof ORBIT_MODEL_PRICES = ORBIT_MODEL_PRICES;
  /** Clock for hold expiry and peak-hour cost classification; specs override it to test boundaries deterministically. */
  clock: () => Date = () => new Date();
  /** How often an active request extends `hold_expires_at`; specs may shorten `holdCheckIntervalMs` or adjust this. */
  holdRenewMs = ORBIT_MODELS_HOLD_RENEW_MS;
  /** How frequently the active-request timer checks `clock()` for hold renewal or max duration. */
  holdCheckIntervalMs = 60 * 1000;
  /** Wall-clock ceiling for a single request before it is ended and settled once. */
  maxRequestMs = ORBIT_MODELS_MAX_REQUEST_MS;
  /** Backoff delays between settlement write retries before logging reconciliation fields without rethrowing. */
  settleRetryDelaysMs: readonly number[] = [50, 150, 400];

  constructor(
    private readonly prisma: PrismaService,
    @Inject(ORBIT_MODELS_UPSTREAM) private readonly upstream: string,
  ) {}

  /**
   * The token's (session, person, account) when it may still be used; ACCOUNT_DISABLED when it may but for its person's
   * or its account's being disabled; null for every other way it may not: expired, or the session ended, was deleted,
   * moved to another account or provider. `namedSession` is the session the request says it is for, when it says one:
   * a token is good for its own alone.
   */
  async caller(token: string | undefined, namedSession?: string): Promise<OrbitModelsCaller | typeof ACCOUNT_DISABLED | null> {
    if (!token?.startsWith(ORBIT_MODEL_TOKEN_PREFIX)) return null;
    const row = await this.prisma.orbitModelToken.findUnique({
      where: { tokenHash: sha256(token) },
      select: {
        sessionId: true, userId: true, accountId: true, expiresAt: true,
        user: { select: { disabledAt: true } },
        account: { select: { orbitModelsUserId: true, ...ACCOUNT_STATE } },
        session: {
          select: {
            ownerId: true, provider: true, finishedAt: true, completedAt: true, deletedAt: true, cancelRequestedAt: true, endReason: true,
          },
        },
      },
    });
    if (!row || row.expiresAt.getTime() <= Date.now()) return null;
    if (namedSession !== undefined && namedSession !== row.sessionId) return null;
    const { session } = row;
    if (session.deletedAt || session.ownerId !== row.accountId) return null;
    // A session on another model holds such a token for a SubAgent that went on here once the account's own quota ran out (§7).
    if (session.provider !== ORBIT_MODELS_PROVIDER_SLUG
      && !(await continuesOnOrbitModels(this.prisma, row.accountId) && await runsSubagentOnOrbitModels(this.prisma, row.sessionId))) return null;
    // As the other gateways: an ended session serves on only while its handover left a SubAgent running on its tokens.
    if (!servesTurns(session) && !(await servesKeptSubagent(this.prisma, row.sessionId))) return null;
    if (accountOff(row.account) || row.user.disabledAt) return ACCOUNT_DISABLED;
    return { sessionId: row.sessionId, userId: row.userId, accountId: row.accountId, upstreamUserId: row.account.orbitModelsUserId };
  }

  /** A request of `caller`'s, on an allowed path (OrbitModelsGatewayController). */
  async forward(req: Request, res: Response, caller: OrbitModelsCaller): Promise<void> {
    const started = Date.now();
    const line = (what: string) => this.log.log(`session ${caller.sessionId}: ${what} in ${Date.now() - started}ms`);
    const key = orbitModelsKey();
    if (!key) {
      answerFailure(res, UNAVAILABLE);
      this.log.error(`session ${caller.sessionId}: refused, ${ORBIT_MODELS_KEY_ENV} is not set`);
      return;
    }
    let raw: Buffer;
    try {
      raw = await readBody(req);
    } catch {
      refuseAnthropic(res, 413, 'request_too_large', 'The request is larger than the Orbit gateway forwards.');
      return;
    }
    const parsed = parseJson(raw);
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
      refuseAnthropic(res, 400, 'invalid_request_error', 'The request body is not a JSON object.');
      return;
    }
    const body = parsed as Record<string, unknown>;
    // DeepSeek serves a name it does not know as a model of its own choosing, V4 Pro at Pro's price for a
    // `claude-opus*`, so only an exact name goes on. The one asked for is neither answered nor logged.
    const model = orbitModel(body.model);
    if (!model) {
      refuseAnthropic(res, 400, 'invalid_request_error', `This is not one of Orbit's models, which are: ${ORBIT_MODELS.map((m) => m.value).join(', ')}.`);
      line('refused, not a model on the list');
      return;
    }
    if (anthropicGatewayPath(req.originalUrl ?? req.url, ORBIT_MODELS_GATEWAY_PATH) === COUNT_TOKENS) {
      res.status(200).json({ input_tokens: estimateOrbitModelsInput(orbitModelsRequest(body, model.value, '')) });
      line('tokens counted');
      return;
    }
    if (body.stream !== true) {
      // OpenCode always streams, and an answer cut short says what it used only in a stream (design §11.1).
      refuseAnthropic(res, 400, 'invalid_request_error', 'Orbit models answer only streamed requests.');
      return;
    }
    const request = orbitModelsRequest(body, model.value, await this.upstreamUserId(caller));
    // Gone while its request was being read: nothing is held or asked for it.
    if (res.destroyed) return;
    const estimatedInputTokens = estimateOrbitModelsInput(request);
    const askedMaxTokens = typeof request.max_tokens === 'number' ? request.max_tokens : ORBIT_MODELS_MAX_TOKENS;
    const held = await this.hold(caller, model.value, estimatedInputTokens, askedMaxTokens, this.clock());
    if (!held.ok) {
      if (held.failure.retryAfter !== undefined) res.setHeader('retry-after', String(held.failure.retryAfter));
      if (!res.destroyed) answerFailure(res, held.failure);
      line(`model ${model.value}: refused, ${held.reason}`);
      return;
    }
    const { hold } = held;
    if (res.destroyed) {
      await this.settle(hold, { kind: 'RELEASED' });
      line(`model ${model.value}: released before sending, the client went away`);
      return;
    }
    if (hold.heldMaxTokens < askedMaxTokens) {
      request.max_tokens = hold.heldMaxTokens;
      const thinking = request.thinking as Record<string, unknown> | undefined;
      if (thinking && typeof thinking.budget_tokens === 'number' && thinking.budget_tokens >= hold.heldMaxTokens) {
        thinking.budget_tokens = hold.heldMaxTokens - 1;
      }
    }
    await this.relay(res, key, request, model.contextWindow, estimatedInputTokens, hold, (what) => line(`model ${model.value}: ${what}`));
  }

  /**
   * Expires holds left in HELD past their 15-minute TTL after a server crash (design §5.3). Each expired row is
   * released via a compare-and-set so concurrent sweeps log each expired hold at most once.
   */
  async expireStaleHolds(now: Date = this.clock()): Promise<number> {
    const stale = await this.prisma.orbitModelUsage.findMany({
      where: { state: 'HELD', holdExpiresAt: { lte: now } },
      select: { id: true, sessionId: true, model: true, heldAmount: true, currency: true },
      orderBy: { holdExpiresAt: 'asc' },
      take: 100,
    });
    let released = 0;
    for (const row of stale) {
      const { count } = await this.prisma.orbitModelUsage.updateMany({ where: { id: row.id, state: 'HELD', holdExpiresAt: { lte: now } }, data: { state: 'RELEASED', expiredAt: now, endedAt: now } });
      if (count === 1) {
        released += 1;
        this.log.warn(`hold ${row.id} (session ${row.sessionId ?? 'deleted'}, model ${row.model}) expired after 15 minutes; released ${row.heldAmount} ${row.currency}`);
      }
    }
    return released;
  }

  /**
   * Extends `hold_expires_at` by the full 15-minute TTL while a request is still alive so only a dead server's hold
   * expires. Transient DB errors are logged and never interrupt or crash the stream.
   */
  async renewHold(usageId: string, now: Date = this.clock()): Promise<boolean> {
    try {
      const { count } = await this.prisma.orbitModelUsage.updateMany({ where: { id: usageId, state: 'HELD' }, data: { holdExpiresAt: new Date(now.getTime() + ORBIT_MODELS_HOLD_TTL_MS) } });
      return count === 1;
    } catch (err) {
      const errCode = (err as { code?: unknown })?.code;
      const reason = typeof errCode === 'string' ? errCode : (err as Error)?.name || 'error';
      this.log.warn(`hold ${usageId}: could not extend hold expiry (${reason})`);
      return false;
    }
  }

  /**
   * Places a hold before any request reaches DeepSeek (design §5.3, §5.5): on the free credit, and on the balance when the
   * credit does not cover the request and an owner has the balance pay (§6.2). What refuses a request then is the balance.
   * Stale holds expire outside the transaction so no existing usage row is locked before the new row's session FK.
   */
  private async hold(
    caller: OrbitModelsCaller,
    model: string,
    estimatedInputTokens: number,
    askedMaxTokens: number,
    now: Date,
  ): Promise<HoldResult> {
    await this.expireStaleHolds(now);
    const free = await this.holdOn('CREDIT', caller, model, estimatedInputTokens, askedMaxTokens, now);
    if (free.ok || free.failure.status !== 402 || !(await paysForOrbitModels(this.prisma, caller.accountId))) return free;
    return this.holdOn('BALANCE', caller, model, estimatedInputTokens, askedMaxTokens, now);
  }

  /**
   * One hold under the account's advisory lock, or why there is none. A hold on the balance takes the account's sandbox lock
   * first, under which compute starts (managed-sandbox-capacity.ts), so that the two never count on the same money. It is a
   * transaction of its own, since the server's lock on free use is the last one that the credit's may take.
   */
  private async holdOn(
    source: typeof PAID_FROM_CREDIT | typeof PAID_FROM_BALANCE,
    caller: OrbitModelsCaller,
    model: string,
    estimatedInputTokens: number,
    askedMaxTokens: number,
    now: Date,
  ): Promise<HoldResult> {
    return withTransactionRetry(this.prisma, async (tx) => {
      if (source === PAID_FROM_BALANCE) await lockSandboxAccount(tx, caller.accountId);
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(${ORBIT_MODELS_ACCOUNT_LOCK_NS}, hashtext(${caller.accountId}))`;
      const balance = source === PAID_FROM_BALANCE ? await balanceFunds(tx, caller.accountId, now) : null;
      const status = await availabilityOf(tx, caller, now, balance ?? await this.funds(tx, caller, now));
      const priceEntry = this.prices[status.currency]?.[model];
      if (!priceEntry) return { ok: false, failure: UNAVAILABLE, reason: 'no price for currency' };
      const storedPrice = toStoredPrice(priceEntry);
      const est = BigInt(estimatedInputTokens);
      const fullHold = tokensCostMicros({ cachedInput: 0n, input: est, output: BigInt(askedMaxTokens) }, storedPrice);
      const billingRefusal = (budget: bigint): OrbitModelsFailure => ({
        status: 402,
        type: 'billing_error',
        message: status.refusalMessage ?? (budget <= 0n
          ? ORBIT_MODELS_STOP_MESSAGES.ORBIT_MODELS_CREDIT_USED_UP
          : ORBIT_MODELS_TOO_LITTLE_LEFT),
        ...(status.refusalCode ? { code: status.refusalCode } : {}),
        cliRetries: false,
        effect: null,
      });
      // Running out of money never answers 429 (§5.5): check unheld balance before concurrency.
      if (status.unheld < fullHold && maxOutputTokensThatFit(status.unheld, est, storedPrice, askedMaxTokens) < ORBIT_MODELS_MIN_MAX_TOKENS) {
        return { ok: false, failure: billingRefusal(status.unheld), reason: 'insufficient funds' };
      }
      // An account that pays is allowed as many on what is left of its credit.
      const pays = status.paying || (status.activeHolds >= ORBIT_MODELS_FREE_CONCURRENCY && await paysForOrbitModels(tx, caller.accountId));
      const limit = pays ? ORBIT_MODELS_PAID_CONCURRENCY : ORBIT_MODELS_FREE_CONCURRENCY;
      if (status.activeHolds >= limit) {
        return {
          ok: false,
          failure: {
            status: 429,
            type: 'rate_limit_error',
            message: `Orbit models allow at most ${limit} requests at once on this account. Try again in a moment.`,
            cliRetries: true,
            effect: null,
          },
          reason: `at concurrency limit (${limit})`,
        };
      }
      let heldMaxTokens = askedMaxTokens;
      let heldAmount = fullHold;
      if (status.available < fullHold) {
        const fits = maxOutputTokensThatFit(status.available, est, storedPrice, askedMaxTokens);
        if (fits < ORBIT_MODELS_MIN_MAX_TOKENS) {
          // There is enough but for the account's own open holds, so it is not finished yet.
          return {
            ok: false,
            failure: {
              ...billingRefusal(status.available),
              message: ORBIT_MODELS_STOP_MESSAGES.ORBIT_MODELS_CREDIT_HELD,
              code: ORBIT_MODELS_FREE_REFUSALS.HELD,
            },
            reason: 'the rest is held',
          };
        }
        heldMaxTokens = fits;
        heldAmount = tokensCostMicros({ cachedInput: 0n, input: est, output: BigInt(heldMaxTokens) }, storedPrice);
      }
      const heldTokens = { cachedInput: 0n, input: est, output: BigInt(heldMaxTokens) };
      // At the peak price when it may still be running in peak hours, so that the day's free use never comes out higher.
      const mayPeak = isDeepSeekPeakRequest(now, new Date(now.getTime() + this.maxRequestMs));
      const row = await tx.orbitModelUsage.create({
        data: {
          accountId: caller.accountId,
          userId: caller.userId,
          sessionId: caller.sessionId,
          model,
          state: 'HELD',
          currency: status.currency,
          cachedInputPrice: storedPrice.cachedInput,
          inputPrice: storedPrice.input,
          outputPrice: storedPrice.output,
          estimatedInputTokens: est,
          heldMaxTokens,
          heldAmount,
          paidFrom: status.paying ? PAID_FROM_BALANCE : PAID_FROM_CREDIT,
          heldDeepseekCost: tokensCostMicros(heldTokens, deepseekPrice(this.usdPrice(status.currency, model, storedPrice), mayPeak)),
          sentAt: now,
          holdExpiresAt: new Date(now.getTime() + ORBIT_MODELS_HOLD_TTL_MS),
        },
        select: { id: true },
      });
      // The server's daily limit on free use (§6.1), taken last: every free request of the server waits on this lock, so
      // nothing that could wait on a row comes after it. The day's use already counts this hold.
      if (!status.paying) {
        await lockFreeUse(tx);
        if (await freeUseOnDay(tx, now) > orbitModelsFreeDailyLimit()) {
          await tx.orbitModelUsage.delete({ where: { id: row.id } });
          return {
            ok: false,
            failure: {
              status: 402,
              type: 'billing_error',
              message: ORBIT_MODELS_STOP_MESSAGES.ORBIT_MODELS_FREE_DAILY_LIMIT,
              code: ORBIT_MODELS_FREE_REFUSALS.DAILY_LIMIT,
              cliRetries: false,
              effect: null,
            },
            reason: "the server's daily limit on free use",
          };
        }
      }
      return {
        ok: true,
        hold: {
          usageId: row.id,
          sessionId: caller.sessionId,
          userId: caller.userId,
          model,
          currency: status.currency,
          storedPrice,
          heldMaxTokens,
          heldAmount,
          sentAt: now,
        },
      };
    }, loggedRetry(this.log, 'orbitModels.hold'));
  }

  /**
   * Settles or releases a held request once using a compare-and-set on `state = 'HELD'` or an expired hold
   * (`state = 'RELEASED' AND expired_at IS NOT NULL`) so a live request that ran past expiry still settles once,
   * while an already-settled or request-released row (`expired_at IS NULL`) changes nothing.
   *
   * Retries failed settlement writes with bounded backoff and catches exhaustion without throwing, logging only
   * reconciliation identifiers, token counts, and amounts so a DB outage never crashes Node or drops a charge silently.
   */
  async settle(hold: OrbitModelsHold, outcome: OrbitModelsSettleOutcome, endedAt: Date = this.clock()): Promise<boolean> {
    const where = {
      id: hold.usageId,
      OR: [{ state: 'HELD' }, { state: 'RELEASED', expiredAt: { not: null } }],
    };
    const tokens = outcome.kind === 'SETTLED'
      ? { cachedInput: outcome.cachedInputTokens, input: outcome.inputTokens, output: outcome.outputTokens }
      : { cachedInput: 0n, input: 0n, output: 0n };
    let chargedAmount = 0n;
    let deepseekCost = 0n;
    let baseUsd: OrbitModelStoredPrice = hold.storedPrice;
    let peak = false;
    if (outcome.kind === 'SETTLED') {
      chargedAmount = tokensCostMicros(tokens, hold.storedPrice);
      baseUsd = this.usdPrice(hold.currency, hold.model, hold.storedPrice);
      peak = isDeepSeekPeakRequest(hold.sentAt, endedAt);
      deepseekCost = tokensCostMicros(tokens, deepseekPrice(baseUsd, peak));
      if (tokens.output > BigInt(hold.heldMaxTokens)) {
        this.log.warn(`session ${hold.sessionId}: model ${hold.model} answered ${tokens.output} output tokens above held max_tokens ${hold.heldMaxTokens}`);
      }
    }
    const data = outcome.kind === 'RELEASED'
      ? { state: 'RELEASED', expiredAt: null, endedAt }
      : {
          state: 'SETTLED',
          expiredAt: null,
          cachedInputTokens: tokens.cachedInput,
          inputTokens: tokens.input,
          outputTokens: tokens.output,
          chargedAmount,
          deepseekCost,
          peak,
          endedAt,
        };
    let count = 0;
    for (let attempt = 0; ; attempt += 1) {
      try {
        ({ count } = await this.prisma.orbitModelUsage.updateMany({ where, data }));
        break;
      } catch (err) {
        const errCode = (err as { code?: unknown })?.code;
        const reason = typeof errCode === 'string' ? errCode : (err as Error)?.name || 'error';
        if (attempt < this.settleRetryDelaysMs.length) {
          this.log.warn(`usage ${hold.usageId} (session ${hold.sessionId}, model ${hold.model}): settlement write failed on attempt ${attempt + 1} (${reason}), retrying`);
          await sleep(this.settleRetryDelaysMs[attempt]);
          continue;
        }
        this.log.error(`usage ${hold.usageId} (session ${hold.sessionId}, model ${hold.model}): settlement failed after ${attempt + 1} attempts (${reason}); outcome=${outcome.kind} cached_input_tokens=${tokens.cachedInput} input_tokens=${tokens.input} output_tokens=${tokens.output} charged_amount=${chargedAmount} ${hold.currency} deepseek_cost=${deepseekCost} USD`);
        return false;
      }
    }
    if (count !== 1) return false;
    if (outcome.kind === 'SETTLED') {
      const usdChargedMicros = hold.currency === 'USD' ? chargedAmount : tokensCostMicros(tokens, baseUsd);
      await this.recordSessionUsage(hold, tokens, usdChargedMicros);
    }
    return true;
  }

  /**
   * Mirrors `AnthropicGatewayService#record`: adds the settled cost to `session.cost_usd` and writes a `usage` row.
   * Failures (such as a session deleted mid-request) are logged and never undo settlement.
   */
  private async recordSessionUsage(
    hold: OrbitModelsHold,
    tokens: { cachedInput: bigint; input: bigint; output: bigint },
    usdChargedMicros: bigint,
  ): Promise<void> {
    const costUsd = Number(usdChargedMicros) / 1_000_000;
    try {
      const actorId = (typeof this.prisma.session?.findUnique === 'function'
        ? await askerInSession(this.prisma, hold.sessionId)
        : undefined) ?? hold.userId ?? null;
      await this.prisma.session.update({
        where: { id: hold.sessionId },
        data: {
          costUsd: { increment: costUsd },
          llmUsage: {
            create: {
              actorId,
              model: hold.model,
              inputTokens: tokens.input,
              cacheReadInputTokens: tokens.cachedInput,
              outputTokens: tokens.output,
              costUsd,
            },
          },
        },
        select: { id: true },
      });
    } catch (e) {
      this.log.warn(`session ${hold.sessionId}: could not record usage: ${(e as Error).message}`);
    }
  }

  /**
   * Sends the request and passes the answer back as it arrives. A client that goes away stops it, but not before
   * DeepSeek's `message_start`: a request cut earlier is usually billed in full, and one cut there was not (§11.1).
   */
  private async relay(
    res: Response,
    key: string,
    request: Record<string, unknown>,
    contextWindow: number,
    inputTokensEstimate: number,
    hold: OrbitModelsHold,
    line: (what: string) => void,
  ): Promise<void> {
    const payload = Buffer.from(JSON.stringify(request), 'utf8');
    const fail = (failure: OrbitModelsFailure, what: string) => {
      if (failure.retryAfter !== undefined) res.setHeader('retry-after', String(failure.retryAfter));
      if (!res.destroyed) answerFailure(res, failure);
      line(what);
    };
    const said = (status: number | null, type: unknown, message: unknown, headers: IncomingHttpHeaders) =>
      upstreamFailure(status, type, message, headers, { contextWindow, inputTokensEstimate });
    let settled = false;
    let timedOut = false;
    let upstreamResponse: IncomingMessage | undefined;
    let rejectBeforeHeaders: ((err: Error) => void) | undefined;
    let lastRenewAt = hold.sentAt.getTime();
    let renewing: Promise<unknown> | undefined;
    let renewTimer: ReturnType<typeof setInterval> | undefined;
    let maxTimer: ReturnType<typeof setTimeout> | undefined;
    const stopTimers = () => {
      if (renewTimer) clearInterval(renewTimer);
      if (maxTimer) clearTimeout(maxTimer);
    };
    const triggerMaxDuration = () => {
      if (settled || timedOut) return;
      timedOut = true;
      stopTimers();
      this.log.warn(`session ${hold.sessionId}: model ${hold.model}: ended after reaching max request duration (${this.maxRequestMs}ms)`);
      if (upstreamResponse) upstreamResponse.destroy();
      else rejectBeforeHeaders?.(Object.assign(new Error('max request duration exceeded'), { code: 'ETIMEDOUT' }));
    };
    const tickHold = () => {
      if (settled || timedOut) return;
      const now = this.clock();
      if (now.getTime() - hold.sentAt.getTime() >= this.maxRequestMs) {
        triggerMaxDuration();
        return;
      }
      if (now.getTime() - lastRenewAt >= this.holdRenewMs && !renewing) {
        lastRenewAt = now.getTime();
        renewing = this.renewHold(hold.usageId, now).finally(() => { renewing = undefined; });
      }
    };
    const finishHold = async (outcome: OrbitModelsSettleOutcome) => {
      stopTimers();
      if (settled) return;
      settled = true;
      await renewing;
      await this.settle(hold, outcome);
    };
    renewTimer = setInterval(tickHold, Math.max(10, Math.min(this.holdRenewMs, this.holdCheckIntervalMs)));
    renewTimer.unref();
    maxTimer = setTimeout(triggerMaxDuration, Math.max(1, this.maxRequestMs));
    maxTimer.unref();
    try {
      const upstreamPromise = exchangeUpstream(this.agent, 'POST', `${this.upstream}/v1/messages`, {
        'content-type': 'application/json',
        accept: 'text/event-stream',
        'anthropic-version': '2023-06-01',
        'x-api-key': key,
        'content-length': String(payload.length),
      }, payload, null);
      upstreamPromise.then((late) => { if (timedOut) late.destroy(); }, () => undefined);
      const beforeHeadersTimeout = new Promise<never>((_resolve, reject) => { rejectBeforeHeaders = reject; });
      const response = await Promise.race([upstreamPromise, beforeHeadersTimeout]);
      upstreamResponse = response;
      const status = response.statusCode ?? 502;
      if (status >= 300) {
        const error = (parseJson(await readAll(response)) as { error?: { type?: unknown; message?: unknown } } | undefined)?.error;
        await finishHold({ kind: 'RELEASED' });
        fail(said(status, error?.type, error?.message, response.headers), `DeepSeek answered ${status} ${kind(error?.type)}`);
        return;
      }
      const early = await earlyFailure(response, messagesFirstWord);
      if (early) {
        response.destroy();
        await finishHold({ kind: 'RELEASED' });
        fail(said(null, early.code, early.message, response.headers), `DeepSeek failed before output, ${kind(early.code)}`);
        return;
      }
      if (res.destroyed) {
        response.destroy();
        await finishHold({ kind: 'RELEASED' });
        line('stopped before output, the client went away');
        return;
      }
      const passed = new MessagesPassThrough((type, message) => said(null, type, message, response.headers));
      await relayMessagesStream(response, res, passed, async (complete) => {
        if (passed.failed) response.destroy();
        await finishHold(passed.outcome());
        line(timedOut ? 'ended after max request duration' : passed.failed ? `DeepSeek failed during output, ${kind(passed.failed)}` : complete ? 'answered' : 'cut off');
      }, tickHold);
    } catch (e) {
      // Only the code: the error itself can hold the request.
      const code = (e as NodeJS.ErrnoException).code ?? 'no code';
      await finishHold({ kind: 'RELEASED' });
      fail(said(null, undefined, undefined, {}), timedOut ? 'ended after max request duration' : `DeepSeek not reached or lost, ${code}`);
    } finally {
      stopTimers();
      await finishHold({ kind: 'RELEASED' });
    }
  }

  /** DeepSeek's off-peak price for the model, in USD: the price a USD request stored, or today's for one in another currency. */
  private usdPrice(currency: OrbitModelsCurrency, model: string, storedPrice: OrbitModelStoredPrice): OrbitModelStoredPrice {
    return currency === 'USD' ? storedPrice : toStoredPrice(this.prices.USD[model] ?? { cachedInput: 0, input: 0, output: 0 });
  }

  /** The account's random id at DeepSeek, made at its first request; of two made at once, the one stored first. */
  private async upstreamUserId(caller: OrbitModelsCaller): Promise<string> {
    if (caller.upstreamUserId) return caller.upstreamUserId;
    await this.prisma.account.updateMany({
      where: { id: caller.accountId, orbitModelsUserId: null },
      data: { orbitModelsUserId: randomUUID() },
    });
    const account = await this.prisma.account.findUniqueOrThrow({ where: { id: caller.accountId }, select: { orbitModelsUserId: true } });
    return account.orbitModelsUserId!;
  }
}

/** What DeepSeek charges Orbit: its off-peak price, doubled in peak hours (§4). */
function deepseekPrice(offPeak: OrbitModelStoredPrice, peak: boolean): OrbitModelStoredPrice {
  return peak ? { cachedInput: offPeak.cachedInput * 2n, input: offPeak.input * 2n, output: offPeak.output * 2n } : offPeak;
}

type OrbitModelsFailure = GatewayFailure & { retryAfter?: number };

/**
 * Orbit's own trouble, such as a refused key or no money at DeepSeek: nothing the person can mend, and asking again
 * does not help. A 403 ends OpenCode's turn at once (design §11.4). Never a 402, which says that their money ran out.
 */
const UNAVAILABLE: OrbitModelsFailure = {
  status: 403,
  type: 'permission_error',
  message: 'Orbit models are not available right now.',
  cliRetries: false,
  effect: null,
};

/** The longest a client is told to wait: OpenCode obeys any `retry-after`, an hour included (design §11.4). */
const MAX_RETRY_AFTER_S = 30;

/**
 * What a client is told of a failure at DeepSeek: `status` is null for one that came inside the stream. The words are
 * Orbit's. DeepSeek's `message` only decides whether the conversation is too long, which is answered in the words an
 * engine compacts on.
 */
function upstreamFailure(
  status: number | null,
  type: unknown,
  message: unknown,
  headers: IncomingHttpHeaders,
  size: { contextWindow: number; inputTokensEstimate: number },
): OrbitModelsFailure {
  // A status says what failed; the type is read only where there is none.
  if (status === null ? type === 'rate_limit_error' : status === 429) {
    const asked = headers['retry-after'] !== undefined || headers['retry-after-ms'] !== undefined;
    return {
      status: 429,
      type: 'rate_limit_error',
      message: 'Orbit models are busy right now. Try again in a moment.',
      cliRetries: true,
      effect: null,
      ...(asked ? { retryAfter: Math.min(MAX_RETRY_AFTER_S, Math.ceil(rateLimitWait(headers, undefined, 1) / 1000)) } : {}),
    };
  }
  if (status === null ? type === 'invalid_request_error' : [400, 413, 422].includes(status)) {
    const tooLong = status === 413 || /context length|too long|too many tokens/i.test(String(message ?? ''));
    return {
      status: 400,
      type: 'invalid_request_error',
      message: tooLong ? anthropicError('context_length_exceeded', '', size).message : 'DeepSeek did not accept this request.',
      cliRetries: false,
      effect: null,
    };
  }
  if (status === null ? OUR_TROUBLE.has(String(type)) : status < 500 && status !== 408) return UNAVAILABLE;
  return { status: 529, type: 'overloaded_error', message: 'DeepSeek could not answer. Try again in a moment.', cliRetries: true, effect: null };
}

/** The errors that are about Orbit's account at DeepSeek, or about where the gateway sends its requests. */
const OUR_TROUBLE = new Set(['authentication_error', 'billing_error', 'permission_error', 'not_found_error']);

/** An error's type as it may be logged: a word of the API's, or nothing. */
function kind(type: unknown): string {
  return typeof type === 'string' && /^[a-z_]{1,40}$/.test(type) ? type : 'error';
}

/** A Messages stream has begun at `message_start`; an `error` before it is a failure, and a `ping` says nothing. */
const messagesFirstWord: FirstWord = (event) => {
  if (event?.type === 'message_start') return null;
  if (event?.type !== 'error') return 'skip';
  const error = (event.error ?? {}) as { type?: unknown; message?: unknown };
  return { code: String(error.type ?? 'api_error'), message: String(error.message ?? '') };
};

/** A token count from an SSE usage payload: a non-negative integer as BigInt. */
function countBig(value: unknown): bigint {
  return typeof value === 'number' && Number.isFinite(value) && value > 0 ? BigInt(Math.floor(value)) : 0n;
}

/**
 * DeepSeek's stream as it is passed back: every event as it came, as soon as it is whole, except an `error`, which is
 * told in Orbit's words (upstreamFailure). Tracks `message_start` input, `content_block_delta` count and final
 * `message_delta` usage so interrupted and complete streams settle per design §5.3.
 */
/**
 * Passes a Messages SSE stream through while awaiting settlement before closing a completed response, so sequential
 * requests sent immediately on HTTP EOF never observe a stale HELD row or concurrency slot.
 */
function relayMessagesStream(
  response: IncomingMessage,
  res: Response,
  passed: MessagesPassThrough,
  onFinish: (complete: boolean) => Promise<void>,
  onActivity?: () => void,
): Promise<void> {
  return new Promise((resolve) => {
    relayHead(res, response);
    res.removeHeader('content-length');
    res.removeHeader('content-encoding');
    res.setHeader('content-type', passed.contentType);
    res.flushHeaders();
    let finished = false;
    const finish = async (complete: boolean, tail?: string) => {
      if (finished) return;
      finished = true;
      try {
        await onFinish(complete);
      } catch {
        // settle() catches and logs DB failures; swallow any unexpected error so stream listeners never emit unhandled rejections.
      } finally {
        if (complete && !res.destroyed) {
          if (tail) res.end(tail);
          else res.end();
        } else if (!complete && !res.destroyed) {
          res.destroy();
        }
        resolve();
      }
    };
    response.on('data', (chunk: Buffer) => {
      onActivity?.();
      const out = passed.push(chunk);
      if (out.length > 0 && !res.write(out)) {
        response.pause();
        res.once('drain', () => {
          onActivity?.();
          response.resume();
        });
      }
    });
    response.on('end', () => {
      const tail = passed.end();
      void finish(true, tail);
    });
    response.on('error', () => {
      void finish(false);
    });
    // After 'end' this changes nothing. Without one the answer was cut, or the time limit destroyed one that DeepSeek had
    // sent whole and a slow client had not read, which 'end' never follows.
    response.on('close', () => {
      void finish(false);
    });
    res.once('close', () => {
      if (!res.writableFinished) response.destroy();
      void finish(false);
    });
  });
}

class MessagesPassThrough {
  readonly contentType = 'text/event-stream; charset=utf-8';
  /** The type of the error the stream ended in, if it did. */
  failed?: string;
  private readonly decoder = new StringDecoder('utf8');
  private pending = '';
  private startInputTokens = 0n;
  private startCachedInputTokens = 0n;
  private contentBlockDeltas = 0n;
  private sawFinalDelta = false;
  private finalInputTokens?: bigint;
  private finalCachedInputTokens?: bigint;
  private finalOutputTokens = 0n;

  constructor(private readonly failure: (type: unknown, message: unknown) => OrbitModelsFailure) {}

  push(chunk: Buffer): string {
    this.pending += this.decoder.write(chunk);
    const events = this.pending.split(/(?<=\r?\n\r?\n)/);
    this.pending = /\r?\n\r?\n$/.test(events[events.length - 1]) ? '' : events.pop()!;
    return events.map((event) => this.pass(event)).join('');
  }

  end(): string {
    return this.pass(this.pending + this.decoder.end());
  }

  outcome(): OrbitModelsSettleOutcome {
    if (this.sawFinalDelta && !this.failed) {
      return {
        kind: 'SETTLED',
        cachedInputTokens: this.finalCachedInputTokens ?? this.startCachedInputTokens,
        inputTokens: this.finalInputTokens ?? this.startInputTokens,
        outputTokens: this.finalOutputTokens,
      };
    }
    if (this.contentBlockDeltas > 0n) {
      return {
        kind: 'SETTLED',
        cachedInputTokens: this.sawFinalDelta
          ? (this.finalCachedInputTokens ?? this.startCachedInputTokens)
          : this.startCachedInputTokens,
        inputTokens: this.sawFinalDelta
          ? (this.finalInputTokens ?? this.startInputTokens)
          : this.startInputTokens,
        outputTokens: this.sawFinalDelta ? this.finalOutputTokens : this.contentBlockDeltas,
      };
    }
    return { kind: 'RELEASED' };
  }

  private pass(event: string): string {
    const data = event.split(/\r?\n/).filter((l) => l.startsWith('data:')).map((l) => l.slice(5)).join('\n');
    const parsed = data ? (parseJson(Buffer.from(data)) as Record<string, unknown> | undefined) : undefined;
    if (parsed && typeof parsed === 'object') {
      if (parsed.type === 'message_start') {
        const usage = (parsed.message as Record<string, unknown> | undefined)?.usage as Record<string, unknown> | undefined;
        if (usage) {
          this.startInputTokens = countBig(usage.input_tokens) + countBig(usage.cache_creation_input_tokens);
          this.startCachedInputTokens = countBig(usage.cache_read_input_tokens);
        }
      } else if (parsed.type === 'content_block_delta') {
        this.contentBlockDeltas += 1n;
      } else if (parsed.type === 'message_delta') {
        const usage = parsed.usage as Record<string, unknown> | undefined;
        if (usage && typeof usage === 'object') {
          this.sawFinalDelta = true;
          this.finalOutputTokens = countBig(usage.output_tokens);
          if (usage.input_tokens !== undefined || usage.cache_creation_input_tokens !== undefined) {
            this.finalInputTokens = countBig(usage.input_tokens) + countBig(usage.cache_creation_input_tokens);
          }
          if (usage.cache_read_input_tokens !== undefined) {
            this.finalCachedInputTokens = countBig(usage.cache_read_input_tokens);
          }
        }
      } else if (parsed.type === 'error') {
        const err = (parsed.error ?? {}) as { type?: unknown; message?: unknown };
        this.failed = String(err.type ?? 'api_error');
        const { type, message } = this.failure(this.failed, err.message);
        return toSse([{ type: 'error', error: { type, message } }]);
      }
    } else if (/^event:\s*error\b/m.test(event) && data) {
      this.failed = 'api_error';
      const { type, message } = this.failure(this.failed, undefined);
      return toSse([{ type: 'error', error: { type, message } }]);
    }
    return event;
  }
}
