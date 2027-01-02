/**
 * What a DingTalk that fails costs everything else: nothing (docs/design/dingtalk-bot.md §6), against a real PostgreSQL that
 * `scripts/run-pg-spec.sh` migrates from empty, the production apiserver (`build/main.js`), the fake DingTalk and Feishu,
 * and fakes of APNs and FCM (push/test-support/fake-device-push.ts). Alice has DingTalk connected and Bob Feishu; each has
 * an iPhone and an Android phone. DingTalk in turn refuses connections, has their packets dropped, hangs, answers that the monthly quota is used up,
 * delivers messages without their text (20001), and gives each of the two answers of the ban on an address. Each time:
 *
 *   (1) turn-complete is acknowledged for both accounts while DingTalk is failing, as is a message an agent sends its owner;
 *   (2) an approval of either account, and that message, reach both phones, and Bob's reach his Feishu;
 *   (3) while the breaker is open or the organization is over its quota, DingTalk is not called at all;
 *   (4) once DingTalk is well again the same process connects and sends: what is waiting, unless DingTalk may have it
 *       already, and what comes next.
 *
 *   bash scripts/run-pg-spec.sh src/apiserver/src/dingtalk/dingtalk-faults.pg.spec.ts
 */
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { test, type TestContext } from 'node:test';
import { setTimeout as sleep } from 'node:timers/promises';
import { FEISHU_TEST_OPEN_PLATFORM_ENV } from '../feishu/feishu-open-platform';
import { FakeOpenPlatform } from '../feishu/test-support/fake-open-platform';
import { encryptSecret } from '../providers/provider-crypto';
import { FakeDevicePush } from '../push/test-support/fake-device-push';
import { directChat, until, type ChatAccount } from './test-support/direct-chat';
import { FAKE_BANS, FAKE_OVER_QUOTA } from './test-support/fake-dingtalk';

const URL = process.env.COORDINATOR_PG_URL;
/** The breaker's 5 minutes take 10 seconds. */
const SCALE = 30;
/** What does not wait on DingTalk is done well within this; one that did would take the 10 seconds a connection may, or the 15 a request may. */
const PROMPT_MS = 5_000;

interface Fault {
  name: string;
  begin(): Promise<unknown> | unknown;
  /** Resolves once Orbit has met it. `reply` is the outbox row of the turn that ended first. */
  met(reply: string): Promise<unknown>;
  /** What must be so while it lasts, after everything else was done. `rows` are Alice's two replies and her card. */
  during?(rows: string[]): Promise<unknown>;
  end(): Promise<unknown> | unknown;
  /** From when DingTalk is not to be called until `end`, or until the breaker closes: everything after `met`. */
  quiet: boolean;
  /** How the replies and the card made meanwhile end. */
  leaves: 'SENT' | 'UNKNOWN';
}

