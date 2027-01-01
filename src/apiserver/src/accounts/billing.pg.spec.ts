/**
 * Billing on (ORBIT_BILLING_ENABLED, docs/account-balance-design.md §3 and §9 step 1): what a team may use follows the plan
 * an administrator started for it. The whole application in this process with Cloud Machines on
 * (test-support/drive-chat-cloud-app.ts), and the real sandbox and hosted service lifecycles, on a PostgreSQL that
 * `scripts/run-pg-spec.sh` migrates from empty:
 *
 *   bash scripts/run-pg-spec.sh src/apiserver/src/accounts/billing.pg.spec.ts
 *
 *   (1) an ordinary user makes a team and seats 20 people: every Team allowance is 0, a sandbox is held and says why, and a
 *       hosted service, a Cloud Machine and a Drive write are refused, while its own runner takes work;
 *   (2) an OWNER's, a member's and an agent's request for seats, a cap or a plan is refused and changes nothing;
 *   (3) an administrator starts the plan: 200 core-hours, a Cloud Machine and 1 TiB a seat, and the held sandbox starts;
 *   (4) a seat added with 10 of 30 days left adds 66.7 core-hours; fewer seats wait for the next period;
 *   (5) a cap is in the account's currency;
 *   (6) two renewals at once make one next period, also of several missed months, and of a deleted team none;
 *   (7) once the plan ends the team has nothing again; after Pro, Free runs from that moment;
 *   (8) each change is in the audit log once, with the administrator's name;
 *   (9) erasing a person and a team leaves their billing rows with nobody's name.
 *
 * Not destructive: every row belongs to accounts this run creates.
 */
import assert from 'node:assert/strict';
import { createHash, randomUUID } from 'node:crypto';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { test } from 'node:test';

import { JwtService } from '@nestjs/jwt';
import { toUuid, uuidToBase62 } from '@orbit/shared';
import type { PrismaClient } from '@prisma/client';
import { Client } from 'pg';

import { call, type Reply } from '../auth/pat-test-apiserver';
import { TEAM_ROLE_REQUIRED } from '../auth/team-role';
import { censusFixtures, runnerTokenOf, type CensusAccount } from '../auth/tenant-isolation-fixtures';
import { DRIVE_STORAGE_FULL } from '../drive/drive-quota.service';
import { FilesService } from '../files/files.service';
import { ManagedRunnerService } from '../managed-runners/managed-runner.service';
import { requireExecSandbox } from '../managed-runners/sandbox-exec-records';
import { SandboxControl } from '../managed-runners/sandbox-control';
import type { SandboxRuntime } from '../managed-runners/sandbox-worker';
import { readCapacityGauges } from '../metrics/capacity-metrics';
import { prismaClientFor } from '../prisma/prisma-client';
import type { PrismaService } from '../prisma/prisma.service';
import { assertCoordinatorPgUrlIsIsolated, verifyCoordinatorPgIdentity } from '../projects/coordinator-pg-test-safety';
import '../test-support/daemon-routes-over-http';
import { bootDriveChatApp, type DriveChatApp } from '../test-support/drive-chat-cloud-app';
import { sandboxWorld } from '../test-support/sandbox-world';
import { serviceWorld } from '../test-support/service-world';
import { ACCOUNT_PURGE_GRACE_DAYS, AccountPurge } from '../users/account-purge';
import { TEAM_SEATS_FULL, TEAM_SEATS_IN_USE } from './accounts.service';
import { PLAN_ENDED_REASON, PLAN_NOT_STARTED_REASON, TEAM_DRIVE_BYTES_PER_SEAT, TEAM_PLAN_NOT_STARTED } from './allowances';
import { BILLING_ADMIN_ONLY } from './billing';
import { BillingService, PLAN_ALREADY_STARTED, PLAN_NOT_FOR_ACCOUNT, PLAN_SEATS_REQUIRED } from './billing.service';

