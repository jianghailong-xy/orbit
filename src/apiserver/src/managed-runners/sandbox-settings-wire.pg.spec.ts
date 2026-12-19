/**
 * Settings → Sandboxes over HTTP, as the web page reads and writes it (docs/sandbox-design.md §3, §9): the production
 * apiserver over a real PostgreSQL, with the real lifecycle on both sides. The sandboxes are made, run, stopped, woken
 * and purged by this process's lifecycle on a fake sandbox namespace with a clock it moves (test-support/
 * sandbox-world.ts), so every line of history and every run is one the lifecycle wrote; the server is a child process
 * on the same database and the same deployment id, and answers every read and the switch:
 *
 *   bash scripts/run-pg-spec.sh src/apiserver/src/managed-runners/sandbox-settings-wire.pg.spec.ts
 *
 *   (1) `GET /users/me` says sandboxes are available and the switch is on; `GET /sandboxes/account` lists every
 *       sandbox the account has had, the deleted one included; `GET /sandboxes/usage` and `GET /sandboxes/:id/history`
 *       answer its core-hours and each sandbox's lines;
 *   (2) `PATCH /users/me/preferences {sandboxesEnabled: false}` stops the two that run, TURNED_OFF_IN_SETTINGS, and
 *       then `POST /sandboxes`, `POST /runner/sandboxes` and `POST /sandboxes/:id/wake` answer 403
 *       SANDBOXES_TURNED_OFF with the Settings row; turning it on wakes nothing and a wake is admitted again;
 *   (3) another account, signed in, reads none of it: 404 for the history of a sandbox that is not its own;
 *   (4) a server with the deployment's switch off says so in `me`, and answers the section's routes 404.
 *
 * `src/web/src/test/sandboxSettingsPayloads.json` holds these answers for the web's tests. With
 * SANDBOX_SETTINGS_WIRE_OUT set to a file, this spec writes what the server answered there (the capture); without it,
 * it holds the committed file to the server: every answer has the same keys, of the same kinds, as the committed one.
 */
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { test } from 'node:test';

import { toUuid, uuidToBase62 } from '@orbit/shared';
import { RunnerStatus, type PrismaClient } from '@prisma/client';
import { Client } from 'pg';

import { call, startApiserver, type Apiserver } from '../auth/pat-test-apiserver';
import { generateToken, hashPassword, sha256 } from '../common/crypto.util';
import { prismaClientFor } from '../prisma/prisma-client';
import { assertCoordinatorPgUrlIsIsolated, verifyCoordinatorPgIdentity } from '../projects/coordinator-pg-test-safety';
import { parkedSandboxSession, sandboxWorld } from '../test-support/sandbox-world';
import { sandboxUnpackPodName } from './managed-sandbox-pods';

const URL_ = process.env.COORDINATOR_PG_URL;
const RUN = randomUUID().slice(0, 8);
/** build/managed-runners → build. */
const BUILD = path.resolve(__dirname, '..');
const FIXTURE = path.resolve(BUILD, '../../web/src/test/sandboxSettingsPayloads.json');
const MINUTE = 60_000;
const HOUR = 60 * MINUTE;

/**
 * Replaces the sandbox runtime a server builds: the real lifecycle of the spec's deployment (SPEC_ENVIRONMENT_ID), a
 * Kubernetes client that answers nothing, no worker, no readiness and no sweep; the spec's own lifecycle does the
 * steps that need a cluster. It is the switch on (`enabled`), whatever the server's environment says.
 */
