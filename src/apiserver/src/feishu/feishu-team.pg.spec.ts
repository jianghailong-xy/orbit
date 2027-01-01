/**
 * A team's Feishu app (docs/team-design.md §8.2): an open_id is mapped to a member before anything is done for it, and
 * one that maps to nobody is refused. Against a real PostgreSQL that `scripts/run-pg-spec.sh` migrates from empty, the
 * production apiserver (`build/main.js`), and the fake open platform its long connection reaches
 * (feishu/test-support/fake-open-platform.ts); every event is pushed down that connection as Feishu would push it. What
 * it is held to:
 *
 *   (1) each member connects their own Feishu account: the code one of them generated makes whoever sends it that
 *       member, and nobody becomes the app's owner; each is shown only their own identity; a VIEWER gets no code;
 *   (2) an open_id that maps to nobody is refused — a direct message, a reply, a mention in a group, `connect`, a click
 *       on an approval card and on the workspace picker — and nothing is written;
 *   (3) a mapped open_id acts as that member: the approval is recorded as decided by them, the Activity row is theirs;
 *       a card that was sent to one member is not another's to answer;
 *   (4) the default workspace chosen in Feishu is the member's own, and the app's stays the admins';
 *   (5) a session a member starts is asked for by them and answers to them, and their reply is theirs; another member's
 *       private session is not there for them, in a reply, a click or `status`, and is once it is shared;
 *  (5a) a session made private takes its content off the card another member was sent for it, without a click;
 *  (5c) `status` tells a member of each card they answer in a session hidden from them, by what is asked and who asks, as
 *       its alert does, with nothing of the session; once it is shared, by the session;
 *  (5b) the message held while a member chooses a default workspace starts as theirs, with its file, and only on their own
 *       click; a file they reply with and a thread they start on the bot's own message are turns of theirs; a thread does
 *       not go on with a session they no longer see;
 *   (6) `connect` in a group is an ADMIN's, and its ticket works only for the admin who asked; the group takes requests
 *       from the members its list names, a file with one and a reply in its topic being theirs;
 *   (7) someone removed from the team, or made a VIEWER, is nobody from their next message on, and their code is dead;
 *   (8) disconnecting, from Settings or from Feishu, disconnects one member and leaves the others;
 *   (9) the bot cannot be opened to people outside the team.
 *
 *   bash scripts/run-pg-spec.sh src/apiserver/src/feishu/feishu-team.pg.spec.ts
 */
import assert from 'node:assert/strict';
import { randomBytes, randomUUID } from 'node:crypto';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { setTimeout as sleep } from 'node:timers/promises';

import { JwtService } from '@nestjs/jwt';
import { uuidToBase62 } from '@orbit/shared';
import { type AccountRole, type PrismaClient, RunnerStatus, SessionDispatchOrigin } from '@prisma/client';
import { Client } from 'pg';

import { call, startApiserver, type Apiserver } from '../auth/pat-test-apiserver';
import { WRITE_TRAP } from '../auth/tenant-isolation-fixtures';
import { hashPassword } from '../common/crypto.util';
import { prismaClientFor } from '../prisma/prisma-client';
import { assertCoordinatorPgUrlIsIsolated, verifyCoordinatorPgIdentity } from '../projects/coordinator-pg-test-safety';
import { encryptSecret } from '../providers/provider-crypto';
import { FEISHU_TEST_OPEN_PLATFORM_ENV } from './feishu-open-platform';
import { FakeOpenPlatform, type FakeConnection } from './test-support/fake-open-platform';

const URL_ = process.env.COORDINATOR_PG_URL;
process.env.PROVIDER_SECRET_KEY = `feishu-team-${randomUUID()}`;
const RUN = randomBytes(4).toString('hex');
const JWT_SECRET = `feishu-team-${randomUUID()}`;
const X = { platform: 'FEISHU' as const, appId: `cli_${randomBytes(8).toString('hex')}`, appSecret: `secret-${randomUUID()}`, botName: 'Harbor bot' };
const GROUP = `oc_harbor_${RUN}`;
const STRANGER = 'ou_nobody';

/**
 * The words the bot answers with, spelled out here so the spec pins the words themselves. Nobody here chose a language, so
 * a FEISHU app answers in Chinese (feishu-locale.ts); the replies only a team gets are written in English alone.
 */
const UNMAPPED = "This bot doesn't know who you are, so nothing was done. Ask whoever runs it how to connect your Feishu account.";
const UNMAPPED_CARD = "Your Feishu account isn't connected to this bot, so this card was not answered.";
const CONNECTED = "Your Feishu account is connected. What you send this bot is done as you, in your team's Orbit account.";

type Json = Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any
/** A message of another kind than text. */
type Sent = { type: string; content: Json };

async function until<T>(what: string, probe: () => Promise<T> | T, ms = 30_000): Promise<NonNullable<T>> {
  const deadline = Date.now() + ms;
  for (;;) {
    const value = await probe();
    if (value) return value as NonNullable<T>;
    if (Date.now() > deadline) assert.fail(`timed out waiting for ${what}`);
    await sleep(50);
  }
}

