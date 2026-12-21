import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { test } from 'node:test';
import { RunStatus } from '@orbit/shared';
import { RunnerStatus, SessionDispatchOrigin } from '@prisma/client';
import { Client } from 'pg';
import { renderMetrics } from '../metrics/metrics.controller';
import {
  assertCoordinatorPgUrlIsIsolated,
  verifyCoordinatorPgIdentity,
} from '../projects/coordinator-pg-test-safety';
import { prismaClientFor } from '../prisma/prisma-client';
import type { PrismaService } from '../prisma/prisma.service';
import { OpenListDeltaStore } from './open-list-delta';
import {
  OPEN_LIST_SINCE_OUTCOMES,
  type OpenListSinceOutcome,
  openListSinceMetricsSnapshot,
  resetOpenListSinceMetrics,
} from './open-list-since-metrics';
import { SessionsController } from './sessions.controller';
import { SessionsService } from './sessions.service';
import { turnStateOfWord } from './session-turn-state';

/**
 * Every answer to `GET /sessions?view=open&since=` is counted once under its outcome
 * (open-list-since-metrics.ts): each outcome is driven here through the controller, against a real database,
 * and the counter must move by exactly that one label value, and read so in GET /api/metrics's body.
 *
 *   bash scripts/run-pg-spec.sh src/apiserver/src/sessions/open-list-since-metrics.pg.spec.ts
 *
 * Not destructive: the case owns freshly generated ids.
 */
const URL = process.env.COORDINATOR_PG_URL;
const skip = !URL;

function inert<T>(): T {
  return new Proxy({}, { get: () => () => undefined }) as T;
}

type Delta = { full: boolean; cursor: string };

test('each since= answer moves orbit_open_list_since_total by one, under its own outcome', { skip }, async (t) => {
  assertCoordinatorPgUrlIsIsolated(URL);
  const client = new Client({ connectionString: URL, connectionTimeoutMillis: 2_000 });
  await client.connect();
  try {
    await verifyCoordinatorPgIdentity(client);
  } finally {
    await client.end();
  }
  const db = prismaClientFor(URL!);
  t.after(() => db.$disconnect());
  const sessions = new SessionsService(
    db as unknown as PrismaService,
    inert<ConstructorParameters<typeof SessionsService>[1]>(),
    inert<ConstructorParameters<typeof SessionsService>[2]>(),
  );
  // The process's snapshots, on a clock this case moves, to reach a cursor held here past its TTL.
  const clock = { now: Date.now() };
  (sessions as unknown as { openListDelta: OpenListDeltaStore }).openListDelta =
    new OpenListDeltaStore({ now: () => clock.now, ttlMs: 30_000 });
  const controller = new SessionsController(sessions, {} as never, {} as never, {} as never, {} as never, {} as never);

  const ownerId = randomUUID();
  const runnerId = randomUUID();
  const workspaceId = randomUUID();
  await db.user.create({
    data: { id: ownerId, email: `olm-${ownerId}@open-list-metrics.invalid`, name: 'olm', passwordHash: 'x' },
  });
  await db.runner.create({
    data: {
      id: runnerId, ownerId, name: 'olm-runner', tokenHash: `hash-${runnerId}`, status: RunnerStatus.ONLINE,
      capabilities: [], capabilitiesReportedAt: new Date(), lastHeartbeatAt: new Date(Date.now() + 3_600_000),
    },
  });
  await db.workspace.create({ data: { id: workspaceId, ownerId, runnerId, name: 'olm-ws', enabled: true } });
  const sessionId = (await db.session.create({
    data: {
      ownerId, creatorId: ownerId, workspaceId, assignedRunnerId: runnerId, title: 'olm 1', prompt: 'olm',
      provider: 'claude', providerBuiltin: true, turnState: turnStateOfWord(RunStatus.AWAITING_INPUT),
      startedAt: new Date(), dispatchOrigin: SessionDispatchOrigin.USER,
    },
  })).id;

  /** One `GET /sessions?view=open&since=…` through the controller, optionally narrowed to the workspace. */
  const read = async (since: string, narrowed = false) => {
    const res = { setHeader: () => undefined, status: () => res };
    return await controller.list(
      { userId: ownerId, ownerId: ownerId, actorId: ownerId } as never,
      undefined, narrowed ? workspaceId : undefined, undefined, undefined, 'open', undefined,
      undefined, undefined, since, undefined, res as never,
    ) as unknown as Delta;
  };
  /** Exactly `outcome` moved, by one, since the last call. */
  const counted = (outcome: OpenListSinceOutcome, label: string) => {
    const snapshot = openListSinceMetricsSnapshot();
    const expected = Object.fromEntries(OPEN_LIST_SINCE_OUTCOMES.map((o) => [o, o === outcome ? 1 : 0]));
    assert.deepEqual(snapshot, expected, label);
    resetOpenListSinceMetrics();
  };

  resetOpenListSinceMetrics();

  const first = await read('');
  assert.equal(first.full, true);
  counted('full_no_cursor', 'since= empty: the whole list, the first cursor');

  const same = await read(first.cursor);
  assert.deepEqual(same, { full: false, upserts: [], removedIds: [], cursor: first.cursor });
  counted('unchanged', 'nothing written: an empty delta from the version');

  await db.session.update({ where: { id: sessionId }, data: { title: 'olm 1, renamed' } });
  const moved = await read(first.cursor);
  assert.equal(moved.full, false);
  counted('delta', 'a row written: a delta against the held snapshot');

  const foreign = await read('cursor-another-process-issued');
  assert.equal(foreign.full, true);
  counted('full', 'a cursor this process does not hold: the whole list');

  const narrowed = await read(moved.cursor, true);
  assert.equal(narrowed.full, true);
  counted('full_other_scope', "another list's cursor: the whole list");

  // Past the TTL, but inside the minute the sweep waits between runs: still held here, expired.
  clock.now += 31_000;
  const stale = await read(moved.cursor);
  assert.equal(stale.full, true);
  counted('full_expired', 'a cursor held here past its TTL: the whole list');

  // And GET /api/metrics serves it, every outcome a series.
  await read('');
  const body = await renderMetrics();
  assert.match(body, /^# TYPE orbit_open_list_since_total counter$/m);
  assert.match(body, /^orbit_open_list_since_total\{outcome="full_no_cursor"\} 1$/m);
  for (const outcome of OPEN_LIST_SINCE_OUTCOMES.filter((o) => o !== 'full_no_cursor')) {
    assert.match(body, new RegExp(`^orbit_open_list_since_total\\{outcome="${outcome}"\\} 0$`, 'm'));
  }
  resetOpenListSinceMetrics();
});
