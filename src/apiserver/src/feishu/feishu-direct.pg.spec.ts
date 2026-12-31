/**
 * Replying to a session and starting one from the owner's Feishu direct messages (docs/feishu-bot-design.md §7.2, §7.3;
 * task F2-3), against a real PostgreSQL that `scripts/run-pg-spec.sh` migrates from empty, the production apiserver
 * (`build/main.js`), and the fake open platform its long connection reaches (feishu/test-support/fake-open-platform.ts).
 * Every event is pushed down that connection as Feishu would push it, and goes through the inbox and the router. What it
 * is held to:
 *
 *   (1) with no default workspace, a new message is answered with a card to choose one; the owner's click on a
 *       workspace of their own writes defaultWorkspaceId and starts that message there, once, and a click naming another account's workspace writes nothing;
 *   (2) a new message opens a session in the default workspace, in the account's default permission mode, and the bot
 *       answers that message with `Started · <title>` and what it runs on; the chain is the session's (feishu_thread) and the
 *       start is recorded as an activity with credential_kind FEISHU;
 *   (3) the same event handled again opens no second session, writes no second chain or activity, and its receipt
 *       carries the same Feishu uuid;
 *   (4) a reply in that chain (to the receipt) is a turn of the session;
 *   (5) a reply to an alert card (feishu_message) is a turn of the card's session — the same handled twice is one turn —
 *       and the card's chain becomes the session's;
 *   (6) a reply to a card of an ended session revives it with that turn, as the App does; one in Trash is refused;
 *   (7) a refusal before the session is written (the default workspace has no runner) is answered with the reason and
 *       opens no session;
 *   (8) `help`, `status` (the session waiting on an approval, with Open in Orbit), a reply to a message no session
 *       owns, and a sticker each get their answer and write nothing; so do `/help`, also as a reply in a session's chain,
 *       and `/status`, while a bare `help` in such a reply is a turn;
 *   (9) PATCH /api/integrations/feishu sets and clears the default workspace, and refuses another account's as one
 *       that does not exist;
 *  (10) an image alone opens a session with the image as its first message; the same event handled again keeps one file;
 *  (11) a file sent as a reply, and rich text with an image, are turns carrying them; a replay adds nothing;
 *  (12) a file the app may not download, or one over 25 MB, starts nothing, keeps nothing and is answered with why;
 *  (13) with Settings › Translation on, a slash command and an image alone start a session as written, as does everything
 *       with it off, and the translator is not asked;
 *  (14) with it on, a message that starts a session, with or without an image, reaches the agent in the agent's language
 *       with the owner's words kept beside it; handled twice it is one session, one opening turn and one translation;
 *  (15) one that cannot be translated is refused in the chat, and leaves no session, turn or file.
 *
 *   bash scripts/run-pg-spec.sh src/apiserver/src/feishu/feishu-direct.pg.spec.ts
 */