test('Feishu in a team: an open_id acts as the member it maps to, and as nobody when it maps to none', {
  skip: !URL_, concurrency: 1, timeout: 300_000,
}, async (t) => {
  const url = URL_!;
  assertCoordinatorPgUrlIsIsolated(url);
  const sql = new Client({ connectionString: url, connectionTimeoutMillis: 5_000 });
  await sql.connect();
  const db: PrismaClient = prismaClientFor(url);
  const fake = new FakeOpenPlatform();
  const filesDir = await mkdtemp(path.join(tmpdir(), 'feishu-team-'));
  let server: Apiserver | undefined;
  t.after(async () => {
    await server?.stop();
    await fake.stop();
    await rm(filesDir, { recursive: true, force: true });
    await db.$disconnect().catch(() => undefined);
    await sql.end().catch(() => undefined);
  });
  await verifyCoordinatorPgIdentity(sql);
  fake.addApp(X);
  fake.chats.set(GROUP, { name: 'Harbor', external: false });
  const fakeUrl = await fake.start();

  // ── the team, its members, its app, a runner and two workspaces ───────────────────────────────────────────────────
  const teamId = randomUUID();
  await db.account.create({ data: { id: teamId, kind: 'TEAM', plan: 'TEAM', name: 'Harbor', slug: `harbor-${RUN}` } });
  const jwt = new JwtService({ secret: JWT_SECRET });
  const member = async (name: string, role: AccountRole) => {
    const id = randomUUID();
    const email = `${name}-${RUN}@feishu-team.invalid`;
    await db.user.create({ data: { id, email, name, passwordHash: hashPassword(`password-${RUN}`), role: 'MEMBER' } });
    await db.accountMember.create({ data: { accountId: teamId, userId: id, role } });
    return { id, openId: `ou_${name}`, bearer: await jwt.signAsync({ sub: id, email }) };
  };
  const olive = await member('olive', 'OWNER');
  const adam = await member('adam', 'ADMIN');
  const mina = await member('mina', 'MEMBER');
  const max = await member('max', 'MEMBER');
  const vera = await member('vera', 'VIEWER');
  type Member = typeof olive;
  await db.feishuApp.create({
    data: { ownerId: teamId, platform: X.platform, appId: X.appId, appSecretEnc: encryptSecret(X.appSecret), botName: X.botName, alertsInFeishu: true },
  });
  const runnerId = randomUUID();
  await db.runner.create({
    data: {
      id: runnerId, ownerId: teamId, name: 'team runner', tokenHash: `feishu-team-${runnerId}`, status: RunnerStatus.ONLINE,
      capabilities: [], capabilitiesReportedAt: new Date(), lastHeartbeatAt: new Date(Date.now() + 2 * 3_600_000),
    },
  });
  const workspace = (name: string) => db.workspace.create({ data: { ownerId: teamId, runnerId, name, enabled: true } });
  const main = await workspace(`main ${RUN}`);
  const docs = await workspace(`docs ${RUN}`);

  server = await startApiserver(url, JWT_SECRET, { [FEISHU_TEST_OPEN_PLATFORM_ENV]: fakeUrl, ORBIT_DRIVE_DIR: filesDir });
  const connection: FakeConnection = await until('the app connected', () => fake.openConnections(X.appId)[0]).catch((error) => {
    throw new Error(`${(error as Error).message}; the apiserver said:\n${server!.output().slice(-4000)}`);
  });
  const api = (who: Member, method: string, path: string, body?: unknown) =>
    call(server!, method, `/api${path}`, who.bearer, body, { 'x-orbit-account': teamId });
  const settings = async (who: Member): Promise<Json> => {
    const reply = await api(who, 'GET', '/integrations/feishu');
    assert.equal(reply.status, 200, reply.text);
    return reply.json.app;
  };

  // ── what Feishu pushes ────────────────────────────────────────────────────────────────────────────────────────────
  let seq = 0;
  const push = async (type: string, event: Json, name: string) => {
    const eventId = `ev-team-${name}-${RUN}-${++seq}`;
    const ack = await fake.push(connection, {
      schema: '2.0', header: { event_id: eventId, event_type: type, app_id: X.appId, create_time: String(Date.now()), token: '' }, event,
    });
    assert.equal(ack.code, 200);
    await until(`${eventId} processed`, async () => (await sql.query(
      `SELECT 1 FROM feishu_inbound_event WHERE app_id = $1 AND event_id = $2 AND processed_at IS NOT NULL`, [X.appId, eventId],
    )).rowCount).catch((error) => { throw new Error(`${(error as Error).message}; the apiserver said:\n${server!.output().slice(-4000)}`); });
    return ack.data as Json;
  };
  const p2p = (openId: string) => `oc_p2p_${openId}`;
  /** One message, text unless its kind is given; answers with the texts and cards the bot replied to it. */
  const say = async (openId: string, text: string | Sent, where: { group?: boolean; root?: string } = {}) => {
    const messageId = await tell(openId, text, where);
    await until(`a reply to "${JSON.stringify(text)}"`, () => repliesTo(messageId).length > 0);
    return { messageId, replies: repliesTo(messageId) };
  };
  const tell = async (openId: string, text: string | Sent, { group = false, root }: { group?: boolean; root?: string } = {}) => {
    const messageId = `om_${RUN}_${++seq}`;
    await push('im.message.receive_v1', {
      sender: { sender_id: { open_id: openId }, sender_type: 'user' },
      message: {
        message_id: messageId, chat_id: group ? GROUP : p2p(openId), chat_type: group ? 'group' : 'p2p',
        message_type: typeof text === 'string' ? 'text' : text.type,
        ...(root ? { root_id: root, parent_id: root } : {}),
        content: JSON.stringify(typeof text !== 'string' ? text.content : { text: group ? `@_user_1 ${text}` : text }),
      },
    }, 'say');
    return messageId;
  };
  const repliesTo = (messageId: string) => fake.messages.filter((m) => m.path === `/open-apis/im/v1/messages/${messageId}/reply`)
    .map((m) => JSON.parse((m.body as { content: string }).content) as Json);
  /** The id Feishu gave the bot's own message starting with `words`, sent in answer to `messageId`. */
  const botMessage = (messageId: string, words: string) => fake.requestsTo(`/open-apis/im/v1/messages/${messageId}/reply`)
    .find((m) => JSON.parse((m.body as { content: string }).content).text?.startsWith(words))!.answeredWith!;
  const textOf = (said: { replies: Json[] }) => said.replies.map((r) => r.text);
  const click = (openId: string, messageId: string, value: Json) => push('card.action.trigger', {
    operator: { open_id: openId }, token: fake.cardToken(), action: { tag: 'button', value },
    context: { open_message_id: messageId, open_chat_id: p2p(openId) },
  }, 'click');
  const codeOf = async (who: Member): Promise<string> => {
    const reply = await api(who, 'POST', '/integrations/feishu/connect-codes');
    assert.equal(reply.status, 201, reply.text);
    return reply.json.code;
  };
  const connect = async (who: Member) => assert.deepEqual(textOf(await say(who.openId, await codeOf(who))), [CONNECTED]);
  const mapping = async () => Object.fromEntries((await db.feishuMember.findMany({ where: { appId: X.appId } })).map((m) => [m.openId, m.userId]));

  /** A running session of the team that asks for a permission, and the card `to` was sent about it. */
  const asking = async (to: Member) => {
    const session = await db.session.create({
      data: {
        ownerId: teamId, creatorId: to.id, requestedById: to.id, responsibleId: to.id, workspaceId: main.id, assignedRunnerId: runnerId, title: 'Deploy the docs', prompt: 'the work',
        provider: 'claude', turnState: 'IN_FLIGHT', engineTurnActive: true, dispatchOrigin: SessionDispatchOrigin.USER, startedAt: new Date(),
        runtimeSessionId: randomUUID(),
      },
    });
    const approval = await db.approval.create({ data: { sessionId: session.id, toolName: 'Bash', input: { command: 'ls' } } });
    const messageId = `om_card_${RUN}_${++seq}`;
    await db.feishuMessage.create({
      data: {
        ownerId: teamId, appId: X.appId, collapseKey: `approval-${approval.id}:${to.id}`, kind: 'approval', receiveId: to.openId, chatId: p2p(to.openId),
        messageId, sessionId: session.id, approvalId: approval.id, status: 'SENT', sentAt: new Date(), renderedRevision: 1,
        alert: { kind: 'approval', sessionTitle: 'Deploy the docs', approvals: [{ id: approval.id, toolName: 'Bash', input: { command: 'ls' } }] },
      },
    });
    return { sessionId: session.id, approvalId: approval.id, messageId, allow: { action: 'approval.allow', approvalId: approval.id } };
  };
  const decisionOf = (id: string) => db.approval.findUniqueOrThrow({ where: { id }, select: { status: true, decidedById: true, decidedFeishuOpenId: true } });
  const PENDING = { status: 'PENDING', decidedById: null, decidedFeishuOpenId: null };

  // ── the write trap: what a refused event left behind, beyond the inbox's own record of it ─────────────────────────
  await sql.query(WRITE_TRAP);
  const writesOf = async (act: () => Promise<unknown>): Promise<string[]> => {
    const at = (await sql.query(`SELECT coalesce(max("seq"), 0)::text AS seq FROM "tenant_census_write"`)).rows[0].seq;
    await act();
    return (await sql.query(
      `SELECT DISTINCT tbl || ' ' || op AS what FROM "tenant_census_write" WHERE "seq" > $1
         AND tbl NOT IN ('feishu_inbound_event', 'feishu_link', 'feishu_app')`, [at],
    )).rows.map((r) => r.what);
  };

  await t.test('(1) each member connects their own account, and nobody becomes the app\'s owner', async () => {
    await connect(mina);
    await connect(adam);
    await connect(max);
    assert.deepEqual(await mapping(), { [mina.openId]: mina.id, [adam.openId]: adam.id, [max.openId]: max.id });
    assert.equal((await db.feishuApp.findUniqueOrThrow({ where: { appId: X.appId } })).ownerOpenId, null);
    assert.equal((await settings(mina)).ownerOpenId, mina.openId, 'their own');
    assert.equal((await settings(olive)).ownerOpenId, null, "nobody else's");
    assert.equal((await api(vera, 'POST', '/integrations/feishu/connect-codes')).json.code, 'TEAM_ROLE_REQUIRED');
    const sent = await api(mina, 'POST', '/integrations/feishu/test');
    assert.equal(sent.status, 200, sent.text);
    assert.equal((fake.messages.at(-1)!.body as { receive_id: string }).receive_id, mina.openId, 'the test message goes to who asked for it');
    assert.equal((await api(olive, 'POST', '/integrations/feishu/test')).status, 409);
  });

  await t.test('(2) an open_id that maps to nobody is refused, and nothing is written', async () => {
    const asked = await asking(mina);
    assert.deepEqual(await writesOf(async () => {
      assert.deepEqual(textOf(await say(STRANGER, 'Fix the export bug')), [UNMAPPED]);
      assert.deepEqual(textOf(await say(STRANGER, 'status')), [UNMAPPED]);
      assert.deepEqual(textOf(await say(STRANGER, 'and this too', { root: asked.messageId })), [UNMAPPED]);
      assert.deepEqual(textOf(await say(STRANGER, 'Fix it', { group: true })), [UNMAPPED]);
      assert.deepEqual(textOf(await say(STRANGER, 'connect', { group: true })), [UNMAPPED]);
      const refused = { toast: { type: 'error', content: UNMAPPED_CARD } };
      assert.deepEqual(await click(STRANGER, asked.messageId, asked.allow), refused);
      assert.deepEqual(await click('', asked.messageId, asked.allow), refused);
      assert.deepEqual(await click(STRANGER, asked.messageId, { kind: 'default-workspace', workspaceId: docs.id }), refused);
    }), []);
    assert.deepEqual(await decisionOf(asked.approvalId), PENDING);
    assert.equal(await db.session.count({ where: { ownerId: teamId } }), 1, 'no session was started');
  });

  await t.test('(3) a mapped open_id acts as that member, on the cards sent to them', async () => {
    const asked = await asking(mina);
    const others = await click(max.openId, asked.messageId, asked.allow);
    assert.deepEqual(others, { toast: { type: 'error', content: 'This card was sent to someone else, so it was not answered.' } });
    assert.deepEqual(await decisionOf(asked.approvalId), PENDING);

    const own = await click(mina.openId, asked.messageId, asked.allow);
    assert.deepEqual(own.toast, { type: 'success', content: '已允许。' });
    assert.equal(own.card?.type, 'raw', 'the card is drawn as its outcome');
    assert.deepEqual(await decisionOf(asked.approvalId), { status: 'ALLOWED', decidedById: mina.id, decidedFeishuOpenId: mina.openId });
    const activity = await db.activity.findMany({ where: { type: 'feishu.approval.decided' } });
    assert.deepEqual(activity.map((a) => a.actorId), [mina.id]);
  });

  await t.test('(4) the default workspace chosen in Feishu is the member\'s own', async () => {
    const [picker] = (await say(mina.openId, 'Fix the export bug')).replies;
    assert.match(JSON.stringify(picker), new RegExp(docs.name), 'no default yet: the team\'s workspaces to choose from');
    await click(mina.openId, 'om_picker', { kind: 'default-workspace', workspaceId: docs.id });
    assert.equal((await db.feishuMember.findFirstOrThrow({ where: { userId: mina.id } })).defaultWorkspaceId, docs.id);
    assert.equal((await db.feishuMember.findFirstOrThrow({ where: { userId: max.id } })).defaultWorkspaceId, null);
    assert.equal((await db.feishuApp.findUniqueOrThrow({ where: { appId: X.appId } })).defaultWorkspaceId, null);
  });

  await t.test('(5) a member starts and goes on with their own work, and reaches no other member\'s private session', async () => {
    const started = await say(mina.openId, 'Fix the export bug');
    assert.match(textOf(started)[0], /^已启动 · /);
    const own = await db.session.findFirstOrThrow({ where: { ownerId: teamId, workspaceId: docs.id } });
    assert.deepEqual([own.requestedById, own.responsibleId, own.visibility], [mina.id, mina.id, 'PRIVATE']);
    const messagesIn = async (sessionId: string) => (await db.conversationTurn.findMany({ where: { sessionId, content: { not: null } }, orderBy: { seq: 'asc' } }))
      .map((turn) => [turn.content, turn.sentById]);
    const reply = async (root: string) => repliesTo(await tell(mina.openId, 'And the import one', { root })).map((said) => said.text);
    assert.deepEqual(await reply(started.messageId), []);
    assert.deepEqual(await messagesIn(own.id), [['Fix the export bug', mina.id], ['And the import one', mina.id]]);

    // Max's, on a card that reached Mina while it was shared, and in a chain of Mina's own chat.
    const theirs = await asking(max);
    await db.session.update({ where: { id: theirs.sessionId }, data: { title: 'Rotate the keys' } });
    await db.feishuMessage.updateMany({ where: { messageId: theirs.messageId }, data: { receiveId: mina.openId, chatId: p2p(mina.openId) } });
    assert.match((await reply(theirs.messageId))[0], /^此消息未关联到任何 Orbit 会话/);
    assert.deepEqual(await messagesIn(theirs.sessionId), []);
    // A click on it says what one on an answered approval says, in the reader's language, or the words would tell them apart.
    const answered = await asking(mina);
    await db.approval.update({ where: { id: answered.approvalId }, data: { status: 'ALLOWED', decidedById: mina.id } });
    for (const [uiLanguage, content] of [['zh-Hans', '已在 Orbit 中处理。'], ['en', 'Already answered in Orbit.']]) {
      await db.user.update({ where: { id: mina.id }, data: { preferences: { uiLanguage } } });
      const hidden = await click(mina.openId, theirs.messageId, theirs.allow);
      assert.deepEqual(hidden.toast, { type: 'info', content }, `a hidden session, ${uiLanguage}`);
      // Its card is drawn again with nothing of the session on it (push/feishu-card-hidden.pg.spec.ts says what it does hold).
      assert.equal(hidden.card?.type, 'raw');
      assert.doesNotMatch(JSON.stringify(hidden.card), /Deploy the docs|Rotate the keys|Bash|"ls"|"button"|approval\.allow|\/sessions\//);
      assert.deepEqual((await click(mina.openId, answered.messageId, answered.allow)).toast, hidden.toast, `an answered one, ${uiLanguage}`);
    }
    await db.user.update({ where: { id: mina.id }, data: { preferences: {} } });
    assert.deepEqual(await decisionOf(theirs.approvalId), PENDING);
    assert.doesNotMatch(JSON.stringify((await say(mina.openId, 'status')).replies), /Rotate the keys/);

    await db.session.update({ where: { id: theirs.sessionId }, data: { visibility: 'TEAM' } });
    assert.doesNotMatch(JSON.stringify((await say(mina.openId, 'status')).replies), /Rotate the keys/, 'shared, and still waiting on Max');
    assert.match(JSON.stringify((await say(max.openId, 'status')).replies), /Rotate the keys/);
    assert.deepEqual(await reply(theirs.messageId), []);
    assert.deepEqual((await messagesIn(theirs.sessionId)).at(-1), ['And the import one', mina.id]);
  });

  await t.test('(5a) making a session private draws the card another member was sent for it bare, without a click', async () => {
    // Mina's turn is running in Max's shared session, so its permission prompt waits on Mina.
    const asked = await asking(max);
    const turn = await db.conversationTurn.create({
      data: { sessionId: asked.sessionId, seq: 1, clientTurnId: randomUUID(), content: 'go on', sentById: mina.id, status: 'IN_FLIGHT', deliveredAt: new Date(), leaseDeadlineAt: new Date(Date.now() + 3_600_000) },
    });
    await db.approval.update({ where: { id: asked.approvalId }, data: { turnId: turn.id } });
    await db.session.update({ where: { id: asked.sessionId }, data: { visibility: 'TEAM' } });
    await db.feishuMessage.updateMany({ where: { messageId: asked.messageId }, data: { receiveId: mina.openId, chatId: p2p(mina.openId) } });
    const drawn = () => fake.messages.filter((m) => m.method === 'PATCH' && m.path === `/open-apis/im/v1/messages/${asked.messageId}`)
      .map((m) => (m.body as { content: string }).content);
    assert.deepEqual(drawn(), []);
    const made = await api(max, 'PATCH', `/account/work/session/${asked.sessionId}/visibility`, { visibility: 'PRIVATE' });
    assert.equal(made.status, 200, made.text);
    await until('the card drawn again', () => drawn().length > 0);
    assert.doesNotMatch(drawn()[0]!, /Deploy the docs|Bash|"ls"|"button"|approval\.allow|\/sessions\//);
    assert.deepEqual(await decisionOf(asked.approvalId), PENDING);
  });

  await t.test('(5c) status tells a member of the cards they answer in a session hidden from them, and nothing of the session', async () => {
    const TITLE = 'Buy the competitor';
    const COMMAND = 'wire --all';
    /** What `status` lists, each entry by its lines and where its button goes, and the heading over them. */
    const status = async (who: Member) => {
      const { replies: [card] } = await say(who.openId, 'status');
      const entries: Array<{ lines: string[]; url: string }> = [];
      let lines: string[] = [];
      for (const element of card!.body.elements as Json[]) {
        if (element.tag === 'button') entries.push({ lines: lines.splice(0), url: new URL(element.behaviors[0].default_url).pathname });
        else lines.push(element.text.content);
      }
      assert.deepEqual(lines, entries.length > 0 ? [] : ['Orbit 中目前没有等待你处理的事项。']);
      assert.equal(card!.header.title.content, entries.length > 0 ? `等待你处理 · ${entries.length}` : '暂无待办事项');
      return { entries, all: JSON.stringify(card) };
    };
    const theirs = async (sessionId: string, turnId: string | null, toolName: string) =>
      (await db.approval.create({ data: { sessionId, turnId, toolName, input: { command: COMMAND } }, select: { id: true } })).id;

    const before = { adam: (await status(adam)).entries, mina: (await status(mina)).entries };
    const { sessionId } = await asking(max);
    await db.session.update({ where: { id: sessionId }, data: { title: TITLE } });
    const turn = await db.conversationTurn.create({
      data: { sessionId, seq: 1, clientTurnId: randomUUID(), content: 'go on', sentById: mina.id, status: 'IN_FLIGHT', deliveredAt: new Date(), leaseDeadlineAt: new Date(Date.now() + 3_600_000) },
    });
    const prompt = await theirs(sessionId, turn.id, 'Bash');
    const resource = await theirs(sessionId, null, 'orbit_provider_create');
    await db.ownerRequest.create({ data: {
      ownerId: teamId, askedBySessionId: sessionId, kind: 'SECRET', title: 'The deploy key', why: 'the deploy needs it', secretSpec: { name: 'deploy key', runnerId, envVar: 'DEPLOY_KEY' },
    } });
    await db.scheduleChangeRequest.create({ data: {
      ownerId: teamId, kind: 'CREATE', askedBy: 'SESSION', askedBySessionId: sessionId, proposed: { title: 'Nightly release' }, envelopeAsked: { accessLevel: 'LAND' },
    } });

    const added = async (who: Member, had: typeof before.adam) => {
      const { entries, all } = await status(who);
      for (const secret of [TITLE, COMMAND, sessionId, uuidToBase62(sessionId), 'the deploy needs it']) assert.ok(!all.includes(secret), `${secret} is on ${all}`);
      assert.deepEqual(entries.slice(0, had.length), had, 'what they see is listed as before');
      return entries.slice(had.length).sort((x, y) => x.lines[0]!.localeCompare(y.lines[0]!, 'en'));
    };
    assert.deepEqual(await added(mina, before.mina), [{ lines: ['审批 · max', '• 需要你回复 · Bash'], url: '/' }]);
    assert.deepEqual(new Set((await added(adam, before.adam)).map((entry) => JSON.stringify(entry))), new Set([
      { lines: ['审批 · max', '• 需要你回复 · orbit_provider_create'], url: '/' },
      { lines: ['需要密钥 · max', '• The deploy key'], url: '/' },
      { lines: ['Nightly release · max', '• 创建定时任务？'], url: '/' },
    ].map((entry) => JSON.stringify(entry))));

    await db.session.update({ where: { id: sessionId }, data: { visibility: 'TEAM' } });
    const shared = new Set((await status(mina)).entries.map((entry) => JSON.stringify(entry)));
    assert.deepEqual(shared, new Set([{ lines: [TITLE, '• The deploy key'], url: `/sessions/${uuidToBase62(sessionId)}` }, ...before.mina].map((entry) => JSON.stringify(entry))), 'shared, it is the session that waits, with what is asked in it');
    await db.session.update({ where: { id: sessionId }, data: { visibility: 'PRIVATE' } });

    await db.approval.updateMany({ where: { id: { in: [prompt, resource] } }, data: { status: 'ALLOWED', decidedAt: new Date() } });
    assert.deepEqual(await added(mina, before.mina), [], 'answered');
    await db.ownerRequest.deleteMany({ where: { askedBySessionId: sessionId } });
    await db.scheduleChangeRequest.deleteMany({ where: { askedBySessionId: sessionId } });
    assert.deepEqual(await added(adam, before.adam), []);
  });

  /** The files of a session, each with the account it is kept under and who sent the turn it goes with. */
  const filesIn = async (sessionId: string) => (await db.attachment.findMany({ where: { sessionId }, include: { turn: true }, orderBy: { createdAt: 'asc' } }))
    .map((file) => [file.fileName, file.ownerId, file.turn?.sentById]);
  const lastTurnOf = async (sessionId: string) => {
    const turn = await db.conversationTurn.findFirstOrThrow({ where: { sessionId, content: { not: null } }, orderBy: { seq: 'desc' } });
    return [turn.content, turn.sentById];
  };

  await t.test('(5b) a held message, a file and a thread on the bot\'s own message are the member\'s who sent them', async () => {
    fake.resources.set('file_log', { type: 'file', bytes: Buffer.from('boom'), contentType: 'text/plain' });
    const file = (name: string): Sent => ({ type: 'file', content: { file_key: 'file_log', file_name: name } });
    const held = await say(max.openId, file('crash.log'));
    const choice = (held.replies[0]!.body.elements as Json[]).filter((e) => e.tag === 'button')
      .map((e) => e.behaviors[0].value as Json).find((value) => value.workspaceId === docs.id)!;
    const sessionsOfMax = () => db.session.findMany({ where: { ownerId: teamId, workspaceId: docs.id, requestedById: max.id } });

    // Forwarded to Mina, the card chooses for her, and Max's message is not hers to start.
    const kept = () => db.feishuInboundEvent.findFirstOrThrow({ where: { appId: X.appId, eventId: choice.eventId } });
    const before = await kept();
    assert.match(JSON.stringify(await click(mina.openId, 'om_forwarded', choice)), /重新发送消息即可开始/);
    assert.deepEqual(await kept(), before);
    assert.equal((await db.feishuMember.findFirstOrThrow({ where: { userId: max.id } })).defaultWorkspaceId, null);

    assert.match(JSON.stringify(await click(max.openId, 'om_picker', choice)), /正在为你的消息开启会话/);
    await until('the held message started', () => repliesTo(held.messageId).some((said) => said.text?.startsWith('已启动 · ')));
    const [session, ...more] = await sessionsOfMax();
    assert.equal(more.length, 0);
    assert.deepEqual([session!.creatorId, session!.responsibleId, session!.visibility], [max.id, max.id, 'PRIVATE']);
    assert.deepEqual(await lastTurnOf(session!.id), ['', max.id]);
    assert.deepEqual(await filesIn(session!.id), [['crash.log', teamId, max.id]]);

    assert.deepEqual(repliesTo(await tell(max.openId, file('second.log'), { root: held.messageId })), []);
    assert.deepEqual(await filesIn(session!.id), [['crash.log', teamId, max.id], ['second.log', teamId, max.id]]);

    const receipt = botMessage(held.messageId, '已启动 · ');
    const inThread = async (text: string | Sent) => repliesTo(await tell(max.openId, text, { root: receipt })).map((said) => said.text);
    assert.deepEqual(await inThread('In a thread now'), []);
    assert.deepEqual(await lastTurnOf(session!.id), ['In a thread now', max.id]);

    // Mina's alone from here on: the thread is still in Max's chat, and leads nowhere.
    await db.session.update({ where: { id: session!.id }, data: { requestedById: mina.id, responsibleId: mina.id } });
    assert.match((await inThread('Are you there?'))[0], /^此消息未关联到任何 Orbit 会话/);
    assert.match((await inThread(file('third.log')))[0], /^此消息未关联到任何 Orbit 会话/);
    assert.deepEqual(await lastTurnOf(session!.id), ['In a thread now', max.id]);
    assert.equal(await db.attachment.count({ where: { ownerId: teamId, fileName: 'third.log' } }), 0, 'and no file is kept');

    // Shared, it goes on, and what Max says in Mina's session is Max's.
    await db.session.update({ where: { id: session!.id }, data: { visibility: 'TEAM' } });
    assert.deepEqual(await inThread('And now?'), []);
    assert.deepEqual(await lastTurnOf(session!.id), ['And now?', max.id]);
  });

  await t.test('(6) a group is an ADMIN\'s to connect, and takes requests from the members its list names', async () => {
    assert.deepEqual(textOf(await say(mina.openId, 'connect', { group: true })), ['Only an admin of the team this bot belongs to can connect this group.']);
    assert.equal(await db.feishuChatRoute.count({ where: { appId: X.appId } }), 0);

    const asked = await say(adam.openId, 'connect', { group: true });
    assert.deepEqual(textOf(asked), ['我已在私聊中向你发送链接，请前往完成群聊连接。']);
    const card = fake.messages.filter((m) => m.path === '/open-apis/im/v1/messages').at(-1)!;
    assert.equal((card.body as { receive_id: string }).receive_id, adam.openId);
    const ticket = decodeURIComponent(/ticket=([\w%-]+)/.exec((card.body as { content: string }).content)![1]!);
    const choices = { ticket, workspaceId: main.id, permissionMode: 'plan', allowedOpenIds: [max.openId], maxConcurrentSessions: 1, sessionsPerDay: 5 };
    assert.equal((await api(mina, 'POST', '/integrations/feishu/chats/confirm', choices)).status, 403);
    assert.equal((await api(olive, 'POST', '/integrations/feishu/chats/confirm', choices)).status, 409, "another admin's ticket");
    const confirmed = await api(adam, 'POST', '/integrations/feishu/chats/confirm', choices);
    assert.equal(confirmed.status, 201, confirmed.text);

    const refused = await say(mina.openId, 'Fix it', { group: true });
    assert.match(textOf(refused)[0], /^此群聊的配置未向你开放使用权限/);
    assert.match(textOf(await say(adam.openId, 'Fix it', { group: true }))[0], /^此群聊的配置未向你开放使用权限/, 'nobody is above the list');

    fake.resources.set('img_shot', { type: 'image', bytes: Buffer.from('shot'), contentType: 'image/png' });
    const post = (words: string): Sent => ({ type: 'post', content: { title: '', content: [[{ tag: 'text', text: words }], [{ tag: 'img', image_key: 'img_shot' }]] } });
    const asks = await say(max.openId, post('It looks like this'), { group: true });
    assert.match(textOf(asks)[0], /^已启动 · /);
    const theirs = await db.session.findFirstOrThrow({ where: { ownerId: teamId, workspaceId: main.id, openedBy: 'FEISHU' } });
    assert.deepEqual([theirs.requestedById, theirs.responsibleId], [max.id, max.id]);
    assert.deepEqual(repliesTo(await tell(max.openId, post('And this'), { group: true, root: asks.messageId })), []);
    assert.deepEqual(await filesIn(theirs.id), [['image.png', teamId, max.id], ['image.png', teamId, max.id]]);
    await db.session.update({ where: { id: theirs.id }, data: { requestedById: mina.id, responsibleId: mina.id, visibility: 'PRIVATE' } });
    assert.match(textOf(await say(max.openId, 'Still there?', { group: true, root: asks.messageId }))[0], /^此话题未关联到任何会话/);
    assert.deepEqual(await lastTurnOf(theirs.id), ['And this', max.id]);
  });

  await t.test('(6b) /switch reaches only a session its sender sees, and in a group is an ADMIN\'s', async () => {
    const { sessionId } = await asking(mina);
    const words = `/switch https://orbit.example/sessions/${sessionId}`;
    const route = () => db.feishuChatRoute.findFirstOrThrow({ where: { appId: X.appId } });
    const before = await route();
    assert.equal((await db.session.findUniqueOrThrow({ where: { id: sessionId } })).visibility, 'PRIVATE');
    assert.deepEqual(textOf(await say(max.openId, words)), ['没有切换：找不到此链接对应的会话。']);
    assert.match(textOf(await say(mina.openId, words))[0], /^Deploy the docs\n\n/);
    assert.match(textOf(await say(mina.openId, words, { group: true }))[0], /^没有切换：只有机器人的所有者/);
    assert.deepEqual(textOf(await say(adam.openId, words, { group: true })), ['没有切换：找不到此链接对应的会话。']);
    assert.deepEqual(await route(), before);
    await db.session.update({ where: { id: sessionId }, data: { visibility: 'TEAM' } });
    await tell(adam.openId, words, { group: true });
    const after = await route();
    assert.deepEqual([after.sessionId, after.allowedOpenIds], [sessionId, [adam.openId]]);
  });

  await t.test('(6c) /off and /on in a group are an ADMIN\'s', async () => {
    const enabled = async () => (await db.feishuChatRoute.findFirstOrThrow({ where: { appId: X.appId } })).enabled;
    await db.session.updateMany({ where: { ownerId: teamId }, data: { turnState: null, engineTurnActive: false } });
    assert.deepEqual(textOf(await say(mina.openId, '/off', { group: true })), ['没有更改：只有机器人的所有者或其所属团队的管理员才能在此群聊中关闭或开启机器人。']);
    assert.equal(await enabled(), true);
    assert.match(textOf(await say(adam.openId, '/off', { group: true }))[0], /^机器人已在此群聊中关闭，正在这里进行的工作也已停止。/);
    assert.equal(await enabled(), false);
    assert.deepEqual(textOf(await say(adam.openId, '/on', { group: true })), ['机器人已在此群聊中开启，设置与之前相同。']);
    assert.equal(await enabled(), true);
  });

  await t.test('(7) someone who left the team or became a VIEWER is nobody from their next message on', async () => {
    const code = await codeOf(max);
    const asked = await asking(max);
    await db.accountMember.update({ where: { accountId_userId: { accountId: teamId, userId: max.id } }, data: { removedAt: new Date() } });
    assert.deepEqual(textOf(await say(max.openId, 'status')), [UNMAPPED]);
    assert.deepEqual(await click(max.openId, asked.messageId, asked.allow), { toast: { type: 'error', content: UNMAPPED_CARD } });
    assert.deepEqual(await decisionOf(asked.approvalId), PENDING);
    assert.match(textOf(await say('ou_new', code))[0], /^此绑定码无效/, 'a code of somebody who left maps nobody');
    assert.equal((await mapping()).ou_new, undefined);

    await db.accountMember.update({ where: { accountId_userId: { accountId: teamId, userId: max.id } }, data: { removedAt: null, role: 'VIEWER' } });
    assert.deepEqual(textOf(await say(max.openId, 'status')), [UNMAPPED]);
    await db.accountMember.update({ where: { accountId_userId: { accountId: teamId, userId: max.id } }, data: { role: 'MEMBER' } });
    assert.notDeepEqual(textOf(await say(max.openId, 'help')), [UNMAPPED], 'and is themselves again once back');
  });

  await t.test('(8) disconnecting is one member\'s own', async () => {
    assert.match(textOf(await say(max.openId, 'disconnect'))[0], /^Your Feishu account is no longer connected/);
    assert.equal((await api(mina, 'DELETE', '/integrations/feishu/owner')).json.app.ownerOpenId, null);
    assert.deepEqual(await mapping(), { [adam.openId]: adam.id });
    assert.deepEqual(textOf(await say(mina.openId, 'status')), [UNMAPPED]);

    // An open_id is one member: sending another member's code makes it that member, and no longer the first.
    assert.deepEqual(textOf(await say(adam.openId, await codeOf(olive))), [CONNECTED]);
    assert.deepEqual(await mapping(), { [adam.openId]: olive.id });
  });

  await t.test('(9) the bot is not opened to people outside the team', async () => {
    const open = await api(adam, 'PUT', '/integrations/feishu/access', { mode: 'AVAILABILITY_SCOPE', workspaceId: main.id });
    assert.deepEqual([open.status, open.json.code], [400, 'FEISHU_TEAM_MEMBERS_ONLY']);
    // Nor by a row that says so.
    await db.feishuApp.update({ where: { appId: X.appId }, data: { accessMode: 'AVAILABILITY_SCOPE', openWorkspaceId: main.id } });
    assert.deepEqual(textOf(await say(STRANGER, 'Fix the export bug')), [UNMAPPED]);
  });
});
