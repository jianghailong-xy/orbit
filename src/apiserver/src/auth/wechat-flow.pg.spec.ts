import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { request } from 'node:http';
import { test } from 'node:test';
import { Module, ValidationPipe } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import { JwtService } from '@nestjs/jwt';
import { Client } from 'pg';
import { generateToken, sha256 } from '../common/crypto.util';
import { prismaClientFor } from '../prisma/prisma-client';
import { PrismaService } from '../prisma/prisma.service';
import { assertCoordinatorPgUrlIsIsolated, verifyCoordinatorPgIdentity } from '../projects/coordinator-pg-test-safety';
import { s256 } from './google-oauth.client';
import { SignInHostModule } from './sign-in-host';
import { WechatAccounts, WechatController, type WechatIdentity } from './wechat.controller';

const url = process.env.COORDINATOR_PG_URL;
const work = 'orbitd.work';
const io = 'orbitd.io';
const prefix = '/api/auth/wechat/';
const foreign = '__Host-orbit_wechat=' + generateToken();

test('WeChat website authorization over HTTP and PostgreSQL', { skip: !url }, async t => {
  assertCoordinatorPgUrlIsIsolated(url);
  const sql = new Client({ connectionString: url });
  await sql.connect();
  t.after(() => sql.end());
  await verifyCoordinatorPgIdentity(sql);
  const db = prismaClientFor(url);
  t.after(() => db.$disconnect());
  const owner = randomUUID();
  await sql.query('INSERT INTO "user" (id, email, name, password_hash) VALUES ($1, $2, $3, $4)',
    [owner, owner + '@example.invalid', 'Owner', 'x']);
  const jwt = new JwtService({ secret: randomUUID() });
  const completed: { identity: WechatIdentity; userId: string | null }[] = [];
  const accounts: WechatAccounts = {
    async complete(identity, userId) {
      completed.push({ identity, userId });
      return { ok: true };
    },
  };
  @Module({
    imports: [SignInHostModule],
    controllers: [WechatController],
    providers: [
      { provide: PrismaService, useValue: db },
      { provide: JwtService, useValue: jwt },
      { provide: WechatAccounts, useValue: accounts },
    ],
  })
  class Harness {}
  const app = await NestFactory.create(Harness, { logger: false, abortOnError: false });
  t.after(() => app.close());
  app.setGlobalPrefix('api');
  app.useGlobalPipes(new ValidationPipe({ whitelist: true, transform: true }));
  await app.listen(0, '127.0.0.1');
  const base = await app.getUrl();
  const env = process.env;
  process.env = { ...env, PUBLIC_ORIGIN: 'https://orbitd.io', WECHAT_APP_ID: 'test-app', WECHAT_APP_SECRET: randomUUID() };
  t.after(() => { process.env = env; });
  const code = generateToken();
  const provider = t.mock.method(globalThis, 'fetch', async (input: string, options: RequestInit) => {
    const endpoint = new URL(input);
    const params = endpoint.searchParams;
    if (endpoint.origin + endpoint.pathname !== 'https://api.weixin.qq.com/sns/oauth2/access_token' ||
        options.redirect !== 'error' || params.get('secret') !== process.env.WECHAT_APP_SECRET ||
        params.get('appid') !== 'test-app' || params.get('grant_type') !== 'authorization_code' ||
        params.get('code') !== code) return Response.json({ errcode: 40029 });
    return Response.json({ access_token: generateToken(), openid: 'open', unionid: 'union' });
  });

  type Answer = { status: number; location: string; cookie: string; body: string };
  let visitor = 0;
  function call(route: string, host: string, cookie = '', body?: object, user?: string): Promise<Answer> {
    return new Promise((resolve, reject) => {
      const req = request(base + prefix + route, {
        method: body ? 'POST' : 'GET',
        headers: {
          host, cookie, 'content-type': 'application/json', 'x-real-ip': '192.0.2.' + ++visitor,
          ...(user ? { authorization: 'Bearer ' + jwt.sign({ sub: user }) } : {}),
        },
      }, res => {
        let text = '';
        res.on('data', chunk => { text += chunk; });
        res.on('end', () => {
          const set = res.headers['set-cookie']?.[0] ?? '';
          if (set && (!set.includes('HttpOnly') || !set.includes('SameSite=Lax') || !set.includes('Secure') ||
              !set.includes('Path=/;') || set.includes('Domain='))) return reject(new Error('Unsafe cookie'));
          resolve({ status: res.statusCode!, location: res.headers.location ?? '', cookie: set.split(';')[0], body: text });
        });
      });
      req.on('error', reject);
      req.end(body ? JSON.stringify(body) : undefined);
    });
  }

  async function start(host = work, user?: string) {
    const codeVerifier = generateToken();
    const response = await call(user ? 'link' : 'start', host, '', { codeChallenge: s256(codeVerifier) }, user);
    assert.equal(response.status, 201);
    assert.ok(response.cookie);
    let { authorizationUrl } = JSON.parse(response.body);
    let callbackCookie = response.cookie;
    if (host === io) {
      const handoff = new URL(authorizationUrl);
      assert.equal(handoff.origin + handoff.pathname, 'https://' + work + prefix + 'authorize');
      const route = 'authorize' + handoff.search;
      const bridge = await call(route, work);
      assert.equal(bridge.status, 302);
      assert.equal((await call(route, work)).status, 400);
      callbackCookie = bridge.cookie;
      assert.ok(callbackCookie && callbackCookie !== response.cookie);
      authorizationUrl = bridge.location;
    }
    const qr = new URL(authorizationUrl);
    assert.equal(qr.origin + qr.pathname, 'https://open.weixin.qq.com/connect/qrconnect');
    assert.equal(qr.searchParams.get('redirect_uri'), 'https://' + work + prefix + 'callback');
    assert.equal(qr.searchParams.get('scope'), 'snsapi_login');
    assert.equal(qr.searchParams.get('appid'), 'test-app');
    assert.ok(!qr.searchParams.has('secret') && !authorizationUrl.includes(codeVerifier));
    const state = qr.searchParams.get('state')!;
    const callback = (cookie = callbackCookie, query = '&code=' + code) => call('callback?state=' + state + query, work, cookie);
    const redeem = (ticket: string, site = host, cookie = response.cookie, verifier = codeVerifier, account = user) =>
      call(user ? 'link/confirm' : 'exchange', site, cookie, { ticket, codeVerifier: verifier }, account);
    return { state, callback, redeem, codeVerifier, cookie: response.cookie, callbackCookie };
  }

  function ticketOf(answer: Answer, destination = 'https://orbitd.work/login') {
    assert.equal(answer.status, 302);
    const redirect = new URL(answer.location, 'https://' + work);
    assert.equal(redirect.origin + redirect.pathname, destination);
    const ticket = redirect.searchParams.get('wechat_ticket');
    assert.ok(ticket && !answer.location.includes(code));
    return ticket;
  }

  await t.test('invalid state, wrong host and foreign or missing callback cookies never reach WeChat', async () => {
    const body = { codeChallenge: s256(generateToken()) };
    assert.equal((await call('start', io, '', body)).status, 403);
    assert.equal((await call('start', work + '.invalid', '', body)).status, 403);
    assert.equal((await call('link', work, '', body)).status, 401);
    const f = await start();
    const route = 'callback?state=' + f.state + '&code=' + code;
    assert.equal((await call(route, io, f.cookie)).status, 403);
    for (const answer of [await call('callback?state=' + generateToken() + '&code=' + code, work, f.cookie), await f.callback(''), await f.callback(foreign)]) {
      assert.equal(answer.location, '/login?wechat_error=expired');
    }
    assert.equal(provider.mock.callCount(), 0);
  });

  await t.test('one provider call under callback races, one account resolution under ticket races', async () => {
    const f = await start();
    const callbacks = await Promise.all(Array.from({ length: 8 }, () => f.callback()));
    const winners = callbacks.filter(r => r.location.includes('wechat_ticket='));
    assert.equal(winners.length, 1);
    assert.equal(provider.mock.callCount(), 1);
    const ticket = ticketOf(winners[0]);
    const row = await db.oAuthLoginFlow.findUniqueOrThrow({ where: { ticketHash: sha256(ticket) } });
    const identity = { subject: 'test-app:open', unionId: 'union' };
    assert.deepEqual(row.claims, identity);
    assert.ok(row.ticketExpiresAt && row.ticketExpiresAt.getTime() <= Date.now() + 120_000);
    assert.ok(!JSON.stringify(row).includes(ticket));
    assert.equal((await f.redeem(ticket, work, '')).status, 400);
    assert.equal((await f.redeem(ticket, work, foreign)).status, 400);
    assert.equal((await f.redeem(ticket, work, f.cookie, generateToken())).status, 400);
    assert.equal((await f.redeem(ticket, io)).status, 403);
    assert.equal(completed.length, 0);
    const results = await Promise.all(Array.from({ length: 12 }, () => f.redeem(ticket)));
    assert.equal(results.filter(r => r.status === 201 && r.body === '{"ok":true}').length, 1);
    assert.equal(results.filter(r => r.status === 400).length, 11);
    assert.equal(await db.oAuthLoginFlow.count({ where: { id: row.id } }), 0);
    assert.deepEqual(completed, [{ identity, userId: null }]);
  });

  await t.test('link tickets require the originating host, browser, intent and signed-in user', async () => {
    for (const host of [io, work]) {
      const f = await start(host, owner);
      if (host === io) assert.equal((await f.callback(f.cookie)).location, '/login?wechat_error=expired');
      const ticket = ticketOf(await f.callback(), 'https://' + host + '/settings/profile');
      assert.equal((await f.redeem(ticket, host === io ? work : io)).status, 400);
      assert.equal((await f.redeem(ticket, host, host === io ? f.callbackCookie : foreign)).status, 400);
      assert.equal((await f.redeem(ticket, host, f.cookie, f.codeVerifier, randomUUID())).status, 400);
      assert.equal((await call('exchange', work, f.cookie, { ticket, codeVerifier: f.codeVerifier })).status, 400);
      assert.equal((await f.redeem(ticket)).status, 201);
      assert.equal((await f.redeem(ticket)).status, 400);
      assert.equal(completed.at(-1)?.userId, owner);
    }
  });

  await t.test('cancellation and provider rejection burn state without a ticket', async () => {
    const before = provider.mock.callCount();
    const f = await start(io, owner);
    assert.equal((await f.callback(undefined, '')).location, 'https://orbitd.io/settings/profile?wechat_error=cancelled');
    assert.equal((await f.callback()).location, '/login?wechat_error=expired');
    assert.equal(provider.mock.callCount(), before);
    const bad = await start();
    assert.equal((await bad.callback(undefined, '&code=invalid')).location, '/login?wechat_error=failed');
    assert.equal((await bad.callback()).location, '/login?wechat_error=expired');
  });

  await t.test('expired state and expired ticket cannot complete', async () => {
    const before = provider.mock.callCount();
    const f = await start(io, owner);
    await db.oAuthLoginFlow.update({ where: { stateHash: sha256(f.state) }, data: { expiresAt: new Date(0) } });
    assert.equal((await f.callback()).location, 'https://orbitd.io/settings/profile?wechat_error=expired');
    assert.equal(provider.mock.callCount(), before);
    const g = await start();
    const ticket = ticketOf(await g.callback());
    await db.oAuthLoginFlow.update({ where: { ticketHash: sha256(ticket) }, data: { ticketExpiresAt: new Date(0) } });
    assert.equal((await g.redeem(ticket)).status, 400);
    assert.equal(completed.length, 3);
  });
});
