process.env.PROVIDER_SECRET_KEY = 'apple-web-sign-in-spec';
process.env.PUBLIC_ORIGIN = 'https://orbit.example.test';

import assert from 'node:assert/strict';
import { generateKeyPairSync, randomUUID, sign, type KeyObject } from 'node:crypto';
import { test } from 'node:test';

import { Logger, Module, ValidationPipe } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import { JwtModule, JwtService } from '@nestjs/jwt';
import { json, urlencoded } from 'express';

import { generateToken, sha256 } from '../common/crypto.util';
import { PrismaService } from '../prisma/prisma.service';
import { decryptSecret } from '../providers/provider-crypto';
import { renderRawQuery } from '../test-support/prisma-transaction-double';
import { APPLE_BINDING_COOKIE, AppleAuthController } from './apple-auth.controller';
import { APPLE_PENDING_FLOW_CAP, AppleLoginService } from './apple-login.service';
import {
  APPLE_AUTHORIZATION_URL,
  APPLE_ISSUER,
  APPLE_KEYS_URL,
  APPLE_TOKEN_URL,
  AppleSignInClient,
  appleNonceHash,
} from './apple-sign-in';
import { AuthController } from './auth.controller';
import { AuthService } from './auth.service';
import { GoogleAuthController } from './google-auth.controller';
import { GoogleLoginService } from './google-login.service';
import { GoogleOAuthClient, s256 } from './google-oauth.client';
import { PatService } from './pat.service';
import { SignInProvidersService } from './sign-in-providers.service';

/**
 * Web Sign in with Apple over real HTTP (`GET /auth/methods`, `GET /auth/apple/start`,
 * `POST /auth/apple/callback`, `POST /auth/apple/exchange`), using in-memory tables and a fake
 * Apple JWKS + token server: nothing reaches the network.
 */

const logged: string[] = [];
const keep = (message: unknown) => { logged.push(String(message)); };
Logger.overrideLogger({ log: keep, warn: keep, error: keep, debug: keep, verbose: keep });

const NATIVE_CLIENT_ID = 'io.orbitd.app';
const WEB_CLIENT_ID = 'io.orbitd.web';
const CALLBACK_URI = 'https://orbit.example.test/api/auth/apple/callback';
const JWT_SECRET = `apple-web-sign-in-${randomUUID()}`;
const TEAM_ID = 'TEAM123456';
const KEY_ID = 'KEY1234567';

const appleKeys = generateKeyPairSync('rsa', { modulusLength: 2048 });
const strangerKeys = generateKeyPairSync('rsa', { modulusLength: 2048 });
const KID = 'apple-web-kid-1';
const jwk = { ...appleKeys.publicKey.export({ format: 'jwk' }), kid: KID, alg: 'RS256', use: 'sig' };

const ecKey = generateKeyPairSync('ec', { namedCurve: 'P-256' });
const SIGNING_KEY_PEM = ecKey.privateKey.export({ type: 'pkcs8', format: 'pem' }).toString();
const SIGNING_KEY_B64 = Buffer.from(SIGNING_KEY_PEM).toString('base64');

const part = (value: object) => Buffer.from(JSON.stringify(value)).toString('base64url');

function signIdToken(claims: Record<string, unknown>, opts: { key?: KeyObject; kid?: string } = {}): string {
  const input = `${part({ alg: 'RS256', kid: opts.kid ?? KID })}.${part(claims)}`;
  return `${input}.${sign('sha256', Buffer.from(input), opts.key ?? appleKeys.privateKey).toString('base64url')}`;
}

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Row = Record<string, any>;

interface Tables {
  flows: Map<string, Row>;
  identities: Row[];
  users: Row[];
  refreshTokens: Row[];
  activities: Row[];
  emailOutbox: Row[];
  pendingOverride?: number;
}

