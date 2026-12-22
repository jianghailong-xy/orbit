import { Inject, Injectable, Logger } from '@nestjs/common';
import type { Request, Response } from 'express';
import { request as httpRequest, type IncomingMessage } from 'node:http';
import { Agent as HttpsAgent, request as httpsRequest } from 'node:https';
import { AgentProvider } from '@orbit/shared';
import { ACCOUNT_DISABLED, DisabledAccounts } from '../auth/disabled-accounts';
import { sha256 } from '../common/crypto.util';
import { isHeld } from '../common/session-release';
import { PrismaService } from '../prisma/prisma.service';
import { poolPauseBlocksRequest } from './pool-pause';
import { claudeCodexLoginEnabled } from './codex-login-claude';
import { RealtimeService } from '../realtime/realtime.service';
import { ACCESS_TOKEN_FALLBACK_MS, accountOf, maskedAccount } from './codex-login';
import {
  ACCESS_TOKEN_REFRESH_WINDOW_MS,
  accountName,
  codexUsageSnapshot,
  codexVersionFromUserAgent,
  loginBackendBase,
  loginForwardedHeaders,
  loginMissingReason,
  loginProviderRequest,
  loginSignedOutNotice,
  loginSpentNotice,
  POOL_LOGIN_TOKEN_ENDPOINT,
  POOL_LOGIN_UPSTREAM,
  refreshRefusal,
  refreshRequestBody,
  usageLimitResetAt,
} from './codex-login-gateway';
import { CodexLoginService } from './codex-login.service';
import {
  accountModels,
  parseCodexModels,
  planModelRefusal,
  planModelRefusalMessage,
  readPoolOfferedModels,
} from './codex-pool-models';
import { responseCostMicros } from './openai-prices';
import {
  credentialOwnerDisabled,
  gatewayTarget,
  parseJson,
  poolOwnerDisabled,
  readAll,
  readBody,
  refuse,
  relayHead,
  relayStream,
  sendUpstream,
  SPENT_ERROR_CODES,
  throttledUntil,
  type Answer,
  type GatewayCaller,
} from './pool-gateway.service';
import { PoolLoginLedger } from './pool-login-ledger';
import { PoolNotices } from './pool-notice';
import { decryptSecret, encryptSecret } from './provider-crypto';
import { readResponsesEvent, type ResponsesOutcome } from './responses-stream-tap';
import { servesKeptSubagent } from './kept-subagent-gateway';

/** A header's first value. */
const firstHeader = (value: string | string[] | undefined): string | undefined => (Array.isArray(value) ? value[0] : value);

/** The model codex's request body names, if it is codex's JSON. */
function modelOf(body: Buffer): string | null {
  const model = (parseJson(body) as { model?: unknown } | undefined)?.model;
  return typeof model === 'string' && model ? model : null;
}

/** How long a refresh may take before the request that needed it is answered 502. */
const REFRESH_TIMEOUT_MS = 15_000;

/** How long a read of an account's models (`GET /codex/models`) may take. */
const MODELS_TIMEOUT_MS = 10_000;
/** How soon the same account's models, on the same plan, are asked for again after a read that failed. */
const MODELS_RETRY_MS = 10 * 60_000;

/** A 429 that is the subscription's limit, which a wait mends — `usage_not_included` is a plan, not a limit. */
const SPENT = new Set([...SPENT_ERROR_CODES].filter((code) => code !== 'usage_not_included'));

/**
 * How a refusal reaches the caller, in its own protocol: `refuse` (pool-gateway.service.ts) for codex, which
 * reads OpenAI's error shape; Anthropic's for Claude Code (anthropic-login-gateway.service.ts).
 */
export type LoginRefusal = (res: Response, status: number, code: string, message: string) => void;

/** A login as the gateway uses one. The access token is decrypted only for the request, and never kept. */
export interface GatewayLogin {
  accountId: string;
  /** Who signed it in: only they can sign it in again (migration 0371). */
  userId: string;
  email: string | null;
  state: string;
  accessTokenEnc: string;
  expiresAt: Date;
  spentUntil: Date | null;
  pausedAt?: Date | null;
  pausedUntil?: Date | null;
  /** Its plan, and the models the backend listed for it under `modelsPlan` (migration 2297). */
  plan?: string | null;
  models?: unknown;
  modelsPlan?: string | null;
}

const LOGIN_SELECT = {
  accountId: true, userId: true, email: true, state: true, accessTokenEnc: true, expiresAt: true,
  spentUntil: true, pausedAt: true, pausedUntil: true, plan: true, models: true, modelsPlan: true,
} as const;

/** What a refresh came to. */
type Refreshed =
  | { kind: 'OK'; accessToken: string; plan?: string | null }
  | { kind: 'REFUSED'; message: string }
  | { kind: 'UNREACHABLE'; message: string }
  | { kind: 'GONE' };