const PRELOAD = String.raw`'use strict';
const Module = require('module');
const load = Module._load;
Module._load = function (request) {
  const exported = load.apply(this, arguments);
  if (/(^|[\\/])sandbox-worker(\.js)?$/.test(request) && exported && !exported.__specPatched) {
    exported.__specPatched = true;
    exported.createSandboxRuntime = (deps) => {
      const build = process.env.SPEC_BUILD_DIR;
      const { SandboxLifecycle } = require(build + '/managed-runners/sandbox-lifecycle.js');
      const { testManagedRunnerProfile } = require(build + '/test-support/managed-runner-profile.fixture.js');
      const nothing = () => new Proxy(function () {}, { get: (_t, key) => (key === 'then' ? undefined : nothing()), apply: async () => undefined });
      const kube = nothing();
      const images = { resolve: async () => { throw new Error('no registry in this spec'); } };
      const quiet = { log() {}, warn() {}, error() {} };
      const profile = testManagedRunnerProfile({ sandbox: true });
      profile.environmentId = process.env.SPEC_ENVIRONMENT_ID;
      const lifecycle = new SandboxLifecycle(deps.prisma, kube, profile, images, { log: quiet });
      return { enabled: true, lifecycle, readiness: null, sweep: null, worker: { start() {}, async stop() {} } };
    };
  }
  return exported;
};
`;

/**
 * What an answer is made of: each key's kind, and for a list the distinct shapes of its rows (how many rows a month or
 * a history has depends on the day the spec runs; what a row is does not).
 */
const shape = (value: unknown): unknown => {
  if (Array.isArray(value)) return [...new Set(value.map((item) => JSON.stringify(shape(item))))].sort().map((item) => JSON.parse(item) as unknown);
  if (value === null) return 'null';
  if (typeof value === 'object') return Object.fromEntries(Object.entries(value as object).sort(([a], [b]) => a.localeCompare(b)).map(([k, v]) => [k, shape(v)]));
  return typeof value;
};

