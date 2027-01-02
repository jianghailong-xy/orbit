/**
 * The owner's direct messages to their DingTalk bot (docs/design/dingtalk-bot.md §4, §5; migration 2440), against a real
 * PostgreSQL that `scripts/run-pg-spec.sh` migrates from empty, the production apiserver (`build/main.js`) and the fake
 * DingTalk (test-support/). Every message goes down the app's connection, through the inbox and the router. What it is held to:
 *
 *   (1) a code binds whoever sends it by their senderStaffId, once; without one nobody is bound and the code still works;
 *       an expired code and one posted in a group bind nobody;
 *   (2) a stranger's message gets one line and writes nothing beyond the inbox row; so does one before there is an owner;
 *   (3) rule 5: with no current session an unquoted message starts one, in the default workspace or the only one;
 *   (4) rule 4: the next one continues it;
 *   (5) rule 3: /new starts another, which becomes the current one;
 *   (6) rule 1: a quote goes to the quoted message's session, which becomes the current one;
 *   (7) rule 2: a quote without an id, or with one that is unknown or another chat's, goes nowhere and is answered so;
 *   (8) rules 4 and 5: after two sessions posted in turn an unquoted message reaches neither and starts one; so does one
 *       written within seconds of another session's post, or while such a post is being sent;
 *   (9) rule 5 again: with the current session ended a message starts one, also when a session posted since; a quote of an
 *       ended session revives it, and one of a session in Trash is refused;
 *   (10) a message routed twice has one session, one turn, one binding and one answer;
 *   (11) nothing a message names reaches another account's;
 *   (12) a message that is not text, one over the quota and one of an app switched off reach no session; no log line has a
 *       message's words or a code;
 *   (13) with Settings › Translation on, a message that starts a session (with and without /new) reaches the agent in the
 *       agent's language with the owner's words kept beside it; one that cannot be translated starts nothing and is
 *       refused in the chat; each handled twice does it once; with Translation off it goes as written.
 *   (15) with a model chosen for new sessions, they run on it; one that could not start is refused when it is saved, and one
 *       that no longer can is refused in the chat, with nothing else run in its place;
 *   (16) a session that starts is said at once, once; a quote of that continues it, which says nothing more;
 *   (17) a turn that fails is answered in plain words, with or without a text of its own, never with its raw error; one the
 *       server sends again is said to be, and its last failure follows;
 *   (18) /switch makes the linked session the current one, also one that ended or was never in the chat, and gives it no turn;
 *       without a link, or with one that is unknown, in Trash, followed by a group or another member's private one, nothing is switched;
 *   (19) a picture, alone or in a rich text, goes with the message that starts or continues a session, once however often it is
 *       handled; one that cannot be fetched refuses the message whole and nothing of it is kept;
 *   (20) /help and help are answered with what can be sent, and the current session stays; with more words, or help under a
 *       quote or with a picture, they are a message like any other.
 *
 *   bash scripts/run-pg-spec.sh src/apiserver/src/dingtalk/dingtalk-direct.pg.spec.ts
 */