/**
 * The pool gateway for a Codex pool of the account owner's own ChatGPT login (P3-b; migrations 0323 and
 * 0324; docs/codex-shared-pool-design.md in the 2026-09-28 direction): a session on such a pool runs codex
 * with the gateway as its OpenAI endpoint and a session token as its key; this checks the token, puts the
 * login in its place — `Authorization: Bearer <access token>` and `ChatGPT-Account-ID`, the pair the
 * official codex CLI authenticates to ChatGPT's Codex backend with — and passes the request to that
 * backend and the answer back byte for byte. The login never leaves this process: not to a runner, not to
 * a log, not to a response.
 *
 * What it decides, and nothing more:
 * - WHO (`caller`, for a login pool's token, `orbit-gwl-`): the token's hash names one (pool, owner,
 *   session). A token revoked or expired, a session no longer open, moved to another provider or not its
 *   token's person's, or the pool deleted — the last deletes the token row itself — is 401; a good token of
 *   an owner an administrator disabled is 403 ACCOUNT_DISABLED, as their runner credential is. The token names
 *   no account (migration 0355), so no account's leaving the pool refuses it here. It authenticates and
 *   nothing more: which upstream a request goes to is the session's (PoolGatewayController) — an owner's
 *   session the claim put on one of the pool's API keys (migration 0358) goes to OpenAI's API on that key,
 *   through PoolGatewayService, on this same token.
 * - DISABLED ACCOUNTS (`forward`, before anything else): a pool whose owner an administrator disabled serves
 *   nobody, and neither does a ChatGPT account whose contributor is disabled — 403 ACCOUNT_DISABLED, nothing
 *   sent to the backend or the token endpoint (docs/google-sign-in-design.md §5.5). Read from
 *   DisabledAccounts, the set JwtAuthGuard reads: at once on the server whose administrator disabled or
 *   enabled the account, within 30 seconds on every other.
 * - WHAT: only the allowed paths (codex-login-gateway.ts loginGatewayAllows — the turn, and the ChatGPT
 *   backend calls the CLI makes for itself when signed in: routing, plugins, settings, analytics);
 *   anything else is 403.
 * - WHOSE (`forward`): a ChatGPT account of the pool runs the sessions of everyone in the pool — its
 *   owner's, and those of the people they added (2026-10-03; the pool's owner asked for it), whatever kind
 *   of token the request arrived on. Signing an account in or out is still the owner's alone, and a
 *   refusal that asks for one is worded for whoever reads it (byContributor).
 * - WHICH ACCOUNT: `session.pool_codex_account_id`, the account the last claim recorded on the session —
 *   never one the token names, which is nothing. An engine warm on a token minted before the session moved
 *   therefore sends on the account the session is on now; the gateway chooses no account and moves no
 *   session. A session whose account the pool no longer holds, or which has none, is refused here with the
 *   reason, and its next claim is what moves it.
 * - FRESHNESS: an access token about to expire is refreshed first, and one the backend answers 401 is
 *   refreshed and the request sent again once — the codex CLI's own recovery, on the same OAuth client and
 *   the same request (`refreshRequestBody`). This is the only place the pair is rotated, one refresh at a
 *   time per account (a refresh token is good once), under the account row's lock.
 * - WHAT THE BACKEND SAID: `usage_limit_reached` records the reset it names on the account (`spent_until`)
 *   before the 429 goes back unchanged, and the session is owed the line saying so; its retry goes at once
 *   when another account can take it, whose claim moves the session there, else waits for the first reset
 *   (QueueService.loginPoolRetryAt) — no other account is tried here. A refresh the token endpoint
 *   refuses, or a 401 on a token just refreshed, signs the account out (SIGNED_OUT, which only its owner
 *   can undo by signing in again) and is answered 403 with that — not 401, which the runner would read as
 *   its own login failing. A rate limit is waited out on the same login (sendUpstream); one that outlasts
 *   that wait is recorded as a short `throttled_until` on the account before its 429 goes back, so no claim
 *   picks the account until it passes and the failed turn's retry waits for that instead of a ladder.
 * - WHAT IT USED: the usage each answer ends with, per session and hour, into PoolLoginLedger, with the
 *   x-codex-* window reading the answer carried.
 * - WHAT THE ACCOUNT MAY RUN (migration 2297, codex-pool-models.ts): a turn on an account with no model list
 *   read under its current plan — never read, or its plan rewritten by a refresh since — has the backend's
 *   `GET /codex/models` read on that account in the background (readModels), which is what the pool's
 *   pickers and routing offer from. A turn the backend refuses because the account's plan does not include
 *   its model has the list read again and is answered 400 in words that say so — the plan, the model, what
 *   the pool can run, and what to do — and the session is owed the same line, in place of the backend's own.
 *
 * No database connection is held while a response streams: every read and every write is made before the
 * answer starts — the refresh's included — or handed to the ledger's batch.
 */
