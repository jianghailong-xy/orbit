/**
 * Paying for Orbit models from the balance (docs/orbit-models-design.md §6.2, §6.3), once in dollars and once in yuan, on real
 * PostgreSQL, through the production gateway with a stand-in DeepSeek.
 *
 *   bash scripts/run-pg-spec.sh src/apiserver/src/providers/orbit-models-balance.pg.spec.ts
 *
 *  (1) The daily MODEL entries add up to what the settled requests cost, to the last millionth: after a missed day, the job run
 *      twice at once, a deleted session, a request settled late, a change of plan, and when the account is closed and erased.
 *  (2) A request and compute at the same moment do not spend the same money, and the money kept for a renewal is not touched.
 *  (3) 20 requests at once do not pass the monthly limit beyond what each used over its estimated input; a limit over the
 *      maximum is refused, as is paying without one. It counts again from the next period.
 *  (4) The free credit pays first, and once it is used up the balance is not touched while paying is off.
 *  (5) A Free account's grant pays for models and also buys extra compute beyond its 10 included core-hours.
 *  (6) With only one of the two switches on nothing is paid from a balance, and nothing that was used is left uncharged.
 *  (7) Orbit's free model credit opens no FREE period and pays for no core-hours.
 *  (8) Models and core-hours share a Free account's balance: each charge is taken once, and the model hold sees the balance
 *      left after core-hours.
 *  (9) Admin > Billing lists the same available balance: less what is used and held for requests, and once after the charge.
 */
import 'reflect-metadata';

import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { createServer, type ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';
import test from 'node:test';
import { setTimeout as sleep } from 'node:timers/promises';

import { Module } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import { ORBIT_MODEL_PRICES, ORBIT_MODELS_CREDIT_CNY, ORBIT_MODELS_CREDIT_USD, ORBIT_MODELS_MAX_MONTHLY_LIMIT, PRICE_LIST } from '@orbit/shared';
import { type BillingCurrency, PrismaClient } from '@prisma/client';
import { Client } from 'pg';

import { MILLICORE_MS_PER_CORE_HOUR, periodFrom } from '../accounts/billing';
import { availableBalance, availableForModels, chargeNow, endBilling, eraseBilling, openFreePeriod } from '../accounts/billing-ledger';
import { computeLimit } from '../accounts/billing-limits';
import { BillingService } from '../accounts/billing.service';
import { BILLING_ENABLED_ENV } from '../accounts/billing-switch';
import { adminBillingAccounts } from '../accounts/billing-view';
import { lockSandboxAccount } from '../managed-runners/managed-sandbox-capacity';
import { pgAdapterFor } from '../prisma/prisma-client';
import { PrismaService } from '../prisma/prisma.service';
import { assertCoordinatorPgUrlIsIsolated, verifyCoordinatorPgIdentity } from '../projects/coordinator-pg-test-safety';
import { mintOrbitModelToken, ORBIT_MODELS_FLAG, ORBIT_MODELS_KEY_ENV, ORBIT_MODELS_PROVIDER_SLUG } from './orbit-models';
import { acceptOrbitModelsCredit } from './orbit-models-credit';
import { OrbitModelsGatewayController } from './orbit-models-gateway.controller';
import { OrbitModelsGatewayService } from './orbit-models-gateway.service';
import { estimateOrbitModelsInput, orbitModelsRequest } from './orbit-models-request';
import { maxOutputTokensThatFit, tokensCostMicros, toStoredPrice } from './orbit-models-usage';

const URL_ = process.env.COORDINATOR_PG_URL;
const HOUR_MS = 60 * 60 * 1000;
const DAY_MS = 24 * HOUR_MS;
const BODY = { model: 'deepseek-flash', max_tokens: 32_000, stream: true, messages: [{ role: 'user', content: 'hello' }] };
const EST = estimateOrbitModelsInput(orbitModelsRequest(BODY, 'deepseek-flash', ''));
const LEFT = { USD: 0.05, CNY: 0.3 } as const;

const sse = (...events: Array<Record<string, unknown>>) => events.map((e) => `event: ${e.type}\ndata: ${JSON.stringify(e)}\n\n`).join('');
const answer = (input: number, output: number) => sse(
  { type: 'message_start', message: { id: 'msg_1', model: 'deepseek-flash', usage: { input_tokens: input, output_tokens: 0 } } },
  { type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text: 'hi' } },
  { type: 'message_delta', delta: { stop_reason: 'end_turn' }, usage: { input_tokens: input, output_tokens: output } },
  { type: 'message_stop' },
);
const micros = (amount: number) => BigInt(Math.round(amount * 1_000_000));

