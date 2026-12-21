/**
 * End-to-end PG verification of Feishu locale resolution (owner uiLanguage -> ClientVersion.locale ->
 * FeishuApp.platform) and human-edge HTTP error localization vs. /api/runner/* English boundary,
 * against real PostgreSQL + production apiserver (`build/main.js`) + FakeOpenPlatform.
 *
 *   bash scripts/run-pg-spec.sh src/apiserver/src/feishu/feishu-locale.pg.spec.ts
 */
import assert from 'node:assert/strict';
import { randomBytes, randomUUID } from 'node:crypto';
import { test } from 'node:test';
import { setTimeout as sleep } from 'node:timers/promises';

import { JwtService } from '@nestjs/jwt';
import type { PrismaClient } from '@prisma/client';
import { Client } from 'pg';

import { startApiserver, type Apiserver } from '../auth/pat-test-apiserver';
import { hashPassword } from '../common/crypto.util';
import { prismaClientFor } from '../prisma/prisma-client';
import { assertCoordinatorPgUrlIsIsolated, verifyCoordinatorPgIdentity } from '../projects/coordinator-pg-test-safety';
import { encryptSecret } from '../providers/provider-crypto';
import { FEISHU_TEST_OPEN_PLATFORM_ENV } from './feishu-open-platform';
import { FakeOpenPlatform, type FakeConnection, type FakeRequest } from './test-support/fake-open-platform';

const URL_ = process.env.COORDINATOR_PG_URL;
process.env.PROVIDER_SECRET_KEY = `feishu-locale-${randomUUID()}`;
const RUN = randomBytes(4).toString('hex');

const FEISHU_APP = { platform: 'FEISHU' as const, appId: `cli_${randomBytes(8).toString('hex')}`, appSecret: `secret-${randomUUID()}`, botName: 'FeishuBot' };
const LARK_APP = { platform: 'LARK' as const, appId: `cli_${randomBytes(8).toString('hex')}`, appSecret: `secret-${randomUUID()}`, botName: 'LarkBot' };
const OWNER_OPEN_ID = 'ou_owner_locale';
const STRANGER_OPEN_ID = 'ou_stranger_locale';

async function until<T>(what: string, probe: () => Promise<T> | T, ms = 30_000): Promise<NonNullable<T>> {
  const deadline = Date.now() + ms;
  for (;;) {
    const value = await probe();
    if (value) return value as NonNullable<T>;
    if (Date.now() > deadline) assert.fail(`timed out waiting for ${what}`);
    await sleep(50);
  }
}

