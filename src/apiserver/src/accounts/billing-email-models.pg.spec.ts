/**
 * The daily forecast and stop emails (billing-running.ts, migration 2550) of an account whose balance also pays for Orbit
 * models (docs/orbit-models-design.md §6.2), on real PostgreSQL:
 *
 *   bash scripts/run-pg-spec.sh src/apiserver/src/accounts/billing-email-models.pg.spec.ts
 *
 *  (1) What models took is off the balance the forecast reads, once, before its MODEL entry and after it, and the email is
 *      word for word that of an account which never had that money: it lists compute, and no model as a billed service.
 *  (2) Money held for a request still running is not spent: the forecast leaves it in, a warning is sent although all that is
 *      left is held, and a hold that ends is no payment, so there are 3 warnings at most.
 *  (3) Compute that stops because the rest is held gets its stop email, once: requests that come and go after it send no
 *      other for a day. An added amount starts the emails again at once.
 */
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { test } from 'node:test';

import { PrismaClient } from '@prisma/client';

import { EmailOutboxWorker, fanOutBillingNotices } from '../email/email-outbox';
import { EmailSettingsService } from '../email/email-settings.service';
import { RESEND_API_URL_ENV } from '../email/resend.client';
import { pgAdapterFor } from '../prisma/prisma-client';
import type { PrismaService } from '../prisma/prisma.service';
import { assertCoordinatorPgUrlIsIsolated } from '../projects/coordinator-pg-test-safety';
import { ORBIT_MODELS_FLAG } from '../providers/orbit-models';
import { MILLICORE_MS_PER_CORE_HOUR, periodFrom } from './billing';
import { balanceBesideModels } from './billing-ledger';
import { decideServiceBilling } from './billing-running';
import { BILLING_ENABLED_ENV, BILLING_LIMITS_ENV } from './billing-switch';
import { BillingService } from './billing.service';

const URL_ = process.env.COORDINATOR_PG_URL;
const HOUR = 60 * 60_000;
const DAY = 24 * HOUR;
const DEPLOYMENT = 'billing-email-models';
/** In yuan, whose core-hour is ¥0.20. */
const yuan = (amount: number) => BigInt(Math.round(amount * 1_000_000));
const hours = (n: number) => BigInt(Math.round(n * MILLICORE_MS_PER_CORE_HOUR));

