import assert from 'node:assert/strict';
import { test } from 'node:test';

import { JwtService } from '@nestjs/jwt';

import { hashPassword, verifyPassword } from '../common/crypto.util';
import { AuthController } from './auth.controller';
import { AuthService, PASSWORD_LOGIN_ACCOUNT_LIMIT, PASSWORD_LOGIN_ADDRESS_LIMIT } from './auth.service';
import type { SignInProvidersService } from './sign-in-providers.service';

// POST /api/auth/login is open to anyone who can reach the server, and each attempt costs one scrypt:
//   - wrong passwords are counted per account and per address, and past the budget an attempt is
//     refused with 429 before the account or its hash is looked at, whatever was typed;
//   - an attempt is counted as it arrives and given back when the password turns out right, so a
//     burst sent at once gets the budget and signing in correctly does not use it up;
//   - the key is derived off the event loop, so one attempt does not hold every other request.

const PASSWORD = 'correct horse battery staple';
const ADA = 'ada@example.invalid';
const BOB = 'bob@example.invalid';

/** AuthService over two accounts, counting how often an account is looked up. */
function world() {
  let lookups = 0;
  const users = [ADA, BOB].map((email, i) => ({
    id: `0199a1b2-0000-7000-8000-0000000000d${i}`,
    email,
    name: email.split('@')[0],
    passwordHash: hashPassword(PASSWORD),
    disabledAt: null,
  }));
  const prisma = {
    user: {
      findUnique: async ({ where }: { where: { email: string } }) => {
        lookups += 1;
        return users.find((u) => u.email === where.email) ?? null;
      },
    },
    refreshToken: { create: async () => undefined },
  };
  const auth = new AuthService(prisma as never, new JwtService({ secret: 'password-login-attempts-spec' }), {} as never);
  return { auth, lookups: () => lookups };
}

const answers = (status: number) => (e: { status?: number }) => e.status === status;

test('a password is checked off the event loop, and still tells right from wrong', async () => {
  const stored = hashPassword(PASSWORD);
  let answered = false;
  const pending = verifyPassword(PASSWORD, stored).then((ok) => {
    answered = true;
    return ok;
  });
  // Every promise that is already settled runs here; a key derived on this thread would be among them.
  for (let i = 0; i < 10; i += 1) await Promise.resolve();
  assert.equal(answered, false, 'the answer waits for the event loop to turn');
  assert.equal(await pending, true);
  assert.equal(await verifyPassword('wrong', stored), false);
  assert.equal(await verifyPassword(PASSWORD, 'not a stored hash'), false);
});

test('an account takes its budget of wrong passwords from any number of addresses, then is refused unread', async (t) => {
  t.mock.timers.enable({ apis: ['Date'], now: 1_800_000_000_000 });
  const w = world();
  for (let i = 0; i < PASSWORD_LOGIN_ACCOUNT_LIMIT.max; i += 1) {
    await assert.rejects(w.auth.login(ADA, 'wrong', `203.0.113.${i}`), answers(401));
  }
  const looked = w.lookups();
  // The right password is refused too: an answer that depended on it would say which one it is.
  await assert.rejects(w.auth.login(ADA, PASSWORD, '203.0.113.200'), answers(429));
  await assert.rejects(w.auth.login(ADA, 'wrong', '203.0.113.201'), answers(429));
  assert.equal(w.lookups(), looked, 'a refused attempt reaches neither the account nor its hash');

  // Another account is a budget of its own, and this one's comes back as the window slides.
  assert.ok((await w.auth.login(BOB, PASSWORD, '203.0.113.200')).accessToken);
  t.mock.timers.tick(PASSWORD_LOGIN_ACCOUNT_LIMIT.windowMs);
  assert.ok((await w.auth.login(ADA, PASSWORD, '203.0.113.200')).accessToken);
});

test('an address takes its budget of wrong passwords across accounts, then is refused; another address is not', async (t) => {
  t.mock.timers.enable({ apis: ['Date'], now: 1_800_000_000_000 });
  const w = world();
  const controller = new AuthController(w.auth, {} as SignInProvidersService);
  // The address is the one nginx saw (X-Real-IP), as the other sign-in doors read it.
  const login = (address: string, email: string, password: string) =>
    controller.login({ headers: { 'x-real-ip': address }, socket: {} } as never, { email, password });

  for (let i = 0; i < PASSWORD_LOGIN_ADDRESS_LIMIT.max; i += 1) {
    await assert.rejects(login('203.0.113.7', `nobody-${i}@example.invalid`, 'wrong'), answers(401));
  }
  await assert.rejects(login('203.0.113.7', ADA, PASSWORD), answers(429));
  assert.ok((await login('203.0.113.8', ADA, PASSWORD)).accessToken);
  t.mock.timers.tick(PASSWORD_LOGIN_ADDRESS_LIMIT.windowMs);
  assert.ok((await login('203.0.113.7', ADA, PASSWORD)).accessToken);
});

test('signing in correctly spends nothing, however often', async () => {
  const w = world();
  await assert.rejects(w.auth.login(ADA, 'wrong', '203.0.113.7'), answers(401));
  for (let i = 0; i < PASSWORD_LOGIN_ADDRESS_LIMIT.max + 5; i += 1) {
    assert.ok((await w.auth.login(ADA, PASSWORD, '203.0.113.7')).accessToken);
  }
});

test('wrong passwords sent at once get the budget between them, not one check each', async () => {
  const w = world();
  const sent = PASSWORD_LOGIN_ACCOUNT_LIMIT.max + 15;
  const burst = await Promise.allSettled(Array.from({ length: sent }, (_, i) => w.auth.login(ADA, 'wrong', `203.0.113.${i}`)));
  const statuses = burst.map((r) => (r.status === 'rejected' ? (r.reason as { status?: number }).status : 201));
  assert.equal(statuses.filter((s) => s === 401).length, PASSWORD_LOGIN_ACCOUNT_LIMIT.max);
  assert.equal(statuses.filter((s) => s === 429).length, 15);
  assert.equal(w.lookups(), PASSWORD_LOGIN_ACCOUNT_LIMIT.max);
});
