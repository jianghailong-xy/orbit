/**
 * End-to-end replay of the 2026-12-20/21 sealed-policy incident on a single `ASK_OWNER`
 * project-branch project with 6 staged tasks and 5 satisfied criteria.
 *
 * Asserts in order:
 *   1. `integration_request_promotion` is refused with 409
 *      `INTEGRATION_REQUEST_PROMOTION_SEALED_POLICY` and writes 0 request rows (and 0 promotions).
 *   2. `LANDING_WORK_READY` is delivered naming `landing_submit_candidate` and all 6 staged tasks.
 *   3. No `PROJECT_TASKS_SETTLED` looks-finished delivery occurs and no `RECORD_AS_DONE` signal or
 *      push card appears even after `exceptionEscalationSeconds`.
 *   4. Agent-requested `session_merge` into `main` (from both the coordinator session and a task
 *      session) and agent-recorded upstream `MERGED` `merge_receipt` are refused.
 *   5. Reopening the project as owner and cancelling a submitted candidate both re-wake
 *      `LANDING_WORK_READY` without opening a looks-finished wake or `RECORD_AS_DONE` card.
 *   6. Submitting a candidate via `landing_submit_candidate` progresses through Policy Gate
 *      (Turn 1 plan -> Stage 0 shell step -> Turn 2 PASS verdict) to `AWAITING_OWNER`, owner
 *      approves, `LAND_CANDIDATE` (`land_tree`) lands it onto `main` writing all 6 M9 receipts,
 *      and `readDerivedProjectDone` derives the project `DONE`.
 *
 *   bash scripts/run-pg-spec.sh src/apiserver/src/projects/sealed-policy-incident-replay.pg.spec.ts
 */
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { test } from 'node:test';

import { ConflictException, HttpException, Logger } from '@nestjs/common';
import {
  CreatorType,
  ProjectStatus,
  RunnerStatus,
  SessionDispatchOrigin,
  type PrismaClient,
} from '@prisma/client';
import {
  AgentProvider,
  ProjectStatus as SharedProjectStatus,
  toUuid,
  uuidToBase62,
} from '@orbit/shared';
import { Client } from 'pg';

import type { AuthCredential } from '../common/current-user.decorator';
import { hashPassword } from '../common/crypto.util';
import { prismaClientFor } from '../prisma/prisma-client';
import type { PrismaService } from '../prisma/prisma.service';
import { readOwnerCards } from '../push/owner-cards';
import type { PushService } from '../push/push.service';
import type { QueueService } from '../queue/queue.service';
import type { RealtimeService } from '../realtime/realtime.service';
import { deliverIntegrationAftermath } from '../runner-api/integration-aftermath';
import {
  applyIntegrationJobResult,
  dispatchIntegrationJobs,
} from '../runner-api/integration-job-relay';
import { RunnerProjectsController } from '../runner-api/runner-projects.controller';
import { MergeReceiptService } from '../sessions/merge-receipt.service';
import { SessionsService } from '../sessions/sessions.service';
import { TasksService } from '../tasks/tasks.service';
import { reconcileMachineFromWorkspace } from '../workspaces/workspace-machine';
import { CompletionInputRouter } from './completion-input-router.service';
import { CoordinatorConvergenceService } from './coordinator-convergence.service';
import { CoordinatorDeliveryService } from './coordinator-delivery.service';
import { CoordinatorJudgmentService } from './coordinator-judgment.service';
import {
  assertCoordinatorPgUrlIsIsolated,
  verifyCoordinatorPgIdentity,
} from './coordinator-pg-test-safety';
import { CoordinatorWakeService } from './coordinator-wake.service';
import { CriterionReadyProducer } from './criterion-ready.producer';
import { CriterionUnlandedProducer } from './criterion-unlanded.producer';
import { LandingCandidateCoordinatorProducer } from './landing-candidate-coordinator.producer';
import { LandingCandidateService } from './landing-candidate.service';
import { LandingVerifierService } from './landing-verifier.service';
import { LandingWorkReadyProducer } from './landing-work-ready.producer';
import { readOwnerDecisionSignals } from './owner-decision-signal';
import { PolicyGateService } from './policy-gate.service';
import { criterionKeyOf } from './project-acceptance';
import { ProjectAcceptanceService } from './project-acceptance.service';
import { branchName } from './project-criterion-landing';
import { readDerivedProjectDone } from './project-done-derived';
import { enqueueForDoneTask } from './project-integration-job';
import { configureProjectIntegration } from './project-integration-line';
import { projectsToRecordAsDone, readProjectFinish } from './project-looks-finished';
import { ProjectMergedProducer } from './project-merged.producer';
import { ProjectOpenItemService } from './project-open-item.service';
import { ProjectPromotionService } from './project-promotion.service';
import { ProjectTasksSettledProducer } from './project-tasks-settled.producer';
import { ProjectsService } from './projects.service';
import { TaskExceptionInputProducer } from './task-exception-input.producer';
import { WakeDispositionService } from './wake-disposition.service';

const URL = process.env.COORDINATOR_PG_URL;
const skip = !URL;
const RUN = randomUUID().slice(0, 8);
const SHA = (ch: string) => ch.repeat(40);
const RUNNER_CAPS = ['integration-job/v1', 'integration-progress/v2'];
const LOGIN = { kind: 'LOGIN' } as unknown as AuthCredential;
const METHOD = 'A person reads it and verifies it on main';

