/**
 * Coordinator-only doubling stall reminder for unacted `LANDING_WORK_READY` wakes on sealed-policy
 * projects (`deliveryMode !== 'AGENT_PUSH'`).
 *
 * Verifies against real PostgreSQL:
 *   1. A delivered `LANDING_WORK_READY` wake whose turn was taken up (`deliveredAt` set) with
 *      still-uncovered staged work sends a coordinator reminder once the account's
 *      `coordinatorLivenessWindowSeconds` elapses since `deliveredAt`, and repeats at doubling
 *      intervals (`1x, 2x, 4x`), each once, with deterministic `clientTurnId` replay on cut-off.
 *   2. An unread `LANDING_WORK_READY` turn (`deliveredAt === null`, queued or drained unread) sends
 *      no reminder.
 *   3. Reminders stop immediately once a live landing candidate covers the staged work or once the
 *      project is no longer OPEN (`DONE`, `CANCELLED`).
 *   4. Reminders hold while the coordinator conversation is paused (`down` / `retry`) or over
 *      (`ended` / `cancelled`), and once back live deliver only the single latest due reminder
 *      without bursting skipped intervals.
 *   5. Unsealed `ProjectLandingPolicy` or `deliveryMode === 'AGENT_PUSH'` projects produce zero
 *      reminders.
 *   6. `ProjectOrphanSweepService.sweep()` discovers OPEN sealed-policy projects whose tasks are
 *      all DONE (zero unfinished tasks and zero open items), and a fresh `LANDING_WORK_READY`
 *      episode starts its own reminder cycle.
 *   7. `readOwnerDecisionSignals`, `readOwnerCards`, `ProjectOpenItem` (`OWNER`), and `PushService`
 *      produce zero owner signals, zero owner cards, zero owner open items, and zero push
 *      notifications across every state.
 *
 *   bash scripts/run-pg-spec.sh src/apiserver/src/projects/landing-work-ready-reminder.pg.spec.ts
 */
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { test } from 'node:test';

import {
  CreatorType,
  ProjectStatus,
  RunnerStatus,
  SessionDispatchOrigin,
  TaskCompletionCriterion,
  type PrismaClient,
} from '@prisma/client';
import { AgentProvider, uuidToBase62 } from '@orbit/shared';
import { Client } from 'pg';

import { hashPassword } from '../common/crypto.util';
import { prismaClientFor } from '../prisma/prisma-client';
import type { PrismaService } from '../prisma/prisma.service';
import { readOwnerCards } from '../push/owner-cards';
import type { PushService } from '../push/push.service';
import type { QueueService } from '../queue/queue.service';
import type { RealtimeService } from '../realtime/realtime.service';
import { SessionsService } from '../sessions/sessions.service';
import { reconcileMachineFromWorkspace } from '../workspaces/workspace-machine';
import { CoordinatorConvergenceService } from './coordinator-convergence.service';
import { CoordinatorDeliveryService } from './coordinator-delivery.service';
import {
  assertCoordinatorPgUrlIsIsolated,
  verifyCoordinatorPgIdentity,
} from './coordinator-pg-test-safety';
import { CoordinatorWakeService } from './coordinator-wake.service';
import { ensureLandingSession } from './landing-session';
import { LandingWorkReadyProducer } from './landing-work-ready.producer';
import { readOwnerDecisionSignals } from './owner-decision-signal';
import { derivedUuid } from './project-dispatch-identity';
import { taskHoldingRef } from './project-integration-job';
import {
  LANDING_WORK_READY_REMINDER_PREFIX,
  ProjectOrphanSweepService,
  landingWorkReadyReminderKey,
} from './project-orphan-sweep.service';