@Injectable()
export class PoolLoginGatewayService {
  private readonly log = new Logger('PoolLoginGateway');
  private readonly agent = new HttpsAgent({ keepAlive: true, maxSockets: 256 });
  /** The refresh in flight for each account, which every request that needs one in this process shares. */
  private readonly refreshing = new Map<string, Promise<Refreshed>>();
  /** When each (pool, account, plan)'s models were last asked for in the background, so a failing read is not
   *  repeated on every turn. */
  private readonly modelReads = new Map<string, number>();
  private readonly notices: PoolNotices;

  constructor(
    private readonly prisma: PrismaService,
    private readonly logins: CodexLoginService,
    private readonly ledger: PoolLoginLedger,
    // @Global RealtimeModule: a notice's carrier wakes the runner's inbox poll.
    realtime: RealtimeService,
    @Inject(POOL_LOGIN_UPSTREAM) private readonly upstream: string,
    @Inject(POOL_LOGIN_TOKEN_ENDPOINT) private readonly tokenEndpoint: string,
    private readonly disabled: DisabledAccounts,
  ) {
    this.notices = new PoolNotices(prisma, realtime);
  }

  /**
   * A request of a session on one of its pool's ChatGPT accounts (or of a login pool's session on nothing),
   * sent on to ChatGPT's Codex backend on that account — `caller` authenticated by either kind of token, and
   * the path already allowed (PoolGatewayController). Every session of the pool is served here, its owner's
   * and the people they added to it alike: the accounts are the owner's, and run their sessions too.
   */
  async forward(req: Request, res: Response, caller: GatewayCaller): Promise<void> {
    const started = Date.now();
    const target = gatewayTarget(req.originalUrl ?? req.url);
    const login = await this.accountFor(res, caller, refuse);
    if (!login) return;
    const account = maskedAccount(login.accountId);
    let body: Buffer;
    try {
      body = await readBody(req);
    } catch {
      refuse(res, 413, 'orbit_gateway_request_too_large', 'The request is larger than the Orbit pool gateway forwards');
      return;
    }
    const now = new Date();
    // The turn comes from a session's codex on a configured provider, which omits what only the CLI's
    // built-in ChatGPT provider adds and never asks for the backend's other paths — so the gateway builds
    // that shape for `/responses` alone. Every other allowed path is one the CLI sends when it is signed
    // in itself, and is forwarded as it came, on the login's credential.
    const turn = target.path === '/responses';
    const url = `${turn ? this.upstream : loginBackendBase(this.upstream)}${target.path}${target.query}`;
    const prepared = turn ? loginProviderRequest(req.headers, body) : { body, extra: {} };
    const answer = await this.exchange(res, caller, login, refuse, (credential) =>
      sendUpstream(
        this.agent, req.method, url,
        loginForwardedHeaders(req.headers, credential, login.accountId, prepared.body.length, prepared.extra),
        prepared.body, res,
      ));
    if (!answer) return;
    const status = answer.response.statusCode ?? 502;
    const reading = this.readUsage(caller, login, answer, now);
    const version = turn ? codexVersionFromUserAgent(firstHeader(req.headers['user-agent'])) : undefined;
    const notInPlan = turn && answer.body ? planModelRefusal(status, parseJson(answer.body)) : null;
    if (notInPlan) {
      await this.notInPlan(res, caller, login, notInPlan.model ?? modelOf(body) ?? 'this model', version);
      this.log.log(`session ${caller.sessionId} account ${account}: ${req.method} ${target.path} → ${status} (model not in the account's plan) in ${Date.now() - started}ms`);
      return;
    }
    if (turn && !accountModels({ state: login.state, plan: login.plan ?? null, models: login.models, modelsPlan: login.modelsPlan ?? null })) {
      this.readModelsSoon(caller.poolId, login.accountId, login.plan ?? null, version);
    }
    if (answer.body) {
      const outcome = await this.answeredWhole(caller, login, answer, reading, now);
      this.record(caller, login, outcome, now);
      relayHead(res, answer.response);
      res.end(answer.body);
      this.log.log(`session ${caller.sessionId} account ${account}: ${req.method} ${target.path} → ${status} in ${Date.now() - started}ms`);
      return;
    }
    await relayStream(answer.response, res, (outcome, complete) => this.streamEnded(caller, login, answer, reading, outcome, complete, now));
    this.log.log(`session ${caller.sessionId} account ${account}: ${req.method} ${target.path} → ${status} in ${Date.now() - started}ms`);
  }

