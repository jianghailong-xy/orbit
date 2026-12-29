/**
 * Landing review fields reach the clients (task 35DOhH6zvkxTGiO5rfd3A).
 *
 *   (a) A NEEDS_OWNER candidate's DTO carries `needsOwnerReason` as the gate recorded it
 *       (PROMPT_INJECTION or OWNER_JUDGMENT), and null for every other verdict.
 *   (b) `declineCandidate` keeps the owner's reason and its kind on the candidate row (2293), in the
 *       decline's own transaction; the DTO carries them as `declineReason` / `declineReasonKind`.
 *   (c) A DECLINED or SUPERSEDED candidate's `replacedByCandidateId` is null until a later candidate
 *       for the same target overlapping its source tasks is submitted, and then names it.
 *   (d) The open-item row of a question bound to a candidate carries `landingCandidateId` and
 *       `landingApproval` as stored; an unbound question carries neither.
 *   (e) The DTO carries `ownerActions` and `verification` (docs/landing-agent-first-design.md §2.3, 2307):
 *       a drawn Merge is accepted by the approve door, an undrawn one is refused by it, and the 2307
 *       columns read back with their defaults and CHECKs.
 *   (f) Every candidate's DTO carries `sourceTasks`, its tasks in order; a LANDED one's also `sourceTaskTitles`.
 *   (g) A LANDED candidate's DTO carries `evidencePictures`: a folder is opened, a reused check brings its original's,
 *       and an earlier attempt's are used only when it passed with the same change.
 *
 *   bash scripts/run-pg-spec.sh src/apiserver/src/projects/landing-candidate-review-fields.pg.spec.ts
 */
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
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
import type { SessionsService } from '../sessions/sessions.service';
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
import { ensureLandingSession } from './landing-session';
import { LandingVerifierService } from './landing-verifier.service';
import { PolicyGateService } from './policy-gate.service';
import { taskHoldingRef } from './project-integration-job';
import { ProjectOpenItemService } from './project-open-item.service';

const URL = process.env.COORDINATOR_PG_URL;
const skip = !URL;
const SHA = (ch: string) => ch.repeat(40);
const RUN = randomUUID().slice(0, 8);
const ESCALATION_SECONDS = 600;
const GATE_SUMMARY = 'Stage 4 cannot pass: the sealed policy forbids uploads, yet its PASS requires uploaded file ids.';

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

