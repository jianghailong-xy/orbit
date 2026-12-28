/**
 * Agent-First Landing P2c — Smart Catch-Up (D3, §7.4, M7):
 *   1. Cycles 1 -> 2 -> 3 across both direct `LANDING` and protected-branch `PULL_REQUEST` (J-T17):
 *      - Parent transitions terminally to `SUPERSEDED` (releasing J1 partial unique index
 *        immediately while keeping parent plan & step receipts 100% immutable under J4 guard) and
 *        in the SAME transaction creates a child `ProjectLandingCandidate`
 *        (`catchUpFromId = parent.id`, `catchUpAttempt + 1`) + `PREPARE_CANDIDATE` job.
 *      - Child `PLANNING` receives parent green receipts plus the FULL transitive upstream delta
 *        `git diff originalReceiptBaseSha..newBaseSha` for every candidate `REUSED` step across
 *        cycles 1 -> 2 -> 3 (preventing drift: reusing a Cycle 0 receipt in Cycle 2/3 still diffs
 *        `B0..B2` / `B0..B3`, and submitting a drifted `originalReceiptBaseSha = B1` is refused
 *        with `400 REUSED_STEP_INVALID`).
 *      - Every child ALWAYS runs mandatory Turn 2 `JUDGING` (D2), including 100%-`REUSED` delta plans.
 *      - A move after `MAX_TOTAL_CATCH_UP_LINEAGE` cycles transitions to `FAILED (TARGET_MOVED_EXHAUSTED)`
 *        with zero child candidate and opens a Coordinator exception item carrying full step receipts.
 *      - The pull request Cycle 1 opened goes from landing to landing with each child, which is handed
 *        its branch and leased on its head; a parent settling leaves it open and its landing view still
 *        links it. The landing that ends without landing closes it (protected-branch-landing.md §4.8).
 *   2. M7 `ASK_OWNER` approval inheritance:
 *      - Inherits approval when `riskLevel` did not increase, `requiresOwnerReview` is unset, and
 *        `policyRevision` is unchanged.
 *      - Returns to `AWAITING_OWNER` when `riskLevel` increases (`LOW -> MEDIUM`), when
 *        `requiresOwnerReview` is set, OR when `policyRevision` changes.
 *   3. Catch-ups that stay green never run out, keep the candidate's place in the landing queue, open no item
 *      and add nothing to the F1 spend fuse (docs/design/parallel-landing-queue.md §3.5).
 *   4. After `MAX_NON_CLEAN_CATCH_UPS` catch-ups in a row that went wrong, the next move exhausts the candidate;
 *      a green one in between starts the count over.
 *   5. A project with no coordinator, or one whose coordinator has no checkout: every job of a candidate and of its
 *      catch-up child is queued under the session the first PREPARE_CANDIDATE ran under, or no runner could claim it.
 *
 *   bash scripts/run-pg-spec.sh src/apiserver/src/projects/landing-smart-catchup.pg.spec.ts
 */
import { reconcileMachineFromWorkspace } from '../workspaces/workspace-machine';
import assert from 'node:assert/strict';
import { createHash, randomUUID } from 'node:crypto';
import { test } from 'node:test';

import { Logger } from '@nestjs/common';
import {
  Prisma,
  RunnerStatus,
  SessionDispatchOrigin,
  TaskCompletionCriterion,
  TaskStatus,
  type PrismaClient,
} from '@prisma/client';
import { AgentProvider, INTEGRATION_PULL_REQUEST_CAPABILITY } from '@orbit/shared';
import { Client } from 'pg';

import { PullRequestDoorService } from '../github/pull-request-door.service';
import { prismaClientFor } from '../prisma/prisma-client';
import type { PrismaService } from '../prisma/prisma.service';
import type { PushService } from '../push/push.service';
import type { QueueService } from '../queue/queue.service';
import type { RealtimeService } from '../realtime/realtime.service';
import { deliverIntegrationAftermath } from '../runner-api/integration-aftermath';
import {
  applyIntegrationJobResult,
  dispatchIntegrationJobs,
} from '../runner-api/integration-job-relay';
import { SessionsService } from '../sessions/sessions.service';
import {
  assertCoordinatorPgUrlIsIsolated,
  verifyCoordinatorPgIdentity,
} from './coordinator-pg-test-safety';
import { CoordinatorConvergenceService } from './coordinator-convergence.service';
import { MAX_NON_CLEAN_CATCH_UPS, MAX_TOTAL_CATCH_UP_LINEAGE } from './landing-candidate';
import { LandingCandidateService } from './landing-candidate.service';
import { createNextCandidateGenerationAfterStageInTx } from './landing-fix-handoff';
import { LandingVerifierService } from './landing-verifier.service';
import { readLandingView } from './landing-view';
import { PolicyGateService } from './policy-gate.service';
import { ProjectFuseService } from './project-fuse.service';
import { canonicalRepoUrl } from './project-integration-line';
import { ProjectOpenItemService } from './project-open-item.service';

const URL = process.env.COORDINATOR_PG_URL;
const skip = !URL;
const RUN = randomUUID().slice(0, 8);
const sha = (ch: string) => ch.repeat(40);
const hashToken = (raw: string) => createHash('sha256').update(raw).digest('hex');

const CAPABILITIES = ['integration-job/v1', 'integration-progress/v2', INTEGRATION_PULL_REQUEST_CAPABILITY];

function makeWorldServices(prisma: PrismaClient) {
  const db = prisma as unknown as PrismaService;
  const realtime = new Proxy({}, { get: () => () => undefined }) as unknown as RealtimeService;
  const queue = { notifySessionQueued: () => undefined } as unknown as QueueService;
  const push = new Proxy({}, { get: () => () => Promise.resolve() }) as unknown as PushService;
  const sessions = new SessionsService(db, queue, realtime);
  const openItems = new ProjectOpenItemService(db, sessions, push);
  const verifiers = new LandingVerifierService(db, sessions);
  const policyGate = new PolicyGateService(db, verifiers, sessions, openItems, realtime, push);
  const cleanedRefs: string[] = [];
  const candidates = new LandingCandidateService(
    db,
    policyGate,
    verifiers,
    sessions,
    openItems,
    realtime,
    {
      async cleanupHoldingRef(input) {
        cleanedRefs.push(input.candidateRef);
      },
    },
    push,
  );
  // The relay ends the PREPARE_CANDIDATE job before it calls this. So does the fixture: a job left RUNNING holds
  // one of the runner's two fast-lane slots.
  const onPrepareCompleted = candidates.onPrepareCompleted.bind(candidates);
  candidates.onPrepareCompleted = async (input) => {
    const { landingId } = await prisma.projectLandingCandidate.findUniqueOrThrow({
      where: { id: input.candidateId }, select: { landingId: true },
    });
    await prisma.projectIntegrationJob.updateMany({
      where: { landingId, kind: 'PREPARE_CANDIDATE' },
      data: { state: input.outcome === 'FAILED' ? 'ERROR' : input.outcome, finishedAt: new Date() },
    });
    return onPrepareCompleted(input);
  };
  return { db, sessions, openItems, verifiers, policyGate, candidates, cleanedRefs };
}

/** The pull request door on a GitHub that keeps one pull request open until Orbit closes it. */
function doorOnGithub(db: PrismaService, candidates: LandingCandidateService) {
  const calls: string[] = [];
  let state: 'OPEN' | 'CLOSED' = 'OPEN';
  const github = {
    pullRequestToken: async () => ({ token: 'ghs_catchup', expiresAt: new Date(Date.now() + 3_600_000) }),
    repositoryById: async () => ({ fullName: 'acme/catchup' }),
    pullRequest: async (_token: string, _repo: string, number: number) => ({
      number, url: `https://github.com/acme/catchup/pull/${number}`, state, merged: false, closedBy: null,
    }),
    updatePullRequest: async (_token: string, _repo: string, number: number, input: { state?: 'closed' }) => {
      calls.push(`PATCH #${number} ${JSON.stringify(input)}`);
      if (input.state === 'closed') state = 'CLOSED';
      return { merged: false };
    },
    commentOnPullRequest: async (_token: string, _repo: string, number: number, body: string) => { calls.push(`COMMENT #${number} ${body}`); },
    deleteBranch: async (_token: string, _repo: string, branch: string) => { calls.push(`DELETE ${branch}`); },
  };
  const config = { credentials: async () => ({ appId: '1', slug: 'orbit-catchup', privateKey: 'unused' }) };
  const door = new PullRequestDoorService(
    db, config as never, github as never, { grant: async () => null } as never,
    ...(Array(7).fill(undefined) as []), candidates as never,
  );
  return { door, calls };
}

