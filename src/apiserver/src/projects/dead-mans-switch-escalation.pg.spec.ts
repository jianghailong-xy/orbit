import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { test } from 'node:test';

import { CreatorType, Prisma, PrismaClient, RunnerStatus, SessionDispatchOrigin } from '@prisma/client';
import { RunEventType, TaskStatus as DeclaredTaskStatus } from '@orbit/shared';
import { Client } from 'pg';

import { prismaClientFor } from '../prisma/prisma-client';
import { PrismaService } from '../prisma/prisma.service';
import { ownerItemAlert, type OwnerItemAlert } from '../push/owner-item-alert';
import { PushService } from '../push/push.service';
import { QueueService } from '../queue/queue.service';
import { RealtimeService } from '../realtime/realtime.service';
import { SessionsService } from '../sessions/sessions.service';
import { TasksService } from '../tasks/tasks.service';
import {
  assertCoordinatorPgUrlIsIsolated,
  verifyCoordinatorPgIdentity,
} from './coordinator-pg-test-safety';
import { LandingVerifierService } from './landing-verifier.service';
import { ProjectOpenItemEscalationService, escalatesAt } from './open-item-escalation.service';
import { readOwnerDecisionSignals } from './owner-decision-signal';
import { PolicyGateService } from './policy-gate.service';
import { readProjectListAttention } from './project-list-attention';
import {
  recordDeliveryReview,
  recordIntegrationFailure,
  type OpenItemKind,
} from './project-open-item';
import { ProjectOpenItemService } from './project-open-item.service';

/**
 * G3 Platform Dead-Man's Switch and immediate semantic escalation (Agent-First Landing §8.2, R6).
 *
 *   bash scripts/run-pg-spec.sh src/apiserver/src/projects/dead-mans-switch-escalation.pg.spec.ts
 *
 * Proves against real PostgreSQL:
 *  1. Immediate semantic escalations (`ask_owner`, `open_item_hand_over`, `GateVerdict = NEEDS_OWNER`)
 *     surface immediately in `Needs you`, `readProjectListAttention`, and push notifications with
 *     zero timer delay.
 *  2. Crashed (`FAILED`), ended, and deleted coordinators trigger the Dead-Man's Switch immediately
 *     for both landing (`INTEGRATION_*`) and non-landing (`TASK_FAILED`, `DELIVERY_REVIEW`) items,
 *     explicitly naming the coordinator health reason while writing zero agent work (G3).
 *  3. A coordinator whose runner is offline >15m triggers `COORDINATOR_RUNNER_OFFLINE` immediately
 *     (while a runner offline <=15m does not).
 *  4. An idle coordinator with zero turns/tool activity past the platform/account liveness window
 *     (default 2h, or optional account-level `User.preferences.coordinatorLivenessWindowSeconds`)
 *     triggers `COORDINATOR_IDLE_NO_ACTIVITY`, completely decoupled from per-project
 *     `project.exception_escalation_seconds`.
 *  5. Active/making-progress coordinators (recent turn activity, recent `tool_use` `run_event`,
 *     in-flight fix task, or author work-session hands W5) are never interrupted.
 */
const URL = process.env.COORDINATOR_PG_URL;
const skip = !URL;

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;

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

interface PushSpy {
  ownerItemIds: string[];
  ownerAlerts: Array<{ itemId: string; alert: OwnerItemAlert | null }>;
  awaitingCandidateIds: string[];
  service: PushService;
}

interface Stack {
  db: PrismaClient;
  prisma: PrismaService;
  sessions: SessionsService;
  tasks: TasksService;
  openItems: ProjectOpenItemService;
  escalation: ProjectOpenItemEscalationService;
  policyGate: PolicyGateService;
  push: PushSpy;
}

