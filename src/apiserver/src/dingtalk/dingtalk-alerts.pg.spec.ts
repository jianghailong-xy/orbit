/**
 * Alerts to the owner in DingTalk, and approvals answered there (docs/design/dingtalk-bot.md §3.1, §4, §6; migration 2453),
 * against a real PostgreSQL that `scripts/run-pg-spec.sh` migrates from empty, the production apiserver (`build/main.js`)
 * and the fake DingTalk (test-support/). The runner's side is its own HTTP door: it files approvals and waits for the
 * decision as `orbit mcp` does. What it is held to:
 *
 *   (1) both switches start off, and off nothing is sent; on, an alert goes to the bound owner of that account's app and to
 *       nobody else, and one nobody is bound to gets none;
 *   (2) a finished turn is one message; Orbit's housekeeping is none; one thing announced twice at once is one message;
 *   (3) an approval's card: forwarding off, the clicker named by userId, the way to it in Orbit always, and Allow once and
 *       Deny only for a tool call while "Answer approvals in DingTalk" is on;
 *   (4) a click by someone else, by nobody, from another organization, one that asks to always allow, one for another
 *       account's card, and words typed in the chat, write nothing;
 *   (5) the owner's Allow once and Deny reach the runner, are recorded as DINGTALK, and are drawn on the card; the click
 *       acknowledged at once; pressed or delivered again it decides nothing more;
 *   (6) an approval answered in Orbit settles its card, and a click on it writes nothing;
 *   (7) a card DingTalk gave no answer to is not sent again, a click on it still decides, and drawing it is retried;
 *   (8) with approvals switched off since, or the approval no longer asked, a click decides nothing and the card says so;
 *   (9) an open card outlives the purge.
 *
 *   bash scripts/run-pg-spec.sh src/apiserver/src/dingtalk/dingtalk-alerts.pg.spec.ts
 */
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { test } from 'node:test';
import { setTimeout as sleep } from 'node:timers/promises';
import { uuidToBase62 } from '@orbit/shared';
import type { PrismaService } from '../prisma/prisma.service';
import type { ChatAlert } from '../push/chat-transport';
import type { PushService } from '../push/push.service';
import { DingTalkAlerts } from './dingtalk-alerts';
import type { DingTalkAppService } from './dingtalk-app.service';
import type { DingTalkClient } from './dingtalk-client';
import { DingTalkOutboxService } from './dingtalk-outbox';
import { CREATE_CARD_PATH, SEND_TO_USERS_PATH } from './dingtalk-protocol';
import { directChat, until, type ChatAccount } from './test-support/direct-chat';
import type { FakeAnswer } from './test-support/fake-dingtalk';

const URL = process.env.COORDINATOR_PG_URL;
type Json = Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any
const refusal = (status: number, code: string): FakeAnswer => ({ status, body: JSON.stringify({ code, message: 'refused by the spec' }) });

/** The components a card's messages draw, by id. */
const drawn = (body: Json): Map<string, Json> => new Map((body.a2uiMessages as string[])
  .flatMap((m) => (JSON.parse(m) as Json).updateComponents?.components ?? []).map((c: Json) => [c.id as string, c]));
const buttonsOf = (body: Json) => [...drawn(body).values()].filter((c) => c.component === 'Button').map((c) => c.action.event.name);
const linkOf = (body: Json) => /\((.*)\)$/.exec(drawn(body).get('open')?.content as string)![1];
const outcomeOf = (body: Json) => drawn(body).get('outcome')?.text as string;

