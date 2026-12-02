/**
 * Each merge of a project's line into main tells its coordinator (`PROJECT_MERGED_INTO_UPSTREAM`).
 *
 *   bash scripts/run-pg-spec.sh src/apiserver/src/projects/project-merged-wake.pg.spec.ts
 *
 * Before this event, a merge woke the coordinator only when it was the last missing input of
 * `PROJECT_ACCEPTANCE_LANDED`. On 2026-12-01 project 356pdN9lE8BrVO0QzL5lK's merge left one criterion
 * unlanded, and its coordinator sat idle for four hours until the owner asked.
 *
 * Driven through `deliverIntegrationAftermath`, the step every door that ends a promotion job runs
 * after its commit, with the production router and delivery service behind it.
 */
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { test } from 'node:test';

import { PrismaClient, RunnerStatus, SessionDispatchOrigin } from '@prisma/client';
import { Client } from 'pg';

import { prismaClientFor } from '../prisma/prisma-client';
import type { PrismaService } from '../prisma/prisma.service';
import type { QueueService } from '../queue/queue.service';
import type { RealtimeService } from '../realtime/realtime.service';
import { deliverIntegrationAftermath } from '../runner-api/integration-aftermath';
import { MergeReceiptService } from '../sessions/merge-receipt.service';
import { SessionsService } from '../sessions/sessions.service';
import { CompletionInputRouter } from './completion-input-router.service';
import { CoordinatorConvergenceService } from './coordinator-convergence.service';
import { CoordinatorDeliveryService } from './coordinator-delivery.service';
import { assertCoordinatorPgUrlIsIsolated, verifyCoordinatorPgIdentity } from './coordinator-pg-test-safety';
import { CoordinatorWakeService } from './coordinator-wake.service';
import { configureProjectIntegration, projectBranchRef } from './project-integration-line';
import { PROJECT_MERGED_WAKE_COORDINATOR_DISABLED, ProjectMergedProducer } from './project-merged.producer';

const URL = process.env.COORDINATOR_PG_URL;
const skip = !URL;
const sha = (nibble: string): string => nibble.repeat(40);

async function connect() {
  assertCoordinatorPgUrlIsIsolated(URL);
  const client = new Client({ connectionString: URL, connectionTimeoutMillis: 2_000 });
  await client.connect();
  try {
    await verifyCoordinatorPgIdentity(client);
  } finally {
    await client.end();
  }
  const db: PrismaClient = prismaClientFor(URL!);
  const prisma = db as unknown as PrismaService;
  const realtime = new Proxy({}, { get: () => () => undefined }) as unknown as RealtimeService;
  const queue = { notifySessionQueued: () => undefined } as unknown as QueueService;
  const sessions = new SessionsService(prisma, queue, realtime);
  const wakes = new CoordinatorWakeService(prisma);
  const convergence = new CoordinatorConvergenceService(prisma);
  const delivery = new CoordinatorDeliveryService(prisma, wakes, sessions);
  // Only the tenth door is exercised: every other producer is absent and delivers nothing.
  const router = new CompletionInputRouter(
    wakes, undefined as never, undefined as never, undefined as never, undefined as never, undefined as never,
    undefined, undefined, undefined, undefined, undefined, undefined,
    new ProjectMergedProducer(prisma, convergence, delivery),
  );
  // The doors above are absent, so the receipt service's other knocks are logged and swallowed.
  const receipts = new MergeReceiptService(prisma, router);
  const logger = { warn: () => undefined };
  return { db, prisma, receipts, logger };
}
type Stack = Awaited<ReturnType<typeof connect>>;