function matches(row: Row, where: Row): boolean {
  return Object.entries(where).every(([key, expected]) => {
    const actual = row[key];
    if (expected !== null && typeof expected === 'object' && !(expected instanceof Date)) {
      if ('gt' in expected) return actual instanceof Date && actual.getTime() > expected.gt.getTime();
      if ('lt' in expected) return actual instanceof Date && actual.getTime() < expected.lt.getTime();
    }
    return actual === expected;
  });
}

function makePrisma(db: Tables) {
  const client: Row = {
    signInProvider: {
      findUnique: async () => null,
    },
    oAuthLoginFlow: {
      count: async ({ where }: { where: Row }) => {
        if (db.pendingOverride !== undefined) return db.pendingOverride;
        return [...db.flows.values()].filter((row) => matches(row, where)).length;
      },
      create: async ({ data }: { data: Row }) => {
        const row = {
          id: randomUUID(),
          status: 'PENDING',
          claims: null,
          ticketHash: null,
          ticketExpiresAt: null,
          createdAt: new Date(),
          ...data,
        };
        db.flows.set(row.id, row);
        return { ...row };
      },
      findUnique: async ({ where }: { where: { stateHash: string } }) => {
        const row = [...db.flows.values()].find((item) => item.stateHash === where.stateHash);
        return row ? { ...row } : null;
      },
      deleteMany: async ({ where }: { where: Row }) => {
        let count = 0;
        for (const [id, flow] of db.flows) {
          if (matches(flow, where)) {
            db.flows.delete(id);
            count += 1;
          }
        }
        return { count };
      },
      updateMany: async ({ where, data }: { where: Row; data: Row }) => {
        let count = 0;
        for (const flow of db.flows.values()) {
          if (matches(flow, where)) {
            Object.assign(flow, structuredClone(data));
            count += 1;
          }
        }
        return { count };
      },
    },
    $queryRaw: async (...args: unknown[]) => {
      const { text, values } = renderRawQuery(args);
      const normalized = text.replace(/\s+/g, ' ').trim();
      if (normalized.startsWith('SELECT')) {
        const [provider, email] = values as string[];
        return db.users
          .filter((user) => user.email.toLowerCase() === email.toLowerCase())
          .slice(0, 2)
          .map((user) => ({
            id: user.id,
            email: user.email,
            name: user.name,
            linked: db.identities.some((identity) => identity.userId === user.id && identity.provider === provider),
            disabled: user.disabledAt !== null && user.disabledAt !== undefined,
          }));
      }
      if (normalized.startsWith('DELETE FROM "oauth_login_flow"')) {
        const [ticketHash, provider] = values as string[];
        const flow = [...db.flows.values()].find(
          (row) => row.ticketHash === ticketHash && row.provider === provider && row.status === 'AUTHENTICATED',
        );
        if (!flow) return [];
        db.flows.delete(flow.id);
        return [{
          intent: flow.intent,
          clientChallenge: flow.clientChallenge,
          ticketExpiresAt: flow.ticketExpiresAt,
          claims: structuredClone(flow.claims),
          linkUserId: flow.linkUserId ?? null,
        }];
      }
      throw new Error(`unexpected $queryRaw: ${normalized}`);
    },
    user: {
      count: async () => db.users.length,
      create: async ({ data }: { data: Row }) => {
        const user = { id: randomUUID(), disabledAt: null, ...data };
        db.users.push(user);
        return { ...user };
      },
    },
    userIdentity: {
      findUnique: async ({ where, include }: { where: Row; include?: Row }) => {
        const { provider, subject } = where.provider_subject;
        const identity = db.identities.find((row) => row.provider === provider && row.subject === subject);
        if (!identity) return null;
        return { ...identity, ...(include?.user ? { user: { ...db.users.find((u) => u.id === identity.userId) } } : {}) };
      },
      create: async ({ data }: { data: Row }) => {
        const row = { id: randomUUID(), refreshTokenEnc: null, ...data };
        db.identities.push(row);
        return { ...row };
      },
      update: async ({ where, data }: { where: { id: string }; data: Row }) => {
        const identity = db.identities.find((row) => row.id === where.id);
        assert.ok(identity);
        Object.assign(identity, data);
        return { ...identity };
      },
      updateMany: async ({ where, data }: { where: Row; data: Row }) => {
        let count = 0;
        for (const row of db.identities) {
          if (matches(row, where)) {
            Object.assign(row, data);
            count += 1;
          }
        }
        return { count };
      },
    },
    activity: {
      create: async ({ data }: { data: Row }) => {
        db.activities.push({ id: randomUUID(), ...data });
        return data;
      },
    },
    emailSettings: {
      findUnique: async () => null,
    },
    emailOutbox: {
      create: async ({ data }: { data: Row }) => {
        db.emailOutbox.push(data);
        return data;
      },
    },
    refreshToken: {
      create: async ({ data }: { data: Row }) => {
        db.refreshTokens.push({ id: randomUUID(), ...data });
        return data;
      },
    },
    $transaction: async <T>(fn: (tx: Row) => Promise<T>) => fn(client),
  };
  return client;
}

