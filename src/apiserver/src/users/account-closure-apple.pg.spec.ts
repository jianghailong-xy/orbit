/**
 * Deleting one's own account (users/account-closure.ts) and Sign in with Apple (auth/apple-sign-in.ts,
 * auth/apple-login.service.ts) on a real PostgreSQL that `scripts/run-pg-spec.sh` migrates from empty:
 *
 *   bash scripts/run-pg-spec.sh src/apiserver/src/users/account-closure-apple.pg.spec.ts
 *
 *   (1) 1913 added user.closed_at and user_identity.refresh_token_enc, both NULL with no default, and
 *       let user_identity_provider_chk admit 'apple';
 *   (2) POST /auth/apple, with Apple's keys and endpoints faked in process: refused 404 while it is not
 *       configured; a token that fails a check is 401 APPLE_SIGN_IN_FAILED; a verified Apple ID links
 *       to the account its authoritative email names and signs in, and keeps Apple's refresh token
 *       sealed; a non-authoritative email is refused; an unknown one is refused unless signup is open,
 *       which opens an account with the name the app sent;
 *   (3) closing an account: refused for the last enabled administrator; otherwise one transaction
 *       disables and stamps it, removes its credentials and identities, replaces its email, name and
 *       password, writes the Activity row, and revokes its Apple token at Apple after the commit. The
 *       password login and the refresh token stop working; the Apple ID no longer reaches it; a second
 *       close is the same answer.
 *
 * Not destructive: every row belongs to users this run creates.
 */
process.env.PROVIDER_SECRET_KEY = `account-closure-apple-${Math.random()}`;

import assert from 'node:assert/strict';
import { generateKeyPairSync, randomUUID, sign } from 'node:crypto';
import { test } from 'node:test';

import { type INestApplication, Module, ValidationPipe } from '@nestjs/common';
import { HttpAdapterHost, NestFactory } from '@nestjs/core';
import { JwtService } from '@nestjs/jwt';
import { toUuid } from '@orbit/shared';
import { Client } from 'pg';

import { AppleAuthController } from '../auth/apple-auth.controller';
import { AppleLoginService } from '../auth/apple-login.service';
import { APPLE_ISSUER, APPLE_KEYS_URL, APPLE_REVOKE_URL, APPLE_TOKEN_URL, AppleSignInClient, appleNonceHash } from '../auth/apple-sign-in';
import { AuthController } from '../auth/auth.controller';
import { AuthService } from '../auth/auth.service';
import { PatService } from '../auth/pat.service';
import { SignInProvidersService } from '../auth/sign-in-providers.service';
import { hashPassword } from '../common/crypto.util';
import { PublicIdExceptionFilter } from '../common/public-id.filter';
import { publicIdHeaders } from '../common/public-id-headers';
import { PublicIdInterceptor } from '../common/public-id.interceptor';
import { TransientDbConflictFilter } from '../common/transient-db-conflict.filter';
import { PrismaService } from '../prisma/prisma.service';
import { assertCoordinatorPgUrlIsIsolated, verifyCoordinatorPgIdentity } from '../projects/coordinator-pg-test-safety';
import { countingPrismaClientFor } from '../test-support/counting-prisma-client';
import { assertOnePersonalAccountPerUser } from '../test-support/personal-accounts';
import { ACCOUNT_CLOSED_ACTIVITY, AccountClosure, CLOSED_ACCOUNT_NAME, closedAccountEmail } from './account-closure';

const URL_ = process.env.COORDINATOR_PG_URL;
const RUN = randomUUID().slice(0, 8);
const CLIENT_ID = 'io.orbitd.app';
const KID = `kid-${RUN}`;
const apple = generateKeyPairSync('rsa', { modulusLength: 2048 });
const ec = generateKeyPairSync('ec', { namedCurve: 'P-256' });

const part = (value: object) => Buffer.from(JSON.stringify(value)).toString('base64url');
function identityToken(claims: Record<string, unknown>): string {
  const input = `${part({ alg: 'RS256', kid: KID })}.${part({
    iss: APPLE_ISSUER, aud: CLIENT_ID, exp: Math.floor(Date.now() / 1000) + 600, iat: Math.floor(Date.now() / 1000), ...claims,
  })}`;
  return `${input}.${sign('sha256', Buffer.from(input), apple.privateKey).toString('base64url')}`;
}

