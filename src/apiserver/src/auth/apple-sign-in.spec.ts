import assert from 'node:assert/strict';
import { generateKeyPairSync, sign, verify, type KeyObject } from 'node:crypto';
import { test } from 'node:test';

import { Logger } from '@nestjs/common';

import {
  APPLE_AUTHORIZATION_URL,
  APPLE_ISSUER,
  APPLE_KEYS_URL,
  APPLE_REVOKE_URL,
  APPLE_TOKEN_URL,
  AppleSignInClient,
  appleAuthorizationUrl,
  appleClientSecret,
  appleIsAuthoritative,
  appleNonceHash,
  appleRedirectUri,
  appleSignInConfig,
  parseAppleCallbackName,
  verifyAppleIdentityToken,
} from './apple-sign-in';

/**
 * Sign in with Apple's server side (auth/apple-sign-in.ts): the identity token's checks, the
 * configuration read from the environment, the client secret, and Apple's three endpoints — all with
 * keys made here; nothing reaches the network.
 */

const logged: string[] = [];
const keep = (message: unknown) => { logged.push(String(message)); };
Logger.overrideLogger({ log: keep, warn: keep, error: keep, debug: keep, verbose: keep });

const CLIENT_ID = 'io.orbitd.app';
const RAW_NONCE = 'raw-nonce-0123456789';
const NOW = Date.UTC(2026, 11, 1, 12, 0, 0);
const SECONDS = Math.floor(NOW / 1000);

const apple = generateKeyPairSync('rsa', { modulusLength: 2048 });
const stranger = generateKeyPairSync('rsa', { modulusLength: 2048 });
const KID = 'apple-kid-1';

const part = (value: object) => Buffer.from(JSON.stringify(value)).toString('base64url');

function token(claims: Record<string, unknown>, opts: { key?: KeyObject; kid?: string; alg?: string } = {}): string {
  const input = `${part({ alg: opts.alg ?? 'RS256', kid: opts.kid ?? KID })}.${part(claims)}`;
  return `${input}.${sign('sha256', Buffer.from(input), opts.key ?? apple.privateKey).toString('base64url')}`;
}

const GOOD = {
  iss: APPLE_ISSUER,
  aud: CLIENT_ID,
  exp: SECONDS + 600,
  iat: SECONDS,
  sub: '001234.abcdef.1234',
  email: 'someone@icloud.com',
  email_verified: 'true',
  is_private_email: 'false',
  nonce: appleNonceHash(RAW_NONCE),
};

const expected = {
  clientIds: [CLIENT_ID],
  rawNonce: RAW_NONCE,
  now: NOW,
  keyFor: async (kid: string) => (kid === KID ? apple.publicKey : null),
};

test('a token Apple signed for this app, with this nonce and unexpired, is the identity it names', async () => {
  const verdict = await verifyAppleIdentityToken(token(GOOD), expected);
  assert.deepEqual(verdict, {
    ok: true,
    identity: { sub: GOOD.sub, email: 'someone@icloud.com', emailVerified: true, isPrivateEmail: false, clientId: CLIENT_ID },
  });
});

test('every check refuses on its own claim', async () => {
  const cases: Array<[string, string]> = [
    ['signature', token(GOOD, { key: stranger.privateKey })],
    ['kid', token(GOOD, { kid: 'unknown' })],
    ['alg', token(GOOD, { alg: 'none' })],
    ['iss', token({ ...GOOD, iss: 'https://accounts.google.com' })],
    ['aud', token({ ...GOOD, aud: 'com.example.other' })],
    ['exp', token({ ...GOOD, exp: SECONDS - 120 })],
    ['nonce', token({ ...GOOD, nonce: appleNonceHash('another nonce') })],
    ['nonce', token({ ...GOOD, nonce: RAW_NONCE })],
    ['sub', token({ ...GOOD, sub: '' })],
    ['malformed', 'not.a-jwt'],
  ];
  for (const [reason, jwt] of cases) {
    assert.deepEqual(await verifyAppleIdentityToken(jwt, expected), { ok: false, reason }, reason);
  }
  // A payload swapped under a valid signature.
  const [h, , s] = token(GOOD).split('.');
  assert.deepEqual(await verifyAppleIdentityToken(`${h}.${part({ ...GOOD, sub: 'someone-else' })}.${s}`, expected), { ok: false, reason: 'signature' });
});

test('an exp within the minute of clock skew is still taken', async () => {
  assert.equal((await verifyAppleIdentityToken(token({ ...GOOD, exp: SECONDS - 30 }), expected)).ok, true);
});

