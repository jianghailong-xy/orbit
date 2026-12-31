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
  }
});
