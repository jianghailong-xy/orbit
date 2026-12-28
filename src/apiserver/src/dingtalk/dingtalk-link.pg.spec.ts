/**
 * The leader's one Stream connection of every app, and the inbound inbox (docs/design/dingtalk-bot.md §3.2, §3.3, §6;
 * migration 2412), against a real PostgreSQL that `scripts/run-pg-spec.sh` migrates from empty, TWO production apiservers
 * (`build/main.js`, two processes on one database) and one fake DingTalk (test-support/fake-dingtalk.ts) that speaks the
 * documented Stream protocol. What it is held to:
 *
 *   (1) the inbox worker, in this process: a failure keeps its error and is retried up to five claims; two workers take
 *       each row once; the purge deletes what was settled more than 7 days ago and nothing else;
 *   (2) only the leader connects, once per app, and either apiserver answers the app as CONNECTED;
 *   (3) a message is stored before it is acknowledged; delivered again under a new `headers.messageId` with the same
 *       `data.msgId`, later or at the same moment, it is acknowledged and not processed again;
 *   (4) a message the leader stored and never acknowledged because it died, delivered again to the next leader, is
 *       processed once; one a dead process had claimed is processed; a leader that stops hands over, and one that loses its
 *       lock closes its connections;
 *   (5) DingTalk's ping is answered; a `disconnect` and a dropped network are followed by one new connection, which a
 *       message still in hand on the old one does not hold up;
 *   (6) a secret DingTalk refuses backs off past the cap of transient failures, with DingTalk's reason as the app's state,
 *       until the right one is saved; no answer, an error of DingTalk's own, a dropped handshake and a connection that ends
 *       as it opens never wait longer than that cap;
 *   (7) inbound 20001, under either field name, and the API's quota error are the app's state until a message arrives whole
 *       or a send goes through;
 *   (8) each form of the ban answer, whichever process meets it, stops every call of both for the breaker's period;
 *   (9) switched off, turned off by the administrators, or removed, an app is disconnected;
 *  (10) with many apps connected, one whose connection ends or is told to disconnect connects again at once; all of them
 *       together, dropped or taken over, each wait for a turn and stay within the deployment's limit of calls;
 *  (11) no log line or row carries a Client Secret, an access token or a connection ticket, nor a log a message's text.
 *
 *   bash scripts/run-pg-spec.sh src/apiserver/src/dingtalk/dingtalk-link.pg.spec.ts
 */
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { test } from 'node:test';
import { setTimeout as sleep } from 'node:timers/promises';

import { JwtService } from '@nestjs/jwt';
import type { PrismaClient } from '@prisma/client';
import { Client } from 'pg';

import { call, startApiserver, type Apiserver } from '../auth/pat-test-apiserver';
import { hashPassword } from '../common/crypto.util';
import { prismaClientFor } from '../prisma/prisma-client';
import type { PrismaService } from '../prisma/prisma.service';
import { assertCoordinatorPgUrlIsIsolated, verifyCoordinatorPgIdentity } from '../projects/coordinator-pg-test-safety';
import { encryptSecret } from '../providers/provider-crypto';
import type { ControlPlaneLeader } from '../realtime/control-plane-leader';
import { DINGTALK_INBOX_MAX_ATTEMPTS, DingTalkInboxService } from './dingtalk-inbox.service';
import type { DingTalkAppService } from './dingtalk-app.service';
import { DingTalkClient } from './dingtalk-client';
import { DEPLOYMENT_CALLS_PER_SECOND, DingTalkLimiter } from './dingtalk-limiter';
import type { DingTalkOutboxService } from './dingtalk-outbox';
import { DingTalkLinkService } from './dingtalk-link.service';
import { DINGTALK_TEST_API_ENV, OPEN_CONNECTION_PATH, SEND_TO_USERS_PATH } from './dingtalk-protocol';
import type { DingTalkInbound, DingTalkRouter } from './dingtalk-router';
import { DINGTALK_TEST_TIME_SCALE_ENV, dingtalkTiming } from './dingtalk-timing';
import { FAKE_BAD_CREDENTIALS, FAKE_BANS, FAKE_OVER_QUOTA, FakeDingTalk } from './test-support/fake-dingtalk';

const URL = process.env.COORDINATOR_PG_URL;
process.env.PROVIDER_SECRET_KEY = `dingtalk-link-${randomUUID()}`;
// The module's clocks 20 times faster, in this process and in the apiservers: the first backoff is 250 ms, the ban 15 s.
const SCALE = '20';
process.env[DINGTALK_TEST_TIME_SCALE_ENV] = SCALE;
const TIMING = dingtalkTiming();
const RUN = randomUUID().slice(0, 8);
const ROUTE = '/api/integrations/dingtalk';
const WORDS = `the words of a message ${randomUUID()}`;
const LEADS = /apiserver process ([0-9a-f]{8}) now runs the reaper/;

