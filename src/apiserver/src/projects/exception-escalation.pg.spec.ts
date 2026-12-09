import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { test } from 'node:test';

import { Prisma, PrismaClient, RunnerStatus, SessionDispatchOrigin } from '@prisma/client';
import { TaskStatus as DeclaredTaskStatus } from '@orbit/shared';
import { Client } from 'pg';

import { prismaClientFor } from '../prisma/prisma-client';
import { PrismaService } from '../prisma/prisma.service';
import { PushService } from '../push/push.service';
import { QueueService } from '../queue/queue.service';
import { RealtimeService } from '../realtime/realtime.service';
import { SessionsService } from '../sessions/sessions.service';
import { TasksService } from '../tasks/tasks.service';
import {
  assertCoordinatorPgUrlIsIsolated,
  verifyCoordinatorPgIdentity,
} from './coordinator-pg-test-safety';
import { ProjectOpenItemEscalationService, escalatesAt } from './open-item-escalation.service';
import { ProjectOpenItemService } from './project-open-item.service';
import { readProjectListAttention } from './project-list-attention';
import { readOwnerDecisionSignals } from './owner-decision-signal';

/**
 * Exception escalation retirement (owner ruling 2026-12-09, matching `EVIDENCE_UNDECIDED`):
 * coordinator exception items (`TASK_FAILED`, `INTEGRATION_*`, `DELIVERY_REVIEW`,
 * `LANDING_UNOBSERVED`) stay with `COORDINATOR` by default, carry no escalation deadline, and are
 * never escalated to `OWNER` by a clock or coordinator-health sweep. Legacy auto-escalated rows
 * are reclaimed back to `COORDINATOR / DEFAULT` by the tick backstop while deliberate coordinator
 * hand-overs (`HANDED_OVER`) remain with `OWNER`.
 *
 *   bash scripts/run-pg-spec.sh src/apiserver/src/projects/exception-escalation.pg.spec.ts
 */
const URL = process.env.COORDINATOR_PG_URL;
const skip = !URL;
const MINUTE = 60_000;

let safety: Promise<void> | undefined;
function verifyDisposableDatabase(): Promise<void> {
  if (safety) return safety;
  safety = (async () => {
    assertCoordinatorPgUrlIsIsolated(URL);
    const client = new Client({ connectionString: URL, connectionTimeoutMillis: 2_000 });
    await client.connect();
    try {
      await verifyCoordinatorPgIdentity(client);
    } finally {
      await client.end();
    }
  })();
  return safety;
}

interface Stack {
  db: PrismaClient;
  prisma: PrismaService;
  sessions: SessionsService;
  tasks: TasksService;
  openItems: ProjectOpenItemService;
  escalation: ProjectOpenItemEscalationService;
  ownerItemPushes: string[];
  badgeSyncs: string[];
}

async function connect(): Promise<Stack> {
  await verifyDisposableDatabase();
  const db = prismaClientFor(URL!);
  const prisma = db as unknown as PrismaService;
  const realtime = new Proxy({}, { get: () => () => undefined }) as unknown as RealtimeService;
  const queue = { notifySessionQueued: () => undefined } as unknown as QueueService;
  const ownerItemPushes: string[] = [];
  const badgeSyncs: string[] = [];
  const push = {
    notifyOwnerItem: async (itemId: string) => { ownerItemPushes.push(itemId); },
    scheduleBadgeSync: (ownerId: string) => { badgeSyncs.push(ownerId); },
  } as unknown as PushService;
  const sessions = new SessionsService(prisma, queue, realtime);
  const openItems = new ProjectOpenItemService(prisma, sessions, push);
  const tasks = new TasksService(prisma, sessions, realtime, undefined, undefined, undefined, openItems);
  const escalation = new ProjectOpenItemEscalationService(prisma, push);
  return { db, prisma, sessions, tasks, openItems, escalation, ownerItemPushes, badgeSyncs };
}

interface World {
  ownerId: string;
  runnerId: string;
  workspaceId: string;
  projectId: string;
  coordinatorSessionId: string;
}

