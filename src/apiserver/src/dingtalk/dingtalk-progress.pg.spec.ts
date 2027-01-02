/**
 * "Show replies as they are written" (docs/design/dingtalk-images-model-streaming.md §4; migration 2541), against a real PostgreSQL,
 * the production apiserver and the fake DingTalk, as dingtalk-direct.pg.spec.ts is. dingtalk-progress.spec.ts holds the
 * pacing and every way a card ends. What this is held to:
 *
 *   (1) off, which is the default, there is no card; on, the reply of a new session's first turn and of a later one is sent word
 *       for word as with it off, once, and a card shows it before; the card has no banner and nobody's buttons;
 *   (2) a quote of the card continues its session;
 *   (3) a message that joins a running turn has no card of its own, and that turn's goes on; a message handled twice has one;
 *   (4) a turn that fails is answered as without a card, and its card says so;
 *   (5) a card DingTalk refuses, or never answers for, costs the reply nothing;
 *   (6) a group sees no card;
 *   (7) a turn that thinks first has its card from then on, and the words are drawn on that one;
 *   (8) the card's calls take no more than half of what an app may call in a second, and wait for nothing.
 *
 *   bash scripts/run-pg-spec.sh src/apiserver/src/dingtalk/dingtalk-progress.pg.spec.ts
 */
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { test } from 'node:test';
import { setTimeout as sleep } from 'node:timers/promises';
import type { PrismaService } from '../prisma/prisma.service';
import { APP_CALLS_PER_SECOND, DingTalkLimiter } from './dingtalk-limiter';
import { SEND_TO_USERS_PATH } from './dingtalk-protocol';
import { directChat, until, type ChatAccount } from './test-support/direct-chat';

const URL = process.env.COORDINATOR_PG_URL;

