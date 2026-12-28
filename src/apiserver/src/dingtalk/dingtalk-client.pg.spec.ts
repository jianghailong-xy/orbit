/**
 * The one door Orbit calls DingTalk through (docs/design/dingtalk-bot.md §3.2, §6; migration 2412), against a real PostgreSQL that
 * `scripts/run-pg-spec.sh` migrates from empty and a fake DingTalk (test-support/fake-dingtalk.ts). Two clients with a
 * limiter each stand for two apiservers. What it is held to:
 *
 *   (1) one app makes at most 10 calls in a second and the deployment 100, counted across both; a call waits for its turn,
 *       and is given up on as `busy`, unsent, after 10 seconds;
 *   (2) the access token is cached and traded once; one DingTalk no longer takes is replaced, once;
 *   (3) a limit per second is tried again; the monthly quota is not, and is on the app until a send gets through; HTTP 200
 *       with the person on one of its two lists is not a delivery;
 *   (4) the ban's two answers, `{"status":1111,…}` and an HTML page, each stop every call of both, whatever the app, until
 *       the breaker's period is over, and calls go out again after it;
 *   (5) a send whose connection is never made, its packets dropped, is known not to have left, and goes out once the address
 *       can be reached; one that was made and gets no answer may have arrived. That the outbox sends the first again and not
 *       the second is in dingtalk-faults.pg.spec.ts.
 *
 *   bash scripts/run-pg-spec.sh src/apiserver/src/dingtalk/dingtalk-client.pg.spec.ts
 */
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { test } from 'node:test';
import { setTimeout as sleep } from 'node:timers/promises';

import type { PrismaClient } from '@prisma/client';
import { Client } from 'pg';

import { prismaClientFor } from '../prisma/prisma-client';
import type { PrismaService } from '../prisma/prisma.service';
import { assertCoordinatorPgUrlIsIsolated, verifyCoordinatorPgIdentity } from '../projects/coordinator-pg-test-safety';
import { DingTalkClient, describeFailure, mayHaveArrived } from './dingtalk-client';
import { APP_CALLS_PER_SECOND, DEPLOYMENT_CALLS_PER_SECOND, DingTalkLimiter } from './dingtalk-limiter';
import { DINGTALK_TEST_API_ENV, SEND_TO_USERS_PATH, TOKEN_PATH } from './dingtalk-protocol';
import { DINGTALK_TEST_TIME_SCALE_ENV, dingtalkTiming } from './dingtalk-timing';
import { FAKE_BANS, FAKE_OVER_QUOTA, FAKE_THROTTLED, FakeDingTalk } from './test-support/fake-dingtalk';

const URL = process.env.COORDINATOR_PG_URL;
// The breaker's 5 minutes take 6 seconds.
process.env[DINGTALK_TEST_TIME_SCALE_ENV] = '50';
const RUN = randomUUID().slice(0, 8);
const TEXT = { msgKey: 'sampleText', msgParam: { content: 'hello' } };

