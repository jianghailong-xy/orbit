/**
 * Routing by completeness (docs/landing-agent-first-design.md §2.2 R1-R4, §3.3, §3.5, §3.6, §9.2;
 * task 35E0PSDVcXlYQCzTCFb5z). Every case runs the real services against PostgreSQL:
 *
 *   1. recordVerdict, for every reason and none, complete and incomplete: an incomplete NEEDS_OWNER
 *      (OWNER_JUDGMENT or none) becomes FAILED / VERIFICATION_INCOMPLETE with a landing-fix item and no
 *      owner card; PROMPT_INJECTION reaches the owner with Decline and, when incomplete, "let agents
 *      continue" and no Merge; a complete one is coordinator-first, and a missing reason reads as
 *      OWNER_JUDGMENT; a plan owner note still sends a complete one to the owner. A PASS under ASK_OWNER
 *      reaches the owner only when landable: unfinished steps are refused, a moved or unconfirmed policy
 *      goes to agents (R1).
 *   2. surfaceOwnerReviewsDue escalates only a landable candidate; one that is not goes to agents.
 *   3. landingApprovalBindingFor refuses a candidate that is not landable (LANDING_CANDIDATE_NOT_LANDABLE).
 *   4. The clear-injection door: owner only, exactly the clearInjection condition, AWAITING_OWNER -> FAILED.
 *   5. A policy revision change re-gates waiting candidates in the same transaction.
 *   6. An owner Merge while J1 is busy is queued (QUEUED_TO_LAND), not refused, and lands when the line
 *      frees; so is a Policy Gate PASS that needs no owner press (AUTOMATIC, or inherited owner approval). A
 *      queued PASS lands only while its tree, steps, policy revision and authority still match, and is never
 *      the owner's to act on. Only the owner's own press lands as an owner approval, and the DTO tells the two
 *      apart. The order of the queue is landing-queue.pg.spec.ts's.
 *   7. The deploy-time reconcile pass is idempotent.
 *   8. A recorded verdict ends its POLICY_GATE session once, through the real SessionsService.end and only after the
 *      candidate moved, and changes nothing about where the candidate goes; a refused verdict and a gate that is still
 *      PLANNING, VERIFYING or JUDGING end nothing, and endSettledGateSessions ends what the verdict's own end missed.
 *
 *   bash scripts/run-pg-spec.sh src/apiserver/src/projects/landing-candidate-routing.pg.spec.ts
 */
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';

import {
  CreatorType,
  ProjectStatus,
  RunnerStatus,
  SessionDispatchOrigin,
  TaskCompletionCriterion,
  type Prisma,
  type PrismaClient,
} from '@prisma/client';
import { AgentProvider } from '@orbit/shared';
import { Client } from 'pg';

import { hashPassword } from '../common/crypto.util';
import { prismaClientFor } from '../prisma/prisma-client';
import type { PrismaService } from '../prisma/prisma.service';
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
import { LandingCandidateCoordinatorProducer } from './landing-candidate-coordinator.producer';
import { LandingCandidateService } from './landing-candidate.service';
import { settleRegatedLandings, VERIFICATION_INCOMPLETE_TITLE } from './landing-owner-reach';
import { needsOwnerItemDedupeKey } from './landing-owner-review';
import { readOwnerDecisionSignals, readOwnerItemSessionIds } from './owner-decision-signal';
import { readProjectListAttention } from './project-list-attention';
import { ensureLandingSession } from './landing-session';
import { LandingVerifierService } from './landing-verifier.service';
import { PolicyGateService } from './policy-gate.service';
import { updateProjectLandingPolicy } from './project-landing-policy';
import { taskHoldingRef } from './project-integration-job';
import { readProjectListBindings } from './project-integration-line';
import { ProjectOpenItemService } from './project-open-item.service';

const URL = process.env.COORDINATOR_PG_URL;
const skip = !URL;
const SHA = (ch: string) => ch.repeat(40);
const RUN = randomUUID().slice(0, 8);
const ESCALATION_SECONDS = 600;
const GATE_SUMMARY = 'That gofmt failure was a false red from my own plan, not a defect in the candidate.';

interface RecordedTurn { sessionId: string; clientTurnId: string; content: string }

/**
 * The conversation carrier, recorded. `createTurn` runs the caller's `participateSendTransaction` hook
 * inside a real transaction, as the real one does, so wake and item deliveries bind exactly as in
 * production; the words are kept for the assertions.
 */
function recordingSessions(prisma: PrismaClient, turns: RecordedTurn[], runnerId: string, workspaceId: string) {
  return {
    async createTurn(
      _ownerId: string,
      sessionId: string,
      body: { clientTurnId: string; content: string },
      opts?: { participateSendTransaction?: (tx: Prisma.TransactionClient) => Promise<unknown> },
    ) {
      const replay = turns.find((turn) => turn.sessionId === sessionId && turn.clientTurnId === body.clientTurnId);
      if (!replay) {
        if (opts?.participateSendTransaction) {
          await prisma.$transaction(async (tx) => { await opts.participateSendTransaction!(tx); });
        }
        turns.push({ sessionId, clientTurnId: body.clientTurnId, content: body.content });
      }
      return { id: randomUUID(), clientTurnId: body.clientTurnId };
    },
    async resume(_ownerId: string, sessionId: string, body: { clientTurnId: string; content: string }) {
      if (!turns.some((turn) => turn.sessionId === sessionId && turn.clientTurnId === body.clientTurnId)) {
        turns.push({ sessionId, clientTurnId: body.clientTurnId, content: body.content });
      }
      return { id: randomUUID(), clientTurnId: body.clientTurnId };
    },
    async create(owner: string, dto: { prompt: string; title?: string }, opts?: { id?: string; openedBy?: string }) {
      return prisma.session.create({
        data: {
          id: opts?.id ?? randomUUID(),
          ownerId: owner,
          creatorId: owner,
          workspaceId,
          assignedRunnerId: runnerId,
          title: dto.title ?? 'Stub',
          prompt: dto.prompt,
          provider: AgentProvider.CLAUDE,
          engine: AgentProvider.CLAUDE,
          model: 'claude-opus-5-5',
          dispatchOrigin: SessionDispatchOrigin.PROJECT_COORDINATOR,
          openedBy: opts?.openedBy ?? 'POLICY_GATE',
        },
        select: { id: true },
      });
    },
    async receiveBlockedReasonFor() { return null; },
    async interrupt() { return { interrupted: true }; },
  } as unknown as SessionsService;
}

async function rejectsWithCode(promise: Promise<unknown>, code: string): Promise<void> {
  await assert.rejects(promise, (error: unknown) => {
    const body = (error as { getResponse?: () => unknown }).getResponse?.() as { code?: string } | undefined;
    assert.equal(body?.code, code, `expected ${code}, got ${JSON.stringify(body)}`);
    return true;
  });
}