async function world(stack: Stack, label: string): Promise<World> {
  const db = stack.db;
  const ownerId = randomUUID();
  const runnerId = randomUUID();
  const workspaceId = randomUUID();
  const projectId = randomUUID();
  const coordinatorSessionId = randomUUID();
  await db.user.create({
    data: { id: ownerId, email: `${label}-${ownerId}@escalation.invalid`, name: label, passwordHash: 'x' },
  });
  await db.runner.create({
    data: {
      id: runnerId,
      ownerId,
      name: `${label}-runner`,
      tokenHash: `hash-${runnerId}`,
      status: RunnerStatus.ONLINE,
      capabilities: [],
      capabilitiesReportedAt: new Date(),
      lastHeartbeatAt: new Date(),
    },
  });
  await db.workspace.create({
    data: { id: workspaceId, ownerId, runnerId, name: `${label}-workspace`, enabled: true },
  });
  await db.session.create({
    data: {
      id: coordinatorSessionId,
      ownerId,
      creatorId: ownerId,
      workspaceId,
      assignedRunnerId: runnerId,
      title: `coordinator: ${label}`,
      prompt: `coordinator: ${label}`,
      provider: 'claude',
      turnState: null,
      dispatchOrigin: SessionDispatchOrigin.USER,
      titleManagedByProject: true,
    },
  });
  await db.project.create({
    data: {
      id: projectId,
      ownerId,
      title: label,
      goal: `goal for ${label}`,
      coordinatorWorkspaceId: workspaceId,
      coordinatorSessionId,
    },
  });
  return { ownerId, runnerId, workspaceId, projectId, coordinatorSessionId };
}

async function failedTask(stack: Stack, w: World, label: string) {
  const task = await stack.tasks.create(w.ownerId, {
    title: `failing task (${label})`,
    assigneeId: w.workspaceId,
    projectId: w.projectId,
  });
  await stack.tasks.update(w.ownerId, task.id, { status: DeclaredTaskStatus.FAILED });
  await stack.openItems.deliverForTasks([task.id]);
  const [item] = await stack.db.projectOpenItem.findMany({
    where: { projectId: w.projectId, taskId: task.id, kind: 'TASK_FAILED' },
  });
  assert.ok(item, 'failing a task opened a TASK_FAILED item');
  return item;
}

async function agentWork(db: PrismaClient): Promise<{ turns: number; sessions: number; wakes: number; deliveries: number }> {
  const [turns, sessions, wakes, deliveries] = await Promise.all([
    db.conversationTurn.count(),
    db.session.count(),
    db.projectCoordinatorWake.count(),
    db.projectOpenItemDelivery.count(),
  ]);
  return { turns, sessions, wakes, deliveries };
}

test('coordinator exception items carry no escalation deadline and never escalate on sweep or tick',
  { skip, timeout: 180_000 }, async () => {
    const stack = await connect();
    try {
      const w = await world(stack, 'no-escalation');
      const item = await failedTask(stack, w, 'no-escalation');
      assert.equal(item.assignee, 'COORDINATOR');
      assert.equal(item.assigneeReason, 'DEFAULT');
      assert.equal(item.escalateAt, null);

      const [due] = await stack.db.$queryRaw<Array<{ at: Date | null }>>(Prisma.sql`
        SELECT ${escalatesAt('item')} AS "at" FROM "project_open_item" item WHERE item."id" = ${item.id}::uuid`);
      assert.equal(due?.at ?? null, null, 'escalatesAt returns NULL for coordinator exception items');

      const attention = (await readProjectListAttention(stack.prisma, w.ownerId)).get(w.projectId);
      assert.equal(attention?.coordinatorItems?.nextEscalationAt ?? null, null);

      // Age by 3 days and fail the coordinator session: still never escalates and writes zero agent work.
      const threeDaysAgo = new Date(Date.now() - 3 * 24 * 60 * MINUTE);
      await stack.db.projectOpenItem.update({
        where: { id: item.id },
        data: { waitingSince: threeDaysAgo, assignedAt: threeDaysAgo },
      });
      await stack.db.session.update({
        where: { id: w.coordinatorSessionId },
        data: { turnState: null, lastTurnOutcome: 'FAILED', finishedAt: new Date() },
      });

      const workBefore = await agentWork(stack.db);
      assert.deepEqual(await stack.escalation.sweep(), []);
      await stack.escalation.tick();
      const workAfter = await agentWork(stack.db);

      assert.deepEqual(workAfter, workBefore, 'tick writes zero turns, sessions, wakes, or deliveries');
      assert.deepEqual(stack.ownerItemPushes, [], 'no owner escalation push sent');

      const after = await stack.db.projectOpenItem.findUniqueOrThrow({ where: { id: item.id } });
      assert.equal(after.assignee, 'COORDINATOR');
      assert.equal(after.assigneeReason, 'DEFAULT');
      assert.equal(after.escalatedAt, null);

      const signals = await readOwnerDecisionSignals(stack.db, w.ownerId, { sessionIds: [w.coordinatorSessionId] });
      assert.deepEqual(signals, [], 'coordinator-owned exception items never surface in Needs you');
    } finally {
      await stack.db.$disconnect();
    }
  });