async function connect(): Promise<Stack> {
  await verifyDisposableDatabase();
  const db = prismaClientFor(URL!);
  const prisma = db as unknown as PrismaService;
  const realtime = new Proxy({}, { get: () => () => undefined }) as unknown as RealtimeService;
  const queue = { notifySessionQueued: () => undefined } as unknown as QueueService;
  const sessions = new SessionsService(prisma, queue, realtime);

  const ownerItemIds: string[] = [];
  const ownerAlerts: Array<{ itemId: string; alert: OwnerItemAlert | null }> = [];
  const awaitingCandidateIds: string[] = [];

  const pushService = {
    notifyOwnerItem: async (itemId: string) => {
      ownerItemIds.push(itemId);
      const item = await db.projectOpenItem.findUnique({
        where: { id: itemId },
        select: {
          kind: true,
          assignee: true,
          assigneeReason: true,
          title: true,
          payload: true,
          waitingSince: true,
          escalatedAt: true,
          project: { select: { title: true } },
        },
      });
      if (!item) return;
      ownerAlerts.push({
        itemId,
        alert: ownerItemAlert({
          kind: item.kind,
          assignee: item.assignee,
          assigneeReason: item.assigneeReason,
          title: item.title,
          payload: item.payload,
          waitingSince: item.waitingSince,
          escalatedAt: item.escalatedAt,
          projectTitle: item.project?.title ?? null,
          promotion: null,
        }),
      });
    },
    notifyLandingCandidateAwaitingOwner: async (candidateId: string) => {
      awaitingCandidateIds.push(candidateId);
    },
    scheduleBadgeSync: () => undefined,
  } as unknown as PushService;

  const openItems = new ProjectOpenItemService(prisma, sessions, pushService, realtime);
  const tasks = new TasksService(prisma, sessions, realtime, undefined, undefined, undefined, openItems);
  const escalation = new ProjectOpenItemEscalationService(prisma, pushService);
  const verifiers = new LandingVerifierService(prisma, sessions);
  const policyGate = new PolicyGateService(prisma, verifiers, sessions, openItems, realtime, pushService);

  return {
    db,
    prisma,
    sessions,
    tasks,
    openItems,
    escalation,
    policyGate,
    push: { ownerItemIds, ownerAlerts, awaitingCandidateIds, service: pushService },
  };
}

interface World {
  ownerId: string;
  runnerId: string;
  workspaceId: string;
  projectId: string;
  codebaseId: string;
  coordinatorSessionId: string;
}

async function world(
  stack: Stack,
  label: string,
  options: {
    projectEscalationSeconds?: number;
    accountLivenessWindowSeconds?: number;
  } = {},
): Promise<World> {
  const db = stack.db;
  const ownerId = randomUUID();
  const runnerId = randomUUID();
  const workspaceId = randomUUID();
  const projectId = randomUUID();
  const codebaseId = randomUUID();
  const coordinatorSessionId = randomUUID();

  await db.user.create({
    data: {
      id: ownerId,
      email: `${label}-${ownerId}@dms.invalid`,
      name: label,
      passwordHash: 'x',
      ...(options.accountLivenessWindowSeconds !== undefined
        ? { preferences: { coordinatorLivenessWindowSeconds: options.accountLivenessWindowSeconds } }
        : {}),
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
      numTurns: 1,
      startedAt: new Date(),
      runtimeSessionId: `runtime-${coordinatorSessionId}`,
    },
  });
  // Initial bootstrap turn aged far into the past so it never counts as activity after items open.
  const past = new Date(Date.now() - 24 * HOUR);
  await db.conversationTurn.create({
    data: {
      sessionId: coordinatorSessionId,
      seq: 1,
      clientTurnId: SessionsService.initialTurnClientId(coordinatorSessionId),
      kind: 'message',
      content: `coordinator: ${label}`,
      status: 'ANSWERED',
      deliveredAt: past,
      answeredAt: past,
      createdAt: past,
    },
  });
  await db.project.create({
    data: {
      id: projectId,
      ownerId,
      title: `${label} project`,
      goal: 'verify G3 Dead-Man’s Switch escalation',
      coordinatorWorkspaceId: workspaceId,
      coordinatorSessionId,
      ...(options.projectEscalationSeconds !== undefined
        ? { exceptionEscalationSeconds: options.projectEscalationSeconds }
        : {}),
    },
  });
  await db.projectCodebase.create({
    data: {
      id: codebaseId,
      projectId,
      ownerId,
      slot: 'primary',
      canonicalRepoUrl: `https://git.invalid/${label}/${projectId}`,
      rootCommitSha: 'a'.repeat(40),
      refAuthority: 'REMOTE',
      upstreamRef: 'refs/heads/main',
      integrationRef: `refs/heads/project/${label}`,
    },
  });
  await db.projectRuntime.upsert({ where: { projectId }, create: { projectId }, update: {} });
  return { ownerId, runnerId, workspaceId, projectId, codebaseId, coordinatorSessionId };
}

interface AgentWork {
  turns: number;
  sessions: number;
  wakes: number;
  deliveries: number;
}

async function agentWork(db: PrismaClient): Promise<AgentWork> {
  const [row] = await db.$queryRaw<Array<{
    turns: bigint; sessions: bigint; wakes: bigint; deliveries: bigint;
  }>>(Prisma.sql`
    SELECT (SELECT count(*) FROM "conversation_turn") AS "turns",
           (SELECT count(*) FROM "session") AS "sessions",
           (SELECT count(*) FROM "project_coordinator_wake") AS "wakes",
           (SELECT count(*) FROM "project_open_item_delivery") AS "deliveries"`);
  return {
    turns: Number(row!.turns),
    sessions: Number(row!.sessions),
    wakes: Number(row!.wakes),
    deliveries: Number(row!.deliveries),
  };
}

