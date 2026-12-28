/**
 * Agent-First Landing P2b (§5.1–5.2, §9.4, §10.3, §12 Phase 2):
 *   1. Zero-commit skip (P-M1 preserved) on sealed-policy projects vs v1 backward compatibility on
 *      unmigrated projects without a sealed `ProjectLandingPolicy`.
 *   2. Automatic check-free `STAGE_TASK` dispatch targeting `refs/heads/project/<slug>` (D4):
 *      activates `project_codebase.integration_ref` (relaxed 0270 lock), runs zero project checks,
 *      writes staging `SessionMergeReceipt`, triggers `dispatchDependentsAfterCompletion` to
 *      unblock J9 dependents (`waitForUpstream = false`) immediately, while strictly holding
 *      `waitForUpstream = true` dependents until the candidate lands on `main` (`upstream_ref`).
 *   3. Cross-runner independent staging (`refs/heads/orbit/task/<taskId>`), deduped
 *      `LANDING_WORK_READY` Coordinator wake delivery, Coordinator & Owner `landing_submit_candidate`
 *      HTTP batching across runners (Runner A + Runner B -> Runner C `PREPARE_CANDIDATE`),
 *      source-commit reachability refusal, tenant/role refusals, and F1 spend fuse metering.
 *   4. Rev 45 `MAIN_SYNC` conflict line-sync hold preserved on `STAGE_TASK` (`IMS:<serialKey>`
 *      holds sibling tasks, lets the sync fix task through, and lifts the hold on its landing).
 *
 *   bash scripts/run-pg-spec.sh src/apiserver/src/projects/stage-task-fluid-topology.pg.spec.ts
 */
import { reconcileMachineFromWorkspace } from '../workspaces/workspace-machine';
import assert from 'node:assert/strict';
import { createHash, randomUUID } from 'node:crypto';
import { test } from 'node:test';

import { Logger } from '@nestjs/common';
import { JwtService } from '@nestjs/jwt';
import {
  CreatorType,
  ProjectStatus,
  RunnerStatus,
  SessionDispatchOrigin,
  TaskCompletionCriterion,
  TaskStatus,
  type PrismaClient,
} from '@prisma/client';
import { AgentProvider, base62ToUuid, uuidToBase62 } from '@orbit/shared';
import { Client } from 'pg';

import { call, startApiserver, type Apiserver } from '../auth/pat-test-apiserver';
import { hashPassword } from '../common/crypto.util';
import { prismaClientFor } from '../prisma/prisma-client';
import type { PrismaService } from '../prisma/prisma.service';
import type { QueueService } from '../queue/queue.service';
import type { RealtimeService } from '../realtime/realtime.service';
import { deliverIntegrationAftermath } from '../runner-api/integration-aftermath';
import {
  applyIntegrationJobResult,
  dispatchIntegrationJobs,
} from '../runner-api/integration-job-relay';
import { MergeReceiptService } from '../sessions/merge-receipt.service';
import { SessionsService } from '../sessions/sessions.service';
import { TasksService } from '../tasks/tasks.service';
import { CompletionInputRouter } from './completion-input-router.service';
import { CoordinatorConvergenceService } from './coordinator-convergence.service';
import { CoordinatorDeliveryService } from './coordinator-delivery.service';
import {
  assertCoordinatorPgUrlIsIsolated,
  verifyCoordinatorPgIdentity,
} from './coordinator-pg-test-safety';
import { CoordinatorWakeService } from './coordinator-wake.service';
import { LandingWorkReadyProducer } from './landing-work-ready.producer';
import { lineSyncDedupeKey } from './line-sync-hold';
import { ProjectFuseService } from './project-fuse.service';
import {
  INTEGRATION_JOB_CLAIM,
  INTEGRATION_PROGRESS_V2,
  deliveredIdentityAtDone,
  enqueueForDoneTask,
  settleDeliveredIdentityAfterFinish,
  taskHoldingRef,
} from './project-integration-job';
import { canonicalRepoUrl, projectBranchRef } from './project-integration-line';
import { ProjectMergedProducer } from './project-merged.producer';
import { ProjectOpenItemService } from './project-open-item.service';

const URL = process.env.COORDINATOR_PG_URL;
const skip = !URL;
const RUN = randomUUID().slice(0, 8);
const sha = (ch: string) => ch.repeat(40);
const hashToken = (raw: string) => createHash('sha256').update(raw).digest('hex');
const toUuid = (id: string) => (id.includes('-') ? id : base62ToUuid(id));

const RUNNER_CAPS = [INTEGRATION_JOB_CLAIM, INTEGRATION_PROGRESS_V2];

async function createRunnerWorkspace(
  prisma: PrismaClient,
  input: {
    ownerId: string;
    name: string;
    repoUrl: string;
    workDir: string;
  },
) {
  const runnerId = randomUUID();
  const runnerToken = `p2b-runner-${input.name}-${randomUUID()}`;
  await prisma.runner.create({
    data: {
      id: runnerId,
      ownerId: input.ownerId,
      name: `${input.name}-${RUN}`,
      tokenHash: hashToken(runnerToken),
      status: RunnerStatus.ONLINE,
      capabilities: RUNNER_CAPS,
      capabilitiesReportedAt: new Date(),
      lastHeartbeatAt: new Date(),
      maxConcurrent: 8,
    },
  });
  const workspaceId = randomUUID();
  await prisma.workspace.create({
    data: {
      id: workspaceId,
      ownerId: input.ownerId,
      runnerId,
      name: `${input.name}-ws-${RUN}`,
      enabled: true,
      workDir: input.workDir,
      repoUrl: input.repoUrl,
      enableWorktree: true,
    },
  });
  await reconcileMachineFromWorkspace(prisma, workspaceId);
  return { runnerId, runnerToken, workspaceId };
}

async function createStandingCoordinator(
  prisma: PrismaClient,
  input: {
    ownerId: string;
    runnerId: string;
    workspaceId: string;
    title: string;
    projectId: string;
  },
) {
  const coordinatorSessionId = randomUUID();
  await prisma.session.create({
    data: {
      id: coordinatorSessionId,
      ownerId: input.ownerId,
      creatorId: input.ownerId,
      workspaceId: input.workspaceId,
      assignedRunnerId: input.runnerId,
      title: `Coordinator: ${input.title}`,
      prompt: `Coordinate ${input.title}`,
      provider: AgentProvider.CODEX,
      engine: AgentProvider.CODEX,
      model: 'gpt-5-codex',
      turnState: null,
      dispatchOrigin: SessionDispatchOrigin.USER,
      titleManagedByProject: true,
      numTurns: 1,
      startedAt: new Date(),
      runtimeSessionId: `runtime-${coordinatorSessionId}`,
    },
  });
  await prisma.conversationTurn.create({
    data: {
      sessionId: coordinatorSessionId,
      seq: 1,
      clientTurnId: SessionsService.initialTurnClientId(coordinatorSessionId),
      kind: 'message',
      content: `Coordinate ${input.title}`,
      status: 'ANSWERED',
    },
  });
  await prisma.project.update({
    where: { id: input.projectId },
    data: { coordinatorSessionId, coordinatorWorkspaceId: input.workspaceId },
  });
  return coordinatorSessionId;
}