function setAppleEnv(env: Partial<Record<
  'APPLE_SIGN_IN_CLIENT_IDS' | 'APPLE_SIGN_IN_WEB_CLIENT_ID' | 'APPLE_SIGN_IN_SIGNUP'
  | 'APPLE_SIGN_IN_TEAM_ID' | 'APPLE_SIGN_IN_KEY_ID' | 'APPLE_SIGN_IN_KEY' | 'PUBLIC_ORIGIN',
  string | undefined
>>) {
  const keys = [
    'APPLE_SIGN_IN_CLIENT_IDS', 'APPLE_SIGN_IN_WEB_CLIENT_ID', 'APPLE_SIGN_IN_SIGNUP',
    'APPLE_SIGN_IN_TEAM_ID', 'APPLE_SIGN_IN_KEY_ID', 'APPLE_SIGN_IN_KEY', 'PUBLIC_ORIGIN',
  ] as const;
  const saved = Object.fromEntries(keys.map((k) => [k, process.env[k]])) as Record<string, string | undefined>;
  for (const k of keys) {
    if (k in env) {
      const val = env[k];
      if (val === undefined) delete process.env[k];
      else process.env[k] = val;
    }
  }
  return () => {
    for (const k of keys) {
      if (saved[k] === undefined) delete process.env[k];
      else process.env[k] = saved[k];
    }
  };
}

let ipCounter = 10;
const nextIp = () => `198.51.100.${(ipCounter += 1) % 240}`;

