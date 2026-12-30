import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { test } from 'node:test';

import { HttpException } from '@nestjs/common';
import {
  PrismaClient,
  RunnerStatus,
  SessionDispatchOrigin,
} from '@prisma/client';
import { Client } from 'pg';

import { prismaClientFor } from '../prisma/prisma-client';
import { PrismaService } from '../prisma/prisma.service';
import { ProjectOpenItemEscalationService } from './open-item-escalation.service';
import { OPEN_ITEM_STAYS_WITH_COORDINATOR, ProjectOpenItemService } from './project-open-item.service';
import {
  assertCoordinatorPgUrlIsIsolated,
  verifyCoordinatorPgIdentity,
} from './coordinator-pg-test-safety';

/**
 * An exception stays with the project's coordinator: the retired hand-over is refused, and an item the
 * owner still holds is given back.
 *
 *   bash scripts/run-pg-spec.sh src/apiserver/src/projects/open-item-hand-over.pg.spec.ts
 */
const URL = process.env.COORDINATOR_PG_URL;
const skip = !URL;

let safety: Promise<void> | undefined;
async function verifyDisposableDatabase(): Promise<void> {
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

interface World {
  ownerId: string;
  runnerId: string;
  workspaceId: string;
  projectId: string;
  coordinatorSessionId: string;
}

interface Harness {
  db: PrismaClient;
  openItems: ProjectOpenItemService;
  pushes: string[];
}

async function connect(): Promise<Harness> {
  await verifyDisposableDatabase();
  const db = prismaClientFor(URL!) as unknown as PrismaClient;
  const pushes: string[] = [];
  const push = { notifyOwnerItem: async (itemId: string) => { pushes.push(itemId); } };
  // `list` asks whether the coordinator conversation can take a message, for each row's "Chat about
  // this"; these cases are about who holds the item, so it always can.
  const sessions = { receiveBlockedReasonFor: async () => null };
  const openItems = new ProjectOpenItemService(
    db as unknown as PrismaService,
    sessions as never,
    push as never,
  );
  return { db, openItems, pushes };
}

async function world(db: PrismaClient, label: string): Promise<World> {
  const ownerId = randomUUID();
  const runnerId = randomUUID();
  const workspaceId = randomUUID();
  const projectId = randomUUID();
  const coordinatorSessionId = randomUUID();
  await db.user.create({
    data: {
      id: ownerId,
      email: `${label}-${ownerId}@hand-over.invalid`,
      name: label,
      passwordHash: 'x',
    },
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
    data: {
      id: workspaceId,
      ownerId,
      runnerId,
      name: `${label}-workspace`,
      enabled: true,
      repoUrl: `https://git.invalid/${label}/${projectId}.git`,
      workDir: `/srv/${label}`,
    },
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
      startedAt: new Date(),
      runtimeSessionId: `runtime-${coordinatorSessionId}`,
    },
  });
  await db.project.create({
    data: {
      id: projectId,
      ownerId,
      title: `${label} project`,
      goal: 'keep every exception with its coordinator',
      coordinatorWorkspaceId: workspaceId,
      coordinatorSessionId,
    },
  });
  return { ownerId, runnerId, workspaceId, projectId, coordinatorSessionId };
}

async function item(
  db: PrismaClient,
  w: World,
  options: {
    kind?: string;
    state?: string;
    assignee?: string;
    assigneeReason?: string;
    resolved?: boolean;
  } = {},
): Promise<string> {
  const now = new Date();
  const resolved = options.resolved ?? options.state === 'RESOLVED';
  const row = await db.projectOpenItem.create({
    data: {
      projectId: w.projectId,
      ownerId: w.ownerId,
      kind: options.kind ?? 'TASK_FAILED',
      state: options.state ?? 'OPEN',
      assignee: options.assignee ?? 'COORDINATOR',
      assigneeReason: options.assigneeReason ?? 'DEFAULT',
      dedupeKey: `hand-over:${randomUUID()}`,
      title: 'Task failed: hand-over fixture',
      payload: { chain: { failuresInChain: 1, limit: 3 } },
      waitingSince: now,
      assignedAt: now,
      escalateAt: options.assignee === 'OWNER' ? null : new Date(now.getTime() + 60_000),
      escalatedAt: options.assignee === 'OWNER' ? now : null,
      ...(resolved
        ? {
            resolution: 'HANDLED',
            resolvedAt: now,
            resolvedBy: 'COORDINATOR',
            resolvedBySessionId: w.coordinatorSessionId,
          }
        : {}),
    } as never,
    select: { id: true },
  });
  return row.id;
}

