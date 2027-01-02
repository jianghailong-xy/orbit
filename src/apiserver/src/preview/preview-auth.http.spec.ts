import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { test } from 'node:test';

import { Module, ValidationPipe } from '@nestjs/common';
import { JwtModule, JwtService } from '@nestjs/jwt';
import { NestFactory } from '@nestjs/core';
import { ConfigService } from '@nestjs/config';

import { createImpersonationJwt, Impersonation } from '../auth/impersonation';
import { JwtAuthGuard } from '../auth/jwt-auth.guard';
import { PatService } from '../auth/pat.service';
import { call as rawCall, type Apiserver } from '../auth/pat-test-apiserver';
import { failedPreviewHtml, startingPreviewHtml, stoppedPreviewHtml } from './preview-auth';
import type { PreviewAuthorization, PreviewInterstitialState, PreviewRedemption } from './preview.service';
import { PreviewService } from './preview.service';
import { PREVIEW_PREFIX_EXCLUSIONS, PreviewController } from './preview.controller';

const SECRET = `preview-http-${randomUUID()}`;
const OWNER = randomUUID();
const EMAIL = 'owner@preview-http.invalid';
const PAT = 'orbit_pat_preview_http';
const HOST = 'p-3000-id.preview.invalid';

test('preview HTTP routes: owner credential, auth_request responses, callback and interstitial', { concurrency: 1, timeout: 120_000 }, async (t) => {
  let authorization: PreviewAuthorization;
  let redemption: PreviewRedemption;
  let stopped: { state?: PreviewInterstitialState; html: string; sessionUrl: string } = {
    html: stoppedPreviewHtml('https://orbit.example.test/sessions/abc', true),
    sessionUrl: 'https://orbit.example.test/sessions/abc',
  };
  const grants: Array<{ userId: string; body: unknown }> = [];
  const authorizeInputs: unknown[] = [];
  const redeems: unknown[] = [];
  const reports: unknown[] = [];
  const service = {
    authorize: async (input: unknown) => { authorizeInputs.push(input); return authorization; },
    grant: async (userId: string, body: unknown) => {
      grants.push({ userId, body });
      return { authorizationUrl: `https://${HOST}/.orbit/auth?code=one-time&state=signed` };
    },
    redeem: async (...args: unknown[]) => { redeems.push(args); return redemption; },
    stoppedPage: async () => stopped,
    reportPage: async () => ({ html: '<html><form action="/.orbit/report">Report abuse</form></html>' }),
    report: async (...args: unknown[]) => { reports.push(args); return { accepted: true as const }; },
    reportReceivedPage: () => ({ html: '<html><h1>Report received</h1></html>' }),
  };
  const impersonation = new Impersonation(createImpersonationJwt(new ConfigService({ JWT_SECRET: SECRET })));
  const pats = {
    verify: async (token: string) => token === PAT
      ? { userId: OWNER, email: EMAIL, tokenId: randomUUID(), scopes: [], workspaceIds: [] }
      : null,
  };

  @Module({
    imports: [JwtModule.register({ secret: SECRET })],
    controllers: [PreviewController],
    providers: [
      JwtAuthGuard,
      { provide: PreviewService, useValue: service },
      { provide: PatService, useValue: pats },
      { provide: Impersonation, useValue: impersonation },
    ],
  })
  class Harness {}

  const app = await NestFactory.create(Harness, { logger: false });
  app.setGlobalPrefix('api', { exclude: PREVIEW_PREFIX_EXCLUSIONS });
  app.useGlobalPipes(new ValidationPipe({ whitelist: true, transform: true, forbidNonWhitelisted: false }));
  await app.listen(0, '127.0.0.1');
  t.after(() => app.close());
  const base = await app.getUrl();
  const jwt = new JwtService({ secret: SECRET });
  const login = await jwt.signAsync({ sub: OWNER, email: EMAIL });
  const viewing = (await impersonation.issue(randomUUID(), { id: OWNER, email: EMAIL })).accessToken;

  const server = { port: Number(new URL(base).port) } as Apiserver;
  const call = async (method: string, path: string, options: { bearer?: string; body?: unknown; headers?: Record<string, string> } = {}) => {
    const response = await rawCall(server, method, path, options.bearer, options.body, { host: HOST, ...options.headers });
    const headers = new Headers();
    for (const [name, value] of Object.entries(response.headers)) {
      if (Array.isArray(value)) for (const item of value) headers.append(name, item);
      else if (value !== undefined) headers.set(name, String(value));
    }
    return { status: response.status, text: response.text, json: response.json, headers };
  };
  const grant = (bearer?: string, headers: Record<string, string> = {}) =>
    call('POST', '/api/previews/grant', { bearer, body: { host: HOST, state: 'signed' }, headers });

  await t.test('no credential, a PAT, impersonation and an acting terminal are refused before a grant is written', async () => {
    for (const bearer of [undefined, 'not-a-jwt']) {
      const answer = await grant(bearer);
      assert.equal(answer.status, 401, answer.text);
    }
    const byPat = await grant(PAT);
    assert.equal(byPat.status, 403, byPat.text);
    assert.equal(byPat.json.code, 'OWNER_INTERACTIVE_CREDENTIAL_REQUIRED');
    const byImpersonation = await grant(viewing);
    assert.equal(byImpersonation.status, 403, byImpersonation.text);
    assert.equal(byImpersonation.json.code, 'IMPERSONATION_READ_ONLY');
    const byTerminal = await grant(login, { 'x-orbit-session-id': randomUUID() });
    assert.equal(byTerminal.status, 403, byTerminal.text);
    assert.equal(byTerminal.json.code, 'PREVIEW_OWNER_CHANNEL_ONLY');
    assert.equal(grants.length, 0);

    const byOwner = await grant(login);
    assert.equal(byOwner.status, 200, byOwner.text);
    assert.equal(byOwner.json.authorizationUrl, `https://${HOST}/.orbit/auth?code=one-time&state=signed`);
    assert.equal(grants.length, 1);
    assert.equal(grants[0].userId, OWNER);
    assert.deepEqual(
      [(grants[0].body as { host?: string }).host, (grants[0].body as { state?: string }).state],
      [HOST, 'signed'],
    );
  });

  await t.test('auth_request 200 carries the signed target and sanitized Cookie; a challenge is 401 with nonce cookie and redirect location', async () => {
    const routeId = randomUUID();
    authorization = { kind: 'ALLOW', target: 'signed.target', routeId, cookie: 'tenant=one; other=two', public: false, indexable: false, permanent: false };
    const allowed = await call('GET', '/api/preview/authorize', {
      headers: {
        accept: '*/*',
        cookie: 'ignored by the fake',
        'x-real-ip': '203.0.113.9',
        'x-orbit-original-method': 'POST',
        'x-orbit-original-uri': '/app?a=1&b=2',
      },
    });
    assert.equal(allowed.status, 200, allowed.text);
    assert.equal(allowed.headers.get('x-orbit-preview-target'), 'signed.target');
    assert.equal(allowed.headers.get('x-orbit-preview-route'), routeId);
    assert.equal(allowed.headers.get('cookie'), 'tenant=one; other=two');
    assert.equal(allowed.headers.get('cache-control'), 'no-store');
    assert.equal(allowed.headers.get('x-orbit-preview-public'), null, 'without it the gateway lets no shared cache keep an answer');
    assert.equal(allowed.headers.get('x-orbit-preview-indexable'), null);
    assert.equal(allowed.headers.get('x-orbit-preview-permanent'), null);
    authorization = { ...authorization, public: true, indexable: true, permanent: true };
    const permanent = await call('GET', '/api/preview/authorize');
    assert.equal(permanent.headers.get('x-orbit-preview-public'), '1');
    assert.equal(permanent.headers.get('x-orbit-preview-indexable'), '1');
    assert.equal(permanent.headers.get('x-orbit-preview-permanent'), '1');
    assert.deepEqual(authorizeInputs.at(-2), {
      host: HOST, method: 'POST', accept: '*/*', cookie: 'ignored by the fake', upgrade: undefined, origin: undefined, rt: '/app?a=1&b=2', ip: '203.0.113.9',
    });

    authorization = { kind: 'CHALLENGE', location: `https://orbit.example.test/preview/open?host=${HOST}&state=signed`, cookie: '__Host-orbit_preview_nonce=n; HttpOnly; Secure; SameSite=Lax; Path=/; Max-Age=300' };
    const challenge = await call('GET', '/api/preview/authorize', { headers: { accept: 'text/html' } });
    assert.equal(challenge.status, 401, challenge.text);
    assert.equal(challenge.headers.get('x-orbit-preview-action'), 'challenge');
    assert.equal(challenge.headers.get('x-orbit-preview-location'), authorization.location);
    assert.equal(challenge.headers.get('set-cookie'), authorization.cookie);
  });

  await t.test('a service cutover sends 503 and Retry-After, including a gateway-compatible denial', async () => {
    authorization = { kind: 'RETRY', retryAfter: 5 };
    const direct = await call('GET', '/api/preview/authorize');
    assert.equal(direct.status, 503);
    assert.equal(direct.headers.get('retry-after'), '5');
    assert.equal(direct.headers.get('cache-control'), 'no-store');
    const gateway = await call('GET', '/api/preview/authorize?authRequest=1');
    assert.equal(gateway.status, 403);
    assert.equal(gateway.headers.get('x-orbit-preview-action'), 'not-ready');
    assert.equal(gateway.headers.get('retry-after'), '5');
  });

  await t.test('a stopped auth_request signals /.orbit/stopped, which serves HTML or JSON', async () => {
    authorization = { kind: 'STOPPED', ...stopped, navigation: true };
    const navAuth = await call('GET', '/api/preview/authorize', { headers: { accept: 'text/html' } });
    assert.equal(navAuth.status, 403);
    assert.equal(navAuth.headers.get('x-orbit-preview-action'), 'stopped');

    const navigation = await call('GET', '/.orbit/stopped', { headers: { accept: 'text/html' } });
    assert.equal(navigation.status, 503);
    assert.match(navigation.headers.get('content-type') ?? '', /^text\/html/);
    assert.match(navigation.text, /This preview is stopped/);
    assert.match(navigation.text, /<meta http-equiv="refresh" content="15">/, 'an open page notices a start');
    assert.match(navigation.headers.get('content-security-policy') ?? '', /default-src 'none'/);

    authorization = { kind: 'STOPPED', ...stopped, navigation: false };
    const fetchAuth = await call('GET', '/api/preview/authorize', { headers: { accept: 'application/json' } });
    assert.equal(fetchAuth.status, 403);
    assert.equal(fetchAuth.headers.get('x-orbit-preview-action'), 'stopped-json');

    const fetched = await call('GET', '/.orbit/stopped?format=json', { headers: { accept: 'application/json' } });
    assert.equal(fetched.status, 503);
    assert.deepEqual(fetched.json, { code: 'PREVIEW_STOPPED', message: 'This preview is stopped', sessionUrl: stopped.sessionUrl });
  });

  await t.test('/.orbit/report accepts JSON and HTML reports', async () => {
    const page = await call('GET', '/.orbit/report');
    assert.equal(page.status, 200);
    assert.match(page.text, /Report abuse/);
    assert.match(page.headers.get('content-security-policy') ?? '', /form-action 'self'/);

    const posted = await call('POST', '/.orbit/report', { body: { reason: 'phishing', details: 'asks for a password' }, headers: { accept: 'application/json', 'x-real-ip': '203.0.113.10' } });
    assert.equal(posted.status, 202, posted.text);
    assert.deepEqual(posted.json, { accepted: true });
    assert.deepEqual(reports.at(-1), [HOST, 'phishing', 'asks for a password', '203.0.113.10']);

    const browser = await call('POST', '/.orbit/report', { body: { reason: 'malware' }, headers: { accept: 'text/html' } });
    assert.equal(browser.status, 202, browser.text);
    assert.match(browser.text, /Report received/);
    assert.equal((await call('POST', '/api/.orbit/report', { body: { reason: 'spam' } })).status, 404);
  });

  await t.test('/.orbit/auth is outside /api and redeems to a relative path with an eight-hour cookie and nonce removal', async () => {
    redemption = {
      kind: 'OPEN', location: '/done?x=1', cookie: '__Host-orbit_preview=session; HttpOnly; Secure; SameSite=Lax; Path=/; Max-Age=28800',
      clearNonce: '__Host-orbit_preview_nonce=; HttpOnly; Secure; SameSite=Lax; Path=/; Max-Age=0',
    };
    const opened = await call('GET', '/.orbit/auth?code=one-time&state=signed', { headers: { cookie: '__Host-orbit_preview_nonce=n' } });
    assert.equal(opened.status, 302, opened.text);
    assert.equal(opened.headers.get('location'), '/done?x=1');
    assert.deepEqual(opened.headers.getSetCookie(), [redemption.kind === 'OPEN' ? redemption.clearNonce : '', redemption.kind === 'OPEN' ? redemption.cookie : '']);
    assert.deepEqual(redeems.at(-1), [HOST, 'one-time', 'signed', '__Host-orbit_preview_nonce=n']);
    const before = redeems.length;
    assert.equal((await call('GET', '/api/.orbit/auth?code=one-time&state=signed')).status, 404);
    assert.equal(redeems.length, before);
  });

  await t.test('the direct-client binding response and the standalone stopped handler stay on the preview host', async () => {
    redemption = { kind: 'BIND', location: `https://${HOST}/.orbit/auth?code=one-time&state=signed`, cookie: '__Host-orbit_preview_nonce=n; HttpOnly; Secure; SameSite=Lax; Path=/; Max-Age=300' };
    const bound = await call('GET', '/.orbit/auth?code=one-time&state=signed');
    assert.equal(bound.status, 302);
    assert.equal(bound.headers.get('set-cookie'), redemption.cookie);
    assert.equal(bound.headers.get('location'), redemption.location);

    const page = await call('GET', '/.orbit/stopped');
    assert.equal(page.status, 503);
    assert.match(page.text, /This preview is stopped/);
    assert.match(page.text, /Open the session/);
    assert.equal((await call('GET', '/api/.orbit/stopped')).status, 404);
  });

  await t.test('starting and could-not-start link pages need no sign-in, reload when starting, and disclose no reason, name, path or command', async () => {
    const sessionUrl = 'https://orbit.example.test/sessions/abc';
    const forbiddenTokens = [
      'CHECKOUT_GONE',
      'OTHER_MOUNT',
      'PREVIEW_START_FAILED',
      '/mnt/worktree/secret-app',
      '/secret-path',
      'TOKEN=super-secret-key npm run dev',
      'Private Session Title',
    ];

    // Starting page (HTML navigation and JSON fetch, with no Authorization or Cookie header).
    stopped = { state: 'STARTING', html: startingPreviewHtml(), sessionUrl };
    authorization = { kind: 'STOPPED', ...stopped, navigation: true };
    const startingAuth = await call('GET', '/api/preview/authorize?authRequest=1', {
      headers: {
        accept: 'text/html',
        'x-orbit-original-method': 'GET',
        'x-orbit-original-uri': '/secret-path?token=1',
      },
    });
    assert.equal(startingAuth.status, 403);
    assert.equal(startingAuth.headers.get('x-orbit-preview-action'), 'stopped');

    const startingHtml = await call('GET', '/.orbit/stopped', {
      headers: { accept: 'text/html', 'x-orbit-original-uri': '/secret-path?token=1' },
    });
    assert.equal(startingHtml.status, 503);
    assert.equal(startingHtml.headers.get('retry-after'), '3');
    assert.match(startingHtml.headers.get('content-type') ?? '', /^text\/html/);
    assert.match(startingHtml.headers.get('content-security-policy') ?? '', /default-src 'none'/);
    assert.match(startingHtml.text, /<meta http-equiv="refresh" content="3">/);
    assert.match(startingHtml.text, /This preview is starting/);
    assert.match(startingHtml.text, /This page opens it when it is ready\./);
    for (const token of forbiddenTokens) assert.equal(startingHtml.text.includes(token), false, `starting HTML leaked ${token}`);

    authorization = { kind: 'STOPPED', ...stopped, navigation: false };
    const startingJsonAuth = await call('GET', '/api/preview/authorize?authRequest=1', {
      headers: { accept: 'application/json', 'x-orbit-original-uri': '/secret-path' },
    });
    assert.equal(startingJsonAuth.status, 403);
    assert.equal(startingJsonAuth.headers.get('x-orbit-preview-action'), 'stopped-json');
    const startingJson = await call('GET', '/.orbit/stopped?format=json', { headers: { accept: 'application/json' } });
    assert.equal(startingJson.status, 503);
    assert.equal(startingJson.headers.get('retry-after'), '3');
    assert.deepEqual(startingJson.json, { code: 'PREVIEW_STARTING', message: 'This preview is starting' });
    for (const token of forbiddenTokens) assert.equal(startingJson.text.includes(token), false, `starting JSON leaked ${token}`);

    // Could-not-start page (HTML navigation and JSON fetch, with no Authorization or Cookie header).
    stopped = { state: 'FAILED', html: failedPreviewHtml(sessionUrl), sessionUrl };
    authorization = { kind: 'STOPPED', ...stopped, navigation: true };
    const failedAuth = await call('GET', '/api/preview/authorize?authRequest=1', {
      headers: {
        accept: 'text/html',
        'x-orbit-original-method': 'GET',
        'x-orbit-original-uri': '/secret-path?token=1',
      },
    });
    assert.equal(failedAuth.status, 403);
    assert.equal(failedAuth.headers.get('x-orbit-preview-action'), 'stopped');

    const failedHtml = await call('GET', '/.orbit/stopped', {
      headers: { accept: 'text/html', 'x-orbit-original-uri': '/secret-path?token=1' },
    });
    assert.equal(failedHtml.status, 503);
    assert.equal(failedHtml.headers.get('retry-after'), null);
    assert.match(failedHtml.headers.get('content-type') ?? '', /^text\/html/);
    assert.match(failedHtml.headers.get('content-security-policy') ?? '', /default-src 'none'/);
    assert.match(failedHtml.text, /This preview could not start/);
    assert.ok(failedHtml.text.includes(sessionUrl));
    assert.match(failedHtml.text, /<meta http-equiv="refresh" content="15">/, 'an open page notices a start');
    for (const token of forbiddenTokens) assert.equal(failedHtml.text.includes(token), false, `failed HTML leaked ${token}`);

    const failedJson = await call('GET', '/.orbit/stopped?format=json', { headers: { accept: 'application/json' } });
    assert.equal(failedJson.status, 503);
    assert.deepEqual(failedJson.json, { code: 'PREVIEW_FAILED', message: 'This preview could not start', sessionUrl });
    for (const token of forbiddenTokens) assert.equal(failedJson.text.includes(token), false, `failed JSON leaked ${token}`);
  });
});
