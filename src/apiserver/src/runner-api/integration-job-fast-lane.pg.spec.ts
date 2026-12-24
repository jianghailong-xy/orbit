/**
 * Phase 0a: Fast-lane concurrency slots (+2 per runner) for lightweight git control jobs
 * (`STAGE_TASK`, `PREPARE_CANDIDATE`, `LAND_CANDIDATE`, `OBSERVE_LANDING`) in `claimOne`
 * and `claimObservation`.
 *
 * Proves against real PostgreSQL:
 *  1. Self-hosted runner saturated by `LANDING_STEP_SHELL` (4/4 normal slots):
 *     - an extra `LANDING_STEP_SHELL` stays `QUEUED`;
 *     - `PREPARE_CANDIDATE` and `LAND_CANDIDATE` are claimed immediately into the +2 fast-lane slots;
 *     - a 3rd simultaneous fast-lane job (`STAGE_TASK` / `OBSERVE_LANDING`) waits `QUEUED` while both
 *       fast-lane slots are occupied;
 *     - once the 2 fast-lane jobs finish (normal slots still 4/4 saturated), `STAGE_TASK` and
 *       `OBSERVE_LANDING` are claimed immediately while the extra `LANDING_STEP_SHELL` still waits;
 *     - freeing 1 normal slot while both fast-lane slots stay busy lets the extra `LANDING_STEP_SHELL`
 *       claim immediately (fast-lane jobs never starve the normal pool).
 *  2. Priority & J1 exclusivity:
 *     - `PREPARE_CANDIDATE`, `STAGE_TASK`, and `OBSERVE_LANDING` are claimed ahead of older
 *       claimable `LANDING_STEP_SHELL` jobs;
 *     - fast-lane jobs still respect `serial_key` J1 exclusivity when another job with the same
 *       `serial_key` is `RUNNING`.
 *  3. Managed Cloud Runner (2 normal + 2 fast-lane):
 *     - saturating 2 `LANDING_STEP_SHELL` slots holds a 3rd `LANDING_STEP_SHELL` `QUEUED` (heavy
 *       jobs never consume the +2 fast-lane slots), while `PREPARE_CANDIDATE` and `LAND_CANDIDATE`
 *       claim immediately and a 3rd simultaneous fast-lane job (`STAGE_TASK`) waits.
 *
 *   bash scripts/run-pg-spec.sh src/apiserver/src/runner-api/integration-job-fast-lane.pg.spec.ts
 */
import assert from 'node:assert/strict';
import { createHash, randomUUID } from 'node:crypto';
import { test } from 'node:test';

import {
  CreatorType,
  PrismaClient,
  ProjectStatus,
  RunnerStatus,
  SessionDispatchOrigin,
  TaskCompletionCriterion,
} from '@prisma/client';
import { AgentProvider } from '@orbit/shared';
import { Client } from 'pg';

import { prismaClientFor } from '../prisma/prisma-client';
import type { PrismaService } from '../prisma/prisma.service';
import {
  assertCoordinatorPgUrlIsIsolated,
  verifyCoordinatorPgIdentity,
} from '../projects/coordinator-pg-test-safety';
import { ensureLandingSession } from '../projects/landing-session';
import {
  INTEGRATION_JOB_CLAIM,
  INTEGRATION_OBSERVE_CLAIM,
  INTEGRATION_PROGRESS_V2,
  MANAGED_RUNNER_MAX_CONCURRENT_INTEGRATION_JOBS,
  SELF_HOSTED_MAX_CONCURRENT_INTEGRATION_JOBS,
} from '../projects/project-integration-job';
import { reconcileMachineFromWorkspace } from '../workspaces/workspace-machine';
import { dispatchIntegrationJobs } from './integration-job-relay';

const URL = process.env.COORDINATOR_PG_URL;
const skip = !URL;
const SHA = (ch: string) => ch.repeat(40);
const CAP_BASE = [INTEGRATION_JOB_CLAIM, INTEGRATION_PROGRESS_V2];
const CAP_OBSERVE = [INTEGRATION_JOB_CLAIM, INTEGRATION_OBSERVE_CLAIM, INTEGRATION_PROGRESS_V2];

