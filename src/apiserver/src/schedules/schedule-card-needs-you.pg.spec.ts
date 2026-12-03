/**
 * A SCHEDULE CARD A CONVERSATION RAISED IS IN NEEDS YOU, AND IS PUSHED, ON REAL POSTGRESQL.
 *
 *   bash scripts/run-pg-spec.sh src/apiserver/src/schedules/schedule-card-needs-you.pg.spec.ts
 *
 * `schedule_create` from a session writes a PENDING CREATE request and puts "Create scheduled task?" in that
 * conversation; nothing is created until the owner presses Create. It used to light nothing: the row stayed out of
 * Needs you and no push went out, unlike an asked question. Now (`owner-decision-signal.ts`, SCHEDULE_CARD):
 *
 *   (a) before the card, the session's row counts nothing and the Open list's version is read;
 *   (b) the card counts 1 on the asking session's row (`pendingApprovals`), the session is in `needsYouSessions`,
 *       the row is told at once, the push is asked for exactly once with the request's id, and the version moved
 *       (migration 2153's triggers);
 *   (c) Not now (DECLINE) takes the row back to zero, out of `needsYouSessions`, and tells the row again;
 *   (d) a card from a conversation filed away is not counted.
 *
 * Not destructive: every row belongs to a user this run creates.
 */
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { test } from 'node:test';

import { PermissionMode } from '@orbit/shared';
import type { ConfigService } from '@nestjs/config';
import { PrismaClient, RunnerStatus, SessionDispatchOrigin } from '@prisma/client';
import { Client } from 'pg';

import { prismaClientFor } from '../prisma/prisma-client';
import type { PrismaService } from '../prisma/prisma.service';
import {
  assertCoordinatorPgUrlIsIsolated,
  verifyCoordinatorPgIdentity,
} from '../projects/coordinator-pg-test-safety';
import { readOwnerDecisionsBySession } from '../projects/owner-decision-signal';
import { PushService } from '../push/push.service';
import type { QueueService } from '../queue/queue.service';
import type { RealtimeService } from '../realtime/realtime.service';
import { SessionsService } from '../sessions/sessions.service';
import { readOpenListVersion } from '../sessions/open-list-version';
import type { ScheduleAlert, ScheduleNotifier } from './schedule-attention';
import { SchedulesService, type ScheduleCreateInput } from './schedules.service';

const URL = process.env.COORDINATOR_PG_URL;
const skip = !URL;

