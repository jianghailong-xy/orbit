/**
 * Amounts of money are a team's owners' alone while billing is on (docs/account-balance-design.md §6.5), against the
 * production apiserver (`build/main.js`) on a PostgreSQL that `scripts/run-pg-spec.sh` migrates from empty:
 *
 *   bash scripts/run-pg-spec.sh src/apiserver/src/accounts/team-amounts.pg.spec.ts
 *
 *   (1) a cap in US dollars and one in Chinese yuan, one turned off and one set before billing was on: in the audit log an
 *       OWNER reads each, an ADMIN the same entries as "changed the spend cap", and a MEMBER and a VIEWER are refused;
 *   (2) no GET a team's ADMIN, MEMBER, VIEWER, its runner, an agent in a session there, or an access token (an OWNER's
 *       included) can send answers the cap, or the hours it buys;
 *   (3) with billing off an ADMIN reads the log in the owner's words.
 *
 * Not destructive: every row belongs to accounts this run creates.
 */
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { test } from 'node:test';

import { JwtService } from '@nestjs/jwt';
import type { TeamAuditPage } from '@orbit/shared';
import type { BillingCurrency, PrismaClient } from '@prisma/client';
import { Client } from 'pg';

import { PAT_SCOPES } from '../auth/pat.service';
import { call, startApiserver, type Apiserver, type Reply } from '../auth/pat-test-apiserver';
import { agentRoutes, jwtRoutes } from '../auth/route-census';
import { TEAM_ROLE_REQUIRED } from '../auth/team-role';
import { paramsOf, TENANT_ISOLATION_CASES, type Tenant, type TenantCase, type TenantRequest } from '../auth/tenant-isolation-cases';
import { censusFixtures, headersOf, pathOf, runnerTokenOf, switchedOn, type CensusAccount } from '../auth/tenant-isolation-fixtures';
import { RUNNER_ISOLATION_CASES, type RunnerTenant } from '../auth/tenant-isolation-runner-cases';
import { prismaClientFor } from '../prisma/prisma-client';
import { assertCoordinatorPgUrlIsIsolated, verifyCoordinatorPgIdentity } from '../projects/coordinator-pg-test-safety';
import '../test-support/daemon-routes-over-http';

const URL_ = process.env.COORDINATOR_PG_URL;
const RUN = randomUUID().slice(0, 8);
/** The cap of both teams: 182,834.25 core-hours at $0.04, and 36,566.85 at ¥0.20. */
const CAP = 7313.37;
/** The cap as written, in cents or in millionths, and the hours it buys: alone, and with the 1,000 of five seats. */
const AMOUNT = /(?<![0-9A-Za-z-])(?:7,?313\.?37(?:0000)?|182,?834(?:\.25)?|183,?834(?:\.25)?|36,?566(?:\.85)?|37,?566(?:\.85)?)(?![0-9A-Za-z-])/;
const WITHHELD = 'changed the spend cap';

