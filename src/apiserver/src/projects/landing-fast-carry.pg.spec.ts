/**
 * Landing a checked candidate on a target that moved without touching what it depends on (FAST_REBASE_AND_LAND,
 * docs/design/parallel-landing-queue.md §1.2, §3.9): the platform's side of it, through the real candidate, Policy Gate
 * and relay services over PostgreSQL.
 *
 *   1. The carried candidate lands on its own tree, with no Policy Gate session and nobody overtaking it. The checked one
 *      keeps its plan and receipts, and the merge receipt names both trees. The same request twice records it once.
 *   2. When the target moves again it is checked again: on the original receipts, on its first ticket, and without asking
 *      an owner who approved it for the approval a second time.
 *   3. What may not be carried is offered nothing and refused, and a refusal writes nothing.
 *   4. A move that matters gives the line up at once, and the catch-up keeps the ticket.
 *   5. It takes the candidate before its job, as a cancel does: two copies of one request make one candidate, and a
 *      candidate cancelled first is not carried.
 *   6. A cancel that still names the checked candidate stops the carried one, until its push is reported.
 *   7. One that lands by pull request lands the same way: the pull request is the carried candidate's.
 *
 * Which moves matter is the runner's to say (src/runner-go/integrate_candidate_test.go). Both sides together, with the
 * real runner, are runner-api/landing-fast-carry-e2e.pg.spec.ts.
 *
 *   bash scripts/run-pg-spec.sh src/apiserver/src/projects/landing-fast-carry.pg.spec.ts
 */
import assert from 'node:assert/strict';
import { randomBytes, randomUUID } from 'node:crypto';
import { test } from 'node:test';
import { setTimeout as sleep } from 'node:timers/promises';

import { HttpException, Logger } from '@nestjs/common';
import { type PrismaClient, RunnerStatus, SessionDispatchOrigin, TaskCompletionCriterion, TaskStatus } from '@prisma/client';
import {
  AgentProvider, INTEGRATION_PULL_REQUEST_CAPABILITY, LANDING_FAST_CARRY_CAPABILITY, type IntegrationJobCommand,
  type LandingFastCarryAttestRequest,
} from '@orbit/shared';
import { Client } from 'pg';

import { prismaClientFor } from '../prisma/prisma-client';
import type { PrismaService } from '../prisma/prisma.service';
import type { PushService } from '../push/push.service';
import type { QueueService } from '../queue/queue.service';
import type { RealtimeService } from '../realtime/realtime.service';
import { deliverIntegrationAftermath } from '../runner-api/integration-aftermath';
import {
  applyIntegrationJobResult, dispatchIntegrationJobs, IntegrationJobRefused, receiveIntegrationJobProgress,
} from '../runner-api/integration-job-relay';
import { SessionsService } from '../sessions/sessions.service';
import { reconcileMachineFromWorkspace } from '../workspaces/workspace-machine';
import { assertCoordinatorPgUrlIsIsolated, verifyCoordinatorPgIdentity } from './coordinator-pg-test-safety';
import { candidateHoldingRef, fastCarriedCandidateId } from './landing-candidate';
import { LandingCandidateService } from './landing-candidate.service';
import { LandingVerifierService } from './landing-verifier.service';
import { PolicyGateService } from './policy-gate.service';
import { INTEGRATION_JOB_CLAIM, INTEGRATION_PROGRESS_V2 } from './project-integration-job';
import { ProjectOpenItemService } from './project-open-item.service';

const URL = process.env.COORDINATOR_PG_URL;
const skip = !URL;
const sha = () => randomBytes(20).toString('hex');
const OLDER_RUNNER = [INTEGRATION_JOB_CLAIM, INTEGRATION_PROGRESS_V2, INTEGRATION_PULL_REQUEST_CAPABILITY];
const CAPABILITIES = [...OLDER_RUNNER, LANDING_FAST_CARRY_CAPABILITY];

/** A repository's main branch: the projects made on it share one serial line. */
interface Line { repoUrl: string; serialKey: string }
interface Project extends Line { projectId: string; codebaseId: string; taskId: string }
/** A candidate whose checks passed: its Policy Gate has the verdict left to sign. */
interface Judged { project: Project; id: string; base: string; commit: string; tree: string; patchDigest: string }

