/**
 * "Show live status and replies" (Option A, on by default; migrations 2541 and 2552), against a real PostgreSQL, the
 * production apiserver and the fake DingTalk:
 *
 *   (1) on by default in the owner's direct chat: attaches the thinking emotion reaction, creates one silent AI Card without
 *       sending an extra "Started a new session" message, updates status through thinking / tool steps / streamed words, and
 *       finishes THAT SAME AI Card in place with the final reply while recalling the thinking emotion (zero plain sends);
 *       quoting the finished card continues the session;
 *   (2) on by default in groups (both session-following groups like Reforge and session-starting groups): attaches the
 *       thinking emotion, delivers one silent group AI Card (`dtv1.card//im_group.<chat>`), updates desensitized tool counts
 *       without leaking tool inputs or Orbit links, finishes the card in place with the reply, recalls the emotion, and lets
 *       anyone allowed quote the card to continue;
 *   (3) a message joining a running turn (`steer`) makes no second card, and a redelivered message makes one;
 *   (4) a failed turn finishes its live card in place with the sanitized failure notice and recalls the emotion; `@bot /off`
 *       in a group stops the running session, marks its live card stopped, and recalls the emotion;
 *   (5) lossless fallbacks: when card creation is refused (missing `AICard.Instance.Write`), when the final reply exceeds
 *       `MAX_FINAL_CARD_BYTES`, or when `liveReplies` is switched off in Settings, the full reply arrives as a plain message
 *       and no emotion is left hanging;
 *   (6) spare calls take at most half of an app's calls per second and never starve required sends.
 *
 *   bash scripts/run-pg-spec.sh src/apiserver/src/dingtalk/dingtalk-progress.pg.spec.ts
 */
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { test } from 'node:test';
import { setTimeout as sleep } from 'node:timers/promises';
import type { PrismaService } from '../prisma/prisma.service';
import { MAX_FINAL_CARD_BYTES } from './dingtalk-cards';
import { APP_CALLS_PER_SECOND, DingTalkLimiter } from './dingtalk-limiter';
import { RECALL_EMOTION_PATH, REPLY_EMOTION_PATH, SEND_TO_GROUP_PATH, SEND_TO_USERS_PATH } from './dingtalk-protocol';
import { directChat, until, type ChatAccount } from './test-support/direct-chat';

const URL = process.env.COORDINATOR_PG_URL;