interface RunnerWorld {
  ownerId: string;
  runnerId: string;
  workspaceId: string;
  machineId: string;
  projectId: string;
  codebaseId: string;
  repoUrl: string;
  baseSessionId: string;
  createSettledTask: (label: string) => Promise<{ taskId: string; sessionId: string }>;
  createCandidate: (opts: {
    state: 'PREPARING' | 'VERIFYING' | 'LANDING';
    serialKey: string;
    stepStatus?: 'PENDING' | 'RUNNING' | 'PASSED';
  }) => Promise<{ landingId: string; candidateId: string; stepId: string }>;
  createJob: (opts: {
    kind:
      | 'LANDING_STEP_SHELL'
      | 'PREPARE_CANDIDATE'
      | 'LAND_CANDIDATE'
      | 'STAGE_TASK'
      | 'OBSERVE_LANDING'
      | 'LAND_TASK';
    state: 'QUEUED' | 'RUNNING';
    serialKey: string;
    sessionId?: string | null;
    taskId?: string | null;
    landingId?: string | null;
    createdAt?: Date;
    generation?: number;
  }) => Promise<{ id: string }>;
  markTerminal: (jobId: string, state: 'READY' | 'LANDED' | 'OBSERVED') => Promise<void>;
}

async function createRunnerWorld(
  db: PrismaClient,
  opts: { managed?: boolean; maxConcurrent?: number },
): Promise<RunnerWorld> {
  const tag = randomUUID().slice(0, 8);
  const ownerId = randomUUID();
  const runnerId = randomUUID();
  const workspaceId = randomUUID();
  const projectId = randomUUID();
  const codebaseId = randomUUID();
  const repoUrl = `https://github.com/acme/fast-lane-${tag}`;

  await db.user.create({
    data: {
      id: ownerId,
      email: `fast-lane-${tag}-${ownerId}@test.invalid`,
      name: `FastLane ${tag}`,
      passwordHash: 'x',
    },
  });

  await db.runner.create({
    data: {
      id: runnerId,
      ownerId,
      name: `fast-lane-runner-${tag}`,
      tokenHash: createHash('sha256').update(`tok-${runnerId}`).digest('hex'),
      status: RunnerStatus.ONLINE,
      maxConcurrent: opts.maxConcurrent ?? SELF_HOSTED_MAX_CONCURRENT_INTEGRATION_JOBS,
      capabilities: CAP_OBSERVE,
      capabilitiesReportedAt: new Date(),
      lastHeartbeatAt: new Date(),
    },
  });

  if (opts.managed) {
    await db.managedRunner.create({
      data: {
        ownerId,
        runnerId,
        backend: 'kubernetes',
        clusterKey: `cluster-${tag}`,
        namespace: 'orbit-test',
        pvcName: `mr-data-${runnerId}`,
      },
    });
  }

  await db.workspace.create({
    data: {
      id: workspaceId,
      ownerId,
      runnerId,
      name: `fast-lane-ws-${tag}`,
      workDir: `/srv/fast-lane-${tag}`,
      repoUrl,
      enabled: true,
    },
  });
  await reconcileMachineFromWorkspace(db, workspaceId);
  const machine = await db.workspaceMachine.findFirstOrThrow({
    where: { workspaceId, runnerId },
    select: { id: true },
  });

  const baseSessionId = randomUUID();
  await db.session.create({
    data: {
      id: baseSessionId,
      ownerId,
      creatorId: ownerId,
      workspaceId,
      assignedRunnerId: runnerId,
      workspaceMachineId: machine.id,
      title: `Coordinator ${tag}`,
      prompt: 'Coordinate fast-lane test',
      provider: AgentProvider.CODEX,
      engine: AgentProvider.CODEX,
      model: 'gpt-5-codex',
      dispatchOrigin: SessionDispatchOrigin.USER,
      openedBy: 'COORDINATOR',
      finishedAt: new Date(Date.now() - 60_000),
    },
  });

  await db.project.create({
    data: {
      id: projectId,
      ownerId,
      title: `FastLane Project ${tag}`,
      status: ProjectStatus.OPEN,
      coordinatorSessionId: baseSessionId,
      coordinatorWorkspaceId: workspaceId,
    },
  });
  await db.projectRuntime.upsert({ where: { projectId }, create: { projectId }, update: {} });

  await db.projectCodebase.create({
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
      deliveryMode: 'PLATFORM',
      refAuthority: 'REMOTE',
    },
  });

  await db.projectLandingPolicy.create({
    data: {
      projectId,
      ownerId,
      policyText: 'Fast-lane test landing policy.',
      authority: 'AUTOMATIC',
      policyRevision: 1,
      confirmedAt: new Date(),
      confirmedByUserId: ownerId,
      hardGuardrails: [],
    },
  });

  let nextEpisode = 1;
  let nextGen = 1;
  const prismaService = db as unknown as PrismaService;

  return {
    ownerId,
    runnerId,
    workspaceId,
    machineId: machine.id,
    projectId,
    codebaseId,
    repoUrl,
    baseSessionId,

    async createSettledTask(label: string) {
      const taskId = randomUUID();
      const sessionId = randomUUID();
      const branch = `orbit/fast-lane-${label}-${randomUUID().slice(0, 6)}`;
      await db.task.create({
        data: {
          id: taskId,
          ownerId,
          creatorType: CreatorType.USER,
          creatorId: ownerId,
          projectId,
          title: `Task ${label}`,
          acceptanceCriteria: 'Done',
          completionCriterion: TaskCompletionCriterion.EXECUTABLE,
          acceptanceCommand: 'true',
          acceptanceExpectedExitCode: 0,
          status: 'DONE',
          deliveredSha: SHA('1'),
          deliveredBaseSha: SHA('a'),
          deliveredBranch: branch,
        },
      });
      await db.session.create({
        data: {
          id: sessionId,
          ownerId,
          creatorId: ownerId,
          taskId,
          workspaceId,
          assignedRunnerId: runnerId,
          workspaceMachineId: machine.id,
          title: `Session ${label}`,
          prompt: `Run ${label}`,
          provider: AgentProvider.CODEX,
          engine: AgentProvider.CODEX,
          model: 'gpt-5-codex',
          dispatchOrigin: SessionDispatchOrigin.PROJECT_COORDINATOR,
          branch,
          baseSha: SHA('a'),
          worktreeBranch: branch,
          startsTaskWork: true,
          finishedAt: new Date(Date.now() - 60_000),
          completedAt: new Date(Date.now() - 60_000),
        },
      });
      await db.task.update({ where: { id: taskId }, data: { deliveredSessionId: sessionId } });
      return { taskId, sessionId };
    },

    async createCandidate(cOpts) {
      const landingId = randomUUID();
      const candidateId = randomUUID();
      const planId = randomUUID();
      const stepId = randomUUID();
      const commitSha = SHA('c');
      const treeSha = SHA('d');
      await db.projectLanding.create({
        data: {
          id: landingId,
          ownerId,
          projectId,
          codebaseId,
          subject: 'CANDIDATE',
          episode: nextEpisode++,
          sessionId: randomUUID(),
        },
      });
      await ensureLandingSession(prismaService, landingId);
      await db.projectLandingCandidate.create({
        data: {
          id: candidateId,
          projectId,
          codebaseId,
          ownerId,
          landingId,
          serialKey: cOpts.serialKey,
          policyRevision: 1,
          upstreamRef: 'refs/heads/main',
          sourceTaskIds: [],
          sourceCommits: [],
          baseSha: SHA('a'),
          candidateRef: `refs/heads/orbit/candidate/${candidateId.slice(0, 8)}`,
          candidateCommitSha: commitSha,
          candidateTreeSha: treeSha,
          state: cOpts.state,
          gateVerdict: cOpts.state === 'LANDING' ? 'PASS' : null,
        },
      });
      await db.projectLandingPlan.create({
        data: {
          id: planId,
          candidateId,
          ownerId,
          candidateCommitSha: commitSha,
          candidateTreeSha: treeSha,
          riskLevel: 'LOW',
          rationale: 'Fast-lane test plan',
        },
      });
      await db.projectLandingPlanStep.create({
        data: {
          id: stepId,
          planId,
          candidateId,
          ownerId,
          stageIndex: 0,
          kind: 'SHELL',
          name: 'unit-check',
          why: 'Fast-lane test shell step',
          spec: { command: 'true', expectedExitCode: 0, timeoutSeconds: 60 },
          status: cOpts.stepStatus ?? (cOpts.state === 'LANDING' ? 'PASSED' : 'PENDING'),
        },
      });
      return { landingId, candidateId, stepId };
    },

    async createJob(jOpts) {
      const id = randomUUID();
      const now = new Date();
      const gen = jOpts.generation ?? nextGen++;
      await db.projectIntegrationJob.create({
        data: {
          id,
          projectId,
          codebaseId,
          ownerId,
          kind: jOpts.kind,
          generation: gen,
          state: jOpts.state,
          serialKey: jOpts.serialKey,
          idempotencyKey: `ij:v1:${jOpts.kind}:${id}:${gen}`,
          sessionId: jOpts.kind === 'OBSERVE_LANDING' ? null : (jOpts.sessionId ?? baseSessionId),
          taskId: jOpts.taskId ?? null,
          landingId: jOpts.landingId ?? null,
          targetRef: 'refs/heads/main',
          upstreamRef: 'refs/heads/main',
          sourceRef: jOpts.kind === 'OBSERVE_LANDING' ? 'refs/heads/main' : `refs/heads/orbit/src-${id.slice(0, 8)}`,
          runnerId: jOpts.state === 'RUNNING' ? runnerId : null,
          claimLeaseOwner: jOpts.state === 'RUNNING' ? `running-lease-${id}` : null,
          claimGeneration: jOpts.state === 'RUNNING' ? 1n : 0n,
          claimedAt: jOpts.state === 'RUNNING' ? now : null,
          heartbeatAt: jOpts.state === 'RUNNING' ? now : null,
          startedAt: jOpts.state === 'RUNNING' ? now : null,
          phase: jOpts.state === 'RUNNING' ? 'CHECK' : null,
          progressProtocol: jOpts.state === 'RUNNING' ? 'v2' : null,
          createdAt: jOpts.createdAt ?? now,
        },
      });
      return { id };
    },

    async markTerminal(jobId: string, state: 'READY' | 'LANDED' | 'OBSERVED') {
      await db.projectIntegrationJob.update({
        where: { id: jobId },
        data: {
          state,
          claimLeaseOwner: null,
          finishedAt: new Date(),
          ...(state === 'LANDED'
            ? { landedSha: SHA('e'), testedTreeSha: SHA('d'), landedTreeSha: SHA('d') }
            : {}),
        },
      });
    },
  };
}