/** Open a non-landing `TASK_FAILED` coordinator item via the production TasksService door. */
async function openTaskFailedItem(stack: Stack, w: World, label: string): Promise<{ itemId: string; taskId: string }> {
  const task = await stack.tasks.create(w.ownerId, {
    title: `${label}-task-${randomUUID().slice(0, 6)}`,
    assigneeId: w.workspaceId,
    projectId: w.projectId,
  });
  await stack.tasks.update(w.ownerId, task.id, { status: DeclaredTaskStatus.FAILED });
  const item = await stack.db.projectOpenItem.findFirstOrThrow({
    where: { projectId: w.projectId, taskId: task.id, kind: 'TASK_FAILED', state: 'OPEN' },
    select: { id: true, assignee: true },
  });
  assert.equal(item.assignee, 'COORDINATOR');
  return { itemId: item.id, taskId: task.id };
}

/** Open a non-landing `DELIVERY_REVIEW` coordinator item via `recordDeliveryReview`. */
async function openDeliveryReviewItem(stack: Stack, w: World, label: string): Promise<{ itemId: string; taskId: string }> {
  const taskId = randomUUID();
  await stack.db.task.create({
    data: {
      id: taskId,
      ownerId: w.ownerId,
      projectId: w.projectId,
      title: `${label}-review-${randomUUID().slice(0, 6)}`,
      creatorType: CreatorType.USER,
      creatorId: w.ownerId,
      assigneeId: w.workspaceId,
      status: DeclaredTaskStatus.DONE,
      completionCriterion: 'EVIDENCE_JUDGMENT',
      deliveredSha: '1'.repeat(40),
      deliveredBaseSha: '0'.repeat(40),
      deliveredAt: new Date(),
    },
  });
  const recorded = await stack.db.$transaction((tx) => recordDeliveryReview(tx, {
    projectId: w.projectId,
    taskId,
    sessionId: null,
    reason: 'OUTSIDE_DECLARED_SCOPE',
    paths: ['src/outside.ts'],
    declaredPaths: ['src/inside.ts'],
    criterionKey: 'default',
  }));
  assert.ok(recorded);
  assert.equal(recorded.assignee, 'COORDINATOR');
  return { itemId: recorded.itemId, taskId };
}

/** Open a landing `INTEGRATION_CHECK_FAILED` / `INTEGRATION_CONFLICT` coordinator item via `recordIntegrationFailure`. */
async function openLandingFailureItem(
  stack: Stack,
  w: World,
  label: string,
  state: 'CHECK_FAILED' | 'CONFLICT' = 'CHECK_FAILED',
  workSessionId?: string,
): Promise<{ itemId: string; taskId: string }> {
  const task = await stack.tasks.create(w.ownerId, {
    title: `${label}-land-${randomUUID().slice(0, 6)}`,
    assigneeId: w.workspaceId,
    projectId: w.projectId,
  });
  const jobId = randomUUID();
  await stack.db.projectIntegrationJob.create({
    data: {
      id: jobId,
      projectId: w.projectId,
      ownerId: w.ownerId,
      codebaseId: w.codebaseId,
      taskId: task.id,
      kind: 'LAND_TASK',
      generation: 1,
      serialKey: `${w.codebaseId}#refs/heads/main`,
      targetRef: 'refs/heads/main',
      upstreamRef: 'refs/heads/main',
      sourceRef: `refs/heads/orbit/task/${task.id}`,
      state,
      idempotencyKey: `ij:dms:${jobId}`,
    },
  });
  const recorded = await stack.db.$transaction((tx) => recordIntegrationFailure(tx, {
    projectId: w.projectId,
    ownerId: w.ownerId,
    taskId: task.id,
    sessionId: null,
    jobId,
    state,
    dedupeKey: `ICF:${jobId}`,
    title: state === 'CONFLICT' ? `Merge conflict: ${task.title}` : `Landing checks failed: ${task.title}`,
    payload: { jobKind: 'LAND_TASK', failureClass: state },
    ...(workSessionId ? { workSessionId } : {}),
  }));
  assert.ok(recorded);
  assert.equal(recorded.assignee, 'COORDINATOR');
  return { itemId: recorded.itemId, taskId: task.id };
}

async function ageItem(db: PrismaClient, itemId: string, ms: number): Promise<void> {
  const back = Prisma.sql`${`${ms} milliseconds`}::interval`;
  await db.$executeRaw(Prisma.sql`
    UPDATE "project_open_item"
       SET "waiting_since" = "waiting_since" - ${back},
           "assigned_at" = "assigned_at" - ${back},
           "escalate_at" = CASE WHEN "escalate_at" IS NOT NULL THEN "escalate_at" - ${back} ELSE NULL END,
           "created_at" = "created_at" - ${back}
     WHERE "id" = ${itemId}::uuid`);
}

