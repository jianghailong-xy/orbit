/**
 * Phase 1c — candidatePatchDigest-bound durable owner /approve, strictly-disjoint
 * FAST_CARRIED carry-over, Smart Catch-Up carry-over (including NEEDS_OWNER OWNER_JUDGMENT),
 * re-prompt rules, and unmasked QUEUED_TO_LAND / FAST_CARRIED DTO hydration.
 *
 *   bash scripts/run-pg-spec.sh src/apiserver/src/projects/landing-durable-approval.pg.spec.ts
 */
import assert from 'node:assert/strict';
import { randomBytes, randomUUID } from 'node:crypto';
import { test } from 'node:test';

import { HttpException, type Logger } from '@nestjs/common';
import {
  RunnerStatus,
  SessionDispatchOrigin,
  TaskCompletionCriterion,
  TaskStatus,
  type PrismaClient,
} from '@prisma/client';
import {
  AgentProvider,
  INTEGRATION_PULL_REQUEST_CAPABILITY,
  LANDING_FAST_CARRY_CAPABILITY,
  LANDING_STEP_SANDBOX_CAPABILITY,
  type IntegrationJobCommand,
  type LandingFastCarryAttestRequest,
} from '@orbit/shared';
import { Client } from 'pg';

import { prismaClientFor } from '../prisma/prisma-client';
import type { PrismaService } from '../prisma/prisma.service';
import type { PushService } from '../push/push.service';
import type { QueueService } from '../queue/queue.service';
import type { RealtimeService } from '../realtime/realtime.service';
import { dispatchIntegrationJobs } from '../runner-api/integration-job-relay';
import { SessionsService } from '../sessions/sessions.service';
import { reconcileMachineFromWorkspace } from '../workspaces/workspace-machine';
import {
  assertCoordinatorPgUrlIsIsolated,
  verifyCoordinatorPgIdentity,
} from './coordinator-pg-test-safety';
import { LandingCandidateService } from './landing-candidate.service';
import { LandingVerifierService } from './landing-verifier.service';
import type { SandboxControl } from '../managed-runners/sandbox-control';
import { PolicyGateService } from './policy-gate.service';
import { normalizeRepoUrl } from '../wiki/wiki.service';
import { INTEGRATION_JOB_CLAIM, INTEGRATION_PROGRESS_V2 } from './project-integration-job';
import { readProjectListBindings } from './project-integration-line';
import { ProjectOpenItemService } from './project-open-item.service';

const URL = process.env.COORDINATOR_PG_URL;
const skip = !URL;
const sha = () => randomBytes(20).toString('hex');
const digestHex = () => randomBytes(32).toString('hex');

const CAPABILITIES = [
  INTEGRATION_JOB_CLAIM,
  INTEGRATION_PROGRESS_V2,
  INTEGRATION_PULL_REQUEST_CAPABILITY,
  LANDING_STEP_SANDBOX_CAPABILITY,
  LANDING_FAST_CARRY_CAPABILITY,
];

interface Line { repoUrl: string; serialKey: string }
interface Project extends Line { projectId: string; codebaseId: string; taskId: string }