const URL_ = process.env.COORDINATOR_PG_URL;
const RUN = randomUUID().slice(0, 8);
const DAY_MS = 24 * 60 * 60 * 1000;
const NOTHING = { sandboxCoreHours: 0, maxSandboxCoreHours: 0, driveBytes: 0, cloudMachines: 0, runningSandboxes: 0 };
const allowancesOf = (seats: number) => ({
  sandboxCoreHours: 200 * seats, maxSandboxCoreHours: 200 * seats, driveBytes: seats * TEAM_DRIVE_BYTES_PER_SEAT, cloudMachines: seats + 1, runningSandboxes: 2 * seats,
});

test('with billing on, a team has what an administrator started for it', { skip: !URL_, concurrency: 1, timeout: 600_000 }, async (t) => {
  const url = URL_!;
  assertCoordinatorPgUrlIsIsolated(url);
  const sql = new Client({ connectionString: url, connectionTimeoutMillis: 5_000 });
  await sql.connect();
  const db: PrismaClient = prismaClientFor(url);
  const filesDir = mkdtempSync(path.join(tmpdir(), 'billing-files-'));
  let booted: DriveChatApp | undefined;
  t.after(async () => {
    await booted?.close();
    await db.$disconnect().catch(() => undefined);
    await sql.end().catch(() => undefined);
    rmSync(filesDir, { recursive: true, force: true });
  });
  await verifyCoordinatorPgIdentity(sql);
  const hosted = await serviceWorld(t);
  const secret = `billing-${randomUUID()}`;
  booted = await bootDriveChatApp({
    url, scratch: __dirname, label: 'billing-app', cloud: 'on', prisma: db as unknown as PrismaService,
    env: { JWT_SECRET: secret, PROVIDER_SECRET_KEY: secret, MODEL_CATALOG_URL: 'http://127.0.0.1:9/', ORBIT_BILLING_ENABLED: 'true' },
  });
  const { server, app } = booted;
  const { api, ok, idOf, account, runner, workspace } = censusFixtures({ run: RUN, db, sql, server, jwt: new JwtService({ secret }) });
  const billing = app.get(BillingService, { strict: false });

  const rows = async (query: string, values: unknown[] = []) => (await sql.query(query, values)).rows;
  const inTeam = (who: CensusAccount, accountId: string): CensusAccount => ({ ...who, accountId });
  const refused = (reply: Reply, status: number, code: string, said?: RegExp | string) => {
    assert.deepEqual([reply.status, reply.json?.code], [status, code], reply.text.slice(0, 400));
    if (said) assert.ok(typeof said === 'string' ? reply.json.message.includes(said) : said.test(reply.json.message), reply.json.message);
  };
  const usage = async (who: CensusAccount) => ok(await api(who, 'GET', '/api/account/usage'), 'usage').json;
  const joins = async (owner: CensusAccount, who: CensusAccount) => {
    const invited = ok(await api(owner, 'POST', '/api/account/invites', { email: who.email, role: 'MEMBER' }), 'an invitation').json;
    ok(await api(who, 'POST', '/api/accounts/invites/accept', { token: invited.link.split('#')[1] }), 'joining');
  };

  const admin = await account('admin', 'ADMIN');
  const olga = await account('olga', 'MEMBER');
  const team = idOf(await api(olga, 'POST', '/api/accounts', { name: `Harbor ${RUN}` }), 'a team');
  const owner = inTeam(olga, team);
  const plan = (method: 'POST' | 'DELETE', body?: unknown, id = team) => api(admin, method, `/api/admin/accounts/${id}/plan`, body);
  const seats = (n: number | null, id = team) => api(admin, 'PATCH', `/api/admin/teams/${id}/seats`, { seats: n });
  const cap = (spendCap: number | null, id = team) => api(admin, 'PUT', `/api/admin/accounts/${id}/spend-cap`, { spendCap });
  const machine = (who: CensusAccount) => api(who, 'POST', '/api/managed-runner/ensure', { idempotencyKey: randomUUID() });
  const upload = async (who: CensusAccount, bytes: number) => {
    const opened = await api(who, 'POST', '/api/drive/uploads', { name: `${randomUUID()}.txt`, size: bytes });
    if (opened.status !== 201) return opened;
    const body = Buffer.alloc(bytes, 'a');
    const put = await fetch(`http://127.0.0.1:${server.port}/api/drive/uploads/${opened.json.id}/chunks/0`, {
      method: 'PUT', body,
      headers: {
        authorization: `Bearer ${who.bearer}`, 'x-orbit-account': who.accountId!, 'content-type': 'application/octet-stream',
        'x-orbit-chunk-sha256': createHash('sha256').update(body).digest('hex'),
      },
    });
    const text = await put.text();
    return { status: put.status, text, json: text ? JSON.parse(text) : null, headers: {} } as Reply;
  };

  const world = await sandboxWorld(db);
  world.clock.now = new Date();
  await world.sweepNow();
  const control = new SandboxControl(db as unknown as PrismaService, {
    enabled: true, lifecycle: world.lifecycle, readiness: world.readiness, sweep: world.sweep,
  } as unknown as SandboxRuntime);
  const caller = { accountId: team, actorId: olga.userId, runnerId: null };
  /** Moves the queue's clock up to the real time, which is what ends a plan: on a slow machine it falls behind. */
  const catchUp = () => { world.clock.now = new Date(Math.max(Date.now(), world.clock.now.getTime())); };
  const sandbox = (purpose: string) => { catchUp(); return control.create(caller, { purpose, cpu: 1, seed: 'none' }); };
  /** The queue's pass that is due now. */
  const pass = () => {
    world.clock.now = new Date(Math.max(Date.now(), world.clock.now.getTime()) + 3_000);
    return world.lifecycle.queuePass();
  };
  const service = (name: string) => hosted.lifecycle().create({ accountId: team }, { from: { image: 'web:1' }, command: 'web:1', port: 8080, name });
  hosted.images['web:1'] = { files: { '/app/index.js': 'x' } };
  const audit = () => rows(`SELECT type, actor_id AS "actorId", payload - 'accountId' AS payload FROM activity
    WHERE type IN ('team.plan_started', 'team.plan_ended', 'team.seats_changed', 'team.spend_cap_changed') AND payload ->> 'accountId' = $1 ORDER BY id`, [team]);
  let held = '';

  await t.test('(1) a team of 20 without a plan has nothing of the Team plan, and says why', async () => {
    const people = await Promise.all(Array.from({ length: 19 }, (_, i) => account(`m${i}`, 'MEMBER')));
    for (const who of people) await joins(owner, who);

    const own = await usage(owner);
    assert.deepEqual([own.seatsUsed, own.seats, own.effectiveSeats, own.allowances], [20, null, 0, NOTHING]);
    assert.deepEqual(own.billing, { plan: null, currency: null, spendCap: null, period: null, seats: null, nextSeats: null });
    const [listed] = (ok(await api(admin, 'GET', '/api/admin/teams'), 'the teams').json as Array<{ id: string; allowances: unknown; driveQuota: { limitBytes: number } }>)
      .filter((row) => toUuid(row.id) === team);
    assert.deepEqual([listed.allowances, listed.driveQuota.limitBytes], [NOTHING, 0]);
    assert.equal(ok(await api(owner, 'GET', '/api/drive/usage'), 'the Drive').json.quotaBytes, 0);

    // What an agent reads: the receipt, the list, and what a command there is told.
    const receipt = await sandbox('Held for the plan');
    held = toUuid(receipt.id);
    assert.deepEqual([receipt.state, receipt.hold], ['QUEUED', 'PLAN_NOT_STARTED']);
    assert.ok(receipt.message?.includes(PLAN_NOT_STARTED_REASON), receipt.message);
    assert.doesNotMatch(receipt.message!, /has no room|has room|position/);
    assert.equal((await control.list(caller, olga.userId)).find(({ id }) => toUuid(id) === held)?.message, receipt.message);
    await assert.rejects(requireExecSandbox(db, { accountId: team, sandboxId: held }), (error: Error) => error.message.includes(PLAN_NOT_STARTED_REASON));
    await pass();
    assert.equal((await db.managedSandbox.findUniqueOrThrow({ where: { id: held } })).state, 'QUEUED', 'no pass starts it');
    assert.equal((await control.landingStepSandboxRefusal(team))?.code, TEAM_PLAN_NOT_STARTED);

    refused(await machine(owner), 409, 'MANAGED_RUNNER_SEATS_TAKEN', PLAN_NOT_STARTED_REASON);
    await booted!.app.get(ManagedRunnerService, { strict: false }).provisionTeams();
    assert.equal(await db.managedRunner.count({ where: { ownerId: team } }), 0, 'nor is one made without their asking');
    refused(await upload(owner, 100), 507, DRIVE_STORAGE_FULL, PLAN_NOT_STARTED_REASON);
    await assert.rejects(service('refused'), (error: { getStatus(): number; getResponse(): { code: string; message: string } }) =>
      error.getStatus() === 403 && error.getResponse().code === TEAM_PLAN_NOT_STARTED && error.getResponse().message.includes(PLAN_NOT_STARTED_REASON));
    assert.equal(await db.managedService.count({ where: { accountId: team } }), 0);

    // An administrator's own Drive quota for the team applies all the same.
    ok(await api(admin, 'PATCH', `/api/admin/teams/${team}/drive-quota`, { mode: 'CUSTOM', bytes: 1000 }), 'a quota');
    assert.equal((await upload(owner, 100)).status, 200);
    refused(await upload(owner, 2000), 507, DRIVE_STORAGE_FULL, 'Drive is full');
    ok(await api(admin, 'PATCH', `/api/admin/teams/${team}/drive-quota`, { mode: 'DEFAULT' }), 'the default');

    // And its own runner takes the team's work.
    const own_ = await runner(team, 'own');
    const agent = await workspace(team, own_, 'own-agent');
    ok(await api(owner, 'POST', '/api/sessions', { prompt: 'Look at the build', workspaceId: agent }), 'a session on the team’s own runner');
  });

  await t.test('(2) nobody in the team sets seats, a cap or a plan, and nothing is changed', async () => {
    const before = await rows('SELECT to_jsonb(a) AS data FROM account a ORDER BY id');
    refused(await api(owner, 'PUT', '/api/account/seats', { seats: 50 }), 403, BILLING_ADMIN_ONLY, /administrator/);
    for (const spendCapUsd of [100, 0, null]) refused(await api(owner, 'PUT', '/api/account/spend-cap', { spendCapUsd }), 403, BILLING_ADMIN_ONLY, /administrator/);
    refused(await api({ ...olga }, 'PUT', '/api/account/spend-cap', { spendCapUsd: 5 }), 403, BILLING_ADMIN_ONLY);
    for (const [method, route, body] of [
      ['POST', `accounts/${team}/plan`, { plan: 'TEAM', seats: 50, currency: 'USD' }], ['DELETE', `accounts/${team}/plan`, undefined],
      ['PUT', `accounts/${team}/spend-cap`, { spendCap: 5 }], ['PATCH', `teams/${team}/seats`, { seats: 50 }],
    ] as const) assert.equal((await api(owner, method, `/api/admin/${route}`, body)).status, 403, route);

    // An agent acts with a person's token, an administrator's included, or with its runner's.
    const tokenOf = async (who: CensusAccount) => ok(await api({ ...who }, 'POST', '/api/access-tokens', { name: 'agent', scopes: ['tasks:read', 'tasks:write'] }), 'a token').json.token as string;
    const agents = [await tokenOf(olga), await tokenOf(admin), runnerTokenOf(await runner(team, 'agents'), RUN)];
    for (const bearer of agents) {
      for (const [method, route, body] of [
        ['PUT', 'account/seats', { seats: 50 }], ['PUT', 'account/spend-cap', { spendCapUsd: 5 }],
        ['POST', `admin/accounts/${team}/plan`, { plan: 'TEAM', seats: 50, currency: 'USD' }], ['PATCH', `admin/teams/${team}/seats`, { seats: 50 }],
      ] as const) {
        const reply = await call(server, method, `/api/${route}`, bearer, body, { 'x-orbit-account': team });
        assert.ok(reply.status === 401 || reply.status === 403, `${route} answered ${reply.status}: ${reply.text}`);
      }
    }
    assert.deepEqual(await rows('SELECT to_jsonb(a) AS data FROM account a ORDER BY id'), before);
    assert.deepEqual([await db.billingAccount.count(), await db.billingPeriod.count(), await audit()], [0, 0, []]);
  });

  await t.test('(3) an administrator starts the plan, and what waited starts', async () => {
    refused(await seats(20), 409, TEAM_PLAN_NOT_STARTED);
    refused(await cap(5), 409, TEAM_PLAN_NOT_STARTED);
    refused(await plan('DELETE'), 409, TEAM_PLAN_NOT_STARTED);
    refused(await plan('POST', { plan: 'TEAM', seats: 19, currency: 'USD' }), 409, TEAM_SEATS_IN_USE);
    refused(await plan('POST', { plan: 'TEAM', currency: 'USD' }), 400, PLAN_SEATS_REQUIRED);
    refused(await plan('POST', { plan: 'PRO', currency: 'USD' }), 409, PLAN_NOT_FOR_ACCOUNT);
    assert.equal((await plan('POST', { plan: 'TEAM', seats: 20, currency: 'EUR' })).status, 400);
    assert.equal((await plan('POST', { plan: 'TEAM', seats: 20, currency: 'USD' }, randomUUID())).status, 404);
    assert.equal(await db.billingPeriod.count(), 0);

    // Two at once start one.
    const both = await Promise.all([1, 2].map(() => plan('POST', { plan: 'TEAM', seats: 20, currency: 'USD' })));
    assert.deepEqual(both.map(({ status }) => status).sort(), [201, 409]);
    refused(both.find(({ status }) => status === 409)!, 409, PLAN_ALREADY_STARTED);
    const started = both.find(({ status }) => status === 201)!.json;
    assert.deepEqual([started.plan, started.seats, started.currency, started.period.includedCoreHours], ['TEAM', 20, 'USD', 4000]);

    const own = await usage(owner);
    assert.deepEqual([own.seats, own.effectiveSeats, own.allowances], [20, 20, allowancesOf(20)]);
    assert.equal(ok(await api(owner, 'GET', '/api/drive/usage'), 'the Drive').json.quotaBytes, 20 * TEAM_DRIVE_BYTES_PER_SEAT);
    assert.deepEqual(await audit(), [{ type: 'team.plan_started', actorId: admin.userId, payload: { plan: 'TEAM', seats: 20, currency: 'USD' } }]);

    const [queue] = await rows('SELECT retry_at <= now() AS due FROM managed_sandbox_queue WHERE deployment_id = $1', [world.lifecycle.deploymentId]);
    assert.equal(queue.due, true, 'the queue is woken for it');
    assert.ok((await pass()).moved.includes(held), 'the held sandbox starts');
    assert.notEqual((await sandbox('Starts at once')).state, 'QUEUED');
    assert.ok([200, 201, 202].includes((await machine(owner)).status), 'a Cloud Machine is made');
    await booted!.app.get(ManagedRunnerService, { strict: false }).provisionTeams();
    assert.equal(await db.managedRunner.count({ where: { ownerId: team, teamShared: true } }), 1, 'Team Cloud Machine is made once plan starts');
    assert.equal((await upload(owner, 100)).status, 200);
    assert.ok((await service('app')).id);

    const outsider = await account('outsider', 'MEMBER');
    refused(await api(owner, 'POST', '/api/account/invites', { email: outsider.email, role: 'MEMBER' }), 409, TEAM_SEATS_FULL, 'administrator');
  });

  const period = async (id = team) => db.billingPeriod.findFirstOrThrow({ where: { billingAccount: { accountId: id } }, orderBy: { startsAt: 'desc' } });
  /** Moves the latest period so that it began `days` ago and ends `left` days from now, on the day of the month it renews on. */
  const move = async (days: number, left: number, id = team) => {
    const now = Date.now();
    const endsAt = new Date(now + left * DAY_MS);
    await db.billingPeriod.update({ where: { id: (await period(id)).id }, data: { startsAt: new Date(now - days * DAY_MS), endsAt, anchorDay: endsAt.getUTCDate() } });
  };

  await t.test('(4) a seat counts at once for what is left of the period, and fewer from the next', async () => {
    await move(20, 10);
    const more = ok(await seats(21), 'a seat more').json;
    assert.deepEqual([more.seats, more.allowances.cloudMachines, more.billing.nextSeats], [21, 22, null]);
    assert.equal(Math.round(more.allowances.sandboxCoreHours * 10) / 10, 4066.7);

    refused(await seats(19), 409, TEAM_SEATS_IN_USE);
    assert.equal((await seats(null)).status, 400);
    const fewer = ok(await seats(20), 'a seat fewer').json;
    assert.deepEqual([fewer.seats, fewer.billing.nextSeats, fewer.allowances], [21, 20, more.allowances], 'not yet');
    ok(await seats(20), 'the same again');
    const late = await account('late', 'MEMBER');
    refused(await api(owner, 'POST', '/api/account/invites', { email: late.email, role: 'MEMBER' }), 409, TEAM_SEATS_FULL);
    assert.deepEqual((await audit()).slice(1), [
      { type: 'team.seats_changed', actorId: admin.userId, payload: { previousSeats: 20, seats: 21 } },
      { type: 'team.seats_changed', actorId: admin.userId, payload: { previousSeats: 21, seats: 20, fromNextPeriod: true } },
    ]);
  });

  await t.test('(5) a cap allows extra hours at the price of the account’s own currency', async () => {
    // More than the caps below, to pay with (billing-ledger.pg.spec.ts), and taken back at the end.
    const gives = (id: string, amountMicros: bigint, currency: 'USD' | 'CNY') => db.billingAccount.update({
      where: { accountId: id }, data: { entries: { create: { kind: 'ADJUSTMENT', amountMicros, currency } } },
    });
    await gives(team, 50_000_000n, 'USD');
    const capped = ok(await cap(4), 'a cap of $4').json;
    assert.deepEqual([capped.spendCap, capped.currency], [4, 'USD']);
    ok(await cap(4), 'the same again');
    const own = await usage(owner);
    assert.equal(Math.round(own.allowances.maxSandboxCoreHours - own.allowances.sandboxCoreHours), 100);
    assert.equal(own.spendCapUsd, 4);
    assert.equal((await cap(1.005)).status, 400);
    assert.equal((await audit()).length, 4);

    const wen = await account('wen', 'MEMBER');
    const yuan = idOf(await api(wen, 'POST', '/api/accounts', { name: `Yuan ${RUN}` }), 'a team');
    ok(await plan('POST', { plan: 'TEAM', seats: 1, currency: 'CNY' }, yuan), 'a plan in yuan');
    await gives(yuan, 50_000_000n, 'CNY');
    ok(await cap(10, yuan), 'a cap of ¥10');
    const theirs = await usage(inTeam(wen, yuan));
    assert.deepEqual([theirs.allowances.sandboxCoreHours, theirs.allowances.maxSandboxCoreHours, theirs.spendCapUsd, theirs.billing.spendCap], [200, 250, null, 10]);
    await gives(team, -50_000_000n, 'USD');
  });

  await t.test('(6) two renewals at once make one next period', async () => {
    await move(31, -1);
    const due = await period();
    const late = await usage(owner);
    assert.deepEqual([late.seats, late.allowances.sandboxCoreHours], [20, 4000], 'a plan whose renewal is late goes on, with its new seats');
    const another = new BillingService(db as unknown as PrismaService);
    await Promise.all([billing.renewDue(), another.renewDue()]);
    await billing.renewDue();
    const all = await db.billingPeriod.findMany({ where: { billingAccount: { accountId: team } }, orderBy: { startsAt: 'asc' } });
    assert.deepEqual(all.map(({ renews, seats: n, nextSeats }) => [renews, n, nextSeats]), [[false, 21, 20], [true, 20, null]]);
    assert.deepEqual(all[1].startsAt, due.endsAt);
    assert.equal((await audit()).length, 4, 'and nobody is said to have done it');
    assert.equal((await usage(owner)).allowances.sandboxCoreHours, 4000);

    // Stored seats, not `Account.seats`, are what the quota gauge counts too.
    await db.driveUsage.updateMany({ where: { ownerId: team }, data: { driveBytes: BigInt(19 * TEAM_DRIVE_BYTES_PER_SEAT) } });
    assert.ok(Math.abs((await readCapacityGauges(db as never, {} as never)).drive.maxUsageRatio - 0.95) < 0.001);

    // Three months of a job that did not run.
    const ended = new Date(Date.now() - 70 * DAY_MS);
    await db.billingPeriod.update({ where: { id: all[1].id }, data: { startsAt: new Date(ended.getTime() - 30 * DAY_MS), endsAt: ended, anchorDay: ended.getUTCDate() } });
    await db.billingPeriod.delete({ where: { id: all[0].id } });
    await billing.renewDue();
    const caught = await db.billingPeriod.findMany({ where: { billingAccount: { accountId: team } }, orderBy: { startsAt: 'asc' } });
    assert.equal(caught.length, 4);
    for (const [i, each] of caught.entries()) if (i > 0) assert.deepEqual(each.startsAt, caught[i - 1].endsAt);
    assert.deepEqual(caught.map(({ renews }) => renews), [false, false, false, true]);
  });

  await t.test('(7) once a plan ends there is nothing again, and Free starts where Pro ended', async () => {
    const before = await period();
    const ended = ok(await plan('DELETE'), 'ending it').json;
    assert.deepEqual([ended.plan, ended.period, ended.seats], [null, null, null]);
    assert.deepEqual((await usage(owner)).allowances, NOTHING);
    const held = await sandbox('Held again');
    assert.deepEqual([held.hold, held.planEnded, held.message?.includes(PLAN_ENDED_REASON)], ['PLAN_NOT_STARTED', true, true], 'the same hold, and the words of a plan that ended');
    await assert.rejects(requireExecSandbox(db, { accountId: team, sandboxId: held.id }), (error: Error) => error.message.includes(PLAN_ENDED_REASON));
    assert.ok((await control.landingStepSandboxRefusal(team))?.message.includes(PLAN_ENDED_REASON));
    refused(await upload(owner, 100), 507, DRIVE_STORAGE_FULL, PLAN_ENDED_REASON);
    refused(await plan('DELETE'), 409, TEAM_PLAN_NOT_STARTED, "This team's plan has ended. Start a new one first.");
    const app_ = await db.managedService.findFirstOrThrow({ where: { accountId: team } });
    for (const again of [hosted.lifecycle().startService({ accountId: team }, app_.id), hosted.lifecycle().restart({ accountId: team }, app_.id)]) {
      await assert.rejects(again, (error: { getResponse(): { code: string; message: string } }) => error.getResponse().code === TEAM_PLAN_NOT_STARTED && error.getResponse().message.includes(PLAN_ENDED_REASON));
    }
    await billing.renewDue(new Date(Date.now() + 90 * DAY_MS));
    assert.equal((await period()).id, before.id, 'and it is not renewed');

    // It can be started again, in another currency: the cap was an amount in the old one.
    const again = ok(await plan('POST', { plan: 'TEAM', seats: 20, currency: 'CNY' }), 'starting it again').json;
    assert.deepEqual([again.currency, again.spendCap, again.seats], ['CNY', null, 20]);

    const own = async () => (await usage({ ...olga })).billing;
    assert.deepEqual([(await own()).plan, (await own()).period.includedCoreHours], ['FREE', 10]);
    refused(await plan('POST', { plan: 'TEAM', seats: 1, currency: 'USD' }, olga.userId), 409, PLAN_NOT_FOR_ACCOUNT);
    refused(await plan('POST', { plan: 'PRO', seats: 1, currency: 'USD' }, olga.userId), 400, PLAN_SEATS_REQUIRED);
    ok(await plan('POST', { plan: 'PRO', currency: 'USD' }, olga.userId), 'Pro');
    assert.deepEqual([(await own()).plan, (await own()).period.includedCoreHours], ['PRO', 100]);
    const free = ok(await plan('DELETE', undefined, olga.userId), 'ending Pro').json;
    assert.deepEqual([free.plan, free.period.startsAt], ['FREE', (await period(olga.userId)).endsAt.toISOString()]);
  });

  await t.test('(8) the audit log tells each change, by the administrator', async () => {
    const { entries } = ok(await api(owner, 'GET', '/api/account/audit-log'), 'the log').json as { entries: Array<{ text: string; actor: { id: string; name: string } }> };
    const told = entries.filter(({ actor }) => actor.id && toUuid(actor.id) === admin.userId);
    assert.deepEqual(told.map(({ text }) => text).reverse(), [
      'started the Team plan with 20 seats, in US dollars',
      "set the team's seats to 21 (was 20)",
      "set the team's seats to 20 from the next billing period (was 21)",
      'set the spend cap to $4.00',
      "ended the team's plan",
      'started the Team plan with 20 seats, in Chinese yuan',
    ]);
    assert.ok(told.every(({ actor }) => actor.name === 'Tenant admin'));
  });

  await t.test('(9) a deleted team is not renewed, and an erased account is in no billing row', async () => {
    const pat = await account('pat', 'MEMBER');
    const quay = idOf(await api(pat, 'POST', '/api/accounts', { name: `Quay ${RUN}` }), 'a team');
    ok(await plan('POST', { plan: 'TEAM', seats: 1, currency: 'USD' }, quay), 'its plan');
    ok(await plan('POST', { plan: 'PRO', currency: 'USD' }, pat.userId), 'their own');
    ok(await api(inTeam(pat, quay), 'DELETE', '/api/account', { name: `Quay ${RUN}` }), 'deleting the team');
    ok(await api({ ...pat }, 'DELETE', '/api/users/me'), 'closing the account');
    for (const id of [quay, pat.userId]) {
      await move(31, -1, id);
      assert.equal((await plan('DELETE', undefined, id)).status, 404, 'a closed account has no plan to change');
    }
    await billing.renewDue();
    for (const id of [quay, pat.userId]) assert.equal(await db.billingPeriod.count({ where: { billingAccount: { accountId: id } } }), 1);

    const kept = await rows('SELECT id FROM billing_account WHERE account_id = ANY($1)', [[quay, pat.userId]]);
    const past = `now() - make_interval(days => ${ACCOUNT_PURGE_GRACE_DAYS + 1})`;
    await sql.query(`UPDATE account SET closed_at = ${past} WHERE id = $1`, [quay]);
    await sql.query(`UPDATE "user" SET closed_at = ${past} WHERE id = $1`, [pat.userId]);
    const purge = new AccountPurge(db as never, new FilesService(db as never, { dir: filesDir, storage: 'local' }));
    for (const id of [quay, pat.userId]) assert.ok(await purge.purge(id), 'it is erased');
    assert.deepEqual(await rows('SELECT account_id, (SELECT count(*)::int FROM billing_period p WHERE p.billing_account_id = b.id) AS periods FROM billing_account b WHERE id = ANY($1)',
      [kept.map(({ id }) => id)]), [{ account_id: null, periods: 1 }, { account_id: null, periods: 1 }]);
    for (const id of [quay, pat.userId]) {
      assert.deepEqual(await rows(`SELECT type FROM activity WHERE strpos(payload::text, $1) > 0 OR strpos(payload::text, $2) > 0`, [id, uuidToBase62(id)]), []);
    }
    await billing.renewDue();
    assert.equal(await db.billingPeriod.count({ where: { billingAccountId: { in: kept.map(({ id }) => id) } } }), 2);
  });
});
