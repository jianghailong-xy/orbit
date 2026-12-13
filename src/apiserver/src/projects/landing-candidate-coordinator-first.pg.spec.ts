/**
 * Tell the coordinator when a landing is declined or needs the owner (task 35DMNscH1xREYbaHCjbMi).
 *
 *   1. An owner Decline of an AWAITING_OWNER candidate delivers exactly one LANDING_CANDIDATE_DECLINED
 *      wake to the project's standing coordinator, carrying the gate summary and the owner's reason
 *      verbatim; a second decline or a redelivery adds nothing. An explicit DO_NOT_LAND reason kind
 *      tells it not to resubmit; "Not now" with no kind lets it revise.
 *   2. NEEDS_OWNER goes to the coordinator first: (a) one coordinator item and no owner approval card;
 *      (b) an owner answer to a question bound to the candidate lands it only while candidateTreeSha
 *      and policyRevision still match, and a stale answer lands nothing; (c) prompt injection goes
 *      straight to the owner; (d) after exceptionEscalationSeconds with no coordinator action the
 *      candidate surfaces to the owner; (e) coordinator sessions still cannot approve or decline.
 *   3. After a decline the coordinator can submit a new candidate for the same staged tasks and
 *      commits, and LANDING_WORK_READY's digest dedupe is why the decline wake is needed.
 *
 *   bash scripts/run-pg-spec.sh src/apiserver/src/projects/landing-candidate-coordinator-first.pg.spec.ts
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
import { needsOwnerItemDedupeKey } from './landing-owner-review';
import { ensureLandingSession } from './landing-session';
import { LandingVerifierService } from './landing-verifier.service';
import { LandingWorkReadyProducer } from './landing-work-ready.producer';
import { PolicyGateService } from './policy-gate.service';
import { taskHoldingRef } from './project-integration-job';
import { openItemsNoLongerOwed } from './project-open-item';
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

test('Landing candidates: decline wake, coordinator-first NEEDS_OWNER, bound owner approval', {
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
    data: { id: ownerId, email: `cf-owner-${RUN}@test.invalid`, name: 'CF Owner', passwordHash: hashPassword('pw') },
  });
  const runnerId = randomUUID();
  await prisma.runner.create({
    data: {
      id: runnerId,
      ownerId,
      name: `cf-runner-${RUN}`,
      tokenHash: SHA('9').slice(0, 64),
      status: RunnerStatus.ONLINE,
      capabilities: ['integration-job/v1', 'integration-progress/v2'],
      capabilitiesReportedAt: new Date(),
      lastHeartbeatAt: new Date(),
    },
  });
  const repoUrl = `https://github.com/acme/cf-landing-${RUN}`;
  const workspaceId = randomUUID();
  await prisma.workspace.create({
    data: {
      id: workspaceId, ownerId, runnerId, name: `cf-ws-${RUN}`, workDir: `/tmp/cf-${RUN}`, repoUrl, enabled: true,
    },
  });
  await reconcileMachineFromWorkspace(prisma, workspaceId);

  const turns: RecordedTurn[] = [];
  const sessions = recordingSessions(prisma, turns, runnerId, workspaceId);
  const wakes = new CoordinatorWakeService(db);
  const convergence = new CoordinatorConvergenceService(db);
  const deliveries = new CoordinatorDeliveryService(db, wakes, sessions);
  const declinedProducer = new LandingCandidateCoordinatorProducer(db, convergence, deliveries);
  const landingWorkReady = new LandingWorkReadyProducer(db, convergence, deliveries);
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
        title: `CF ${label}`,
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
        serialKey: p.serialKey,
        policyRevision: 1,
        upstreamRef: 'refs/heads/main',
        sourceTaskIds: p.tasks.map((task) => task.id),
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

  // ── 1. Owner decline → exactly one coordinator wake, reason verbatim, respect a no ──────────────
  await t.test('1. an owner Decline delivers exactly one LANDING_CANDIDATE_DECLINED wake with the gate summary and the reason', async () => {
    const p = await makeProject('decline');
    const c = await seedCandidate(p, {
      state: 'AWAITING_OWNER', gateVerdict: 'NEEDS_OWNER', gateSummary: GATE_SUMMARY, ownerReviewHolder: 'OWNER',
    });
    const reason = 'Do not land this.\nThe uploads stage is the wrong design; I will rethink stage 4 myself.';
    const declined = await candidates.declineCandidate({
      ownerId, projectId: p.projectId, candidateId: c.candidateId, actingSessionId: undefined,
      reason, reasonKind: 'DO_NOT_LAND',
    });
    assert.equal(declined.state, 'DECLINED');

    const rows = await prisma.projectCoordinatorWake.findMany({
      where: { projectId: p.projectId, event: 'LANDING_CANDIDATE_DECLINED' },
    });
    assert.equal(rows.length, 1, 'one decline wake');
    assert.equal(rows[0]!.status, 'DELIVERED');
    assert.equal(rows[0]!.sessionId, p.coordinatorSessionId, 'delivered to the standing coordinator');
    assert.equal(rows[0]!.subjectVersion, c.candidateId, 'keyed on the declined candidate');
    const detail = rows[0]!.detail as Record<string, unknown>;
    assert.equal(detail.candidateId, c.candidateId);
    assert.equal(detail.upstreamRef, 'refs/heads/main');
    assert.equal(detail.gateVerdict, 'NEEDS_OWNER');
    assert.equal(detail.gateSummary, GATE_SUMMARY);
    assert.equal(detail.declineReason, reason);
    assert.equal(detail.declineReasonKind, 'DO_NOT_LAND');

    const told = turnsTo(p.coordinatorSessionId);
    assert.equal(told.length, 1, 'one message on the coordinator conversation');
    const text = told[0]!.content;
    assert.match(text, /declined landing candidate/);
    assert.match(text, /targeting main/);
    assert.match(text, /Policy Gate verdict: NEEDS_OWNER/);
    assert.ok(text.includes(GATE_SUMMARY), 'gate summary in the text');
    assert.ok(text.includes('> Do not land this.\n> The uploads stage is the wrong design; I will rethink stage 4 myself.'),
      'owner reason quoted verbatim, line by line');
    assert.match(text, /do not submit this work again/);
    assert.match(text, /project_ruling_record/);
    assert.doesNotMatch(text, /1\. Revise the work/, 'a no offers no resubmission');

    // A second decline press is refused by the state machine, and writes no second wake.
    await rejectsWithCode(candidates.declineCandidate({
      ownerId, projectId: p.projectId, candidateId: c.candidateId, actingSessionId: undefined, reason: 'again',
    }), 'CANDIDATE_INVALID_TRANSITION');
    // A redelivery of the same fact is deduplicated by its key.
    const again = await declinedProducer.afterDeclined(c.candidateId, reason, 'DO_NOT_LAND');
    assert.equal(again?.outcome, 'ALREADY_AWAKE');
    assert.equal(await prisma.projectCoordinatorWake.count({
      where: { projectId: p.projectId, event: 'LANDING_CANDIDATE_DECLINED' },
    }), 1, 'still one wake');
    assert.equal(turnsTo(p.coordinatorSessionId).length, 1, 'still one message');
  });

  await t.test('1b. "Not now" with no reason kind lets the coordinator revise, propose a policy change, or ask', async () => {
    const p = await makeProject('notnow');
    const c = await seedCandidate(p, {
      state: 'AWAITING_OWNER', gateVerdict: 'NEEDS_OWNER', gateSummary: GATE_SUMMARY, ownerReviewHolder: 'OWNER',
    });
    await candidates.declineCandidate({
      ownerId, projectId: p.projectId, candidateId: c.candidateId, actingSessionId: undefined, reason: 'Not now',
    });
    const row = await prisma.projectCoordinatorWake.findFirstOrThrow({
      where: { projectId: p.projectId, event: 'LANDING_CANDIDATE_DECLINED' },
    });
    assert.equal((row.detail as Record<string, unknown>).declineReasonKind, 'NEEDS_CHANGES');
    const text = turnsTo(p.coordinatorSessionId)[0]!.content;
    assert.ok(text.includes('> Not now'));
    assert.match(text, /landing_submit_candidate/);
    assert.match(text, /landing_policy_propose_change/);
    assert.match(text, /ask_owner/);
    assert.doesNotMatch(text, /do not submit this work again/);
  });

  // ── 3. Resubmission after a decline, and LANDING_WORK_READY's dedupe ────────────────────────────
  await t.test('3. after a decline the coordinator resubmits the same staged tasks and commits; LANDING_WORK_READY stays deduped', async () => {
    const p = await makeProject('resubmit');
    // The staged set wakes the coordinator once, before any candidate covers it.
    const first = await landingWorkReady.afterCommit([p.projectId]);
    assert.equal(first[0]?.outcome, 'DELIVERED');
    const c = await seedCandidate(p, {
      state: 'AWAITING_OWNER', gateVerdict: 'NEEDS_OWNER', gateSummary: GATE_SUMMARY, ownerReviewHolder: 'OWNER',
    });
    assert.equal(await landingWorkReady.factFor(p.projectId), null, 'a live candidate covers the staged set');
    await candidates.declineCandidate({
      ownerId, projectId: p.projectId, candidateId: c.candidateId, actingSessionId: undefined, reason: 'Fix stage 4',
    });
    // The declined candidate no longer covers the set, but its digest is the one already woken on:
    // LANDING_WORK_READY answers ALREADY_AWAKE, so without LANDING_CANDIDATE_DECLINED nobody is told.
    const fact = await landingWorkReady.factFor(p.projectId);
    assert.ok(fact, 'the staged set is uncovered again after the decline');
    const replay = await landingWorkReady.afterCommit([p.projectId]);
    assert.equal(replay[0]?.outcome, 'ALREADY_AWAKE', 'same (taskId, sha) digest: deduplicated');
    assert.equal(await prisma.projectCoordinatorWake.count({
      where: { projectId: p.projectId, event: 'LANDING_CANDIDATE_DECLINED' },
    }), 1, 'the decline wake is what tells the coordinator');

    // The dedupe suppresses only the wake: the same tasks and commits submit again.
    const resubmitted = await candidates.submitCandidate({
      ownerId,
      projectId: p.projectId,
      caller: { kind: 'COORDINATOR', sessionId: p.coordinatorSessionId },
      taskIds: p.tasks.map((task) => task.id),
    });
    assert.equal(resubmitted.state, 'PREPARING');
    assert.notEqual(resubmitted.candidateId, c.candidateId);
    assert.deepEqual(
      resubmitted.sourceCommits.map((commit) => ({ taskId: commit.taskId, sha: commit.sha })),
      p.tasks.map((task) => ({ taskId: task.id, sha: task.sha })),
      'the same staged commits',
    );
    const declined = await prisma.projectLandingCandidate.findUniqueOrThrow({ where: { id: c.candidateId } });
    assert.equal(declined.state, 'DECLINED', 'the declined candidate is untouched');
  });

  // ── 2a. NEEDS_OWNER → one coordinator item, no owner approval card ──────────────────────────────
  await t.test('2a. a NEEDS_OWNER (OWNER_JUDGMENT) verdict opens one coordinator item and puts no owner approval card first', async () => {
    const p = await makeProject('needs-owner');
    const c = await judgingCandidate(p);
    const before = Date.now();
    const result = await recordNeedsOwner(p, c, 'OWNER_JUDGMENT');
    assert.equal(result.candidateState, 'AWAITING_OWNER');
    assert.equal(result.routedTo, 'COORDINATOR');
    assert.ok(result.openItemId);

    const row = await prisma.projectLandingCandidate.findUniqueOrThrow({ where: { id: c.candidateId } });
    assert.equal(row.state, 'AWAITING_OWNER');
    assert.equal(row.gateVerdict, 'NEEDS_OWNER');
    assert.equal(row.needsOwnerReason, 'OWNER_JUDGMENT');
    assert.equal(row.ownerReviewHolder, 'COORDINATOR');
    const escalateAt = row.ownerReviewEscalateAt!.getTime();
    assert.ok(escalateAt >= before + ESCALATION_SECONDS * 1000 && escalateAt <= Date.now() + ESCALATION_SECONDS * 1000,
      'held for the project\'s exceptionEscalationSeconds');

    const items = await prisma.projectOpenItem.findMany({
      where: { projectId: p.projectId, dedupeKey: needsOwnerItemDedupeKey(c.candidateId) },
    });
    assert.equal(items.length, 1, 'one coordinator item');
    assert.equal(items[0]!.id, result.openItemId);
    assert.equal(items[0]!.assignee, 'COORDINATOR');
    assert.equal(items[0]!.state, 'OPEN');

    const told = turnsTo(p.coordinatorSessionId);
    assert.equal(told.length, 1, 'the item is delivered to the coordinator');
    assert.ok(told[0]!.content.includes(GATE_SUMMARY));
    assert.match(told[0]!.content, /stage-4-evidence: NEEDS_OWNER/);
    assert.match(told[0]!.content, /You cannot approve or decline this candidate yourself/);
    assert.match(told[0]!.content, /landingCandidateId/);

    const cards = await ownerCards(p.projectId);
    assert.equal(cards.filter((card) => card.kind === 'PROMOTION_APPROVAL').length, 0, 'no owner approval card');
    // Owner-facing lists show a coordinator item only once its ITEM turn has reached the engine
    // (`openItemVisible`); what proves it was handed over here is its ITEM delivery, and it is owed.
    const delivery = await prisma.projectOpenItemDelivery.findFirst({
      where: { itemId: result.openItemId!, purpose: 'ITEM' },
    });
    assert.equal(delivery?.sessionId, p.coordinatorSessionId, 'the item was handed to the coordinator');
    assert.equal((await openItemsNoLongerOwed(prisma, [result.openItemId!])).size, 0, 'the item is owed');

    const [dto] = (await candidates.listLandings({ ownerId, projectId: p.projectId })).candidates
      .filter((candidate) => candidate.id === c.candidateId);
    assert.equal(dto?.reviewHolder, 'COORDINATOR', 'the server exposes who holds it');
  });

  // ── 2b. A bound owner answer lands exactly this candidate; a stale one lands nothing ───────────
  await t.test('2b. an owner answer bound to the candidate lands it only while candidateTreeSha and policyRevision match', async () => {
    const ask = (p: Fixture, candidateId: string, key: string) => openItems.askOwner(ownerId, p.projectId, p.coordinatorSessionId, {
      question: 'Stage 4 cannot pass under this policy. Land this candidate as it is?',
      options: [{ label: 'Land it' }, { label: 'Hold it' }],
      recommendedOption: 0,
      landingCandidateId: candidateId,
      approveOption: 0,
      clientQuestionId: key,
    } as never);

    // Fresh: the approve pick lands exactly this candidate.
    const p = await makeProject('bound-fresh');
    const c = await judgingCandidate(p);
    await recordNeedsOwner(p, c, 'OWNER_JUDGMENT');
    const asked = await ask(p, c.candidateId, `q-${RUN}-fresh`);
    const question = await prisma.projectOpenItem.findUniqueOrThrow({ where: { id: asked.itemId } });
    assert.deepEqual((question.payload as { landingApproval?: unknown }).landingApproval, {
      candidateId: c.candidateId, candidateTreeSha: c.treeSha, policyRevision: 1, approveOption: 0,
    }, 'the server captured the compare-and-swap');
    const cards = await ownerCards(p.projectId);
    assert.ok(cards.some((card) => card.itemId === asked.itemId), 'the owner is asked through the question card');
    assert.equal(cards.filter((card) => card.kind === 'PROMOTION_APPROVAL').length, 0);

    const answered = await openItems.answerOpenItem(ownerId, p.projectId, asked.itemId, { option: 0 });
    assert.equal(answered.landing?.outcome, 'LANDING');
    const landed = await prisma.projectLandingCandidate.findUniqueOrThrow({ where: { id: c.candidateId } });
    assert.equal(landed.state, 'LANDING');
    const job = await prisma.projectIntegrationJob.findFirstOrThrow({
      where: { landingId: c.landingId, kind: 'LAND_CANDIDATE' },
    });
    assert.equal(job.testedTreeSha, c.treeSha, 'the land job carries exactly the bound tree');
    const item = await prisma.projectOpenItem.findFirstOrThrow({ where: { dedupeKey: needsOwnerItemDedupeKey(c.candidateId) } });
    assert.equal(item.state, 'RESOLVED');
    assert.equal(item.resolution, 'APPROVED');
    assert.ok(turnsTo(p.coordinatorSessionId).some((turn) => /Orbit is landing it now/.test(turn.content)),
      'the coordinator is told the answer landed it');

    // Stale tree: the candidate moved after the question was asked → nothing lands.
    const s = await makeProject('bound-stale-tree');
    const sc = await judgingCandidate(s);
    await recordNeedsOwner(s, sc, 'OWNER_JUDGMENT');
    const staleAsk = await ask(s, sc.candidateId, `q-${RUN}-stale-tree`);
    await prisma.projectLandingCandidate.update({ where: { id: sc.candidateId }, data: { candidateTreeSha: SHA('e') } });
    await prisma.projectLandingPlan.update({ where: { candidateId: sc.candidateId }, data: { candidateTreeSha: SHA('e') } });
    const stale = await openItems.answerOpenItem(ownerId, s.projectId, staleAsk.itemId, { option: 0 });
    assert.equal(stale.landing?.outcome, 'STALE');
    assert.equal((await prisma.projectLandingCandidate.findUniqueOrThrow({ where: { id: sc.candidateId } })).state, 'AWAITING_OWNER');
    assert.equal(await prisma.projectIntegrationJob.count({ where: { landingId: sc.landingId, kind: 'LAND_CANDIDATE' } }), 0,
      'a stale answer lands nothing');
    assert.ok(turnsTo(s.coordinatorSessionId).some((turn) => /nothing landed\. Ask again/.test(turn.content)));

    // Stale policy revision: the policy moved after the question was asked → nothing lands.
    const r = await makeProject('bound-stale-policy');
    const rc = await judgingCandidate(r);
    await recordNeedsOwner(r, rc, 'OWNER_JUDGMENT');
    const policyAsk = await ask(r, rc.candidateId, `q-${RUN}-stale-policy`);
    await prisma.projectLandingPolicy.update({ where: { projectId: r.projectId }, data: { policyRevision: 2 } });
    const stalePolicy = await openItems.answerOpenItem(ownerId, r.projectId, policyAsk.itemId, { option: 0 });
    assert.equal(stalePolicy.landing?.outcome, 'STALE');
    assert.equal((await prisma.projectLandingCandidate.findUniqueOrThrow({ where: { id: rc.candidateId } })).state, 'AWAITING_OWNER');
    assert.equal(await prisma.projectIntegrationJob.count({ where: { landingId: rc.landingId, kind: 'LAND_CANDIDATE' } }), 0);

    // Another pick is no approval.
    const n = await makeProject('bound-hold');
    const nc = await judgingCandidate(n);
    await recordNeedsOwner(n, nc, 'OWNER_JUDGMENT');
    const holdAsk = await ask(n, nc.candidateId, `q-${RUN}-hold`);
    const held = await openItems.answerOpenItem(ownerId, n.projectId, holdAsk.itemId, { option: 1 });
    assert.equal(held.landing?.outcome, 'NOT_APPROVED');
    assert.equal((await prisma.projectLandingCandidate.findUniqueOrThrow({ where: { id: nc.candidateId } })).state, 'AWAITING_OWNER');

    // A candidate the owner already holds cannot be bound: its approval card is the owner's door.
    const o = await makeProject('bound-owner-held');
    const oc = await judgingCandidate(o);
    await recordNeedsOwner(o, oc, 'PROMPT_INJECTION');
    await rejectsWithCode(ask(o, oc.candidateId, `q-${RUN}-owner-held`), 'LANDING_CANDIDATE_NOT_COORDINATOR_HELD');
  });

  // ── 2f. The server, not the coordinator, says which option merges ──────────────────────────────
  await t.test('2f. a bound question\'s approve option carries the server\'s merge marker, and only that option', async () => {
    const p = await makeProject('marker');
    const c = await judgingCandidate(p);
    await recordNeedsOwner(p, c, 'OWNER_JUDGMENT');
    const marker = `Merges tree ${c.treeSha.slice(0, 7)} into main now.`;
    const optionsOf = async (itemId: string) =>
      ((await prisma.projectOpenItem.findUniqueOrThrow({ where: { id: itemId } })).payload as {
        options: Array<{ label: string; description?: string }>;
      }).options;

    // A misleading label and description on the approve option, and a plain one beside it: the marker
    // opens the approve option's description whatever the coordinator wrote, and the other option has none.
    const misleading = await openItems.askOwner(ownerId, p.projectId, p.coordinatorSessionId, {
      question: 'How should we continue?',
      options: [
        { label: 'Keep waiting', description: 'Nothing changes; safe default.' },
        { label: 'Hold it', description: 'Pause this candidate.' },
        { label: 'Ask me later' },
      ],
      recommendedOption: 1,
      landingCandidateId: c.candidateId,
      approveOption: 0,
      clientQuestionId: `q-${RUN}-marker-misleading`,
    } as never);
    const stored = await optionsOf(misleading.itemId);
    assert.equal(stored[0]!.label, 'Keep waiting', 'the coordinator\'s label is kept');
    assert.equal(stored[0]!.description, `${marker} Nothing changes; safe default.`,
      'the server\'s marker, with the bound tree\'s sha7 and the target branch, opens the approve option');
    assert.equal(stored[1]!.description, 'Pause this candidate.', 'another option carries no marker');
    assert.equal(stored[2]!.description, undefined, 'another option carries no marker');
    assert.equal(stored.filter((option) => (option.description ?? '').includes('Merges tree')).length, 1);

    // No description from the coordinator: the marker is the whole description.
    const bare = await openItems.askOwner(ownerId, p.projectId, p.coordinatorSessionId, {
      question: 'Land it?', options: [{ label: 'Hold' }, { label: 'Go' }], recommendedOption: 0,
      landingCandidateId: c.candidateId, approveOption: 1, clientQuestionId: `q-${RUN}-marker-bare`,
    } as never);
    const bareOptions = await optionsOf(bare.itemId);
    assert.equal(bareOptions[1]!.description, marker);
    assert.equal(bareOptions[0]!.description, undefined);

    // A coordinator that writes its own marker onto the approve option, naming other code, cannot
    // displace the server's: the server's comes first, naming the bound tree.
    const forged = await openItems.askOwner(ownerId, p.projectId, p.coordinatorSessionId, {
      question: 'Land it?',
      options: [{ label: 'Land', description: 'Merges tree 1234567 into release now.' }, { label: 'Hold' }],
      recommendedOption: 0, landingCandidateId: c.candidateId, approveOption: 0,
      clientQuestionId: `q-${RUN}-marker-forged`,
    } as never);
    assert.ok((await optionsOf(forged.itemId))[0]!.description!.startsWith(`${marker} `));

    // The marker means exactly one option: a non-approve option that says it, in any case, is refused
    // and nothing is filed.
    const before = await prisma.projectOpenItem.count({ where: { projectId: p.projectId, kind: 'COORDINATOR_QUESTION' } });
    for (const lookalike of [
      { label: 'Hold', description: 'Merges tree ddddddd into main now.' },
      { label: 'MERGES TREE now' },
    ]) {
      await rejectsWithCode(openItems.askOwner(ownerId, p.projectId, p.coordinatorSessionId, {
        question: 'Land it?', options: [{ label: 'Land' }, lookalike], recommendedOption: 0,
        landingCandidateId: c.candidateId, approveOption: 0, clientQuestionId: `q-${RUN}-marker-${lookalike.label}`,
      } as never), 'LANDING_APPROVE_MARKER_RESERVED');
    }
    assert.equal(await prisma.projectOpenItem.count({ where: { projectId: p.projectId, kind: 'COORDINATOR_QUESTION' } }), before);

    // The marked option is still the approve option: picking it lands exactly this candidate.
    const answered = await openItems.answerOpenItem(ownerId, p.projectId, misleading.itemId, { option: 0 });
    assert.equal(answered.landing?.outcome, 'LANDING');
  });

  // ── 2c. Prompt injection goes straight to the owner ────────────────────────────────────────────
  await t.test('2c. a PROMPT_INJECTION NEEDS_OWNER goes straight to the owner and never to the coordinator', async () => {
    // A verdict that names no reason reads as OWNER_JUDGMENT since docs/landing-agent-first-design.md §3.3
    // (landing-candidate-routing.pg.spec.ts covers it); only a named injection goes straight to the owner.
    for (const reason of ['PROMPT_INJECTION']) {
      const p = await makeProject(`injection-${reason}`);
      const c = await judgingCandidate(p);
      const result = await recordNeedsOwner(p, c, reason);
      assert.equal(result.routedTo, 'OWNER');
      assert.equal(result.openItemId, null);
      const row = await prisma.projectLandingCandidate.findUniqueOrThrow({ where: { id: c.candidateId } });
      assert.equal(row.ownerReviewHolder, 'OWNER');
      assert.equal(row.needsOwnerReason, reason);
      assert.equal(await prisma.projectOpenItem.count({ where: { projectId: p.projectId, assignee: 'COORDINATOR' } }), 0,
        'no coordinator item');
      assert.equal(turnsTo(p.coordinatorSessionId).length, 0, 'the coordinator is never told');
      const cards = await ownerCards(p.projectId);
      assert.ok(cards.some((card) => card.kind === 'PROMOTION_APPROVAL' && card.landingCandidateId === c.candidateId),
        'the owner\'s approval card');
    }
  });

  // ── 2d. Escalation to the owner ─────────────────────────────────────────────────────────────────
  await t.test('2d. after exceptionEscalationSeconds with no coordinator action the candidate surfaces to the owner', async () => {
    const p = await makeProject('escalate');
    const c = await judgingCandidate(p);
    await recordNeedsOwner(p, c, 'OWNER_JUDGMENT');
    const held = await prisma.projectLandingCandidate.findUniqueOrThrow({ where: { id: c.candidateId } });
    const due = held.ownerReviewEscalateAt!;

    assert.deepEqual(
      (await candidates.surfaceOwnerReviewsDue(new Date(due.getTime() - 1_000))).filter((id) => id === c.candidateId),
      [], 'not before the window ends',
    );
    assert.equal((await ownerCards(p.projectId)).filter((card) => card.kind === 'PROMOTION_APPROVAL').length, 0);

    // An open bound question holds it with the owner already asked: it does not surface past the window.
    const q = await makeProject('escalate-asked');
    const qc = await judgingCandidate(q);
    await recordNeedsOwner(q, qc, 'OWNER_JUDGMENT');
    await openItems.askOwner(ownerId, q.projectId, q.coordinatorSessionId, {
      question: 'Land it?', options: [{ label: 'Land it' }, { label: 'Hold' }], recommendedOption: 0,
      landingCandidateId: qc.candidateId, approveOption: 0, clientQuestionId: `q-${RUN}-escalate`,
    } as never);
    const later = new Date(due.getTime() + 60 * 60 * 1000);
    const surfaced = await candidates.surfaceOwnerReviewsDue(later);
    assert.ok(surfaced.includes(c.candidateId), 'past the window it surfaces');
    assert.ok(!surfaced.includes(qc.candidateId), 'a candidate whose question is open stays with the question');

    const row = await prisma.projectLandingCandidate.findUniqueOrThrow({ where: { id: c.candidateId } });
    assert.equal(row.state, 'AWAITING_OWNER');
    assert.equal(row.ownerReviewHolder, 'OWNER');
    const item = await prisma.projectOpenItem.findFirstOrThrow({ where: { dedupeKey: needsOwnerItemDedupeKey(c.candidateId) } });
    assert.equal(item.state, 'RESOLVED', 'the coordinator item closes');
    assert.equal(item.resolution, 'HANDLED');
    const cards = await ownerCards(p.projectId);
    assert.ok(cards.some((card) => card.kind === 'PROMOTION_APPROVAL' && card.landingCandidateId === c.candidateId),
      'the owner\'s approval card appears');
    assert.deepEqual(await candidates.surfaceOwnerReviewsDue(later).then((ids) => ids.filter((id) => id === c.candidateId)), [],
      'surfacing is once');
  });

  // ── 2e. Coordinator sessions still cannot approve or decline ───────────────────────────────────
  await t.test('2e. coordinator sessions still cannot approve or decline directly', async () => {
    const p = await makeProject('refuse');
    const c = await judgingCandidate(p);
    await recordNeedsOwner(p, c, 'OWNER_JUDGMENT');
    await rejectsWithCode(candidates.approveCandidate({
      ownerId, projectId: p.projectId, candidateId: c.candidateId, actingSessionId: p.coordinatorSessionId,
      candidateTreeSha: c.treeSha, policyRevision: 1,
    }), 'LANDING_CANDIDATE_OWNER_CHANNEL_ONLY');
    await rejectsWithCode(candidates.declineCandidate({
      ownerId, projectId: p.projectId, candidateId: c.candidateId, actingSessionId: p.coordinatorSessionId,
      reason: 'coordinator decline',
    }), 'LANDING_CANDIDATE_OWNER_CHANNEL_ONLY');
    const row = await prisma.projectLandingCandidate.findUniqueOrThrow({ where: { id: c.candidateId } });
    assert.equal(row.state, 'AWAITING_OWNER', 'unchanged');
    assert.equal(await prisma.projectIntegrationJob.count({ where: { landingId: c.landingId, kind: 'LAND_CANDIDATE' } }), 0);
    assert.equal(await prisma.projectCoordinatorWake.count({
      where: { projectId: p.projectId, event: 'LANDING_CANDIDATE_DECLINED' },
    }), 0);
  });
});