test('Orbit models paid from the balance', { skip: !URL_, concurrency: 1, timeout: 600_000 }, async (t) => {
  assertCoordinatorPgUrlIsIsolated(URL_);
  const sql = new Client({ connectionString: URL_ });
  await sql.connect();
  await verifyCoordinatorPgIdentity(sql);
  // Requests sent at once wait for each other inside their transactions, longer than Prisma's default allows on a slow machine.
  const db = new PrismaClient({ adapter: pgAdapterFor(URL_!), transactionOptions: { maxWait: 60_000, timeout: 60_000 } });
  const prisma = db as unknown as PrismaService;
  const saved = [ORBIT_MODELS_FLAG, ORBIT_MODELS_KEY_ENV, BILLING_ENABLED_ENV].map((name) => [name, process.env[name]] as const);
  process.env[ORBIT_MODELS_FLAG] = 'true';
  process.env[ORBIT_MODELS_KEY_ENV] = 'sk-orbit-models-balance-pg';
  process.env[BILLING_ENABLED_ENV] = 'true';

  let sent = 0;
  let lastMaxTokens = 0;
  type Respond = (res: ServerResponse, maxTokens: number) => void | Promise<void>;
  const small: Respond = (res) => void res.end(answer(10, 3));
  let respond = small;
  const upstream = createServer((req, res) => {
    const chunks: Buffer[] = [];
    req.on('data', (chunk: Buffer) => chunks.push(chunk));
    req.on('end', () => {
      sent += 1;
      lastMaxTokens = (JSON.parse(Buffer.concat(chunks).toString('utf8')) as { max_tokens: number }).max_tokens;
      res.writeHead(200, { 'content-type': 'text/event-stream' });
      void respond(res, lastMaxTokens);
    });
  });
  await new Promise<void>((resolve) => upstream.listen(0, '127.0.0.1', resolve));
  const gateway = new OrbitModelsGatewayService(prisma, `http://127.0.0.1:${(upstream.address() as AddressInfo).port}`);
  @Module({ controllers: [OrbitModelsGatewayController], providers: [{ provide: OrbitModelsGatewayService, useValue: gateway }] })
  class TestDoors {}
  const app = await NestFactory.create(TestDoors, { bodyParser: false, logger: false, abortOnError: false });
  app.setGlobalPrefix('api');
  await app.listen(0, '127.0.0.1');
  const base = (await app.getUrl()).replace('[::1]', '127.0.0.1');
  t.after(async () => {
    for (const [name, value] of saved) if (value === undefined) delete process.env[name]; else process.env[name] = value;
    upstream.closeAllConnections();
    await app.close();
    await new Promise((resolve) => upstream.close(resolve));
    await db.$disconnect();
    await sql.end();
  });

  const billing = new BillingService(prisma);
  const user = async (role: 'ADMIN' | 'MEMBER' = 'MEMBER') =>
    (await db.user.create({ data: { email: `${randomUUID()}@orbit-models-balance.invalid`, name: 'Alex', passwordHash: 'x', role } })).id;
  const adminId = await user('ADMIN');

  async function session(accountId: string) {
    const row = await db.session.create({
      data: { ownerId: accountId, requestedById: accountId, creatorId: accountId, prompt: 'x', title: 'x', provider: ORBIT_MODELS_PROVIDER_SLUG, model: 'deepseek-flash' },
    });
    return { id: row.id, token: await mintOrbitModelToken(db, row, new Date()) };
  }
  async function ask(token: string) {
    const res = await fetch(`${base}/api/gw/models/v1/messages`, {
      method: 'POST', headers: { 'x-api-key': token, 'content-type': 'application/json' }, body: JSON.stringify(BODY),
    });
    const text = await res.text();
    return { status: res.status, code: res.ok ? null : (JSON.parse(text) as { error: { code?: string } }).error.code ?? null };
  }
  async function refused(token: string, code: string) {
    const before = sent;
    assert.deepEqual(await ask(token), { status: 402, code });
    assert.equal(sent, before, 'nothing was sent to DeepSeek');
  }
  const pays = (accountId: string, monthlyLimit: number | null, paying = true) =>
    billing.setOrbitModels(accountId, accountId, { paying, monthlyLimit, continueOnQuota: false });
  /** Every request has settled: what it is settled with is written after its answer has gone out. */
  async function settled(accountId: string) {
    for (let i = 0; i < 600 && await db.orbitModelUsage.count({ where: { accountId, state: 'HELD' } }); i += 1) await sleep(20);
    assert.equal(await db.orbitModelUsage.count({ where: { accountId, state: 'HELD' } }), 0, 'every request settles');
  }
  const usedOf = async (accountId: string, paidFrom = 'BALANCE') => (await db.orbitModelUsage.aggregate({
    where: { accountId, paidFrom, state: 'SETTLED' }, _sum: { chargedAmount: true },
  }))._sum.chargedAmount ?? 0n;
  const entriesOf = (accountId: string) => db.billingEntry.findMany({
    where: { billingAccount: { accountId }, kind: 'MODEL' }, orderBy: { through: 'asc' }, select: { through: true, amountMicros: true, currency: true, periodId: true },
  });
  const chargedOf = async (accountId: string) => -(await entriesOf(accountId)).reduce((sum, { amountMicros }) => sum + amountMicros, 0n);
  /** A plan that started before now, as an administrator's start of it writes the period. */
  const startedPlan = async (accountId: string, currency: BillingCurrency, startsAt: Date) => {
    const { id: billingAccountId } = await db.billingAccount.upsert({ where: { accountId }, create: { accountId, currency }, update: {} });
    return db.billingPeriod.create({
      data: { billingAccountId, ...periodFrom({ plan: 'PRO', seats: null, currency, anchorDay: startsAt.getUTCDate() }, startsAt) },
    });
  };
  const computeRun = (accountId: string, startedAt: Date, endedAt: Date, tx: Pick<PrismaClient, 'managedSandbox'> = db) => tx.managedSandbox.create({
    data: {
      accountId, deploymentId: 'one', imageRef: 'postgres:17', pvcName: randomUUID(), cpu: 7000, memoryMiB: 1024, diskGiB: 4,
      runs: { create: { cpu: 7000, startedAt, endedAt } },
    },
  });

  for (const currency of ['USD', 'CNY'] as const) {
    const price = toStoredPrice(ORBIT_MODEL_PRICES[currency]['deepseek-flash']);
    const left = micros(LEFT[currency]);
    const fullHold = tokensCostMicros({ cachedInput: 0n, input: BigInt(EST), output: 32_000n }, price);

    await t.test(`(1) in ${currency} the daily entries add up to the requests, to the last millionth`, async () => {
      const mine = await user();
      await billing.grant(mine, adminId, 50, currency, 'a grant');
      const day0 = Math.floor(Date.now() / DAY_MS) * DAY_MS - 10 * DAY_MS;
      const at = (day: number, hours: number, ms = 0) => new Date(day0 + day * DAY_MS + hours * HOUR_MS + ms);
      const { id: sessionId } = await session(mine);
      const uses = (sentAt: Date, endedAt: Date, amount: bigint, over: { paidFrom?: string; sessionId?: string } = {}) => db.orbitModelUsage.create({
        data: {
          accountId: mine, userId: mine, model: 'deepseek-flash', state: 'SETTLED', currency, cachedInputPrice: price.cachedInput, inputPrice: price.input,
          outputPrice: price.output, estimatedInputTokens: 1n, heldMaxTokens: 4_000, heldAmount: amount, chargedAmount: amount, deepseekCost: amount,
          paidFrom: 'BALANCE', sentAt, holdExpiresAt: endedAt, endedAt, ...over,
        },
      });
      const addsUp = async (what: string) => assert.equal(await chargedOf(mine), await usedOf(mine), what);
      const through = async () => (await entriesOf(mine)).map((entry) => (entry.through!.getTime() - day0) / DAY_MS);

      await uses(at(0, 9), at(0, 9, 1_500), 1n, { sessionId });
      await uses(at(0, 11), at(0, 12), 333_333n, { sessionId });
      await uses(at(0, 11), at(0, 12), 999_999n, { paidFrom: 'CREDIT' });
      // Sent on the first day, and ended on the second.
      await uses(at(0, 23.99), at(1, 0.01), 7n);
      await billing.chargeDue(new Date(at(1, 1).getTime() - 1));
      assert.deepEqual(await through(), [], 'a day is charged an hour after it ends');
      await billing.chargeDue(at(1, 1));
      assert.deepEqual((await entriesOf(mine)), [{ through: at(1, 0), amountMicros: -333_334n, currency, periodId: null }], 'one entry, and none of the free credit');

      // The job does not run on the next two days. Nothing was used on the last of them.
      await uses(at(1, 5), at(1, 6), 19_991n);
      await uses(at(2, 5), at(2, 23.999), 2_000_003n);
      await billing.chargeDue(at(4, 2));
      assert.deepEqual((await entriesOf(mine)).map((entry) => entry.amountMicros), [-333_334n, -19_998n, -2_000_003n], 'each missed day has its own');
      assert.deepEqual(await through(), [1, 2, 3], 'and a day without use none');
      await addsUp('after a missed day');

      await uses(at(4, 1), at(4, 2), 77_777n, { sessionId });
      await db.session.delete({ where: { id: sessionId } });
      const another = new BillingService(prisma);
      const now = () => db.$transaction(async (tx) => {
        await tx.$queryRaw`SELECT "id" FROM "account" WHERE "id" = ${mine}::uuid FOR NO KEY UPDATE`;
        await chargeNow(tx, mine, at(5, 1.9));
      });
      await Promise.all([billing.chargeDue(at(5, 2)), another.chargeDue(at(5, 2)), now()]);
      await addsUp('after a deleted session, and the job run twice at once');
      assert.equal((await entriesOf(mine)).filter((entry) => entry.amountMicros === -77_777n).length, 1, 'charged once');

      // One that ended on a day already charged is written only now: it is in the next entry.
      await uses(at(4, 23), at(4, 23.5), 13n);
      await uses(at(5, 23), at(5, 23.5), 101n);
      await billing.chargeDue(at(6, 2));
      await addsUp('after a request settled late');

      const before = (await availableBalance(db, mine)).availableMicros;
      await uses(at(7, 1), at(7, 2), 1_234_567n);
      assert.equal((await availableBalance(db, mine)).availableMicros, before - 1_234_567n, 'taken off what is available at once');
      await billing.startPlan(mine, adminId, 'PRO', null, currency);
      await addsUp('charged before the plan changes');
      assert.equal((await availableBalance(db, mine)).availableMicros, before - 1_234_567n, 'and once: a charge moves nothing more');

      await uses(at(8, 1), at(8, 2), 31n);
      await db.$transaction((tx) => endBilling(tx, mine, new Date()));
      await addsUp('charged when the account is closed');
      // A request that was still running then.
      await uses(new Date(), new Date(), 5n);
      await db.$transaction((tx) => eraseBilling(tx, mine, new Date()));
      await addsUp('and to the last when it is erased');
    });

    await t.test(`(2) in ${currency} the money kept for a renewal is not touched, by 20 requests at once`, async () => {
      const mine = await user();
      const period = await startedPlan(mine, currency, new Date(Date.now() - 5 * DAY_MS));
      const renewal = Number(period.priceMicros) / 1_000_000;
      await billing.grant(mine, adminId, renewal, currency, 'the next month');
      await billing.grant(mine, adminId, LEFT[currency], currency, 'and a little');
      await pays(mine, ORBIT_MODELS_MAX_MONTHLY_LIMIT[currency]);
      const has = async () => ({ models: (await availableForModels(db, mine, new Date()))!.availableMicros, compute: (await availableBalance(db, mine)).availableMicros });
      assert.deepEqual(await has(), { models: left, compute: period.priceMicros + left }, 'the renewal is kept from models alone');

      const { token } = await session(mine);
      respond = (res, maxTokens) => void res.end(answer(EST, maxTokens));
      const answers = await Promise.all(Array.from({ length: 20 }, () => ask(token)));
      await settled(mine);
      respond = small;
      const spent = await usedOf(mine);
      assert.ok(answers.filter(({ status }) => status === 200).length >= 2, JSON.stringify(answers));
      assert.ok(spent > 0n && spent <= left, `${spent} of ${left}`);
      const after = await has();
      assert.deepEqual(after, { models: left - spent, compute: period.priceMicros + left - spent });
      assert.ok(after.compute >= period.priceMicros, 'the renewal can still be paid');
      await refused(token, 'ORBIT_MODELS_BALANCE_EMPTY');

      // A plan that does not renew keeps nothing back.
      await db.billingPeriod.update({ where: { id: period.id }, data: { renews: false } });
      assert.equal((await has()).models, after.compute);
      assert.equal((await ask(token)).status, 200);
    });

    await t.test(`(2) in ${currency} a request and compute at the same moment do not spend the same money`, async () => {
      const mine = await user();
      const period = await startedPlan(mine, currency, new Date(Date.now() - 5 * DAY_MS));
      await db.billingPeriod.update({ where: { id: period.id }, data: { renews: false } });
      await billing.grant(mine, adminId, LEFT[currency], currency, 'a little');
      await pays(mine, 50);
      const { token } = await session(mine);

      // What a running request holds is off what compute may use, and comes back but for what it cost.
      let arrived!: (res: ServerResponse) => void;
      const response = new Promise<ServerResponse>((resolve) => { arrived = resolve; });
      respond = (res) => arrived(res);
      const running = ask(token);
      const open = await response;
      assert.equal((await availableBalance(db, mine)).availableMicros, left - fullHold);
      open.end(answer(10, 3));
      assert.equal((await running).status, 200);
      await settled(mine);
      respond = small;
      const remains = left - await usedOf(mine);
      assert.equal((await availableBalance(db, mine)).availableMicros, remains);

      // Compute decides under the account's lock that the rest is its own. The request waits for it, and finds nothing left.
      const before = sent;
      let request: ReturnType<typeof ask> | undefined;
      let answered = false;
      await db.$transaction(async (tx) => {
        await lockSandboxAccount(tx, mine);
        assert.equal((await availableBalance(tx, mine)).availableMicros, remains);
        request = ask(token);
        void request.then(() => { answered = true; });
        await sleep(500);
        assert.equal(answered, false, 'the request waits for the decision');
        // 105 core-hours, 5 more than Pro includes.
        const start = Date.now() - 3 * DAY_MS;
        await computeRun(mine, new Date(start), new Date(start + 15 * HOUR_MS), tx as unknown as PrismaClient);
      });
      assert.deepEqual(await request, { status: 402, code: 'ORBIT_MODELS_BALANCE_EMPTY' });
      assert.equal(sent, before, 'and nothing was sent');
    });

    await t.test(`(3) in ${currency} 20 requests at once stay within the monthly limit, and one over the maximum is refused`, async () => {
      const mine = await user();
      await billing.grant(mine, adminId, 100, currency, 'a grant');
      const most = ORBIT_MODELS_MAX_MONTHLY_LIMIT[currency];
      const code = (want: string) => (error: { getResponse(): { code: string } }) => { assert.equal(error.getResponse().code, want); return true; };
      await assert.rejects(pays(mine, most + 0.01), code('ORBIT_MODELS_LIMIT_TOO_HIGH'));
      await assert.rejects(pays(mine, null), code('ORBIT_MODELS_LIMIT_REQUIRED'));
      assert.equal((await billing.orbitModels(mine)).paying, false, 'nothing was changed');
      assert.equal((await pays(mine, most)).monthlyLimit, most);
      await assert.rejects(db.billingAccount.update({ where: { accountId: mine }, data: { modelsLimitMicros: null } }), 'nor does the table take paying without a limit');

      await pays(mine, LEFT[currency]);
      const { token } = await session(mine);
      // Every request uses 40 tokens more input than it was estimated at, and all the output it may.
      const over = 40;
      respond = (res, maxTokens) => void res.end(answer(EST + over, maxTokens));
      const answers = await Promise.all(Array.from({ length: 20 }, () => ask(token)));
      await settled(mine);
      respond = small;
      const done = BigInt(answers.filter(({ status }) => status === 200).length);
      assert.ok(done >= 2n, JSON.stringify(answers));
      const spent = await usedOf(mine);
      const estimateError = done * tokensCostMicros({ cachedInput: 0n, input: BigInt(over), output: 0n }, price);
      assert.ok(spent <= left + estimateError, `${spent} of ${left}, and ${estimateError} over the estimates`);
      assert.ok(spent > left - fullHold, 'and most of it can be used');
      await refused(token, 'ORBIT_MODELS_MONTHLY_LIMIT');

      await pays(mine, LEFT[currency] * 4);
      assert.equal((await ask(token)).status, 200, 'a higher limit lets it go on');
      await settled(mine);
      await pays(mine, LEFT[currency]);
      await refused(token, 'ORBIT_MODELS_MONTHLY_LIMIT');
      const { periodEndsAt } = (await availableForModels(db, mine, new Date()))!;
      const next = await availableForModels(db, mine, periodEndsAt);
      assert.deepEqual([next!.usedMicros, next!.availableMicros], [0n, left], 'and so does the next month');
    });

    await t.test(`(4) in ${currency} the free credit pays first, and the balance not at all while paying is off`, async () => {
      const mine = await user();
      await billing.grant(mine, adminId, 5, currency, 'a grant');
      const credit = await acceptOrbitModelsCredit(prisma, mine, new Date());
      const amount = BigInt(currency === 'CNY' ? ORBIT_MODELS_CREDIT_CNY : ORBIT_MODELS_CREDIT_USD);
      assert.deepEqual([credit.currency, credit.amount], [currency, String(amount)]);
      const { token } = await session(mine);
      const lastPaidFrom = async () => (await db.orbitModelUsage.findFirstOrThrow({ where: { accountId: mine }, orderBy: { sentAt: 'desc' } })).paidFrom;

      await pays(mine, 5);
      assert.equal((await ask(token)).status, 200);
      await settled(mine);
      assert.equal(await lastPaidFrom(), 'CREDIT', 'also while the balance pays');
      await pays(mine, null, false);
      await db.orbitModelUsage.updateMany({ where: { accountId: mine }, data: { chargedAmount: amount } });

      const before = await availableBalance(db, mine);
      await refused(token, 'ORBIT_MODELS_CREDIT_USED_UP');
      await refused(token, 'ORBIT_MODELS_CREDIT_USED_UP');
      await db.$transaction((tx) => chargeNow(tx, mine, new Date()));
      assert.deepEqual(await availableBalance(db, mine), before, 'the balance is what it was');
      assert.deepEqual([await db.orbitModelUsage.count({ where: { accountId: mine, paidFrom: 'BALANCE' } }), (await entriesOf(mine)).length], [0, 0]);

      await pays(mine, 5);
      assert.equal((await ask(token)).status, 200);
      await settled(mine);
      assert.equal(await lastPaidFrom(), 'BALANCE');
      assert.equal(await usedOf(mine), tokensCostMicros({ cachedInput: 0n, input: 10n, output: 3n }, price));
    });

    await t.test(`(5) in ${currency} a Free account's grant pays for models and also buys extra compute beyond its 10 included core-hours`, async () => {
      const mine = await user();
      const { token } = await session(mine);
      await refused(token, 'ORBIT_MODELS_CREDIT_NONE');
      await billing.grant(mine, adminId, 5, currency, 'a grant');
      await refused(token, 'ORBIT_MODELS_CREDIT_NONE');
      await pays(mine, 5);
      assert.equal((await ask(token)).status, 200);
      await settled(mine);
      const has = await availableBalance(db, mine);
      const leftAfterModel = 5_000_000n - await usedOf(mine);
      const expectedExtra = (leftAfterModel * BigInt(MILLICORE_MS_PER_CORE_HOUR)) / PRICE_LIST[currency].CORE_HOUR;
      assert.deepEqual(
        [has.usage?.extra, has.extraMillicoreMs, has.extraStopsAt],
        [0n, expectedExtra, 'BALANCE'],
        'Free balance also buys extra compute beyond the 10 included core-hours',
      );
      assert.equal(has.availableMicros, leftAfterModel);
      const periods = await db.billingPeriod.findMany({ where: { billingAccount: { accountId: mine } }, select: { plan: true, renews: true, priceMicros: true } });
      assert.deepEqual(periods, [{ plan: 'FREE', renews: false, priceMicros: 0n }], 'opens a FREE period and still no paid plan');
    });

    await t.test(`(6) in ${currency} with only one of the two switches on`, async () => {
      const mine = await user();
      await billing.grant(mine, adminId, 5, currency, 'a grant');
      await pays(mine, 5);
      const { token } = await session(mine);
      assert.equal((await ask(token)).status, 200);
      await settled(mine);
      const tomorrow = new Date(Date.now() + DAY_MS + 2 * HOUR_MS);
      try {
        // Orbit models without billing: the free credit alone pays, and there is none here.
        delete process.env[BILLING_ENABLED_ENV];
        await refused(token, 'ORBIT_MODELS_CREDIT_NONE');
        await billing.chargeDue(tomorrow);
        assert.deepEqual(await entriesOf(mine), [], 'nothing is charged while billing is off');
        // Billing without Orbit models: no request is served, and what was used before is charged.
        process.env[BILLING_ENABLED_ENV] = 'true';
        process.env[ORBIT_MODELS_FLAG] = 'false';
        const before = sent;
        assert.equal((await fetch(`${base}/api/gw/models/v1/messages`, { method: 'POST', headers: { 'x-api-key': token }, body: '{}' })).status, 404);
        assert.equal(sent, before);
        await billing.chargeDue(tomorrow);
        assert.equal(await chargedOf(mine), await usedOf(mine));
      } finally {
        process.env[BILLING_ENABLED_ENV] = 'true';
        process.env[ORBIT_MODELS_FLAG] = 'true';
      }
    });

    await t.test(`(7) in ${currency} Orbit's free model credit opens no FREE period and pays for no core-hours`, async () => {
      const mine = await user();
      await acceptOrbitModelsCredit(prisma, mine, new Date());
      const { token } = await session(mine);
      assert.equal((await ask(token)).status, 200);
      await settled(mine);
      assert.equal((await db.orbitModelUsage.findFirstOrThrow({ where: { accountId: mine } })).paidFrom, 'CREDIT');

      // Use 14 core-hours (4 beyond Free's 10 included) in a 1-second sandbox run.
      const runEnd = new Date();
      const runStart = new Date(runEnd.getTime() - 1_000);
      const cpu = 14 * 3_600_000;
      await db.managedSandbox.create({
        data: { accountId: mine, deploymentId: 'one', imageRef: 'postgres:17', pvcName: randomUUID(), cpu: 2000, memoryMiB: 1024, diskGiB: 4, runs: { create: { cpu, startedAt: runStart, endedAt: runEnd } } },
      });
      const tomorrow = new Date(Date.now() + DAY_MS + 2 * HOUR_MS);
      await billing.renewDue(tomorrow);
      await billing.chargeDue(tomorrow);
      await db.$transaction((tx) => openFreePeriod(tx, mine, tomorrow));

      assert.equal(await db.billingAccount.count({ where: { accountId: mine } }), 0, 'no billing account row');
      assert.equal(await db.billingPeriod.count({ where: { billingAccount: { accountId: mine } } }), 0, 'no FREE period opened');
      assert.equal(await db.billingEntry.count({ where: { billingAccount: { accountId: mine } } }), 0, 'no billing entries');
      const has = await availableBalance(db, mine);
      assert.deepEqual([has.availableMicros, has.extraMillicoreMs], [0n, 0n], 'no balance or extra compute');
      const limit = await computeLimit(prisma, { accountId: mine, asked: 'LINUX', cpu: 1000, at: new Date() });
      assert.equal(limit?.reason, 'CORE_HOURS', 'free model credit buys no core-hours');
      assert.ok((limit?.leftMillicoreMs ?? 0n) <= 0n, 'nothing left after the 14 core-hours');
    });

    await t.test(`(8) in ${currency} models and core-hours share a Free balance, each is charged once, and the model hold sees core-hours`, async () => {
      const mine = await user();
      const coreHourMicros = PRICE_LIST[currency].CORE_HOUR;
      const partialHold = tokensCostMicros({ cachedInput: 0n, input: BigInt(EST), output: 10_000n }, price);
      const expectedMaxTokens = maxOutputTokensThatFit(partialHold, BigInt(EST), price, 32_000);
      assert.ok(expectedMaxTokens < 32_000 && expectedMaxTokens >= 10_000, `partial hold caps output tokens: ${expectedMaxTokens}`);
      const grantMicros = 11n * coreHourMicros + partialHold;
      await billing.grant(mine, adminId, Number(grantMicros) / 1_000_000, currency, 'shared grant');
      await pays(mine, 50);
      const period = await db.billingPeriod.findFirstOrThrow({ where: { billingAccount: { accountId: mine } } });
      assert.equal(period.plan, 'FREE');

      // Wait just over a second so the sandbox run starts strictly after the FREE period opened.
      await sleep(1_100);
      const runEnd1 = new Date();
      const runStart1 = new Date(runEnd1.getTime() - 1_000);
      assert.ok(runStart1 >= period.startsAt, 'first run is inside the FREE period');
      await db.managedSandbox.create({
        data: {
          accountId: mine, deploymentId: 'one', imageRef: 'postgres:17', pvcName: randomUUID(), cpu: 2000, memoryMiB: 1024, diskGiB: 4,
          runs: { create: { cpu: 21 * 3_600_000, startedAt: runStart1, endedAt: runEnd1 } },
        },
      });
      assert.equal((await availableForModels(db, mine, new Date()))!.availableMicros, partialHold, 'balance left after 11 extra core-hours');

      const { token } = await session(mine);
      lastMaxTokens = 0;
      assert.equal((await ask(token)).status, 200);
      assert.equal(lastMaxTokens, expectedMaxTokens, 'model hold saw the balance left after core-hours');
      await settled(mine);
      const modelCost = await usedOf(mine);
      assert.ok(modelCost > 0n, 'model request settled with a non-zero cost');

      // A second sandbox run uses 1 more extra core-hour, leaving less than the 4,000-token minimum hold.
      const runEnd2 = new Date();
      const runStart2 = new Date(runEnd2.getTime() - 1_000);
      await db.managedSandbox.create({
        data: {
          accountId: mine, deploymentId: 'one', imageRef: 'postgres:17', pvcName: randomUUID(), cpu: 2000, memoryMiB: 1024, diskGiB: 4,
          runs: { create: { cpu: 1 * 3_600_000, startedAt: runStart2, endedAt: runEnd2 } },
        },
      });
      await refused(token, 'ORBIT_MODELS_BALANCE_EMPTY');

      const tomorrow = new Date(Date.now() + DAY_MS + 2 * HOUR_MS);
      const another = new BillingService(prisma);
      await Promise.all([billing.chargeDue(tomorrow), another.chargeDue(tomorrow)]);
      await billing.chargeDue(tomorrow);

      const allEntries = await db.billingEntry.findMany({ where: { billingAccount: { accountId: mine } }, select: { kind: true, amountMicros: true } });
      const sumKind = (kind: string) => allEntries.filter((e) => e.kind === kind).reduce((sum, e) => sum + e.amountMicros, 0n);
      const totalExtraCompute = 12n * coreHourMicros;
      assert.equal(sumKind('CHARGE'), -totalExtraCompute, 'core-hours charged once');
      assert.equal(sumKind('MODEL'), -modelCost, 'model use charged once');
      const balanceSum = allEntries.reduce((sum, e) => sum + e.amountMicros, 0n);
      assert.equal(balanceSum, grantMicros - totalExtraCompute - modelCost, 'ledger equals grant minus each charge once');
      assert.equal((await availableBalance(db, mine, tomorrow)).availableMicros, balanceSum, 'nothing deducted twice after charging');
    });

    await t.test(`(9) in ${currency} Admin > Billing lists the same available balance, before and after the charge`, async () => {
      const mine = await user();
      await billing.grant(mine, adminId, 50, currency, 'a grant');
      const now = new Date();
      const uses = (state: 'SETTLED' | 'HELD', amount: bigint, holdExpiresAt: Date, over: { paidFrom?: string; currency?: BillingCurrency } = {}) => db.orbitModelUsage.create({
        data: {
          accountId: mine, userId: mine, model: 'deepseek-flash', state, currency, cachedInputPrice: price.cachedInput, inputPrice: price.input,
          outputPrice: price.output, estimatedInputTokens: 1n, heldMaxTokens: 4_000, heldAmount: amount, paidFrom: 'BALANCE', sentAt: now, holdExpiresAt,
          ...(state === 'SETTLED' ? { chargedAmount: amount, deepseekCost: amount, endedAt: now } : {}), ...over,
        },
      });
      const soon = new Date(now.getTime() + HOUR_MS);
      const listed = async (at: Date) => (await adminBillingAccounts(db, at)).find(({ id }) => id === mine)!.available;
      const same = async (at: Date, micros: bigint, what: string) => {
        assert.equal((await availableBalance(db, mine, at)).availableMicros, micros, what);
        assert.equal(await listed(at), Number(micros) / 1_000_000, `${what}, in the list`);
      };
      const all = 50_000_000n;
      await same(now, all, 'the grant');
      await uses('SETTLED', 2_000_000n, soon);
      await uses('HELD', 300_000n, soon);
      await uses('HELD', 40_000n, now);
      await uses('SETTLED', 5_000n, soon, { paidFrom: 'CREDIT' });
      await uses('SETTLED', 600n, soon, { currency: currency === 'USD' ? 'CNY' : 'USD' });
      await same(now, all - 2_300_000n, 'less what was used and what is held');
      const tomorrow = new Date(now.getTime() + DAY_MS + 2 * HOUR_MS);
      await billing.chargeDue(tomorrow);
      assert.ok(await chargedOf(mine) >= 2_000_000n, 'the use is charged');
      await same(tomorrow, all - 2_000_000n, 'and once after the charge');
    });
  }
});