test('Phase 0a: claimOne and claimObservation reserve +2 fast-lane slots for git control jobs', {
  skip,
  timeout: 300_000,
}, async (t) => {
  const url = URL!;
  assertCoordinatorPgUrlIsIsolated(url);
  const side = new Client({ connectionString: url, connectionTimeoutMillis: 5_000 });
  await side.connect();
  await verifyCoordinatorPgIdentity(side);
  const db: PrismaClient = prismaClientFor(url);
  const prisma = db as unknown as PrismaService;
  t.after(async () => {
    await db.$disconnect().catch(() => undefined);
    await side.end().catch(() => undefined);
  });

  await t.test('self-hosted runner saturated with LANDING_STEP_SHELL still claims +2 fast-lane jobs immediately while extra SHELL and 3rd fast-lane wait', async () => {
    const w = await createRunnerWorld(db, { maxConcurrent: SELF_HOSTED_MAX_CONCURRENT_INTEGRATION_JOBS });
    const baseMs = Date.now() - 30_000;

    // 1. Saturate all 4 normal slots with RUNNING LANDING_STEP_SHELL jobs.
    const runningShellIds: string[] = [];
    for (let i = 0; i < SELF_HOSTED_MAX_CONCURRENT_INTEGRATION_JOBS; i += 1) {
      const c = await w.createCandidate({
        state: 'VERIFYING',
        serialKey: `${w.repoUrl}#step:running-${i}`,
        stepStatus: 'RUNNING',
      });
      const j = await w.createJob({
        kind: 'LANDING_STEP_SHELL',
        state: 'RUNNING',
        serialKey: `${w.repoUrl}#step:running-${i}`,
        landingId: c.landingId,
      });
      await db.projectLandingPlanStep.update({ where: { id: c.stepId }, data: { integrationJobId: j.id } });
      runningShellIds.push(j.id);
    }

    // 2. Queue an extra (5th) LANDING_STEP_SHELL (oldest), plus PREPARE_CANDIDATE, LAND_CANDIDATE, and STAGE_TASK.
    const extraShellCand = await w.createCandidate({
      state: 'VERIFYING',
      serialKey: `${w.repoUrl}#step:queued-extra`,
      stepStatus: 'PENDING',
    });
    const extraShellJob = await w.createJob({
      kind: 'LANDING_STEP_SHELL',
      state: 'QUEUED',
      serialKey: `${w.repoUrl}#step:queued-extra`,
      landingId: extraShellCand.landingId,
      createdAt: new Date(baseMs),
    });
    await db.projectLandingPlanStep.update({
      where: { id: extraShellCand.stepId },
      data: { integrationJobId: extraShellJob.id },
    });

    const prepCand = await w.createCandidate({
      state: 'PREPARING',
      serialKey: `${w.repoUrl}#prepare:${randomUUID().slice(0, 6)}`,
    });
    const prepJob = await w.createJob({
      kind: 'PREPARE_CANDIDATE',
      state: 'QUEUED',
      serialKey: `${w.repoUrl}#prepare:${prepCand.candidateId}`,
      landingId: prepCand.landingId,
      createdAt: new Date(baseMs + 1_000),
    });

    const landCand = await w.createCandidate({
      state: 'LANDING',
      serialKey: `${w.repoUrl}::refs/heads/main`,
    });
    const landJob = await w.createJob({
      kind: 'LAND_CANDIDATE',
      state: 'QUEUED',
      serialKey: `${w.repoUrl}::refs/heads/main`,
      landingId: landCand.landingId,
      createdAt: new Date(baseMs + 2_000),
    });

    const stageTask = await w.createSettledTask('stage-3rd');
    const stageJob = await w.createJob({
      kind: 'STAGE_TASK',
      state: 'QUEUED',
      serialKey: `${w.repoUrl}#stage:${stageTask.taskId}`,
      sessionId: stageTask.sessionId,
      taskId: stageTask.taskId,
      createdAt: new Date(baseMs + 3_000),
    });

    // 3. First heartbeat: PREPARE_CANDIDATE and LAND_CANDIDATE claim immediately into the +2 fast-lane slots.
    const beat1 = await dispatchIntegrationJobs(prisma, {
      runnerId: w.runnerId,
      leaseOwner: `lease-1-${randomUUID()}`,
      draining: false,
      capabilities: CAP_OBSERVE,
    });
    assert.deepEqual(
      beat1.map((c) => c.kind),
      ['PREPARE_CANDIDATE', 'LAND_CANDIDATE'],
      'PREPARE_CANDIDATE and LAND_CANDIDATE must claim immediately via +2 fast-lane slots even when normal SHELL slots are saturated',
    );
    assert.deepEqual(beat1.map((c) => c.jobId), [prepJob.id, landJob.id]);

    // Extra LANDING_STEP_SHELL and 3rd fast-lane STAGE_TASK remain QUEUED.
    assert.equal(
      (await db.projectIntegrationJob.findUniqueOrThrow({ where: { id: extraShellJob.id } })).state,
      'QUEUED',
      'extra LANDING_STEP_SHELL must stay QUEUED while normal slots are saturated',
    );
    assert.equal(
      (await db.projectIntegrationJob.findUniqueOrThrow({ where: { id: stageJob.id } })).state,
      'QUEUED',
      '3rd fast-lane job must wait while the 2 fast-lane slots are occupied',
    );

    // 4. Queue OBSERVE_LANDING too and dispatch again while both fast-lane slots remain full.
    const observeJob = await w.createJob({
      kind: 'OBSERVE_LANDING',
      state: 'QUEUED',
      serialKey: `${w.repoUrl}#observe:${w.projectId}`,
      createdAt: new Date(baseMs + 4_000),
    });
    const beat2 = await dispatchIntegrationJobs(prisma, {
      runnerId: w.runnerId,
      leaseOwner: `lease-2-${randomUUID()}`,
      draining: false,
      capabilities: CAP_OBSERVE,
    });
    assert.equal(
      beat2.length,
      0,
      'once all 4 normal slots and both fast-lane slots are busy, 3rd fast-lane (STAGE_TASK/OBSERVE_LANDING) and extra SHELL must wait',
    );
    assert.equal((await db.projectIntegrationJob.findUniqueOrThrow({ where: { id: stageJob.id } })).state, 'QUEUED');
    assert.equal((await db.projectIntegrationJob.findUniqueOrThrow({ where: { id: observeJob.id } })).state, 'QUEUED');
    assert.equal((await db.projectIntegrationJob.findUniqueOrThrow({ where: { id: extraShellJob.id } })).state, 'QUEUED');

    // 5. Complete PREPARE_CANDIDATE and LAND_CANDIDATE while all 4 SHELL slots stay RUNNING:
    //    STAGE_TASK and OBSERVE_LANDING claim immediately into the freed +2 fast-lane slots.
    await w.markTerminal(prepJob.id, 'READY');
    await w.markTerminal(landJob.id, 'LANDED');
    const beat3 = await dispatchIntegrationJobs(prisma, {
      runnerId: w.runnerId,
      leaseOwner: `lease-3-${randomUUID()}`,
      draining: false,
      capabilities: CAP_OBSERVE,
    });
    assert.deepEqual(
      beat3.map((c) => c.kind),
      ['STAGE_TASK', 'OBSERVE_LANDING'],
      'STAGE_TASK and OBSERVE_LANDING must claim immediately once fast-lane slots free up, even while normal SHELL slots remain 4/4 saturated',
    );
    assert.deepEqual(beat3.map((c) => c.jobId), [stageJob.id, observeJob.id]);
    assert.equal(
      (await db.projectIntegrationJob.findUniqueOrThrow({ where: { id: extraShellJob.id } })).state,
      'QUEUED',
      'extra LANDING_STEP_SHELL must still stay QUEUED while normal slots are 4/4 saturated',
    );

    // 6. Free 1 of the 4 SHELL slots while STAGE_TASK and OBSERVE_LANDING remain RUNNING (fast-lane 2/2):
    //    extra LANDING_STEP_SHELL must claim immediately because fast-lane running jobs do not count against the normal cap.
    await w.markTerminal(runningShellIds[0], 'READY');
    const beat4 = await dispatchIntegrationJobs(prisma, {
      runnerId: w.runnerId,
      leaseOwner: `lease-4-${randomUUID()}`,
      draining: false,
      capabilities: CAP_OBSERVE,
    });
    assert.deepEqual(
      beat4.map((c) => c.jobId),
      [extraShellJob.id],
      'extra LANDING_STEP_SHELL must claim once a normal slot opens even while both fast-lane slots are occupied',
    );
  });

  await t.test('fast-lane jobs (PREPARE_CANDIDATE, STAGE_TASK, OBSERVE_LANDING) are prioritized ahead of older LANDING_STEP_SHELL without breaking J1 serial_key exclusivity', async () => {
    const w = await createRunnerWorld(db, { maxConcurrent: SELF_HOSTED_MAX_CONCURRENT_INTEGRATION_JOBS });
    const baseMs = Date.now() - 40_000;

    // Two older LANDING_STEP_SHELL jobs.
    const shellJobs: string[] = [];
    for (let i = 0; i < 2; i += 1) {
      const c = await w.createCandidate({
        state: 'VERIFYING',
        serialKey: `${w.repoUrl}#prio-shell:${i}`,
        stepStatus: 'PENDING',
      });
      const j = await w.createJob({
        kind: 'LANDING_STEP_SHELL',
        state: 'QUEUED',
        serialKey: `${w.repoUrl}#prio-shell:${i}`,
        landingId: c.landingId,
        createdAt: new Date(baseMs + i * 1_000),
      });
      await db.projectLandingPlanStep.update({ where: { id: c.stepId }, data: { integrationJobId: j.id } });
      shellJobs.push(j.id);
    }

    // Newer PREPARE_CANDIDATE and STAGE_TASK jobs.
    const prepCand = await w.createCandidate({
      state: 'PREPARING',
      serialKey: `${w.repoUrl}#prio-prepare`,
    });
    const prepJob = await w.createJob({
      kind: 'PREPARE_CANDIDATE',
      state: 'QUEUED',
      serialKey: `${w.repoUrl}#prio-prepare`,
      landingId: prepCand.landingId,
      createdAt: new Date(baseMs + 10_000),
    });

    const stageTask = await w.createSettledTask('prio-stage');
    const stageJob = await w.createJob({
      kind: 'STAGE_TASK',
      state: 'QUEUED',
      serialKey: `${w.repoUrl}#prio-stage`,
      sessionId: stageTask.sessionId,
      taskId: stageTask.taskId,
      createdAt: new Date(baseMs + 11_000),
    });

    // Heartbeat without observe capability: claimOne must prioritize PREPARE_CANDIDATE and STAGE_TASK ahead of older SHELL jobs.
    const beat1 = await dispatchIntegrationJobs(prisma, {
      runnerId: w.runnerId,
      leaseOwner: `prio-lease-1-${randomUUID()}`,
      draining: false,
      capabilities: CAP_BASE,
    });
    assert.deepEqual(
      beat1.map((c) => c.kind),
      ['PREPARE_CANDIDATE', 'STAGE_TASK'],
      'claimOne must prioritize fast-lane control jobs ahead of older LANDING_STEP_SHELL jobs',
    );
    assert.deepEqual(beat1.map((c) => c.jobId), [prepJob.id, stageJob.id]);

    // Free both fast-lane slots, queue a newer OBSERVE_LANDING beside the two older SHELL jobs, and dispatch with observe capability.
    await w.markTerminal(prepJob.id, 'READY');
    await w.markTerminal(stageJob.id, 'LANDED');
    const observeJob = await w.createJob({
      kind: 'OBSERVE_LANDING',
      state: 'QUEUED',
      serialKey: `${w.repoUrl}#observe:${w.projectId}`,
      createdAt: new Date(baseMs + 20_000),
    });
    const beat2 = await dispatchIntegrationJobs(prisma, {
      runnerId: w.runnerId,
      leaseOwner: `prio-lease-2-${randomUUID()}`,
      draining: false,
      capabilities: CAP_OBSERVE,
    });
    assert.deepEqual(
      beat2.map((c) => c.kind),
      ['OBSERVE_LANDING', 'LANDING_STEP_SHELL'],
      'OBSERVE_LANDING must be prioritized ahead of older LANDING_STEP_SHELL jobs when both are claimable',
    );
    assert.deepEqual(beat2.map((c) => c.jobId), [observeJob.id, shellJobs[0]]);

    // Finish running jobs and verify J1 serial_key exclusivity still holds for fast-lane LAND_CANDIDATE.
    await w.markTerminal(observeJob.id, 'OBSERVED');
    await w.markTerminal(shellJobs[0], 'READY');
    await w.markTerminal(shellJobs[1], 'READY');

    const sharedKey = `${w.repoUrl}::refs/heads/main`;
    const holderTask = await w.createSettledTask('j1-holder');
    const runningHolder = await w.createJob({
      kind: 'LAND_TASK',
      state: 'RUNNING',
      serialKey: sharedKey,
      sessionId: holderTask.sessionId,
      taskId: holderTask.taskId,
    });
    const landCand = await w.createCandidate({
      state: 'LANDING',
      serialKey: sharedKey,
    });
    const blockedLand = await w.createJob({
      kind: 'LAND_CANDIDATE',
      state: 'QUEUED',
      serialKey: sharedKey,
      landingId: landCand.landingId,
    });

    const beatBlocked = await dispatchIntegrationJobs(prisma, {
      runnerId: w.runnerId,
      leaseOwner: `j1-lease-1-${randomUUID()}`,
      draining: false,
      capabilities: CAP_OBSERVE,
    });
    assert.equal(beatBlocked.length, 0, 'fast-lane LAND_CANDIDATE must respect J1 serial_key exclusivity');
    assert.equal((await db.projectIntegrationJob.findUniqueOrThrow({ where: { id: blockedLand.id } })).state, 'QUEUED');

    await w.markTerminal(runningHolder.id, 'LANDED');
    const beatUnblocked = await dispatchIntegrationJobs(prisma, {
      runnerId: w.runnerId,
      leaseOwner: `j1-lease-2-${randomUUID()}`,
      draining: false,
      capabilities: CAP_OBSERVE,
    });
    assert.deepEqual(
      beatUnblocked.map((c) => c.jobId),
      [blockedLand.id],
      'fast-lane LAND_CANDIDATE claims immediately once the J1 serial_key holder finishes',
    );
  });

  await t.test('managed Cloud Runner (cap 2 normal + 2 fast-lane): heavy SHELL jobs never consume fast-lane slots', async () => {
    const w = await createRunnerWorld(db, { managed: true, maxConcurrent: 4 });
    const baseMs = Date.now() - 20_000;

    // Saturate managed runner's 2 normal slots with RUNNING LANDING_STEP_SHELL jobs.
    for (let i = 0; i < MANAGED_RUNNER_MAX_CONCURRENT_INTEGRATION_JOBS; i += 1) {
      const c = await w.createCandidate({
        state: 'VERIFYING',
        serialKey: `${w.repoUrl}#managed-running:${i}`,
        stepStatus: 'RUNNING',
      });
      const j = await w.createJob({
        kind: 'LANDING_STEP_SHELL',
        state: 'RUNNING',
        serialKey: `${w.repoUrl}#managed-running:${i}`,
        landingId: c.landingId,
      });
      await db.projectLandingPlanStep.update({ where: { id: c.stepId }, data: { integrationJobId: j.id } });
    }

    // Queue a 3rd LANDING_STEP_SHELL, PREPARE_CANDIDATE, LAND_CANDIDATE, and STAGE_TASK.
    const extraShellCand = await w.createCandidate({
      state: 'VERIFYING',
      serialKey: `${w.repoUrl}#managed-extra-shell`,
      stepStatus: 'PENDING',
    });
    const extraShell = await w.createJob({
      kind: 'LANDING_STEP_SHELL',
      state: 'QUEUED',
      serialKey: `${w.repoUrl}#managed-extra-shell`,
      landingId: extraShellCand.landingId,
      createdAt: new Date(baseMs),
    });
    await db.projectLandingPlanStep.update({
      where: { id: extraShellCand.stepId },
      data: { integrationJobId: extraShell.id },
    });

    const prepCand = await w.createCandidate({
      state: 'PREPARING',
      serialKey: `${w.repoUrl}#managed-prep`,
    });
    const prepJob = await w.createJob({
      kind: 'PREPARE_CANDIDATE',
      state: 'QUEUED',
      serialKey: `${w.repoUrl}#managed-prep`,
      landingId: prepCand.landingId,
      createdAt: new Date(baseMs + 1_000),
    });

    const landCand = await w.createCandidate({
      state: 'LANDING',
      serialKey: `${w.repoUrl}::refs/heads/main`,
    });
    const landJob = await w.createJob({
      kind: 'LAND_CANDIDATE',
      state: 'QUEUED',
      serialKey: `${w.repoUrl}::refs/heads/main`,
      landingId: landCand.landingId,
      createdAt: new Date(baseMs + 2_000),
    });

    const stageTask = await w.createSettledTask('managed-stage-3rd');
    const stageJob = await w.createJob({
      kind: 'STAGE_TASK',
      state: 'QUEUED',
      serialKey: `${w.repoUrl}#managed-stage`,
      sessionId: stageTask.sessionId,
      taskId: stageTask.taskId,
      createdAt: new Date(baseMs + 3_000),
    });

    const beat1 = await dispatchIntegrationJobs(prisma, {
      runnerId: w.runnerId,
      leaseOwner: `managed-lease-1-${randomUUID()}`,
      draining: false,
      capabilities: CAP_OBSERVE,
    });
    assert.deepEqual(
      beat1.map((c) => c.jobId),
      [prepJob.id, landJob.id],
      'managed runner must claim PREPARE_CANDIDATE and LAND_CANDIDATE into +2 fast-lane slots when its 2 normal slots are saturated',
    );

    const beat2 = await dispatchIntegrationJobs(prisma, {
      runnerId: w.runnerId,
      leaseOwner: `managed-lease-2-${randomUUID()}`,
      draining: false,
      capabilities: CAP_OBSERVE,
    });
    assert.equal(beat2.length, 0, 'managed runner must hold extra SHELL and 3rd fast-lane job QUEUED when 2 normal + 2 fast-lane are full');
    assert.equal((await db.projectIntegrationJob.findUniqueOrThrow({ where: { id: extraShell.id } })).state, 'QUEUED');
    assert.equal((await db.projectIntegrationJob.findUniqueOrThrow({ where: { id: stageJob.id } })).state, 'QUEUED');
  });
});