async function boot(
  t: { after: (fn: () => Promise<void> | void) => void },
  setup: {
    users?: Row[];
    identities?: Row[];
    env?: Parameters<typeof setAppleEnv>[0];
  } = {},
) {
  const restoreEnv = setAppleEnv({
    APPLE_SIGN_IN_CLIENT_IDS: NATIVE_CLIENT_ID,
    APPLE_SIGN_IN_WEB_CLIENT_ID: WEB_CLIENT_ID,
    APPLE_SIGN_IN_SIGNUP: undefined,
    APPLE_SIGN_IN_TEAM_ID: TEAM_ID,
    APPLE_SIGN_IN_KEY_ID: KEY_ID,
    APPLE_SIGN_IN_KEY: SIGNING_KEY_B64,
    PUBLIC_ORIGIN: 'https://orbit.example.test',
    ...setup.env,
  });
  t.after(restoreEnv);

  const tokenCalls: Array<{ url: string; params: URLSearchParams }> = [];
  const fakeAppleFetch = (async (url: string | URL, init?: RequestInit) => {
    if (String(url) === APPLE_KEYS_URL) return Response.json({ keys: [jwk] });
    if (String(url) === APPLE_TOKEN_URL) {
      const params = init?.body instanceof URLSearchParams ? init.body : new URLSearchParams(String(init?.body ?? ''));
      tokenCalls.push({ url: String(url), params });
      return Response.json({ refresh_token: `apple-refresh-${params.get('code')}` });
    }
    throw new Error(`unexpected fetch to ${String(url)}`);
  }) as typeof fetch;

  const db: Tables = {
    flows: new Map(),
    users: setup.users ? setup.users.map((u) => ({ ...u })) : [],
    identities: setup.identities ? setup.identities.map((i) => ({ ...i })) : [],
    refreshTokens: [],
    activities: [],
    emailOutbox: [],
  };

  @Module({
    imports: [JwtModule.register({ secret: JWT_SECRET, signOptions: { expiresIn: '7d' } })],
    controllers: [AuthController, AppleAuthController, GoogleAuthController],
    providers: [
      AuthService,
      SignInProvidersService,
      AppleLoginService,
      GoogleLoginService,
      { provide: AppleSignInClient, useValue: new AppleSignInClient(fakeAppleFetch) },
      { provide: GoogleOAuthClient, useValue: new GoogleOAuthClient(async () => assert.fail('Google called')) },
      { provide: PatService, useValue: {} },
      { provide: PrismaService, useValue: makePrisma(db) },
    ],
  })
  class AppleWebTestModule {}

  const app = await NestFactory.create(AppleWebTestModule, { bodyParser: false, logger: false, abortOnError: false });
  app.use(json());
  app.use(urlencoded({ extended: true }));
  app.setGlobalPrefix('api');
  app.useGlobalPipes(new ValidationPipe({ whitelist: true, transform: true, forbidNonWhitelisted: false }));
  await app.listen(0, '127.0.0.1');
  const base = await app.getUrl();
  const jwt = app.get(JwtService);
  t.after(() => app.close());

  const ip = nextIp();

  async function call(
    method: string,
    route: string,
    opts: { body?: unknown; form?: Record<string, string>; cookie?: string; ip?: string } = {},
  ) {
    const headers: Record<string, string> = { 'x-forwarded-for': opts.ip ?? ip };
    if (opts.cookie) headers.cookie = opts.cookie;
    let body: string | undefined;
    if (opts.form !== undefined) {
      headers['content-type'] = 'application/x-www-form-urlencoded';
      body = new URLSearchParams(opts.form).toString();
    } else if (opts.body !== undefined) {
      headers['content-type'] = 'application/json';
      body = JSON.stringify(opts.body);
    }
    const response = await fetch(`${base}${route}`, { method, redirect: 'manual', headers, body });
    const text = await response.text();
    let parsed: unknown = null;
    try { parsed = JSON.parse(text); } catch { parsed = null; }
    return {
      status: response.status,
      text,
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      json: parsed as any,
      location: response.headers.get('location'),
      setCookie: response.headers.get('set-cookie'),
    };
  }

  /** Run /start with a fresh verifier and return the Apple authorize URL's state, nonce, and binding cookie. */
  async function startFlow(overrides: { ip?: string } = {}) {
    const verifier = generateToken(32);
    const res = await call('GET', `/api/auth/apple/start?client=web&code_challenge=${s256(verifier)}`, overrides);
    assert.equal(res.status, 302, res.text);
    const authUrl = new URL(res.location!);
    assert.equal(`${authUrl.origin}${authUrl.pathname}`, APPLE_AUTHORIZATION_URL);
    const cookieHeader = res.setCookie ?? '';
    const match = cookieHeader.match(new RegExp(`${APPLE_BINDING_COOKIE}=([^;]+)`));
    assert.ok(match, `missing binding cookie: ${cookieHeader}`);
    return {
      verifier,
      authUrl,
      state: authUrl.searchParams.get('state')!,
      nonceHash: authUrl.searchParams.get('nonce')!,
      cookie: `${APPLE_BINDING_COOKIE}=${match[1]}`,
      rawSetCookie: cookieHeader,
    };
  }

  return { db, call, startFlow, jwt, tokenCalls };
}