test('Feishu locale fallback (uiLanguage -> ClientVersion.locale -> platform) and human vs runner HTTP error localization', {
  skip: !URL_, concurrency: 1, timeout: 300_000,
}, async (t) => {
  const url = URL_!;
  assertCoordinatorPgUrlIsIsolated(url);
  const sql = new Client({ connectionString: url, connectionTimeoutMillis: 5_000 });
  await sql.connect();
  const db: PrismaClient = prismaClientFor(url);
  const fake = new FakeOpenPlatform();
  let server: Apiserver | undefined;
  t.after(async () => {
    await server?.stop();
    await fake.stop();
    await db.$disconnect().catch(() => undefined);
    await sql.end().catch(() => undefined);
  });
  await verifyCoordinatorPgIdentity(sql);
  fake.addApp(FEISHU_APP);
  fake.addApp(LARK_APP);
  const fakeUrl = await fake.start();

  const feishuOwnerId = randomUUID();
  const larkOwnerId = randomUUID();
  const feishuEmail = `feishu-locale-cn-${RUN}@feishu-locale.invalid`;
  const larkEmail = `feishu-locale-en-${RUN}@feishu-locale.invalid`;
  await db.user.create({
    data: { id: feishuOwnerId, email: feishuEmail, name: 'Feishu Owner', passwordHash: hashPassword(`pw-${RUN}`), role: 'MEMBER', preferences: {} },
  });
  await db.user.create({
    data: { id: larkOwnerId, email: larkEmail, name: 'Lark Owner', passwordHash: hashPassword(`pw-${RUN}`), role: 'MEMBER', preferences: {} },
  });
  await db.feishuApp.create({
    data: { ownerId: feishuOwnerId, platform: 'FEISHU', appId: FEISHU_APP.appId, appSecretEnc: encryptSecret(FEISHU_APP.appSecret), botName: FEISHU_APP.botName, ownerOpenId: OWNER_OPEN_ID, ownerName: 'Owner' },
  });
  await db.feishuApp.create({
    data: { ownerId: larkOwnerId, platform: 'LARK', appId: LARK_APP.appId, appSecretEnc: encryptSecret(LARK_APP.appSecret), botName: LARK_APP.botName, ownerOpenId: OWNER_OPEN_ID, ownerName: 'Owner' },
  });

  const jwtSecret = `feishu-locale-${randomUUID()}`;
  server = await startApiserver(url, jwtSecret, { [FEISHU_TEST_OPEN_PLATFORM_ENV]: fakeUrl });
  const feishuConn: FakeConnection = await until('FEISHU connected', () => fake.openConnections(FEISHU_APP.appId)[0]);
  const larkConn: FakeConnection = await until('LARK connected', () => fake.openConnections(LARK_APP.appId)[0]);

  const jwt = new JwtService({ secret: jwtSecret, signOptions: { expiresIn: '1h' } });
  const feishuBearer = await jwt.signAsync({ sub: feishuOwnerId, email: feishuEmail });

  let seq = 0;
  const repliesTo = (messageId: string) =>
    fake.messages
      .filter((m: FakeRequest) => m.path === `/open-apis/im/v1/messages/${messageId}/reply`)
      .map((m) => (JSON.parse((m.body as { content: string }).content) as { text: string }).text);

  async function sendDm(conn: FakeConnection, appId: string, openId: string, text: string) {
    const eventId = `ev-locale-${RUN}-${++seq}`;
    const messageId = `om_${eventId}`;
    const ack = await fake.push(conn, {
      schema: '2.0',
      header: { event_id: eventId, event_type: 'im.message.receive_v1', app_id: appId, create_time: String(Date.now()), token: '' },
      event: {
        sender: { sender_id: { open_id: openId }, sender_type: 'user' },
        message: { message_id: messageId, chat_id: `oc_p2p_${openId}`, chat_type: 'p2p', message_type: 'text', content: JSON.stringify({ text }) },
      },
    });
    assert.equal(ack.code, 200);
    await until(`${eventId} reply`, () => (repliesTo(messageId).length > 0 ? repliesTo(messageId)[0] : null));
    return repliesTo(messageId)[0];
  }

  // 1. Platform fallback: FEISHU -> zh-Hans, LARK -> en
  assert.equal(await sendDm(feishuConn, FEISHU_APP.appId, STRANGER_OPEN_ID, 'hi'), '此机器人仅接收所有者的私聊消息。');
  assert.equal(await sendDm(larkConn, LARK_APP.appId, STRANGER_OPEN_ID, 'hi'), 'This bot only takes direct messages from its owner.');

  // 2. ClientVersion.locale overrides platform when uiLanguage is 'system' / unset
  await db.clientVersion.create({ data: { userId: feishuOwnerId, kind: 'web', version: '1.0.0', locale: 'en' } });
  assert.equal(await sendDm(feishuConn, FEISHU_APP.appId, STRANGER_OPEN_ID, 'hi again'), 'This bot only takes direct messages from its owner.');

  // 3. Explicit uiLanguage overrides both ClientVersion.locale and platform
  await db.user.update({ where: { id: larkOwnerId }, data: { preferences: { uiLanguage: 'zh-Hans' } } });
  assert.equal(await sendDm(larkConn, LARK_APP.appId, STRANGER_OPEN_ID, 'hi in zh'), '此机器人仅接收所有者的私聊消息。');

  // 4. Human HTTP route localizes with X-Orbit-Locale: zh-Hans; /api/runner/* stays strictly English
  const humanZh = await fetch(`${server.baseUrl}/api/help/articles/does-not-exist`, {
    headers: { authorization: `Bearer ${feishuBearer}`, 'x-orbit-locale': 'zh-Hans' },
  });
  assert.equal(humanZh.status, 404);
  const humanZhJson = (await humanZh.json()) as { message: string };
  assert.equal(humanZhJson.message, '未找到该帮助文章');

  const humanEn = await fetch(`${server.baseUrl}/api/help/articles/does-not-exist`, {
    headers: { authorization: `Bearer ${feishuBearer}`, 'x-orbit-locale': 'en' },
  });
  assert.equal(humanEn.status, 404);
  assert.equal(((await humanEn.json()) as { message: string }).message, 'no such help article');

  // /api/runner/* route with X-Orbit-Locale: zh-Hans stays strictly English (401/403/404 from runner door)
  const runnerZh = await fetch(`${server.baseUrl}/api/runner/settings`, {
    headers: { 'x-orbit-locale': 'zh-Hans', 'accept-language': 'zh-CN' },
  });
  const runnerText = await runnerZh.text();
  assert.doesNotMatch(runnerText, /[\u3400-\u4dbf\u4e00-\u9fff]/, `runner route leaked Chinese: ${runnerText}`);
});
