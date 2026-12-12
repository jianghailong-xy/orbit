import 'reflect-metadata';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import { RequestMethod } from '@nestjs/common';
import { GUARDS_METADATA, METHOD_METADATA, PATH_METADATA } from '@nestjs/common/constants';
import { Reflector } from '@nestjs/core';
import { Prisma } from '@prisma/client';
import { RUNNER_SELF_UPDATE_STATES, RunnerStatus, type RunnerSelfUpdate } from '@orbit/shared';
import { JwtAuthGuard } from '../auth/jwt-auth.guard';
import { patDeclaration } from '../auth/pat-scope.decorator';
import { sanitizeRunnerSelfUpdate } from '../common/runner-self-update';
import type { PrismaService } from '../prisma/prisma.service';
import type { RealtimeService } from '../realtime/realtime.service';
import { RunnerApiController } from '../runner-api/runner-api.controller';
import { RunnersController } from './runners.controller';
import { RunnersService } from './runners.service';

const OWNER = '22222222-2222-4222-8222-222222222222';
const RUNNER_ID = '11111111-1111-4111-8111-111111111111';

const REPORT: RunnerSelfUpdate = {
  state: 'failed',
  reason: 'installing 0.1.300: download failed: HTTP 502',
  installDir: '/home/u/.orbit/bin',
  lastUpdatedAt: '2026-10-06T06:00:00.000Z',
  lastUpdatedFrom: '0.1.200',
  lastUpdatedTo: '0.1.217',
};

// ── the report, as stored and as returned ─────────────────────────────────────────────────────

test('a report is kept field for field, under every state the runner can send', () => {
  assert.deepEqual(sanitizeRunnerSelfUpdate(REPORT), REPORT);
  for (const state of RUNNER_SELF_UPDATE_STATES) {
    assert.deepEqual(sanitizeRunnerSelfUpdate({ state }), { state });
  }
});

test('no usable report is null, never a guess', () => {
  for (const value of [undefined, null, 'enabled', 42, [], {}, { state: 'updating' }, { state: 7 }, { reason: 'x' }]) {
    assert.equal(sanitizeRunnerSelfUpdate(value), null, JSON.stringify(value));
  }
});

test('malformed fields are dropped one by one, and what Postgres cannot store is removed', () => {
  assert.deepEqual(
    sanitizeRunnerSelfUpdate({
      state: 'dirNotWritable',
      reason: '   ',
      installDir: '/usr/local/\u0000bin',
      lastUpdatedAt: 'yesterday',
      lastUpdatedFrom: 7,
      lastUpdatedTo: '0.1.217',
      extra: 'ignored',
    }),
    { state: 'dirNotWritable', installDir: '/usr/local/bin', lastUpdatedTo: '0.1.217' },
  );
  // The runner's RFC3339 seconds come back as the ISO the other dates in this API use.
  assert.equal(sanitizeRunnerSelfUpdate({ state: 'enabled', lastUpdatedAt: '2026-10-06T06:00:00Z' })?.lastUpdatedAt,
    '2026-10-06T06:00:00.000Z');
  assert.equal(sanitizeRunnerSelfUpdate({ state: 'failed', reason: 'x'.repeat(5000) })?.reason?.length, 1000);
});

test('a runner that reports Beta updates off as a failed check is read as up to date with what it is offered', () => {
  const reason =
    'cannot read the release to install: GET /runner/release?latest=0.2.2-beta.8 -> 409\n' +
    '  refused: RUNNER_RELEASE_BETA_DECLINED\n{"code":"RUNNER_RELEASE_BETA_DECLINED","betaDeclined":true}';
  assert.deepEqual(sanitizeRunnerSelfUpdate({ state: 'failed', reason, lastUpdatedTo: '0.2.2-beta.5' }), {
    state: 'enabled',
    lastUpdatedTo: '0.2.2-beta.5',
  });
  // Any other failure stays one.
  assert.equal(sanitizeRunnerSelfUpdate({ state: 'failed', reason: '409 REFUSED' })?.state, 'failed');
});

// ── the heartbeat ─────────────────────────────────────────────────────────────────────────────

