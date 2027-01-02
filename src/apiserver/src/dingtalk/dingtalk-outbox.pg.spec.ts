/**
 * A session's replies on their way to DingTalk (docs/design/dingtalk-bot.md §6; migration 2440), and a worker that dies, against
 * a real PostgreSQL that `scripts/run-pg-spec.sh` migrates from empty, the production apiserver (`build/main.js`) and the
 * fake DingTalk (test-support/). What it is held to:
 *
 *   (1) the last words of a finished turn go to the owner through the send API, under the session's title and with a link to
 *       it; the id that comes back is what a quote continues the session by; a completion posted again sends nothing more;
 *   (2) with DingTalk refusing and then hanging, turn-complete is acknowledged; what was refused is sent later, and what
 *       got no answer is sent once and shown as unknown in Settings;
 *   (3) a refusal that proves nothing was delivered is tried again, a session's replies in order; a 5xx that proves nothing is not;
 *       someone DingTalk does not know is given up on; the quota and the ban are waited out;
 *   (4) a worker that dies while it sends leaves UNKNOWN, and nothing is sent again;
 *   (5) a worker that dies after a message's effects are committed and before the inbox row is stamped: the next one routes
 *       it again, and there is still one session, one turn, one binding and one reply;
 *   (6) an answer in the chat that DingTalk refused is tried again, and one it never answered is not;
 *   (6a) one that a ban holds back is said once after it, without a call before and without holding up the chat's next message;
 *       one given up on, or whose address expires meanwhile, is shown in Settings;
 *   (7) the test message; settled rows are purged after 7 days.
 *
 *   bash scripts/run-pg-spec.sh src/apiserver/src/dingtalk/dingtalk-outbox.pg.spec.ts
 */
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { test } from 'node:test';
import { setTimeout as sleep } from 'node:timers/promises';
import { uuidToBase62 } from '@orbit/shared';
import type { PrismaService } from '../prisma/prisma.service';
import type { DingTalkAppService } from './dingtalk-app.service';
import type { DingTalkClient } from './dingtalk-client';
import { DINGTALK_DIRECT_REPLIES as SAYS } from './dingtalk-direct.service';
import { DINGTALK_INBOX_MAX_ATTEMPTS } from './dingtalk-inbox.service';
import { DingTalkOutboxService } from './dingtalk-outbox';
import { DINGTALK_OWNER_REPLIES as OWNER } from './dingtalk-owner.service';
import { TOKEN_PATH } from './dingtalk-protocol';
import { directChat, until } from './test-support/direct-chat';
import { FAKE_BANS, FAKE_OVER_QUOTA, type FakeAnswer } from './test-support/fake-dingtalk';

const URL = process.env.COORDINATOR_PG_URL;
const refusal = (status: number, code: string): FakeAnswer => ({ status, body: JSON.stringify({ code, message: 'refused by the spec' }) });

