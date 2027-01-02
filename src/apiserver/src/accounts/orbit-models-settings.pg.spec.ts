/**
 * Who sets how Orbit models are paid for (docs/orbit-models-design.md §6.2, rule 6): whether the balance pays, the monthly limit
 * and "continue". The whole application in this process, on a PostgreSQL that `scripts/run-pg-spec.sh` migrates from empty, once
 * in dollars and once in yuan:
 *
 *   bash scripts/run-pg-spec.sh src/apiserver/src/accounts/orbit-models-settings.pg.spec.ts
 *
 *  (1) An owner of a personal account and of a team reads and changes them; all three are off to begin with, and each change
 *      is in the audit log once. The limit is required while paying, and at most $100 or ¥700.
 *  (2) A team's administrator, member and viewer, somebody outside it, an administrator of the server, every access token, a
 *      runner and a session acting for the owner are refused each setting, and nothing is written.
 *  (3) With either switch off there are no such settings.
 */
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import test from 'node:test';

import { JwtService } from '@nestjs/jwt';
import type { PrismaClient } from '@prisma/client';
import { Client } from 'pg';

import { call, type Reply } from '../auth/pat-test-apiserver';
import { censusFixtures, runnerTokenOf, type CensusAccount } from '../auth/tenant-isolation-fixtures';
import { prismaClientFor } from '../prisma/prisma-client';
import type { PrismaService } from '../prisma/prisma.service';
import { assertCoordinatorPgUrlIsIsolated, verifyCoordinatorPgIdentity } from '../projects/coordinator-pg-test-safety';
import '../test-support/daemon-routes-over-http';
import { bootDriveChatApp, type DriveChatApp } from '../test-support/drive-chat-cloud-app';

const URL_ = process.env.COORDINATOR_PG_URL;
const RUN = randomUUID().slice(0, 8);
const ROUTE = '/api/account/orbit-models';
const OFF = { paying: false, monthlyLimit: null, continueOnQuota: false };