import assert from 'node:assert/strict';
import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { mkdtemp, readdir, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { setTimeout as sleep } from 'node:timers/promises';

import { JwtService } from '@nestjs/jwt';
import { SessionDispatchOrigin, SessionRunSource, type PrismaClient } from '@prisma/client';
import { RunStatus } from '@orbit/shared';
import { uuidToBase62 } from '@orbit/shared';
import { Client } from 'pg';

import { call, startApiserver, type Apiserver } from '../auth/pat-test-apiserver';
import { hashPassword, sha256 } from '../common/crypto.util';
import { runsOnLabel } from '../common/runs-on-label';
import { prismaClientFor } from '../prisma/prisma-client';
import { assertCoordinatorPgUrlIsIsolated, verifyCoordinatorPgIdentity } from '../projects/coordinator-pg-test-safety';
import { encryptSecret } from '../providers/provider-crypto';
import { feishuDerivedUuid, feishuTurnKey } from './feishu-direct.service';
import '../test-support/daemon-routes-over-http';
import { startDeepSeekStub } from '../test-support/deepseek-stub';
import { FEISHU_TEST_OPEN_PLATFORM_ENV } from './feishu-open-platform';
import { FakeOpenPlatform, type FakeConnection, type FakeRequest } from './test-support/fake-open-platform';
import { turnStateOfWord } from '../sessions/session-turn-state';

const URL = process.env.COORDINATOR_PG_URL;
process.env.PROVIDER_SECRET_KEY = `feishu-direct-${randomUUID()}`;
const RUN = randomBytes(4).toString('hex');

const X = { platform: 'FEISHU' as const, appId: `cli_${randomBytes(8).toString('hex')}`, appSecret: `secret-${randomUUID()}`, botName: 'Orbit direct bot' };
const ALICE = 'ou_alice_direct';
const CHAT = `oc_p2p_${RUN}`;
/** The account's default mode: not the floor, so a session that took it can be told from one that took the floor. */
const ACCOUNT_MODE = 'plan';

/** The words §7.3 prescribes, spelled out here so the spec pins the words themselves. */
const UNSUPPORTED = "This kind of message isn't supported. Send text, images, files, audio or video.";
const NOT_PERMITTED = "the bot isn't allowed to download files yet. Its owner needs to add the im:message:readonly permission to the app in the developer console and publish a new version";
const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==', 'base64');
const TRASHED = "Orbit didn't send this to the session: the session is in Trash; restore it before sending a message.";
const NOT_LINKED = "This message isn't linked to an Orbit session. To start a new session, send a new message rather than a reply.";

async function until<T>(what: string, probe: () => Promise<T> | T, ms = 30_000): Promise<NonNullable<T>> {
  const deadline = Date.now() + ms;
  for (;;) {
    const value = await probe();
    if (value) return value as NonNullable<T>;
    if (Date.now() > deadline) assert.fail(`timed out waiting for ${what}`);
    await sleep(50);
  }
}

test('Feishu: the owner replies to a session and starts one from their direct messages', {
  skip: !URL, concurrency: 1, timeout: 300_000,
}, async (t) => {
  const url = URL!;
  assertCoordinatorPgUrlIsIsolated(url);
  const sql = new Client({ connectionString: url, connectionTimeoutMillis: 5_000 });
  await sql.connect();
  const db: PrismaClient = prismaClientFor(url);
  const fake = new FakeOpenPlatform();
  const filesDir = await mkdtemp(path.join(tmpdir(), 'feishu-direct-'));
  // The translator, for (13) to (15): what it answers a message with, or the status it fails with. Nothing else is answered.
  const translations = new Map<string, string>();
  const translator = await startDeepSeekStub(({ body }) => {
    const [system, message] = body.messages ?? [];
    const text = message?.content.replace(/^<source_text>\n([\s\S]*)\n<\/source_text>$/, '$1') ?? '';
    return system?.content.startsWith('You are a translator.') ? translations.get(text) ?? 400 : 500;
  });
  const translatorCalls = () => translator.calls.filter((c) => c.body.messages?.[0].content.startsWith('You are a translator.')).length;
  let server: Apiserver | undefined;
  t.after(async () => {
    await server?.stop();
    await translator.stop();
    await fake.stop();
    await rm(filesDir, { recursive: true, force: true });
    await db.$disconnect().catch(() => undefined);
    await sql.end().catch(() => undefined);
  });
  await verifyCoordinatorPgIdentity(sql);
  fake.addApp(X);
  const fakeUrl = await fake.start();

  const user = async (name: string, preferences: object) => {
    const id = randomUUID();
    await db.user.create({
      data: { id, email: `feishu-direct-${name}-${RUN}@feishu-direct.invalid`, name, passwordHash: hashPassword(`password-${RUN}`), role: 'MEMBER', preferences },
    });
    return id;
  };
  const ownerId = await user('owner', { defaultPermissionMode: ACCOUNT_MODE, uiLanguage: 'en' });
  const otherId = await user('other', {});
  const runnerId = randomUUID();
  await db.runner.create({ data: { id: runnerId, ownerId, name: 'a runner', tokenHash: `feishu-direct-${runnerId}` } });
  const workspace = (owner: string, name: string, runner: string | null) =>
    db.workspace.create({ data: { ownerId: owner, runnerId: runner, name, enabled: true } });
  const main = await workspace(ownerId, `orbit ${RUN}`, runnerId);
  const bare = await workspace(ownerId, `no runner ${RUN}`, null);
  const theirs = await workspace(otherId, `theirs ${RUN}`, null);
  await db.feishuApp.create({
    data: { ownerId, platform: X.platform, appId: X.appId, appSecretEnc: encryptSecret(X.appSecret), ownerOpenId: ALICE, ownerName: 'Alice Example' },
  });

  const jwtSecret = `feishu-direct-${randomUUID()}`;
  server = await startApiserver(url, jwtSecret, { [FEISHU_TEST_OPEN_PLATFORM_ENV]: fakeUrl, ORBIT_DRIVE_DIR: filesDir, DEEPSEEK_API_KEY: 'stub-key', DEEPSEEK_BASE_URL: translator.url });
  const connection: FakeConnection = await until('X connected', () => fake.openConnections(X.appId)[0]).catch((error) => {
    throw new Error(`${(error as Error).message}; the apiserver said:\n${server!.output().slice(-4000)}`);
  });
  const jwt = new JwtService({ secret: jwtSecret, signOptions: { expiresIn: '1h' } });
  const ownerBearer = await jwt.signAsync({ sub: ownerId, email: `feishu-direct-owner-${RUN}@feishu-direct.invalid` });

  const processed = (eventId: string, attempts = 1) =>
    until(`${eventId} processed`, async () =>
      (await sql.query(
        `SELECT 1 FROM feishu_inbound_event WHERE app_id = $1 AND event_id = $2 AND processed_at IS NOT NULL AND attempts >= $3`,
        [X.appId, eventId, attempts],
      )).rowCount).catch((error) => {
      throw new Error(`${(error as Error).message}; the apiserver said:\n${server!.output().slice(-4000)}`);
    });
  const repliesTo = (messageId: string): FakeRequest[] => fake.messages.filter((m) => m.path === `/open-apis/im/v1/messages/${messageId}/reply`);
  const contentOf = (m: FakeRequest) => JSON.parse((m.body as { content: string }).content) as Record<string, unknown>;
  const textsTo = (messageId: string) => repliesTo(messageId).map((m) => contentOf(m).text as string);

  let seq = 0;
  /** Push one direct message from the owner and wait until the inbox processed it and the bot answered it. */
  async function dm(content: { text: string } | { type: string; content: object }, reply?: { root: string; parent?: string }, { answered = true } = {}) {
    const eventId = `ev-direct-${RUN}-${++seq}`;
    const messageId = `om_${eventId}`;
    const envelope = {
      schema: '2.0',
      header: { event_id: eventId, event_type: 'im.message.receive_v1', app_id: X.appId, create_time: String(Date.now()), token: '' },
      event: {
        sender: { sender_id: { open_id: ALICE }, sender_type: 'user' },
        message: {
          message_id: messageId,
          chat_id: CHAT,
          chat_type: 'p2p',
          ...(reply ? { root_id: reply.root, parent_id: reply.parent ?? reply.root } : {}),
          message_type: 'type' in content ? content.type : 'text',
          content: JSON.stringify('type' in content ? content.content : { text: content.text }),
        },
      },
    };
    const ack = await fake.push(connection, envelope);
    assert.equal(ack.code, 200);
    await processed(eventId);
    if (answered) await until(`a reply to ${messageId}`, () => repliesTo(messageId).length > 0);
    return { eventId, messageId };
  }
  /** Handle an event once more, as the inbox does when a worker's lease ran out (§7.1). */
  async function again(eventId: string) {
    await sql.query(`UPDATE feishu_inbound_event SET processed_at = NULL, lease_until = NULL WHERE app_id = $1 AND event_id = $2`, [X.appId, eventId]);
    const { attempts } = (await sql.query(`SELECT attempts FROM feishu_inbound_event WHERE app_id = $1 AND event_id = $2`, [X.appId, eventId])).rows[0];
    await processed(eventId, attempts + 1);
    await sleep(300);
  }
  async function click(value: Record<string, string>) {
    const eventId = `ev-direct-card-${RUN}-${++seq}`;
    const ack = await fake.push(connection, {
      schema: '2.0',
      header: { event_id: eventId, event_type: 'card.action.trigger', app_id: X.appId, create_time: String(Date.now()), token: '' },
      event: { operator: { open_id: ALICE }, action: { tag: 'button', value }, context: { open_message_id: `om_picker_${RUN}`, open_chat_id: CHAT } },
    });
    assert.equal(ack.code, 200);
    return ack.data as { toast?: { type: string; content: string }; card?: { data: unknown } };
  }
  const sessionsIn = async (workspaceId: string) => db.session.findMany({ where: { workspaceId }, orderBy: { createdAt: 'asc' } });
  const appRow = () => db.feishuApp.findUniqueOrThrow({ where: { appId: X.appId } });
  const feishuActivity = () => db.activity.findMany({ where: { credentialKind: 'FEISHU', actorId: ownerId }, orderBy: { createdAt: 'asc' } });
  /** A session parked in `status` on the owner's runner, as one that ran a turn. */
  const parked = async (title: string, status: RunStatus) => db.session.create({
    data: {
      ownerId, creatorId: ownerId, workspaceId: main.id, assignedRunnerId: runnerId, title, prompt: title, provider: 'claude', turnState: turnStateOfWord(status),
      numTurns: 1, startedAt: new Date(), runtimeSessionId: `runtime-${randomUUID()}`,
      dispatchOrigin: SessionDispatchOrigin.USER, runSource: SessionRunSource.MANUAL,
      ...(status === RunStatus.SUCCEEDED ? { completedAt: new Date() } : {}),
      ...(status === RunStatus.SUCCEEDED || status === RunStatus.FAILED
        ? { finishedAt: new Date()}
        : status === RunStatus.CANCELLED ? { finishedAt: new Date()} : {}),
    },
  });
  /** An alert card the transport sent the owner about a session. */
  const card = async (sessionId: string, kind: string) => {
    const messageId = `om_card_${kind}_${RUN}_${++seq}`;
    await db.feishuMessage.create({
      data: { ownerId, appId: X.appId, collapseKey: `${kind}-${messageId}`, kind, receiveId: ALICE, chatId: CHAT, messageId, sessionId, status: 'SENT', sentAt: new Date() },
    });
    return messageId;
  };

  let started: { messageId: string; eventId: string; sessionId: string } | undefined;

  /** The receipt of a session, naming what it runs on. */
  const receiptOf = async (session: { ownerId: string; title: string | null; engine: string | null; provider: string; model: string | null }) =>
    `Started · ${session.title}\nRunning on ${await runsOnLabel(db, session)}`;

  await t.test('(1) no default workspace: a card to choose one; the click writes it and starts the message, another account\'s workspace writes nothing', async () => {
    const hello = await dm({ text: 'Fix the export bug' });
    const [picker] = repliesTo(hello.messageId);
    assert.equal(picker!.body && (picker!.body as { msg_type: string }).msg_type, 'interactive');
    const buttons = (contentOf(picker!).body as { elements: Array<Record<string, any>> }).elements.filter((e) => e.tag === 'button');
    assert.deepEqual(new Set(buttons.map((b) => b.text.content)), new Set([main.name, bare.name]), 'the account\'s own workspaces, and only them');
    assert.equal((await sessionsIn(main.id)).length, 0, 'no session was started');

    const refused = await click({ kind: 'default-workspace', workspaceId: theirs.id });
    assert.equal(refused.toast?.type, 'error');
    assert.equal((await appRow()).defaultWorkspaceId, null, "another account's workspace is not written");

    const chosen = await click(buttons.find((b) => b.text.content === main.name)!.behaviors[0].value);
    assert.equal(chosen.toast?.type, 'success');
    assert.ok(chosen.card, 'the picker is redrawn');
    assert.ok(!JSON.stringify(chosen.card).includes('"button"'), 'with no buttons');
    assert.equal((await appRow()).defaultWorkspaceId, main.id);

    // The message that was answered with the picker starts by itself, and a second click starts nothing more.
    const receipt = await until('the receipt of the message', () => textsTo(hello.messageId).find((words) => words?.startsWith('Started · ')));
    const [session, ...more] = await sessionsIn(main.id);
    assert.equal(more.length, 0);
    assert.equal(session!.id, feishuDerivedUuid('feishu-session', X.appId, hello.messageId));
    assert.equal(session!.prompt, 'Fix the export bug');
    assert.equal(receipt, await receiptOf(session!));
    await processed(hello.eventId);
    await click(buttons.find((b) => b.text.content === main.name)!.behaviors[0].value);
    await processed(hello.eventId);
    assert.equal((await sessionsIn(main.id)).length, 1, 'a second click starts no second session');
    // The cases below count the sessions of the workspace from none.
    await db.feishuThread.deleteMany({ where: { sessionId: session!.id } });
    await db.session.delete({ where: { id: session!.id } });
  });

  await t.test('(2) a new message opens a session in the default workspace, in the account\'s mode, answered in the same chain', async () => {
    const before = await feishuActivity();
    const m = await dm({ text: 'Fix the export bug' });
    const sessions = await sessionsIn(main.id);
    assert.equal(sessions.length, 1, 'one session in the default workspace');
    const session = sessions[0]!;
    assert.equal(session.id, feishuDerivedUuid('feishu-session', X.appId, m.messageId));
    assert.equal(session.prompt, 'Fix the export bug');
    assert.equal(session.permissionMode, ACCOUNT_MODE, "the account's default mode: the bot names none");
    const receipts = repliesTo(m.messageId);
    assert.equal(receipts.length, 1, 'the receipt is a reply to that message');
    assert.equal(contentOf(receipts[0]!).text, await receiptOf(session));
    const thread = await db.feishuThread.findMany({ where: { appId: X.appId, rootMessageId: m.messageId } });
    assert.deepEqual(thread.map((r) => [r.chatId, r.sessionId, r.ownerId]), [[CHAT, session.id, ownerId]]);
    const recorded = (await feishuActivity()).slice(before.length);
    assert.deepEqual(recorded.map((a) => a.type), ['feishu.session.created']);
    assert.deepEqual(recorded[0]!.payload, { sessionId: session.id, workspaceId: main.id, appId: X.appId, openId: ALICE, messageId: m.messageId });
    started = { ...m, sessionId: session.id };
  });

  await t.test('(3) the same new message handled again opens nothing more', async () => {
    const before = { activity: (await feishuActivity()).length, replies: fake.requestsTo(`/open-apis/im/v1/messages/${started!.messageId}/reply`).length };
    await again(started!.eventId);
    await until('the receipt sent again', () => fake.requestsTo(`/open-apis/im/v1/messages/${started!.messageId}/reply`).length > before.replies);
    assert.equal((await sessionsIn(main.id)).length, 1, 'still one session');
    assert.equal(await db.feishuThread.count({ where: { appId: X.appId } }), 2, 'still one chain, and the receipt in it');
    assert.equal((await feishuActivity()).length, before.activity, 'no second activity');
    const [first, repeat] = fake.requestsTo(`/open-apis/im/v1/messages/${started!.messageId}/reply`);
    assert.equal((repeat!.body as { uuid: string }).uuid, (first!.body as { uuid: string }).uuid, 'the receipt carries the same uuid, so Feishu delivers it once');
    assert.equal(repliesTo(started!.messageId).length, 1, 'and the owner has one receipt');
  });

  await t.test('(4) a reply to the receipt is a turn of the session', async () => {
    const receiptId = repliesTo(started!.messageId)[0]!.answeredWith!;
    const m = await dm({ text: 'Also update the changelog' }, { root: started!.messageId, parent: receiptId }, { answered: false });
    const turn = await until('the turn', () => db.conversationTurn.findFirst({
      where: { sessionId: started!.sessionId, clientTurnId: feishuTurnKey(X.appId, m.eventId) },
    }));
    assert.equal(turn.content, 'Also update the changelog');
    assert.equal(turn.kind, 'message');
    // The owner's own words: the row previews them as the owner's — no outside sender, and not Orbit's (0491).
    const row = await db.session.findUniqueOrThrow({
      where: { id: started!.sessionId },
      select: { lastUserText: true, lastUserFromOrbit: true, lastUserFromExternalSource: true },
    });
    assert.deepEqual(row, { lastUserText: 'Also update the changelog', lastUserFromOrbit: null, lastUserFromExternalSource: null });
    assert.deepEqual(textsTo(m.messageId), [], 'a turn sent is not answered: the session answers');
  });

  await t.test('(5) a reply to an alert card is a turn of its session; handled twice, one turn', async () => {
    const waiting = await parked(`waiting ${RUN}`, RunStatus.AWAITING_INPUT);
    const alert = await card(waiting.id, 'finished');
    const before = (await feishuActivity()).length;
    const m = await dm({ text: 'Now ship it' }, { root: alert }, { answered: false });
    const turnKey = feishuTurnKey(X.appId, m.eventId);
    const turn = await until('the turn', () => db.conversationTurn.findFirst({ where: { sessionId: waiting.id, clientTurnId: turnKey } }));
    assert.equal(turn.content, 'Now ship it');
    const chain = await db.feishuThread.findUnique({ where: { appId_chatId_rootMessageId: { appId: X.appId, chatId: CHAT, rootMessageId: alert } } });
    assert.equal(chain?.sessionId, waiting.id, "the card's chain is now the session's");
    const recorded = (await feishuActivity()).slice(before);
    assert.deepEqual(recorded.map((a) => [a.type, (a.payload as { sessionId: string }).sessionId, (a.payload as { turnId: string }).turnId]),
      [['feishu.session.turn', waiting.id, turn.id]]);

    await again(m.eventId);
    assert.equal(await db.conversationTurn.count({ where: { sessionId: waiting.id, clientTurnId: turnKey } }), 1, 'one turn');
    assert.equal((await feishuActivity()).length, before + 1, 'one activity');
    assert.deepEqual(textsTo(m.messageId), []);
  });

  await t.test('(6) a reply to a card of an ended session revives it with that turn; one in Trash is refused', async () => {
    await db.runner.update({ where: { id: runnerId }, data: { status: 'ONLINE', lastHeartbeatAt: new Date() } });
    const ended = await parked(`ended ${RUN}`, RunStatus.SUCCEEDED);
    const alert = await card(ended.id, 'finished');
    const m = await dm({ text: 'One more thing' }, { root: alert }, { answered: false });
    const turnKey = feishuTurnKey(X.appId, m.eventId);
    const turns = () => db.conversationTurn.findMany({ where: { sessionId: ended.id, clientTurnId: turnKey } });
    assert.deepEqual((await turns()).map((turn) => turn.content), ['One more thing'], JSON.stringify(textsTo(m.messageId)));
    const revived = await db.session.findUniqueOrThrow({ where: { id: ended.id } });
    assert.deepEqual([revived.turnState, revived.finishedAt, revived.completedAt], ['QUEUED', null, null], 'the session is open again, its turn queued');
    const chain = await db.feishuThread.findUnique({ where: { appId_chatId_rootMessageId: { appId: X.appId, chatId: CHAT, rootMessageId: alert } } });
    assert.equal(chain?.sessionId, ended.id, 'its answer goes back to this chain');
    await again(m.eventId);
    assert.equal((await turns()).length, 1, 'handled twice, one turn');
    assert.deepEqual(textsTo(m.messageId), []);

    const trashed = await parked(`trashed ${RUN}`, RunStatus.SUCCEEDED);
    await db.session.update({ where: { id: trashed.id }, data: { deletedAt: new Date() } });
    const refused = await dm({ text: 'And this' }, { root: await card(trashed.id, 'finished') });
    assert.deepEqual(textsTo(refused.messageId), [TRASHED]);
    assert.equal(await db.conversationTurn.count({ where: { sessionId: trashed.id } }), 0);
  });

  await t.test('(7) a refusal before the session is written is answered, and no session is made', async () => {
    await db.feishuApp.update({ where: { appId: X.appId }, data: { defaultWorkspaceId: bare.id } });
    const [sessionsBefore, threadsBefore, activityBefore] = [await db.session.count({ where: { ownerId } }), await db.feishuThread.count(), (await feishuActivity()).length];
    const m = await dm({ text: 'Start something' });
    assert.deepEqual(textsTo(m.messageId), ["Orbit didn't start a session: pick a workspace bound to a runner, or pass assignedRunnerId."]);
    assert.equal(await db.session.count({ where: { ownerId } }), sessionsBefore, 'no session');
    assert.equal(await db.feishuThread.count(), threadsBefore, 'no chain');
    assert.equal((await feishuActivity()).length, activityBefore, 'no activity');
    await db.feishuApp.update({ where: { appId: X.appId }, data: { defaultWorkspaceId: main.id } });
  });

  await t.test('(8) help, status, a reply nobody owns and a sticker each get their answer and write nothing', async () => {
    const running = await parked(`needs approval ${RUN}`, RunStatus.RUNNING);
    await db.approval.create({ data: { sessionId: running.id, toolName: 'Bash', input: { command: 'ls' }, status: 'PENDING' } });
    const counts = async () => [await db.session.count({ where: { ownerId } }), await db.conversationTurn.count(), await db.feishuThread.count(), (await feishuActivity()).length];
    const before = await counts();

    const help = await dm({ text: 'help' });
    assert.match(textsTo(help.messageId)[0]!, /^What you can send here:/);

    assert.deepEqual(textsTo((await dm({ text: '/Help' })).messageId), textsTo(help.messageId));
    assert.deepEqual(textsTo((await dm({ text: '/help' }, { root: started!.messageId })).messageId), textsTo(help.messageId), 'also as a reply');
    assert.equal(repliesTo((await dm({ text: '/status' })).messageId).length, 1);

    const status = await dm({ text: 'Status' });
    const [answer] = repliesTo(status.messageId);
    const statusCard = contentOf(answer!) as { header: { title: { content: string } }; body: { elements: Array<Record<string, any>> } };
    assert.equal(statusCard.header.title.content, 'Waiting on you · 1');
    const elements = statusCard.body.elements;
    assert.deepEqual(elements.filter((e) => e.tag === 'div').map((e) => e.text.content), [running.title]);
    const open = elements.find((e) => e.tag === 'button')!;
    assert.equal(open.text.content, 'Open in Orbit');
    assert.match(open.behaviors[0].default_url, new RegExp(`/sessions/${uuidToBase62(running.id)}$`));

    const stray = await dm({ text: 'what about this?' }, { root: `om_unknown_${RUN}` });
    assert.deepEqual(textsTo(stray.messageId), [NOT_LINKED]);

    const sticker = await dm({ type: 'sticker', content: { file_key: 'file_v2_x' } });
    assert.deepEqual(textsTo(sticker.messageId), [UNSUPPORTED]);

    assert.deepEqual(await counts(), before, 'nothing was written');

    await dm({ text: 'help' }, { root: started!.messageId }, { answered: false });
    assert.equal(await db.conversationTurn.count(), before[1]! + 1, 'the bare word in a reply is for the session');
  });

  await t.test('(8b) /switch <link> makes its message the session\'s: a reply to it or to the answer is a turn there', async () => {
    const target = await parked(`switch to me ${RUN}`, RunStatus.RUNNING);
    const sessionsBefore = await db.session.count({ where: { ownerId } });
    const threadsBefore = await db.feishuThread.count();
    const link = (id: string) => `https://orbit.example/sessions/${uuidToBase62(id)}`;
    const usage = await dm({ text: '/switch' });
    assert.deepEqual(textsTo(usage.messageId), ["Nothing was switched. Write the session's link after /switch. You can copy it from the session's page."]);
    const unknown = await dm({ text: `/switch ${link(randomUUID())}` });
    assert.deepEqual(textsTo(unknown.messageId), ["Nothing was switched: I can't find the session this link is for."]);
    const asReply = await dm({ text: `/switch ${link(target.id)}` }, { root: `om_unknown_${RUN}` });
    assert.deepEqual(textsTo(asReply.messageId), ['Nothing was switched. Send /switch as a new message, not as a reply.']);
    assert.equal(await db.feishuThread.count(), threadsBefore, 'no chain');

    const asked = await dm({ text: `/switch ${link(target.id)}` });
    assert.deepEqual(textsTo(asked.messageId), [`${target.title}\n\nReply to this message to continue this session. A new message that isn't a reply still starts a new one.`]);
    assert.equal((await feishuActivity()).at(-1)!.type, 'feishu.session.switched');
    const receipt = repliesTo(asked.messageId)[0]!.answeredWith!;
    for (const root of [asked.messageId, receipt]) {
      const reply = await dm({ text: `Go on from ${root}` }, { root }, { answered: false });
      assert.deepEqual(textsTo(reply.messageId), []);
      const turn = await db.conversationTurn.findFirstOrThrow({ where: { clientTurnId: feishuTurnKey(X.appId, reply.eventId) } });
      assert.equal(turn.sessionId, target.id);
    }
    assert.equal(await db.session.count({ where: { ownerId } }), sessionsBefore, 'no session was started');
  });

  await t.test('(9) the settings page sets and clears the default workspace; another account\'s is refused as not there', async () => {
    const set = await call(server!, 'PATCH', '/api/integrations/feishu', ownerBearer, { defaultWorkspaceId: uuidToBase62(bare.id) });
    assert.equal(set.status, 200, set.text);
    assert.equal((await appRow()).defaultWorkspaceId, bare.id);
    const foreign = await call(server!, 'PATCH', '/api/integrations/feishu', ownerBearer, { defaultWorkspaceId: uuidToBase62(theirs.id) });
    const missing = await call(server!, 'PATCH', '/api/integrations/feishu', ownerBearer, { defaultWorkspaceId: uuidToBase62(randomUUID()) });
    assert.equal(foreign.status, 404);
    assert.deepEqual(foreign.json, missing.json, "another account's workspace is answered as one that does not exist");
    assert.equal((await appRow()).defaultWorkspaceId, bare.id, 'and nothing is written');
    const cleared = await call(server!, 'PATCH', '/api/integrations/feishu', ownerBearer, { defaultWorkspaceId: null });
    assert.equal(cleared.status, 200, cleared.text);
    assert.equal(cleared.json.app.defaultWorkspaceId, null);
    assert.equal((await appRow()).defaultWorkspaceId, null);
  });

  const attachmentsOf = (where: object) => db.attachment.findMany({ where: { ownerId, ...where }, orderBy: { createdAt: 'asc' } });

  await t.test('(10) an image alone opens a session with the image as its first message', async () => {
    await db.feishuApp.update({ where: { appId: X.appId }, data: { defaultWorkspaceId: main.id } });
    // Feishu calls it a plain binary; its own bytes say PNG, which is what an engine must be told.
    fake.resources.set('img_shot', { type: 'image', bytes: PNG, contentType: 'application/octet-stream' });
    const m = await dm({ type: 'image', content: { image_key: 'img_shot' } });
    const sessionId = feishuDerivedUuid('feishu-session', X.appId, m.messageId);
    assert.deepEqual(textsTo(m.messageId), [await receiptOf(await db.session.findUniqueOrThrow({ where: { id: sessionId, title: 'image.png' } }))]);
    const [file, ...more] = await attachmentsOf({ sessionId });
    assert.equal(more.length, 0);
    assert.deepEqual([file!.mimeType, file!.fileName, file!.sizeBytes, file!.width], ['image/png', 'image.png', PNG.length, 1]);
    const opening = await db.conversationTurn.findFirstOrThrow({ where: { sessionId } });
    assert.equal(file!.turnId, opening.id, 'it goes with the opening message');
    assert.equal(file!.sha256, createHash('sha256').update(PNG).digest('hex'), 'the bytes Feishu served');

    await again(m.eventId);
    assert.equal((await attachmentsOf({ sessionId })).length, 1);
    started = { ...m, sessionId };
  });

  await t.test('(11) a file as a reply, and rich text with an image, are turns carrying them', async () => {
    const { sessionId, messageId: root } = started!;
    fake.resources.set('file_log', { type: 'file', bytes: Buffer.from('boom'), contentType: 'text/plain' });
    const file = await dm({ type: 'file', content: { file_key: 'file_log', file_name: 'crash.log' } }, { root }, { answered: false });
    const post = await dm({ type: 'post', content: { title: '', content: [[{ tag: 'text', text: 'It looks like this' }], [{ tag: 'img', image_key: 'img_shot' }]] } },
      { root }, { answered: false });
    const turnOf = (eventId: string) => db.conversationTurn.findUniqueOrThrow({
      where: { sessionId_clientTurnId: { sessionId, clientTurnId: feishuTurnKey(X.appId, eventId) } }, include: { attachments: true },
    });
    const sent = await turnOf(file.eventId);
    assert.equal(sent.content, '');
    assert.deepEqual(sent.attachments.map((a) => [a.fileName, a.mimeType]), [['crash.log', 'text/plain']]);
    const rich = await turnOf(post.eventId);
    assert.equal(rich.content, 'It looks like this');
    assert.deepEqual(rich.attachments.map((a) => a.fileName), ['image.png']);

    await again(file.eventId);
    assert.deepEqual(textsTo(file.messageId), [], 'a replay is not refused');
    assert.deepEqual((await turnOf(file.eventId)).attachments.map((a) => a.id), sent.attachments.map((a) => a.id));
  });

  await t.test('(12) a file that cannot be downloaded starts nothing, keeps nothing, and is answered with why', async () => {
    const before = [await db.session.count({ where: { ownerId } }), (await attachmentsOf({})).length, await db.conversationTurn.count()];
    // The first image downloads and the second does not: neither is kept.
    const denied = await dm({ type: 'post', content: { title: 'Two', content: [[{ tag: 'img', image_key: 'img_shot' }, { tag: 'img', image_key: 'img_denied' }]] } });
    assert.deepEqual(textsTo(denied.messageId), [`Orbit didn't start a session: ${NOT_PERMITTED}.`]);
    const reply = await dm({ type: 'image', content: { image_key: 'img_denied' } }, { root: started!.messageId });
    assert.deepEqual(textsTo(reply.messageId), [`Orbit didn't send this to the session: ${NOT_PERMITTED}.`]);
    fake.resources.set('file_big', { type: 'file', bytes: Buffer.alloc(25 * 1024 * 1024 + 1), contentType: 'application/zip' });
    const big = await dm({ type: 'file', content: { file_key: 'file_big', file_name: 'big.zip' } });
    assert.deepEqual(textsTo(big.messageId), ["Orbit didn't start a session: a file is larger than 25 MB, the most that can be sent here."]);
    assert.deepEqual([await db.session.count({ where: { ownerId } }), (await attachmentsOf({})).length, await db.conversationTurn.count()], before);
    assert.deepEqual(await readdir(path.join(filesDir, 'tmp')), [], 'no temporary file is left');
  });

  // (13) to (15) start sessions in a workspace of their own, on a runner that claims nothing else.
  const translation = (translationEnabled: boolean) => db.user.update({
    where: { id: ownerId },
    data: { preferences: { defaultPermissionMode: ACCOUNT_MODE, uiLanguage: 'en', translationEnabled, translationLanguage: 'zh-Hans' } },
  });
  const token = `feishu-direct-translation-${randomUUID()}`;
  const translating = await db.runner.create({ data: { ownerId, name: 'translation', tokenHash: sha256(token), maxConcurrent: 20 } });
  const translated = await workspace(ownerId, `translation ${RUN}`, translating.id);
  const runner = async (method: string, route: string, body?: unknown) => {
    const reply = await call(server!, method, `/api/runner/sessions/${route}`, token, body);
    assert.equal(reply.status, 200, reply.text);
    return reply.json;
  };
  /** What the runner is handed for the session's first turn, by the real claim and inbox. */
  const handed = async (sessionId: string): Promise<string> => {
    const id = uuidToBase62(sessionId);
    assert.equal((await runner('GET', 'claim')).sessionId, sessionId);
    const leaseOwner = randomUUID();
    const leaseGeneration = randomUUID();
    await runner('POST', `${id}/takeover-leases`, { leaseOwner, expectedLeaseOwner: null });
    await runner('POST', `${id}/activate-leases`, { leaseOwner, leaseGeneration });
    return (await runner('GET', `${id}/inbox?leaseGeneration=${leaseGeneration}`)).content;
  };
  const opening = async (sessionId: string) => (await db.conversationTurn.findMany({ where: { sessionId } }))
    .map((x) => [x.clientTurnId, x.content, x.displayPrompt, x.translationState, x.translationLang]);
  /** All a message can leave behind, and how often the translator was asked. */
  const written = async () => ({
    sessions: await db.session.count({ where: { ownerId } }),
    turns: await db.conversationTurn.count(),
    threads: await db.feishuThread.count(),
    activities: (await feishuActivity()).length,
    files: (await attachmentsOf({})).length,
    translatorCalls: translatorCalls(),
  });
  const withImage = (text: string) => ({ type: 'post', content: { title: '', content: [[{ tag: 'text', text }], [{ tag: 'img', image_key: 'img_shot' }]] } });

  await t.test('(13) a slash command, an image alone, and a message with Translation off go as written', async () => {
    await db.feishuApp.update({ where: { appId: X.appId }, data: { defaultWorkspaceId: translated.id } });
    await translation(true);
    const calls = translatorCalls();
    const command = await dm({ text: '/review 修复导出的错误' });
    const image = await dm({ type: 'image', content: { image_key: 'img_shot' } });
    await translation(false);
    const off = await dm({ text: '修复导出的错误' });
    for (const [m, words] of [[command, '/review 修复导出的错误'], [image, ''], [off, '修复导出的错误']] as const) {
      const sessionId = feishuDerivedUuid('feishu-session', X.appId, m.messageId);
      assert.equal((await db.session.findUniqueOrThrow({ where: { id: sessionId } })).prompt, words);
      assert.ok((await handed(sessionId)).includes(words));
      assert.deepEqual(await opening(sessionId), [[`initial-${sessionId}`, words, null, null, null]]);
    }
    assert.equal(translatorCalls(), calls, 'the translator is not asked');
  });

  await t.test('(14) Translation on: a message that starts a session reaches the agent translated, the owner\'s words kept', async () => {
    await translation(true);
    translations.set('修复导出的错误', 'Fix the export bug, translated');
    translations.set('看看这张图', 'Look at this picture, translated');
    for (const [content, words, files] of [[{ text: '修复导出的错误' }, '修复导出的错误', 0], [withImage('看看这张图'), '看看这张图', 1]] as const) {
      const m = await dm(content);
      const sessionId = feishuDerivedUuid('feishu-session', X.appId, m.messageId);
      const session = await db.session.findUniqueOrThrow({ where: { id: sessionId } });
      assert.equal(session.prompt, words, "the owner's own words");
      assert.deepEqual(textsTo(m.messageId), [await receiptOf(session)]);
      assert.deepEqual(await opening(sessionId), [[`initial-${sessionId}`, translations.get(words), words, 'DONE', 'zh-Hans']]);
      const turn = await db.conversationTurn.findFirstOrThrow({ where: { sessionId }, include: { attachments: true } });
      assert.equal(turn.attachments.length, files, 'the image goes with the opening message');

      const once = await written();
      await again(m.eventId);
      assert.deepEqual(await written(), once, 'handled twice: one session, one turn, and not translated again');
      assert.equal(textsTo(m.messageId).length, 1);

      const received = await handed(sessionId);
      assert.ok(received.includes(translations.get(words)!), received);
      assert.ok(!received.includes(words), 'the agent is not handed the untranslated words');
      assert.equal((await opening(sessionId)).length, 1, 'the claim lays no second opening down');
    }
  });

  await t.test('(15) Translation on: a message that cannot be translated is refused in the chat and starts nothing', async () => {
    for (const content of [{ text: '翻译不了这一条' }, withImage('翻译不了这一条')]) {
      const before = await written();
      const m = await dm(content);
      assert.deepEqual(textsTo(m.messageId), ["Orbit didn't start a session: Couldn't translate, so it wasn't sent."]);
      assert.deepEqual(await written(), { ...before, translatorCalls: before.translatorCalls + 1 }, 'nothing is left for an agent');
    }
  });
});