test('methods: web Apple is off until APPLE_SIGN_IN_WEB_CLIENT_ID is set, even when iOS Apple is on', async (t) => {
  const { call } = await boot(t, {
    env: { APPLE_SIGN_IN_CLIENT_IDS: NATIVE_CLIENT_ID, APPLE_SIGN_IN_WEB_CLIENT_ID: undefined, APPLE_SIGN_IN_SIGNUP: 'open' },
  });

  const methods = await call('GET', '/api/auth/methods');
  assert.equal(methods.status, 200);
  assert.deepEqual(methods.json, {
    password: true, google: false, googleSignup: false, apple: true, appleWeb: false, appleSignup: true, emailSignup: false, passwordReset: false,
  });

  const start = await call('GET', `/api/auth/apple/start?client=web&code_challenge=${s256(generateToken(32))}`);
  assert.equal(start.status, 302);
  assert.equal(start.location, '/login?apple_error=APPLE_NOT_CONFIGURED');
  assert.equal(start.setCookie, null);

  const exchange = await call('POST', '/api/auth/apple/exchange', { body: { ticket: 't', codeVerifier: generateToken(32) } });
  assert.equal(exchange.status, 404);
  assert.equal(exchange.json.code, 'APPLE_NOT_CONFIGURED');
});

test('start: validates client, challenge, and cap, and sets SameSite=None; Secure cookie on HTTPS', async (t) => {
  const { db, call, startFlow } = await boot(t);

  const badClient = await call('GET', `/api/auth/apple/start?client=native&code_challenge=${s256(generateToken(32))}`);
  assert.equal(badClient.status, 400);

  const badChallenge = await call('GET', '/api/auth/apple/start?client=web&code_challenge=short');
  assert.equal(badChallenge.status, 302);
  assert.equal(badChallenge.location, '/login?apple_error=APPLE_BAD_REQUEST');
  assert.equal(badChallenge.setCookie, null);

  const started = await startFlow();
  assert.equal(started.authUrl.searchParams.get('client_id'), WEB_CLIENT_ID);
  assert.equal(started.authUrl.searchParams.get('redirect_uri'), CALLBACK_URI);
  assert.equal(started.authUrl.searchParams.get('response_type'), 'code id_token');
  assert.equal(started.authUrl.searchParams.get('response_mode'), 'form_post');
  assert.equal(started.authUrl.searchParams.get('scope'), 'name email');
  assert.match(started.rawSetCookie, /HttpOnly; SameSite=None; Secure; Path=\/api\/auth\/apple; Max-Age=600/);

  db.pendingOverride = APPLE_PENDING_FLOW_CAP;
  const busy = await call('GET', `/api/auth/apple/start?client=web&code_challenge=${s256(generateToken(32))}`);
  assert.equal(busy.status, 302);
  assert.equal(busy.location, '/login?apple_error=APPLE_SIGN_IN_BUSY');
});