/** A heartbeat against one runner row: what each beat wrote, and the update request on the row. */
function heartbeatHarness(row: Record<string, unknown> = {}) {
  const writes: Array<Record<string, unknown>> = [];
  const claims: Array<Record<string, unknown>> = [];
  const prisma = {
    runnerPresence: { upsert: async () => ({}) },
    runner: {
      update: async ({ data }: { data: Record<string, unknown> }) => {
        writes.push(data);
        for (const [column, value] of Object.entries(data)) {
          if (value !== undefined) row[column] = value;
        }
        return { maxConcurrent: 2, ...row };
      },
      findUnique: async () => row,
      // The one-slot requests the beat claims: a conditional clear that matches only while one is
      // pending, as PostgreSQL's would.
      updateMany: async (args: { where: Record<string, unknown>; data: Record<string, unknown> }) => {
        const [column] = Object.keys(args.data);
        if (args.where.id !== RUNNER_ID || row[column] == null) return { count: 0 };
        claims.push(args);
        row[column] = null;
        return { count: 1 };
      },
    },
    workspaceMachine: { findMany: async () => [] },
  } as never;
  const realtime = {
    drainCancellations: async () => [],
    drainMergeRequests: async () => [],
    drainCommitRequests: async () => [],
    drainArtifactRequests: async () => [],
  } as never;
  const api = new RunnerApiController(prisma, {} as never, realtime, {} as never, {} as never, {} as never,
    { appendFor: async (_tx: unknown, _sessionId: unknown, content?: string) => content } as never);
  const beat = (extra: Record<string, unknown> = {}) =>
    api.heartbeat({ id: RUNNER_ID, version: null }, { status: RunnerStatus.ONLINE, idleCapacity: 1, ...extra });
  return { beat, writes, claims, row };
}

test('a heartbeat stores the runner’s self-update report', async () => {
  const h = heartbeatHarness();
  await h.beat({ selfUpdate: { ...REPORT, extra: 'dropped' } });
  assert.deepEqual(h.writes[0].selfUpdate, REPORT);
});

// Unlike engines or repos, an omitted report is not "no news": it is a binary that does not report
// one — an older release, or one a rollback put back — and the newer binary's state must not outlive it.
test('a beat without a report writes NULL rather than keeping the last one', async () => {
  const h = heartbeatHarness({ selfUpdate: REPORT });
  await h.beat();
  assert.equal(h.writes[0].selfUpdate, Prisma.DbNull);
  await h.beat({ selfUpdate: { state: 'restarting' } });
  assert.equal(h.writes[1].selfUpdate, Prisma.DbNull, 'a state this server cannot read is not stored');
});

test('Update Runner Now is handed to the next heartbeat once, and cleared as it goes', async () => {
  const h = heartbeatHarness({ selfUpdateRequestedAt: new Date('2026-10-06T06:00:00.000Z') });
  assert.equal((await h.beat()).checkSelfUpdate, true);
  assert.deepEqual(h.claims, [{
    where: { id: RUNNER_ID, selfUpdateRequestedAt: { not: null } },
    data: { selfUpdateRequestedAt: null },
  }]);
  assert.equal(h.row.selfUpdateRequestedAt, null);
  // The answer is the state later beats report, so a redelivered request would re-run the check on
  // every beat.
  assert.equal((await h.beat()).checkSelfUpdate, undefined);
});

test('a runner nobody asked is told nothing', async () => {
  const h = heartbeatHarness();
  assert.equal((await h.beat()).checkSelfUpdate, undefined);
});

// A runner draining for an update claims for the sessions whose engine is at work on it only when this
// word is on the answer (runner-go drainClaimScope): an older server would ignore the scope.
test('the answer to a draining beat says the claim takes a drain scope, and no other answer changes', async () => {
  const h = heartbeatHarness();
  assert.equal((await h.beat({ draining: true })).drainScopedClaims, true);
  assert.equal((await h.beat()).drainScopedClaims, undefined);
});

// ── Update Runner Now, as the owner asks for it ───────────────────────────────────────────────

function serviceHarness(runner: Record<string, unknown> | null) {
  const updates: Array<{ where: unknown; data: Record<string, unknown> }> = [];
  const wakes: string[] = [];
  const prisma = {
    runner: {
      // Owner-scoped exactly as the service asks: someone else's runner is not found.
      findFirst: async ({ where }: { where: { id: string; ownerId: string } }) =>
        runner && runner.id === where.id && runner.ownerId === where.ownerId ? runner : null,
      update: async (args: { where: unknown; data: Record<string, unknown> }) => {
        updates.push(args);
        return { ...runner, ...args.data };
      },
    },
  } as unknown as PrismaService;
  const realtime = { notifyRunnerWake: (id: string) => wakes.push(id) } as unknown as RealtimeService;
  return { service: new RunnersService(prisma, realtime), updates, wakes };
}

