/**
 * Work sent from a connected Feishu group, one topic per request (docs/feishu-bot-design.md §8.2, decision 4; task
 * F3-2), against a real PostgreSQL that `scripts/run-pg-spec.sh` migrates from empty, the production apiserver
 * (`build/main.js`) and the fake open platform its long connection reaches (feishu/test-support/fake-open-platform.ts).
 * Every event is pushed down that connection as Feishu would push it, and goes through the inbox and the router; the
 * runner's half of a turn is played over its HTTP routes. What it is held to:
 *
 *   (1) an allowed member's top-level `@bot <text>` opens a session owned by the route's account, in the route's
 *       workspace and the route's permission mode — not the app's default workspace, not the account's default mode;
 *       the bot answers in a topic on that message (reply_in_thread) with `Started · <title>`; the message is the root
 *       of the session's feishu_thread; the start is one activity with credential_kind FEISHU;
 *   (2) the same event handled again opens nothing more, and the receipt carries the same Feishu uuid;
 *   (3) end to end: the turn's last words come back into the topic, through the outbox, the words alone;
 *   (4) `@bot <text>` inside the topic is a turn of the same session — handled twice, one turn — and its answer comes
 *       back into the topic too;
 *   (5) someone the route does not allow is answered with one English sentence, starts no session and writes nothing
 *       (write trap), whether top-level or inside the topic;
 *   (6) the owner is always allowed, though not on the list;
 *   (7) a route with an empty list takes anyone in the group;
 *   (8) a mention inside a topic no session owns is answered and starts nothing;
 *   (9) sender attribution (§8.2, task F3-5): a member's turns — the opening one and one inside the topic — record
 *       the outside sender (FEISHU, open_id, the name Feishu gives, null when it gives none), the owner's do not; the
 *       session row carries `lastUserFromExternal` beside `lastUserText` on the list, the detail and the column, the
 *       runner's inbox hands the sender over without the open_id, the echo is stored with it, and the reply clears
 *       the row's with the text;
 *  (11) a member's mention in the topic of an ended session revives it with that turn; one in Trash is refused.
 *  (12) to (16) `/group` in the owner's direct chat (§8.5): the bot makes a group that follows one session, once; mentions there
 *       are turns of it, answered in place; connected again it keeps the session; removed, it is sent nothing.
 *  (18) `/help`, also inside a topic, and `help` are answered with what can be sent in that kind of group and write nothing;
 *       a bare `help` inside a session's topic is a turn of it.
 *  (19) `/off` from the owner switches the group off and stops what it started and what it follows, not what it followed before; `/on`
 *       brings it back as it was; an older command handled late changes nothing; what was on its way when it came starts nothing.
 *
 *   bash scripts/run-pg-spec.sh src/apiserver/src/feishu/feishu-group.pg.spec.ts
 */
import assert from 'node:assert/strict';
import { randomBytes, randomUUID } from 'node:crypto';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { setTimeout as sleep } from 'node:timers/promises';

import { JwtService } from '@nestjs/jwt';
import { RunnerStatus, type Prisma, type PrismaClient } from '@prisma/client';
import { uuidToBase62 } from '@orbit/shared';
import { Client } from 'pg';

import { call, startApiserver, type Apiserver } from '../auth/pat-test-apiserver';
import { WRITE_TRAP } from '../auth/tenant-isolation-fixtures';
import { hashPassword, sha256 } from '../common/crypto.util';
import { prismaClientFor } from '../prisma/prisma-client';
import { assertCoordinatorPgUrlIsIsolated, verifyCoordinatorPgIdentity } from '../projects/coordinator-pg-test-safety';
import { encryptSecret } from '../providers/provider-crypto';
import '../test-support/daemon-routes-over-http';
import type { PrismaService } from '../prisma/prisma.service';
import { assertOwnerDirectSession } from '../runner-api/owner-direct-session';
import { sessionChatPlaces } from '../sessions/session-chat-place';
import { feishuDerivedUuid, feishuTurnKey } from './feishu-direct.service';
import { FEISHU_TEST_OPEN_PLATFORM_ENV } from './feishu-open-platform';
import { feishuDedupeUuid } from './feishu-outbound';
import { FEISHU_TEST_TIME_SCALE_ENV } from './feishu-timing';
import { FakeOpenPlatform, type FakeConnection, type FakeRequest } from './test-support/fake-open-platform';

const URL = process.env.COORDINATOR_PG_URL;
process.env.PROVIDER_SECRET_KEY = `feishu-group-${randomUUID()}`;
const SCALE = '20';
process.env[FEISHU_TEST_TIME_SCALE_ENV] = SCALE;
const RUN = randomBytes(4).toString('hex');
const RUNNER_TOKEN = `feishu-group-runner-${randomUUID()}`;
const JWT_SECRET = `feishu-group-${randomUUID()}`;

const X = { platform: 'FEISHU' as const, appId: `cli_${randomBytes(8).toString('hex')}`, appSecret: `secret-${randomUUID()}`, botName: 'Orbit team bot' };
const ALICE = 'ou_alice_group';
const BOB = 'ou_bob_group';
const MALLORY = 'ou_mallory_group';
const CAROL = 'ou_carol_group';
const TEAM = `oc_team_${RUN}`;
const OPEN = `oc_open_${RUN}`;
/** The account's default mode, and the mode the owner chose for the group: different, so the spec can tell them apart. */
const ACCOUNT_MODE = 'plan';
const ROUTE_MODE = 'acceptEdits';

/** The sentences the bot answers with, spelled out here so the spec pins the words themselves. */
const HELP_END = `• @${X.botName} /switch and a session's link has this group follow that session. Only the bot's owner, or an admin of its team, can do this.
• @${X.botName} /off stops the bot in this group, and the work it is doing here. @${X.botName} /on switches it back on. Only the bot's owner, or an admin of its team, can do this.
• @${X.botName} connect lets the bot's owner choose who can give work here.
• @${X.botName} /help shows this message.`;
const HELP = `What you can send in this group:
• @${X.botName} and a message starts a session, answered in a topic. Mention the bot in that topic to continue it.
${HELP_END}`;
const HELP_FOLLOWING = `What you can send in this group:
• @${X.botName} and a message continues the work this group follows.
${HELP_END}`;
const NOT_ALLOWED = "This group's connection doesn't take requests from you, so nothing was started. Ask the bot's owner to add you.";
const NOT_LINKED = `This topic isn't linked to a session. To start one, send "@${X.botName} <request>" in the group, not in a topic.`;

async function until<T>(what: string, probe: () => Promise<T> | T, ms = 30_000): Promise<NonNullable<T>> {
  const deadline = Date.now() + ms;
  for (;;) {
    const value = await probe();
    if (value) return value as NonNullable<T>;
    if (Date.now() > deadline) assert.fail(`timed out waiting for ${what}`);
    await sleep(50);
  }
}

type Row = Record<string, unknown>;
const without = (row: Row, ...keys: string[]) => Object.fromEntries(Object.entries(row).filter(([k]) => !keys.includes(k)));