test('Settings → Sandboxes on the wire: the list, history, usage and the switch as the web page reads them', { skip: !URL_, concurrency: 1, timeout: 600_000 }, async (t) => {
  const url = URL_!;
  assertCoordinatorPgUrlIsIsolated(url);
  const sql = new Client({ connectionString: url, connectionTimeoutMillis: 5_000 });
  await sql.connect();
  await verifyCoordinatorPgIdentity(sql);
  const prisma: PrismaClient = prismaClientFor(url);
  const servers: Apiserver[] = [];
  t.after(async () => {
    for (const server of servers) await server.stop();
    await prisma.$disconnect().catch(() => undefined);
    await sql.end().catch(() => undefined);
  });
  const scratch = path.join(tmpdir(), `sandbox-settings-wire-${RUN}`);
  mkdirSync(scratch, { recursive: true });
  const preload = path.join(scratch, 'preload.cjs');
  writeFileSync(preload, PRELOAD);

  const person = async (label: string) => {
    const made = { id: randomUUID(), email: `${label}-${RUN}@sandbox-settings.invalid`, password: `pw-${label}-${RUN}` };
    await sql.query(`INSERT INTO "user" (id, email, name, password_hash, role) VALUES ($1, $2, $3, $4, 'MEMBER')`, [made.id, made.email, label, hashPassword(made.password)]);
    return made;
  };
  const user = await person('owner');
  const stranger = await person('stranger');
  const token = generateToken(32);
  const runnerId = randomUUID();
  await prisma.runner.create({
    data: { id: runnerId, ownerId: user.id, name: `machine ${RUN}`, tokenHash: sha256(token), status: RunnerStatus.ONLINE, lastHeartbeatAt: new Date(), maxConcurrent: 4 },
  });
  const session = async (title: string) => {
    const id = await parkedSandboxSession(prisma, user.id, runnerId);
    await prisma.session.update({ where: { id }, data: { title } });
    return id;
  };
  const fixing = await session('Fix the flaky migration test');
  const building = await session('Build the web client in a sandbox');

  // ── the sandboxes, by the real lifecycle on a clock this spec moves ─────────────────────────────────────────────
  const w = await sandboxWorld(prisma);
  const real = new Date();
  const at = (when: Date | number) => {
    w.clock.now = new Date(when);
  };
  const ready = async () => {
    await w.sweepNow();
    assert.equal(await w.readiness?.refusal(), null, 'ready');
  };
  // Two months ago, the 15th: one core for two hours, stopped by its agent, woken an hour later for half an hour,
  // stopped idle, and deleted by the 30-day clock.
  const twoMonthsAgo = Date.UTC(real.getUTCFullYear(), real.getUTCMonth() - 2, 15, 9, 0, 0);
  at(twoMonthsAgo);
  await ready();
  const purged = await w.running(user.id, fixing, { purpose: 'Reproduce the flaky migration test on PostgreSQL 17', imageRef: 'postgres:17' });
  at(twoMonthsAgo + 2 * HOUR);
  await w.lifecycle.stop(user.id, purged.id, 'AGENT');
  await w.drive(purged.id, 'STOPPED');
  at(twoMonthsAgo + 3 * HOUR);
  await ready();
  await w.lifecycle.wake({ accountId: user.id, sandboxId: purged.id, runsForSessionId: fixing });
  await w.drive(purged.id, 'RUNNING');
  at(twoMonthsAgo + 3 * HOUR + 30 * MINUTE);
  await w.lifecycle.stop(user.id, purged.id, 'IDLE');
  const idle = await w.drive(purged.id, 'STOPPED');
  at(idle.purgeAt!.getTime() + MINUTE);
  assert.deepEqual(await w.lifecycle.purgeExpired(), [purged.id]);

  // Last day of the previous month: half a core for three hours in the owner's own terminal, stopped by its TTL, and kept.
  const lastMonth = Date.UTC(real.getUTCFullYear(), real.getUTCMonth(), 0, 9, 0, 0);
  at(lastMonth);
  await ready();
  const kept = await w.running(user.id, null, { purpose: 'Try the release build on Ubuntu 24.04', imageRef: 'ubuntu:24.04', cpuMillis: 500, ttlMinutes: 240 });
  at(lastMonth + 3 * HOUR);
  await w.lifecycle.stop(user.id, kept.id, 'TTL');
  await w.drive(kept.id, 'STOPPED');

  // Now: two cores for a session since 50 minutes ago, one that failed during unpack, one cancelled before it ran, and one core for another since 20.
  at(real.getTime() - 50 * MINUTE);
  await ready();
  // No image named: the deployment's default one, as most creates have it.
  const live = await w.running(user.id, fixing, { purpose: 'Run the apiserver pg specs for the canary fix', imageRef: undefined, cpuMillis: 2000, ttlMinutes: 480 });
  at(real.getTime() - 35 * MINUTE);
  const failed = await w.lifecycle.create({ accountId: user.id, createdBySessionId: building, runsForSessionId: building, createdByRunnerId: null, purpose: 'Verify the broken base image', imageRef: 'ghcr.io/acme/broken:latest' });
  await w.drive(failed.id, 'UNPACKING');
  await w.lifecycle.advance(failed.id);
  w.cluster.stopPod(sandboxUnpackPodName(failed.id), 1, 'Error');
  await w.drive(failed.id, 'FAILED');
  for (let i = 0; i < 3; i += 1) await w.lifecycle.advance(failed.id);
  at(real.getTime() - 30 * MINUTE);
  const cancelled = await w.lifecycle.create({ accountId: user.id, createdBySessionId: building, runsForSessionId: building, createdByRunnerId: null, purpose: 'Load the fixture database', imageRef: 'postgres:17' });
  at(real.getTime() - 29 * MINUTE);
  await w.lifecycle.stop(user.id, cancelled.id, 'AGENT');
  await w.drive(cancelled.id, 'CANCELLED');
  for (let i = 0; i < 3; i += 1) await w.lifecycle.advance(cancelled.id);
  at(real.getTime() - 20 * MINUTE);
  const other = await w.running(user.id, building, { purpose: 'Build the web client', imageRef: 'ghcr.io/acme/web-builder:2', ttlMinutes: 480 });
  await prisma.managedSandbox.update({ where: { id: live.id }, data: { diskUsedBytes: 1_288_490_189n } });
  await prisma.managedSandbox.update({ where: { id: kept.id }, data: { diskUsedBytes: 52_428_800n } });

  // ── the server ──────────────────────────────────────────────────────────────────────────────────────────────────
  const on = await startApiserver(url, `sandbox-settings-wire-${randomUUID()}`, { NODE_OPTIONS: `--require ${preload}`, SPEC_BUILD_DIR: BUILD, SPEC_ENVIRONMENT_ID: w.profile.environmentId });
  servers.push(on);
  const signIn = async (server: Apiserver, who: { email: string; password: string }) => {
    const login = await call(server, 'POST', '/api/auth/login', undefined, { email: who.email, password: who.password });
    assert.equal(login.status, 201, login.text);
    return login.json.accessToken as string;
  };
  const owner = await signIn(on, user);
  const read = async <T = Record<string, unknown>>(route: string, bearer = owner): Promise<T> => {
    const reply = await call(on, 'GET', route, bearer);
    assert.equal(reply.status, 200, `${route}: ${reply.text}`);
    return reply.json as T;
  };
  type Row = { id: string; state: string; stopReason: string | null; purgeReason: string | null; purgedAt: string | null; runsForSessionTitle: string | null; purpose: string | null };
  type Line = { kind: string; stopReason: string | null; purgeReason: string | null; sessionTitle: string | null; at: string };
  type Usage = { asOf: string; months: Array<{ month: string; coreHours: number; sandboxes: Array<{ sandboxId: string; coreHours: number }> }>; sandboxes: Array<{ sandboxId: string; coreHours: number }> };
  const pub = uuidToBase62;
  const captured: Record<string, unknown> = {};

  // (1) the page's first reads.
  const me = await read<{ sandboxesAvailable: boolean; preferences: Record<string, unknown> }>('/api/users/me');
  assert.equal(me.sandboxesAvailable, true);
  assert.equal('sandboxesEnabled' in me.preferences, false, 'never written: on');
  captured.me = me;
  const sandboxes = await read<Row[]>('/api/sandboxes/account');
  captured.sandboxes = sandboxes;
  assert.deepEqual(
    sandboxes.map((row) => [toUuid(row.id), row.state, row.stopReason, row.purgeReason, row.runsForSessionTitle]),
    [
      [other.id, 'RUNNING', null, null, 'Build the web client in a sandbox'],
      [cancelled.id, 'CANCELLED', 'AGENT', null, 'Build the web client in a sandbox'],
      [failed.id, 'FAILED', null, null, 'Build the web client in a sandbox'],
      [live.id, 'RUNNING', null, null, 'Fix the flaky migration test'],
      [kept.id, 'STOPPED', 'TTL', null, null],
      [purged.id, 'PURGED', 'IDLE', 'EXPIRED', 'Fix the flaky migration test'],
    ],
    'every sandbox of the account, newest first, the deleted one included',
  );
  const history: Record<string, Line[]> = {};
  for (const row of [cancelled, failed, other, live, kept, purged]) history[pub(row.id)] = await read<Line[]>(`/api/sandboxes/${pub(row.id)}/history`);
  captured.history = history;
  assert.deepEqual(history[pub(purged.id)].map((line) => [line.kind, line.stopReason ?? line.purgeReason, line.sessionTitle]), [
    ['CREATED', null, 'Fix the flaky migration test'], ['STOPPED', 'AGENT', null], ['WOKEN', null, 'Fix the flaky migration test'], ['STOPPED', 'IDLE', null], ['PURGED', 'EXPIRED', null],
  ]);
  assert.deepEqual(history[pub(kept.id)].map((line) => [line.kind, line.stopReason]), [['CREATED', null], ['STOPPED', 'TTL']]);
  assert.deepEqual(history[pub(cancelled.id)].map((line) => [line.kind, line.stopReason]), [['CREATED', null], ['STOPPED', 'AGENT']]);
  assert.deepEqual(history[pub(failed.id)].map((line) => line.kind), ['CREATED', 'FAILED']);
  const usage = await read<Usage>('/api/sandboxes/usage');
  captured.usage = usage;
  const hours = Object.fromEntries(usage.sandboxes.map((row) => [toUuid(row.sandboxId), row.coreHours]));
  assert.deepEqual([hours[purged.id], hours[kept.id], hours[cancelled.id], hours[failed.id]], [2.5, 1.5, undefined, undefined], '1 × 2.5 h; 0.5 × 3 h; none for those that never ran');
  assert.ok(hours[live.id] >= 1.666 && hours[live.id] < 1.75, `two cores for 50 minutes and counting: ${hours[live.id]}`);
  assert.ok(hours[other.id] >= 0.333 && hours[other.id] < 0.4, `one core for 20 minutes and counting: ${hours[other.id]}`);
  assert.equal(usage.months[0].month, real.toISOString().slice(0, 7), 'the current month first');
  const oldest = usage.months[usage.months.length - 1];
  assert.deepEqual([oldest.month, oldest.coreHours, oldest.sandboxes.map((row) => toUuid(row.sandboxId))], [new Date(twoMonthsAgo).toISOString().slice(0, 7), 2.5, [purged.id]]);
  const total = usage.months.reduce((sum, month) => sum + month.coreHours, 0);
  assert.ok(Math.abs(total - usage.sandboxes.reduce((sum, row) => sum + row.coreHours, 0)) < 0.01, 'the months add up to the sandboxes');

  // (2) off: what runs stops, with the reason; creates and wakes are refused; on again allows them and wakes nothing.
  const off = await call(on, 'PATCH', '/api/users/me/preferences', owner, { sandboxesEnabled: false });
  assert.equal(off.status, 200, off.text);
  assert.equal((off.json.preferences as Record<string, unknown>).sandboxesEnabled, false);
  captured.turnedOff = off.json;
  const stopping = await read<Row[]>('/api/sandboxes/account');
  captured.sandboxesStopping = stopping;
  const stateOf = (rows: Row[], id: string) => rows.filter((row) => toUuid(row.id) === id).map((row) => [row.state, row.stopReason])[0];
  for (const id of [live.id, other.id]) assert.deepEqual(stateOf(stopping, id), ['STOPPING', 'TURNED_OFF_IN_SETTINGS']);
  assert.deepEqual(stateOf(stopping, kept.id), ['STOPPED', 'TTL'], 'one stopped earlier keeps its reason');
  // The cluster's half of the stop, by this process's lifecycle: the Pod goes, the volume stays.
  at(Date.now());
  for (const id of [live.id, other.id]) {
    const stopped = await w.drive(id, 'STOPPED');
    assert.ok(stopped.reservedDiskGiB > 0 && stopped.purgeAt !== null, 'its storage is kept, with the usual date');
  }
  captured.sandboxesOff = await read<Row[]>('/api/sandboxes/account');
  captured.historyOff = { [pub(live.id)]: await read<Line[]>(`/api/sandboxes/${pub(live.id)}/history`) };
  assert.deepEqual((captured.historyOff as Record<string, Line[]>)[pub(live.id)].map((line) => [line.kind, line.stopReason]), [['CREATED', null], ['STOPPED', 'TURNED_OFF_IN_SETTINGS']]);
  captured.usageOff = await read<Usage>('/api/sandboxes/usage');

  const refusals = [
    await call(on, 'POST', '/api/sandboxes', owner, { purpose: 'One more' }),
    await call(on, 'POST', '/api/runner/sandboxes', token, { purpose: 'One more' }, { 'x-orbit-session-id': pub(fixing) }),
    await call(on, 'POST', `/api/sandboxes/${pub(live.id)}/wake`, owner, {}),
    await call(on, 'POST', `/api/runner/sandboxes/${pub(live.id)}/wake`, token, {}, { 'x-orbit-session-id': pub(fixing) }),
  ];
  for (const refusal of refusals) {
    assert.equal(refusal.status, 403, refusal.text);
    assert.equal(refusal.json.code, 'SANDBOXES_TURNED_OFF', refusal.text);
    assert.match(String(refusal.json.message), /^Sandboxes are turned off for this account in Settings \(Sandboxes\)\./);
    assert.deepEqual(refusal.json.settings, [{ key: 'sandboxesEnabled', title: 'Sandboxes', path: '/settings/sandboxes', link: 'orbit-settings:sandboxesEnabled' }]);
  }
  captured.refusal = refusals[0].json;
  assert.equal(await prisma.managedSandbox.count({ where: { accountId: user.id } }), 6, 'a refused create writes no row');
  const settings = await call(on, 'GET', '/api/runner/settings', token, undefined, { 'x-orbit-session-id': pub(fixing) });
  assert.equal(settings.status, 200, settings.text);
  assert.equal((settings.json.settings as Array<{ key: string; value: unknown }>).find((row) => row.key === 'sandboxesEnabled')?.value, false, 'settings_get reads it off');

  const onAgain = await call(on, 'PATCH', '/api/users/me/preferences', owner, { sandboxesEnabled: true });
  assert.equal(onAgain.status, 200, onAgain.text);
  captured.turnedOn = onAgain.json;
  const after = await read<Row[]>('/api/sandboxes/account');
  for (const id of [live.id, other.id]) assert.deepEqual(stateOf(after, id), ['STOPPED', 'TURNED_OFF_IN_SETTINGS'], 'turning it on wakes nothing');
  const wake = await call(on, 'POST', `/api/sandboxes/${pub(live.id)}/wake`, owner, {});
  assert.equal(wake.status, 202, wake.text);
  assert.equal(wake.json.state, 'WAKING');

  // (3) another account, signed in.
  const theirs = await signIn(on, stranger);
  for (const id of [live.id, purged.id]) {
    const reply = await call(on, 'GET', `/api/sandboxes/${pub(id)}/history`, theirs);
    assert.equal(reply.status, 404, reply.text);
    assert.equal(reply.json.message, 'sandbox not found');
  }
  const unknown = await call(on, 'GET', `/api/sandboxes/${pub(randomUUID())}/history`, owner);
  assert.deepEqual([unknown.status, unknown.json.message], [404, 'sandbox not found'], 'as one that does not exist answers its own account');
  assert.deepEqual(await read('/api/sandboxes/account', theirs), []);
  const none = await read<Usage>('/api/sandboxes/usage', theirs);
  assert.deepEqual([none.months.map((month) => [month.coreHours, month.sandboxes]), none.sandboxes], [[[0, []]], []]);
  captured.emptyUsage = none;

  // (4) the deployment's own switch off: `me` says so, and the section's routes are not there.
  const noSandboxes = await startApiserver(url, `sandbox-settings-wire-${randomUUID()}`, { ORBIT_MANAGED_RUNNER_SANDBOX_ENABLED: 'false' });
  servers.push(noSandboxes);
  const there = await signIn(noSandboxes, user);
  const meThere = await call(noSandboxes, 'GET', '/api/users/me', there);
  assert.equal(meThere.json.sandboxesAvailable, false);
  for (const route of ['/api/sandboxes/account', '/api/sandboxes/usage', `/api/sandboxes/${pub(live.id)}/history`]) {
    assert.equal((await call(noSandboxes, 'GET', route, there)).status, 404, route);
  }

  const out = process.env.SANDBOX_SETTINGS_WIRE_OUT;
  if (out) {
    writeFileSync(out, `${JSON.stringify(captured, null, 2)}\n`);
    return;
  }
  const committed = JSON.parse(readFileSync(FIXTURE, 'utf8')) as Record<string, unknown>;
  assert.deepEqual(Object.keys(committed).sort(), Object.keys(captured).sort());
  // The histories are keyed by sandbox ids, which are each run's own: what is held is the lines.
  const held = (key: string, value: unknown) => (key === 'history' || key === 'historyOff' ? Object.values(value as object) : value);
  for (const key of Object.keys(captured)) assert.deepEqual(shape(held(key, committed[key])), shape(held(key, captured[key])), key);
});
