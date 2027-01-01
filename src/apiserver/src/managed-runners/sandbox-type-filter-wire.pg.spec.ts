/**
 * Settings → Sandboxes narrowed to one type, over HTTP (docs/sandbox-design.md S39): the production apiserver over a
 * real PostgreSQL, its rows and runs written here, since the filter reads them however they came about:
 *
 *   bash scripts/run-pg-spec.sh src/apiserver/src/managed-runners/sandbox-type-filter-wire.pg.spec.ts
 *
 *   (1) `GET /sandboxes/account/page?kind=`: each type's pages, walked two rows at a time, hold that type's rows and no
 *       other, the live ones first and then the ended ones, newest first within each, with that type's count; so do
 *       `scope=active` and `month=`; a type that is not one is refused 400;
 *   (2) without `kind` the answer is what it was: every type, and no new key;
 *   (3) `GET /sandboxes/usage`'s `byKind` adds up to the account's months and days, and to nobody else's;
 *   (4) the administrator's read of an account keeps its shape.
 *
 * `src/web/src/test/sandboxTypeFilterPayloads.json` holds the first account's answers for the clients' tests (web,
 * OrbitKit, Android). With SANDBOX_TYPE_FILTER_WIRE_OUT set to a file, this spec writes them there; without it, it
 * holds the committed file to the server: the same keys, of the same kinds.
 */
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { test } from 'node:test';

import { toUuid } from '@orbit/shared';
import type { ManagedSandboxKind, ManagedSandboxState, Prisma } from '@prisma/client';
import { Client } from 'pg';

import { call, startApiserver } from '../auth/pat-test-apiserver';
import { hashPassword } from '../common/crypto.util';
import { prismaClientFor } from '../prisma/prisma-client';
import { assertCoordinatorPgUrlIsIsolated, verifyCoordinatorPgIdentity } from '../projects/coordinator-pg-test-safety';
import { testManagedRunnerProfile } from '../test-support/managed-runner-profile.fixture';
import { testMacosProfile } from '../test-support/macos-sandbox-profile.fixture';

const URL_ = process.env.COORDINATOR_PG_URL;
const RUN = randomUUID().slice(0, 8);
/** build/managed-runners → build. */
const BUILD = path.resolve(__dirname, '..');
const FIXTURE = path.resolve(BUILD, '../../web/src/test/sandboxTypeFilterPayloads.json');
const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;
const KINDS: ManagedSandboxKind[] = ['LINUX', 'ANDROID', 'WINDOWS', 'MACOS'];

/** Every type turned on, the real routes and reads, and no worker, sweep or cluster behind them. */
const PRELOAD = String.raw`const Module = require('node:module');
const load = Module._load;
Module._load = function (request) {
  const exported = load.apply(this, arguments);
  if (request.endsWith('/sandbox-worker') && exported.createSandboxRuntime) {
    exported.createSandboxRuntime = (deps) => {
      const { SandboxLifecycle } = require(process.env.SPEC_BUILD_DIR + '/managed-runners/sandbox-lifecycle.js');
      const lifecycle = new SandboxLifecycle(deps.prisma, {}, JSON.parse(process.env.SPEC_PROFILE), {});
      return { enabled: true, lifecycle, readiness: null, sweep: null, worker: { start() {}, async stop() {} } };
    };
  }
  return exported;
};
`;

/** What an answer is made of: each key's kind, and for a list the distinct shapes of its rows. */
const shape = (value: unknown): unknown => {
  if (Array.isArray(value)) return [...new Set(value.map((item) => JSON.stringify(shape(item))))].sort().map((item) => JSON.parse(item) as unknown);
  if (value === null) return 'null';
  if (typeof value === 'object') return Object.fromEntries(Object.entries(value as object).sort(([a], [b]) => a.localeCompare(b)).map(([k, v]) => [k, shape(v)]));
  return typeof value;
};

type Row = { id: string; kind: ManagedSandboxKind; state: string; createdAt: string };
type Page = { items: Row[]; nextCursor: string | null; total: number; kind?: string };
type Month = { month: string; coreHours: number; days: Array<{ day: string; coreHours: number }> };
type Usage = { asOf: string; months: Month[]; days: Month['days']; kinds: string[]; byKind: Record<ManagedSandboxKind, Month[]> };