async function waitForPushes(push: PushSpy, targetCount: number): Promise<void> {
  for (let i = 0; i < 60 && push.ownerAlerts.length < targetCount; i += 1) {
    await new Promise((resolve) => setTimeout(resolve, 25));
  }
}

test('1. immediate semantic escalations (ask_owner, open_item_hand_over, GateVerdict = NEEDS_OWNER) surface with zero timer delay',
  { skip, timeout: 180_000 }, async () => {
    const stack = await connect();
    try {
      const w = await world(stack, 'semantic-immediate', { projectEscalationSeconds: 86_400 });

      // 1a. ask_owner surfaces immediately to OWNER (Needs you + push) with zero timer delay.
      const asked = await stack.openItems.askOwner(w.ownerId, w.projectId, w.coordinatorSessionId, {
        question: 'Should we rotate the signing key before shipping?',
        options: [{ label: 'Rotate now' }, { label: 'Defer to next release' }],
      });
      await waitForPushes(stack.push, 1);

      const listAfterAsk = await stack.openItems.list(w.ownerId, w.projectId);
      assert.ok(
        listAfterAsk.needsYou.some((row) => row.itemId === asked.itemId && row.kind === 'COORDINATOR_QUESTION'),
        'ask_owner item surfaces immediately in needsYou',
      );
      const signalsAfterAsk = await readOwnerDecisionSignals(stack.db, w.ownerId, { sessionIds: [w.coordinatorSessionId] });
      assert.ok(
        signalsAfterAsk.some((s) => s.items?.some((item) => item.itemId === asked.itemId && item.kind === 'COORDINATOR_QUESTION')),
        'ask_owner surfaces immediately in owner decision signals',
      );
      assert.ok(stack.push.ownerItemIds.includes(asked.itemId), 'ask_owner pushes immediately');

      // 1b. open_item_hand_over surfaces immediately to OWNER / HANDED_OVER with zero timer delay.
      const failure = await openLandingFailureItem(stack, w, 'handover-immediate', 'CHECK_FAILED');
      const handoverNote = 'External payment sandbox credentials expired; owner needs to refresh them.';
      const handed = await stack.openItems.handOver(
        w.ownerId,
        w.projectId,
        failure.itemId,
        { note: handoverNote },
        { kind: 'SESSION', sessionId: w.coordinatorSessionId },
      );
      await waitForPushes(stack.push, 2);

      assert.equal(handed.assignee, 'OWNER');
      assert.equal(handed.assigneeReason, 'HANDED_OVER');
      assert.equal(handed.handoverNote, handoverNote);
      assert.ok(stack.push.ownerItemIds.includes(failure.itemId), 'open_item_hand_over pushes immediately');

      const listAfterHandOver = await stack.openItems.list(w.ownerId, w.projectId);
      const handedRow = listAfterHandOver.needsYou.find((row) => row.itemId === failure.itemId);
      assert.ok(handedRow, 'handed-over item surfaces immediately in needsYou');
      assert.equal(handedRow.assigneeReason, 'HANDED_OVER');
      assert.equal(handedRow.handoverNote, handoverNote);

      // 1c. GateVerdict = NEEDS_OWNER surfaces immediately in AWAITING_OWNER + Needs you + push (zero timer delay).
      const policySessionId = randomUUID();
      await stack.db.session.create({
        data: {
          id: policySessionId,
          ownerId: w.ownerId,
          creatorId: w.ownerId,
          workspaceId: w.workspaceId,
          assignedRunnerId: w.runnerId,
          title: 'Policy Gate: semantic immediate',
          prompt: 'Evaluate candidate',
          provider: 'claude',
          openedBy: 'POLICY_GATE',
          dispatchOrigin: SessionDispatchOrigin.USER,
          startedAt: new Date(),
        },
      });
      await stack.db.projectLandingPolicy.create({
        data: {
          projectId: w.projectId,
          ownerId: w.ownerId,
          authority: 'AUTOMATIC',
          policyText: 'Run targeted unit tests; escalate any schema change to owner.',
          policyRevision: 1,
          confirmedAt: new Date(),
          confirmedByUserId: w.ownerId,
        },
      });
      const candidateId = randomUUID();
      const landingId = randomUUID();
      const verdictTask = await stack.tasks.create(w.ownerId, {
        title: 'Migration task',
        assigneeId: w.workspaceId,
        projectId: w.projectId,
      });
      await stack.db.projectLandingCandidate.create({
        data: {
          id: candidateId,
          projectId: w.projectId,
          ownerId: w.ownerId,
          codebaseId: w.codebaseId,
          landingId,
          serialKey: `${w.codebaseId}#refs/heads/main`,
          policyRevision: 1,
          upstreamRef: 'refs/heads/main',
          sourceTaskIds: [verdictTask.id],
          baseSha: 'a'.repeat(40),
          candidateCommitSha: 'b'.repeat(40),
          candidateTreeSha: 'c'.repeat(40),
          candidateRef: `refs/heads/orbit/candidate/${candidateId}`,
          state: 'JUDGING',
          policySessionId,
        },
      });

      const verdict = await stack.policyGate.recordVerdict({
        ownerId: w.ownerId,
        projectId: w.projectId,
        candidateId,
        actingSessionId: policySessionId,
        rawVerdict: {
          verdict: 'NEEDS_OWNER',
          summary: 'Candidate drops a production index; requires explicit owner judgment.',
        },
      });
      assert.equal(verdict.candidateState, 'AWAITING_OWNER');
      assert.equal(verdict.verdict, 'NEEDS_OWNER');
      assert.ok(
        stack.push.awaitingCandidateIds.includes(candidateId),
        'GateVerdict = NEEDS_OWNER triggers immediate owner push notification',
      );

      const signalsAfterGate = await readOwnerDecisionSignals(stack.db, w.ownerId, { sessionIds: [w.coordinatorSessionId] });
      const gateSignalItem = signalsAfterGate
        .flatMap((s) => s.items ?? [])
        .find((item) => item.itemId === candidateId);
      assert.ok(gateSignalItem, 'NEEDS_OWNER candidate surfaces immediately in Needs you');
      assert.match(gateSignalItem.title, /Policy Gate flagged landing into main for owner review/);

      const attention = (await readProjectListAttention(stack.prisma, w.ownerId)).get(w.projectId);
      assert.ok(attention?.ownerItems.some((item) => item.kind === 'PROMOTION_APPROVAL'));
      assert.ok(attention?.ownerItems.some((item) => item.kind === 'COORDINATOR_QUESTION'));
      assert.ok(attention?.ownerItems.some((item) => item.kind === 'ESCALATED'));
    } finally {
      await stack.db.$disconnect();
    }
  });