test("amounts of money in a team are its owners' alone while billing is on", { skip: !URL_, concurrency: 1, timeout: 900_000 }, async (t) => {
  const url = URL_!;
  assertCoordinatorPgUrlIsIsolated(url);
  const sql = new Client({ connectionString: url, connectionTimeoutMillis: 5_000 });
  await sql.connect();
  const db: PrismaClient = prismaClientFor(url);
  const filesDir = mkdtempSync(path.join(tmpdir(), 'team-amounts-files-'));
  let server: Apiserver | undefined;
  t.after(async () => {
    await server?.stop();
    await db.$disconnect().catch(() => undefined);
    await sql.end().catch(() => undefined);
    rmSync(filesDir, { recursive: true, force: true });
  });
  await verifyCoordinatorPgIdentity(sql);
  const secret = `team-amounts-${randomUUID()}`;
  process.env.PROVIDER_SECRET_KEY = secret;
  const env = {
    ORBIT_WIKI: 'on', PROVIDER_SECRET_KEY: secret, MODEL_CATALOG_URL: 'http://127.0.0.1:9/', ORBIT_DRIVE_DIR: filesDir, ...switchedOn(filesDir),
  };
  server = await startApiserver(url, secret, { ...env, ORBIT_BILLING_ENABLED: 'true' });
  const { api, ok, account, team, tenant } = censusFixtures({ run: RUN, db, sql, server, jwt: new JwtService({ secret }) });

  const operator = await account('operator', 'ADMIN');
  const people = { OWNER: await account('olga', 'MEMBER'), ADMIN: await account('ada', 'MEMBER'), MEMBER: await account('mel', 'MEMBER'), VIEWER: await account('vic', 'MEMBER') };
  type Role = keyof typeof people;
  const ROLES = Object.keys(people) as Role[];
  const others = ROLES.filter((role) => role !== 'OWNER');
  const inTeam = (role: Role, accountId: string): CensusAccount => ({ ...people[role], accountId });
  /** A team with one person of each role, its plan started and capped at CAP. */
  const capped = async (currency: BillingCurrency) => {
    const id = await team(currency.toLowerCase(), ROLES.map((role) => [people[role], role] as const));
    ok(await api(operator, 'POST', `/api/admin/accounts/${id}/plan`, { plan: 'TEAM', seats: 5, currency }), 'a plan');
    ok(await api(operator, 'PUT', `/api/admin/accounts/${id}/spend-cap`, { spendCap: CAP }), 'a cap');
    return id;
  };
  const teams = { USD: await capped('USD'), CNY: await capped('CNY') };
  const log = async (who: CensusAccount) => ok(await api(who, 'GET', '/api/account/audit-log'), 'the log').json as TeamAuditPage;

  await t.test('(1) in the audit log an owner reads the amount, and nobody else', async () => {
    for (const [currency, sign] of [['USD', '$'], ['CNY', '¥']] as const) {
      const id = teams[currency];
      const cap = (spendCap: number | null) => api(operator, 'PUT', `/api/admin/accounts/${id}/spend-cap`, { spendCap });
      ok(await cap(null), 'no cap');
      ok(await cap(CAP), 'the cap again');
      // As an owner set one before billing was on.
      await db.activity.create({ data: { type: 'team.spend_cap_changed', actorId: people.OWNER.userId, payload: { accountId: id, spendCapCents: CAP * 100 } } });

      const owners = await log(inTeam('OWNER', id));
      const caps = (page: TeamAuditPage) => page.entries.filter(({ text }) => text.includes('spend cap'));
      assert.deepEqual(caps(owners).map(({ text }) => text), [
        'set the spend cap to $7313.37', `set the spend cap to ${sign}7313.37`, 'turned off the spend cap', `set the spend cap to ${sign}7313.37`,
      ]);
      const reply = ok(await api(inTeam('ADMIN', id), 'GET', '/api/account/audit-log'), "an admin's log");
      assert.doesNotMatch(reply.text, AMOUNT);
      assert.deepEqual(reply.json, { ...owners, entries: owners.entries.map((entry) => (caps(owners).includes(entry) ? { ...entry, text: WITHHELD } : entry)) },
        'the same entries, times and actors');
      for (const role of ['MEMBER', 'VIEWER'] as const) {
        const refused = await api(inTeam(role, id), 'GET', '/api/account/audit-log');
        assert.deepEqual([refused.status, refused.json.code], [403, TEAM_ROLE_REQUIRED]);
        assert.doesNotMatch(refused.text, AMOUNT);
      }
    }
  });

  await t.test('(2) no other answer to anybody but an owner has it', async (st) => {
    for (const [currency, id] of Object.entries(teams)) {
      const own = ok(await api(inTeam('OWNER', id), 'GET', '/api/account/usage'), "an owner's usage");
      assert.match(own.text, AMOUNT, 'what is looked for is what an owner reads');
      assert.equal(own.json.billing.spendCap, CAP);
      for (const role of others) {
        for (const route of ['/api/account/usage', '/api/account/members', '/api/accounts']) {
          const reply = await api(inTeam(role, id), 'GET', route);
          assert.equal(reply.status, route.endsWith('usage') ? 403 : 200, `${route} to ${role}`);
          assert.doesNotMatch(reply.text, AMOUNT, `${route} to ${role} in ${currency}`);
        }
      }
    }

    // Every GET the app mounts, on objects of the team's own where a census case names them.
    const teamId = teams.USD;
    const made = await tenant(inTeam('OWNER', teamId), 't');
    const anyId = (route: string): TenantRequest => ({ params: Object.fromEntries(paramsOf(route).map((param) => [param, randomUUID()])) });
    const gets = (routes: Array<{ route: string }>) => [...new Set(routes.map(({ route }) => route))].filter((route) => route.startsWith('GET '));
    const cases = TENANT_ISOLATION_CASES as Readonly<Record<string, TenantCase | undefined>>;
    const personal = gets(await jwtRoutes()).map((route): [string, TenantRequest] => [route, cases[route]?.request(made, made) ?? anyId(route)]);
    const machine = { callingSessionId: made.sessionId, machineSessionId: made.sessionId } as Record<string, string>;
    const hosted: RunnerTenant = { ...(made as Tenant), runner: new Proxy(machine, { get: (of, key: string) => of[key] ?? randomUUID() }) as never };
    const agents = gets(await agentRoutes()).map((route): [string, TenantRequest] => [route, RUNNER_ISOLATION_CASES[route]?.request(hosted, hosted) ?? anyId(route)]);

    const token = async (role: Role) => ok(
      await api(inTeam(role, teamId), 'POST', '/api/access-tokens', { name: `${role} agent`, scopes: [...PAT_SCOPES] }), 'an access token').json.token as string;
    const bearer = runnerTokenOf(made.runnerId, RUN);
    const issued = ok(await call(server!, 'POST', `/api/runner/sessions/${made.sessionId}/orchestration-credential`, bearer), 'a session credential').json.orchestrationToken as string;
    const readers: Array<[string, Array<[string, TenantRequest]>, string, Record<string, string>]> = [
      ...others.map((role): (typeof readers)[number] => [role, personal, people[role].bearer, headersOf(inTeam(role, teamId))]),
      ['an access token of an OWNER', personal, await token('OWNER'), {}],
      ['an access token of an ADMIN', personal, await token('ADMIN'), {}],
      ['the runner', agents, bearer, {}],
      ['an agent in a session', agents, bearer, { 'x-orbit-session-id': made.sessionId, 'x-orbit-session-token': issued }],
    ];
    for (const [reader, requests, credential, headers] of readers) {
      const read: string[] = [];
      const faults: string[] = [];
      const queue = [...requests];
      await Promise.all(Array.from({ length: 8 }, async () => {
        for (let next = queue.shift(); next; next = queue.shift()) {
          const [route, request] = next;
          const reply: Reply = await call(server!, 'GET', pathOf(route, request), credential, undefined, { ...headers, ...request.headers });
          if (reply.status < 300) read.push(route);
          if (reply.status >= 500 && reply.status !== 503) faults.push(`${route}: ${reply.status} ${reply.text.slice(0, 200)}`);
          const found = AMOUNT.exec(reply.text);
          if (found) faults.push(`${route}: …${reply.text.slice(Math.max(0, found.index - 80), found.index + 40)}…`);
        }
      }));
      assert.deepEqual(faults, [], reader);
      st.diagnostic(`${reader}: ${requests.length} GET routes, ${read.length} answered with content, none with the amount: ${read.sort().map((route) => route.slice(4)).join(' ')}`);
      assert.ok(read.length > 20, `${reader} read ${read.length} routes`);
    }
  });

  await t.test('(3) with billing off an admin reads what an owner does', async () => {
    const before = await log(inTeam('OWNER', teams.CNY));
    await server!.stop();
    server = await startApiserver(url, secret, env);
    const reply = ok(await call(server, 'GET', '/api/account/audit-log', undefined, undefined, headersOf(inTeam('ADMIN', teams.CNY))), 'the log');
    assert.deepEqual(reply.json, before);
    assert.ok((reply.json as TeamAuditPage).entries.some(({ text }) => text === 'set the spend cap to $7313.37'), reply.text);
  });
});