test('billing emails of an account whose balance pays for Orbit models', { skip: !URL_, concurrency: 1, timeout: 300_000 }, async (t) => {
  assertCoordinatorPgUrlIsIsolated(URL_);
  const db = new PrismaClient({ adapter: pgAdapterFor(URL_!) });
  const prisma = db as unknown as PrismaService;
  const mails: Array<{ to: string; subject: string; text: string }> = [];
  const resend = createServer((req, res) => {
    let raw = '';
    req.on('data', (chunk) => (raw += chunk));
    req.on('end', () => {
      const { to, subject, text } = JSON.parse(raw) as { to: string | string[]; subject: string; text: string };
      mails.push({ to: [to].flat()[0], subject, text });
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ id: randomUUID() }));
    });
  });
  await new Promise<void>((resolve) => resend.listen(0, '127.0.0.1', resolve));
  const env = {
    [BILLING_ENABLED_ENV]: 'true', [BILLING_LIMITS_ENV]: 'enforce', [ORBIT_MODELS_FLAG]: 'true',
    PROVIDER_SECRET_KEY: '22'.repeat(32), PUBLIC_ORIGIN: 'https://orbit.invalid',
    [RESEND_API_URL_ENV]: `http://127.0.0.1:${(resend.address() as AddressInfo).port}/emails`,
  };
  const saved = Object.keys(env).map((name) => [name, process.env[name]] as const);
  Object.assign(process.env, env);
  t.after(async () => {
    for (const [name, value] of saved) if (value === undefined) delete process.env[name]; else process.env[name] = value;
    resend.closeAllConnections();
    resend.close();
    await db.$disconnect();
  });

  const billing = new BillingService(prisma);
  const person = async (role: 'ADMIN' | 'MEMBER' = 'MEMBER') =>
    db.user.create({ data: { email: `${randomUUID()}@billing-email.invalid`, name: 'Alex', role, preferences: { servicesEnabled: true } } });
  const { id: adminId } = await person('ADMIN');
  const settings = new EmailSettingsService(prisma);
  await settings.update(adminId, {
    enabled: true, apiKey: 're_test_billing_email_models', fromAddress: 'Orbit <support@orbit.invalid>', replyTo: 'admin@orbit.invalid', welcomeEnabled: true,
  });
  const outbox = new EmailOutboxWorker(prisma, settings, { loop: false });

  const start = new Date();
  let now = start;
  const at = (ms: number) => { now = new Date(start.getTime() + ms); };

  /** On Pro in yuan, with `includedLeft` of its 100 core-hours left, `balance` added, and one hosted app running. */
  async function account(includedLeft: number, balance: number, cpu = 1000) {
    const { id, email } = await person();
    const startsAt = new Date(start.getTime() - 5 * DAY);
    const { id: billingAccountId } = await db.billingAccount.create({ data: { accountId: id, currency: 'CNY' } });
    await db.billingPeriod.create({
      data: { billingAccountId, ...periodFrom({ plan: 'PRO', seats: null, currency: 'CNY', anchorDay: startsAt.getUTCDate() }, startsAt) },
    });
    await billing.grant(id, adminId, balance, 'CNY', 'added');
    const usedUntil = new Date(start.getTime() - 2 * DAY);
    await db.managedSandbox.create({
      data: {
        accountId: id, deploymentId: 'before', imageRef: 'postgres:17', pvcName: randomUUID(), cpu: 1000, memoryMiB: 1024, diskGiB: 4, state: 'PURGED',
        runs: { create: { cpu: (100 - includedLeft) * 1000, startedAt: new Date(usedUntil.getTime() - HOUR), endedAt: usedUntil } },
      },
    });
    const { id: serviceId } = await db.managedService.create({
      data: {
        accountId: id, deploymentId: DEPLOYMENT, name: 'web', pvcName: randomUUID(), state: 'RUNNING', sourceKind: 'IMAGE', imageRef: 'registry.invalid/web:1',
        command: 'node server.js', port: 8080, cpu, memoryMiB: 1024, diskGiB: 4, runs: { create: { cpu, startedAt: start } },
      },
    });
    return { id, email, serviceId };
  }
  type Account = Awaited<ReturnType<typeof account>>;

  const request = (accountId: string, held: number) => db.orbitModelUsage.create({
    data: {
      accountId, userId: accountId, model: 'deepseek-flash', state: 'HELD', currency: 'CNY', cachedInputPrice: 1n, inputPrice: 1n, outputPrice: 1n,
      estimatedInputTokens: 1n, heldMaxTokens: 4_000, heldAmount: yuan(held), paidFrom: 'BALANCE', sentAt: now, holdExpiresAt: new Date(now.getTime() + HOUR),
    },
  });
  const settle = ({ id }: { id: string }, charged: number) =>
    db.orbitModelUsage.update({ where: { id }, data: { state: 'SETTLED', chargedAmount: yuan(charged), endedAt: now } });
  /** What the sweep decides of the account's apps, with the runs ended or started as it says. */
  async function sweep({ id, serviceId }: Account) {
    const { action } = await decideServiceBilling(db, DEPLOYMENT, id, true, now);
    if (action === 'stop') {
      await db.managedService.update({ where: { id: serviceId }, data: { state: 'STOPPED', stopReason: 'PLAN_LIMIT' } });
      await db.managedServiceRun.updateMany({ where: { serviceId, endedAt: null }, data: { endedAt: now } });
    } else if (action === 'restart') {
      const { cpu } = await db.managedService.update({ where: { id: serviceId }, data: { state: 'RUNNING', stopReason: null } });
      await db.managedServiceRun.create({ data: { serviceId, cpu, startedAt: now } });
    }
    return action;
  }
  async function sent(): Promise<typeof mails> {
    await fanOutBillingNotices(db, now);
    await outbox.drain(() => now);
    return mails.splice(0);
  }
  const notices = (accountId: string) => db.billingNotice.findMany({
    where: { accountId }, orderBy: { createdAt: 'asc' }, select: { kind: true, cycle: true, step: true, forecastMs: true, snapshot: true },
  });

  await t.test('(1) the forecast reads the balance less what models took, and its email lists compute alone', async () => {
    const mine = await account(10, 8);
    const plain = await account(10, 4);
    at(-DAY);
    await settle(await request(mine.id, 5), 4);
    at(0);
    const before = await balanceBesideModels(db, mine.id, now);
    await billing.chargeDue(new Date(start.getTime() + 2 * HOUR));
    const entries = await db.billingEntry.findMany({ where: { billingAccount: { accountId: mine.id }, kind: 'MODEL' }, select: { amountMicros: true } });
    assert.deepEqual(entries, [{ amountMicros: -yuan(4) }], 'one MODEL entry');
    const after = await balanceBesideModels(db, mine.id, now);
    assert.equal(after.balance.availableMicros, yuan(4));
    assert.deepEqual(after, { ...before, balance: { ...before.balance, balanceMicros: yuan(4) } }, 'the charge moves nothing that is left');

    const without = await balanceBesideModels(db, plain.id, now);
    assert.deepEqual(
      [without.unheldMillicoreMs, without.unusedMillicoreMs], [without.balance.extraMillicoreMs, without.balance.extraMillicoreMs],
      'without models all three are what main reads',
    );

    for (const each of [mine, plain]) assert.equal(await sweep(each), 'warn');
    const warned = await notices(mine.id);
    assert.deepEqual(warned, await notices(plain.id));
    assert.deepEqual(warned, [{
      kind: 'WARN', cycle: 1, step: 1, forecastMs: BigInt(30 * HOUR), snapshot: { serviceNames: ['web'], linuxSandboxes: 0, ephemeralCounts: {} },
    }], '10 included core-hours and 20 from the ¥4 left');
    const both = await sent();
    const of = ({ email }: Account) => both.find(({ to }) => to === email)!;
    assert.equal(both.length, 2);
    assert.match(of(mine).subject, /run out in about 30 hours/);
    assert.match(of(mine).text, /Available balance: ¥4\.00 \(~20 core-hours\)/);
    assert.doesNotMatch(of(mine).text, /model/i);
    assert.equal(of(mine).text.replaceAll(mine.email, plain.email), of(plain).text);
  });

  await t.test('(2) money held for a running request is not spent, and its end is no payment: 3 warnings at most', async () => {
    const mine = await account(0, 3.4, 250);
    at(0);
    const first = await request(mine.id, 3);
    assert.equal(await sweep(mine), 'warn');
    assert.equal((await notices(mine.id))[0].forecastMs, BigInt(68 * HOUR), '17 core-hours for a quarter of a core, those held among them');
    const rest = await request(mine.id, 0.4);
    assert.equal((await sent()).length, 1, 'it is sent although everything left is held');
    await settle(first, 0.001);
    await settle(rest, 0.001);
    for (const day of [1, 2]) {
      at(day * DAY - HOUR);
      assert.notEqual(await sweep(mine), 'stop');
      at(day * DAY);
      const running = await request(mine.id, 0.2);
      await sweep(mine);
      assert.equal((await sent()).length, 1, `day ${day + 1}`);
      await settle(running, 0.001);
      await sweep(mine);
    }
    // From here on slower, so that the fourth day is still within 3 days of the end.
    await db.managedServiceRun.updateMany({ where: { serviceId: mine.serviceId }, data: { endedAt: now } });
    await db.managedServiceRun.create({ data: { serviceId: mine.serviceId, cpu: 100, startedAt: now } });
    at(3 * DAY);
    await sweep(mine);
    assert.deepEqual(await sent(), [], 'no fourth');
    assert.deepEqual((await notices(mine.id)).map(({ cycle, step }) => [cycle, step]), [[1, 1], [1, 2], [1, 3]]);
  });

  await t.test('(3) a stop because the rest is held is told once, and an added amount starts the emails again', async () => {
    const mine = await account(0, 1);
    const other = await account(0, 1);
    at(0);
    for (const each of [mine, other]) {
      const all = await request(each.id, 1);
      assert.equal(await sweep(each), 'stop');
      const [stop, ...more] = await sent();
      assert.match(stop.subject, /sandboxes and hosted apps stopped/);
      assert.deepEqual(more, []);
      await settle(all, 0.01);
    }
    for (let minute = 1; minute <= 3; minute += 1) {
      at(minute * 2 * 60_000);
      assert.equal(await sweep(mine), 'restart', 'the app runs again on what was held');
      const next = await request(mine.id, 1);
      assert.equal(await sweep(mine), 'stop');
      await settle(next, 0.01);
      assert.deepEqual(await sent(), [], 'and nobody is told again');
    }
    at(DAY + 60_000);
    assert.equal(await sweep(mine), 'restart');
    await sweep(mine);
    assert.deepEqual((await sent()).map(({ subject }) => /run out in about/.test(subject)), [true], 'a day later it is a new depletion');

    at(10 * 60_000);
    await billing.grant(other.id, adminId, 1, 'CNY', 'added');
    assert.equal(await sweep(other), 'restart');
    await sweep(other);
    assert.deepEqual((await sent()).map(({ subject }) => /run out in about/.test(subject)), [true], 'at once');
    assert.equal((await balanceBesideModels(db, other.id, now)).unusedMillicoreMs, hours(10));
  });
});
