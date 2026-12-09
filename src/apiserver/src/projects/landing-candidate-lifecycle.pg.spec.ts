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
      githubRepoId: 424242n,
      githubInstallationId: 99999n,
      enabled: true,
    },
  });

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
    policyRevision?: number;
    commitSha?: string;
    treeSha?: string;
    planTreeSha?: string;
    gateVerdict?: string | null;
    requiresOwnerNote?: string | null;
    stepStatus?: string;
    outputMovedAt?: Date | null;
    policySessionId?: string | null;
    sourceTaskIds?: string[];
  }) {
    const candidateId = randomUUID();
    const landingId = randomUUID();
    const commitSha = opts.commitSha ?? SHA('c');
    const treeSha = opts.treeSha ?? SHA('d');
    await prisma.projectLanding.create({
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
    await ensureLandingSession(db, landingId);
    await prisma.projectLandingCandidate.create({
      data: {
        id: candidateId,
        projectId,
        codebaseId,
        ownerId,
        landingId,
        serialKey,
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
      },
    });
    return { candidateId, landingId, planId: plan.id, stepId: step.id, commitSha, treeSha };
  }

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
    const cFresh = await seedCandidate({
      state: 'VERIFYING',
      stepStatus: 'RUNNING',
      outputMovedAt: freshAt,
      commitSha: SHA('5'),
      treeSha: SHA('6'),
    });

    const ownerRes = await call(server!, 'GET', `/api/projects/${pid62}/landings`, ownerJwt);
    assert.equal(ownerRes.status, 200, ownerRes.text);
    const quietDto = ownerRes.json.candidates.find((c: { id: string }) => c.id === uuidToBase62(cQuiet.candidateId));
    const freshDto = ownerRes.json.candidates.find((c: { id: string }) => c.id === uuidToBase62(cFresh.candidateId));
    assert.ok(quietDto && freshDto);
    assert.equal(quietDto.quiet, true);
    assert.ok(typeof quietDto.quietSeconds === 'number' && quietDto.quietSeconds >= 1190);
    assert.equal(quietDto.plan.steps[0].quiet, true);
    assert.equal(freshDto.quiet, false);
    assert.equal(freshDto.quietSeconds, null);
    assert.equal(freshDto.plan.steps[0].quiet, false);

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

    // Clean up verifying candidates so later J1 tests start clean.
    await candidates.cancelCandidateForOwner({ ownerId, projectId, candidateId: cQuiet.candidateId, actingSessionId: undefined, reason: 'cleanup' });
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

    // Non-PASS gateVerdict -> 409 CANDIDATE_GATE_VERDICT_REQUIRED.
    await prisma.projectLandingCandidate.update({ where: { id: c.candidateId }, data: { gateVerdict: 'NEEDS_OWNER' } });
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

    // Concurrent second candidate on the SAME serialKey hits J1 partial unique index -> 409 LANDING_J1_SERIAL_CONFLICT.
    const cAuto2 = await seedCandidate({
      state: 'JUDGING',
      policySessionId: gateSession3,
      commitSha: '1'.repeat(39) + 'a',
      treeSha: '2'.repeat(39) + 'a',
    });
    await assert.rejects(
      () =>
        policyGate.recordVerdict({
          ownerId,
          projectId,
          candidateId: cAuto2.candidateId,
          actingSessionId: gateSession3,
          rawVerdict: { verdict: 'PASS', summary: 'Competing landing' },
        }),
      (err: { getResponse?: () => { code?: string }; status?: number }) =>
        err.status === 409 && err.getResponse?.()?.code === 'LANDING_J1_SERIAL_CONFLICT',
    );
    const cAuto2After = await prisma.projectLandingCandidate.findUniqueOrThrow({ where: { id: cAuto2.candidateId } });
    assert.equal(cAuto2After.state, 'JUDGING');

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
    await candidates.cancelCandidateForOwner({ ownerId, projectId, candidateId: cAuto2.candidateId, actingSessionId: undefined, reason: 'cleanup' });
    await prisma.projectLandingPolicy.update({
      where: { projectId },
      data: { policyRevision: 1, authority: 'ASK_OWNER' },
    });
  });

  // ── 4. Protected-branch PULL_REQUEST transport, J1 release, §4.4 J2 exception, M9 receipts, rev 47 wake ──
  await t.test('4. PULL_REQUEST releases J1, settles to FAILED cleanly or to LANDED with §4.4 J2 exception, M9 receipts, DONE derivation, and rev 47 wake', async () => {
    await prisma.projectLandingPolicy.update({
      where: { projectId },
      data: {
        hardGuardrails: [{ kind: 'REQUIRE_GITHUB_PR', name: 'Require PR' }],
        policyRevision: 1,
        authority: 'ASK_OWNER',
        confirmedAt: new Date(),
      },
    });

    // Candidate A: approved by owner via HTTP door -> LANDING -> PULL_REQUEST (releases J1) -> FAILED (CLOSED).
    const cFail = await seedCandidate({
      state: 'AWAITING_OWNER',
      gateVerdict: 'PASS',
      commitSha: '3'.repeat(39) + 'a',
      treeSha: '4'.repeat(39) + 'a',
    });
    const approveFail = await call(
      server!,
      'POST',
      `/api/projects/${pid62}/landings/${uuidToBase62(cFail.candidateId)}/approve`,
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
});