test('a schedule card a conversation raised lights its row in Needs you and is pushed once', {
  skip, concurrency: 1, timeout: 300_000,
}, async (t) => {
  assertCoordinatorPgUrlIsIsolated(URL!);
  const pg = new Client({ connectionString: URL!, connectionTimeoutMillis: 5_000 });
  await pg.connect();
  await verifyCoordinatorPgIdentity(pg);
  const db: PrismaClient = prismaClientFor(URL!);
  t.after(async () => {
    await db.$disconnect().catch(() => undefined);
    await pg.end().catch(() => undefined);
  });
  const prisma = db as unknown as PrismaService;

  const told: string[][] = [];
  const realtime = new Proxy({
    markRunnerChanged: () => undefined,
    publishScheduleCardsChanged: () => undefined,
    publishOwnerSignalChanged: (_ownerId: string, sessionIds: Iterable<string>) => { told.push([...sessionIds]); },
  }, {
    get: (target, key) => (key in target ? target[key as keyof typeof target] : () => undefined),
  }) as unknown as RealtimeService;
  const pushed: string[] = [];
  const notifier: ScheduleNotifier = {
    notify: async (_alert: ScheduleAlert) => undefined,
    scheduleCardRaised: async (requestId: string) => { pushed.push(requestId); },
  };
  const schedules = new SchedulesService(prisma, undefined, notifier, realtime);
  const sessions = new SessionsService(prisma, { notifySessionQueued: () => undefined } as unknown as QueueService, realtime);
  const push = new PushService(prisma, { get: () => undefined } as unknown as ConfigService);

  const ownerId = randomUUID();
  const runnerId = randomUUID();
  const workspaceId = randomUUID();
  await db.user.create({ data: { id: ownerId, email: `sched-card-${ownerId}@needs-you.invalid`, name: 'sched-card', passwordHash: 'x' } });
  await db.runner.create({
    data: {
      id: runnerId, ownerId, name: 'sched-card-runner', tokenHash: `hash-${runnerId}`, status: RunnerStatus.ONLINE,
      lastHeartbeatAt: new Date(), capabilities: [], capabilitiesReportedAt: new Date(),
    },
  });
  await db.workspace.create({ data: { id: workspaceId, ownerId, runnerId, name: 'sched-card-ws', enabled: true } });
  const conversation = async (title: string) => (await db.session.create({
    data: {
      ownerId, creatorId: ownerId, workspaceId, title, prompt: 'p', provider: 'claude', engine: 'claude',
      providerBuiltin: true, dispatchOrigin: SessionDispatchOrigin.USER, permissionMode: PermissionMode.DEFAULT,
    },
  })).id;
  const sessionId = await conversation('asks for a schedule');
  const input = (title: string): ScheduleCreateInput => ({
    intent: 'Every day at 07:00 look for new models',
    title,
    prompt: 'Look for new models and report CHANGED only when one was added.',
    rule: { kind: 'DAILY', time: '07:00' },
    timezone: 'Asia/Singapore',
    accessLevel: 'CHECK_ONLY',
  });
  const pending = async (id: string) => {
    const [row] = await sessions.listRowsByIds(ownerId, [id]);
    assert.ok(row, `session ${id} is not in the list`);
    return (row as unknown as { pendingApprovals: number }).pendingApprovals;
  };

  // (a) Nothing waits yet.
  assert.equal(await pending(sessionId), 0);
  assert.equal((await readOwnerDecisionsBySession(db, ownerId)).has(sessionId), false);
  assert.equal((await push.needsYouSessions(ownerId)).includes(sessionId), false);
  const before = await readOpenListVersion(prisma, ownerId);

  // (b) The card.
  const asked = await schedules.create({ kind: 'SESSION', ownerId, sessionId }, input('New-model tier table update'));
  assert.equal(asked.outcome, 'PENDING');
  if (asked.outcome !== 'PENDING') return;
  assert.equal(await pending(sessionId), 1, 'the waiting create card is not counted on the row that asked it');
  const decisions = (await readOwnerDecisionsBySession(db, ownerId)).get(sessionId);
  assert.deepEqual([...(decisions?.kinds ?? [])], ['SCHEDULE_CARD']);
  assert.ok((await push.needsYouSessions(ownerId)).includes(sessionId), 'the badge does not count the card');
  assert.ok(told.some((ids) => ids.includes(sessionId)), 'raising the card did not tell the row');
  assert.deepEqual(pushed, [asked.request.id], 'the card was not pushed exactly once');
  assert.notEqual(await readOpenListVersion(prisma, ownerId), before, 'the Open list version did not move');

  // (c) Not now.
  told.length = 0;
  await schedules.decide({ kind: 'OWNER', ownerId }, asked.request.id, 'DECLINE');
  assert.equal(await pending(sessionId), 0, 'a declined card still lights the row');
  assert.equal((await push.needsYouSessions(ownerId)).includes(sessionId), false);
  assert.ok(told.some((ids) => ids.includes(sessionId)), 'pressing the card did not tell the row');
  assert.equal(pushed.length, 1, 'pressing the card pushed again');

  // (d) A conversation filed away lights nothing.
  const filed = await conversation('filed away');
  await schedules.create({ kind: 'SESSION', ownerId, sessionId: filed }, input('Another check'));
  await db.session.update({ where: { id: filed }, data: { archivedAt: new Date() } });
  assert.equal((await readOwnerDecisionsBySession(db, ownerId)).has(filed), false);
  assert.equal((await push.needsYouSessions(ownerId)).includes(filed), false);
});