test('happy path: linked Apple ID (from iPhone) signs in on web, keeping refresh token with redirect_uri', async (t) => {
  const userId = randomUUID();
  const { db, call, startFlow, jwt, tokenCalls } = await boot(t, {
    users: [{ id: userId, email: 'ada@icloud.com', name: 'Ada', role: 'MEMBER', passwordHash: null, disabledAt: null }],
    identities: [{ id: randomUUID(), userId, provider: 'apple', subject: 'apple-sub-1', email: 'ada@icloud.com', refreshTokenEnc: null }],
  });

  const methods = await call('GET', '/api/auth/methods');
  assert.deepEqual(methods.json, {
    password: true, google: false, googleSignup: false, apple: true, appleWeb: true, appleSignup: false, emailSignup: false, passwordReset: false,
  });

  const started = await startFlow();
  const nowSec = Math.floor(Date.now() / 1000);
  const idToken = signIdToken({
    iss: APPLE_ISSUER,
    aud: WEB_CLIENT_ID,
    exp: nowSec + 600,
    iat: nowSec,
    sub: 'apple-sub-1',
    email: 'ada@icloud.com',
    email_verified: 'true',
    is_private_email: 'false',
    nonce: started.nonceHash,
  });

  const cb = await call('POST', '/api/auth/apple/callback', {
    cookie: started.cookie,
    form: { state: started.state, code: 'web-code-1', id_token: idToken },
  });
  assert.equal(cb.status, 303, cb.text);
  assert.match(cb.setCookie ?? '', new RegExp(`${APPLE_BINDING_COOKIE}=;.*Max-Age=0`));
  assert.ok(cb.location?.startsWith('/login?apple_ticket='), `unexpected redirect: ${cb.location}`);
  const ticket = new URL(cb.location!, 'https://orbit.example.test').searchParams.get('apple_ticket')!;

  // Replaying callback after AUTHENTICATED is rejected without destroying the issued ticket.
  const replayCb = await call('POST', '/api/auth/apple/callback', {
    cookie: started.cookie,
    form: { state: started.state, code: 'web-code-1', id_token: idToken },
  });
  assert.equal(replayCb.status, 303);
  assert.equal(replayCb.location, '/login?apple_error=APPLE_FLOW_EXPIRED');

  // An Apple ticket cannot be exchanged through Google's exchange endpoint.
  const cross = await call('POST', '/api/auth/google/exchange', {
    body: { ticket, codeVerifier: started.verifier },
  });
  assert.equal(cross.status, 403); // Google is off (and even if on, provider='google' excludes it)

  // Exchange with the tab's PKCE verifier signs in as Ada.
  const exchanged = await call('POST', '/api/auth/apple/exchange', {
    body: { ticket, codeVerifier: started.verifier },
  });
  assert.equal(exchanged.status, 201, exchanged.text);
  const decoded = await jwt.verifyAsync(exchanged.json.accessToken);
  assert.equal(decoded.sub, userId);
  assert.equal(decoded.email, 'ada@icloud.com');
  assert.equal(db.flows.size, 0, 'ticket flow deleted on exchange');

  // Refresh token was traded with redirect_uri and sealed on the identity for account-deletion revocation.
  assert.equal(tokenCalls.length, 1);
  assert.equal(tokenCalls[0].params.get('client_id'), WEB_CLIENT_ID);
  assert.equal(tokenCalls[0].params.get('code'), 'web-code-1');
  assert.equal(tokenCalls[0].params.get('redirect_uri'), CALLBACK_URI);
  assert.deepEqual(
    JSON.parse(decryptSecret(db.identities[0].refreshTokenEnc)),
    { clientId: WEB_CLIENT_ID, refreshToken: 'apple-refresh-web-code-1' },
  );

  // Presenting the same ticket a second time is refused.
  const second = await call('POST', '/api/auth/apple/exchange', {
    body: { ticket, codeVerifier: started.verifier },
  });
  assert.equal(second.status, 400);
  assert.equal(second.json.code, 'APPLE_FLOW_MISMATCH');
});