test('a DingTalk that fails holds up no turn, and no alert by APNs, FCM or another account’s Feishu', {
  skip: !URL, concurrency: 1, timeout: 600_000,
}, async (t) => {
  const phones = new FakeDevicePush();
  const feishu = new FakeOpenPlatform();
  t.after(async () => {
    await phones.stop();
    await feishu.stop();
  });
  const chat = await directChat(t, URL!, SCALE, { liveReplies: false });
  const { db, sql, fake } = chat;
  const alice = await chat.account('alice');
  const bob = await chat.account('bob');
  await db.dingTalkApp.update({ where: { id: alice.appId }, data: { alertsInDingTalk: true, approvalsInDingTalk: true } });
  await db.dingTalkApp.delete({ where: { id: bob.appId } });
  const app = { platform: 'FEISHU' as const, appId: `cli_${randomUUID().slice(0, 8)}`, appSecret: `secret-${randomUUID()}` };
  feishu.addApp(app);
  await sql.query('INSERT INTO feishu_deployment_setting (id, allowed) VALUES (1, true) ON CONFLICT (id) DO UPDATE SET allowed = true');
  await db.feishuApp.create({
    data: { ownerId: bob.ownerId, platform: app.platform, appId: app.appId, appSecretEnc: encryptSecret(app.appSecret), ownerOpenId: 'ou_bob', alertsInFeishu: true },
  });
  for (const { ownerId } of [alice, bob]) {
    await db.deviceToken.createMany({
      data: [
        { userId: ownerId, token: `ios-${ownerId}`, platform: 'ios', bundleId: 'io.orbitd.app' },
        { userId: ownerId, token: `android-${ownerId}`, platform: 'android', bundleId: 'io.orbitd.android' },
      ],
    });
  }
  const server = await chat.start({ ...(await phones.start()), [FEISHU_TEST_OPEN_PLATFORM_ENV]: await feishu.start() });

  /** A session with a turn running, in no chat. */
  async function working(a: ChatAccount, title: string): Promise<string> {
    const id = await chat.session(alice, title);
    await db.dingTalkThread.deleteMany({ where: { sessionId: id } });
    await sql.query(
      `UPDATE session SET owner_id = $2, creator_id = $2, workspace_id = $3, assigned_runner_id = $4, turn_state = 'IN_FLIGHT', engine_turn_active = true WHERE id = $1`,
      [id, a.ownerId, a.workspaceId, a.runnerId]);
    return id;
  }
  async function prompt<T>(what: string, act: () => Promise<T>): Promise<T> {
    const from = Date.now();
    const result = await act();
    const took = Date.now() - from;
    assert.ok(took < PROMPT_MS, `${what} took ${took}ms`);
    return result;
  }
  /** A turn runs to its end. Answers the reply's outbox row, for a session of a DingTalk chat. */
  async function finish(a: ChatAccount, sessionId: string, words: string) {
    const turnId = await chat.firstTurn(sessionId);
    const reply = await prompt('turn-complete', () => chat.runTurn(sessionId, turnId, words, a));
    assert.equal(reply.status, 200, reply.text);
    return (await db.dingTalkOutbox.findUnique({ where: { turnId } }))?.id ?? null;
  }
  /** The runner asks for an approval. */
  async function ask(a: ChatAccount, sessionId: string): Promise<string> {
    const filed = await chat.runner('POST', `/sessions/${sessionId}/approvals`, { toolName: 'Bash', input: { command: 'make deploy' }, toolUseId: `tu-${randomUUID()}` }, {}, a);
    assert.equal(filed.status, 201, filed.text);
    return (await db.approval.findFirstOrThrow({ where: { sessionId } })).id;
  }
  const cardRow = async (approvalId: string) => (await until('the card row', () => db.dingTalkOutbox.findFirst({ where: { approvalId } }))).id;
  const reached = (a: ChatAccount, via: 'apns' | 'fcm', words: string) => phones.pushes.some((p) => p.via === via && p.token.endsWith(a.ownerId) && p.body.includes(words));
  const inFeishu = (words: string) => feishu.messages.some((m) => m.method === 'POST' && JSON.stringify(m.body).includes(words));
  /** The words are on both of the account's phones, and in Feishu for Bob. */
  const alerted = (a: ChatAccount, words: string) => until(`“${words}” on both phones${a === bob ? ' and in Feishu' : ''}`, () =>
    reached(a, 'apns', words) && reached(a, 'fcm', words) && (a !== bob || inFeishu(words)), PROMPT_MS);
  /** How often DingTalk was asked for something with these words in it. */
  const asked = (words: string) => fake.requests.filter((r) => JSON.stringify(r.body).includes(words)).length;
  const stateOf = (id: string) => db.dingTalkOutbox.findUniqueOrThrow({ where: { id } });
  const pausedUntil = async () => (await sql.query(`SELECT blocked_until AS until FROM dingtalk_call_limit WHERE scope = '*' AND blocked_until > now()`)).rows[0]?.until as Date | undefined;
  const connected = () => until('Alice’s connection', () => fake.open(alice.clientId)[0], 60_000);

  const overQuota = async () => (await chat.app(alice)).quotaExceededAt !== null;
  const ban = (form: keyof typeof FAKE_BANS): Fault => ({
    name: `the ${form} ban`,
    begin: () => { fake.everything = FAKE_BANS[form]; },
    met: async () => {
      await until('the breaker open', pausedUntil);
      // A connection that ends meanwhile is not opened again either.
      fake.drop(alice.clientId);
    },
    during: async () => {
      const tested = await prompt('the test message', () => chat.settings(alice, 'POST', undefined, '/test'));
      assert.equal(tested.status, 502, tested.text);
    },
    end: () => { fake.everything = null; },
    quiet: true, leaves: 'SENT',
  });
  const faults: Fault[] = [
    {
      name: 'connections refused',
      begin: () => fake.refuseConnections(),
      met: (reply) => until('the refusal', async () => /ECONNREFUSED/.test((await stateOf(reply)).lastError ?? '')),
      end: () => fake.listen(),
      quiet: false, leaves: 'SENT',
    },
    {
      name: 'packets dropped',
      begin: () => fake.dropPackets(),
      met: (reply) => until('the connection given up on', async () => /UND_ERR_CONNECT_TIMEOUT/.test((await stateOf(reply)).lastError ?? '')),
      end: () => fake.listen(),
      quiet: false, leaves: 'SENT',
    },
    {
      name: 'no answer',
      begin: () => {
        fake.hanging = true;
        fake.drop(alice.clientId);
      },
      // The requests themselves: a row says SENDING a moment before its request is made.
      met: () => until('the send left unanswered', () => asked('First reply, no answer')),
      during: (rows) => until('all three sends left unanswered', () => ['First reply, no answer', 'Second reply, no answer', rows[2]].every(asked), PROMPT_MS),
      end: () => { fake.hanging = false; },
      quiet: false, leaves: 'UNKNOWN',
    },
    {
      name: 'the monthly quota',
      begin: () => { fake.nextSends.push({ status: 403, body: JSON.stringify(FAKE_OVER_QUOTA) }); },
      met: () => until('the quota on the app', overQuota),
      // An hour goes by.
      end: () => sql.query(`UPDATE dingtalk_app SET quota_exceeded_at = quota_exceeded_at - interval '1 hour' WHERE id = $1`, [alice.appId]),
      quiet: true, leaves: 'SENT',
    },
    {
      name: 'messages without text (20001)',
      begin: async () => {
        for (const field of ['errCode', 'errorCode']) {
          const row = await chat.dm(alice, '', { over: { text: undefined, [field]: 20001 } });
          assert.deepEqual([row.decision, row.sessionId], [null, null], 'it goes to no session');
        }
      },
      met: async () => assert.ok(await overQuota()),
      // The next one has its text.
      end: () => chat.dm(alice, '/new Back again'),
      quiet: true, leaves: 'SENT',
    },
    ban('1111'),
    ban('html'),
  ];

  const well = async (name: string) => {
    await connected();
    const reply = await finish(alice, await chat.session(alice, `Well ${name}`), `A reply ${name}`);
    const card = await cardRow(await ask(alice, await working(alice, `A card ${name}`)));
    await Promise.all([reply!, card].map((id) => chat.settled(id, 'SENT')));
  };

  async function contained(t: TestContext, fault: Fault) {
    const { name } = fault;
    const sessions = {
      first: await chat.session(alice, `First ${name}`), second: await chat.session(alice, `Second ${name}`), bob: await working(bob, `Turn ${name}`),
      asks: [await working(alice, `Alice asks, ${name}`), await working(bob, `Bob asks, ${name}`)],
      tells: [await working(alice, `Alice’s agent, ${name}`), await working(bob, `Bob’s agent, ${name}`)],
    };
    await fault.begin();
    const first = (await finish(alice, sessions.first, `First reply, ${name}`))!;
    await fault.met(first);
    const met = fake.requests.length;
    const breaker = await pausedUntil();

    // (1) and (2), all of it at once.
    const began = Date.now();
    const [second, , approvalId] = await Promise.all([
      finish(alice, sessions.second, `Second reply, ${name}`),
      finish(bob, sessions.bob, 'Bob’s turn'),
      ask(alice, sessions.asks[0]),
      ask(bob, sessions.asks[1]),
      alerted(alice, `Alice asks, ${name}`),
      alerted(bob, `Bob asks, ${name}`),
      ...[alice, bob].map(async (a, i) => {
        const words = `Look at this, ${a.staff}, ${name}`;
        const told = await prompt('notify', () => chat.runner('POST', '/notify', { message: words }, { 'x-orbit-session-id': sessions.tells[i] }, a));
        assert.deepEqual(told.json, { delivered: true, devices: 2, ...(a === bob ? { feishu: true } : { dingtalk: true }) }, told.text);
        await alerted(a, words);
      }),
    ]);
    t.diagnostic(`${name}: everything else was done in ${Date.now() - began}ms`);
    const card = await cardRow(approvalId);
    const rows = [first, second!, card];
    await fault.during?.(rows);
    for (const id of rows) assert.notEqual((await stateOf(id)).status, 'SENT', 'DingTalk was still failing');

    // (3)
    if (fault.quiet && !breaker) {
      await sleep(1_000);
      assert.deepEqual(fake.requests.slice(met), [], 'DingTalk is not called');
    }
    await fault.end();
    if (breaker) {
      assert.ok(Date.now() < breaker.getTime(), 'all of it while the breaker was open');
      await sleep(breaker.getTime() - Date.now() + 200);
      assert.deepEqual(fake.requests.slice(met).filter((r) => r.at < breaker.getTime()), [], 'DingTalk is not called while the breaker is open');
    }

    // (4)
    for (const id of rows) await chat.settled(id, fault.leaves);
    if (fault.leaves === 'UNKNOWN') {
      assert.equal(asked(`First reply, ${name}`), 1, 'what DingTalk may have is not sent again');
    }
    await well(`after ${name}`);
    assert.deepEqual([chat.servers.length, server.child.exitCode], [1, null], 'the same process');
  }

  await well('before');
  for (const fault of faults) await t.test(fault.name, (t) => contained(t, fault));
});