const CRITERIA_TEXTS = [
  'Sealed policy refuses v1 promotion requests',
  'Coordinator receives LANDING_WORK_READY naming landing_submit_candidate',
  'LANDING_OWED suppresses looks-finished and RECORD_AS_DONE escalation',
  'Direct agent merges and upstream MERGED receipts are refused',
  'Reopen and cancel re-wake landing until Policy Gate approves and lands',
] as const;

const TASK_TITLES = [
  'Refuse promotion requests on sealed policy',
  'Emit LANDING_WORK_READY wake',
  'Classify uncovered staged work as LANDING_OWED',
  'Refuse direct agent session_merge into main',
  'Refuse agent upstream MERGED receipt',
  'Re-wake landing and land through Policy Gate',
] as const;

/** Task index -> criterion ordinal index (tasks 5 and 6 share criterion 5). */
const TASK_CRITERION_INDEX = [0, 1, 2, 3, 4, 4] as const;

test('Sealed ASK_OWNER project-branch incident replay end-to-end (6 staged tasks, 5 criteria)', {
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
  const logger = new Logger('SealedPolicyIncidentReplaySpec');

  t.after(async () => {
    await prisma.$disconnect().catch(() => undefined);
    await sql.end().catch(() => undefined);
  });

  // ── Service wiring (direct construction; no @nestjs/testing in repo) ─────────────────────────
  const queue = { notifySessionQueued: () => undefined } as unknown as QueueService;
  const push = new Proxy({}, { get: () => async () => undefined }) as unknown as PushService;
  const realtime = new Proxy({}, { get: () => () => undefined }) as unknown as RealtimeService;
  const sessions = new SessionsService(db, queue, realtime);
  const wakes = new CoordinatorWakeService(db);
  const convergence = new CoordinatorConvergenceService(db);
  const judgments = new CoordinatorJudgmentService(db, wakes, sessions);
  const deliveries = new CoordinatorDeliveryService(db, wakes, sessions);
  const settledProducer = new ProjectTasksSettledProducer(db, judgments, convergence, deliveries);
  const exceptionsProducer = new TaskExceptionInputProducer(db, convergence);
  const criterionReadyProducer = new CriterionReadyProducer(db, convergence);
  const criterionUnlandedProducer = new CriterionUnlandedProducer(db, convergence);
  const wakeDisposition = new WakeDispositionService(db, judgments, deliveries);
  const mergedProducer = new ProjectMergedProducer(db, convergence, deliveries);
  const landingWorkReadyProducer = new LandingWorkReadyProducer(db, convergence, deliveries);
  const router = new CompletionInputRouter(
    wakes,
    settledProducer,
    exceptionsProducer,
    criterionReadyProducer,
    wakeDisposition,
    criterionUnlandedProducer,
    undefined,
    undefined,
    undefined,
    undefined,
    undefined,
    undefined,
    mergedProducer,
    landingWorkReadyProducer,
  );
  const openItems = new ProjectOpenItemService(db, sessions);
  const acceptance = new ProjectAcceptanceService(db, sessions);
  const projects = new ProjectsService(
    db,
    acceptance,
    sessions,
    realtime,
    openItems,
    convergence,
    undefined,
    push,
    router,
  );
  const tasks = new TasksService(db, sessions, realtime, undefined, router, undefined, openItems);
  const mergeReceipts = new MergeReceiptService(db, router);
  const promotions = new ProjectPromotionService(db);
  const verifiers = new LandingVerifierService(db, sessions);
  const policyGate = new PolicyGateService(db, verifiers, sessions, openItems, realtime, push);
  const declinedProducer = new LandingCandidateCoordinatorProducer(db, convergence, deliveries);
  const candidates = new LandingCandidateService(
    db,
    policyGate,
    verifiers,
    sessions,
    openItems,
    realtime,
    undefined,
    push,
    mergedProducer,
    undefined,
    declinedProducer,
    router,
  );
  const runnerProjects = new RunnerProjectsController(
    projects,
    acceptance,
    {} as never,
    {} as never,
    openItems,
    undefined,
    undefined,
    promotions,
    undefined,
    undefined,
    policyGate,
    candidates,
  );

  // ── Fixture: sealed ASK_OWNER project-branch project, 5 criteria, 6 staged tasks ─────────────
  const baseSha = SHA('0');
  const ownerId = randomUUID();
  const runnerId = randomUUID();
  const workspaceId = randomUUID();
  const projectId = randomUUID();
  const coordinatorSessionId = randomUUID();
  const repoUrl = `https://github.com/acme/sealed-incident-replay-${RUN}`;

  await prisma.user.create({
    data: {
      id: ownerId,
      email: `incident-replay-${RUN}@test.invalid`,
      name: 'Incident Replay Owner',
      passwordHash: hashPassword('pw'),
    },
  });
  await prisma.runner.create({
    data: {
      id: runnerId,
      ownerId,
      name: `incident-replay-runner-${RUN}`,
      tokenHash: `hash-${runnerId}`,
      status: RunnerStatus.ONLINE,
      capabilities: RUNNER_CAPS,
      capabilitiesReportedAt: new Date(),
      lastHeartbeatAt: new Date(),
    },
  });
  await prisma.workspace.create({
    data: {
      id: workspaceId,
      ownerId,
      runnerId,
      name: `incident-replay-ws-${RUN}`,
      workDir: `/tmp/incident-replay-${RUN}`,
      repoUrl,
      enabled: true,
    },
  });
  await reconcileMachineFromWorkspace(prisma, workspaceId);

  await prisma.session.create({
    data: {
      id: coordinatorSessionId,
      ownerId,
      creatorId: ownerId,
      workspaceId,
      assignedRunnerId: runnerId,
      title: 'Coordinator: incident replay',
      prompt: 'Coordinate sealed incident replay project',
      provider: AgentProvider.CODEX,
      engine: AgentProvider.CODEX,
      model: 'gpt-5-codex',
      turnState: null,
      dispatchOrigin: SessionDispatchOrigin.USER,
      openedBy: 'COORDINATOR',
      titleManagedByProject: true,
      numTurns: 1,
      startedAt: new Date(),
      runtimeSessionId: `runtime-${coordinatorSessionId}`,
      isolationStatus: 'worktree',
      branch: 'orbit/coordinator-incident',
      baseSha,
    },
  });
  await prisma.conversationTurn.create({
    data: {
      sessionId: coordinatorSessionId,
      seq: 1,
      clientTurnId: SessionsService.initialTurnClientId(coordinatorSessionId),
      kind: 'message',
      content: 'Coordinate sealed incident replay project',
      status: 'ANSWERED',
    },
  });

  await prisma.project.create({
    data: {
      id: projectId,
      ownerId,
      title: 'Sealed incident replay',
      goal: 'Replay the 2026-12-20/21 sealed ASK_OWNER project-branch incident end to end',
      status: ProjectStatus.OPEN,
      coordinatorWorkspaceId: workspaceId,
      coordinatorSessionId,
      exceptionEscalationSeconds: 3600,
    },
  });
  await prisma.projectRuntime.upsert({ where: { projectId }, create: { projectId }, update: {} });

  await prisma.$transaction((tx) => configureProjectIntegration(tx, {
    ownerId,
    projectId,
    settings: { line: 'PROJECT_BRANCH' },
  }));
  await prisma.projectCodebase.updateMany({
    where: { projectId, slot: 'primary' },
    data: {
      rootCommitSha: baseSha,
      integrationStartedAt: new Date(Date.now() - 60_000),
      refAuthority: 'REMOTE',
      deliveryMode: 'PLATFORM',
    },
  });
  const codebase = await prisma.projectCodebase.findFirstOrThrow({
    where: { projectId, slot: 'primary' },
    select: { id: true, canonicalRepoUrl: true, integrationRef: true, upstreamRef: true },
  });
  assert.ok(
    codebase.integrationRef.startsWith('refs/heads/project/'),
    `expected project-branch integrationRef, got ${codebase.integrationRef}`,
  );
  assert.equal(codebase.upstreamRef, 'refs/heads/main');
  const integrationBranchShort = branchName(codebase.integrationRef);

  await prisma.projectLandingPolicy.create({
    data: {
      projectId,
      ownerId,
      authority: 'ASK_OWNER',
      policyText: 'Verify all staged tasks and require owner approval before landing to main.',
      hardGuardrails: [],
      policyRevision: 1,
      confirmedAt: new Date(),
      confirmedByUserId: ownerId,
    },
  });

  await projects.update(ownerId, projectId, {
    acceptanceCriteriaItems: CRITERIA_TEXTS.map((text) => ({ text, verificationMethod: METHOD })),
  } as never);
  const standing = await acceptance.standardSetConfirmation(ownerId, projectId);
  await acceptance.confirmStandardSet(ownerId, projectId, {
    criteriaDigest: standing.currentVersion.digest,
  });
  const definitions = await prisma.projectAcceptanceCriterionDefinition.findMany({
    where: { projectId },
    orderBy: { ordinal: 'asc' },
    select: { id: true },
  });
  assert.equal(definitions.length, 5);
  const criterionKeys = definitions.map((def) => criterionKeyOf(def.id));

  const taskIds: string[] = [];
  const taskWorkSessionIds: string[] = [];
  const taskShas: string[] = [];
  const stagedShas: string[] = [];

  // Create all 6 tasks first so settling tasks 1..5 does not prematurely settle the project.
  for (let i = 0; i < 6; i += 1) {
    const created = await tasks.create(ownerId, {
      title: TASK_TITLES[i]!,
      projectId,
      criterionKey: criterionKeys[TASK_CRITERION_INDEX[i]!]!,
      completionCriterion: 'EXECUTABLE',
      acceptanceCommand: 'true',
      acceptanceExpectedExitCode: 0,
      autoRunWhenReady: false,
    } as never);
    taskIds.push(created.id);
  }

  for (let i = 0; i < 6; i += 1) {
    const idx = i + 1;
    const taskId = taskIds[i]!;
    const taskSha = SHA(idx.toString(16));
    const stagedSha = (idx + 6).toString(16).repeat(40);
    const treeSha = `a${idx}`.repeat(20);
    const branch = `orbit/incident-task-${idx}`;

    const workSessionId = randomUUID();
    await prisma.session.create({
      data: {
        id: workSessionId,
        ownerId,
        creatorId: ownerId,
        taskId,
        workspaceId,
        assignedRunnerId: runnerId,
        title: `Run task ${idx}`,
        prompt: `Implement task ${idx}`,
        provider: AgentProvider.CODEX,
        engine: AgentProvider.CODEX,
        model: 'gpt-5-codex',
        turnState: null,
        dispatchOrigin: SessionDispatchOrigin.USER,
        startsTaskWork: true,
        startedAt: new Date(),
        finishedAt: new Date(),
        isolationStatus: 'worktree',
        branch,
        baseSha,
      },
    });

    const settled = await prisma.$executeRaw`
      UPDATE "task" SET "status" = 'DONE'
       WHERE "id" = ${taskId}::uuid
         AND "status" IN ('OPEN', 'IN_PROGRESS')
         AND "completion_criterion" = 'EXECUTABLE'
         AND "acceptance_command" = 'true'
         AND "acceptance_expected_exit_code" = 0`;
    assert.equal(settled, 1, `task ${idx} must reach DONE through the EXECUTABLE fence`);

    await prisma.task.update({
      where: { id: taskId },
      data: {
        deliveredSha: taskSha,
        deliveredBaseSha: baseSha,
        deliveredBranch: branch,
        deliveredSessionId: workSessionId,
        deliveredAt: new Date(),
      },
    });

    // Stage tasks 1..5 directly on the project branch; task 6 runs through the real enqueue/claim/result flow.
    if (idx <= 5) {
      await prisma.projectIntegrationJob.create({
        data: {
          projectId,
          ownerId,
          codebaseId: codebase.id,
          taskId,
          sessionId: workSessionId,
          kind: 'STAGE_TASK',
          generation: 1,
          serialKey: `stage:${taskId}`,
          targetRef: codebase.integrationRef,
          upstreamRef: codebase.upstreamRef,
          sourceRef: `refs/heads/${branch}`,
          sourceSha: taskSha,
          upstreamSha: baseSha,
          testedSha: stagedSha,
          testedTreeSha: treeSha,
          landedSha: stagedSha,
          landedTreeSha: treeSha,
          state: 'LANDED',
          finishedAt: new Date(),
          idempotencyKey: `ij:v1:STAGE_TASK:${taskId}:1`,
        },
      });
      await mergeReceipts.record(
        ownerId,
        workSessionId,
        {
          result: 'MERGED',
          sourceBranch: branch,
          sourceSha: taskSha,
          targetBranch: integrationBranchShort,
          targetShaBefore: i === 0 ? baseSha : stagedShas[i - 1]!,
          targetShaAfter: stagedSha,
        },
        'RUNNER',
      );
    }

    taskWorkSessionIds.push(workSessionId);
    taskShas.push(taskSha);
    stagedShas.push(stagedSha);
  }

  // Task 6 goes through real enqueueForDoneTask -> dispatchIntegrationJobs -> applyIntegrationJobResult.
  const queued6 = await prisma.$transaction((tx) => enqueueForDoneTask(tx, ownerId, taskIds[5]!));
  assert.equal(queued6.enqueued, true, 'task 6 must enqueue a staging job');
  if (!queued6.enqueued) throw new Error('expected STAGE_TASK enqueue for task 6');
  assert.equal(queued6.kind, 'STAGE_TASK');

  const claimedStage6 = await dispatchIntegrationJobs(db, {
    runnerId,
    leaseOwner: 'incident-stage6-lease',
    draining: false,
    capabilities: RUNNER_CAPS,
  });
  const stage6Cmd = claimedStage6.find((cmd) => cmd.jobId === queued6.jobId);
  assert.ok(stage6Cmd, 'runner must claim STAGE_TASK for task 6');
  assert.equal(stage6Cmd.kind, 'STAGE_TASK');
  assert.equal(stage6Cmd.targetRef, codebase.integrationRef);
  assert.deepEqual(stage6Cmd.checks, [], 'STAGE_TASK must be check-free');

  const applied6 = await applyIntegrationJobResult(db, {
    jobId: stage6Cmd.jobId,
    runnerId,
    ownerId,
    body: {
      claimGeneration: stage6Cmd.claimGeneration,
      leaseOwner: 'incident-stage6-lease',
      state: 'LANDED',
      phase: 'VERIFY',
      sourceSha: taskShas[5]!,
      targetShaBefore: stagedShas[4]!,
      upstreamSha: baseSha,
      testedSha: stagedShas[5]!,
      testedTreeSha: 'a6'.repeat(20),
      landedSha: stagedShas[5]!,
      landedTreeSha: 'a6'.repeat(20),
    },
  });
  assert.equal(applied6.answer.accepted, true);
  assert.equal(applied6.after?.stagedProjectId, projectId);

  const baselineDerived = await readDerivedProjectDone(db, ownerId, projectId);
  assert.equal(baselineDerived.done, false);
  assert.deepEqual(baselineDerived.withheld, ['CRITERION_UNLANDED']);
  assert.equal(baselineDerived.counts.criteria, 5);
  assert.equal(baselineDerived.counts.met, 5);
  assert.equal(baselineDerived.counts.landed, 0);
  assert.equal(baselineDerived.counts.byReason.ON_PROJECT_BRANCH, 5);

  const landingWorkReadyWakes = () =>
    prisma.projectCoordinatorWake.findMany({
      where: { projectId, event: 'LANDING_WORK_READY' },
      orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
    });

  const farFuture = new Date(Date.now() + 86_400_000);

  // ── 1. integration_request_promotion refused with 409 and 0 rows ─────────────────────────────
  await t.test('1. integration_request_promotion is refused with 409 INTEGRATION_REQUEST_PROMOTION_SEALED_POLICY and writes 0 rows', async () => {
    await assert.rejects(
      () =>
        runnerProjects.requestPromotion(
          { ownerId } as never,
          coordinatorSessionId,
          projectId,
          { reason: 'Promote staged project branch to main' },
        ),
      (error: unknown) => {
        assert.ok(error instanceof HttpException, `expected HttpException, got ${String(error)}`);
        assert.equal(error.getStatus(), 409);
        const body = error.getResponse() as { code?: string; message?: string };
        assert.equal(body.code, 'INTEGRATION_REQUEST_PROMOTION_SEALED_POLICY');
        assert.match(body.message ?? '', /landing_submit_candidate/);
        return true;
      },
    );
    assert.equal(await prisma.projectPromotionRequest.count({ where: { projectId } }), 0);
    assert.equal(await prisma.projectPromotion.count({ where: { projectId } }), 0);
  });

  // ── 2. LANDING_WORK_READY delivered naming landing_submit_candidate ──────────────────────────
  await t.test('2. LANDING_WORK_READY is delivered naming landing_submit_candidate and all 6 staged tasks', async () => {
    await deliverIntegrationAftermath(
      {
        prisma: db,
        logger,
        promotions,
        mergeReceipts,
        openItems,
        landingCandidates: candidates,
        tasks,
        landingWorkReady: landingWorkReadyProducer,
      },
      applied6.after,
      applied6.answer.openItemId,
    );

    const wakesList = await landingWorkReadyWakes();
    assert.equal(wakesList.length, 1, 'expected exactly one LANDING_WORK_READY wake');
    const wake = wakesList[0]!;
    assert.equal(wake.status, 'DELIVERED');
    assert.equal((wake.detail as { taskCount?: number } | null)?.taskCount, 6);

    const turnKey = (wake.delivery as { clientTurnId?: string } | null)?.clientTurnId;
    assert.ok(turnKey, 'LANDING_WORK_READY wake must record a clientTurnId');
    const turn = await prisma.conversationTurn.findUniqueOrThrow({
      where: { sessionId_clientTurnId: { sessionId: coordinatorSessionId, clientTurnId: turnKey } },
    });
    assert.ok(typeof turn.content === 'string', 'LANDING_WORK_READY turn must have content');
    assert.match(turn.content, /landing_submit_candidate/);
    for (const taskId of taskIds) {
      assert.ok(
        turn.content.includes(uuidToBase62(taskId)),
        `LANDING_WORK_READY turn must name staged task ${uuidToBase62(taskId)}`,
      );
    }

    const unlandedWakes = await prisma.projectCoordinatorWake.findMany({
      where: { projectId, event: 'CRITERION_UNLANDED' },
    });
    for (const unlanded of unlandedWakes) {
      assert.notEqual(
        unlanded.status,
        'DELIVERED',
        'CRITERION_UNLANDED must not be delivered on a sealed project with staged tasks',
      );
    }
  });

  // ── 3. No PROJECT_TASKS_SETTLED looks-finished or RECORD_AS_DONE after escalation window ─────
  await t.test('3. no PROJECT_TASKS_SETTLED looks-finished delivery and no RECORD_AS_DONE signal/push after exceptionEscalationSeconds', async () => {
    assert.deepEqual(await readProjectFinish(db, projectId), { state: 'LANDING_OWED' });
    assert.deepEqual(
      await settledProducer.afterCommit([projectId]),
      [{ projectId, outcome: 'LANDING_OWED' }],
    );
    assert.equal(
      await prisma.projectCoordinatorWake.count({ where: { projectId, event: 'PROJECT_TASKS_SETTLED' } }),
      0,
      'no PROJECT_TASKS_SETTLED wake may be recorded while LANDING_OWED holds',
    );
    assert.equal(
      await prisma.conversationTurn.count({
        where: { sessionId: coordinatorSessionId, content: { contains: 'looks finished' } },
      }),
      0,
      'no looks-finished message may be queued to the coordinator',
    );
    assert.equal(
      await prisma.session.count({
        where: { ownerId, dispatchOrigin: SessionDispatchOrigin.PROJECT_COORDINATOR },
      }),
      0,
      'no one-shot judgment session may open while LANDING_OWED holds',
    );

    // Advance the delivered LANDING_WORK_READY turn past exceptionEscalationSeconds.
    const [wake] = await landingWorkReadyWakes();
    const turnKey = (wake!.delivery as { clientTurnId: string }).clientTurnId;
    await prisma.conversationTurn.update({
      where: { sessionId_clientTurnId: { sessionId: coordinatorSessionId, clientTurnId: turnKey } },
      data: { deliveredAt: new Date(Date.now() - 10_000_000), status: 'ANSWERED' },
    });
    await prisma.session.update({
      where: { id: coordinatorSessionId },
      data: { turnState: null },
    });

    assert.equal(
      (await projectsToRecordAsDone(db, ownerId, [projectId], farFuture)).size,
      0,
      'projectsToRecordAsDone must emit nothing for LANDING_OWED past escalation window',
    );
    assert.equal(
      (await readOwnerDecisionSignals(prisma, ownerId)).some((signal) => signal.kind === 'RECORD_AS_DONE'),
      false,
      'readOwnerDecisionSignals must emit no RECORD_AS_DONE',
    );
    assert.equal(
      (await readOwnerCards(db, ownerId, farFuture))
        .some((card) => card.projectId === projectId && card.kind === 'RECORD_AS_DONE'),
      false,
      'readOwnerCards must emit no RECORD_AS_DONE push card',
    );
  });

  // ── 4. Agent session_merge into main and agent upstream MERGED merge_receipt are refused ─────
  await t.test('4. agent-requested session_merge into main and agent-recorded upstream MERGED merge_receipt are refused', async () => {
    const assertPolicyConflict = (expectedCode: string) => (err: unknown) => {
      assert.ok(err instanceof ConflictException, `expected ConflictException, got ${String(err)}`);
      const resp = err.getResponse() as { code?: string; message?: string };
      assert.equal(resp.code, expectedCode);
      assert.match(resp.message ?? '', /landing_submit_candidate/);
      return true;
    };

    await assert.rejects(
      () => sessions.mergeToMain(ownerId, coordinatorSessionId, 'main', undefined, { requestedBy: 'AGENT' }),
      assertPolicyConflict('MERGE_REFUSED_LANDING_POLICY'),
    );
    await assert.rejects(
      () => sessions.mergeToMain(ownerId, taskWorkSessionIds[0]!, 'main', undefined, { requestedBy: 'AGENT' }),
      assertPolicyConflict('MERGE_REFUSED_LANDING_POLICY'),
    );
    await assert.rejects(
      () =>
        mergeReceipts.record(
          ownerId,
          taskWorkSessionIds[0]!,
          {
            result: 'MERGED',
            sourceSha: taskShas[0]!,
            targetBranch: 'main',
            targetShaBefore: baseSha,
            targetShaAfter: SHA('9'),
          },
          'AGENT',
        ),
      assertPolicyConflict('MERGE_RECEIPT_LANDING_POLICY'),
    );
    assert.equal(
      await prisma.sessionMergeReceipt.count({ where: { projectId, targetBranch: 'main' } }),
      0,
      'refused agent MERGED receipt must write 0 upstream receipts',
    );
  });

  // ── 5. Reopening and cancelling a candidate both re-wake LANDING_WORK_READY ──────────────────
  await t.test('5. reopening and cancelling a candidate both re-wake LANDING_WORK_READY', async () => {
    // 5a. Owner records DONE then reopens via ProjectsService.update.
    await prisma.project.update({
      where: { id: projectId },
      data: { status: ProjectStatus.DONE, doneBy: 'OWNER', doneAt: new Date(Date.now() - 10_000) },
    });
    await projects.update(ownerId, projectId, { status: SharedProjectStatus.OPEN }, undefined, LOGIN);

    const wakesAfterReopen = await landingWorkReadyWakes();
    assert.equal(wakesAfterReopen.length, 2, 'reopening project must re-deliver LANDING_WORK_READY');
    assert.equal(wakesAfterReopen[1]!.status, 'DELIVERED');
    assert.notEqual(wakesAfterReopen[1]!.subjectVersion, wakesAfterReopen[0]!.subjectVersion);
    const reopenTurnKey = (wakesAfterReopen[1]!.delivery as { clientTurnId: string }).clientTurnId;
    const reopenTurn = await prisma.conversationTurn.findUniqueOrThrow({
      where: { sessionId_clientTurnId: { sessionId: coordinatorSessionId, clientTurnId: reopenTurnKey } },
    });
    assert.ok(typeof reopenTurn.content === 'string', 'reopen LANDING_WORK_READY turn must have content');
    assert.match(reopenTurn.content, /landing_submit_candidate/);
    assert.deepEqual(await readProjectFinish(db, projectId), { state: 'LANDING_OWED' });
    assert.equal(
      await prisma.projectCoordinatorWake.count({ where: { projectId, event: 'PROJECT_TASKS_SETTLED' } }),
      0,
    );
    assert.equal(
      (await readOwnerDecisionSignals(prisma, ownerId)).some((signal) => signal.kind === 'RECORD_AS_DONE'),
      false,
    );
    assert.equal(
      (await readOwnerCards(db, ownerId, farFuture))
        .some((card) => card.projectId === projectId && card.kind === 'RECORD_AS_DONE'),
      false,
    );

    // 5b. Submit a candidate, then owner cancels it with no replacement -> re-wakes LANDING_WORK_READY.
    const submittedToCancel = await runnerProjects.submitLandingCandidate(
      { ownerId } as never,
      coordinatorSessionId,
      projectId,
      { taskIds: taskIds.map(uuidToBase62) },
    );
    assert.equal(submittedToCancel.state, 'PREPARING');
    const cancelledCandidateId = toUuid(submittedToCancel.candidateId);

    const cancelled = await candidates.cancelCandidateForOwner({
      ownerId,
      projectId,
      candidateId: cancelledCandidateId,
      actingSessionId: undefined,
      reason: 'Cancel to verify LANDING_WORK_READY re-wake',
    });
    assert.equal(cancelled.state, 'CANCELLED');

    const wakesAfterCancel = await landingWorkReadyWakes();
    assert.equal(wakesAfterCancel.length, 3, 'cancelling candidate must re-deliver LANDING_WORK_READY');
    assert.equal(wakesAfterCancel[2]!.status, 'DELIVERED');
    assert.notEqual(wakesAfterCancel[2]!.subjectVersion, wakesAfterCancel[1]!.subjectVersion);
    assert.equal(
      (wakesAfterCancel[2]!.detail as { latestUncoveringCandidateId?: string } | null)?.latestUncoveringCandidateId,
      cancelledCandidateId,
    );
    const cancelTurnKey = (wakesAfterCancel[2]!.delivery as { clientTurnId: string }).clientTurnId;
    const cancelTurn = await prisma.conversationTurn.findUniqueOrThrow({
      where: { sessionId_clientTurnId: { sessionId: coordinatorSessionId, clientTurnId: cancelTurnKey } },
    });
    assert.ok(typeof cancelTurn.content === 'string', 'cancel LANDING_WORK_READY turn must have content');
    assert.match(cancelTurn.content, /landing_submit_candidate/);
    assert.equal(
      (await readOwnerDecisionSignals(prisma, ownerId)).some((signal) => signal.kind === 'RECORD_AS_DONE'),
      false,
    );
    assert.equal(
      (await readOwnerCards(db, ownerId, farFuture))
        .some((card) => card.projectId === projectId && card.kind === 'RECORD_AS_DONE'),
      false,
    );
  });

  // ── 6. Submit -> Policy Gate -> AWAITING_OWNER -> owner approve -> land_tree -> DERIVED DONE ─
  await t.test('6. landing_submit_candidate progresses through Policy Gate to AWAITING_OWNER, owner approves, land_tree lands it, and project derives DONE', async () => {
    const candidateCommitSha = 'c'.repeat(39) + '1';
    const candidateTreeSha = 'd'.repeat(39) + '2';
    const landedSha = 'e'.repeat(39) + '3';

    const submitted = await runnerProjects.submitLandingCandidate(
      { ownerId } as never,
      coordinatorSessionId,
      projectId,
      { taskIds: taskIds.map(uuidToBase62) },
    );
    assert.equal(submitted.state, 'PREPARING');
    const candidateId = toUuid(submitted.candidateId);
    const candInitial = await prisma.projectLandingCandidate.findUniqueOrThrow({ where: { id: candidateId } });
    assert.equal(candInitial.sourceTaskIds.length, 6);

    // Claim and complete PREPARE_CANDIDATE.
    const claimedPrepare = await dispatchIntegrationJobs(db, {
      runnerId,
      leaseOwner: 'incident-prepare-lease',
      draining: false,
      capabilities: RUNNER_CAPS,
    });
    const prepareCmd = claimedPrepare.find(
      (cmd) => cmd.kind === 'PREPARE_CANDIDATE' && cmd.candidateId === candidateId,
    );
    assert.ok(prepareCmd, 'runner must claim PREPARE_CANDIDATE');

    const preparedResult = await applyIntegrationJobResult(db, {
      jobId: prepareCmd.jobId,
      runnerId,
      ownerId,
      body: {
        claimGeneration: prepareCmd.claimGeneration,
        leaseOwner: 'incident-prepare-lease',
        state: 'READY',
        phase: 'VERIFY',
        upstreamSha: baseSha,
        testedSha: candidateCommitSha,
        testedTreeSha: candidateTreeSha,
        changedPaths: ['src/apiserver/src/projects/sealed-policy.ts'],
      },
    });
    await deliverIntegrationAftermath(
      {
        prisma: db,
        logger,
        openItems,
        mergeReceipts,
        landingCandidates: candidates,
      },
      preparedResult.after,
      preparedResult.answer.openItemId,
    );

    const candPlanning = await prisma.projectLandingCandidate.findUniqueOrThrow({ where: { id: candidateId } });
    assert.equal(candPlanning.state, 'PLANNING');
    assert.ok(candPlanning.policySessionId, 'POLICY_GATE session id must be assigned in PLANNING');
    const policySessionId = candPlanning.policySessionId;
    const gateSession = await prisma.session.findUniqueOrThrow({ where: { id: policySessionId } });
    assert.equal(gateSession.openedBy, 'POLICY_GATE');

    // Turn 1: submit Policy Gate plan with one Stage 0 shell check.
    const planRes = await policyGate.submitPlan({
      ownerId,
      projectId,
      candidateId,
      actingSessionId: policySessionId,
      rawPlan: {
        riskLevel: 'LOW',
        rationale: 'Verify combined staged candidate before owner review',
        staticDiffFindings: [],
        wikiSourcesUsed: [],
        stages: [
          {
            stageIndex: 0,
            steps: [
              {
                kind: 'SHELL',
                id: 'verify-0',
                name: 'Targeted verification',
                command: 'npm test',
                why: 'Verify all 6 staged tasks together',
              },
            ],
          },
        ],
        explicitlySkipped: [],
      },
    });
    assert.equal(planRes.candidateState, 'VERIFYING');
    assert.equal(planRes.shellJobsQueued.length, 1);

    // Park the Turn 1 POLICY_GATE session idle so Turn 2 JUDGING resumes it cleanly.
    await prisma.session.update({
      where: { id: policySessionId },
      data: {
        startedAt: new Date(),
        numTurns: 1,
        turnState: null,
        runtimeSessionId: `runtime-gate-${policySessionId}`,
      },
    });
    await prisma.conversationTurn.updateMany({
      where: { sessionId: policySessionId },
      data: { status: 'ANSWERED', deliveredAt: new Date() },
    });

    // Claim and complete Stage 0 LANDING_STEP_SHELL job.
    const claimedShell = await dispatchIntegrationJobs(db, {
      runnerId,
      leaseOwner: 'incident-shell-lease',
      draining: false,
      capabilities: RUNNER_CAPS,
    });
    const shellCmd = claimedShell.find(
      (cmd) => cmd.jobId === planRes.shellJobsQueued[0],
    );
    assert.ok(shellCmd, 'runner must claim Stage 0 LANDING_STEP_SHELL job');
    assert.equal(shellCmd.kind, 'LANDING_STEP_SHELL');

    const shellResult = await applyIntegrationJobResult(db, {
      jobId: shellCmd.jobId,
      runnerId,
      ownerId,
      body: {
        claimGeneration: shellCmd.claimGeneration,
        leaseOwner: 'incident-shell-lease',
        state: 'READY',
        phase: 'CHECK',
        checks: [
          {
            name: 'MERGE_CHECK',
            command: 'npm test',
            expectedExitCode: 0,
            exitCode: 0,
            timedOut: false,
            durationMs: 120,
            outputTail: 'all tests passed',
          },
        ],
      },
    });
    await deliverIntegrationAftermath(
      {
        prisma: db,
        logger,
        openItems,
        mergeReceipts,
        landingCandidates: candidates,
      },
      shellResult.after,
      shellResult.answer.openItemId,
    );

    const candJudging = await prisma.projectLandingCandidate.findUniqueOrThrow({ where: { id: candidateId } });
    assert.equal(candJudging.state, 'JUDGING');
    assert.ok(candJudging.policySessionId, 'JUDGING must have an active POLICY_GATE session');

    // Turn 2: PASS verdict under sealed ASK_OWNER must stop at AWAITING_OWNER.
    const verdictRes = await policyGate.recordVerdict({
      ownerId,
      projectId,
      candidateId,
      actingSessionId: candJudging.policySessionId,
      rawVerdict: {
        verdict: 'PASS',
        summary: 'All checks passed for all 6 staged tasks.',
      },
    });
    assert.equal(verdictRes.candidateState, 'AWAITING_OWNER');
    assert.equal(
      await prisma.projectIntegrationJob.count({
        where: { landingId: candJudging.landingId, kind: 'LAND_CANDIDATE' },
      }),
      0,
      'ASK_OWNER policy must not queue LAND_CANDIDATE before owner approval',
    );
    const candAwaiting = await prisma.projectLandingCandidate.findUniqueOrThrow({ where: { id: candidateId } });
    assert.equal(candAwaiting.gateVerdict, 'PASS');
    assert.equal(candAwaiting.candidateTreeSha, candidateTreeSha);

    // Owner approves -> LANDING + LAND_CANDIDATE queued.
    const approved = await candidates.approveCandidate({
      ownerId,
      projectId,
      candidateId,
      actingSessionId: undefined,
      candidateTreeSha,
      policyRevision: candAwaiting.policyRevision,
    });
    assert.equal(approved.state, 'LANDING');
    assert.ok(approved.landJobId, 'owner approval must enqueue LAND_CANDIDATE');

    // Claim and complete LAND_CANDIDATE (land_tree).
    const claimedLand = await dispatchIntegrationJobs(db, {
      runnerId,
      leaseOwner: 'incident-land-lease',
      draining: false,
      capabilities: RUNNER_CAPS,
    });
    const landCmd = claimedLand.find((cmd) => cmd.jobId === approved.landJobId);
    assert.ok(landCmd, 'runner must claim LAND_CANDIDATE job');
    assert.equal(landCmd.kind, 'LAND_CANDIDATE');
    assert.equal(landCmd.candidateCommitSha, candidateCommitSha);
    assert.equal(landCmd.candidateTreeSha, candidateTreeSha);

    const landedResult = await applyIntegrationJobResult(db, {
      jobId: landCmd.jobId,
      runnerId,
      ownerId,
      body: {
        claimGeneration: landCmd.claimGeneration,
        leaseOwner: 'incident-land-lease',
        state: 'LANDED',
        phase: 'VERIFY',
        upstreamSha: baseSha,
        targetShaBefore: baseSha,
        testedSha: candidateCommitSha,
        testedTreeSha: candidateTreeSha,
        landedSha,
        landedTreeSha: candidateTreeSha,
      },
    });
    await deliverIntegrationAftermath(
      {
        prisma: db,
        logger,
        openItems,
        mergeReceipts,
        landingCandidates: candidates,
        tasks,
        landingWorkReady: landingWorkReadyProducer,
      },
      landedResult.after,
      landedResult.answer.openItemId,
    );

    const candLanded = await prisma.projectLandingCandidate.findUniqueOrThrow({ where: { id: candidateId } });
    assert.equal(candLanded.state, 'LANDED');
    assert.equal(candLanded.landedSha, landedSha);

    const upstreamReceipts = await prisma.sessionMergeReceipt.findMany({
      where: { projectId, targetBranch: 'main', targetShaAfter: landedSha },
    });
    assert.equal(upstreamReceipts.length, 6, 'all 6 staged tasks must receive M9 receipts on main');
    assert.deepEqual(
      upstreamReceipts.map((r) => r.taskId).sort(),
      [...taskIds].sort(),
    );

    assert.ok(
      (await prisma.projectCoordinatorWake.count({
        where: { projectId, event: 'PROJECT_MERGED_INTO_UPSTREAM' },
      })) >= 1,
      'PROJECT_MERGED_INTO_UPSTREAM wake must be recorded',
    );

    const derived = await readDerivedProjectDone(db, ownerId, projectId);
    assert.equal(derived.done, true);
    assert.equal(derived.status, ProjectStatus.DONE);
    assert.deepEqual(derived.withheld, []);
    assert.equal(derived.counts.criteria, 5);
    assert.equal(derived.counts.met, 5);
    assert.equal(derived.counts.landed, 5);
    assert.equal(derived.counts.onMain, 5);

    const finalProject = await prisma.project.findUniqueOrThrow({ where: { id: projectId } });
    assert.equal(finalProject.status, ProjectStatus.DONE);
    assert.equal(finalProject.doneBy, 'DERIVED');
  });
});