test('DingTalk: replies reach the owner at most once, and nothing waits on DingTalk or is lost with a worker', {
  skip: !URL, concurrency: 1, timeout: 600_000,
}, async (t) => {
  const chat = await directChat(t, URL!, 50, { liveReplies: false });
  const { db, sql, fake, dm, queue, settled, session } = chat;
  // The first account's runner is the one the runner routes are called as.
  const alice = await chat.account('alice');
  const bob = await chat.account('bob');
  await chat.start();
  const sentWith = (words: string) => chat.sent().filter((text) => text.includes(words)).length;
  const messageOf = (id: string) => db.dingTalkMessage.findUnique({ where: { id } });

  let main = '';
  await t.test('(1) a finished turn’s last words are sent, and a quote of them continues the session', async () => {
    main = (await dm(alice, 'Fix the export bug')).sessionId!;
    const turnId = await chat.firstTurn(main);
    assert.equal((await chat.runTurn(main, turnId, 'The header row is written once now.')).status, 200);
    const { id } = await until('the reply registered', () => db.dingTalkOutbox.findUnique({ where: { turnId } }));
    await settled(id, 'SENT');
    const { title } = await db.session.findUniqueOrThrow({ where: { id: main } });
    const [text] = chat.sent();
    assert.ok(text.startsWith(`**${title}**\n\nThe header row is written once now.\n\n[Open in Orbit](`), text);
    assert.ok(text.endsWith(`/sessions/${uuidToBase62(main)})`), text);
    const { messageKey, postedAt } = (await messageOf(id))!;
    assert.ok(messageKey && postedAt);

    const quoted = await dm(alice, 'And the footer?', { quote: messageKey });
    assert.deepEqual([quoted.decision, quoted.sessionId], ['QUOTED', main]);
    assert.equal((await chat.complete(main, turnId)).status, 200);
    await sleep(500);
    assert.equal(chat.sent().length, 1);
  });

  await t.test('(2) with DingTalk refusing and then hanging, turn-complete is acknowledged', async () => {
    fake.nextSends.push(refusal(400, 'NotThisTime'), null);
    const [turn] = await chat.turns(main);
    let from = Date.now();
    assert.equal((await chat.runTurn(main, turn.id, 'Refused at first.')).status, 200);
    assert.ok(Date.now() - from < 5_000);
    const refused = await until('the reply registered', () => db.dingTalkOutbox.findUnique({ where: { turnId: turn.id } }));
    await until('the refusal', async () => (await db.dingTalkOutbox.findUniqueOrThrow({ where: { id: refused.id } })).attempts >= 1);
    // Its second attempt hangs. Another turn ends meanwhile.
    await until('the hanging send', () => sentWith('Refused at first.') === 2);
    await dm(alice, '/new Another session');
    const other = (await chat.sessions(alice)).at(-1)!.id;
    from = Date.now();
    assert.equal((await chat.runTurn(other, await chat.firstTurn(other), 'Said while DingTalk hangs.')).status, 200);
    assert.ok(Date.now() - from < 5_000);
    assert.equal((await db.dingTalkOutbox.findUniqueOrThrow({ where: { id: refused.id } })).status, 'SENDING', 'acknowledged while the send still hung');

    const unknown = await settled(refused.id, 'UNKNOWN');
    assert.match(unknown.lastError ?? '', /no answer within 15s/);
    await until('the other session’s reply', () => sentWith('Said while DingTalk hangs.') === 1);
    await sleep(500);
    assert.equal(sentWith('Refused at first.'), 2, 'not sent a third time');
    const message = (await messageOf(refused.id))!;
    assert.deepEqual([message.messageKey, message.postedAt !== null], [null, true], 'it may be in the chat, so it counts as posted');
    const { undelivered } = (await chat.settings(alice)).json.app;
    assert.deepEqual(undelivered.map((u: { sessionId: string; state: string }) => [u.sessionId, u.state]), [[uuidToBase62(main), 'UNKNOWN']]);
  });

  await t.test('(3) proven refusals are tried again in order; an ambiguous one is not; quota and ban are waited out', async () => {
    const s = await session(bob, 'bob’s session');
    // A limit, DingTalk's own 503, and a recipient held back prove that nothing was delivered.
    fake.nextSends.push(refusal(400, 'NotThisTime'), refusal(503, 'ServiceUnavailable'),
      { status: 200, body: JSON.stringify({ processQueryKey: 'held-back', flowControlledStaffIdList: [bob.staff] }) });
    const first = await queue(bob, s, 'the first reply');
    const second = await queue(bob, s, 'the second reply');
    await settled(second, 'SENT');
    const row = await db.dingTalkOutbox.findUniqueOrThrow({ where: { id: first } });
    assert.deepEqual([row.status, row.attempts], ['SENT', 4]);
    assert.notEqual((await messageOf(first))!.messageKey, 'held-back');
    const texts = chat.sent().filter((x) => /the (first|second) reply/.test(x)).map((x) => (x.includes('first') ? 1 : 2));
    assert.deepEqual(texts, [1, 1, 1, 1, 2]);

    // A 500 does not say whether it was delivered.
    fake.nextSends.push(refusal(500, 'InternalError'));
    await settled(await queue(bob, s, 'an ambiguous reply'), 'UNKNOWN');
    assert.equal(sentWith('an ambiguous reply'), 1);

    // Without a token the send was never made, whatever became of the token's own request.
    fake.expireTokens();
    fake.failTokens = 2;
    const before = fake.requestsTo(TOKEN_PATH).length;
    await settled(await queue(bob, s, 'after the token'), 'SENT');
    assert.ok(fake.requestsTo(TOKEN_PATH).length >= before + 3);

    fake.nextSends.push({ status: 200, body: JSON.stringify({ processQueryKey: 'nobody', invalidStaffIdList: [bob.staff] }) });
    const invalid = await queue(bob, s, 'to nobody');
    await settled(invalid, 'GAVE_UP');
    assert.equal(await messageOf(invalid), null, 'it is not in the chat');

    fake.nextSends.push(refusal(403, FAKE_OVER_QUOTA.code));
    const over = await queue(bob, s, 'over the quota');
    await settled(over, 'FAILED');
    await sleep(1_500);
    assert.equal(sentWith('over the quota'), 1, 'not tried again before the next probe');
    assert.notEqual((await chat.app(bob)).quotaExceededAt, null);
    await sql.query(`UPDATE dingtalk_app SET quota_exceeded_at = now() - interval '2 hours' WHERE id = $1`, [bob.appId]);
    await settled(over, 'SENT');
    assert.equal((await chat.app(bob)).quotaExceededAt, null);

    fake.nextSends.push(FAKE_BANS.html);
    const banned = await queue(bob, s, 'during a ban');
    await settled(banned, 'SENT');
    assert.equal(sentWith('during a ban'), 2);

    // Bound to someone else since: the old chat gets nothing more.
    const left = await db.dingTalkOutbox.create({
      data: { appId: bob.appId, sessionId: s, turnId: randomUUID(), conversationId: 'an-old-chat', staffId: 'staff-before', text: 'for someone else' },
    });
    await settled(left.id, 'GAVE_UP');
    assert.equal(sentWith('for someone else'), 0);
  });

  await t.test('(4) a worker that dies while it sends: unknown, and not sent again', async () => {
    const s = await session(bob, 'bob’s other session');
    fake.nextSends.push(null);
    const id = await queue(bob, s, 'cut off');
    await until('the send', () => sentWith('cut off') === 1);
    await killServer();
    await chat.start();
    await sql.query('UPDATE dingtalk_outbox SET due_at = now() WHERE id = $1', [id]);
    const row = await settled(id, 'UNKNOWN');
    assert.equal(row.lastError, 'Orbit stopped while it was sending this');
    assert.notEqual((await messageOf(id))!.postedAt, null);
    await sleep(500);
    assert.equal(sentWith('cut off'), 1);
  });

  /** SIGKILL, and an end to whatever its connections had in hand, as when its host goes. */
  async function killServer() {
    const { child } = chat.server();
    const gone = new Promise((resolve) => child.once('exit', resolve));
    child.kill('SIGKILL');
    await gone;
  }

  await t.test('(5) a worker that dies between a message’s effects and the stamp: routed again, everything still once', async () => {
    const LOCK = 35_440;
    const carol = await chat.account('carol');
    const dan = await chat.account('dan', null);
    const erin = await chat.account('erin');
    const current = await session(erin, 'erin’s session');
    const code = (await chat.settings(dan, 'POST', undefined, '/connect-codes')).json.code as string;
    // Every connection is up before the stamp is held.
    for (const a of [alice, bob, carol, dan, erin]) await until(`${a.clientId} connected`, () => fake.open(a.clientId)[0], 60_000);
    await sql.query(`CREATE FUNCTION spec_hold_stamp() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN
      IF NEW.processed_at IS NOT NULL AND OLD.processed_at IS NULL THEN PERFORM pg_advisory_xact_lock(${LOCK}); END IF; RETURN NEW; END $$`);
    await sql.query('CREATE TRIGGER spec_hold_stamp BEFORE UPDATE ON dingtalk_inbound_event FOR EACH ROW EXECUTE FUNCTION spec_hold_stamp()');
    await sql.query('SELECT pg_advisory_lock($1)', [LOCK]);
    const handled = [
      { a: carol, msgId: await chat.push(carol, 'Start this once') },
      { a: dan, msgId: await chat.push(dan, code) },
      { a: erin, msgId: await chat.push(erin, 'Say this once') },
      { a: alice, msgId: await chat.push(alice, 'Answer this once', { quote: null }) },
    ];
    // Each has done all it does and waits to stamp its row. (Two workers' batches, or one: it does not matter.)
    const waiting = async () => (await sql.query(
      `SELECT pid FROM pg_locks WHERE locktype = 'advisory' AND NOT granted AND objid = $1`, [LOCK])).rows.map((r) => r.pid as number);
    await until('four stamps waiting', async () => (await waiting()).length === handled.length);
    await killServer();
    for (const pid of await waiting()) await sql.query('SELECT pg_terminate_backend($1)', [pid]);
    await sql.query('SELECT pg_advisory_unlock($1)', [LOCK]);
    await sql.query('DROP TRIGGER spec_hold_stamp ON dingtalk_inbound_event');
    const state = async () => ({
      carol: (await chat.sessions(carol)).map((s) => s.prompt),
      threads: await db.dingTalkThread.count({ where: { appId: carol.appId } }),
      dan: [(await chat.app(dan)).ownerStaffId, fake.answersIn(dan.chat)],
      erin: (await chat.turns(current)).map((x) => x.content),
      alice: fake.answersIn(alice.chat),
      activities: await db.activity.count({ where: { credentialKind: 'DINGTALK' } }),
    });
    const before = await state();
    assert.deepEqual(before, {
      carol: ['Start this once'], threads: 1, dan: [dan.staff, [OWNER.connected]], erin: ['Say this once'], alice: [SAYS.unknownQuote],
      activities: before.activities,
    });
    for (const { a, msgId } of handled) assert.equal((await chat.event(a, msgId))!.processedAt, null, 'not stamped');

    await chat.start();
    await sql.query('UPDATE dingtalk_inbound_event SET lease_until = now() WHERE processed_at IS NULL');
    for (const { a, msgId } of handled) assert.equal((await chat.processed(a, msgId, 2)).attempts, 2);
    assert.deepEqual(await state(), before);

    // And the session's own reply, once its turn ends, is one.
    // The word that it started may have been going out when the worker died: its lease holds what follows it.
    await sql.query(`UPDATE dingtalk_outbox SET due_at = now() WHERE app_id = $1 AND status = 'SENDING'`, [carol.appId]);
    await queue(carol, (await chat.sessions(carol))[0].id, 'the one reply');
    await until('carol’s reply', () => sentWith('the one reply') === 1);
  });

  await t.test('(6) an answer DingTalk refused is tried again; one it never answered is not, and the owner is told', async () => {
    const at = () => fake.answersIn(bob.chat).length;
    let from = at();
    fake.nextWebhooks.push(refusal(400, 'NotThisTime'));
    const retried = await dm(bob, 'what?', { quote: null });
    assert.deepEqual([retried.answerState, retried.attempts, at() - from], ['SENT', 2, 2]);

    from = at();
    fake.nextWebhooks.push(null);
    const lost = await dm(bob, 'what now?', { quote: null });
    assert.deepEqual([lost.answerState, lost.attempts, at() - from], ['UNKNOWN', 1, 1]);
    assert.match((await chat.app(bob)).lastError ?? '', /may not have arrived.*no answer within 15s/);

    // An address that is not DingTalk's is not called.
    const elsewhere = await dm(bob, 'what?', { quote: null, over: { sessionWebhook: 'https://example.invalid/hook' } });
    assert.equal(elsewhere.answerState, 'FAILED');
  });

  await t.test('(6a) an answer a ban holds back is said once after it; one given up on is shown to the owner', async () => {
    const fay = await chat.account('fay');
    await until('fay’s connection', () => fake.open(fay.clientId)[0], 60_000);
    const answers = () => fake.answersIn(fay.chat);
    const told = async () => (await chat.settings(fay)).json.app.lastError as string | null;

    // A reply meets the ban, and opens the breaker.
    fake.nextSends.push(FAKE_BANS['1111']);
    const reply = await queue(bob, await session(bob, 'bob’s banned session'), 'meets the ban');
    const breaker = await until('the breaker open', async () =>
      (await sql.query(`SELECT blocked_until AS until FROM dingtalk_call_limit WHERE scope = '*' AND blocked_until > now()`)).rows[0]?.until as Date | undefined);
    const met = fake.requests.length;
    const quoted = await chat.push(fay, 'what?', { quote: null });
    const usage = await chat.push(fay, '/new');
    const expired = await chat.push(fay, '/new', { chat: 'another-chat', over: { sessionWebhookExpiredTime: breaker.getTime() - 500 } });
    const later = await dm(fay, '/new Do not wait for the ban');
    assert.ok(later.processedAt! < breaker, 'the later message was not held up');
    assert.deepEqual((await chat.sessions(fay)).map((s) => s.prompt), ['Do not wait for the ban']);
    for (const id of [quoted, usage, expired]) {
      const held = await until(`${id} held back`, async () => {
        const row = await chat.event(fay, id);
        return row?.answerState === 'FAILED' && row.error ? row : null;
      });
      assert.deepEqual([held.attempts, held.processedAt, held.leaseUntil], [1, null, breaker]);
    }
    assert.ok(Date.now() < breaker.getTime(), 'all of it while the breaker was open');

    for (const id of [quoted, usage]) {
      const said = await chat.processed(fay, id);
      assert.deepEqual([said.answerState, said.attempts], ['SENT', 2]);
      assert.ok(said.processedAt! >= breaker);
    }
    await settled(reply, 'SENT');
    await sleep(500);
    assert.deepEqual(answers(), [SAYS.unknownQuote, SAYS.newUsage], 'each once, in order');
    assert.deepEqual(fake.requests.slice(met).filter((r) => r.at < breaker.getTime()), [], 'DingTalk is not called while the breaker is open');

    // Its address was good until just before the ban ended.
    assert.equal((await chat.processed(fay, expired)).answerState, 'FAILED');
    assert.deepEqual(fake.answersIn('another-chat'), []);
    assert.match((await told()) ?? '', /may not have arrived.*address has expired/);

    // Refused every time: given up on, and the chat goes on meanwhile.
    await db.dingTalkApp.update({ where: { id: fay.appId }, data: { lastError: null } });
    const from = answers().length;
    fake.nextWebhooks.push(...Array.from({ length: DINGTALK_INBOX_MAX_ATTEMPTS }, () => refusal(400, 'NotThisTime')));
    const hopeless = await chat.push(fay, 'what?', { quote: null });
    await until('the owner told', told);
    const row = (await chat.event(fay, hopeless))!;
    assert.deepEqual([row.answerState, row.attempts, row.processedAt], ['FAILED', DINGTALK_INBOX_MAX_ATTEMPTS, null]);
    assert.match((await told())!, /may not have arrived.*NotThisTime/);
    assert.equal((await dm(fay, '/new')).answerState, 'SENT');
    assert.equal(answers().length - from, DINGTALK_INBOX_MAX_ATTEMPTS + 1);
  });

  await t.test('(7) the test message, and the purge', async () => {
    const reply = await chat.settings(bob, 'POST', undefined, '/test');
    assert.deepEqual([reply.status, reply.json], [200, { sent: true }]);

    const worker = new DingTalkOutboxService(db as unknown as PrismaService, {} as DingTalkAppService, {} as DingTalkClient);
    const settledRows = await db.dingTalkOutbox.count({ where: { status: { in: ['SENT', 'UNKNOWN', 'GAVE_UP'] } } });
    const messages = await db.dingTalkMessage.count();
    assert.equal(await worker.purge(), 0);
    assert.equal(await worker.purge(new Date(Date.now() + 8 * 24 * 60 * 60_000)), settledRows);
    assert.equal(await db.dingTalkMessage.count(), messages, 'what a quote is matched against stays');
  });
});