test('DingTalk: a reply in the owner’s chat is shown while it is written, and arrives as it would have', {
  skip: !URL, concurrency: 1, timeout: 300_000,
}, async (t) => {
  const chat = await directChat(t, URL!, 20);
  const { db, fake, dm, again, turns } = chat;
  const alice = await chat.account('alice');
  await chat.start();
  const live = async (a: ChatAccount) => assert.equal((await chat.settings(a, 'PATCH', { liveReplies: true })).status, 200);
  const cardsOf = async (a: ChatAccount, sessionId: string) => {
    const rows = await db.dingTalkMessage.findMany({ where: { appId: a.appId, sessionId }, select: { id: true } });
    return chat.cards().filter((card) => rows.some((r) => r.id === card.outTrackId));
  };
  const drawn = (body: Record<string, unknown>) => (body.a2uiMessages as string[]).join('\n');
  /** The replies of a session, as they went to DingTalk. */
  const replies = (sessionId: string, count: number) => until(`${count} replies of ${sessionId}`, async () => {
    const rows = await db.dingTalkOutbox.findMany({ where: { sessionId, status: 'SENT' }, orderBy: { createdAt: 'asc' } });
    const said = rows.map((r) => r.text).filter((text) => !text.startsWith('Started a new session'));
    return said.length >= count ? said : null;
  });
  /** A turn that writes `text` in two parts and ends; `during` runs between them, and `after` before the end. */
  const write = async (
    a: ChatAccount, sessionId: string, turnId: string, text: string,
    during: () => Promise<unknown> = async () => undefined, after: () => Promise<unknown> = () => sleep(300),
  ) => {
    await chat.claim(sessionId, turnId, a);
    await chat.emit(sessionId, turnId, [['text_delta', { text: text.slice(0, 5) }]], a);
    await during();
    await chat.emit(sessionId, turnId, [['text_delta', { text: text.slice(5) }]], a);
    await after();
    await chat.emit(sessionId, turnId, [['assistant', { text }], ['turn_end', { subtype: 'success', numTurns: 1 }]], a);
    assert.equal((await chat.complete(sessionId, turnId, a)).status, 200);
  };
  const REPLY = 'Hello, the **export** works again.';

  await t.test('(1) (2) the reply is the same with a card as without one, which shows it first and can be quoted', async () => {
    const off = (await dm(alice, '/new Fix the export')).sessionId!;
    await write(alice, off, await chat.firstTurn(off), REPLY);
    await replies(off, 1);
    assert.equal(chat.cards().length, 0);

    await live(alice);
    const on = (await dm(alice, '/new Fix the export')).sessionId!;
    const card = async () => until('the card', async () => (await cardsOf(alice, on))[0]);
    // A card is drawn again only while the app made fewer than half of a second's calls, and not later if it was not: this
    // second's are forgotten, so that those the test itself made do not count. The turn ends once it is drawn.
    const shownFirst = async () => {
      await card();
      await db.dingTalkCallLimit.deleteMany({ where: { scope: alice.clientId } });
    };
    await write(alice, on, await chat.firstTurn(on), REPLY, shownFirst, async () => {
      const { outTrackId } = await card();
      await until('the card drawn again', () => chat.redrawn(outTrackId as string).some((u) => u.flowStatus === 'INPUTTING'));
    });
    assert.deepEqual(await replies(on, 1), await replies(off, 1));
    const params = fake.requestsTo(SEND_TO_USERS_PATH).map((r) => r.body.msgParam as string).filter((p) => p.includes('the **export** works'));
    assert.equal(params.length, 2, 'each reply is sent once');
    const withoutLink = params.map((p) => p.replace(/\/sessions\/\w+/, ''));
    assert.equal(withoutLink[0], withoutLink[1]);

    const first = await card();
    assert.equal(first.openSpaceId, `dtv1.card//im_robot.${alice.staff}`);
    assert.equal((first.imRobotOpenSpaceModel as { notification: { notificationOff: boolean } }).notification.notificationOff, true);
    assert.match(drawn(first), /"content":"Hello"/);
    assert.doesNotMatch(drawn(first), /"Button"/);
    const updates = await until('its end', () => {
      const all = chat.redrawn(first.outTrackId as string);
      return all.at(-1)?.flowStatus === 'FINISH' ? all : null;
    });
    assert.deepEqual(updates.map((u) => u.flowStatus), ['INPUTTING', 'FINISH']);
    assert.ok(drawn(updates[0]).includes(REPLY));
    assert.match(drawn(updates[1]), /Finished\. The reply is sent as a message\./);

    const { messageKey } = await db.dingTalkMessage.findUniqueOrThrow({ where: { id: first.outTrackId as string } });
    const row = await dm(alice, 'And the import?', { quote: messageKey });
    assert.deepEqual([row.decision, row.sessionId], ['QUOTED', on]);
    const [turn] = await turns(on);
    await write(alice, on, turn.id, 'The import works too.', () => until('a card of its own', async () => (await cardsOf(alice, on)).length === 2));
    assert.deepEqual(await replies(on, 2), [REPLY, 'The import works too.']);
  });

  await t.test('(3) a message that joins a running turn has no card of its own, and one handled twice has one', async () => {
    const row = await dm(alice, '/new Look at the build');
    const id = row.sessionId!;
    const turnId = await chat.firstTurn(id);
    await again(alice, row.msgId);
    await write(alice, id, turnId, 'It is slow because of the tests.', async () => {
      await until('the card', async () => (await cardsOf(alice, id)).length === 1);
      await chat.age(alice, 60);
      const joined = await dm(alice, 'Only the web build');
      assert.equal(joined.sessionId, id);
      const [turn] = await turns(id);
      assert.equal(turn.kind, 'steer');
      await again(alice, joined.msgId);
    });
    await replies(id, 1);
    await sleep(300);
    assert.equal((await cardsOf(alice, id)).length, 1);
  });

  await t.test('(4) a turn that fails is answered in words as without a card, whose own line promises no reply', async () => {
    const id = (await dm(alice, '/new Break')).sessionId!;
    const turnId = await chat.firstTurn(id);
    await chat.claim(id, turnId, alice);
    await chat.emit(id, turnId, [['text_delta', { text: 'I will try' }]], alice);
    const [card] = await until('the card', async () => { const all = await cardsOf(alice, id); return all.length > 0 ? all : null; });
    assert.equal((await chat.complete(id, turnId, alice, { status: 'FAILED', result: 'it broke', error: 'it broke' })).status, 200);
    assert.match((await replies(id, 1))[0], /failed[\s\S]*it broke/);
    const end = await until('its end', () => chat.redrawn(card.outTrackId as string).find((u) => u.flowStatus === 'FINISH'));
    assert.match(drawn(end), /I will try[\s\S]*Finished\. Any reply is sent as a message\./);
  });

  await t.test('(5) a card that is refused, or never answered for, costs the reply nothing', async () => {
    for (const [answer, kept] of [[{ status: 400, body: JSON.stringify({ code: 'Forbidden', message: 'no permission' }) }, 0], [null, 1]] as const) {
      fake.nextCards.push(answer);
      const before = chat.cards().length;
      const id = (await dm(alice, `/new Without a card ${kept}`)).sessionId!;
      await write(alice, id, await chat.firstTurn(id), REPLY, () => until('the attempt', () => chat.cards().length > before));
      assert.deepEqual(await replies(id, 1), [REPLY]);
      const cards = await db.dingTalkMessage.findMany({ where: { sessionId: id, id: chat.cards().at(-1)!.outTrackId as string } });
      assert.equal(cards.length, kept);
      assert.ok(cards.every((c) => c.postedAt !== null), 'never one under way');
    }
  });

  await t.test('(6) a group sees no card', async () => {
    const id = await chat.session(alice, 'The group’s work', { spokenAgo: 600 });
    await db.dingTalkThread.updateMany({ where: { sessionId: id }, data: { conversationId: 'group-a', isGroup: true } });
    await db.dingTalkChatRoute.create({ data: { appId: alice.appId, conversationId: 'group-a', sessionId: id, workspaceId: alice.workspaceId, permissionMode: 'default', confirmedAt: new Date(), enabled: true } });
    const before = chat.cards().length;
    assert.equal((await dm(alice, 'How is it going?', { group: true, chat: 'group-a' })).sessionId, id);
    const [turn] = await turns(id);
    await write(alice, id, turn.id, REPLY);
    await replies(id, 1);
    assert.equal(chat.cards().length, before);
  });

  await t.test('(7) a turn that thinks first has its card from then on, and its words on the same one', async () => {
    const id = (await dm(alice, '/new Think it over')).sessionId!;
    const turnId = await chat.firstTurn(id);
    await chat.claim(id, turnId, alice);
    await chat.emit(id, turnId, [['thinking_delta', { text: 'A secret thought' }]], alice);
    const [card] = await until('the card', async () => { const all = await cardsOf(alice, id); return all.length > 0 ? all : null; });
    assert.match(drawn(card), /Thinking…/);
    assert.doesNotMatch(drawn(card), /secret|"Markdown"/);
    await db.dingTalkCallLimit.deleteMany({ where: { scope: alice.clientId } });
    await chat.emit(id, turnId, [['text_delta', { text: REPLY }]], alice);
    const words = await until('the words', () => chat.redrawn(card.outTrackId as string).find((u) => u.flowStatus === 'INPUTTING'));
    assert.ok(drawn(words).includes(REPLY) && drawn(words).includes('Writing…'));
    await chat.emit(id, turnId, [['assistant', { text: REPLY }], ['turn_end', { subtype: 'success', numTurns: 1 }]], alice);
    assert.equal((await chat.complete(id, turnId, alice)).status, 200);
    assert.deepEqual(await replies(id, 1), [REPLY]);
    assert.equal((await cardsOf(alice, id)).length, 1);
  });

  await t.test('(8) a call that can be left out takes no more than half of a second’s, and waits for none', async () => {
    const limiter = new DingTalkLimiter(db as unknown as PrismaService);
    const app = `ding-spare-${randomUUID()}`;
    // A second that does not pass, so that a slow host counts as a fast one does.
    await db.$executeRaw`INSERT INTO "dingtalk_call_limit" ("scope", "window_start", "calls") VALUES (${app}, now() + interval '1 hour', 0)`;
    const kinds: string[] = [];
    for (let i = 0; i < APP_CALLS_PER_SECOND; i++) kinds.push((await limiter.admitSpare(app)).kind);
    assert.deepEqual(kinds, [...Array(APP_CALLS_PER_SECOND / 2).fill('go'), ...Array(APP_CALLS_PER_SECOND / 2).fill('busy')]);
    assert.equal((await limiter.admit(app)).kind, 'go', 'the other half is there for what has to be said');
  });
});
