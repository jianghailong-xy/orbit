import { randomUUID } from 'node:crypto';
import type { IncomingHttpHeaders } from 'node:http';
import { Agent as HttpsAgent } from 'node:https';
import { StringDecoder } from 'node:string_decoder';
import { Inject, Injectable, Logger } from '@nestjs/common';
import type { Request, Response } from 'express';
import { ORBIT_MODELS, orbitModel } from '@orbit/shared';
import { ACCOUNT_DISABLED, ACCOUNT_STATE, accountOff } from '../auth/disabled-accounts';
import { sha256 } from '../common/crypto.util';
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
import { servesKeptSubagent } from './kept-subagent-gateway';
import {
  ORBIT_MODEL_TOKEN_PREFIX,
  ORBIT_MODELS_GATEWAY_PATH,
  ORBIT_MODELS_KEY_ENV,
  ORBIT_MODELS_PROVIDER_SLUG,
  orbitModelsKey,
} from './orbit-models';
import { estimateOrbitModelsInput, orbitModelsRequest } from './orbit-models-request';
import { exchangeUpstream, parseJson, rateLimitWait, readAll, readBody, relayStream, type RelayConversion } from './pool-gateway.service';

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

/**
 * The /api/gw/models gateway (docs/orbit-models-design.md §5.2): a session on Orbit models sends Anthropic Messages
 * here with an `orbit-gwm-` token, and this sends them on to DeepSeek with Orbit's key, for a model on Orbit's list
 * and no other. The relay is the other gateways' (pool-gateway.service.ts, anthropic-gateway.service.ts).
 *
 * Nothing a person or an engine wrote is logged or stored, and nothing DeepSeek says in an error is passed on or
 * logged but its kind: its message could name Orbit's key or repeat the prompt.
 */
@Injectable()
export class OrbitModelsGatewayService {
  private readonly log = new Logger('OrbitModelsGateway');
  private readonly agent = new HttpsAgent({ keepAlive: true, maxSockets: 2_500 });
  /**
   * Refuses every request, because none is held for or charged yet (design §5.3): the task that adds that replaces
   * this. No setting turns it off. Not private: a spec does, to reach what is behind it.
   */
  refusesUnmetered = true;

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
    if (session.deletedAt || session.ownerId !== row.accountId || session.provider !== ORBIT_MODELS_PROVIDER_SLUG) return null;
    // As the other gateways: an ended session serves on only while its handover left a SubAgent running on its tokens.
    if (!servesTurns(session) && !(await servesKeptSubagent(this.prisma, row.sessionId))) return null;
    if (accountOff(row.account) || row.user.disabledAt) return ACCOUNT_DISABLED;
    return { sessionId: row.sessionId, userId: row.userId, accountId: row.accountId, upstreamUserId: row.account.orbitModelsUserId };
  }

  /** A request of `caller`'s, on an allowed path (OrbitModelsGatewayController). */
  async forward(req: Request, res: Response, caller: OrbitModelsCaller): Promise<void> {
    const started = Date.now();
    const line = (what: string) => this.log.log(`session ${caller.sessionId}: ${what} in ${Date.now() - started}ms`);
    if (this.refusesUnmetered) {
      answerFailure(res, UNAVAILABLE);
      line('refused, not metered');
      return;
    }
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
    // Gone while its request was being read: nothing is asked for it.
    if (res.destroyed) return;
    await this.relay(res, key, request, model.contextWindow, (what) => line(`model ${model.value}: ${what}`));
  }

  /**
   * Sends the request and passes the answer back as it arrives. A client that goes away stops it, but not before
   * DeepSeek's `message_start`: a request cut earlier is usually billed in full, and one cut there was not (§11.1).
   */
  private async relay(res: Response, key: string, request: Record<string, unknown>, contextWindow: number, line: (what: string) => void): Promise<void> {
    const payload = Buffer.from(JSON.stringify(request), 'utf8');
    const fail = (failure: OrbitModelsFailure, what: string) => {
      if (failure.retryAfter !== undefined) res.setHeader('retry-after', String(failure.retryAfter));
      if (!res.destroyed) answerFailure(res, failure);
      line(what);
    };
    const said = (status: number | null, type: unknown, message: unknown, headers: IncomingHttpHeaders) =>
      upstreamFailure(status, type, message, headers, { contextWindow, inputTokensEstimate: estimateOrbitModelsInput(request) });
    try {
      const response = await exchangeUpstream(this.agent, 'POST', `${this.upstream}/v1/messages`, {
        'content-type': 'application/json',
        accept: 'text/event-stream',
        'anthropic-version': '2023-06-01',
        'x-api-key': key,
        'content-length': String(payload.length),
      }, payload, null);
      const status = response.statusCode ?? 502;
      if (status >= 300) {
        const error = (parseJson(await readAll(response)) as { error?: { type?: unknown; message?: unknown } } | undefined)?.error;
        fail(said(status, error?.type, error?.message, response.headers), `DeepSeek answered ${status} ${kind(error?.type)}`);
        return;
      }
      const early = await earlyFailure(response, messagesFirstWord);
      if (early) {
        response.destroy();
        fail(said(null, early.code, early.message, response.headers), `DeepSeek failed before output, ${kind(early.code)}`);
        return;
      }
      if (res.destroyed) {
        response.destroy();
        line('stopped before output, the client went away');
        return;
      }
      const passed = new MessagesPassThrough((type, message) => said(null, type, message, response.headers));
      await relayStream(response, res, (_used, complete) => {
        line(passed.failed ? `DeepSeek failed during output, ${kind(passed.failed)}` : complete ? 'answered' : 'cut off');
      }, passed);
    } catch (e) {
      // Only the code: the error itself can hold the request.
      const code = (e as NodeJS.ErrnoException).code ?? 'no code';
      fail(said(null, undefined, undefined, {}), `DeepSeek not reached or lost, ${code}`);
    }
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

/**
 * DeepSeek's stream as it is passed back: every event as it came, as soon as it is whole, but an `error`, which is
 * told in Orbit's words (upstreamFailure).
 */
class MessagesPassThrough implements RelayConversion {
  readonly contentType = 'text/event-stream; charset=utf-8';
  /** The type of the error the stream ended in, if it did. */
  failed?: string;
  private readonly decoder = new StringDecoder('utf8');
  private pending = '';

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

  private pass(event: string): string {
    if (!/^event:\s*error|"type"\s*:\s*"error"/m.test(event)) return event;
    const data = event.split(/\r?\n/).filter((l) => l.startsWith('data:')).map((l) => l.slice(5)).join('\n');
    const parsed = parseJson(Buffer.from(data)) as { type?: unknown; error?: { type?: unknown; message?: unknown } } | undefined;
    if (parsed && parsed.type !== 'error') return event;
    this.failed = String(parsed?.error?.type ?? 'api_error');
    const { type, message } = this.failure(this.failed, parsed?.error?.message);
    return toSse([{ type: 'error', error: { type, message } }]);
  }
}
