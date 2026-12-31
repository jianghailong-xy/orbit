import assert from 'node:assert/strict';
import { test } from 'node:test';
import { PushController } from './push.controller';
import { ValidationPipe } from '@nestjs/common';
import { RegisterDeviceTokenDto, UnregisterDeviceTokenDto, UpdateDeviceLocaleDto } from './dto';
import type { AuthUser } from '../common/current-user.decorator';

const user: AuthUser = { ownerId: 'u1', actorId: 'u1', email: 'a@b.c' };

function makePrisma() {
  const calls: { create: any[]; upsert: any[]; updateMany: any[]; deleteMany: any[] } = {
    create: [], upsert: [], updateMany: [], deleteMany: [],
  };
  const prisma = {
    calls,
    $transaction: async (work: (tx: any) => Promise<any>) => work(prisma),
    deviceToken: {
      findUnique: async () => null,
      create: async (args: any) => {
        calls.create.push(args);
        return { id: 'reg-key-1' };
      },
      upsert: async (args: any) => {
        calls.upsert.push(args);
        return {};
      },
      updateMany: async (args: any) => {
        calls.updateMany.push(args);
        return { count: 1 };
      },
      deleteMany: async (args: any) => {
        calls.deleteMany.push(args);
        return { count: 1 };
      },
    },
  };
  return prisma;
}

test('register upserts by token and scopes create/update to the current user', async () => {
  const prisma = makePrisma();
  const ctrl = new PushController(prisma as any);
  const res = await ctrl.register(user, {
    token: 'abc',
    bundleId: 'io.orbitd.app',
    environment: 'production',
  } as any);
  assert.deepEqual(res, { ok: true });
  const call = prisma.calls.upsert[0];
  assert.equal(call.where.token, 'abc');
  assert.equal(call.create.userId, 'u1');
  assert.equal(call.create.token, 'abc');
  assert.equal(call.create.environment, 'production');
  assert.equal(call.update.userId, 'u1');
});

test('register defaults platform=ios and environment=production when omitted', async () => {
  const prisma = makePrisma();
  const ctrl = new PushController(prisma as any);
  await ctrl.register(user, { token: 'abc', bundleId: 'io.orbitd.app' } as any);
  const call = prisma.calls.upsert[0];
  assert.equal(call.create.platform, 'ios');
  assert.equal(call.create.environment, 'production');
});

test('unregister deletes only the caller’s matching token', async () => {
  const prisma = makePrisma();
  const ctrl = new PushController(prisma as any);
  const res = await ctrl.unregister(user, { token: 'abc' } as any);
  assert.deepEqual(res, { ok: true });
  const call = prisma.calls.deleteMany[0];
  assert.equal(call.where.token, 'abc');
  assert.equal(call.where.userId, 'u1');
  assert.equal(call.where.platform, 'ios');
});

const pipe = new ValidationPipe({ transform: true, whitelist: true, forbidNonWhitelisted: true });
const android = {
  platform: 'android', token: 'opaque-fcm:token', bundleId: 'io.orbitd.android',
  installationId: '40000000-0000-4000-8000-000000000001',
};

test('HTTP DTO accepts FCM tokens, requires Android install identity and rejects unknown platforms', async () => {
  const parse = (value: unknown) => pipe.transform(value, { type: 'body', metatype: RegisterDeviceTokenDto });
  assert.equal((await parse(android)).token, android.token);
  assert.equal((await parse({ token: 'abc', bundleId: 'io.orbitd.app' })).platform, undefined);
  for (const value of [
    { ...android, platform: 'huawei' }, { ...android, installationId: undefined },
    { ...android, installationId: null }, { ...android, installationId: 'not-a-uuid' },
    { ...android, token: '' }, { ...android, token: 'x'.repeat(4097) },
  ]) await assert.rejects(parse(value));
});

test('Android cannot register against the APNs sandbox environment', async () => {
  const ctrl = new PushController(makePrisma() as any);
  await assert.rejects(ctrl.register(user, { ...android, environment: 'sandbox' }), /environment=production/);
});

test('Android logout is binding-scoped and the HTTP DTO requires its key', async () => {
  const dto = { platform: 'android', token: android.token, registrationKey: android.installationId };
  await pipe.transform(dto, { type: 'body', metatype: UnregisterDeviceTokenDto });
  await assert.rejects(pipe.transform({ platform: 'android', token: android.token },
    { type: 'body', metatype: UnregisterDeviceTokenDto }));
  const prisma = makePrisma();
  await new PushController(prisma as any).unregister(user, dto);
  assert.deepEqual(prisma.calls.deleteMany[0].where, {
    userId: 'u1', platform: 'android', token: android.token, id: dto.registrationKey,
  });
});

test('POST /push/register persists optional locale and rejects unsupported locales', async () => {
  const parse = (value: unknown) => pipe.transform(value, { type: 'body', metatype: RegisterDeviceTokenDto });
  const iosWithLocale = await parse({ token: 'apns-locale', bundleId: 'io.orbitd.app', locale: 'zh-Hans' });
  assert.equal(iosWithLocale.locale, 'zh-Hans');
  await assert.rejects(parse({ token: 'apns-locale', bundleId: 'io.orbitd.app', locale: 'zh-TW' }));

  const prisma = makePrisma();
  const ctrl = new PushController(prisma as any);
  await ctrl.register(user, { token: 'apns-locale', bundleId: 'io.orbitd.app', locale: 'zh-Hans' });
  assert.equal(prisma.calls.upsert[0].create.locale, 'zh-Hans');
  assert.equal(prisma.calls.upsert[0].update.locale, 'zh-Hans');

  await ctrl.register(user, { ...android, locale: 'en' });
  assert.equal(prisma.calls.create[0].data.locale, 'en');
});

test('PATCH /push/locale updates DeviceToken.locale in place without rotating registrationKey', async () => {
  const parse = (value: unknown) => pipe.transform(value, { type: 'body', metatype: UpdateDeviceLocaleDto });
  const androidDto = await parse({ platform: 'android', registrationKey: android.installationId, locale: 'zh-Hans' });
  const iosDto = await parse({ platform: 'ios', token: 'apns-1', locale: 'en' });
  const webDto = await parse({ platform: 'web', token: 'https://fcm.googleapis.com/fcm/send/sub1', locale: 'zh-Hans' });
  await assert.rejects(parse({ platform: 'android', locale: 'zh-Hans' }));
  await assert.rejects(parse({ platform: 'ios', locale: 'zh-Hans' }));
  await assert.rejects(parse({ platform: 'ios', token: 'apns-1', locale: 'fr' }));

  const prisma = makePrisma();
  const ctrl = new PushController(prisma as any);
  assert.deepEqual(await ctrl.updateLocale(user, androidDto), { ok: true, updated: true });
  assert.deepEqual(await ctrl.updateLocale(user, iosDto), { ok: true, updated: true });
  assert.deepEqual(await ctrl.updateLocale(user, webDto), { ok: true, updated: true });

  assert.equal(prisma.calls.deleteMany.length, 0, 'PATCH /push/locale never deletes or rotates');
  assert.equal(prisma.calls.create.length, 0, 'PATCH /push/locale never recreates rows');
  assert.deepEqual(prisma.calls.updateMany, [
    { where: { id: android.installationId, userId: 'u1', platform: 'android' }, data: { locale: 'zh-Hans' } },
    { where: { token: 'apns-1', userId: 'u1', platform: 'ios' }, data: { locale: 'en' } },
    { where: { token: 'https://fcm.googleapis.com/fcm/send/sub1', userId: 'u1', platform: 'web' }, data: { locale: 'zh-Hans' } },
  ]);
});
