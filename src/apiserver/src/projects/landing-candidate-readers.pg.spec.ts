/**
 * Agent-First Landing P1d (§7.3, §12 Phase 1): End-to-end PostgreSQL verification of all 16
 * project and landing readers wired to `ProjectLandingCandidate`, plus `project_landing_get`:
 *
 *   1. in-flight-job-states.ts
 *   2. criterion-landing-reason.ts
 *   3. project-done-derived.ts
 *   4. project-done-request.ts
 *   5. project-criterion-landing.ts
 *   6. project-integration-line.ts
 *   7. project-panorama.ts (keeping `landing_candidate` CTE unshadowed)
 *   8. project-list-attention.ts
 *   9. project-list-rollup.ts (list + sidebar rollups)
 *  10. project-looks-finished.ts
 *  11. owner-decision-signal.ts (`Needs you` for `AWAITING_OWNER`)
 *  12. landing-view.ts (`subject = 'CANDIDATE'` + candidate/plan/steps/quiet)
 *  13. landing-timeline.ts (`PREPARE_CANDIDATE`, `LANDING_STEP_SHELL`, `LAND_CANDIDATE`)
 *  14. open-item-escalation.service.ts (X-E5 lease alarm for silent candidate job)
 *  15. managed-runner-work.ts (`INTEGRATION_JOB` for queued candidate job with null sessionId)
 *  16. push.service.ts (`needsYouSessions` for `AWAITING_OWNER`)
 *  17. landing-candidate.service.ts (`GET /projects/:id/landings` serves `landingPolicy` beside `candidates`)
 *
 *   bash scripts/run-pg-spec.sh src/apiserver/src/projects/landing-candidate-readers.pg.spec.ts
 */
import { reconcileMachineFromWorkspace } from '../workspaces/workspace-machine';
import assert from 'node:assert/strict';
import { createHash, randomUUID } from 'node:crypto';
import { test } from 'node:test';

import { ConfigService } from '@nestjs/config';
import {
  CreatorType,
  Prisma,
  ProjectStatus,
  RunnerStatus,
  SessionDispatchOrigin,
  TaskCompletionCriterion,
  type PrismaClient,
} from '@prisma/client';
import { AgentProvider } from '@orbit/shared';
import { Client } from 'pg';

import { managedRunnerWork } from '../managed-runners/managed-runner-work';
import { assertOwnerDecisionLongListMatchesShort } from '../test-support/owner-decision-scope';
import { prismaClientFor } from '../prisma/prisma-client';
import type { PrismaService } from '../prisma/prisma.service';
import { PushService } from '../push/push.service';
import {
  assertCoordinatorPgUrlIsIsolated,
  verifyCoordinatorPgIdentity,
} from './coordinator-pg-test-safety';
import {
  criterionLandingReason,
  readCriterionLandingReasonFacts,
  readInFlightLandingJobs,
} from './criterion-landing-reason';
import {
  LIVE_CANDIDATE_STATES,
  MOVING_CANDIDATE_STATES,
  isInFlightCandidateState,
} from './in-flight-job-states';
import { LandingCandidateService } from './landing-candidate.service';
import { ensureLandingSession } from './landing-session';
import { readLandingTimeline, sectionTitle } from './landing-timeline';
import { readLandingView } from './landing-view';
import { ProjectOpenItemEscalationService } from './open-item-escalation.service';
import { ProjectOpenItemService } from './project-open-item.service';
import {
  readOwnerDecisionSignals,
  readOwnerDecisionsBySession,
  readOwnerItemSessionIds,
  sessionWaitingKind,
} from './owner-decision-signal';
import { lineStartedSql, readCriterionLanding, readLandingBranches } from './project-criterion-landing';
import { readDerivedProjectDoneReading } from './project-done-derived';
import { doneReadiness, readDoneState } from './project-done-request';
import {
  projectIntegrationView,
  readProjectCodebase,
  readProjectIntegrationView,
  readProjectListBindings,
} from './project-integration-line';
import { readProjectListAttention } from './project-list-attention';
import {
  readProjectListRollups,
  readProjectSidebarRollups,
} from './project-list-rollup';
import { landingInFlight, readProjectFinish } from './project-looks-finished';
import { readProjectPanorama } from './project-panorama';

const URL = process.env.COORDINATOR_PG_URL;
const skip = !URL;
const SHA = (ch: string) => ch.repeat(40);
const RUN = randomUUID().slice(0, 8);