/** What Apple's endpoints were asked, in order. */
const appleCalls: Array<{ url: string; body: URLSearchParams | null }> = [];
const fakeApple = (async (url: string | URL, init?: RequestInit) => {
  const body = init?.body instanceof URLSearchParams ? init.body : null;
  appleCalls.push({ url: String(url), body });
  if (String(url) === APPLE_KEYS_URL) {
    return Response.json({ keys: [{ ...apple.publicKey.export({ format: 'jwk' }), kid: KID, alg: 'RS256', use: 'sig' }] });
  }
  if (String(url) === APPLE_TOKEN_URL) return Response.json({ refresh_token: `apple-refresh-${body?.get('code')}` });
  if (String(url) === APPLE_REVOKE_URL) return new Response('', { status: 200 });
  throw new Error(`unexpected ${String(url)}`);
}) as typeof fetch;

function configure(signup: boolean | null) {
  for (const key of ['APPLE_SIGN_IN_CLIENT_IDS', 'APPLE_SIGN_IN_SIGNUP', 'APPLE_SIGN_IN_TEAM_ID', 'APPLE_SIGN_IN_KEY_ID', 'APPLE_SIGN_IN_KEY']) {
    delete process.env[key];
  }
  if (signup === null) return;
  process.env.APPLE_SIGN_IN_CLIENT_IDS = CLIENT_ID;
  process.env.APPLE_SIGN_IN_SIGNUP = signup ? 'open' : '';
  process.env.APPLE_SIGN_IN_TEAM_ID = 'TEAM123456';
  process.env.APPLE_SIGN_IN_KEY_ID = 'KEY1234567';
  process.env.APPLE_SIGN_IN_KEY = Buffer.from(ec.privateKey.export({ type: 'pkcs8', format: 'pem' }).toString()).toString('base64');
}