const URL = process.env.COORDINATOR_PG_URL;
const skip = !URL;
const RUN = randomUUID().slice(0, 8);
const SHA = (ch: string) => ch.repeat(40);
/** Account-level `coordinatorLivenessWindowSeconds` (distinct from project's `exceptionEscalationSeconds`). */
const LIVENESS_WINDOW_SECONDS = 600;
const LIVENESS_WINDOW_MS = LIVENESS_WINDOW_SECONDS * 1_000;
/** Deliberately different project escalation window to prove the reminder uses the account liveness window. */
const PROJECT_ESCALATION_SECONDS = 3_600;
const MINUTE = 60_000;

type CoordinatorState = 'live' | 'down' | 'retry' | 'ended' | 'cancelled';

function coordinatorColumns(state: CoordinatorState) {
  const failed = state === 'down' || state === 'retry';
  return {
    turnState: null,
    finishedAt: failed ? new Date() : null,
    lastTurnOutcome: failed ? 'FAILED' : null,
    retryAt: state === 'retry' ? new Date(Date.now() + 60 * MINUTE) : null,
    completedAt: state === 'ended' ? new Date() : null,
    cancelRequestedAt: state === 'cancelled' ? new Date() : null,
  };
}

test('doubling coordinator reminder for unacted LANDING_WORK_READY wakes with zero owner escalation', {
  skip,
  concurrency: 1,
  timeout: 600_000,
}, async (t) => {
  const url = URL!;
  assertCoordinatorPgUrlIsIsolated(url);
  const sql = new Client({ connectionString: url, connectionTimeoutMillis: 5_000 });
  await sql.connect();
  await verifyCoordinatorPgIdentity(sql);
  const prisma: PrismaClient = prismaClientFor(url);
  const db = prisma as unknown as PrismaService;
  t.after(async () => {
    await prisma.$disconnect().catch(() => undefined);
    await sql.end().catch(() => undefined);
  });

  await sql.query('TRUNCATE "task", "session", "project", "workspace", "runner", "user" RESTART IDENTITY CASCADE');

  const realtime = new Proxy({}, { get: () => () => undefined }) as unknown as RealtimeService;
  const queue = { notifySessionQueued: () => undefined } as unknown as QueueService;
  const pushed: Array<{ method: string; args: unknown[] }> = [];
  const push = new Proxy({}, {
    get: (_target, method) => (...args: unknown[]) => {
      pushed.push({ method: String(method), args });
      return Promise.resolve();
    },
  }) as unknown as PushService;

  const sessions = new SessionsService(db, queue, realtime);
  const wakes = new CoordinatorWakeService(db);
  const convergence = new CoordinatorConvergenceService(db);
  const deliveries = new CoordinatorDeliveryService(db, wakes, sessions);
  const producer = new LandingWorkReadyProducer(db, convergence, deliveries);
  const sweep = new ProjectOrphanSweepService(db, sessions, push, realtime);

  let episodeCounter = 1;

  async function makeWorld(
    label: string,
    options: {
      sealed?: boolean;
      deliveryMode?: 'PLATFORM' | 'AGENT_PUSH';
      coordinator?: CoordinatorState;
      livenessWindowSeconds?: number;
    } = {},
  ) {
    const ownerId = randomUUID();
    await prisma.user.create({
      data: {
        id: ownerId,
        email: `lwr-remind-${label}-${RUN}@test.invalid`,
        name: `LWR Remind ${label}`,
        passwordHash: hashPassword('pw'),
        preferences: {
          coordinatorLivenessWindowSeconds: options.livenessWindowSeconds ?? LIVENESS_WINDOW_SECONDS,
        },
      },
    });
    const runnerId = randomUUID();
    await prisma.runner.create({
      data: {
        id: runnerId,
        ownerId,
        name: `lwr-remind-runner-${label}-${RUN}`,
        tokenHash: `tok-${runnerId}`,
        status: RunnerStatus.ONLINE,
        capabilities: ['integration-job/v1', 'integration-progress/v2'],
        capabilitiesReportedAt: new Date(),
        lastHeartbeatAt: new Date(),
      },
    });
    const repoUrl = `https://github.com/acme/lwr-remind-${label}-${RUN}`;
    const workspaceId = randomUUID();
    await prisma.workspace.create({
      data: {
        id: workspaceId,
        ownerId,
        runnerId,
        name: `lwr-remind-ws-${label}-${RUN}`,
        workDir: `/tmp/lwr-remind-${label}-${RUN}`,
        repoUrl,
        enabled: true,
      },
    });
    await reconcileMachineFromWorkspace(prisma, workspaceId);

    const coordinatorSessionId = randomUUID();
    await prisma.session.create({
      data: {
        id: coordinatorSessionId,
        ownerId,
        creatorId: ownerId,
        workspaceId,
        assignedRunnerId: runnerId,
        title: `Coordinator ${label}`,
        prompt: `Coordinate ${label}`,
        provider: AgentProvider.CLAUDE,
        engine: AgentProvider.CLAUDE,
        model: 'claude-opus-5-5',
        dispatchOrigin: SessionDispatchOrigin.USER,
        openedBy: 'COORDINATOR',
        numTurns: 1,
        startedAt: new Date(),
        runtimeSessionId: `runtime-${coordinatorSessionId}`,
        ...coordinatorColumns(options.coordinator ?? 'live'),
      },
    });
    await prisma.conversationTurn.create({
      data: {
        sessionId: coordinatorSessionId,
        seq: 1,
        clientTurnId: SessionsService.initialTurnClientId(coordinatorSessionId),
        kind: 'message',
        content: `Coordinate ${label}`,
        status: 'ANSWERED',
      },
    });

    const projectId = randomUUID();
    await prisma.project.create({
      data: {
        id: projectId,
        ownerId,
        title: `Landing Reminder ${label}`,
        status: ProjectStatus.OPEN,
        startedAt: new Date(),
        coordinatorSessionId,
        coordinatorWorkspaceId: workspaceId,
        exceptionEscalationSeconds: PROJECT_ESCALATION_SECONDS,
      },
    });
    await prisma.projectRuntime.upsert({ where: { projectId }, create: { projectId }, update: {} });
    const codebaseId = randomUUID();
    await prisma.projectCodebase.create({
      data: {
        id: codebaseId,
        projectId,
        ownerId,
        slot: 'primary',
        canonicalRepoUrl: repoUrl,
        rootCommitSha: SHA('a'),
        upstreamRef: 'refs/heads/main',
        integrationRef: 'refs/heads/main',
        integrationRefSource: 'EXPLICIT',
        deliveryMode: options.deliveryMode ?? 'PLATFORM',
        refAuthority: 'REMOTE',
      },
    });
    await prisma.projectLandingPolicy.create({
      data: {
        projectId,
        ownerId,
        policyText: 'Verify all staged tasks before landing to main.',
        authority: 'ASK_OWNER',
        policyRevision: 1,
        confirmedAt: (options.sealed ?? true) ? new Date() : null,
        confirmedByUserId: (options.sealed ?? true) ? ownerId : null,
        hardGuardrails: [],
      },
    });

    const taskId = randomUUID();
    const taskSha = SHA('1');
    await prisma.task.create({
      data: {
        id: taskId,
        ownerId,
        creatorType: CreatorType.USER,
        creatorId: ownerId,
        projectId,
        title: `Staged task ${label}`,
        acceptanceCriteria: 'Passes',
        completionCriterion: TaskCompletionCriterion.EXECUTABLE,
        acceptanceCommand: 'true',
        acceptanceExpectedExitCode: 0,
        status: 'DONE',
        deliveredSha: taskSha,
        deliveredBaseSha: SHA('a'),
        deliveredBranch: `orbit/task-${label}`,
      },
    });
    await prisma.projectIntegrationJob.create({
      data: {
        projectId,
        ownerId,
        codebaseId,
        taskId,
        kind: 'STAGE_TASK',
        generation: 1,
        serialKey: `stage:${taskId}`,
        targetRef: taskHoldingRef(taskId),
        upstreamRef: 'refs/heads/main',
        sourceRef: `refs/heads/orbit/task-${label}`,
        sourceSha: taskSha,
        landedSha: taskSha,
        testedTreeSha: SHA('5'),
        landedTreeSha: SHA('5'),
        state: 'LANDED',
        idempotencyKey: `ij:v1:STAGE_TASK:${taskId}:1`,
      },
    });

    return {
      ownerId,
      runnerId,
      workspaceId,
      projectId,
      codebaseId,
      coordinatorSessionId,
      taskId,
      taskSha,
      serialKey: `${repoUrl}#refs/heads/main`,
    };
  }

  type World = Awaited<ReturnType<typeof makeWorld>>;

  /** Deliver a real `LANDING_WORK_READY` wake via `LandingWorkReadyProducer`, and optionally mark its turn taken up. */
  async function deliverWake(
    w: World,
    options: { takenAt?: Date | null; turnStatus?: 'PENDING' | 'ANSWERED' } = {},
  ) {
    const outcomes = await producer.afterCommit([w.projectId]);
    assert.equal(outcomes.length, 1, 'expected one LANDING_WORK_READY delivery');
    assert.equal(outcomes[0]!.outcome, 'DELIVERED');
    const wake = await prisma.projectCoordinatorWake.findFirstOrThrow({
      where: { projectId: w.projectId, event: 'LANDING_WORK_READY', status: 'DELIVERED' },
      orderBy: [{ updatedAt: 'desc' }, { id: 'desc' }],
    });
    const clientTurnId = (wake.delivery as { clientTurnId: string }).clientTurnId;
    const takenAt = options.takenAt === undefined ? new Date() : options.takenAt;
    await prisma.conversationTurn.update({
      where: { sessionId_clientTurnId: { sessionId: w.coordinatorSessionId, clientTurnId } },
      data: {
        status: options.turnStatus ?? (takenAt ? 'ANSWERED' : 'PENDING'),
        deliveredAt: takenAt,
      },
    });
    const turn = await prisma.conversationTurn.findUniqueOrThrow({
      where: { sessionId_clientTurnId: { sessionId: w.coordinatorSessionId, clientTurnId } },
    });
    return { wakeId: wake.id, clientTurnId, takenAt: turn.deliveredAt };
  }

  async function seedCandidate(w: World, state = 'VERIFYING') {
    const candidateId = randomUUID();
    const landingId = randomUUID();
    await prisma.projectLanding.create({
      data: {
        id: landingId,
        ownerId: w.ownerId,
        projectId: w.projectId,
        codebaseId: w.codebaseId,
        subject: 'CANDIDATE',
        episode: episodeCounter++,
        sessionId: randomUUID(),
      },
    });
    await ensureLandingSession(db, landingId);
    await prisma.projectLandingCandidate.create({
      data: {
        id: candidateId,
        projectId: w.projectId,
        codebaseId: w.codebaseId,
        ownerId: w.ownerId,
        landingId,
        serialKey: w.serialKey,
        policyRevision: 1,
        upstreamRef: 'refs/heads/main',
        sourceTaskIds: [w.taskId],
        sourceCommits: [{ taskId: w.taskId, sha: w.taskSha, ref: taskHoldingRef(w.taskId) }],
        baseSha: SHA('a'),
        candidateCommitSha: SHA('c'),
        candidateTreeSha: SHA('d'),
        candidateRef: `refs/heads/orbit/candidate/${candidateId}`,
        state,
      },
    });
    return { candidateId, landingId };
  }

  const after = (takenAt: Date, windows: number, ms = 0) => new Date(
    takenAt.getTime() + windows * LIVENESS_WINDOW_MS + ms,
  );

  const remind = async (w: World, readAt: Date, sweeper: ProjectOrphanSweepService = sweep) => (
    await sweeper.sweepProject(w.ownerId, w.projectId, readAt)
  ).map((report) => report.orphanKey).filter((key) => key.startsWith(LANDING_WORK_READY_REMINDER_PREFIX));

  const reminderTurns = (w: World) => prisma.conversationTurn.findMany({
    where: {
      sessionId: w.coordinatorSessionId,
      content: { startsWith: '[Reminder ' },
    },
    select: { clientTurnId: true, content: true, kind: true },
    orderBy: { seq: 'asc' },
  });

  const reminderLedger = async (w: World) => (await prisma.projectOrphanNotice.findMany({
    where: { projectId: w.projectId, orphanKey: { startsWith: LANDING_WORK_READY_REMINDER_PREFIX } },
    orderBy: { createdAt: 'asc' },
  })).map((row) => ({
    orphanKey: row.orphanKey,
    kind: row.kind,
    recipient: row.recipient,
    taskId: row.taskId,
    sessionId: row.sessionId,
    clientTurnId: row.clientTurnId,
  }));

  async function assertNothingReachedOwner(w: World, readAt: Date) {
    assert.deepEqual(
      await readOwnerDecisionSignals(prisma, w.ownerId),
      [],
      'unacted LANDING_WORK_READY reminders must produce zero owner decision signals',
    );
    assert.deepEqual(
      await readOwnerCards(prisma, w.ownerId, readAt),
      [],
      'unacted LANDING_WORK_READY reminders must produce zero owner cards',
    );
    assert.equal(
      await prisma.projectOpenItem.count({ where: { projectId: w.projectId, assignee: 'OWNER', state: 'OPEN' } }),
      0,
      'unacted LANDING_WORK_READY reminders must create zero owner open items',
    );
    assert.deepEqual(
      pushed.filter((call) => JSON.stringify(call.args).includes(w.ownerId) || JSON.stringify(call.args).includes(w.projectId)),
      [],
      'unacted LANDING_WORK_READY reminders must emit zero owner push notifications',
    );
  }

  await t.test('1. sends initial reminder at coordinatorLivenessWindowSeconds and repeats at doubling intervals (1x, 2x, 4x) with zero owner escalation', async () => {
    const w = await makeWorld('doubling');
    pushed.length = 0;
    const { wakeId, takenAt } = await deliverWake(w);
    assert.ok(takenAt);

    // Inside the first window: nothing sent.
    assert.deepEqual(await remind(w, after(takenAt, 1, -1_000)), []);
    assert.deepEqual(await reminderTurns(w), []);
    assert.deepEqual(await reminderLedger(w), []);

    const steps = [{ windows: 1, n: 0 }, { windows: 2, n: 1 }, { windows: 4, n: 2 }];
    for (const [index, step] of steps.entries()) {
      const orphanKey = landingWorkReadyReminderKey(wakeId, step.n);
      assert.deepEqual(await remind(w, after(takenAt, step.windows, -1_000)), [], `reminder ${step.n + 1} fired early`);
      assert.deepEqual(await remind(w, after(takenAt, step.windows)), [orphanKey], `missing reminder at ${step.windows}x`);

      // Until the wait doubles, later sweeps and another replica write nothing more.
      assert.deepEqual(await remind(w, after(takenAt, step.windows, MINUTE)), []);
      assert.deepEqual(
        await remind(w, after(takenAt, step.windows * 2, -1_000), new ProjectOrphanSweepService(db, sessions, push, realtime)),
        [],
      );

      const turns = await reminderTurns(w);
      assert.equal(turns.length, index + 1);
      const turn = turns[index]!;
      const expectedClientTurnId = derivedUuid(`project-orphan:v1:${w.projectId}:${orphanKey}`);
      assert.deepEqual((await reminderLedger(w))[index], {
        orphanKey,
        kind: 'TASK_RUN',
        recipient: 'COORDINATOR',
        taskId: w.taskId,
        sessionId: w.coordinatorSessionId,
        clientTurnId: expectedClientTurnId,
      });
      assert.equal(turn.clientTurnId, expectedClientTurnId);
      assert.equal(turn.kind, 'message');
      const content = turn.content ?? '';
      assert.ok(content.startsWith(`[Reminder ${step.n + 1}: staged code work is still waiting for a landing candidate]`), content);
      assert.ok(content.includes(uuidToBase62(w.projectId)), content);
      assert.ok(content.includes(uuidToBase62(w.taskId)), content);
      assert.ok(content.includes(`Staged task doubling`), content);
      assert.ok(content.includes('landing_submit_candidate'), content);
      assert.ok(content.includes(takenAt.toISOString()), content);
      assert.ok(content.includes('no timer escalates this to the account owner'), content);

      await assertNothingReachedOwner(w, after(takenAt, step.windows));
    }
    assert.equal((await reminderLedger(w)).length, 3);
    await assertNothingReachedOwner(w, after(takenAt, 100));
  });

  await t.test('2. unread LANDING_WORK_READY turn (PENDING or drained unread ANSWERED) never sends a reminder', async () => {
    for (const turnStatus of ['PENDING', 'ANSWERED'] as const) {
      const w = await makeWorld(`unread-${turnStatus.toLowerCase()}`);
      pushed.length = 0;
      const { takenAt } = await deliverWake(w, { takenAt: null, turnStatus });
      assert.equal(takenAt, null);

      const farFuture = new Date(Date.now() + 100 * LIVENESS_WINDOW_MS);
      assert.deepEqual(await remind(w, farFuture), []);
      assert.deepEqual(await reminderTurns(w), []);
      assert.deepEqual(await reminderLedger(w), []);
      await assertNothingReachedOwner(w, farFuture);
    }
  });

  await t.test('3. stops immediately once a live candidate covers the staged work or project is no longer OPEN', async () => {
    // 3a. Covered by a live candidate before first reminder.
    const coveredEarly = await makeWorld('covered-early');
    const early = await deliverWake(coveredEarly);
    await seedCandidate(coveredEarly, 'VERIFYING');
    for (const windows of [1, 2, 4]) {
      assert.deepEqual(await remind(coveredEarly, after(early.takenAt!, windows)), []);
    }
    assert.deepEqual(await reminderTurns(coveredEarly), []);
    await assertNothingReachedOwner(coveredEarly, after(early.takenAt!, 4));

    // 3b. Covered by a live candidate after the first reminder stops subsequent doubling reminders.
    const coveredLate = await makeWorld('covered-late');
    const late = await deliverWake(coveredLate);
    assert.deepEqual(
      await remind(coveredLate, after(late.takenAt!, 1)),
      [landingWorkReadyReminderKey(late.wakeId, 0)],
    );
    await seedCandidate(coveredLate, 'PREPARING');
    for (const windows of [2, 4, 8]) {
      assert.deepEqual(await remind(coveredLate, after(late.takenAt!, windows)), []);
    }
    assert.equal((await reminderTurns(coveredLate)).length, 1);
    await assertNothingReachedOwner(coveredLate, after(late.takenAt!, 8));

    // 3c. Project no longer OPEN (DONE / CANCELLED) stops reminders immediately.
    for (const status of [ProjectStatus.DONE, ProjectStatus.CANCELLED] as const) {
      const closed = await makeWorld(`closed-${status.toLowerCase()}`);
      const delivered = await deliverWake(closed);
      assert.deepEqual(
        await remind(closed, after(delivered.takenAt!, 1)),
        [landingWorkReadyReminderKey(delivered.wakeId, 0)],
      );
      await prisma.project.update({
        where: { id: closed.projectId },
        data: status === ProjectStatus.DONE
          ? { status, doneBy: 'OWNER', doneAt: new Date() }
          : { status },
      });
      for (const windows of [2, 4, 8]) {
        assert.deepEqual(await remind(closed, after(delivered.takenAt!, windows)), []);
      }
      assert.equal((await reminderTurns(closed)).length, 1);
      await assertNothingReachedOwner(closed, after(delivered.takenAt!, 8));
    }
  });

  await t.test('4. holds reminders while coordinator is paused (down/retry) or over (ended/cancelled) with zero owner escalation', async () => {
    for (const state of ['down', 'retry'] as const) {
      const w = await makeWorld(`paused-${state}`);
      pushed.length = 0;
      const { wakeId, takenAt } = await deliverWake(w);
      await prisma.session.update({
        where: { id: w.coordinatorSessionId },
        data: coordinatorColumns(state),
      });
      const turnsBefore = await prisma.conversationTurn.count({ where: { sessionId: w.coordinatorSessionId } });

      for (const windows of [1, 2, 5]) {
        assert.deepEqual(await remind(w, after(takenAt!, windows)), [], `reminded while ${state} at ${windows}x`);
      }
      assert.equal(await prisma.conversationTurn.count({ where: { sessionId: w.coordinatorSessionId } }), turnsBefore);
      assert.deepEqual(await reminderLedger(w), []);
      assert.equal((await prisma.project.findUniqueOrThrow({ where: { id: w.projectId } })).pausedAt, null);
      await assertNothingReachedOwner(w, after(takenAt!, 5));

      // Back live at 5x: emits only the single latest due reminder (n = 2 for 4x), not a burst of 0, 1, 2.
      await prisma.session.update({
        where: { id: w.coordinatorSessionId },
        data: coordinatorColumns('live'),
      });
      assert.deepEqual(
        await remind(w, after(takenAt!, 5)),
        [landingWorkReadyReminderKey(wakeId, 2)],
      );
      assert.equal((await reminderTurns(w)).length, 1);
      assert.equal((await reminderLedger(w)).length, 1);
      await assertNothingReachedOwner(w, after(takenAt!, 5));
    }

    for (const state of ['ended', 'cancelled'] as const) {
      const w = await makeWorld(`over-${state}`);
      pushed.length = 0;
      const { takenAt } = await deliverWake(w);
      await prisma.session.update({
        where: { id: w.coordinatorSessionId },
        data: coordinatorColumns(state),
      });
      const turnsBefore = await prisma.conversationTurn.count({ where: { sessionId: w.coordinatorSessionId } });

      for (const windows of [1, 2, 4, 8]) {
        assert.deepEqual(await remind(w, after(takenAt!, windows)), [], `reminded while ${state} at ${windows}x`);
      }
      assert.equal(await prisma.conversationTurn.count({ where: { sessionId: w.coordinatorSessionId } }), turnsBefore);
      assert.deepEqual(await reminderLedger(w), []);
      // Ended coordinator on unacted LANDING_WORK_READY must NOT pause project or escalate to owner.
      assert.equal((await prisma.project.findUniqueOrThrow({ where: { id: w.projectId } })).pausedAt, null);
      await assertNothingReachedOwner(w, after(takenAt!, 8));
    }
  });

  await t.test('5. cut-off sweep between turn write and ledger insert replays idempotently without duplicate turn', async () => {
    const w = await makeWorld('cutoff');
    const { wakeId, takenAt } = await deliverWake(w);
    const orphanKey = landingWorkReadyReminderKey(wakeId, 0);

    const cutOffDb = new Proxy(prisma, {
      get: (target, property) => (property !== 'projectOrphanNotice'
        ? Reflect.get(target, property)
        : new Proxy(target.projectOrphanNotice, {
          get: (model, method) => (method === 'createMany'
            ? () => Promise.reject(new Error('replica died before ledger insert'))
            : Reflect.get(model, method)),
        })),
    }) as unknown as PrismaService;

    await assert.rejects(
      remind(w, after(takenAt!, 1), new ProjectOrphanSweepService(cutOffDb, sessions, push, realtime)),
      /replica died before ledger insert/,
    );
    const [written, ...extra] = await reminderTurns(w);
    assert.deepEqual(extra, []);
    assert.equal(written!.clientTurnId, derivedUuid(`project-orphan:v1:${w.projectId}:${orphanKey}`));
    assert.deepEqual(await reminderLedger(w), []);

    // Next pass replays the exact same clientTurnId and writes the ledger row without a second message.
    assert.deepEqual(await remind(w, after(takenAt!, 1, MINUTE)), [orphanKey]);
    assert.deepEqual(await reminderTurns(w), [written]);
    assert.equal((await reminderLedger(w)).length, 1);
    assert.deepEqual(await remind(w, after(takenAt!, 1, 2 * MINUTE)), []);
  });

  await t.test('6. skips unsealed policy and AGENT_PUSH delivery mode', async () => {
    for (const [label, opts] of [
      ['unsealed', { sealed: false }],
      ['agent-push', { deliveryMode: 'AGENT_PUSH' as const }],
    ] as const) {
      const w = await makeWorld(label, opts);
      // Seed a DELIVERED LANDING_WORK_READY wake directly to prove the sweep's own gate filters it out.
      const clientTurnId = derivedUuid(`test-lwr-${w.projectId}`);
      await prisma.conversationTurn.create({
        data: {
          sessionId: w.coordinatorSessionId,
          seq: 2,
          clientTurnId,
          kind: 'message',
          content: 'LANDING_WORK_READY',
          status: 'ANSWERED',
          deliveredAt: new Date(Date.now() - 10 * LIVENESS_WINDOW_MS),
        },
      });
      await prisma.projectCoordinatorWake.create({
        data: {
          id: randomUUID(),
          projectId: w.projectId,
          event: 'LANDING_WORK_READY',
          subjectType: 'PROJECT',
          subjectId: w.projectId,
          subjectVersion: SHA('f'),
          idempotencyKey: `cw:v1:LANDING_WORK_READY:PROJECT:${w.projectId}:${SHA('f')}`,
          status: 'DELIVERED',
          sessionId: w.coordinatorSessionId,
          delivery: { clientTurnId },
        },
      });

      assert.deepEqual(await remind(w, new Date()), []);
      assert.deepEqual(await reminderTurns(w), []);
      assert.deepEqual(await reminderLedger(w), []);
      await assertNothingReachedOwner(w, new Date());
    }
  });

  await t.test('7. sweep() discovers all-DONE sealed-policy projects and resets cleanly for a new LANDING_WORK_READY episode', async () => {
    const w = await makeWorld('sweep-all-done');
    pushed.length = 0;
    const first = await deliverWake(w);
    const firstKey = landingWorkReadyReminderKey(first.wakeId, 0);

    // Project has zero unfinished tasks and zero open items: sweep() must still discover and remind it.
    const reports = await sweep.sweep(after(first.takenAt!, 1));
    assert.deepEqual(
      reports.filter((r) => r.projectId === w.projectId).map((r) => r.orphanKey),
      [firstKey],
    );

    // A candidate is submitted then cancelled with no replacement, opening a new LANDING_WORK_READY episode.
    await seedCandidate(w, 'CANCELLED');
    const second = await deliverWake(w, { takenAt: after(first.takenAt!, 1, 2 * MINUTE) });
    assert.notEqual(second.wakeId, first.wakeId);

    // Inside the new episode's first window (even though > 2x since first wake): no reminder yet.
    assert.deepEqual(await remind(w, after(second.takenAt!, 1, -1_000)), []);
    // At 1x after the new episode's pickup: reminder 1 for the new episode fires cleanly.
    const secondKey = landingWorkReadyReminderKey(second.wakeId, 0);
    assert.deepEqual(await remind(w, after(second.takenAt!, 1)), [secondKey]);
    assert.equal((await reminderTurns(w)).length, 2);
    await assertNothingReachedOwner(w, after(second.takenAt!, 1));
  });
});
