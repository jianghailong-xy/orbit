/**
 * The free credit for Orbit models and the server's daily limit on free use (docs/orbit-models-design.md §6.1), on real
 * PostgreSQL, through the production routes and gateway with a stand-in DeepSeek.
 *
 *   bash scripts/run-pg-spec.sh src/apiserver/src/providers/orbit-models-credit.pg.spec.ts
 *
 *  (1) Acceptances at the same moment give one credit of $0.50 for 30 days; a session acting for the person, an access
 *      token and a team are refused with nothing written.
 *  (2) Use stops at $0.50 with its code, and after 30 days with its code. Accepting again gives nothing more.
 *  (3) The credit never turns into other spending, and use paid from the balance never counts against it.
 *  (4) The daily limit counts DeepSeek's cost, open holds included, over every account; it refuses the next free request
 *      with its code, leaves paid use alone, and opens again on the next UTC day. Requests at once never pass it.
 *  (5) Erasing the person removes the credit.
 *  (6) With the switch off nothing can be accepted.
 */
import 'reflect-metadata';

import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { createServer, type ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';
import test from 'node:test';
import { setTimeout as sleep } from 'node:timers/promises';

import { Module } from '@nestjs/common';
import { NestFactory, Reflector } from '@nestjs/core';
import { JwtService } from '@nestjs/jwt';
import { ORBIT_MODEL_PRICES, type OrbitModelsCredit, uuidToBase62 } from '@orbit/shared';
import { Client } from 'pg';

import { AccountMemberships } from '../auth/account-memberships';
import { JwtAuthGuard } from '../auth/jwt-auth.guard';
import { PAT_SCOPES, PatService } from '../auth/pat.service';
import { FilesService } from '../files/files.service';
import { prismaClientFor } from '../prisma/prisma-client';
import { PrismaService } from '../prisma/prisma.service';
import { assertCoordinatorPgUrlIsIsolated, verifyCoordinatorPgIdentity } from '../projects/coordinator-pg-test-safety';
import { AccountClosure } from '../users/account-closure';
import { AccountPurge } from '../users/account-purge';
import { mintOrbitModelToken, ORBIT_MODELS_FLAG, ORBIT_MODELS_KEY_ENV, ORBIT_MODELS_PROVIDER_SLUG } from './orbit-models';
import { freeUseOnDay, ORBIT_MODELS_FREE_DAILY_LIMIT_ENV, orbitModelsFreeDailyLimit } from './orbit-models-credit';
import { OrbitModelsCreditController } from './orbit-models-credit.controller';
import { OrbitModelsGatewayController } from './orbit-models-gateway.controller';
import { OrbitModelsGatewayService } from './orbit-models-gateway.service';
import { estimateOrbitModelsInput, orbitModelsRequest } from './orbit-models-request';
import { tokensCostMicros, toStoredPrice } from './orbit-models-usage';

const URL_ = process.env.COORDINATOR_PG_URL;
const suite = URL_ ? test : test.skip;
const DAY_MS = 24 * 60 * 60 * 1000;
const FLASH = toStoredPrice(ORBIT_MODEL_PRICES.USD['deepseek-flash']);
const BODY = { model: 'deepseek-flash', max_tokens: 32_000, stream: true, messages: [{ role: 'user', content: 'hello' }] };
const EST = BigInt(estimateOrbitModelsInput(orbitModelsRequest(BODY, 'deepseek-flash', '')));
/** What a full request holds, at the off-peak price; at DeepSeek's peak price it is twice that. */
const FULL_HOLD = tokensCostMicros({ cachedInput: 0n, input: EST, output: 32_000n }, FLASH);
const PEAK = { cachedInput: 6_000n, input: 300_000n, output: 1_200_000n };
const PEAK_HOLD = tokensCostMicros({ cachedInput: 0n, input: EST, output: 32_000n }, PEAK);

const usd = (micros: bigint) => `${micros / 1_000_000n}.${(micros % 1_000_000n).toString().padStart(6, '0')}`;
const sse = (...events: Array<Record<string, unknown>>) => events.map((e) => `event: ${e.type}\ndata: ${JSON.stringify(e)}\n\n`).join('');
/** A whole answer that used this much. */
const answer = (input: number, output: number) => sse(
  { type: 'message_start', message: { id: 'msg_1', model: 'deepseek-flash', usage: { input_tokens: input, output_tokens: 0 } } },
  { type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text: 'hi' } },
  { type: 'message_delta', delta: { stop_reason: 'end_turn' }, usage: { input_tokens: input, output_tokens: output } },
  { type: 'message_stop' },
);