import assert from 'node:assert/strict';
import { createHash, randomUUID } from 'node:crypto';
import { mkdtemp, readdir, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { setTimeout as sleep } from 'node:timers/promises';
import { uuidToBase62 } from '@orbit/shared';
import { call } from '../auth/pat-test-apiserver';
import { sha256 } from '../common/crypto.util';
import { startDeepSeekStub } from '../test-support/deepseek-stub';
import { DINGTALK_DIRECT_REPLIES as SAYS, dingtalkSessionId } from './dingtalk-direct.service';
import { DINGTALK_GROUP_REPLIES } from './dingtalk-group.service';
import { DINGTALK_OWNER_REPLIES as OWNER } from './dingtalk-owner.service';
import { DINGTALK_IMAGE_REFUSALS } from './dingtalk-images';
import { DOWNLOAD_FILE_PATH } from './dingtalk-protocol';
import { PNG, directChat, picture, richText, until, type ChatAccount } from './test-support/direct-chat';

const URL = process.env.COORDINATOR_PG_URL;
const RUN = randomUUID().slice(0, 8);

test('DingTalk: the owner starts and continues sessions by direct message, and an ambiguous message starts a new one', {
  skip: !URL, concurrency: 1, timeout: 600_000,
}, async (t) => {
  // The translator, for (13): what it answers a message with, or the status it fails with. Nothing else is answered.
  const translations = new Map<string, string>();
  const translator = await startDeepSeekStub(({ body }) => {
    const [system, message] = body.messages ?? [];
    const text = message?.content.replace(/^<source_text>\n([\s\S]*)\n<\/source_text>$/, '$1') ?? '';
    return system?.content.startsWith('You are a translator.') ? translations.get(text) ?? 400 : 500;
  });
  t.after(() => translator.stop());
  const translatorCalls = () => translator.calls.filter((c) => c.body.messages?.[0].content.startsWith('You are a translator.')).length;
  // Plain-message routing suite (`liveReplies: false`); live in-place card progression is covered in dingtalk-progress.pg.spec.ts.
  const chat = await directChat(t, URL!, 20, { liveReplies: false });
  const { db, sql, fake, dm, again, post, age, session, turns, sessions } = chat;
  const alice = await chat.account('alice', null);
  const other = await chat.account('other');
  const third = await chat.account('third');
  const filesDir = await mkdtemp(path.join(tmpdir(), 'dingtalk-files-'));
  t.after(() => rm(filesDir, { recursive: true, force: true }));
  await chat.start({ ORBIT_DRIVE_DIR: filesDir, DEEPSEEK_API_KEY: 'stub-key', DEEPSEEK_BASE_URL: translator.url });
  const codes: string[] = [];
  const newCode = async (a: ChatAccount): Promise<string> => {
    const reply = await chat.settings(a, 'POST', undefined, '/connect-codes');
    assert.equal(reply.status, 201, reply.text);
    codes.push(reply.json.code);
    return reply.json.code;
  };
  const said = (a: ChatAccount, where = a.chat) => fake.answersIn(where).at(-1);
  /** An unquoted message starts a session of its own, and no other session gets a turn. */
  const startsOne = async (row: Awaited<ReturnType<typeof dm>>, a: ChatAccount, before: number) => {
    assert.deepEqual([row.decision, row.sessionId, row.answer], ['START', dingtalkSessionId(a.appId, row.msgId), null]);
    assert.ok((await sessions(a)).some((s) => s.id === row.sessionId), 'the session was made');
    assert.equal(await db.conversationTurn.count(), before, 'no session got a turn');
  };
  /** A message reaches no session, and the bot says `words`. */
  const nowhere = async (row: Awaited<ReturnType<typeof dm>>, words: string, before: number) => {
    assert.deepEqual([row.decision, row.sessionId, row.answer, row.answerState], ['ANSWER', null, words, 'SENT']);
    assert.equal(await db.conversationTurn.count(), before, 'no session got a turn');
  };

  await t.test('(1) a code binds by senderStaffId, once; without one, expired, or posted in a group it binds nobody', async () => {
    const code = await newCode(alice);
    assert.equal((await dm(alice, code, { staffId: null })).answer, OWNER.publishFirst);
    assert.equal((await chat.app(alice)).ownerStaffId, null, 'the encrypted senderId is no substitute');

    const bound = await dm(alice, ` ${code.slice(0, 4)}-${code.slice(4).toLowerCase()} `);
    assert.equal(said(alice), OWNER.connected);
    const row = await chat.app(alice);
    assert.deepEqual([row.ownerStaffId, row.ownerCorpId, row.ownerName], [alice.staff, 'corp-1', 'Alice Example']);
    assert.equal(await db.dingTalkConnectCode.count({ where: { appId: alice.appId } }), 0);
    assert.equal(bound.payload !== null && (await db.session.count()), 0);
    assert.equal((await dm(alice, code, { staffId: 'staff-mallory', chat: 'chat-mallory' })).answer, OWNER.invalid, 'a code works once');
    assert.equal((await chat.app(alice)).ownerStaffId, alice.staff);

    const expired = await newCode(alice);
    await sql.query(`UPDATE dingtalk_connect_code SET expires_at = now() - interval '1 second' WHERE app_id = $1`, [alice.appId]);
    assert.equal((await dm(alice, expired, { staffId: 'staff-mallory', chat: 'chat-mallory' })).answer, OWNER.expired);

    const replaced = await newCode(alice);
    const inGroup = await newCode(alice);
    assert.equal((await dm(alice, replaced, { staffId: 'staff-mallory', chat: 'chat-mallory' })).answer, OWNER.invalid, 'another code drops it');
    assert.equal((await dm(alice, inGroup, { group: true, chat: 'group-1' })).answer, OWNER.group);
    assert.equal((await dm(alice, inGroup, { staffId: 'staff-mallory', chat: 'chat-mallory' })).answer, OWNER.invalid);
    assert.equal((await chat.app(alice)).ownerStaffId, alice.staff);
  });

  await t.test('(2) a stranger’s message is answered with one line and writes nothing beyond the inbox row', async () => {
    const TABLES = ['session', 'conversation_turn', 'run_event', 'activity', 'dingtalk_connect_code', 'dingtalk_thread', 'dingtalk_message', 'dingtalk_outbox'];
    const state = async () => {
      const { lastMessageAt: _at, updatedAt: _updated, ...app } = await chat.app(alice);
      const counts = await Promise.all(TABLES.map(async (name) => (await sql.query(`SELECT count(*)::int AS n FROM "${name}"`)).rows[0].n));
      return { app, counts };
    };
    const before = await state();
    for (const [text, o] of [['Fix the export bug', {}], ['/new Fix it', {}], ['/help', {}], ['yes', { quote: 'sent-unknown' }], ['hello', { staffId: null }]] as const) {
      const at = fake.answersIn('chat-stranger').length;
      const row = await dm(alice, text, { staffId: 'staff-stranger', chat: 'chat-stranger', ...o });
      assert.deepEqual([row.decision, row.answer], ['ANSWER', OWNER.stranger], text);
      assert.deepEqual(fake.answersIn('chat-stranger').slice(at), [OWNER.stranger], 'one line');
    }
    assert.equal((await dm(alice, 'hello', { group: true, chat: 'group-1', over: { senderCorpId: 'corp-2' } })).answer, DINGTALK_GROUP_REPLIES.notAllowed);
    assert.deepEqual(await state(), before);

    await sql.query('UPDATE dingtalk_app SET owner_staff_id = NULL WHERE id = $1', [third.appId]);
    assert.equal((await dm(third, 'hello')).answer, OWNER.noOwner);
    await sql.query('UPDATE dingtalk_app SET owner_staff_id = $2 WHERE id = $1', [third.appId, third.staff]);
    assert.equal((await sessions(third)).length, 0);
  });

  let a = '';
  let b = '';
  await t.test('(3) rule 5: with no current session, an unquoted message starts one', async () => {
    const row = await dm(alice, 'Fix the export bug');
    const [made, ...more] = await sessions(alice);
    a = made.id;
    assert.equal(more.length, 0);
    assert.deepEqual([row.decision, row.sessionId, row.answer], ['START', a, null]);
    assert.equal(a, dingtalkSessionId(alice.appId, row.msgId));
    assert.deepEqual([made.prompt, made.workspaceId, made.openedBy, made.openingSenderClient], ['Fix the export bug', alice.workspaceId, 'DINGTALK', 'dingtalk']);
    const [activity] = await db.activity.findMany({ where: { credentialKind: 'DINGTALK' } });
    assert.deepEqual([activity.type, activity.actorId, (activity.payload as { sessionId: string }).sessionId], ['dingtalk.session.created', alice.ownerId, a]);
    const thread = await db.dingTalkThread.findFirstOrThrow({ where: { sessionId: a } });
    assert.equal(thread.lastSpokenAt!.getTime(), (row.payload as { createAt: number }).createAt);

    // Two workspaces and none chosen: Orbit does not pick one.
    const second = await db.workspace.create({ data: { ownerId: third.ownerId, runnerId: third.runnerId, name: 'second', enabled: true } });
    assert.equal((await dm(third, 'Start here')).answer, SAYS.chooseWorkspace);
    assert.equal(await db.dingTalkThread.count({ where: { appId: third.appId } }), 0);
    assert.equal((await chat.settings(third, 'PATCH', { defaultWorkspaceId: second.id })).status, 200);
    await dm(third, 'Start here');
    assert.deepEqual((await sessions(third)).map((s) => s.workspaceId), [second.id]);
  });

  await t.test('(4) rule 4: an unquoted message continues the live current session', async () => {
    await post(alice, a);
    const row = await dm(alice, 'yes, go ahead');
    assert.deepEqual([row.decision, row.sessionId], ['CURRENT', a]);
    const [turn] = await turns(a);
    assert.deepEqual([turn.content, turn.senderClient], ['yes, go ahead', 'dingtalk']);
    assert.equal((await sessions(alice)).length, 1);
    assert.equal(await db.activity.count({ where: { type: 'dingtalk.session.turn', actorId: alice.ownerId } }), 1);
  });

  await t.test('(5) rule 3: /new starts a session, which becomes the current one', async () => {
    const before = await db.conversationTurn.count();
    await nowhere(await dm(alice, '/new  '), SAYS.newUsage, before);
    // a last posted a minute ago, so what follows cannot be about that.
    await age(alice, 60);
    const row = await dm(alice, '/new Write the release notes');
    assert.equal(row.decision, 'START');
    b = row.sessionId!;
    assert.notEqual(b, a);
    assert.equal((await db.session.findUniqueOrThrow({ where: { id: b } })).prompt, 'Write the release notes');
    assert.equal((await dm(alice, 'keep them short')).sessionId, b);
  });

  await t.test('(6) rule 1: a quote goes to its message’s session, which becomes the current one', async () => {
    const key = await post(alice, a);
    await post(alice, b);
    const row = await dm(alice, 'use the second option', { quote: key });
    assert.deepEqual([row.decision, row.sessionId], ['QUOTED', a]);
    assert.equal((await turns(a)).at(-1)!.content, 'use the second option');
    // As though it had all been said a while ago: b has not posted since.
    await age(alice, 60);
    assert.deepEqual([(await dm(alice, 'and the third')).sessionId, (await turns(b)).length], [a, 1]);
  });

  await t.test('(7) rule 2: a quote with no id, or one that names nothing Orbit sent in this chat, goes nowhere', async () => {
    const key = await post(alice, a);
    const before = await db.conversationTurn.count();
    for (const [quote, where] of [[null, alice.chat], ['sent-unknown', alice.chat], [key, 'another-chat']] as const) {
      await nowhere(await dm(alice, 'yes', { quote, chat: where }), SAYS.unknownQuote, before);
      assert.equal(said(alice, where), SAYS.unknownQuote);
    }
  });

  await t.test('(8) rules 4 and 5: an unquoted message another session’s post makes ambiguous reaches neither, and starts one', async () => {
    // The owner spoke to a; then both posted, one after the other.
    await age(alice, 60);
    await post(alice, a);
    await post(alice, b);
    let before = await db.conversationTurn.count();
    const fresh = await dm(alice, 'yes, go ahead');
    await startsOne(fresh, alice, before);
    // It is the current one now, so what follows goes to it.
    await age(alice, 60);
    assert.equal((await dm(alice, 'yes!')).sessionId, fresh.sessionId);
    assert.deepEqual((await turns(fresh.sessionId!)).map((x) => x.content), ['yes!']);

    // b posted, the owner quoted a a second later and wrote on: they may not have seen b's post.
    const key = await post(alice, a);
    await post(alice, b);
    await dm(alice, 'this one', { quote: key });
    before = await db.conversationTurn.count();
    await startsOne(await dm(alice, 'and another thing'), alice, before);
    // The same words written a minute after that post are for a, once a is current again.
    await age(alice, 60);
    await dm(alice, 'back to this one', { quote: key });
    before = await db.conversationTurn.count();
    await sql.query(`UPDATE dingtalk_message SET posted_at = posted_at - interval '1 minute' WHERE app_id = $1`, [alice.appId]);
    assert.deepEqual([(await dm(alice, 'and another thing')).sessionId, await db.conversationTurn.count()], [a, before + 1]);
    // It is the message's own time that counts, not when it was handled: this one was written just after b's post.
    await age(alice, 120);
    const [{ at }] = (await sql.query('SELECT max(posted_at) AS at FROM dingtalk_message WHERE session_id = $1', [b])).rows;
    await sql.query('UPDATE dingtalk_thread SET last_spoken_at = $2 WHERE session_id = $1', [a, new Date(at.getTime() + 1_000)]);
    await startsOne(await dm(alice, 'late', { createAt: at.getTime() + 2_000 }), alice, before + 1);

    // A post still on its way counts: whether it is in the chat already is not known.
    await age(alice, 60);
    await dm(alice, 'this one again', { quote: key });
    await age(alice, 60);
    before = await db.conversationTurn.count();
    const under = await db.dingTalkMessage.create({ data: { id: randomUUID(), appId: alice.appId, conversationId: alice.chat, sessionId: b } });
    await startsOne(await dm(alice, 'go on'), alice, before);
    await db.dingTalkMessage.delete({ where: { id: under.id } });
  });

  await t.test('(9) an ended current session is not continued unquoted; a quote revives it, but not from Trash', async () => {
    const ended = await session(other, 'an ended session', { ended: true });
    const started = await dm(other, 'something else');
    assert.equal(started.decision, 'START');
    assert.equal((await turns(ended)).length, 0);

    const endedLater = await session(other, 'ended after it posted', { ended: true, spokenAgo: 1 });
    const key = await post(other, endedLater);
    const before = await db.conversationTurn.count();
    await startsOne(await dm(other, 'thanks'), other, before);

    assert.deepEqual((await dm(other, 'one more thing', { quote: key })).sessionId, endedLater);
    assert.equal((await db.session.findUniqueOrThrow({ where: { id: endedLater } })).finishedAt, null, 'revived');
    assert.deepEqual((await turns(endedLater)).map((x) => x.content), ['one more thing']);

    const trashed = await session(other, 'in Trash', { ended: true });
    const trashedKey = await post(other, trashed);
    await sql.query('UPDATE session SET deleted_at = now() WHERE id = $1', [trashed]);
    const refused = await dm(other, 'hello?', { quote: trashedKey });
    assert.equal(refused.answer, SAYS.notSent('the session is in Trash; restore it before sending a message'));
    assert.equal(said(other), refused.answer);
    assert.equal((await turns(trashed)).length, 0);
  });

  await t.test('(10) a message routed twice has one session, one turn, one binding and one answer', async () => {
    const d = await chat.account('dave', null);
    const code = await newCode(d);
    const bound = await dm(d, code);
    await sql.query('UPDATE dingtalk_app SET owner_name = $2 WHERE id = $1', [d.appId, 'Renamed']);
    const opened = await dm(d, 'Start something');
    const key = await post(d, opened.sessionId!);
    const quoted = await dm(d, 'continue', { quote: key });
    const unquoted = await dm(d, 'and more');
    const asked = await dm(d, 'what?', { quote: null });
    const rows = [bound, opened, quoted, unquoted, asked];
    const state = async () => ({
      sessions: (await sessions(d)).map((s) => s.id),
      turns: (await turns(opened.sessionId!)).map((x) => x.content),
      activities: await db.activity.count({ where: { actorId: d.ownerId, credentialKind: 'DINGTALK' } }),
      threads: await db.dingTalkThread.findMany({ where: { appId: d.appId } }),
      owner: (await chat.app(d)).ownerName,
      answers: fake.answersIn(d.chat),
    });
    const once = await state();
    assert.deepEqual([once.turns, once.activities, once.answers], [['continue', 'and more'], 3, [OWNER.connected, SAYS.unknownQuote]]);
    // A session posts in between, so deciding afresh would come out otherwise.
    const second = await session(d, 'another', { spokenAgo: 600 });
    await post(d, second);
    const { threads, ...after } = await state();
    for (const row of rows) {
      const routed = await again(d, row.msgId);
      assert.deepEqual([routed.decision, routed.sessionId, routed.answer, routed.answerState], [row.decision, row.sessionId, row.answer, row.answerState]);
    }
    const { threads: threadsAfter, ...twice } = await state();
    assert.deepEqual(twice, after);
    assert.deepEqual(threadsAfter, threads);
    // Another push of the same message is not a second row either.
    const connection = fake.open(d.clientId)[0];
    assert.equal((await fake.message(connection, unquoted.payload)).code, 200);
    assert.equal(await db.dingTalkInboundEvent.count({ where: { appId: d.appId } }), rows.length);
  });

  await t.test('(11) nothing a message names reaches another account', async () => {
    const theirs = await session(other, 'theirs');
    const theirKey = await post(other, theirs);
    const theirsBefore = { sessions: (await sessions(other)).length, turns: await db.conversationTurn.count({ where: { session: { ownerId: other.ownerId } } }) };

    // [isolation:connect-code] another account's code is no code for this bot, and still works for its own.
    const code = await newCode(other);
    assert.equal((await dm(alice, code, { staffId: 'staff-mallory', chat: 'chat-mallory' })).answer, OWNER.invalid);
    assert.equal((await chat.app(alice)).ownerStaffId, alice.staff);
    // [isolation:group-code] nor is it dropped when it is seen in a group of this bot's.
    assert.equal((await dm(alice, code, { group: true, chat: 'group-1', over: { senderCorpId: 'corp-2' } })).answer, DINGTALK_GROUP_REPLIES.notAllowed);
    assert.equal(await db.dingTalkConnectCode.count({ where: { appId: other.appId } }), 1);

    // [isolation:continue] the id of a message another account's bot sent, even in a chat of the same name.
    const before = await db.conversationTurn.count();
    await nowhere(await dm(alice, 'yes', { quote: theirKey, chat: other.chat }), SAYS.unknownQuote, before);
    // A row that names their session under this app reaches nothing either: the turn is written as the app's account.
    await db.dingTalkMessage.create({ data: { id: randomUUID(), appId: alice.appId, conversationId: alice.chat, sessionId: theirs, messageKey: `forged-${RUN}`, postedAt: new Date(0) } });
    const forged = await dm(alice, 'yes', { quote: `forged-${RUN}` });
    assert.match(forged.answer ?? '', /^Your message was not sent: /);

    // [isolation:switch] a link to their session switches to nothing.
    await nowhere(await dm(alice, `/switch https://orbit.test/sessions/${uuidToBase62(theirs)}`), SAYS.switchUnknown, before);
    assert.equal(await db.dingTalkThread.count({ where: { appId: alice.appId, sessionId: theirs } }), 0);

    // [isolation:start] a default workspace that is another account's is not used, and cannot be chosen.
    assert.equal((await chat.settings(alice, 'PATCH', { defaultWorkspaceId: other.workspaceId })).status, 404);
    await sql.query('UPDATE dingtalk_app SET default_workspace_id = $2 WHERE id = $1', [alice.appId, other.workspaceId]);
    const row = await dm(alice, '/new In my own workspace');
    assert.equal((await db.session.findUniqueOrThrow({ where: { id: row.sessionId! } })).workspaceId, alice.workspaceId);

    assert.deepEqual({ sessions: (await sessions(other)).length, turns: await db.conversationTurn.count({ where: { session: { ownerId: other.ownerId } } }) }, theirsBefore);
  });

  await t.test('(12) no text, over the quota or switched off: no session; and no words or codes in the log', async () => {
    const before = await db.conversationTurn.count();
    await nowhere(await dm(alice, '', { over: { msgtype: 'audio', text: undefined, content: { downloadCode: 'x' } } }), SAYS.unsupported, before);
    const at = fake.requests.length;
    const quota = await dm(alice, '', { over: { text: undefined, errorCode: 20001 } });
    assert.equal(quota.decision, null);
    assert.equal(fake.requests.length, at, 'and no call is spent on it');
    // Off, the app's connection goes; what it had already delivered is dropped.
    const id = await chat.push(alice, 'words for the log');
    await chat.processed(alice, id);
    const turnsNow = await db.conversationTurn.count();
    await sql.query('UPDATE dingtalk_app SET enabled = false WHERE id = $1', [alice.appId]);
    await sql.query(`UPDATE dingtalk_inbound_event SET processed_at = NULL, lease_until = NULL, decision = NULL, session_id = NULL, msg_id = msg_id || '-off' WHERE app_id = $1 AND msg_id = $2`, [alice.appId, id]);
    assert.equal((await chat.processed(alice, `${id}-off`, 2)).decision, null);
    assert.equal(await db.conversationTurn.count(), turnsNow);

    const logs = chat.logs();
    for (const words of [...codes, 'words for the log', 'Fix the export bug', 'and another thing', alice.clientSecret, ...fake.credentials]) {
      assert.ok(!logs.includes(words), 'the log has a message’s words, a code or a credential');
    }
  });

  await t.test('(13) Translation: an opening reaches the agent translated, or is refused in the chat and starts nothing', async () => {
    const z = await chat.account('zoe');
    const translation = (translationEnabled: boolean) => db.user.update({
      where: { id: z.ownerId }, data: { preferences: { translationEnabled, translationLanguage: 'zh-Hans' } },
    });
    const token = `dingtalk-zoe-${randomUUID()}`;
    await db.runner.update({ where: { id: z.runnerId }, data: { tokenHash: sha256(token) } });
    const runner = async (method: string, path: string, body?: unknown) => {
      const reply = await call(chat.server(), method, `/api/runner/sessions/${path}`, token, body);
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
    const opening = async (sessionId: string) => {
      const all = await db.conversationTurn.findMany({ where: { sessionId } });
      return all.map((x) => [x.clientTurnId, x.content, x.displayPrompt, x.translationState, x.translationLang]);
    };
    const state = async () => ({
      sessions: (await sessions(z)).map((s) => s.id),
      turns: await db.conversationTurn.count({ where: { session: { ownerId: z.ownerId } } }),
      threads: await db.dingTalkThread.findMany({ where: { appId: z.appId }, orderBy: { createdAt: 'asc' } }),
      activities: await db.activity.count({ where: { actorId: z.ownerId } }),
      answers: fake.answersIn(z.chat),
      translatorCalls: translatorCalls(),
    });

    // On: without /new, then with it.
    await translation(true);
    translations.set('修复导出的错误', 'Fix the export bug, translated');
    translations.set('写发布说明', 'Write the release notes, translated');
    for (const [text, words] of [['修复导出的错误', '修复导出的错误'], ['/new 写发布说明', '写发布说明']] as const) {
      const row = await dm(z, text);
      assert.deepEqual([row.decision, row.answer], ['START', null], text);
      const id = row.sessionId!;
      assert.equal((await db.session.findUniqueOrThrow({ where: { id } })).prompt, words, 'the owner’s own words');
      assert.deepEqual(await opening(id), [[`initial-${id}`, translations.get(words), words, 'DONE', 'zh-Hans']]);
      const once = await state();
      assert.ok(once.threads.find((x) => x.sessionId === id)?.lastSpokenAt, 'the session belongs to the chat');
      await again(z, row.msgId);
      assert.deepEqual(await state(), once, 'handled twice: one session, one turn, one thread, and not translated again');
      const received = await handed(id);
      assert.ok(received.includes(translations.get(words)!), received);
      assert.ok(!received.includes(words), 'the agent is not handed the untranslated words');
      assert.equal((await opening(id)).length, 1, 'the claim lays no second opening down');
    }
    // A worker that died after the session was written and before it was the chat's: the next one completes it.
    translations.set('检查构建', 'Check the build, translated');
    const cut = await dm(z, '/new 检查构建');
    const whole = await state();
    await sql.query('UPDATE dingtalk_thread SET last_spoken_at = NULL WHERE session_id = $1', [cut.sessionId]);
    await sql.query(`DELETE FROM activity WHERE payload->>'messageId' = $1`, [cut.msgId]);
    await again(z, cut.msgId);
    assert.deepEqual(await state(), whole);

    // A failure is said in the chat, once, and leaves nothing for an agent.
    const refusal = SAYS.notStarted("Couldn't translate, so it wasn't sent");
    for (const text of ['/new 翻译不了这一条', '翻译不了这一条']) {
      // Without /new a message starts a session only when the chat has no live one.
      if (!text.startsWith('/new')) await sql.query('DELETE FROM dingtalk_thread WHERE app_id = $1', [z.appId]);
      const before = await state();
      const row = await dm(z, text);
      assert.deepEqual([row.decision, row.answer, row.answerState], ['START', refusal, 'SENT'], text);
      const refused = await state();
      assert.deepEqual(refused, { ...before, answers: [...before.answers, refusal], translatorCalls: before.translatorCalls + 1 });
      // Even once the translator is back, the message the owner was told was not sent is not sent.
      translations.set('翻译不了这一条', 'Translated too late');
      await again(z, row.msgId);
      translations.delete('翻译不了这一条');
      assert.deepEqual(await state(), refused);
    }
    // A worker that died before it kept the refusal told nobody: handled again, the message may start its session, in this chat.
    const untold = await dm(z, '/new 稍后再试');
    assert.equal(untold.answer, refusal);
    await sql.query('UPDATE dingtalk_inbound_event SET answer = NULL, answer_state = NULL WHERE app_id = $1 AND msg_id = $2', [z.appId, untold.msgId]);
    translations.set('稍后再试', 'Try again later, translated');
    assert.equal((await again(z, untold.msgId)).answer, null);
    assert.equal((await opening(untold.sessionId!))[0][1], 'Try again later, translated');
    assert.ok((await db.dingTalkThread.findFirstOrThrow({ where: { sessionId: untold.sessionId! } })).lastSpokenAt);

    // Off: as written, and the translator is not asked.
    await translation(false);
    const calls = translatorCalls();
    const plain = await dm(z, '/new 原样发送');
    const made = await db.session.findUniqueOrThrow({ where: { id: plain.sessionId! } });
    assert.deepEqual([made.prompt, await opening(made.id), translatorCalls()], ['原样发送', [], calls]);

    const logs = chat.logs();
    for (const words of [...translations.keys(), ...translations.values(), '翻译不了这一条', '原样发送']) assert.ok(!logs.includes(words), 'the log has a message’s words');
  });

  await t.test('(14) the answer to an unknown quote says whose message to quote', () => {
    assert.match(SAYS.unknownQuote, /Quote one of this bot's replies, not a message of your own/);
  });

  await t.test('(15) a new session runs on the model chosen for them, and on nothing else once it cannot', async () => {
    const m = await chat.account('model');
    const key = await chat.providerKey(m, 'mine');
    const theirs = await chat.providerKey(other, 'theirs');
    const patch = (newSessionModel: unknown) => chat.settings(m, 'PATCH', { newSessionModel });
    const saved = async () => (await chat.settings(m, 'GET')).json.app.newSessionModel;
    const started = async (text: string) => {
      const row = await dm(m, `/new ${text}`);
      assert.equal(row.decision, 'START', row.answer ?? '');
      const { engine, provider, model } = await db.session.findUniqueOrThrow({ where: { id: row.sessionId! } });
      return { engine, provider, model };
    };
    assert.equal(await saved(), null);
    const asBefore = await started('Unset');
    assert.notEqual(asBefore.provider, key.slug);

    const chosen = { engine: 'claude', provider: key.slug, model: 'glm-5.3-air' };
    const reply = await patch(chosen);
    assert.equal(reply.status, 200, reply.text);
    assert.deepEqual(reply.json.app.newSessionModel, chosen);
    assert.deepEqual(await started('Chosen'), chosen);
    // Other changes leave it alone.
    assert.deepEqual((await chat.settings(m, 'PATCH', { enabled: true })).json.app.newSessionModel, chosen);

    // Refused when saved, and what was saved stays.
    for (const [what, bad] of [
      ['a model the key does not offer', { ...chosen, model: 'claude-opus-5' }],
      ['an engine the key does not run on', { ...chosen, engine: 'codex' }],
      ['no such engine', { ...chosen, engine: 'nothing' }],
      ['another account’s key', { ...chosen, provider: theirs.slug }],
      ['an engine’s own sign-in', { engine: 'claude', provider: 'claude', model: null }],
      ['no model named, not even null', { engine: 'claude', provider: key.slug }],
      ['no provider', { engine: 'claude', model: null }],
      ['not an object', 'claude'],
    ] as const) {
      const refused = await patch(bad);
      assert.equal(refused.status, 400, `${what}: ${refused.text}`);
      assert.deepEqual(await saved(), chosen, what);
    }

    // No model is the key's own default, which dispatch resolves.
    assert.equal((await patch({ ...chosen, model: null })).status, 200);
    assert.deepEqual(await started('The default model'), { ...chosen, model: null });

    // Turned off, then removed: said in the chat, and no session is made on something else.
    const before = (await sessions(m)).length;
    await db.modelProvider.update({ where: { id: key.id }, data: { enabled: false } });
    const off = await dm(m, '/new Turned off');
    assert.match(off.answer ?? '', /^The session was not started: provider not available/);
    await db.modelProvider.delete({ where: { id: key.id } });
    assert.match((await dm(m, '/new Removed')).answer ?? '', /^The session was not started: provider not available/);
    assert.equal((await sessions(m)).length, before);

    assert.equal((await patch(null)).status, 200);
    assert.equal(await saved(), null);
    assert.notEqual((await started('Unset again')).provider, key.slug);
  });

  await t.test('(16) a session that starts is said at once, once; a quote of that continues it', async () => {
    const n = await chat.account('nina');
    const line = async (sessionId: string) => (await db.dingTalkOutbox.findMany({ where: { sessionId } })).map((r) => r.text);
    const words = SAYS.started;
    const first = await dm(n, 'The first one');
    assert.deepEqual(await line(first.sessionId!), [words]);
    const second = await dm(n, '/new The second one');
    assert.deepEqual(await line(second.sessionId!), [words]);
    const { title } = await db.session.findUniqueOrThrow({ where: { id: second.sessionId! } });
    assert.equal(chat.started().filter((x) => x.includes(`**${title}**`) && x.includes(words) && x.includes('[Open in Orbit](')).length, 1);
    await again(n, second.msgId);
    assert.deepEqual(await line(second.sessionId!), [words], 'handled twice, it is said once');

    const { id } = await db.dingTalkOutbox.findFirstOrThrow({ where: { sessionId: second.sessionId! } });
    const { messageKey } = await db.dingTalkMessage.findUniqueOrThrow({ where: { id } });
    const more = await dm(n, 'And this too', { quote: messageKey });
    assert.deepEqual([more.decision, more.sessionId], ['QUOTED', second.sessionId]);
    assert.deepEqual(await line(second.sessionId!), [words], 'a message that continues a session is not announced');
  });

  await t.test('(17) a failed turn is answered in plain words, whatever it said, and a retry is said to be one', async () => {
    const f = await chat.account('fred');
    const key = await chat.providerKey(f, 'fred');
    assert.equal((await chat.settings(f, 'PATCH', { newSessionModel: { engine: 'claude', provider: key.slug, model: 'glm-5.3' } })).status, 200);
    const raw = 'Failed to authenticate. API Error: 401 {"code":401,"msg":"account overdue bills","request_id":"r-1"}';
    const replies = async (sessionId: string) => (await db.dingTalkOutbox.findMany({ where: { sessionId }, orderBy: { createdAt: 'asc' } }))
      .map((r) => r.text).filter((text) => !text.startsWith('Started'));
    const told = (sessionId: string, count: number) => until(`${count} replies`, async () => {
      const all = await replies(sessionId);
      return all.length >= count ? all : null;
    });
    const refused = { status: 'FAILED', result: raw, error: raw, failure: { kind: 'ACCOUNT_ACTION_REQUIRED', said: raw }, admission: true };
    const expected = 'Failed · Key fred account needs attention\n\nKey fred said: "account overdue bills". Fix it in your Key fred account, then retry. '
      + 'Or choose another model for new sessions in Settings → Integrations → DingTalk.';

    for (const text of [raw, null]) {
      const { sessionId } = await dm(f, `/new Says ${text === null ? 'nothing' : 'the raw error'}`);
      const turnId = await chat.firstTurn(sessionId!);
      assert.equal((await chat.runTurn(sessionId!, turnId, text, f, refused)).status, 200);
      assert.deepEqual(await told(sessionId!, 1), [expected]);
      await until('it is sent', () => chat.sent().some((x) => x.includes(expected) && x.endsWith(`/sessions/${uuidToBase62(sessionId!)})`)));
      await chat.complete(sessionId!, turnId, f, refused);
      await sleep(300);
      assert.deepEqual(await replies(sessionId!), [expected], 'a completion posted again says nothing more');
    }

    // The engine broke before anything ran: the server sends the message again, which is said once; the last failure follows.
    const { sessionId } = await dm(f, '/new Breaks');
    const broke = { status: 'FAILED', result: null, error: 'engine exited', failureCode: 'ENGINE_EXITED', admission: true, numTurns: 0 };
    assert.equal((await chat.runTurn(sessionId!, await chat.firstTurn(sessionId!), null, f, broke)).status, 200);
    assert.match((await told(sessionId!, 1))[0], /^Failed · Orbit hit a problem\n\n.* Trying again in about 1 min\.$/);
    const { id } = await db.dingTalkOutbox.findFirstOrThrow({ where: { sessionId: sessionId!, text: { startsWith: 'Failed' } } });
    await chat.settled(id, 'SENT');
    const { messageKey } = await db.dingTalkMessage.findUniqueOrThrow({ where: { id } });
    const next = await dm(f, 'Try it now', { quote: messageKey });
    assert.deepEqual([next.decision, next.answer], ['QUOTED', null]);
    await db.session.update({ where: { id: sessionId! }, data: { retryAt: null, retryAttempts: 1 } });
    assert.equal((await chat.runTurn(sessionId!, (await chat.turns(sessionId!)).at(-1)!.id, null, f, broke)).status, 200);
    const all = await told(sessionId!, 2);
    assert.match(all[1], /^Failed · Orbit hit a problem\n\n/);
    assert.doesNotMatch(all[1], /Trying again/);
  });

  await t.test('(18) /switch makes the linked session the current one', async () => {
    const g = await chat.account('gina');
    const link = (id: string, before = '') => `https://orbit.test${before}/sessions/${uuidToBase62(id)}`;
    /** A session the chat has not seen, as one started in Orbit. */
    const elsewhere = async (title: string, o: { ended?: boolean } = {}) => {
      const id = await session(g, title, o);
      await db.dingTalkThread.deleteMany({ where: { sessionId: id } });
      return id;
    };
    const switchTo = async (text: string, id: string) => {
      const before = await db.conversationTurn.count();
      const row = await dm(g, text);
      assert.deepEqual([row.decision, row.sessionId, row.answer], ['NONE', null, null]);
      assert.equal(await db.conversationTurn.count(), before, 'no session got a turn');
      return until('the switch said', async () => (await db.dingTalkMessage.findFirst({ where: { sessionId: id, messageKey: { not: null } } }))?.messageKey);
    };

    const live = await elsewhere('started in Orbit');
    const current = (await dm(g, 'Something of its own')).sessionId!;
    await age(g, 60);
    const key = await switchTo(`/switch ${link(live)}?from=copy`, live);
    const next = await dm(g, 'go on');
    assert.deepEqual([next.decision, next.sessionId], ['CURRENT', live]);
    assert.deepEqual((await turns(live)).map((x) => x.content), ['go on']);
    assert.equal((await db.dingTalkOutbox.findFirstOrThrow({ where: { sessionId: live } })).text, SAYS.switched);
    assert.equal((await dm(g, 'and this', { quote: key })).sessionId, live, 'a quote of the confirmation continues it');

    // Back to the first, under the older form of link; routed twice, it is said once.
    await age(g, 60);
    const said = await db.dingTalkOutbox.count({ where: { sessionId: current } });
    const back = await dm(g, `/SWITCH ${link(current, '/workspaces/orbit')}`);
    await again(g, back.msgId);
    assert.equal(await db.dingTalkOutbox.count({ where: { sessionId: current } }), said + 1);
    assert.equal((await dm(g, 'back here')).sessionId, current);

    // One that has ended runs again with the next message.
    await age(g, 60);
    const ended = await elsewhere('ended in Orbit', { ended: true });
    await switchTo(`/switch ${link(ended)}`, ended);
    assert.equal((await dm(g, 'one more thing')).sessionId, ended);
    assert.equal((await db.session.findUniqueOrThrow({ where: { id: ended } })).finishedAt, null, 'revived');

    // Refused, and the current one stays.
    const trashed = await elsewhere('in Trash');
    await sql.query('UPDATE session SET deleted_at = now() WHERE id = $1', [trashed]);
    const followed = await elsewhere('followed by a group');
    await db.dingTalkChatRoute.create({ data: { appId: g.appId, conversationId: 'group-gina', sessionId: followed, workspaceId: g.workspaceId, permissionMode: 'default', confirmedAt: new Date(), enabled: true } });
    const before = await db.conversationTurn.count();
    for (const [text, words] of [
      ['/switch', SAYS.switchUsage], ['/switch the other one', SAYS.switchUsage], [`/switch ${link(randomUUID())}`, SAYS.switchUnknown],
      [`/switch ${link(trashed)}`, SAYS.switchUnknown], [`/switch ${link(followed)}`, SAYS.switchFollowed],
    ] as const) await nowhere(await dm(g, text), words, before);
    await age(g, 60);
    assert.equal((await dm(g, 'still here')).sessionId, ended);

    // In a team, a private session is somebody's, and the bot does not know whose it may show; one the team shares, or the chat has, is fine.
    const hidden = await elsewhere('private to a member');
    await sql.query(`UPDATE account SET kind = 'TEAM', plan = 'TEAM' WHERE id = $1`, [g.ownerId]);
    await nowhere(await dm(g, `/switch ${link(hidden)}`), SAYS.switchUnknown, before + 1);
    await switchTo(`/switch ${link(live)}`, live);
    await sql.query(`UPDATE session SET visibility = 'TEAM' WHERE id = $1`, [hidden]);
    await switchTo(`/switch ${link(hidden)}`, hidden);
  });

  await t.test('(19) pictures go with the message, once; one that cannot be fetched refuses it whole', async () => {
    const h = await chat.account('hana');
    const kept = () => db.attachment.findMany({ where: { ownerId: h.ownerId }, orderBy: { createdAt: 'asc' } });
    /** The opening one too, which no DingTalk message wrote. */
    const everyTurn = (sessionId: string) => db.conversationTurn.findMany({ where: { sessionId }, orderBy: { seq: 'asc' } });
    const turnOf = async (sessionId: string, n: number) => {
      const turn = (await everyTurn(sessionId))[n];
      return { content: turn.content, files: (await kept()).filter((f) => f.turnId === turn.id).map((f) => f.mimeType) };
    };
    const exchanges = () => fake.requestsTo(DOWNLOAD_FILE_PATH).length;
    // Its own bytes say what it is, whatever it is served as.
    for (const code of ['shot', 'second']) fake.files.set(code, { status: 200, contentType: 'application/octet-stream', body: PNG });

    // A picture alone starts a session; handled again it is neither fetched nor kept again.
    const alone = await dm(h, '', { over: picture('shot') });
    assert.deepEqual([alone.decision, alone.answer], ['START', null]);
    const sessionId = alone.sessionId!;
    const [file, ...more] = await kept();
    assert.equal(more.length, 0);
    assert.deepEqual([file.sessionId, file.mimeType, file.fileName, file.sha256], [sessionId, 'image/png', 'image.png', createHash('sha256').update(PNG).digest('hex')]);
    assert.deepEqual(await turnOf(sessionId, 0), { content: '', files: ['image/png'] });
    assert.deepEqual(fake.requestsTo(DOWNLOAD_FILE_PATH).at(-1)!.body, { downloadCode: 'shot', robotCode: h.clientId });
    const fetched = fake.requests.find((r) => r.path.startsWith('/files/shot'))!;
    assert.deepEqual([fetched.method, fetched.token], ['GET', undefined], 'no token goes with the link');
    const once = exchanges();
    await again(h, alone.msgId);
    assert.deepEqual([exchanges(), (await kept()).length, (await sessions(h)).length], [once, 1, 1]);

    // Words with two pictures continue it. A worker that died after the first was kept, before the turn, fetches only the second.
    const both = await dm(h, '', { over: richText({ text: 'Compare ' }, { image: 'shot' }, { text: 'with' }, { image: 'second' }) });
    assert.deepEqual([both.decision, both.sessionId], ['CURRENT', sessionId]);
    assert.deepEqual(await turnOf(sessionId, 1), { content: 'Compare with', files: ['image/png', 'image/png'] });
    const { id: turnId } = (await everyTurn(sessionId))[1];
    const [first, last] = (await kept()).filter((f) => f.turnId === turnId);
    await db.attachment.delete({ where: { id: last.id } });
    await db.attachment.update({ where: { id: first.id }, data: { turnId: null } });
    await db.activity.deleteMany({ where: { actorId: h.ownerId, type: 'dingtalk.session.turn' } });
    await db.conversationTurn.delete({ where: { id: turnId } });
    const before = exchanges();
    await again(h, both.msgId);
    assert.equal(exchanges(), before + 1);
    assert.deepEqual(await turnOf(sessionId, 1), { content: 'Compare with', files: ['image/png', 'image/png'] });

    // Under a quote, and after /new with nothing else.
    const quoted = await dm(h, '', { quote: await post(h, sessionId), over: picture('shot') });
    assert.deepEqual([quoted.decision, quoted.sessionId], ['QUOTED', sessionId]);
    assert.deepEqual(await turnOf(sessionId, 2), { content: '', files: ['image/png'] });
    const { originalProcessQueryKey: _key, ...lost } = (quoted.payload as Record<string, unknown>);
    assert.equal((await dm(h, '', { over: { ...picture('shot'), content: { ...(lost.content as object), isReplyMsg: true } } })).answer, SAYS.unknownQuote, 'a quote without an id is one all the same');
    const fresh = await dm(h, '', { over: richText({ text: '/new' }, { image: 'shot' }) });
    assert.equal(fresh.decision, 'START');
    assert.notEqual(fresh.sessionId, sessionId);
    assert.deepEqual(await turnOf(fresh.sessionId!, 0), { content: '', files: ['image/png'] });

    // Refused whole: nothing is started, sent or kept, not even the picture that did arrive.
    await age(h, 60);
    const state = async () => [(await sessions(h)).length, await db.conversationTurn.count(), (await kept()).length];
    const now = await state();
    fake.files.set('big', { status: 200, contentType: 'image/png', body: Buffer.alloc(25 * 1024 * 1024 + 1) });
    fake.files.set('empty', { status: 200, contentType: 'image/png', body: '' });
    fake.files.set('gone', { status: 403, contentType: 'application/xml', body: '<Error/>' });
    fake.files.set('moved', { status: 302, location: fake.webhook('elsewhere'), body: '' });
    fake.files.set('inside', { link: 'https://127.0.0.1:1/secret' });
    fake.files.set('metadata', { link: 'http://169.254.169.254/latest?Signature=signed-link' });
    fake.files.set('local', { link: 'file:///etc/passwd' });
    const { failed, tooLarge, empty, tooMany } = DINGTALK_IMAGE_REFUSALS;
    for (const [code, why] of [
      ['big', tooLarge], ['empty', empty], ['expired', failed], ['gone', failed], ['moved', failed], ['inside', failed], ['metadata', failed], ['local', failed],
    ] as const) {
      const sent = await dm(h, '', { over: richText({ image: 'shot' }, { image: code }) });
      assert.deepEqual([sent.answer, said(h)], [SAYS.notSent(why), SAYS.notSent(why)], code);
      const started = await dm(h, '', { over: richText({ text: '/new look' }, { image: 'shot' }, { image: code }) });
      assert.equal(started.answer, SAYS.notStarted(why), code);
      assert.equal(await db.dingTalkThread.count({ where: { sessionId: started.sessionId! } }), 0);
      assert.deepEqual(await state(), now, code);
    }
    assert.equal(fake.answersIn('elsewhere').length, 0, 'a redirect is not followed');
    const calls = exchanges();
    assert.equal((await dm(h, '', { over: richText(...Array.from({ length: 10 }, () => ({ image: 'shot' }))) })).answer, SAYS.notSent(tooMany));
    assert.equal(exchanges(), calls, 'none of too many is fetched');
    assert.deepEqual(await readdir(path.join(filesDir, 'tmp')), [], 'no temporary file is left');
    const logs = chat.logs();
    for (const words of ['signed-link', ...fake.credentials]) assert.ok(!logs.includes(words), 'the log has a link or a credential');
  });

  await t.test('(20) /help says what can be sent, and changes nothing', async () => {
    const k = await chat.account('iris');
    const before = await db.conversationTurn.count();
    await nowhere(await dm(k, '/help'), SAYS.help, before);
    assert.equal((await sessions(k)).length, 0, 'no session was started');

    const current = (await dm(k, 'Something to do')).sessionId!;
    const key = await post(k, current);
    const turnsNow = await db.conversationTurn.count();
    for (const [text, o] of [['/Help', {}], ['Help', {}], ['/help', { quote: key }], ['/help', { quote: 'sent-unknown' }]] as const) {
      await nowhere(await dm(k, text, o), SAYS.help, turnsNow);
    }
    assert.equal(said(k), SAYS.help);

    for (const [text, o] of [['help me fix it', {}], ['/help me fix it', {}], ['//help', {}], ['help', { quote: key }]] as const) {
      assert.equal((await dm(k, text, o)).sessionId, current, text);
    }
    assert.deepEqual((await turns(current)).map((x) => x.content), ['help me fix it', '/help me fix it', '//help', 'help']);
    fake.files.set('asked', { status: 200, contentType: 'image/png', body: PNG });
    assert.equal((await dm(k, '', { over: richText({ text: 'help' }, { image: 'asked' }) })).sessionId, current, 'a picture asks for more than the list');
    assert.equal((await sessions(k)).length, 1);
  });
});