test('Apple is authoritative only for a verified address it hosts, Hide My Email included', () => {
  assert.equal(appleIsAuthoritative({ email: 'a@icloud.com', emailVerified: true }), true);
  assert.equal(appleIsAuthoritative({ email: 'a@ME.com', emailVerified: true }), true);
  assert.equal(appleIsAuthoritative({ email: 'x1@privaterelay.appleid.com', emailVerified: true }), true);
  assert.equal(appleIsAuthoritative({ email: 'a@gmail.com', emailVerified: true }), false);
  assert.equal(appleIsAuthoritative({ email: 'a@icloud.com', emailVerified: false }), false);
  assert.equal(appleIsAuthoritative({ email: null, emailVerified: true }), false);
});

test('the configuration: off without client ids or web client id, signup only when open, a signing key only with all three parts', () => {
  assert.equal(appleSignInConfig({}), null);
  assert.equal(appleSignInConfig({ APPLE_SIGN_IN_CLIENT_IDS: ' , ' }), null);
  assert.equal(appleSignInConfig({ APPLE_SIGN_IN_WEB_CLIENT_ID: '   ' }), null);
  assert.deepEqual(appleSignInConfig({ APPLE_SIGN_IN_CLIENT_IDS: 'io.orbitd.app, io.orbitd.mac' }), {
    clientIds: ['io.orbitd.app', 'io.orbitd.mac'], webClientId: null, signup: false, signingKey: null,
  });
  assert.deepEqual(appleSignInConfig({ APPLE_SIGN_IN_WEB_CLIENT_ID: ' io.orbitd.web ' }), {
    clientIds: [], webClientId: 'io.orbitd.web', signup: false, signingKey: null,
  });
  assert.deepEqual(appleSignInConfig({ APPLE_SIGN_IN_CLIENT_IDS: 'io.orbitd.app', APPLE_SIGN_IN_WEB_CLIENT_ID: 'io.orbitd.web', APPLE_SIGN_IN_SIGNUP: 'OPEN' }), {
    clientIds: ['io.orbitd.app'], webClientId: 'io.orbitd.web', signup: true, signingKey: null,
  });
  assert.equal(appleSignInConfig({ APPLE_SIGN_IN_CLIENT_IDS: 'a', APPLE_SIGN_IN_SIGNUP: 'OPEN' })?.signup, true);
  assert.equal(appleSignInConfig({ APPLE_SIGN_IN_CLIENT_IDS: 'a', APPLE_SIGN_IN_TEAM_ID: 'T', APPLE_SIGN_IN_KEY_ID: 'K' })?.signingKey, null);
  const pem = 'PEM';
  assert.deepEqual(
    appleSignInConfig({
      APPLE_SIGN_IN_CLIENT_IDS: 'a', APPLE_SIGN_IN_TEAM_ID: 'T', APPLE_SIGN_IN_KEY_ID: 'K', APPLE_SIGN_IN_KEY: Buffer.from(pem).toString('base64'),
    })?.signingKey,
    { teamId: 'T', keyId: 'K', privateKeyPem: pem },
  );
});

test('the web authorization URL, redirect URI, and first-sign-in user name parser', () => {
  assert.equal(appleRedirectUri({ PUBLIC_ORIGIN: 'https://orbit.example.test///' }), 'https://orbit.example.test/api/auth/apple/callback');
  assert.equal(appleRedirectUri({}), 'http://localhost:2086/api/auth/apple/callback');

  const url = new URL(appleAuthorizationUrl({
    clientId: 'io.orbitd.web',
    redirectUri: 'https://orbit.example.test/api/auth/apple/callback',
    state: 'state-1',
    nonceHash: appleNonceHash(RAW_NONCE),
  }));
  assert.equal(`${url.origin}${url.pathname}`, APPLE_AUTHORIZATION_URL);
  assert.equal(url.searchParams.get('response_type'), 'code id_token');
  assert.equal(url.searchParams.get('response_mode'), 'form_post');
  assert.equal(url.searchParams.get('client_id'), 'io.orbitd.web');
  assert.equal(url.searchParams.get('redirect_uri'), 'https://orbit.example.test/api/auth/apple/callback');
  assert.equal(url.searchParams.get('scope'), 'name email');
  assert.equal(url.searchParams.get('state'), 'state-1');
  assert.equal(url.searchParams.get('nonce'), appleNonceHash(RAW_NONCE));

  assert.equal(parseAppleCallbackName('{"name":{"firstName":" Ada ","lastName":"Lovelace"},"email":"a@icloud.com"}'), 'Ada Lovelace');
  assert.equal(parseAppleCallbackName('{"name":{"firstName":"Ada"}}'), 'Ada');
  assert.equal(parseAppleCallbackName('{"name":{"firstName":" ","lastName":""}}'), undefined);
  assert.equal(parseAppleCallbackName('not-json'), undefined);
  assert.equal(parseAppleCallbackName(undefined), undefined);
});