test('DingTalk: live thinking reaction and single-card progression in direct chats and groups, on by default', {
  skip: !URL, concurrency: 1, timeout: 300_000,
}, async (t) => {
  const chat = await directChat(t, URL!, 20);
  const { db, fake, dm, again, turns } = chat;
  const alice = await chat.account('alice');
  await chat.start();

  const cardsOf = async (a: ChatAccount, sessionId: string) => {
    const rows = await db.dingTalkMessage.findMany({ where: { appId: a.appId, sessionId }, select: { id: true } });
    return chat.cards().filter((card) => rows.some((r) => r.id === card.outTrackId));
  };
  const drawn = (body: Record<string, unknown>) => (body.a2uiMessages as string[]).join('\n');
  const clearLimit = (a: ChatAccount) => db.dingTalkCallLimit.deleteMany({ where: { scope: a.clientId } });

  const REPLY = 'Hello, the **export** works again.';

  await t.test('(1) direct chat (on by default): thinking emotion + single live card becomes the final reply and can be quoted', async () => {
    const settings = await chat.settings(alice, 'GET');
    assert.equal(settings.status, 200);
    assert.equal((settings.json as { app: { liveReplies: boolean } }).app.liveReplies, true, 'liveReplies is on by default');

    const started = await dm(alice, '/new Fix the export');
    const id = started.sessionId!;
    const turnId = await chat.firstTurn(id);

    const card = await until('initial direct card', async () => (await cardsOf(alice, id))[0]);
    assert.equal(card.openSpaceId, `dtv1.card//im_robot.${alice.staff}`);
    assert.equal((card.imRobotOpenSpaceModel as { notification: { notificationOff: boolean } }).notification.notificationOff, true);
    assert.doesNotMatch(drawn(card), /"Button"/);

    await until('thinking emotion attached', () =>
      fake.requestsTo(REPLY_EMOTION_PATH).some((r) => r.body.openMsgId === started.msgId && r.body.openConversationId === alice.chat));

    await clearLimit(alice);
    await chat.claim(id, turnId, alice);
    await chat.emit(id, turnId, [
      ['thinking_delta', { text: 'Checking export...' }],
      ['tool_use', { id: 'tu-1', name: 'Read', input: { file_path: '/secret/internal.ts' } }],
      ['tool_use', { id: 'tu-2', name: 'Bash', input: { command: 'npm test' } }],
    ], alice);
    await until('tool status redraw', () =>
      chat.redrawn(card.outTrackId as string).some((u) => u.flowStatus === 'INPUTTING' && /读取了 1 个文件|read 1 file/.test(drawn(u))));

    await clearLimit(alice);
    await chat.emit(id, turnId, [['text_delta', { text: REPLY.slice(0, 10) }]], alice);
    await until('streamed words redraw', () =>
      chat.redrawn(card.outTrackId as string).some((u) => u.flowStatus === 'INPUTTING' && drawn(u).includes('Hello, the')));

    await chat.emit(id, turnId, [['assistant', { text: REPLY }], ['turn_end', { subtype: 'success', numTurns: 1 }]], alice);
    assert.equal((await chat.complete(id, turnId, alice)).status, 200);

    const finalUpdate = await until('final in-place card update', () =>
      chat.redrawn(card.outTrackId as string).find((u) => u.flowStatus === 'FINISH'));
    assert.ok(drawn(finalUpdate).includes(REPLY), `final card holds full reply: ${drawn(finalUpdate)}`);
    assert.doesNotMatch(drawn(finalUpdate), /"id":"state"/, 'progress footer is removed from the finished reply card');
    assert.match(drawn(finalUpdate), /\/sessions\//, 'direct chat keeps Open in Orbit link when showOrbit is on');

    await until('thinking emotion recalled', () =>
      fake.requestsTo(RECALL_EMOTION_PATH).some((r) => r.body.openMsgId === started.msgId && r.body.openConversationId === alice.chat));

    assert.equal(fake.requestsTo(SEND_TO_USERS_PATH).length, 0, 'single card bubble: neither Started notice nor second plain reply was sent');

    // Quoting the finished card continues the session seamlessly.
    const { messageKey } = await db.dingTalkMessage.findUniqueOrThrow({ where: { id: card.outTrackId as string } });
    const followUp = await dm(alice, 'And the import?', { quote: messageKey });
    assert.deepEqual([followUp.decision, followUp.sessionId], ['QUOTED', id]);
    const [nextTurn] = await turns(id);
    const secondCard = await until('second turn card', async () => (await cardsOf(alice, id)).find((c) => c.outTrackId !== card.outTrackId));
    assert.equal((await chat.runTurn(id, nextTurn.id, 'The import works too.', alice)).status, 200);
    const secondFinal = await until('second card finalized', () =>
      chat.redrawn(secondCard.outTrackId as string).find((u) => u.flowStatus === 'FINISH'));
    assert.ok(drawn(secondFinal).includes('The import works too.'));
    assert.equal(fake.requestsTo(SEND_TO_USERS_PATH).length, 0, 'still zero plain user sends');
  });

  await t.test('(2) group chat (following a session): thinking emotion + redacted tool counts + single group AI Card reply', async () => {
    const GROUP = 'group-reforge';
    const followed = await chat.session(alice, 'Zadig workflow check', { spokenAgo: 600 });
    await db.dingTalkThread.updateMany({ where: { sessionId: followed }, data: { conversationId: GROUP, isGroup: true } });
    await db.dingTalkChatRoute.create({
      data: {
        appId: alice.appId, conversationId: GROUP, chatName: 'Reforge Team', sessionId: followed,
        workspaceId: alice.workspaceId, permissionMode: 'default', confirmedAt: new Date(), enabled: true,
      },
    });

    await clearLimit(alice);
    const asked = await dm(alice, 'Does tianyipeng have hdfs-test-deploy permission?', { group: true, chat: GROUP });
    assert.equal(asked.sessionId, followed);
    const [turn] = await turns(followed);

    const groupCard = await until('group AI card created', async () => (await cardsOf(alice, followed))[0]);
    assert.equal(groupCard.openSpaceId, `dtv1.card//im_group.${GROUP}`);
    assert.equal((groupCard.imGroupOpenSpaceModel as { notification: { notificationOff: boolean } }).notification.notificationOff, true);
    assert.doesNotMatch(drawn(groupCard), /orbit/i, 'group card never mentions or links Orbit');

    await until('group thinking emotion attached', () =>
      fake.requestsTo(REPLY_EMOTION_PATH).some((r) => r.body.openMsgId === asked.msgId && r.body.openConversationId === GROUP));

    await clearLimit(alice);
    await chat.claim(followed, turn.id, alice);
    await chat.emit(followed, turn.id, [
      ['tool_use', { id: 'g-1', name: 'Bash', input: { command: 'grep -ho SECRET_POLICY_KEY /private/policy.yaml' } }],
      ['tool_use', { id: 'g-2', name: 'Grep', input: { pattern: 'PRIVATE_TOKEN' } }],
    ], alice);
    const progressUpdate = await until('group tool counts drawn', () =>
      chat.redrawn(groupCard.outTrackId as string).find((u) => u.flowStatus === 'INPUTTING' && /shell/.test(drawn(u))));
    assert.doesNotMatch(drawn(progressUpdate), /SECRET_POLICY_KEY|PRIVATE_TOKEN|policy\.yaml|当前：|Current:|orbit/i, 'strictly redacted in group');

    const GROUP_REPLY = '`tianyipeng` currently only has `qa-readonly` and cannot trigger `hdfs-test-deploy`.';
    await chat.emit(followed, turn.id, [['assistant', { text: GROUP_REPLY }], ['turn_end', { subtype: 'success', numTurns: 1 }]], alice);
    assert.equal((await chat.complete(followed, turn.id, alice)).status, 200);

    const groupFinal = await until('group card finalized in place', () =>
      chat.redrawn(groupCard.outTrackId as string).find((u) => u.flowStatus === 'FINISH'));
    assert.ok(drawn(groupFinal).includes(GROUP_REPLY));
    assert.doesNotMatch(drawn(groupFinal), /orbit/i, 'finished group card carries no Orbit link');

    await until('group thinking emotion recalled', () =>
      fake.requestsTo(RECALL_EMOTION_PATH).some((r) => r.body.openMsgId === asked.msgId && r.body.openConversationId === GROUP));
    assert.equal(fake.requestsTo(SEND_TO_GROUP_PATH).filter((r) => r.body.openConversationId === GROUP).length, 0, 'no duplicate plain group message');
  });

  await t.test('(3) steer message joining a running turn makes no second card, and redelivery makes one', async () => {
    await clearLimit(alice);
    const row = await dm(alice, '/new Look at the build');
    const id = row.sessionId!;
    const turnId = await chat.firstTurn(id);
    await again(alice, row.msgId);
    const card = await until('single card after redelivery', async () => (await cardsOf(alice, id))[0]);
    await chat.claim(id, turnId, alice);
    await chat.emit(id, turnId, [['text_delta', { text: 'Checking...' }]], alice);
    await chat.age(alice, 60);
    const joined = await dm(alice, 'Only the web build');
    assert.equal(joined.sessionId, id);
    const [steerTurn] = await turns(id);
    assert.equal(steerTurn.kind, 'steer');
    await again(alice, joined.msgId);
    await chat.emit(id, turnId, [['assistant', { text: 'It is slow because of the tests.' }], ['turn_end', { subtype: 'success', numTurns: 1 }]], alice);
    assert.equal((await chat.complete(id, turnId, alice)).status, 200);
    await until('card finished', () => chat.redrawn(card.outTrackId as string).some((u) => u.flowStatus === 'FINISH'));
    await sleep(200);
    assert.equal((await cardsOf(alice, id)).length, 1);
  });

  await t.test('(4) a failed turn finishes its live card with the failure words, and @bot /off closes a group’s live card', async () => {
    await clearLimit(alice);
    const broken = await dm(alice, '/new Break');
    const id = broken.sessionId!;
    const turnId = await chat.firstTurn(id);
    const card = await until('broken turn card', async () => (await cardsOf(alice, id))[0]);
    await chat.claim(id, turnId, alice);
    assert.equal((await chat.complete(id, turnId, alice, { status: 'FAILED', result: 'it broke', error: 'it broke' })).status, 200);
    const failedCard = await until('failure drawn onto the live card', () =>
      chat.redrawn(card.outTrackId as string).find((u) => u.flowStatus === 'FINISH'));
    assert.match(drawn(failedCard), /failed[\s\S]*it broke/i);
    await until('broken turn emotion recalled', () =>
      fake.requestsTo(RECALL_EMOTION_PATH).some((r) => r.body.openMsgId === broken.msgId));

    // Group `/off` stops a running session, marks its card stopped, and recalls its thinking emotion.
    const OFF_GROUP = 'group-power-off';
    await clearLimit(alice);
    const runningInGroup = await dm(alice, 'Long investigation', { group: true, chat: OFF_GROUP });
    const groupSession = runningInGroup.sessionId!;
    const groupCard = await until('running group card', async () => (await cardsOf(alice, groupSession))[0]);
    await until('running group emotion', () =>
      fake.requestsTo(REPLY_EMOTION_PATH).some((r) => r.body.openMsgId === runningInGroup.msgId));
    await dm(alice, '/off', { group: true, chat: OFF_GROUP });
    await until('stopped group card closed', () =>
      chat.redrawn(groupCard.outTrackId as string).some((u) => u.flowStatus === 'FINISH'));
    await until('stopped group emotion recalled', () =>
      fake.requestsTo(RECALL_EMOTION_PATH).some((r) => r.body.openMsgId === runningInGroup.msgId));
  });

  await t.test('(5) refused card, oversized reply, and liveReplies=false fall back cleanly to plain messages', async () => {
    // 5a. Card creation refused (e.g. missing AICard.Instance.Write): plain message still delivers and emotion recalls.
    await clearLimit(alice);
    fake.nextCards.push({ status: 403, body: JSON.stringify({ code: 'Forbidden', message: 'no card permission' }) });
    const noCard = await dm(alice, '/new No card permission');
    await until('card create attempted', () => fake.nextCards.length === 0);
    assert.equal((await chat.runTurn(noCard.sessionId!, await chat.firstTurn(noCard.sessionId!), REPLY, alice)).status, 200);
    await until('fallback plain send delivered', () => chat.sent().some((m) => m.includes(REPLY)));
    await until('emotion recalled on fallback', () =>
      fake.requestsTo(RECALL_EMOTION_PATH).some((r) => r.body.openMsgId === noCard.msgId));

    // 5b. Final reply exceeds MAX_FINAL_CARD_BYTES: closes live card with overflow note and delivers full plain message.
    await clearLimit(alice);
    const hugeWords = `Header\n\n${'A'.repeat(MAX_FINAL_CARD_BYTES + 500)}`;
    const huge = await dm(alice, '/new Huge report');
    const hugeCard = await until('huge turn card', async () => (await cardsOf(alice, huge.sessionId!))[0]);
    assert.equal((await chat.runTurn(huge.sessionId!, await chat.firstTurn(huge.sessionId!), hugeWords, alice)).status, 200);
    await until('huge card closed with overflow note', () =>
      chat.redrawn(hugeCard.outTrackId as string).some((u) => u.flowStatus === 'FINISH'));
    await until('huge plain message sent', () => chat.sent().some((m) => m.includes('A'.repeat(1_000))));

    // 5c. Switching liveReplies off in Settings disables cards and emotions and restores plain messages.
    assert.equal((await chat.settings(alice, 'PATCH', { liveReplies: false })).status, 200);
    const cardsBefore = chat.cards().length;
    const emotionsBefore = fake.requestsTo(REPLY_EMOTION_PATH).length;
    const plain = await dm(alice, '/new Plain mode');
    assert.equal((await chat.runTurn(plain.sessionId!, await chat.firstTurn(plain.sessionId!), 'Plain answer.', alice)).status, 200);
    await until('plain answer sent', () => chat.sent().some((m) => m.includes('Plain answer.')));
    assert.equal(chat.cards().length, cardsBefore);
    assert.equal(fake.requestsTo(REPLY_EMOTION_PATH).length, emotionsBefore);
  });

  await t.test('(6) a call that can be left out takes no more than half of a second’s, and waits for none', async () => {
    const limiter = new DingTalkLimiter(db as unknown as PrismaService);
    const app = `ding-spare-${randomUUID()}`;
    await db.$executeRaw`INSERT INTO "dingtalk_call_limit" ("scope", "window_start", "calls") VALUES (${app}, now() + interval '1 hour', 0)`;
    const kinds: string[] = [];
    for (let i = 0; i < APP_CALLS_PER_SECOND; i++) kinds.push((await limiter.admitSpare(app)).kind);
    assert.deepEqual(kinds, [...Array(APP_CALLS_PER_SECOND / 2).fill('go'), ...Array(APP_CALLS_PER_SECOND / 2).fill('busy')]);
    assert.equal((await limiter.admit(app)).kind, 'go', 'the other half is there for what has to be said');
  });
});