test('open signup uses first-sign-in user name from Apple form_post and creates member account', async (t) => {
  const { db, call, startFlow } = await boot(t, {
    users: [{ id: randomUUID(), email: 'admin@example.test', name: 'Admin', role: 'ADMIN', passwordHash: 'hash', disabledAt: null }],
    env: { APPLE_SIGN_IN_SIGNUP: 'open' },
  });

  const started = await startFlow();
  const nowSec = Math.floor(Date.now() / 1000);
  const idToken = signIdToken({
    iss: APPLE_ISSUER,
    aud: WEB_CLIENT_ID,
    exp: nowSec + 600,
    iat: nowSec,
    sub: 'apple-new-1',
    email: 'relay123@privaterelay.appleid.com',
    email_verified: true,
    is_private_email: true,
    nonce: started.nonceHash,
  });

  const cb = await call('POST', '/api/auth/apple/callback', {
    cookie: started.cookie,
    form: {
      state: started.state,
      code: 'signup-code',
      id_token: idToken,
      user: JSON.stringify({ name: { firstName: 'Grace', lastName: 'Hopper' }, email: 'relay123@privaterelay.appleid.com' }),
    },
  });
  assert.equal(cb.status, 303);
  const ticket = new URL(cb.location!, 'https://orbit.example.test').searchParams.get('apple_ticket')!;

  const exchanged = await call('POST', '/api/auth/apple/exchange', {
    body: { ticket, codeVerifier: started.verifier },
  });
  assert.equal(exchanged.status, 201, exchanged.text);
  assert.equal(exchanged.json.user.name, 'Grace Hopper');
  assert.equal(exchanged.json.user.email, 'relay123@privaterelay.appleid.com');
  assert.equal(db.identities.length, 1);
  assert.equal(db.identities[0].subject, 'apple-new-1');
  assert.equal(db.activities[0].payload.method, 'SIGNUP');
});

test('callback refusals: missing cookie, user cancelled, bad token signature/aud/nonce burn flow and redirect with error', async (t) => {
  const { db, call, startFlow } = await boot(t);
  const nowSec = Math.floor(Date.now() / 1000);

  // Missing binding cookie -> APPLE_FLOW_EXPIRED and flow burned.
  const noCookie = await startFlow();
  const r1 = await call('POST', '/api/auth/apple/callback', {
    form: { state: noCookie.state, id_token: 'anything' },
  });
  assert.equal(r1.status, 303);
  assert.equal(r1.location, '/login?apple_error=APPLE_FLOW_EXPIRED');
  assert.equal(db.flows.size, 0);

  // User cancelled at Apple -> APPLE_CANCELLED.
  const cancelled = await startFlow();
  const r2 = await call('POST', '/api/auth/apple/callback', {
    cookie: cancelled.cookie,
    form: { state: cancelled.state, error: 'user_cancelled_authorize' },
  });
  assert.equal(r2.status, 303);
  assert.equal(r2.location, '/login?apple_error=APPLE_CANCELLED');
  assert.equal(db.flows.size, 0);

  // Bad signature -> APPLE_SIGN_IN_FAILED.
  const badSig = await startFlow();
  const r3 = await call('POST', '/api/auth/apple/callback', {
    cookie: badSig.cookie,
    form: {
      state: badSig.state,
      id_token: signIdToken(
        { iss: APPLE_ISSUER, aud: WEB_CLIENT_ID, exp: nowSec + 600, sub: 's', email: 'a@icloud.com', email_verified: true, nonce: badSig.nonceHash },
        { key: strangerKeys.privateKey },
      ),
    },
  });
  assert.equal(r3.status, 303);
  assert.equal(r3.location, '/login?apple_error=APPLE_SIGN_IN_FAILED');
  assert.equal(db.flows.size, 0);

  // Token issued for iOS bundle ID instead of web Services ID -> APPLE_SIGN_IN_FAILED.
  const wrongAud = await startFlow();
  const r4 = await call('POST', '/api/auth/apple/callback', {
    cookie: wrongAud.cookie,
    form: {
      state: wrongAud.state,
      id_token: signIdToken({
        iss: APPLE_ISSUER, aud: NATIVE_CLIENT_ID, exp: nowSec + 600, sub: 's', email: 'a@icloud.com', email_verified: true, nonce: wrongAud.nonceHash,
      }),
    },
  });
  assert.equal(r4.status, 303);
  assert.equal(r4.location, '/login?apple_error=APPLE_SIGN_IN_FAILED');

  // Wrong nonce -> APPLE_SIGN_IN_FAILED.
  const wrongNonce = await startFlow();
  const r5 = await call('POST', '/api/auth/apple/callback', {
    cookie: wrongNonce.cookie,
    form: {
      state: wrongNonce.state,
      id_token: signIdToken({
        iss: APPLE_ISSUER, aud: WEB_CLIENT_ID, exp: nowSec + 600, sub: 's', email: 'a@icloud.com', email_verified: true, nonce: appleNonceHash('other'),
      }),
    },
  });
  assert.equal(r5.status, 303);
  assert.equal(r5.location, '/login?apple_error=APPLE_SIGN_IN_FAILED');
});

