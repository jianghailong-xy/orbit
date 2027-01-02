import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { test } from 'node:test';

import { toUuid } from '@orbit/shared';
import { Client } from 'pg';

import { RESEND_API_URL_ENV } from '../email/resend.client';
import {
  assertCoordinatorPgUrlIsIsolated,
  verifyCoordinatorPgIdentity,
} from '../projects/coordinator-pg-test-safety';
import { call, startApiserver, type Apiserver } from './pat-test-apiserver';

const URL_ = process.env.COORDINATOR_PG_URL;
process.env.PROVIDER_SECRET_KEY = `email-auth-pg-${randomUUID()}`;
const ORIGIN = 'https://orbit.example.test';
const RUN = randomUUID().slice(0, 8);

interface ReceivedEmail {
  to: string[];
  subject: string;
  html: string;
  text: string;
}

function extractCode(mail: ReceivedEmail): string {
  const m = /\b(\d{6})\b/.exec(mail.subject) ?? /\b(\d{6})\b/.exec(mail.text);
  assert.ok(m, `expected 6-digit code in ${mail.subject}`);
  return m[1];
}

test(
  'Email sign-up and password reset against PostgreSQL: migration 2549 constraints, Resend OTP delivery, personal account trigger, welcome email outbox, and refresh revocation',
  { skip: !URL_, concurrency: 1, timeout: 300_000 },
  async (t) => {
    const url = URL_!;
    assertCoordinatorPgUrlIsIsolated(url);
    const sql = new Client({ connectionString: url, connectionTimeoutMillis: 5_000 });
    await sql.connect();

    const received: ReceivedEmail[] = [];
    const resendServer: Server = createServer((req, res) => {
      const chunks: Buffer[] = [];
      req.on('data', (c: Buffer) => chunks.push(c));
      req.on('end', () => {
        received.push(JSON.parse(Buffer.concat(chunks).toString('utf8')) as ReceivedEmail);
        res.writeHead(200, { 'content-type': 'application/json' });
        res.end(JSON.stringify({ id: `re_${randomUUID()}` }));
      });
    });
    await new Promise<void>((resolve) => resendServer.listen(0, '127.0.0.1', resolve));
    const resendUrl = `http://127.0.0.1:${(resendServer.address() as AddressInfo).port}/emails`;

    let server: Apiserver | undefined;
    t.after(async () => {
      await server?.stop();
      await new Promise<void>((resolve) => resendServer.close(() => resolve()));
      await sql.end().catch(() => undefined);
    });
    await verifyCoordinatorPgIdentity(sql);

    // 1. Verify migration 2549 constraints on PostgreSQL.
    await t.test('schema constraints on email_verification_code and sign_in_provider', async () => {
      const checkInsert = async (query: string, params: unknown[]) => {
        await sql.query('BEGIN');
        try {
          await sql.query(query, params);
          return 'ACCEPTED';
        } catch (err) {
          const e = err as { code?: string; constraint?: string };
          return `${e.code} ${e.constraint}`;
        } finally {
          await sql.query('ROLLBACK');
        }
      };

      assert.equal(
        await checkInsert(
          `INSERT INTO sign_in_provider (provider, client_id, client_secret_enc, signup_policy, updated_at) VALUES ($1, '', '', 'OPEN', now())`,
          ['email'],
        ),
        'ACCEPTED',
      );
      assert.equal(
        await checkInsert(
          `INSERT INTO sign_in_provider (provider, client_id, client_secret_enc, signup_policy, updated_at) VALUES ($1, '', '', 'OPEN', now())`,
          ['github'],
        ),
        '23514 sign_in_provider_provider_chk',
      );
      assert.equal(
        await checkInsert(
          `INSERT INTO email_verification_code (id, purpose, email_lower, email, code_hash, expires_at) VALUES ($1, $2, 'a@b.c', 'a@b.c', 'h', now() + interval '10 minutes')`,
          [randomUUID(), 'MAGIC'],
        ),
        '23514 email_verification_code_purpose_chk',
      );
    });

    // 2. Boot the real production apiserver pointed at fake Resend.
    server = await startApiserver(url, `email-auth-jwt-${randomUUID()}`, {
      PROVIDER_SECRET_KEY: process.env.PROVIDER_SECRET_KEY,
      PUBLIC_ORIGIN: ORIGIN,
      [RESEND_API_URL_ENV]: resendUrl,
    });

    // 3. Bootstrap first admin, configure Admin → Email and Admin → Sign-in (email).
    const adminEmail = `admin-${RUN}@email-auth.invalid`;
    const boot = await call(server, 'POST', '/api/auth/bootstrap', undefined, {
      email: adminEmail,
      name: 'Root Admin',
      password: `pw-${RUN}-admin`,
    });
    assert.equal(boot.status, 201, boot.text);
    const adminToken = boot.json.accessToken as string;

    const emailCfg = await call(server, 'PUT', '/api/admin/email', adminToken, {
      enabled: true,
      apiKey: `re_key_${RUN}`,
      fromAddress: 'Orbit <noreply@orbit.example.test>',
      replyTo: '',
      welcomeEnabled: true,
    });
    assert.equal(emailCfg.status, 200, emailCfg.text);

    const signInCfg = await call(server, 'PUT', '/api/admin/sign-in/email', adminToken, {
      allowSignup: true,
    });
    assert.equal(signInCfg.status, 200, signInCfg.text);
    assert.deepEqual(signInCfg.json, { allowSignup: true, emailChannelOn: true });

    const methods = await call(server, 'GET', '/api/auth/methods');
    assert.equal(methods.status, 200);
    assert.equal(methods.json.emailSignup, true);
    assert.equal(methods.json.passwordReset, true);

    // 4. Self-service email sign-up end-to-end (with uppercase input normalized to lowercase).
    const signupEmail = `ada-${RUN}@email-auth.invalid`;
    const sendSignup = await call(server, 'POST', '/api/auth/signup/send-code', undefined, {
      email: `Ada-${RUN}@Email-Auth.Invalid`,
    });
    assert.equal(sendSignup.status, 201, sendSignup.text);
    assert.equal(received.length, 1);
    const signupCode = extractCode(received[0]);

    const verified = await call(server, 'POST', '/api/auth/signup/verify', undefined, {
      email: `Ada-${RUN}@Email-Auth.Invalid`,
      code: signupCode,
      password: 'ada-initial-password',
      name: 'Ada Lovelace',
    });
    assert.equal(verified.status, 201, verified.text);
    assert.equal(verified.json.user.email, signupEmail);
    const adaUuid = toUuid(verified.json.user.id);
    const initialRefresh = verified.json.refreshToken as string;

    // Both lowercase and uppercase login succeed against the newly registered account.
    const mixedCaseLogin = await call(server, 'POST', '/api/auth/login', undefined, {
      email: `ADA-${RUN}@email-auth.invalid`,
      password: 'ada-initial-password',
    });
    assert.equal(mixedCaseLogin.status, 201, mixedCaseLogin.text);

    // Concurrent wrong-code burst on PostgreSQL: 8 parallel wrong guesses serialize under FOR UPDATE and stop at 5.
    const burstEmail = `burst-${RUN}@email-auth.invalid`;
    const burstSend = await call(server, 'POST', '/api/auth/signup/send-code', undefined, { email: burstEmail });
    assert.equal(burstSend.status, 201, burstSend.text);
    const burstMail = received.find((m) => m.to.includes(burstEmail))!;
    const burstCode = extractCode(burstMail);
    const wrongBurstCode = burstCode === '000000' ? '111111' : '000000';
    const burstResults = await Promise.all(
      Array.from({ length: 8 }, () =>
        call(server!, 'POST', '/api/auth/signup/verify', undefined, {
          email: burstEmail,
          code: wrongBurstCode,
          password: 'burst-password-123',
        }),
      ),
    );
    assert.ok(burstResults.every((r) => r.status === 400));
    const attemptsInPg = await sql.query(`SELECT attempts FROM email_verification_code WHERE email_lower = $1`, [burstEmail]);
    assert.equal(attemptsInPg.rows[0].attempts, 5);
    const rightAfterBurst = await call(server, 'POST', '/api/auth/signup/verify', undefined, {
      email: burstEmail,
      code: burstCode,
      password: 'burst-password-123',
    });
    assert.equal(rightAfterBurst.status, 400);

    // Trigger 2342 created Ada's PERSONAL account, and enqueueWelcome queued her WELCOME outbox row.
    const personal = await sql.query(`SELECT kind, name FROM account WHERE id = $1::uuid`, [adaUuid]);
    assert.deepEqual(personal.rows, [{ kind: 'PERSONAL', name: 'Ada Lovelace' }]);
    const outbox = await sql.query(`SELECT kind, status FROM email_outbox WHERE user_id = $1::uuid`, [adaUuid]);
    assert.equal(outbox.rows.length, 1);
    assert.equal(outbox.rows[0].kind, 'WELCOME');

    // Wait briefly if EmailOutboxWorker hasn't drained Ada's welcome email yet, or check when sent.
    const findWelcomeMail = () =>
      received.find((m) => m.to.includes(signupEmail) && /welcome/i.test(m.subject));
    for (let i = 0; i < 40 && !findWelcomeMail(); i++) {
      await new Promise((r) => setTimeout(r, 250));
    }
    const welcomeMail = findWelcomeMail();
    if (welcomeMail) {
      assert.match(welcomeMail.text, /Sign in with this email address and the password you set\./);
    }

    // 5. Forgot password end-to-end: resets password and revokes prior refresh tokens.
    const beforeResetCount = received.length;
    const sendReset = await call(server, 'POST', '/api/auth/password-reset/send-code', undefined, {
      email: signupEmail.toUpperCase(),
    });
    assert.equal(sendReset.status, 201, sendReset.text);
    const resetMail = received.find((m, idx) => idx >= beforeResetCount && /reset/i.test(m.subject));
    assert.ok(resetMail, 'expected password reset email');
    const resetCode = extractCode(resetMail);

    const resetDone = await call(server, 'POST', '/api/auth/password-reset/verify', undefined, {
      email: signupEmail,
      code: resetCode,
      newPassword: 'ada-reset-password-999',
    });
    assert.equal(resetDone.status, 201, resetDone.text);

    // Old refresh token is revoked; new password signs in.
    const oldRefreshTry = await call(server, 'POST', '/api/auth/refresh', undefined, {
      refreshToken: initialRefresh,
    });
    assert.equal(oldRefreshTry.status, 401);

    const newLogin = await call(server, 'POST', '/api/auth/login', undefined, {
      email: signupEmail,
      password: 'ada-reset-password-999',
    });
    assert.equal(newLogin.status, 201, newLogin.text);
  },
);