  /**
   * The ChatGPT account `caller`'s session is on, ready to send on — or null with `answer` already called
   * for why not: its pool's owner or its contributor disabled, the pool no longer holding it (or the session
   * on none), signed out, or paused. `answer` words the refusal in the caller's own protocol: codex's here
   * (`refuse`), Anthropic's for Claude Code (AnthropicLoginGatewayService).
   */
  async accountFor(res: Response, caller: GatewayCaller, answer: LoginRefusal): Promise<GatewayLogin | null> {
    if (this.disabled.has(caller.poolOwnerId)) {
      answer(res, 403, ACCOUNT_DISABLED, poolOwnerDisabled(caller.poolLabel));
      this.log.log(`session ${caller.sessionId} pool ${caller.poolId}: its owner's account is disabled — refused`);
      return null;
    }
    // The account the session is on, if the pool still holds it: the token that got here may have been
    // minted on another, before the session moved (migration 0355). None when the session names an
    // account the pool has since lost, and when it names none — the same answer either way.
    const login = caller.accountId
      ? await this.prisma.poolCodexLogin.findUnique({
          where: { poolId_accountId: { poolId: caller.poolId, accountId: caller.accountId } },
          select: LOGIN_SELECT,
        })
      : null;
    if (!login) {
      answer(res, 403, 'orbit_pool_login_missing', loginMissingReason(caller.poolLabel));
      this.log.log(`session ${caller.sessionId} pool ${caller.poolId}: no account — refused`);
      return null;
    }
    // Whose account it is: the caller's own (their line says "you" where the other says to ask), or
    // somebody else's — its contributor, whoever in the pool signed it in (migration 0371).
    const byContributor = caller.userId === login.userId;
    const account = maskedAccount(login.accountId);
    if (this.disabled.has(login.userId)) {
      answer(res, 403, ACCOUNT_DISABLED, credentialOwnerDisabled(`The ChatGPT account ${accountName(login)}`, caller.poolLabel));
      this.log.log(`session ${caller.sessionId} account ${account}: its contributor's account is disabled — refused`);
      return null;
    }
    if (login.state !== 'ACTIVE') {
      // Every session it refuses is told, once, whichever of them saw it signed out first.
      await this.owe(caller, loginSignedOutNotice(login, caller.poolLabel, byContributor));
      answer(res, 403, 'orbit_pool_login_signed_out', loginSignedOutNotice(login, caller.poolLabel, byContributor));
      this.log.log(`session ${caller.sessionId} account ${account}: signed out — refused`);
      return null;
    }
    if (await poolPauseBlocksRequest(this.prisma, caller.sessionId, login, new Date())) {
      answer(res, 403, 'orbit_pool_account_paused', `This account is paused until ${login.pausedUntil!.toISOString()}`);
      return null;
    }
    return login;
  }

  /**
   * `send` on the account's access token, kept fresh the codex CLI's way: refreshed ahead of its own expiry,
   * and on a 401 refreshed and sent once more. Null with `answer` already called when the login cannot be
   * used (signed out by the refusal, or its refresh unreachable) or the backend cannot be reached.
   */
  async exchange(
    res: Response,
    caller: GatewayCaller,
    login: GatewayLogin,
    answer: LoginRefusal,
    send: (credential: string) => Promise<Answer>,
  ): Promise<Answer | null> {
    const now = new Date();
    let access = decryptSecret(login.accessTokenEnc);
    let result: Answer;
    try {
      // Refreshed ahead of its own expiry, as the codex CLI does. A token endpoint that cannot be reached
      // just then is no reason to refuse a token that has minutes left: it is sent on as it is.
      if (login.expiresAt.getTime() - now.getTime() <= ACCESS_TOKEN_REFRESH_WINDOW_MS) {
        const refreshed = await this.refresh(caller.poolId, login.accountId, access);
        if (refreshed.kind === 'OK') {
          access = refreshed.accessToken;
          if (refreshed.plan !== undefined) login.plan = refreshed.plan;
        } else if (refreshed.kind !== 'UNREACHABLE' || login.expiresAt.getTime() <= now.getTime()) {
          await this.refreshFailed(res, caller, login, refreshed, answer);
          return null;
        }
      }
      result = await send(access);
      if (result.response.statusCode === 401) {
        // The codex CLI's recovery: refresh, and send once more on what comes back.
        const refreshed = await this.refresh(caller.poolId, login.accountId, access);
        if (refreshed.kind !== 'OK') {
          await this.refreshFailed(res, caller, login, refreshed, answer);
          return null;
        }
        if (refreshed.plan !== undefined) login.plan = refreshed.plan;
        result = await send(refreshed.accessToken);
        if (result.response.statusCode === 401) {
          // Refused again on a token just issued: it is the login itself that is refused.
          const said = (parseJson(result.body ?? Buffer.alloc(0)) as { error?: { message?: unknown } } | undefined)?.error?.message;
          await this.signedOut(res, caller, login, typeof said === 'string' && said ? said : 'OpenAI refused the login', answer);
          return null;
        }
      }
    } catch (e) {
      if (!res.headersSent) {
        answer(res, 502, 'orbit_gateway_upstream_unreachable', `The Orbit pool gateway could not reach OpenAI: ${(e as Error).message}`);
      }
      this.log.warn(`session ${caller.sessionId} account ${maskedAccount(login.accountId)}: OpenAI unreachable: ${(e as Error).message}`);
      return null;
    }
    return result;
  }