test('DingTalk: alerts reach only the bound owner, once switched on, and only the owner’s own click decides', {
  skip: !URL, concurrency: 1, timeout: 600_000,
}, async (t) => {
  const chat = await directChat(t, URL!, 50);
  const { db, sql, fake, click } = chat;
  // The first account's runner is the one the runner routes are called as.
  const alice = await chat.account('alice');
  const bob = await chat.account('bob');
  await chat.account('dan', null);
  await chat.start();

  /** A session of Alice's that waits on its runner, spoken to in no DingTalk chat. */
  async function working(title: string): Promise<string> {
    const id = await chat.session(alice, title);
    await db.dingTalkThread.deleteMany({ where: { sessionId: id } });
    await sql.query(`UPDATE session SET turn_state = 'IN_FLIGHT', engine_turn_active = true WHERE id = $1`, [id]);
    return id;
  }
  async function ask(sessionId: string, toolName = 'Bash', input: unknown = { command: 'make deploy' }): Promise<string> {
    const filed = await chat.runner('POST', `/sessions/${sessionId}/approvals`, { toolName, input, toolUseId: `tu-${randomUUID()}` });
    assert.equal(filed.status, 201, filed.text);
    return (await db.approval.findFirstOrThrow({ where: { sessionId }, orderBy: { createdAt: 'desc' } })).id;
  }
  const rowOf = (approvalId: string) => db.dingTalkOutbox.findFirst({ where: { approvalId } });
  /** The runner files an approval; its card, once it is in the chat. */
  async function card(sessionId: string, toolName?: string, input?: unknown) {
    const approvalId = await ask(sessionId, toolName, input);
    const { id } = await until('the card row', () => rowOf(approvalId));
    await chat.settled(id, 'SENT', 'UNKNOWN');
    return { approvalId, id, sent: chat.cards().find((c) => c.outTrackId === id)! };
  }
  const approvalOf = (id: string) => db.approval.findUniqueOrThrow({ where: { id } });
  const poll = (sessionId: string, approvalId: string) => chat.runner('GET', `/sessions/${sessionId}/approvals/${approvalId}`);
  const closed = (id: string) => until('the card drawn as settled', async () => {
    const row = await db.dingTalkOutbox.findUnique({ where: { id } });
    return row?.closedAt ? row : null;
  });
  const switches = async (a: ChatAccount, change: Json) => {
    const reply = await chat.settings(a, 'PATCH', change);
    assert.equal(reply.status, 200, reply.text);
    return reply.json.app;
  };
  const notify = (sessionId: string, message: string) => chat.runner('POST', '/notify', { message }, { 'x-orbit-session-id': sessionId });
  /** What a decision writes, and what a click must not touch. */
  const effects = async () => ({
    approvals: await db.approval.findMany({ orderBy: { id: 'asc' } }),
    activities: await db.activity.count(),
    rules: await db.workspacePermissionRule.count(),
    sessions: await db.session.count(),
    turns: await db.conversationTurn.count(),
    outbox: await db.dingTalkOutbox.findMany({ orderBy: { id: 'asc' } }),
    updates: fake.requests.filter((r) => r.method === 'PUT').length,
  });
  async function writesNothing(what: string, act: () => Promise<unknown>) {
    const before = await effects();
    await act();
    await sleep(300);
    assert.deepEqual(await effects(), before, what);
  }

  await t.test('(1) off until switched on, and then to the bound owner alone', async () => {
    const { app } = (await chat.settings(alice)).json;
    assert.deepEqual([app.alertsInDingTalk, app.approvalsInDingTalk], [false, false]);
    const s = await working('Nightly import');
    await notify(s, 'while alerts are off');
    await ask(s);
    await sleep(1_500);
    assert.deepEqual([await db.dingTalkOutbox.count(), chat.sent().length, chat.cards().length], [0, 0, 0]);

    // Bob's own switch is no switch of Alice's.
    await switches(bob, { alertsInDingTalk: true });
    await notify(s, 'while only Bob’s are on');
    await sleep(500);
    assert.equal(await db.dingTalkOutbox.count(), 0);

    assert.equal((await switches(alice, { alertsInDingTalk: true })).alertsInDingTalk, true);
    const told = (await notify(s, 'The import needs a look')).json;
    assert.deepEqual([told.delivered, told.dingtalk], [true, true], JSON.stringify(told));
    const [request] = await until('the alert', () => {
      const all = fake.requestsTo(SEND_TO_USERS_PATH);
      return all.length > 0 ? all : null;
    });
    assert.deepEqual([request.body.robotCode, request.body.userIds], [alice.clientId, [alice.staff]]);
    assert.equal(chat.sent()[0], `**Nightly import**\n\nThe import needs a look\n\n[Open in Orbit](${/\((.*)\)$/.exec(chat.sent()[0])![1]})`);
    assert.ok(chat.sent()[0].endsWith(`/sessions/${uuidToBase62(s)})`));
    assert.equal(chat.sent().length, 1);

    // Orbit hidden: an alert without a link. Of another session, since one may notify once a minute.
    await switches(alice, { showOrbit: false });
    await notify(await working('Weekly import'), 'It needs a look too');
    await until('the alert without a link', () => chat.sent().length === 2);
    assert.equal(chat.sent()[1], '**Weekly import**\n\nIt needs a look too');
    await switches(alice, { showOrbit: true });

    // The one who was the owner before gets nothing that was meant for them.
    await sql.query(`UPDATE dingtalk_app SET owner_staff_id = 'staff-new' WHERE id = $1`, [alice.appId]);
    await notify(await working('For another'), 'For the new owner');
    await until('the next alert', () => chat.sent().length === 3);
    assert.deepEqual(fake.requestsTo(SEND_TO_USERS_PATH)[2].body.userIds, ['staff-new']);
    // Nobody bound: nobody to tell.
    await sql.query('UPDATE dingtalk_app SET owner_staff_id = NULL WHERE id = $1', [alice.appId]);
    await notify(await working('For no one'), 'For nobody');
    await sleep(500);
    assert.equal(await db.dingTalkOutbox.count({ where: { text: 'For nobody' } }), 0);
    await sql.query('UPDATE dingtalk_app SET owner_staff_id = $2 WHERE id = $1', [alice.appId, alice.staff]);
  });

  await t.test('(2) one message per finished turn, none for housekeeping, one for what is announced twice', async () => {
    // In process, as two apiservers would.
    const allowed = { allowed: async () => true } as unknown as DingTalkAppService;
    const idle = { kick: () => undefined } as unknown as DingTalkOutboxService;
    const alerts = new DingTalkAlerts(db as unknown as PrismaService, {} as PushService, allowed, idle);
    const channel = (await alerts.channel(alice.ownerId))!;
    const other: ChatAlert = { kind: 'other', event: 'runner-offline', eventLabel: 'Runner offline', title: 'A runner is offline', body: 'It went away', collapseId: 'runner-1' };
    const rows = await db.dingTalkOutbox.count();
    // Spoken to in the chat: the turn's reply is there already. Elsewhere, the alert is the message.
    const here = await chat.session(alice, 'Fix the export bug');
    const elsewhere = await working('Tidy the docs');
    assert.equal(await channel.alert({ kind: 'finished', sessionId: here, sessionTitle: 'Fix the export bug', seq: 3, body: 'Done' }), false);
    assert.equal(await db.dingTalkOutbox.count(), rows);
    assert.equal(await channel.alert({ kind: 'finished', sessionId: elsewhere, sessionTitle: 'Tidy the docs', seq: 3, body: 'Done' }), true);
    await until('the alert', () => chat.sent().some((x) => x.startsWith('**Tidy the docs**\n\nDone')));
    const from = rows + 1;
    assert.equal(await channel.alert({ ...other, housekeeping: true }), false);
    assert.equal(await db.dingTalkOutbox.count(), from);
    await Promise.all([channel.alert(other), channel.alert(other), channel.alert(other)]);
    assert.equal(await db.dingTalkOutbox.count(), from + 1);
    await channel.alert({ ...other, event: 'runner-online' });
    await sql.query(`UPDATE dingtalk_outbox SET created_at = created_at - interval '3 minutes' WHERE title = 'A runner is offline'`);
    await channel.alert(other);
    assert.equal(await db.dingTalkOutbox.count(), from + 3, 'later, it is another');
  });

  let first!: Awaited<ReturnType<typeof card>>;
  const main = await working('Deploy the site');
  await t.test('(3) what an approval’s card is, and when it has buttons', async () => {
    const without = await card(main);
    assert.deepEqual(buttonsOf(without.sent), [], 'approvals are answered in Orbit until the switch is on');
    assert.ok(linkOf(without.sent).endsWith(`/sessions/${uuidToBase62(main)}`), 'and the card leads there');

    await switches(alice, { approvalsInDingTalk: true });
    first = await card(main);
    const { sent } = first;
    assert.deepEqual(
      [sent.openSpaceId, sent.userIdType, sent.callbackType, (sent.imRobotOpenSpaceModel as Json).supportForward, (sent.imRobotOpenDeliverModel as Json).robotCode],
      [`dtv1.card//im_robot.${alice.staff}`, 1, 'STREAM', false, alice.clientId]);
    assert.deepEqual(buttonsOf(sent), ['allow', 'deny']);
    assert.ok(linkOf(sent).endsWith(`/sessions/${uuidToBase62(main)}`), 'a late answer is always possible in Orbit');
    assert.equal(drawn(sent).get('title')?.title, 'Deploy the site');
    assert.match(drawn(sent).get('input')?.text, /make deploy/);

    for (const [toolName, input] of [
      ['AskUserQuestion', { questions: [{ question: 'Which one?', header: 'Pick', options: [{ label: 'A' }, { label: 'B' }] }] }],
      ['Bash', { command: 'x'.repeat(5_000) }],
    ] as const) {
      const { sent: other } = await card(main, toolName, input);
      assert.deepEqual(buttonsOf(other), [], toolName);
      assert.ok(linkOf(other).endsWith(`/sessions/${uuidToBase62(main)}`));
    }
  });

  await t.test('(4) nothing but the owner’s own plain click is taken', async () => {
    const { id } = first;
    const remembering = { context: { rememberRules: [{ toolName: 'Bash' }] } };
    await writesNothing('someone else', () => click(alice, id, 'allow', { userId: 'staff-mallory' }));
    await writesNothing('someone else, who says they are the owner', () =>
      click(alice, id, 'allow', { userId: 'staff-mallory', content: JSON.stringify({ userId: alice.staff }) }, { context: { userId: alice.staff } }));
    await writesNothing('no clicker’s id', () => click(alice, id, 'allow', { userId: undefined }));
    await writesNothing('an id of another kind', () => click(alice, id, 'allow', { userIdType: 2 }));
    await writesNothing('another organization', () => click(alice, id, 'allow', { corpId: 'corp-2' }));
    await writesNothing('no organization', () => click(alice, id, 'allow', { corpId: undefined }));
    await writesNothing('asking to always allow', () => click(alice, id, 'allow', {}, remembering));
    await writesNothing('asking so in content', () => click(alice, id, 'allow', { content: JSON.stringify(remembering) }));
    await writesNothing('another action', () => click(alice, id, 'allowAlways'));
    await writesNothing('no card of ours', () => click(alice, randomUUID(), 'allow'));
    await writesNothing('no card at all', () => click(alice, 'not-a-card', 'allow'));
    // [isolation:card] a click in Bob's app, by Bob, on Alice's card.
    await switches(bob, { approvalsInDingTalk: true });
    await writesNothing('another account’s card', () => click(bob, id, 'allow'));
    assert.equal((await approvalOf(first.approvalId)).status, 'PENDING');
    // Words are never an answer: at most they go to a session, as any others do.
    const before = await db.approval.count({ where: { status: 'PENDING' } });
    await chat.dm(alice, 'allow');
    await chat.dm(alice, 'Allow once');
    assert.equal(await db.approval.count({ where: { status: 'PENDING' } }), before);
  });

  await t.test('(5) the owner’s click reaches the runner, once, and is drawn on the card', async () => {
    const { id, approvalId } = first;
    const waiting = poll(main, approvalId);
    const from = Date.now();
    const data = await click(alice, id, 'allow');
    assert.ok(Date.now() - from < 2_000, `acknowledged and handled in ${Date.now() - from}ms`);
    assert.equal((await waiting).json.behavior, 'allow');
    const decided = await approvalOf(approvalId);
    assert.deepEqual(
      [decided.status, decided.decidedCredentialKind, decided.decidedById, decided.rememberRule, decided.decidedFeishuOpenId],
      ['ALLOWED', 'DINGTALK', alice.ownerId, null, null]);
    const activity = () => db.activity.findMany({ where: { type: 'dingtalk.approval.decided', payload: { path: ['approvalId'], equals: approvalId } } });
    const [entry] = await activity();
    assert.deepEqual([entry.credentialKind, entry.payload], ['DINGTALK', {
      sessionId: main, approvalId, behavior: 'allow', appId: alice.appId, staffId: alice.staff, messageId: id,
    }]);
    await closed(id);
    const [update] = chat.redrawn(id);
    assert.match(outcomeOf(update), /^Allowed in DingTalk · \d\d:\d\d UTC$/);
    assert.deepEqual([buttonsOf(update), drawn(update).get('answer')?.children, update.flowStatus], [[], ['outcome'], 'FINISH']);

    // Pressed again, on either copy of the card, or the other button; and the same click delivered again.
    await writesNothing('pressed again', () => click(alice, id, 'allow'));
    await writesNothing('then denied', () => click(alice, id, 'deny'));
    const connection = fake.open(alice.clientId)[0];
    await writesNothing('delivered again', () => fake.click(connection, data));
    assert.equal((await activity()).length, 1);
    assert.equal(chat.redrawn(id).length, 1);

    const denied = await card(main);
    await click(alice, denied.id, 'deny');
    assert.deepEqual([(await approvalOf(denied.approvalId)).status, (await poll(main, denied.approvalId)).json.behavior], ['DENIED', 'deny']);
    await closed(denied.id);
    assert.match(outcomeOf(chat.redrawn(denied.id)[0]), /^Denied in DingTalk/);

    // Two clicks at once: one decision.
    const both = await card(main);
    await Promise.all([click(alice, both.id, 'allow'), click(alice, both.id, 'deny')]);
    assert.equal(await db.activity.count({ where: { payload: { path: ['approvalId'], equals: both.approvalId } } }), 1);
    await closed(both.id);
  });

  await t.test('(6) an approval answered in Orbit settles its card', async () => {
    const { id, approvalId } = await card(main);
    const reply = await chat.api(alice, 'POST', `/api/sessions/${main}/approvals/${approvalId}/decision`, { behavior: 'allow' });
    assert.equal(reply.status, 201, reply.text);
    await closed(id);
    assert.deepEqual(chat.redrawn(id).map(outcomeOf).map((x) => x.replace(/\d\d:\d\d/, '')), ['Allowed in Orbit ·  UTC']);
    await writesNothing('a click on it', () => click(alice, id, 'deny'));
    assert.equal((await approvalOf(approvalId)).decidedCredentialKind, 'LOGIN');
  });

  await t.test('(7) no second card when DingTalk does not answer; drawing one again is retried', async () => {
    fake.nextCards.push(null);
    const { id, approvalId } = await card(main);
    assert.equal((await db.dingTalkOutbox.findUniqueOrThrow({ where: { id } })).status, 'UNKNOWN');
    assert.equal(chat.cards().filter((c) => c.outTrackId === id).length, 1);
    // It did arrive.
    fake.cards.add(id);
    fake.nextUpdates.push(refusal(503, 'ServiceUnavailable'), refusal(500, 'InternalError'));
    await click(alice, id, 'allow');
    assert.equal((await approvalOf(approvalId)).decidedCredentialKind, 'DINGTALK');
    await closed(id);
    assert.equal(chat.redrawn(id).length, 3);
    assert.equal(new Set(chat.redrawn(id).map((u) => u.outUpdateId)).size, 1, 'one update, however often it is sent');

    // One that never arrived cannot be drawn, and is let go.
    fake.nextCards.push(null);
    const lost = await card(main);
    await db.approval.update({ where: { id: lost.approvalId }, data: { status: 'DENIED', decidedAt: new Date() } });
    await closed(lost.id);
    assert.equal(chat.redrawn(lost.id).length, 1);

    // A refusal that proves nothing was delivered is tried again.
    fake.nextCards.push(refusal(400, 'NotThisTime'), { status: 200, body: JSON.stringify({ success: true, result: { deliverResults: [{ success: false, errorMsg: 'not now' }] } }) });
    const retried = await card(main);
    assert.equal(fake.requestsTo(CREATE_CARD_PATH).filter((r) => r.body.outTrackId === retried.id).length, 3);
  });

  await t.test('(8) a click that can no longer decide says so on the card', async () => {
    const { id, approvalId } = await card(main);
    await switches(alice, { approvalsInDingTalk: false });
    await click(alice, id, 'allow');
    assert.equal((await approvalOf(approvalId)).status, 'PENDING');
    assert.equal(outcomeOf(chat.redrawn(id)[0]), 'Answer this in Orbit.');
    await switches(alice, { approvalsInDingTalk: true });

    const idle = await working('Ends early');
    const stale = await card(idle);
    await sql.query(`UPDATE session SET turn_state = NULL, engine_turn_active = false WHERE id = $1`, [idle]);
    await click(alice, stale.id, 'allow');
    assert.notEqual((await approvalOf(stale.approvalId)).status, 'ALLOWED');
    assert.equal(outcomeOf(chat.redrawn(stale.id)[0]), 'No longer waiting for an answer');
  });

  await t.test('(9) an open card outlives the purge', async () => {
    const open = await card(main);
    const worker = new DingTalkOutboxService(db as unknown as PrismaService, {} as DingTalkAppService, {} as DingTalkClient);
    await worker.purge(new Date(Date.now() + 8 * 24 * 60 * 60_000));
    assert.ok(await rowOf(open.approvalId));
    assert.equal(await rowOf(first.approvalId), null);
    await click(alice, open.id, 'allow');
    assert.equal((await approvalOf(open.approvalId)).status, 'ALLOWED');
  });

  const logs = chat.logs();
  for (const secret of [...fake.credentials, alice.clientSecret, 'make deploy']) assert.ok(!logs.includes(secret), 'the log has a credential or a call’s words');
});