test('Landing routing by completeness: R1-R4, clear-injection, J1 queue, reconcile', {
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

  const ownerId = randomUUID();
  await prisma.user.create({
    data: { id: ownerId, email: `rt-owner-${RUN}@test.invalid`, name: 'RT Owner', passwordHash: hashPassword('pw') },
  });
  const runnerId = randomUUID();
  await prisma.runner.create({
    data: {
      id: runnerId,
      ownerId,
      name: `rt-runner-${RUN}`,
      tokenHash: SHA('9').slice(0, 64),
      status: RunnerStatus.ONLINE,
      capabilities: ['integration-job/v1', 'integration-progress/v2'],
      capabilitiesReportedAt: new Date(),
      lastHeartbeatAt: new Date(),
    },
  });
  const repoUrl = `https://github.com/acme/rt-landing-${RUN}`;
  const workspaceId = randomUUID();
  await prisma.workspace.create({
    data: {
      id: workspaceId, ownerId, runnerId, name: `rt-ws-${RUN}`, workDir: `/tmp/rt-${RUN}`, repoUrl, enabled: true,
    },
  });
  await reconcileMachineFromWorkspace(prisma, workspaceId);

  const turns: RecordedTurn[] = [];
  const sessions = recordingSessions(prisma, turns, runnerId, workspaceId);
  const wakes = new CoordinatorWakeService(db);
  const convergence = new CoordinatorConvergenceService(db);
  const deliveries = new CoordinatorDeliveryService(db, wakes, sessions);
  const declinedProducer = new LandingCandidateCoordinatorProducer(db, convergence, deliveries);
  const openItems = new ProjectOpenItemService(db, sessions);
  const verifiers = new LandingVerifierService(db, sessions);
  const policyGate = new PolicyGateService(db, verifiers, sessions, openItems);
  /** The candidates the owner was told are waiting for them. */
  const notified: string[] = [];
  const push = {
    async notifyLandingCandidateAwaitingOwner(candidateId: string) { notified.push(candidateId); },
    scheduleBadgeSync() {},
  } as unknown as PushService;
  const candidates = new LandingCandidateService(
    db, policyGate, verifiers, sessions, openItems,
    undefined, undefined, push, undefined, undefined,
    declinedProducer,
  );

  let episode = 1;

  async function makeSession(title: string, openedBy: string | null, taskId?: string): Promise<string> {
    const id = randomUUID();
    await prisma.session.create({
      data: {
        id,
        ownerId,
        creatorId: ownerId,
        workspaceId,
        assignedRunnerId: runnerId,
        title,
        prompt: title,
        provider: AgentProvider.CLAUDE,
        engine: AgentProvider.CLAUDE,
        model: 'claude-opus-5-5',
        dispatchOrigin: openedBy ? SessionDispatchOrigin.USER : SessionDispatchOrigin.PROJECT_COORDINATOR,
        ...(openedBy ? { openedBy } : {}),
        ...(taskId ? { taskId } : {}),
      },
    });
    return id;
  }

  /** One project with a standing coordinator, a sealed policy and two staged DONE tasks. */
  async function makeProject(label: string, authority: 'ASK_OWNER' | 'AUTOMATIC' = 'ASK_OWNER') {
    const coordinatorSessionId = await makeSession(`${label} coordinator`, 'COORDINATOR');
    const projectId = randomUUID();
    await prisma.project.create({
      data: {
        id: projectId,
        ownerId,
        title: `RT ${label}`,
        status: ProjectStatus.OPEN,
        coordinatorSessionId,
        coordinatorWorkspaceId: workspaceId,
        exceptionEscalationSeconds: ESCALATION_SECONDS,
      },
    });
    const codebaseId = randomUUID();
    await prisma.projectCodebase.create({
      data: {
        id: codebaseId,
        projectId,
        ownerId,
        slot: 'primary',
        canonicalRepoUrl: `${repoUrl}-${label}`,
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
        projectId,
        ownerId,
        policyText: 'Run the stages; the owner approves landing to main.',
        authority,
        policyRevision: 1,
        confirmedAt: new Date(),
        confirmedByUserId: ownerId,
        hardGuardrails: [],
      },
    });
    const tasks: Array<{ id: string; sha: string }> = [];
    for (const [index, ch] of ['1', '2'].entries()) {
      const id = randomUUID();
      const sha = SHA(ch);
      await prisma.task.create({
        data: {
          id,
          ownerId,
          creatorType: CreatorType.USER,
          creatorId: ownerId,
          projectId,
          title: `${label} task ${index + 1}`,
          acceptanceCriteria: 'Passes',
          completionCriterion: TaskCompletionCriterion.EXECUTABLE,
          acceptanceCommand: 'true',
          acceptanceExpectedExitCode: 0,
          status: 'DONE',
          deliveredSha: sha,
          deliveredBaseSha: SHA('a'),
          deliveredBranch: `orbit/task-${label}-${index}`,
        },
      });
      // Staged check-free onto its holding ref, as STAGE_TASK leaves it (agent-first-landing §5.2).
      await prisma.projectIntegrationJob.create({
        data: {
          projectId,
          ownerId,
          codebaseId,
          taskId: id,
          kind: 'STAGE_TASK',
          generation: 1,
          serialKey: `stage:${id}`,
          targetRef: taskHoldingRef(id),
          upstreamRef: 'refs/heads/main',
          sourceRef: `refs/heads/orbit/task-${label}-${index}`,
          sourceSha: sha,
          landedSha: sha,
          testedTreeSha: SHA(String.fromCharCode(ch.charCodeAt(0) + 4)),
          landedTreeSha: SHA(String.fromCharCode(ch.charCodeAt(0) + 4)),
          state: 'LANDED',
          idempotencyKey: `ij:v1:STAGE_TASK:${id}:1`,
        },
      });
      tasks.push({ id, sha });
    }
    return { projectId, codebaseId, coordinatorSessionId, tasks, serialKey: `${repoUrl}-${label}#refs/heads/main` };
  }

  type Fixture = Awaited<ReturnType<typeof makeProject>>;

  interface StepSeed { name: string; kind?: 'SHELL' | 'AGENT_CHECK'; status: string; stageIndex?: number }
  /** Every check done: a passed build and the reviewer's own question. */
  const COMPLETE: StepSeed[] = [
    { name: 'go build', status: 'PASSED', stageIndex: 0 },
    { name: 'stage-4-evidence', kind: 'AGENT_CHECK', status: 'NEEDS_OWNER', stageIndex: 1 },
  ];
  /** 4fa1906's shape: a red in stage 0 skipped the stage after it. */
  const INCOMPLETE: StepSeed[] = [
    { name: 'gofmt clean on modified Go files', status: 'FAILED', stageIndex: 0 },
    { name: 'go build', status: 'PASSED', stageIndex: 0 },
    { name: 'runner-go tests', status: 'SKIPPED_UPSTREAM_FAIL', stageIndex: 1 },
  ];

  /** A candidate over both staged tasks, at `state`, with the given plan. */
  async function seedCandidate(p: Fixture, opts: {
    state: string;
    steps: StepSeed[];
    gateVerdict?: string | null;
    needsOwnerReason?: string | null;
    policySessionId?: string | null;
    ownerReviewHolder?: string | null;
    ownerReviewEscalateAt?: Date | null;
    requiresOwnerNote?: string | null;
    policyRevision?: number;
    serialKey?: string;
    candidatePatchDigest?: string | null;
  }) {
    const candidateId = randomUUID();
    const landingId = randomUUID();
    const treeSha = SHA('d');
    await prisma.projectLanding.create({
      data: {
        id: landingId, ownerId, projectId: p.projectId, codebaseId: p.codebaseId,
        subject: 'CANDIDATE', episode: episode++, sessionId: randomUUID(),
      },
    });
    await ensureLandingSession(db, landingId);
    await prisma.projectLandingCandidate.create({
      data: {
        id: candidateId,
        projectId: p.projectId,
        codebaseId: p.codebaseId,
        ownerId,
        landingId,
        serialKey: opts.serialKey ?? p.serialKey,
        policyRevision: opts.policyRevision ?? 1,
        upstreamRef: 'refs/heads/main',
        sourceTaskIds: p.tasks.map((task) => task.id),
        sourceCommits: p.tasks.map((task) => ({ taskId: task.id, sha: task.sha, ref: taskHoldingRef(task.id) })),
        baseSha: SHA('a'),
        candidateCommitSha: SHA('c'),
        candidateTreeSha: treeSha,
        candidateRef: `refs/heads/orbit/candidate/${candidateId}`,
        candidatePatchDigest: opts.candidatePatchDigest ?? null,
        state: opts.state,
        policySessionId: opts.policySessionId ?? null,
        gateVerdict: opts.gateVerdict ?? null,
        gateSummary: opts.gateVerdict ? GATE_SUMMARY : null,
        needsOwnerReason: opts.needsOwnerReason ?? null,
        ownerReviewHolder: opts.ownerReviewHolder ?? null,
        ownerReviewEscalateAt: opts.ownerReviewEscalateAt ?? null,
      },
    });
    // PREPARE_CANDIDATE, as the candidate was prepared: a re-gate prepares its replacement on the same host.
    await prisma.projectIntegrationJob.create({
      data: {
        projectId: p.projectId, ownerId, codebaseId: p.codebaseId, kind: 'PREPARE_CANDIDATE', generation: 1,
        sessionId: p.coordinatorSessionId, landingId, serialKey: `candidate:${candidateId}:prepare`,
        targetRef: `refs/heads/orbit/candidate/${candidateId}`, upstreamRef: 'refs/heads/main',
        sourceRef: `refs/heads/orbit/candidate/${candidateId}`, state: 'READY',
        idempotencyKey: `ij:v1:PREPARE_CANDIDATE:${candidateId}:1`,
      },
    });
    const plan = await prisma.projectLandingPlan.create({
      data: {
        candidateId, ownerId, candidateCommitSha: SHA('c'), candidateTreeSha: treeSha, riskLevel: 'HIGH',
        rationale: 'Runner classifier change', staticDiffFindings: [], wikiSourcesUsed: [], explicitlySkipped: [],
        requiresOwnerNote: opts.requiresOwnerNote ?? null,
      },
    });
    for (const step of opts.steps) {
      const kind = step.kind ?? 'SHELL';
      await prisma.projectLandingPlanStep.create({
        data: {
          planId: plan.id, candidateId, ownerId, stageIndex: step.stageIndex ?? 0, kind, name: step.name,
          why: step.name, spec: kind === 'SHELL' ? { command: 'true' } : { goal: step.name },
          status: step.status, summary: `${step.name}: ${step.status}`,
          exitCode: step.status === 'FAILED' && kind === 'SHELL' ? 1 : step.status === 'PASSED' && kind === 'SHELL' ? 0 : null,
          finishedAt: ['PENDING', 'RUNNING'].includes(step.status) ? null : new Date(),
        },
      });
    }
    return { candidateId, landingId, treeSha };
  }

  async function judgingCandidate(p: Fixture, steps: StepSeed[], requiresOwnerNote: string | null = null, candidatePatchDigest: string | null = null) {
    const policySessionId = await makeSession('policy gate', 'POLICY_GATE');
    const seeded = await seedCandidate(p, { state: 'JUDGING', policySessionId, steps, requiresOwnerNote, candidatePatchDigest });
    return { ...seeded, policySessionId };
  }

  async function recordNeedsOwner(p: Fixture, c: { candidateId: string; policySessionId: string }, reason?: string) {
    return policyGate.recordVerdict({
      ownerId,
      projectId: p.projectId,
      candidateId: c.candidateId,
      actingSessionId: c.policySessionId,
      rawVerdict: { verdict: 'NEEDS_OWNER', summary: GATE_SUMMARY, ...(reason ? { needsOwnerReason: reason } : {}) },
    });
  }

  const turnsTo = (sessionId: string) => turns.filter((turn) => turn.sessionId === sessionId);
  const rowOf = (candidateId: string) => prisma.projectLandingCandidate.findUniqueOrThrow({ where: { id: candidateId } });
  const ownerApprovalCards = async (projectId: string, candidateId: string) =>
    (await openItems.list(ownerId, projectId)).needsYou
      .filter((card) => card.kind === 'PROMOTION_APPROVAL' && card.landingCandidateId === candidateId);
  const dtoOf = async (projectId: string, candidateId: string) => {
    const dto = (await candidates.listLandings({ ownerId, projectId })).candidates.find((c) => c.id === candidateId);
    assert.ok(dto, `candidate ${candidateId} is listed`);
    return dto;
  };
  const fixItemsOf = (projectId: string, candidateId: string) => prisma.projectOpenItem.findMany({
    where: { projectId, dedupeKey: `IE:candidate:${candidateId}:VERIFICATION_INCOMPLETE` },
  });

  /** R2's outcome, asserted in one place: FAILED / VERIFICATION_INCOMPLETE, one fix item, nothing for the owner. */
  async function assertWentToAgents(p: Fixture, candidateId: string, landingId: string) {
    const row = await rowOf(candidateId);
    assert.equal(row.state, 'FAILED');
    assert.equal(row.failureCode, 'VERIFICATION_INCOMPLETE');
    assert.ok(row.settledAt, 'settled');
    const items = await fixItemsOf(p.projectId, candidateId);
    assert.equal(items.length, 1, 'one landing-fix item');
    assert.equal(items[0]!.assignee, 'COORDINATOR', 'two source tasks and no attribution: the coordinator fixes it');
    assert.equal(items[0]!.state, 'OPEN');
    assert.equal(items[0]!.title, VERIFICATION_INCOMPLETE_TITLE);
    assert.equal((items[0]!.payload as { failureCode?: string }).failureCode, 'VERIFICATION_INCOMPLETE');
    assert.deepEqual(await ownerApprovalCards(p.projectId, candidateId), [], 'no owner card');
    const landing = await prisma.projectLanding.findUniqueOrThrow({ where: { id: landingId } });
    assert.ok(landing.settledAt, 'the landing settles');
    return { row, item: items[0]! };
  }

  // ── 1. recordVerdict routing ───────────────────────────────────────────────────────────────────
  await t.test('1a. an incomplete NEEDS_OWNER with OWNER_JUDGMENT or no reason becomes FAILED / VERIFICATION_INCOMPLETE on the landing-fix path', async () => {
    for (const reason of ['OWNER_JUDGMENT', undefined]) {
      const p = await makeProject(`incomplete-${reason ?? 'none'}`);
      const c = await judgingCandidate(p, INCOMPLETE);
      const result = await recordNeedsOwner(p, c, reason);
      assert.equal(result.candidateState, 'FAILED', `${reason ?? 'none'}: never the owner`);
      assert.equal(result.routedTo, 'COORDINATOR');
      assert.ok(result.openItemId);
      assert.equal(result.reasonDefaulted, reason === undefined ? true : undefined);
      const { row, item } = await assertWentToAgents(p, c.candidateId, c.landingId);
      assert.equal(item.id, result.openItemId);
      assert.equal(row.gateVerdict, 'NEEDS_OWNER');
      assert.equal(row.needsOwnerReason, 'OWNER_JUDGMENT', 'a missing reason reads as OWNER_JUDGMENT');
      assert.equal(row.ownerReviewHolder, null, 'nobody holds it for the owner');
      assert.equal(await prisma.projectOpenItem.count({ where: { projectId: p.projectId, dedupeKey: needsOwnerItemDedupeKey(c.candidateId) } }), 0,
        'no coordinator NEEDS_OWNER item: it is a fix, not a question');
      const told = turnsTo(p.coordinatorSessionId);
      assert.equal(told.length, 1, 'the coordinator is handed the fix');
      assert.match(told[0]!.content, /VERIFICATION_INCOMPLETE/);
      assert.match(told[0]!.content, /The owner was not asked/);
      assert.match(told[0]!.content, /runner-go tests: SKIPPED_UPSTREAM_FAIL/);
      assert.match(told[0]!.content, /while 2 check\(s\) had not finished/);
      assert.ok(told[0]!.content.includes('gofmt clean on modified Go files (FAILED)'));
      assert.ok(told[0]!.content.includes('runner-go tests (SKIPPED_UPSTREAM_FAIL)'));
    }
  });

  await t.test('1b. an incomplete PROMPT_INJECTION reaches the owner with Decline and "let agents continue", and no Merge', async () => {
    const p = await makeProject('incomplete-injection');
    const c = await judgingCandidate(p, INCOMPLETE);
    const result = await recordNeedsOwner(p, c, 'PROMPT_INJECTION');
    assert.equal(result.candidateState, 'AWAITING_OWNER');
    assert.equal(result.routedTo, 'OWNER');
    const row = await rowOf(c.candidateId);
    assert.equal(row.ownerReviewHolder, 'OWNER');
    assert.equal(row.needsOwnerReason, 'PROMPT_INJECTION');
    const dto = await dtoOf(p.projectId, c.candidateId);
    assert.equal(dto.verification, 'INCOMPLETE');
    assert.deepEqual(dto.ownerActions, { merge: false, decline: true, clearInjection: true });
    assert.equal((await ownerApprovalCards(p.projectId, c.candidateId)).length, 1, 'the owner sees it');
    assert.equal(turnsTo(p.coordinatorSessionId).length, 0, 'the coordinator never sees injected content');
  });

  await t.test('1c. a complete NEEDS_OWNER: injection to the owner with Merge, OWNER_JUDGMENT and no reason coordinator-first, an owner note to the owner', async () => {
    const injected = await makeProject('complete-injection');
    const ic = await judgingCandidate(injected, COMPLETE);
    const ir = await recordNeedsOwner(injected, ic, 'PROMPT_INJECTION');
    assert.equal(ir.routedTo, 'OWNER');
    assert.deepEqual((await dtoOf(injected.projectId, ic.candidateId)).ownerActions,
      { merge: true, decline: true, clearInjection: false });

    for (const reason of ['OWNER_JUDGMENT', undefined]) {
      const p = await makeProject(`complete-${reason ?? 'none'}`);
      const c = await judgingCandidate(p, COMPLETE);
      const result = await recordNeedsOwner(p, c, reason);
      assert.equal(result.candidateState, 'AWAITING_OWNER');
      assert.equal(result.routedTo, 'COORDINATOR', `${reason ?? 'none'}: coordinator first`);
      const row = await rowOf(c.candidateId);
      assert.equal(row.ownerReviewHolder, 'COORDINATOR');
      assert.equal(row.needsOwnerReason, 'OWNER_JUDGMENT');
      assert.equal(result.reasonDefaulted, reason === undefined ? true : undefined);
      assert.deepEqual(await ownerApprovalCards(p.projectId, c.candidateId), []);
      assert.equal((await dtoOf(p.projectId, c.candidateId)).ownerActions?.merge, true, 'complete: Merge works');
    }

    const noted = await makeProject('complete-owner-note');
    const nc = await judgingCandidate(noted, COMPLETE, 'This widens what runs without a card.');
    const nr = await recordNeedsOwner(noted, nc, 'OWNER_JUDGMENT');
    assert.equal(nr.routedTo, 'OWNER', 'the plan asked for the owner');
    assert.equal((await dtoOf(noted.projectId, nc.candidateId)).ownerActions?.merge, true);

    // The same owner note on an incomplete candidate does not reach the owner (4fa1906's path).
    const noteIncomplete = await makeProject('incomplete-owner-note');
    const ni = await judgingCandidate(noteIncomplete, INCOMPLETE, 'This widens what runs without a card.');
    const nir = await recordNeedsOwner(noteIncomplete, ni, 'OWNER_JUDGMENT');
    assert.equal(nir.candidateState, 'FAILED');
    await assertWentToAgents(noteIncomplete, ni.candidateId, ni.landingId);
  });

  await t.test('1d. a PASS under ASK_OWNER reaches the owner only when landable: unfinished steps are refused, a moved or unconfirmed policy goes to agents', async () => {
    const recordPass = (p: Fixture, c: { candidateId: string; policySessionId: string }) => policyGate.recordVerdict({
      ownerId, projectId: p.projectId, candidateId: c.candidateId, actingSessionId: c.policySessionId,
      rawVerdict: { verdict: 'PASS', summary: 'Every check passed.' },
    });
    const PASSED: StepSeed[] = [{ name: 'go build', status: 'PASSED' }, { name: 'gofmt on changed lines', status: 'PREEXISTING' }];

    // Landable: the owner's approval card, with Merge.
    const ok = await makeProject('pass-landable');
    const okc = await judgingCandidate(ok, PASSED);
    const okr = await recordPass(ok, okc);
    assert.equal(okr.candidateState, 'AWAITING_OWNER');
    assert.equal((await dtoOf(ok.projectId, okc.candidateId)).ownerActions?.merge, true);
    assert.equal((await ownerApprovalCards(ok.projectId, okc.candidateId)).length, 1);

    // Unfinished steps: the PASS itself is refused, nothing is written, nothing reaches the owner.
    const red = await makeProject('pass-incomplete');
    const redc = await judgingCandidate(red, INCOMPLETE);
    await rejectsWithCode(recordPass(red, redc), 'GATE_VERDICT_PASS_REFUSED');
    assert.equal((await rowOf(redc.candidateId)).state, 'JUDGING');
    assert.deepEqual(await ownerApprovalCards(red.projectId, redc.candidateId), []);

    // The policy moved while the gate judged, or was never confirmed: FAILED / VERIFICATION_INCOMPLETE.
    const moved = await makeProject('pass-policy-moved');
    const movedc = await judgingCandidate(moved, PASSED);
    await prisma.projectLandingPolicy.update({ where: { projectId: moved.projectId }, data: { policyRevision: 2 } });
    const movedr = await recordPass(moved, movedc);
    assert.equal(movedr.candidateState, 'FAILED');
    assert.equal(movedr.routedTo, 'COORDINATOR');
    const { item } = await assertWentToAgents(moved, movedc.candidateId, movedc.landingId);
    assert.match((item.payload as { detail: string }).detail, /LANDING_POLICY_REVISION_MISMATCH/);
    assert.equal((await rowOf(movedc.candidateId)).gateVerdict, 'PASS');

    const unconfirmed = await makeProject('pass-policy-unconfirmed');
    const uc = await judgingCandidate(unconfirmed, PASSED);
    await prisma.projectLandingPolicy.update({ where: { projectId: unconfirmed.projectId }, data: { confirmedAt: null, confirmedByUserId: null } });
    const ur = await recordPass(unconfirmed, uc);
    assert.equal(ur.candidateState, 'FAILED');
    await assertWentToAgents(unconfirmed, uc.candidateId, uc.landingId);
  });

  // ── 2. surfaceOwnerReviewsDue ──────────────────────────────────────────────────────────────────
  await t.test('2. surfaceOwnerReviewsDue escalates a landable coordinator-held candidate and sends one that is not to agents', async () => {
    const past = new Date(Date.now() - 60_000);
    const ok = await makeProject('surface-landable');
    const okc = await seedCandidate(ok, {
      state: 'AWAITING_OWNER', steps: COMPLETE, gateVerdict: 'NEEDS_OWNER', needsOwnerReason: 'OWNER_JUDGMENT',
      ownerReviewHolder: 'COORDINATOR', ownerReviewEscalateAt: past,
    });
    const bad = await makeProject('surface-not-landable');
    const badc = await seedCandidate(bad, {
      state: 'AWAITING_OWNER', steps: INCOMPLETE, gateVerdict: 'NEEDS_OWNER', needsOwnerReason: 'OWNER_JUDGMENT',
      ownerReviewHolder: 'COORDINATOR', ownerReviewEscalateAt: past,
    });
    const surfaced = await candidates.surfaceOwnerReviewsDue(new Date());
    assert.ok(surfaced.includes(okc.candidateId), 'the landable one surfaces');
    assert.ok(!surfaced.includes(badc.candidateId), 'the one the owner could not merge does not');
    assert.equal((await rowOf(okc.candidateId)).ownerReviewHolder, 'OWNER');
    assert.equal((await ownerApprovalCards(ok.projectId, okc.candidateId)).length, 1);
    await assertWentToAgents(bad, badc.candidateId, badc.landingId);
  });

  // ── 3. landingApprovalBindingFor ───────────────────────────────────────────────────────────────
  await t.test('3. a question cannot be bound to a candidate that is not landable (LANDING_CANDIDATE_NOT_LANDABLE)', async () => {
    const p = await makeProject('bind-not-landable');
    const c = await seedCandidate(p, {
      state: 'AWAITING_OWNER', steps: INCOMPLETE, gateVerdict: 'NEEDS_OWNER', needsOwnerReason: 'OWNER_JUDGMENT',
      ownerReviewHolder: 'COORDINATOR', ownerReviewEscalateAt: new Date(Date.now() + 600_000),
    });
    const ask = (candidateId: string, key: string) => openItems.askOwner(ownerId, p.projectId, p.coordinatorSessionId, {
      question: 'Land it?', options: [{ label: 'Land it' }, { label: 'Hold' }], recommendedOption: 0,
      landingCandidateId: candidateId, approveOption: 0, clientQuestionId: key,
    } as never);
    const before = await prisma.projectOpenItem.count({ where: { projectId: p.projectId, kind: 'COORDINATOR_QUESTION' } });
    await rejectsWithCode(ask(c.candidateId, `q-${RUN}-not-landable`), 'LANDING_CANDIDATE_NOT_LANDABLE');
    assert.equal(await prisma.projectOpenItem.count({ where: { projectId: p.projectId, kind: 'COORDINATOR_QUESTION' } }), before,
      'nothing filed');

    // A landable one binds, as before.
    const q = await makeProject('bind-landable');
    const qc = await seedCandidate(q, {
      state: 'AWAITING_OWNER', steps: COMPLETE, gateVerdict: 'NEEDS_OWNER', needsOwnerReason: 'OWNER_JUDGMENT',
      ownerReviewHolder: 'COORDINATOR', ownerReviewEscalateAt: new Date(Date.now() + 600_000),
    });
    const asked = await openItems.askOwner(ownerId, q.projectId, q.coordinatorSessionId, {
      question: 'Land it?', options: [{ label: 'Land it' }, { label: 'Hold' }], recommendedOption: 0,
      landingCandidateId: qc.candidateId, approveOption: 0, clientQuestionId: `q-${RUN}-landable`,
    } as never);
    assert.ok(asked.itemId);
  });

  // ── 4. The clear-injection door ────────────────────────────────────────────────────────────────
  await t.test('4. clear-injection: owner only, exactly ownerActions.clearInjection, AWAITING_OWNER -> FAILED / VERIFICATION_INCOMPLETE', async () => {
    const clear = (projectId: string, candidateId: string, actingSessionId?: string) =>
      candidates.clearInjection({ ownerId, projectId, candidateId, actingSessionId });

    const p = await makeProject('clear');
    const c = await seedCandidate(p, {
      state: 'AWAITING_OWNER', steps: INCOMPLETE, gateVerdict: 'NEEDS_OWNER', needsOwnerReason: 'PROMPT_INJECTION',
      ownerReviewHolder: 'OWNER',
    });
    await rejectsWithCode(clear(p.projectId, c.candidateId, p.coordinatorSessionId), 'LANDING_CANDIDATE_OWNER_CHANNEL_ONLY');
    assert.equal((await rowOf(c.candidateId)).state, 'AWAITING_OWNER', 'an agent wrote nothing');

    const before = Date.now();
    const cleared = await clear(p.projectId, c.candidateId);
    assert.equal(cleared.state, 'FAILED');
    assert.equal(cleared.failureCode, 'VERIFICATION_INCOMPLETE');
    const { row, item } = await assertWentToAgents(p, c.candidateId, c.landingId);
    assert.equal(item.id, cleared.openItemId);
    assert.equal(row.injectionClearedByUserId, ownerId);
    assert.ok(row.injectionClearedAt && row.injectionClearedAt.getTime() >= before - 1_000);
    assert.match((item.payload as { detail: string }).detail,
      new RegExp(`The owner reviewed the content the Policy Gate flagged on tree ${SHA('d').slice(0, 7)} and cleared it at`));
    await rejectsWithCode(clear(p.projectId, c.candidateId), 'CANDIDATE_NOT_AWAITING_OWNER');

    // Not what clearInjection allows: a complete injection (it has Merge), and an incomplete OWNER_JUDGMENT.
    const q = await makeProject('clear-complete');
    const qc = await seedCandidate(q, {
      state: 'AWAITING_OWNER', steps: COMPLETE, gateVerdict: 'NEEDS_OWNER', needsOwnerReason: 'PROMPT_INJECTION',
      ownerReviewHolder: 'OWNER',
    });
    await rejectsWithCode(clear(q.projectId, qc.candidateId), 'CANDIDATE_INJECTION_NOT_CLEARABLE');
    const r = await makeProject('clear-judgment');
    const rc = await seedCandidate(r, {
      state: 'AWAITING_OWNER', steps: INCOMPLETE, gateVerdict: 'NEEDS_OWNER', needsOwnerReason: 'OWNER_JUDGMENT',
      ownerReviewHolder: 'OWNER',
    });
    await rejectsWithCode(clear(r.projectId, rc.candidateId), 'CANDIDATE_INJECTION_NOT_CLEARABLE');
    assert.equal((await rowOf(qc.candidateId)).state, 'AWAITING_OWNER');
    assert.equal((await rowOf(rc.candidateId)).state, 'AWAITING_OWNER');
  });

  // ── 5. Policy revision re-gate ─────────────────────────────────────────────────────────────────
  await t.test('5. a policy revision change re-gates waiting candidates in the same transaction', async () => {
    const p = await makeProject('regate');
    const waiting = await seedCandidate(p, {
      state: 'AWAITING_OWNER', steps: COMPLETE, gateVerdict: 'NEEDS_OWNER', needsOwnerReason: 'OWNER_JUDGMENT',
      ownerReviewHolder: 'COORDINATOR', ownerReviewEscalateAt: new Date(Date.now() + 600_000),
    });
    await prisma.projectOpenItem.create({
      data: {
        projectId: p.projectId, ownerId, kind: 'INTEGRATION_CHECK_FAILED', state: 'OPEN', assignee: 'COORDINATOR',
        assigneeReason: 'DEFAULT', dedupeKey: needsOwnerItemDedupeKey(waiting.candidateId),
        title: 'Landing candidate needs a decision', payload: { candidateId: waiting.candidateId },
        waitingSince: new Date(), assignedAt: new Date(),
      },
    });

    // Hold the waiting candidate's row from another connection: the policy write, which re-gates in its
    // own transaction, cannot commit until it gets the row, so its new revision is invisible until the
    // candidate has moved with it.
    const holder = new Client({ connectionString: url, connectionTimeoutMillis: 5_000 });
    await holder.connect();
    try {
      await holder.query('BEGIN');
      await holder.query('SELECT 1 FROM "project_landing_candidate" WHERE "id" = $1 FOR UPDATE', [waiting.candidateId]);
      const pending = updateProjectLandingPolicy(db, ownerId, p.projectId, { policyText: 'Run every stage; gofmt allows drift on main.' },
        undefined, { log() {}, warn() {}, error() {}, debug() {}, verbose() {} } as never);
      await new Promise((resolve) => setTimeout(resolve, 750));
      const mid = await sql.query<{ policy_revision: number }>(
        'SELECT "policy_revision" FROM "project_landing_policy" WHERE "project_id" = $1', [p.projectId]);
      assert.equal(mid.rows[0]!.policy_revision, 1, 'the revision has not moved without the candidate');
      await holder.query('COMMIT');
      const { policy, regated } = await pending;
      assert.equal(policy.policyRevision, 2);
      assert.deepEqual(regated.superseded.map((s) => s.candidateId), [waiting.candidateId]);
      // ProjectsService.updateLandingPolicy's post-commit step.
      await settleRegatedLandings(db, regated);
    } finally {
      await holder.end().catch(() => undefined);
    }

    const old = await rowOf(waiting.candidateId);
    assert.equal(old.state, 'SUPERSEDED', 'the waiting candidate left the owner');
    const replacement = await prisma.projectLandingCandidate.findFirstOrThrow({
      where: { projectId: p.projectId, state: 'PREPARING' },
    });
    assert.equal(replacement.policyRevision, 2, 'gated again under the new revision');
    assert.deepEqual(replacement.sourceTaskIds, old.sourceTaskIds, 'the same tasks');
    assert.deepEqual(replacement.sourceCommits, old.sourceCommits, 'the same commits');
    const prepare = await prisma.projectIntegrationJob.findFirstOrThrow({
      where: { landingId: replacement.landingId, kind: 'PREPARE_CANDIDATE' },
    });
    assert.equal(prepare.state, 'QUEUED');
    assert.equal(prepare.sessionId, p.coordinatorSessionId, 'prepared on the same host');
    const item = await prisma.projectOpenItem.findFirstOrThrow({ where: { dedupeKey: needsOwnerItemDedupeKey(waiting.candidateId) } });
    assert.equal(item.state, 'RESOLVED');
    assert.equal(item.resolution, 'PROMOTION_MOVED_ON', 'settled as stale');
    assert.ok((await prisma.projectLanding.findUniqueOrThrow({ where: { id: waiting.landingId } })).settledAt,
      'the superseded landing settles after the commit');

    // A second edit re-gates only what waits under an older revision: the PREPARING replacement is not waiting.
    const again = await updateProjectLandingPolicy(db, ownerId, p.projectId, { authority: 'ASK_OWNER' }, undefined,
      { log() {}, warn() {}, error() {}, debug() {}, verbose() {} } as never);
    assert.deepEqual(again.regated.superseded, []);
    assert.equal((await rowOf(replacement.id)).state, 'PREPARING');
  });

  // ── 6. J1 busy ─────────────────────────────────────────────────────────────────────────────────
  await t.test('6. an owner Merge while J1 is busy is queued, not refused, and lands when the line frees', async () => {
    const ahead = await makeProject('j1-ahead');
    const p = await makeProject('j1-queued');
    // Another project's landing holds the same repo#branch line.
    const blocking = await seedCandidate(ahead, { state: 'LANDING', steps: COMPLETE, gateVerdict: 'PASS', serialKey: p.serialKey });
    const c = await seedCandidate(p, {
      state: 'AWAITING_OWNER', steps: [{ name: 'go build', status: 'PASSED' }], gateVerdict: 'PASS', ownerReviewHolder: 'OWNER',
    });
    // Before approval, the candidate surfaces in Needs you across open items, sidebar signals and project attention.
    const beforeOpenItems = await openItems.list(ownerId, p.projectId);
    assert.equal(beforeOpenItems.awaitingLandingCandidate?.id, c.candidateId);
    assert.ok(beforeOpenItems.needsYou.some((row) => row.landingCandidateId === c.candidateId));
    const beforeSignals = await readOwnerDecisionSignals(prisma as unknown as Prisma.TransactionClient, ownerId, { sessionIds: [p.coordinatorSessionId] });
    assert.ok(beforeSignals.some((s) => s.items?.some((item) => item.itemId === c.candidateId)));
    assert.ok((await readOwnerItemSessionIds(prisma as unknown as Prisma.TransactionClient, ownerId)).includes(p.coordinatorSessionId));
    const beforeAttention = await readProjectListAttention(db, ownerId);
    assert.ok((beforeAttention.get(p.projectId)?.ownerItems ?? []).some((item) => item.kind === 'PROMOTION_APPROVAL'));

    const approved = await candidates.approveCandidate({
      ownerId, projectId: p.projectId, candidateId: c.candidateId, actingSessionId: undefined,
      candidateTreeSha: c.treeSha, policyRevision: 1,
    });
    assert.equal(approved.state, 'QUEUED_TO_LAND', 'no 409');
    assert.equal(approved.approvalQueued, true);
    assert.equal(approved.queuePosition, 1);
    assert.equal(approved.queueLength, 1);
    assert.equal(approved.landJobId, null);
    const queued = await rowOf(c.candidateId);
    assert.equal(queued.state, 'QUEUED_TO_LAND', 'the approval is recorded');
    assert.ok(queued.queuedToLandAt);
    assert.equal(queued.queuedBy, 'OWNER');
    const queuedDto = await dtoOf(p.projectId, c.candidateId);
    assert.equal(queuedDto.state, 'QUEUED_TO_LAND');
    assert.equal(queuedDto.approvalQueued, true);
    assert.equal(queuedDto.queuePosition, 1);
    assert.equal(queuedDto.queueLength, 1);
    assert.equal(queuedDto.queuedBy, 'OWNER');
    assert.equal('landingQueued' in queuedDto, false);
    assert.equal(await prisma.projectIntegrationJob.count({ where: { landingId: c.landingId, kind: 'LAND_CANDIDATE' } }), 0);

    // Once approved and queued behind the landing ahead, it must drop out of every Needs you surface.
    const queuedOpenItems = await openItems.list(ownerId, p.projectId);
    assert.equal(queuedOpenItems.awaitingLandingCandidate, null, 'queued approval leaves awaitingLandingCandidate');
    assert.equal(queuedOpenItems.needsYou.some((row) => row.landingCandidateId === c.candidateId), false,
      'queued approval leaves project open-items needsYou');
    const queuedSignals = await readOwnerDecisionSignals(prisma as unknown as Prisma.TransactionClient, ownerId, { sessionIds: [p.coordinatorSessionId] });
    assert.equal(queuedSignals.some((s) => s.items?.some((item) => item.itemId === c.candidateId)), false,
      'queued approval leaves sidebar Needs you / badge signals');
    assert.equal((await readOwnerItemSessionIds(prisma as unknown as Prisma.TransactionClient, ownerId)).includes(p.coordinatorSessionId), false,
      'queued approval leaves APNs badge session list');
    const queuedAttention = await readProjectListAttention(db, ownerId);
    assert.equal((queuedAttention.get(p.projectId)?.ownerItems ?? []).some((item) => item.kind === 'PROMOTION_APPROVAL'), false,
      'queued approval leaves project-list attention');

    // A second press while still queued is the same answer, not a refusal.
    const pressedAgain = await candidates.approveCandidate({
      ownerId, projectId: p.projectId, candidateId: c.candidateId, actingSessionId: undefined,
      candidateTreeSha: c.treeSha, policyRevision: 1,
    });
    assert.equal(pressedAgain.approvalQueued, true);
    assert.deepEqual((await rowOf(c.candidateId)).queuedToLandAt, queued.queuedToLandAt, 'and it keeps its place');
    assert.deepEqual((await candidates.promoteQueues()).filter((id) => id === c.candidateId), [],
      'nothing lands while the line is held');

    await prisma.projectLandingCandidate.update({ where: { id: blocking.candidateId }, data: { state: 'LANDED', settledAt: new Date() } });
    const landed = await candidates.promoteQueues();
    assert.ok(landed.includes(c.candidateId), 'the queued approval lands once the line frees');
    const row = await rowOf(c.candidateId);
    assert.equal(row.state, 'LANDING');
    assert.deepEqual(row.queuedToLandAt, queued.queuedToLandAt, 'its place is kept for a catch-up child');
    const job = await prisma.projectIntegrationJob.findFirstOrThrow({ where: { landingId: c.landingId, kind: 'LAND_CANDIDATE' } });
    assert.equal(job.testedTreeSha, c.treeSha);
    const event = await prisma.projectIntegrationJobEvent.findFirstOrThrow({ where: { jobId: job.id, key: 'owner-approved' } });
    assert.equal((event.data as { approvalSource?: string }).approvalSource, 'QUEUED_OWNER_APPROVAL');

    // The bound-question door queues too, and says so.
    const q = await makeProject('j1-bound');
    const qBlocking = await seedCandidate(ahead, { state: 'LANDING', steps: COMPLETE, gateVerdict: 'PASS', serialKey: q.serialKey });
    const qc = await seedCandidate(q, {
      state: 'AWAITING_OWNER', steps: COMPLETE, gateVerdict: 'NEEDS_OWNER', needsOwnerReason: 'OWNER_JUDGMENT',
      ownerReviewHolder: 'COORDINATOR', ownerReviewEscalateAt: new Date(Date.now() - 60_000),
    });
    const asked = await openItems.askOwner(ownerId, q.projectId, q.coordinatorSessionId, {
      question: 'Land it?', options: [{ label: 'Land it' }, { label: 'Hold' }], recommendedOption: 0,
      landingCandidateId: qc.candidateId, approveOption: 0, clientQuestionId: `q-${RUN}-j1`,
    } as never);
    const answered = await openItems.answerOpenItem(ownerId, q.projectId, asked.itemId, { option: 0 });
    assert.equal(answered.landing?.outcome, 'QUEUED');
    assert.ok(turnsTo(q.coordinatorSessionId).some((turn) => /recorded the approval and lands this candidate/.test(turn.content)));
    assert.deepEqual((await candidates.surfaceOwnerReviewsDue(new Date())).filter((id) => id === qc.candidateId), [],
      'a queued approval is not escalated to the owner again');
    await prisma.projectLandingCandidate.update({ where: { id: qBlocking.candidateId }, data: { state: 'LANDED', settledAt: new Date() } });
    assert.ok((await candidates.promoteQueues()).includes(qc.candidateId));
    assert.equal((await rowOf(qc.candidateId)).state, 'LANDING');
  });

  /** Sign PASS on a JUDGING candidate, as its POLICY_GATE session does. */
  const recordPass = (p: Fixture, c: { candidateId: string; policySessionId: string }) => policyGate.recordVerdict({
    ownerId,
    projectId: p.projectId,
    candidateId: c.candidateId,
    actingSessionId: c.policySessionId,
    rawVerdict: { verdict: 'PASS', summary: 'Every check passed.' },
  });
  const PASSED: StepSeed[] = [{ name: 'go build', status: 'PASSED' }];
  /** A queued PASS is a landing under way with no job yet: not approved by the owner, not waiting on them. */
  const assertShownAsQueuedPass = (dto: Awaited<ReturnType<typeof dtoOf>>) => {
    assert.deepEqual(
      {
        state: dto.state, landingQueued: dto.landingQueued, approvalQueued: dto.approvalQueued,
        ownerActions: dto.ownerActions, reviewHolder: dto.reviewHolder, currentJobId: dto.currentJobId, quiet: dto.quiet,
      },
      {
        state: 'QUEUED_TO_LAND', landingQueued: true, approvalQueued: false,
        ownerActions: null, reviewHolder: null, currentJobId: null, quiet: false,
      },
    );
  };
  const ownerApprovedEvents = (landingId: string) => prisma.projectIntegrationJobEvent.count({
    where: { key: 'owner-approved', job: { landingId } },
  });
  const landJobsOf = (landingId: string) =>
    prisma.projectIntegrationJob.findMany({ where: { landingId, kind: 'LAND_CANDIDATE' } });
  const landingOn = (serialKey: string) =>
    prisma.projectLandingCandidate.findMany({ where: { serialKey, state: 'LANDING' }, select: { id: true } });

  /** Candidate A, from another project, LANDING on `p`'s line with its LAND_CANDIDATE job. `finish` lands it. */
  async function laneHolder(p: Fixture, label: string) {
    const ahead = await makeProject(label);
    const a = await seedCandidate(ahead, { state: 'LANDING', steps: PASSED, gateVerdict: 'PASS', serialKey: p.serialKey });
    const job = await prisma.projectIntegrationJob.create({
      data: {
        projectId: ahead.projectId, ownerId, codebaseId: ahead.codebaseId, kind: 'LAND_CANDIDATE', generation: 1,
        sessionId: ahead.coordinatorSessionId, landingId: a.landingId, serialKey: p.serialKey,
        targetRef: 'refs/heads/main', upstreamRef: 'refs/heads/main',
        sourceRef: `refs/heads/orbit/candidate/${a.candidateId}`, sourceSha: SHA('c'), upstreamSha: SHA('a'),
        testedSha: SHA('c'), testedTreeSha: a.treeSha, landedSha: SHA('c'), landedTreeSha: a.treeSha,
        state: 'LANDED', finishedAt: new Date(), idempotencyKey: `ij:v1:LAND_CANDIDATE:${a.candidateId}:1`,
      },
    });
    const finish = () => candidates.onIntegrationJobSettled({
      jobId: job.id, ownerId, projectId: ahead.projectId, landingId: a.landingId, kind: 'LAND_CANDIDATE',
      state: 'LANDED', testedSha: SHA('c'), testedTreeSha: a.treeSha, landedSha: SHA('c'),
    });
    return { ...a, finish };
  }

  await t.test('6b. an automatic PASS while J1 is busy is recorded and queued, and gets its land job when the landing ahead finishes', async () => {
    const p = await makeProject('j1-auto', 'AUTOMATIC');
    const ahead = await laneHolder(p, 'j1-auto-ahead');
    const c = await judgingCandidate(p, PASSED);

    const result = await recordPass(p, c);
    assert.equal(result.verdict, 'PASS', 'no 409');
    assert.equal(result.candidateState, 'QUEUED_TO_LAND');
    assert.equal(result.landingQueued, true);
    assert.equal('approvalQueued' in result, false);
    assert.equal(result.landJobId, null);
    const queued = await rowOf(c.candidateId);
    assert.equal(queued.gateVerdict, 'PASS', 'the verdict is recorded');
    assert.equal(queued.gateSummary, 'Every check passed.');
    assert.equal(queued.state, 'QUEUED_TO_LAND');
    assert.ok(queued.queuedToLandAt);
    assert.equal(queued.queuedBy, 'AUTOMATIC');
    assert.deepEqual(await landJobsOf(c.landingId), []);

    // The judging session ends its turn: nothing is owed by it, so no retry and no GATE_SESSION_FAILED.
    assert.deepEqual(await policyGate.handlePolicyGateSessionEnded(c.policySessionId, 'NO_TOOL_CALL'), { handled: false });
    assert.equal((await rowOf(c.candidateId)).policyRetryCount, 0);

    // Nobody is asked: it is on no owner surface, and the owner has no Merge to press.
    assertShownAsQueuedPass(await dtoOf(p.projectId, c.candidateId));
    const items = await openItems.list(ownerId, p.projectId);
    assert.equal(items.awaitingLandingCandidate, null);
    assert.deepEqual(await ownerApprovalCards(p.projectId, c.candidateId), []);
    assert.equal((await readOwnerItemSessionIds(prisma as unknown as Prisma.TransactionClient, ownerId)).includes(p.coordinatorSessionId), false);
    assert.equal(((await readProjectListAttention(db, ownerId)).get(p.projectId)?.ownerItems ?? [])
      .some((item) => item.kind === 'PROMOTION_APPROVAL'), false);

    assert.equal((await candidates.promoteQueues()).includes(c.candidateId), false, 'the line is still held');
    assert.deepEqual(await landingOn(p.serialKey), [{ id: ahead.candidateId }], 'one LANDING per serial key');

    await ahead.finish();
    assert.equal((await rowOf(ahead.candidateId)).state, 'LANDED');
    const row = await rowOf(c.candidateId);
    assert.equal(row.state, 'LANDING');
    assert.equal(row.failureCode, null);
    assert.deepEqual(await landingOn(p.serialKey), [{ id: c.candidateId }], 'one LANDING per serial key');
    const jobs = await landJobsOf(c.landingId);
    assert.equal(jobs.length, 1);
    assert.equal(jobs[0]!.state, 'QUEUED');
    assert.equal(jobs[0]!.testedTreeSha, c.treeSha);
    assert.equal(await prisma.projectIntegrationJobEvent.count({ where: { jobId: jobs[0]!.id, key: 'owner-approved' } }), 0,
      'the owner approved nothing, and the job does not say they did');
  });

  await t.test('6c. a queued PASS whose tree, steps or policy revision no longer match does not land, and leaves the owner', async () => {
    for (const moved of ['tree', 'steps'] as const) {
      const p = await makeProject(`j1-auto-${moved}`, 'AUTOMATIC');
      const ahead = await laneHolder(p, `j1-auto-${moved}-ahead`);
      const c = await judgingCandidate(p, PASSED);
      assert.equal((await recordPass(p, c)).landingQueued, true);
      if (moved === 'tree') {
        await prisma.projectLandingCandidate.update({ where: { id: c.candidateId }, data: { candidateTreeSha: SHA('e') } });
      } else {
        await prisma.projectLandingPlanStep.updateMany({ where: { candidateId: c.candidateId }, data: { status: 'FAILED', exitCode: 1 } });
      }
      await ahead.finish();
      assert.deepEqual(await landJobsOf(c.landingId), [], `${moved}: no land job`);
      await assertWentToAgents(p, c.candidateId, c.landingId);
    }

    // The revision moved without its re-gate: the landing-time check catches it and gates the candidate again.
    const p = await makeProject('j1-auto-revision', 'AUTOMATIC');
    const ahead = await laneHolder(p, 'j1-auto-revision-ahead');
    const c = await judgingCandidate(p, PASSED);
    assert.equal((await recordPass(p, c)).landingQueued, true);
    await prisma.projectLandingPolicy.update({ where: { projectId: p.projectId }, data: { policyRevision: 2 } });
    await ahead.finish();
    assert.deepEqual(await landJobsOf(c.landingId), [], 'revision: no land job');
    assert.equal((await rowOf(c.candidateId)).state, 'SUPERSEDED');
    const replacement = await prisma.projectLandingCandidate.findFirstOrThrow({ where: { projectId: p.projectId, state: 'PREPARING' } });
    assert.equal(replacement.policyRevision, 2);
    assert.deepEqual(await ownerApprovalCards(p.projectId, c.candidateId), []);
  });

  await t.test('6d. a catch-up child that inherits owner approval queues too, and its land job carries that approval', async () => {
    const digest = 'e'.repeat(64);
    const p = await makeProject('j1-inherit');
    const parent = await seedCandidate(p, {
      state: 'AWAITING_OWNER', steps: PASSED, gateVerdict: 'PASS', ownerReviewHolder: 'OWNER', candidatePatchDigest: digest,
    });
    await candidates.approveCandidate({
      ownerId, projectId: p.projectId, candidateId: parent.candidateId, actingSessionId: undefined,
      candidateTreeSha: parent.treeSha, policyRevision: 1,
    });
    await prisma.projectLandingCandidate.update({
      where: { id: parent.candidateId }, data: { state: 'SUPERSEDED', settledAt: new Date() },
    });
    const ahead = await laneHolder(p, 'j1-inherit-ahead');
    const c = await judgingCandidate(p, PASSED, null, digest);
    await prisma.projectLandingCandidate.update({
      where: { id: c.candidateId }, data: { catchUpFromId: parent.candidateId, catchUpAttempt: 1 },
    });

    const result = await recordPass(p, c);
    assert.equal(result.landingQueued, true);
    assert.equal(result.inheritedOwnerApproval, true);
    assert.equal((await rowOf(c.candidateId)).queuedBy, 'INHERITED_OWNER_APPROVAL');
    assertShownAsQueuedPass(await dtoOf(p.projectId, c.candidateId));
    await ahead.finish();
    assert.equal((await rowOf(c.candidateId)).state, 'LANDING');
    const [job] = await landJobsOf(c.landingId);
    const event = await prisma.projectIntegrationJobEvent.findFirstOrThrow({ where: { jobId: job!.id, key: 'owner-approved' } });
    const data = event.data as { approvalSource?: string; parentCandidateId?: string };
    assert.equal(data.approvalSource, 'INHERITED_OWNER_APPROVAL');
    assert.equal(data.parentCandidateId, parent.candidateId);
  });

  await t.test('6e. a line taken between the busy check and the LANDING write queues the PASS as well', async () => {
    const p = await makeProject('j1-race', 'AUTOMATIC');
    const other = await makeProject('j1-race-ahead');
    const a = await seedCandidate(other, { state: 'JUDGING', steps: PASSED, gateVerdict: 'PASS', serialKey: p.serialKey });
    const c = await judgingCandidate(p, PASSED);
    // A takes the line in a transaction still open while B records: B sees a free line, then waits on J1.
    const holder = new Client({ connectionString: url, connectionTimeoutMillis: 5_000 });
    await holder.connect();
    try {
      await holder.query('BEGIN');
      await holder.query(`UPDATE "project_landing_candidate" SET "state" = 'LANDING' WHERE "id" = $1`, [a.candidateId]);
      const pending = recordPass(p, c);
      pending.catch(() => undefined);
      await new Promise((resolve) => setTimeout(resolve, 750));
      await holder.query('COMMIT');
      const result = await pending;
      assert.equal(result.landingQueued, true);
      assert.equal(result.landJobId, null);
    } finally {
      await holder.end().catch(() => undefined);
    }
    assert.equal((await rowOf(c.candidateId)).gateVerdict, 'PASS');
    assert.deepEqual(await landingOn(p.serialKey), [{ id: a.candidateId }]);
  });

  await t.test('6f. a queued PASS that stops qualifying at the same policy revision never lands as an owner approval', async () => {
    // The authority becomes ASK_OWNER without its revision moving: it is the owner's to approve now, and nothing more.
    const p = await makeProject('j1-auto-asks', 'AUTOMATIC');
    const ahead = await laneHolder(p, 'j1-auto-asks-ahead');
    const c = await judgingCandidate(p, PASSED);
    assert.equal((await recordPass(p, c)).landingQueued, true);
    await prisma.projectLandingPolicy.update({ where: { projectId: p.projectId }, data: { authority: 'ASK_OWNER' } });
    notified.length = 0;
    await ahead.finish();
    assert.deepEqual(await landJobsOf(c.landingId), [], 'no land job');
    assert.equal(await ownerApprovedEvents(c.landingId), 0, 'no owner-approved event');
    const row = await rowOf(c.candidateId);
    assert.equal(row.state, 'AWAITING_OWNER', 'no longer queued');
    assert.equal(row.queuedBy, null);
    assert.equal((await candidates.promoteQueues()).includes(c.candidateId), false, 'and a later pass lands nothing');
    const dto = await dtoOf(p.projectId, c.candidateId);
    assert.equal(dto.state, 'AWAITING_OWNER');
    assert.equal(dto.approvalQueued, false);
    assert.equal(dto.ownerActions?.merge, true, 'the owner is asked, as for any PASS under ASK_OWNER');
    assert.equal((await ownerApprovalCards(p.projectId, c.candidateId)).length, 1);
    assert.deepEqual(notified, [c.candidateId], 'and told once');

    // An inherited approval that no longer covers the child: its plan now wants the owner.
    const qDigest = 'c'.repeat(64);
    const q = await makeProject('j1-inherit-lost');
    const parent = await seedCandidate(q, {
      state: 'AWAITING_OWNER', steps: PASSED, gateVerdict: 'PASS', ownerReviewHolder: 'OWNER', candidatePatchDigest: qDigest,
    });
    await candidates.approveCandidate({
      ownerId, projectId: q.projectId, candidateId: parent.candidateId, actingSessionId: undefined,
      candidateTreeSha: parent.treeSha, policyRevision: 1,
    });
    await prisma.projectLandingCandidate.update({
      where: { id: parent.candidateId }, data: { state: 'SUPERSEDED', settledAt: new Date() },
    });
    const qAhead = await laneHolder(q, 'j1-inherit-lost-ahead');
    const child = await judgingCandidate(q, PASSED, null, qDigest);
    await prisma.projectLandingCandidate.update({
      where: { id: child.candidateId }, data: { catchUpFromId: parent.candidateId, catchUpAttempt: 1 },
    });
    assert.equal((await recordPass(q, child)).landingQueued, true);
    await prisma.projectLandingPlan.update({ where: { candidateId: child.candidateId }, data: { requiresOwnerNote: 'Look at this first.' } });
    await qAhead.finish();
    assert.deepEqual(await landJobsOf(child.landingId), [], 'inherited: no land job');
    assert.equal(await ownerApprovedEvents(child.landingId), 0);
    assert.notEqual((await rowOf(child.candidateId)).state, 'QUEUED_TO_LAND');
  });

  await t.test('6g. migration 2355 queues what was already waiting, in order, and leaves an entry of unknown origin to the owner', async () => {
    const seedWaiting = async (label: string, authority: 'ASK_OWNER' | 'AUTOMATIC', approvalQueuedBy: string | null, serialKey?: string) => {
      const p = await makeProject(label, authority);
      const c = await seedCandidate(p, {
        state: 'AWAITING_OWNER', steps: PASSED, gateVerdict: 'PASS', ownerReviewHolder: 'OWNER', ...(serialKey ? { serialKey } : {}),
      });
      const ownerApprovalQueuedAt = new Date(Date.now() - (approvalQueuedBy === 'AUTOMATIC' ? 60_000 : 30_000));
      await prisma.projectLandingCandidate.update({
        where: { id: c.candidateId }, data: { ownerApprovalQueuedAt, approvalQueuedBy },
      });
      return { p, c, ownerApprovalQueuedAt };
    };
    const unknown = await seedWaiting('j1-unknown', 'ASK_OWNER', null);
    const pressed = await seedWaiting('j1-before-press', 'ASK_OWNER', 'OWNER');
    const passed = await seedWaiting('j1-before-pass', 'AUTOMATIC', 'AUTOMATIC', pressed.p.serialKey);
    await sql.query(readFileSync(join(process.cwd(), 'prisma/migrations/2355_landing_candidate_queued_to_land/migration.sql'), 'utf8'));

    for (const [entry, queuedBy] of [[pressed, 'OWNER'], [passed, 'AUTOMATIC']] as const) {
      const row = await rowOf(entry.c.candidateId);
      assert.equal(row.state, 'QUEUED_TO_LAND');
      assert.equal(row.queuedBy, queuedBy);
      assert.deepEqual(row.queuedToLandAt, entry.ownerApprovalQueuedAt);
    }
    assert.equal((await rowOf(unknown.c.candidateId)).state, 'AWAITING_OWNER');
    assert.equal((await ownerApprovalCards(unknown.p.projectId, unknown.c.candidateId)).length, 1, 'the owner is asked again');

    const landed = await candidates.promoteQueues();
    assert.ok(landed.includes(passed.c.candidateId), 'the one that waited longer lands first');
    assert.equal(landed.includes(pressed.c.candidateId), false);
    assert.equal(landed.includes(unknown.c.candidateId), false);
    assert.equal(await ownerApprovedEvents(passed.c.landingId), 0, 'an automatic PASS is no owner approval');
    await prisma.projectLandingCandidate.update({ where: { id: passed.c.candidateId }, data: { state: 'LANDED', settledAt: new Date() } });
    assert.ok((await candidates.promoteQueues()).includes(pressed.c.candidateId));
    assert.equal(await ownerApprovedEvents(pressed.c.landingId), 1);
  });

  await t.test('6h. every list shows QUEUED_TO_LAND with queuePosition, queueLength, and queuedBy', async () => {
    const p = await makeProject('j1-shown-pass', 'AUTOMATIC');
    await laneHolder(p, 'j1-shown-ahead');
    const pass = await judgingCandidate(p, PASSED);
    await recordPass(p, pass);
    const q = await makeProject('j1-shown-owner');
    const owned = await seedCandidate(q, {
      state: 'AWAITING_OWNER', steps: PASSED, gateVerdict: 'PASS', ownerReviewHolder: 'OWNER', serialKey: p.serialKey,
    });
    const approved = await candidates.approveCandidate({
      ownerId, projectId: q.projectId, candidateId: owned.candidateId, actingSessionId: undefined,
      candidateTreeSha: owned.treeSha, policyRevision: 1,
    });
    assert.equal(approved.approvalQueued, true);
    assert.equal(approved.state, 'QUEUED_TO_LAND');

    for (const [project, id, queuedBy, pos] of [
      [p, pass.candidateId, 'AUTOMATIC', 1],
      [q, owned.candidateId, 'OWNER', 2],
    ] as const) {
      const listed = async (state: string, candidateId?: string) =>
        (await candidates.listLandings({ ownerId, projectId: project.projectId, state, candidateId })).candidates.map((c) => c.id);
      assert.deepEqual(await listed('QUEUED_TO_LAND'), [id]);
      assert.deepEqual(await listed('QUEUED_TO_LAND', id), [id]);
      assert.deepEqual(await listed('LANDING'), []);
      assert.deepEqual(await listed('AWAITING_OWNER'), []);
      assert.deepEqual(await listed('active'), [id]);
      const bindings = await readProjectListBindings(db, [project.projectId]);
      const shownInList = bindings.get(project.projectId)?.integration;
      assert.equal(shownInList?.activeCandidate?.state, 'QUEUED_TO_LAND');
      assert.equal(shownInList?.activeCandidate?.queuePosition, pos);
      assert.equal(shownInList?.activeCandidate?.queueLength, 2);
      assert.equal(shownInList?.activeCandidate?.queuedBy, queuedBy);
      assert.equal(shownInList?.activeJobCount, 1);
    }
  });

  // ── 7. Deploy-time reconcile ───────────────────────────────────────────────────────────────────
  await t.test('7. the deploy-time reconcile moves every unlandable non-injection AWAITING_OWNER off the owner, once', async () => {
    const p = await makeProject('reconcile-incomplete');
    const stuck = await seedCandidate(p, {
      state: 'AWAITING_OWNER', steps: INCOMPLETE, gateVerdict: 'NEEDS_OWNER', needsOwnerReason: 'OWNER_JUDGMENT',
      ownerReviewHolder: 'OWNER',
    });
    const q = await makeProject('reconcile-injection');
    const injection = await seedCandidate(q, {
      state: 'AWAITING_OWNER', steps: INCOMPLETE, gateVerdict: 'NEEDS_OWNER', needsOwnerReason: 'PROMPT_INJECTION',
      ownerReviewHolder: 'OWNER',
    });
    const r = await makeProject('reconcile-landable');
    const landable = await seedCandidate(r, {
      state: 'AWAITING_OWNER', steps: [{ name: 'go build', status: 'PASSED' }], gateVerdict: 'PASS', ownerReviewHolder: 'OWNER',
    });
    const s = await makeProject('reconcile-revision');
    const stale = await seedCandidate(s, {
      state: 'AWAITING_OWNER', steps: [{ name: 'go build', status: 'PASSED' }], gateVerdict: 'PASS', ownerReviewHolder: 'OWNER',
    });
    await prisma.projectLandingPolicy.update({ where: { projectId: s.projectId }, data: { policyRevision: 2 } });

    const first = await candidates.reconcileOwnerReviews();
    assert.ok(first.failed.includes(stuck.candidateId), 'incomplete: to agents');
    assert.ok(first.regated.includes(stale.candidateId), 'only the policy moved: re-gated');
    for (const id of [injection.candidateId, landable.candidateId]) {
      assert.ok(!first.failed.includes(id) && !first.regated.includes(id));
      assert.equal((await rowOf(id)).state, 'AWAITING_OWNER', 'an injection and a landable candidate stay');
    }
    await assertWentToAgents(p, stuck.candidateId, stuck.landingId);
    assert.equal((await rowOf(stale.candidateId)).state, 'SUPERSEDED');
    const replacement = await prisma.projectLandingCandidate.findFirstOrThrow({ where: { projectId: s.projectId, state: 'PREPARING' } });
    assert.equal(replacement.policyRevision, 2);

    const second = await candidates.reconcileOwnerReviews();
    for (const id of [stuck.candidateId, stale.candidateId, injection.candidateId, landable.candidateId]) {
      assert.ok(!second.failed.includes(id) && !second.regated.includes(id), 'idempotent');
    }
    assert.equal((await fixItemsOf(p.projectId, stuck.candidateId)).length, 1, 'still one fix item');
  });

  // ── 8. The gate session's own end ──────────────────────────────────────────────────────────────
  /** `sessions` with the real `end`; each call is recorded with the candidate as it stood, read from outside the call. */
  const ends: Array<{ sessionId: string; candidateState: string | undefined }> = [];
  const failEnd: { once: boolean } = { once: false };
  const quietRealtime = new Proxy({}, { get: () => () => undefined }) as unknown as RealtimeService;
  const realSessions = new SessionsService(db, {} as QueueService, quietRealtime);
  const endingSessions = {
    ...sessions,
    async end(owner: string, sessionId: string) {
      const named = await prisma.projectLandingCandidate.findFirst({
        where: { policySessionId: sessionId }, select: { state: true },
      });
      ends.push({ sessionId, candidateState: named?.state });
      if (failEnd.once) {
        failEnd.once = false;
        throw new Error('the database went away');
      }
      return realSessions.end(owner, sessionId);
    },
  } as unknown as SessionsService;
  const endingGate = new PolicyGateService(db, verifiers, endingSessions, openItems, undefined, push);
  endingGate.setLandingQueue((serialKey, candidateId) => candidates.promoteQueue(serialKey, candidateId));
  const verdictOf = (p: Fixture, c: { candidateId: string; policySessionId: string }, rawVerdict: Record<string, unknown>) =>
    endingGate.recordVerdict({
      ownerId, projectId: p.projectId, candidateId: c.candidateId, actingSessionId: c.policySessionId, rawVerdict,
    });
  /** The gate as it calls the tool: started, and inside its turn. */
  const inTurn = (sessionId: string) => prisma.session.update({
    where: { id: sessionId }, data: { startedAt: new Date(), turnState: 'IN_FLIGHT', numTurns: 1 },
  });
  const atRest = (sessionId: string) => prisma.session.update({
    where: { id: sessionId }, data: { startedAt: new Date(), turnState: null, numTurns: 1 },
  });
  const endingOf = (sessionId: string) => prisma.session.findUniqueOrThrow({
    where: { id: sessionId }, select: { endReason: true, cancelRequestedAt: true, completedAt: true, deletedAt: true },
  });
  const endTurnsOf = (sessionId: string) => prisma.conversationTurn.count({ where: { sessionId, kind: 'end' } });
  const endsOf = (sessionId: string) => ends.filter((call) => call.sessionId === sessionId);

  await t.test('8a. PASS, FAIL and NEEDS_OWNER each end the gate session once, after the candidate moved, with no retry', async () => {
    const cases = [
      { label: 'end-pass-auto', authority: 'AUTOMATIC', steps: PASSED, verdict: { verdict: 'PASS', summary: 'Green.' }, state: 'LANDING' },
      { label: 'end-pass-ask', authority: 'ASK_OWNER', steps: PASSED, verdict: { verdict: 'PASS', summary: 'Green.' }, state: 'AWAITING_OWNER' },
      { label: 'end-fail', authority: 'ASK_OWNER', steps: INCOMPLETE, verdict: { verdict: 'FAIL', summary: 'Red.' }, state: 'FAILED' },
      { label: 'end-owner', authority: 'ASK_OWNER', steps: COMPLETE,
        verdict: { verdict: 'NEEDS_OWNER', summary: GATE_SUMMARY, needsOwnerReason: 'PROMPT_INJECTION' }, state: 'AWAITING_OWNER' },
      { label: 'end-coordinator', authority: 'ASK_OWNER', steps: COMPLETE,
        verdict: { verdict: 'NEEDS_OWNER', summary: GATE_SUMMARY, needsOwnerReason: 'OWNER_JUDGMENT' }, state: 'AWAITING_OWNER' },
    ] as const;
    for (const c of cases) {
      const p = await makeProject(c.label, c.authority);
      const gate = await judgingCandidate(p, c.steps);
      await inTurn(gate.policySessionId);

      const result = await verdictOf(p, gate, c.verdict);
      assert.equal(result.candidateState, c.state, c.label);
      assert.deepEqual(endsOf(gate.policySessionId), [{ sessionId: gate.policySessionId, candidateState: c.state }],
        `${c.label}: ended once, with the candidate already ${c.state}`);
      const session = await endingOf(gate.policySessionId);
      assert.equal(session.endReason, 'ended', c.label);
      assert.ok(session.cancelRequestedAt, c.label);
      assert.equal(session.completedAt, null, `${c.label}: ended, not filed`);
      assert.equal(await endTurnsOf(gate.policySessionId), 1, `${c.label}: one end for the runner`);

      // Its turn is cut off by that end, and its process then finalizes: neither is a gate that failed to answer.
      for (const reason of ['NO_TOOL_CALL', 'CRASH', 'REAP'] as const) {
        assert.deepEqual(await endingGate.handlePolicyGateSessionEnded(gate.policySessionId, reason), { handled: false }, c.label);
      }
      const row = await rowOf(gate.candidateId);
      assert.equal(row.state, c.state, `${c.label}: the end changes nothing about the candidate`);
      assert.equal(row.policyRetryCount, 0, c.label);
      assert.equal(row.policySessionId, gate.policySessionId, `${c.label}: no session took its place`);

      // Where the candidate goes is what it was before the gate ended its session.
      const landJobs = await landJobsOf(gate.landingId);
      assert.equal(landJobs.length, c.state === 'LANDING' ? 1 : 0, c.label);
      if (c.state === 'LANDING') assert.equal(landJobs[0]!.state, 'QUEUED');
      assert.equal((await ownerApprovalCards(p.projectId, gate.candidateId)).length,
        ['end-pass-ask', 'end-owner'].includes(c.label) ? 1 : 0, `${c.label}: the owner's card`);
      assert.equal(notified.includes(gate.candidateId), ['end-pass-ask', 'end-owner'].includes(c.label), `${c.label}: the owner's push`);
      assert.equal(row.ownerReviewHolder, { 'end-owner': 'OWNER', 'end-coordinator': 'COORDINATOR' }[c.label as string] ?? null, c.label);
      const landing = await prisma.projectLanding.findUniqueOrThrow({ where: { id: gate.landingId } });
      assert.equal(landing.settledAt !== null, c.state === 'FAILED', `${c.label}: only a FAILED landing is settled`);
    }
  });

  await t.test('8b. a refused verdict ends nothing, and a verdict stands when its end fails', async () => {
    const red = await makeProject('end-refused');
    const refused = await judgingCandidate(red, INCOMPLETE);
    await inTurn(refused.policySessionId);
    await rejectsWithCode(verdictOf(red, refused, { verdict: 'PASS', summary: 'Forced.' }), 'GATE_VERDICT_PASS_REFUSED');
    assert.deepEqual(endsOf(refused.policySessionId), []);
    assert.equal((await endingOf(refused.policySessionId)).cancelRequestedAt, null, 'still judging');

    const p = await makeProject('end-fails');
    const c = await judgingCandidate(p, PASSED);
    await inTurn(c.policySessionId);
    failEnd.once = true;
    assert.equal((await verdictOf(p, c, { verdict: 'PASS', summary: 'Green.' })).candidateState, 'AWAITING_OWNER');
    assert.equal((await rowOf(c.candidateId)).gateVerdict, 'PASS');
    assert.equal((await endingOf(c.policySessionId)).cancelRequestedAt, null, 'the end was lost');

    // The backstop leaves it alone inside its turn, and ends it once it rests.
    await endingGate.endSettledGateSessions();
    assert.equal((await endingOf(c.policySessionId)).cancelRequestedAt, null);
    await atRest(c.policySessionId);
    await endingGate.endSettledGateSessions();
    assert.equal((await endingOf(c.policySessionId)).endReason, 'ended');
    assert.equal(await endTurnsOf(c.policySessionId), 1);
    await endingGate.endSettledGateSessions();
    assert.equal(await endTurnsOf(c.policySessionId), 1, 'and only once');
  });

  await t.test('8c. the backstop ends a replaced gate, and never one a PLANNING, VERIFYING or JUDGING candidate names', async () => {
    const p = await makeProject('end-backstop');
    const live: string[] = [];
    for (const state of ['PLANNING', 'VERIFYING', 'JUDGING']) {
      const sessionId = await makeSession(`gate ${state}`, 'POLICY_GATE');
      await atRest(sessionId);
      await seedCandidate(p, { state, policySessionId: sessionId, steps: COMPLETE, serialKey: `${p.serialKey}-${state}` });
      live.push(sessionId);
    }
    const replaced = await makeSession('gate a retry replaced', 'POLICY_GATE');
    await atRest(replaced);
    const queued = await makeSession('gate not started', 'POLICY_GATE');
    await prisma.session.update({ where: { id: queued }, data: { turnState: 'QUEUED' } });
    const person = await makeSession('a conversation at rest', 'PERSON');
    await atRest(person);

    await endingGate.endSettledGateSessions();
    assert.equal((await endingOf(replaced)).endReason, 'ended');
    for (const sessionId of [...live, queued, person]) {
      assert.equal((await endingOf(sessionId)).cancelRequestedAt, null);
      assert.deepEqual(endsOf(sessionId), []);
    }
  });
});