  /**
   * The backend refused the turn's model for this account's plan: the account's models read again (the
   * plan may have changed under its list), and the turn answered 400 in words naming the account's plan,
   * the model, what the pool can run and what to do — the line the session is owed too, as a spent
   * account's is.
   */
  private async notInPlan(res: Response, caller: GatewayCaller, login: GatewayLogin, model: string, version: string | undefined) {
    const fresh = await this.readModels(caller.poolId, login.accountId, version);
    const current = await this.prisma.poolCodexLogin.findUnique({
      where: { poolId_accountId: { poolId: caller.poolId, accountId: login.accountId } },
      select: { plan: true, models: true, modelsPlan: true },
    });
    // The backend just refused `model` for this account: ensure its stored list no longer claims it can run
    // `model` (e.g. a stale `/codex/models` answer, or a failed read while a prior list stood) so a retry
    // moves off this account onto another account or API key that can.
    const plan = current?.plan ?? login.plan ?? null;
    const known = fresh ?? accountModels({ state: 'ACTIVE', plan, models: current?.models, modelsPlan: current?.modelsPlan ?? null });
    if (known && known.includes(model)) {
      const without = known.filter((slug) => slug !== model);
      if (without.length > 0) await this.logins.recordModels(caller.poolId, login.accountId, plan, without, new Date());
    }
    const offered = (await readPoolOfferedModels(this.prisma, caller.poolId))?.filter((slug) => slug !== model) ?? null;
    const message = planModelRefusalMessage(login, caller.poolLabel, plan, model, offered);
    await this.owe(caller, message);
    refuse(res, 400, 'orbit_pool_model_not_in_plan', message);
  }

  /** readModels in the background, at most once per MODELS_RETRY_MS for the same account and plan. */
  private readModelsSoon(poolId: string, accountId: string, plan: string | null, version: string | undefined): void {
    const key = `${poolId}|${accountId}|${plan ?? ''}`;
    const last = this.modelReads.get(key);
    if (last !== undefined && Date.now() - last < MODELS_RETRY_MS) return;
    this.modelReads.set(key, Date.now());
    void this.readModels(poolId, accountId, version);
  }

  /**
   * The models the Codex backend says this account may run — `GET /codex/models` on the account's own
   * credential, as the codex CLI asks it when signed in itself (recorded: codex-chatgpt-startup-recording.json),
   * with `client_version` the codex the turn came from — recorded with the plan the account is on now
   * (CodexLoginService.recordModels). Null, recording nothing, when the account cannot be asked (gone,
   * signed out, its access token expired — a refresh is a turn's to make) or the answer lists none. Never
   * throws, and nothing of the credential reaches its log lines.
   */
  async readModels(poolId: string, accountId: string, version?: string): Promise<string[] | null> {
    const account = maskedAccount(accountId);
    try {
      const row = await this.prisma.poolCodexLogin.findUnique({
        where: { poolId_accountId: { poolId, accountId } },
        select: { accessTokenEnc: true, expiresAt: true, state: true, plan: true },
      });
      if (!row || row.state !== 'ACTIVE' || row.expiresAt.getTime() <= Date.now()) return null;
      const target = new URL(`${this.upstream}/models`);
      if (version) target.searchParams.set('client_version', version);
      const headers: Record<string, string> = {
        accept: 'application/json',
        authorization: `Bearer ${decryptSecret(row.accessTokenEnc)}`,
        'chatgpt-account-id': accountId,
        originator: 'codex_cli_rs',
        ...(version ? { version } : {}),
      };
      const { status, body } = await new Promise<{ status: number; body: Buffer }>((resolve, reject) => {
        const send = target.protocol === 'https:' ? httpsRequest : httpRequest;
        const request = send(target, { method: 'GET', headers, ...(target.protocol === 'https:' ? { agent: this.agent } : {}) }, (response) => {
          readAll(response).then((read) => resolve({ status: response.statusCode ?? 0, body: read }), reject);
        });
        request.on('error', reject);
        request.setTimeout(MODELS_TIMEOUT_MS, () => request.destroy(new Error('the backend went quiet')));
        request.end();
      });
      const models = status >= 200 && status < 300 ? parseCodexModels(parseJson(body)) : null;
      if (!models) {
        this.log.warn(`account ${account}: its models could not be read (the backend answered ${status})`);
        return null;
      }
      await this.logins.recordModels(poolId, accountId, row.plan, models, new Date());
      this.log.log(`account ${account} (${row.plan ?? 'unknown'} plan): ${models.length} models`);
      return models;
    } catch (e) {
      this.log.warn(`account ${account}: its models could not be read: ${(e as Error).message}`);
      return null;
    }
  }

  /** The subscription's windows the answer's headers carry, into the ledger; null when it carries none. */
  readUsage(caller: GatewayCaller, login: GatewayLogin, answer: Answer, now: Date): ReturnType<typeof codexUsageSnapshot> {
    const reading = codexUsageSnapshot(answer.response.headers, now);
    if (reading) this.ledger.recordReading(caller.poolId, login.accountId, reading, now);
    return reading;
  }