async function refusal(run: () => Promise<unknown>): Promise<{ status: number; code?: string }> {
  const thrown = await run().then(() => null, (error: unknown) => error);
  assert.ok(thrown instanceof HttpException, `expected an HTTP refusal, got ${thrown}`);
  const body = thrown.getResponse();
  const shaped = typeof body === 'string' ? {} : body as { code?: string };
  return { status: thrown.getStatus(), code: shaped.code };
}

const EXCEPTION_KINDS = [
  'TASK_FAILED', 'INTEGRATION_CONFLICT', 'INTEGRATION_CHECK_FAILED', 'INTEGRATION_ERROR', 'DELIVERY_REVIEW',
  'LANDING_UNOBSERVED',
] as const;

test('open_item_hand_over from an older runner is refused, and leaves every exception as it was',
  { skip }, async () => {
    const h = await connect();
    const w = await world(h.db, 'refused');
    for (const kind of EXCEPTION_KINDS) {
      const id = await item(h.db, w, { kind });
      const before = await h.db.projectOpenItem.findUniqueOrThrow({ where: { id } });
      assert.deepEqual(await refusal(() => h.openItems.refuseHandOver(w.ownerId, w.projectId, id)),
        { status: 409, code: OPEN_ITEM_STAYS_WITH_COORDINATOR }, kind);
      assert.deepEqual(await h.db.projectOpenItem.findUniqueOrThrow({ where: { id } }), before, kind);
    }
    assert.deepEqual(h.pushes, []);

    // Another account learns nothing about an item that is not theirs.
    const stranger = await world(h.db, 'stranger');
    const id = await item(h.db, w);
    assert.equal((await refusal(() => h.openItems.refuseHandOver(stranger.ownerId, w.projectId, id))).status, 404);
  });

test('an exception already handed to the owner goes back to the coordinator, whatever put it there',
  { skip }, async () => {
    const h = await connect();
    const w = await world(h.db, 'returned');
    const ids: string[] = [];
    for (const kind of EXCEPTION_KINDS) {
      for (const assigneeReason of ['HANDED_OVER', 'ESCALATED', 'NO_COORDINATOR']) {
        // Work not seen on the line is owed only while its task stands DONE, and this fixture has no task.
        if (kind === 'LANDING_UNOBSERVED') continue;
        const id = await item(h.db, w, { kind, assignee: 'OWNER', assigneeReason });
        if (assigneeReason === 'HANDED_OVER') {
          await h.db.projectOpenItem.update({
            where: { id },
            data: { handoverNote: 'only you can decide', handedOverAt: new Date(), handedOverBySessionId: w.coordinatorSessionId },
          });
        }
        ids.push(id);
      }
    }
    // The owner's by design, and an exception that already ended: neither is touched.
    const lease = await item(h.db, w, { kind: 'LANDING_LEASE_EXPIRED', assignee: 'OWNER' });
    const ended = await item(h.db, w, { assignee: 'OWNER', assigneeReason: 'HANDED_OVER', state: 'RESOLVED' });
    const untouched = () => h.db.projectOpenItem.findMany({ where: { id: { in: [lease, ended] } }, orderBy: { id: 'asc' } });
    const before = await untouched();
    const asked = async () => (await h.openItems.list(w.ownerId, w.projectId)).needsYou.map((row) => row.itemId).sort();
    assert.deepEqual(await asked(), [...ids].sort(), 'CONTROL: the owner is asked about each of them before the tick');

    const reclaim = new ProjectOpenItemEscalationService(h.db as unknown as PrismaService);
    const returned = (await reclaim.reclaimOwnerHeld()).filter((one) => one.projectId === w.projectId);
    assert.deepEqual(returned.map((one) => one.itemId).sort(), [...ids].sort());
    for (const row of await h.db.projectOpenItem.findMany({ where: { id: { in: ids } } })) {
      assert.deepEqual([row.state, row.assignee, row.assigneeReason, row.escalatedAt, row.escalateAt],
        ['OPEN', 'COORDINATOR', 'DEFAULT', null, null], row.kind);
    }
    assert.deepEqual(await untouched(), before);

    assert.deepEqual(await asked(), [], 'the owner is still asked about an exception');
    assert.deepEqual((await reclaim.reclaimOwnerHeld()).filter((one) => one.projectId === w.projectId), [],
      'a second tick finds nothing left');
  });