test('only an owner sets how Orbit models are paid for', { skip: !URL_, concurrency: 1, timeout: 600_000 }, async (t) => {
  const url = URL_!;
  assertCoordinatorPgUrlIsIsolated(url);
  const sql = new Client({ connectionString: url, connectionTimeoutMillis: 5_000 });
  await sql.connect();
  const db: PrismaClient = prismaClientFor(url);
  let booted: DriveChatApp | undefined;
  t.after(async () => {
    await booted?.close();
    await db.$disconnect().catch(() => undefined);
    await sql.end().catch(() => undefined);
  });
  await verifyCoordinatorPgIdentity(sql);
  const secret = `orbit-models-${randomUUID()}`;
  booted = await bootDriveChatApp({
    url, scratch: __dirname, label: 'orbit-models-settings', cloud: 'on', prisma: db as unknown as PrismaService,
    env: {
      JWT_SECRET: secret, PROVIDER_SECRET_KEY: secret, MODEL_CATALOG_URL: 'http://127.0.0.1:9/', ORBIT_BILLING_ENABLED: 'true',
      ORBIT_MODELS_ENABLED: 'true', ORBIT_MODELS_DEEPSEEK_API_KEY: 'sk-orbits-own',
    },
  });
  const { server } = booted;
  const { api, ok, idOf, account, runner } = censusFixtures({ run: RUN, db, sql, server, jwt: new JwtService({ secret }) });

  const inTeam = (who: CensusAccount, accountId: string): CensusAccount => ({ ...who, accountId });
  const refused = (reply: Reply, status: number, code?: string) => {
    assert.equal(reply.status, status, reply.text.slice(0, 400));
    if (code) assert.equal(reply.json?.code, code, reply.text.slice(0, 400));
  };
  const read = async (who: CensusAccount) => ok(await api(who, 'GET', ROUTE), 'the settings').json;
  const settings = ({ paying, monthlyLimit, continueOnQuota }: typeof OFF) => ({ paying, monthlyLimit, continueOnQuota });
  const joins = async (owner: CensusAccount, who: CensusAccount, role: string) => {
    const invited = ok(await api(owner, 'POST', '/api/account/invites', { email: who.email, role }), 'an invitation').json;
    ok(await api(who, 'POST', '/api/accounts/invites/accept', { token: invited.link.split('#')[1] }), 'joining');
  };
  const tokenOf = async (who: CensusAccount) =>
    ok(await api({ ...who }, 'POST', '/api/access-tokens', { name: randomUUID(), scopes: ['tasks:read', 'tasks:write'] }), 'a token').json.token as string;
  const written = async () => (await sql.query(
    `SELECT (SELECT jsonb_agg(to_jsonb(b) ORDER BY b.id) FROM billing_account b) AS accounts,
            (SELECT count(*)::int FROM activity WHERE type LIKE '%orbit_models_changed') AS changes`)).rows[0];

  const admin = await account('admin', 'ADMIN');
  for (const [currency, max] of [['USD', 100], ['CNY', 700]] as const) {
    const name = (who: string) => `${who}-${currency.toLowerCase()}`;
    const olga = await account(name('olga'), 'MEMBER');
    const team = idOf(await api(olga, 'POST', '/api/accounts', { name: `Harbor ${currency} ${RUN}` }), 'a team');
    const owner = inTeam(olga, team);
    const grant = async (accountId: string) =>
      ok(await api(admin, 'POST', `/api/admin/accounts/${accountId}/grants`, { amount: 30, currency, reason: 'a grant' }), 'a grant');

    await t.test(`(1) an owner reads and changes them, in ${currency}`, async () => {
      for (const who of [olga, owner]) {
        refused(await api(who, 'PUT', ROUTE, { paying: true, monthlyLimit: 5, continueOnQuota: false }), 409, 'ORBIT_MODELS_NO_BALANCE');
        await grant(who.accountId ?? who.userId);
        const before = await written();
        assert.deepEqual(settings(await read(who)), OFF, 'all three are off to begin with');
        refused(await api(who, 'PUT', ROUTE, { paying: true, monthlyLimit: null, continueOnQuota: false }), 400, 'ORBIT_MODELS_LIMIT_REQUIRED');
        for (const over of [max + 0.01, max * 10]) {
          refused(await api(who, 'PUT', ROUTE, { paying: true, monthlyLimit: over, continueOnQuota: false }), 400, 'ORBIT_MODELS_LIMIT_TOO_HIGH');
        }
        for (const wrong of [
          { paying: true, monthlyLimit: 0, continueOnQuota: false }, { paying: true, monthlyLimit: -1, continueOnQuota: false },
          { paying: true, monthlyLimit: 1.234, continueOnQuota: false }, { paying: true, monthlyLimit: '5', continueOnQuota: false },
          { paying: 'yes', monthlyLimit: 5, continueOnQuota: false }, { paying: true, monthlyLimit: 5 },
        ]) refused(await api(who, 'PUT', ROUTE, wrong), 400);
        assert.deepEqual(await written(), before, 'a refused change writes nothing');

        for (const next of [
          { paying: true, monthlyLimit: max, continueOnQuota: false }, { paying: true, monthlyLimit: 12.34, continueOnQuota: true },
          { paying: false, monthlyLimit: 12.34, continueOnQuota: true }, OFF,
        ]) {
          assert.deepEqual(settings(ok(await api(who, 'PUT', ROUTE, next), 'a change').json), next);
          ok(await api(who, 'PUT', ROUTE, next), 'the same again');
          assert.deepEqual(settings(await read(who)), next);
        }
        assert.equal((await written()).changes, before.changes + 4, 'one line in the audit log for each change');
      }
    });

    await t.test(`(2) nobody else sets any of them, in ${currency}`, async (part) => {
      const [ada, max_, vera, eve] = [await account(name('ada'), 'MEMBER'), await account(name('max'), 'MEMBER'), await account(name('vera'), 'MEMBER'), await account(name('eve'), 'MEMBER')];
      await joins(owner, ada, 'ADMIN');
      await joins(owner, max_, 'MEMBER');
      await joins(owner, vera, 'VIEWER');
      const runnerToken = runnerTokenOf(await runner(team, name('agents')), RUN);
      const people: [string, number, (method: 'GET' | 'PUT', body?: unknown) => Promise<Reply>][] = [
        ...([['an administrator of the team', 403, ada], ['a member', 403, max_], ['a viewer', 403, vera], ['somebody outside the team', 404, eve],
          ['an administrator of the server', 404, admin]] as const).map(([label, status, who]) =>
          [label, status, (method, body) => api(inTeam(who, team), method, ROUTE, body)] as (typeof people)[number]),
        ['a session acting for the owner', 403, (method, body) =>
          call(server, method, ROUTE, olga.bearer, body, { 'x-orbit-account': team, 'x-orbit-session-id': randomUUID() })],
        ...await Promise.all([['the owner’s access token', olga], ['a server administrator’s access token', admin]].map(async ([label, who]) => {
          const bearer = await tokenOf(who as CensusAccount);
          return [label, 403, (method, body) => call(server, method, ROUTE, bearer, body, { 'x-orbit-account': team })] as (typeof people)[number];
        })),
        ['a runner', 401, async (method, body) => call(server, method, ROUTE, runnerToken, body, { 'x-orbit-account': team })],
      ];
      await part.test('members and viewers receive no money amounts from /api/account/billing', async () => {
        for (const who of [max_, vera]) {
          const reply = ok(await api(inTeam(who, team), 'GET', '/api/account/billing'), 'billing without money');
          assert.equal('money' in reply.json, false, 'non-owner must not receive money');
        }
      });
      // Set, so that turning one off or lowering the limit would show too.
      for (const now of [OFF, { paying: true, monthlyLimit: 5, continueOnQuota: true }]) {
        ok(await api(owner, 'PUT', ROUTE, now), 'the owner');
        const before = await written();
        for (const [label, status, ask] of people) {
          await part.test(`${label}, with paying ${now.paying ? 'on' : 'off'}`, async () => {
            for (const each of [{ paying: !now.paying, monthlyLimit: now.monthlyLimit ?? 5 }, { monthlyLimit: 9 }, { continueOnQuota: !now.continueOnQuota }]) {
              const reply = await ask('PUT', { ...now, ...each });
              assert.equal(reply.status, status, reply.text.slice(0, 300));
            }
            assert.equal((await ask('GET')).status, status);
            assert.deepEqual(await written(), before);
          });
        }
      }
    });

    await t.test(`(3) with either switch off there are none, in ${currency}`, async () => {
      const before = await written();
      for (const flag of ['ORBIT_MODELS_ENABLED', 'ORBIT_BILLING_ENABLED']) {
        const on = process.env[flag];
        delete process.env[flag];
        try {
          refused(await api(owner, 'GET', ROUTE), 404);
          refused(await api(owner, 'PUT', ROUTE, OFF), 404);
        } finally {
          process.env[flag] = on;
        }
      }
      assert.deepEqual(await written(), before);
    });

    await t.test(`(4) renewal clamping, held requests, freeCredit, and MODEL entry sessions, in ${currency}`, async () => {
      const renewalPrice = currency === 'CNY' ? 99 : 15;
      const person = await account(name('pstat'), 'MEMBER');
      const teamForStats = idOf(await api(person, 'POST', '/api/accounts', { name: `Stats ${currency} ${RUN}` }), 'a stats team');
      const teamOwner = inTeam(person, teamForStats);

      // Start Pro plan for person with balance BELOW renewal price (10 < 15 / 99).
      ok(await api(admin, 'POST', `/api/admin/accounts/${person.userId}/plan`, { plan: 'PRO', currency }), 'start Pro');
      ok(await api(admin, 'POST', `/api/admin/accounts/${person.userId}/grants`, { amount: 10, currency, reason: 'small' }), 'small grant');
      const below = await read(person);
      assert.equal(below.keptForRenewal, 10, 'keptForRenewal clamped to balance when balance < renewal price');
      assert.equal(below.spendable, 0, 'spendable is 0 when balance < renewal price');
      assert.equal(below.freeCredit, null);

      // Raise balance ABOVE renewal price (+200 => total 210).
      ok(await api(admin, 'POST', `/api/admin/accounts/${person.userId}/grants`, { amount: 200, currency, reason: 'top up' }), 'top up');
      const above = await read(person);
      assert.equal(above.keptForRenewal, renewalPrice, 'keptForRenewal equals renewal price when balance >= renewal price');
      assert.equal(above.spendable, 210 - renewalPrice, 'spendable equals balance - keptForRenewal');

      // Insert a held BALANCE request of 2 units + settled BALANCE & CREDIT usage rows + MODEL billing entries.
      const runnerId = await runner(person.userId, name('rstat'));
      const wsId = idOf(await api(person, 'POST', '/api/workspaces', { name: `ws-${currency}-${RUN}`, runnerId }), 'a workspace');
      const makeSession = async () => {
        const s = await db.session.create({
          data: {
            workspaceId: wsId,
            ownerId: person.userId,
            title: `s-${randomUUID()}`,
            prompt: 'test',
            engine: 'opencode',
            provider: 'orbit-models',
            model: 'deepseek-flash',
          },
          select: { id: true },
        });
        return s.id;
      };
      const [s1, s2, s3] = [await makeSession(), await makeSession(), await makeSession()];
      const day1 = new Date(Date.now() - 2 * 24 * 60 * 60 * 1000);
      day1.setUTCHours(10, 0, 0, 0);
      const day2 = new Date(Date.now() - 1 * 24 * 60 * 60 * 1000);
      day2.setUTCHours(10, 0, 0, 0);
      const day1End = new Date(Date.UTC(day1.getUTCFullYear(), day1.getUTCMonth(), day1.getUTCDate() + 1));
      const day2End = new Date(Date.UTC(day2.getUTCFullYear(), day2.getUTCMonth(), day2.getUTCDate() + 1));
      const future = new Date(Date.now() + 60 * 60 * 1000);

      const insertUsage = (sessionId: string, paidFrom: string, state: string, sentAt: Date, charged: bigint, held: bigint, expires: Date | null) =>
        sql.query(
          `INSERT INTO orbit_model_usage (
             id, account_id, user_id, session_id, model, state, currency,
             cached_input_price, input_price, output_price, estimated_input_tokens, held_max_tokens,
             charged_amount, held_amount, paid_from, sent_at, hold_expires_at
           ) VALUES ($1,$2,$3,$4,'deepseek-flash',$5,$6,0,0,0,0,1,$7,$8,$9,$10,$11)`,
          [randomUUID(), person.userId, person.userId, sessionId, state, currency, charged.toString(), held.toString(), paidFrom, sentAt, expires ?? future],
        );

      // Day 1: 2 distinct BALANCE sessions + 1 CREDIT session (must NOT count in MODEL entry sessions!).
      await insertUsage(s1, 'BALANCE', 'SETTLED', day1, 500_000n, 0n, null);
      await insertUsage(s2, 'BALANCE', 'SETTLED', day1, 400_000n, 0n, null);
      await insertUsage(s3, 'CREDIT', 'SETTLED', day1, 100_000n, 0n, null);
      // Day 2: 1 BALANCE session.
      await insertUsage(s1, 'BALANCE', 'SETTLED', day2, 300_000n, 0n, null);
      // Held BALANCE request of 2 units.
      await insertUsage(s2, 'BALANCE', 'HELD', new Date(), 0n, 2_000_000n, future);
      // Turn paying on so sessions counts BALANCE/HELD sessions in the period.
      ok(await api(person, 'PUT', ROUTE, { paying: true, monthlyLimit: 50, continueOnQuota: false }), 'turn paying on');

      const withHeld = await read(person);
      // Total balance 210 - settled (0.5 + 0.4 + 0.3 = 1.2) - held (2.0) = 206.8.
      assert.equal(withHeld.keptForRenewal, renewalPrice);
      assert.equal(withHeld.spendable, 210 - renewalPrice - 1.2 - 2);
      // Only the held s2 row was sent inside the Pro period that just started (day1/day2 are before periodStartsAt).
      assert.equal(withHeld.sessions, 1, 'one distinct BALANCE/HELD session in period');

      // Create MODEL entries for day1 and day2 so /api/account/billing/entries returns sessions counts.
      const ba = await db.billingAccount.findUniqueOrThrow({ where: { accountId: person.userId }, select: { id: true } });
      await db.billingEntry.createMany({
        data: [
          { billingAccountId: ba.id, kind: 'MODEL', amountMicros: -900_000n, currency, through: day1End },
          { billingAccountId: ba.id, kind: 'MODEL', amountMicros: -300_000n, currency, through: day2End },
        ],
      });
      const entryPage = ok(await api(person, 'GET', '/api/account/billing/entries'), 'entries').json;
      const modelsByDay = new Map(
        entryPage.entries
          .filter((e: { kind: string }) => e.kind === 'MODEL')
          .map((e: { at: string; sessions: number }) => [e.at.slice(0, 10), e.sessions]),
      );
      assert.equal(modelsByDay.get(day1.toISOString().slice(0, 10)), 2, 'day 1 counts 2 BALANCE sessions, excluding CREDIT s3');
      assert.equal(modelsByDay.get(day2.toISOString().slice(0, 10)), 1, 'day 2 counts 1 BALANCE session');

      // freeCredit: active, used up, ended (personal), and null (team).
      ok(await api(person, 'POST', '/api/orbit-models/credit'), 'accept credit');
      const activeCredit = (await read(person)).freeCredit;
      assert.ok(activeCredit);
      assert.equal(activeCredit.currency, currency);
      assert.equal(activeCredit.used, 0.1);
      assert.ok(new Date(activeCredit.endsAt).getTime() > Date.now());

      // Used up: charge remaining credit amount.
      const remaining = BigInt(Math.round(activeCredit.amount * 1_000_000)) - 100_000n;
      await insertUsage(s3, 'CREDIT', 'SETTLED', new Date(), remaining, 0n, null);
      const usedUpCredit = (await read(person)).freeCredit;
      assert.ok(usedUpCredit);
      assert.equal(usedUpCredit.used, usedUpCredit.amount);

      // Ended: move ends_at into the past.
      await sql.query(`UPDATE orbit_model_credit SET ends_at = now() - interval '1 day' WHERE user_id = $1`, [person.userId]);
      const endedCredit = (await read(person)).freeCredit;
      assert.ok(endedCredit);
      assert.ok(new Date(endedCredit.endsAt).getTime() < Date.now());

      // Team account has freeCredit: null.
      ok(await api(admin, 'POST', `/api/admin/accounts/${teamForStats}/grants`, { amount: 20, currency, reason: 'team grant' }), 'team grant');
      assert.equal((await read(teamOwner)).freeCredit, null, 'teams never have freeCredit');
    });
  }
});