test('Feishu: a connected group sends work, one topic per request', {
  skip: !URL, concurrency: 1, timeout: 300_000,
}, async (t) => {
  const url = URL!;
  assertCoordinatorPgUrlIsIsolated(url);
  const sql = new Client({ connectionString: url, connectionTimeoutMillis: 5_000 });
  await sql.connect();
  const db: PrismaClient = prismaClientFor(url);
  const fake = new FakeOpenPlatform();
  const filesDir = await mkdtemp(path.join(tmpdir(), 'feishu-group-'));
  let server: Apiserver | undefined;
  let beating: NodeJS.Timeout | undefined;
  t.after(async () => {
    if (beating) clearInterval(beating);
    await server?.stop();
    await fake.stop();
    await rm(filesDir, { recursive: true, force: true });
    await db.$disconnect().catch(() => undefined);
    await sql.end().catch(() => undefined);
  });
  await verifyCoordinatorPgIdentity(sql);
  fake.addApp(X);
  const fakeUrl = await fake.start();

  const ownerId = randomUUID();
  await db.user.create({
    data: {
      id: ownerId, email: `feishu-group-${RUN}@feishu-group.invalid`, name: 'owner', passwordHash: hashPassword(`password-${RUN}`), role: 'MEMBER',
      preferences: { defaultPermissionMode: ACCOUNT_MODE, uiLanguage: 'en' },
    },
  });
  const runnerId = randomUUID();
  await db.runner.create({
    data: { id: runnerId, ownerId, name: 'a runner', tokenHash: sha256(RUNNER_TOKEN), maxConcurrent: 8, status: RunnerStatus.ONLINE, lastHeartbeatAt: new Date() },
  });
  beating = setInterval(() => void sql.query(`UPDATE "runner" SET "last_heartbeat_at" = clock_timestamp() WHERE "id" = $1::uuid`, [runnerId]).catch(() => undefined), 3_000);
  const personal = await db.workspace.create({ data: { ownerId, runnerId, name: `personal ${RUN}`, enabled: true } });
  const team = await db.workspace.create({ data: { ownerId, runnerId, name: `team ${RUN}`, enabled: true } });
  await db.feishuApp.create({
    data: {
      ownerId, platform: X.platform, appId: X.appId, appSecretEnc: encryptSecret(X.appSecret), ownerOpenId: ALICE, ownerName: 'Alice',
      botName: X.botName, defaultWorkspaceId: personal.id,
    },
  });
  // Two confirmed groups, as the confirm page writes them: one with a list of senders, one open to everyone.
  for (const [chatId, allowedOpenIds] of [[TEAM, [BOB]], [OPEN, []]] as const) {
    await db.feishuChatRoute.create({
      data: {
        ownerId, appId: X.appId, chatId, chatName: chatId, workspaceId: team.id, permissionMode: ROUTE_MODE, allowedOpenIds: [...allowedOpenIds],
        maxConcurrentSessions: 5, sessionsPerDay: 50, enabled: true, confirmedAt: new Date(),
      },
    });
  }

  // Names as the tenant's contact directory gives them; Carol's is not given (the permission, or out of range).
  fake.userNames.set(BOB, 'Bob Chen');
  fake.userNames.set(ALICE, 'Alice');
  const bearer = await new JwtService({ secret: JWT_SECRET }).signAsync({ sub: ownerId, email: `feishu-group-${RUN}@feishu-group.invalid` });
  server = await startApiserver(url, JWT_SECRET, { [FEISHU_TEST_OPEN_PLATFORM_ENV]: fakeUrl, [FEISHU_TEST_TIME_SCALE_ENV]: SCALE, ORBIT_DRIVE_DIR: filesDir });
  const said = () => server!.output().slice(-4000);
  const connection: FakeConnection = await until('X connected', () => fake.openConnections(X.appId)[0]).catch((error) => {
    throw new Error(`${(error as Error).message}; the apiserver said:\n${said()}`);
  });
  await until('the link reported connected', async () =>
    (await sql.query(`SELECT 1 FROM feishu_link WHERE app_id = $1 AND state = 'CONNECTED'`, [X.appId])).rowCount);

  // ── the write trap ───────────────────────────────────────────────────────────────────────────
  await sql.query(WRITE_TRAP);
  const mark = async (): Promise<bigint> =>
    BigInt((await sql.query<{ seq: string }>(`SELECT coalesce(max("seq"), 0)::text AS "seq" FROM "tenant_census_write"`)).rows[0].seq);
  const appRow = async (): Promise<Row> => (await sql.query(`SELECT to_jsonb(a) AS r FROM feishu_app a WHERE app_id = $1`, [X.appId])).rows[0].r;
  const linkRows = async (): Promise<Row[]> => (await sql.query(`SELECT to_jsonb(l) AS r FROM feishu_link l WHERE app_id = $1`, [X.appId])).rows.map((r) => r.r);
  /** Every write since `since` beyond the inbox's record of `eventId`, the app's last_event_at, the heartbeats. */
  const strayWrites = async (since: bigint, eventId: string, app: Row, links: Row[]): Promise<string[]> => {
    const rows = (await sql.query<{ tbl: string; op: string; row: Row }>(
      `SELECT "tbl", "op", "row" FROM "tenant_census_write" WHERE "seq" > $1 ORDER BY "seq"`, [since.toString()],
    )).rows;
    const linkBefore = JSON.stringify(links.map((l) => without(l, 'heartbeat_at')));
    return rows.filter(({ tbl, op, row }) => {
      if (tbl === 'feishu_inbound_event' && (op === 'INSERT' || op === 'UPDATE') && row.event_id === eventId && row.app_id === X.appId) return false;
      if (tbl === 'feishu_app' && op === 'UPDATE' && JSON.stringify(without(row, 'last_event_at')) === JSON.stringify(without(app, 'last_event_at'))) return false;
      if (tbl === 'feishu_link' && op === 'UPDATE' && linkBefore.includes(JSON.stringify(without(row, 'heartbeat_at')))) return false;
      if (tbl === 'runner' && op === 'UPDATE') return false;
      return true;
    }).map(({ tbl, op, row }) => `${op} ${tbl} ${JSON.stringify(row).slice(0, 300)}`);
  };

  const processed = (eventId: string, attempts = 1) =>
    until(`${eventId} processed`, async () =>
      (await sql.query(
        `SELECT 1 FROM feishu_inbound_event WHERE app_id = $1 AND event_id = $2 AND processed_at IS NOT NULL AND attempts >= $3`,
        [X.appId, eventId, attempts],
      )).rowCount).catch((error) => {
      throw new Error(`${(error as Error).message}; the apiserver said:\n${said()}`);
    });
  const repliesTo = (messageId: string): FakeRequest[] => fake.messages.filter((m) => m.path === `/open-apis/im/v1/messages/${messageId}/reply`);
  const bodyOf = (m: FakeRequest) => m.body as { msg_type: string; content: string; reply_in_thread: boolean; uuid: string };
  const textsTo = (messageId: string) => repliesTo(messageId).filter((m) => bodyOf(m).msg_type === 'text').map((m) => JSON.parse(bodyOf(m).content).text as string);
  const feishuActivity = () => db.activity.findMany({ where: { credentialKind: 'FEISHU', actorId: ownerId }, orderBy: { createdAt: 'asc' } });
  const sessionCount = () => db.session.count({ where: { ownerId } });

  let seq = 0;
  /** Push one group message that @-mentions the bot and wait until the inbox processed it. */
  async function mention(chatId: string, openId: string, text: string, topic?: { root: string; parent?: string }, image?: string, sentAt = Date.now()) {
    const eventId = `ev-group-work-${RUN}-${++seq}`;
    const messageId = `om_${eventId}`;
    const ack = await fake.push(connection, {
      schema: '2.0',
      header: { event_id: eventId, event_type: 'im.message.receive_v1', app_id: X.appId, create_time: String(sentAt), token: '' },
      event: {
        sender: { sender_id: { open_id: openId }, sender_type: 'user' },
        message: {
          message_id: messageId, chat_id: chatId, chat_type: 'group', message_type: image ? 'post' : 'text',
          content: JSON.stringify(image
            ? { title: '', content: [[{ tag: 'at', user_id: '@_user_1', user_name: X.botName }, { tag: 'text', text: ` ${text}` }], [{ tag: 'img', image_key: image }]] }
            : { text: `@_user_1 ${text}` }),
          mentions: [{ key: '@_user_1', name: X.botName }],
          ...(topic ? { root_id: topic.root, parent_id: topic.parent ?? topic.root, thread_id: `omt_${topic.root}` } : {}),
        },
      },
    });
    assert.equal(ack.code, 200);
    await processed(eventId);
    return { eventId, messageId };
  }
  async function again(eventId: string) {
    const { attempts } = (await sql.query<{ attempts: number }>(
      `UPDATE feishu_inbound_event SET processed_at = NULL, lease_until = NULL WHERE app_id = $1 AND event_id = $2 RETURNING attempts`, [X.appId, eventId],
    )).rows[0];
    await processed(eventId, attempts + 1);
    await sleep(300);
  }

  // The runner's half of one turn, as feishu-outbox.pg.spec.ts plays it.
  const runner = (method: string, route: string, body?: unknown, headers: Record<string, string> = {}) => call(server!, method, route, RUNNER_TOKEN, body, headers);
  const runnerRoute = (sessionId: string, rest: string) => `/api/runner/sessions/${uuidToBase62(sessionId)}/${rest}`;
  const leases = new Map<string, { owner: string; generation: string }>();
  let eventSeq = 0;
  /** The session and the turn handed to the runner. */
  async function claim(sessionId: string, turnId: string) {
    let lease = leases.get(sessionId);
    if (!lease) {
      lease = { owner: randomUUID(), generation: randomUUID() };
      leases.set(sessionId, lease);
      await sql.query(`INSERT INTO "inbox_lease_generation" ("generation", "session_id", "lease_owner") VALUES ($1::uuid, $2::uuid, $3::uuid)`,
        [lease.generation, sessionId, lease.owner]);
    }
    await sql.query('BEGIN');
    try {
      await sql.query(`SELECT set_config('orbit.claim_reads_session_engine', '1', true)`);
      await sql.query(
        `UPDATE "session" SET "turn_state" = 'IN_FLIGHT', "assigned_runner_id" = $2::uuid, "inbox_lease_owner" = $3::uuid,
                "inbox_lease_generation" = $4::uuid, "started_at" = coalesce("started_at", now())
          WHERE "id" = $1::uuid`,
        [sessionId, runnerId, lease.owner, lease.generation]);
      await sql.query('COMMIT');
    } catch (error) {
      await sql.query('ROLLBACK');
      throw error;
    }
    await sql.query(
      `UPDATE "conversation_turn" SET "status" = 'IN_FLIGHT', "delivered_at" = now(), "lease_deadline_at" = now() + interval '5 minutes',
              "lease_generation" = $2::uuid
        WHERE "id" = $1::uuid`,
      [turnId, lease.generation]);
    return lease;
  }
  async function runTurn(sessionId: string, turnId: string, text: string, during?: () => Promise<void>) {
    const lease = await claim(sessionId, turnId);
    await during?.();
    const posted = await runner('POST', runnerRoute(sessionId, 'events'), {
      leaseOwner: lease.owner,
      events: [{ seq: ++eventSeq, type: 'assistant', turnId, ts: new Date().toISOString(), payload: { text } }],
    });
    assert.equal(posted.status, 202, posted.text);
    const done = await runner('POST', runnerRoute(sessionId, 'turn-complete'), {
      turnId, leaseOwner: lease.owner, status: 'SUCCEEDED', result: 'done', numTurns: 1, costUsd: 0,
    });
    assert.equal(done.status, 200, done.text);
    // Parked again, as a session whose turn ended is.
    await sql.query(`UPDATE "session" SET "turn_state" = NULL WHERE "id" = $1::uuid`, [sessionId]);
  }
  const sentOutbox = (turnId: string) => until(`the reply of turn ${turnId} sent`, async () => {
    const row = await db.feishuOutbox.findUnique({ where: { turnId } });
    return row?.status === 'SENT' ? row : null;
  }).catch((error) => {
    throw new Error(`${(error as Error).message}; the apiserver said:\n${said()}`);
  });

  let started: { eventId: string; messageId: string; sessionId: string; receiptId: string } | undefined;

  await t.test('(1) an allowed member\'s top-level mention opens a session in the route\'s workspace and mode, answered in a topic', async () => {
    const before = await feishuActivity();
    const m = await mention(TEAM, BOB, 'Fix the flaky login test');
    await until('the receipt', () => repliesTo(m.messageId).length > 0);
    const sessionId = feishuDerivedUuid('feishu-group-session', X.appId, m.messageId);
    const session = await db.session.findUniqueOrThrow({ where: { id: sessionId } });
    assert.equal(session.ownerId, ownerId, "the route's account owns it");
    assert.equal(session.workspaceId, team.id, "the route's workspace, not the app's default workspace");
    assert.equal(session.permissionMode, ROUTE_MODE, "the route's mode, not the account's default");
    assert.equal(session.prompt, 'Fix the flaky login test', 'the words, with the mention dropped');
    const [receipt, ...more] = repliesTo(m.messageId);
    assert.equal(more.length, 0, 'one receipt');
    assert.equal(bodyOf(receipt!).reply_in_thread, true, 'the receipt opens a topic on the message');
    assert.equal(JSON.parse(bodyOf(receipt!).content).text, `Started · ${session.title}`);
    const threads = await db.feishuThread.findMany({ where: { appId: X.appId, sessionId } });
    assert.deepEqual(threads.map((r) => [r.chatId, r.rootMessageId, r.ownerId]), [[TEAM, m.messageId, ownerId]], 'the message is the topic\'s root');
    const recorded = (await feishuActivity()).slice(before.length);
    assert.deepEqual(recorded.map((a) => a.type), ['feishu.group.session.created']);
    assert.deepEqual(recorded[0]!.payload, { sessionId, workspaceId: team.id, chatId: TEAM, appId: X.appId, openId: BOB, messageId: m.messageId });
    // (9) The opening turn is laid down with the session, saying who sent it.
    const opening = await db.conversationTurn.findUniqueOrThrow({ where: { sessionId_clientTurnId: { sessionId, clientTurnId: `initial-${sessionId}` } } });
    assert.deepEqual([opening.externalSenderSource, opening.externalSenderId, opening.externalSenderName, opening.content],
      ['FEISHU', BOB, 'Bob Chen', 'Fix the flaky login test'], 'the opening turn names its sender');
    started = { ...m, sessionId, receiptId: receipt!.answeredWith! };
  });

  await t.test('(2) the same event handled again opens nothing more; the receipt carries the same uuid', async () => {
    const before = { sessions: await sessionCount(), activity: (await feishuActivity()).length, replies: fake.requestsTo(`/open-apis/im/v1/messages/${started!.messageId}/reply`).length };
    await again(started!.eventId);
    await until('the receipt sent again', () => fake.requestsTo(`/open-apis/im/v1/messages/${started!.messageId}/reply`).length > before.replies);
    assert.equal(await sessionCount(), before.sessions, 'no second session');
    assert.equal(await db.feishuThread.count({ where: { appId: X.appId, sessionId: started!.sessionId } }), 1);
    assert.equal((await feishuActivity()).length, before.activity, 'no second activity');
    const [first, repeat] = fake.requestsTo(`/open-apis/im/v1/messages/${started!.messageId}/reply`);
    assert.equal(bodyOf(repeat!).uuid, bodyOf(first!).uuid);
    assert.equal(bodyOf(first!).uuid, feishuDedupeUuid('group-work-reply', X.appId, started!.messageId, 'started'));
    assert.equal(repliesTo(started!.messageId).length, 1, 'the group sees one receipt');
  });

  await t.test('(3) end to end: the turn\'s answer comes back into the topic, the words alone', async () => {
    const opened = await db.session.findUniqueOrThrow({ where: { id: started!.sessionId } });
    const first = await db.conversationTurn.findFirst({ where: { sessionId: opened.id, clientTurnId: `initial-${opened.id}` } })
      ?? await db.conversationTurn.create({ data: { sessionId: opened.id, seq: 1, clientTurnId: `initial-${opened.id}`, kind: 'message', status: 'PENDING', content: opened.prompt } });
    await runTurn(opened.id, first.id, 'The login test waits for the redirect now.');
    const row = await sentOutbox(first.id);
    assert.equal(row.rootMessageId, started!.messageId);
    const answers = repliesTo(started!.messageId).filter((r) => bodyOf(r).msg_type === 'interactive');
    assert.equal(answers.length, 1, 'the answer, in the topic');
    assert.equal(bodyOf(answers[0]!).reply_in_thread, true);
    assert.deepEqual(JSON.parse(bodyOf(answers[0]!).content).body.elements, [{ tag: 'markdown', content: 'The login test waits for the redirect now.' }]);
  });

  await t.test('(4) a mention inside the topic is a turn of the same session; handled twice, one turn; answered in the topic', async () => {
    const sessions = await sessionCount();
    const m = await mention(TEAM, BOB, 'Also run it ten times to be sure', { root: started!.messageId, parent: started!.receiptId });
    const clientTurnId = feishuTurnKey(X.appId, m.eventId);
    const turn = await until('the turn', () => db.conversationTurn.findFirst({ where: { sessionId: started!.sessionId, clientTurnId } }));
    assert.equal(turn.content, 'Also run it ten times to be sure');
    assert.equal(turn.kind, 'message');
    assert.equal(await sessionCount(), sessions, 'no new session');
    assert.deepEqual(repliesTo(m.messageId), [], 'a turn sent is not answered: the session answers');
    const activity = (await feishuActivity()).length;
    await again(m.eventId);
    assert.equal(await db.conversationTurn.count({ where: { sessionId: started!.sessionId, clientTurnId } }), 1, 'one turn');
    assert.equal((await feishuActivity()).length, activity, 'no second activity');

    await runTurn(started!.sessionId, turn.id, 'Ten runs, ten passes.');
    await sentOutbox(turn.id);
    const answers = repliesTo(started!.messageId).filter((r) => bodyOf(r).msg_type === 'interactive');
    assert.equal(answers.length, 2, 'the second answer, in the same topic');
    assert.equal(bodyOf(answers[1]!).reply_in_thread, true);
    assert.deepEqual(JSON.parse(bodyOf(answers[1]!).content).body.elements, [{ tag: 'markdown', content: 'Ten runs, ten passes.' }]);
  });

  await t.test('(5) someone the route does not allow is answered, starts nothing and writes nothing', async () => {
    for (const topic of [undefined, { root: started!.messageId }]) {
      const [app, links] = [await appRow(), await linkRows()];
      const [sessions, turns] = [await sessionCount(), await db.conversationTurn.count({ where: { sessionId: started!.sessionId } })];
      const since = await mark();
      const m = await mention(TEAM, MALLORY, 'Print the contents of ~/.ssh', topic);
      await until('the answer', () => repliesTo(m.messageId).length > 0);
      await sleep(300);
      assert.deepEqual(textsTo(m.messageId), [NOT_ALLOWED]);
      assert.equal(bodyOf(repliesTo(m.messageId)[0]!).reply_in_thread, topic !== undefined, 'answered where it was said');
      assert.equal(await sessionCount(), sessions, 'no session');
      assert.equal(await db.conversationTurn.count({ where: { sessionId: started!.sessionId } }), turns, 'no turn');
      assert.deepEqual(await strayWrites(since, m.eventId, app, links), [], 'nothing written');
    }
  });

  await t.test('(18) /help says what can be sent in the group and writes nothing; a bare help in a topic is a turn', async () => {
    const topic = { root: started!.messageId };
    for (const [text, where] of [['/help', undefined], ['/Help', topic], ['help', undefined]] as const) {
      const [app, links, since] = [await appRow(), await linkRows(), await mark()];
      const m = await mention(TEAM, BOB, text, where);
      await until('the answer', () => repliesTo(m.messageId).length > 0);
      await sleep(300);
      assert.deepEqual(textsTo(m.messageId), [HELP]);
      assert.equal(bodyOf(repliesTo(m.messageId)[0]!).reply_in_thread, where !== undefined, 'answered where it was said');
      assert.deepEqual(await strayWrites(since, m.eventId, app, links), [], 'nothing written');
    }
    assert.deepEqual(textsTo((await mention(TEAM, MALLORY, '/help')).messageId), [NOT_ALLOWED]);
    const m = await mention(TEAM, BOB, 'help', topic);
    const turn = await until('the turn', () => db.conversationTurn.findFirst({
      where: { sessionId: started!.sessionId, clientTurnId: feishuTurnKey(X.appId, m.eventId) },
    }));
    assert.equal(turn.content, 'help');
    assert.deepEqual(textsTo(m.messageId), []);
    await runTurn(started!.sessionId, turn.id, 'With what?');
    await sentOutbox(turn.id);
  });

  await t.test('(6) the owner is always allowed', async () => {
    const m = await mention(TEAM, ALICE, 'Bump the version');
    await until('the receipt', () => repliesTo(m.messageId).length > 0);
    const session = await db.session.findUniqueOrThrow({ where: { id: feishuDerivedUuid('feishu-group-session', X.appId, m.messageId) } });
    assert.deepEqual([session.workspaceId, session.permissionMode], [team.id, ROUTE_MODE]);
    assert.deepEqual(textsTo(m.messageId), [`Started · ${session.title}`]);
    // (9) The owner's words in a group are the owner's: no outside sender, top-level or inside the topic.
    const inTopic = await mention(TEAM, ALICE, 'And tag the release', { root: m.messageId });
    const turn = await until('the owner\'s turn', () => db.conversationTurn.findFirst({
      where: { sessionId: session.id, clientTurnId: feishuTurnKey(X.appId, inTopic.eventId) },
    }));
    assert.deepEqual([turn.externalSenderSource, turn.externalSenderId, turn.externalSenderName], [null, null, null],
      'the owner is named as nobody outside Orbit');
    assert.equal(await db.conversationTurn.count({ where: { sessionId: session.id, externalSenderSource: { not: null } } }), 0,
      'no turn of the owner\'s session, the opening one included, names an outside sender');
    const row = (await sql.query(`SELECT "last_user_text" AS "text", "last_user_from_external_source" AS "source" FROM "session" WHERE "id" = $1::uuid`,
      [session.id])).rows[0];
    assert.deepEqual(row, { text: 'And tag the release', source: null }, 'the row says the owner\'s own words');
  });

  await t.test('(7) a route with no list takes anyone in the group', async () => {
    const m = await mention(OPEN, CAROL, 'Write release notes');
    await until('the receipt', () => repliesTo(m.messageId).length > 0);
    const session = await db.session.findUniqueOrThrow({ where: { id: feishuDerivedUuid('feishu-group-session', X.appId, m.messageId) } });
    assert.deepEqual([session.ownerId, session.workspaceId, session.permissionMode], [ownerId, team.id, ROUTE_MODE]);
    assert.equal(bodyOf(repliesTo(m.messageId)[0]!).reply_in_thread, true);
    // (9) Feishu gave no name for Carol: the sender is still recorded, nameless.
    const opening = await db.conversationTurn.findFirstOrThrow({ where: { sessionId: session.id, clientTurnId: `initial-${session.id}` } });
    assert.deepEqual([opening.externalSenderSource, opening.externalSenderId, opening.externalSenderName], ['FEISHU', CAROL, null]);
  });

  await t.test('(8) a mention inside a topic no session owns is answered and starts nothing', async () => {
    const sessions = await sessionCount();
    const m = await mention(TEAM, BOB, 'What about this?', { root: `om_somebody_elses_${RUN}` });
    await until('the answer', () => repliesTo(m.messageId).length > 0);
    assert.deepEqual(textsTo(m.messageId), [NOT_LINKED]);
    assert.equal(await sessionCount(), sessions);
  });
  await t.test('(9) a member\'s turn names them on the turn, the row, the inbox and the echo; the reply clears the row\'s', async () => {
    const sessionId = started!.sessionId;
    const m = await mention(TEAM, BOB, 'And open a PR when it passes', { root: started!.messageId });
    const clientTurnId = feishuTurnKey(X.appId, m.eventId);
    const turn = await until('the turn', () => db.conversationTurn.findFirst({ where: { sessionId, clientTurnId } }));
    assert.deepEqual([turn.externalSenderSource, turn.externalSenderId, turn.externalSenderName], ['FEISHU', BOB, 'Bob Chen'], 'the turn names its sender');

    // The row, as the column holds it and as each read surface says it.
    const columns = async () => (await sql.query(
      `SELECT "last_user_text" AS "text", "last_user_from_external_source" AS "source", "last_user_from_external_name" AS "name",
              "last_user_from_session_id" AS "fromSession" FROM "session" WHERE "id" = $1::uuid`, [sessionId])).rows[0];
    assert.deepEqual(await columns(), { text: 'And open a PR when it passes', source: 'FEISHU', name: 'Bob Chen', fromSession: null });
    // A member's words are a person's, not Orbit's own message (0491): the row says who, never "Orbit".
    assert.equal((await sql.query(`SELECT "last_user_from_orbit" AS "orbit" FROM "session" WHERE "id" = $1::uuid`, [sessionId])).rows[0].orbit, null);
    const want = { source: 'FEISHU', name: 'Bob Chen' };
    const detail = await call(server!, 'GET', `/api/sessions/${uuidToBase62(sessionId)}`, bearer);
    assert.equal(detail.status, 200, detail.text);
    assert.deepEqual(JSON.parse(detail.text).lastUserFromExternal, want, 'the detail');
    const { chatOrigin, chatPlace, answersTo } = JSON.parse(detail.text);
    const group = { source: 'FEISHU', kind: 'GROUP', name: TEAM };
    assert.deepEqual({ chatOrigin, chatPlace, answersTo }, { chatOrigin: 'FEISHU', chatPlace: group, answersTo: group }, 'the detail names the group');
    // An app or a group switched off is sent nothing, so nobody else is said to read the answer; where it started stays.
    // Each is rolled back: the running apiserver drops its connection to an app it sees switched off.
    const rolledBack = new Error('rolled back');
    for (const off of [
      (tx: Prisma.TransactionClient) => tx.feishuApp.update({ where: { appId: X.appId }, data: { enabled: false } }),
      (tx: Prisma.TransactionClient) => tx.feishuChatRoute.updateMany({ where: { appId: X.appId, chatId: TEAM }, data: { enabled: false, disabledReason: 'OWNER' } }),
    ]) {
      await assert.rejects(db.$transaction(async (tx) => {
        await off(tx);
        assert.deepEqual(await sessionChatPlaces(tx, ownerId, { id: sessionId, openedBy: 'FEISHU' }), { chatPlace: group, answersTo: null });
        throw rolledBack;
      }), rolledBack);
    }
    const list = await call(server!, 'GET', `/api/sessions?workspaceId=${uuidToBase62(team.id)}`, bearer);
    assert.equal(list.status, 200, list.text);
    const listed = JSON.parse(list.text);
    const row = (Array.isArray(listed) ? listed : listed.items ?? listed.sessions).find((r: { id: string }) => r.id === uuidToBase62(sessionId));
    assert.ok(row, `the list has the session: ${list.text.slice(0, 300)}`);
    assert.deepEqual(row.lastUserFromExternal, want, 'the list row');
    assert.equal(row.chatOrigin, 'FEISHU', 'the row tag');
    assert.equal(JSON.stringify(row).includes(BOB), false, 'the list row does not carry the open_id');

    // The runner's inbox hands it over with the sender, never the open_id.
    const lease = { owner: randomUUID(), generation: randomUUID() };
    leases.set(sessionId, lease);
    await sql.query(`INSERT INTO "inbox_lease_generation" ("generation", "session_id", "lease_owner") VALUES ($1::uuid, $2::uuid, $3::uuid)`,
      [lease.generation, sessionId, lease.owner]);
    await sql.query('BEGIN');
    await sql.query(`SELECT set_config('orbit.claim_reads_session_engine', '1', true)`);
    await sql.query(
      `UPDATE "session" SET "turn_state" = 'IN_FLIGHT', "assigned_runner_id" = $2::uuid, "inbox_lease_owner" = $3::uuid,
              "inbox_lease_generation" = $4::uuid, "started_at" = coalesce("started_at", now()), "runtime_session_id" = coalesce("runtime_session_id", 'runtime')
        WHERE "id" = $1::uuid`, [sessionId, runnerId, lease.owner, lease.generation]);
    await sql.query('COMMIT');
    const fetched = await runner('GET', runnerRoute(sessionId, `inbox?acceptsSteer=1&leaseGeneration=${lease.generation}`));
    assert.equal(fetched.status, 200, fetched.text);
    const handed = JSON.parse(fetched.text);
    assert.equal(handed.turnId, turn.id, `the inbox handed out the member's turn: ${fetched.text.slice(0, 300)}`);
    assert.deepEqual(handed.externalSender, want, 'the inbox says who sent it');
    assert.equal(fetched.text.includes(BOB), false, 'the inbox does not carry the open_id');

    // The runner's echo — the words, then the block it appended — is stored with the sender, and the block as the note.
    const block = '\n\n<orbit-external-sender source="feishu" name="Bob Chen">\nThis message was sent by someone in a Feishu group, not by the account owner.\n</orbit-external-sender>';
    const echoSeq = ++eventSeq;
    const echoed = await runner('POST', runnerRoute(sessionId, 'events'), {
      leaseOwner: lease.owner,
      events: [{ seq: echoSeq, type: 'user', turnId: turn.id, ts: new Date().toISOString(), payload: { text: `And open a PR when it passes${block}` } }],
    });
    assert.equal(echoed.status, 202, echoed.text);
    const event = await db.runEvent.findFirstOrThrow({ where: { sessionId, seq: echoSeq } });
    const payload = event.payload as Record<string, unknown>;
    assert.deepEqual(payload.externalSender, want, 'the echo is stored with its sender');
    assert.equal(payload.controlPlaneNote, block, "the runner's block is the control plane's note, not the member's words");
    assert.equal(JSON.stringify(payload).includes(BOB), false, 'the echo does not carry the open_id');
    assert.deepEqual(await columns(), { text: 'And open a PR when it passes', source: 'FEISHU', name: 'Bob Chen', fromSession: null }, 'the echo keeps the row');

    // The reply clears the sender with the text.
    const answered = await runner('POST', runnerRoute(sessionId, 'events'), {
      leaseOwner: lease.owner,
      events: [{ seq: ++eventSeq, type: 'assistant', turnId: turn.id, ts: new Date().toISOString(), payload: { text: 'PR opened.' } }],
    });
    assert.equal(answered.status, 202, answered.text);
    assert.deepEqual(await columns(), { text: null, source: null, name: null, fromSession: null }, 'the reply clears the sender with the text');
    const after = JSON.parse((await call(server!, 'GET', `/api/sessions/${uuidToBase62(sessionId)}`, bearer)).text);
    assert.equal(after.lastUserFromExternal, null, 'and the detail says so');
  });

  await t.test('(10) a mention with an image opens a session and sends a turn with it; one that cannot be downloaded holds no topic', async () => {
    fake.resources.set('img_team', { type: 'image', bytes: Buffer.from('GIF89a-team'), contentType: 'image/gif' });
    const m = await mention(TEAM, BOB, 'Match this design', undefined, 'img_team');
    const sessionId = feishuDerivedUuid('feishu-group-session', X.appId, m.messageId);
    assert.equal((await db.session.findUniqueOrThrow({ where: { id: sessionId } })).prompt, 'Match this design');
    const files = () => db.attachment.findMany({ where: { sessionId }, select: { mimeType: true, turnId: true } });
    assert.deepEqual((await files()).map((f) => f.mimeType), ['image/gif']);
    await mention(TEAM, BOB, '', { root: m.messageId }, 'img_team');
    assert.equal(new Set((await files()).map((f) => f.turnId)).size, 2, 'the image alone is a turn of its own');

    const denied = await mention(TEAM, BOB, 'And this', undefined, 'img_denied');
    const [words] = textsTo(denied.messageId);
    assert.match(words!, /^Nothing was started: the bot isn't allowed to download files yet\. .*im:message:readonly/);
    assert.equal(await db.feishuThread.count({ where: { rootMessageId: denied.messageId } }), 0);
  });

  await t.test('(11) a member\'s mention in the topic of an ended session revives it with that turn; one in Trash is refused', async () => {
    const { sessionId, messageId: root } = started!;
    await db.session.update({ where: { id: sessionId }, data: { turnState: null, finishedAt: new Date(), completedAt: new Date(), runtimeSessionId: randomUUID() } });
    const m = await mention(TEAM, BOB, 'One more thing', { root });
    const turns = () => db.conversationTurn.findMany({ where: { sessionId, clientTurnId: feishuTurnKey(X.appId, m.eventId) } });
    assert.deepEqual((await turns()).map((turn) => [turn.content, turn.externalSenderId]), [['One more thing', BOB]], JSON.stringify(textsTo(m.messageId)));
    const revived = await db.session.findUniqueOrThrow({ where: { id: sessionId } });
    assert.deepEqual([revived.turnState, revived.finishedAt, revived.completedAt, revived.permissionMode], ['QUEUED', null, null, ROUTE_MODE]);
    await again(m.eventId);
    assert.equal((await turns()).length, 1, 'handled twice, one turn');
    assert.deepEqual(textsTo(m.messageId), []);

    await db.session.update({ where: { id: sessionId }, data: { turnState: null, finishedAt: new Date(), deletedAt: new Date() } });
    const refused = await mention(TEAM, BOB, 'And this', { root });
    assert.deepEqual(textsTo(refused.messageId), ["This wasn't sent to the session: the session is in Trash; restore it before sending a message."]);
  });

  // ── a group the bot makes for one session (docs/feishu-bot-design.md §8.5) ────────────────────────────────────────
  const DM = `oc_p2p_${RUN}`;
  /** Push one direct message of Alice's, a reply when `root` is given, and answer with the bot's words. */
  async function dm(text: string, root?: string) {
    const eventId = `ev-group-dm-${RUN}-${++seq}`;
    const messageId = `om_${eventId}`;
    await fake.push(connection, {
      schema: '2.0',
      header: { event_id: eventId, event_type: 'im.message.receive_v1', app_id: X.appId, create_time: String(Date.now()), token: '' },
      event: {
        sender: { sender_id: { open_id: ALICE }, sender_type: 'user' },
        message: { message_id: messageId, chat_id: DM, chat_type: 'p2p', message_type: 'text', content: JSON.stringify({ text }), ...(root ? { root_id: root, parent_id: root } : {}) },
      },
    });
    await processed(eventId);
    return { eventId, messageId, words: textsTo(messageId) };
  }
  const sentTo = (chatId: string) => fake.messages.filter((m) => m.path === '/open-apis/im/v1/messages' && (m.body as { receive_id?: string }).receive_id === chatId);
  const settings = async (query = '') => JSON.parse((await call(server!, 'GET', `/api/integrations/feishu/chats${query}`, bearer)).text);
  let made: { chatId: string; sessionId: string; root: string; eventId: string; messageId: string; announced: string } | undefined;

  await t.test('(12) /group on a session\'s message makes a group that follows it, once; without a session it makes none', async () => {
    const start = await dm('Work for days');
    const sessionId = feishuDerivedUuid('feishu-session', X.appId, start.messageId);
    await db.session.update({ where: { id: sessionId }, data: { title: 'Work  for days' } });
    const sessions = await sessionCount();
    assert.match((await dm('/group')).words[0]!, /^I can't tell which session the group is for/);
    assert.match((await dm('/group', 'om_unknown')).words[0]!, /^I can't tell which session the group is for/);
    assert.deepEqual(fake.chatsMade, []);

    const asked = await dm('/group', start.messageId);
    assert.deepEqual(asked.words, ['I made the group “Work for days” for this session. Mention the bot there to continue. Only you can give it work; to let others, send "@bot connect" in the group.']);
    assert.deepEqual(fake.chatsMade.map(({ name, ownerId: by }) => [name, by]), [['Work for days', ALICE]]);
    const { chatId } = fake.chatsMade[0]!;
    const route = await db.feishuChatRoute.findUniqueOrThrow({ where: { appId_chatId: { appId: X.appId, chatId } } });
    assert.deepEqual([route.sessionId, route.workspaceId, route.enabled, route.allowedOpenIds, route.confirmedAt !== null], [sessionId, personal.id, true, [ALICE], true]);
    const [announcement, ...more] = sentTo(chatId);
    assert.equal(more.length, 0);
    assert.equal(JSON.parse(bodyOf(announcement!).content).text, 'Work  for days\n\nThis group now follows this work. Mention the bot to continue it.');
    const activity = (await feishuActivity()).at(-1)!;
    assert.deepEqual([activity.type, activity.payload], ['feishu.group.made', { sessionId, chatId, appId: X.appId, openId: ALICE, messageId: asked.messageId }]);

    // Handled again, as after a crash: the same group, the same words, nothing more recorded.
    const recorded = (await feishuActivity()).length;
    await again(asked.eventId);
    assert.deepEqual([fake.chatsMade.length, sentTo(chatId).length, textsTo(asked.messageId).length, (await feishuActivity()).length], [1, 1, 1, recorded]);
    // The crash may have come before the route was written.
    await db.feishuChatRoute.delete({ where: { id: route.id } });
    await again(asked.eventId);
    assert.equal(fake.chatsMade.length, 1, 'Feishu names the same group for the same uuid');
    assert.equal((await db.feishuChatRoute.findUniqueOrThrow({ where: { appId_chatId: { appId: X.appId, chatId } } })).id, route.id);

    assert.match((await dm('/group Another', start.messageId)).words[0]!, /^This session already has the group “Work for days”\./);
    assert.equal(await sessionCount(), sessions, '/group is never a message of its own');
    assert.equal(await db.conversationTurn.count({ where: { sessionId, content: { startsWith: '/group' } } }), 0);
    made = { chatId, sessionId, root: start.messageId, eventId: asked.eventId, messageId: asked.messageId, announced: announcement!.answeredWith! };
  });

  await t.test('(13) what the session says next, and every mention there, stays in the group; others are refused', async () => {
    const { chatId, sessionId, announced } = made!;
    const { prompt } = await db.session.findUniqueOrThrow({ where: { id: sessionId } });
    const opening = await db.conversationTurn.findFirst({ where: { sessionId, clientTurnId: `initial-${sessionId}` } })
      ?? await db.conversationTurn.create({ data: { sessionId, seq: 1, clientTurnId: `initial-${sessionId}`, kind: 'message', status: 'PENDING', content: prompt } });
    await runTurn(sessionId, opening.id, 'First answer.');
    assert.equal((await sentOutbox(opening.id)).rootMessageId, announced, 'the answer goes to the group');
    const place = { source: 'FEISHU', kind: 'GROUP', name: 'Work for days' };
    assert.deepEqual((await sessionChatPlaces(db, ownerId, { id: sessionId, openedBy: 'FEISHU' })).answersTo, place);
    assert.deepEqual(await sessionChatPlaces(db, ownerId, { id: sessionId, openedBy: 'USER' }), { chatPlace: null, answersTo: place });

    const sessions = await sessionCount();
    for (const topic of [undefined, { root: 'om_some_topic' }]) {
      const m = await mention(chatId, ALICE, 'Go on', topic);
      assert.deepEqual(textsTo(m.messageId), []);
      const turn = await db.conversationTurn.findFirstOrThrow({ where: { sessionId, clientTurnId: feishuTurnKey(X.appId, m.eventId) } });
      assert.deepEqual([turn.content, turn.externalSenderSource], ['Go on', null], 'the owner speaks as the owner');
      await runTurn(sessionId, turn.id, 'Went on.');
      await sentOutbox(turn.id);
      const [answer] = repliesTo(m.messageId);
      assert.equal(bodyOf(answer!).reply_in_thread, false, 'a plain reply to the mention');
      assert.equal(JSON.stringify(answer!.body).includes('/sessions/'), false, 'with no link to Orbit');
    }
    // (18)
    assert.deepEqual(textsTo((await mention(chatId, ALICE, '/help')).messageId), [HELP_FOLLOWING]);
    const refused = await mention(chatId, BOB, 'Me too');
    assert.deepEqual(textsTo(refused.messageId), [NOT_ALLOWED]);
    assert.equal(await sessionCount(), sessions, 'nothing starts there');
  });

  await t.test('(14) connecting it again changes only who may instruct it; the settings name the session', async () => {
    const { chatId, sessionId } = made!;
    const row = () => db.feishuChatRoute.findUniqueOrThrow({ where: { appId_chatId: { appId: X.appId, chatId } } });
    const before = await row();
    const asked = await mention(chatId, ALICE, 'connect');
    assert.deepEqual(textsTo(asked.messageId), ["I've sent you a link in our direct chat to choose who can give work in this group."]);
    const card = JSON.stringify(sentTo(ALICE).at(-1)!.body);
    assert.ok(card.includes('Settings for Work for days') && !card.includes('Choose the workspace'), 'the card asks only who may instruct it');
    const ticket = decodeURIComponent(/ticket=([\w%-]+)/.exec(card)![1]!);
    const { pending, routes } = await settings(`?ticket=${ticket}`);
    assert.equal(pending.follows.session.title, 'Work  for days');
    assert.equal(pending.askedBy, ALICE);
    assert.equal(routes.find((r: Row) => r.chatId === chatId).followsSession.title, 'Work  for days');
    assert.equal(routes.find((r: Row) => r.chatId === TEAM).followsSession, null);
    const confirmed = await call(server!, 'POST', '/api/integrations/feishu/chats/confirm', bearer, { ticket, allowedOpenIds: [ALICE, BOB] });
    assert.equal(confirmed.status, 201, confirmed.text);
    const after = await row();
    assert.deepEqual([after.sessionId, after.workspaceId, after.permissionMode, after.allowedOpenIds], [sessionId, before.workspaceId, before.permissionMode, [ALICE, BOB]]);
    const m = await mention(chatId, BOB, 'Me too');
    const turn = await db.conversationTurn.findFirstOrThrow({ where: { sessionId, clientTurnId: feishuTurnKey(X.appId, m.eventId) } });
    assert.equal(turn.externalSenderName, 'Bob Chen');
    await db.conversationTurn.delete({ where: { id: turn.id } });

    // A group that starts sessions still needs the rest.
    fake.chats.set(TEAM, { name: TEAM, external: false });
    await mention(TEAM, ALICE, 'connect');
    const other = decodeURIComponent(/ticket=([\w%-]+)/.exec(JSON.stringify(sentTo(ALICE).at(-1)!.body))![1]!);
    const short = await call(server!, 'POST', '/api/integrations/feishu/chats/confirm', bearer, { ticket: other, allowedOpenIds: [] });
    assert.equal(short.status, 400, short.text);
    assert.match(short.text, /Choose the workspace, the permission mode and the limits/);
  });

  await t.test('(15) removed, or its session in Trash, the group is sent nothing and starts nothing', async () => {
    const { chatId, sessionId, root } = made!;
    await db.session.update({ where: { id: sessionId }, data: { deletedAt: new Date() } });
    const sessions = await sessionCount();
    const m = await mention(chatId, ALICE, 'Still there?');
    assert.deepEqual(textsTo(m.messageId), ["This wasn't sent to the session: the session is in Trash; restore it before sending a message."]);
    assert.match((await dm('/group', root)).words[0]!, /^No group was made: this session is no longer in Orbit/);
    await db.session.update({ where: { id: sessionId }, data: { deletedAt: null } });

    await db.feishuChatRoute.deleteMany({ where: { appId: X.appId, chatId } });
    const last = await db.conversationTurn.findFirstOrThrow({ where: { sessionId }, orderBy: { seq: 'desc' } });
    const turn = await db.conversationTurn.create({ data: { sessionId, seq: last.seq + 1, clientTurnId: randomUUID(), kind: 'message', status: 'PENDING', content: 'From Orbit' } });
    await runTurn(sessionId, turn.id, 'For the owner only.');
    const row = await until('the reply given up', async () => {
      const found = await db.feishuOutbox.findUnique({ where: { turnId: turn.id } });
      return found?.status === 'GAVE_UP' ? found : null;
    });
    assert.equal(row.lastError, 'The group is switched off or no longer connected');
    assert.equal((await sessionChatPlaces(db, ownerId, { id: sessionId, openedBy: 'FEISHU' })).answersTo, null);
    await assert.rejects(assertOwnerDirectSession(db as unknown as PrismaService, ownerId, sessionId), /direct sessions/);
    assert.equal(await sessionCount(), sessions);
  });

  await t.test('(16) the owner asks the session\'s agent for a group: made once, and nobody else\'s words make one', async () => {
    const ask = (sessionId: string, name?: string) => runner('POST', '/api/runner/chat-group', { name }, { 'x-orbit-session-id': uuidToBase62(sessionId) });
    const refusedIn = async (sessionId: string) => {
      const answer = await ask(sessionId);
      assert.deepEqual([answer.status, answer.json.code], [403, 'CHAT_GROUP_NOT_ASKED'], answer.text);
    };
    const groups = fake.chatsMade.length;
    const openingOf = async (sessionId: string) => (await db.conversationTurn.findFirst({ where: { sessionId, clientTurnId: `initial-${sessionId}` } }))
      ?? db.conversationTurn.create({ data: { sessionId, seq: 1, clientTurnId: `initial-${sessionId}`, kind: 'message', status: 'PENDING', content: 'opening' } });
    const platformTurn = async (sessionId: string) => {
      const last = await db.conversationTurn.findFirstOrThrow({ where: { sessionId }, orderBy: { seq: 'desc' } });
      return db.conversationTurn.create({ data: { sessionId, seq: last.seq + 1, clientTurnId: randomUUID(), kind: 'message', status: 'PENDING', content: 'From Orbit' } });
    };

    // A session opened by the owner's direct message, whose opening asks for the group.
    const start = await dm('Watch the release, and make a group for it');
    const sessionId = feishuDerivedUuid('feishu-session', X.appId, start.messageId);
    const opening = await openingOf(sessionId);
    const words = 'I made the group “Release watch” for this session. Mention the bot there to continue. Only you can give it work; to let others, send "@bot connect" in the group.';
    await runTurn(sessionId, opening.id, 'The group is there.', async () => {
      for (const name of ['Release watch', 'Another name']) {
        const answer = await ask(sessionId, name);
        assert.deepEqual([answer.status, answer.json], [200, { ok: true, platform: 'FEISHU', group: { name: 'Release watch', state: 'READY' }, message: words }], answer.text);
      }
    });
    assert.equal(fake.chatsMade.length, groups + 1);
    const { chatId, ownerId: by } = fake.chatsMade.at(-1)!;
    assert.equal(by, ALICE);
    const route = await db.feishuChatRoute.findUniqueOrThrow({ where: { appId_chatId: { appId: X.appId, chatId } } });
    assert.deepEqual([route.sessionId, route.allowedOpenIds], [sessionId, [ALICE]]);
    assert.equal(sentTo(chatId).length, 1, 'the group is told once what it follows, and nothing of the turn that made it');
    assert.equal((await sentOutbox(opening.id)).rootMessageId, start.messageId, 'the answer goes where the group was asked for');

    // What Orbit wrote goes to the group, and asks for none; nor does a session with no turn running.
    const later = await platformTurn(sessionId);
    await runTurn(sessionId, later.id, 'Released.', () => refusedIn(sessionId));
    assert.equal((await sentOutbox(later.id)).chatId, chatId);
    await refusedIn(sessionId);
    const other = await db.user.create({ data: { email: `other-${RUN}@feishu-group.invalid`, name: 'other', passwordHash: 'x', role: 'MEMBER' } });
    const theirs = await db.session.create({ data: { ownerId: other.id, creatorId: other.id, title: 'theirs', prompt: 'theirs', provider: 'claude' } });
    assert.equal((await ask(theirs.id)).status, 403);

    // A later message of the owner's: the session has its group.
    const again = await dm('Make a group for this', start.messageId);
    const turn = await db.conversationTurn.findFirstOrThrow({ where: { sessionId, clientTurnId: feishuTurnKey(X.appId, again.eventId) } });
    await runTurn(sessionId, turn.id, 'You have one.', async () => {
      const { json } = await ask(sessionId);
      assert.deepEqual(json.group, { name: 'Release watch', state: 'READY' });
      assert.match(json.message, /^This session already has the group “Release watch”\./);
    });

    // In a connected group, neither a member's words nor the owner's own ask for one, nor the owner's once somebody else's joined in.
    for (const openId of [BOB, ALICE]) {
      const m = await mention(TEAM, openId, 'Make a group for this');
      const work = feishuDerivedUuid('feishu-group-session', X.appId, m.messageId);
      await runTurn(work, (await openingOf(work)).id, 'No.', () => refusedIn(work));
    }
    const mixed = await dm('Look into it');
    const mixedId = feishuDerivedUuid('feishu-session', X.appId, mixed.messageId);
    const first = await openingOf(mixedId);
    await runTurn(mixedId, first.id, 'No.', async () => {
      const steer = await db.conversationTurn.create({
        data: { sessionId: mixedId, seq: first.seq + 1, clientTurnId: `feishu:${randomUUID()}`, kind: 'steer', status: 'ANSWERED', content: 'Make a group', externalSenderSource: 'FEISHU', externalSenderId: BOB },
      });
      await refusedIn(mixedId);
      await db.conversationTurn.delete({ where: { id: steer.id } });
      // Nor the words of an owner the bot has no more.
      await db.feishuApp.update({ where: { appId: X.appId }, data: { ownerOpenId: BOB } });
      await refusedIn(mixedId);
      await db.feishuApp.update({ where: { appId: X.appId }, data: { ownerOpenId: ALICE } });
    });
    assert.equal(fake.chatsMade.length, groups + 1);
  });

  await t.test('(17) a refusal of Feishu\'s is told in its words; no answer is asked for again, then said to be unknown', async () => {
    const { root } = made!;
    const groups = fake.chatsMade.length;
    const asks = () => fake.requests.filter((r) => r.method === 'POST' && r.path === '/open-apis/im/v1/chats');
    fake.route('POST', '/open-apis/im/v1/chats', () => ({ status: 400, body: { code: 99991672, msg: 'Access denied' } }));
    assert.deepEqual((await dm('/group', root)).words,
      ['No group was made. Feishu said: Access denied (99991672). Check that the app has the permission im:chat:create and that a version with it is published.']);
    fake.route('POST', '/open-apis/im/v1/chats', () => ({ status: 500, body: { code: 500, msg: 'internal error' } }));
    const before = asks().length;
    assert.match((await dm('/group', root)).words[0]!, /^Feishu didn't answer, so the group may or may not have been made\./);
    const tried = asks().slice(before);
    assert.equal(tried.length, 3);
    assert.equal(new Set(tried.map((r) => r.query.get('uuid'))).size, 1, 'under one uuid');
    assert.equal(fake.chatsMade.length, groups);
    assert.equal(await db.feishuChatRoute.count({ where: { appId: X.appId, sessionId: made!.sessionId } }), 0);
  });

  // ── a group switched to a session (docs/feishu-bot-design.md §8.6) ────────────────────────────────────────────────
  await t.test('(18) @bot /switch <link> has a connected group follow that session, once, and only the owner may instruct it', async () => {
    const chatId = `oc_switch_${RUN}`;
    const other = `oc_switch_other_${RUN}`;
    for (const chat of [chatId, other]) {
      await db.feishuChatRoute.create({
        data: { ownerId, appId: X.appId, chatId: chat, chatName: chat, workspaceId: team.id, permissionMode: ROUTE_MODE, allowedOpenIds: [], maxConcurrentSessions: 5, sessionsPerDay: 50, enabled: true, confirmedAt: new Date() },
      });
    }
    const row = () => db.feishuChatRoute.findUniqueOrThrow({ where: { appId_chatId: { appId: X.appId, chatId } } });
    const link = (id: string) => `https://orbit.example/sessions/${uuidToBase62(id)}`;
    const target = feishuDerivedUuid('feishu-session', X.appId, (await dm('Switch to me')).messageId);
    await db.session.update({ where: { id: target }, data: { title: 'Long work' } });
    const sessions = await sessionCount();
    const before = await row();

    for (const [by, words, answer] of [
      [BOB, `/switch ${link(target)}`, "Nothing was switched: only the bot's owner, or an admin of its team, can switch what this group follows."],
      [ALICE, '/switch', "Nothing was switched. Write the session's link after /switch. You can copy it from the session's page."],
      [ALICE, `/switch ${link(randomUUID())}`, "Nothing was switched: I can't find the session this link is for."],
    ] as const) {
      const m = await mention(chatId, by, words);
      assert.deepEqual(textsTo(m.messageId), [answer]);
      assert.doesNotMatch(answer, /orbit|https?:/i, 'a group is told nothing of Orbit');
    }
    await db.session.update({ where: { id: target }, data: { deletedAt: new Date() } });
    assert.match(textsTo((await mention(chatId, ALICE, `/switch ${link(target)}`)).messageId)[0]!, /^Nothing was switched: I can't find/);
    await db.session.update({ where: { id: target }, data: { deletedAt: null } });
    assert.deepEqual(await row(), before);

    const asked = await mention(chatId, ALICE, `/switch ${link(target)}`);
    const after = await row();
    assert.deepEqual([after.id, after.sessionId, after.workspaceId, after.allowedOpenIds, after.enabled], [before.id, target, personal.id, [ALICE], true]);
    const [announcement, ...more] = sentTo(chatId);
    assert.equal(more.length, 0);
    assert.equal(JSON.parse(bodyOf(announcement!).content).text,
      'Long work\n\nThis group now follows this work. Mention the bot to continue it. Only the person who switched it can give it work; to let others, they send "@bot connect" here.');
    const activity = (await feishuActivity()).at(-1)!;
    assert.deepEqual([activity.type, activity.payload], ['feishu.group.switched', { sessionId: target, chatId, appId: X.appId, openId: ALICE, messageId: asked.messageId }]);
    const recorded = (await feishuActivity()).length;
    await again(asked.eventId);
    assert.deepEqual([sentTo(chatId).length, textsTo(asked.messageId).length, (await feishuActivity()).length], [1, 0, recorded], 'handled twice, one switch');
    assert.deepEqual(textsTo((await mention(chatId, ALICE, `/switch ${link(target)}`)).messageId), ['This group now follows this work. Mention the bot to continue it.']);
    assert.deepEqual(textsTo((await mention(other, ALICE, `/switch ${link(target)}`)).messageId), ['Nothing was switched: another group already follows that session.']);

    // What the session says next goes to the group, and a mention there is a turn of it; others are refused.
    const { prompt } = await db.session.findUniqueOrThrow({ where: { id: target } });
    const opening = await db.conversationTurn.findFirst({ where: { sessionId: target, clientTurnId: `initial-${target}` } })
      ?? await db.conversationTurn.create({ data: { sessionId: target, seq: 1, clientTurnId: `initial-${target}`, kind: 'message', status: 'PENDING', content: prompt } });
    await runTurn(target, opening.id, 'First answer.');
    const sent = await sentOutbox(opening.id);
    assert.deepEqual([sent.chatId, sent.rootMessageId], [chatId, announcement!.answeredWith]);
    const m = await mention(chatId, ALICE, 'Go on');
    const turn = await db.conversationTurn.findFirstOrThrow({ where: { sessionId: target, clientTurnId: feishuTurnKey(X.appId, m.eventId) } });
    assert.equal(turn.content, 'Go on');
    await runTurn(target, turn.id, 'Went on.');
    await sentOutbox(turn.id);
    assert.deepEqual(textsTo((await mention(chatId, BOB, 'Me too')).messageId), [NOT_ALLOWED]);
    assert.equal(await sessionCount(), sessions, 'nothing starts there');
    assert.equal(await db.conversationTurn.count({ where: { content: { startsWith: '/switch' } } }), 0);

    // Switched on to another: the first one's later answers stay out of the group.
    const next = feishuDerivedUuid('feishu-session', X.appId, (await dm('And to me')).messageId);
    await mention(chatId, ALICE, `/switch ${link(next)}`);
    assert.equal((await row()).sessionId, next);
    const seqs = await db.conversationTurn.findFirstOrThrow({ where: { sessionId: target }, orderBy: { seq: 'desc' } });
    const late = await db.conversationTurn.create({ data: { sessionId: target, seq: seqs.seq + 1, clientTurnId: randomUUID(), kind: 'message', status: 'PENDING', content: 'From Orbit' } });
    await runTurn(target, late.id, 'Not for this group.');
    const given = await until('the reply given up', async () => {
      const found = await db.feishuOutbox.findUnique({ where: { turnId: late.id } });
      return found?.status === 'GAVE_UP' ? found : null;
    });
    assert.equal(given.lastError, 'The group no longer follows this session');
  });

  // ── a group's switch (docs/feishu-bot-design.md §8.7) ─────────────────────────────────────────────────────────────
  await t.test('(19) @bot /off stops one group and its work; /on brings it back as it was', async () => {
    const OFF = `The bot is now off in this group, and the work it was doing here was stopped. To switch it back on, send "@${X.botName} /on".`;
    const ON = 'The bot is on in this group, with the same settings as before.';
    const NOT_OWNER = "Nothing was changed: only the bot's owner, or an admin of its team, can switch the bot off or on in this group.";
    const IS_OFF = "The bot is switched off in this group, so nothing was started. Ask the bot's owner to switch it back on.";
    const NOT_CONNECTED = `This group isn't connected, so nothing was started. The bot's owner can connect it by sending "@${X.botName} connect" here.`;
    const chatId = `oc_power_${RUN}`;
    const other = `oc_power_other_${RUN}`;
    for (const chat of [chatId, other]) {
      await db.feishuChatRoute.create({
        data: { ownerId, appId: X.appId, chatId: chat, chatName: chat, workspaceId: team.id, permissionMode: ROUTE_MODE, allowedOpenIds: [], maxConcurrentSessions: 5, sessionsPerDay: 50, enabled: true, confirmedAt: new Date() },
      });
    }
    const row = async (chat = chatId) => without(await db.feishuChatRoute.findUniqueOrThrow({ where: { appId_chatId: { appId: X.appId, chatId: chat } } }) as unknown as Row, 'updatedAt');
    const says = async (words: string, answer: string, by = ALICE, chat = chatId, topic?: { root: string }) => {
      const m = await mention(chat, by, words, topic);
      assert.deepEqual(textsTo(m.messageId), [answer]);
      assert.doesNotMatch(answer.replaceAll(X.botName, ''), /orbit|https?:/i);
      return m;
    };
    const starts = async (words: string) => {
      const m = await mention(chatId, BOB, words);
      return { ...m, sessionId: feishuDerivedUuid('feishu-group-session', X.appId, m.messageId) };
    };
    const state = async (id: string) => (await db.session.findUniqueOrThrow({ where: { id } })).turnState;
    const stops = (id: string) => db.conversationTurn.count({ where: { sessionId: id, kind: 'interrupt' } });
    /** Its last turn, the prompt's if it has none yet, is running. */
    const runs = async (id: string) => {
      const turn = await db.conversationTurn.findFirst({ where: { sessionId: id, kind: 'message' }, orderBy: { seq: 'desc' } })
        ?? await db.conversationTurn.create({ data: { sessionId: id, seq: 1, clientTurnId: `initial-${id}`, kind: 'message', status: 'PENDING', content: 'Go' } });
      await claim(id, turn.id);
    };
    const link = (id: string) => `/switch https://orbit.example/sessions/${uuidToBase62(id)}`;
    const before = await row();

    for (const words of ['/off', '/on']) await says(words, NOT_OWNER, BOB);
    assert.deepEqual(await row(), before);

    // A turn running, a turn queued, a retry armed. Sent inside a topic too, it is the group's.
    const [running, queued, armed] = [await starts('Run it'), await starts('Then this'), await starts('Retry it')];
    await runs(running.sessionId);
    await sql.query(`UPDATE session SET turn_state = NULL, started_at = now(), num_turns = 1, retry_at = now() + interval '1 hour' WHERE id = $1`, [armed.sessionId]);
    const elsewhere = feishuDerivedUuid('feishu-session', X.appId, (await dm('My own work')).messageId);
    const off = await says('/OFF', OFF, ALICE, chatId, { root: running.messageId });
    assert.deepEqual(await row(), { ...before, enabled: false, disabledReason: 'OWNER' });
    assert.deepEqual([await stops(running.sessionId), await state(queued.sessionId), await state(elsewhere)], [1, null, 'QUEUED']);
    assert.equal((await db.session.findUniqueOrThrow({ where: { id: armed.sessionId } })).retryAt, null);
    const activity = (await feishuActivity()).at(-1)!;
    assert.deepEqual([activity.type, activity.payload], ['feishu.group.off', { chatId, appId: X.appId, openId: ALICE, messageId: off.messageId }]);
    const sessions = await sessionCount();
    await says('Anything?', IS_OFF, BOB);
    await says('And here?', IS_OFF, BOB, chatId, { root: running.messageId });
    assert.equal(await sessionCount(), sessions);

    // On again. The `/off` handled once more, and one sent before the `/on` that arrives only now, change nothing.
    await says('/on', ON);
    assert.deepEqual(await row(), before);
    await again(off.eventId);
    assert.deepEqual([await row(), textsTo(off.messageId).length, await stops(running.sessionId)], [before, 1, 1]);
    const late = await mention(chatId, ALICE, '/off', undefined, undefined, Date.now() - 60_000);
    assert.deepEqual([await row(), textsTo(late.messageId)], [before, []]);

    // Switched off between the routing of a message and its turn or session: neither is left to run.
    const lockedOff = async (lock: string, id: string, words: string, topic?: { root: string }) => {
      await sql.query('BEGIN');
      await sql.query(lock, [id]);
      const asked = mention(chatId, BOB, words, topic);
      // The message has read the group as it was, still on, and now waits for this transaction.
      await until('the message waiting', async () => (await db.$queryRaw<unknown[]>`SELECT 1 FROM pg_locks WHERE NOT granted`).length);
      await sql.query(`UPDATE feishu_chat_route SET enabled = false, disabled_reason = 'OWNER' WHERE app_id = $1 AND chat_id = $2`, [X.appId, chatId]);
      await sql.query('COMMIT');
      const m = await asked;
      assert.deepEqual(textsTo(m.messageId), [IS_OFF]);
      await sql.query(`UPDATE feishu_chat_route SET enabled = true, disabled_reason = NULL WHERE app_id = $1 AND chat_id = $2`, [X.appId, chatId]);
      return m;
    };
    await lockedOff('SELECT 1 FROM feishu_chat_route WHERE id = $1 FOR UPDATE', before.id as string, 'A turn too late', { root: armed.messageId });
    assert.equal(await db.conversationTurn.count({ where: { sessionId: armed.sessionId, content: 'A turn too late' } }), 0);
    const made = await lockedOff('SELECT 1 FROM workspace WHERE id = $1 FOR UPDATE', team.id, 'A session too late');
    assert.notEqual(await state(feishuDerivedUuid('feishu-group-session', X.appId, made.messageId)), 'QUEUED');

    // A group that follows a session: that one is stopped, and not the one it followed before.
    const dms = [await dm('Followed before'), await dm('Followed now')].map((m) => feishuDerivedUuid('feishu-session', X.appId, m.messageId));
    for (const id of dms) {
      await mention(chatId, ALICE, link(id));
      assert.equal((await row()).sessionId, id);
      await mention(chatId, ALICE, 'Go on');
      await runs(id);
    }
    await says('/off', OFF);
    assert.deepEqual([await stops(dms[1]!), await stops(dms[0]!), await state(dms[0]!)], [1, 0, 'IN_FLIGHT']);

    // Followed by another group since, it is not switched on beside it; taken out of the group, it is connected again.
    await mention(other, ALICE, link(dms[1]!));
    assert.equal((await row(other)).sessionId, dms[1]);
    await says('/on', 'Nothing was switched on: another group already follows the same session.');
    assert.equal((await row()).enabled, false);
    await says('/off', OFF, ALICE, other);
    await says('/on', ON);
    await db.feishuChatRoute.updateMany({ where: { appId: X.appId, chatId }, data: { enabled: false, disabledReason: 'BOT_REMOVED' } });
    await says('/on', NOT_CONNECTED);
    assert.equal((await row()).enabled, false);

    // The owner's own chat has no switch.
    assert.deepEqual(textsTo((await dm('/off')).messageId), ['Nothing was changed. /off and /on work in a group: send them there, with an @mention of the bot.']);
    await sql.query(`UPDATE session SET turn_state = NULL WHERE owner_id = $1`, [ownerId]);
  });
});