test('calls to DingTalk: limited across apiservers, stopped by a ban, and their refusals read', {
  skip: !URL, concurrency: 1, timeout: 300_000,
}, async (t) => {
  const url = URL!;
  assertCoordinatorPgUrlIsIsolated(url);
  const sql = new Client({ connectionString: url, connectionTimeoutMillis: 5_000 });
  await sql.connect();
  const db: PrismaClient = prismaClientFor(url);
  const fake = new FakeDingTalk();
  t.after(async () => {
    await fake.stop();
    await db.$disconnect().catch(() => undefined);
    await sql.end().catch(() => undefined);
  });
  await verifyCoordinatorPgIdentity(sql);
  process.env[DINGTALK_TEST_API_ENV] = await fake.start();
  const prisma = db as unknown as PrismaService;
  const limiters = [new DingTalkLimiter(prisma), new DingTalkLimiter(prisma)];
  const [one, two] = limiters.map((limiter) => new DingTalkClient(prisma, limiter));
  const app = (name: string) => {
    const made = { clientId: `ding-${name}-${RUN}`, clientSecret: `secret-${name}-${randomUUID()}`, robotCode: null };
    fake.addApp(made.clientId, made.clientSecret);
    return made;
  };
  /** Every admission counted, in the second PostgreSQL counted it in: the most any second had. */
  const most = async (scope: string, running: Promise<unknown>) => {
    let max = 0;
    let done = false;
    void running.finally(() => { done = true; });
    while (!done) {
      const { rows } = await sql.query('SELECT calls FROM dingtalk_call_limit WHERE scope = $1', [scope]);
      max = Math.max(max, rows[0]?.calls ?? 0);
      await sleep(20);
    }
    return max;
  };

  await t.test('(1) the limits hold across apiservers, and a call that waits too long is given up on', async () => {
    const greedy = `ding-greedy-${RUN}`;
    const askedAt = Date.now();
    const asked = Promise.all(Array.from({ length: 150 }, (_, i) => limiters[i % 2].admit(greedy)));
    assert.ok((await most(greedy, asked)) <= APP_CALLS_PER_SECOND);
    const answers = (await asked).map((a) => a.kind);
    const went = answers.filter((k) => k === 'go').length;
    // Every one of the clock's seconds they touched, counted from the time they took: a busy host adds to the ten.
    const seconds = Math.ceil((Date.now() - askedAt) / 1_000) + 1;
    assert.ok(went > APP_CALLS_PER_SECOND && went <= APP_CALLS_PER_SECOND * seconds, `${went} went in ${seconds} seconds`);
    assert.equal(answers.filter((k) => k === 'busy').length, 150 - went);

    const started = Date.now();
    const crowd = Promise.all(Array.from({ length: 250 }, (_, i) => limiters[i % 2].admit(`ding-crowd-${i % 25}-${RUN}`)));
    assert.ok((await most('*', crowd)) <= DEPLOYMENT_CALLS_PER_SECOND);
    assert.ok((await crowd).every((a) => a.kind === 'go'));
    assert.ok(Date.now() - started >= 1_000, 'two hundred and fifty calls need three seconds of the clock');
  });

  await t.test('(2) one token trade serves many calls, and a token DingTalk no longer takes is replaced once', async () => {
    const a = app('token');
    for (let i = 0; i < 3; i++) assert.equal((await one.sendToUser(a, 'staff', TEXT)).ok, true);
    assert.equal(fake.requestsTo(TOKEN_PATH, a.clientId).length, 1);
    const sent = fake.requestsTo(SEND_TO_USERS_PATH).at(-1)!;
    assert.deepEqual(sent.body, { robotCode: a.clientId, userIds: ['staff'], msgKey: 'sampleText', msgParam: '{"content":"hello"}' });
    fake.expireTokens();
    assert.equal((await one.sendToUser(a, 'staff', TEXT)).ok, true);
    assert.equal(fake.requestsTo(TOKEN_PATH, a.clientId).length, 2);
    // A secret that changed is traded for a token of its own.
    const rotated = { ...a, clientSecret: `rotated-${randomUUID()}` };
    fake.addApp(rotated.clientId, rotated.clientSecret);
    assert.equal((await one.sendToUser(rotated, 'staff', TEXT)).ok, true);
    assert.equal(fake.requestsTo(TOKEN_PATH, a.clientId).at(-1)!.body.appSecret, rotated.clientSecret);
  });

  await t.test('(3) a limit per second is tried again, the quota is kept on the app, and undelivered is not sent', async () => {
    const a = app('answers');
    const owner = randomUUID();
    await db.user.create({ data: { id: owner, email: `dingtalk-client-${RUN}@dingtalk.invalid`, name: 'DingTalk client', passwordHash: 'x' } });
    await db.dingTalkApp.create({ data: { ownerId: owner, clientId: a.clientId, clientSecretEnc: 'not read here' } });
    const quotaExceededAt = async () => (await db.dingTalkApp.findUniqueOrThrow({ where: { ownerId: owner } })).quotaExceededAt;
    const refuse = (body: unknown) => ({ status: 403, body: JSON.stringify(body) });

    fake.nextSends.push(refuse(FAKE_THROTTLED));
    assert.equal((await one.sendToUser(a, 'staff', TEXT)).ok, true);
    assert.equal(fake.nextSends.length, 0);

    const sends = () => fake.requestsTo(SEND_TO_USERS_PATH).length;
    fake.nextSends.push(refuse(FAKE_OVER_QUOTA));
    const before = sends();
    const over = await one.sendToUser(a, 'staff', TEXT);
    assert.deepEqual(over, { ok: false, kind: 'quota', ...FAKE_OVER_QUOTA });
    assert.equal(sends() - before, 1, 'not tried again');
    assert.ok(await quotaExceededAt());
    assert.equal((await one.sendToUser(a, 'staff', TEXT)).ok, true);
    assert.equal(await quotaExceededAt(), null, 'a send that gets through clears it');

    fake.sendLists = { invalidStaffIdList: ['staff'] };
    assert.deepEqual(await one.sendToUser(a, 'staff', TEXT), { ok: false, kind: 'undelivered', reason: 'INVALID_RECIPIENT' });
    fake.sendLists = { flowControlledStaffIdList: ['staff'] };
    assert.deepEqual(await one.sendToUser(a, 'staff', TEXT), { ok: false, kind: 'undelivered', reason: 'FLOW_CONTROLLED' });
    fake.sendLists = {};
  });

  await t.test('(5) a connection that is never made is told apart from an answer that does not come', async () => {
    const a = app('dropped');
    const sends = () => fake.requestsTo(SEND_TO_USERS_PATH).filter((r) => r.body.robotCode === a.clientId).length;
    assert.equal((await one.sendToUser(a, 'staff', TEXT)).ok, true, 'it holds a token already');
    assert.equal(sends(), 1);

    await fake.dropPackets();
    const dropped = await one.sendToUser(a, 'staff', TEXT);
    assert.ok(!dropped.ok);
    assert.equal(mayHaveArrived(dropped), false);
    assert.deepEqual(dropped, { ok: false, kind: 'unknown', reason: 'UND_ERR_CONNECT_TIMEOUT', unsent: true });
    await fake.listen();
    assert.equal(sends(), 1);
    assert.equal((await one.sendToUser(a, 'staff', TEXT)).ok, true, 'it goes out once the address can be reached');
    assert.equal(sends(), 2);

    fake.nextSends.push(null);
    const unanswered = await one.sendToUser(a, 'staff', TEXT);
    assert.ok(!unanswered.ok);
    assert.equal(mayHaveArrived(unanswered), true);
    assert.deepEqual(unanswered, { ok: false, kind: 'unknown', reason: 'no answer within 15s' });
    assert.equal(sends(), 3, 'it was sent, once');
  });

  for (const form of ['1111', 'html'] as const) {
    await t.test(`(4) the ${form} ban answer stops every call of every app, from both, for the breaker's period`, async () => {
      const [a, b] = [app(`ban-a-${form}`), app(`ban-b-${form}`)];
      assert.equal((await two.sendToUser(b, 'staff', TEXT)).ok, true, 'b holds a token already');
      fake.everything = FAKE_BANS[form];
      const started = Date.now();
      const first = await one.checkCredentials(a);
      fake.everything = null;
      assert.equal(first.ok, false);
      assert.ok(!first.ok && first.kind === 'banned');
      const until = first.until.getTime();
      const { banMs } = dingtalkTiming();
      assert.ok(until >= started + banMs - 100 && until <= Date.now() + banMs + 100, 'the whole period');
      assert.equal(describeFailure(first), 'DingTalk is refusing every call from this server for now');

      const asked = fake.requests.length;
      let rounds = 0;
      while (Date.now() < until - 500) {
        const answers = [await one.checkCredentials(a), await two.openConnection(b), await two.sendToUser(b, 'staff', TEXT)];
        // A round a busy host held up past the period's end says nothing of the period.
        if (Date.now() >= until) break;
        rounds += 1;
        for (const answer of answers) {
          assert.ok(!answer.ok && answer.kind === 'banned');
          assert.equal(answer.until.getTime(), until);
        }
        await sleep(200);
      }
      assert.ok(rounds > 0);
      assert.deepEqual(fake.requests.slice(asked).filter((r) => r.at < until), [], 'DingTalk was asked nothing');
      await sleep(until - Date.now() + 200);
      assert.equal((await two.sendToUser(b, 'staff', TEXT)).ok, true, 'calls go out again');
      assert.equal(await limiters[0].pausedUntil(), null);
    });
  }
});