test('2. crashed (FAILED), ended, and deleted coordinators trigger Dead-Man’s Switch immediately for landing and non-landing items with zero agent work',
  { skip, timeout: 180_000 }, async () => {
    const stack = await connect();
    try {
      // 2a. Crashed (FAILED) coordinator: landing + TASK_FAILED + DELIVERY_REVIEW escalate immediately despite 24h project setting.
      const wFailed = await world(stack, 'coord-failed', { projectEscalationSeconds: 86_400 });
      const taskFail = await openTaskFailedItem(stack, wFailed, 'failed-coord');
      const review = await openDeliveryReviewItem(stack, wFailed, 'failed-coord');
      const landingFail = await openLandingFailureItem(stack, wFailed, 'failed-coord', 'CHECK_FAILED');

      await stack.db.session.update({
        where: { id: wFailed.coordinatorSessionId },
        data: { turnState: null, lastTurnOutcome: 'FAILED', finishedAt: new Date(), endReason: null },
      });

      const workBefore = await agentWork(stack.db);
      await stack.escalation.tick();
      const workAfter = await agentWork(stack.db);
      await waitForPushes(stack.push, 3);

      assert.deepEqual(workAfter, workBefore, 'G3: Dead-Man’s Switch writes zero turns, sessions, wakes, or deliveries');

      const expectedIds = [taskFail.itemId, review.itemId, landingFail.itemId].sort();
      const list = await stack.openItems.list(wFailed.ownerId, wFailed.projectId);
      assert.deepEqual(list.needsYou.map((r) => r.itemId).sort(), expectedIds);
      assert.equal(list.withCoordinator.length, 0);
      for (const row of list.needsYou) {
        assert.equal(row.assignee, 'OWNER');
        assert.equal(row.assigneeReason, 'ESCALATED');
        assert.equal(row.coordinatorHealthReason, 'COORDINATOR_SESSION_FAILED');
        assert.equal(row.coordinatorHealthDetail, 'Coordinator session failed');
        assert.equal(row.deadMansSwitch?.reason, 'COORDINATOR_SESSION_FAILED');
      }

      const signals = await readOwnerDecisionSignals(stack.db, wFailed.ownerId, { sessionIds: [wFailed.coordinatorSessionId] });
      const signalItems = signals.flatMap((s) => s.items ?? []);
      assert.deepEqual(signalItems.map((i) => i.itemId).sort(), expectedIds);
      for (const item of signalItems) {
        assert.equal(item.coordinatorHealthReason, 'COORDINATOR_SESSION_FAILED');
        assert.equal(item.coordinatorHealthDetail, 'Coordinator session failed');
      }

      for (const id of expectedIds) {
        const pushEntry = stack.push.ownerAlerts.find((entry) => entry.itemId === id);
        assert.ok(pushEntry?.alert, `push sent for ${id}`);
        assert.equal(pushEntry!.alert!.title, 'Now yours — coordinator session failed');
      }

      // Idempotent second tick writes nothing and sends no duplicate push.
      const pushesBeforeSecond = stack.push.ownerItemIds.length;
      const second = await stack.escalation.sweep();
      assert.deepEqual(second, []);
      assert.equal(stack.push.ownerItemIds.length, pushesBeforeSecond);

      // 2b. Ended coordinator (`completedAt`) triggers COORDINATOR_SESSION_ENDED immediately.
      const wEnded = await world(stack, 'coord-ended', { projectEscalationSeconds: 86_400 });
      const endedItem = await openTaskFailedItem(stack, wEnded, 'ended-coord');
      await stack.db.session.update({
        where: { id: wEnded.coordinatorSessionId },
        data: { turnState: null, completedAt: new Date(), finishedAt: new Date(), endReason: 'user_completed' },
      });
      const endedSwept = await stack.escalation.sweep();
      assert.equal(endedSwept.length, 1);
      assert.equal(endedSwept[0]!.itemId, endedItem.itemId);
      assert.equal(endedSwept[0]!.healthReason, 'COORDINATOR_SESSION_ENDED');
      await stack.push.service.notifyOwnerItem(endedItem.itemId);
      const endedAlert = stack.push.ownerAlerts.find((entry) => entry.itemId === endedItem.itemId);
      assert.equal(endedAlert?.alert?.title, 'Now yours — the coordinator conversation ended');

      // 2c. Deleted coordinator (`deletedAt`) triggers COORDINATOR_SESSION_DELETED immediately.
      const wDeleted = await world(stack, 'coord-deleted', { projectEscalationSeconds: 86_400 });
      const deletedItem = await openDeliveryReviewItem(stack, wDeleted, 'deleted-coord');
      await stack.db.session.update({
        where: { id: wDeleted.coordinatorSessionId },
        data: { deletedAt: new Date() },
      });
      const deletedSwept = await stack.escalation.sweep();
      assert.equal(deletedSwept.length, 1);
      assert.equal(deletedSwept[0]!.itemId, deletedItem.itemId);
      assert.equal(deletedSwept[0]!.healthReason, 'COORDINATOR_SESSION_DELETED');
      await stack.push.service.notifyOwnerItem(deletedItem.itemId);
      const deletedAlert = stack.push.ownerAlerts.find((entry) => entry.itemId === deletedItem.itemId);
      assert.equal(deletedAlert?.alert?.title, 'Now yours — coordinator session was deleted');
    } finally {
      await stack.db.$disconnect();
    }
  });