async function seedProject(
  prisma: PrismaClient,
  input: {
    label: string;
    authority: 'AUTOMATIC' | 'ASK_OWNER';
  },
) {
  const ownerId = randomUUID();
  const runnerId = randomUUID();
  const workspaceId = randomUUID();
  const projectId = randomUUID();
  const coordinatorSessionId = randomUUID();
  const repoUrl = `https://github.com/acme/catchup-${input.label}-${RUN}-${projectId.slice(0, 6)}.git`;

  await prisma.user.create({
    data: {
      id: ownerId,
      email: `catchup-${input.label}-${ownerId}@test.invalid`,
      name: `Owner ${input.label}`,
      passwordHash: 'x',
    },
  });
  await prisma.runner.create({
    data: {
      id: runnerId,
      ownerId,
      name: `runner-${input.label}-${RUN}`,
      tokenHash: hashToken(`tok-${runnerId}`),
      status: RunnerStatus.ONLINE,
      capabilities: CAPABILITIES,
      capabilitiesReportedAt: new Date(),
      lastHeartbeatAt: new Date(),
      maxConcurrent: 8,
    },
  });
  await prisma.workspace.create({
    data: {
      id: workspaceId,
      ownerId,
      runnerId,
      name: `ws-${input.label}-${RUN}`,
      enabled: true,
      workDir: `/tmp/catchup-${input.label}-${RUN}`,
      repoUrl,
      source: 'GITHUB',
      githubRepoId: BigInt(100_000 + Math.floor(Math.random() * 900_000)),
      githubInstallationId: BigInt(990011),
      enableWorktree: true,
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
      title: `Coordinator ${input.label}`,
      prompt: 'Coordinate project',
      provider: AgentProvider.CODEX,
      engine: AgentProvider.CODEX,
      model: 'gpt-5-codex',
      turnState: null,
      dispatchOrigin: SessionDispatchOrigin.USER,
      titleManagedByProject: true,
      numTurns: 1,
      startedAt: new Date(),
      runtimeSessionId: `rt-${coordinatorSessionId}`,
    },
  });
  await prisma.conversationTurn.create({
    data: {
      sessionId: coordinatorSessionId,
      seq: 1,
      clientTurnId: SessionsService.initialTurnClientId(coordinatorSessionId),
      kind: 'message',
      content: 'Coordinate project',
      status: 'ANSWERED',
    },
  });
  await prisma.project.create({
    data: {
      id: projectId,
      ownerId,
      title: `Smart Catch-Up ${input.label}`,
      goal: 'Verify D3 Smart Catch-Up cycles and M7 inheritance',
      coordinatorWorkspaceId: workspaceId,
      coordinatorSessionId,
    },
  });
  await prisma.projectRuntime.upsert({ where: { projectId }, create: { projectId }, update: {} });
  const codebase = await prisma.projectCodebase.create({
    data: {
      ownerId,
      projectId,
      canonicalRepoUrl: canonicalRepoUrl(repoUrl)!,
      rootCommitSha: sha('0'),
      upstreamRef: 'refs/heads/main',
      integrationRef: `refs/heads/project/catchup-${projectId.slice(0, 8)}`,
      refAuthority: 'REMOTE',
      remoteName: 'origin',
      integrationRefSource: 'EXPLICIT',
      deliveryMode: 'PLATFORM',
      integrationStartedAt: new Date(),
    },
  });
  await prisma.projectLandingPolicy.create({
    data: {
      projectId,
      ownerId,
      authority: input.authority,
      policyText: 'Run unit tests and visual check for UI changes.',
      hardGuardrails: [],
      policyRevision: 1,
      confirmedAt: new Date(),
      confirmedByUserId: ownerId,
    },
  });
  const task = await prisma.task.create({
    data: {
      ownerId,
      projectId,
      creatorType: 'USER',
      creatorId: ownerId,
      title: `Feature task ${input.label}`,
      status: TaskStatus.DONE,
      completionCriterion: TaskCompletionCriterion.OWNER_CONFIRMED,
      deliveredSha: sha('a'),
      deliveredBaseSha: sha('1'),
      deliveredBranch: `orbit/task-${input.label}`,
      deliveredAt: new Date(),
    },
  });

  return { ownerId, runnerId, workspaceId, projectId, coordinatorSessionId, codebaseId: codebase.id, taskId: task.id };
}

