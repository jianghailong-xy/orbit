/**
 * Agent-First Landing P1d (§7.1, §7.3, §9.3–9.4, §12 Phase 1):
 *   1. `land_tree` atomic J1/J2/M7 authority enforcement (unconfirmed policy, stale policyRevision,
 *      incomplete steps, non-PASS gateVerdict, AUTOMATIC vs ASK_OWNER / requiresOwnerReview,
 *      J1 partial unique index serialization, and defense-in-depth handOut refusal).
 *   2. Owner HTTP doors `POST /projects/:id/landings/:candidateId/{approve,decline,cancel}`,
 *      `GET /projects/:id/landings` (with read-derived `quiet`/`quietSeconds` > 15m), and MCP
 *      `project_landing_get` (`GET /runner/projects/:id/landings`): `X-Orbit-Session-Id` refusal,
 *      `@PatForbidden('OWNER_INTERACTIVE')`, CAS `{ candidateTreeSha, policyRevision }`, and
 *      cross-tenant isolation.
 *   3. Protected-branch `PULL_REQUEST` transport (`LANDING -> PULL_REQUEST` releasing J1, settling
 *      via J-T15 to `LANDED` with §4.4 post-merge J2 `LANDED_TREE_MISMATCH` exception or to
 *      `FAILED` without opening a LANDED item).
 *   4. `LANDED` settlement: M9 `SessionMergeReceipt` rows for all `sourceTaskIds[]` (0424-safe for
 *      deleted sessions, preserving `sourceSha` lineage for `upstreamReceiptCarriesLine`),
 *      `storeDerivedProjectStatus` (`OPEN -> DONE`), rev 47 `PROJECT_MERGED_INTO_UPSTREAM` wake,
 *      and `LANDED_WITHOUT_CONFIRMATION` intact on `PLATFORM` projects.
 *
 *   bash scripts/run-pg-spec.sh src/apiserver/src/projects/landing-candidate-lifecycle.pg.spec.ts
 */
import { reconcileMachineFromWorkspace } from '../workspaces/workspace-machine';
import assert from 'node:assert/strict';
import { createHash, randomUUID } from 'node:crypto';
import { test } from 'node:test';

import { Logger } from '@nestjs/common';
import { JwtService } from '@nestjs/jwt';
import {
  CreatorType,
  Prisma,
  ProjectStatus,
  RunnerStatus,
  SessionDispatchOrigin,
  TaskCompletionCriterion,
  type PrismaClient,
  type Runner,
} from '@prisma/client';
import { AgentProvider, INTEGRATION_PULL_REQUEST_CAPABILITY, uuidToBase62 } from '@orbit/shared';
import { Client } from 'pg';

import { PAT_SCOPES, PatService } from '../auth/pat.service';
import { call, startApiserver, type Apiserver } from '../auth/pat-test-apiserver';
import { hashPassword } from '../common/crypto.util';
import { prismaClientFor } from '../prisma/prisma-client';
import type { PrismaService } from '../prisma/prisma.service';
import { deliverIntegrationAftermath } from '../runner-api/integration-aftermath';
import {
  applyIntegrationJobResult,
  dispatchIntegrationJobs,
} from '../runner-api/integration-job-relay';
import { MergeReceiptService } from '../sessions/merge-receipt.service';
import type { SessionsService } from '../sessions/sessions.service';
import {
  assertCoordinatorPgUrlIsIsolated,
  verifyCoordinatorPgIdentity,
} from './coordinator-pg-test-safety';
import type { CompletionInputRouter } from './completion-input-router.service';
import { CoordinatorConvergenceService } from './coordinator-convergence.service';
import { CoordinatorDeliveryService } from './coordinator-delivery.service';
import { CoordinatorWakeService } from './coordinator-wake.service';
import { LandingCandidateService } from './landing-candidate.service';
import { ensureLandingSession } from './landing-session';
import { LandingVerifierService } from './landing-verifier.service';
import { PolicyGateService } from './policy-gate.service';
import { criteriaFromDefinitions, standardSetVersion } from './project-acceptance';
import { readCriterionLanding } from './project-criterion-landing';
import { storeDerivedProjectStatus } from './project-done-derived';
import { ProjectMergedProducer } from './project-merged.producer';
import { ProjectOpenItemService } from './project-open-item.service';

const URL = process.env.COORDINATOR_PG_URL;
const skip = !URL;
const SHA = (ch: string) => ch.repeat(40);
const RUN = randomUUID().slice(0, 8);

function makeSessionsStub(prisma: PrismaClient, runnerId: string, workspaceId: string) {
  return {
    async create(
      owner: string,
      dto: { workspaceId?: string; title?: string; prompt: string },
      opts?: { id?: string; openedBy?: string },
    ) {
      const id = opts?.id ?? randomUUID();
      return prisma.session.create({
        data: {
          id,
          ownerId: owner,
          creatorId: owner,
          workspaceId: dto.workspaceId ?? workspaceId,
          assignedRunnerId: runnerId,
          title: dto.title ?? 'Stub Session',
          prompt: dto.prompt,
          provider: AgentProvider.CODEX,
          engine: AgentProvider.CODEX,
          model: 'gpt-5-codex',
          dispatchOrigin: SessionDispatchOrigin.PROJECT_COORDINATOR,
          openedBy: opts?.openedBy ?? 'POLICY_GATE',
        },
        select: { id: true },
      });
    },
    async receiveBlockedReasonFor() { return null; },
    async createTurn() { return { id: randomUUID() }; },
    async resume() { return { id: randomUUID() }; },
    async interrupt() { return { interrupted: true }; },
  } as unknown as SessionsService;
}