test('3. coordinator runner offline >15m triggers COORDINATOR_RUNNER_OFFLINE immediately (and <=15m does not)',
  { skip, timeout: 180_000 }, async () => {
    const stack = await connect();
    try {
      const w = await world(stack, 'runner-offline', { projectEscalationSeconds: 86_400 });
      const taskFail = await openTaskFailedItem(stack, w, 'offline-runner');
      const review = await openDeliveryReviewItem(stack, w, 'offline-runner');
      const conflict = await openLandingFailureItem(stack, w, 'offline-runner', 'CONFLICT');

      // Offline 10 minutes (<= 15m threshold): must NOT trigger yet.
      await stack.db.runner.update({
        where: { id: w.runnerId },
        data: { status: RunnerStatus.OFFLINE, lastHeartbeatAt: new Date(Date.now() - 10 * MINUTE) },
      });
      assert.deepEqual(await stack.escalation.sweep(), [], 'runner offline 10m (<=15m) must not escalate');

      // Offline 16 minutes (> 15m threshold): triggers immediately for all three items.
      await stack.db.runner.update({
        where: { id: w.runnerId },
        data: { status: RunnerStatus.OFFLINE, lastHeartbeatAt: new Date(Date.now() - 16 * MINUTE) },
      });
      const workBefore = await agentWork(stack.db);
      await stack.escalation.tick();
      const workAfter = await agentWork(stack.db);
      await waitForPushes(stack.push, 3);

      assert.deepEqual(workAfter, workBefore, 'G3: runner-offline sweep writes zero agent work');

      const ids = [taskFail.itemId, review.itemId, conflict.itemId].sort();
      const list = await stack.openItems.list(w.ownerId, w.projectId);
      assert.deepEqual(list.needsYou.map((r) => r.itemId).sort(), ids);
      for (const row of list.needsYou) {
        assert.equal(row.coordinatorHealthReason, 'COORDINATOR_RUNNER_OFFLINE');
        assert.equal(row.coordinatorHealthDetail, 'Coordinator runner has been offline for more than 15 minutes');
      }
      for (const id of ids) {
        const entry = stack.push.ownerAlerts.find((a) => a.itemId === id);
        assert.equal(entry?.alert?.title, 'Now yours — coordinator runner offline >15m');
      }
    } finally {
      await stack.db.$disconnect();
    }
  });