const online = { id: RUNNER_ID, ownerId: OWNER, status: 'ONLINE', selfUpdate: { state: 'enabled' } };

test('the owner’s request is stamped on the runner, which is woken to collect it now', async () => {
  const h = serviceHarness(online);
  const before = Date.now();
  const { requestedAt } = await h.service.requestSelfUpdate(OWNER, RUNNER_ID);
  assert.equal(h.updates.length, 1);
  assert.deepEqual(h.updates[0].where, { id: RUNNER_ID });
  const stamped = h.updates[0].data.selfUpdateRequestedAt;
  assert.ok(stamped instanceof Date);
  assert.equal(stamped.toISOString(), requestedAt);
  assert.ok(stamped.getTime() >= before);
  assert.deepEqual(h.wakes, [RUNNER_ID]);
});

test('someone else’s runner is not found, and nothing is written or woken', async () => {
  const h = serviceHarness(online);
  await assert.rejects(() => h.service.requestSelfUpdate('33333333-3333-4333-8333-333333333333', RUNNER_ID),
    /runner not found/);
  assert.equal(h.updates.length, 0);
  assert.equal(h.wakes.length, 0);
});

test('an offline runner, or one too old to act on it, is refused rather than left holding the request', async () => {
  for (const [runner, message] of [
    [{ ...online, status: 'OFFLINE' }, /offline/i],
    [{ ...online, selfUpdate: null }, /too old/i],
  ] as const) {
    const h = serviceHarness(runner);
    await assert.rejects(() => h.service.requestSelfUpdate(OWNER, RUNNER_ID), message);
    assert.equal(h.updates.length, 0);
    assert.equal(h.wakes.length, 0);
  }
});

// ── the list and the detail ───────────────────────────────────────────────────────────────────

function viewHarness(rows: Array<Record<string, unknown>>) {
  const prisma = {
    runner: {
      findMany: async ({ where }: { where: { ownerId: string; id?: string } }) =>
        rows.filter((r) => r.ownerId === where.ownerId && (where.id === undefined || r.id === where.id))
          .map(({ ownerId: _ownerId, ...r }) => r),
    },
    session: { groupBy: async () => [] },
    $queryRaw: async () => [],
  } as unknown as PrismaService;
  return new RunnersService(prisma);
}

const row = (id: string, selfUpdate: unknown) => ({
  id, ownerId: OWNER, name: id, status: 'ONLINE', lastHeartbeatAt: new Date(), capabilities: [],
  engines: null, selfUpdate,
});
const OLD_ID = '44444444-4444-4444-8444-444444444444';

test('the list and the detail return the report, and null for a runner that never sent one', async () => {
  const service = viewHarness([row(RUNNER_ID, REPORT), row(OLD_ID, null)]);
  const listed = await service.listRunners(OWNER);
  assert.deepEqual(listed.map((r) => [r.id, r.selfUpdate]), [[RUNNER_ID, REPORT], [OLD_ID, null]]);
  assert.deepEqual((await service.getRunner(OWNER, RUNNER_ID)).selfUpdate, REPORT);
  assert.equal((await service.getRunner(OWNER, OLD_ID)).selfUpdate, null);
  // The same view, field for field: the detail is not a second shape to keep in step.
  assert.deepEqual(await service.getRunner(OWNER, RUNNER_ID), listed[0]);
  await assert.rejects(() => service.getRunner('33333333-3333-4333-8333-333333333333', RUNNER_ID), /runner not found/);
});

test('a stored report this server cannot read is returned as null', async () => {
  const service = viewHarness([row(RUNNER_ID, { state: 'restarting' })]);
  assert.equal((await service.getRunner(OWNER, RUNNER_ID)).selfUpdate, null);
});

// ── the routes ────────────────────────────────────────────────────────────────────────────────