  /**
   * An answer read whole (an error, `answer.body`): a spent subscription or a rate limit the gateway's wait
   * did not outlast is recorded on the account before the answer goes back. What it says is returned.
   */
  async answeredWhole(
    caller: GatewayCaller,
    login: GatewayLogin,
    answer: Answer,
    reading: ReturnType<typeof codexUsageSnapshot>,
    now: Date,
  ): Promise<ResponsesOutcome> {
    const status = answer.response.statusCode ?? 502;
    const outcome: ResponsesOutcome = {};
    const parsed = parseJson(answer.body!);
    readResponsesEvent(parsed, outcome);
    if (status === 429 && outcome.errorCode && SPENT.has(outcome.errorCode)) {
      // Recorded before the answer goes back, so the retry the failed turn arms waits for this reset.
      const resetAt = usageLimitResetAt(parsed, answer.response.headers, now);
      await this.spent(caller, login, resetAt, reading, now);
    } else if (status === 429 && !(outcome.errorCode && SPENT_ERROR_CODES.has(outcome.errorCode))) {
      // A rate limit the gateway's own wait did not outlast — the one kind of 429 that reaches codex,
      // which does not retry one. Recorded before the answer goes back, and short (minutes), so the
      // claim the failed turn's retry makes already finds this account out: it moves the session to
      // another account that can run, or the retry waits for the moment this one can.
      await this.logins.markThrottled(
        caller.poolId,
        login.accountId,
        throttledUntil(answer.response.headers, answer.body!, now),
      );
    }
    return outcome;
  }

  /**
   * A streamed answer that ended: a spent subscription said inside it recorded all the same, a limit that
   * has reset cleared, and its usage into the ledger. Called off the stream's path.
   */
  streamEnded(
    caller: GatewayCaller,
    login: GatewayLogin,
    answer: Answer,
    reading: ReturnType<typeof codexUsageSnapshot>,
    outcome: ResponsesOutcome,
    complete: boolean,
    now: Date,
  ): void {
    const status = answer.response.statusCode ?? 502;
    const account = maskedAccount(login.accountId);
    if (outcome.errorCode && SPENT.has(outcome.errorCode)) {
      // Said inside a stream that had already begun: recorded all the same, off the stream's path.
      void this.spent(caller, login, usageLimitResetAt(undefined, answer.response.headers, now), reading, now).catch((e) =>
        this.log.warn(`could not record ${account} as spent: ${(e as Error).message}`),
      );
    } else if (complete && login.spentUntil && status < 300) {
      // The backend took it: the limit has reset.
      void this.logins.clearSpent(caller.poolId, login.accountId).catch((e) =>
        this.log.warn(`could not clear ${account}'s spent mark: ${(e as Error).message}`),
      );
    }
    this.record(caller, login, outcome, now);
  }

  /**
   * A login pool's token's (pool, owner, session) and what the session runs on, when the token may still
   * be used; ACCOUNT_DISABLED when it may but for the owner's account, which an administrator disabled
   * (docs/google-sign-in-design.md §5.5); null otherwise. The token names no account, so no account's
   * leaving the pool refuses it here: a session whose account the pool no longer holds — or which has
   * none — is answered by `forward` as the pool having no account, unless it runs on one of the pool's API
   * keys.
   *
   * `engine` is the CLI the caller's gateway serves. /api/gw/codex (the default) serves codex and never a
   * session that runs Claude Code, whose token it refuses; /api/gw/anthropic (`claude`) serves only a Claude
   * Code session, on a pool its owner made and did not share, with ORBIT_CLAUDE_CODEX_LOGIN_GATEWAY on and
   * the session's end not asked for — and hands back the session's model, which it sends whatever Claude id
   * the CLI names.
   */
  async caller(
    token: string,
    engine: AgentProvider.CODEX | AgentProvider.CLAUDE = AgentProvider.CODEX,
  ): Promise<(GatewayCaller & { sessionModel: string | null }) | typeof ACCOUNT_DISABLED | null> {
    const row = await this.prisma.poolLoginToken.findUnique({
      where: { tokenHash: sha256(token) },
      select: {
        poolId: true,
        userId: true,
        sessionId: true,
        expiresAt: true,
        revokedAt: true,
        accountId: true,
        keyId: true,
        pool: { select: { slug: true, label: true, engine: true, ownerId: true, shared: true } },
        session: {
          select: {
            finishedAt: true, ownerId: true, provider: true, poolCodexAccountId: true, poolKeyId: true,
            completedAt: true, deletedAt: true, owner: { select: { user: { select: { disabledAt: true } } } },
            engine: true, model: true, cancelRequestedAt: true, endReason: true,
          },
        },
      },
    });
    if (!row || row.revokedAt || row.expiresAt.getTime() <= Date.now()) return null;
    const { pool, session } = row;
    // A SubAgent's token (mintSubagentPoolLoginToken) names its own credential, and its child runs codex on this
    // pool whatever the parent session runs: only the codex gateway serves it, on a pool its owner did not share.
    const subagent = Boolean(row.accountId || row.keyId);
    const open = isHeld(session) && !session.completedAt;
    const current =
      pool.engine === AgentProvider.CODEX &&
      !session.deletedAt &&
      // Nobody's session but the pool's owner's: the token's person is the owner (its foreign key), and
      // the session has to be theirs too.
      session.ownerId === row.userId &&
      (subagent
        ? engine === AgentProvider.CODEX && !pool.shared && pool.ownerId === row.userId
        // A session moved onto another provider since: its old tokens name a pool it no longer runs on.
        : session.provider === pool.slug &&
      (engine === AgentProvider.CLAUDE
        ? session.engine === AgentProvider.CLAUDE &&
          claudeCodexLoginEnabled() &&
          !pool.shared &&
          pool.ownerId === row.userId &&
          // An end asked for (SessionsService.end): the runner has yet to stop it, but it serves no more turns.
          !session.cancelRequestedAt &&
          !session.endReason
        : session.engine !== AgentProvider.CLAUDE));
    if (!current) return null;
    // A session no longer open serves on only while its handover left a SubAgent running on its tokens.
    if (!open && !(await servesKeptSubagent(this.prisma, row.sessionId))) return null;
    // Asked last, as the runner credential asks it: the token itself is good, and works again once the
    // account is enabled.
    if (session.owner.user?.disabledAt) return ACCOUNT_DISABLED;
    return {
      poolId: row.poolId,
      poolLabel: pool.label,
      poolOwnerId: pool.ownerId,
      userId: row.userId,
      sessionId: row.sessionId,
      sessionOwnerId: session.ownerId,
      accountId: subagent ? row.accountId : session.poolCodexAccountId,
      keyId: subagent ? row.keyId : session.poolKeyId,
      sessionModel: session.model,
      ...(subagent ? { subagent: true } : {}),
    };
  }