test('a checked candidate is carried onto a target that moved without touching what it depends on', {
  skip,
  timeout: 600_000,
}, async (t) => {
  const url = URL!;
  assertCoordinatorPgUrlIsIsolated(url);
  const side = new Client({ connectionString: url, connectionTimeoutMillis: 5_000 });
  await side.connect();
  t.after(() => side.end().catch(() => undefined));
  await verifyCoordinatorPgIdentity(side);
  const prisma: PrismaClient = prismaClientFor(url);
  const db = prisma as unknown as PrismaService;
  t.after(() => prisma.$disconnect().catch(() => undefined));

  const realtime = new Proxy({}, { get: () => () => undefined }) as unknown as RealtimeService;
  const push = new Proxy({}, { get: () => () => Promise.resolve() }) as unknown as PushService;
  const sessions = new SessionsService(db, { notifySessionQueued: () => undefined } as unknown as QueueService, realtime);
  const openItems = new ProjectOpenItemService(db, sessions, push);
  const verifiers = new LandingVerifierService(db, sessions);
  const policyGate = new PolicyGateService(db, verifiers, sessions, openItems, realtime, push);
  const cleaned: string[] = [];
  const candidates = new LandingCandidateService(
    db, policyGate, verifiers, sessions, openItems, realtime,
    { cleanupHoldingRef: async ({ candidateRef }) => void cleaned.push(candidateRef) }, push,
  );

  // claimOne swallows its errors as warnings, so what it says is kept.
  const warnings: string[] = [];
  const logger = {
    log() {}, warn: (line: string) => void warnings.push(line), error: (line: string) => void warnings.push(line), debug() {}, verbose() {},
  } as unknown as Logger;

  const ownerId = randomUUID();
  const runnerId = randomUUID();
  const workspaceId = randomUUID();
  await prisma.user.create({
    data: { id: ownerId, email: `fast-carry-${ownerId}@test.invalid`, name: 'fast-carry', passwordHash: 'x' },
  });
  await prisma.runner.create({
    data: {
      id: runnerId, ownerId, name: 'fast-carry', tokenHash: randomUUID(), status: RunnerStatus.ONLINE, maxConcurrent: 8,
      capabilities: CAPABILITIES, capabilitiesReportedAt: new Date(), lastHeartbeatAt: new Date(), heartbeatLeaseOwner: randomUUID(),
    },
  });
  await prisma.workspace.create({
    data: {
      id: workspaceId, ownerId, runnerId, name: 'fast-carry', enabled: true, workDir: '/srv/fast-carry',
      repoUrl: 'https://github.com/acme/fast-carry.git', source: 'GITHUB', githubRepoId: BigInt(Date.now()), githubInstallationId: 990011n,
    },
  });
  await reconcileMachineFromWorkspace(prisma, workspaceId);

  function newLine(): Line {
    const repoUrl = `https://github.com/acme/fast-carry-${randomUUID().slice(0, 8)}`;
    return { repoUrl, serialKey: `${repoUrl}#refs/heads/main` };
  }

  async function openSession(): Promise<string> {
    const id = randomUUID();
    await prisma.session.create({
      data: {
        id, ownerId, creatorId: ownerId, workspaceId, assignedRunnerId: runnerId, title: 'session', prompt: 'work',
        provider: AgentProvider.CODEX, engine: AgentProvider.CODEX, model: 'gpt-5-codex', numTurns: 1,
        dispatchOrigin: SessionDispatchOrigin.USER, startedAt: new Date(), runtimeSessionId: `rt-${id}`,
      },
    });
    return id;
  }

  async function makeProject(line: Line, authority: 'AUTOMATIC' | 'ASK_OWNER'): Promise<Project> {
    const projectId = randomUUID();
    const coordinatorSessionId = await openSession();
    await prisma.project.create({
      data: { id: projectId, ownerId, title: 'fast-carry', coordinatorWorkspaceId: workspaceId, coordinatorSessionId },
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
        projectId, ownerId, authority, policyText: 'Run the unit tests.', hardGuardrails: [], policyRevision: 1,
        confirmedAt: new Date(), confirmedByUserId: ownerId,
      },
    });
    const task = await prisma.task.create({
      data: {
        ownerId, projectId, creatorType: 'USER', creatorId: ownerId, title: 'fast-carry', status: TaskStatus.DONE,
        completionCriterion: TaskCompletionCriterion.OWNER_CONFIRMED, deliveredSha: sha(), deliveredBaseSha: sha(),
        deliveredBranch: 'orbit/fast-carry', deliveredAt: new Date(),
      },
    });
    return { ...line, projectId, codebaseId: codebase.id, taskId: task.id };
  }

  const submitPlan = (c: Judged, actingSessionId: string, step: Record<string, unknown> = {}, more: Record<string, unknown> = {}) => (
    policyGate.submitPlan({
      ownerId, projectId: c.project.projectId, candidateId: c.id, actingSessionId,
      rawPlan: {
        riskLevel: 'LOW', rationale: 'One targeted check.', staticDiffFindings: ['Reads well.'], wikiSourcesUsed: [], explicitlySkipped: [],
        stages: [{
          stageIndex: 0,
          steps: [{ kind: 'SHELL', id: 'unit', name: 'Unit tests', command: 'npm test', why: 'Checks the change', ...step }],
        }],
        ...more,
      },
    }));

  /** Prepare a candidate of the project on `base` (a new one, unless `id` names a catch-up's), up to its plan. */
  async function prepared(
    project: Project, id?: string, base = sha(), patchDigest = randomBytes(32).toString('hex'),
  ): Promise<{ candidate: Judged; policySessionId: string }> {
    const candidateId = id ?? (await candidates.createCandidate({
      ownerId, projectId: project.projectId, codebaseId: project.codebaseId, sourceTaskIds: [project.taskId],
      sourceCommits: [{ taskId: project.taskId, sha: sha(), ref: `refs/heads/orbit/task/${project.taskId}` }],
    })).candidateId;
    const [commit, tree] = [sha(), sha()];
    const { policySessionId } = await candidates.onPrepareCompleted({
      ownerId, candidateId, outcome: 'READY', baseSha: base, candidateCommitSha: commit, candidateTreeSha: tree,
      candidatePatchDigest: patchDigest,
    });
    await endJobs(candidateId);
    return { candidate: { project, id: candidateId, base, commit, tree, patchDigest }, policySessionId: policySessionId! };
  }
  /** The relay ends a job before its result reaches the services called here; left open, it would take a claim slot. */
  const endJobs = async (candidateId: string) => prisma.projectIntegrationJob.updateMany({
    where: { landingId: (await rowOf(candidateId)).landingId, state: { in: ['QUEUED', 'RUNNING'] } },
    data: { state: 'READY', finishedAt: new Date() },
  });
  async function ready(
    line: Line, authority: 'AUTOMATIC' | 'ASK_OWNER' = 'AUTOMATIC', more: Record<string, unknown> = {}, project?: Project,
  ): Promise<Judged> {
    const { candidate, policySessionId } = await prepared(project ?? await makeProject(line, authority));
    const plan = await submitPlan(candidate, policySessionId, {}, more);
    await candidates.onShellStepCompleted({
      ownerId, integrationJobId: plan.shellJobsQueued[0]!, jobState: 'READY', exitCode: 0, summary: 'ok',
    });
    await endJobs(candidate.id);
    assert.equal((await rowOf(candidate.id)).state, 'JUDGING');
    return candidate;
  }

  const rowOf = (id: string) => prisma.projectLandingCandidate.findUniqueOrThrow({ where: { id } });
  const planOf = (candidateId: string) => prisma.projectLandingPlan.findUniqueOrThrow({ where: { candidateId } });
  const stepsOf = (candidateId: string) => prisma.projectLandingPlanStep.findMany({ where: { candidateId }, orderBy: { id: 'asc' } });
  const childOf = (id: string) => prisma.projectLandingCandidate.findFirstOrThrow({ where: { catchUpFromId: id } });
  const jobOf = (id: string) => prisma.projectIntegrationJob.findUniqueOrThrow({ where: { id } });
  const reviews = () => prisma.session.count({ where: { ownerId, openedBy: 'POLICY_GATE' } });
  const pass = async (c: Judged) => policyGate.recordVerdict({
    ownerId, projectId: c.project.projectId, candidateId: c.id, actingSessionId: (await rowOf(c.id)).policySessionId!,
    rawVerdict: { verdict: 'PASS', summary: 'Green.' },
  });
  const approve = (c: Judged) => candidates.approveCandidate({
    ownerId, projectId: c.project.projectId, candidateId: c.id, actingSessionId: undefined, candidateTreeSha: c.tree, policyRevision: 1,
  });
  const cancel = (c: Judged) => candidates.cancelCandidateForOwner({
    ownerId, projectId: c.project.projectId, candidateId: c.id, actingSessionId: undefined,
  });
  const idsIn = async (line: Line, state: string) => (await prisma.projectLandingCandidate.findMany({
    where: { serialKey: line.serialKey, state }, orderBy: [{ queuedToLandAt: 'asc' }, { id: 'asc' }], select: { id: true },
  })).map((row) => row.id);
  const landing = (line: Line) => idsIn(line, 'LANDING');
  const queued = (line: Line) => idsIn(line, 'QUEUED_TO_LAND');

  const beat = (leaseOwner: string, capabilities = CAPABILITIES) => dispatchIntegrationJobs(
    db, { runnerId, leaseOwner, draining: false, capabilities }, logger, openItems, async () => true,
  );
  /** The runner claims the landing of `c`, which is at the head of its line. */
  async function claim(c: { id: string }, capabilities = CAPABILITIES): Promise<IntegrationJobCommand> {
    const { landingId } = await rowOf(c.id);
    const job = await prisma.projectIntegrationJob.findFirstOrThrow({ where: { landingId, kind: 'LAND_CANDIDATE' } });
    const command = (await beat(randomUUID(), capabilities)).find((handed) => handed.jobId === job.id);
    assert.ok(command, `the landing is claimed (${warnings.join('; ')})`);
    return command;
  }
  /** What a runner answers about a landing it holds, or GitHub about its pull request, delivered as either is. */
  async function settle(held: IntegrationJobCommand, body: Record<string, unknown>, underPullRequest?: string) {
    const applied = await applyIntegrationJobResult(db, {
      jobId: held.jobId, ownerId, ...(underPullRequest ? {} : { runnerId }),
      body: { claimGeneration: held.claimGeneration, leaseOwner: underPullRequest ? '' : held.leaseOwner, ...body } as never,
    }, undefined, undefined, underPullRequest
      ? { pullRequestId: underPullRequest, number: 42, url: 'https://github.com/acme/fast-carry/pull/42', mergeMethod: null, mergedBy: null }
      : undefined);
    await deliverIntegrationAftermath({ prisma: db, logger, openItems, landingCandidates: candidates }, applied.after, applied.answer.openItemId);
    return applied;
  }
  const landedBody = (row: { baseSha: string | null; candidateCommitSha: string | null; candidateTreeSha: string | null }) => ({
    state: 'LANDED', phase: 'VERIFY', upstreamSha: row.baseSha, targetShaBefore: row.baseSha, testedSha: row.candidateCommitSha,
    testedTreeSha: row.candidateTreeSha, landedSha: row.candidateCommitSha, landedTreeSha: row.candidateTreeSha,
  });
  const movedBody = (newBaseSha: string, detail: Record<string, unknown> = {}) => ({
    state: 'ERROR', phase: 'REBASE', upstreamSha: newBaseSha, errorCode: 'TARGET_MOVED', errorDetail: { newBaseSha, ...detail },
  });
  /** Land what a case left on its line: a landing that is claimed and never answered keeps one of the runner's slots. */
  async function landTheRest(line: Line) {
    for (let [id] = await landing(line); id; [id] = await landing(line)) await settle(await claim({ id }), landedBody(await rowOf(id)));
    assert.deepEqual(await queued(line), []);
  }

  /** What the runner says of `c`, which it holds and has carried from its base onto a target that moved. */
  const carryOf = (c: Judged, held: IntegrationJobCommand): LandingFastCarryAttestRequest => ({
    leaseOwner: held.leaseOwner, claimGeneration: held.claimGeneration,
    fromBaseSha: c.base, toBaseSha: sha(),
    fromCandidateCommitSha: c.commit, fromCandidateTreeSha: c.tree, candidateCommitSha: sha(), candidateTreeSha: sha(),
    candidatePatchDigest: c.patchDigest,
    proof: {
      scopesBlobSha: sha(),
      candidateScopes: ['web'], candidateFilesChanged: 2, candidateDeltaDigest: 'c'.repeat(64),
      upstreamScopes: ['runner-go'], upstreamFilesChanged: 1, upstreamDeltaDigest: 'd'.repeat(64),
      upstreamPaths: ['src/runner-go/main.go'],
    },
  });
  const attest = (
    held: IntegrationJobCommand, body: LandingFastCarryAttestRequest, as: { runnerId: string; ownerId: string } = { runnerId, ownerId },
  ) => candidates.attestFastCarry({ jobId: held.jobId, ...as, body });
  const refusedWith = (code: string) => (error: unknown) => code === (error instanceof HttpException
    ? (error.getResponse() as { code?: string }).code
    : (error as IntegrationJobRefused).refusal);

  /** Everything a carry could write, of every project on the line. */
  async function recorded(line: Line, held: IntegrationJobCommand) {
    const rows = await prisma.projectLandingCandidate.findMany({ where: { serialKey: line.serialKey }, orderBy: { id: 'asc' } });
    const of = { candidateId: { in: rows.map((row) => row.id) } };
    return {
      rows,
      plans: await prisma.projectLandingPlan.findMany({ where: of, orderBy: { id: 'asc' } }),
      steps: await prisma.projectLandingPlanStep.findMany({ where: of, orderBy: { id: 'asc' } }),
      job: await jobOf(held.jobId),
      landings: await prisma.projectLanding.count({ where: { ownerId } }),
      events: await prisma.projectIntegrationJobEvent.count({ where: { jobId: held.jobId } }),
    };
  }

  await t.test('1. the carried candidate lands on its own tree, with no review of its own and nobody overtaking it', async () => {
    const line = newLine();
    const [a, b] = [await ready(line), await ready(line)];
    for (const one of [a, b]) await pass(one);
    const [checked, plan, steps, reviewed] = [await rowOf(a.id), await planOf(a.id), await stepsOf(a.id), await reviews()];

    const held = await claim(a);
    const childId = fastCarriedCandidateId(a.id);
    assert.deepEqual(held.fastCarry, { baseSha: a.base, candidateRef: candidateHoldingRef(childId) });
    const carry = carryOf(a, held);
    const holdId = randomUUID();
    const round = { candidateId: a.id, kind: 'FIRST', startedAt: new Date().toISOString(), endedAt: null, result: null };
    await prisma.landingHold.create({
      data: {
        id: holdId, ownerId, repoKey: line.repoUrl, branchRef: 'refs/heads/main', projectId: a.project.projectId, rootCandidateId: a.id,
        candidateId: a.id, state: 'HELD', requestedAt: new Date(), approvedAt: new Date(), takingAt: new Date(), heldAt: new Date(),
        limitMinutes: 60, expiresAt: new Date(Date.now() + 3_600_000),
        figures: { rounds: [round] },
      },
    });
    const answer = await attest(held, carry);
    assert.deepEqual(answer, { candidateId: childId, candidateRef: candidateHoldingRef(childId) });
    const hold = await prisma.landingHold.findUniqueOrThrow({ where: { id: holdId } });
    assert.deepEqual([hold.state, hold.candidateId], ['HELD', childId], 'its hold on the branch goes on with the carried one');
    assert.deepEqual(hold.figures, { rounds: [round] }, 'and so does its round: nothing is checked again');

    // The checked candidate has left the line, and is otherwise what it was: its plan and receipts included.
    const parent = await rowOf(a.id);
    assert.ok(parent.settledAt);
    assert.deepEqual(parent, { ...checked, state: 'SUPERSEDED', settledAt: parent.settledAt });
    assert.deepEqual([await planOf(a.id), await stepsOf(a.id)], [plan, steps]);
    assert.ok(cleaned.includes(checked.candidateRef!), 'nothing needs its holding ref any more');

    // The carried one has its place, its ticket and its authority, on the commit and tree that will land.
    const child = await rowOf(childId);
    assert.deepEqual(
      [child.state, child.baseSha, child.candidateCommitSha, child.candidateTreeSha, child.catchUpFromId, child.catchUpAttempt],
      ['LANDING', carry.toBaseSha, carry.candidateCommitSha, carry.candidateTreeSha, a.id, 1],
    );
    for (const same of ['queuedToLandAt', 'queuedBy', 'gateVerdict', 'gateSummary', 'policyRevision', 'sourceTaskIds', 'sourceCommits', 'serialKey'] as const) {
      assert.deepEqual(child[same], checked[same], same);
    }
    assert.deepEqual([await landing(line), await queued(line)], [[childId], [b.id]]);
    // What it stands on: the tree the checks ran on, and what decided that they still hold.
    assert.deepEqual([child.fastCarried, child.fastCarryFromBaseSha, child.fastCarryProof], [
      true, a.base, { ...carry.proof, verifiedCommitSha: a.commit, verifiedTreeSha: a.tree },
    ]);
    const childPlan = await planOf(childId);
    assert.deepEqual([childPlan.origin, childPlan.candidateCommitSha, childPlan.candidateTreeSha], [
      'FAST_CARRY_ATTESTED', carry.candidateCommitSha, carry.candidateTreeSha,
    ]);
    assert.deepEqual([childPlan.riskLevel, childPlan.rationale, childPlan.staticDiffFindings], [plan.riskLevel, plan.rationale, plan.staticDiffFindings]);
    assert.deepEqual((await stepsOf(childId)).map((step) => [step.name, step.status, step.reusedStepId, step.originalReceiptBaseSha]), [
      ['Unit tests', 'FAST_CARRIED', steps[0]!.id, a.base],
    ]);
    const shown = (await candidates.listLandings({ ownerId, projectId: a.project.projectId, candidateId: childId })).candidates[0]!;
    assert.deepEqual(shown.plan!.steps.map((step) => [step.status, step.reusedStepId]), [['FAST_CARRIED', steps[0]!.id]]);
    assert.equal(shown.fastCarried, true);
    assert.equal(shown.fastCarryFromBaseSha, a.base);
    assert.equal(shown.plan!.origin, 'FAST_CARRY_ATTESTED');

    // The job is the child's now, and says so where its landing is read.
    const job = await jobOf(held.jobId);
    assert.deepEqual([job.landingId, job.sourceSha, job.testedSha, job.testedTreeSha, job.upstreamSha, job.state], [
      child.landingId, carry.candidateCommitSha, carry.candidateCommitSha, carry.candidateTreeSha, carry.toBaseSha, 'RUNNING',
    ]);
    const event = await prisma.projectIntegrationJobEvent.findFirstOrThrow({ where: { jobId: held.jobId, key: `fast-carry:${held.claimGeneration}` } });
    assert.deepEqual([event.phase, event.actorType, event.data], ['REBASE', 'PLATFORM', {
      fromCandidateId: a.id, candidateId: childId, fromBaseSha: a.base, toBaseSha: carry.toBaseSha,
    }]);

    // Its answer was lost, so the runner asks again: it is told the same, and nothing is written twice.
    const once = await recorded(line, held);
    assert.deepEqual(await attest(held, carry), answer);
    assert.deepEqual(await recorded(line, held), once);

    // The task lands once more elsewhere before its candidate does: that is not what the candidate was made of.
    const later = await openSession();
    await prisma.projectIntegrationJob.create({
      data: {
        projectId: a.project.projectId, ownerId, codebaseId: a.project.codebaseId, taskId: a.project.taskId, sessionId: later,
        kind: 'LAND_TASK', state: 'LANDED', serialKey: `${line.repoUrl}#refs/heads/elsewhere`, targetRef: 'refs/heads/elsewhere',
        upstreamRef: 'refs/heads/main', sourceRef: 'refs/heads/orbit/later', landedSha: sha(), testedTreeSha: a.tree, landedTreeSha: a.tree,
        idempotencyKey: `later-${later}`, createdAt: checked.createdAt, finishedAt: new Date((checked.createdAt.getTime() + child.createdAt.getTime()) / 2),
      },
    });

    // J2: the tree that lands is the one the plan names, and the one it was checked on is not it any more.
    const pushing = { claimGeneration: held.claimGeneration, leaseOwner: held.leaseOwner, phase: 'PUSH' as const };
    assert.equal((await receiveIntegrationJobProgress(db, runnerId, held.jobId, pushing, ownerId)).cancelRequested, false);
    await assert.rejects(settle(held, landedBody(checked)), refusedWith('INVALID_RESULT'));
    const { answer: landed } = await settle(held, landedBody(child));
    assert.deepEqual([(await rowOf(childId)).state, (await rowOf(childId)).landedSha], ['LANDED', carry.candidateCommitSha]);
    const { figures } = await prisma.landingHold.findUniqueOrThrow({ where: { id: holdId } });
    const [ran, ...more] = (figures as { rounds: Array<Record<string, unknown>> }).rounds;
    assert.deepEqual([ran!.candidateId, ran!.result, more], [a.id, 'LANDED', []], 'the round it was checked in has landed');
    const [receipt, ...others] = await prisma.sessionMergeReceipt.findMany({ where: { id: { in: landed.receiptIds } } });
    assert.deepEqual([others, receipt!.taskId, receipt!.result, receipt!.targetShaBefore, receipt!.targetShaAfter], [
      [], a.project.taskId, 'MERGED', carry.toBaseSha, carry.candidateCommitSha,
    ]);
    assert.notEqual(receipt!.sessionId, later);
    const { testedTreeSha, landedTreeSha, fastCarry } = receipt!.detail as Record<string, unknown>;
    assert.deepEqual([testedTreeSha, landedTreeSha, fastCarry], [
      carry.candidateTreeSha, carry.candidateTreeSha, { verifiedTreeSha: a.tree, fromBaseSha: a.base },
    ]);

    assert.equal(await reviews(), reviewed, 'no Policy Gate session was opened for any of it');
    assert.equal(child.policySessionId, null);
    assert.deepEqual(await landing(line), [b.id], 'and the line went on');
    await landTheRest(line);
  });

  await t.test('2. moved again, it is checked again: on the original receipts, its first ticket and the approval it had', async () => {
    const line = newLine();
    const project = await makeProject(line, 'ASK_OWNER');
    // Another candidate of the project, given up after its checks, with a receipt newer than any of this one's.
    const other = await ready(line, 'ASK_OWNER', {}, project);
    await cancel(other);
    await prisma.projectLandingPlanStep.updateMany({ where: { candidateId: other.id }, data: { finishedAt: new Date(Date.now() + 60_000) } });
    const a = await ready(line, 'ASK_OWNER', {}, project);
    assert.equal((await pass(a)).candidateState, 'AWAITING_OWNER');
    await approve(a);
    const ticket = (await rowOf(a.id)).queuedToLandAt;
    const held = await claim(a);
    const carry = carryOf(a, held);
    const { candidateId: carriedId, candidateRef } = await attest(held, carry);
    assert.deepEqual([(await rowOf(carriedId)).queuedBy, (await rowOf(carriedId)).queuedToLandAt], ['OWNER', ticket]);

    // Handed out again, the claim is for the carried candidate, which is not carried a second time.
    const silentSince = new Date(Date.now() - 60 * 60_000);
    await prisma.projectIntegrationJob.update({ where: { id: held.jobId }, data: { claimedAt: silentSince, heartbeatAt: silentSince } });
    const again = (await beat(held.leaseOwner)).find((command) => command.jobId === held.jobId);
    assert.ok(again, warnings.join('; '));
    assert.deepEqual(
      [again.candidateId, again.candidateRef, again.candidateCommitSha, again.candidateTreeSha, again.fastCarry],
      [carriedId, candidateRef, carry.candidateCommitSha, carry.candidateTreeSha, undefined],
    );

    const reviewed = await reviews();
    const moved = sha();
    await settle(held, movedBody(moved));
    assert.equal((await rowOf(carriedId)).state, 'SUPERSEDED');
    const next = await childOf(carriedId);
    assert.deepEqual([next.state, next.baseSha, next.queuedToLandAt, next.fastCarried, next.nonCleanCatchUpCount], ['PREPARING', moved, ticket, false, 0]);
    const { candidate: d, policySessionId } = await prepared(a.project, next.id, moved, a.patchDigest);
    assert.equal(await reviews(), reviewed + 1);

    // Its reviewer is shown the receipt that ran before any other, against the base it ran on: the whole way the target
    // has come.
    const [ran] = await stepsOf(a.id);
    const [carried] = await stepsOf(carriedId);
    const { priorReceipts } = await policyGate.buildContextBundle(ownerId, d.id, { baseSha: moved });
    assert.deepEqual(priorReceipts.map((receipt) => [receipt.stepId, receipt.status, receipt.originalReceiptBaseSha, receipt.transitiveDiffRange]), [
      [ran!.id, 'PASSED', a.base, `${a.base}..${moved}`], [(await stepsOf(other.id))[0]!.id, 'PASSED', other.base, null],
    ]);
    // A carry is not a receipt, so nothing can be reused from it, and nobody but the platform can write one.
    await assert.rejects(
      submitPlan(d, policySessionId, { reusedStepId: carried!.id, originalReceiptBaseSha: a.base }), refusedWith('REUSED_STEP_INVALID'),
    );
    await submitPlan(d, policySessionId, { reusedStepId: ran!.id, originalReceiptBaseSha: a.base, status: 'FAST_CARRIED' });
    assert.deepEqual((await stepsOf(d.id)).map((step) => step.status), ['REUSED']);

    // The owner approved this change on the first candidate; the carry took that approval's job with it.
    assert.equal((await pass(d)).candidateState, 'LANDING');
    assert.equal((await rowOf(d.id)).queuedBy, 'INHERITED_OWNER_APPROVAL');
    await landTheRest(line);
  });

  await t.test('3. what may not be carried is offered nothing and refused, and a refusal writes nothing', async () => {
    const line = newLine();
    const a = await ready(line);
    await pass(a);
    const held = await claim(a);
    const carry = carryOf(a, held);
    const refuses = async (body: LandingFastCarryAttestRequest, code: string, why: string, as?: { runnerId: string; ownerId: string }) => {
      const before = await recorded(line, held);
      await assert.rejects(attest(held, body, as), refusedWith(code), why);
      assert.deepEqual(await recorded(line, held), before, why);
    };
    await refuses({ ...carry, claimGeneration: '99' }, 'STALE_CLAIM', 'another claim');
    await refuses({ ...carry, leaseOwner: 'somebody else' }, 'STALE_CLAIM', 'another process');
    await refuses(carry, 'STALE_CLAIM', 'another runner', { runnerId: randomUUID(), ownerId });
    await refuses(carry, 'NOT_FOUND', 'another account', { runnerId, ownerId: randomUUID() });
    await refuses({ ...carry, candidateTreeSha: 'HEAD' }, 'INVALID_FAST_CARRY', 'no tree');
    for (const field of ['fromBaseSha', 'fromCandidateCommitSha', 'fromCandidateTreeSha'] as const) {
      await refuses({ ...carry, [field]: sha() }, 'FAST_CARRY_REFUSED', `another ${field} than the claim was given`);
    }
    // What let it land has to hold still, as it would for the next one in the queue.
    const policy = (policyRevision: number) => prisma.projectLandingPolicy.update({
      where: { projectId: a.project.projectId }, data: { policyRevision },
    });
    await policy(2);
    await refuses(carry, 'FAST_CARRY_REFUSED', 'its policy has changed');
    await policy(1);
    // The database holds the three facts together, whoever writes them.
    await assert.rejects(prisma.projectLandingCandidate.update({ where: { id: a.id }, data: { fastCarried: true } }), /fast_carry_chk/);

    // Once carried, never again.
    const { candidateId } = await attest(held, carry);
    const onward = { ...carryOf({ ...a, base: carry.toBaseSha, commit: carry.candidateCommitSha, tree: carry.candidateTreeSha }, held) };
    await refuses(onward, 'FAST_CARRY_REFUSED', 'it was carried once already');
    await refuses({ ...carry, candidateTreeSha: sha() }, 'FAST_CARRY_REFUSED', 'the commit that is recorded, with another tree');
    await settle(held, landedBody(await rowOf(candidateId)));
    await refuses(carry, 'ALREADY_FINAL', 'the job is over');

    const neverOffered: Array<[string, Judged, string[]?]> = [
      ['a runner that cannot', await ready(line), OLDER_RUNNER],
      ['its reviewer says every move matters', await ready(line, 'AUTOMATIC', { scopeWidenedToAll: true })],
      ['somebody tried to steer its reviewer', await ready(line)],
    ];
    for (const [why, c, capabilities] of neverOffered) {
      await pass(c);
      if (why.includes('steer')) await prisma.projectLandingCandidate.update({ where: { id: c.id }, data: { needsOwnerReason: 'PROMPT_INJECTION' } });
      const command = await claim(c, capabilities);
      assert.equal(command.fastCarry, undefined, why);
      if (!capabilities) {
        await assert.rejects(attest(command, carryOf(c, command)), refusedWith('FAST_CARRY_REFUSED'), why);
        assert.equal(await prisma.projectLandingCandidate.count({ where: { catchUpFromId: c.id } }), 0);
      }
      await settle(command, landedBody(await rowOf(c.id)));
    }
  });

  await t.test('4. a move that matters gives the line up at once, and the catch-up keeps the ticket', async () => {
    const line = newLine();
    const [a, b] = [await ready(line), await ready(line)];
    for (const one of [a, b]) await pass(one);
    const [ticket, reviewed] = [(await rowOf(a.id)).queuedToLandAt, await reviews()];
    const held = await claim(a);
    assert.ok(held.fastCarry);
    const moved = sha();
    const why = { fastCarryRefusal: 'FAST_CARRY_SCOPE_OVERLAP', fastCarryDetail: 'web depends on both orbitkit and web' };
    await settle(held, movedBody(moved, why));

    assert.equal((await rowOf(a.id)).state, 'SUPERSEDED');
    const child = await childOf(a.id);
    assert.deepEqual([child.state, child.baseSha, child.queuedToLandAt, child.fastCarried], ['PREPARING', moved, ticket, false]);
    assert.deepEqual(await landing(line), [b.id], 'the next one does not wait for it');
    const { errorCode, errorDetail } = await jobOf(held.jobId);
    assert.equal(errorCode, 'TARGET_MOVED');
    assert.deepEqual({ ...errorDetail as object, ...why }, errorDetail, 'why it was not carried stays on the job');
    await prepared(a.project, child.id, moved);
    assert.equal(await reviews(), reviewed + 1, 'the Policy Gate looks at it again');
    await landTheRest(line);
  });

  await t.test('5. it takes the candidate before its job, as a cancel does, so whichever came first is what counts', async () => {
    for (const cancelled of [false, true]) {
      const line = newLine();
      const a = await ready(line);
      await pass(a);
      const held = await claim(a);
      const carry = carryOf(a, held);

      await side.query('BEGIN');
      await side.query('SELECT 1 FROM project_landing_candidate WHERE id = $1 FOR UPDATE', [a.id]);
      const asked = Promise.allSettled([attest(held, carry), attest(held, carry)]);
      const waiting = async () => (await side.query(
        `SELECT 1 FROM pg_stat_activity WHERE datname = current_database() AND wait_event_type = 'Lock'`,
      )).rowCount;
      for (let i = 0; i < 500 && await waiting() !== 2; i += 1) await sleep(20);
      // A cancel goes on to the job next. Neither copy may be holding that while it waits.
      await side.query('SELECT 1 FROM project_integration_job WHERE id = $1 FOR UPDATE NOWAIT', [held.jobId]);
      if (cancelled) await side.query(`UPDATE project_landing_candidate SET state = 'CANCELLED', settled_at = now() WHERE id = $1`, [a.id]);
      await side.query('COMMIT');

      const answers = await asked;
      const children = await prisma.projectLandingCandidate.findMany({ where: { catchUpFromId: a.id } });
      if (cancelled) {
        assert.deepEqual(children, []);
        for (const answer of answers) assert.ok(answer.status === 'rejected' && refusedWith('FAST_CARRY_REFUSED')(answer.reason));
        await settle(held, { state: 'CANCELLED', phase: 'REBASE' });
      } else {
        assert.equal(children.length, 1);
        const same = { status: 'fulfilled', value: { candidateId: children[0]!.id, candidateRef: children[0]!.candidateRef } };
        assert.deepEqual(answers, [same, same]);
        await settle(held, landedBody(children[0]!));
      }
      assert.deepEqual(await landing(line), []);
    }
  });

  await t.test('6. a cancel that names the checked candidate stops the carried one, until its push is reported', async () => {
    const line = newLine();
    for (const pushing of [false, true]) {
      const a = await ready(line);
      await pass(a);
      const held = await claim(a);
      const { candidateId } = await attest(held, carryOf(a, held));
      const reportPush = () => receiveIntegrationJobProgress(
        db, runnerId, held.jobId, { claimGeneration: held.claimGeneration, leaseOwner: held.leaseOwner, phase: 'PUSH' }, ownerId,
      );
      if (pushing) {
        await reportPush();
        await assert.rejects(cancel(a), refusedWith('CANDIDATE_PAST_PUSH_BOUNDARY'));
        await settle(held, landedBody(await rowOf(candidateId)));
        assert.equal((await rowOf(candidateId)).state, 'LANDED');
        const late = await cancel(a);
        assert.deepEqual([late.candidateId, late.state, late.alreadyTerminal], [a.id, 'SUPERSEDED', true]);
      } else {
        const outcome = await cancel(a);
        assert.deepEqual([outcome.candidateId, outcome.state, outcome.alreadyTerminal, outcome.cancelRequestedRunningJobIds], [
          candidateId, 'CANCELLED', false, [held.jobId],
        ]);
        assert.equal((await reportPush()).cancelRequested, true, 'the runner is told before it pushes');
        await settle(held, { state: 'CANCELLED', phase: 'PUSH' });
        assert.deepEqual([(await rowOf(a.id)).state, (await rowOf(candidateId)).state], ['SUPERSEDED', 'CANCELLED']);
      }
    }
  });

  await t.test('7. by pull request, it is the carried candidate that GitHub merges', async () => {
    const line = newLine();
    const [a, b] = [await ready(line), await ready(line)];
    for (const one of [a, b]) await pass(one);
    const held = await claim(a);
    const carry = carryOf(a, held);
    const { candidateId } = await attest(held, carry);
    const pushed = {
      upstreamSha: carry.toBaseSha, targetShaBefore: carry.toBaseSha, testedSha: carry.candidateCommitSha, testedTreeSha: carry.candidateTreeSha,
    };
    await settle(held, { ...pushed, state: 'PULL_REQUEST', phase: 'PUSH', landingRefSha: carry.candidateCommitSha });
    const waiting = await rowOf(candidateId);
    assert.equal(waiting.state, 'PULL_REQUEST');
    assert.deepEqual(await landing(line), [b.id], 'the next one lands while GitHub decides');
    // Its branch is the one the runner was handed before the carry, and pushed to after it.
    const opened = await prisma.githubPullRequest.findUniqueOrThrow({ where: { id: waiting.pullRequestId! } });
    assert.deepEqual([opened.landingId, opened.headRef, opened.headSha, opened.baseSha, opened.testedTreeSha], [
      waiting.landingId, held.landingRef, carry.candidateCommitSha, carry.toBaseSha, carry.candidateTreeSha,
    ]);

    await prisma.githubPullRequest.update({
      where: { id: opened.id }, data: { state: 'OPEN', number: 42, url: 'https://github.com/acme/fast-carry/pull/42' },
    });
    const merged = sha();
    const { answer } = await settle(held, {
      ...pushed, state: 'LANDED', phase: 'VERIFY', landedSha: merged, landedTreeSha: carry.candidateTreeSha,
    }, opened.id);
    assert.deepEqual([(await rowOf(candidateId)).state, (await rowOf(candidateId)).landedSha], ['LANDED', merged]);
    const receipt = await prisma.sessionMergeReceipt.findUniqueOrThrow({ where: { id: answer.receiptIds![0]! } });
    const { landedTreeSha, fastCarry } = receipt.detail as Record<string, unknown>;
    assert.deepEqual([receipt.targetShaAfter, landedTreeSha, fastCarry], [
      merged, carry.candidateTreeSha, { verifiedTreeSha: a.tree, fromBaseSha: a.base },
    ]);
    await landTheRest(line);
    assert.deepEqual(warnings, []);
  });
});