const ec = generateKeyPairSync('ec', { namedCurve: 'P-256' });
const SIGNING_KEY = { teamId: 'TEAM123456', keyId: 'KEY1234567', privateKeyPem: ec.privateKey.export({ type: 'pkcs8', format: 'pem' }).toString() };

test('the client secret is an ES256 JWT for Apple, from the team, about the app, for five minutes', () => {
  const secret = appleClientSecret(SIGNING_KEY, CLIENT_ID, NOW);
  const [h, p, s] = secret.split('.');
  assert.deepEqual(JSON.parse(Buffer.from(h, 'base64url').toString()), { alg: 'ES256', kid: SIGNING_KEY.keyId });
  assert.deepEqual(JSON.parse(Buffer.from(p, 'base64url').toString()), {
    iss: SIGNING_KEY.teamId, iat: SECONDS, exp: SECONDS + 300, aud: APPLE_ISSUER, sub: CLIENT_ID,
  });
  assert.equal(verify('sha256', Buffer.from(`${h}.${p}`), { key: ec.publicKey, dsaEncoding: 'ieee-p1363' }, Buffer.from(s, 'base64url')), true);
});

test("the client reads Apple's keys once, trades a code for a refresh token, and revokes it", async () => {
  const calls: Array<{ url: string; body: URLSearchParams | null }> = [];
  const jwk = { ...apple.publicKey.export({ format: 'jwk' }), kid: KID, alg: 'RS256', use: 'sig' };
  const fake = (async (url: string | URL, init?: RequestInit) => {
    const body = init?.body instanceof URLSearchParams ? init.body : null;
    calls.push({ url: String(url), body });
    if (String(url) === APPLE_KEYS_URL) return Response.json({ keys: [jwk] });
    if (String(url) === APPLE_TOKEN_URL) return body?.get('code') === 'good-code' ? Response.json({ refresh_token: 'r-1' }) : new Response('', { status: 400 });
    if (String(url) === APPLE_REVOKE_URL) return new Response('', { status: 200 });
    throw new Error(`unexpected ${String(url)}`);
  }) as typeof fetch;
  const client = new AppleSignInClient(fake);

  assert.ok(await client.keyFor(KID, NOW));
  assert.ok(await client.keyFor(KID, NOW + 1000));
  assert.equal(await client.keyFor('other', NOW + 2000), null);
  assert.equal(calls.filter((c) => c.url === APPLE_KEYS_URL).length, 1, 'cached, and an unknown kid is not re-read within the minute');
  assert.equal(await client.keyFor('other', NOW + 61_000), null);
  assert.equal(calls.filter((c) => c.url === APPLE_KEYS_URL).length, 2, 'an unknown kid re-reads after a minute');

  assert.equal(await client.refreshTokenFor('good-code', CLIENT_ID, SIGNING_KEY), 'r-1');
  assert.equal(await client.refreshTokenFor('bad-code', CLIENT_ID, SIGNING_KEY), null);
  const exchange = calls.find((c) => c.url === APPLE_TOKEN_URL)!.body!;
  assert.equal(exchange.get('client_id'), CLIENT_ID);
  assert.equal(exchange.get('grant_type'), 'authorization_code');
  assert.equal(exchange.get('redirect_uri'), null);
  assert.equal(exchange.get('client_secret')?.split('.').length, 3);

  assert.equal(
    await client.refreshTokenFor('good-code', 'io.orbitd.web', SIGNING_KEY, 'https://orbit.example.test/api/auth/apple/callback'),
    'r-1',
  );
  const webExchange = calls.filter((c) => c.url === APPLE_TOKEN_URL).at(-1)!.body!;
  assert.equal(webExchange.get('client_id'), 'io.orbitd.web');
  assert.equal(webExchange.get('redirect_uri'), 'https://orbit.example.test/api/auth/apple/callback');

  assert.equal(await client.revoke('r-1', CLIENT_ID, SIGNING_KEY), true);
  const revoke = calls.find((c) => c.url === APPLE_REVOKE_URL)!.body!;
  assert.equal(revoke.get('token'), 'r-1');
  assert.equal(revoke.get('token_type_hint'), 'refresh_token');
});
