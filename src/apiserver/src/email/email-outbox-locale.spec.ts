import assert from 'node:assert/strict';
import { test } from 'node:test';
import { AppleAuthController } from '../auth/apple-auth.controller';
import { GoogleAuthController } from '../auth/google-auth.controller';
import { createOrResetUser } from '../users/users.util';
import { enqueueWelcome, enqueueSessionInvite } from './email-outbox';

test('enqueueWelcome persists resolved locale on EmailOutbox and defaults to en', async () => {
  const created: any[] = [];
  const tx = {
    emailSettings: { findUnique: async () => ({ enabled: true, resendApiKeyEnc: 'enc', fromAddress: 'a@b.c', welcomeEnabled: true }) },
    emailOutbox: {
      create: async (args: any) => {
        created.push(args.data);
        return args.data;
      },
    },
  } as any;

  await enqueueWelcome(tx, { id: 'u1', email: 'u1@example.test' }, null, 'zh-Hans');
  await enqueueWelcome(tx, { id: 'u2', email: 'u2@example.test' }, 'admin-1');

  assert.equal(created[0].locale, 'zh-Hans');
  assert.equal(created[1].locale, 'en');
});

test('enqueueSessionInvite resolves guest locale first, then falls back to inviter locale', async () => {
  const calls: Array<{ sql: string; values: unknown[] }> = [];
  const makeTx = (users: Record<string, unknown>, cv: Record<string, string | null>) => ({
    emailSettings: { findUnique: async () => ({ enabled: true, resendApiKeyEnc: 'enc', fromAddress: 'a@b.c', welcomeEnabled: false }) },
    user: {
      findUnique: async ({ where }: { where: { id: string } }) =>
        where.id in users ? { preferences: users[where.id] } : null,
    },
    clientVersion: {
      findFirst: async ({ where }: { where: { userId: string } }) =>
        where.userId in cv ? { locale: cv[where.userId] } : null,
    },
    $executeRaw: async (strings: TemplateStringsArray, ...values: unknown[]) => {
      calls.push({ sql: strings.join('?'), values });
      return 1;
    },
  }) as any;

  await enqueueSessionInvite(
    makeTx({ g1: { uiLanguage: 'zh-Hans' }, o1: { uiLanguage: 'en' } }, {}),
    { guestId: 'g1', toAddress: 'g1@example.test', sessionId: 's1', ownerId: 'o1' },
  );
  await enqueueSessionInvite(
    makeTx({ g2: { uiLanguage: 'system' }, o2: { uiLanguage: 'zh-Hans' } }, { g2: 'en' }),
    { guestId: 'g2', toAddress: 'g2@example.test', sessionId: 's2', ownerId: 'o2' },
  );
  await enqueueSessionInvite(
    makeTx({ g3: { uiLanguage: 'system' }, o3: { uiLanguage: 'system' } }, { o3: 'zh-Hans' }),
    { guestId: 'g3', toAddress: 'g3@example.test', sessionId: 's3', ownerId: 'o3' },
  );

  // values: [SESSION_INVITE, guestId, sessionId, toAddress, ownerId, locale, status]
  assert.equal(calls[0].values[5], 'zh-Hans');
  assert.equal(calls[1].values[5], 'en');
  assert.equal(calls[2].values[5], 'zh-Hans');
});

test('GoogleAuthController.exchange and AppleAuthController.signIn/exchange forward request locale headers', async () => {
  const googleCalls: any[] = [];
  const googleCtrl = new GoogleAuthController({
    exchange: async (input: any) => {
      googleCalls.push(input);
      return {};
    },
  } as any);

  await googleCtrl.exchange(
    { headers: { 'x-orbit-locale': 'zh-Hans', 'accept-language': 'en-US' }, ip: '127.0.0.1' } as any,
    { ticket: 't', codeVerifier: 'v' },
  );
  await googleCtrl.exchange(
    { headers: { 'accept-language': 'zh-CN,zh;q=0.9' }, ip: '127.0.0.1' } as any,
    { ticket: 't2', codeVerifier: 'v2' },
  );
  assert.equal(googleCalls[0].locale, 'zh-Hans');
  assert.equal(googleCalls[1].locale, 'zh-Hans');

  const appleSignIns: any[] = [];
  const appleExchanges: any[] = [];
  const appleCtrl = new AppleAuthController({
    signIn: async (input: any) => {
      appleSignIns.push(input);
      return {};
    },
    exchange: async (input: any) => {
      appleExchanges.push(input);
      return {};
    },
  } as any);

  await appleCtrl.signIn(
    { headers: { 'x-orbit-locale': 'zh-Hans' }, ip: '127.0.0.1' } as any,
    { identityToken: 'id', nonce: 'n' } as any,
  );
  await appleCtrl.exchange(
    { headers: { 'accept-language': 'zh-TW,en;q=0.8' }, ip: '127.0.0.1' } as any,
    { ticket: 't', codeVerifier: 'v' },
  );
  assert.equal(appleSignIns[0].locale, 'zh-Hans');
  assert.equal(appleExchanges[0].locale, 'en');
});

test('createOrResetUser passes inviting admin resolved ClientVersion.locale to enqueueWelcome', async () => {
  const outboxRows: any[] = [];
  const tx = {
    user: {
      create: async ({ data }: any) => ({ id: 'new-user', ...data }),
      findUnique: async ({ where }: any) =>
        where.id === 'admin-1' ? { preferences: { uiLanguage: 'system' } } : null,
    },
    clientVersion: {
      findFirst: async ({ where }: any) =>
        where.userId === 'admin-1' ? { locale: 'zh-Hans' } : null,
    },
    emailSettings: { findUnique: async () => null },
    emailOutbox: {
      create: async ({ data }: any) => {
        outboxRows.push(data);
        return data;
      },
    },
  };
  const prisma = {
    user: { findUnique: async () => null },
    $transaction: async (fn: any) => fn(tx),
  } as any;

  await createOrResetUser(prisma, { email: 'new@example.test', name: 'New User' }, 'admin-1');
  assert.equal(outboxRows.length, 1);
  assert.equal(outboxRows[0].locale, 'zh-Hans');
});