async function until<T>(what: string, probe: () => Promise<T> | T, ms = 30_000): Promise<NonNullable<T>> {
  const deadline = Date.now() + ms;
  for (;;) {
    const value = await probe();
    if (value) return value as NonNullable<T>;
    if (Date.now() > deadline) assert.fail(`timed out waiting for ${what}`);
    await sleep(25);
  }
}
const count = (text: string, needle: string) => text.split(needle).length - 1;

/** A message to the bot as the documentation shows one; the ids are made up. */
const message = (msgId: string, over: Record<string, unknown> = {}) => ({
  conversationId: 'cid-1', msgId, senderNick: 'Someone', senderStaffId: 'staff-2', conversationType: '1', msgtype: 'text',
  robotCode: 'robot-code-1', text: { content: WORDS }, sessionWebhook: 'https://example.invalid/hook', createAt: 1, ...over,
});
/** What arrives over quota: no text (§1, F2). */
const withoutText = (msgId: string, field: 'errCode' | 'errorCode') => {
  const { text: _text, ...rest } = message(msgId, { [field]: 20001 });
  return rest;
};

test('DingTalk connections: the leader holds each app’s one, and each message is processed once', {
  skip: !URL, concurrency: 1, timeout: 600_000,
}, async (t) => {
  const url = URL!;
  assertCoordinatorPgUrlIsIsolated(url);
  const sql = new Client({ connectionString: url, connectionTimeoutMillis: 5_000 });
  await sql.connect();
  const db: PrismaClient = prismaClientFor(url);
  const fake = new FakeDingTalk();
  const servers: Apiserver[] = [];
  const jwtSecret = `dingtalk-link-${randomUUID()}`;
  t.after(async () => {
    await Promise.all(servers.map((s) => s.stop()));
    await fake.stop();
    await db.$disconnect().catch(() => undefined);
    await sql.end().catch(() => undefined);
  });
  await verifyCoordinatorPgIdentity(sql);
  const fakeUrl = await fake.start();
  const jwt = new JwtService({ secret: jwtSecret, signOptions: { expiresIn: '1h' } });
  await sql.query('INSERT INTO dingtalk_deployment_setting (id, allowed) VALUES (1, true)');

  const secrets: string[] = [];
  /** An account with an app DingTalk knows, saved with `stored` for its secret. */
  async function connected(name: string, options: { stored?: string; enabled?: boolean } = {}) {
    const ownerId = randomUUID();
    const email = `dingtalk-${name}-${RUN}@dingtalk.invalid`;
    await db.user.create({ data: { id: ownerId, email, name: `DingTalk ${name}`, passwordHash: hashPassword(`password-${RUN}`), role: 'MEMBER' } });
    const clientId = `ding-${name}-${RUN}`;
    const clientSecret = `secret-${name}-${randomUUID()}`;
    fake.addApp(clientId, clientSecret);
    secrets.push(clientSecret, options.stored ?? clientSecret);
    const row = await db.dingTalkApp.create({
      data: { ownerId, clientId, clientSecretEnc: encryptSecret(options.stored ?? clientSecret), enabled: options.enabled ?? true, ownerStaffId: 'staff-1' },
    });
    return { id: row.id, ownerId, clientId, clientSecret, bearer: await jwt.signAsync({ sub: ownerId, email }) };
  }
  type App = Awaited<ReturnType<typeof connected>>;
  const row = (app: App) => db.dingTalkApp.findUniqueOrThrow({ where: { id: app.id } });
  const inbox = (app: App, msgId: string) => db.dingTalkInboundEvent.findMany({ where: { appId: app.id, msgId } });
  const start = async () => {
    const server = await startApiserver(url, jwtSecret, { [DINGTALK_TEST_API_ENV]: fakeUrl, [DINGTALK_TEST_TIME_SCALE_ENV]: SCALE, NODE_ENV: 'test' });
    servers.push(server);
    return server;
  };
  const running = () => servers.filter((s) => s.child.exitCode === null && s.child.signalCode === null);
  const logs = () => servers.map((s) => s.output()).join('\n');
  /** The process holding the singleton sweeps' lock, by the application name its coordination connection carries. */
  const leaderId = async (): Promise<string | null> => {
    const { rows } = await sql.query(
      `SELECT a.application_name AS name FROM pg_locks l JOIN pg_stat_activity a ON a.pid = l.pid
        WHERE l.locktype = 'advisory' AND l.granted AND l.objsubid = 1
          AND ((l.classid::bigint << 32) | l.objid::bigint) = hashtextextended('orbit:apiserver-singleton-sweeps', 0)`,
    );
    return rows[0]?.name.replace('orbit-apiserver ', '') ?? null;
  };
  const leader = async () => {
    const id = await until('a leader', leaderId);
    const server = await until('the leader’s log line', () => running().find((s) => s.output().match(LEADS)?.[1] === id.slice(0, 8)));
    return { id, server };
  };
  /** The app's one open connection. */
  const link = (app: App) => until(`one connection of ${app.clientId}`, () => {
    const open = fake.open(app.clientId);
    return open.length === 1 ? open[0] : null;
  });
  const processed = (app: App, msgId: string) => until(`${msgId} processed`, async () => {
    const rows = await inbox(app, msgId);
    return rows.length === 1 && rows[0].processedAt ? rows[0] : null;
  }).catch(async (error: Error) => {
    // What the row and the apiservers said by then, so a failure here says why the message was not processed.
    const rows = await inbox(app, msgId);
    const state = rows.map((r) => ({ attempts: r.attempts, error: r.error, leaseUntil: r.leaseUntil, processedAt: r.processedAt, receivedBy: r.receivedBy }));
    throw new Error(`${error.message}: ${JSON.stringify(state)}\n${logs().split('\n').filter((l) => /dingtalk|Dingtalk|DingTalk/.test(l)).slice(-40).join('\n')}`);
  });
  const routed = (app: App, msgId: string, as: string) =>
    count(logs(), `dingtalk message ${msgId} of app ${app.clientId} routed as ${as} for account ${app.ownerId}`);

  await t.test('(1) the inbox worker retries a failure, gives up after five claims, takes each row once, and purges', async () => {
    const app = await connected('inbox', { enabled: false });
    const taken: string[] = [];
    const failures = new Map([['retry', 2], ['hopeless', 99]]);
    const router = {
      async route({ msgId }: DingTalkInbound) {
        const left = failures.get(msgId) ?? 0;
        failures.set(msgId, left - 1);
        if (left > 0) throw new Error(`stand-in failure of ${msgId}`);
        taken.push(msgId);
        return null;
      },
    } as unknown as DingTalkRouter;
    const [one, two] = [0, 1].map(() => new DingTalkInboxService(db as unknown as PrismaService, router));
    // record() wakes a worker of its own; the drains below are this spec's.
    const inside = (inbox: DingTalkInboxService) => inbox as unknown as {
      pool: { stop(): Promise<void> }; claim(limit: number): Promise<unknown[]>; process(row: unknown): Promise<void>;
    };
    await inside(one).pool.stop();
    const drain = async (worker: DingTalkInboxService) => {
      const rows = await inside(worker).claim(20);
      await Promise.all(rows.map((row) => inside(worker).process(row)));
      return rows.length;
    };
    // Each in a chat of its own: a chat's messages are claimed one after the other.
    for (const id of ['retry', 'hopeless', 'retry']) await one.record(app, message(id, { conversationId: id }));
    await one.record(app, { text: { content: 'no msgId' } });
    assert.equal(await db.dingTalkInboundEvent.count({ where: { appId: app.id } }), 2);
    for (let claim = 1; claim <= DINGTALK_INBOX_MAX_ATTEMPTS + 1; claim++) {
      await drain(one);
      await sleep(TIMING.inboxPollMs * 2 ** (claim - 1) + 50);
    }
    const [retried] = await inbox(app, 'retry');
    assert.deepEqual([retried.attempts, retried.error, retried.processedAt !== null], [3, null, true]);
    const [hopeless] = await inbox(app, 'hopeless');
    assert.deepEqual([hopeless.attempts, hopeless.error, hopeless.processedAt], [DINGTALK_INBOX_MAX_ATTEMPTS, 'stand-in failure of hopeless', null]);

    taken.length = 0;
    const many = Array.from({ length: 40 }, (_, i) => `many-${i}`);
    for (const id of many) await one.record(app, message(id, { conversationId: id }));
    await Promise.all([one, two].map(async (worker) => { while ((await drain(worker)) > 0); }));
    assert.deepEqual([...taken].sort(), [...many].sort());

    const old = new Date(Date.now() - 8 * 24 * 60 * 60_000);
    await one.record(app, message('pending'));
    await db.dingTalkInboundEvent.updateMany({ where: { appId: app.id, msgId: 'retry' }, data: { processedAt: old } });
    await db.dingTalkInboundEvent.updateMany({ where: { appId: app.id, msgId: { in: ['hopeless', 'pending'] } }, data: { receivedAt: old } });
    assert.equal(await one.purge(), 2, 'the one processed and the one given up on');
    assert.equal((await inbox(app, 'pending')).length, 1, 'attempts left: kept');
    await db.dingTalkApp.delete({ where: { id: app.id } });
  });

  await t.test('(10) among many apps, one connects again at once, and all of them together in turns', async () => {
    // The leader's connections in this process, with a DingTalk of their own, so that the wait each one is given can be read.
    // How long a busy host then takes over it is not judged.
    const own = new FakeDingTalk();
    process.env[DINGTALK_TEST_API_ENV] = await own.start();
    const prisma = db as unknown as PrismaService;
    const limiter = new DingTalkLimiter(prisma);
    const links = new DingTalkLinkService(
      prisma, { allowed: async () => true } as unknown as DingTalkAppService, new DingTalkClient(prisma, limiter),
      new DingTalkInboxService(prisma, {} as DingTalkRouter), { purge: async () => 0 } as unknown as DingTalkOutboxService, limiter,
      { leads: () => true, processId: randomUUID() } as unknown as ControlPlaneLeader,
    );
    const inside = links as unknown as { timing: { turnMs: number }; nextTurn: number };
    const many = await Promise.all(Array.from({ length: 100 }, (_, i) => connected(`turns-${i}`)));
    for (const app of many) own.addApp(app.clientId, app.clientSecret);
    /** Every turn given: how long it had to be waited for, and when it was. */
    const turns: { wait: number; at: number }[] = [];
    const turn = links.turn.bind(links);
    links.turn = () => {
      const wait = turn();
      turns.push({ wait, at: inside.nextTurn - inside.timing.turnMs });
      return wait;
    };
    const all = (what: string) => until(what, () => many.every((app) => own.open(app.clientId).length === 1), 60_000);
    const inTurns = (what: string) => {
      const asked = own.requestsTo(OPEN_CONNECTION_PATH).slice(-many.length).map((r) => r.at).sort((x, y) => x - y);
      assert.equal(turns.length, many.length, `${what}: one turn each`);
      turns.forEach(({ at }, i) => {
        assert.ok(i === 0 || at - turns[i - 1].at >= inside.timing.turnMs, `${what}: turns ${i - 1} and ${i}`);
        assert.ok(asked[i] >= at - 2, `${what}: request ${i} came before its turn`);
      });
    };
    try {
      links.onApplicationBootstrap();
      await all('every app connected');
      inTurns('a new leader');

      const slot = inside.timing.turnMs;
      for (const how of ['dropped', 'told to disconnect'] as const) {
        await sleep(TIMING.stableMs + 500);
        const app = many[how === 'dropped' ? 0 : 1];
        const [connection] = own.open(app.clientId);
        // A slot is ten minutes now, so a wait for any but the first of a hundred outlasts this spec.
        inside.timing.turnMs = 10 * 60_000;
        inside.nextTurn = 0;
        turns.length = 0;
        if (how === 'dropped') own.drop(app.clientId);
        else void own.push(connection, 'SYSTEM', 'disconnect', { reason: 'expired' }, 1_000).catch(() => undefined);
        await until(`one ${how} connected again`, () => own.open(app.clientId).some((c) => c.id !== connection.id));
        assert.deepEqual(turns.map((x) => x.wait), [0], how);
      }

      await all('every app connected again');
      await sleep(TIMING.stableMs + 500);
      inside.timing.turnMs = slot;
      inside.nextTurn = 0;
      turns.length = 0;
      for (const app of many) own.drop(app.clientId);
      await until('every app has had its turn', () => turns.length >= many.length);
      await all('every app connected after they all dropped');
      inTurns('all dropped together');
    } finally {
      await links.onModuleDestroy();
      await own.stop();
      delete process.env[DINGTALK_TEST_API_ENV];
      await db.dingTalkApp.deleteMany({ where: { id: { in: many.map((app) => app.id) } } });
    }
  });

  const a = await connected('a');
  const b = await connected('b');
  await Promise.all([start(), start()]);

  await t.test('(2) only the leader connects, once per app, and both apiservers answer CONNECTED', async () => {
    const { id } = await leader();
    for (const app of [a, b]) await link(app);
    const rows = await until('both links CONNECTED', async () => {
      const all = await db.dingTalkLink.findMany();
      return all.length === 2 && all.every((l) => l.state === 'CONNECTED') ? all : null;
    });
    assert.deepEqual([...new Set(rows.map((r) => r.holderId))], [id], 'held by the leader');
    for (const server of servers) {
      const { app } = (await call(server, 'GET', ROUTE, a.bearer)).json;
      assert.equal(app.connection, 'CONNECTED');
      assert.ok(app.lastConnectedAt);
      assert.equal(app.lastError, null);
    }
    await sleep(TIMING.reconcileMs * 6);
    assert.equal(fake.connections.length, 2, 'two apps on two apiservers: two connections ever');
    assert.deepEqual(fake.connections[0].subscriptions, [
      { type: 'CALLBACK', topic: '/v1.0/im/bot/messages/get' }, { type: 'CALLBACK', topic: '/v1.0/card/instances/callback' },
    ]);
    assert.equal(servers.filter((s) => s.output().includes('[DingTalkLink]')).length, 1, 'the other process never tried');
  });

  await t.test('(3) stored, then acknowledged; delivered again with a new headers.messageId, processed once', async () => {
    const connection = await link(a);
    // While the inbox cannot be written, nothing is acknowledged.
    await sql.query('BEGIN');
    await sql.query('LOCK TABLE dingtalk_inbound_event IN SHARE ROW EXCLUSIVE MODE');
    let acked = false;
    const first = fake.message(connection, message('twice')).then((ack) => { acked = true; return ack; });
    await sleep(500);
    assert.equal(acked, false, 'acknowledged before it was stored');
    await sql.query('COMMIT');
    const ack = await first;
    assert.equal(ack.code, 200);
    assert.equal((await inbox(a, 'twice')).length, 1);
    assert.equal((await fake.message(connection, message('twice'))).code, 200, 'the redelivery is acknowledged too');
    const stored = await processed(a, 'twice');
    assert.equal(stored.attempts, 1);
    assert.deepEqual(stored.payload, message('twice'));

    const together = await Promise.all(Array.from({ length: 5 }, () => fake.message(connection, message('race', { conversationType: '2' }))));
    assert.deepEqual(together.map((x) => x.code), [200, 200, 200, 200, 200]);
    await processed(a, 'race');
    await sleep(TIMING.inboxPollMs * 5);
    assert.equal(routed(a, 'twice', 'DIRECT_MESSAGE'), 1);
    assert.equal(routed(a, 'race', 'GROUP_MESSAGE'), 1);
    assert.equal((await inbox(a, 'race'))[0].attempts, 1);
    // The same id from another app is another message.
    await fake.message(await link(b), message('twice'));
    await processed(b, 'twice');
    const app = await row(a);
    assert.ok(app.lastMessageAt);
    assert.equal(app.robotCode, 'robot-code-1');
  });

  await t.test('(4) across a change of leader, a message is processed once, and still by one connection', async () => {
    const before = await leader();
    const connection = await link(a);
    // The leader stores the message, and is stuck on what comes before the acknowledgement: the app's row is held here.
    await sql.query('BEGIN');
    await sql.query('SELECT 1 FROM dingtalk_app WHERE id = $1 FOR NO KEY UPDATE', [a.id]);
    const lost = fake.message(connection, message('takeover'), 3_000).then(() => 'acknowledged', () => 'no answer');
    // The leader's own worker, or the other apiserver's, may take the row before the leader dies. Killed between a claim and the
    // stamp that settles it, the leader would leave a claim (attempts 1) and perhaps a routing behind, and the next claim would
    // rightly be a second of each. So the row is locked here, which every claim passes over, while no worker has it in hand.
    const died = await until('takeover stored, and in no worker’s hands', async () => {
      await sql.query('SAVEPOINT looked');
      const { rows } = await sql.query<{ attempts: number; processed_at: Date | null }>(
        'SELECT attempts, processed_at FROM dingtalk_inbound_event WHERE app_id = $1 AND msg_id = $2 FOR UPDATE', [a.id, 'takeover'],
      );
      if (rows[0] && (rows[0].attempts === 0 || rows[0].processed_at)) return rows[0];
      await sql.query('ROLLBACK TO SAVEPOINT looked');
      return null;
    });
    before.server.child.kill('SIGKILL');
    await until('the leader gone', () => before.server.child.signalCode);
    await sql.query('ROLLBACK');
    assert.equal(await lost, 'no answer', 'it died before it acknowledged');
    // And one it had claimed and not processed: its lease has run out.
    await db.dingTalkInboundEvent.create({
      data: {
        id: randomUUID(), appId: a.id, msgId: 'claimed', payload: message('claimed'), receivedBy: before.id, attempts: 1,
        leaseUntil: new Date(Date.now() - 1_000),
      },
    });
    const spare = await start();

    const next = await link(a);
    const after = await leader();
    assert.notEqual(after.id, before.id);
    assert.notEqual(next.id, connection.id);
    assert.equal((await fake.message(next, message('takeover'))).code, 200, 'the next leader acknowledges the redelivery');
    assert.equal((await processed(a, 'takeover')).attempts, died.processed_at ? died.attempts : died.attempts + 1, 'claimed once more, if it was not processed');
    assert.equal((await processed(a, 'claimed')).attempts, 2);
    await sleep(TIMING.inboxPollMs * 5);
    assert.equal(routed(a, 'takeover', 'DIRECT_MESSAGE'), 1);
    assert.equal(routed(a, 'claimed', 'DIRECT_MESSAGE'), 1);
    await until('the link is the new leader’s', async () =>
      (await db.dingTalkLink.findUnique({ where: { appId: a.id } }))?.holderId === after.id);

    // Asked to stop, the leader takes its rows with it, and the spare, or the other, connects.
    await after.server.stop();
    await link(a);
    await link(b);
    const third = await leader();
    assert.notEqual(third.id, after.id);
    assert.equal((await fake.message(await link(a), message('takeover'))).code, 200);
    await sleep(TIMING.inboxPollMs * 5);
    assert.equal(routed(a, 'takeover', 'DIRECT_MESSAGE'), 1, 'a second takeover, still once');
    assert.equal(fake.mostAtOnce, 1, 'no app ever had two connections');

    // Alive, but its lock is gone with its coordination connection: it lets go of the connections it held.
    if (running().length < 2) await start();
    assert.ok(spare);
    const held = fake.open().map((c) => c.id);
    await sql.query('SELECT pg_terminate_backend(pid) FROM pg_stat_activity WHERE application_name = $1', [`orbit-apiserver ${third.id}`]);
    await until('the old connections closed', () => fake.connections.filter((c) => held.includes(c.id)).every((c) => !c.open));
    await link(a);
    await link(b);
    const holder = await leader();
    await until('one holder', async () => (await db.dingTalkLink.findMany()).every((l) => l.holderId === holder.id));
  });

  await t.test('(5) a ping is answered; a disconnect frame and a dropped network are followed by one new connection', async () => {
    const connection = await link(a);
    const opaque = { opaque: 'echo me' };
    const pong = await fake.push(connection, 'SYSTEM', 'ping', opaque);
    assert.equal(pong.code, 200);
    assert.deepEqual(JSON.parse(pong.data), opaque);
    assert.equal((await fake.push(connection, 'CALLBACK', '/v1.0/unknown', {})).code, 404);

    await sleep(TIMING.stableMs + 500);
    const told = await link(a);
    // A message is in hand, held up before it is stored, when DingTalk says it will disconnect.
    await sql.query('BEGIN');
    await sql.query('LOCK TABLE dingtalk_inbound_event IN SHARE ROW EXCLUSIVE MODE');
    const inHand = fake.message(told, message('in-hand'));
    void fake.push(told, 'SYSTEM', 'disconnect', { reason: 'expired' }, 1_000).catch(() => undefined);
    await until('a connection beside the one that is ending', () => fake.open(a.clientId).length === 2);
    await sql.query('COMMIT');
    assert.equal((await inHand).code, 200, 'the old connection still acknowledges what it received');
    await until('it let go', () => !told.open);
    await link(a);
    await processed(a, 'in-hand');
    await sleep(TIMING.stableMs + 500);
    fake.drop(a.clientId);
    const back = await link(a);
    assert.equal((await fake.message(back, message('after-drop'))).code, 200);
    await processed(a, 'after-drop');
    // Renewals of connections that had been good are not failures.
    assert.equal((await row(a)).lastError, null);
  });

  await t.test('(6) a refused secret backs off with DingTalk’s reason as the state, and connects once the right one is saved', async () => {
    const wrong = await connected('wrong', { stored: `stored-wrong-${randomUUID()}` });
    const reason = `DingTalk error ${FAKE_BAD_CREDENTIALS.code}: ${FAKE_BAD_CREDENTIALS.message}`;
    const failing = await until('six failures', async () => {
      const l = await db.dingTalkLink.findUnique({ where: { appId: wrong.id } });
      return l && l.failures >= 6 && l.state === 'RETRYING' ? l : null;
    });
    assert.ok(failing.nextAttemptAt);
    const tries = fake.requestsTo('/v1.0/gateway/connections/open', wrong.clientId).map((r) => r.at);
    // Each wait is at least the backoff before it: 1, then 2 units.
    assert.ok(tries[1] - tries[0] >= TIMING.backoffBaseMs - 20 && tries[2] - tries[1] >= 2 * TIMING.backoffBaseMs - 20, String(tries));
    assert.ok(tries[5] - tries[4] > 2 * TIMING.transientCapMs, `refused credentials wait longer than the cap of transient failures: ${tries}`);
    const { app } = (await call(running()[0], 'GET', ROUTE, wrong.bearer)).json;
    assert.equal(app.lastError, reason);
    assert.notEqual(app.connection, 'CONNECTED');
    assert.equal(fake.open(wrong.clientId).length, 0);

    const saved = await call(running()[0], 'PUT', ROUTE, wrong.bearer, { clientId: wrong.clientId, clientSecret: wrong.clientSecret });
    assert.equal(saved.status, 200, saved.text);
    await link(wrong);
    await until('CONNECTED, without an error', async () => {
      const now = (await call(running()[0], 'GET', ROUTE, wrong.bearer)).json.app;
      return now.connection === 'CONNECTED' && now.lastError === null;
    });
    await call(running()[0], 'DELETE', ROUTE, wrong.bearer);
    await until('disconnected', () => fake.open(wrong.clientId).length === 0);
  });

  await t.test('(6) a failure that may be over at any moment never waits longer than its own cap', async () => {
    const modes = ['no answer', '503', 'handshake', 'ends'] as const;
    const failing = await Promise.all(modes.map(async (mode) => {
      const app = await connected(mode.replace(' ', '-'), { enabled: false });
      fake.failing.set(app.clientId, mode);
      await db.dingTalkApp.update({ where: { id: app.id }, data: { enabled: true } });
      return { mode, app };
    }));
    await Promise.all(failing.map(async ({ mode, app }) => {
      const waits = new Map<number, number>();
      await until(`eight failures of ${mode}`, async () => {
        const l = await db.dingTalkLink.findUnique({ where: { appId: app.id } });
        if (l?.state === 'RETRYING' && !waits.has(l.failures)) waits.set(l.failures, l.nextAttemptAt!.getTime() - l.heartbeatAt.getTime());
        return l && l.failures >= 8;
      }, 60_000);
      assert.ok(Math.max(...waits.values()) <= TIMING.transientCapMs, `${mode}: ${JSON.stringify([...waits])}`);
      const tries = fake.requestsTo(OPEN_CONNECTION_PATH, app.clientId).map((r) => r.at);
      assert.ok(tries[6] - tries[5] >= TIMING.transientCapMs - 20, `${mode}: at the cap, and no sooner: ${tries}`);
      fake.failing.delete(app.clientId);
      await link(app);
      await db.dingTalkApp.delete({ where: { id: app.id } });
      await until(`${mode} disconnected`, () => fake.open(app.clientId).length === 0);
    }));
  });

  await t.test('(7) inbound 20001 and the API’s quota error are the app’s state until something gets through', async () => {
    const over = async () => (await call(running()[0], 'GET', ROUTE, a.bearer)).json.app.quotaExceededAt;
    for (const field of ['errCode', 'errorCode'] as const) {
      assert.equal(await over(), null);
      assert.equal((await fake.message(await link(a), withoutText(`over-${field}`, field))).code, 200);
      assert.ok(await over(), field);
      await processed(a, `over-${field}`);
      assert.equal(routed(a, `over-${field}`, 'WITHOUT_TEXT'), 1);
      await fake.message(await link(a), message(`whole-${field}`));
    }
    assert.equal(await over(), null, 'a message that arrived whole clears it');

    fake.nextSends.push({ status: 403, body: JSON.stringify(FAKE_OVER_QUOTA) });
    const refused = await call(running()[0], 'POST', `${ROUTE}/test`, a.bearer);
    assert.equal(refused.status, 502, refused.text);
    assert.match(refused.json.message, new RegExp(FAKE_OVER_QUOTA.code));
    assert.ok(await over());
    assert.equal((await call(running()[0], 'POST', `${ROUTE}/test`, a.bearer)).status, 200);
    assert.equal(await over(), null, 'a send that goes through clears it');
    assert.equal(fake.requestsTo(SEND_TO_USERS_PATH).at(-1)!.body.robotCode, 'robot-code-1', 'sent as the robot the messages named');
  });

  for (const form of ['1111', 'html'] as const) {
    await t.test(`(8) the ${form} ban answer stops every call, from both apiservers, for the breaker's period`, async () => {
      if (running().length < 2) await start();
      await Promise.all([link(a), link(b)]);
      const { server } = await leader();
      const other = running().find((s) => s !== server)!;
      const banStarted = Date.now();
      fake.everything = FAKE_BANS[form];
      if (form === '1111') {
        // Met by an apiserver that holds no connection.
        const sent = await call(other, 'POST', `${ROUTE}/test`, a.bearer);
        assert.equal(sent.status, 502, sent.text);
        assert.match(sent.json.message, /DingTalk is refusing every call from this server for now/);
      } else {
        // Met by the leader, as it connects again.
        fake.drop(b.clientId);
      }
      const pausedUntil = await until('the breaker open', async () => (await call(other, 'GET', ROUTE, a.bearer)).json.pausedUntil);
      fake.everything = null;
      const end = Date.parse(pausedUntil);
      assert.ok(end - banStarted >= TIMING.banMs - 100, 'the whole period');
      await sleep(300);
      const asked = fake.requests.length;
      // Both the connections and the other calls want DingTalk now, and none may.
      fake.drop(a.clientId);
      await until('A waits for the end of the ban', async () => {
        const l = await db.dingTalkLink.findUnique({ where: { appId: a.id } });
        return l?.state === 'RETRYING' && l.nextAttemptAt && l.nextAttemptAt.getTime() >= end - 50;
      });
      while (Date.now() < end - 1_000) {
        for (const s of running()) {
          const sent = await call(s, 'POST', `${ROUTE}/test`, a.bearer);
          const save = await call(s, 'PUT', ROUTE, b.bearer, { clientId: b.clientId, clientSecret: b.clientSecret });
          // Answers a busy host held up past the period's end say nothing of the period.
          if (Date.now() >= end) break;
          assert.equal(sent.status, 502);
          assert.equal(save.status, 400, save.text);
          assert.equal(save.json.code, 'DINGTALK_UNREACHABLE');
        }
        await sleep(500);
      }
      await link(a);
      await link(b);
      assert.ok(fake.requests.slice(asked).every((r) => r.at >= end - 50), 'DingTalk was asked nothing before the period was over');
      assert.equal((await call(other, 'GET', ROUTE, a.bearer)).json.pausedUntil, null);
      await until('no error left', async () => (await row(a)).lastError === null);
      assert.equal((await call(other, 'POST', `${ROUTE}/test`, a.bearer)).status, 200);
    });
  }

  await t.test('(9) switched off, turned off by the administrators, or removed, the app is disconnected', async () => {
    const [server] = running();
    await call(server, 'PATCH', ROUTE, a.bearer, { enabled: false });
    await until('A disconnected', () => fake.open(a.clientId).length === 0);
    await until('its link gone', async () => (await db.dingTalkLink.count({ where: { appId: a.id } })) === 0);
    assert.equal((await call(server, 'GET', ROUTE, a.bearer)).json.app.connection, 'DISCONNECTED');
    await call(server, 'PATCH', ROUTE, a.bearer, { enabled: true });
    await link(a);
    await sql.query('UPDATE dingtalk_deployment_setting SET allowed = false');
    await until('every app disconnected', () => fake.open().length === 0);
    await sql.query('UPDATE dingtalk_deployment_setting SET allowed = true');
    await link(a);
    assert.equal((await call(server, 'DELETE', ROUTE, a.bearer)).status, 200);
    await until('A gone', () => fake.open(a.clientId).length === 0);
    assert.equal(await db.dingTalkInboundEvent.count({ where: { appId: a.id } }), 0);
    await link(b);
  });

  await t.test('(10) a hundred apps dropped together, or taken over, connect again within the deployment’s limit', async () => {
    const many = await Promise.all(Array.from({ length: 100 }, (_, i) => connected(`many-${i}`)));
    const ids = new Set(many.map((app) => app.clientId));
    const all = (what: string) => until(what, () => many.every((app) => fake.open(app.clientId).length === 1), 60_000);
    await all('every app connected');
    await sleep(TIMING.stableMs + 500);
    if (running().length < 2) await start();
    for (const how of ['all dropped together', 'a takeover'] as const) {
      const from = fake.requests.length;
      const asked = () => fake.requests.slice(from).filter((r) => r.path === OPEN_CONNECTION_PATH && ids.has(String(r.body.clientId)));
      if (how === 'a takeover') (await leader()).server.child.kill('SIGKILL');
      else for (const app of many) fake.drop(app.clientId);
      // Every call counted, in the second PostgreSQL counted it in: the most any second had.
      let most = 0;
      await until(`${how}: every app asked again`, async () => {
        const { rows } = await sql.query(`SELECT calls FROM dingtalk_call_limit WHERE scope = '*'`);
        most = Math.max(most, rows[0]?.calls ?? 0);
        return asked().length >= many.length;
      }, 60_000);
      await all(`${how}: every app connected again`);
      const at = asked().map((r) => r.at);
      assert.equal(at.length, many.length, `${how}: one request each`);
      assert.ok(most <= DEPLOYMENT_CALLS_PER_SECOND, `${how}: ${most} calls in a second`);
      t.diagnostic(`${how}: ${at.length} apps asked within ${Math.max(...at) - Math.min(...at)} ms, ${most} calls at most in a second`);
    }
  });

  await t.test('(11) no log line or row carries a secret, a token or a ticket, and no log line a message’s text', async () => {
    assert.ok(fake.credentials.length > 10);
    for (const s of servers) assert.ok(s.output().length < 400_000, 'the log was cut, so it cannot be searched whole');
    const text = logs();
    const rows = JSON.stringify([
      (await sql.query('SELECT * FROM dingtalk_app')).rows, (await sql.query('SELECT * FROM dingtalk_link')).rows,
      (await sql.query('SELECT * FROM dingtalk_inbound_event')).rows, (await sql.query('SELECT * FROM dingtalk_call_limit')).rows,
    ]);
    for (const secret of [...secrets, ...fake.credentials]) {
      assert.ok(!text.includes(secret), 'in a log');
      assert.ok(!rows.includes(secret), 'in a row');
    }
    assert.ok(!text.includes(WORDS));
  });
});