/** A project with a standing coordinator conversation, and one promotion that merged its line. */
async function mergedProject(stack: Stack, label: string, options: { coordinatorEnabled: boolean }) {
  const db = stack.db;
  const ownerId = randomUUID();
  const runnerId = randomUUID();
  const workspaceId = randomUUID();
  const projectId = randomUUID();
  const coordinatorSessionId = randomUUID();
  await db.user.create({
    data: { id: ownerId, email: `${label}-${ownerId}@project-merged-wake.invalid`, name: label, passwordHash: 'x' },
  });
  await db.runner.create({
    data: {
      id: runnerId, ownerId, name: `${label}-runner`, tokenHash: `hash-${runnerId}`, status: RunnerStatus.ONLINE,
      capabilities: [], capabilitiesReportedAt: new Date(), lastHeartbeatAt: new Date(),
    },
  });
  await db.workspace.create({
    data: { id: workspaceId, ownerId, runnerId, name: `${label}-workspace`, enabled: true, repoUrl: `https://example.invalid/${label}.git` },
  });
  await db.session.create({
    data: {
      id: coordinatorSessionId, ownerId, creatorId: ownerId, workspaceId, assignedRunnerId: runnerId,
      title: `coordinator: ${label}`, prompt: `coordinator: ${label}`, provider: 'claude', turnState: null,
      dispatchOrigin: SessionDispatchOrigin.USER, titleManagedByProject: true, numTurns: 1, startedAt: new Date(),
      runtimeSessionId: `runtime-${coordinatorSessionId}`,
    },
  });
  await db.conversationTurn.create({
    data: {
      sessionId: coordinatorSessionId, seq: 1, clientTurnId: SessionsService.initialTurnClientId(coordinatorSessionId),
      kind: 'message', content: `coordinator: ${label}`, status: 'ANSWERED',
    },
  });
  await db.project.create({
    data: {
      id: projectId, ownerId, title: `${label} project`, goal: 'the work reaches main',
      coordinatorEnabled: options.coordinatorEnabled, coordinatorWorkspaceId: workspaceId, coordinatorSessionId,
    },
  });
  await db.projectRuntime.upsert({ where: { projectId }, create: { projectId }, update: {} });
  const line = projectBranchRef(projectId, `${label} project`);
  await db.$transaction((tx) => configureProjectIntegration(tx, { ownerId, projectId, settings: { projectBranchName: line } }));
  const codebase = await db.projectCodebase.findUniqueOrThrow({
    where: { projectId_slot: { projectId, slot: 'primary' } }, select: { id: true },
  });
  const promotionId = randomUUID();
  await db.projectPromotion.create({
    data: {
      id: promotionId, projectId, ownerId, codebaseId: codebase.id, sourceKind: 'PROJECT_BRANCH',
      sourceRef: line, sourceSha: sha('a'), upstreamRef: 'refs/heads/main',
      includedTaskIds: [randomUUID(), randomUUID(), randomUUID()],
      state: 'MERGED', confirmedAutomatically: true, confirmedAt: new Date(), decidedAt: new Date(),
      mergedSha: sha('9'), mergedAt: new Date(),
    },
  });
  return { ownerId, projectId, coordinatorSessionId, promotionId };
}

/** What the relay hands the aftermath for a LAND_PROMOTION result that merged. */
async function promotionMerged(stack: Stack, projectId: string, promotionId: string) {
  await deliverIntegrationAftermath(
    { prisma: stack.prisma, logger: stack.logger, mergeReceipts: stack.receipts },
    { projectId, landedTaskId: null, openItemIds: [], considerPromotionProjectId: null, mergedPromotionId: promotionId },
    null,
  );
}

async function mergeWakes(db: PrismaClient, projectId: string) {
  return db.projectCoordinatorWake.findMany({
    where: { projectId, event: 'PROJECT_MERGED_INTO_UPSTREAM' },
    select: { status: true, refusalCode: true, sessionId: true, subjectVersion: true, detail: true },
  });
}

/** The sessions Orbit opened for this owner besides the coordinator conversation: judgment sessions. */
async function judgmentSessions(db: PrismaClient, ownerId: string, coordinatorSessionId: string) {
  return db.session.findMany({ where: { ownerId, id: { not: coordinatorSessionId } }, select: { id: true } });
}

async function turns(db: PrismaClient, sessionId: string) {
  return db.conversationTurn.findMany({ where: { sessionId }, orderBy: { seq: 'asc' }, select: { content: true } });
}