  /** The usage limit is reached until `resetAt`: recorded on the account, and the session told why it waits. */
  private async spent(caller: GatewayCaller, login: GatewayLogin, resetAt: Date, reading: ReturnType<typeof codexUsageSnapshot>, now: Date) {
    await this.logins.markSpent(caller.poolId, login.accountId, resetAt, reading, now);
    await this.owe(caller, loginSpentNotice(login, reading, resetAt));
    this.log.log(`session ${caller.sessionId} account ${maskedAccount(login.accountId)}: usage limit reached — waits until ${resetAt.toISOString()}`);
  }

  /** The login is refused for good: signed out, the session told, and the request answered with that. */
  private async signedOut(res: Response, caller: GatewayCaller, login: GatewayLogin, reason: string, answer: LoginRefusal): Promise<void> {
    const byContributor = caller.userId === login.userId;
    await this.logins.markSignedOut(caller.poolId, login.accountId, reason);
    await this.owe(caller, loginSignedOutNotice(login, caller.poolLabel, byContributor));
    answer(res, 403, 'orbit_pool_login_signed_out', loginSignedOutNotice(login, caller.poolLabel, byContributor));
    this.log.log(`session ${caller.sessionId} account ${maskedAccount(login.accountId)}: refused by OpenAI — signed out`);
  }

  private async refreshFailed(
    res: Response,
    caller: GatewayCaller,
    login: GatewayLogin,
    refreshed: Exclude<Refreshed, { kind: 'OK' }>,
    answer: LoginRefusal,
  ) {
    if (refreshed.kind === 'REFUSED') {
      await this.signedOut(res, caller, login, refreshed.message, answer);
    } else if (refreshed.kind === 'UNREACHABLE') {
      answer(res, 502, 'orbit_gateway_upstream_unreachable', `The Orbit pool gateway could not refresh the ChatGPT login: ${refreshed.message}`);
      this.log.warn(`account ${maskedAccount(login.accountId)}: refresh failed: ${refreshed.message}`);
    } else {
      // Signed out or taken out of the pool while this request waited.
      const byContributor = caller.userId === login.userId;
      answer(res, 403, 'orbit_pool_login_signed_out', loginSignedOutNotice(login, caller.poolLabel, byContributor));
    }
  }

  /** The line the session's transcript is owed; a failure to owe it never fails the request. */
  private async owe(caller: GatewayCaller, notice: string): Promise<void> {
    // A SubAgent's child is not its parent session: the parent's transcript is owed nothing about its credential.
    if (caller.subagent) return;
    const sessionId = caller.sessionId;
    await this.notices.owe(sessionId, notice).catch((e) =>
      this.log.warn(`could not owe session ${sessionId} its pool notice: ${(e as Error).message}`),
    );
  }

  /** What the answer used, into the ledger for this session and account. */
  record(caller: GatewayCaller, login: GatewayLogin, outcome: ResponsesOutcome, now: Date): void {
    if (!outcome.usage) return;
    this.ledger.record({
      poolId: caller.poolId,
      accountId: login.accountId,
      sessionId: caller.sessionId,
      inputTokens: outcome.usage.input_tokens ?? 0,
      cachedInputTokens: outcome.usage.input_tokens_details?.cached_tokens ?? 0,
      outputTokens: outcome.usage.output_tokens ?? 0,
      costMicros: responseCostMicros(outcome.model, outcome.serviceTier, outcome.usage),
      at: now,
    });
  }