suite('the free credit for Orbit models, and the daily limit on free use', { timeout: 600_000 }, async (t) => {
  assertCoordinatorPgUrlIsIsolated(URL_);
  const sql = new Client({ connectionString: URL_ });
  await sql.connect();
  await verifyCoordinatorPgIdentity(sql);
  const db = prismaClientFor(URL_!);
  const prisma = db as unknown as PrismaService;
  process.env[ORBIT_MODELS_FLAG] = 'true';
  process.env[ORBIT_MODELS_KEY_ENV] = 'sk-orbit-models-credit-pg';

  let sent = 0;
  let respond: (res: ServerResponse) => void | Promise<void> = (res) => void res.end(answer(10, 3));
  const upstream = createServer((req, res) => {
    req.resume();
    req.on('end', () => {
      sent += 1;
      res.writeHead(200, { 'content-type': 'text/event-stream' });
      void respond(res);
    });
  });
  await new Promise<void>((resolve) => upstream.listen(0, '127.0.0.1', resolve));
  // As the server makes it: what an account has is what the service reads itself.
  const gateway = new OrbitModelsGatewayService(prisma, `http://127.0.0.1:${(upstream.address() as AddressInfo).port}`);
  const deployedFunds = gateway.funds;

  const jwt = new JwtService({ secret: randomUUID() });
  const memberships = new AccountMemberships(prisma);
  const pats = new PatService(prisma);
  @Module({
    controllers: [OrbitModelsGatewayController, OrbitModelsCreditController],
    providers: [
      Reflector,
      { provide: OrbitModelsGatewayService, useValue: gateway },
      { provide: PrismaService, useValue: prisma },
      { provide: JwtService, useValue: jwt },
      { provide: PatService, useValue: pats },
      { provide: AccountMemberships, useValue: memberships },
      {
        provide: JwtAuthGuard,
        useFactory: (r: Reflector) => new JwtAuthGuard(jwt, r, pats, undefined, undefined, undefined, memberships),
        inject: [Reflector],
      },
    ],
  })
  class TestDoors {}
  const app = await NestFactory.create(TestDoors, { bodyParser: false, logger: false, abortOnError: false });
  app.setGlobalPrefix('api');
  await app.listen(0, '127.0.0.1');
  const base = (await app.getUrl()).replace('[::1]', '127.0.0.1');

  t.after(async () => {
    delete process.env[ORBIT_MODELS_FLAG];
    delete process.env[ORBIT_MODELS_KEY_ENV];
    delete process.env[ORBIT_MODELS_FREE_DAILY_LIMIT_ENV];
    await app.close();
    upstream.closeAllConnections();
    await new Promise((resolve) => upstream.close(resolve));
    await db.$disconnect();
    await sql.end();
  });

  async function person(name: string) {
    const id = randomUUID();
    const email = `${name}-${id}@orbit-models-credit.invalid`;
    await db.user.create({ data: { id, email, name, passwordHash: 'x' } });
    return { id, bearer: await jwt.signAsync({ sub: id, email }) };
  }

  async function team(ownerId: string) {
    const id = randomUUID();
    await db.account.create({ data: { id, kind: 'TEAM', plan: 'TEAM', name: 'Team', slug: `team-${id}`, members: { create: { userId: ownerId, role: 'OWNER' } } } });
    return id;
  }

  /** A session of `userId`'s on Orbit models in `accountId`, and its token. */
  async function session(accountId: string, userId = accountId) {
    const row = await db.session.create({
      data: { ownerId: accountId, requestedById: userId, creatorId: userId, prompt: 'x', title: 'x', provider: ORBIT_MODELS_PROVIDER_SLUG, model: 'deepseek-flash' },
    });
    return mintOrbitModelToken(db, row, new Date());
  }

  async function accept(bearer: string, headers: Record<string, string> = {}) {
    const res = await fetch(`${base}/api/orbit-models/credit`, { method: 'POST', headers: { authorization: `Bearer ${bearer}`, ...headers } });
    return { status: res.status, body: await res.json() as OrbitModelsCredit & { code?: string } };
  }

  async function ask(token: string) {
    const res = await fetch(`${base}/api/gw/models/v1/messages`, {
      method: 'POST', headers: { 'x-api-key': token, 'content-type': 'application/json' }, body: JSON.stringify(BODY),
    });
    const text = await res.text();
    return { status: res.status, retry: res.headers.get('x-should-retry'), error: res.ok ? null : (JSON.parse(text) as { error: { type: string; code?: string; message: string } }).error };
  }

  /** Refused with a 402 `billing_error`, which ends OpenCode's turn at once (§11.4), and this code; DeepSeek not asked. */
  async function refused(token: string, code: string) {
    const before = sent;
    const got = await ask(token);
    assert.deepEqual([got.status, got.error?.type, got.error?.code, got.retry], [402, 'billing_error', code, 'false'], got.error?.message);
    assert.equal(sent, before, 'nothing was sent to DeepSeek');
  }

  const credits = (userId: string) => db.orbitModelCredit.count({ where: { userId } });

  /** Use already settled on an account, as the gateway leaves it. */
  const used = (accountId: string | null, at: Date, amount: bigint, over: { paidFrom?: string; deepseekCost?: bigint } = {}) => db.orbitModelUsage.create({
    data: {
      accountId, userId: accountId, model: 'deepseek-flash', state: 'SETTLED', currency: 'USD',
      cachedInputPrice: FLASH.cachedInput, inputPrice: FLASH.input, outputPrice: FLASH.output,
      estimatedInputTokens: 1n, heldMaxTokens: 4_000, heldAmount: amount, chargedAmount: amount, deepseekCost: amount,
      sentAt: at, holdExpiresAt: at, endedAt: at, ...over,
    },
  });

  await t.test('(1) acceptances at once give one credit; a session, an access token and a team are refused', async () => {
    const ada = await person('ada');
    const before = Date.now();
    const answers = await Promise.all(Array.from({ length: 10 }, () => accept(ada.bearer)));
    assert.deepEqual(answers.map((a) => a.status), Array(10).fill(200));
    for (const { body } of answers) assert.deepEqual(body, answers[0].body, 'every one answers the same credit');
    const given = answers[0].body;
    assert.deepEqual([given.currency, given.amount], ['USD', '500000']);
    assert.ok(Date.parse(given.acceptedAt) >= before - 1 && Date.parse(given.acceptedAt) <= Date.now());
    assert.equal(Date.parse(given.endsAt) - Date.parse(given.acceptedAt), 30 * DAY_MS);
    assert.equal(await credits(ada.id), 1);

    const bob = await person('bob');
    const acting = await accept(bob.bearer, { 'x-orbit-session-id': uuidToBase62(randomUUID()) });
    assert.deepEqual([acting.status, acting.body.code], [403, 'ORBIT_MODELS_OWNER_CHANNEL_ONLY']);
    const pat = await pats.issue(bob.id, { name: 'everything', scopes: [...PAT_SCOPES], expiresInDays: 7, createdVia: 'WEB' });
    const byToken = await accept(pat.token);
    assert.deepEqual([byToken.status, byToken.body.code], [403, 'OWNER_INTERACTIVE_CREDENTIAL_REQUIRED']);
    const teamId = await team(bob.id);
    const forTeam = await accept(bob.bearer, { 'x-orbit-account': teamId });
    assert.deepEqual([forTeam.status, forTeam.body.code], [403, 'ORBIT_MODELS_CREDIT_PERSONAL_ONLY']);
    // The credential an agent's session holds for the gateway signs nobody in.
    assert.equal((await accept(await session(bob.id))).status, 401);
    assert.equal(await credits(bob.id), 0);
    await assert.rejects(sql.query(
      `INSERT INTO orbit_model_credit (user_id, currency, amount, accepted_at, ends_at) VALUES ($1, 'USD', 500000, now(), now())`, [teamId],
    ), /foreign key/, 'the table itself has no place for a team');

    // And with no credit there is nothing to use: in their own account, and in the team, whose owner then has one.
    await refused(await session(bob.id), 'ORBIT_MODELS_CREDIT_NONE');
    assert.equal((await accept(bob.bearer)).status, 200);
    await refused(await session(teamId, bob.id), 'ORBIT_MODELS_CREDIT_NONE');
    assert.equal((await ask(await session(bob.id))).status, 200);
  });

  await t.test('(2) use stops at $0.50 with its code, and after 30 days with its code; accepting again gives nothing more', async () => {
    const cy = await person('cy');
    const { body: given } = await accept(cy.bearer);
    const token = await session(cy.id);
    // Each answer uses 200,000 tokens of input and 20,000 of output: $0.042.
    respond = (res) => void res.end(answer(200_000, 20_000));
    let served = 0;
    while ((await ask(token)).status === 200) assert.ok((served += 1) < 50, 'the credit ends');
    respond = (res) => void res.end(answer(10, 3));
    const spent = (await db.orbitModelUsage.aggregate({ where: { accountId: cy.id, state: 'SETTLED' }, _sum: { chargedAmount: true } }))._sum.chargedAmount!;
    // The last answer cost more than its lowered hold: the estimate of this short prompt was far below what was reported.
    assert.equal(served, 12);
    assert.equal(spent, 504_000n);
    await refused(token, 'ORBIT_MODELS_CREDIT_USED_UP');

    const again = await accept(cy.bearer);
    assert.deepEqual([again.status, again.body], [200, given]);
    await refused(token, 'ORBIT_MODELS_CREDIT_USED_UP');

    // To the last millionth: enough for exactly 4,000 tokens of output is served, and one millionth less is not.
    const least = tokensCostMicros({ cachedInput: 0n, input: EST, output: 4_000n }, FLASH);
    const dee = await person('dee');
    await accept(dee.bearer);
    await used(dee.id, new Date(), 500_000n - least);
    respond = (res) => void res.end(sse({ type: 'error', error: { type: 'overloaded_error', message: 'x' } }));
    assert.equal((await ask(await session(dee.id))).status, 529, 'it reached DeepSeek, which charged nothing');
    respond = (res) => void res.end(answer(10, 3));
    await used(dee.id, new Date(), 1n);
    await refused(await session(dee.id), 'ORBIT_MODELS_CREDIT_USED_UP');

    // The rest is only held: said as such, and usable once the request that holds it has ended.
    const eve = await person('eve');
    await accept(eve.bearer);
    await used(eve.id, new Date(), 500_000n - FULL_HOLD);
    let release!: () => void;
    const gate = new Promise<void>((resolve) => { release = resolve; });
    respond = async (res) => { await gate; res.end(answer(10, 3)); };
    const before = sent;
    const first = ask(await session(eve.id));
    while (sent === before) await sleep(5);
    await refused(await session(eve.id), 'ORBIT_MODELS_CREDIT_HELD');
    release();
    assert.equal((await first).status, 200);
    respond = (res) => void res.end(answer(10, 3));
    assert.equal((await ask(await session(eve.id))).status, 200);

    // 30 days: served until its last moment, refused from its end.
    const fay = await person('fay');
    const { body: fays } = await accept(fay.bearer);
    const fayToken = await session(fay.id);
    gateway.clock = () => new Date(Date.parse(fays.endsAt) - 1);
    assert.equal((await ask(fayToken)).status, 200);
    gateway.clock = () => new Date(fays.endsAt);
    await refused(fayToken, 'ORBIT_MODELS_CREDIT_ENDED');
    assert.deepEqual((await accept(fay.bearer)).body, fays, 'accepting again does not begin another 30 days');
    await refused(fayToken, 'ORBIT_MODELS_CREDIT_ENDED');
    gateway.clock = () => new Date();
  });

  await t.test('(3) the credit never turns into other spending, and paid use never counts against it', async () => {
    const gil = await person('gil');
    await accept(gil.bearer);
    const token = await session(gil.id);
    // An account that pays, with a spend cap set, and that has paid for Orbit models before.
    await db.account.update({ where: { id: gil.id }, data: { plan: 'PRO', spendCapCents: 100_000 } });
    await used(gil.id, new Date(), 40_000_000n, { paidFrom: 'BALANCE' });
    assert.equal((await ask(token)).status, 200, '$40 paid from the balance leaves the credit as it was');
    const row = await db.orbitModelUsage.findFirstOrThrow({ where: { accountId: gil.id, heldMaxTokens: 32_000 } });
    assert.equal(row.paidFrom, 'CREDIT');
    assert.equal(row.heldAmount, FULL_HOLD, 'held in full');
    await used(gil.id, new Date(), 500_000n);
    await refused(token, 'ORBIT_MODELS_CREDIT_USED_UP');
    assert.equal(await db.orbitModelUsage.count({ where: { accountId: gil.id, paidFrom: 'BALANCE' } }), 1, 'nothing more was paid from the balance');
    // Paid use subtracts only what was paid: $41 paid in, $40 of it used.
    gateway.funds = async () => ({ currency: 'USD', gross: 41_000_000n, paying: true });
    assert.equal((await ask(token)).status, 200);
    gateway.funds = deployedFunds;
    assert.equal(await db.orbitModelUsage.count({ where: { accountId: gil.id, paidFrom: 'BALANCE' } }), 2);
  });

  await t.test("(4) the daily limit: DeepSeek's cost with open holds, over every account, until the next UTC day", async () => {
    const env = ORBIT_MODELS_FREE_DAILY_LIMIT_ENV;
    for (const [value, want] of [[undefined, 50_000_000n], ['', 50_000_000n], ['$20', 50_000_000n], ['-1', 50_000_000n], ['0', 0n], ['20', 20_000_000n], [' 12.5 ', 12_500_000n], ['0.000001', 1n]] as const) {
      if (value === undefined) delete process.env[env];
      else process.env[env] = value;
      assert.equal(orbitModelsFreeDailyLimit(), want, String(value));
    }
    delete process.env[env];

    // People whose credit runs through these days. 2027-01-05 is a Tuesday: 02:00 UTC is peak and 12:00 is not.
    const people = await Promise.all(['hal', 'ivy', 'jo', 'kim', 'lee', 'mo'].map(person));
    const day = Date.UTC(2027, 0, 5);
    const at = (hours: number, minutes = 0) => new Date(day + (hours * 60 + minutes) * 60_000);
    for (const { bearer, id } of people) {
      await accept(bearer);
      await db.orbitModelCredit.update({ where: { userId: id }, data: { acceptedAt: at(-24), endsAt: at(29 * 24) } });
    }
    const tokens = await Promise.all(people.map(({ id }) => session(id)));
    const total = (when: Date) => db.$transaction((tx) => freeUseOnDay(tx, when));

    // A settled request counts what DeepSeek charged, twice the person's price at peak, and not what the person paid.
    gateway.clock = () => at(2);
    respond = (res) => void res.end(answer(100_000, 1_000));
    assert.equal((await ask(tokens[0])).status, 200);
    const charged = tokensCostMicros({ cachedInput: 0n, input: 100_000n, output: 1_000n }, FLASH);
    assert.equal(await total(at(2)), 2n * charged);

    // An open hold counts at the most it can cost: the peak price now, and also shortly before peak hours begin.
    let release!: () => void;
    let gate = new Promise<void>((resolve) => { release = resolve; });
    respond = async (res) => { await gate; res.end(answer(10, 3)); };
    const small = tokensCostMicros({ cachedInput: 0n, input: 10n, output: 3n }, PEAK);
    const before = sent;
    const first = ask(tokens[0]);
    while (sent === before) await sleep(5);
    assert.equal(await total(at(2)), 2n * charged + PEAK_HOLD);

    // The limit leaves room for one more hold and a millionth short of two: the next is served, the one after refused,
    // whichever account asks, and nothing of the refused one stays.
    process.env[env] = usd(2n * charged + 3n * PEAK_HOLD - 1n);
    const second = ask(tokens[1]);
    while (sent === before + 1) await sleep(5);
    await refused(tokens[2], 'ORBIT_MODELS_FREE_DAILY_LIMIT');
    await refused(tokens[0], 'ORBIT_MODELS_FREE_DAILY_LIMIT');
    assert.equal(await db.orbitModelUsage.count({ where: { accountId: people[2].id } }), 0);
    // Paid use is neither refused nor counted.
    const counted = await total(at(2));
    gateway.funds = async () => ({ currency: 'USD', gross: 10_000_000n, paying: true });
    const paid = ask(tokens[2]);
    while (sent === before + 2) await sleep(5);
    gateway.funds = deployedFunds;
    assert.equal(await total(at(2)), counted);
    // Once they settle at little, there is room again.
    release();
    assert.deepEqual((await Promise.all([first, second, paid])).map((r) => r.status), [200, 200, 200]);
    assert.equal(await total(at(2)), 2n * charged + 2n * small);
    respond = (res) => void res.end(answer(10, 3));
    assert.equal((await ask(tokens[2])).status, 200);

    // Reached: refused to the last moment of the UTC day, and open from the first of the next.
    process.env[env] = usd(await total(at(2)));
    gateway.clock = () => new Date(at(24).getTime() - 1);
    await refused(tokens[3], 'ORBIT_MODELS_FREE_DAILY_LIMIT');
    gateway.clock = () => at(24);
    process.env[env] = usd(PEAK_HOLD);
    assert.equal(await total(at(24)), 0n);
    assert.equal((await ask(tokens[3])).status, 200);

    // A hold a dead server left stops counting when it expires, as it does for the person.
    const later = (hours: number, minutes = 0) => at(48 + hours, minutes);
    // 00:30 may run into the peak hours of 01:00; 12:00 may not.
    gate = new Promise<void>((resolve) => { release = resolve; });
    respond = async (res) => { await gate; res.end(answer(10, 3)); };
    process.env[env] = '50';
    gateway.clock = () => later(0, 30);
    let count = sent;
    const early = ask(tokens[4]);
    while (sent === count) await sleep(5);
    assert.equal(await total(later(0, 30)), PEAK_HOLD);
    assert.equal(await total(later(0, 46)), 0n);
    release();
    await early;
    const settledEarly = await total(later(12));
    gate = new Promise<void>((resolve) => { release = resolve; });
    gateway.clock = () => later(12);
    count = sent;
    const noon = ask(tokens[4]);
    while (sent === count) await sleep(5);
    assert.equal(await total(later(12)), settledEarly + FULL_HOLD);
    release();
    await noon;

    // A request that settles while the day is added up is in the sum all the same: here, right after the first read.
    const racing = at(6 * 24);
    const heldRow = await used(people[5].id, racing, 0n);
    await db.orbitModelUsage.update({
      where: { id: heldRow.id }, data: { state: 'HELD', heldDeepseekCost: 700n, endedAt: null, holdExpiresAt: new Date(racing.getTime() + 60_000) },
    });
    let settledDuring = false;
    const reads = new Proxy(db.orbitModelUsage, {
      get: (target, method) => async (...args: unknown[]) => {
        const read = await (target as unknown as Record<PropertyKey, (...a: unknown[]) => Promise<unknown>>)[method](...args);
        if (!settledDuring) {
          settledDuring = true;
          await db.orbitModelUsage.update({ where: { id: heldRow.id }, data: { state: 'SETTLED', deepseekCost: 600n } });
        }
        return read;
      },
    });
    assert.equal(await freeUseOnDay({ orbitModelUsage: reads } as never, racing), 700n);
    assert.ok(settledDuring);
    assert.equal(await total(racing), 600n);

    // Every account at once, with room for three holds: three are served, never a fourth.
    gate = new Promise<void>((resolve) => { release = resolve; });
    const race = () => at(4 * 24 - 12);
    gateway.clock = race;
    process.env[env] = usd(4n * FULL_HOLD - 1n);
    count = sent;
    const all = [...tokens, ...tokens].map((token) => ask(token));
    let done = 0;
    for (const each of all) void each.then(() => { done += 1; });
    while (done < 9) await sleep(5);
    assert.equal(sent - count, 3);
    assert.equal(await total(race()), 3n * FULL_HOLD);
    release();
    const outcomes = await Promise.all(all);
    assert.equal(outcomes.filter((r) => r.status === 200).length, 3);
    assert.equal(outcomes.filter((r) => r.error?.code === 'ORBIT_MODELS_FREE_DAILY_LIMIT').length, 9);
    delete process.env[env];
    gateway.clock = () => new Date();
    respond = (res) => void res.end(answer(10, 3));
  });

  await t.test('(5) erasing the person removes the credit', async () => {
    const ned = await person('ned');
    await accept(ned.bearer);
    assert.equal((await ask(await session(ned.id))).status, 200);
    const usage = await db.orbitModelUsage.findFirstOrThrow({ where: { accountId: ned.id } });
    await new AccountClosure(prisma).close(ned.id);
    await db.user.update({ where: { id: ned.id }, data: { closedAt: new Date(Date.now() - 8 * DAY_MS) } });
    const total = await db.orbitModelCredit.count();
    assert.ok(await new AccountPurge(prisma, new FilesService(prisma, { dir: '/nonexistent', storage: 'local' })).purge(ned.id));
    assert.equal(await credits(ned.id), 0);
    assert.equal(await db.orbitModelCredit.count(), total - 1, "nobody else's went");
    const kept = await db.orbitModelUsage.findUniqueOrThrow({ where: { id: usage.id } });
    assert.deepEqual([kept.accountId, kept.userId, kept.sessionId, kept.deepseekCost], [null, null, null, usage.deepseekCost], "the day's cost stays, naming nobody");
  });

  await t.test('(6) with the switch off nothing can be accepted', async () => {
    const oz = await person('oz');
    for (const value of [undefined, '', 'false', '1']) {
      if (value === undefined) delete process.env[ORBIT_MODELS_FLAG];
      else process.env[ORBIT_MODELS_FLAG] = value;
      assert.equal((await accept(oz.bearer)).status, 404, String(value));
    }
    process.env[ORBIT_MODELS_FLAG] = 'true';
    assert.equal(await credits(oz.id), 0);
    assert.equal((await accept(oz.bearer)).status, 200);
  });
});