test('a merge into main tells the coordinator once, and a replay of the same result tells it nothing more',
  { skip, timeout: 120_000 }, async () => {
    const stack = await connect();
    try {
      const w = await mergedProject(stack, 'merged', { coordinatorEnabled: true });
      await promotionMerged(stack, w.projectId, w.promotionId);

      const wakes = await mergeWakes(stack.db, w.projectId);
      assert.equal(wakes.length, 1, 'one merge is one fact');
      assert.equal(wakes[0]!.status, 'DELIVERED');
      assert.equal(wakes[0]!.sessionId, w.coordinatorSessionId, 'delivered to the conversation coordinating the project');
      assert.equal(wakes[0]!.subjectVersion, w.promotionId);
      assert.deepEqual(wakes[0]!.detail, {
        promotionId: w.promotionId, upstreamRef: 'refs/heads/main', mergedSha: sha('9'), taskCount: 3, automatic: true,
      });
      const written = await turns(stack.db, w.coordinatorSessionId);
      assert.equal(written.length, 2, 'one turn was written on the coordinator conversation');
      assert.match(written[1]!.content ?? '', /^From Orbit · project “merged project” was merged into main/);
      assert.match(written[1]!.content ?? '', /merged into main as 9999999999, carrying 3 tasks\. Nobody pressed Merge/);

      await promotionMerged(stack, w.projectId, w.promotionId);
      assert.equal((await mergeWakes(stack.db, w.projectId)).length, 1, 'a replayed result is the same fact');
      assert.equal((await turns(stack.db, w.coordinatorSessionId)).length, 2, 'and writes no second turn');
    } finally {
      await stack.db.$disconnect();
    }
  });

test('a merge under a switched-off coordinator is refused once and wakes nobody', { skip, timeout: 120_000 }, async () => {
  const stack = await connect();
  try {
    const w = await mergedProject(stack, 'switched-off', { coordinatorEnabled: false });
    await promotionMerged(stack, w.projectId, w.promotionId);

    const wakes = await mergeWakes(stack.db, w.projectId);
    assert.equal(wakes.length, 1, 'the fact reached the ledger');
    assert.equal(wakes[0]!.status, 'REFUSED');
    assert.equal(wakes[0]!.refusalCode, PROJECT_MERGED_WAKE_COORDINATOR_DISABLED);
    assert.equal(wakes[0]!.sessionId, null);
    assert.deepEqual(await judgmentSessions(stack.db, w.ownerId, w.coordinatorSessionId), [], 'no session was opened instead');
    assert.equal((await turns(stack.db, w.coordinatorSessionId)).length, 1, 'nothing was written on its conversation');
  } finally {
    await stack.db.$disconnect();
  }
});

test('a promotion that is not MERGED is no fact', { skip, timeout: 120_000 }, async () => {
  const stack = await connect();
  try {
    const w = await mergedProject(stack, 'not-merged', { coordinatorEnabled: true });
    const other = randomUUID();
    const codebase = await stack.db.projectCodebase.findFirstOrThrow({ where: { projectId: w.projectId }, select: { id: true, integrationRef: true } });
    const owner = await stack.db.project.findUniqueOrThrow({ where: { id: w.projectId }, select: { ownerId: true } });
    await stack.db.projectPromotion.create({
      data: {
        id: other, projectId: w.projectId, ownerId: owner.ownerId, codebaseId: codebase.id, sourceKind: 'PROJECT_BRANCH',
        sourceRef: codebase.integrationRef, sourceSha: sha('b'), upstreamRef: 'refs/heads/main', includedTaskIds: [],
        state: 'BLOCKED',
      },
    });
    await promotionMerged(stack, w.projectId, other);
    assert.deepEqual(await mergeWakes(stack.db, w.projectId), []);
    assert.equal((await turns(stack.db, w.coordinatorSessionId)).length, 1);
  } finally {
    await stack.db.$disconnect();
  }
});
