import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import type { TestContext } from 'node:test';
import { setTimeout as sleep } from 'node:timers/promises';
import { JwtService } from '@nestjs/jwt';
import { RunnerStatus, SessionDispatchOrigin, SessionRunSource } from '@prisma/client';
import { RunStatus, uuidToBase62 } from '@orbit/shared';
import { Client } from 'pg';
import { call, startApiserver, type Apiserver } from '../../auth/pat-test-apiserver';
import { hashPassword, sha256 } from '../../common/crypto.util';
import { prismaClientFor } from '../../prisma/prisma-client';
import { assertCoordinatorPgUrlIsIsolated, verifyCoordinatorPgIdentity } from '../../projects/coordinator-pg-test-safety';
import { encryptSecret } from '../../providers/provider-crypto';
import { openingTurnId } from '../../sessions/orbit-authored-turn';
import { turnStateOfWord } from '../../sessions/session-turn-state';
import '../../test-support/daemon-routes-over-http';
import { CREATE_CARD_PATH, DINGTALK_TEST_API_ENV, SEND_TO_GROUP_PATH, SEND_TO_USERS_PATH, UPDATE_CARD_PATH } from '../dingtalk-protocol';
import { DINGTALK_TEST_TIME_SCALE_ENV } from '../dingtalk-timing';
import { FakeDingTalk } from './fake-dingtalk';

export async function until<T>(what: string, probe: () => Promise<T> | T, ms = 30_000): Promise<NonNullable<T>> {
  const deadline = Date.now() + ms;
  for (;;) {
    const value = await probe();
    if (value) return value as NonNullable<T>;
    if (Date.now() > deadline) assert.fail(`timed out waiting for ${what}`);
    await sleep(25);
  }
}

/** A PNG of one pixel. */
export const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==', 'base64');

/** What `over` makes a message of: a picture alone, or a rich text of words and the download codes of pictures. */
export const picture = (downloadCode: string) => ({ msgtype: 'picture', text: undefined, content: { downloadCode } });
export const richText = (...items: Array<{ text: string } | { image: string }>) => ({
  msgtype: 'richText', text: undefined, content: { richText: items.map((i) => ('image' in i ? { type: 'picture', downloadCode: i.image } : i)) },
});

const STARTED = 'Started a new session';

/** What a spec says of a message beyond its text. */
export interface MessageOptions {
  /** The id the quote carries; null for a quote without one. */
  quote?: string | null;
  /** Null for a message that names nobody. */
  staffId?: string | null;
  chat?: string;
  group?: boolean;
  createAt?: number;
  over?: Record<string, unknown>;
}

/**
 * The owner's direct chat with their bot, for the pg specs of step S2: a real PostgreSQL (`scripts/run-pg-spec.sh`), the
 * production apiserver (`build/main.js`), and the fake DingTalk its connections reach. `scale` speeds up the module's clocks.
 */