test('exchange refusals: wrong verifier burns ticket; unlinked unknown Apple ID refused APPLE_ACCOUNT_NOT_FOUND when signup closed', async (t) => {
  const { db, call, startFlow } = await boot(t, {
    users: [{ id: randomUUID(), email: 'admin@example.test', name: 'Admin', role: 'ADMIN', passwordHash: 'hash', disabledAt: null }],
  });
  const nowSec = Math.floor(Date.now() / 1000);

  // Wrong verifier burns the ticket.
  const s1 = await startFlow();
  const cb1 = await call('POST', '/api/auth/apple/callback', {
    cookie: s1.cookie,
    form: {
      state: s1.state,
      id_token: signIdToken({
        iss: APPLE_ISSUER, aud: WEB_CLIENT_ID, exp: nowSec + 600, sub: 'sub-x', email: 'x@icloud.com', email_verified: true, nonce: s1.nonceHash,
      }),
    },
  });
  const t1 = new URL(cb1.location!, 'https://orbit.example.test').searchParams.get('apple_ticket')!;
  const bad = await call('POST', '/api/auth/apple/exchange', { body: { ticket: t1, codeVerifier: generateToken(32) } });
  assert.equal(bad.status, 400);
  assert.equal(bad.json.code, 'APPLE_FLOW_MISMATCH');
  assert.equal(db.flows.size, 0, 'ticket spent even when verifier did not match');

  // Signup closed -> APPLE_ACCOUNT_NOT_FOUND.
  const s2 = await startFlow();
  const cb2 = await call('POST', '/api/auth/apple/callback', {
    cookie: s2.cookie,
    form: {
      state: s2.state,
      id_token: signIdToken({
        iss: APPLE_ISSUER, aud: WEB_CLIENT_ID, exp: nowSec + 600, sub: 'sub-y', email: 'y@icloud.com', email_verified: true, nonce: s2.nonceHash,
      }),
    },
  });
  const t2 = new URL(cb2.location!, 'https://orbit.example.test').searchParams.get('apple_ticket')!;
  const closed = await call('POST', '/api/auth/apple/exchange', { body: { ticket: t2, codeVerifier: s2.verifier } });
  assert.equal(closed.status, 403);
  assert.equal(closed.json.code, 'APPLE_ACCOUNT_NOT_FOUND');

  // Expired ticket -> APPLE_FLOW_MISMATCH.
  const s3 = await startFlow();
  const cb3 = await call('POST', '/api/auth/apple/callback', {
    cookie: s3.cookie,
    form: {
      state: s3.state,
      id_token: signIdToken({
        iss: APPLE_ISSUER, aud: WEB_CLIENT_ID, exp: nowSec + 600, sub: 'sub-z', email: 'z@icloud.com', email_verified: true, nonce: s3.nonceHash,
      }),
    },
  });
  const t3 = new URL(cb3.location!, 'https://orbit.example.test').searchParams.get('apple_ticket')!;
  for (const flow of db.flows.values()) {
    if (flow.ticketHash === sha256(t3)) flow.ticketExpiresAt = new Date(Date.now() - 1_000);
  }
  const late = await call('POST', '/api/auth/apple/exchange', { body: { ticket: t3, codeVerifier: s3.verifier } });
  assert.equal(late.status, 400);
  assert.equal(late.json.code, 'APPLE_FLOW_MISMATCH');
});