test('Agent-First Landing P2c: 3-cycle Smart Catch-Up (D3), transitive deltas, and M7 approval inheritance', {
  skip,
  concurrency: 1,
  timeout: 600_000,
}, async (t) => {
  const url = URL!;
  assertCoordinatorPgUrlIsIsolated(url);
  const sql = new Client({ connectionString: url, connectionTimeoutMillis: 5_000 });
  await sql.connect();
  await verifyCoordinatorPgIdentity(sql);
  const prisma = prismaClientFor(url);
  const logger = new Logger('P2cSmartCatchUpSpec');

  t.after(async () => {
    await prisma.$disconnect().catch(() => undefined);
    await sql.end().catch(() => undefined);
  });

  const svcs = makeWorldServices(prisma);

  await t.test('1. Cycles 1->2->3 (LANDING + PULL_REQUEST J-T17), transitive originalReceiptBaseSha..newBaseSha, mandatory JUDGING, and TARGET_MOVED_EXHAUSTED at the end of the lineage', async () => {
    const w = await seedProject(prisma, { label: 'cycles', authority: 'AUTOMATIC' });
    const B0 = sha('1');
    const B1 = sha('2');
    const B2 = sha('3');
    const B3 = sha('4');
    const B4 = sha('5');

    // Cycle 0: create candidate C0, prepare, plan (Stage 0 SHELL + Stage 1 AGENT_CHECK), verify, judge -> LANDING.
    const c0 = await svcs.candidates.createCandidate({
      ownerId: w.ownerId,
      projectId: w.projectId,
      codebaseId: w.codebaseId,
      sourceTaskIds: [w.taskId],
      sourceCommits: [{ taskId: w.taskId, sha: sha('a'), ref: `refs/heads/orbit/task/${w.taskId}` }],
    });
    const prep0 = await svcs.candidates.onPrepareCompleted({
      ownerId: w.ownerId,
      candidateId: c0.candidateId,
      outcome: 'READY',
      baseSha: B0,
      candidateCommitSha: sha('c'),
      candidateTreeSha: sha('d'),
      diffOverride: { changedPaths: ['src/web/src/App.tsx'] },
    });
    assert.equal(prep0.state, 'PLANNING');
    assert.ok(prep0.policySessionId);

    const plan0 = await svcs.policyGate.submitPlan({
      ownerId: w.ownerId,
      projectId: w.projectId,
      candidateId: c0.candidateId,
      actingSessionId: prep0.policySessionId!,
      rawPlan: {
        riskLevel: 'LOW',
        rationale: 'Targeted UI change verified by unit tests and browser visual check.',
        staticDiffFindings: [],
        wikiSourcesUsed: [],
        explicitlySkipped: [],
        stages: [
          {
            stageIndex: 0,
            steps: [{
              kind: 'SHELL',
              id: 'unit',
              name: 'Web unit tests',
              command: 'npm test',
              why: 'Check web unit logic',
            }],
          },
          {
            stageIndex: 1,
            steps: [{
              kind: 'AGENT_CHECK',
              id: 'visual',
              name: 'Browser visual check',
              mode: 'BROWSER_VISUAL',
              instructions: 'Inspect Settings page',
              expectedEvidence: 'Screenshot of Settings page',
              why: 'Visual check',
            }],
          },
        ],
      },
    });
    assert.equal(plan0.candidateState, 'VERIFYING');
    assert.equal(plan0.shellJobsQueued.length, 1);

    // Complete Stage 0 SHELL -> launches Stage 1 AGENT_CHECK.
    await svcs.candidates.onShellStepCompleted({
      ownerId: w.ownerId,
      integrationJobId: plan0.shellJobsQueued[0]!,
      jobState: 'READY',
      exitCode: 0,
      summary: '12 passed',
    });

    const c0Steps = await prisma.projectLandingPlanStep.findMany({
      where: { candidateId: c0.candidateId },
      orderBy: [{ stageIndex: 'asc' }, { id: 'asc' }],
    });
    const unitStepC0 = c0Steps.find((s) => s.kind === 'SHELL')!;
    const visualStepC0 = c0Steps.find((s) => s.kind === 'AGENT_CHECK')!;
    assert.equal(unitStepC0.status, 'PASSED');
    assert.equal(visualStepC0.status, 'RUNNING');
    assert.ok(visualStepC0.verifierSessionId);

    // Complete Stage 1 AGENT_CHECK -> transitions to JUDGING.
    await svcs.candidates.reportVerifierStepResult({
      ownerId: w.ownerId,
      projectId: w.projectId,
      candidateId: c0.candidateId,
      stepId: visualStepC0.id,
      actingSessionId: visualStepC0.verifierSessionId!,
      rawReport: {
        result: 'PASS',
        summary: 'Settings layout clean',
        evidenceFileIds: [randomUUID()],
      },
    });

    const c0Judging = await prisma.projectLandingCandidate.findUniqueOrThrow({ where: { id: c0.candidateId } });
    assert.equal(c0Judging.state, 'JUDGING');

    // Policy Gate Turn 2 signs PASS -> AUTOMATIC enters LANDING (acquiring J1 lock).
    const v0 = await svcs.policyGate.recordVerdict({
      ownerId: w.ownerId,
      projectId: w.projectId,
      candidateId: c0.candidateId,
      actingSessionId: c0Judging.policySessionId!,
      rawVerdict: { verdict: 'PASS', summary: 'All steps passed cleanly.' },
    });
    assert.equal(v0.candidateState, 'LANDING');
    assert.ok(v0.landJobId);

    // Runner claims LAND_CANDIDATE and reports ERROR / TARGET_MOVED (B0 -> B1).
    let landCmd0: Awaited<ReturnType<typeof dispatchIntegrationJobs>>[number] | undefined;
    for (let beat = 0; beat < 10 && !landCmd0; beat += 1) {
      const batch = await dispatchIntegrationJobs(svcs.db, {
        runnerId: w.runnerId,
        leaseOwner: randomUUID(),
        draining: false,
        capabilities: CAPABILITIES,
      });
      landCmd0 = batch.find((c) => c.jobId === v0.landJobId);
      if (batch.length === 0) break;
    }
    assert.ok(landCmd0, 'LAND_CANDIDATE job must be claimed');

    const moved0 = await applyIntegrationJobResult(svcs.db, {
      jobId: landCmd0.jobId,
      ownerId: w.ownerId,
      runnerId: w.runnerId,
      body: {
        claimGeneration: landCmd0.claimGeneration,
        leaseOwner: landCmd0.leaseOwner,
        state: 'ERROR',
        phase: 'PUSH',
        upstreamSha: B1,
        errorCode: 'TARGET_MOVED',
        errorDetail: { newBaseSha: B1, message: 'main moved B0 -> B1' },
      } as never,
    });
    await deliverIntegrationAftermath({
      prisma: svcs.db,
      logger,
      openItems: svcs.openItems,
      landingCandidates: svcs.candidates,
    }, moved0.after, moved0.answer.openItemId);

    // Verify parent C0 -> SUPERSEDED (immutable under J4, J1 released) and child C1 created atomically.
    const c0After = await prisma.projectLandingCandidate.findUniqueOrThrow({ where: { id: c0.candidateId } });
    assert.equal(c0After.state, 'SUPERSEDED');
    assert.ok(c0After.settledAt);
    await assert.rejects(
      () => prisma.projectLandingCandidate.update({
        where: { id: c0.candidateId },
        data: { gateSummary: 'mutated after terminal' },
      }),
      /PROJECT_LANDING_CANDIDATE_TERMINAL/,
    );
    const c0StepsAfter = await prisma.projectLandingPlanStep.findMany({ where: { candidateId: c0.candidateId } });
    assert.deepEqual(c0StepsAfter.map((s) => s.status).sort(), ['PASSED', 'PASSED']);

    const c1 = await prisma.projectLandingCandidate.findFirstOrThrow({
      where: { catchUpFromId: c0.candidateId, ownerId: w.ownerId },
    });
    assert.equal(c1.catchUpAttempt, 1);
    assert.equal(c1.state, 'PREPARING');
    assert.equal(c1.baseSha, B1);

    // ── Cycle 1: prepare -> PLANNING (bundle carries git diff B0..B1) -> REUSED unit + re-run visual -> PULL_REQUEST -> J-T17 TARGET_MOVED (B1 -> B2).
    const prep1 = await svcs.candidates.onPrepareCompleted({
      ownerId: w.ownerId,
      candidateId: c1.id,
      outcome: 'READY',
      baseSha: B1,
      candidateCommitSha: sha('e'),
      candidateTreeSha: sha('f'),
      diffOverride: {
        changedPaths: ['src/web/src/App.tsx'],
        transitiveDeltas: [{
          originalReceiptBaseSha: B0,
          changedPaths: ['src/web/src/styles.css'],
          diffStat: ' src/web/src/styles.css | 4 ++--',
        }],
      },
    });
    assert.equal(prep1.state, 'PLANNING');

    const bundle1 = await svcs.policyGate.buildContextBundle(w.ownerId, c1.id, {
      baseSha: B1,
      changedPaths: ['src/web/src/App.tsx'],
      transitiveDeltas: [{
        originalReceiptBaseSha: B0,
        changedPaths: ['src/web/src/styles.css'],
        diffStat: ' src/web/src/styles.css | 4 ++--',
      }],
    });
    assert.ok(bundle1.catchUp);
    assert.equal(bundle1.catchUp.catchUpAttempt, 1);
    assert.equal(bundle1.catchUp.transitiveDeltas.length, 1);
    assert.equal(bundle1.catchUp.transitiveDeltas[0]!.gitDiffCommand, `git diff ${B0}..${B1}`);
    assert.match(bundle1.prompt, new RegExp(`git diff ${B0}\\.\\.${B1}`));

    // Cycle 1 reuses unitStepC0 (originalReceiptBaseSha = B0) and re-runs visual check on B1.
    const plan1 = await svcs.policyGate.submitPlan({
      ownerId: w.ownerId,
      projectId: w.projectId,
      candidateId: c1.id,
      actingSessionId: prep1.policySessionId!,
      rawPlan: {
        riskLevel: 'LOW',
        rationale: 'CSS changed on main (B0..B1); reuse unit tests and re-run visual check.',
        staticDiffFindings: [],
        wikiSourcesUsed: [],
        explicitlySkipped: [],
        stages: [
          {
            stageIndex: 0,
            steps: [{
              kind: 'SHELL',
              id: 'unit',
              name: 'Web unit tests',
              command: 'npm test',
              why: 'Reused from C0',
              reusedStepId: unitStepC0.id,
              originalReceiptBaseSha: B0,
            }],
          },
          {
            stageIndex: 1,
            steps: [{
              kind: 'AGENT_CHECK',
              id: 'visual',
              name: 'Browser visual check',
              mode: 'BROWSER_VISUAL',
              instructions: 'Re-check Settings after CSS change',
              expectedEvidence: 'Updated screenshot',
              why: 'CSS touched on main',
            }],
          },
        ],
      },
    });
    assert.equal(plan1.candidateState, 'VERIFYING');
    const c1Steps = await prisma.projectLandingPlanStep.findMany({ where: { candidateId: c1.id } });
    const visualStepC1 = c1Steps.find((s) => s.kind === 'AGENT_CHECK')!;
    const unitStepC1 = c1Steps.find((s) => s.kind === 'SHELL')!;
    assert.equal(unitStepC1.status, 'REUSED');
    assert.equal(unitStepC1.reusedStepId, unitStepC0.id);
    assert.equal(unitStepC1.originalReceiptBaseSha, B0);

    await svcs.candidates.reportVerifierStepResult({
      ownerId: w.ownerId,
      projectId: w.projectId,
      candidateId: c1.id,
      stepId: visualStepC1.id,
      actingSessionId: visualStepC1.verifierSessionId!,
      rawReport: { result: 'PASS', summary: 'Still clean on B1', evidenceFileIds: [randomUUID()] },
    });
    const c1Judging = await prisma.projectLandingCandidate.findUniqueOrThrow({ where: { id: c1.id } });
    assert.equal(c1Judging.state, 'JUDGING');
    const v1 = await svcs.policyGate.recordVerdict({
      ownerId: w.ownerId,
      projectId: w.projectId,
      candidateId: c1.id,
      actingSessionId: c1Judging.policySessionId!,
      rawVerdict: { verdict: 'PASS', summary: 'Delta plan passed.' },
    });
    assert.equal(v1.candidateState, 'LANDING');

    // Simulate GH006 -> PULL_REQUEST state, then J-T17 TARGET_MOVED (B1 -> B2)!
    let landCmd1: Awaited<ReturnType<typeof dispatchIntegrationJobs>>[number] | undefined;
    for (let beat = 0; beat < 10 && !landCmd1; beat += 1) {
      const batch = await dispatchIntegrationJobs(
        svcs.db,
        {
          runnerId: w.runnerId,
          leaseOwner: randomUUID(),
          draining: false,
          capabilities: CAPABILITIES,
        },
        logger,
        svcs.openItems,
        async () => true,
      );
      landCmd1 = batch.find((c) => c.jobId === v1.landJobId);
      if (batch.length === 0) break;
    }
    assert.ok(landCmd1, 'C1 LAND_CANDIDATE job must be claimed');
    assert.equal(landCmd1.landVia, 'PULL_REQUEST');
    const prOpened = await applyIntegrationJobResult(svcs.db, {
      jobId: landCmd1.jobId,
      ownerId: w.ownerId,
      runnerId: w.runnerId,
      body: {
        claimGeneration: landCmd1.claimGeneration,
        leaseOwner: landCmd1.leaseOwner,
        state: 'PULL_REQUEST',
        phase: 'PUSH',
        upstreamSha: B1,
        testedSha: sha('e'),
        testedTreeSha: sha('f'),
        landingRefSha: sha('e'),
      } as never,
    });
    assert.equal(prOpened.answer.state, 'PULL_REQUEST');
    await deliverIntegrationAftermath({
      prisma: svcs.db,
      logger,
      openItems: svcs.openItems,
      landingCandidates: svcs.candidates,
    }, prOpened.after, prOpened.answer.openItemId);
    const c1Pr = await prisma.projectLandingCandidate.findUniqueOrThrow({ where: { id: c1.id } });
    assert.equal(c1Pr.state, 'PULL_REQUEST');
    assert.ok(c1Pr.pullRequestId);
    // GitHub opened it as #42.
    const pullRequest = await prisma.githubPullRequest.update({
      where: { id: c1Pr.pullRequestId },
      data: { state: 'OPEN', number: 42, url: 'https://github.com/acme/repo/pull/42' },
    });
    assert.equal(pullRequest.landingId, c1.landingId);
    assert.equal(pullRequest.headRef, landCmd1.landingRef);
    /** The open pull request goes on with `child`; its parent's landing has settled, and its view still links it. */
    async function assertHandedOn(parent: { landingId: string }, child: { landingId: string; pullRequestId: string | null }) {
      const row = await prisma.githubPullRequest.findUniqueOrThrow({ where: { id: pullRequest.id } });
      assert.equal(row.state, 'OPEN');
      assert.equal(row.landingId, child.landingId);
      assert.equal(child.pullRequestId, pullRequest.id);
      const parentLanding = await prisma.projectLanding.findUniqueOrThrow({ where: { id: parent.landingId } });
      assert.ok(parentLanding.settledAt);
      const view = await readLandingView(svcs.db, w.ownerId, parentLanding.sessionId);
      assert.equal(view?.pullRequest?.number, 42);
    }

    // J-T17 reports TARGET_MOVED on the waiting PR job (B1 -> B2).
    const prMoved = await applyIntegrationJobResult(
      svcs.db,
      {
        jobId: landCmd1.jobId,
        ownerId: w.ownerId,
        body: {
          claimGeneration: landCmd1.claimGeneration,
          leaseOwner: '',
          state: 'ERROR',
          phase: 'PUSH',
          upstreamSha: B1,
          errorCode: 'TARGET_MOVED',
          errorDetail: {
            pullRequestCatchUp: true,
            newBaseSha: B2,
            message: 'main moved under pull request #42',
          },
        } as never,
      },
      undefined,
      undefined,
      {
        pullRequestId: c1Pr.pullRequestId!,
        number: 42,
        url: 'https://github.com/acme/repo/pull/42',
        mergeMethod: null,
        mergedBy: null,
        catchUp: { counted: false },
      },
    );
    await deliverIntegrationAftermath({
      prisma: svcs.db,
      logger,
      openItems: svcs.openItems,
      landingCandidates: svcs.candidates,
    }, prMoved.after, prMoved.answer.openItemId);

    const c1After = await prisma.projectLandingCandidate.findUniqueOrThrow({ where: { id: c1.id } });
    assert.equal(c1After.state, 'SUPERSEDED');
    const c2 = await prisma.projectLandingCandidate.findFirstOrThrow({
      where: { catchUpFromId: c1.id, ownerId: w.ownerId },
    });
    assert.equal(c2.catchUpAttempt, 2);
    assert.equal(c2.baseSha, B2);
    await assertHandedOn(c1, c2);

    // ── Cycle 2: verify FULL transitive deltas (B0..B2 for unitStepC0, B1..B2 for visualStepC1 — ZERO drift!).
    const prep2 = await svcs.candidates.onPrepareCompleted({
      ownerId: w.ownerId,
      candidateId: c2.id,
      outcome: 'READY',
      baseSha: B2,
      candidateCommitSha: sha('7'),
      candidateTreeSha: sha('8'),
    });
    const bundle2 = await svcs.policyGate.buildContextBundle(w.ownerId, c2.id, { baseSha: B2 });
    assert.ok(bundle2.catchUp);
    assert.equal(bundle2.catchUp.catchUpAttempt, 2);
    const unitPrior2 = bundle2.priorReceipts.find((r) => r.stepId === unitStepC0.id);
    const visualPrior2 = bundle2.priorReceipts.find((r) => r.stepId === visualStepC1.id);
    assert.ok(unitPrior2, 'Cycle 2 must resolve C1 REUSED step back to C0 platform-executed unit step');
    assert.equal(unitPrior2.originalReceiptBaseSha, B0, 'originalReceiptBaseSha must stay B0 (no drift to B1)');
    assert.equal(unitPrior2.transitiveDiffCommand, `git diff ${B0}..${B2}`);
    assert.ok(visualPrior2, 'Cycle 2 must include C1 re-run visual step');
    assert.equal(visualPrior2.originalReceiptBaseSha, B1);
    assert.equal(visualPrior2.transitiveDiffCommand, `git diff ${B1}..${B2}`);
    const deltaCommands2 = bundle2.catchUp.transitiveDeltas.map((d) => d.gitDiffCommand).sort();
    assert.deepEqual(deltaCommands2, [`git diff ${B0}..${B2}`, `git diff ${B1}..${B2}`].sort());
    assert.match(bundle2.prompt, new RegExp(`git diff ${B0}\\.\\.${B2}`));
    assert.match(bundle2.prompt, new RegExp(`git diff ${B1}\\.\\.${B2}`));

    // Negative check: reusing unitStepC0 with drifted originalReceiptBaseSha = B1 MUST be refused!
    await assert.rejects(
      () => svcs.policyGate.submitPlan({
        ownerId: w.ownerId,
        projectId: w.projectId,
        candidateId: c2.id,
        actingSessionId: prep2.policySessionId!,
        rawPlan: {
          riskLevel: 'LOW',
          rationale: 'Attempt drifted reuse',
          staticDiffFindings: [],
          wikiSourcesUsed: [],
          explicitlySkipped: [],
          stages: [{
            stageIndex: 0,
            steps: [{
              kind: 'SHELL',
              id: 'unit',
              name: 'Web unit tests',
              command: 'npm test',
              why: 'Drifted base sha',
              reusedStepId: unitStepC0.id,
              originalReceiptBaseSha: B1,
            }],
          }],
        },
      }),
      (err: unknown) => {
        const resp = (err as { getResponse?: () => { code?: string } })?.getResponse?.();
        return resp?.code === 'REUSED_STEP_INVALID';
      },
    );

    // Valid 100%-REUSED delta plan with true originalReceiptBaseSha (B0 and B1) -> MUST still go to JUDGING (D2)!
    const plan2 = await svcs.policyGate.submitPlan({
      ownerId: w.ownerId,
      projectId: w.projectId,
      candidateId: c2.id,
      actingSessionId: prep2.policySessionId!,
      rawPlan: {
        riskLevel: 'LOW',
        rationale: 'Both transitive deltas B0..B2 and B1..B2 only touched docs.',
        staticDiffFindings: [],
        wikiSourcesUsed: [],
        explicitlySkipped: [],
        stages: [{
          stageIndex: 0,
          steps: [
            {
              kind: 'SHELL',
              id: 'unit',
              name: 'Web unit tests',
              command: 'npm test',
              why: 'Disjoint transitive delta B0..B2',
              reusedStepId: unitStepC0.id,
              originalReceiptBaseSha: B0,
            },
            {
              kind: 'AGENT_CHECK',
              id: 'visual',
              name: 'Browser visual check',
              mode: 'BROWSER_VISUAL',
              instructions: 'Visual check',
              expectedEvidence: 'Screenshot',
              why: 'Disjoint transitive delta B1..B2',
              reusedStepId: visualStepC1.id,
              originalReceiptBaseSha: B1,
            },
          ],
        }],
      },
    });
    assert.equal(plan2.candidateState, 'JUDGING', 'all-REUSED delta plan must still enter mandatory Turn 2 JUDGING (D2)');
    const c2Judging = await prisma.projectLandingCandidate.findUniqueOrThrow({ where: { id: c2.id } });
    const v2 = await svcs.policyGate.recordVerdict({
      ownerId: w.ownerId,
      projectId: w.projectId,
      candidateId: c2.id,
      actingSessionId: c2Judging.policySessionId!,
      rawVerdict: { verdict: 'PASS', summary: 'All reused receipts verified against transitive deltas.' },
    });
    assert.equal(v2.candidateState, 'LANDING');

    // The preparations and checks answered through the services above never ended as jobs, and hold every slot the
    // runner has.
    await prisma.projectIntegrationJob.updateMany({
      where: { projectId: w.projectId, kind: { in: ['PREPARE_CANDIDATE', 'LANDING_STEP_SHELL'] }, finishedAt: null },
      data: { state: 'CANCELLED', finishedAt: new Date() },
    });
    // C2 lands into the pull request C1 opened: on its branch, not on one of its own, leased on its head.
    const [landCmd2] = await dispatchIntegrationJobs(svcs.db, {
      runnerId: w.runnerId, leaseOwner: randomUUID(), draining: false, capabilities: CAPABILITIES,
    }, logger, svcs.openItems, async () => true);
    assert.equal(landCmd2?.jobId, v2.landJobId);
    assert.deepEqual(
      [landCmd2.landVia, landCmd2.pullRequestOpen, landCmd2.landingRef, landCmd2.landingRefSha],
      ['PULL_REQUEST', true, pullRequest.headRef, pullRequest.headSha],
    );
    // Its runner finds main moved again; what follows that answer is the move below.
    await applyIntegrationJobResult(svcs.db, {
      jobId: landCmd2.jobId, ownerId: w.ownerId, runnerId: w.runnerId,
      body: {
        claimGeneration: landCmd2.claimGeneration, leaseOwner: landCmd2.leaseOwner, state: 'ERROR', phase: 'PUSH',
        upstreamSha: B3, errorCode: 'TARGET_MOVED', errorDetail: { newBaseSha: B3 },
      } as never,
    });

    // Move B2 -> B3 spawns Cycle 3 (catchUpAttempt = 3).
    const move2 = await svcs.candidates.handleUpstreamMoved({
      ownerId: w.ownerId,
      candidateId: c2.id,
      oldBaseSha: B2,
      newBaseSha: B3,
    });
    assert.equal(move2.action, 'SPAWNED_CHILD');
    assert.equal(move2.parentState, 'SUPERSEDED');
    assert.equal(move2.catchUpAttempt, 3);
    assert.ok(move2.childCandidateId);
    await assertHandedOn(c2, await prisma.projectLandingCandidate.findUniqueOrThrow({ where: { id: move2.childCandidateId } }));

    // ── Cycle 3: transitive delta STILL spans B0..B3 and B1..B3!
    const prep3 = await svcs.candidates.onPrepareCompleted({
      ownerId: w.ownerId,
      candidateId: move2.childCandidateId!,
      outcome: 'READY',
      baseSha: B3,
      candidateCommitSha: sha('9'),
      candidateTreeSha: sha('b'),
    });
    const bundle3 = await svcs.policyGate.buildContextBundle(w.ownerId, move2.childCandidateId!, { baseSha: B3 });
    assert.equal(bundle3.catchUp?.catchUpAttempt, 3);
    assert.deepEqual(
      bundle3.catchUp?.transitiveDeltas.map((d) => d.gitDiffCommand).sort(),
      [`git diff ${B0}..${B3}`, `git diff ${B1}..${B3}`].sort(),
    );

    const plan3 = await svcs.policyGate.submitPlan({
      ownerId: w.ownerId,
      projectId: w.projectId,
      candidateId: move2.childCandidateId!,
      actingSessionId: prep3.policySessionId!,
      rawPlan: {
        riskLevel: 'LOW',
        rationale: 'Cycle 3 disjoint docs move.',
        staticDiffFindings: [],
        wikiSourcesUsed: [],
        explicitlySkipped: [],
        stages: [{
          stageIndex: 0,
          steps: [{
            kind: 'SHELL',
            id: 'unit',
            name: 'Web unit tests',
            command: 'npm test',
            why: 'Disjoint transitive delta B0..B3',
            reusedStepId: unitStepC0.id,
            originalReceiptBaseSha: B0,
          }],
        }],
      },
    });
    assert.equal(plan3.candidateState, 'JUDGING');
    const c3Judging = await prisma.projectLandingCandidate.findUniqueOrThrow({ where: { id: move2.childCandidateId! } });
    const v3 = await svcs.policyGate.recordVerdict({
      ownerId: w.ownerId,
      projectId: w.projectId,
      candidateId: c3Judging.id,
      actingSessionId: c3Judging.policySessionId!,
      rawVerdict: { verdict: 'PASS', summary: 'Cycle 3 passed.' },
    });
    assert.equal(v3.candidateState, 'LANDING');

    // The door reads the pull request while C3 holds it, and leaves it open.
    const { door, calls } = doorOnGithub(svcs.db, svcs.candidates);
    door.onApplicationBootstrap();
    t.after(() => door.onModuleDestroy());
    await door.retireForLanding(c1.landingId);
    await door.retireForLanding(c2.landingId);
    assert.deepEqual(calls, []);

    // ── The last cycle a lineage may have, moved again (B3 -> B4): FAILED (TARGET_MOVED_EXHAUSTED) + Coordinator item!
    await prisma.projectLandingCandidate.update({
      where: { id: c3Judging.id }, data: { catchUpAttempt: MAX_TOTAL_CATCH_UP_LINEAGE },
    });
    const exhausted = await svcs.candidates.handleUpstreamMoved({
      ownerId: w.ownerId,
      candidateId: c3Judging.id,
      oldBaseSha: B3,
      newBaseSha: B4,
    });
    assert.equal(exhausted.action, 'EXHAUSTED');
    assert.equal(exhausted.parentState, 'FAILED');
    assert.equal(exhausted.failureCode, 'TARGET_MOVED_EXHAUSTED');
    assert.equal(exhausted.childCandidateId, null);
    assert.ok(exhausted.openItemId);

    const c3Final = await prisma.projectLandingCandidate.findUniqueOrThrow({ where: { id: c3Judging.id } });
    assert.equal(c3Final.state, 'FAILED');
    assert.equal(c3Final.failureCode, 'TARGET_MOVED_EXHAUSTED');
    assert.equal(await prisma.projectLandingCandidate.count({ where: { catchUpFromId: c3Judging.id } }), 0);

    // No child takes the pull request on, so it is closed as C3's landing settles, and its branch deleted (§4.8).
    const closing = () => prisma.githubPullRequest.findUniqueOrThrow({ where: { id: pullRequest.id } });
    for (const since = Date.now(); (await closing()).state === 'OPEN' && Date.now() - since < 20_000;) {
      await new Promise((resolve) => setTimeout(resolve, 20));
    }
    const closed = await closing();
    assert.deepEqual([closed.state, closed.closedBy, closed.landingId], ['CLOSED', 'orbit-catchup', c3Judging.landingId]);
    assert.deepEqual(calls, [
      'PATCH #42 {"state":"closed"}',
      'COMMENT #42 Closed by Orbit: main kept moving while Orbit was landing it',
      `DELETE ${pullRequest.headRef.replace('refs/heads/', '')}`,
    ]);

    const item = await prisma.projectOpenItem.findUniqueOrThrow({ where: { id: exhausted.openItemId! } });
    assert.equal(item.assignee, 'COORDINATOR');
    assert.equal(item.workSessionId, null);
    assert.equal(item.kind, 'INTEGRATION_ERROR');
    const itemPayload = item.payload as { failureCode?: string; stepReceipts?: unknown[] };
    assert.equal(itemPayload.failureCode, 'TARGET_MOVED_EXHAUSTED');
    assert.ok(Array.isArray(itemPayload.stepReceipts) && itemPayload.stepReceipts.length === 1);

    const coordTurns = await prisma.conversationTurn.findMany({
      where: { sessionId: w.coordinatorSessionId, seq: { gt: 1 } },
    });
    assert.equal(coordTurns.length, 1, 'Coordinator must receive the TARGET_MOVED_EXHAUSTED exception item');
    assert.match(coordTurns[0]!.content ?? '', /TARGET_MOVED_EXHAUSTED/);
    assert.match(coordTurns[0]!.content ?? '', /Web unit tests/);
  });

  await t.test('2. M7 ASK_OWNER approval inheritance: inherits only when riskLevel does not increase, requiresOwnerReview is unset, and policyRevision is unchanged', async () => {
    const w = await seedProject(prisma, { label: 'm7', authority: 'ASK_OWNER' });
    const B0 = sha('1');
    const B1 = sha('2');
    const B2 = sha('3');
    const B3 = sha('4');

    async function runCandidateToJudging(
      candidateId: string,
      baseSha: string,
      commitSha: string,
      treeSha: string,
      planInput: {
        riskLevel: 'LOW' | 'MEDIUM' | 'HIGH';
        requiresOwnerReview?: { reason: string };
        reusedStepId?: string;
        originalReceiptBaseSha?: string;
      },
    ) {
      const prep = await svcs.candidates.onPrepareCompleted({
        ownerId: w.ownerId,
        candidateId,
        outcome: 'READY',
        baseSha,
        candidateCommitSha: commitSha,
        candidateTreeSha: treeSha,
        candidatePatchDigest: 'f'.repeat(64),
      });
      const plan = await svcs.policyGate.submitPlan({
        ownerId: w.ownerId,
        projectId: w.projectId,
        candidateId,
        actingSessionId: prep.policySessionId!,
        rawPlan: {
          riskLevel: planInput.riskLevel,
          rationale: `Plan at risk ${planInput.riskLevel}`,
          staticDiffFindings: [],
          wikiSourcesUsed: [],
          explicitlySkipped: [],
          ...(planInput.requiresOwnerReview ? { requiresOwnerReview: planInput.requiresOwnerReview } : {}),
          stages: [{
            stageIndex: 0,
            steps: [{
              kind: 'SHELL',
              id: 'check',
              name: 'Targeted check',
              command: 'npm test',
              why: 'Check candidate',
              ...(planInput.reusedStepId
                ? { reusedStepId: planInput.reusedStepId, originalReceiptBaseSha: planInput.originalReceiptBaseSha }
                : {}),
            }],
          }],
        },
      });
      if (plan.shellJobsQueued.length > 0) {
        await svcs.candidates.onShellStepCompleted({
          ownerId: w.ownerId,
          integrationJobId: plan.shellJobsQueued[0]!,
          jobState: 'READY',
          exitCode: 0,
          summary: 'ok',
        });
      }
      const judging = await prisma.projectLandingCandidate.findUniqueOrThrow({ where: { id: candidateId } });
      assert.equal(judging.state, 'JUDGING');
      const step = await prisma.projectLandingPlanStep.findFirstOrThrow({ where: { candidateId } });
      return { judging, step };
    }

    // Parent P0 (riskLevel = MEDIUM) -> AWAITING_OWNER -> owner /approve -> LANDING.
    const p0 = await svcs.candidates.createCandidate({
      ownerId: w.ownerId,
      projectId: w.projectId,
      codebaseId: w.codebaseId,
      sourceTaskIds: [w.taskId],
      sourceCommits: [{ taskId: w.taskId, sha: sha('a'), ref: `refs/heads/orbit/task/${w.taskId}` }],
    });
    const { judging: p0Judging, step: p0Step } = await runCandidateToJudging(
      p0.candidateId, B0, sha('a'), sha('b'), { riskLevel: 'MEDIUM' },
    );
    const p0Verdict = await svcs.policyGate.recordVerdict({
      ownerId: w.ownerId,
      projectId: w.projectId,
      candidateId: p0.candidateId,
      actingSessionId: p0Judging.policySessionId!,
      rawVerdict: { verdict: 'PASS', summary: 'P0 green' },
    });
    assert.equal(p0Verdict.candidateState, 'AWAITING_OWNER');

    const approvedP0 = await svcs.candidates.approveCandidate({
      ownerId: w.ownerId,
      projectId: w.projectId,
      candidateId: p0.candidateId,
      actingSessionId: undefined,
      candidateTreeSha: sha('b'),
      policyRevision: 1,
    });
    assert.equal(approvedP0.state, 'LANDING');

    // Case A: Child P1 has riskLevel = LOW (<= MEDIUM), requiresOwnerReview unset, policyRevision = 1 unchanged -> INHERITS APPROVAL -> LANDING!
    const move0 = await svcs.candidates.handleUpstreamMoved({
      ownerId: w.ownerId,
      candidateId: p0.candidateId,
      oldBaseSha: B0,
      newBaseSha: B1,
    });
    assert.equal(move0.action, 'SPAWNED_CHILD');
    const { judging: p1Judging } = await runCandidateToJudging(
      move0.childCandidateId!, B1, sha('c'), sha('d'), {
        riskLevel: 'LOW',
        reusedStepId: p0Step.id,
        originalReceiptBaseSha: B0,
      },
    );
    const p1Verdict = await svcs.policyGate.recordVerdict({
      ownerId: w.ownerId,
      projectId: w.projectId,
      candidateId: p1Judging.id,
      actingSessionId: p1Judging.policySessionId!,
      rawVerdict: { verdict: 'PASS', summary: 'P1 green with lower risk' },
    });
    assert.equal(p1Verdict.candidateState, 'LANDING', 'child with non-increasing risk, no requiresOwnerReview, and same policyRevision inherits ASK_OWNER approval');
    assert.equal(p1Verdict.inheritedOwnerApproval, true);
    assert.ok(p1Verdict.landJobId);

    // Case B: Child P2 increases riskLevel (LOW -> MEDIUM) -> MUST return to AWAITING_OWNER (M7)!
    const move1 = await svcs.candidates.handleUpstreamMoved({
      ownerId: w.ownerId,
      candidateId: p1Judging.id,
      oldBaseSha: B1,
      newBaseSha: B2,
    });
    assert.equal(move1.action, 'SPAWNED_CHILD');
    const { judging: p2Judging } = await runCandidateToJudging(
      move1.childCandidateId!, B2, sha('e'), sha('f'), {
        riskLevel: 'MEDIUM',
        reusedStepId: p0Step.id,
        originalReceiptBaseSha: B0,
      },
    );
    const p2Verdict = await svcs.policyGate.recordVerdict({
      ownerId: w.ownerId,
      projectId: w.projectId,
      candidateId: p2Judging.id,
      actingSessionId: p2Judging.policySessionId!,
      rawVerdict: { verdict: 'PASS', summary: 'P2 green but risk increased from parent LOW to MEDIUM' },
    });
    assert.equal(p2Verdict.candidateState, 'AWAITING_OWNER', 'riskLevel increase must block approval inheritance (M7)');

    // Owner approves P2 (riskLevel MEDIUM) -> move -> Case C: Child P3 sets requiresOwnerReview -> MUST return to AWAITING_OWNER!
    await svcs.candidates.approveCandidate({
      ownerId: w.ownerId,
      projectId: w.projectId,
      candidateId: p2Judging.id,
      actingSessionId: undefined,
      candidateTreeSha: sha('f'),
      policyRevision: 1,
    });
    const move2 = await svcs.candidates.handleUpstreamMoved({
      ownerId: w.ownerId,
      candidateId: p2Judging.id,
      oldBaseSha: B2,
      newBaseSha: B3,
    });
    const { judging: p3Judging } = await runCandidateToJudging(
      move2.childCandidateId!, B3, sha('7'), sha('8'), {
        riskLevel: 'LOW',
        requiresOwnerReview: { reason: 'Upstream introduced schema touch near candidate' },
        reusedStepId: p0Step.id,
        originalReceiptBaseSha: B0,
      },
    );
    const p3Verdict = await svcs.policyGate.recordVerdict({
      ownerId: w.ownerId,
      projectId: w.projectId,
      candidateId: p3Judging.id,
      actingSessionId: p3Judging.policySessionId!,
      rawVerdict: { verdict: 'PASS', summary: 'P3 green but requiresOwnerReview set' },
    });
    assert.equal(p3Verdict.candidateState, 'AWAITING_OWNER', 'requiresOwnerReview must block approval inheritance (M7)');

    await svcs.candidates.cancelCandidateForOwner({
      ownerId: w.ownerId,
      projectId: w.projectId,
      candidateId: p3Judging.id,
      actingSessionId: undefined,
      reason: 'cleanup before Case D',
    });

    // Case D: Policy revision bumped (1 -> 2) -> child MUST return to AWAITING_OWNER even if riskLevel LOW & requiresOwnerReview unset!
    const q0 = await svcs.candidates.createCandidate({
      ownerId: w.ownerId,
      projectId: w.projectId,
      codebaseId: w.codebaseId,
      sourceTaskIds: [w.taskId],
      sourceCommits: [{ taskId: w.taskId, sha: sha('a'), ref: `refs/heads/orbit/task/${w.taskId}` }],
    });
    const { judging: q0Judging, step: q0Step } = await runCandidateToJudging(
      q0.candidateId, B0, sha('1'), sha('2'), { riskLevel: 'MEDIUM' },
    );
    await svcs.policyGate.recordVerdict({
      ownerId: w.ownerId,
      projectId: w.projectId,
      candidateId: q0.candidateId,
      actingSessionId: q0Judging.policySessionId!,
      rawVerdict: { verdict: 'PASS', summary: 'Q0 green' },
    });
    await svcs.candidates.approveCandidate({
      ownerId: w.ownerId,
      projectId: w.projectId,
      candidateId: q0.candidateId,
      actingSessionId: undefined,
      candidateTreeSha: sha('2'),
      policyRevision: 1,
    });

    // Owner updates policy, bumping policyRevision 1 -> 2 before child completes JUDGING.
    await prisma.projectLandingPolicy.update({
      where: { projectId: w.projectId },
      data: { policyRevision: 2, policyText: 'Stricter bar rev 2' },
    });
    const qMove = await svcs.candidates.handleUpstreamMoved({
      ownerId: w.ownerId,
      candidateId: q0.candidateId,
      oldBaseSha: B0,
      newBaseSha: B1,
    });
    const { judging: q1Judging } = await runCandidateToJudging(
      qMove.childCandidateId!, B1, sha('3'), sha('4'), {
        riskLevel: 'LOW',
        reusedStepId: q0Step.id,
        originalReceiptBaseSha: B0,
      },
    );
    const q1Verdict = await svcs.policyGate.recordVerdict({
      ownerId: w.ownerId,
      projectId: w.projectId,
      candidateId: q1Judging.id,
      actingSessionId: q1Judging.policySessionId!,
      rawVerdict: { verdict: 'PASS', summary: 'Q1 green after policy edit' },
    });
    assert.equal(q1Verdict.candidateState, 'AWAITING_OWNER', 'policyRevision change must block approval inheritance (M7)');

    // Smart Catch-Up lineage resolution: querying ancestor p0 exposes latestInLineage = p3Judging,
    // and followLineage = true returns p3Judging directly in candidates.
    const ancestorRead = await svcs.candidates.listLandings({
      ownerId: w.ownerId,
      projectId: w.projectId,
      candidateId: p0.candidateId,
    });
    assert.deepEqual(ancestorRead.candidates.map((c) => c.id), [p0.candidateId]);
    assert.equal(ancestorRead.latestInLineage?.id, p3Judging.id);
    assert.equal(ancestorRead.latestInLineage?.state, 'CANCELLED');

    const followedRead = await svcs.candidates.listLandings({
      ownerId: w.ownerId,
      projectId: w.projectId,
      candidateId: p0.candidateId,
      followLineage: true,
    });
    assert.deepEqual(followedRead.candidates.map((c) => c.id), [p3Judging.id]);
    assert.equal(followedRead.latestInLineage?.id, p3Judging.id);

    // Querying q0 resolves latestInLineage = q1Judging (active AWAITING_OWNER).
    const qFollow = await svcs.candidates.listLandings({
      ownerId: w.ownerId,
      projectId: w.projectId,
      candidateId: q0.candidateId,
      followLineage: true,
    });
    assert.deepEqual(qFollow.candidates.map((c) => c.id), [q1Judging.id]);
    assert.equal(qFollow.latestInLineage?.state, 'AWAITING_OWNER');
  });

  /** A 40-character commit or tree id, a different one for each number. */
  const nthSha = (n: number) => n.toString(16).padStart(40, '0');

  /**
   * Prepare a candidate on `base` (`n` makes its commit and tree its own), plan one check, or reuse `receipt`'s, and
   * sign it PASS, which lands it: the projects below are AUTOMATIC and alone on their line. Returns the check's step.
   */
  async function passAndLand(
    w: Awaited<ReturnType<typeof seedProject>>,
    candidateId: string,
    base: string,
    n: number,
    receipt?: { stepId: string; base: string },
  ) {
    const prep = await svcs.candidates.onPrepareCompleted({
      ownerId: w.ownerId, candidateId, outcome: 'READY',
      baseSha: base, candidateCommitSha: nthSha(0x1000 + n), candidateTreeSha: nthSha(0x2000 + n),
    });
    const plan = await svcs.policyGate.submitPlan({
      ownerId: w.ownerId, projectId: w.projectId, candidateId, actingSessionId: prep.policySessionId!,
      rawPlan: {
        riskLevel: 'LOW', rationale: 'One targeted check.', staticDiffFindings: [], wikiSourcesUsed: [], explicitlySkipped: [],
        stages: [{
          stageIndex: 0,
          steps: [{
            kind: 'SHELL', id: 'unit', name: 'Web unit tests', command: 'npm test', why: 'Checks the change',
            ...(receipt ? { reusedStepId: receipt.stepId, originalReceiptBaseSha: receipt.base } : {}),
          }],
        }],
      },
    });
    for (const integrationJobId of plan.shellJobsQueued) {
      await svcs.candidates.onShellStepCompleted({
        ownerId: w.ownerId, integrationJobId, jobState: 'READY', exitCode: 0, summary: 'ok',
      });
    }
    const judging = await prisma.projectLandingCandidate.findUniqueOrThrow({ where: { id: candidateId } });
    const verdict = await svcs.policyGate.recordVerdict({
      ownerId: w.ownerId, projectId: w.projectId, candidateId, actingSessionId: judging.policySessionId!,
      rawVerdict: { verdict: 'PASS', summary: 'Green.' },
    });
    assert.equal(verdict.candidateState, 'LANDING');
    return prisma.projectLandingPlanStep.findFirstOrThrow({ where: { candidateId } });
  }

  await t.test('3. more than three green catch-ups in a row keep going, keep their place in the queue, and cost the spend fuse nothing', async () => {
    const w = await seedProject(prisma, { label: 'busy', authority: 'AUTOMATIC' });
    // The strictest session budget there is: the coordinator's own submission reaches it, and one more would pause it.
    await prisma.project.update({ where: { id: w.projectId }, data: { convergenceThresholds: { maxSessionsOpenedPerDay: 1 } } });
    const convergence = new CoordinatorConvergenceService(svcs.db);
    const fuse = new ProjectFuseService(svcs.db, convergence, svcs.sessions, {} as never);
    const moves = 7;

    const root = await svcs.candidates.createCandidate({
      ownerId: w.ownerId, projectId: w.projectId, codebaseId: w.codebaseId, sourceTaskIds: [w.taskId],
      sourceCommits: [{ taskId: w.taskId, sha: sha('a'), ref: `refs/heads/orbit/task/${w.taskId}` }],
    });
    const unit = await passAndLand(w, root.candidateId, nthSha(1), 0);
    const { queuedToLandAt } = await prisma.projectLandingCandidate.findUniqueOrThrow({ where: { id: root.candidateId } });
    assert.ok(queuedToLandAt);
    const spentBefore = (await convergence.assessSpend(w.projectId)).spend;
    assert.equal(spentBefore.sessionsOpened, 1, 'the submission itself is spend');

    let current = root.candidateId;
    for (let cycle = 1; cycle <= moves; cycle += 1) {
      const moved = await svcs.candidates.handleUpstreamMoved({
        ownerId: w.ownerId, candidateId: current, oldBaseSha: nthSha(cycle), newBaseSha: nthSha(cycle + 1),
      });
      assert.equal(moved.action, 'SPAWNED_CHILD', `move ${cycle}: another catch-up, not TARGET_MOVED_EXHAUSTED`);
      const child = await prisma.projectLandingCandidate.findUniqueOrThrow({ where: { id: moved.childCandidateId! } });
      assert.equal(child.catchUpAttempt, cycle);
      assert.equal(child.nonCleanCatchUpCount, 0);
      assert.deepEqual(child.queuedToLandAt, queuedToLandAt, 'the place it first queued at');
      // The one receipt of the lineage, the root's, still counts however many generations ago it ran.
      await passAndLand(w, child.id, nthSha(cycle + 1), cycle, { stepId: unit.id, base: nthSha(1) });
      assert.deepEqual((await prisma.projectLandingCandidate.findUniqueOrThrow({ where: { id: child.id } })).queuedToLandAt, queuedToLandAt);
      assert.equal(await fuse.evaluate(w.projectId, { table: 'project_landing_candidate', id: child.id }), null,
        `move ${cycle}: the fuse is not blown`);
      current = child.id;
    }

    assert.ok(moves > MAX_NON_CLEAN_CATCH_UPS);
    assert.deepEqual((await convergence.assessSpend(w.projectId)).spend, spentBefore, 'catch-ups are nobody\'s spend');
    assert.equal(await prisma.projectFuseEpisode.count({ where: { projectId: w.projectId } }), 0);
    assert.equal(await prisma.projectOpenItem.count({ where: { projectId: w.projectId } }), 0);
    assert.equal(await prisma.conversationTurn.count({ where: { sessionId: w.coordinatorSessionId } }), 1, 'the coordinator is not woken');
  });

  await t.test('4. after three catch-ups in a row that conflicted, the next move is TARGET_MOVED_EXHAUSTED; a green one starts the count over', async () => {
    const w = await seedProject(prisma, { label: 'rough', authority: 'AUTOMATIC' });
    let base = 1;
    let n = 0;
    const land = async (candidateId: string) => passAndLand(w, candidateId, nthSha(base), n += 1);
    const move = async (candidateId: string) => {
      const from = nthSha(base);
      base += 1;
      return svcs.candidates.handleUpstreamMoved({ ownerId: w.ownerId, candidateId, oldBaseSha: from, newBaseSha: nthSha(base) });
    };
    const countOf = async (id: string) =>
      (await prisma.projectLandingCandidate.findUniqueOrThrow({ where: { id } })).nonCleanCatchUpCount;
    /** The catch-up conflicts, the author fixes it, and the fix is a new candidate (W7). */
    const conflictAndFix = async (candidateId: string): Promise<string> => {
      const conflicted = await svcs.candidates.onPrepareCompleted({
        ownerId: w.ownerId, candidateId, outcome: 'CONFLICT', conflicts: ['src/web/src/App.tsx'],
      });
      assert.equal(conflicted.state, 'CONFLICT');
      const next = await prisma.$transaction((tx) => createNextCandidateGenerationAfterStageInTx(tx, {
        ownerId: w.ownerId, projectId: w.projectId, codebaseId: w.codebaseId, priorCandidateId: candidateId,
        fixedTaskId: w.taskId, fixedSha: nthSha(0x3000 + base), fixedRef: `refs/heads/orbit/task/${w.taskId}`,
        stageJobId: randomUUID(), hostSessionId: w.coordinatorSessionId,
      }));
      return next!.candidateId;
    };

    const root = await svcs.candidates.createCandidate({
      ownerId: w.ownerId, projectId: w.projectId, codebaseId: w.codebaseId, sourceTaskIds: [w.taskId],
      sourceCommits: [{ taskId: w.taskId, sha: sha('a'), ref: `refs/heads/orbit/task/${w.taskId}` }],
    });
    await land(root.candidateId);
    let current = await conflictAndFix((await move(root.candidateId)).childCandidateId!);
    assert.equal(await countOf(current), 1);

    // A green catch-up after it: the run is over.
    await land(current);
    const green = (await move(current)).childCandidateId!;
    assert.equal(await countOf(green), 1, 'one so far');
    await land(green);
    const afterGreen = (await move(green)).childCandidateId!;
    assert.equal(await countOf(afterGreen), 0, 'none in a row');

    current = afterGreen;
    for (let wrong = 1; wrong <= MAX_NON_CLEAN_CATCH_UPS; wrong += 1) {
      const fixed = await conflictAndFix(current);
      assert.equal(await countOf(fixed), wrong);
      await land(fixed);
      const moved = await move(fixed);
      if (wrong < MAX_NON_CLEAN_CATCH_UPS) {
        assert.equal(moved.action, 'SPAWNED_CHILD');
        current = moved.childCandidateId!;
        continue;
      }
      assert.equal(moved.action, 'EXHAUSTED');
      assert.equal(moved.failureCode, 'TARGET_MOVED_EXHAUSTED');
      const item = await prisma.projectOpenItem.findUniqueOrThrow({ where: { id: moved.openItemId! } });
      assert.equal(item.assignee, 'COORDINATOR');
      assert.equal(item.title, 'Landing candidate exhausted 3 Smart Catch-Up cycles in a row without a clean one (TARGET_MOVED_EXHAUSTED)');
    }
  });

  await t.test('5. a project whose coordinator is gone, or has no checkout, queues every candidate job under the session that prepared it', async () => {
    for (const coordinator of ['NONE', 'NO_CHECKOUT'] as const) {
      const w = await seedProject(prisma, { label: `host-${coordinator.toLowerCase().replace('_', '-')}`, authority: 'AUTOMATIC' });
      const workSessionId = randomUUID();
      await prisma.session.create({
        data: {
          id: workSessionId, ownerId: w.ownerId, creatorId: w.ownerId, workspaceId: w.workspaceId, assignedRunnerId: w.runnerId,
          taskId: w.taskId, startsTaskWork: true, title: 'did the work', prompt: 'work', dispatchOrigin: SessionDispatchOrigin.USER,
        },
      });
      if (coordinator === 'NONE') {
        await prisma.project.update({ where: { id: w.projectId }, data: { coordinatorSessionId: null } });
      } else {
        await prisma.session.update({ where: { id: w.coordinatorSessionId }, data: { workspaceId: null } });
      }
      const hosts = async (landingId: string) => (await prisma.projectIntegrationJob.findMany({
        where: { landingId }, orderBy: { createdAt: 'asc' }, select: { kind: true, sessionId: true },
      })).map((job) => [job.kind, job.sessionId]);
      /** One candidate from its prepared tree to its verdict, with one shell step. */
      const judge = async (candidateId: string, baseSha: string, treeSha: string) => {
        const prep = await svcs.candidates.onPrepareCompleted({
          ownerId: w.ownerId, candidateId, outcome: 'READY', baseSha, candidateCommitSha: sha('c'), candidateTreeSha: treeSha,
        });
        const plan = await svcs.policyGate.submitPlan({
          ownerId: w.ownerId, projectId: w.projectId, candidateId, actingSessionId: prep.policySessionId!,
          rawPlan: {
            riskLevel: 'LOW', rationale: 'one check', staticDiffFindings: [], wikiSourcesUsed: [], explicitlySkipped: [],
            stages: [{ stageIndex: 0, steps: [{ kind: 'SHELL', id: 'unit', name: 'Unit tests', command: 'npm test', why: 'the check' }] }],
          },
        });
        await svcs.candidates.onShellStepCompleted({
          ownerId: w.ownerId, integrationJobId: plan.shellJobsQueued[0]!, jobState: 'READY', exitCode: 0, summary: 'ok',
        });
        const judging = await prisma.projectLandingCandidate.findUniqueOrThrow({ where: { id: candidateId } });
        return svcs.policyGate.recordVerdict({
          ownerId: w.ownerId, projectId: w.projectId, candidateId, actingSessionId: judging.policySessionId!,
          rawVerdict: { verdict: 'PASS', summary: 'green' },
        });
      };
      const everyJob = [['PREPARE_CANDIDATE', workSessionId], ['LANDING_STEP_SHELL', workSessionId], ['LAND_CANDIDATE', workSessionId]];

      const parent = await svcs.candidates.createCandidate({
        ownerId: w.ownerId, projectId: w.projectId, codebaseId: w.codebaseId, sourceTaskIds: [w.taskId],
        sourceCommits: [{ taskId: w.taskId, sha: sha('a'), ref: `refs/heads/orbit/task/${w.taskId}` }],
        hostSessionId: workSessionId,
      });
      assert.equal((await judge(parent.candidateId, sha('1'), sha('d'))).candidateState, 'LANDING');
      const parentRow = await prisma.projectLandingCandidate.findUniqueOrThrow({ where: { id: parent.candidateId } });
      assert.deepEqual(await hosts(parentRow.landingId), everyJob, coordinator);

      // The catch-up child has prepared nothing yet, so its first job goes where its parent's went; the owner's approval
      // queues its landing there too.
      const moved = await svcs.candidates.handleUpstreamMoved({
        ownerId: w.ownerId, candidateId: parent.candidateId, oldBaseSha: sha('1'), newBaseSha: sha('2'),
      });
      assert.equal(moved.action, 'SPAWNED_CHILD');
      await prisma.projectLandingPolicy.updateMany({ where: { projectId: w.projectId }, data: { authority: 'ASK_OWNER' } });
      assert.equal((await judge(moved.childCandidateId!, sha('2'), sha('e'))).candidateState, 'AWAITING_OWNER');
      const approved = await svcs.candidates.approveCandidate({
        ownerId: w.ownerId, projectId: w.projectId, candidateId: moved.childCandidateId!, actingSessionId: undefined,
        candidateTreeSha: sha('e'), policyRevision: 1,
      });
      assert.equal(approved.state, 'LANDING');
      assert.deepEqual(await hosts(moved.childLandingId!), everyJob, `${coordinator}, the catch-up child`);
    }
  });
});