test('account closure and Sign in with Apple on PostgreSQL', { skip: !URL_, concurrency: 1, timeout: 300_000 }, async (t) => {
  const url = URL_!;
  assertCoordinatorPgUrlIsIsolated(url);
  const sql = new Client({ connectionString: url, connectionTimeoutMillis: 5_000 });
  await sql.connect();
  const { prisma: db } = countingPrismaClientFor(url);
  let app: INestApplication | undefined;
  t.after(async () => {
    configure(null);
    await app?.close();
    await db.$disconnect().catch(() => undefined);
    await sql.end().catch(() => undefined);
  });
  await verifyCoordinatorPgIdentity(sql);
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const rows = async (query: string, values: unknown[] = []): Promise<any[]> => (await sql.query(query, values)).rows;

  await t.test('(1) 1913 added user.closed_at and user_identity.refresh_token_enc, NULL, with no default', async () => {
    assert.deepEqual(
      await rows(`SELECT finished_at IS NOT NULL AS done FROM _prisma_migrations WHERE migration_name = '1913_account_closure_apple_sign_in'`),
      [{ done: true }],
    );
    assert.deepEqual(
      await rows(`SELECT table_name, column_name, udt_name, is_nullable, column_default FROM information_schema.columns
        WHERE table_schema = current_schema() AND ((table_name = 'user' AND column_name = 'closed_at')
          OR (table_name = 'user_identity' AND column_name = 'refresh_token_enc')) ORDER BY table_name`),
      [
        { table_name: 'user', column_name: 'closed_at', udt_name: 'timestamp', is_nullable: 'YES', column_default: null },
        { table_name: 'user_identity', column_name: 'refresh_token_enc', udt_name: 'text', is_nullable: 'YES', column_default: null },
      ],
    );
    // …and widened user_identity_provider_chk to admit 'apple' beside 'google', and nothing else.
    assert.deepEqual(
      await rows(`SELECT pg_get_constraintdef(oid) AS def FROM pg_constraint WHERE conname = 'user_identity_provider_chk'`),
      [{ def: "CHECK ((provider = ANY (ARRAY['google'::text, 'apple'::text])))" }],
    );
  });

  const closure = new AccountClosure(db as never, undefined, new AppleSignInClient(fakeApple));

  @Module({
    controllers: [AuthController, AppleAuthController],
    providers: [
      AuthService,
      PatService,
      SignInProvidersService,
      AppleLoginService,
      { provide: AppleSignInClient, useValue: new AppleSignInClient(fakeApple) },
      { provide: JwtService, useValue: new JwtService({ secret: `closure-${RUN}`, signOptions: { expiresIn: '7d' } }) },
      { provide: PrismaService, useValue: db },
    ],
  })
  class Harness {}
  app = await NestFactory.create(Harness, { logger: false, abortOnError: false });
  app.use(publicIdHeaders);
  app.setGlobalPrefix('api');
  app.useGlobalPipes(new ValidationPipe({ whitelist: true, transform: true, forbidNonWhitelisted: false }));
  app.useGlobalInterceptors(new PublicIdInterceptor());
  const httpAdapter = app.get(HttpAdapterHost).httpAdapter;
  app.useGlobalFilters(new TransientDbConflictFilter(new PublicIdExceptionFilter(httpAdapter), httpAdapter));
  await app.listen(0, '127.0.0.1');
  const base = await app.getUrl();
  let address = 0;
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const call = async (route: string, body: unknown): Promise<{ status: number; json: any; text: string }> => {
    const response = await fetch(`${base}${route}`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-real-ip': `198.51.100.${(address += 1) % 250}` },
      body: JSON.stringify(body),
    });
    const text = await response.text();
    return { status: response.status, text, json: text ? JSON.parse(text) : null };
  };
  const signInWithApple = (claims: Record<string, unknown>, extra: Record<string, unknown> = {}) => {
    const nonce = `nonce-${randomUUID()}`;
    return call('/api/auth/apple', { identityToken: identityToken({ nonce: appleNonceHash(nonce), ...claims }), nonce, ...extra });
  };

  // Accounts this run makes: an administrator (so the server has its first) and Ada, a member with a password.
  const admin = { id: randomUUID(), email: `admin-${RUN}@example.test` };
  const ada = { id: randomUUID(), email: `ada-${RUN}@icloud.com`, password: `pw-${RUN}` };
  const gmail = { id: randomUUID(), email: `grace-${RUN}@gmail.com` };
  await sql.query(`INSERT INTO "user" (id, email, name, password_hash, role) VALUES ($1, $2, 'Admin', NULL, 'ADMIN')`, [admin.id, admin.email]);
  await sql.query(`INSERT INTO "user" (id, email, name, password_hash) VALUES ($1, $2, 'Ada', $3)`, [ada.id, ada.email, hashPassword(ada.password)]);
  await sql.query(`INSERT INTO "user" (id, email, name, password_hash) VALUES ($1, $2, 'Grace', NULL)`, [gmail.id, gmail.email]);
  const adaSub = `001.${RUN}.ada`;

  await t.test('(2) POST /auth/apple', async () => {
    configure(null);
    const off = await signInWithApple({ sub: adaSub, email: ada.email, email_verified: true });
    assert.equal(off.status, 404, off.text);
    assert.equal(off.json.code, 'APPLE_NOT_CONFIGURED');

    configure(false);
    const nonce = 'right-nonce';
    const badNonce = await call('/api/auth/apple', {
      identityToken: identityToken({ sub: adaSub, email: ada.email, email_verified: true, nonce: appleNonceHash('another') }), nonce,
    });
    assert.equal(badNonce.status, 401, badNonce.text);
    assert.equal(badNonce.json.code, 'APPLE_SIGN_IN_FAILED');

    const first = await signInWithApple({ sub: adaSub, email: ada.email, email_verified: 'true' }, { authorizationCode: 'code-1' });
    assert.equal(first.status, 201, first.text);
    assert.equal(toUuid(first.json.user.id), ada.id);
    assert.ok(first.json.accessToken && first.json.refreshToken);
    const [identity] = await rows(`SELECT user_id, provider, email, refresh_token_enc FROM user_identity WHERE subject = $1`, [adaSub]);
    assert.equal(identity.user_id, ada.id);
    assert.equal(identity.provider, 'apple');
    assert.ok(identity.refresh_token_enc, 'the refresh token is kept');
    assert.ok(!identity.refresh_token_enc.includes('apple-refresh-code-1'), 'sealed, not in the clear');
    assert.equal((await rows(`SELECT 1 FROM activity WHERE actor_id = $1 AND type = 'identity.linked' AND payload->>'provider' = 'apple'`, [ada.id])).length, 1);

    const again = await signInWithApple({ sub: adaSub, email: ada.email, email_verified: true });
    assert.equal(again.status, 201, again.text);
    assert.equal(toUuid(again.json.user.id), ada.id);

    const notAuthoritative = await signInWithApple({ sub: `001.${RUN}.grace`, email: gmail.email, email_verified: true });
    assert.equal(notAuthoritative.status, 403, notAuthoritative.text);
    assert.equal(notAuthoritative.json.code, 'APPLE_EMAIL_NOT_AUTHORITATIVE');

    const newcomer = { sub: `001.${RUN}.new`, email: `new-${RUN}@privaterelay.appleid.com`, email_verified: true, is_private_email: true };
    const closedDoor = await signInWithApple(newcomer);
    assert.equal(closedDoor.status, 403, closedDoor.text);
    assert.equal(closedDoor.json.code, 'APPLE_ACCOUNT_NOT_FOUND');
    configure(true);
    const opened = await signInWithApple(newcomer, { name: 'Lin Newcomer' });
    assert.equal(opened.status, 201, opened.text);
    const [account] = await rows(`SELECT name, password_hash, role FROM "user" WHERE id = $1`, [toUuid(opened.json.user.id)]);
    assert.deepEqual(account, { name: 'Lin Newcomer', password_hash: null, role: 'MEMBER' });
    await assertOnePersonalAccountPerUser(sql, 'an Apple sign-up');
  });

  await t.test('(3) closing an account', async () => {
    await assert.rejects(closure.close(admin.id), (error: { response?: { code?: string } }) => error.response?.code === 'ACCOUNT_LAST_ADMIN');
    assert.equal((await rows(`SELECT closed_at FROM "user" WHERE id = $1`, [admin.id]))[0].closed_at, null, 'nothing written');

    const login = await call('/api/auth/login', { email: ada.email, password: ada.password });
    assert.equal(login.status, 201, login.text);
    await sql.query(`INSERT INTO device_token (id, user_id, token, platform, bundle_id, updated_at) VALUES (gen_random_uuid(), $1, $2, 'ios', $3, now())`, [ada.id, `tok-${RUN}`, CLIENT_ID]);
    appleCalls.length = 0;

    const answer = await closure.close(ada.id);
    assert.equal(answer.closed, true);
    const purgeBy = Date.parse(answer.purgeBy);
    assert.ok(Math.abs(purgeBy - (Date.now() + 30 * 86_400_000)) < 60_000, answer.purgeBy);

    const [user] = await rows(`SELECT email, name, password_hash, preferences, disabled_at IS NOT NULL AS disabled, closed_at IS NOT NULL AS closed FROM "user" WHERE id = $1`, [ada.id]);
    assert.deepEqual(user, { email: closedAccountEmail(ada.id), name: CLOSED_ACCOUNT_NAME, password_hash: null, preferences: {}, disabled: true, closed: true });
    await assertOnePersonalAccountPerUser(sql, 'closing one, which takes the name off the account too');
    for (const [table, column] of [['refresh_token', 'user_id'], ['user_identity', 'user_id'], ['device_token', 'user_id'], ['personal_access_token', 'owner_id']]) {
      assert.deepEqual(await rows(`SELECT 1 FROM ${table} WHERE ${column} = $1`, [ada.id]), [], table);
    }
    assert.equal((await rows(`SELECT 1 FROM activity WHERE actor_id = $1 AND type = $2`, [ada.id, ACCOUNT_CLOSED_ACTIVITY])).length, 1);

    const revoked = appleCalls.filter((c) => c.url === APPLE_REVOKE_URL);
    assert.equal(revoked.length, 1, 'the Apple token is revoked at Apple');
    assert.equal(revoked[0].body?.get('token'), 'apple-refresh-code-1');

    const loginAfter = await call('/api/auth/login', { email: ada.email, password: ada.password });
    assert.equal(loginAfter.status, 401, loginAfter.text);
    const refreshAfter = await call('/api/auth/refresh', { refreshToken: login.json.refreshToken });
    assert.equal(refreshAfter.status, 401, refreshAfter.text);

    configure(false);
    const appleAfter = await signInWithApple({ sub: adaSub, email: ada.email, email_verified: true });
    assert.equal(appleAfter.status, 403, appleAfter.text);
    assert.equal(appleAfter.json.code, 'APPLE_ACCOUNT_NOT_FOUND', 'the closed account is out of reach');

    appleCalls.length = 0;
    const second = await closure.close(ada.id);
    assert.equal(second.closed, true);
    assert.equal(appleCalls.length, 0, 'a second close does nothing more');
    assert.equal((await rows(`SELECT 1 FROM activity WHERE actor_id = $1 AND type = $2`, [ada.id, ACCOUNT_CLOSED_ACTIVITY])).length, 1);
  });
});