test('Landing review fields: needsOwnerReason, decline reason, replacement, bound question', {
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
    data: { id: ownerId, email: `rf-owner-${RUN}@test.invalid`, name: 'CF Owner', passwordHash: hashPassword('pw') },
  });
  const runnerId = randomUUID();
  await prisma.runner.create({
    data: {
      id: runnerId,
      ownerId,
      name: `rf-runner-${RUN}`,
      tokenHash: SHA('9').slice(0, 64),
      status: RunnerStatus.ONLINE,
      capabilities: ['integration-job/v1', 'integration-progress/v2'],
      capabilitiesReportedAt: new Date(),
      lastHeartbeatAt: new Date(),
    },
  });
  const repoUrl = `https://github.com/acme/rf-landing-${RUN}`;
  const workspaceId = randomUUID();
  await prisma.workspace.create({
    data: {
      id: workspaceId, ownerId, runnerId, name: `rf-ws-${RUN}`, workDir: `/tmp/rf-${RUN}`, repoUrl, enabled: true,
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
  const candidates = new LandingCandidateService(
    db, policyGate, verifiers, sessions, openItems,
    undefined, undefined, undefined, undefined, undefined,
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

  /** One project with a standing coordinator, a sealed ASK_OWNER policy and two staged DONE tasks. */
  async function makeProject(label: string) {
    const coordinatorSessionId = await makeSession(`${label} coordinator`, 'COORDINATOR');
    const projectId = randomUUID();
    await prisma.project.create({
      data: {
        id: projectId,
        ownerId,
        title: `RF ${label}`,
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
        authority: 'ASK_OWNER',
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

  /** A candidate over both staged tasks, at `state`, with a one-step plan. */
  async function seedCandidate(p: Fixture, opts: {
    state: string;
    gateVerdict?: string | null;
    gateSummary?: string | null;
    policySessionId?: string | null;
    stepStatus?: string;
    ownerReviewHolder?: string | null;
    needsOwnerReason?: string | null;
    upstreamRef?: string;
    serialKey?: string;
    sourceTaskIds?: string[];
    createdAt?: Date;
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
        policyRevision: 1,
        upstreamRef: opts.upstreamRef ?? 'refs/heads/main',
        sourceTaskIds: opts.sourceTaskIds ?? p.tasks.map((task) => task.id),
        sourceCommits: p.tasks.map((task) => ({ taskId: task.id, sha: task.sha, ref: taskHoldingRef(task.id) })),
        baseSha: SHA('a'),
        candidateCommitSha: SHA('c'),
        candidateTreeSha: treeSha,
        candidateRef: `refs/heads/orbit/candidate/${candidateId}`,
        state: opts.state,
        policySessionId: opts.policySessionId ?? null,
        gateVerdict: opts.gateVerdict ?? null,
        gateSummary: opts.gateSummary ?? null,
        ownerReviewHolder: opts.ownerReviewHolder ?? null,
        needsOwnerReason: opts.needsOwnerReason ?? null,
        ...(opts.createdAt ? { createdAt: opts.createdAt } : {}),
      },
    });
    const plan = await prisma.projectLandingPlan.create({
      data: {
        candidateId, ownerId, candidateCommitSha: SHA('c'), candidateTreeSha: treeSha, riskLevel: 'LOW',
        rationale: 'Stage 4 needs evidence', staticDiffFindings: [], wikiSourcesUsed: [], explicitlySkipped: [],
      },
    });
    await prisma.projectLandingPlanStep.create({
      data: {
        planId: plan.id, candidateId, ownerId, stageIndex: 3, kind: 'AGENT_CHECK', name: 'stage-4-evidence',
        why: 'Stage 4 PASS requires uploaded file ids', spec: { goal: 'upload evidence' },
        status: opts.stepStatus ?? 'PASSED', summary: 'Uploads are forbidden by the sealed policy.',
      },
    });
    return { candidateId, landingId, treeSha };
  }

  /** A candidate in JUDGING with its POLICY_GATE session, ready for `recordVerdict`. */
  async function judgingCandidate(p: Fixture) {
    const policySessionId = await makeSession('policy gate', 'POLICY_GATE');
    const seeded = await seedCandidate(p, { state: 'JUDGING', policySessionId, stepStatus: 'NEEDS_OWNER' });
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
  const ownerCards = async (projectId: string) => (await openItems.list(ownerId, projectId)).needsYou;

  const dtoOf = async (projectId: string, candidateId: string) => {
    const dto = (await candidates.listLandings({ ownerId, projectId })).candidates
      .find((candidate) => candidate.id === candidateId);
    assert.ok(dto, `candidate ${candidateId} is listed`);
    return dto;
  };

  // ── (a) needsOwnerReason ─────────────────────────────────────────────────────────────────────
  await t.test('(a) a NEEDS_OWNER DTO carries needsOwnerReason as recorded; other verdicts carry null', async () => {
    const p = await makeProject('reason-judgment');
    const judged = await judgingCandidate(p);
    await recordNeedsOwner(p, judged, 'OWNER_JUDGMENT');
    assert.equal((await prisma.projectLandingCandidate.findUniqueOrThrow({ where: { id: judged.candidateId } })).needsOwnerReason,
      'OWNER_JUDGMENT', 'recorded by the gate');
    const judgedDto = await dtoOf(p.projectId, judged.candidateId);
    assert.equal(judgedDto.gateVerdict, 'NEEDS_OWNER');
    assert.equal(judgedDto.needsOwnerReason, 'OWNER_JUDGMENT');
    assert.equal(judgedDto.reviewHolder, 'COORDINATOR');

    const q = await makeProject('reason-injection');
    const injected = await judgingCandidate(q);
    await recordNeedsOwner(q, injected, 'PROMPT_INJECTION');
    assert.equal((await prisma.projectLandingCandidate.findUniqueOrThrow({ where: { id: injected.candidateId } })).needsOwnerReason,
      'PROMPT_INJECTION', 'recorded by the gate');
    const injectedDto = await dtoOf(q.projectId, injected.candidateId);
    assert.equal(injectedDto.needsOwnerReason, 'PROMPT_INJECTION');
    assert.equal(injectedDto.reviewHolder, 'OWNER');

    // A NEEDS_OWNER that named no kind is read as OWNER_JUDGMENT (docs/landing-agent-first-design.md §3.3).
    const r = await makeProject('reason-none');
    const unnamed = await judgingCandidate(r);
    await recordNeedsOwner(r, unnamed);
    assert.equal((await dtoOf(r.projectId, unnamed.candidateId)).needsOwnerReason, 'OWNER_JUDGMENT');

    // Other verdicts: PASS and FAIL. A stray column value under another verdict is not served either.
    const s2 = await makeProject('reason-other');
    const passed = await seedCandidate(s2, { state: 'LANDED', gateVerdict: 'PASS', serialKey: `${s2.serialKey}#pass` });
    const failed = await seedCandidate(s2, {
      state: 'FAILED', gateVerdict: 'FAIL', needsOwnerReason: 'OWNER_JUDGMENT', serialKey: `${s2.serialKey}#fail`,
    });
    assert.equal((await dtoOf(s2.projectId, passed.candidateId)).needsOwnerReason, null);
    assert.equal((await dtoOf(s2.projectId, failed.candidateId)).needsOwnerReason, null);
  });

  // ── (b) decline reason and kind on the candidate ──────────────────────────────────────────────
  await t.test('(b) declineCandidate stores the reason verbatim and its kind on the row; the DTO serves them', async () => {
    const p = await makeProject('decline-stop');
    const c = await seedCandidate(p, {
      state: 'AWAITING_OWNER', gateVerdict: 'NEEDS_OWNER', gateSummary: GATE_SUMMARY, ownerReviewHolder: 'OWNER',
    });
    assert.equal((await dtoOf(p.projectId, c.candidateId)).declineReason, null, 'nothing before a decline');
    assert.equal((await dtoOf(p.projectId, c.candidateId)).declineReasonKind, null);
    const reason = 'Do not land this.\nThe uploads stage is the wrong design.';
    const declined = await candidates.declineCandidate({
      ownerId, projectId: p.projectId, candidateId: c.candidateId, actingSessionId: undefined,
      reason, reasonKind: 'DO_NOT_LAND',
    });
    assert.equal(declined.state, 'DECLINED');
    const { rows: [stored] } = await sql.query<{ state: string; decline_reason: string | null; decline_reason_kind: string | null }>(
      `SELECT "state", "decline_reason", "decline_reason_kind" FROM "project_landing_candidate" WHERE "id" = $1`,
      [c.candidateId],
    );
    assert.deepEqual(stored, { state: 'DECLINED', decline_reason: reason, decline_reason_kind: 'DO_NOT_LAND' },
      'read back from the database');
    const dto = await dtoOf(p.projectId, c.candidateId);
    assert.equal(dto.declineReason, reason);
    assert.equal(dto.declineReasonKind, 'DO_NOT_LAND');
    const wake = await prisma.projectCoordinatorWake.findFirstOrThrow({
      where: { projectId: p.projectId, event: 'LANDING_CANDIDATE_DECLINED' },
    });
    assert.equal((wake.detail as Record<string, unknown>).declineReasonKind, 'DO_NOT_LAND', 'the wake agrees with the row');

    const q = await makeProject('decline-notnow');
    const n = await seedCandidate(q, {
      state: 'AWAITING_OWNER', gateVerdict: 'NEEDS_OWNER', gateSummary: GATE_SUMMARY, ownerReviewHolder: 'OWNER',
    });
    await candidates.declineCandidate({
      ownerId, projectId: q.projectId, candidateId: n.candidateId, actingSessionId: undefined, reason: 'Not now',
    });
    const { rows: [notNow] } = await sql.query<{ decline_reason: string | null; decline_reason_kind: string | null }>(
      `SELECT "decline_reason", "decline_reason_kind" FROM "project_landing_candidate" WHERE "id" = $1`,
      [n.candidateId],
    );
    assert.deepEqual(notNow, { decline_reason: 'Not now', decline_reason_kind: 'NEEDS_CHANGES' }, 'read back from the database');
    const notNowDto = await dtoOf(q.projectId, n.candidateId);
    assert.equal(notNowDto.declineReason, 'Not now');
    assert.equal(notNowDto.declineReasonKind, 'NEEDS_CHANGES');

    // The CHECK refuses a kind no client knows.
    await assert.rejects(
      sql.query(`UPDATE "project_landing_candidate" SET "decline_reason_kind" = 'MAYBE' WHERE "id" = $1`, [c.candidateId]),
    );
  });

  // ── (c) replacedByCandidateId ────────────────────────────────────────────────────────────────
  await t.test('(c) a DECLINED candidate names the later overlapping candidate for the same target, and only that', async () => {
    const p = await makeProject('replaced');
    const [taskA, taskB] = p.tasks;
    const t0 = Date.now() - 60_000;
    // Older than the declined one, overlapping and on the same target: never a replacement.
    await seedCandidate(p, {
      state: 'FAILED', gateVerdict: 'FAIL', serialKey: `${p.serialKey}#older`, createdAt: new Date(t0 - 10_000),
    });
    const c = await seedCandidate(p, {
      state: 'AWAITING_OWNER', gateVerdict: 'NEEDS_OWNER', gateSummary: GATE_SUMMARY, ownerReviewHolder: 'OWNER',
      createdAt: new Date(t0),
    });
    await candidates.declineCandidate({
      ownerId, projectId: p.projectId, candidateId: c.candidateId, actingSessionId: undefined, reason: 'Fix stage 4',
    });
    assert.equal((await dtoOf(p.projectId, c.candidateId)).replacedByCandidateId, null, 'nothing resubmitted yet');

    // Later, but another target; and later on this target with tasks that do not overlap: neither counts.
    await seedCandidate(p, {
      state: 'CANCELLED', upstreamRef: 'refs/heads/release', serialKey: `${p.serialKey}#release`,
      createdAt: new Date(t0 + 10_000),
    });
    const unrelatedTask = randomUUID();
    await seedCandidate(p, {
      state: 'CANCELLED', sourceTaskIds: [unrelatedTask], serialKey: `${p.serialKey}#unrelated`,
      createdAt: new Date(t0 + 20_000),
    });
    assert.equal((await dtoOf(p.projectId, c.candidateId)).replacedByCandidateId, null,
      'another target or disjoint tasks is not a replacement');

    // The coordinator resubmits one of the declined candidate's tasks for the same target.
    const resubmitted = await candidates.submitCandidate({
      ownerId,
      projectId: p.projectId,
      caller: { kind: 'COORDINATOR', sessionId: p.coordinatorSessionId },
      taskIds: [taskB!.id],
    });
    assert.notEqual(resubmitted.candidateId, c.candidateId);
    const dto = await dtoOf(p.projectId, c.candidateId);
    assert.equal(dto.replacedByCandidateId, resubmitted.candidateId, 'names the resubmission');
    // A live candidate carries none.
    assert.equal((await dtoOf(p.projectId, resubmitted.candidateId)).replacedByCandidateId, null);

    // A newer submission supersedes the live one, which then names it ("This landing moved on").
    const newer = await candidates.submitCandidate({
      ownerId,
      projectId: p.projectId,
      caller: { kind: 'COORDINATOR', sessionId: p.coordinatorSessionId },
      taskIds: [taskB!.id],
    });
    const superseded = await dtoOf(p.projectId, resubmitted.candidateId);
    assert.equal(superseded.state, 'SUPERSEDED');
    assert.equal(superseded.replacedByCandidateId, newer.candidateId, 'a superseded candidate names its successor');
    assert.equal((await dtoOf(p.projectId, newer.candidateId)).replacedByCandidateId, null);
    assert.ok(taskA, 'fixture has two tasks');
  });

  // ── (d) the bound question on the open-item row ──────────────────────────────────────────────
  await t.test('(d) a bound question row carries landingCandidateId and landingApproval; an unbound one neither', async () => {
    const p = await makeProject('bound-row');
    const c = await judgingCandidate(p);
    await recordNeedsOwner(p, c, 'OWNER_JUDGMENT');
    const bound = await openItems.askOwner(ownerId, p.projectId, p.coordinatorSessionId, {
      question: 'Stage 4 cannot pass under this policy. Land this candidate as it is?',
      options: [{ label: 'Hold it' }, { label: 'Land it' }],
      recommendedOption: 0,
      landingCandidateId: c.candidateId,
      approveOption: 1,
      clientQuestionId: `rf-${RUN}-bound`,
    } as never);
    const unbound = await openItems.askOwner(ownerId, p.projectId, p.coordinatorSessionId, {
      question: 'Should stage 4 be rewritten next week?',
      options: [{ label: 'Yes' }, { label: 'No' }],
      recommendedOption: 0,
      clientQuestionId: `rf-${RUN}-unbound`,
    } as never);

    const stored = await prisma.projectOpenItem.findUniqueOrThrow({ where: { id: bound.itemId } });
    const binding = (stored.payload as { landingApproval?: unknown }).landingApproval;
    assert.deepEqual(binding, {
      candidateId: c.candidateId, candidateTreeSha: c.treeSha, policyRevision: 1, approveOption: 1,
    }, 'the stored binding');

    const cards = await ownerCards(p.projectId);
    const boundRow = cards.find((card) => card.itemId === bound.itemId);
    const unboundRow = cards.find((card) => card.itemId === unbound.itemId);
    assert.ok(boundRow, 'the bound question is in Needs you');
    assert.ok(unboundRow, 'the unbound question is in Needs you');
    assert.equal(boundRow.kind, 'COORDINATOR_QUESTION');
    assert.equal(boundRow.landingCandidateId, c.candidateId);
    assert.deepEqual(boundRow.landingApproval, binding, 'matches the stored binding');
    assert.equal(unboundRow.kind, 'COORDINATOR_QUESTION');
    assert.equal('landingCandidateId' in unboundRow, false, 'an unbound question carries no landingCandidateId');
    assert.equal('landingApproval' in unboundRow, false, 'an unbound question carries no landingApproval');
  });

  // ── (e) ownerActions and verification ────────────────────────────────────────────────────────
  await t.test('(e) the DTO carries ownerActions and verification, and Merge is drawn exactly when the door accepts it', async () => {
    const addStep = async (candidateId: string, status: string, name: string) => {
      const plan = await prisma.projectLandingPlan.findUniqueOrThrow({ where: { candidateId } });
      await prisma.projectLandingPlanStep.create({
        data: {
          planId: plan.id, candidateId, ownerId, stageIndex: 0, kind: 'SHELL', name, why: name,
          spec: { command: 'true' }, status, finishedAt: new Date(),
        },
      });
    };
    const approve = (projectId: string, candidateId: string, dto: { candidateTreeSha: string | null; policyRevision: number }) =>
      candidates.approveCandidate({
        ownerId, projectId, candidateId, actingSessionId: undefined,
        candidateTreeSha: dto.candidateTreeSha!, policyRevision: dto.policyRevision,
      });

    // Landable: a NEEDS_OWNER judgment, a check that already fails on main, and a step the reviewer replaced.
    const p = await makeProject('actions-landable');
    const landable = await seedCandidate(p, {
      state: 'AWAITING_OWNER', gateVerdict: 'NEEDS_OWNER', gateSummary: GATE_SUMMARY, ownerReviewHolder: 'OWNER',
      needsOwnerReason: 'OWNER_JUDGMENT', stepStatus: 'NEEDS_OWNER',
    });
    await addStep(landable.candidateId, 'PREEXISTING', 'gofmt on changed files');
    await addStep(landable.candidateId, 'AMENDED', 'gofmt on whole files');
    const landableDto = await dtoOf(p.projectId, landable.candidateId);
    assert.equal(landableDto.verification, 'COMPLETE');
    assert.deepEqual(landableDto.ownerActions, { merge: true, decline: true, clearInjection: false });
    assert.equal(landableDto.ownerBrief, null);
    assert.equal(landableDto.planAmendCount, 0, 'the 2307 default');
    assert.equal(landableDto.approvalQueued, false);
    assert.equal(landableDto.plan?.revision, 1, 'the 2307 default');
    assert.deepEqual(landableDto.plan?.amendments, [], 'the 2307 default');
    for (const step of landableDto.plan?.steps ?? []) {
      assert.equal(step.planRevision, 1, 'the 2307 default');
      assert.equal(step.baseline, null);
      assert.equal(step.amendedByStepId, null);
    }
    const landed = await approve(p.projectId, landable.candidateId, landableDto);
    assert.equal(landed.state, 'LANDING', 'the drawn Merge is accepted by the approve door');
    assert.equal((await dtoOf(p.projectId, landable.candidateId)).ownerActions, null, 'null outside AWAITING_OWNER');

    // A flagged injection whose checks did not all run: no Merge, but "let agents continue".
    const q = await makeProject('actions-injection');
    const injected = await seedCandidate(q, {
      state: 'AWAITING_OWNER', gateVerdict: 'NEEDS_OWNER', gateSummary: GATE_SUMMARY, ownerReviewHolder: 'OWNER',
      needsOwnerReason: 'PROMPT_INJECTION', stepStatus: 'SKIPPED_UPSTREAM_FAIL',
    });
    await addStep(injected.candidateId, 'FAILED', 'runner-go tests');
    const injectedDto = await dtoOf(q.projectId, injected.candidateId);
    assert.equal(injectedDto.verification, 'INCOMPLETE');
    assert.deepEqual(injectedDto.ownerActions, { merge: false, decline: true, clearInjection: true });
    await rejectsWithCode(approve(q.projectId, injected.candidateId, injectedDto), 'CANDIDATE_STEPS_NOT_PASSED');

    // The policy moved under a waiting PASS: Merge is not drawn, and the door refuses it.
    const r = await makeProject('actions-revision');
    const moved = await seedCandidate(r, {
      state: 'AWAITING_OWNER', gateVerdict: 'PASS', ownerReviewHolder: 'OWNER', stepStatus: 'PASSED',
    });
    assert.deepEqual((await dtoOf(r.projectId, moved.candidateId)).ownerActions,
      { merge: true, decline: true, clearInjection: false }, 'mergeable before the policy moves');
    await prisma.projectLandingPolicy.update({ where: { projectId: r.projectId }, data: { policyRevision: 2 } });
    const movedDto = await dtoOf(r.projectId, moved.candidateId);
    assert.deepEqual(movedDto.ownerActions, { merge: false, decline: true, clearInjection: false });
    await rejectsWithCode(approve(r.projectId, moved.candidateId, movedDto), 'LANDING_POLICY_REVISION_MISMATCH');

    // A candidate still being judged: no owner actions; its checks are done.
    const s = await makeProject('actions-judging');
    const judging = await seedCandidate(s, { state: 'JUDGING', stepStatus: 'PASSED' });
    await addStep(judging.candidateId, 'RUNNING', 'still running');
    const judgingDto = await dtoOf(s.projectId, judging.candidateId);
    assert.equal(judgingDto.ownerActions, null);
    assert.equal(judgingDto.verification, 'IN_PROGRESS');

    // The 2307 CHECKs refuse what no client knows.
    await assert.rejects(sql.query(
      `UPDATE "project_landing_plan_step" SET "status" = 'MAYBE' WHERE "candidate_id" = $1`, [judging.candidateId]));
    await assert.rejects(sql.query(
      `UPDATE "project_landing_plan_step" SET "baseline_outcome" = 'MAYBE' WHERE "candidate_id" = $1`, [judging.candidateId]));
    await assert.rejects(sql.query(
      `UPDATE "project_landing_candidate" SET "owner_brief" = repeat('x', 601) WHERE "id" = $1`, [judging.candidateId]));
    await sql.query(
      `UPDATE "project_landing_candidate" SET "owner_brief" = repeat('x', 600) WHERE "id" = $1`, [judging.candidateId]);
    await sql.query(
      `UPDATE "project_landing_plan_step" SET "baseline_outcome" = 'SAME', "baseline_exit_code" = 1 WHERE "candidate_id" = $1`,
      [judging.candidateId]);
    const withBaseline = await dtoOf(s.projectId, judging.candidateId);
    assert.equal(withBaseline.ownerBrief, 'x'.repeat(600));
    assert.deepEqual(withBaseline.plan?.steps[0]?.baseline, { outcome: 'SAME', baseSha7: 'aaaaaaa', exitCode: 1, summary: null });
  });

  // ── (f) sourceTaskTitles ─────────────────────────────────────────────────────────────────────
  await t.test('(f) a DTO names its tasks in order in every state, without a task that is gone; only a LANDED one has sourceTaskTitles', async () => {
    const p = await makeProject('titles');
    const [first, second] = p.tasks;
    const landed = await seedCandidate(p, {
      state: 'LANDED', gateVerdict: 'PASS', sourceTaskIds: [second!.id, randomUUID(), first!.id],
    });
    assert.deepEqual((await dtoOf(p.projectId, landed.candidateId)).sourceTaskTitles, ['titles task 2', 'titles task 1']);
    const failed = await seedCandidate(p, { state: 'FAILED', sourceTaskIds: [second!.id, randomUUID(), first!.id] });
    const failedDto = await dtoOf(p.projectId, failed.candidateId);
    assert.equal(failedDto.sourceTaskTitles, undefined);
    for (const dto of [failedDto, await dtoOf(p.projectId, landed.candidateId)]) {
      assert.deepEqual(dto.sourceTasks, [{ id: second!.id, title: 'titles task 2' }, { id: first!.id, title: 'titles task 1' }]);
    }
  });

  // ── (g) evidencePictures ─────────────────────────────────────────────────────────────────────
  await t.test('(g) a LANDED DTO carries the pictures to show, and never those of a different change', async () => {
    const verifier = await makeSession('verifier', 'LANDING_VERIFIER');
    const upload = async (fileName: string, over: Partial<Prisma.AttachmentUncheckedCreateInput> = {}) => {
      const id = randomUUID();
      await prisma.attachment.create({
        data: { id, ownerId, sessionId: verifier, mimeType: 'image/png', sizeBytes: 1, data: Buffer.from('x'), fileName, ...over },
      });
      return id;
    };
    const DIGEST = 'e'.repeat(64);
    /** One attempt whose only check cites `files`; `digest` names its change. */
    const attempt = async (p: Fixture, state: string, opts: {
      files?: string[]; digest?: string; from?: string; reused?: string; verdict?: string;
    }) => {
      const { candidateId } = await seedCandidate(p, { state: 'JUDGING', gateVerdict: opts.verdict ?? 'PASS' });
      await prisma.projectLandingPlanStep.updateMany({
        where: { candidateId },
        data: {
          summary: opts.reused ? 'Reused verified receipt.' : 'Matches the board.', evidenceFileIds: opts.files ?? [],
          ...(opts.reused ? { status: 'REUSED', reusedStepId: opts.reused } : {}),
        },
      });
      // Settled last: a settled row is immutable.
      await prisma.projectLandingCandidate.update({
        where: { id: candidateId },
        data: { state, candidatePatchDigest: opts.digest ?? DIGEST, catchUpFromId: opts.from ?? null, settledAt: new Date() },
      });
      const step = await prisma.projectLandingPlanStep.findFirstOrThrow({ where: { candidateId } });
      return { candidateId, stepId: step.id };
    };
    const picturesOf = async (p: Fixture, id: string) => (await dtoOf(p.projectId, id)).evidencePictures;

    const single = await upload('best.png', { label: 'Projects page, dark mode' });
    const log = await upload('run.txt', { mimeType: 'text/plain' });
    const expired = await upload('old.png', { expiredAt: new Date() });
    const folder = await upload('shots.json', { mimeType: 'application/vnd.orbit.file-bundle+json' });
    await prisma.attachment.update({ where: { id: folder }, data: { fileBundleId: folder } });
    const inFolder: string[] = [];
    for (let n = 10; n < 24; n += 1) inFolder.push(await upload(`shot-${n}.png`, { fileBundleId: folder }));
    await upload('a-notes.txt', { mimeType: 'text/plain', fileBundleId: folder });

    const p = await makeProject('pictures');
    const own = await attempt(p, 'LANDED', { files: [folder, log, expired, single] });
    const ownPictures = await picturesOf(p, own.candidateId);
    assert.deepEqual(ownPictures?.map((group) => group.summary), ['Matches the board.', 'Matches the board.']);
    assert.deepEqual(ownPictures?.[0]?.files, [{ id: single, label: 'Projects page, dark mode' }], 'a file cited by itself comes first');
    assert.deepEqual(ownPictures?.[1]?.files.map((file) => file.id), inFolder.slice(0, 11), 'then the folder\'s images, 12 in all');

    const reused = await attempt(p, 'LANDED', { reused: own.stepId, digest: 'f'.repeat(64) });
    assert.deepEqual(await picturesOf(p, reused.candidateId), ownPictures, 'a reused check shows its original\'s, with its words');

    // Earlier attempts: the nearest that passed with the same change, past one that took no picture.
    const earlier = await attempt(p, 'SUPERSEDED', { files: [single] });
    const between = await attempt(p, 'SUPERSEDED', { from: earlier.candidateId });
    const carried = await attempt(p, 'LANDED', { from: between.candidateId });
    assert.deepEqual((await picturesOf(p, carried.candidateId))?.flatMap((group) => group.files.map((file) => file.id)), [single]);
    const changed = await attempt(p, 'LANDED', { from: earlier.candidateId, digest: 'f'.repeat(64) });
    assert.deepEqual(await picturesOf(p, changed.candidateId), [], 'the change is not the one pictured');
    const refused = await attempt(p, 'SUPERSEDED', { files: [single], verdict: 'FAIL' });
    const afterRefused = await attempt(p, 'LANDED', { from: refused.candidateId });
    assert.deepEqual(await picturesOf(p, afterRefused.candidateId), [], 'that attempt did not pass');
    assert.equal(await picturesOf(p, earlier.candidateId), undefined, 'only a LANDED candidate carries them');

    // Another account's file is not found, whatever a check cites.
    const strangerId = randomUUID();
    await prisma.user.create({
      data: { id: strangerId, email: `rf-stranger-${RUN}@test.invalid`, name: 'Stranger', passwordHash: hashPassword('pw') },
    });
    const foreign = await upload('theirs.png', { ownerId: strangerId, sessionId: null });
    const citing = await attempt(p, 'LANDED', { files: [foreign] });
    assert.deepEqual(await picturesOf(p, citing.candidateId), []);
  });
});