test('4. idle coordinator with zero activity escalates past platform/account liveness window and ignores per-project exception_escalation_seconds',
  { skip, timeout: 180_000 }, async () => {
    const stack = await connect();
    try {
      // 4a. Per-project exception_escalation_seconds = 300s is ignored; default 2h account window governs.
      const wDefault = await world(stack, 'idle-default-2h', { projectEscalationSeconds: 300 });
      const taskFail = await openTaskFailedItem(stack, wDefault, 'idle-2h');
      const review = await openDeliveryReviewItem(stack, wDefault, 'idle-2h');
      const landingFail = await openLandingFailureItem(stack, wDefault, 'idle-2h', 'CHECK_FAILED');

      for (const id of [taskFail.itemId, review.itemId, landingFail.itemId]) {
        await ageItem(stack.db, id, 15 * MINUTE);
      }
      assert.deepEqual(
        await stack.escalation.sweep(),
        [],
        '15m > per-project 5m timer, but < 2h platform default: must NOT escalate',
      );

      // Age past 2 hours (2h + 1m) with zero coordinator turns or tool activity -> escalates.
      for (const id of [taskFail.itemId, review.itemId, landingFail.itemId]) {
        await ageItem(stack.db, id, 2 * HOUR);
      }
      const workBefore = await agentWork(stack.db);
      await stack.escalation.tick();
      const workAfter = await agentWork(stack.db);
      await waitForPushes(stack.push, 3);
      assert.deepEqual(workAfter, workBefore);

      const listDefault = await stack.openItems.list(wDefault.ownerId, wDefault.projectId);
      assert.deepEqual(
        listDefault.needsYou.map((r) => r.itemId).sort(),
        [taskFail.itemId, review.itemId, landingFail.itemId].sort(),
      );
      for (const row of listDefault.needsYou) {
        assert.equal(row.coordinatorHealthReason, 'COORDINATOR_IDLE_NO_ACTIVITY');
        assert.equal(row.coordinatorHealthDetail, 'No coordinator turns or tool activity for 2h');
      }
      for (const id of [taskFail.itemId, review.itemId, landingFail.itemId]) {
        const entry = stack.push.ownerAlerts.find((a) => a.itemId === id);
        assert.equal(entry?.alert?.title, 'Now yours — coordinator idle with no activity for 2h');
      }

      // 4b. Optional account-level setting (`User.preferences.coordinatorLivenessWindowSeconds = 600`)
      // overrides the 2h default even when per-project exception_escalation_seconds is 86400 (24h).
      const wAccount = await world(stack, 'idle-account-10m', {
        projectEscalationSeconds: 86_400,
        accountLivenessWindowSeconds: 600,
      });
      const acctItem = await openTaskFailedItem(stack, wAccount, 'acct-10m');

      await ageItem(stack.db, acctItem.itemId, 5 * MINUTE);
      assert.deepEqual(await stack.escalation.sweep(), [], '5m < account 10m window');

      await ageItem(stack.db, acctItem.itemId, 6 * MINUTE);
      const acctSwept = await stack.escalation.sweep();
      assert.equal(acctSwept.length, 1);
      assert.equal(acctSwept[0]!.itemId, acctItem.itemId);
      assert.equal(acctSwept[0]!.healthReason, 'COORDINATOR_IDLE_NO_ACTIVITY');
      assert.equal(acctSwept[0]!.healthDetail, 'No coordinator turns or tool activity for 10m');

      await stack.push.service.notifyOwnerItem(acctItem.itemId);
      const acctAlert = stack.push.ownerAlerts.find((a) => a.itemId === acctItem.itemId);
      assert.equal(acctAlert?.alert?.title, 'Now yours — coordinator idle with no activity for 10m');
    } finally {
      await stack.db.$disconnect();
    }
  });