async function createSettledCodeTask(
  prisma: PrismaClient,
  input: {
    ownerId: string;
    projectId: string;
    runnerId: string;
    workspaceId: string;
    title: string;
    baseSha: string;
    branchSha: string;
    branch?: string;
    fixesOpenItemId?: string | null;
    freezeOnDone?: boolean;
  },
) {
  const taskId = randomUUID();
  const sessionId = randomUUID();
  const branch = input.branch ?? `orbit/task-${taskId.slice(0, 8)}`;
  const now = new Date();
  await prisma.task.create({
    data: {
      id: taskId,
      ownerId: input.ownerId,
      projectId: input.projectId,
      title: input.title,
      description: input.title,
      status: TaskStatus.OPEN,
      creatorType: CreatorType.USER,
      creatorId: input.ownerId,
      assigneeId: input.workspaceId,
      completionCriterion: TaskCompletionCriterion.EXECUTABLE,
      acceptanceCommand: 'true',
      acceptanceExpectedExitCode: 0,
      autoRunWhenReady: true,
      ...(input.fixesOpenItemId ? { fixesOpenItemId: input.fixesOpenItemId } : {}),
    },
  });
  await prisma.session.create({
    data: {
      id: sessionId,
      ownerId: input.ownerId,
      creatorId: input.ownerId,
      taskId,
      workspaceId: input.workspaceId,
      assignedRunnerId: input.runnerId,
      startsTaskWork: true,
      title: `Task: ${input.title}`,
      prompt: input.title,
      provider: AgentProvider.CODEX,
      engine: AgentProvider.CODEX,
      model: 'gpt-5-codex',
      isolationStatus: 'worktree',
      branch,
      worktreeBranch: branch,
      baseSha: input.baseSha,
      branchSha: input.branchSha,
      worktreeDirty: false,
      changedFiles: input.branchSha === input.baseSha ? [] : ['src/index.ts'],
      turnState: null,
      endReason: 'task_done',
      startedAt: new Date(now.getTime() - 2_000),
      finishedAt: new Date(now.getTime() - 1_000),
      completedAt: new Date(now.getTime() - 1_000),
    },
  });

  if (input.freezeOnDone !== false) {
    await prisma.$transaction(async (tx) => {
      const identity = await deliveredIdentityAtDone(tx, input.ownerId, taskId);
      await tx.task.update({
        where: { id: taskId },
        data: { status: TaskStatus.DONE, ...identity },
      });
    });
  }
  return { taskId, sessionId, branch };
}