  /** The account's refresh, shared by every request of this process that needs one while it runs. */
  private refresh(poolId: string, accountId: string, stale: string): Promise<Refreshed> {
    const key = `${poolId}|${accountId}`;
    const inFlight = this.refreshing.get(key);
    if (inFlight) return inFlight;
    const refresh = this.rotate(poolId, accountId, stale).finally(() => this.refreshing.delete(key));
    this.refreshing.set(key, refresh);
    return refresh;
  }

  /**
   * The one place a login's pair is rotated. Under the account row's lock, so two processes never spend
   * the same refresh token: whoever comes second finds an access token other than the one it was refused
   * on — the first one's refresh — and sends on that instead of refreshing again. The lock is held for the
   * token endpoint's answer (at most REFRESH_TIMEOUT_MS) and never while anything streams. Not retried:
   * a refresh token is good once, and sending it twice is what `refresh_token_reused` is.
   */
  private async rotate(poolId: string, accountId: string, stale: string): Promise<Refreshed> {
    try {
      return await this.prisma.$transaction(async (tx) => {
        const [row] = await tx.$queryRaw<Array<{ access_token_enc: string; refresh_token_enc: string; state: string }>>`
          SELECT "access_token_enc", "refresh_token_enc", "state" FROM "pool_codex_login"
           WHERE "pool_id" = ${poolId}::uuid AND "account_id" = ${accountId}
           FOR UPDATE`;
        if (!row || row.state !== 'ACTIVE') return { kind: 'GONE' } as const;
        const current = decryptSecret(row.access_token_enc);
        if (current !== stale) return { kind: 'OK', accessToken: current } as const;
        const refreshed = await this.postRefresh(decryptSecret(row.refresh_token_enc));
        if (refreshed.kind !== 'OK') return refreshed;
        const said = accountOf(refreshed.idToken ?? refreshed.accessToken);
        await tx.poolCodexLogin.update({
          where: { poolId_accountId: { poolId, accountId } },
          data: {
            accessTokenEnc: encryptSecret(refreshed.accessToken),
            ...(refreshed.refreshToken ? { refreshTokenEnc: encryptSecret(refreshed.refreshToken) } : {}),
            expiresAt: accountOf(refreshed.accessToken).expiresAt ?? new Date(Date.now() + ACCESS_TOKEN_FALLBACK_MS),
            ...(said.plan ? { plan: said.plan } : {}),
            ...(said.email ? { email: said.email } : {}),
          },
        });
        return { kind: 'OK', accessToken: refreshed.accessToken, ...(said.plan ? { plan: said.plan } : {}) } as const;
      }, { maxWait: 10_000, timeout: REFRESH_TIMEOUT_MS + 5_000 });
    } catch {
      // A database error's own words may quote what it was writing — the new pair's ciphertext — so none
      // of them is repeated; the pair stored before stays, and the next request tries again.
      return { kind: 'UNREACHABLE', message: 'the refreshed login could not be stored' };
    }
  }

  /** The refresh itself, sent to the token endpoint as the codex CLI sends it. */
  private async postRefresh(
    refreshToken: string,
  ): Promise<{ kind: 'OK'; accessToken: string; refreshToken?: string; idToken?: string } | Exclude<Refreshed, { kind: 'OK' | 'GONE' }>> {
    const body = Buffer.from(refreshRequestBody(refreshToken));
    let response: IncomingMessage;
    let text: Buffer;
    try {
      response = await new Promise<IncomingMessage>((resolve, reject) => {
        const target = new URL(this.tokenEndpoint);
        const send = target.protocol === 'https:' ? httpsRequest : httpRequest;
        const request = send(target, {
          method: 'POST',
          headers: { 'content-type': 'application/json', accept: 'application/json', 'content-length': String(body.length) },
          ...(target.protocol === 'https:' ? { agent: this.agent } : {}),
        }, resolve);
        request.on('error', reject);
        request.setTimeout(REFRESH_TIMEOUT_MS, () => request.destroy(new Error('the token endpoint went quiet')));
        request.end(body);
      });
      text = await readAll(response);
    } catch (e) {
      return { kind: 'UNREACHABLE', message: (e as Error).message };
    }
    const parsed = parseJson(text) as { access_token?: unknown; refresh_token?: unknown; id_token?: unknown } | undefined;
    const status = response.statusCode ?? 0;
    if (status >= 200 && status < 300 && typeof parsed?.access_token === 'string' && parsed.access_token) {
      return {
        kind: 'OK',
        accessToken: parsed.access_token,
        refreshToken: typeof parsed.refresh_token === 'string' && parsed.refresh_token ? parsed.refresh_token : undefined,
        idToken: typeof parsed.id_token === 'string' && parsed.id_token ? parsed.id_token : undefined,
      };
    }
    const refusal = refreshRefusal(status, parsed);
    return refusal.permanent
      ? { kind: 'REFUSED', message: refusal.message }
      : { kind: 'UNREACHABLE', message: refusal.message };
  }
}