test('Agent-First Landing P1d: land_tree authority, owner doors, PR transport, and M9 settlement', {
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
  const logger = new Logger('P1dLifecycleSpec');
  let server: Apiserver | undefined;

  t.after(async () => {
    await server?.stop();
    await prisma.$disconnect().catch(() => undefined);
    await sql.end().catch(() => undefined);
  });

  const jwtSecret = `p1d-lifecycle-${randomUUID()}`;
  server = await startApiserver(url, jwtSecret);

  const ownerId = randomUUID();
  const ownerEmail = `p1d-owner-${RUN}-${ownerId}@test.invalid`;
  await prisma.user.create({
    data: { id: ownerId, email: ownerEmail, name: 'P1d Owner', passwordHash: hashPassword('pw') },
  });
  const otherOwnerId = randomUUID();
  const otherEmail = `p1d-other-${RUN}-${otherOwnerId}@test.invalid`;
  await prisma.user.create({
    data: { id: otherOwnerId, email: otherEmail, name: 'Other Owner', passwordHash: hashPassword('pw') },
  });

  const jwt = new JwtService({ secret: jwtSecret });
  const ownerJwt = await jwt.signAsync({ sub: ownerId, email: ownerEmail });
  const otherJwt = await jwt.signAsync({ sub: otherOwnerId, email: otherEmail });
  const pats = new PatService(db);
  const ownerPat = (
    await pats.issue(ownerId, {
      name: `p1d-pat-${RUN}`,
      scopes: [...PAT_SCOPES],
      expiresInDays: 30,
      createdVia: 'WEB',
    })
  ).token;

  const runnerId = randomUUID();
  const runnerToken = `p1d-runner-tok-${randomUUID()}`;
  const runner: Runner = await prisma.runner.create({
    data: {
      id: runnerId,
      ownerId,
      name: `p1d-runner-${runnerId.slice(0, 8)}`,
      tokenHash: createHash('sha256').update(runnerToken).digest('hex'),
      status: RunnerStatus.ONLINE,
      capabilities: ['integration-job/v1', 'integration-progress/v2', INTEGRATION_PULL_REQUEST_CAPABILITY],
      capabilitiesReportedAt: new Date(),
      lastHeartbeatAt: new Date(),
    },
  });

  const repoUrl = `https://github.com/acme/p1d-landing-${RUN}`;
  const workspaceId = randomUUID();
  await prisma.workspace.create({
    data: {
      id: workspaceId,
      ownerId,
      runnerId: runner.id,
      name: `p1d-ws-${RUN}`,
      workDir: `/tmp/p1d-${RUN}`,
      repoUrl,
      source: 'GITHUB',
      githubRepoId: 424242n,
      githubInstallationId: 99999n,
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
      assignedRunnerId: runner.id,
      title: 'P1d Coordinator',
      prompt: 'Coordinate landing',
      provider: AgentProvider.CLAUDE,
      engine: AgentProvider.CLAUDE,
      model: 'claude-opus-5-5',
      dispatchOrigin: SessionDispatchOrigin.USER,
      openedBy: 'COORDINATOR',
    },
  });

  const outsiderSessionId = randomUUID();
  await prisma.session.create({
    data: {
      id: outsiderSessionId,
      ownerId,
      creatorId: ownerId,
      workspaceId,
      assignedRunnerId: runner.id,
      title: 'Unrelated Session',
      prompt: 'Not part of project',
      provider: AgentProvider.CLAUDE,
      engine: AgentProvider.CLAUDE,
      model: 'claude-opus-5-5',
      dispatchOrigin: SessionDispatchOrigin.USER,
    },
  });

  const projectId = randomUUID();
  await prisma.project.create({
    data: {
      id: projectId,
      ownerId,
      title: 'P1d Lifecycle Project',
      status: ProjectStatus.OPEN,
      coordinatorSessionId,
      coordinatorWorkspaceId: workspaceId,
      acceptanceCriterionDefinitions: {
        create: [
          {
            ordinal: 1,
            text: 'Landing candidate reaches main and records M9 receipts',
            verificationMethod: 'Both tasks land onto main',
            contentHash: '0'.repeat(64),
          },
        ],
      },
    },
  });
  const criterion = await prisma.projectAcceptanceCriterionDefinition.findFirstOrThrow({
    where: { projectId },
    select: { id: true },
  });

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
      deliveryMode: 'PLATFORM',
      refAuthority: 'REMOTE',
    },
  });

  // Two tasks: task1 has a live work session; task2 has a deleted/purged work session (0424-safe).
  const task1Id = randomUUID();
  const task2Id = randomUUID();
  const task1SessionId = randomUUID();
  const task2DeletedSessionId = randomUUID();
  const task1Sha = SHA('1');
  const task2Sha = SHA('2');

  await prisma.task.create({
    data: {
      id: task1Id,
      ownerId,
      creatorType: CreatorType.USER,
      creatorId: ownerId,
      projectId,
      criterionDefinitionId: criterion.id,
      criterionRevision: 1,
      title: 'Task 1 live session',
      acceptanceCriteria: 'Passes',
      completionCriterion: TaskCompletionCriterion.EXECUTABLE,
      acceptanceCommand: 'true',
      acceptanceExpectedExitCode: 0,
      status: 'DONE',
      deliveredSha: task1Sha,
      deliveredBaseSha: SHA('a'),
      deliveredBranch: 'orbit/task-1',
    },
  });
  await prisma.session.create({
    data: {
      id: task1SessionId,
      ownerId,
      creatorId: ownerId,
      workspaceId,
      assignedRunnerId: runner.id,
      taskId: task1Id,
      title: 'Task 1 run',
      prompt: 'Do task 1',
      provider: AgentProvider.CODEX,
      engine: AgentProvider.CODEX,
      model: 'gpt-5-codex',
      dispatchOrigin: SessionDispatchOrigin.PROJECT_COORDINATOR,
      branch: 'orbit/task-1',
      baseSha: SHA('a'),
      worktreeBranch: 'orbit/task-1',
      finishedAt: new Date(),
      completedAt: new Date(),
    },
  });
  await prisma.task.update({ where: { id: task1Id }, data: { deliveredSessionId: task1SessionId } });

  await prisma.task.create({
    data: {
      id: task2Id,
      ownerId,
      creatorType: CreatorType.USER,
      creatorId: ownerId,
      projectId,
      criterionDefinitionId: criterion.id,
      criterionRevision: 1,
      title: 'Task 2 purged session',
      acceptanceCriteria: 'Passes',
      completionCriterion: TaskCompletionCriterion.EXECUTABLE,
      acceptanceCommand: 'true',
      acceptanceExpectedExitCode: 0,
      status: 'DONE',
      deliveredSha: task2Sha,
      deliveredBaseSha: SHA('a'),
      deliveredBranch: 'orbit/task-2',
      deliveredSessionId: task2DeletedSessionId,
    },
  });

  // Confirmed landing policy (revision 1, ASK_OWNER initially).
  await prisma.projectLandingPolicy.create({
    data: {
      projectId,
      ownerId,
      policyText: 'Run tests and require owner approval before landing to main.',
      authority: 'ASK_OWNER',
      policyRevision: 1,
      confirmedAt: new Date(),
      confirmedByUserId: ownerId,
      hardGuardrails: [],
    },
  });

  const sessionsStub = makeSessionsStub(prisma, runner.id, workspaceId);
  const verifiers = new LandingVerifierService(db, sessionsStub);
  const wakes = new CoordinatorWakeService(db);
  const convergence = new CoordinatorConvergenceService(db);
  const deliveries = new CoordinatorDeliveryService(db, wakes, sessionsStub);
  const mergedProducer = new ProjectMergedProducer(db, convergence, deliveries);
  const router = {
    routeMergedCandidate: (candidateId: string) => mergedProducer.afterCandidateLanded(candidateId),
    routeMergedPromotion: async () => [],
    routeSettledProjects: async () => [],
    routeSettledUnmerged: async () => [],
    routeReadyCriteria: async () => [],
    routeUnlandedCriteria: async () => [],
  } as unknown as CompletionInputRouter;
  const openItems = new ProjectOpenItemService(db, sessionsStub);
  const mergeReceipts = new MergeReceiptService(db, router);
  const policyGate = new PolicyGateService(db, verifiers, sessionsStub);
  const candidates = new LandingCandidateService(
    db,
    policyGate,
    verifiers,
    sessionsStub,
    openItems,
    undefined,
    undefined,
    undefined,
    mergedProducer,
  );

  const serialKey = `${repoUrl}::refs/heads/main`;
  const pid62 = uuidToBase62(projectId);
  let nextEpisode = 1;

  /** Helper: seed a candidate + plan + step + landing session at any state. */
  async function seedCandidate(opts: {
    state: string;
    projectId?: string;
    codebaseId?: string;
    policyRevision?: number;
    commitSha?: string;
    treeSha?: string;
    planTreeSha?: string;
    serialKey?: string;
    gateVerdict?: string | null;
    requiresOwnerNote?: string | null;
    stepStatus?: string;
    outputMovedAt?: Date | null;
    startedAt?: Date | null;
    policySessionId?: string | null;
    sourceTaskIds?: string[];
  }) {
    const targetProjectId = opts.projectId ?? projectId;
    const targetCodebaseId = opts.codebaseId ?? codebaseId;
    const candidateId = randomUUID();
    const landingId = randomUUID();
    const commitSha = opts.commitSha ?? SHA('c');
    const treeSha = opts.treeSha ?? SHA('d');
    await prisma.projectLanding.create({
      data: {
        id: landingId,
        ownerId,
        projectId: targetProjectId,
        codebaseId: targetCodebaseId,
        subject: 'CANDIDATE',
        episode: nextEpisode++,
        sessionId: randomUUID(),
      },
    });
    await ensureLandingSession(db, landingId);
    await prisma.projectLandingCandidate.create({
      data: {
        id: candidateId,
        projectId: targetProjectId,
        codebaseId: targetCodebaseId,
        ownerId,
        landingId,
        serialKey: opts.serialKey ?? serialKey,
        policyRevision: opts.policyRevision ?? 1,
        upstreamRef: 'refs/heads/main',
        sourceTaskIds: opts.sourceTaskIds ?? [task1Id, task2Id],
        sourceCommits: [
          { taskId: task1Id, sha: task1Sha, ref: 'refs/heads/orbit/task-1' },
          { taskId: task2Id, sha: task2Sha, ref: 'refs/heads/orbit/task-2' },
        ],
        baseSha: SHA('a'),
        candidateCommitSha: commitSha,
        candidateTreeSha: treeSha,
        candidateRef: `refs/heads/orbit/candidate/${candidateId}`,
        state: opts.state,
        policySessionId: opts.policySessionId ?? null,
        gateVerdict: opts.gateVerdict ?? null,
        gateSummary: opts.gateVerdict ? `Verdict ${opts.gateVerdict}` : null,
      },
    });
    const plan = await prisma.projectLandingPlan.create({
      data: {
        candidateId,
        ownerId,
        candidateCommitSha: commitSha,
        candidateTreeSha: opts.planTreeSha ?? treeSha,
        riskLevel: 'LOW',
        rationale: 'Verify unit tests',
        staticDiffFindings: [],
        wikiSourcesUsed: [],
        explicitlySkipped: [],
        requiresOwnerNote: opts.requiresOwnerNote ?? null,
      },
    });
    const step = await prisma.projectLandingPlanStep.create({
      data: {
        planId: plan.id,
        candidateId,
        ownerId,
        stageIndex: 0,
        kind: 'SHELL',
        name: 'unit-tests',
        why: 'Run unit suite',
        spec: { command: 'npm test' },
        status: opts.stepStatus ?? 'PASSED',
        outputMovedAt: opts.outputMovedAt ?? null,
        startedAt: opts.startedAt ?? null,
      },
    });
    return { candidateId, landingId, planId: plan.id, stepId: step.id, commitSha, treeSha };
  }

  // Secondary project sharing `serialKey` for testing cross-project J1 serialization under 2274.
  const j1PeerProjectId = randomUUID();
  const j1PeerCodebaseId = randomUUID();
  const j1PeerCoordId = randomUUID();
  await prisma.session.create({
    data: {
      id: j1PeerCoordId,
      ownerId,
      creatorId: ownerId,
      workspaceId,
      assignedRunnerId: runner.id,
      title: 'P1d J1 Peer Coordinator',
      prompt: 'Coordinate peer project',
      provider: AgentProvider.CODEX,
      engine: AgentProvider.CODEX,
      model: 'gpt-5-codex',
      dispatchOrigin: SessionDispatchOrigin.USER,
      openedBy: 'COORDINATOR',
    },
  });
  await prisma.project.create({
    data: {
      id: j1PeerProjectId,
      ownerId,
      title: 'P1d J1 Peer Project',
      status: ProjectStatus.OPEN,
      coordinatorSessionId: j1PeerCoordId,
      coordinatorWorkspaceId: workspaceId,
    },
  });
  await prisma.projectCodebase.create({
    data: {
      id: j1PeerCodebaseId,
      projectId: j1PeerProjectId,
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
  await prisma.projectLandingPolicy.create({
    data: {
      projectId: j1PeerProjectId,
      ownerId,
      policyText: 'Peer project policy.',
      authority: 'AUTOMATIC',
      policyRevision: 1,
      confirmedAt: new Date(),
      confirmedByUserId: ownerId,
      hardGuardrails: [],
    },
  });
  const j1PeerPid62 = uuidToBase62(j1PeerProjectId);

  // ── 1. GET /projects/:id/landings (quiet > 15m) & MCP project_landing_get ────────────────────
  await t.test('1. GET /projects/:id/landings computes read-derived quiet/quietSeconds and MCP project_landing_get enforces project session membership', async () => {
    const quietAt = new Date(Date.now() - 20 * 60_000);
    const freshAt = new Date(Date.now() - 2 * 60_000);
    const cQuiet = await seedCandidate({
      state: 'VERIFYING',
      stepStatus: 'RUNNING',
      outputMovedAt: quietAt,
      commitSha: SHA('3'),
      treeSha: SHA('4'),
    });

    const ownerRes = await call(server!, 'GET', `/api/projects/${pid62}/landings`, ownerJwt);
    assert.equal(ownerRes.status, 200, ownerRes.text);
    const quietDto = ownerRes.json.candidates.find((c: { id: string }) => c.id === uuidToBase62(cQuiet.candidateId));
    assert.ok(quietDto);
    assert.equal(quietDto.quiet, true);
    assert.ok(typeof quietDto.quietSeconds === 'number' && quietDto.quietSeconds >= 1190);
    assert.equal(quietDto.plan.steps[0].quiet, true);

    // Cross-tenant GET answers 404.
    const crossGet = await call(server!, 'GET', `/api/projects/${pid62}/landings`, otherJwt);
    assert.equal(crossGet.status, 404);
    const crossCand = await call(
      server!,
      'GET',
      `/api/projects/${pid62}/landings?candidateId=${uuidToBase62(randomUUID())}`,
      ownerJwt,
    );
    assert.equal(crossCand.status, 404);

    // MCP project_landing_get (`GET /api/runner/projects/:id/landings`):
    const mcpOk = await call(
      server!,
      'GET',
      `/api/runner/projects/${pid62}/landings?candidateId=${uuidToBase62(cQuiet.candidateId)}`,
      runnerToken,
      undefined,
      { 'x-orbit-session-id': coordinatorSessionId },
    );
    assert.equal(mcpOk.status, 200, mcpOk.text);
    assert.equal(mcpOk.json.candidates.length, 1);
    assert.equal(mcpOk.json.candidates[0].quiet, true);

    // Unrelated session is refused 403.
    const mcpOutsider = await call(
      server!,
      'GET',
      `/api/runner/projects/${pid62}/landings`,
      runnerToken,
      undefined,
      { 'x-orbit-session-id': outsiderSessionId },
    );
    assert.equal(mcpOutsider.status, 403);

    await candidates.cancelCandidateForOwner({ ownerId, projectId, candidateId: cQuiet.candidateId, actingSessionId: undefined, reason: 'cleanup' });

    const cFresh = await seedCandidate({
      state: 'VERIFYING',
      stepStatus: 'RUNNING',
      outputMovedAt: freshAt,
      commitSha: SHA('5'),
      treeSha: SHA('6'),
    });
    const freshRes = await call(server!, 'GET', `/api/projects/${pid62}/landings`, ownerJwt);
    assert.equal(freshRes.status, 200, freshRes.text);
    const freshDto = freshRes.json.candidates.find((c: { id: string }) => c.id === uuidToBase62(cFresh.candidateId));
    assert.ok(freshDto);
    assert.equal(freshDto.quiet, false);
    assert.equal(freshDto.quietSeconds, null);
    assert.equal(freshDto.plan.steps[0].quiet, false);

    // Clean up verifying candidates so later J1 tests start clean.
    await candidates.cancelCandidateForOwner({ ownerId, projectId, candidateId: cFresh.candidateId, actingSessionId: undefined, reason: 'cleanup' });
  });

  // ── 2. Owner doors security fences & CAS/J2/M7 refusals ──────────────────────────────────────
  await t.test('2. Owner /approve, /decline, /cancel enforce X-Orbit-Session-Id refusal, PAT refusal, tenant isolation, and CAS/J2/M7 gates', async () => {
    const c = await seedCandidate({
      state: 'AWAITING_OWNER',
      gateVerdict: 'PASS',
      stepStatus: 'PASSED',
      commitSha: SHA('7'),
      treeSha: SHA('8'),
    });
    const cid62 = uuidToBase62(c.candidateId);

    // Acting-session header refused with 403 LANDING_CANDIDATE_OWNER_CHANNEL_ONLY on all three doors.
    for (const action of ['approve', 'decline', 'cancel'] as const) {
      const body = action === 'approve' ? { candidateTreeSha: c.treeSha, policyRevision: 1 } : { reason: 'agent attempt' };
      const res = await call(
        server!,
        'POST',
        `/api/projects/${pid62}/landings/${cid62}/${action}`,
        ownerJwt,
        body,
        { 'x-orbit-session-id': coordinatorSessionId },
      );
      assert.equal(res.status, 403, `${action} with X-Orbit-Session-Id must 403: ${res.text}`);
      assert.equal(res.json?.code, 'LANDING_CANDIDATE_OWNER_CHANNEL_ONLY');
    }

    // Personal access token refused with 403 OWNER_INTERACTIVE_CREDENTIAL_REQUIRED on all three doors.
    for (const action of ['approve', 'decline', 'cancel'] as const) {
      const body = action === 'approve' ? { candidateTreeSha: c.treeSha, policyRevision: 1 } : { reason: 'pat attempt' };
      const res = await call(
        server!,
        'POST',
        `/api/projects/${pid62}/landings/${cid62}/${action}`,
        ownerPat,
        body,
      );
      assert.equal(res.status, 403, `${action} with PAT must 403: ${res.text}`);
      assert.equal(res.json?.code, 'OWNER_INTERACTIVE_CREDENTIAL_REQUIRED');
    }

    // Cross-tenant owner answers 404.
    const crossApprove = await call(
      server!,
      'POST',
      `/api/projects/${pid62}/landings/${cid62}/approve`,
      otherJwt,
      { candidateTreeSha: c.treeSha, policyRevision: 1 },
    );
    assert.equal(crossApprove.status, 404);

    // Wrong candidateTreeSha CAS -> 409 CANDIDATE_APPROVAL_CAS_MISMATCH.
    const badTree = await call(
      server!,
      'POST',
      `/api/projects/${pid62}/landings/${cid62}/approve`,
      ownerJwt,
      { candidateTreeSha: SHA('f'), policyRevision: 1 },
    );
    assert.equal(badTree.status, 409);
    assert.equal(badTree.json?.code, 'CANDIDATE_APPROVAL_CAS_MISMATCH');

    // Wrong policyRevision CAS -> 409 CANDIDATE_APPROVAL_CAS_MISMATCH.
    const badRev = await call(
      server!,
      'POST',
      `/api/projects/${pid62}/landings/${cid62}/approve`,
      ownerJwt,
      { candidateTreeSha: c.treeSha, policyRevision: 99 },
    );
    assert.equal(badRev.status, 409);
    assert.equal(badRev.json?.code, 'CANDIDATE_APPROVAL_CAS_MISMATCH');

    // Unconfirmed policy -> 409 LANDING_POLICY_UNCONFIRMED.
    await prisma.projectLandingPolicy.update({
      where: { projectId },
      data: { confirmedAt: null, confirmedByUserId: null },
    });
    const unconfirmed = await call(
      server!,
      'POST',
      `/api/projects/${pid62}/landings/${cid62}/approve`,
      ownerJwt,
      { candidateTreeSha: c.treeSha, policyRevision: 1 },
    );
    assert.equal(unconfirmed.status, 409);
    assert.equal(unconfirmed.json?.code, 'LANDING_POLICY_UNCONFIRMED');

    // Stale policyRevision -> 409 LANDING_POLICY_REVISION_MISMATCH.
    await prisma.projectLandingPolicy.update({
      where: { projectId },
      data: { confirmedAt: new Date(), confirmedByUserId: ownerId, policyRevision: 2 },
    });
    const stale = await call(
      server!,
      'POST',
      `/api/projects/${pid62}/landings/${cid62}/approve`,
      ownerJwt,
      { candidateTreeSha: c.treeSha, policyRevision: 2 },
    );
    assert.equal(stale.status, 409);
    assert.equal(stale.json?.code, 'LANDING_POLICY_REVISION_MISMATCH');
    await prisma.projectLandingPolicy.update({ where: { projectId }, data: { policyRevision: 1 } });

    // Unpassed step -> 409 CANDIDATE_STEPS_NOT_PASSED.
    await prisma.projectLandingPlanStep.update({ where: { id: c.stepId }, data: { status: 'FAILED' } });
    const unpassed = await call(
      server!,
      'POST',
      `/api/projects/${pid62}/landings/${cid62}/approve`,
      ownerJwt,
      { candidateTreeSha: c.treeSha, policyRevision: 1 },
    );
    assert.equal(unpassed.status, 409);
    assert.equal(unpassed.json?.code, 'CANDIDATE_STEPS_NOT_PASSED');
    await prisma.projectLandingPlanStep.update({ where: { id: c.stepId }, data: { status: 'PASSED' } });

    // FAIL gateVerdict -> 409 CANDIDATE_GATE_VERDICT_REQUIRED (NEEDS_OWNER is the owner's call and may be approved).
    await prisma.projectLandingCandidate.update({ where: { id: c.candidateId }, data: { gateVerdict: 'FAIL' } });
    const badVerdict = await call(
      server!,
      'POST',
      `/api/projects/${pid62}/landings/${cid62}/approve`,
      ownerJwt,
      { candidateTreeSha: c.treeSha, policyRevision: 1 },
    );
    assert.equal(badVerdict.status, 409);
    assert.equal(badVerdict.json?.code, 'CANDIDATE_GATE_VERDICT_REQUIRED');

    // Owner /decline transitions AWAITING_OWNER -> DECLINED (OWNER_DECLINED).
    const declined = await call(
      server!,
      'POST',
      `/api/projects/${pid62}/landings/${cid62}/decline`,
      ownerJwt,
      { reason: 'Needs more coverage' },
    );
    assert.equal(declined.status, 200, declined.text);
    const declinedRow = await prisma.projectLandingCandidate.findUniqueOrThrow({ where: { id: c.candidateId } });
    assert.equal(declinedRow.state, 'DECLINED');
    assert.ok(declinedRow.settledAt instanceof Date);
  });

  // ── 3. AUTOMATIC authority, requiresOwnerReview, J1 serialization, and handOut defense ───────
  await t.test('3. AUTOMATIC authority auto-lands under J1 serial index, blocks requiresOwnerReview, and refuses hand-out if policy changes', async () => {
    await prisma.projectLandingPolicy.update({
      where: { projectId },
      data: { authority: 'AUTOMATIC', policyRevision: 1, confirmedAt: new Date(), confirmedByUserId: ownerId },
    });

    const gateSession1 = randomUUID();
    const gateSession2 = randomUUID();
    const gateSession3 = randomUUID();
    for (const sid of [gateSession1, gateSession2, gateSession3]) {
      await prisma.session.create({
        data: {
          id: sid,
          ownerId,
          creatorId: ownerId,
          workspaceId,
          assignedRunnerId: runner.id,
          title: 'Policy Gate',
          prompt: 'Judge candidate',
          provider: AgentProvider.CODEX,
          engine: AgentProvider.CODEX,
          model: 'gpt-5-codex',
          dispatchOrigin: SessionDispatchOrigin.PROJECT_COORDINATOR,
          openedBy: 'POLICY_GATE',
        },
      });
    }

    // Plan with requiresOwnerNote stays AWAITING_OWNER even under AUTOMATIC policy.
    const cNeedsReview = await seedCandidate({
      state: 'JUDGING',
      policySessionId: gateSession1,
      requiresOwnerNote: 'Touches billing migration',
      commitSha: SHA('9'),
      treeSha: SHA('b'),
    });
    const resReview = await policyGate.recordVerdict({
      ownerId,
      projectId,
      candidateId: cNeedsReview.candidateId,
      actingSessionId: gateSession1,
      rawVerdict: { verdict: 'PASS', summary: 'Checks green but requires owner note' },
    });
    assert.equal(resReview.candidateState, 'AWAITING_OWNER');
    await candidates.cancelCandidateForOwner({ ownerId, projectId, candidateId: cNeedsReview.candidateId, actingSessionId: undefined, reason: 'cleanup' });

    // Clean AUTOMATIC candidate enters LANDING and enqueues LAND_CANDIDATE (confirmedAutomatically: true).
    const cAuto1 = await seedCandidate({
      state: 'JUDGING',
      policySessionId: gateSession2,
      commitSha: SHA('e'),
      treeSha: SHA('f'),
    });
    const resAuto1 = await policyGate.recordVerdict({
      ownerId,
      projectId,
      candidateId: cAuto1.candidateId,
      actingSessionId: gateSession2,
      rawVerdict: { verdict: 'PASS', summary: 'All checks passed' },
    });
    assert.equal(resAuto1.candidateState, 'LANDING');
    const queuedJob1 = await prisma.projectIntegrationJob.findFirst({
      where: { landingId: cAuto1.landingId, kind: 'LAND_CANDIDATE', state: 'QUEUED' },
    });
    assert.ok(queuedJob1, 'LAND_CANDIDATE job must be queued atomically');
    assert.equal(queuedJob1.confirmedAutomatically, false);

    // A second candidate on the SAME serialKey across projects is queued behind the one LANDING (J1), not refused.
    const cAuto2 = await seedCandidate({
      state: 'JUDGING',
      projectId: j1PeerProjectId,
      codebaseId: j1PeerCodebaseId,
      policySessionId: gateSession3,
      commitSha: '1'.repeat(39) + 'a',
      treeSha: '2'.repeat(39) + 'a',
    });
    const resAuto2 = await policyGate.recordVerdict({
      ownerId,
      projectId: j1PeerProjectId,
      candidateId: cAuto2.candidateId,
      actingSessionId: gateSession3,
      rawVerdict: { verdict: 'PASS', summary: 'Competing landing' },
    });
    assert.equal(resAuto2.candidateState, 'QUEUED_TO_LAND');
    assert.equal(resAuto2.landingQueued, true);
    assert.equal(resAuto2.landJobId, null);
    const cAuto2After = await prisma.projectLandingCandidate.findUniqueOrThrow({ where: { id: cAuto2.candidateId } });
    assert.equal(cAuto2After.state, 'QUEUED_TO_LAND');
    assert.equal(cAuto2After.gateVerdict, 'PASS');

    // Defense-in-depth handOut refusal: bump policyRevision while LAND_CANDIDATE is QUEUED.
    await prisma.projectLandingPolicy.update({ where: { projectId }, data: { policyRevision: 2 } });
    const cmds = await dispatchIntegrationJobs(db, {
      runnerId: runner.id,
      leaseOwner: `lease-${randomUUID()}`,
      draining: false,
      capabilities: ['integration-job/v1', 'integration-progress/v2'],
    });
    assert.equal(cmds.length, 0, 'dispatchIntegrationJobs/handOut must refuse LAND_CANDIDATE when policyRevision drifted');
    const refusedJob = await prisma.projectIntegrationJob.findUniqueOrThrow({ where: { id: queuedJob1.id } });
    assert.equal(refusedJob.state, 'ERROR');
    assert.equal(refusedJob.errorCode, 'LAND_TREE_AUTHORITY_REFUSED');

    // Clean up cAuto1 & cAuto2, restore policyRevision 1.
    await candidates.cancelCandidateForOwner({ ownerId, projectId, candidateId: cAuto1.candidateId, actingSessionId: undefined, reason: 'cleanup' });
    await candidates.cancelCandidateForOwner({ ownerId, projectId: j1PeerProjectId, candidateId: cAuto2.candidateId, actingSessionId: undefined, reason: 'cleanup' });
    await prisma.projectLandingPolicy.update({
      where: { projectId },
      data: { policyRevision: 1, authority: 'ASK_OWNER' },
    });
  });

  // ── 4. Protected-branch PULL_REQUEST transport, J1 release, §4.4 J2 exception, M9 receipts, rev 47 wake ──
  await t.test('4. PULL_REQUEST releases J1, settles to FAILED cleanly or to LANDED with §4.4 J2 exception, M9 receipts, DONE derivation, and rev 47 wake', async () => {
    for (const pid of [projectId, j1PeerProjectId]) {
      await prisma.projectLandingPolicy.update({
        where: { projectId: pid },
        data: {
          hardGuardrails: [{ kind: 'REQUIRE_GITHUB_PR', name: 'Require PR' }],
          policyRevision: 1,
          authority: 'ASK_OWNER',
          confirmedAt: new Date(),
        },
      });
    }

    // Candidate A on peer project: approved by owner via HTTP door -> LANDING -> PULL_REQUEST (releases J1) -> FAILED (CLOSED).
    const cFail = await seedCandidate({
      state: 'AWAITING_OWNER',
      projectId: j1PeerProjectId,
      codebaseId: j1PeerCodebaseId,
      gateVerdict: 'PASS',
      commitSha: '3'.repeat(39) + 'a',
      treeSha: '4'.repeat(39) + 'a',
      // This project has no task of its own; one carrying another project's tasks is cancelled (§7.2).
      sourceTaskIds: [],
    });
    const approveFail = await call(
      server!,
      'POST',
      `/api/projects/${j1PeerPid62}/landings/${uuidToBase62(cFail.candidateId)}/approve`,
      ownerJwt,
      { candidateTreeSha: cFail.treeSha, policyRevision: 1 },
    );
    assert.equal(approveFail.status, 200, approveFail.text);
    const jobFail = await prisma.projectIntegrationJob.findFirstOrThrow({
      where: { landingId: cFail.landingId, kind: 'LAND_CANDIDATE', state: 'QUEUED' },
    });
    const leaseFail = `lease-fail-${randomUUID()}`;
    const cmdsFail = await dispatchIntegrationJobs(
      db,
      {
        runnerId: runner.id,
        leaseOwner: leaseFail,
        draining: false,
        capabilities: ['integration-job/v1', 'integration-progress/v2', INTEGRATION_PULL_REQUEST_CAPABILITY],
      },
      logger,
      undefined,
      async () => true,
    );
    assert.equal(cmdsFail.length, 1);
    assert.equal(cmdsFail[0]!.jobId, jobFail.id);
    const heldFail = await prisma.projectIntegrationJob.findUniqueOrThrow({ where: { id: jobFail.id } });

    // Runner reports PULL_REQUEST -> transitions job and candidate to PULL_REQUEST, releasing J1.
    const prOpenedFail = await applyIntegrationJobResult(db, {
      runnerId: runner.id,
      ownerId,
      jobId: jobFail.id,
      body: {
        claimGeneration: heldFail.claimGeneration.toString(),
        leaseOwner: leaseFail,
        state: 'PULL_REQUEST' as never,
        upstreamSha: SHA('a'),
        testedSha: cFail.commitSha,
        testedTreeSha: cFail.treeSha,
        landingRefSha: cFail.commitSha,
      },
    });
    assert.equal(prOpenedFail.answer.state, 'PULL_REQUEST');
    const cFailInPr = await prisma.projectLandingCandidate.findUniqueOrThrow({ where: { id: cFail.candidateId } });
    assert.equal(cFailInPr.state, 'PULL_REQUEST');
    assert.ok(cFailInPr.pullRequestId);

    // Because J1 was released on LANDING -> PULL_REQUEST, Candidate B CAN enter LANDING on the same serialKey!
    const cLand = await seedCandidate({
      state: 'AWAITING_OWNER',
      gateVerdict: 'PASS',
      commitSha: '5'.repeat(39) + 'b',
      treeSha: '6'.repeat(39) + 'b',
    });
    const approveLand = await call(
      server!,
      'POST',
      `/api/projects/${pid62}/landings/${uuidToBase62(cLand.candidateId)}/approve`,
      ownerJwt,
      { candidateTreeSha: cLand.treeSha, policyRevision: 1 },
    );
    assert.equal(approveLand.status, 200, `J1 must be released once prior candidate is in PULL_REQUEST: ${approveLand.text}`);

    // Now settle Candidate A's PR as non-landed CLOSED -> candidate FAILED, NO receipt, NO LANDED_TREE_MISMATCH item.
    const prClosed = await applyIntegrationJobResult(
      db,
      {
        runnerId: runner.id,
        ownerId,
        jobId: jobFail.id,
        body: {
          claimGeneration: heldFail.claimGeneration.toString(),
          leaseOwner: leaseFail,
          state: 'ERROR',
          errorCode: 'PULL_REQUEST_CLOSED',
          errorDetail: { message: 'PR closed externally' },
        },
      },
      undefined,
      undefined,
      {
        pullRequestId: cFailInPr.pullRequestId!,
        number: 101,
        url: 'https://github.com/acme/p1d/pull/101',
        mergeMethod: null,
        mergedBy: null,
        closedBy: 'octocat',
      },
    );
    await deliverIntegrationAftermath(
      { prisma: db, logger, openItems, mergeReceipts, landingCandidates: candidates },
      prClosed.after,
      prClosed.answer.openItemId,
    );
    const cFailDone = await prisma.projectLandingCandidate.findUniqueOrThrow({ where: { id: cFail.candidateId } });
    assert.equal(cFailDone.state, 'FAILED');
    const closedMismatchItems = await prisma.projectOpenItem.findMany({
      where: { projectId, dedupeKey: `IE:pull-request-tree:${jobFail.id}` },
    });
    assert.equal(closedMismatchItems.length, 0, 'non-landed PR end must never open LANDED_TREE_MISMATCH');

    // Candidate B: claim -> verify direct J2 refusal -> move to PULL_REQUEST -> J-T15 settle LANDED with §4.4 mismatch.
    const jobLand = await prisma.projectIntegrationJob.findFirstOrThrow({
      where: { landingId: cLand.landingId, kind: 'LAND_CANDIDATE', state: 'QUEUED' },
    });
    const leaseLand = `lease-land-${randomUUID()}`;
    const cmdsLand = await dispatchIntegrationJobs(
      db,
      {
        runnerId: runner.id,
        leaseOwner: leaseLand,
        draining: false,
        capabilities: ['integration-job/v1', 'integration-progress/v2', INTEGRATION_PULL_REQUEST_CAPABILITY],
      },
      logger,
      undefined,
      async () => true,
    );
    assert.equal(cmdsLand.length, 1);
    assert.equal(cmdsLand[0]!.jobId, jobLand.id);
    const heldLand = await prisma.projectIntegrationJob.findUniqueOrThrow({ where: { id: jobLand.id } });

    // Verify direct push with mismatched landedTreeSha is REFUSED (J2 invariant for direct push).
    await assert.rejects(
      () =>
        applyIntegrationJobResult(db, {
          runnerId: runner.id,
          ownerId,
          jobId: jobLand.id,
          body: {
            claimGeneration: heldLand.claimGeneration.toString(),
            leaseOwner: leaseLand,
            state: 'LANDED',
            upstreamSha: SHA('a'),
            testedSha: cLand.commitSha,
            testedTreeSha: cLand.treeSha,
            landedSha: SHA('7'),
            landedTreeSha: SHA('9'),
          },
        }),
      /landed tree equal to the tested one|does not match verified candidateTreeSha/,
    );

    // Move Candidate B to PULL_REQUEST.
    await applyIntegrationJobResult(db, {
      runnerId: runner.id,
      ownerId,
      jobId: jobLand.id,
      body: {
        claimGeneration: heldLand.claimGeneration.toString(),
        leaseOwner: leaseLand,
        state: 'PULL_REQUEST' as never,
        upstreamSha: SHA('a'),
        testedSha: cLand.commitSha,
        testedTreeSha: cLand.treeSha,
        landingRefSha: cLand.commitSha,
      },
    });
    const cLandInPr = await prisma.projectLandingCandidate.findUniqueOrThrow({ where: { id: cLand.candidateId } });
    assert.equal(cLandInPr.state, 'PULL_REQUEST');
    assert.ok(cLandInPr.pullRequestId);
    // Simulate PullRequestDoorService having opened PR #102 on GitHub before J-T15 settles it.
    await prisma.githubPullRequest.update({
      where: { id: cLandInPr.pullRequestId! },
      data: {
        state: 'OPEN',
        number: 102,
        url: 'https://github.com/acme/p1d/pull/102',
        observedAt: new Date(),
      },
    });

    // Settle Candidate B via J-T15 PR MERGED with a different landedTreeSha (GitHub merged onto moved base, §4.4).
    const landedSha = '8'.repeat(39) + 'f';
    const movedTreeSha = '9'.repeat(39) + 'e';
    const prMerged = await applyIntegrationJobResult(
      db,
      {
        runnerId: runner.id,
        ownerId,
        jobId: jobLand.id,
        body: {
          claimGeneration: heldLand.claimGeneration.toString(),
          leaseOwner: leaseLand,
          state: 'LANDED',
          upstreamSha: SHA('a'),
          testedSha: cLand.commitSha,
          testedTreeSha: cLand.treeSha,
          landedSha,
          landedTreeSha: movedTreeSha,
        },
      },
      undefined,
      undefined,
      {
        pullRequestId: cLandInPr.pullRequestId!,
        number: 102,
        url: 'https://github.com/acme/p1d/pull/102',
        mergeMethod: 'squash',
        mergedBy: 'orbit-bot',
      },
    );
    await deliverIntegrationAftermath(
      { prisma: db, logger, openItems, mergeReceipts, landingCandidates: candidates },
      prMerged.after,
      prMerged.answer.openItemId,
    );

    // Verify candidate settled to LANDED.
    const cLandDone = await prisma.projectLandingCandidate.findUniqueOrThrow({ where: { id: cLand.candidateId } });
    assert.equal(cLandDone.state, 'LANDED');
    assert.equal(cLandDone.landedSha, landedSha);

    // Verify §4.4 post-merge J2 exception item opened.
    const mismatchItems = await prisma.projectOpenItem.findMany({
      where: { projectId, kind: 'INTEGRATION_ERROR', dedupeKey: `IE:pull-request-tree:${jobLand.id}`, state: 'OPEN' },
    });
    assert.equal(mismatchItems.length, 1, 'PR merge with moved tree must open §4.4 LANDED_TREE_MISMATCH item');
    assert.equal((mismatchItems[0]!.payload as { errorCode?: string })?.errorCode, 'LANDED_TREE_MISMATCH');

    // Verify M9 SessionMergeReceipt rows written for BOTH tasks (including 0424 purged-session task2).
    const receipts = await prisma.sessionMergeReceipt.findMany({
      where: { projectId, targetShaAfter: landedSha },
      orderBy: { createdAt: 'asc' },
    });
    assert.equal(receipts.length, 2, 'M9 receipts must be written for every task in sourceTaskIds[]');
    const r1 = receipts.find((r) => r.taskId === task1Id);
    const r2 = receipts.find((r) => r.taskId === task2Id);
    assert.ok(r1 && r2);
    assert.equal(r1.sessionId, task1SessionId);
    assert.equal(r1.sourceSha, task1Sha);
    assert.notEqual(r2.sessionId, task2DeletedSessionId, '0424 safety: deleted sessionId must never be written to FK column');
    assert.ok(r2.sessionId, '0424 safety: purged-session task falls back to live landing/coordinator session');
    assert.equal(r2.sourceSha, task2Sha, 'sourceSha lineage must be preserved for upstreamReceiptCarriesLine');

    // Verify criterion landing now reads LANDED from the M9 receipts.
    const critLanding = await readCriterionLanding(db, ownerId, projectId);
    assert.equal(critLanding[0]?.landing, 'LANDED');

    // Verify rev 47 PROJECT_MERGED_INTO_UPSTREAM wake was emitted.
    const wakesWritten = await prisma.projectCoordinatorWake.findMany({
      where: { projectId, event: 'PROJECT_MERGED_INTO_UPSTREAM' },
    });
    assert.equal(wakesWritten.length, 1, 'rev 47 PROJECT_MERGED_INTO_UPSTREAM wake must be recorded');

    // Close the post-merge mismatch open item, confirm the standard set, and verify
    // storeDerivedProjectStatus derives DONE from the M9 receipts.
    await prisma.projectOpenItem.updateMany({
      where: { projectId, state: 'OPEN' },
      data: { state: 'RESOLVED', resolvedAt: new Date() },
    });
    const defs = await prisma.projectAcceptanceCriterionDefinition.findMany({ where: { projectId } });
    const standing = standardSetVersion(criteriaFromDefinitions(defs));
    await prisma.projectStandardSetConfirmation.create({
      data: {
        projectId,
        ownerId,
        criteriaDigest: standing.digest,
        criteriaMaterial: standing.material as unknown as Prisma.InputJsonValue,
        confirmedById: ownerId,
      },
    });
    await storeDerivedProjectStatus(db, ownerId, projectId);
    const projectAfter = await prisma.project.findUniqueOrThrow({ where: { id: projectId } });
    assert.equal(projectAfter.status, ProjectStatus.DONE, 'storeDerivedProjectStatus must transition project to DONE');
  });

  // ── 5. LANDED_WITHOUT_CONFIRMATION stays intact on PLATFORM projects ─────────────────────────
  await t.test('5. LANDED_WITHOUT_CONFIRMATION remains intact on PLATFORM projects', async () => {
    const p2Id = randomUUID();
    await prisma.project.create({
      data: {
        id: p2Id,
        ownerId,
        title: 'Platform Guard Project',
        status: ProjectStatus.OPEN,
        coordinatorWorkspaceId: workspaceId,
      },
    });
    await prisma.projectCodebase.create({
      data: {
        projectId: p2Id,
        ownerId,
        slot: 'primary',
        canonicalRepoUrl: `https://github.com/acme/p1d-platform-${RUN}`,
        upstreamRef: 'refs/heads/main',
        integrationRef: 'refs/heads/main',
        integrationRefSource: 'EXPLICIT',
        deliveryMode: 'PLATFORM',
        refAuthority: 'REMOTE',
      },
    });
    const p2TaskId = randomUUID();
    const p2SessionId = randomUUID();
    await prisma.task.create({
      data: {
        id: p2TaskId,
        ownerId,
        creatorType: CreatorType.USER,
        creatorId: ownerId,
        projectId: p2Id,
        title: 'Out-of-band push task',
        acceptanceCriteria: 'Done',
        completionCriterion: TaskCompletionCriterion.EXECUTABLE,
        acceptanceCommand: 'true',
        acceptanceExpectedExitCode: 0,
        status: 'DONE',
      },
    });
    await prisma.session.create({
      data: {
        id: p2SessionId,
        ownerId,
        creatorId: ownerId,
        workspaceId,
        assignedRunnerId: runner.id,
        taskId: p2TaskId,
        title: 'Out-of-band session',
        prompt: 'Work',
        provider: AgentProvider.CODEX,
        engine: AgentProvider.CODEX,
        model: 'gpt-5-codex',
        dispatchOrigin: SessionDispatchOrigin.PROJECT_COORDINATOR,
      },
    });

    const recorded = await mergeReceipts.record(
      ownerId,
      p2SessionId,
      {
        result: 'MERGED',
        sourceBranch: 'orbit/out-of-band',
        sourceSha: SHA('a'),
        targetBranch: 'main',
        targetShaBefore: SHA('b'),
        targetShaAfter: SHA('c'),
        detail: {
          repository: `https://github.com/acme/p1d-platform-${RUN}`,
          refAuthority: 'REMOTE',
          pushed: true,
          checks: [],
        },
      },
      'AGENT',
    );
    assert.ok(recorded.receipt.id);
    const items = await prisma.projectOpenItem.findMany({
      where: { projectId: p2Id, kind: 'LANDED_WITHOUT_CONFIRMATION', state: 'OPEN' },
    });
    assert.equal(items.length, 1, 'PLATFORM project must still raise LANDED_WITHOUT_CONFIRMATION on out-of-band merge_receipt');
  });

  // ── 6. Phase 1 invariants: single-active-candidate, 2274 partial unique index, full quiet, orphan reaper, HTTP followLineage ──
  await t.test('6. Phase 1 single-active-candidate, partial unique index 2274, full-lifecycle quiet, orphan session reaper, and followLineage HTTP', async () => {
    const p6Id = randomUUID();
    const p6CoordId = randomUUID();
    const p6RepoUrl = `https://github.com/acme/p1-phase1-${RUN}`;
    const p6SerialKey = `${p6RepoUrl}#refs/heads/main`;
    await prisma.session.create({
      data: {
        id: p6CoordId,
        ownerId,
        creatorId: ownerId,
        workspaceId,
        assignedRunnerId: runner.id,
        title: 'P6 Coordinator',
        prompt: 'Coordinate phase 1',
        provider: AgentProvider.CODEX,
        engine: AgentProvider.CODEX,
        model: 'gpt-5-codex',
        dispatchOrigin: SessionDispatchOrigin.USER,
        openedBy: 'COORDINATOR',
      },
    });
    await prisma.project.create({
      data: {
        id: p6Id,
        ownerId,
        title: 'Phase 1 Invariants Project',
        status: ProjectStatus.OPEN,
        coordinatorSessionId: p6CoordId,
        coordinatorWorkspaceId: workspaceId,
      },
    });
    await prisma.projectLandingPolicy.create({
      data: {
        projectId: p6Id,
        ownerId,
        policyText: 'Pass CI checks.',
        confirmedAt: new Date(),
        confirmedByUserId: ownerId,
        policyRevision: 1,
      },
    });
    const p6Codebase = await prisma.projectCodebase.create({
      data: {
        projectId: p6Id,
        ownerId,
        slot: 'primary',
        canonicalRepoUrl: p6RepoUrl,
        rootCommitSha: SHA('a'),
        upstreamRef: 'refs/heads/main',
        integrationRef: 'refs/heads/main',
        integrationRefSource: 'EXPLICIT',
        deliveryMode: 'PLATFORM',
        refAuthority: 'REMOTE',
      },
    });
    const p6TaskId = randomUUID();
    const p6TaskSha = SHA('b');
    await prisma.task.create({
      data: {
        id: p6TaskId,
        ownerId,
        creatorType: CreatorType.USER,
        creatorId: ownerId,
        projectId: p6Id,
        title: 'Phase 1 staged task',
        acceptanceCriteria: 'Passes',
        completionCriterion: TaskCompletionCriterion.EXECUTABLE,
        acceptanceCommand: 'true',
        acceptanceExpectedExitCode: 0,
        status: 'DONE',
        deliveredSha: p6TaskSha,
        deliveredBaseSha: SHA('a'),
        deliveredBranch: `orbit/task/${p6TaskId}`,
      },
    });
    await prisma.projectIntegrationJob.create({
      data: {
        ownerId,
        projectId: p6Id,
        codebaseId: p6Codebase.id,
        taskId: p6TaskId,
        kind: 'STAGE_TASK',
        state: 'LANDED',
        serialKey: p6SerialKey,
        targetRef: `refs/heads/orbit/task/${p6TaskId}`,
        upstreamRef: 'refs/heads/main',
        sourceRef: `refs/heads/orbit/task/${p6TaskId}`,
        sourceSha: p6TaskSha,
        testedTreeSha: SHA('c'),
        landedTreeSha: SHA('c'),
        landedSha: p6TaskSha,
        idempotencyKey: `stage-${p6TaskId}`,
        generation: 1,
        finishedAt: new Date(),
      },
    });
    const p6Pid62 = uuidToBase62(p6Id);

    // 6a. Partial unique index project_landing_candidate_active_serial_key is installed.
    const idxRows = await prisma.$queryRaw<Array<{ indexdef: string }>>`
      SELECT indexdef
        FROM pg_indexes
       WHERE schemaname = 'public'
         AND indexname = 'project_landing_candidate_active_serial_key'`;
    assert.equal(idxRows.length, 1, 'partial unique index project_landing_candidate_active_serial_key must exist');

    // 6b. submitCandidate returns projectId and supersedes active pre-landing candidates.
    const sub1 = await call(server!, 'POST', `/api/projects/${p6Pid62}/landings/candidates`, ownerJwt, {
      taskIds: [uuidToBase62(p6TaskId)],
    });
    assert.equal(sub1.status, 201, sub1.text);
    assert.equal(sub1.json.projectId, p6Pid62);
    const c1Uuid = (await prisma.projectLandingCandidate.findFirstOrThrow({
      where: { projectId: p6Id, state: 'PREPARING' },
    })).id;

    // Move c1 to AWAITING_OWNER with an active policy session & queued job, then submit c2 -> supersedes c1!
    await prisma.projectLandingCandidate.update({
      where: { id: c1Uuid },
      data: { state: 'AWAITING_OWNER', gateVerdict: 'PASS', gateSummary: 'Ready' },
    });
    const sub2 = await call(server!, 'POST', `/api/projects/${p6Pid62}/landings/candidates`, ownerJwt, {
      taskIds: [uuidToBase62(p6TaskId)],
    });
    assert.equal(sub2.status, 201, sub2.text);
    assert.equal(sub2.json.projectId, p6Pid62);
    const c1After = await prisma.projectLandingCandidate.findUniqueOrThrow({ where: { id: c1Uuid } });
    assert.equal(c1After.state, 'SUPERSEDED');
    assert.ok(c1After.settledAt !== null);

    // Direct duplicate active insert on (project_id, serial_key) violates project_landing_candidate_active_serial_key (23505).
    const c2Row = await prisma.projectLandingCandidate.findFirstOrThrow({
      where: { projectId: p6Id, state: 'PREPARING' },
    });
    const dupLandingId = randomUUID();
    await prisma.projectLanding.create({
      data: {
        id: dupLandingId,
        ownerId,
        projectId: p6Id,
        codebaseId: p6Codebase.id,
        subject: 'CANDIDATE',
        episode: 99,
        sessionId: randomUUID(),
      },
    });
    await ensureLandingSession(db, dupLandingId);
    await assert.rejects(
      () =>
        prisma.projectLandingCandidate.create({
          data: {
            id: randomUUID(),
            ownerId,
            projectId: p6Id,
            codebaseId: p6Codebase.id,
            landingId: dupLandingId,
            serialKey: p6SerialKey,
            policyRevision: 1,
            upstreamRef: 'refs/heads/main',
            sourceTaskIds: [p6TaskId],
            sourceCommits: [],
            state: 'PLANNING',
          },
        }),
      (err: unknown) => JSON.stringify(err).includes('project_landing_candidate_active_serial_key'),
    );

    // 6c. In LANDING and PULL_REQUEST, submitCandidate refuses 409 CANDIDATE_LANDING_IN_PROGRESS and leaves active candidate untouched.
    for (const activeState of ['LANDING', 'PULL_REQUEST'] as const) {
      await prisma.projectLandingCandidate.update({
        where: { id: c2Row.id },
        data: { state: activeState },
      });
      const refused = await call(server!, 'POST', `/api/projects/${p6Pid62}/landings/candidates`, ownerJwt, {
        taskIds: [uuidToBase62(p6TaskId)],
      });
      assert.equal(refused.status, 409, `${activeState} must refuse submitCandidate`);
      assert.equal(refused.json.code, 'CANDIDATE_LANDING_IN_PROGRESS');
    }

    // 6d. Full-lifecycle quiet on GET /projects/:id/landings:
    // - PREPARING with stale job createdAt > 15m -> quiet: true
    // - VERIFYING with outputMovedAt === null and old startedAt -> quiet: true
    // - PLANNING/JUDGING with missing or ended policySessionId -> quiet: true immediately
    const oldTime = new Date(Date.now() - 25 * 60_000);
    await prisma.projectLandingCandidate.update({
      where: { id: c2Row.id },
      data: { state: 'PREPARING', createdAt: oldTime },
    });
    await prisma.projectIntegrationJob.updateMany({
      where: { landingId: c2Row.landingId, kind: 'PREPARE_CANDIDATE' },
      data: { createdAt: oldTime },
    });
    let landingListRes = await call(server!, 'GET', `/api/projects/${p6Pid62}/landings?state=active`, ownerJwt);
    assert.equal(landingListRes.status, 200);
    assert.equal(landingListRes.json.candidates.length, 1);
    assert.equal(landingListRes.json.candidates[0].quiet, true);

    await prisma.projectLandingCandidate.update({
      where: { id: c2Row.id },
      data: { state: 'VERIFYING' },
    });
    const vPlan = await prisma.projectLandingPlan.create({
      data: {
        candidateId: c2Row.id,
        ownerId,
        candidateCommitSha: SHA('1'),
        candidateTreeSha: SHA('2'),
        riskLevel: 'LOW',
        rationale: 'Verify fallback startedAt',
        staticDiffFindings: [],
        wikiSourcesUsed: [],
        explicitlySkipped: [],
        createdAt: oldTime,
      },
    });
    await prisma.projectLandingPlanStep.create({
      data: {
        planId: vPlan.id,
        candidateId: c2Row.id,
        ownerId,
        stageIndex: 0,
        kind: 'SHELL',
        name: 'null-moved',
        why: 'test null outputMovedAt fallback',
        spec: { command: 'npm test' },
        status: 'RUNNING',
        startedAt: oldTime,
        outputMovedAt: null,
      },
    });
    landingListRes = await call(server!, 'GET', `/api/projects/${p6Pid62}/landings?state=active`, ownerJwt);
    assert.equal(landingListRes.json.candidates.length, 1);
    assert.equal(landingListRes.json.candidates[0].quiet, true, 'outputMovedAt === null must fall back to startedAt');
    assert.equal(landingListRes.json.candidates[0].plan.steps[0].quiet, true);

    // 6e. HTTP followLineage=true resolves Smart Catch-Up child C2 from ancestor C1.
    await prisma.projectLandingCandidate.update({
      where: { id: c2Row.id },
      data: { catchUpFromId: c1Uuid },
    });
    const lineageRes = await call(
      server!,
      'GET',
      `/api/projects/${p6Pid62}/landings?candidateId=${uuidToBase62(c1Uuid)}&followLineage=true`,
      ownerJwt,
    );
    assert.equal(lineageRes.status, 200, lineageRes.text);
    assert.equal(lineageRes.json.candidates[0].id, uuidToBase62(c2Row.id));
    assert.equal(lineageRes.json.latestInLineage?.id, uuidToBase62(c2Row.id));

    // 6f. reapOrphanedPolicyGateCandidates:
    // Case A: PLANNING with missing policySessionId past grace -> FAILED (GATE_SESSION_FAILED) + Coordinator INTEGRATION_ERROR item + ProjectLanding settled.
    const missingPolicySessionId = randomUUID();
    await prisma.projectLandingCandidate.update({
      where: { id: c2Row.id },
      data: { state: 'PLANNING', policySessionId: missingPolicySessionId, createdAt: oldTime },
    });
    await prisma.projectLandingPlanStep.updateMany({
      where: { candidateId: c2Row.id },
      data: { status: 'PASSED', finishedAt: oldTime },
    });
    const prepReapRes = await call(server!, 'GET', `/api/projects/${p6Pid62}/landings?candidateId=${uuidToBase62(c2Row.id)}`, ownerJwt);
    assert.equal(prepReapRes.json.candidates[0].quiet, true, 'missing policySessionId marks quiet immediately');

    // Within grace window: NOT reaped yet.
    const beforeGrace = await candidates.reapOrphanedPolicyGateCandidates({
      now: new Date(oldTime.getTime() + 10_000),
      missingSessionGraceMs: 60_000,
    });
    assert.equal(beforeGrace.reapedCandidateIds.includes(c2Row.id), false);

    // Past grace window: reaped to FAILED (GATE_SESSION_FAILED)!
    const reapedMissing = await candidates.reapOrphanedPolicyGateCandidates({
      now: new Date(Date.now() + 120_000),
      missingSessionGraceMs: 60_000,
    });
    assert.ok(reapedMissing.reapedCandidateIds.includes(c2Row.id));
    assert.ok(reapedMissing.openItemIds.length >= 1);

    const c2Reaped = await prisma.projectLandingCandidate.findUniqueOrThrow({ where: { id: c2Row.id } });
    assert.equal(c2Reaped.state, 'FAILED');
    assert.equal(c2Reaped.failureCode, 'GATE_SESSION_FAILED');
    const c2Landing = await prisma.projectLanding.findUniqueOrThrow({ where: { id: c2Row.landingId } });
    assert.equal(c2Landing.settledAs, 'CANCELLED');
    const openErrItem = await prisma.projectOpenItem.findFirst({
      where: { projectId: p6Id, kind: 'INTEGRATION_ERROR', state: 'OPEN' },
    });
    assert.ok(openErrItem, 'orphan reaper must open INTEGRATION_ERROR item');
    assert.equal(openErrItem.assignee, 'COORDINATOR');

    // Case B: JUDGING with ended session past endedSessionGraceMs -> FAILED (GATE_SESSION_FAILED); active session ignored.
    const endedGateSessId = randomUUID();
    await prisma.session.create({
      data: {
        id: endedGateSessId,
        ownerId,
        creatorId: ownerId,
        workspaceId,
        assignedRunnerId: runner.id,
        title: 'Ended Policy Gate Session',
        prompt: 'Judge',
        provider: AgentProvider.CODEX,
        engine: AgentProvider.CODEX,
        model: 'gpt-5-codex',
        dispatchOrigin: SessionDispatchOrigin.PROJECT_COORDINATOR,
        openedBy: 'POLICY_GATE',
        finishedAt: oldTime,
        endReason: 'natural',
      },
    });
    const j3LandingId = randomUUID();
    await prisma.projectLanding.create({
      data: {
        id: j3LandingId,
        ownerId,
        projectId: p6Id,
        codebaseId: p6Codebase.id,
        subject: 'CANDIDATE',
        episode: 100,
        sessionId: randomUUID(),
      },
    });
    await ensureLandingSession(db, j3LandingId);
    const j3Id = randomUUID();
    await prisma.projectLandingCandidate.create({
      data: {
        id: j3Id,
        ownerId,
        projectId: p6Id,
        codebaseId: p6Codebase.id,
        landingId: j3LandingId,
        serialKey: p6SerialKey,
        policyRevision: 1,
        upstreamRef: 'refs/heads/main',
        sourceTaskIds: [p6TaskId],
        sourceCommits: [],
        state: 'JUDGING',
        policySessionId: endedGateSessId,
        createdAt: oldTime,
      },
    });
    const reapedEnded = await candidates.reapOrphanedPolicyGateCandidates({
      now: new Date(oldTime.getTime() + 60_000),
      endedSessionGraceMs: 30_000,
    });
    assert.ok(reapedEnded.reapedCandidateIds.includes(j3Id));
    const j3After = await prisma.projectLandingCandidate.findUniqueOrThrow({ where: { id: j3Id } });
    assert.equal(j3After.state, 'FAILED');
    assert.equal(j3After.failureCode, 'GATE_SESSION_FAILED');
  });

  // ── 7. §7.2: a task that is reopened, cancelled, failed, deleted or moved takes its live candidates with it ──
  await t.test('7. reopening, cancelling, deleting or moving a task cancels every live candidate that carries it', async () => {
    // A project of its own, coordinated so that its session can ask for a move; `j1PeerProjectId` is where tasks move to.
    const p7Id = randomUUID();
    const p7CoordId = randomUUID();
    await prisma.session.create({
      data: {
        id: p7CoordId, ownerId, creatorId: ownerId, workspaceId, assignedRunnerId: runner.id,
        title: 'P1d Task Lifecycle Coordinator', prompt: 'Coordinate', provider: AgentProvider.CLAUDE, engine: AgentProvider.CLAUDE,
        model: 'claude-opus-5-5', dispatchOrigin: SessionDispatchOrigin.USER, openedBy: 'COORDINATOR',
      },
    });
    await prisma.project.create({
      data: {
        id: p7Id, ownerId, title: 'P1d Task Lifecycle Project', status: ProjectStatus.OPEN,
        coordinatorSessionId: p7CoordId, coordinatorWorkspaceId: workspaceId,
      },
    });
    const p7Codebase = await prisma.projectCodebase.create({
      data: {
        projectId: p7Id, ownerId, slot: 'primary', canonicalRepoUrl: `${repoUrl}-tasks`, upstreamRef: 'refs/heads/main',
        integrationRef: 'refs/heads/main', integrationRefSource: 'EXPLICIT', deliveryMode: 'PLATFORM', refAuthority: 'REMOTE',
      },
      select: { id: true },
    });
    const doneTask = async (title: string) => (await prisma.task.create({
      data: {
        ownerId, creatorType: CreatorType.USER, creatorId: ownerId, projectId: p7Id, title, status: 'DONE',
        completionCriterion: TaskCompletionCriterion.EXECUTABLE, acceptanceCommand: 'true', acceptanceExpectedExitCode: 0,
      },
      select: { id: true },
    })).id;
    const jobIn: Record<string, { kind: string; state: string } | undefined> = {
      PREPARING: { kind: 'PREPARE_CANDIDATE', state: 'QUEUED' },
      VERIFYING: { kind: 'LANDING_STEP_SHELL', state: 'RUNNING' },
      LANDING: { kind: 'LAND_CANDIDATE', state: 'RUNNING' },
      PULL_REQUEST: { kind: 'LAND_CANDIDATE', state: 'PULL_REQUEST' },
    };
    /** What a job waiting on a pull request carries. */
    const onPullRequest = async (landingId: string) => {
      const landingRef = `refs/heads/orbit/land/${landingId}`;
      const { id: pullRequestId } = await prisma.githubPullRequest.create({
        data: {
          ownerId, workspaceId, githubRepoId: 424242n, installationId: 99999n, landingId,
          baseRef: 'refs/heads/main', headRef: landingRef, state: 'OPENING',
        },
        select: { id: true },
      });
      return { landVia: 'PULL_REQUEST', landingRef, pullRequestId, testedSha: SHA('c'), testedTreeSha: SHA('d') };
    };
    /** A live candidate of `taskIds`, with the job its state has in flight. */
    const carrying = async (state: string, taskIds: string[]) => {
      const key = `task-lifecycle-${randomUUID()}`;
      const c = await seedCandidate({
        state, projectId: p7Id, codebaseId: p7Codebase.id, serialKey: key, sourceTaskIds: taskIds,
        stepStatus: state === 'VERIFYING' ? 'RUNNING' : 'PASSED',
      });
      const waiting = state === 'PULL_REQUEST' ? await onPullRequest(c.landingId) : {};
      const job = jobIn[state] && await prisma.projectIntegrationJob.create({
        data: {
          ...waiting,
          projectId: p7Id, codebaseId: p7Codebase.id, ownerId, landingId: c.landingId, serialKey: key, idempotencyKey: key,
          targetRef: 'refs/heads/main', upstreamRef: 'refs/heads/main', sourceRef: 'refs/heads/work', claimGeneration: 1n, ...jobIn[state],
        },
        select: { id: true },
      });
      return { ...c, state, jobId: job?.id };
    };
    const stateOf = async (id: string) => (await prisma.projectLandingCandidate.findUniqueOrThrow({ where: { id } })).state;

    // Each door is the real server's own route, so the module wiring is under test too.
    const p7 = uuidToBase62(p7Id);
    const patch = (taskId: string, body: unknown) => call(server!, 'PATCH', `/api/tasks/${uuidToBase62(taskId)}`, ownerJwt, body);
    const doors: Record<string, (taskId: string) => Promise<{ status: number; text: string }>> = {
      reopen: (taskId) => patch(taskId, { status: 'OPEN', supersededByTaskId: null, terminalReason: null }),
      'status OPEN': (taskId) => patch(taskId, { status: 'OPEN' }),
      cancel: (taskId) => patch(taskId, { status: 'CANCELLED' }),
      delete: (taskId) => call(server!, 'DELETE', `/api/tasks/${uuidToBase62(taskId)}`, ownerJwt),
      'batch delete': (taskId) => call(server!, 'POST', '/api/tasks/batch-delete', ownerJwt, { taskIds: [uuidToBase62(taskId)] }),
      'owner move': (taskId) => patch(taskId, { projectId: j1PeerPid62 }),
      'approved move': async (taskId) => {
        const asked = await call(server!, 'PATCH', `/api/runner/tasks/${uuidToBase62(taskId)}`, runnerToken,
          { projectId: j1PeerPid62, handoff: { reason: 'It serves the peer project.' } }, { 'x-orbit-session-id': p7CoordId });
        assert.equal(asked.json?.code, 'CROSS_PROJECT_APPROVAL_REQUIRED', asked.text);
        const request = await prisma.projectHandoffApproval.findFirstOrThrow({ where: { subjectTaskId: taskId, state: 'PENDING' } });
        return call(server!, 'POST', `/api/projects/${p7}/handoffs/${uuidToBase62(request.id)}/decision`, ownerJwt, { decision: 'APPROVE' });
      },
    };
    const bystanderTask = await doneTask('Not touched');
    const bystander = await carrying('AWAITING_OWNER', [bystanderTask]);
    for (const [door, press] of Object.entries(doors)) {
      const taskId = await doneTask(`Task to ${door}`);
      const live = [];
      for (const state of ['PREPARING', 'PLANNING', 'VERIFYING', 'JUDGING', 'AWAITING_OWNER', 'LANDING', 'PULL_REQUEST']) {
        live.push(await carrying(state, [bystanderTask, taskId]));
      }
      const pressed = await press(taskId);
      assert.ok(pressed.status === 200 || pressed.status === 201, `${door}: ${pressed.status} ${pressed.text}`);
      for (const c of live) {
        assert.equal(await stateOf(c.candidateId), 'CANCELLED', `${door}: the ${c.state} candidate`);
        assert.equal((await prisma.projectLanding.findUniqueOrThrow({ where: { id: c.landingId } })).settledAs, 'CANCELLED');
        if (!c.jobId) continue;
        const job = await prisma.projectIntegrationJob.findUniqueOrThrow({ where: { id: c.jobId } });
        const running = jobIn[c.state]!.state === 'RUNNING';
        assert.equal(job.state, running ? 'RUNNING' : 'CANCELLED', `${door}: the ${c.state} candidate's job`);
        if (running) assert.ok(job.cancelRequestedAt, `${door}: the running job is asked to stop`);
      }
    }
    // An edit that takes the task nowhere cancels nothing, and neither did any door for the task it did not name.
    assert.equal((await patch(bystanderTask, { title: 'Renamed' })).status, 200);
    assert.equal(await stateOf(bystander.candidateId), 'AWAITING_OWNER');

    // Past its PUSH boundary a candidate is not cancelled: a push that landed is a fact. A push main refused comes back
    // as PULL_REQUEST, and the candidate whose task was reopened meanwhile ends there instead of waiting to be merged.
    const lateTask = await doneTask('Reopened during the push');
    const late = await carrying('LANDING', [lateTask]);
    await prisma.projectIntegrationJob.update({ where: { id: late.jobId! }, data: { pushReportedGeneration: 1n } });
    assert.equal((await doors.reopen(lateTask)).status, 200);
    assert.equal(await stateOf(late.candidateId), 'LANDING');
    const answered = await prisma.projectIntegrationJob.update({ where: { id: late.jobId! }, data: { state: 'PULL_REQUEST', ...(await onPullRequest(late.landingId)) } });
    await candidates.onIntegrationJobSettled({ ...answered, jobId: answered.id, kind: 'LAND_CANDIDATE' });
    assert.equal(await stateOf(late.candidateId), 'CANCELLED');
    assert.equal((await prisma.projectIntegrationJob.findUniqueOrThrow({ where: { id: late.jobId! } })).state, 'CANCELLED');
  });

  await t.test('recover committed job results and route stranded candidates to the coordinator', async () => {
    const afterGrace = new Date(Date.now() + 120_000);
    for (const scenario of ['running', 'missing', 'invalid', 'prepare', 'hook-first', 'verify', 'land'] as const) {
      const state = scenario === 'verify' ? 'VERIFYING' : scenario === 'land' ? 'LANDING' : 'PREPARING';
      const key = `recovery-${randomUUID()}`;
      const c = await seedCandidate({ state, serialKey: key, stepStatus: 'RUNNING' });
      const where = { id: c.candidateId };
      const kind = state === 'VERIFYING' ? 'LANDING_STEP_SHELL' : state === 'LANDING' ? 'LAND_CANDIDATE' : 'PREPARE_CANDIDATE';
      if (state === 'PREPARING') {
        await prisma.projectLandingCandidate.update({ where, data: { baseSha: null, candidateTreeSha: null } });
      }
      const job = scenario === 'missing' ? null : await prisma.projectIntegrationJob.create({
        data: {
          projectId, codebaseId, ownerId, landingId: c.landingId, serialKey: key, kind,
          targetRef: 'refs/heads/main', upstreamRef: 'refs/heads/main', sourceRef: 'refs/heads/work',
          idempotencyKey: key, state: scenario === 'running' ? 'RUNNING' : scenario === 'land' ? 'LANDED' : 'READY',
          upstreamSha: SHA('a'), testedSha: SHA('b'), testedTreeSha: scenario === 'invalid' ? null : SHA('c'),
          landedTreeSha: scenario === 'land' ? SHA('c') : null, landedSha: scenario === 'land' ? SHA('b') : null,
          finishedAt: scenario === 'running' ? null : new Date(),
        },
      });
      if (scenario === 'verify') {
        await prisma.projectLandingPlanStep.update({ where: { id: c.stepId }, data: { integrationJobId: job!.id } });
      }
      const read = await candidates.listLandings({ ownerId, projectId, candidateId: c.candidateId });
      assert.equal(read.candidates[0].currentJobId, job?.id ?? null);
      assert.equal(read.candidates[0].currentJobState, job?.state ?? null);
      if (scenario === 'hook-first') {
        await candidates.onIntegrationJobSettled({ ...job!, jobId: job!.id, kind });
        assert.equal((await prisma.projectLandingCandidate.findUniqueOrThrow({ where })).state, 'PLANNING');
      }
      if (scenario === 'prepare') {
        await candidates.reconcileCandidateJobs();
        assert.equal((await prisma.projectLandingCandidate.findUniqueOrThrow({ where })).state, 'PREPARING');
        const response = await call(server!, 'GET',
          `/api/runner/projects/${pid62}/landings?candidateId=${uuidToBase62(c.candidateId)}`,
          runnerToken, undefined, { 'x-orbit-session-id': coordinatorSessionId });
        assert.equal(response.status, 200, response.text);
        assert.equal(response.json.candidates[0].currentJobId, uuidToBase62(job!.id));
        assert.equal(response.json.candidates[0].currentJobState, 'READY');
      }
      await candidates.reconcileCandidateJobs(afterGrace);
      const result = await prisma.projectLandingCandidate.findUniqueOrThrow({ where });
      if (scenario === 'missing' || scenario === 'invalid') {
        assert.equal(result.state, 'FAILED');
        assert.equal(result.failureCode, scenario === 'missing' ? 'CANDIDATE_JOB_MISSING' : 'CANDIDATE_JOB_RESULT_INVALID');
        assert.equal(await prisma.projectOpenItem.count({
          where: { projectId, assignee: 'COORDINATOR', state: 'OPEN', dedupeKey: `IE:candidate:${c.candidateId}:${result.failureCode}` },
        }), 1);
      } else if (scenario === 'prepare' || scenario === 'hook-first') {
        assert.equal(result.state, 'PLANNING');
        assert.equal(result.baseSha, SHA('a'));
        assert.equal(result.candidateTreeSha, SHA('c'));
        await candidates.onIntegrationJobSettled({ ...job!, jobId: job!.id, kind });
        await candidates.reconcileCandidateJobs(afterGrace);
        assert.deepEqual(await prisma.projectLandingCandidate.findUniqueOrThrow({ where }), result);
      } else if (scenario === 'verify') {
        assert.equal(result.state, 'JUDGING');
        assert.equal((await prisma.projectLandingPlanStep.findUniqueOrThrow({ where: { id: c.stepId } })).status, 'PASSED');
      } else {
        assert.equal(result.state, scenario === 'running' ? 'PREPARING' : 'LANDED');
      }
    }

    // A step the runner stopped at its wall-clock ceiling, settled before the crash, is replayed as
    // STEP_WALL_TIMEOUT (infrastructure, to the coordinator), not as an ordinary failed check.
    {
      const key = `recovery-${randomUUID()}`;
      const c = await seedCandidate({ state: 'VERIFYING', serialKey: key, stepStatus: 'FAILED' });
      const summary = 'STEP_WALL_TIMEOUT: Step "go test" ran for 45m and hit its wall-clock ceiling of 45m.';
      const job = await prisma.projectIntegrationJob.create({
        data: {
          projectId, codebaseId, ownerId, landingId: c.landingId, serialKey: key, kind: 'LANDING_STEP_SHELL',
          targetRef: 'refs/heads/main', upstreamRef: 'refs/heads/main', sourceRef: 'refs/heads/work',
          idempotencyKey: key, state: 'CHECK_FAILED', errorCode: 'STEP_WALL_TIMEOUT', finishedAt: new Date(),
        },
      });
      await prisma.projectLandingPlanStep.update({
        where: { id: c.stepId },
        data: { integrationJobId: job.id, summary, finishedAt: new Date() },
      });
      await candidates.reconcileCandidateJobs(afterGrace);
      const result = await prisma.projectLandingCandidate.findUniqueOrThrow({ where: { id: c.candidateId } });
      assert.equal(result.state, 'FAILED');
      assert.equal(result.failureCode, 'STEP_WALL_TIMEOUT');
      assert.equal(result.gateVerdict, null);
      const items = await prisma.projectOpenItem.findMany({
        where: { projectId, ownerId, payload: { path: ['candidateId'], equals: c.candidateId } },
      });
      assert.equal(items.length, 1);
      assert.equal(items[0].assignee, 'COORDINATOR');
      const payload = items[0].payload as { failureCode: string; detail: string };
      assert.equal(payload.failureCode, 'STEP_WALL_TIMEOUT');
      assert.equal(payload.detail, summary);
    }
  });

  await t.test('8. submitCandidate refuses DONE/CANCELLED projects (PROJECT_REOPEN_REQUIRED) and unsealed projects (LANDING_POLICY_UNCONFIRMED)', async () => {
    // Settled projects: DONE and CANCELLED
    for (const status of [ProjectStatus.DONE, ProjectStatus.CANCELLED]) {
      const settledId = randomUUID();
      await prisma.project.create({
        data: {
          id: settledId,
          ownerId,
          title: `Settled ${status} Project`,
          status,
          ...(status === ProjectStatus.DONE ? { doneAt: new Date(), doneBy: 'OWNER' } : {}),
        },
      });
      await prisma.projectLandingPolicy.create({
        data: {
          projectId: settledId,
          ownerId,
          policyText: 'Pass CI.',
          confirmedAt: new Date(),
          confirmedByUserId: ownerId,
          policyRevision: 1,
        },
      });
      const res = await call(server!, 'POST', `/api/projects/${uuidToBase62(settledId)}/landings/candidates`, ownerJwt, {
        taskIds: [uuidToBase62(randomUUID())],
      });
      assert.equal(res.status, 403, `${status} must return 403: ${res.text}`);
      assert.equal(res.json.code, 'PROJECT_REOPEN_REQUIRED');
      assert.equal(res.json.nextTool, 'project_request_reopen');
      assert.match(String(res.json.message ?? ''), /project_request_reopen/);
    }

    // Unsealed projects: no policy row, and unconfirmed policy row (confirmedAt: null)
    const noPolicyId = randomUUID();
    await prisma.project.create({
      data: { id: noPolicyId, ownerId, title: 'No Policy Project', status: ProjectStatus.OPEN },
    });
    const noPolicyRes = await call(server!, 'POST', `/api/projects/${uuidToBase62(noPolicyId)}/landings/candidates`, ownerJwt, {
      taskIds: [uuidToBase62(randomUUID())],
    });
    assert.equal(noPolicyRes.status, 409, `missing policy must return 409: ${noPolicyRes.text}`);
    assert.equal(noPolicyRes.json.code, 'LANDING_POLICY_UNCONFIRMED');

    const unconfirmedId = randomUUID();
    await prisma.project.create({
      data: { id: unconfirmedId, ownerId, title: 'Unconfirmed Policy Project', status: ProjectStatus.OPEN },
    });
    await prisma.projectLandingPolicy.create({
      data: {
        projectId: unconfirmedId,
        ownerId,
        policyText: 'Draft policy.',
        confirmedAt: null,
        confirmedByUserId: null,
        policyRevision: 1,
      },
    });
    const unconfirmedRes = await call(server!, 'POST', `/api/projects/${uuidToBase62(unconfirmedId)}/landings/candidates`, ownerJwt, {
      taskIds: [uuidToBase62(randomUUID())],
    });
    assert.equal(unconfirmedRes.status, 409, `unconfirmed policy must return 409: ${unconfirmedRes.text}`);
    assert.equal(unconfirmedRes.json.code, 'LANDING_POLICY_UNCONFIRMED');
  });
});