test('Settings → Sandboxes by type on the wire', { skip: !URL_, concurrency: 1, timeout: 600_000 }, async (t) => {
  const url = URL_!;
  assertCoordinatorPgUrlIsIsolated(url);
  const sql = new Client({ connectionString: url, connectionTimeoutMillis: 5_000 });
  await sql.connect();
  const prisma = prismaClientFor(url);
  t.after(async () => {
    await prisma.$disconnect().catch(() => undefined);
    await sql.end().catch(() => undefined);
  });
  await verifyCoordinatorPgIdentity(sql);

  const deploymentId = `type-filter-${RUN}`;
  const person = async (label: string, role: 'MEMBER' | 'ADMIN' = 'MEMBER') => {
    const password = `pw-${label}-${RUN}`;
    const { id, email } = await prisma.user.create({ data: { email: `${label}-${RUN}@type-filter.invalid`, name: label, passwordHash: hashPassword(password), role } });
    return { id, email, password };
  };
  const now = Date.now();
  const SHAPE = {
    LINUX: () => ({ imageRef: `registry.example/orbit-sandbox@sha256:${'c'.repeat(64)}`, pvcName: `sandbox-${randomUUID()}`, cpu: 2000, memoryMiB: 8192, diskGiB: 16 }),
    ANDROID: () => ({ imageRef: `registry.example/api36-phone@sha256:${'c'.repeat(64)}`, androidProfile: 'api36-phone', cpu: 2000, memoryMiB: 8192, diskGiB: 0 }),
    WINDOWS: () => ({ imageRef: `registry.example/win11-dev@sha256:${'c'.repeat(64)}`, windowsProfile: 'win11-dev', cpu: 4000, memoryMiB: 8192, diskGiB: 0 }),
    MACOS: () => ({ imageRef: `registry.example/macos26@sha256:${'c'.repeat(64)}`, macosProfile: 'macos26-dev', cpu: 4000, memoryMiB: 6144, diskGiB: 0 }),
  } satisfies Record<ManagedSandboxKind, () => Omit<Prisma.ManagedSandboxUncheckedCreateInput, 'accountId' | 'deploymentId'>>;
  /** A sandbox made `minutes` ago, with a run of `[from, to]` minutes ago for each of `runs`, `to` null while it goes on. */
  const sandbox = async (
    accountId: string, kind: ManagedSandboxKind, state: ManagedSandboxState, minutes: number,
    runs: Array<[number, number | null]> = [], more: Partial<Prisma.ManagedSandboxUncheckedCreateInput> = {},
  ) => {
    const shaped = SHAPE[kind]();
    const last = runs.at(-1);
    const ended = last && last[1] !== null ? new Date(now - last[1] * MINUTE) : null;
    return prisma.managedSandbox.create({
      data: {
        ...shaped, accountId, deploymentId, kind, state, hasRun: runs.length > 0,
        createdAt: new Date(now - minutes * MINUTE), requestedAt: new Date(now - minutes * MINUTE),
        runStartedAt: last ? new Date(now - last[0] * MINUTE) : null, stoppedAt: ended,
        ...(state === 'RUNNING' ? { stopsAt: new Date(now + 75 * MINUTE) } : {}),
        ...(state === 'STOPPED' ? { purgeAt: new Date(now + 30 * DAY), diskUsedBytes: 5_046_586_572n } : {}),
        ...(state === 'PURGED' ? { purgedAt: ended, purgeReason: 'RECYCLED' as const } : {}),
        runs: { create: runs.map(([from, to]) => ({ cpu: shaped.cpu, startedAt: new Date(now - from * MINUTE), endedAt: to === null ? null : new Date(now - to * MINUTE) })) },
        ...more,
      },
    });
  };

  // The account of docs/mocks/sandbox-type-filter: one macOS and one Linux sandbox running, two stopped Linux ones, one
  // Windows and three macOS ones discarded, and no Android one ever.
  const owner = await person('owner');
  /** A run of `hours` ending `days` days before now. */
  const ago = (days: number, hours: number): [number, number] => [days * 1440 + hours * 60, days * 1440];
  await sandbox(owner.id, 'MACOS', 'RUNNING', 46, [[45, null]], { purpose: 'Build OrbitKit on macOS 26' });
  await sandbox(owner.id, 'LINUX', 'RUNNING', 22, [[21, null]], { purpose: 'Run the apiserver pg specs', diskUsedBytes: 5_046_586_572n });
  await sandbox(owner.id, 'LINUX', 'STOPPED', 22 * 1440, [ago(21, 1.5), ago(19, 2.5), ago(16, 4), ago(13, 3), ago(12, 2), ago(8, 4), ago(6, 3), ago(3, 1), [86, 40]], { purpose: 'Compile and test the merged Android client', stopReason: 'AGENT' });
  await sandbox(owner.id, 'MACOS', 'PURGED', 5 * 1440, [ago(4, 0.25)], { purpose: 'Check the Safari login page', stopReason: 'OWNER' });
  await sandbox(owner.id, 'WINDOWS', 'PURGED', 7 * 1440, [ago(6, 0.2)], { purpose: 'Install the runner with install.ps1', stopReason: 'OWNER' });
  await sandbox(owner.id, 'MACOS', 'PURGED', 3 * 1440, [ago(2, 0.5)], { purpose: 'Run the runner-go tests on macOS', stopReason: 'TTL' });
  await sandbox(owner.id, 'LINUX', 'STOPPED', 40 * 1440, [ago(35, 5), ago(10, 1)], { purpose: 'Check the migration on Postgres 17', stopReason: 'AGENT' });
  await sandbox(owner.id, 'MACOS', 'PURGED', 9 * 1440, [ago(1, 1)], { purpose: 'Try the pkg postinstall script' });

  // Another account, for the order: seven of each type in every group, some made in the same instant, one waiting that
  // has never run (Running and pending has it, History and its count do not).
  const busy = await person('busy');
  for (const [k, kind] of KINDS.entries()) {
    await sandbox(busy.id, kind, 'QUEUED', 1 + k, [], { queuedFrom: 'PROVISIONING', queuedAt: new Date(now - MINUTE) });
    await sandbox(busy.id, kind, 'RUNNING', 500, [[500, null]]);
    await sandbox(busy.id, kind, 'STOPPING', 500, [[499, 30]]);
    await sandbox(busy.id, kind, 'PURGED', 100, [[100, 90]]);
    await sandbox(busy.id, kind, 'FAILED', 100, [], { failure: 'STARTING: no' });
    await sandbox(busy.id, kind, 'CANCELLED', 90 + k);
    await sandbox(busy.id, kind, 'PURGED', 60 * 1440, [ago(59, 2)]);
  }

  const scratch = mkdtempSync(path.join(tmpdir(), 'sandbox-type-filter-'));
  t.after(() => rmSync(scratch, { recursive: true, force: true }));
  const preload = path.join(scratch, 'sandbox.cjs');
  writeFileSync(preload, PRELOAD);
  const profile = testManagedRunnerProfile({ sandbox: true });
  profile.environmentId = deploymentId;
  Object.assign(profile.sandbox!, { windows: { enabled: true }, android: { enabled: true }, macos: testMacosProfile(owner.id, []) });
  const api = await startApiserver(url, `sandbox-type-filter-${randomUUID()}`, {
    NODE_OPTIONS: `--require ${preload}`, SPEC_BUILD_DIR: BUILD, SPEC_PROFILE: JSON.stringify(profile),
  });
  t.after(() => api.stop());
  const signIn = async (who: { email: string; password: string }) => {
    const login = await call(api, 'POST', '/api/auth/login', undefined, { email: who.email, password: who.password });
    assert.equal(login.status, 201, login.text);
    return login.json.accessToken as string;
  };
  const [ownerToken, busyToken] = [await signIn(owner), await signIn(busy)];
  const read = async <T>(route: string, token: string): Promise<T> => {
    const reply = await call(api, 'GET', `/api${route}`, token);
    assert.equal(reply.status, 200, `${route}: ${reply.text}`);
    return reply.json as T;
  };

  await t.test('(1) each type pages alone, in order, with its own count', async () => {
    const live = new Set(['RUNNING', 'STOPPING', 'QUEUED']);
    for (const kind of KINDS) {
      const rows = await prisma.managedSandbox.findMany({ where: { accountId: busy.id, kind, state: { not: 'QUEUED' } } });
      const expected = rows
        .sort((a, b) => Number(live.has(b.state)) - Number(live.has(a.state)) || b.createdAt.getTime() - a.createdAt.getTime() || (a.id < b.id ? 1 : -1))
        .map((row) => row.id);
      const walked: Row[] = [];
      let cursor: string | null = null;
      let pages = 0;
      do {
        const page: Page = await read(`/sandboxes/account/page?kind=${kind}&limit=2${cursor ? `&cursor=${cursor}` : ''}`, busyToken);
        assert.deepEqual([page.total, page.kind], [6, kind], 'the count is the type\'s on every page, and the answer names it');
        walked.push(...page.items);
        cursor = page.nextCursor;
        pages += 1;
      } while (cursor);
      assert.equal(pages, 3, kind);
      assert.deepEqual(walked.map((row) => toUuid(row.id)), expected, `${kind}: live first, then ended, newest first`);
      assert.deepEqual([...new Set(walked.map((row) => row.kind))], [kind]);

      const active = await read<Page>(`/sandboxes/account/page?scope=active&kind=${kind}`, busyToken);
      assert.deepEqual(active.items.map((row) => [row.kind, row.state]).sort(), [[kind, 'QUEUED'], [kind, 'RUNNING'], [kind, 'STOPPING']]);
      assert.deepEqual([active.total, active.kind], [6, kind]);
      const month = new Date(now - 59 * DAY).toISOString().slice(0, 7);
      const then = await read<Page>(`/sandboxes/account/page?month=${month}&kind=${kind}`, busyToken);
      assert.ok(then.items.length > 0 && then.items.every((row) => row.kind === kind), `${kind} in ${month}`);
    }
    const none = await read<Page>('/sandboxes/account/page?kind=ANDROID', ownerToken);
    assert.deepEqual(none, { items: [], nextCursor: null, total: 0, kind: 'ANDROID' });
    for (const kind of ['PLAN9', 'macos', 'LINUX&kind=MACOS']) {
      const refused = await call(api, 'GET', `/api/sandboxes/account/page?kind=${kind}`, ownerToken);
      assert.deepEqual([refused.status, refused.json.message], [400, 'invalid kind'], kind);
    }
  });

  await t.test('(2) without a type the answer is every type\'s, in one order, with no new key', async () => {
    const all = await read<Page>('/sandboxes/account/page', busyToken);
    assert.deepEqual(Object.keys(all).sort(), ['items', 'nextCursor', 'total']);
    assert.deepEqual([all.total, all.items.length, new Set(all.items.map((row) => row.kind)).size], [24, 24, 4]);
    const ended = all.items.filter((row) => !['RUNNING', 'STOPPING'].includes(row.state)).map((row) => row.createdAt);
    assert.deepEqual(ended, [...ended].sort().reverse());
    assert.equal((await read<Page>('/sandboxes/account/page?kind=', busyToken)).total, 24);
  });

  await t.test('(3) the types add up to the account, by month and by day', async () => {
    for (const token of [ownerToken, busyToken]) {
      const usage = await read<Usage>('/sandboxes/usage?tz=Asia/Shanghai', token);
      assert.deepEqual(Object.keys(usage.byKind).sort(), [...KINDS].sort());
      const months = KINDS.flatMap((kind) => usage.byKind[kind]);
      const near = (a: number, b: number, what: string) => assert.ok(Math.abs(a - b) < 0.003, `${what}: ${a} and ${b}`);
      assert.ok(usage.months.length >= 2 && usage.months[1].coreHours > 0);
      for (const month of usage.months) {
        near(months.filter((m) => m.month === month.month).reduce((sum, m) => sum + m.coreHours, 0), month.coreHours, month.month);
        for (const day of month.days) near(months.flatMap((m) => m.days).filter((d) => d.day === day.day).reduce((sum, d) => sum + d.coreHours, 0), day.coreHours, day.day);
      }
      for (const kind of KINDS) assert.equal(usage.byKind[kind][0].month, usage.months[0].month, `${kind} has the current month`);
    }
    const mine = await read<Usage>('/sandboxes/usage', ownerToken);
    assert.deepEqual(mine.byKind.ANDROID, [{ month: mine.months[0].month, coreHours: 0, days: [] }], 'another account\'s Android hours are not here');
    assert.deepEqual(mine.kinds, ['LINUX', 'WINDOWS', 'ANDROID', 'MACOS']);
  });

  await t.test('(4) the administrator reads an account as before', async () => {
    const admin = await signIn(await person('admin', 'ADMIN'));
    assert.deepEqual(Object.keys(await read<object>(`/admin/sandboxes/usage/${owner.id}`, admin)).sort(), ['asOf', 'days', 'months', 'sandboxes']);
  });

  // The clients' capture: what the page reads with no type, and with each.
  const captured = {
    account: await read('/sandboxes/account', ownerToken),
    active: await read('/sandboxes/account/page?scope=active', ownerToken),
    all: await read('/sandboxes/account/page?limit=50', ownerToken),
    usage: await read('/sandboxes/usage?tz=UTC', ownerToken),
    byKind: Object.fromEntries(await Promise.all(KINDS.map(async (kind) => [kind, {
      active: await read(`/sandboxes/account/page?scope=active&kind=${kind}`, ownerToken),
      all: await read(`/sandboxes/account/page?limit=50&kind=${kind}`, ownerToken),
    }] as const))),
  };
  const out = process.env.SANDBOX_TYPE_FILTER_WIRE_OUT;
  if (out) {
    writeFileSync(out, `${JSON.stringify(captured, null, 2)}\n`);
    return;
  }
  const committed = JSON.parse(readFileSync(FIXTURE, 'utf8')) as Record<string, unknown>;
  assert.deepEqual(Object.keys(committed).sort(), Object.keys(captured).sort());
  // Early in a month a type's last runs are the month before's, and its current month is there with no days: what is held
  // is the shape of a month with usage, where the type has one.
  const used = (usage: unknown) => {
    const { byKind, ...rest } = usage as Usage;
    return { ...rest, byKind: Object.fromEntries(Object.entries(byKind).map(([kind, months]) => {
      const withDays = months.filter((month) => month.days.length > 0);
      return [kind, withDays.length > 0 ? withDays : months];
    })) };
  };
  const held = (key: string, value: unknown) => shape(key === 'usage' ? used(value) : value);
  for (const key of Object.keys(captured) as Array<keyof typeof captured>) assert.deepEqual(held(key, committed[key]), held(key, captured[key]), key);
});