test('tick reclaims legacy auto-escalated OWNER rows back to COORDINATOR while preserving explicit HANDED_OVER',
  { skip, timeout: 180_000 }, async () => {
    const stack = await connect();
    try {
      const w = await world(stack, 'reclaim-legacy');
      const escalatedItem = await failedTask(stack, w, 'legacy-escalated');
      const noCoordItem = await failedTask(stack, w, 'legacy-no-coord');
      const chainItem = await failedTask(stack, w, 'legacy-chain-limit');
      const handedOverItem = await failedTask(stack, w, 'explicit-hand-over');

      await stack.db.projectOpenItem.update({
        where: { id: escalatedItem.id },
        data: {
          assignee: 'OWNER',
          assigneeReason: 'ESCALATED',
          escalatedAt: new Date(Date.now() - 120 * MINUTE),
          payload: { how: 'STATUS_WRITE', deadMansSwitch: { reason: 'COORDINATOR_IDLE_NO_ACTIVITY' } },
        },
      });
      await stack.db.projectOpenItem.update({
        where: { id: noCoordItem.id },
        data: { assignee: 'OWNER', assigneeReason: 'NO_COORDINATOR', escalatedAt: null, escalateAt: null },
      });
      await stack.db.projectOpenItem.update({
        where: { id: chainItem.id },
        data: { assignee: 'OWNER', assigneeReason: 'CHAIN_LIMIT', escalatedAt: null, escalateAt: null },
      });
      await stack.openItems.handOver(w.ownerId, w.projectId, handedOverItem.id, {
        note: 'Requires owner sign-in on build host',
      }, { kind: 'SESSION', sessionId: w.coordinatorSessionId });

      await stack.escalation.tick();

      assert.ok(stack.badgeSyncs.includes(w.ownerId), 'reclaiming auto-escalated rows recounts the owner badge');
      const list = await stack.openItems.list(w.ownerId, w.projectId);
      assert.deepEqual(list.needsYou.map((r) => r.itemId), [handedOverItem.id],
        'only the deliberate HANDED_OVER item stays in needsYou');
      const reclaimedRows = await stack.db.projectOpenItem.findMany({
        where: { id: { in: [escalatedItem.id, noCoordItem.id, chainItem.id] } },
        select: { id: true, assignee: true, assigneeReason: true, escalatedAt: true, escalateAt: true, payload: true },
      });
      assert.equal(reclaimedRows.length, 3);
      for (const row of reclaimedRows) {
        assert.equal(row.assignee, 'COORDINATOR', 'every auto-escalated item returned to COORDINATOR');
        assert.equal(row.assigneeReason, 'DEFAULT');
        assert.equal(row.escalatedAt, null);
        assert.equal(row.escalateAt, null);
      }
      const refreshed = reclaimedRows.find((r) => r.id === escalatedItem.id)!;
      assert.equal((refreshed.payload as Record<string, unknown>)?.deadMansSwitch, undefined);

      // Reclaimed items are delivered to the live idle coordinator by deliverToIdleCoordinators.
      await stack.openItems.deliverToIdleCoordinators();
      const deliveries = await stack.db.projectOpenItemDelivery.findMany({
        where: {
          itemId: { in: [escalatedItem.id, noCoordItem.id, chainItem.id] },
          sessionId: w.coordinatorSessionId,
          returnedAt: null,
        },
      });
      assert.ok(deliveries.length >= 3, 'all reclaimed items have live deliveries on the coordinator');
    } finally {
      await stack.db.$disconnect();
    }
  });