test('Agent-First Landing P1d: all 16 project and landing readers reflect ProjectLandingCandidate state', {
  skip,
  concurrency: 1,
  timeout: 300_000,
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

  // ── Fixture setup ─────────────────────────────────────────────────────────────────────────────
  const ownerId = randomUUID();
  await prisma.user.create({
    data: { id: ownerId, email: `readers-${RUN}-${ownerId}@test.invalid`, name: 'Readers Owner', passwordHash: 'x' },
  });

  const runnerId = randomUUID();
  await prisma.runner.create({
    data: {
      id: runnerId,
      ownerId,
      name: `readers-runner-${RUN}`,
      tokenHash: createHash('sha256').update(`tok-${runnerId}`).digest('hex'),
      status: RunnerStatus.ONLINE,
      capabilities: ['integration-job/v1', 'integration-progress/v2'],
      capabilitiesReportedAt: new Date(),
      lastHeartbeatAt: new Date(),
    },
  });

  const repoUrl = `https://github.com/acme/readers-${RUN}`;
  const workspaceId = randomUUID();
  await prisma.workspace.create({
    data: {
      id: workspaceId,
      ownerId,
      runnerId,
      name: `readers-ws-${RUN}`,
      workDir: `/tmp/readers-${RUN}`,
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
      title: 'Readers Coordinator',
      prompt: 'Coordinate',
      provider: AgentProvider.CLAUDE,
      engine: AgentProvider.CLAUDE,
      model: 'claude-opus-5-5',
      dispatchOrigin: SessionDispatchOrigin.USER,
      openedBy: 'COORDINATOR',
    },
  });

  const projectId = randomUUID();
  await prisma.project.create({
    data: {
      id: projectId,
      ownerId,
      title: 'Readers Project',
      status: ProjectStatus.OPEN,
      coordinatorSessionId,
      coordinatorWorkspaceId: workspaceId,
      acceptanceCriterionDefinitions: {
        create: [
          {
            ordinal: 1,
            text: 'Ship reader coverage',
            verificationMethod: 'Task lands to main',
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

  const taskId = randomUUID();
  const taskSessionId = randomUUID();
  await prisma.task.create({
    data: {
      id: taskId,
      ownerId,
      creatorType: CreatorType.USER,
      creatorId: ownerId,
      projectId,
      criterionDefinitionId: criterion.id,
      title: 'Candidate-covered code task',
      acceptanceCriteria: 'Passes',
      completionCriterion: TaskCompletionCriterion.EXECUTABLE,
      acceptanceCommand: 'true',
      acceptanceExpectedExitCode: 0,
      status: 'DONE',
      deliveredSha: SHA('1'),
      deliveredBaseSha: SHA('a'),
      deliveredBranch: 'orbit/readers-task',
    },
  });
  await prisma.session.create({
    data: {
      id: taskSessionId,
      ownerId,
      creatorId: ownerId,
      workspaceId,
      assignedRunnerId: runnerId,
      taskId,
      title: 'Task work session',
      prompt: 'Implement',
      provider: AgentProvider.CODEX,
      engine: AgentProvider.CODEX,
      model: 'gpt-5-codex',
      dispatchOrigin: SessionDispatchOrigin.PROJECT_COORDINATOR,
      startsTaskWork: true,
      isolationStatus: 'worktree',
      branch: 'orbit/readers-task',
      branchSha: SHA('1'),
      baseSha: SHA('a'),
      worktreeBranch: 'orbit/readers-task',
      finishedAt: new Date(),
      completedAt: new Date(),
    },
  });
  await prisma.task.update({ where: { id: taskId }, data: { deliveredSessionId: taskSessionId } });

  const candidateId = randomUUID();
  const landingId = randomUUID();
  const landingSessionId = randomUUID();
  await prisma.projectLanding.create({
    data: {
      id: landingId,
      ownerId,
      projectId,
      codebaseId,
      subject: 'CANDIDATE',
      episode: 1,
      sessionId: landingSessionId,
    },
  });
  await ensureLandingSession(db, landingId);

  const serialKey = `${repoUrl}::refs/heads/main`;
  await prisma.projectLandingCandidate.create({
    data: {
      id: candidateId,
      projectId,
      codebaseId,
      ownerId,
      landingId,
      serialKey,
      policyRevision: 1,
      upstreamRef: 'refs/heads/main',
      sourceTaskIds: [taskId],
      sourceCommits: [{ taskId, sha: SHA('1'), ref: 'refs/heads/orbit/readers-task' }],
      baseSha: SHA('a'),
      candidateCommitSha: SHA('c'),
      candidateTreeSha: SHA('d'),
      candidateRef: `refs/heads/orbit/candidate/${candidateId}`,
      state: 'AWAITING_OWNER',
      gateVerdict: 'PASS',
      gateSummary: 'All verification checks passed; awaiting owner approval.',
    },
  });
  const plan = await prisma.projectLandingPlan.create({
    data: {
      candidateId,
      ownerId,
      candidateCommitSha: SHA('c'),
      candidateTreeSha: SHA('d'),
      riskLevel: 'MEDIUM',
      rationale: 'Run shell verification before owner approval',
      staticDiffFindings: ['Schema unchanged'],
      wikiSourcesUsed: [],
      explicitlySkipped: [],
      requiresOwnerNote: 'Owner sign-off required',
    },
  });
  await prisma.projectLandingPlanStep.create({
    data: {
      planId: plan.id,
      candidateId,
      ownerId,
      stageIndex: 0,
      kind: 'SHELL',
      name: 'integration-tests',
      why: 'Run integration tests',
      spec: { command: 'npm test' },
      status: 'RUNNING',
      outputMovedAt: new Date(Date.now() - 20 * 60_000),
    },
  });

  // ── 1. in-flight-job-states.ts ────────────────────────────────────────────────────────────────
  assert.equal(isInFlightCandidateState('AWAITING_OWNER'), true);
  assert.equal(isInFlightCandidateState('LANDED'), false);
  assert.ok(LIVE_CANDIDATE_STATES.includes('PLANNING'));
  assert.ok(LIVE_CANDIDATE_STATES.includes('AWAITING_OWNER'));
  assert.equal((MOVING_CANDIDATE_STATES as readonly string[]).includes('AWAITING_OWNER'), false);

  // ── 2. criterion-landing-reason.ts ────────────────────────────────────────────────────────────
  const inFlightJobs = await readInFlightLandingJobs(db, projectId);
  assert.ok(
    inFlightJobs.some((j) => j.kind === 'LAND_CANDIDATE' && j.sourceTaskIds?.includes(taskId)),
    'readInFlightLandingJobs must expose active candidate sourceTaskIds',
  );
  const branches = await readLandingBranches(db, projectId);
  const [critLandingRow] = await readCriterionLanding(db, ownerId, projectId);
  const reasonFacts = await readCriterionLandingReasonFacts(db, ownerId, projectId);
  const critFacts = reasonFacts.find((f) => f.id === criterion.id);
  assert.ok(critFacts && critLandingRow);
  const reason = criterionLandingReason(
    { satisfiedBy: critFacts.satisfiedBy, landing: critLandingRow.landing, servingTasks: critFacts.servingTasks },
    branches,
    inFlightJobs,
  );
  assert.equal(reason, 'IN_FLIGHT');

  // ── 3 & 4. project-done-derived.ts & project-done-request.ts ─────────────────────────────────
  const doneState = await readDoneState(db, ownerId, projectId, null);
  assert.ok(
    doneState.jobs.some((j) => j.kind === 'LAND_CANDIDATE' && j.state === 'AWAITING_OWNER'),
    'readDoneState must include active candidate not covered by an integration job',
  );
  const findings = doneReadiness(doneState, []);
  assert.ok(
    findings.some((f) => f.code === 'DONE_INTEGRATION_IN_FLIGHT'),
    'doneReadiness must report DONE_INTEGRATION_IN_FLIGHT while candidate is active',
  );
  const derivedReading = await readDerivedProjectDoneReading(db, ownerId, projectId);
  assert.equal(derivedReading.derived.status, ProjectStatus.OPEN);
  assert.ok(derivedReading.inFlight.some((j) => j.kind === 'LAND_CANDIDATE'));

  // ── 5. project-criterion-landing.ts (lineStartedSql) ─────────────────────────────────────────
  const [startedRow] = await prisma.$queryRaw<Array<{ started: boolean }>>(Prisma.sql`
    SELECT (${Prisma.raw(lineStartedSql('t'))}) AS "started"
      FROM "task" t
     WHERE t."id" = ${taskId}::uuid`);
  assert.equal(startedRow?.started, true, 'lineStartedSql must return true when project_landing_candidate exists');

  // ── 6. project-integration-line.ts ───────────────────────────────────────────────────────────
  const bindings = await readProjectListBindings(db, [projectId]);
  const listIntegration = bindings.get(projectId)?.integration;
  assert.equal(listIntegration?.activeJobCount, 0, 'AWAITING_OWNER must count 0 active jobs so no spinner shows');
  assert.equal(listIntegration?.inFlight, undefined, 'AWAITING_OWNER must not synthesize an inFlight spinner row');
  assert.equal(listIntegration?.activeCandidate?.candidateId, candidateId);
  assert.equal(listIntegration?.activeCandidate?.state, 'AWAITING_OWNER');
  assert.equal(listIntegration?.activeCandidate?.taskCount, 1);
  assert.equal(listIntegration?.activeCandidate?.quiet, false);
  const cbRow = await readProjectCodebase(db, projectId);
  const settingsView = projectIntegrationView(cbRow, 900, { id: projectId, title: 'Readers Project' });
  const integrationView = await readProjectIntegrationView(db, projectId, settingsView);
  assert.equal(integrationView.integratingCount, 0, 'AWAITING_OWNER counts 0 integrating jobs');
  assert.equal(integrationView.inFlight, null);
  assert.equal(integrationView.activeCandidate?.candidateId, candidateId);
  assert.equal(integrationView.activeCandidate?.state, 'AWAITING_OWNER');

  // ── 7. project-panorama.ts (landing_candidate CTE unshadowed + integrating count) ────────────
  const panorama = await readProjectPanorama(db, ownerId, projectId);
  assert.equal(panorama.buckets.integrating, 1, 'project-panorama must count active candidate task in integrating');

  // ── 8. project-list-attention.ts ─────────────────────────────────────────────────────────────
  const attention = await readProjectListAttention(db, ownerId, ProjectStatus.OPEN);
  const projAttention = attention.get(projectId);
  assert.ok(projAttention);
  assert.ok(
    projAttention.ownerItems.some((item) => item.kind === 'PROMOTION_APPROVAL' && item.count === 1),
    'AWAITING_OWNER candidate must surface in project-list-attention ownerItems',
  );

  // ── 9. project-list-rollup.ts (list & sidebar rollups) ───────────────────────────────────────
  const listRollups = await readProjectListRollups(db, ownerId, ProjectStatus.OPEN);
  const listRollup = listRollups.get(projectId);
  assert.ok(listRollup);
  assert.equal('activeLandingCandidates' in listRollup, false, 'unused activeLandingCandidates field removed');
  const bucketSum = Object.values(listRollup.buckets).reduce((a, b) => a + b, 0);
  assert.equal(bucketSum, listRollup.taskCount, 'bucket sum must remain equal to taskCount');

  const sidebarRollups = await readProjectSidebarRollups(db, ownerId);
  const sidebarRollup = sidebarRollups.get(projectId);
  assert.ok(sidebarRollup);
  assert.equal('activeLandingCandidates' in sidebarRollup, false, 'unused activeLandingCandidates field removed');
  assert.deepEqual(Object.keys(sidebarRollup.buckets), ['running']);

  // ── 10. project-looks-finished.ts ────────────────────────────────────────────────────────────
  assert.equal(await landingInFlight(db, projectId), true);
  const finish = await readProjectFinish(db, projectId);
  assert.equal(finish.state, 'LANDING_IN_FLIGHT');

  // ── 11 & 16. owner-decision-signal.ts & push.service.ts (`Needs you` for AWAITING_OWNER) ─────
  const signals = await readOwnerDecisionSignals(db as unknown as Prisma.TransactionClient, ownerId);
  assert.ok(
    signals.some(
      (s) =>
        s.kind === 'OWNER_ITEM'
        && s.sessionId === coordinatorSessionId
        && s.items?.some((item) => item.itemId === candidateId),
    ),
    'owner-decision-signal must emit Needs you signal for AWAITING_OWNER candidate on coordinator session',
  );
  const bySession = await readOwnerDecisionsBySession(
    db as unknown as Prisma.TransactionClient,
    ownerId,
    { sessionIds: [coordinatorSessionId] },
  );
  assert.equal(sessionWaitingKind(0, bySession.get(coordinatorSessionId)), 'OWNER_ITEM');

  const ownerItemSessions = await readOwnerItemSessionIds(db, ownerId);
  assert.ok(ownerItemSessions.includes(coordinatorSessionId));

  const push = new PushService(db, new ConfigService({}));
  const needsYou = await push.needsYouSessions(ownerId);
  assert.ok(
    needsYou.includes(coordinatorSessionId),
    'PushService.needsYouSessions must include coordinator session when candidate is AWAITING_OWNER',
  );

  // ── 12 & 13. landing-view.ts & landing-timeline.ts ───────────────────────────────────────────
  const prepJobId = randomUUID();
  const shellJobId = randomUUID();
  const landJobId = randomUUID();
  const staleAt = new Date(Date.now() - 45 * 60_000);

  await prisma.projectIntegrationJob.create({
    data: {
      id: prepJobId,
      ownerId,
      projectId,
      codebaseId,
      landingId,
      kind: 'PREPARE_CANDIDATE',
      state: 'LANDED',
      testedTreeSha: SHA('d'),
      landedTreeSha: SHA('d'),
      landedSha: SHA('c'),
      serialKey,
      targetRef: 'refs/heads/main',
      upstreamRef: 'refs/heads/main',
      sourceRef: `refs/heads/orbit/candidate/${candidateId}`,
      idempotencyKey: `prep-${prepJobId}`,
      generation: 1,
      finishedAt: new Date(Date.now() - 30 * 60_000),
    },
  });
  await prisma.projectIntegrationJob.create({
    data: {
      id: shellJobId,
      ownerId,
      projectId,
      codebaseId,
      landingId,
      kind: 'LANDING_STEP_SHELL',
      state: 'LANDED',
      testedTreeSha: SHA('d'),
      landedTreeSha: SHA('d'),
      landedSha: SHA('c'),
      serialKey,
      targetRef: 'refs/heads/main',
      upstreamRef: 'refs/heads/main',
      sourceRef: `refs/heads/orbit/candidate/${candidateId}`,
      idempotencyKey: `shell-${shellJobId}`,
      generation: 1,
      finishedAt: new Date(Date.now() - 25 * 60_000),
    },
  });
  // Queued LAND_CANDIDATE job with sessionId: null -> tests managed-runner-work.ts!
  await prisma.projectIntegrationJob.create({
    data: {
      id: landJobId,
      ownerId,
      projectId,
      codebaseId,
      landingId,
      sessionId: null,
      kind: 'LAND_CANDIDATE',
      state: 'QUEUED',
      serialKey,
      targetRef: 'refs/heads/main',
      upstreamRef: 'refs/heads/main',
      sourceRef: `refs/heads/orbit/candidate/${candidateId}`,
      idempotencyKey: `land-${landJobId}`,
      generation: 1,
    },
  });

  // 15. managed-runner-work.ts: QUEUED LAND_CANDIDATE with sessionId: null counts as INTEGRATION_JOB.
  const runnerWork = await managedRunnerWork(db, runnerId);
  assert.ok(
    runnerWork.includes('INTEGRATION_JOB'),
    'managedRunnerWork must detect QUEUED candidate job with sessionId = null via coordinator workspace / authority runner',
  );

  // 12. landing-view.ts: subject = 'CANDIDATE' with plan/steps/quiet/generations.
  const landingView = await readLandingView(db, ownerId, landingSessionId);
  assert.ok(landingView);
  assert.equal(landingView.subject, 'CANDIDATE');
  assert.ok(landingView.candidate);
  assert.equal(landingView.candidate.id, candidateId);
  assert.equal(landingView.candidate.quiet, false, 'AWAITING_OWNER candidate does not report quiet');
  assert.equal(landingView.candidate.plan?.steps[0]?.quiet, true);
  assert.ok(landingView.generations.length >= 1);

  // 13. landing-timeline.ts: section titles for candidate job kinds + timeline read.
  assert.equal(sectionTitle('PREPARE_CANDIDATE', 1), 'Prepare candidate · 1');
  assert.equal(sectionTitle('LANDING_STEP_SHELL', 1), 'Verification step · 1');
  assert.equal(sectionTitle('LAND_CANDIDATE', 1), 'Land to main · 1');
  const timeline = await readLandingTimeline(db, {
    id: landingId,
    projectId,
    ownerId,
    subject: 'CANDIDATE',
    taskId: null,
    promotionId: null,
  });
  assert.ok(timeline.sections.length >= 3, 'landing timeline must render candidate job sections');

  // ── 14. open-item-escalation.service.ts (X-E5 lease alarm for silent candidate job) ──────────
  await prisma.projectIntegrationJob.update({
    where: { id: landJobId },
    data: {
      state: 'RUNNING',
      runnerId,
      claimLeaseOwner: `silent-lease-${RUN}`,
      claimGeneration: 1n,
      claimedAt: staleAt,
      heartbeatAt: staleAt,
      progressProtocol: 'v2',
    },
  });
  const escalation = new ProjectOpenItemEscalationService(db);
  const openedLeaseItems = await escalation.openLeaseExpiredItems();
  assert.ok(
    openedLeaseItems.some((item: { projectId: string }) => item.projectId === projectId),
    'X-E5 lease alarm must open LANDING_LEASE_EXPIRED for a silent LAND_CANDIDATE job',
  );
  const leaseItem = await prisma.projectOpenItem.findFirst({
    where: { projectId, integrationJobId: landJobId, kind: 'LANDING_LEASE_EXPIRED', state: 'OPEN' },
  });
  assert.ok(leaseItem, 'LANDING_LEASE_EXPIRED open item must be persisted for the silent candidate job');

  // ── 17. project_landing_get serves the project's landingPolicy beside its candidates ─────────
  // listLandings reads only Prisma; the gate and verifier collaborators are never touched here.
  const landings = new LandingCandidateService(db, {} as never, {} as never);
  const noPolicy = await landings.listLandings({ ownerId, projectId });
  assert.equal(noPolicy.landingPolicy, null, 'no ProjectLandingPolicy row reads as null');
  assert.ok(noPolicy.candidates.some((c) => c.id === candidateId));

  const sealedAt = new Date('2026-12-01T00:00:00.000Z');
  const policyRow = await prisma.projectLandingPolicy.create({
    data: {
      projectId,
      ownerId,
      authority: 'AUTOMATIC',
      policyText: 'Run the unit suite; escalate migrations to the Postgres specs.',
      hardGuardrails: [{ kind: 'SHELL', name: 'Fast gate', command: 'bash scripts/outcome-reconciler-fast-gate.sh' }],
      policyRevision: 3,
      confirmedAt: sealedAt,
      confirmedByUserId: ownerId,
    },
  });
  const expectedPolicy = {
    policyRevision: 3,
    authority: 'AUTOMATIC',
    policyText: 'Run the unit suite; escalate migrations to the Postgres specs.',
    hardGuardrails: [{ kind: 'SHELL', name: 'Fast gate', command: 'bash scripts/outcome-reconciler-fast-gate.sh' }],
    upstreamRef: 'refs/heads/main',
    confirmedAt: sealedAt.toISOString(),
    updatedAt: policyRow.updatedAt.toISOString(),
  };
  const owned = await landings.listLandings({ ownerId, projectId });
  assert.deepEqual(owned.landingPolicy, expectedPolicy);
  assert.ok(owned.candidates.some((c) => c.id === candidateId));
  // A filter that matches no candidate still serves the policy (the empty-list early return).
  const filtered = await landings.listLandings({ ownerId, projectId, state: 'LANDED' });
  assert.deepEqual(filtered.candidates, []);
  assert.deepEqual(filtered.landingPolicy, expectedPolicy);
  // The runner door (`GET /runner/projects/:id/landings`) answers the same for a session of the project.
  const agent = await landings.listLandingsForAgent({ ownerId, projectId, sessionId: coordinatorSessionId, viewer: { ownerId, people: [ownerId] } });
  assert.deepEqual(agent.landingPolicy, expectedPolicy);
  assert.ok(agent.candidates.some((c) => c.id === candidateId));

  // ── 18. project-open-item.service.ts (read-only AWAITING_OWNER parity + legacy dedupe) ──────
  const legacyPromotionId = randomUUID();
  const legacyPromoOpenItemId = randomUUID();
  await prisma.projectPromotion.create({
    data: {
      id: legacyPromotionId,
      projectId,
      ownerId,
      codebaseId,
      sourceKind: 'PROJECT_BRANCH',
      sourceRef: 'refs/heads/project/readers',
      sourceSha: SHA('a'),
      upstreamRef: 'refs/heads/main',
      includedTaskIds: [taskId],
      state: 'READY',
    },
  });
  await prisma.projectOpenItem.create({
    data: {
      id: legacyPromoOpenItemId,
      projectId,
      ownerId,
      kind: 'PROMOTION_APPROVAL',
      dedupeKey: `promo-approval:${legacyPromotionId}`,
      title: 'Stale legacy PROMOTION_APPROVAL',
      promotionId: legacyPromotionId,
      payload: {},
      assignee: 'OWNER',
      assigneeReason: 'DEFAULT',
      waitingSince: new Date(),
      assignedAt: new Date(),
      state: 'OPEN',
    },
  });
  const openItemsSvc = new ProjectOpenItemService(db, { receiveBlockedReasonFor: async () => null } as never);
  const openItemsView = await openItemsSvc.list(ownerId, projectId);
  assert.equal(openItemsView.awaitingLandingCandidate?.id, candidateId);
  const promoNeedsYou = openItemsView.needsYou.filter((row) => row.kind === 'PROMOTION_APPROVAL');
  assert.equal(promoNeedsYou.length, 1, 'stale legacy PROMOTION_APPROVAL filtered when awaitingLandingCandidate exists');
  assert.equal(promoNeedsYou[0]!.itemId, candidateId);
  assert.equal(promoNeedsYou[0]!.landingCandidateId, candidateId);
  assert.equal(promoNeedsYou[0]!.promotionId, null);
  assert.deepEqual(promoNeedsYou[0]!.actions, ['REVIEW']);
  assert.equal(promoNeedsYou[0]!.title, 'Approve landing into main (1 task)');
  const openItemCount = await prisma.projectOpenItem.count({
    where: { projectId, id: candidateId },
  });
  assert.equal(openItemCount, 0, 'synthesized open item must not write fake DB rows');

  const signalsWithLegacy = await readOwnerDecisionSignals(db as unknown as Prisma.TransactionClient, ownerId);
  const coordSignal = signalsWithLegacy.find((s) => s.sessionId === coordinatorSessionId);
  assert.equal(
    coordSignal?.items?.filter((i) => i.kind === 'PROMOTION_APPROVAL').length,
    1,
    'owner-decision-signal must filter legacy PROMOTION_APPROVAL when AWAITING_OWNER candidate exists',
  );
  await assertOwnerDecisionLongListMatchesShort(db, ownerId, [coordinatorSessionId], ['OWNER_ITEM']);
  const attentionWithLegacy = await readProjectListAttention(db, ownerId, ProjectStatus.OPEN);
  const promoAttn = attentionWithLegacy.get(projectId)?.ownerItems.filter((i) => i.kind === 'PROMOTION_APPROVAL');
  assert.deepEqual(promoAttn?.map((i) => i.count), [1], 'project-list-attention must not double-count legacy PROMOTION_APPROVAL');
});

test('Agent-First Landing Phase 1: moving candidates without jobs omit inFlight, report activeCandidate, and support state=active', {
  skip,
  concurrency: 1,
  timeout: 300_000,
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

  const ownerId = randomUUID();
  await prisma.user.create({
    data: { id: ownerId, email: `moving-${RUN}-${ownerId}@test.invalid`, name: 'Moving Owner', passwordHash: 'x' },
  });
  const runnerId = randomUUID();
  await prisma.runner.create({
    data: {
      id: runnerId,
      ownerId,
      name: `moving-runner-${RUN}`,
      tokenHash: createHash('sha256').update(`tok-${runnerId}`).digest('hex'),
      status: RunnerStatus.ONLINE,
      capabilities: ['integration-job/v1', 'integration-progress/v2'],
      capabilitiesReportedAt: new Date(),
      lastHeartbeatAt: new Date(),
    },
  });
  const workspaceId = randomUUID();
  await prisma.workspace.create({
    data: {
      id: workspaceId,
      ownerId,
      runnerId,
      name: `moving-ws-${RUN}`,
      workDir: `/tmp/moving-${RUN}`,
      repoUrl: `https://github.com/acme/moving-${RUN}`,
      enabled: true,
    },
  });
  await reconcileMachineFromWorkspace(prisma, workspaceId);
  const projectId = randomUUID();
  await prisma.project.create({
    data: { id: projectId, ownerId, title: 'Moving Project', status: ProjectStatus.OPEN, coordinatorWorkspaceId: workspaceId },
  });
  const codebaseId = randomUUID();
  const serialKey = `https://github.com/acme/moving-${RUN}#refs/heads/main`;
  await prisma.projectCodebase.create({
    data: {
      id: codebaseId,
      ownerId,
      projectId,
      canonicalRepoUrl: `https://github.com/acme/moving-${RUN}`,
      rootCommitSha: SHA('a'),
      upstreamRef: 'refs/heads/main',
      integrationRef: 'refs/heads/main',
      integrationRefSource: 'EXPLICIT',
      deliveryMode: 'PLATFORM',
      refAuthority: 'REMOTE',
      slot: 'primary',
    },
  });

  // 1. PLANNING candidate with a live policy session has no in-flight job
  const policySessionId = randomUUID();
  await prisma.session.create({
    data: {
      id: policySessionId,
      ownerId,
      creatorId: ownerId,
      workspaceId,
      assignedRunnerId: runnerId,
      title: 'Policy Gate Live',
      prompt: 'Plan',
      provider: AgentProvider.CLAUDE,
      engine: AgentProvider.CLAUDE,
      model: 'claude-opus-5-5',
      dispatchOrigin: SessionDispatchOrigin.USER,
      openedBy: 'POLICY_GATE',
      lastTurnAt: new Date(),
    },
  });
  const planningCandidateId = randomUUID();
  const planningLandingId = randomUUID();
  const planningLandingSessionId = randomUUID();
  await prisma.projectLanding.create({
    data: {
      id: planningLandingId,
      ownerId,
      projectId,
      codebaseId,
      subject: 'CANDIDATE',
      episode: 1,
      sessionId: planningLandingSessionId,
    },
  });
  await ensureLandingSession(db, planningLandingId);
  await prisma.projectLandingCandidate.create({
    data: {
      id: planningCandidateId,
      ownerId,
      projectId,
      codebaseId,
      landingId: planningLandingId,
      serialKey,
      policyRevision: 1,
      upstreamRef: 'refs/heads/main',
      sourceTaskIds: [randomUUID()],
      sourceCommits: [],
      state: 'PLANNING',
      policySessionId,
    },
  });

  let binding = (await readProjectListBindings(db, [projectId])).get(projectId)?.integration;
  assert.equal(binding?.activeJobCount, 1);
  assert.equal(binding?.inFlight, undefined);
  assert.equal(binding?.activeCandidate?.candidateId, planningCandidateId);
  assert.equal(binding?.activeCandidate?.state, 'PLANNING');
  assert.equal(binding?.activeCandidate?.quiet, false);

  const cbRow = await readProjectCodebase(db, projectId);
  const settingsView = projectIntegrationView(cbRow, 900, { id: projectId, title: 'Moving Project' });
  let intView = await readProjectIntegrationView(db, projectId, settingsView);
  assert.equal(intView.integratingCount, 1);
  assert.equal(intView.inFlight, null);
  assert.equal(intView.activeCandidate?.candidateId, planningCandidateId);

  // An ended policy session changes candidate liveness without creating an in-flight job.
  await prisma.session.update({
    where: { id: policySessionId },
    data: { finishedAt: new Date(), endReason: 'natural' },
  });
  binding = (await readProjectListBindings(db, [projectId])).get(projectId)?.integration;
  assert.equal(binding?.activeCandidate?.quiet, true);
  assert.equal(binding?.inFlight, undefined);

  // 2. Move to VERIFYING with AGENT_CHECK only + outputMovedAt === null & old startedAt -> stepProgress + quiet
  const staleStartedAt = new Date(Date.now() - 25 * 60_000);
  await prisma.projectLandingCandidate.update({
    where: { id: planningCandidateId },
    data: { state: 'VERIFYING' },
  });
  const plan = await prisma.projectLandingPlan.create({
    data: {
      candidateId: planningCandidateId,
      ownerId,
      candidateCommitSha: SHA('a'),
      candidateTreeSha: SHA('b'),
      riskLevel: 'MEDIUM',
      rationale: 'Agent verification plan',
      staticDiffFindings: [],
      wikiSourcesUsed: [],
      explicitlySkipped: [],
      requiresOwnerNote: 'Review diff',
    },
  });
  await prisma.projectLandingPlanStep.createMany({
    data: [
      {
        planId: plan.id,
        candidateId: planningCandidateId,
        ownerId,
        stageIndex: 0,
        kind: 'SHELL',
        name: 'unit-tests',
        why: 'Fast gate',
        spec: { command: 'npm test' },
        status: 'PASSED',
        finishedAt: staleStartedAt,
      },
      {
        planId: plan.id,
        candidateId: planningCandidateId,
        ownerId,
        stageIndex: 1,
        kind: 'AGENT_CHECK',
        name: 'semantic-review',
        why: 'Review behavior',
        spec: { verifierKind: 'DIFF_REVIEW', prompt: 'Review diff' },
        status: 'RUNNING',
        startedAt: staleStartedAt,
        outputMovedAt: null,
      },
    ],
  });

  intView = await readProjectIntegrationView(db, projectId, settingsView);
  assert.equal(intView.integratingCount, 1);
  assert.deepEqual(intView.activeCandidate?.stepProgress, { completed: 1, total: 2 });
  assert.equal(intView.activeCandidate?.quiet, true);
  assert.ok((intView.activeCandidate?.quietSeconds ?? 0) >= 24 * 60);
  assert.equal(intView.inFlight, null);

  // 3. state=active query returns active candidates and excludes settled ones
  const settledCandidateId = randomUUID();
  const settledLandingId = randomUUID();
  const settledLandingSessionId = randomUUID();
  await prisma.projectLanding.create({
    data: {
      id: settledLandingId,
      ownerId,
      projectId,
      codebaseId,
      subject: 'CANDIDATE',
      episode: 2,
      sessionId: settledLandingSessionId,
    },
  });
  await ensureLandingSession(db, settledLandingId);
  await prisma.projectLandingCandidate.create({
    data: {
      id: settledCandidateId,
      ownerId,
      projectId,
      codebaseId,
      landingId: settledLandingId,
      serialKey,
      policyRevision: 1,
      upstreamRef: 'refs/heads/main',
      sourceTaskIds: [randomUUID()],
      sourceCommits: [],
      state: 'LANDED',
      settledAt: new Date(),
    },
  });
  const landings = new LandingCandidateService(db, {} as never, {} as never);
  const activeOnly = await landings.listLandings({ ownerId, projectId, state: 'active' });
  assert.deepEqual(activeOnly.candidates.map((c) => c.id), [planningCandidateId]);
});