export async function directChat(t: TestContext, url: string, scale: number, options: { liveReplies?: boolean } = {}) {
  assertCoordinatorPgUrlIsIsolated(url);
  process.env.PROVIDER_SECRET_KEY = `dingtalk-chat-${randomUUID()}`;
  const run = randomUUID().slice(0, 8);
  const sql = new Client({ connectionString: url, connectionTimeoutMillis: 5_000 });
  await sql.connect();
  const db = prismaClientFor(url);
  const fake = new FakeDingTalk();
  const servers: Apiserver[] = [];
  const runnerToken = `dingtalk-runner-${randomUUID()}`;
  const runnerId = randomUUID();
  // The reaper ends a RUNNING session whose runner stopped its heartbeat.
  const beating = setInterval(() => void db.runner.updateMany({ data: { lastHeartbeatAt: new Date() } }).catch(() => undefined), 3_000);
  t.after(async () => {
    clearInterval(beating);
    await Promise.all(servers.map((s) => s.stop()));
    await fake.stop();
    await db.$disconnect().catch(() => undefined);
    await sql.end().catch(() => undefined);
  });
  await verifyCoordinatorPgIdentity(sql);
  const fakeUrl = await fake.start();
  const jwtSecret = `dingtalk-chat-${randomUUID()}`;
  const jwt = new JwtService({ secret: jwtSecret, signOptions: { expiresIn: '1h' } });
  await sql.query('INSERT INTO dingtalk_deployment_setting (id, allowed) VALUES (1, true) ON CONFLICT (id) DO NOTHING');

  const start = async (env: NodeJS.ProcessEnv = {}) => {
    const server = await startApiserver(url, jwtSecret, {
      [DINGTALK_TEST_API_ENV]: fakeUrl, [DINGTALK_TEST_TIME_SCALE_ENV]: String(scale), NODE_ENV: 'test', ...env,
    });
    servers.push(server);
    return server;
  };
  const server = () => servers[servers.length - 1];
  const logs = () => servers.map((s) => s.output()).join('\n');
  const orExplain = (error: Error): never => {
    throw new Error(`${error.message}; the apiserver said:\n${logs().split('\n').filter((l) => /dingtalk|error/i.test(l)).slice(-30).join('\n')}`);
  };

  /** An account with an app, a runner's workspace, and `staff` as the bot's owner (null: nobody yet). */
  async function account(name: string, staff: string | null = `staff-${name}`) {
    const ownerId = randomUUID();
    const email = `dingtalk-${name}-${run}@dingtalk.invalid`;
    await db.user.create({ data: { id: ownerId, email, name, passwordHash: hashPassword(`password-${run}`), role: 'MEMBER' } });
    // The first account's runner is the one the runner routes are called as, unless a spec names another's.
    const first = (await db.runner.count()) === 0;
    const token = first ? runnerToken : `dingtalk-runner-${randomUUID()}`;
    const runner = await db.runner.create({
      data: {
        id: first ? runnerId : randomUUID(), ownerId, name: `runner ${name}`, tokenHash: sha256(token),
        maxConcurrent: 8, status: RunnerStatus.ONLINE, lastHeartbeatAt: new Date(),
      },
    });
    const workspace = await db.workspace.create({ data: { ownerId, runnerId: runner.id, name: `workspace ${name}`, enabled: true } });
    const clientId = `ding-${name}-${run}`;
    const clientSecret = `secret-${name}-${randomUUID()}`;
    fake.addApp(clientId, clientSecret);
    const app = await db.dingTalkApp.create({
      data: {
        ownerId, clientId, clientSecretEnc: encryptSecret(clientSecret), ownerStaffId: staff, ownerCorpId: staff && 'corp-1',
        ...(options.liveReplies === undefined ? {} : { liveReplies: options.liveReplies }),
      },
    });
    return {
      appId: app.id, ownerId, clientId, clientSecret, workspaceId: workspace.id, runnerId: runner.id, runnerToken: token,
      staff: `staff-${name}`, chat: `chat-${name}-${run}`, bearer: await jwt.signAsync({ sub: ownerId, email }),
    };
  }
  type Account = Awaited<ReturnType<typeof account>>;
  /** An API key of the account's, on an endpoint that keeps its own model list. */
  const providerKey = (a: Account, name: string) => db.modelProvider.create({
    data: {
      ownerId: a.ownerId, slug: `key-${name}-${run}`, label: `Key ${name}`, runtime: 'claude', baseUrl: 'https://gateway.invalid/anthropic',
      apiKeyEnc: encryptSecret('key'), defaultModel: 'glm-5.3',
      models: [{ value: 'glm-5.3', label: 'GLM 5.3' }, { value: 'glm-5.3-air', label: 'GLM 5.3 Air' }],
    },
  });

  const event = (a: Account, msgId: string) => db.dingTalkInboundEvent.findFirst({ where: { appId: a.appId, msgId } });
  let seq = 0;
  /** Push a message down the app's connection, without waiting for it to be processed. Answers its msgId. */
  async function push(a: Account, text: string, o: MessageOptions = {}): Promise<string> {
    const msgId = `msg-${run}-${++seq}`;
    const chat = o.chat ?? a.chat;
    const connection = await until(`a connection of ${a.clientId}`, () => fake.open(a.clientId)[0], 60_000).catch(orExplain);
    const ack = await fake.message(connection, {
      msgId, conversationId: chat, conversationType: o.group ? '2' : '1', msgtype: 'text', robotCode: a.clientId,
      senderId: 'encrypted-sender-id', senderNick: 'Alice Example', senderCorpId: 'corp-1',
      ...(o.staffId === null ? {} : { senderStaffId: o.staffId ?? a.staff }),
      createAt: o.createAt ?? Date.now(), sessionWebhook: fake.webhook(chat), sessionWebhookExpiredTime: Date.now() + 3_600_000,
      text: { content: text, ...(o.quote !== undefined ? { isReplyMsg: true, repliedMsg: { msgId: 'the-quoted-msg-id' } } : {}) },
      ...(o.quote ? { originalProcessQueryKey: o.quote, originalMsgId: 'the-quoted-msg-id' } : {}),
      ...o.over,
    });
    assert.equal(ack.code, 200);
    return msgId;
  }
  /** The message's inbox row once it was processed, at least `attempts` times. */
  const processed = (a: Account, msgId: string, attempts = 1) => until(`${msgId} processed`, async () => {
    const row = await event(a, msgId);
    return row?.processedAt && row.attempts >= attempts ? row : null;
  }).catch(async (error: Error) => orExplain(new Error(`${error.message}: ${(await event(a, msgId))?.error}`)));
  /** A message handled, and the word that its session started out of the way of what a spec says of later sends. */
  const dm = async (a: Account, text: string, o: MessageOptions = {}) => {
    const row = await processed(a, await push(a, text, o));
    if (row.decision !== 'START' || row.answer !== null) return row;
    for (const until = Date.now() + 3_000; Date.now() < until; await sleep(25)) {
      if (!(await db.dingTalkOutbox.count({ where: { sessionId: row.sessionId!, text: { startsWith: STARTED }, status: { in: ['PENDING', 'SENDING'] } } }))) break;
    }
    return row;
  };
  /** Route a processed message once more, as after a worker that died before it stamped the row. */
  async function again(a: Account, msgId: string) {
    const { attempts } = (await event(a, msgId))!;
    await sql.query('UPDATE dingtalk_inbound_event SET processed_at = NULL, lease_until = NULL WHERE app_id = $1 AND msg_id = $2', [a.appId, msgId]);
    return processed(a, msgId, attempts + 1);
  }

  /** Push a click by the owner on a card of theirs, as §7.1 records it, and wait until it was processed; `over` replaces fields. */
  async function click(a: Account, outTrackId: string, action: string, over: Record<string, unknown> = {}, sent: Record<string, unknown> = {}) {
    const connection = await until(`a connection of ${a.clientId}`, () => fake.open(a.clientId)[0], 60_000).catch(orExplain);
    const before = await db.dingTalkInboundEvent.count({ where: { appId: a.appId, processedAt: { not: null } } });
    const data = {
      type: 'actionCallback', corpId: 'corp-1', userId: a.staff, userIdType: 1, outTrackId, content: '{}',
      value: JSON.stringify({ eventId: `event-${run}-${++seq}`, a2uiEvent: { action: { name: action, surfaceId: 'approval', sourceComponentId: action, ...sent } } }),
      ...over,
    };
    const ack = await fake.click(connection, data);
    assert.equal(ack.code, 200);
    await until('the click processed', async () => (await db.dingTalkInboundEvent.count({ where: { appId: a.appId, processedAt: { not: null } } })) > before).catch(orExplain);
    return data;
  }

  /** Put a finished turn's text in the outbox, as turn-complete does. */
  const queue = async (a: Account, sessionId: string, text = 'A reply.') => (await db.dingTalkOutbox.create({
    data: { appId: a.appId, sessionId, turnId: randomUUID(), conversationId: a.chat, staffId: a.staff, text },
  })).id;
  const settled = (id: string, ...states: string[]) => until(`outbox row ${id} ${states.join(' or ')}`, async () => {
    const row = await db.dingTalkOutbox.findUnique({ where: { id } });
    return row && states.includes(row.status) ? row : null;
  }, 40_000).catch(orExplain);
  /** The session posts in the chat. Answers the id a quote of it carries. */
  async function post(a: Account, sessionId: string, text?: string): Promise<string> {
    const id = await queue(a, sessionId, text);
    await settled(id, 'SENT');
    return (await db.dingTalkMessage.findUniqueOrThrow({ where: { id } })).messageKey!;
  }
  /** Everything said in the app's chats so far happened `seconds` longer ago. */
  async function age(a: Account, seconds: number) {
    await sql.query(`UPDATE dingtalk_message SET posted_at = posted_at - $2::int * interval '1 second' WHERE app_id = $1`, [a.appId, seconds]);
    await sql.query(`UPDATE dingtalk_thread SET last_spoken_at = last_spoken_at - $2::int * interval '1 second' WHERE app_id = $1`, [a.appId, seconds]);
  }
  /** A session of the account that ran a turn, live or ended, spoken to in the chat `spokenAgo` seconds ago. */
  async function session(a: Account, title: string, o: { ended?: boolean; spokenAgo?: number } = {}): Promise<string> {
    const { id } = await db.session.create({
      data: {
        ownerId: a.ownerId, creatorId: a.ownerId, workspaceId: a.workspaceId, assignedRunnerId: a.runnerId, title, prompt: title,
        provider: 'claude', turnState: turnStateOfWord(o.ended ? RunStatus.SUCCEEDED : RunStatus.AWAITING_INPUT), numTurns: 1, startedAt: new Date(),
        runtimeSessionId: `runtime-${randomUUID()}`, dispatchOrigin: SessionDispatchOrigin.USER, runSource: SessionRunSource.MANUAL,
        ...(o.ended ? { completedAt: new Date(), finishedAt: new Date() } : {}),
      },
    });
    await db.dingTalkThread.create({
      data: { appId: a.appId, conversationId: a.chat, sessionId: id, staffId: a.staff, lastSpokenAt: new Date(Date.now() - (o.spokenAgo ?? 60) * 1_000) },
    });
    return id;
  }

  const leases = new Map<string, { owner: string; generation: string }>();
  let eventSeq = 0;
  type Runner = Pick<Account, 'runnerId' | 'runnerToken'>;
  const firstRunner: Runner = { runnerId, runnerToken };
  const runnerRoute = (as: Runner, sessionId: string, rest: string, body: unknown) =>
    call(server(), 'POST', `/api/runner/sessions/${uuidToBase62(sessionId)}/${rest}`, as.runnerToken, body);
  const complete = (sessionId: string, turnId: string, as = firstRunner, over: Record<string, unknown> = {}) => runnerRoute(as, sessionId, 'turn-complete', {
    turnId, leaseOwner: leases.get(sessionId)!.owner, status: 'SUCCEEDED', result: 'done', numTurns: 1, costUsd: 0, ...over,
  });
  /** The session and the turn handed to the runner, which works on it until `complete`. */
  async function claim(sessionId: string, turnId: string, as = firstRunner): Promise<void> {
    let lease = leases.get(sessionId);
    if (!lease) {
      lease = { owner: randomUUID(), generation: randomUUID() };
      leases.set(sessionId, lease);
      await sql.query('INSERT INTO "inbox_lease_generation" ("generation", "session_id", "lease_owner") VALUES ($1::uuid, $2::uuid, $3::uuid)',
        [lease.generation, sessionId, lease.owner]);
    }
    // As the claim takes it: its own marker lets the engine guard (0414) see a current replica.
    await sql.query('BEGIN');
    try {
      await sql.query(`SELECT set_config('orbit.claim_reads_session_engine', '1', true)`);
      await sql.query(
        `UPDATE "session" SET "turn_state" = 'IN_FLIGHT', "assigned_runner_id" = $2::uuid, "inbox_lease_owner" = $3::uuid,
                "inbox_lease_generation" = $4::uuid, "started_at" = coalesce("started_at", now()) WHERE "id" = $1::uuid`,
        [sessionId, as.runnerId, lease.owner, lease.generation]);
      await sql.query('COMMIT');
    } catch (error) {
      await sql.query('ROLLBACK');
      throw error;
    }
    await sql.query(
      `UPDATE "conversation_turn" SET "status" = 'IN_FLIGHT', "delivered_at" = now(), "lease_deadline_at" = now() + interval '5 minutes',
              "lease_generation" = $2::uuid WHERE "id" = $1::uuid`,
      [turnId, lease.generation]);
  }
  /** What the runner says of a claimed turn as it goes: the type and the payload of each event. */
  async function emit(sessionId: string, turnId: string, events: Array<[type: string, payload: Record<string, unknown>]>, as = firstRunner): Promise<void> {
    const posted = await runnerRoute(as, sessionId, 'events', {
      leaseOwner: leases.get(sessionId)!.owner,
      events: events.map(([type, payload]) => ({ seq: ++eventSeq, type, turnId, ts: new Date().toISOString(), payload })),
    });
    assert.equal(posted.status, 202, posted.text);
  }
  /** A runner's half of a turn: claimed, its text (null for none), then turn-complete's answer; `over` for one that failed, `during` while it runs. */
  async function runTurn(sessionId: string, turnId: string, text: string | null, as = firstRunner, over: Record<string, unknown> = {}, during?: () => Promise<void>) {
    await claim(sessionId, turnId, as);
    await during?.();
    if (text !== null) await emit(sessionId, turnId, [['assistant', { text }]], as);
    return complete(sessionId, turnId, as, over);
  }
  /** The turn of a session's prompt, as the claim lays it down. */
  const firstTurn = async (sessionId: string): Promise<string> => {
    const clientTurnId = `initial-${sessionId}`;
    const found = await db.conversationTurn.findFirst({ where: { sessionId, clientTurnId } });
    if (found) return found.id;
    const { prompt } = await db.session.findUniqueOrThrow({ where: { id: sessionId } });
    return (await db.conversationTurn.create({ data: { id: openingTurnId(sessionId), sessionId, seq: 1, clientTurnId, kind: 'message', status: 'PENDING', content: prompt } })).id;
  };

  const markdown = (path: string, group?: string) => fake.requestsTo(path).filter((r) => !group || r.body.openConversationId === group)
    .map((r) => (JSON.parse(r.body.msgParam as string) as { text: string }).text);

  return {
    sql, db, fake, servers, server, start, logs, account, providerKey, event, push, processed, dm, again, queue, settled, post, age, session,
    claim, emit, runTurn, complete, firstTurn, click,
    /** A runner, the first account's unless another's is named, as `orbit mcp` calls it. */
    runner: (method: string, path: string, body?: unknown, headers: Record<string, string> = {}, as = firstRunner) =>
      call(server(), method, `/api/runner${path}`, as.runnerToken, body, { 'x-orbit-runner-caller': 'mcp', ...headers }),
    /** The cards sent, and what each drawn again was given. */
    cards: () => fake.requestsTo(CREATE_CARD_PATH).map((r) => r.body),
    redrawn: (outTrackId: string) => fake.requestsTo(UPDATE_CARD_PATH).map((r) => r.body).filter((b) => b.outTrackId === outTrackId),
    /** The turns DingTalk messages wrote in a session, oldest first. */
    turns: (sessionId: string) => db.conversationTurn.findMany({ where: { sessionId, clientTurnId: { startsWith: 'dingtalk:' } }, orderBy: { seq: 'asc' } }),
    sessions: (a: Account) => db.session.findMany({ where: { ownerId: a.ownerId }, orderBy: { createdAt: 'asc' } }),
    app: (a: Account) => db.dingTalkApp.findUniqueOrThrow({ where: { id: a.appId } }),
    /** What was sent to the owner through the send API: the markdown of each, without the word that a session started. */
    sent: () => markdown(SEND_TO_USERS_PATH).filter((text) => !text.includes(STARTED)),
    /** What was sent to a group through the send API, the same way. */
    sentToGroup: (chat: string) => markdown(SEND_TO_GROUP_PATH, chat).filter((text) => !text.includes(STARTED)),
    /** The words that a session started, to the owner or to a group. */
    started: (group?: string) => markdown(group ? SEND_TO_GROUP_PATH : SEND_TO_USERS_PATH, group).filter((text) => text.includes(STARTED)),
    /** Orbit's own API, as the account signed in. */
    api: (a: Account, method: string, path: string, body?: unknown) => call(server(), method, path, a.bearer, body),
    settings: (a: Account, method = 'GET', body?: unknown, rest = '') => call(server(), method, `/api/integrations/dingtalk${rest}`, a.bearer, body),
  };
}
export type DirectChat = Awaited<ReturnType<typeof directChat>>;
export type ChatAccount = Awaited<ReturnType<DirectChat['account']>>;
