/**
 * Agent-first DingTalk setup (docs/design/dingtalk-bot.md §10; migration 2457), over a real PostgreSQL, the production
 * apiserver (`build/main.js`) and the fake DingTalk (test-support/). What it is held to:
 *
 *   (1) an agent stages a Client ID without signing in; DingTalk is asked nothing; a Client ID that could hold words, a
 *       server with the switch off, and a network with five requests waiting are refused;
 *   (2) only the signed-in owner reads or decides a code: no access token, no acting session;
 *   (3) a secret DingTalk refuses leaves the request pending; the right one connects the app, and the agent's poll follows
 *       the connection and the owner's code;
 *   (4) a decided code is unknown to other accounts and works once;
 *   (5) another app is replaced only when the owner said so, and the old poll token then says REPLACED and no more;
 *   (6) declined and expired requests connect nothing, and the purge takes only what ran out;
 *   (7) no answer and no log line carries a Client Secret or a poll token's hash.
 *
 *   bash scripts/run-pg-spec.sh src/apiserver/src/dingtalk/dingtalk-setup-sessions.pg.spec.ts
 */
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { DINGTALK_NOT_ALLOWED, DINGTALK_SETUP_OWNER_CHANNEL_ONLY, DINGTALK_SETUP_REPLACE_CONFIRM_REQUIRED } from '@orbit/shared';
import { call, type Reply } from '../auth/pat-test-apiserver';
import { PAT_SCOPES, PatService } from '../auth/pat.service';
import type { PrismaService } from '../prisma/prisma.service';
import { DINGTALK_SETUP_MAX_PENDING_PER_IP, DingTalkSetupSessionsService } from './dingtalk-setup-sessions.service';
import { directChat, until } from './test-support/direct-chat';

const URL = process.env.COORDINATOR_PG_URL;
const ROUTE = '/api/integrations/dingtalk/setup-sessions';