test('Agent-First Landing P2b: auto STAGE_TASK, J9/waitForUpstream, LANDING_WORK_READY, cross-runner batching, and MAIN_SYNC hold', {
  skip,
  concurrency: 1,
  timeout: 900_000,
}, async (t) => {
  const url = URL!;
  assertCoordinatorPgUrlIsIsolated(url);
  const sql = new Client({ connectionString: url, connectionTimeoutMillis: 5_000 });
  await sql.connect();
  await verifyCoordinatorPgIdentity(sql);
  const prisma: PrismaClient = prismaClientFor(url);
  const db = prisma as unknown as PrismaService;
  const logger = new Logger('P2bFluidTopologySpec');
  let server: Apiserver | undefined;

  t.after(async () => {
    await server?.stop();
    await prisma.$disconnect().catch(() => undefined);
    await sql.end().catch(() => undefined);
  });

  const jwtSecret = `p2b-fluid-topology-${randomUUID()}`;
  server = await startApiserver(url, jwtSecret);

  const realtime = new Proxy({}, { get: () => () => undefined }) as unknown as RealtimeService;
  const queue = { notifySessionQueued: () => undefined } as unknown as QueueService;
  const sessions = new SessionsService(db, queue, realtime);
  const tasks = new TasksService(db, sessions, realtime);
  const wakes = new CoordinatorWakeService(db);
  const convergence = new CoordinatorConvergenceService(db);
  const delivery = new CoordinatorDeliveryService(db, wakes, sessions);
  const landingWorkReady = new LandingWorkReadyProducer(db, convergence, delivery);
  const mergedProducer = new ProjectMergedProducer(db, convergence, delivery);
  const noopProducer = { afterCommit: async () => [], factsFor: async () => [] } as never;
  const noopDisposition = { resolveLandedBlockers: async () => undefined } as never;
  const router = new CompletionInputRouter(
    wakes,
    noopProducer,
    noopProducer,
    noopProducer,
    noopDisposition,
    noopProducer,
    undefined,
    undefined,
    undefined,
    undefined,
    undefined,
    undefined,
    mergedProducer,
    landingWorkReady,
  );
  const receipts = new (MergeReceiptService as unknown as new (...args: unknown[]) => MergeReceiptService)(
    db,
    router,
    tasks,
  );
  const fuse = new ProjectFuseService(db, convergence, sessions, router);

  const ownerId = randomUUID();
  const ownerEmail = `p2b-owner-${RUN}-${ownerId}@test.invalid`;
  await prisma.user.create({
    data: { id: ownerId, email: ownerEmail, name: 'P2b Owner', passwordHash: hashPassword('pw') },
  });
  const otherOwnerId = randomUUID();
  const otherEmail = `p2b-other-${RUN}-${otherOwnerId}@test.invalid`;
  await prisma.user.create({
    data: { id: otherOwnerId, email: otherEmail, name: 'P2b Other', passwordHash: hashPassword('pw') },
  });
  const jwt = new JwtService({ secret: jwtSecret });
  const ownerJwt = await jwt.signAsync({ sub: ownerId, email: ownerEmail });

  const otherRunner = await createRunnerWorkspace(prisma, {
    ownerId: otherOwnerId,
    name: 'other-runner',
    repoUrl: `https://example.invalid/other-${RUN}.git`,
    workDir: '/tmp/p2b-other',
  });

  // ── 1. Zero-commit skip (P-M1 preserved) + unmigrated v1 backward compatibility ──────────────
  await t.test('1. Zero-commit skip (P-M1) on sealed policy skips STAGE_TASK and unblocks J9 immediately; unmigrated v1 still queues LAND_TASK', async () => {
    const repoUrl = `https://example.invalid/p2b-zero-${RUN}.git`;
    const r = await createRunnerWorkspace(prisma, {
      ownerId,
      name: 'zero-runner',
      repoUrl,
      workDir: '/tmp/p2b-zero',
    });

    const projectId = randomUUID();
    await prisma.project.create({
      data: {
        id: projectId,
        ownerId,
        title: `Zero Commit Project ${RUN}`,
        goal: 'Verify P-M1 zero-commit skip under sealed landing policy',
        status: ProjectStatus.OPEN,
        startedAt: new Date(),
      },
    });
    await prisma.projectRuntime.upsert({ where: { projectId }, create: { projectId }, update: {} });
    await createStandingCoordinator(prisma, {
      ownerId,
      runnerId: r.runnerId,
      workspaceId: r.workspaceId,
      title: `Zero Commit Project ${RUN}`,
      projectId,
    });
    await prisma.projectLandingPolicy.create({
      data: {
        projectId,
        ownerId,
        authority: 'AUTOMATIC',
        policyText: 'Run targeted checks on changed files.',
        hardGuardrails: [],
        policyRevision: 1,
        confirmedAt: new Date(),
        confirmedByUserId: ownerId,
      },
    });

    const base = sha('1');
    const zeroTask = await createSettledCodeTask(prisma, {
      ownerId,
      projectId,
      runnerId: r.runnerId,
      workspaceId: r.workspaceId,
      title: 'Docs audit with zero commits',
      baseSha: base,
      branchSha: base, // delivered_sha == delivered_base_sha
    });

    const dependentTaskId = randomUUID();
    await prisma.task.create({
      data: {
        id: dependentTaskId,
        ownerId,
        projectId,
        title: 'Downstream after zero-commit task',
        description: 'Should start immediately without staging',
        status: TaskStatus.OPEN,
        creatorType: CreatorType.USER,
        creatorId: ownerId,
        assigneeId: r.workspaceId,
        completionCriterion: TaskCompletionCriterion.EXECUTABLE,
        acceptanceCommand: 'true',
        acceptanceExpectedExitCode: 0,
        autoRunWhenReady: true,
      },
    });
    await prisma.taskDependency.create({
      data: { taskId: dependentTaskId, dependsOnTaskId: zeroTask.taskId, waitForUpstream: false },
    });

    const outcome = await prisma.$transaction((tx) => enqueueForDoneTask(tx, ownerId, zeroTask.taskId));
    assert.equal(outcome.enqueued, false);
    if (!outcome.enqueued) assert.equal(outcome.reason, 'NOTHING_TO_LAND');

    const jobs = await prisma.projectIntegrationJob.findMany({ where: { projectId } });
    assert.equal(jobs.length, 0, 'zero-commit task must enqueue zero STAGE_TASK/LAND_TASK jobs');

    const wakeFact = await landingWorkReady.factFor(projectId);
    assert.equal(wakeFact, null, 'zero-commit task must not trigger LANDING_WORK_READY');

    // J9 immediately releases dependent of zero-commit task on DONE.
    await tasks.dispatchDependentsAfterCompletion(ownerId, zeroTask.taskId);
    const depSessions = await prisma.session.findMany({ where: { taskId: dependentTaskId } });
    assert.equal(depSessions.length, 1, 'dependent of zero-commit task must dispatch immediately on DONE');

    // Unmigrated v1 project (no sealed ProjectLandingPolicy) still enqueues v1 LAND_TASK.
    const v1ProjectId = randomUUID();
    const v1RepoUrl = `https://example.invalid/p2b-v1-${RUN}.git`;
    const rV1 = await createRunnerWorkspace(prisma, {
      ownerId,
      name: 'v1-runner',
      repoUrl: v1RepoUrl,
      workDir: '/tmp/p2b-v1',
    });
    await prisma.project.create({
      data: { id: v1ProjectId, ownerId, title: `Legacy V1 ${RUN}`, goal: 'v1 compat', status: ProjectStatus.OPEN, startedAt: new Date() },
    });
    await prisma.projectCodebase.create({
      data: {
        ownerId,
        projectId: v1ProjectId,
        canonicalRepoUrl: canonicalRepoUrl(v1RepoUrl)!,
        upstreamRef: 'refs/heads/main',
        integrationRef: projectBranchRef(v1ProjectId, `Legacy V1 ${RUN}`),
        integrationRefSource: 'EXPLICIT',
        integrationStartedAt: new Date(),
        refAuthority: 'REMOTE',
        remoteName: 'origin',
      },
    });
    const v1Task = await createSettledCodeTask(prisma, {
      ownerId,
      projectId: v1ProjectId,
      runnerId: rV1.runnerId,
      workspaceId: rV1.workspaceId,
      title: 'Legacy v1 task',
      baseSha: sha('2'),
      branchSha: sha('3'),
    });
    const v1Outcome = await prisma.$transaction((tx) => enqueueForDoneTask(tx, ownerId, v1Task.taskId));
    assert.equal(v1Outcome.enqueued, true);
    if (v1Outcome.enqueued) assert.equal(v1Outcome.kind, 'LAND_TASK', 'unmigrated v1 project must keep LAND_TASK');
  });

  // ── 2. Auto STAGE_TASK onto refs/heads/project/<slug> + J9 vs strict waitForUpstream ────────
  await t.test('2. Check-free STAGE_TASK onto project/<slug> unblocks J9 dependents immediately while waitForUpstream=true holds until main', async () => {
    const repoUrl = `https://example.invalid/p2b-j9-${RUN}.git`;
    const r = await createRunnerWorkspace(prisma, {
      ownerId,
      name: 'j9-runner',
      repoUrl,
      workDir: '/tmp/p2b-j9',
    });

    const projectId = randomUUID();
    const projectTitle = `Fluid Staging ${RUN}`;
    await prisma.project.create({
      data: {
        id: projectId,
        ownerId,
        title: projectTitle,
        goal: 'Stage onto project/<slug> and verify J9 vs waitForUpstream',
        status: ProjectStatus.OPEN,
        startedAt: new Date(),
      },
    });
    await prisma.projectRuntime.upsert({ where: { projectId }, create: { projectId }, update: {} });
    const coordinatorSessionId = await createStandingCoordinator(prisma, {
      ownerId,
      runnerId: r.runnerId,
      workspaceId: r.workspaceId,
      title: projectTitle,
      projectId,
    });
    await prisma.projectLandingPolicy.create({
      data: {
        projectId,
        ownerId,
        authority: 'AUTOMATIC',
        policyText: 'Verify changed backend modules before main.',
        hardGuardrails: [],
        policyRevision: 1,
        confirmedAt: new Date(),
        confirmedByUserId: ownerId,
      },
    });
    // Start codebase already bound to refs/heads/main (with legacy mergeCheckCommand set!) so we
    // also prove 0270's relaxed lock allows activating project/<slug> AND STAGE_TASK runs 0 checks.
    const codebase = await prisma.projectCodebase.create({
      data: {
        ownerId,
        projectId,
        canonicalRepoUrl: canonicalRepoUrl(repoUrl)!,
        upstreamRef: 'refs/heads/main',
        integrationRef: 'refs/heads/main',
        integrationRefSource: 'EXPLICIT',
        integrationStartedAt: new Date(),
        refAuthority: 'REMOTE',
        remoteName: 'origin',
      },
    });

    const t1Base = sha('a');
    const t1Sha = sha('b');
    const t1 = await createSettledCodeTask(prisma, {
      ownerId,
      projectId,
      runnerId: r.runnerId,
      workspaceId: r.workspaceId,
      title: 'Task 1 (produces API change)',
      baseSha: t1Base,
      branchSha: t1Sha,
    });

    const t2NormalId = randomUUID();
    const t3StrictId = randomUUID();
    for (const [id, title] of [
      [t2NormalId, 'Task 2 (unblocks on project/<slug>)'],
      [t3StrictId, 'Task 3 (strict waitForUpstream=true)'],
    ] as const) {
      await prisma.task.create({
        data: {
          id,
          ownerId,
          projectId,
          title,
          description: title,
          status: TaskStatus.OPEN,
          creatorType: CreatorType.USER,
          creatorId: ownerId,
          assigneeId: r.workspaceId,
          completionCriterion: TaskCompletionCriterion.EXECUTABLE,
          acceptanceCommand: 'true',
          acceptanceExpectedExitCode: 0,
          autoRunWhenReady: true,
        },
      });
    }
    await prisma.taskDependency.createMany({
      data: [
        { taskId: t2NormalId, dependsOnTaskId: t1.taskId, waitForUpstream: false },
        { taskId: t3StrictId, dependsOnTaskId: t1.taskId, waitForUpstream: true },
      ],
    });

    // Enqueue on DONE -> must dispatch STAGE_TASK targeting refs/heads/project/<slug> (D4).
    const queued = await prisma.$transaction((tx) => enqueueForDoneTask(tx, ownerId, t1.taskId));
    assert.equal(queued.enqueued, true);
    if (!queued.enqueued) throw new Error('expected STAGE_TASK enqueue');
    assert.equal(queued.kind, 'STAGE_TASK');

    const expectedBranchRef = projectBranchRef(projectId, projectTitle);
    const updatedCodebase = await prisma.projectCodebase.findUniqueOrThrow({
      where: { id: codebase.id },
      select: { integrationRef: true },
    });
    assert.equal(
      updatedCodebase.integrationRef,
      expectedBranchRef,
      'relaxed 0270 trigger must allow activating refs/heads/project/<slug> when dependents exist',
    );

    // Before STAGE_TASK finishes, neither dependent is dispatched.
    await tasks.dispatchDependentsAfterCompletion(ownerId, t1.taskId);
    assert.equal(await prisma.session.count({ where: { taskId: t2NormalId } }), 0, 'T2 must wait for STAGE_TASK');
    assert.equal(await prisma.session.count({ where: { taskId: t3StrictId } }), 0, 'T3 must wait for main');

    // Runner claims STAGE_TASK -> verify check-free command (zero checks!).
    const claimed = await dispatchIntegrationJobs(db, {
      runnerId: r.runnerId,
      leaseOwner: 'j9-lease-1',
      draining: false,
      capabilities: RUNNER_CAPS,
    });
    const stageCmd = claimed.find((c) => c.jobId === queued.jobId);
    assert.ok(stageCmd, 'runner holding task session must claim STAGE_TASK');
    assert.equal(stageCmd.kind, 'STAGE_TASK');
    assert.equal(stageCmd.targetRef, expectedBranchRef);
    assert.equal(stageCmd.sourceSha, t1Sha);
    assert.deepEqual(stageCmd.checks, [], 'STAGE_TASK must carry zero checks even when mergeCheckCommand is set');

    // Runner completes STAGE_TASK targeting project/<slug>.
    const stagedCommitSha = sha('c');
    const stagedTreeSha = sha('d');
    const applied = await applyIntegrationJobResult(db, {
      jobId: stageCmd.jobId,
      runnerId: r.runnerId,
      ownerId,
      body: {
        claimGeneration: stageCmd.claimGeneration,
        leaseOwner: 'j9-lease-1',
        state: 'LANDED',
        phase: 'VERIFY',
        sourceSha: t1Sha,
        targetShaBefore: t1Base,
        upstreamSha: t1Base,
        testedSha: stagedCommitSha,
        testedTreeSha: stagedTreeSha,
        landedSha: stagedCommitSha,
        landedTreeSha: stagedTreeSha,
      },
    });
    assert.equal(applied.answer.accepted, true);
    assert.equal(applied.answer.receiptIds.length, 1, 'STAGE_TASK onto project/<slug> must write a staging SessionMergeReceipt');
    assert.equal(applied.after?.stagedProjectId, projectId);
    assert.equal(applied.after?.stagedBranchTaskId, t1.taskId);

    const stagingReceipt = await prisma.sessionMergeReceipt.findUniqueOrThrow({
      where: { id: applied.answer.receiptIds[0]! },
      select: { targetBranch: true, sourceSha: true, targetShaAfter: true, taskId: true },
    });
    assert.equal(stagingReceipt.targetBranch, expectedBranchRef.replace(/^refs\/heads\//, ''));
    assert.equal(stagingReceipt.taskId, t1.taskId);

    // Post-commit aftermath: unblocks T2 immediately via J9, keeps T3 held until main, and emits LANDING_WORK_READY.
    await deliverIntegrationAftermath(
      { prisma: db, logger, mergeReceipts: receipts, tasks },
      applied.after,
      applied.answer.openItemId,
    );

    assert.equal(
      await prisma.session.count({ where: { taskId: t2NormalId } }),
      1,
      'J9 must immediately unblock T2 (waitForUpstream=false) on project/<slug> staging receipt',
    );
    assert.equal(
      await prisma.session.count({ where: { taskId: t3StrictId } }),
      0,
      'T3 (waitForUpstream=true) must remain held until T1 lands on main (upstream_ref)',
    );

    // LANDING_WORK_READY wake delivered to Coordinator.
    const wakesAfterStage = await prisma.projectCoordinatorWake.findMany({
      where: { projectId, event: 'LANDING_WORK_READY' },
      select: { status: true, sessionId: true, detail: true },
    });
    assert.equal(wakesAfterStage.length, 1);
    assert.equal(wakesAfterStage[0]!.status, 'DELIVERED');
    assert.equal(wakesAfterStage[0]!.sessionId, coordinatorSessionId);

    // Now Coordinator submits T1 as a Landing Candidate targeting main, and once T1 lands on main
    // (M9 receipt on main), strict waitForUpstream=true dependent T3 unblocks immediately!
    const submitRes = await call(
      server!,
      'POST',
      `/api/runner/projects/${uuidToBase62(projectId)}/landings/candidates`,
      r.runnerToken,
      { taskIds: [uuidToBase62(t1.taskId)] },
      { 'x-orbit-session-id': coordinatorSessionId },
    );
    assert.equal(submitRes.status, 201, `expected 201 submitting staged task, got ${submitRes.status}: ${JSON.stringify(submitRes.json)}`);
    const submitted = submitRes.json as { candidateId: string; landingId: string; upstreamRef: string; sourceCommits: Array<{ sha: string; ref: string }> };
    assert.equal(submitted.upstreamRef, 'refs/heads/main');
    assert.equal(submitted.sourceCommits.length, 1);
    assert.equal(submitted.sourceCommits[0]!.ref, expectedBranchRef);

    // Drive candidate directly to LANDING -> LANDED via LAND_CANDIDATE job result (writes M9 main receipt).
    const candidateUuid = base62ToUuid(submitted.candidateId);
    const landingUuid = base62ToUuid(submitted.landingId);
    const landSha = sha('e');
    const landTreeSha = sha('f');
    await prisma.projectLandingCandidate.update({
      where: { id: candidateUuid },
      data: { state: 'LANDING', baseSha: t1Base, candidateCommitSha: landSha, candidateTreeSha: landTreeSha, gateVerdict: 'PASS' },
    });
    const landJobId = randomUUID();
    await prisma.projectIntegrationJob.create({
      data: {
        id: landJobId,
        projectId,
        ownerId,
        codebaseId: codebase.id,
        kind: 'LAND_CANDIDATE',
        generation: 1,
        sessionId: coordinatorSessionId,
        landingId: landingUuid,
        serialKey: `${canonicalRepoUrl(repoUrl)}#refs/heads/main`,
        targetRef: 'refs/heads/main',
        upstreamRef: 'refs/heads/main',
        sourceRef: `refs/heads/orbit/candidate/${candidateUuid}`,
        sourceSha: landSha,
        testedSha: landSha,
        testedTreeSha: landTreeSha,
        state: 'RUNNING',
        runnerId: r.runnerId,
        claimLeaseOwner: 'j9-land-lease',
        claimGeneration: 1n,
        claimedAt: new Date(),
        heartbeatAt: new Date(),
        startedAt: new Date(),
        idempotencyKey: `ij:v1:LAND_CANDIDATE:${candidateUuid}:1`,
      },
    });
    const landApplied = await applyIntegrationJobResult(db, {
      jobId: landJobId,
      runnerId: r.runnerId,
      ownerId,
      body: {
        claimGeneration: '1',
        leaseOwner: 'j9-land-lease',
        state: 'LANDED',
        phase: 'VERIFY',
        testedSha: landSha,
        testedTreeSha: landTreeSha,
        landedSha: landSha,
        landedTreeSha: landTreeSha,
      },
    });
    assert.equal(landApplied.answer.accepted, true);
    await deliverIntegrationAftermath(
      { prisma: db, logger, mergeReceipts: receipts, tasks },
      landApplied.after,
      landApplied.answer.openItemId,
    );

    assert.equal(
      await prisma.session.count({ where: { taskId: t3StrictId } }),
      1,
      'T3 (waitForUpstream=true) must dispatch once T1 receives its main (upstream_ref) receipt',
    );
  });

  // ── 3. Cross-runner independent staging, LANDING_WORK_READY dedupe, batch submit & F1 fuse ──
  await t.test('3. Cross-runner holding-ref staging, deduped LANDING_WORK_READY wake, batch landing_submit_candidate, reachability checks, and F1 spend metering', async () => {
    const repoUrl = `https://example.invalid/p2b-cross-${RUN}.git`;
    const runnerA = await createRunnerWorkspace(prisma, { ownerId, name: 'runner-a', repoUrl, workDir: '/tmp/p2b-a' });
    const runnerB = await createRunnerWorkspace(prisma, { ownerId, name: 'runner-b', repoUrl, workDir: '/tmp/p2b-b' });
    const runnerC = await createRunnerWorkspace(prisma, { ownerId, name: 'runner-c', repoUrl, workDir: '/tmp/p2b-c' });

    const projectId = randomUUID();
    await prisma.project.create({
      data: {
        id: projectId,
        ownerId,
        title: `Cross-Runner Batch ${RUN}`,
        goal: 'Stage independent tasks on Runner A and B, batch on Runner C',
        status: ProjectStatus.OPEN,
        startedAt: new Date(),
        convergenceThresholds: { maxSessionsOpenedPerDay: 2 },
      },
    });
    await prisma.projectRuntime.upsert({ where: { projectId }, create: { projectId }, update: {} });
    const coordinatorSessionId = await createStandingCoordinator(prisma, {
      ownerId,
      runnerId: runnerC.runnerId,
      workspaceId: runnerC.workspaceId,
      title: `Cross-Runner Batch ${RUN}`,
      projectId,
    });
    await prisma.projectLandingPolicy.create({
      data: {
        projectId,
        ownerId,
        authority: 'AUTOMATIC',
        policyText: 'Batch independent tasks and verify once on main.',
        hardGuardrails: [],
        policyRevision: 1,
        confirmedAt: new Date(),
        confirmedByUserId: ownerId,
      },
    });

    const baseSha = sha('0');
    const shaA = sha('4');
    const shaB = sha('5');
    const shaUnstaged = sha('6');

    const taskA = await createSettledCodeTask(prisma, {
      ownerId,
      projectId,
      runnerId: runnerA.runnerId,
      workspaceId: runnerA.workspaceId,
      title: 'Independent Task A on Runner A',
      baseSha,
      branchSha: shaA,
    });
    const taskB = await createSettledCodeTask(prisma, {
      ownerId,
      projectId,
      runnerId: runnerB.runnerId,
      workspaceId: runnerB.workspaceId,
      title: 'Independent Task B on Runner B',
      baseSha,
      branchSha: shaB,
    });
    const taskUnstaged = await createSettledCodeTask(prisma, {
      ownerId,
      projectId,
      runnerId: runnerA.runnerId,
      workspaceId: runnerA.workspaceId,
      title: 'Unstaged Task C',
      baseSha,
      branchSha: shaUnstaged,
    });

    // Enqueue STAGE_TASK for Task A and Task B (independent -> refs/heads/orbit/task/<taskId>).
    // Note: on the starting beat, taskA's enqueueForDoneTask also backfills taskB & taskUnstaged,
    // so we cancel taskUnstaged's queued job to test unstaged reachability refusal cleanly.
    const qA = await prisma.$transaction((tx) => enqueueForDoneTask(tx, ownerId, taskA.taskId));
    assert.equal(qA.enqueued, true);
    if (!qA.enqueued) throw new Error('expected STAGE_TASK for A');
    assert.equal(qA.kind, 'STAGE_TASK');

    await prisma.projectIntegrationJob.updateMany({
      where: { taskId: taskUnstaged.taskId, state: 'QUEUED' },
      data: { state: 'CANCELLED', finishedAt: new Date() },
    });

    const jobA = await prisma.projectIntegrationJob.findFirstOrThrow({
      where: { taskId: taskA.taskId, kind: 'STAGE_TASK' },
    });
    const jobB = await prisma.projectIntegrationJob.findFirstOrThrow({
      where: { taskId: taskB.taskId, kind: 'STAGE_TASK' },
    });
    assert.equal(jobA.targetRef, taskHoldingRef(taskA.taskId), 'independent Task A must target refs/heads/orbit/task/<taskId>');
    assert.equal(jobB.targetRef, taskHoldingRef(taskB.taskId), 'independent Task B must target refs/heads/orbit/task/<taskId>');

    // Runner A and Runner B claim their respective STAGE_TASK jobs concurrently.
    const [claimedA, claimedB] = await Promise.all([
      dispatchIntegrationJobs(db, { runnerId: runnerA.runnerId, leaseOwner: 'lease-a', draining: false, capabilities: RUNNER_CAPS }),
      dispatchIntegrationJobs(db, { runnerId: runnerB.runnerId, leaseOwner: 'lease-b', draining: false, capabilities: RUNNER_CAPS }),
    ]);
    const cmdA = claimedA.find((c) => c.jobId === jobA.id);
    const cmdB = claimedB.find((c) => c.jobId === jobB.id);
    assert.ok(cmdA, 'Runner A must claim Task A STAGE_TASK');
    assert.ok(cmdB, 'Runner B must claim Task B STAGE_TASK');
    assert.deepEqual(cmdA.checks, []);
    assert.deepEqual(cmdB.checks, []);

    // Complete Task A STAGE_TASK -> holding ref writes NO SessionMergeReceipt, emits 1st LANDING_WORK_READY wake.
    const resA = await applyIntegrationJobResult(db, {
      jobId: cmdA.jobId,
      runnerId: runnerA.runnerId,
      ownerId,
      body: {
        claimGeneration: cmdA.claimGeneration,
        leaseOwner: 'lease-a',
        state: 'LANDED',
        phase: 'VERIFY',
        sourceSha: shaA,
        upstreamSha: baseSha,
        testedSha: shaA,
        testedTreeSha: sha('7'),
        landedSha: shaA,
        landedTreeSha: sha('7'),
      },
    });
    assert.equal(resA.answer.receiptIds.length, 0, 'holding-ref STAGE_TASK must not write a staging SessionMergeReceipt');
    assert.equal(resA.after?.stagedProjectId, projectId);
    assert.equal(resA.after?.stagedBranchTaskId, undefined);

    await deliverIntegrationAftermath({ prisma: db, logger, mergeReceipts: receipts }, resA.after, null);

    const wakes1 = await prisma.projectCoordinatorWake.findMany({
      where: { projectId, event: 'LANDING_WORK_READY' },
      orderBy: { createdAt: 'asc' },
    });
    assert.equal(wakes1.length, 1, 'settling Task A must emit LANDING_WORK_READY');
    assert.equal(wakes1[0]!.status, 'DELIVERED');
    assert.equal((wakes1[0]!.detail as { taskCount?: number }).taskCount, 1);

    // Replaying LANDING_WORK_READY for the exact same staged digest is deduped (ALREADY_AWAKE).
    const replay = await landingWorkReady.afterCommit([projectId]);
    assert.equal(replay.length, 1);
    assert.equal(replay[0]!.outcome, 'ALREADY_AWAKE', 'same (projectId, stagedDigest) must dedupe');

    // Complete Task B STAGE_TASK -> digest moves to [A, B], emitting 2nd LANDING_WORK_READY wake.
    const resB = await applyIntegrationJobResult(db, {
      jobId: cmdB.jobId,
      runnerId: runnerB.runnerId,
      ownerId,
      body: {
        claimGeneration: cmdB.claimGeneration,
        leaseOwner: 'lease-b',
        state: 'LANDED',
        phase: 'VERIFY',
        sourceSha: shaB,
        upstreamSha: baseSha,
        testedSha: shaB,
        testedTreeSha: sha('8'),
        landedSha: shaB,
        landedTreeSha: sha('8'),
      },
    });
    await deliverIntegrationAftermath({ prisma: db, logger, mergeReceipts: receipts }, resB.after, null);

    const wakes2 = await prisma.projectCoordinatorWake.findMany({
      where: { projectId, event: 'LANDING_WORK_READY' },
      orderBy: { createdAt: 'asc' },
    });
    assert.equal(wakes2.length, 2, 'settling Task B moves digest and emits a second LANDING_WORK_READY');
    assert.equal((wakes2[1]!.detail as { taskCount?: number }).taskCount, 2);

    const coordTurns = await prisma.conversationTurn.findMany({
      where: { sessionId: coordinatorSessionId },
      orderBy: { seq: 'asc' },
      select: { content: true },
    });
    assert.ok(
      coordTurns.some((turn) => (turn.content ?? '').includes('landing_submit_candidate')),
      'LANDING_WORK_READY delivery must prompt the Coordinator with landing_submit_candidate',
    );

    // Authorization & reachability refusal checks on POST /runner/projects/:id/landings/candidates:
    // (a) Non-coordinator session (task work session) refused 403.
    const nonCoordRes = await call(
      server!,
      'POST',
      `/api/runner/projects/${uuidToBase62(projectId)}/landings/candidates`,
      runnerC.runnerToken,
      { taskIds: [uuidToBase62(taskA.taskId)] },
      { 'x-orbit-session-id': taskA.sessionId },
    );
    assert.equal(nonCoordRes.status, 403);

    // (b) Cross-tenant runner refused 404.
    const crossTenantRes = await call(
      server!,
      'POST',
      `/api/runner/projects/${uuidToBase62(projectId)}/landings/candidates`,
      otherRunner.runnerToken,
      { taskIds: [uuidToBase62(taskA.taskId)] },
      { 'x-orbit-session-id': coordinatorSessionId },
    );
    assert.equal(crossTenantRes.status, 404);

    // (c) Unstaged task refused 409 CANDIDATE_SOURCE_COMMIT_UNREACHABLE.
    const unstagedRes = await call(
      server!,
      'POST',
      `/api/runner/projects/${uuidToBase62(projectId)}/landings/candidates`,
      runnerC.runnerToken,
      { taskIds: [uuidToBase62(taskUnstaged.taskId)] },
      { 'x-orbit-session-id': coordinatorSessionId },
    );
    assert.equal(unstagedRes.status, 409);
    assert.equal((unstagedRes.json as { code?: string }).code, 'CANDIDATE_SOURCE_COMMIT_UNREACHABLE');

    // (d) Coordinator submits cross-runner batch [Task A, Task B] -> 201 PREPARING!
    const batchRes = await call(
      server!,
      'POST',
      `/api/runner/projects/${uuidToBase62(projectId)}/landings/candidates`,
      runnerC.runnerToken,
      {
        taskIds: [uuidToBase62(taskA.taskId), uuidToBase62(taskB.taskId)],
        note: 'Batch independent tasks A and B',
      },
      { 'x-orbit-session-id': coordinatorSessionId },
    );
    assert.equal(batchRes.status, 201, `expected 201, got ${batchRes.status}: ${JSON.stringify(batchRes.json)}`);
    const batch = batchRes.json as {
      projectId: string;
      candidateId: string;
      prepareJobId: string;
      upstreamRef: string;
      state: string;
      sourceTaskIds: string[];
      sourceCommits: Array<{ taskId?: string; sha: string; ref: string }>;
    };
    assert.equal(batch.projectId, uuidToBase62(projectId));
    assert.equal(batch.state, 'PREPARING');
    assert.equal(batch.upstreamRef, 'refs/heads/main');
    assert.deepEqual(batch.sourceTaskIds, [uuidToBase62(taskA.taskId), uuidToBase62(taskB.taskId)]);
    assert.deepEqual(
      batch.sourceCommits.map(({ taskId, sha, ref }) => ({ taskId, sha, ref })),
      [
        { taskId: uuidToBase62(taskA.taskId), sha: shaA, ref: taskHoldingRef(taskA.taskId) },
        { taskId: uuidToBase62(taskB.taskId), sha: shaB, ref: taskHoldingRef(taskB.taskId) },
      ],
    );

    // Runner C (distinct from Runner A and Runner B) claims PREPARE_CANDIDATE with both holding refs.
    const claimedC = await dispatchIntegrationJobs(db, {
      runnerId: runnerC.runnerId,
      leaseOwner: 'lease-c',
      draining: false,
      capabilities: RUNNER_CAPS,
    });
    const prepCmd = claimedC.find((c) => c.jobId === toUuid(batch.prepareJobId));
    assert.ok(prepCmd, 'Runner C must claim PREPARE_CANDIDATE for cross-runner batch');
    assert.equal(prepCmd.kind, 'PREPARE_CANDIDATE');
    assert.deepEqual(prepCmd.candidateSourceCommits, [
      { taskId: taskA.taskId, sha: shaA, ref: taskHoldingRef(taskA.taskId) },
      { taskId: taskB.taskId, sha: shaB, ref: taskHoldingRef(taskB.taskId) },
    ]);

    // While live candidate covers [Task A, Task B], LANDING_WORK_READY produces null (no duplicate wake).
    assert.equal(
      await landingWorkReady.factFor(projectId),
      null,
      'live ProjectLandingCandidate covering all staged tasks must suppress LANDING_WORK_READY',
    );

    // F1 spend metering incremented immediately on submission (limit = 2, currently 1).
    const spend1 = await convergence.assessSpend(projectId);
    assert.equal(spend1.spend.sessionsOpened, 1, 'landing_submit_candidate must increment F1 sessionsOpened');
    assert.equal(spend1.paused, false);

    // Owner can also submit directly via POST /projects/:id/landings/candidates (commits[] form).
    const ownerSubmitRes = await call(
      server!,
      'POST',
      `/api/projects/${uuidToBase62(projectId)}/landings/candidates`,
      ownerJwt,
      {
        commits: [{ taskId: uuidToBase62(taskA.taskId), sha: shaA, ref: taskHoldingRef(taskA.taskId) }],
        note: 'Owner direct submission',
      },
    );
    assert.equal(ownerSubmitRes.status, 201, `expected 201 for owner submission, got ${ownerSubmitRes.status}: ${JSON.stringify(ownerSubmitRes.json)}`);
    const ownerSubmit = ownerSubmitRes.json as { projectId: string; candidateId: string };
    assert.equal(ownerSubmit.projectId, uuidToBase62(projectId));
    const batchAfterOwnerSubmit = await prisma.projectLandingCandidate.findUniqueOrThrow({
      where: { id: toUuid(batch.candidateId) },
    });
    assert.equal(batchAfterOwnerSubmit.state, 'SUPERSEDED', 'owner submitCandidate supersedes active PREPARING candidate');

    // Third submission by Coordinator crosses maxSessionsOpenedPerDay = 2 -> trips F1 fuse!
    const thirdRes = await call(
      server!,
      'POST',
      `/api/runner/projects/${uuidToBase62(projectId)}/landings/candidates`,
      runnerC.runnerToken,
      { commits: [{ sha: shaB }] },
      { 'x-orbit-session-id': coordinatorSessionId },
    );
    assert.equal(thirdRes.status, 201);
    const third = thirdRes.json as { projectId: string; candidateId: string };
    assert.equal(third.projectId, uuidToBase62(projectId));
    const ownerCandAfterThird = await prisma.projectLandingCandidate.findUniqueOrThrow({
      where: { id: toUuid(ownerSubmit.candidateId) },
    });
    assert.equal(ownerCandAfterThird.state, 'SUPERSEDED', 'newer submitCandidate supersedes prior candidate on same serialKey');
    const spendOver = await convergence.assessSpend(projectId);
    assert.equal(spendOver.spend.sessionsOpened, 3);
    assert.equal(spendOver.paused, true);
    assert.equal(spendOver.reason, 'SESSIONS_OPENED');

    // Ensure fuse episode is open (either opened by apiserver's ProjectFuseService or evaluated now).
    const openEpisode = await prisma.projectFuseEpisode.findFirst({
      where: { projectId, resumedAt: null },
      select: { id: true },
    });
    assert.ok(openEpisode, 'exceeding maxSessionsOpenedPerDay via landing_submit_candidate must open F1 ProjectFuseEpisode');

    // Subsequent Coordinator submission while paused is refused 409 PROJECT_FUSE_PAUSED!
    const pausedRes = await call(
      server!,
      'POST',
      `/api/runner/projects/${uuidToBase62(projectId)}/landings/candidates`,
      runnerC.runnerToken,
      { taskIds: [uuidToBase62(taskA.taskId)] },
      { 'x-orbit-session-id': coordinatorSessionId },
    );
    assert.equal(pausedRes.status, 409);
    assert.equal((pausedRes.json as { code?: string }).code, 'PROJECT_FUSE_PAUSED');
    // Touch fuse reference so TypeScript keeps it used cleanly.
    assert.ok(fuse);
  });

  // ── 4. Rev 45 line-sync hold preserved when STAGE_TASK hits MAIN_SYNC conflict ──────────────
  await t.test('4. STAGE_TASK MAIN_SYNC conflict preserves rev 45 line-sync hold until sync fix task stages cleanly', async () => {
    const repoUrl = `https://example.invalid/p2b-mainsync-${RUN}.git`;
    const r = await createRunnerWorkspace(prisma, {
      ownerId,
      name: 'mainsync-runner',
      repoUrl,
      workDir: '/tmp/p2b-mainsync',
    });

    const projectId = randomUUID();
    const projectTitle = `MainSync Stage ${RUN}`;
    const branchRef = projectBranchRef(projectId, projectTitle);
    await prisma.project.create({
      data: { id: projectId, ownerId, title: projectTitle, goal: 'Preserve rev 45 MAIN_SYNC hold', status: ProjectStatus.OPEN, startedAt: new Date() },
    });
    await prisma.projectRuntime.upsert({ where: { projectId }, create: { projectId }, update: {} });
    await createStandingCoordinator(prisma, {
      ownerId,
      runnerId: r.runnerId,
      workspaceId: r.workspaceId,
      title: projectTitle,
      projectId,
    });
    await prisma.projectLandingPolicy.create({
      data: {
        projectId,
        ownerId,
        authority: 'AUTOMATIC',
        policyText: 'Stage on project branch.',
        hardGuardrails: [],
        policyRevision: 1,
        confirmedAt: new Date(),
        confirmedByUserId: ownerId,
      },
    });
    await prisma.projectCodebase.create({
      data: {
        ownerId,
        projectId,
        canonicalRepoUrl: canonicalRepoUrl(repoUrl)!,
        upstreamRef: 'refs/heads/main',
        integrationRef: branchRef,
        integrationRefSource: 'EXPLICIT',
        integrationStartedAt: new Date(),
        refAuthority: 'REMOTE',
        remoteName: 'origin',
      },
    });

    const t1 = await createSettledCodeTask(prisma, {
      ownerId,
      projectId,
      runnerId: r.runnerId,
      workspaceId: r.workspaceId,
      title: 'Staged Task 1 (hits MAIN_SYNC)',
      baseSha: sha('1'),
      branchSha: sha('2'),
    });
    const t2 = await createSettledCodeTask(prisma, {
      ownerId,
      projectId,
      runnerId: r.runnerId,
      workspaceId: r.workspaceId,
      title: 'Staged Task 2 (held behind line-sync)',
      baseSha: sha('1'),
      branchSha: sha('3'),
    });

    const q1 = await prisma.$transaction((tx) => enqueueForDoneTask(tx, ownerId, t1.taskId));
    const q2 = await prisma.$transaction((tx) => enqueueForDoneTask(tx, ownerId, t2.taskId));
    assert.equal(q1.enqueued && q1.kind, 'STAGE_TASK');
    assert.equal(q2.enqueued && q2.kind, 'STAGE_TASK');

    // Claim Task 1's STAGE_TASK and report MAIN_SYNC conflict.
    const claimed1 = await dispatchIntegrationJobs(db, {
      runnerId: r.runnerId,
      leaseOwner: 'sync-lease-1',
      draining: false,
      capabilities: RUNNER_CAPS,
    });
    assert.equal(claimed1.length, 1);
    const cmd1 = claimed1[0]!;
    assert.equal(cmd1.kind, 'STAGE_TASK');

    const conflictApplied = await applyIntegrationJobResult(db, {
      jobId: cmd1.jobId,
      runnerId: r.runnerId,
      ownerId,
      body: {
        claimGeneration: cmd1.claimGeneration,
        leaseOwner: 'sync-lease-1',
        state: 'CONFLICT',
        phase: 'MAIN_SYNC',
        sourceSha: sha('2'),
        targetShaBefore: sha('1'),
        upstreamSha: sha('9'),
        conflicts: ['src/shared.ts'],
      },
    });
    assert.equal(conflictApplied.answer.accepted, true);
    assert.ok(conflictApplied.answer.openItemId, 'MAIN_SYNC conflict must open rev 45 line-sync item');

    const serialKey = `${canonicalRepoUrl(repoUrl)}#${branchRef}`;
    const lineSyncItem = await prisma.projectOpenItem.findUniqueOrThrow({
      where: { id: conflictApplied.answer.openItemId! },
      select: { id: true, kind: true, state: true, taskId: true, workSessionId: true, dedupeKey: true, assignee: true },
    });
    assert.equal(lineSyncItem.kind, 'INTEGRATION_CONFLICT');
    assert.equal(lineSyncItem.state, 'OPEN');
    assert.equal(lineSyncItem.taskId, null, 'line-sync item must be project-branch level (taskId = null)');
    assert.equal(lineSyncItem.workSessionId, null, 'MAIN_SYNC conflict must not be handed to author work session');
    assert.equal(lineSyncItem.dedupeKey, lineSyncDedupeKey(serialKey));
    assert.equal(lineSyncItem.assignee, 'COORDINATOR');

    // Verify a held STAGE_TASK generation was queued for Task 1 behind the line-sync hold.
    const heldJobs = await prisma.projectIntegrationJob.findMany({
      where: { taskId: t1.taskId, kind: 'STAGE_TASK', state: 'QUEUED' },
    });
    assert.equal(heldJobs.length, 1, 'Task 1 must have a held STAGE_TASK generation queued behind MAIN_SYNC');

    // Neither Task 1's held STAGE_TASK nor Task 2's STAGE_TASK can be claimed while IMS:<serialKey> is OPEN.
    const heldClaim = await dispatchIntegrationJobs(db, {
      runnerId: r.runnerId,
      leaseOwner: 'sync-lease-2',
      draining: false,
      capabilities: RUNNER_CAPS,
    });
    assert.deepEqual(heldClaim, [], 'lineSyncHoldSql must hold all non-sync STAGE_TASK jobs on the conflicted branch');

    // Coordinator files a sync fix task pointing at the open line-sync item (`fixesOpenItemId`).
    const syncTask = await createSettledCodeTask(prisma, {
      ownerId,
      projectId,
      runnerId: r.runnerId,
      workspaceId: r.workspaceId,
      title: 'Sync main into project branch',
      baseSha: sha('9'),
      branchSha: sha('d'),
      fixesOpenItemId: lineSyncItem.id,
    });
    // Use settleDeliveredIdentityAfterFinish path (or enqueueForDoneTask) to queue its STAGE_TASK.
    const qSync = await prisma.$transaction((tx) => enqueueForDoneTask(tx, ownerId, syncTask.taskId));
    assert.equal(qSync.enqueued && qSync.kind, 'STAGE_TASK');

    // Sync fix task IS let through the hold and claimed!
    const claimedSync = await dispatchIntegrationJobs(db, {
      runnerId: r.runnerId,
      leaseOwner: 'sync-lease-3',
      draining: false,
      capabilities: RUNNER_CAPS,
    });
    assert.equal(claimedSync.length, 1, 'sync fix task must pass through lineSyncHoldSql');
    assert.equal(claimedSync[0]!.jobId, qSync.enqueued ? qSync.jobId : '');

    // Complete sync fix task STAGE_TASK -> resolves line-sync item and lifts hold!
    const syncRes = await applyIntegrationJobResult(db, {
      jobId: claimedSync[0]!.jobId,
      runnerId: r.runnerId,
      ownerId,
      body: {
        claimGeneration: claimedSync[0]!.claimGeneration,
        leaseOwner: 'sync-lease-3',
        state: 'LANDED',
        phase: 'VERIFY',
        sourceSha: sha('d'),
        targetShaBefore: sha('1'),
        upstreamSha: sha('9'),
        testedSha: sha('e'),
        testedTreeSha: sha('f'),
        landedSha: sha('e'),
        landedTreeSha: sha('f'),
      },
    });
    assert.equal(syncRes.answer.accepted, true);

    const closedItem = await prisma.projectOpenItem.findUniqueOrThrow({
      where: { id: lineSyncItem.id },
      select: { state: true, resolution: true },
    });
    assert.equal(closedItem.state, 'RESOLVED');
    assert.equal(closedItem.resolution, 'LANDED');

    // Hold is now lifted: queued STAGE_TASK jobs (Task 2 / Task 1 held) are claimable again!
    const resumedClaim = await dispatchIntegrationJobs(db, {
      runnerId: r.runnerId,
      leaseOwner: 'sync-lease-4',
      draining: false,
      capabilities: RUNNER_CAPS,
    });
    assert.equal(resumedClaim.length, 1, 'lifting line-sync hold must immediately release queued STAGE_TASK jobs');
    assert.equal(resumedClaim[0]!.kind, 'STAGE_TASK');
    // The owner's stop door ends a queued STAGE_TASK, and leaves its task DONE.
    const openItems = new ProjectOpenItemService(db, sessions);
    const [queuedStage] = await prisma.projectIntegrationJob.findMany({
      where: { projectId, kind: 'STAGE_TASK', state: 'QUEUED' },
    });
    assert.ok(queuedStage?.taskId, 'one STAGE_TASK is still queued behind the claimed one');
    const stopped = await openItems.stopTaskIntegrationAsOwner(ownerId, projectId, queuedStage.taskId, undefined);
    assert.deepEqual([stopped.jobId, stopped.state], [queuedStage.id, 'CANCELLED']);
    assert.equal((await prisma.projectIntegrationJob.findUniqueOrThrow({ where: { id: queuedStage.id } })).state, 'CANCELLED');
    assert.equal((await prisma.task.findUniqueOrThrow({ where: { id: queuedStage.taskId } })).status, TaskStatus.DONE);
    // Touch settleDeliveredIdentityAfterFinish import reference via a no-op non-task session check.
    const noopSettle = await prisma.$transaction((tx) => settleDeliveredIdentityAfterFinish(tx, null));
    assert.equal(noopSettle, null);
  });
});