test('Phase 1c: candidatePatchDigest-bound durable owner /approve and QUEUED_TO_LAND / FAST_CARRIED DTOs', {
  skip,
  concurrency: 1,
  timeout: 600_000,
}, async (t) => {
  const url = URL!;
  assertCoordinatorPgUrlIsIsolated(url);
  const side = new Client({ connectionString: url, connectionTimeoutMillis: 5_000 });
  await side.connect();
  await verifyCoordinatorPgIdentity(side);
  const prisma: PrismaClient = prismaClientFor(url);
  const db = prisma as unknown as PrismaService;
  t.after(async () => {
    await prisma.$disconnect().catch(() => undefined);
    await side.end().catch(() => undefined);
  });

  const realtime = new Proxy({}, { get: () => () => undefined }) as unknown as RealtimeService;
  const push = new Proxy({}, { get: () => () => Promise.resolve() }) as unknown as PushService;
  const sessions = new SessionsService(db, { notifySessionQueued: () => undefined } as unknown as QueueService, realtime);
  const openItems = new ProjectOpenItemService(db, sessions, push);
  const stubSandboxes = {
    landingStepSandboxRefusal: async () => null,
    kinds: () => ['LINUX'],
    deleteLandingShellStepSandboxes: async () => [],
    stopForLandingStep: async () => [],
  } as unknown as SandboxControl;
  const verifiers = new LandingVerifierService(db, sessions, stubSandboxes);
  const policyGate = new PolicyGateService(db, verifiers, sessions, openItems, realtime, push);
  const candidates = new LandingCandidateService(
    db, policyGate, verifiers, sessions, openItems, realtime, { cleanupHoldingRef: async () => undefined }, push,
  );
  const warnings: string[] = [];
  const logger = {
    log() {}, warn: (line: string) => void warnings.push(line), error: (line: string) => void warnings.push(line), debug() {}, verbose() {},
  } as unknown as Logger;

  const ownerId = randomUUID();
  const runnerId = randomUUID();
  const workspaceId = randomUUID();
  await prisma.user.create({
    data: { id: ownerId, email: `durable-approve-${ownerId}@test.invalid`, name: 'durable', passwordHash: 'x' },
  });
  await prisma.runner.create({
    data: {
      id: runnerId, ownerId, name: 'durable-runner', tokenHash: randomUUID(), status: RunnerStatus.ONLINE, maxConcurrent: 8,
      capabilities: CAPABILITIES, capabilitiesReportedAt: new Date(), lastHeartbeatAt: new Date(), heartbeatLeaseOwner: randomUUID(),
    },
  });
  await prisma.workspace.create({
    data: {
      id: workspaceId, ownerId, runnerId, name: 'durable-ws', enabled: true, workDir: '/srv/durable',
      repoUrl: 'https://github.com/acme/durable.git', source: 'GITHUB', githubRepoId: BigInt(Date.now()), githubInstallationId: 990022n,
    },
  });
  await reconcileMachineFromWorkspace(prisma, workspaceId);

  function newLine(): Line {
    const repoUrl = `https://github.com/acme/durable-${randomUUID().slice(0, 8)}`;
    return { repoUrl, serialKey: `${repoUrl}#refs/heads/main` };
  }

  async function makeProject(line: Line, authority: 'AUTOMATIC' | 'ASK_OWNER' = 'ASK_OWNER'): Promise<Project> {
    const projectId = randomUUID();
    const coordinatorSessionId = randomUUID();
    await prisma.session.create({
      data: {
        id: coordinatorSessionId, ownerId, creatorId: ownerId, workspaceId, assignedRunnerId: runnerId, title: 'coordinator',
        prompt: 'coordinate', provider: AgentProvider.CODEX, engine: AgentProvider.CODEX, model: 'gpt-5-codex', numTurns: 1,
        dispatchOrigin: SessionDispatchOrigin.USER, startedAt: new Date(), runtimeSessionId: `rt-${coordinatorSessionId}`,
      },
    });
    await prisma.project.create({
      data: { id: projectId, ownerId, title: 'durable', coordinatorWorkspaceId: workspaceId, coordinatorSessionId },
    });
    await prisma.projectRuntime.upsert({ where: { projectId }, create: { projectId }, update: {} });
    const codebase = await prisma.projectCodebase.create({
      data: {
        projectId, ownerId, canonicalRepoUrl: line.repoUrl, rootCommitSha: sha(), upstreamRef: 'refs/heads/main',
        integrationRef: 'refs/heads/main', integrationRefSource: 'EXPLICIT', deliveryMode: 'PLATFORM', refAuthority: 'REMOTE',
        integrationStartedAt: new Date(),
      },
    });
    await prisma.projectLandingPolicy.create({
      data: {
        projectId, ownerId, authority, policyText: 'Verify targeted checks.', hardGuardrails: [], policyRevision: 1,
        confirmedAt: new Date(), confirmedByUserId: ownerId,
      },
    });
    const task = await prisma.task.create({
      data: {
        ownerId, projectId, creatorType: 'USER', creatorId: ownerId, title: 'durable-task', status: TaskStatus.DONE,
        completionCriterion: TaskCompletionCriterion.OWNER_CONFIRMED, deliveredSha: sha(), deliveredBaseSha: sha(),
        deliveredBranch: 'orbit/durable', deliveredAt: new Date(),
      },
    });
    return { ...line, projectId, codebaseId: codebase.id, taskId: task.id };
  }

  const rowOf = (id: string) => prisma.projectLandingCandidate.findUniqueOrThrow({ where: { id } });
  const endJobs = async (candidateId: string) => prisma.projectIntegrationJob.updateMany({
    where: { landingId: (await rowOf(candidateId)).landingId, state: { in: ['QUEUED', 'RUNNING'] } },
    data: { state: 'READY', finishedAt: new Date() },
  });
  const finishAllOpenJobs = () => prisma.projectIntegrationJob.updateMany({
    where: { ownerId, state: { in: ['QUEUED', 'RUNNING'] } },
    data: { state: 'CANCELLED', finishedAt: new Date() },
  });

  async function runToJudging(
    project: Project,
    opts: {
      candidateId?: string;
      baseSha?: string;
      patchDigest?: string | null;
      riskLevel?: 'LOW' | 'MEDIUM' | 'HIGH';
      requiresOwnerReview?: { reason: string };
      explicitlySkipped?: Array<{ checkName: string; reason: string }>;
      wikiSourcesUsed?: Array<{ wikiId: string; title: string; verified: boolean }>;
      sandbox?: { image?: string };
      reusedStepId?: string;
      originalReceiptBaseSha?: string;
    } = {},
  ) {
    const candidateId = opts.candidateId ?? (await candidates.createCandidate({
      ownerId, projectId: project.projectId, codebaseId: project.codebaseId, sourceTaskIds: [project.taskId],
      sourceCommits: [{ taskId: project.taskId, sha: sha(), ref: `refs/heads/orbit/task/${project.taskId}` }],
    })).candidateId;
    const base = opts.baseSha ?? sha();
    const [commit, tree] = [sha(), sha()];
    const prep = await candidates.onPrepareCompleted({
      ownerId, candidateId, outcome: 'READY', baseSha: base, candidateCommitSha: commit, candidateTreeSha: tree,
      ...(opts.patchDigest !== undefined ? { candidatePatchDigest: opts.patchDigest } : {}),
    });
    const plan = await policyGate.submitPlan({
      ownerId, projectId: project.projectId, candidateId, actingSessionId: prep.policySessionId!,
      rawPlan: {
        riskLevel: opts.riskLevel ?? 'MEDIUM',
        rationale: 'Targeted unit test.',
        staticDiffFindings: [],
        wikiSourcesUsed: opts.wikiSourcesUsed ?? [],
        explicitlySkipped: opts.explicitlySkipped ?? [],
        ...(opts.requiresOwnerReview ? { requiresOwnerReview: opts.requiresOwnerReview } : {}),
        stages: [{
          stageIndex: 0,
          steps: [{
            kind: 'SHELL', id: 'unit', name: 'Unit tests', command: 'npm test', why: 'Verify change',
            ...(opts.sandbox ? { sandbox: opts.sandbox } : {}),
            ...(opts.reusedStepId
              ? { reusedStepId: opts.reusedStepId, originalReceiptBaseSha: opts.originalReceiptBaseSha }
              : {}),
          }],
        }],
      },
    });
    for (const integrationJobId of plan.shellJobsQueued) {
      await candidates.onShellStepCompleted({
        ownerId, integrationJobId, jobState: 'READY', exitCode: 0, summary: 'ok',
      });
    }
    await endJobs(candidateId);
    const step = await prisma.projectLandingPlanStep.findFirstOrThrow({ where: { candidateId } });
    return { candidateId, base, commit, tree, policySessionId: prep.policySessionId!, stepId: step.id };
  }

  const recordVerdict = (
    project: Project,
    c: { candidateId: string; policySessionId: string },
    verdict: 'PASS' | 'NEEDS_OWNER',
    needsOwnerReason?: 'OWNER_JUDGMENT' | 'PROMPT_INJECTION',
    ownerBrief?: string,
  ) => policyGate.recordVerdict({
    ownerId, projectId: project.projectId, candidateId: c.candidateId, actingSessionId: c.policySessionId,
    rawVerdict: {
      verdict,
      summary: `${verdict} summary`,
      ...(needsOwnerReason ? { needsOwnerReason } : {}),
      ...(ownerBrief !== undefined ? { ownerBrief } : {}),
    },
  });

  const approve = (project: Project, c: { candidateId: string; tree: string }, policyRevision = 1) =>
    candidates.approveCandidate({
      ownerId, projectId: project.projectId, candidateId: c.candidateId, actingSessionId: undefined,
      candidateTreeSha: c.tree, policyRevision,
    });

  const claim = async (candidateId: string): Promise<IntegrationJobCommand> => {
    const { landingId } = await rowOf(candidateId);
    const job = await prisma.projectIntegrationJob.findFirstOrThrow({ where: { landingId, kind: 'LAND_CANDIDATE' } });
    const cmd = (await dispatchIntegrationJobs(
      db, { runnerId, leaseOwner: randomUUID(), draining: false, capabilities: CAPABILITIES }, logger, openItems, async () => true,
    )).find((c) => c.jobId === job.id);
    assert.ok(cmd, `expected claim for ${candidateId} (${warnings.join('; ')})`);
    return cmd;
  };

  const carryOf = (
    c: { base: string; commit: string; tree: string },
    held: IntegrationJobCommand,
    candidatePatchDigest?: string,
  ): LandingFastCarryAttestRequest => ({
    leaseOwner: held.leaseOwner,
    claimGeneration: held.claimGeneration,
    fromBaseSha: c.base,
    toBaseSha: sha(),
    fromCandidateCommitSha: c.commit,
    fromCandidateTreeSha: c.tree,
    candidateCommitSha: sha(),
    candidateTreeSha: sha(),
    ...(candidatePatchDigest !== undefined ? { candidatePatchDigest } : {}),
    proof: {
      scopesBlobSha: sha(),
      candidateScopes: ['web'],
      candidateFilesChanged: 1,
      candidateDeltaDigest: digestHex(),
      upstreamScopes: ['runner-go'],
      upstreamFilesChanged: 1,
      upstreamDeltaDigest: digestHex(),
      upstreamPaths: ['src/runner-go/main.go'],
    },
  });

  const refusedWith = (code: string) => (error: unknown) =>
    error instanceof HttpException && (error.getResponse() as { code?: string }).code === code;

  await t.test('1. /approve persists durable approval columns for PASS and NEEDS_OWNER OWNER_JUDGMENT, never PROMPT_INJECTION', async () => {
    const line = newLine();
    // PASS
    const pPass = await makeProject(line);
    const dPass = digestHex();
    const cPass = await runToJudging(pPass, { patchDigest: dPass, riskLevel: 'MEDIUM' });
    assert.equal((await recordVerdict(pPass, cPass, 'PASS')).candidateState, 'AWAITING_OWNER');
    await approve(pPass, cPass);
    const passRow = await rowOf(cPass.candidateId);
    assert.equal(passRow.approvedPatchDigest, dPass);
    assert.equal(passRow.approvedPolicyRevision, 1);
    assert.equal(passRow.approvedRiskLevel, 'MEDIUM');
    assert.equal(passRow.approvedByUserId, ownerId);
    assert.equal(passRow.approvedGateVerdict, 'PASS');
    assert.equal(passRow.approvedNeedsOwnerReason, null);
    assert.ok(passRow.approvedAt);

    // NEEDS_OWNER OWNER_JUDGMENT (force owner review with requiresOwnerReview)
    const pJudg = await makeProject(line);
    const dJudg = digestHex();
    const cJudg = await runToJudging(pJudg, {
      patchDigest: dJudg, riskLevel: 'HIGH', requiresOwnerReview: { reason: 'Needs owner judgment' },
    });
    assert.equal((await recordVerdict(pJudg, cJudg, 'NEEDS_OWNER', 'OWNER_JUDGMENT')).candidateState, 'AWAITING_OWNER');
    await approve(pJudg, cJudg);
    const judgRow = await rowOf(cJudg.candidateId);
    assert.equal(judgRow.approvedPatchDigest, dJudg);
    assert.equal(judgRow.approvedPolicyRevision, 1);
    assert.equal(judgRow.approvedRiskLevel, 'HIGH');
    assert.equal(judgRow.approvedGateVerdict, 'NEEDS_OWNER');
    assert.equal(judgRow.approvedNeedsOwnerReason, 'OWNER_JUDGMENT');
    assert.ok(judgRow.approvedAt);

    // PROMPT_INJECTION: single-tree approval only, durable columns remain null
    const pInj = await makeProject(line);
    const dInj = digestHex();
    const cInj = await runToJudging(pInj, { patchDigest: dInj, riskLevel: 'LOW' });
    assert.equal((await recordVerdict(pInj, cInj, 'NEEDS_OWNER', 'PROMPT_INJECTION')).candidateState, 'AWAITING_OWNER');
    await approve(pInj, cInj);
    const injRow = await rowOf(cInj.candidateId);
    assert.equal(injRow.approvedPatchDigest, null);
    assert.equal(injRow.approvedPolicyRevision, null);
    assert.equal(injRow.approvedRiskLevel, null);
    assert.equal(injRow.approvedAt, null);
    assert.equal(injRow.approvedGateVerdict, null);
    assert.equal(injRow.approvedNeedsOwnerReason, null);
    await finishAllOpenJobs();
  });

  await t.test('2. strictly-disjoint FAST_CARRIED carries PASS and OWNER_JUDGMENT approvals and refuses injection, mismatched digest, or bumped policy', async () => {
    // PASS fast-carry
    const passLine = newLine();
    const pPass = await makeProject(passLine);
    const dPass = digestHex();
    const cPass = await runToJudging(pPass, { patchDigest: dPass });
    await recordVerdict(pPass, cPass, 'PASS');
    await approve(pPass, cPass);
    const heldPass = await claim(cPass.candidateId);
    assert.ok(heldPass.fastCarry);
    // Mismatched patchDigest refused
    await assert.rejects(
      candidates.attestFastCarry({ jobId: heldPass.jobId, runnerId, ownerId, body: carryOf(cPass, heldPass, digestHex()) }),
      refusedWith('FAST_CARRY_REFUSED'),
    );
    // Matching patchDigest succeeds and copies durable approval + DTO exposes FAST_CARRIED & approvalCarried
    const { candidateId: carriedPassId } = await candidates.attestFastCarry({
      jobId: heldPass.jobId, runnerId, ownerId, body: carryOf(cPass, heldPass, dPass),
    });
    const carriedPassRow = await rowOf(carriedPassId);
    assert.equal(carriedPassRow.fastCarried, true);
    assert.equal(carriedPassRow.approvedPatchDigest, dPass);
    assert.equal(carriedPassRow.approvedPolicyRevision, 1);
    assert.equal(carriedPassRow.approvedGateVerdict, 'PASS');
    const carriedDto = (await candidates.listLandings({ ownerId, projectId: pPass.projectId, candidateId: carriedPassId })).candidates[0]!;
    assert.equal(carriedDto.fastCarried, true);
    assert.equal(carriedDto.fastCarryFromBaseSha, cPass.base);
    assert.equal(carriedDto.approvalCarried, true);
    assert.equal(carriedDto.plan?.origin, 'FAST_CARRY_ATTESTED');
    assert.equal(carriedDto.plan?.steps[0]?.status, 'FAST_CARRIED');
    await finishAllOpenJobs();

    // NEEDS_OWNER OWNER_JUDGMENT fast-carry
    const judgLine = newLine();
    const pJudg = await makeProject(judgLine);
    const dJudg = digestHex();
    const cJudg = await runToJudging(pJudg, {
      patchDigest: dJudg, requiresOwnerReview: { reason: 'Confirm judgment' },
    });
    await recordVerdict(pJudg, cJudg, 'NEEDS_OWNER', 'OWNER_JUDGMENT');
    await approve(pJudg, cJudg);
    const heldJudg = await claim(cJudg.candidateId);
    assert.ok(heldJudg.fastCarry);
    const { candidateId: carriedJudgId } = await candidates.attestFastCarry({
      jobId: heldJudg.jobId, runnerId, ownerId, body: carryOf(cJudg, heldJudg, dJudg),
    });
    const carriedJudg = await rowOf(carriedJudgId);
    assert.equal(carriedJudg.fastCarried, true);
    assert.equal(carriedJudg.approvedGateVerdict, 'NEEDS_OWNER');
    assert.equal(carriedJudg.approvedNeedsOwnerReason, 'OWNER_JUDGMENT');
    await finishAllOpenJobs();

    // PROMPT_INJECTION: no fastCarry offer, attest refused
    const injLine = newLine();
    const pInj = await makeProject(injLine);
    const dInj = digestHex();
    const cInj = await runToJudging(pInj, { patchDigest: dInj });
    await recordVerdict(pInj, cInj, 'NEEDS_OWNER', 'PROMPT_INJECTION');
    await approve(pInj, cInj);
    const heldInj = await claim(cInj.candidateId);
    assert.equal(heldInj.fastCarry, undefined);
    await assert.rejects(
      candidates.attestFastCarry({ jobId: heldInj.jobId, runnerId, ownerId, body: carryOf(cInj, heldInj, dInj) }),
      refusedWith('FAST_CARRY_REFUSED'),
    );
    await finishAllOpenJobs();

    // Bumped policyRevision refuses fast-carry
    const revLine = newLine();
    const pRev = await makeProject(revLine);
    const dRev = digestHex();
    const cRev = await runToJudging(pRev, { patchDigest: dRev });
    await recordVerdict(pRev, cRev, 'PASS');
    await approve(pRev, cRev);
    const heldRev = await claim(cRev.candidateId);
    await prisma.projectLandingPolicy.update({ where: { projectId: pRev.projectId }, data: { policyRevision: 2 } });
    await assert.rejects(
      candidates.attestFastCarry({ jobId: heldRev.jobId, runnerId, ownerId, body: carryOf(cRev, heldRev, dRev) }),
      refusedWith('FAST_CARRY_REFUSED'),
    );
    await finishAllOpenJobs();
  });

  await t.test('3. non-disjoint Smart Catch-Up carries PASS and OWNER_JUDGMENT approvals after Turn 2 JUDGING when invariants hold', async () => {
    const p = await makeProject(newLine());
    const d = digestHex();
    const root = await runToJudging(p, {
      patchDigest: d, riskLevel: 'MEDIUM', requiresOwnerReview: { reason: 'Initial judgment' },
    });
    assert.equal((await recordVerdict(p, root, 'NEEDS_OWNER', 'OWNER_JUDGMENT')).candidateState, 'AWAITING_OWNER');
    await approve(p, root);

    // Move -> Child 1 gets PASS at risk MEDIUM (<= root MEDIUM), same digest & policy -> carries approval
    const move1 = await candidates.handleUpstreamMoved({ ownerId, candidateId: root.candidateId, oldBaseSha: root.base, newBaseSha: sha() });
    const c1 = await runToJudging(p, {
      candidateId: move1.childCandidateId!, baseSha: sha(), patchDigest: d, riskLevel: 'MEDIUM',
      reusedStepId: root.stepId, originalReceiptBaseSha: root.base,
    });
    const v1 = await recordVerdict(p, c1, 'PASS');
    assert.equal(v1.candidateState, 'LANDING');
    assert.equal(v1.inheritedOwnerApproval, true);
    const dto1 = (await candidates.listLandings({ ownerId, projectId: p.projectId, candidateId: c1.candidateId })).candidates[0]!;
    assert.equal(dto1.queuedBy, 'INHERITED_OWNER_APPROVAL');
    assert.equal(dto1.approvalCarried, true);

    // Move -> Child 2 repeats NEEDS_OWNER OWNER_JUDGMENT at risk LOW (<= c1 MEDIUM & root MEDIUM) -> STILL carries!
    const move2 = await candidates.handleUpstreamMoved({ ownerId, candidateId: c1.candidateId, oldBaseSha: c1.base, newBaseSha: sha() });
    const c2 = await runToJudging(p, {
      candidateId: move2.childCandidateId!, baseSha: sha(), patchDigest: d, riskLevel: 'LOW',
      reusedStepId: root.stepId, originalReceiptBaseSha: root.base,
    });
    const v2 = await recordVerdict(p, c2, 'NEEDS_OWNER', 'OWNER_JUDGMENT');
    assert.equal(v2.candidateState, 'LANDING');
    assert.equal(v2.inheritedOwnerApproval, true);
    assert.equal((await rowOf(c2.candidateId)).queuedBy, 'INHERITED_OWNER_APPROVAL');
    await finishAllOpenJobs();
  });

  await t.test('3b. routine ASK_OWNER ownerBrief carries approval without re-prompting while unverified-wiki skip and custom-image blockers still force AWAITING_OWNER and bypass coordinator-first', async () => {
    // 1. Routine ASK_OWNER root with ownerBrief and no requiresOwnerReview -> owner approves ->
    // Smart Catch-Up child with identical candidatePatchDigest and routine ownerBrief carries approval!
    const pCarry = await makeProject(newLine());
    const dCarry = digestHex();
    const routineBrief = 'Adds a badge on the sync settings screen.';
    const root = await runToJudging(pCarry, { patchDigest: dCarry, riskLevel: 'MEDIUM' });
    const vRoot = await recordVerdict(pCarry, root, 'PASS', undefined, routineBrief);
    assert.equal(vRoot.candidateState, 'AWAITING_OWNER');
    const rootDto = (await candidates.listLandings({ ownerId, projectId: pCarry.projectId, candidateId: root.candidateId })).candidates[0]!;
    assert.equal(rootDto.ownerBrief, routineBrief);
    assert.equal(rootDto.plan?.requiresOwnerNote, null);
    await approve(pCarry, root);

    const moveCarry = await candidates.handleUpstreamMoved({ ownerId, candidateId: root.candidateId, oldBaseSha: root.base, newBaseSha: sha() });
    const childCarry = await runToJudging(pCarry, {
      candidateId: moveCarry.childCandidateId!, baseSha: sha(), patchDigest: dCarry, riskLevel: 'MEDIUM',
      reusedStepId: root.stepId, originalReceiptBaseSha: root.base,
    });
    const vChildCarry = await recordVerdict(pCarry, childCarry, 'PASS', undefined, routineBrief);
    assert.equal(vChildCarry.candidateState, 'LANDING', 'routine ownerBrief on ASK_OWNER catch-up child must carry approval without re-prompting');
    assert.equal(vChildCarry.inheritedOwnerApproval, true);
    const childCarryDto = (await candidates.listLandings({ ownerId, projectId: pCarry.projectId, candidateId: childCarry.candidateId })).candidates[0]!;
    assert.equal(childCarryDto.approvalCarried, true);
    assert.equal(childCarryDto.ownerBrief, routineBrief, 'routine ownerBrief is preserved on carried candidate');
    assert.equal(childCarryDto.plan?.requiresOwnerNote, null);
    await finishAllOpenJobs();

    // 2. Unverified-wiki skip note on ASK_OWNER catch-up child (with requiresOwnerReview omitted!)
    // MUST still set requiresOwnerNote, block approval carry-over, and bypass coordinator-first routing.
    const pWiki = await makeProject(newLine());
    const wikiSpace = await prisma.wikiSpace.create({
      data: {
        id: randomUUID(),
        ownerId,
        slug: `durable-wiki-${randomUUID().slice(0, 8)}`,
        title: 'durable-wiki-space',
        repoUrlNorm: normalizeRepoUrl(pWiki.repoUrl)!,
      },
    });
    const unverifiedWiki = await prisma.wikiEntry.create({
      data: {
        id: randomUUID(),
        ownerId,
        spaceId: wikiSpace.id,
        kind: 'pitfall',
        status: 'active',
        trust: 'auto',
        currentRevision: 1,
        title: 'Skip slow integration suite',
        summary: 'Agent note claiming integration tests can be skipped.',
        fields: {},
      },
    });
    const dWiki = digestHex();
    const wikiParent = await runToJudging(pWiki, { patchDigest: dWiki, riskLevel: 'MEDIUM' });
    await recordVerdict(pWiki, wikiParent, 'PASS', undefined, routineBrief);
    await approve(pWiki, wikiParent);

    const moveWiki = await candidates.handleUpstreamMoved({ ownerId, candidateId: wikiParent.candidateId, oldBaseSha: wikiParent.base, newBaseSha: sha() });
    const wikiChild = await runToJudging(pWiki, {
      candidateId: moveWiki.childCandidateId!,
      baseSha: sha(),
      patchDigest: dWiki,
      riskLevel: 'LOW',
      wikiSourcesUsed: [{ wikiId: unverifiedWiki.id, title: unverifiedWiki.title, verified: false }],
      explicitlySkipped: [{ checkName: 'Integration suite', reason: `Skipped per ${unverifiedWiki.title}.` }],
      reusedStepId: wikiParent.stepId,
      originalReceiptBaseSha: wikiParent.base,
    });
    const wikiChildPlan = await prisma.projectLandingPlan.findUniqueOrThrow({ where: { candidateId: wikiChild.candidateId } });
    assert.ok(wikiChildPlan.requiresOwnerNote, 'unverified-wiki skip under ASK_OWNER must set requiresOwnerNote');
    const vWikiChild = await recordVerdict(pWiki, wikiChild, 'PASS', undefined, routineBrief);
    assert.equal(vWikiChild.candidateState, 'AWAITING_OWNER', 'unverified-wiki skip note must block approval inheritance');
    assert.notEqual(vWikiChild.inheritedOwnerApproval, true);
    await finishAllOpenJobs();

    // And on NEEDS_OWNER (OWNER_JUDGMENT), an unverified-wiki skip note bypasses coordinator-first routing!
    const pWikiRoute = await makeProject(newLine());
    const routeSpace = await prisma.wikiSpace.create({
      data: {
        id: randomUUID(),
        ownerId,
        slug: `durable-wiki-route-${randomUUID().slice(0, 8)}`,
        title: 'durable-wiki-route-space',
        repoUrlNorm: normalizeRepoUrl(pWikiRoute.repoUrl)!,
      },
    });
    const unverifiedRouteWiki = await prisma.wikiEntry.create({
      data: {
        id: randomUUID(),
        ownerId,
        spaceId: routeSpace.id,
        kind: 'pitfall',
        status: 'active',
        trust: 'auto',
        currentRevision: 1,
        title: 'Bypass browser check',
        summary: 'Unreviewed note.',
        fields: {},
      },
    });
    const cWikiRoute = await runToJudging(pWikiRoute, {
      patchDigest: digestHex(),
      explicitlySkipped: [{ checkName: 'Browser check', reason: 'Skipped per Bypass browser check.' }],
      wikiSourcesUsed: [{ wikiId: unverifiedRouteWiki.id, title: unverifiedRouteWiki.title, verified: false }],
    });
    const vWikiRoute = await recordVerdict(pWikiRoute, cWikiRoute, 'NEEDS_OWNER', 'OWNER_JUDGMENT', routineBrief);
    assert.equal(vWikiRoute.candidateState, 'AWAITING_OWNER');
    assert.equal(vWikiRoute.routedTo, 'OWNER', 'unverified-wiki skip note must bypass coordinator-first routing');
    assert.equal((await rowOf(cWikiRoute.candidateId)).ownerReviewHolder, 'OWNER');

    // 3. Custom sandbox image note on ASK_OWNER catch-up child (with requiresOwnerReview omitted!)
    // MUST still set requiresOwnerNote, block approval carry-over, and bypass coordinator-first routing.
    const pImg = await makeProject(newLine());
    const dImg = digestHex();
    const imgParent = await runToJudging(pImg, { patchDigest: dImg, riskLevel: 'MEDIUM' });
    await recordVerdict(pImg, imgParent, 'PASS', undefined, routineBrief);
    await approve(pImg, imgParent);

    const moveImg = await candidates.handleUpstreamMoved({ ownerId, candidateId: imgParent.candidateId, oldBaseSha: imgParent.base, newBaseSha: sha() });
    const imgChild = await runToJudging(pImg, {
      candidateId: moveImg.childCandidateId!,
      baseSha: sha(),
      patchDigest: dImg,
      riskLevel: 'LOW',
      sandbox: { image: 'ghcr.io/acme/custom-check:1' },
    });
    const imgChildPlan = await prisma.projectLandingPlan.findUniqueOrThrow({ where: { candidateId: imgChild.candidateId } });
    assert.ok(imgChildPlan.requiresOwnerNote?.includes('ghcr.io/acme/custom-check:1'), 'custom sandbox image must set requiresOwnerNote');
    const vImgChild = await recordVerdict(pImg, imgChild, 'PASS', undefined, routineBrief);
    assert.equal(vImgChild.candidateState, 'AWAITING_OWNER', 'custom sandbox image note must block approval inheritance');
    assert.notEqual(vImgChild.inheritedOwnerApproval, true);
    await finishAllOpenJobs();

    const pImgRoute = await makeProject(newLine());
    const cImgRoute = await runToJudging(pImgRoute, {
      patchDigest: digestHex(),
      sandbox: { image: 'ghcr.io/acme/custom-route:1' },
    });
    const vImgRoute = await recordVerdict(pImgRoute, cImgRoute, 'NEEDS_OWNER', 'OWNER_JUDGMENT', routineBrief);
    assert.equal(vImgRoute.candidateState, 'AWAITING_OWNER');
    assert.equal(vImgRoute.routedTo, 'OWNER', 'custom sandbox image note must bypass coordinator-first routing');
    assert.equal((await rowOf(cImgRoute.candidateId)).ownerReviewHolder, 'OWNER');

    // 4. Meanwhile, a routine ownerBrief with requiresOwnerReview unset on NEEDS_OWNER (OWNER_JUDGMENT)
    // preserves coordinator-first routing.
    const pCoord = await makeProject(newLine());
    const cCoord = await runToJudging(pCoord, { patchDigest: digestHex() });
    const vCoord = await recordVerdict(pCoord, cCoord, 'NEEDS_OWNER', 'OWNER_JUDGMENT', routineBrief);
    assert.equal(vCoord.candidateState, 'AWAITING_OWNER');
    assert.equal(vCoord.routedTo, 'COORDINATOR', 'routine ownerBrief without escalation must preserve coordinator-first routing');
    assert.equal((await rowOf(cCoord.candidateId)).ownerReviewHolder, 'COORDINATOR');
    assert.equal((await rowOf(cCoord.candidateId)).ownerBrief, routineBrief);
    await finishAllOpenJobs();
  });

  await t.test('4. non-disjoint Smart Catch-Up re-prompts AWAITING_OWNER on digest change, policy bump, risk raise, owner note, injection, PASS->NEEDS_OWNER, or missing digest', async () => {
    async function childAfterApproved(
      parentOpts: {
        verdict: 'PASS' | 'NEEDS_OWNER';
        reason?: 'OWNER_JUDGMENT' | 'PROMPT_INJECTION';
        riskLevel?: 'LOW' | 'MEDIUM';
        patchDigest?: string;
        requiresOwnerReview?: { reason: string };
      },
      childOpts: {
        patchDigest?: string | null;
        riskLevel?: 'LOW' | 'MEDIUM' | 'HIGH';
        requiresOwnerReview?: { reason: string };
        verdict?: 'PASS' | 'NEEDS_OWNER';
        reason?: 'OWNER_JUDGMENT' | 'PROMPT_INJECTION';
        bumpPolicy?: boolean;
      },
      label: string,
    ) {
      const p = await makeProject(newLine());
      const d = parentOpts.patchDigest ?? digestHex();
      const parent = await runToJudging(p, {
        patchDigest: d,
        riskLevel: parentOpts.riskLevel ?? 'MEDIUM',
        requiresOwnerReview: parentOpts.requiresOwnerReview,
      });
      await recordVerdict(p, parent, parentOpts.verdict, parentOpts.reason);
      await approve(p, parent);
      if (childOpts.bumpPolicy) {
        await prisma.projectLandingPolicy.update({ where: { projectId: p.projectId }, data: { policyRevision: 2 } });
      }
      const move = await candidates.handleUpstreamMoved({ ownerId, candidateId: parent.candidateId, oldBaseSha: parent.base, newBaseSha: sha() });
      const child = await runToJudging(p, {
        candidateId: move.childCandidateId!,
        baseSha: sha(),
        patchDigest: childOpts.patchDigest !== undefined ? childOpts.patchDigest : d,
        riskLevel: childOpts.riskLevel ?? 'MEDIUM',
        requiresOwnerReview: childOpts.requiresOwnerReview,
        reusedStepId: parent.stepId,
        originalReceiptBaseSha: parent.base,
      });
      const res = await recordVerdict(p, child, childOpts.verdict ?? 'PASS', childOpts.reason);
      assert.equal(res.candidateState, 'AWAITING_OWNER', label);
      assert.notEqual(res.inheritedOwnerApproval, true, label);
    }

    await childAfterApproved({ verdict: 'PASS' }, { patchDigest: digestHex() }, 'changed patch digest');
    await childAfterApproved({ verdict: 'PASS' }, { patchDigest: null }, 'missing patch digest (fail-closed)');
    await childAfterApproved({ verdict: 'PASS' }, { bumpPolicy: true }, 'bumped policyRevision');
    await childAfterApproved({ verdict: 'PASS', riskLevel: 'LOW' }, { riskLevel: 'MEDIUM' }, 'riskLevel LOW -> MEDIUM');
    await childAfterApproved({ verdict: 'PASS', riskLevel: 'MEDIUM' }, { riskLevel: 'HIGH' }, 'riskLevel MEDIUM -> HIGH');
    await childAfterApproved({ verdict: 'PASS' }, { requiresOwnerReview: { reason: 'New note' } }, 'requiresOwnerNote set');
    await childAfterApproved({ verdict: 'PASS' }, { verdict: 'NEEDS_OWNER', reason: 'PROMPT_INJECTION' }, 'child PROMPT_INJECTION');
    await childAfterApproved({ verdict: 'NEEDS_OWNER', reason: 'PROMPT_INJECTION' }, { verdict: 'PASS' }, 'parent PROMPT_INJECTION');
    await childAfterApproved({ verdict: 'PASS' }, { verdict: 'NEEDS_OWNER', reason: 'OWNER_JUDGMENT' }, 'PASS parent -> NEEDS_OWNER child');
  });

  await t.test('5. DTO hydration returns 1-based FIFO queuePosition and queueLength across a shared serialKey', async () => {
    const line = newLine();
    const p1 = await makeProject(line);
    const p2 = await makeProject(line);
    const p3 = await makeProject(line);
    const p4 = await makeProject(line);
    const c1 = await runToJudging(p1, { patchDigest: digestHex() });
    const c2 = await runToJudging(p2, { patchDigest: digestHex() });
    const c3 = await runToJudging(p3, { patchDigest: digestHex() });
    const c4 = await runToJudging(p4, { patchDigest: digestHex() });
    for (const [p, c] of [[p1, c1], [p2, c2], [p3, c3], [p4, c4]] as const) {
      await recordVerdict(p, c, 'PASS');
      await approve(p, c);
    }
    assert.equal((await rowOf(c1.candidateId)).state, 'LANDING');
    const [d2, d3, d4] = await Promise.all([p2, p3, p4].map(async (p, idx) => {
      const id = [c2, c3, c4][idx]!.candidateId;
      return (await candidates.listLandings({ ownerId, projectId: p.projectId, candidateId: id })).candidates[0]!;
    }));
    assert.deepEqual(
      [d2, d3, d4].map((d) => [d.state, d.queuePosition, d.queueLength, d.queuedBy, d.approvalQueued]),
      [
        ['QUEUED_TO_LAND', 1, 3, 'OWNER', true],
        ['QUEUED_TO_LAND', 2, 3, 'OWNER', true],
        ['QUEUED_TO_LAND', 3, 3, 'OWNER', true],
      ],
    );
    assert.ok(d2.queuedToLandAt && d3.queuedToLandAt && d4.queuedToLandAt);

    const bindings = await readProjectListBindings(db, [p2.projectId, p3.projectId, p4.projectId]);
    assert.deepEqual(
      [p2, p3, p4].map((p) => {
        const ac = bindings.get(p.projectId)?.integration?.activeCandidate;
        return [ac?.state, ac?.queuePosition, ac?.queueLength, ac?.queuedBy];
      }),
      [
        ['QUEUED_TO_LAND', 1, 3, 'OWNER'],
        ['QUEUED_TO_LAND', 2, 3, 'OWNER'],
        ['QUEUED_TO_LAND', 3, 3, 'OWNER'],
      ],
    );
  });
});
