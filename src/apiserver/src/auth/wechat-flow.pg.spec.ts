import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { request } from 'node:http';
import { test } from 'node:test';
import { Module, ValidationPipe } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import { JwtService } from '@nestjs/jwt';
import { Client } from 'pg';
import { generateToken, hashPassword, sha256 } from '../common/crypto.util';
import { prismaClientFor } from '../prisma/prisma-client';
import { PrismaService } from '../prisma/prisma.service';
import { assertCoordinatorPgUrlIsIsolated, verifyCoordinatorPgIdentity } from '../projects/coordinator-pg-test-safety';
import { UsersController } from '../users/users.controller';
import { MainCheckoutService } from '../workspaces/main-checkout.service';
import { WorkspacesController } from '../workspaces/workspaces.controller';
import { WorkspacesService } from '../workspaces/workspaces.service';
import { AuthController } from './auth.controller';
import { AuthService } from './auth.service';
import { PatService } from './pat.service';
import { SignInProvidersService } from './sign-in-providers.service';
import { WechatLoginService } from './wechat-login.service';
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
  const ownerToken = jwt.sign({ sub: owner });
  const completed: { identity: WechatIdentity; userId: string | null }[] = [];
  @Module({
    imports: [SignInHostModule],
    controllers: [WechatController, AuthController, UsersController, WorkspacesController],
    providers: [
      AuthService, PatService,
      { provide: WorkspacesService, useValue: new WorkspacesService(db as PrismaService) },
      { provide: MainCheckoutService, useValue: {} },
      { provide: SignInProvidersService, useValue: {} },
      { provide: PrismaService, useValue: db },
      { provide: JwtService, useValue: jwt },
      { provide: WechatAccounts, useClass: WechatLoginService },
    ],
  })
  class Harness {}
  const app = await NestFactory.create(Harness, { logger: false, abortOnError: false });
  t.after(() => app.close());
  const probe = t.mock.method(app.get(WechatAccounts), 'complete', async (identity: WechatIdentity, userId: string | null) => {
    completed.push({ identity, userId });
    return { ok: true };
  });
  app.setGlobalPrefix('api');
  app.useGlobalPipes(new ValidationPipe({ whitelist: true, transform: true }));
  await app.listen(0, '127.0.0.1');
  const base = await app.getUrl();
  const env = process.env;
  process.env = { ...env, PUBLIC_ORIGIN: 'https://orbitd.io', WECHAT_APP_ID: 'test-app', WECHAT_APP_SECRET: randomUUID() };
  t.after(() => { process.env = env; });
  const code = generateToken();
  let profile: { openid: string; unionid?: string } = { openid: 'open', unionid: 'union' };
  const provider = t.mock.method(globalThis, 'fetch', async (input: string, options: RequestInit) => {
    const endpoint = new URL(input);
    const params = endpoint.searchParams;
    if (endpoint.origin + endpoint.pathname !== 'https://api.weixin.qq.com/sns/oauth2/access_token' ||
        options.redirect !== 'error' || params.get('secret') !== process.env.WECHAT_APP_SECRET ||
        params.get('appid') !== process.env.WECHAT_APP_ID || params.get('grant_type') !== 'authorization_code' ||
        params.get('code') !== code) return Response.json({ errcode: 40029 });
    return Response.json({ access_token: generateToken(), ...profile });
  });

  type Answer = { status: number; location: string; cookie: string; body: string };
  let visitor = 0;
  function call(route: string, host: string, cookie = '', body?: object, accessToken?: string, method = body ? 'POST' : 'GET'): Promise<Answer> {
    return new Promise((resolve, reject) => {
      const req = request(base + (route.startsWith('/') ? route : prefix + route), {
        method,
        headers: {
          host, cookie, 'content-type': 'application/json', 'x-real-ip': '192.0.2.' + ++visitor,
          ...(accessToken ? { authorization: 'Bearer ' + accessToken } : {}),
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

  async function start(host = work, bearer?: string) {
    const codeVerifier = generateToken();
    const response = await call(bearer ? 'link' : 'start', host, '', { codeChallenge: s256(codeVerifier) }, bearer);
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
    assert.equal(qr.searchParams.get('appid'), process.env.WECHAT_APP_ID);
    assert.ok(!qr.searchParams.has('secret') && !authorizationUrl.includes(codeVerifier));
    const state = qr.searchParams.get('state')!;
    const callback = (cookie = callbackCookie, query = '&code=' + code) => call('callback?state=' + state + query, work, cookie);
    const redeem = (ticket: string, site = host, cookie = response.cookie, verifier = codeVerifier, account = bearer) =>
      call(bearer ? 'link/confirm' : 'exchange', site, cookie, { ticket, codeVerifier: verifier }, account);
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
      const f = await start(host, ownerToken);
      if (host === io) assert.equal((await f.callback(f.cookie)).location, '/login?wechat_error=expired');
      const ticket = ticketOf(await f.callback(), 'https://' + host + '/settings/profile');
      assert.equal((await f.redeem(ticket, host === io ? work : io)).status, 400);
      assert.equal((await f.redeem(ticket, host, host === io ? f.callbackCookie : foreign)).status, 400);
      assert.equal((await f.redeem(ticket, host, f.cookie, f.codeVerifier, jwt.sign({ sub: randomUUID() }))).status, 400);
      assert.equal((await call('exchange', work, f.cookie, { ticket, codeVerifier: f.codeVerifier })).status, 400);
      assert.equal((await f.redeem(ticket)).status, 201);
      assert.equal((await f.redeem(ticket)).status, 400);
      assert.equal(completed.at(-1)?.userId, owner);
    }
  });

  await t.test('cancellation and provider rejection burn state without a ticket', async () => {
    const before = provider.mock.callCount();
    const f = await start(io, ownerToken);
    assert.equal((await f.callback(undefined, '')).location, 'https://orbitd.io/settings/profile?wechat_error=cancelled');
    assert.equal((await f.callback()).location, '/login?wechat_error=expired');
    assert.equal(provider.mock.callCount(), before);
    const bad = await start();
    assert.equal((await bad.callback(undefined, '&code=invalid')).location, '/login?wechat_error=failed');
    assert.equal((await bad.callback()).location, '/login?wechat_error=expired');
  });

  await t.test('expired state and expired ticket cannot complete', async () => {
    const before = provider.mock.callCount();
    const f = await start(io, ownerToken);
    await db.oAuthLoginFlow.update({ where: { stateHash: sha256(f.state) }, data: { expiresAt: new Date(0) } });
    assert.equal((await f.callback()).location, 'https://orbitd.io/settings/profile?wechat_error=expired');
    assert.equal(provider.mock.callCount(), before);
    const g = await start();
    const ticket = ticketOf(await g.callback());
    await db.oAuthLoginFlow.update({ where: { ticketHash: sha256(ticket) }, data: { ticketExpiresAt: new Date(0) } });
    assert.equal((await g.redeem(ticket)).status, 400);
    assert.equal(completed.length, 3);
  });

  // Exercise the same HTTP paths with production account resolution after the
  // ticket isolation probes above. Leave any pre-upgrade accounts intact.
  probe.mock.restore();
  await db.user.delete({ where: { id: owner } });
  const existing = await db.user.count();
  async function signIn(status = 201) {
    const flow = await start();
    const answer = await flow.redeem(ticketOf(await flow.callback()));
    assert.equal(answer.status, status);
    return JSON.parse(answer.body);
  }
  const disconnect = (host: string, bearer?: string) => call('link', host, '', undefined, bearer, 'DELETE');

  process.env.WECHAT_SIGNUP = 'open';
  if (!existing) {
    await t.test('WeChat cannot take the first administrator slot', async () => {
      assert.match((await signIn(403)).message, /setup/);
      assert.equal(await db.user.count(), 0);
      await app.get(AuthService).bootstrap('admin@example.invalid', 'Owner', generateToken());
    });
  }
  const baseline = await db.user.count();
  const mail = await db.emailOutbox.count();
  let id: string;
  let refreshToken: string;
  await t.test('closed signup rejects a new identity without creating an account', async () => {
    process.env.WECHAT_SIGNUP = 'closed';
    assert.match((await signIn(403)).message, /closed/);
    assert.equal(await db.user.count(), baseline);
  });
  await t.test('two first sign-ins converge on one email-free member with no welcome mail', async () => {
    process.env.WECHAT_SIGNUP = 'open';
    const [first, second] = await Promise.all([signIn(), signIn()]);
    id = first.user.id;
    assert.equal(second.user.id, id);
    assert.equal(first.user.email, '');
    assert.equal(jwt.verify(first.accessToken).sub, id);
    const user = await db.user.findUniqueOrThrow({ where: { id }, include: { identities: true } });
    assert.equal(user.role, 'MEMBER');
    assert.equal(user.email, null);
    assert.equal(user.passwordHash, null);
    assert.equal(user.identities.length, 1);
    const [identity] = user.identities;
    assert.equal(identity.subject, 'test-app:open');
    assert.equal(identity.wechatUnionId, 'union');
    assert.equal(identity.email, null);
    assert.equal(await db.user.count(), baseline + 1);
    assert.equal(await db.emailOutbox.count(), mail);
    const me = JSON.parse((await call('/api/users/me', work, '', undefined, first.accessToken)).body);
    assert.equal(me.email, '');
    assert.deepEqual(me.signInMethods, { password: false, google: null, wechat: true });
    const refused = await disconnect(work, first.accessToken);
    assert.equal(refused.status, 403);
    assert.match(JSON.parse(refused.body).message, /only available sign-in method/);
    assert.equal(await db.userIdentity.count({ where: { userId: id } }), 1);
    const rotated = await call('/api/auth/refresh', work, '', { refreshToken: first.refreshToken });
    assert.equal(rotated.status, 201);
    const session = JSON.parse(rotated.body);
    assert.deepEqual(session.user, first.user);
    assert.equal(jwt.verify(session.accessToken).sub, id);
    assert.ok(session.refreshToken && session.refreshToken !== first.refreshToken);
    refreshToken = session.refreshToken;
  });
  await t.test('UnionID recognizes a returning account with signup closed, then OpenID suffices', async () => {
    process.env.WECHAT_SIGNUP = 'closed';
    profile = { openid: 'another', unionid: 'union' };
    assert.equal((await signIn()).user.id, id);
    profile = { openid: 'another' };
    assert.equal((await signIn()).user.id, id);
    profile.unionid = 'conflicting';
    await signIn(409);
  });
  await t.test('without UnionID, OpenID is app-scoped and can acquire a UnionID later', async () => {
    process.env.WECHAT_SIGNUP = 'open';
    process.env.WECHAT_APP_ID = 'second-app';
    profile = { openid: 'another' };
    const other = (await signIn()).user.id;
    assert.notEqual(other, id);
    assert.equal((await signIn()).user.id, other);
    profile.unionid = 'union';
    await signIn(409);
    profile.unionid = 'second-union';
    assert.equal((await signIn()).user.id, other);
    assert.equal((await db.userIdentity.findUniqueOrThrow({ where: { wechatUnionId: 'second-union' } })).userId, other);
    assert.equal(await db.emailOutbox.count(), mail);
    assert.equal(await db.user.count(), baseline + 2);
  });
  await t.test('disabled accounts cannot sign in or refresh, even with signup open', async () => {
    await db.user.update({ where: { id }, data: { disabledAt: new Date() } });
    process.env.WECHAT_APP_ID = 'test-app';
    profile = { openid: 'another', unionid: 'union' };
    assert.equal((await signIn(403)).code, 'ACCOUNT_DISABLED');
    const denied = await call('/api/auth/refresh', work, '', { refreshToken });
    assert.equal(denied.status, 403);
    assert.equal(JSON.parse(denied.body).code, 'ACCOUNT_DISABLED');
    assert.equal(await db.user.count(), baseline + 2);
  });

  await t.test('a password without an email and an unavailable provider cannot replace WeChat', async () => {
    const user = await db.user.create({ data: { name: 'No email', passwordHash: hashPassword(generateToken()) } });
    const bearer = jwt.sign({ sub: user.id });
    await db.userIdentity.createMany({ data: [
      { provider: 'wechat', userId: user.id, subject: 'test-app:only' },
      { provider: 'apple', userId: user.id, subject: 'apple-id', email: 'example@example.invalid' },
    ] });
    delete process.env.APPLE_SIGN_IN_WEB_CLIENT_ID;
    assert.equal((await disconnect(work, bearer)).status, 403);
    process.env.APPLE_SIGN_IN_WEB_CLIENT_ID = 'example';
    assert.equal((await disconnect(work, bearer)).status, 200);
  });

  async function passwordSession(name: string) {
    const email = randomUUID() + '@example.invalid';
    const password = generateToken();
    const user = await db.user.create({ data: { email, name, passwordHash: hashPassword(password) } });
    const login = await call('/api/auth/login', io, '', { email, password });
    assert.equal(login.status, 201);
    const session = JSON.parse(login.body);
    assert.equal(session.user.id, user.id);
    return { ...session, credentials: { email, password } };
  }

  async function snapshot(host: string, token: string) {
    const me = await call('/api/users/me', host, '', undefined, token);
    const list = await call('/api/workspaces', host, '', undefined, token);
    assert.equal(me.status, 200);
    assert.equal(list.status, 200);
    return {
      userId: JSON.parse(me.body).id,
      workspaceIds: JSON.parse(list.body).map((w: { id: string }) => w.id).sort(),
    };
  }

  await t.test('orbitd.io profile links once, orbitd.work signs in independently with the same user and workspace IDs', async t => {
    const ada = await passwordSession('Ada');
    const bob = await passwordSession('Bob');
    const ownerId = ada.user.id;
    const a = await db.workspace.create({ data: { ownerId, name: 'First' } });
    const b = await db.workspace.create({ data: { ownerId, name: 'Second' } });
    await db.workspace.create({ data: { ownerId: bob.user.id, name: 'Private' } });
    const before = await snapshot(io, ada.accessToken);
    assert.deepEqual(before, { userId: ownerId, workspaceIds: [a.id, b.id].sort() });
    const users = await db.user.count();
    const sessions = await db.refreshToken.count({ where: { userId: ownerId } });
    process.env.WECHAT_SIGNUP = 'closed';
    profile = { openid: 'ada', unionid: 'ada-union' };
    const f = await start(io, ada.accessToken);
    const ticket = ticketOf(await f.callback(), 'https://orbitd.io/settings/profile');
    await t.test('another signed-in account cannot confirm the profile ticket', async () => {
      assert.equal((await f.redeem(ticket, io, f.cookie, f.codeVerifier, bob.accessToken)).status, 400);
      assert.equal(await db.userIdentity.count({ where: { wechatUnionId: profile.unionid } }), 0);
    });
    const linked = await f.redeem(ticket);
    assert.equal(linked.status, 201);
    assert.deepEqual(JSON.parse(linked.body), { signInMethods: { password: true, google: null, wechat: true } });
    assert.equal(await db.refreshToken.count({ where: { userId: ownerId } }), sessions);
    assert.equal((await f.redeem(ticket)).status, 400);
    await t.test('neither OpenID nor UnionID can transfer, and a second identity cannot replace the first', async () => {
      for (const [token, openid, unionid] of [
        [bob.accessToken, 'ada', undefined], [bob.accessToken, 'different', 'ada-union'],
        [ada.accessToken, 'replacement', 'replacement-union'],
      ]) {
        profile = { openid, unionid };
        const other = await start(io, token);
        assert.equal((await other.redeem(ticketOf(await other.callback(), 'https://orbitd.io/settings/profile'))).status, 409);
      }
      assert.equal(await db.userIdentity.count({ where: { userId: bob.user.id } }), 0);
      assert.equal((await db.userIdentity.findUniqueOrThrow({ where: { wechatUnionId: 'ada-union' } })).userId, ownerId);
    });
    process.env.WECHAT_SIGNUP = 'open';
    profile = { openid: 'ada' };
    const second = await signIn();
    assert.notEqual(jwt.verify(second.accessToken).sid, jwt.verify(ada.accessToken).sid);
    assert.notEqual(second.refreshToken, ada.refreshToken);
    assert.deepEqual(second.user, ada.user);
    assert.deepEqual(await snapshot(work, second.accessToken), before);
    assert.deepEqual(await snapshot(io, ada.accessToken), before);
    assert.equal(await db.user.count(), users);
    t.diagnostic(JSON.stringify({ ...before, distinctSessions: true, usersBefore: users, usersAfter: await db.user.count() }));

    await t.test('signing out on .work leaves .io refresh and workspace access intact', async () => {
      const token = { refreshToken: second.refreshToken };
      assert.equal((await call('/api/auth/logout', work, '', token)).status, 201);
      assert.equal((await call('/api/auth/refresh', work, '', token)).status, 401);
      const refreshed = await call('/api/auth/refresh', io, '', { refreshToken: ada.refreshToken });
      assert.equal(refreshed.status, 201);
      assert.deepEqual(await snapshot(io, JSON.parse(refreshed.body).accessToken), before);
    });
    await t.test('only the owner disconnects WeChat and password access still reaches both workspaces', async () => {
      assert.equal((await disconnect(io)).status, 401);
      assert.equal((await disconnect('unknown.invalid', ada.accessToken)).status, 403);
      assert.equal((await disconnect(io, bob.accessToken)).status, 200);
      assert.equal(await db.userIdentity.count({ where: { userId: ownerId } }), 1);
      const removed = await disconnect(io, ada.accessToken);
      assert.equal(removed.status, 200);
      assert.equal(JSON.parse(removed.body).signInMethods.wechat, false);
      assert.equal(await db.userIdentity.count({ where: { userId: ownerId } }), 0);
      const login = await call('/api/auth/login', io, '', ada.credentials);
      assert.equal(login.status, 201);
      assert.deepEqual(await snapshot(io, JSON.parse(login.body).accessToken), before);
      process.env.WECHAT_SIGNUP = 'closed';
      await signIn(403);
      assert.equal(await db.user.count(), users);
      for (const type of ['identity.linked', 'identity.unlinked']) {
        const rows = await db.activity.findMany({ where: { actorId: ownerId, type } });
        assert.deepEqual(rows.map(row => row.payload), [{ provider: 'wechat', method: 'SETTINGS' }]);
      }
    });
  });
});