test('5. active / making-progress coordinators are never interrupted (recent turn, recent tool_use run_event, in-flight fix task, W5 work session)',
  { skip, timeout: 180_000 }, async () => {
    const stack = await connect();
    try {
      // 5a. Recent coordinator turn activity within the 2h window keeps item with COORDINATOR even at 3h age.
      const wTurn = await world(stack, 'active-turn', { projectEscalationSeconds: 300 });
      const turnItem = await openTaskFailedItem(stack, wTurn, 'active-turn');
      await ageItem(stack.db, turnItem.itemId, 3 * HOUR);
      await stack.db.conversationTurn.create({
        data: {
          sessionId: wTurn.coordinatorSessionId,
          seq: 10,
          clientTurnId: `active-turn-${randomUUID()}`,
          kind: 'message',
          content: 'Investigating failure and checking logs',
          status: 'ANSWERED',
          deliveredAt: new Date(Date.now() - 25 * MINUTE),
          answeredAt: new Date(Date.now() - 20 * MINUTE),
        },
      });
      assert.deepEqual(
        (await stack.escalation.sweep()).filter((r) => r.projectId === wTurn.projectId),
        [],
        'coordinator with recent turn activity must not be interrupted',
      );
      const turnRow = await stack.db.projectOpenItem.findUniqueOrThrow({ where: { id: turnItem.itemId } });
      assert.equal(turnRow.assignee, 'COORDINATOR');

      // 5b. Long-running turn with recent `tool_use` run_event keeps item with COORDINATOR even at 3h age.
      const wTool = await world(stack, 'active-tool', { projectEscalationSeconds: 300 });
      const toolItem = await openLandingFailureItem(stack, wTool, 'active-tool', 'CHECK_FAILED');
      await ageItem(stack.db, toolItem.itemId, 3 * HOUR);
      await stack.db.conversationTurn.create({
        data: {
          sessionId: wTool.coordinatorSessionId,
          seq: 10,
          clientTurnId: `long-turn-${randomUUID()}`,
          kind: 'message',
          content: 'Running extended multi-step diagnosis',
          status: 'IN_FLIGHT',
          deliveredAt: new Date(Date.now() - 150 * MINUTE),
        },
      });
      await stack.db.runEvent.create({
        data: {
          sessionId: wTool.coordinatorSessionId,
          seq: 1,
          type: RunEventType.TOOL_USE,
          payload: { id: 'tool-1', name: 'task_list', input: {} },
          createdAt: new Date(Date.now() - 10 * MINUTE),
          ingestedAt: new Date(Date.now() - 10 * MINUTE),
        },
      });
      assert.deepEqual(
        (await stack.escalation.sweep()).filter((r) => r.projectId === wTool.projectId),
        [],
        'coordinator with recent tool_use run_event must not be interrupted',
      );

      // 5c. In-flight fix task linked via `fixesOpenItemId` keeps item with COORDINATOR even with 3h quiet coordinator.
      const wFix = await world(stack, 'active-fix', { projectEscalationSeconds: 300 });
      const fixItem = await openTaskFailedItem(stack, wFix, 'active-fix');
      await ageItem(stack.db, fixItem.itemId, 3 * HOUR);
      const fixTask = await stack.tasks.create(
        wFix.ownerId,
        {
          projectId: wFix.projectId,
          assigneeId: wFix.workspaceId,
          title: 'Fix failing test',
          fixesOpenItemId: fixItem.itemId,
        },
        undefined,
        wFix.coordinatorSessionId,
      );
      await stack.db.task.update({
        where: { id: fixTask.id },
        data: { status: DeclaredTaskStatus.IN_PROGRESS },
      });
      const [fixDeadline] = await stack.db.$queryRaw<Array<{ at: Date | null }>>(Prisma.sql`
        SELECT ${escalatesAt('item')} AS "at" FROM "project_open_item" item WHERE item."id" = ${fixItem.itemId}::uuid`);
      assert.equal(fixDeadline!.at, null, 'in-flight fix task clears deadline');
      assert.deepEqual(
        (await stack.escalation.sweep()).filter((r) => r.projectId === wFix.projectId),
        [],
        'coordinator with in-flight fix task must not be interrupted',
      );

      // 5d. Item in author work-session hands (W5) is excluded even if coordinator crashes.
      const wWork = await world(stack, 'work-session-w5');
      const authorSessionId = randomUUID();
      await stack.db.session.create({
        data: {
          id: authorSessionId,
          ownerId: wWork.ownerId,
          creatorId: wWork.ownerId,
          workspaceId: wWork.workspaceId,
          assignedRunnerId: wWork.runnerId,
          title: 'author fix session',
          prompt: 'fix conflict',
          provider: 'claude',
          dispatchOrigin: SessionDispatchOrigin.USER,
          startedAt: new Date(),
        },
      });
      const w5Item = await openLandingFailureItem(stack, wWork, 'w5-hands', 'CONFLICT', authorSessionId);
      await stack.db.session.update({
        where: { id: wWork.coordinatorSessionId },
        data: { turnState: null, lastTurnOutcome: 'FAILED', finishedAt: new Date(), endReason: null },
      });
      assert.deepEqual(
        (await stack.escalation.sweep()).filter((r) => r.projectId === wWork.projectId),
        [],
        'W5 item held by author work session must not be escalated by coordinator Dead-Man’s Switch',
      );
      const w5After = await stack.db.projectOpenItem.findUniqueOrThrow({ where: { id: w5Item.itemId } });
      assert.equal(w5After.assignee, 'COORDINATOR');
      assert.equal(w5After.kind satisfies string as OpenItemKind, 'INTEGRATION_CONFLICT');
    } finally {
      await stack.db.$disconnect();
    }
  });