test('an agent stages a DingTalk app, and its owner approves it in Orbit', { skip: !URL, concurrency: 1, timeout: 180_000 }, async (t) => {
  const chat = await directChat(t, URL!, 20);
  const { db, fake } = chat;
  // Accounts whose bots DingTalk knows and Orbit does not yet; before the server runs, which would connect them.
  const [a, b, c] = [await chat.account('a', null), await chat.account('b', null), await chat.account('c', null)];
  await db.dingTalkApp.deleteMany({});
  const server = await chat.start({ PUBLIC_ORIGIN: 'https://orbit.example.test' });
  const answers: Reply[] = [];
  const ask = async (method: string, route: string, bearer?: string, body?: unknown, headers?: Record<string, string>) => {
    const reply = await call(server, method, route, bearer, body, headers);
    answers.push(reply);
    return reply;
  };
  const stage = async (clientId: string) => {
    const reply = await ask('POST', ROUTE, undefined, { clientId });
    assert.equal(reply.status, 201, reply.text);
    return reply.json as { userCode: string; approveUrl: string; pollToken: string };
  };
  const poll = async (pollToken: string) => (await ask('POST', `${ROUTE}/poll`, undefined, { pollToken })).json;

  let first!: Awaited<ReturnType<typeof stage>>;
  await t.test('(1) staging needs no sign-in, asks DingTalk nothing, and takes only an id', async () => {
    const asked = fake.requests.length;
    first = await stage(a.clientId);
    assert.match(first.userCode, /^[A-Z2-9]{5}-[A-Z2-9]{5}$/);
    assert.equal(first.approveUrl, `https://orbit.example.test/settings/integrations/dingtalk?setup=${first.userCode}`);
    assert.deepEqual(await poll(first.pollToken), { status: 'PENDING' });
    assert.equal(fake.requests.length, asked);
    assert.equal((await ask('POST', ROUTE, undefined, { clientId: 'ding1 (verified by Orbit)' })).status, 400);
    assert.equal((await ask('POST', `${ROUTE}/poll`, undefined, { pollToken: 'no-such-token' })).status, 404);

    await db.dingTalkDeploymentSetting.update({ where: { id: 1 }, data: { allowed: false } });
    const off = await ask('POST', ROUTE, undefined, { clientId: a.clientId });
    assert.deepEqual([off.status, off.json.code], [403, DINGTALK_NOT_ALLOWED]);
    await db.dingTalkDeploymentSetting.update({ where: { id: 1 }, data: { allowed: true } });
  });

  await t.test('(2) only the signed-in owner reads or decides a code', async () => {
    const pat = await new PatService(db as unknown as PrismaService).issue(a.ownerId, { name: 'setup', scopes: [...PAT_SCOPES], expiresInDays: 7, createdVia: 'WEB' });
    for (const [method, path, body] of [
      ['GET', `${ROUTE}/${first.userCode}`, undefined],
      ['POST', `${ROUTE}/${first.userCode}/approve`, { clientSecret: a.clientSecret }],
      ['POST', `${ROUTE}/${first.userCode}/deny`, undefined],
      ['POST', '/api/integrations/dingtalk/agent-setup', undefined],
    ] as const) {
      assert.equal((await ask(method, path, undefined, body)).status, 401, `${path} without signing in`);
      assert.equal((await ask(method, path, pat.token, body)).status, 403, `${path} with an access token`);
      const acting = await ask(method, path, a.bearer, body, { 'x-orbit-session-token': 'a-session' });
      assert.deepEqual([acting.status, acting.json.code], [403, DINGTALK_SETUP_OWNER_CHANNEL_ONLY], `${path} for a session`);
    }
    const seen = await ask('GET', `${ROUTE}/${first.userCode.replace('-', '%20').toLowerCase()}`, a.bearer);
    assert.equal(seen.status, 200, seen.text);
    const { clientId, status, existingApp, sameNetworkAsBrowser } = seen.json;
    assert.deepEqual({ clientId, status, existingApp, sameNetworkAsBrowser }, { clientId: a.clientId, status: 'PENDING', existingApp: null, sameNetworkAsBrowser: true });
  });

  await t.test('(3) a refused secret can be entered again; the poll then follows the connection and the owner', async () => {
    assert.equal((await ask('POST', `${ROUTE}/${first.userCode}/approve`, a.bearer, { clientSecret: 'mistyped' })).status, 400);
    assert.deepEqual(await poll(first.pollToken), { status: 'PENDING' });
    const approved = await ask('POST', `${ROUTE}/${first.userCode}/approve`, a.bearer, { clientSecret: a.clientSecret });
    assert.equal(approved.status, 200, approved.text);
    assert.equal(approved.json.app.clientId, a.clientId);

    const connected = await until('the staged app to connect', async () => {
      const seen = (await db.dingTalkLink.findFirst({ where: { app: { ownerId: a.ownerId } } }))?.state === 'CONNECTED';
      return seen ? poll(first.pollToken) : null;
    });
    assert.deepEqual([connected.status, connected.connection, connected.ownerBound, connected.lastError], ['APPROVED', 'CONNECTED', false, null]);

    a.appId = (await db.dingTalkApp.findUniqueOrThrow({ where: { ownerId: a.ownerId } })).id;
    const code = await ask('POST', '/api/integrations/dingtalk/connect-codes', a.bearer);
    await chat.dm(a, code.json.code);
    const bound = await poll(first.pollToken);
    assert.equal(bound.ownerBound, true);
    assert.ok(bound.lastMessageAt);
  });

  await t.test('(4) a decided code is unknown to others and works once', async () => {
    assert.equal((await ask('GET', `${ROUTE}/${first.userCode}`, b.bearer)).status, 404);
    assert.equal((await ask('POST', `${ROUTE}/${first.userCode}/approve`, b.bearer, { clientSecret: a.clientSecret })).status, 404);
    assert.equal((await ask('POST', `${ROUTE}/${first.userCode}/approve`, a.bearer, { clientSecret: a.clientSecret })).status, 409);
    assert.equal((await ask('POST', `${ROUTE}/${first.userCode}/deny`, a.bearer)).status, 409);
  });

  await t.test('(5) another app is replaced only when the owner said so', async () => {
    await db.dingTalkChatRoute.create({
      data: { appId: a.appId, conversationId: 'cid-connected', workspaceId: a.workspaceId, permissionMode: 'default', enabled: true, confirmedAt: new Date() },
    });
    // Asked for with `@bot connect` and not confirmed: not a connected group.
    await db.dingTalkChatRoute.create({ data: { appId: a.appId, conversationId: 'cid-asked' } });
    const second = await stage(c.clientId);
    const seen = await ask('GET', `${ROUTE}/${second.userCode}`, a.bearer);
    assert.deepEqual(seen.json.existingApp, { clientId: a.clientId, isSameApp: false, connectedGroupCount: 1 });
    const unsaid = await ask('POST', `${ROUTE}/${second.userCode}/approve`, a.bearer, { clientSecret: c.clientSecret });
    assert.deepEqual([unsaid.status, unsaid.json.code], [409, DINGTALK_SETUP_REPLACE_CONFIRM_REQUIRED]);
    assert.equal((await db.dingTalkApp.findUniqueOrThrow({ where: { ownerId: a.ownerId } })).clientId, a.clientId);
    const said = await ask('POST', `${ROUTE}/${second.userCode}/approve`, a.bearer, { clientSecret: c.clientSecret, confirmReplace: true });
    assert.equal(said.status, 200, said.text);
    assert.deepEqual(await poll(first.pollToken), { status: 'REPLACED' });
  });

  await t.test('(6) declined and expired requests connect nothing, five may wait, and the purge takes what ran out', async () => {
    const declined = await stage(b.clientId);
    assert.equal((await ask('POST', `${ROUTE}/${declined.userCode}/deny`, b.bearer)).status, 200);
    assert.deepEqual(await poll(declined.pollToken), { status: 'DENIED' });
    const late = await stage(b.clientId);
    await db.dingTalkSetupSession.update({ where: { userCode: late.userCode }, data: { approvalExpiresAt: new Date(Date.now() - 1_000) } });
    assert.deepEqual(await poll(late.pollToken), { status: 'EXPIRED' });
    for (const code of [declined, late]) {
      assert.equal((await ask('POST', `${ROUTE}/${code.userCode}/approve`, b.bearer, { clientSecret: b.clientSecret })).status, 409);
    }
    assert.equal(await db.dingTalkApp.count({ where: { ownerId: b.ownerId } }), 0);

    const { requesterIp } = await db.dingTalkSetupSession.findUniqueOrThrow({ where: { userCode: first.userCode } });
    await db.dingTalkSetupSession.createMany({
      data: Array.from({ length: DINGTALK_SETUP_MAX_PENDING_PER_IP }, (_, i) => ({
        userCode: `WAIT${i + 2}-22222`, pollTokenHash: `waiting-${i}`, clientId: b.clientId, requesterIp,
        approvalExpiresAt: new Date(Date.now() + 60_000), pollExpiresAt: new Date(Date.now() + 60_000),
      })),
    });
    assert.equal((await ask('POST', ROUTE, undefined, { clientId: b.clientId })).status, 429);

    const before = await db.dingTalkSetupSession.count();
    await db.dingTalkSetupSession.update({ where: { userCode: late.userCode }, data: { pollExpiresAt: new Date(Date.now() - 61 * 60_000) } });
    const service = new DingTalkSetupSessionsService(db as unknown as PrismaService, null as never, null as never);
    assert.equal(await service.purgeExpired(), 1);
    assert.equal(await db.dingTalkSetupSession.count(), before - 1);
  });

  await t.test('(7) nothing answered or logged carries a secret', async () => {
    const said = [...answers.map((r) => r.text), chat.logs()].join('\n');
    const hashes = (await db.dingTalkSetupSession.findMany({ select: { pollTokenHash: true } })).map((r) => r.pollTokenHash);
    for (const secret of [a.clientSecret, b.clientSecret, c.clientSecret, ...hashes]) assert.ok(!said.includes(secret));
    assert.ok(!chat.logs().includes(first.pollToken));
  });
});
