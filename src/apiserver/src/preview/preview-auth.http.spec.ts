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
import { stoppedPreviewHtml } from './preview-auth';
import type { PreviewAuthorization, PreviewRedemption } from './preview.service';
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
  let stopped = { html: stoppedPreviewHtml('https://orbit.example.test/sessions/abc'), sessionUrl: 'https://orbit.example.test/sessions/abc' };
  const grants: Array<{ userId: string; body: unknown }> = [];
  const authorizeInputs: unknown[] = [];
  const redeems: unknown[] = [];
  const service = {
    authorize: async (input: unknown) => { authorizeInputs.push(input); return authorization; },
    grant: async (userId: string, body: unknown) => {
      grants.push({ userId, body });
      return { authorizationUrl: `https://${HOST}/.orbit/auth?code=one-time&state=signed` };
    },
    redeem: async (...args: unknown[]) => { redeems.push(args); return redemption; },
    stoppedPage: async () => stopped,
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

  await t.test('auth_request 200 carries the signed target and sanitized Cookie; a challenge is a nonce cookie plus 302', async () => {
    authorization = { kind: 'ALLOW', target: 'signed.target', cookie: 'tenant=one; other=two' };
    const allowed = await call('GET', '/api/preview/authorize?rt=%2Fapp', { headers: { accept: '*/*', cookie: 'ignored by the fake' } });
    assert.equal(allowed.status, 200, allowed.text);
    assert.equal(allowed.headers.get('x-orbit-preview-target'), 'signed.target');
    assert.equal(allowed.headers.get('cookie'), 'tenant=one; other=two');
    assert.equal(allowed.headers.get('cache-control'), 'no-store');
    assert.deepEqual(authorizeInputs.at(-1), {
      host: HOST, method: 'GET', accept: '*/*', cookie: 'ignored by the fake', upgrade: undefined, origin: undefined, rt: '/app',
    });

    authorization = { kind: 'CHALLENGE', location: `https://orbit.example.test/preview/open?host=${HOST}&state=signed`, cookie: '__Host-orbit_preview_nonce=n; HttpOnly; Secure; SameSite=Lax; Path=/; Max-Age=300' };
    const challenge = await call('GET', '/api/preview/authorize', { headers: { accept: 'text/html' } });
    assert.equal(challenge.status, 302, challenge.text);
    assert.equal(challenge.headers.get('location'), authorization.location);
    assert.equal(challenge.headers.get('set-cookie'), authorization.cookie);
  });

  await t.test('a stopped auth_request is HTML on a navigation and structured JSON on fetch', async () => {
    authorization = { kind: 'STOPPED', ...stopped, navigation: true };
    const navigation = await call('GET', '/api/preview/authorize', { headers: { accept: 'text/html' } });
    assert.equal(navigation.status, 503);
    assert.match(navigation.headers.get('content-type') ?? '', /^text\/html/);
    assert.match(navigation.text, /This preview is stopped/);
    assert.match(navigation.headers.get('content-security-policy') ?? '', /default-src 'none'/);

    authorization = { kind: 'STOPPED', ...stopped, navigation: false };
    const fetched = await call('GET', '/api/preview/authorize', { headers: { accept: 'application/json' } });
    assert.equal(fetched.status, 503);
    assert.deepEqual(fetched.json, { code: 'PREVIEW_STOPPED', message: 'This preview is stopped', sessionUrl: stopped.sessionUrl });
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
});