test('the detail and Update Runner Now are routes of the owner-authenticated runners controller', () => {
  assert.deepEqual(Reflect.getMetadata(GUARDS_METADATA, RunnersController), [JwtAuthGuard]);
  const route = (name: keyof RunnersController) => {
    const handler = RunnersController.prototype[name] as object;
    return [Reflect.getMetadata(METHOD_METADATA, handler), Reflect.getMetadata(PATH_METADATA, handler)];
  };
  assert.deepEqual(route('get'), [RequestMethod.GET, ':id']);
  assert.deepEqual(route('requestSelfUpdate'), [RequestMethod.POST, ':id/self-update']);
});

test('a personal access token may read the detail, as it reads the list, but never press Update Runner Now', () => {
  // Read the way JwtAuthGuard decides (pat-scope.decorator.ts): runners:read is the only runner
  // scope, and a runner is driven only from the app.
  const declared = (name: keyof RunnersController) =>
    patDeclaration(new Reflector(), RunnersController.prototype[name], RunnersController);
  assert.deepEqual(declared('list'), { kind: 'SCOPE', scope: 'runners:read', workspaceConfinable: false });
  assert.deepEqual(declared('get'), declared('list'));
  assert.deepEqual(declared('requestSelfUpdate'), { kind: 'FORBIDDEN', reason: 'RUNNER_CONTROL' });
  assert.deepEqual(declared('requestSelfUpdate'), declared('refreshModels'));
});

// ── the Update card's phase (docs/runner-update-drain-design.md §4) ──────────────────────────

/** The reports the Go runner writes (src/shared/src/runner-self-update.fixture.json). */
function phaseFixture(): Map<string, Record<string, unknown>> {
  const raw = readFileSync(join(__dirname, '../../../shared/src/runner-self-update.fixture.json'), 'utf8');
  const file = JSON.parse(raw) as { cases: Array<{ name: string; report: Record<string, unknown> }> };
  return new Map(file.cases.map((c) => [c.name, c.report]));
}

const iso = (at: unknown) => (typeof at === 'string' ? new Date(at).toISOString() : at);

test('each phase the runner sends is kept, its times as ISO', () => {
  for (const [name, report] of phaseFixture()) {
    const want = Object.fromEntries(
      Object.entries(report).map(([key, value]) => [key, key.endsWith('Since') || key.endsWith('Until') ? iso(value) : value]),
    );
    assert.deepEqual(sanitizeRunnerSelfUpdate(report), want, name);
  }
});

test('an old runner, which sends no phase, is returned as it was before the field', () => {
  assert.deepEqual(sanitizeRunnerSelfUpdate(phaseFixture().get('oldRunner')), { state: 'waitingForIdle' });
});

test('the quiet window is kept with or without a phase; a malformed one is dropped', () => {
  assert.deepEqual(sanitizeRunnerSelfUpdate({ state: 'enabled', quietWindowSeconds: 600 }), {
    state: 'enabled',
    quietWindowSeconds: 600,
  });
  for (const bad of [0, -600, 600.5, '600', 86_401, null]) {
    assert.deepEqual(sanitizeRunnerSelfUpdate({ state: 'enabled', quietWindowSeconds: bad }), { state: 'enabled' }, String(bad));
  }
});

test('an unknown phase drops the card fields, keeping the release and drain start; malformed ones are dropped one by one', () => {
  // targetVersion and drainingSince also explain a queued session (queuedRunnerUpdateOf), phase or not.
  assert.deepEqual(
    sanitizeRunnerSelfUpdate({
      state: 'waitingForIdle',
      phase: 'installing',
      targetVersion: '0.1.254',
      availableSince: '2026-11-12T08:58:00Z',
      drainingSince: '2026-11-12T09:58:00Z',
      turnsInFlight: 2,
      turnsAtDrain: 8,
    }),
    { state: 'waitingForIdle', targetVersion: '0.1.254', drainingSince: '2026-11-12T09:58:00.000Z' },
  );
  assert.deepEqual(
    sanitizeRunnerSelfUpdate({
      state: 'waitingForIdle',
      phase: 'draining',
      targetVersion: 7,
      availableSince: 'an hour ago',
      drainingSince: '2026-11-12T09:58:00Z',
      postponedUntil: null,
      turnsInFlight: 1.5,
      turnsAtDrain: -3,
    }),
    { state: 'waitingForIdle', phase: 'draining', drainingSince: '2026-11-12T09:58:00.000Z' },
  );
  assert.equal(
    sanitizeRunnerSelfUpdate({ state: 'enabled', phase: 'restarting', targetVersion: 'v'.repeat(500) })?.targetVersion?.length,
    64,
  );
});
